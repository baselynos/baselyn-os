import { createHash, generateKeyPairSync, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { fail, lookup, readJson, writePrivate } from "./shared.ts";

const TTL = 2 * 60_000;
const MAX_DEVICES = 40;
const digest = (value: string) => createHash("sha256").update(value).digest();

type Identity = { osId: string; publicKey: string; privateKey: string };
type Device = { id: string; key: string; name: string; platform: "ios" | "android" | "mac"; added: string; seen: string };
export type PairCode = { v: 1; osId: string; osName: string; osKey: string; code: string; routes: string[]; relay: string | null; relayId?: string };
export type PairRequest = { code: unknown; deviceKey: unknown; deviceName: unknown; platform: unknown };

export type WaitingPhone = Pick<Device, "id" | "name" | "platform"> & { added?: string; check: string; expires: string };
type Waiting = { device: Device; check: string; until: number; panel: string };
function phoneName(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 512) fail("not-paired", "Choose a short name for this phone.");
  const name = raw.normalize("NFKC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/gu, " ").trim();
  return [...name].slice(0, 48).join("").trim() || "Unnamed phone";
}
export type PairOffer = { pairing: PairCode; expires: string; panel: string };

function keyOf(raw: unknown): string {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(raw)) fail("not-paired", "Scan a new code to connect this phone.");
  const bytes = Buffer.from(raw, "base64url");
  if (bytes.toString("base64url") !== raw || !bytes.some(Boolean)) fail("not-paired", "Scan a new code to connect this phone.");
  return raw;
}

export function makeDevices(dir: string, now = Date.now) {
  const identityFile = join(dir, "identity.key"), deviceFile = join(dir, "devices.json");
  let identity: Identity | null = null;
  let devices: Device[] | null = null;
  let code: { hash: Buffer; until: number; panel: string } | null = null;
  let waiting: Waiting | null = null;
  let nextCodeAt = 0;
  let windowAt = 0, attempts = 0;

  function osIdentity() {
    if (identity) return identity;
    const saved = readJson<Identity | null>(identityFile, null);
    if (saved) return identity = saved;
    const pair = generateKeyPairSync("x25519");
    const next = { osId: randomUUID(), publicKey: pair.publicKey.export({ format: "jwk" }).x!, privateKey: pair.privateKey.export({ format: "jwk" }).d! };
    writePrivate(identityFile, next);
    return identity = next;
  }
  const rows = () => devices ??= readJson<Device[]>(deviceFile, []);
  function save(next: Device[]) { writePrivate(deviceFile, next); devices = next; }

  function current() {
    if (waiting && waiting.until <= now()) waiting = null;
    return waiting;
  }
  function waitingStatus(id: string, verifiedKey: string) {
    const request = current();
    if (request?.device.id === id && request.device.key === verifiedKey) return "waiting" as const;
    return rows().some((row) => row.id === id && row.key === verifiedKey) ? "approved" as const : "refused" as const;
  }

  return {
    identity: osIdentity,
    issue(osName: string, routes: string[], relay: string | null): PairOffer {
      const at = now();
      if (at < nextCodeAt) fail("busy", "Wait a moment before making another code.");
      const os = osIdentity(), clear = randomBytes(24).toString("base64url"), panel = randomUUID();
      waiting = null;
      nextCodeAt = at + 1500;
      code = { hash: digest(clear), until: at + TTL, panel };
      return { pairing: { v: 1, osId: os.osId, osName, osKey: os.publicKey, code: clear, routes, relay }, expires: new Date(code.until).toISOString(), panel };
    },
    // Call only after the transport binds verifiedKey to its handshake. The local development adapter is the test exception.
    pair(input: PairRequest, verifiedKey: string) {
      const at = now();
      if (at >= windowAt) { windowAt = at + 60_000; attempts = 0; }
      if (++attempts > 12) fail("busy", "Too many tries. Wait a minute and try again.");
      if (typeof input.code !== "string" || input.code.length !== 32 || !code || code.until <= at || !timingSafeEqual(code.hash, digest(input.code)))
        fail("not-paired", "That code has expired or was already used. Make a new one in Settings.");
      const key = keyOf(input.deviceKey);
      if (key !== keyOf(verifiedKey)) fail("not-paired", "Scan a new code to connect this phone.");
      const name = phoneName(input.deviceName);
      const platform = input.platform;
      if (platform !== "ios" && platform !== "android" && platform !== "mac") fail("not-paired", "Update the app and try again.");
      if (rows().some((d) => d.key === key)) fail("failed", "This phone is already connected.");
      if (rows().length >= MAX_DEVICES) fail("busy", "Remove a phone in Settings before adding another.");
      const time = new Date(at).toISOString();
      const device: Device = { id: randomUUID(), key, name, platform, added: time, seen: time };
      const check = String(randomInt(0, 1_000_000)).padStart(6, "0");
      waiting = { device, check, until: code.until, panel: code.panel };
      code = null;
      return { deviceId: device.id, status: "waiting" as const, check, expires: new Date(waiting.until).toISOString() };
    },
    waiting(): WaitingPhone[] {
      const request = current();
      if (!request) return [];
      const { id, name, platform, added } = request.device;
      return [{ id, name, platform, added, check: request.check, expires: new Date(request.until).toISOString() }];
    },
    waitingStatus,
    close(panel: string) {
      if (code?.panel === panel) code = null;
      if (waiting?.panel === panel) waiting = null;
    },
    approve(id: string, check: unknown) {
      const request = current();
      if (!request || request.device.id !== id) fail("not-found", "That phone is no longer waiting.");
      if (typeof check !== "string" || !/^\d{6}$/.test(check)
        || !timingSafeEqual(Buffer.from(check), Buffer.from(request.check))) fail("failed", "Compare the number on the phone and try again.");
      const added = new Date(now()).toISOString();
      save([...rows(), { ...request.device, added, seen: added }]);
      waiting = null;
    },
    refuse(id: string) {
      if (current()?.device.id !== id) fail("not-found", "That phone is no longer waiting.");
      waiting = null;
    },
    verify(key: string) { return rows().find((d) => d.key === key)?.id ?? null; },
    has(id: string) { return rows().some((d) => d.id === id); },
    touch(id: string) {
      const found = rows().find((d) => d.id === id);
      if (found && now() - Date.parse(found.seen) >= 30_000) {
        save(rows().map((d) => d === found ? { ...d, seen: new Date(now()).toISOString() } : d));
      }
    },
    list(here?: string) { return rows().map(({ id, name, platform, added, seen }) => ({ id, name: phoneName(name), platform, added, seen, here: id === here })); },
    remove(id: string) {
      lookup(rows().find((d) => d.id === id), "That phone is already disconnected.");
      save(rows().filter((d) => d.id !== id));
    },
  };
}
