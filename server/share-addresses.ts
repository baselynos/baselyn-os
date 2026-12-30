// Web addresses for sharing (Settings → Web addresses for sharing, src/views/settings-share-addresses.tsx).
//
// An OS can share projects on more than one public https name: Robin shares Bruce Works work on a Bruce Works address and
// Harbor Light work on his own. Each name is an edge server in front of the OS that passes only share links and the project
// bridge (deploy/bridge-only-caddy). The list is the setup's `projects.shareBaseUrl` first (the default), then the
// config's `projects.shareAddresses`, which Settings writes.
//
// Defense in depth: a name in this list that isn't also in allowedHosts is answered ONLY for /share/p/… and the bridge
// (server/index.ts). Its sign-in page, the app, the API and the assets answer 404 on it, even if a proxy forwards them.
// A name that IS in allowedHosts keeps answering for everything, as it always did: there the edge server is the only
// guard, and Settings and agent health say so.
//
// Check it (only ever calls public internet addresses: every address the name resolves to is checked when the socket
// connects, remote-fence.ts publicOnly; one hard deadline covers every step of every call, and the one check slot always
// frees):
//   1. the one-time code: https://<name>/os/api/bridge/v1/address-check/<code> must come back with the answer only this
//      OS knows (48 lower-case hex, compared in constant time);
//   2. the normal routes: a share link (/share/p/<made-up token>) and the bridge (/os/api/bridge/v1/project, no key) must
//      each reach this OS, which it knows by a mark it puts on every answer for a name while that name is being checked
//      (an HMAC of the path, keyed for this check only);
//   3. the rest must stay out: none of the sign-in page, the home page and the app's API may arrive here. The sign-in page
//      and the API must each come back from the edge as a complete "not found" (404). The home page may be anything the
//      edge answers itself, whole (an owner may run their own website at "/": a page, a redirect, a 404), as long as the
//      request never reached this OS. A timeout, or a broken or oversized answer, means the check couldn't confirm it; so
//      does any answer but 404 for the sign-in page or the API.
// Every call carries a one-time value of its own in its query string (CHECK_PARAM). The OS notes any request that brings
// one back at the very start of handling it, before it looks at the web name (noteNonce), so an edge that passes "/" on
// to this OS under another name it answers to is still caught (review round 2). Noting is all it does: nothing opens.
// A pass saves the address into the config file (a backup first, into a private folder; then an atomic, synced write
// that keeps every other key) and it works at once, without a restart. An address whose last check failed stays listed
// (links already sent keep working) but isn't used for new links, connect codes or setup lines.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync, closeSync, constants, copyFileSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import { request as httpRequest, type ClientRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { basename, dirname, join } from "node:path";
import { registerBlockedPaths } from "./blocked.ts";
import { CONFIG_PATH, DATA, config, siteAddressClash } from "./config.ts";
import { ContentError } from "./content-files.ts";
import * as features from "./features.ts";
import { hostText } from "./host-name.ts";
import { FenceError, fencedLookup } from "./remote-fence.ts";
import {
  NO_USABLE_ADDRESS, readShareLabel, readShareName, recordFor, SHARE_ADDRESSES_MAX, usableState,
  type AddressState, type AddressStatus, type ShareAddress, type ShareAddressList, type ShareCheckResult, type ShareChoice, type ShareEdge,
} from "../src/lib/share-addresses.ts";

/** The bridge path the check comes in on (inside /os/api/bridge/v1, which the bridge-only edge already passes). */
export const CHECK_PATH = "/os/api/bridge/v1/address-check/";
/** The mark this OS puts on every answer for a name while it's being checked (see stampFor). */
export const CHECK_HEADER = "x-bwos-address-check";
/** The query parameter each of the check's calls carries its one-time value in. */
export const CHECK_PARAM = "bwos-address-check";
const STATUS_FILE = join(DATA, "share-addresses.json");
// the check code's answer is tiny (4 KB is plenty); any other page (a share link's styled "not found") up to 256 KB
const PENDING_MS = 5 * 60_000, PROBE_MS = 10_000, CHECK_MS = 45_000, PROOF_MAX = 4096, PAGE_MAX = 256 * 1024;
const RATE = 6, RATE_WINDOW_MS = 10 * 60_000;
const bad = (message: string, code = 400) => new ContentError(code, message);
// test knobs, read only in a test run: a shorter deadline, a bigger rate allowance for a file that checks many times
const testing = () => process.env.NODE_ENV === "test";
const testNumber = (name: string) => (testing() && Number(process.env[name]) > 0 ? Number(process.env[name]) : 0);
const checkMs = () => testNumber("BWOS_SHARE_CHECK_MS") || CHECK_MS;
const rateMax = () => testNumber("BWOS_SHARE_CHECK_RATE") || RATE;

type Saved = { url: string; label: string };
/** What Settings saved, kept in step with the config file (read from it at start, written back on every change). */
let saved: Saved[] = config.projects.shareAddresses.map((x) => ({ ...x }));
const SETUP = config.projects.shareBaseUrl ?? null;
const ALLOWED = new Set(config.allowedHosts.map(hostText).filter((h): h is string => !!h));
// read like a request's name (server/host-name.ts): an address written with a trailing dot is the same name a browser
// sends without it, so its own links aren't refused (review round 2)
const nameOf = (origin: string) => hostText(new URL(origin).host) ?? new URL(origin).host;

// ── the config file as this OS loaded it, and the private folder its backups and temporary files go in ──
/** The address fields as they are in a parsed config file, to tell whether someone changed them since the start. */
const fieldsOf = (data: any) => JSON.stringify([data?.projects?.shareBaseUrl ?? null, data?.projects?.shareAddresses ?? null]);
const loaded: { real: string | null; fields: string | null } = { real: null, fields: null };
try {
  loaded.real = realpathSync(CONFIG_PATH);
  loaded.fields = fieldsOf(JSON.parse(readFileSync(loaded.real, "utf8")));
} catch { /* config.ts already read it; a file that's gone now is refused when Settings saves */ }
/** Backups of the config and the temporary file a save writes first: a folder beside the config (the same disk, so the
 *  rename is atomic), 700, its files 600, and on the OS's own block list so Files, previews and chats never open them. */
export const PRIVATE = join(dirname(loaded.real ?? CONFIG_PATH), `.${basename(loaded.real ?? CONFIG_PATH)}.private`);
registerBlockedPaths([PRIVATE]);

/** Every address in order: the setup's first, then Settings'. */
function entries(): { origin: string; label: string; setup: boolean }[] {
  const out: { origin: string; label: string; setup: boolean }[] = [];
  if (SETUP) out.push({ origin: SETUP, label: saved.find((x) => x.url === SETUP)?.label ?? "", setup: true });
  for (const x of saved) if (x.url !== SETUP) out.push({ origin: x.url, label: x.label, setup: false });
  return out;
}

/** Is this name (read by server/host-name.ts) one of the addresses that isn't in allowedHosts? The OS then answers on it
 *  for sharing only. */
export function sharingOnly(host: string | null): boolean {
  if (!host || ALLOWED.has(host)) return false;
  return entries().some((e) => nameOf(e.origin) === host);
}
/** Is this name (read by server/host-name.ts) any share address, in allowedHosts or not? */
export const isShareHost = (host: string | null) => !!host && entries().some((e) => nameOf(e.origin) === host);

// ── status of each address (data/share-addresses.json, mode 600; only the app writes it) ──
// Every result this OS worked out since it started is also kept in memory, and wins over the file, so a result that
// couldn't be written isn't forgotten while the OS runs. A missing file means nothing was checked yet: those addresses
// stay usable, as before the file existed (an upgraded OS keeps sharing on its shareBaseUrl). A file that's there but
// can't be read, or isn't what this OS writes, means every address with no result in memory must be checked again, and
// none of those is used for a new link until it is; links already sent keep working (review round 2).
const STATES: readonly AddressState[] = ["unchecked", "working", "unreachable", "exposed", "unconfirmed", "recheck"];
const RECHECK: AddressStatus = { state: "recheck", at: null, why: "This OS couldn’t read how its last check went. Check it again." };
const remembered = new Map<string, AddressStatus>();
const statusOk = (v: any): v is AddressStatus =>
  !!v && typeof v === "object" && STATES.includes(v.state) && (v.at === null || typeof v.at === "string") && (v.why === null || typeof v.why === "string")
  && (v.ai === undefined || typeof v.ai === "boolean");
function readFileStatus(): { ok: true; status: Record<string, AddressStatus> } | { ok: false } {
  let text: string;
  try { text = readFileSync(STATUS_FILE, "utf8"); } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? { ok: true, status: {} } : { ok: false };
  }
  try {
    const v = JSON.parse(text);
    if (!v || typeof v.status !== "object" || !v.status || Array.isArray(v.status)) return { ok: false };
    const status: Record<string, AddressStatus> = Object.create(null);
    for (const [host, entry] of Object.entries(v.status)) {
      if (!statusOk(entry)) return { ok: false };
      status[host] = entry;
    }
    return { ok: true, status };
  } catch { return { ok: false }; }
}
/** How each listed address stands: what this OS worked out since it started, else the file, else "not checked yet"
 *  (no file) or "check again" (a file that can't be read). */
function readStatus(): Record<string, AddressStatus> {
  const file = readFileStatus(), out: Record<string, AddressStatus> = Object.create(null);
  for (const e of entries()) {
    const host = nameOf(e.origin);
    const got = remembered.get(host) ?? (file.ok ? file.status[host] : RECHECK);
    if (got) out[host] = got;
  }
  return out;
}
/** Keeps how every listed address stands: in memory first, then the file. False (and one log line) when the file
 *  couldn't be written; the result still holds while the OS runs. */
function writeStatus(status: Record<string, AddressStatus>): boolean {
  for (const [host, s] of Object.entries(status)) remembered.set(host, s);
  const temp = `${STATUS_FILE}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    mkdirSync(DATA, { recursive: true });
    const fd = openSync(temp, "wx", 0o600);
    try { writeFileSync(fd, JSON.stringify({ status }, null, 2) + "\n"); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, STATUS_FILE);
    return true;
  } catch (e) {
    try { rmSync(temp, { force: true }); } catch { /* keep the first error */ }
    console.error(`share addresses: couldn't keep how a check went (${(e as NodeJS.ErrnoException)?.code ?? "error"})`);
    return false;
  }
}
/** Said beside a result that this OS couldn't write down. */
const NOT_KEPT = "This OS couldn’t save that result on its disk. It holds until the OS restarts; check the address again after that.";
const UNCHECKED: AddressStatus = { state: "unchecked", at: null, why: null };
const stateOf = (status: Record<string, AddressStatus>, origin: string): AddressState => status[nameOf(origin)]?.state ?? "unchecked";

/** The address a project's links leave on: its own pick while that's still listed and passed its last check, else the
 *  first that did, else null (none listed, or none usable: see blocked()). */
export function originFor(choice: string | null | undefined): string | null {
  const all = entries(), status = readStatus();
  const ok = (origin: string) => usableState(stateOf(status, origin));
  if (choice && all.some((e) => e.origin === choice) && ok(choice)) return choice;
  return all.find((e) => ok(e.origin))?.origin ?? null;
}
/** Why no new link or connect code can be made: there are web addresses for sharing, but none passed its last check.
 *  Null when one is usable, or when there are none at all (then the OS's own address is used, as before). */
export function blocked(): string | null {
  return entries().length && !originFor(null) ? NO_USABLE_ADDRESS : null;
}
/** What a project's Share window offers. */
export function choices(): ShareChoice[] {
  const status = readStatus();
  return entries().map((e) => {
    const host = nameOf(e.origin), state = stateOf(status, e.origin);
    return { origin: e.origin, host, label: e.label || host, usable: usableState(state), state, ...(typeof status[host]?.ai === "boolean" && { ai: status[host].ai }) };
  });
}
/** Is this origin one of the addresses? */
export const listed = (origin: unknown) => typeof origin === "string" && entries().some((e) => e.origin === origin);
/** Is this origin one of the addresses, and did it pass its last check? */
export const usable = (origin: unknown) => listed(origin) && usableState(stateOf(readStatus(), origin as string));

export function edge(): ShareEdge | null {
  const e = config.projects.shareEdge;
  return e ? { name: e.name, target: e.target, record: recordFor(e.target) } : null;
}

export function list(): ShareAddressList {
  const status = readStatus();
  const addresses: ShareAddress[] = entries().map((e, i) => {
    const host = nameOf(e.origin);
    return { origin: e.origin, host, label: e.label || host, setup: e.setup, default: i === 0, onlySharing: !ALLOWED.has(host), status: status[host] ?? UNCHECKED };
  });
  return { addresses, edge: edge(), max: SHARE_ADDRESSES_MAX };
}

// ── the one-time code the check comes back with, and the mark on this OS's own answers ──
type Pending = { code: Buffer; answer: string; key: Buffer; expires: number; leaked: boolean; nonces: Map<string, { arrived: boolean }> };
const pending = new Map<string, Pending>();
/** Each call's one-time value, to the check it belongs to (any name: what came back is found by the value alone). */
const nonces = new Map<string, Pending>();
const sweep = () => {
  for (const [h, p] of pending) if (p.expires <= Date.now()) { pending.delete(h); for (const n of p.nonces.keys()) nonces.delete(n); }
};
const live = (host: string | null) => {
  const p = host ? pending.get(host) : undefined;
  return p && p.expires > Date.now() ? p : null;
};
const markFor = (p: Pending, path: string) => createHmac("sha256", p.key).update(path).digest("hex").slice(0, 32);

/** The very first thing the server does with every request, before it reads the web name: a request that brings back
 *  one of the check's one-time values is noted (once: the value is used up), whatever name it came in on. It answers
 *  nothing and opens nothing. Returns the check that value belongs to, for this request's mark (stampFor). */
export function noteNonce(search: URLSearchParams, onShare: boolean): Pending | null {
  if (!nonces.size) return null;
  const value = search.get(CHECK_PARAM);
  if (!value || !/^[a-f0-9]{32}$/.test(value)) return null;
  const p = nonces.get(value);
  if (!p || p.expires <= Date.now()) return null;
  nonces.delete(value); // single use
  const n = p.nonces.get(value);
  if (n) n.arrived = true;
  if (!onShare) p.leaked = true;
  return p;
}
/** Every request the server gets, before anything else: one for a name being checked that isn't a share link or the
 *  bridge means the edge forwards more than sharing. */
export function noteArrival(host: string | null, onShare: boolean) {
  if (onShare || !pending.size) return;
  const p = live(host);
  if (p) p.leaked = true;
}
/** The mark for an answer to `path` on a name being checked, or for a request that brought back one of the check's
 *  one-time values (null otherwise): this check's own key, so only this OS can have made it. */
export function stampFor(host: string | null, path: string, via: Pending | null = null): string | null {
  const p = live(host) ?? (via && via.expires > Date.now() ? via : null);
  return p ? markFor(p, path) : null;
}
/** Puts the mark on this answer when its name is being checked (server/index.ts, on every request). */
export function stamp(host: string | null, path: string, res: ServerResponse, via: Pending | null = null) {
  const mark = stampFor(host, path, via);
  if (mark) res.setHeader(CHECK_HEADER, mark);
}

/** GET /os/api/bridge/v1/address-check/<code>: the answer only this OS knows, for the name being checked, that code
 *  only, once. Anything else is a plain 404, the same whatever was wrong. */
export function answerCheck(host: string | null, method: string, code: string): { status: number; body: unknown } {
  sweep();
  const nope = { status: 404, body: { error: "not found" } };
  if (method !== "GET" && method !== "HEAD") return nope;
  const p = live(host);
  if (!p || !/^[a-f0-9]{32}$/.test(code)) return nope;
  const given = Buffer.from(code);
  if (given.length !== p.code.length || !timingSafeEqual(given, p.code)) return nope;
  p.code = randomBytes(16); // one use: a second fetch of the same code finds nothing
  return { status: 200, body: { answer: p.answer } };
}

// ── the outside fetch ──
type Got = { status: number; body: string; mark: string | null } | { error: unknown };
const failure = (code: string) => Object.assign(new Error(code), { code });
type Resolve = Parameters<typeof fencedLookup>[0];
let testResolver: Resolve | undefined;
/** For the tests: answer DNS lookups with this instead of the system's (a test run only). */
export function useResolverForTests(resolve: Resolve | undefined) { if (testing()) testResolver = resolve; }

/** One GET of https://<host><path>: through the fence, public internet addresses only, no redirect followed, by
 *  `deadline` at the latest (lookup, connect, headers and body all count; the request is torn down when it runs out), `max`
 *  bytes at most. A cut-off, broken or oversized answer is an error, never a status. In a test (NODE_ENV=test with
 *  BWOS_SHARE_CHECK_VIA) plain http to a stand-in edge on this machine, with the same Host header. */
function get(host: string, route: string, deadline: number, max = PAGE_MAX, p?: Pending): Promise<Got> {
  // each call carries a one-time value of its own, so the OS knows it if it arrives under any name (noteNonce)
  let path = route;
  if (p) {
    const nonce = randomBytes(16).toString("hex");
    p.nonces.set(nonce, { arrived: false });
    nonces.set(nonce, p);
    path = `${route}?${CHECK_PARAM}=${nonce}`;
  }
  return new Promise((resolve) => {
    const via = testing() && process.env.BWOS_SHARE_CHECK_VIA ? URL.parse(process.env.BWOS_SHARE_CHECK_VIA) : null;
    const headers = { host, accept: "application/json", "user-agent": "bwos-address-check" };
    let settled = false, timer: NodeJS.Timeout | undefined, req: ClientRequest | undefined;
    const done = (r: Got) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if ("error" in r) req?.destroy();
      resolve(r);
    };
    const onRes = (res: IncomingMessage) => {
      const chunks: Buffer[] = []; let size = 0, ended = false;
      const raw = res.headers[CHECK_HEADER];
      const mark = typeof raw === "string" ? raw : null;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > max) { done({ error: failure("ETOOBIG") }); res.destroy(); }
        else chunks.push(c);
      });
      res.on("end", () => { ended = true; done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), mark }); });
      res.on("aborted", () => done({ error: failure("ECUTOFF") }));
      res.on("close", () => { if (!ended) done({ error: failure("ECUTOFF") }); });
      res.on("error", (error) => done({ error }));
    };
    timer = setTimeout(() => done({ error: failure("ETIMEDOUT") }), Math.max(1, Math.min(PROBE_MS, deadline - Date.now())));
    try {
      const lookup = fencedLookup(testResolver, { publicOnly: true });
      req = via
        ? httpRequest({ host: via.hostname, port: via.port, path, method: "GET", headers, agent: false }, onRes)
        : httpsRequest({ host, servername: host, port: 443, path, method: "GET", headers, agent: false, lookup: lookup as any }, onRes);
      req.on("error", (error) => done({ error }));
      req.end();
    } catch (error) { done({ error }); }
  });
}

const NO_DNS = "That name doesn’t point anywhere yet. Make the DNS record, wait a few minutes, then check again.";
const FENCED = "That name points at an address that isn’t on the public internet, so this OS won’t call it.";
const NO_ANSWER = "Nothing answered at that name. Check that the edge server is running and has this name in its settings.";
const SLOW = "That name took too long to answer. Check that the edge server is running, then check again.";
const BROKEN = "The name answered, but the answer was cut off or far too long. Check the edge server’s settings for this name.";
const CERT = "The name answered, but its https certificate isn’t right yet. The edge server gets one by itself a minute or two after the name points at it.";
const NOT_PASSED = "The name answers, but it doesn’t pass sharing through to this OS yet. Check the edge server’s settings for this name.";
const NOT_US = "The name answers, but not as this OS.";
const NOT_ALL = (what: string) => `The name passes this OS’s check, but ${what} didn’t reach this OS. The edge server has to pass both share links and the project bridge. Check its settings for this name.`;
const EXPOSED = "This name reaches more of your OS than sharing: its sign-in page, home page or data came through. Set the edge server to pass only share links and the project bridge, then check again.";
const UNSURE = (what: string) => what === "the home page"
  ? "The home page didn’t come back whole from the edge server, so it isn’t certain that only sharing gets through. The edge server can show a page of its own there or turn it away, but it has to answer it itself. Check its settings, then check again."
  : `${what.charAt(0).toUpperCase()}${what.slice(1)} didn’t come back as a clear “not here” from the edge server, so it isn’t certain that only sharing gets through. Set the edge server to turn everything but share links and the project bridge away, then check again.`;
function whyNot(error: unknown): string {
  if (error instanceof FenceError || (error as { code?: string })?.code === "EFENCE") return FENCED;
  const code = String((error as { code?: string })?.code ?? "");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ENODATA") return NO_DNS;
  if (code === "ETIMEDOUT") return SLOW;
  if (code === "ETOOBIG" || code === "ECUTOFF") return BROKEN;
  if (/CERT|TLS|SSL|EPROTO|ALTNAME|SELF_SIGNED|UNABLE_TO/i.test(code)) return CERT;
  return NO_ANSWER;
}
/** The rest of the OS the check makes sure stays out, in plain words. `strict`: it must be a complete 404 from the edge.
 *  The home page isn't: the edge may answer it with a site of the owner's own, so a complete answer of
 *  any kind that never reached this OS passes. */
const CLOSED: { path: string; what: string; strict: boolean }[] = [
  { path: "/os/login", what: "the sign-in page", strict: true },
  { path: "/", what: "the home page", strict: false },
  { path: "/os/api/me", what: "the OS’s own data", strict: true },
];

// ── the config file ──
const CHANGED = "This OS’s settings file was changed by hand since the OS started, so nothing was saved. Restart the OS, then try again.";
/** The private folder, made if it isn't there: refused when it's a link, not a folder, or someone else's. */
function privateFolder(): string {
  try { mkdirSync(PRIVATE, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  const st = lstatSync(PRIVATE);
  if (st.isSymbolicLink() || !st.isDirectory() || (typeof process.getuid === "function" && st.uid !== process.getuid())) throw new Error("not private");
  if ((st.mode & 0o777) !== 0o700) chmodSync(PRIVATE, 0o700);
  return PRIVATE;
}
/** fsync a folder, so a rename in it is on the disk. */
function syncFolder(path: string) {
  const fd = openSync(path, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
/** Writes `projects.shareAddresses` into the config file. Refused when the file's real path or its address fields aren't
 *  what this OS loaded (someone edited it by hand: their change would be lost). Then a dated backup into the private
 *  folder (600, synced), a new file written whole beside it (synced, the old one's mode) and renamed over the config, and
 *  both folders synced. Every other key stays as it was. */
function writeConfig(next: Saved[]) {
  let real: string;
  try { real = realpathSync(CONFIG_PATH); } catch { throw bad("This OS’s settings file couldn’t be found, so nothing was saved.", 500); }
  if (!loaded.real || real !== loaded.real) throw bad(CHANGED, 409);
  let text: string, data: any;
  try { text = readFileSync(real, "utf8"); data = JSON.parse(text); } catch { throw bad("This OS’s settings file couldn’t be read, so nothing was saved.", 500); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw bad("This OS’s settings file couldn’t be read, so nothing was saved.", 500);
  if (fieldsOf(data) !== loaded.fields) throw bad(CHANGED, 409);
  if (!data.projects || typeof data.projects !== "object" || Array.isArray(data.projects)) data.projects = {};
  if (next.length) data.projects.shareAddresses = next.map((x) => (x.label ? { url: x.url, label: x.label } : { url: x.url }));
  else delete data.projects.shareAddresses;
  const indent = /\n(\t+)"/.exec(text)?.[1] ?? /\n( +)"/.exec(text)?.[1] ?? 2;
  const out = JSON.stringify(data, null, indent) + (text.endsWith("\n") ? "\n" : "");
  const mode = statSync(real).mode & 0o777;
  let folder: string;
  try { folder = privateFolder(); } catch { throw bad("A backup of this OS’s settings file couldn’t be made, so nothing was saved.", 500); }
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
  const name = basename(real);
  let backup = join(folder, `${name}.bak-${stamp}`);
  for (let n = 2; ; n++) {
    try {
      copyFileSync(real, backup, constants.COPYFILE_EXCL);
      chmodSync(backup, 0o600);
      const fd = openSync(backup, constants.O_RDONLY);
      try { fsyncSync(fd); } finally { closeSync(fd); }
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || n > 50) throw bad("A backup of this OS’s settings file couldn’t be made, so nothing was saved.", 500);
      backup = join(folder, `${name}.bak-${stamp}-${n}`);
    }
  }
  const temp = join(folder, `${name}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const fd = openSync(temp, "wx", 0o600);
    try { writeFileSync(fd, out); fchmodSync(fd, mode); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, real);
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* keep the first error */ }
    throw bad("This OS’s settings file couldn’t be saved. Nothing changed.", 500);
  }
  try { syncFolder(folder); syncFolder(dirname(real)); } catch { /* written and renamed; the disk catches up by itself */ }
  loaded.fields = fieldsOf(data);
}

// ── Check it ──
let running: string | null = null; // the name being checked
const recent: number[] = [];

export async function check(input: unknown): Promise<ShareCheckResult> {
  const v = (input && typeof input === "object" ? input : {}) as { name?: unknown; label?: unknown };
  const host = readShareName(v.name);
  if (!host) throw bad("Type the address like projects.example.com: no https://, no slashes, no port, no IP address.");
  // a name set aside for site previews (projects.siteAddresses) runs sites and nothing else: it can't also share projects
  // (and one under the same domain as the previews would make them neighbours of a share page: the start's own rule)
  const clashes = config.projects.siteAddresses.map((address) => siteAddressClash(address, host, config.projects.siteSameDomain));
  if (clashes.includes("fits")) throw bad("That address is set aside for site previews on this OS. Pick another name for sharing.");
  if (clashes.includes("neighbour")) throw bad("That address is under the same domain as this OS’s site previews. Site previews need a domain of their own: pick a name for sharing under another domain.");
  const label = readShareLabel(v.label);
  const known = entries().find((e) => nameOf(e.origin) === host);
  if (!known && entries().length >= SHARE_ADDRESSES_MAX) throw bad(`This OS has ${SHARE_ADDRESSES_MAX} addresses, the most it keeps. Remove one first.`);
  if (running) throw bad("A check is already running. Wait for it to finish.", 409);
  const now = Date.now();
  while (recent.length && recent[0] <= now - RATE_WINDOW_MS) recent.shift();
  if (recent.length >= rateMax()) throw bad("That’s a lot of checks in a few minutes. Wait a little, then try again.", 429);
  recent.push(now);
  running = host;
  const answer = randomBytes(24).toString("hex"), code = randomBytes(16).toString("hex");
  const p: Pending = { code: Buffer.from(code), answer, key: randomBytes(32), expires: now + PENDING_MS, leaked: false, nonces: new Map() };
  pending.set(host, p);
  const deadline = now + checkMs();
  const checked: string[] = [];
  const r: { state: AddressState; why: string | null } = { state: "working", why: null };
  let passesAi: boolean | undefined;
  const fail = (s: AddressState, w: string) => { r.state = s; r.why = w; };
  try {
    // 1. the one-time code, answered only by this OS
    const proof = await get(host, CHECK_PATH + code, deadline, PROOF_MAX, p);
    if ("error" in proof) fail("unreachable", whyNot(proof.error));
    else {
      let said: unknown = null;
      try { said = JSON.parse(proof.body)?.answer; } catch { /* not ours */ }
      const ours = typeof said === "string" && /^[a-f0-9]{48}$/.test(said) && timingSafeEqual(Buffer.from(said), Buffer.from(answer));
      if (ours && proof.status === 200) checked.push("The check code came back from this OS.");
      else fail("unreachable", proof.status === 404 ? NOT_PASSED : NOT_US);
    }
    // 2. the routes people really use: a share link and the bridge, each known as this OS's own answer by its mark
    if (r.state === "working") {
      for (const [path, what] of [[`/share/p/${randomBytes(16).toString("hex")}`, "share links"], ["/os/api/bridge/v1/project", "the project bridge"]] as const) {
        const got = await get(host, path, deadline, PAGE_MAX, p);
        const mine = !("error" in got) && !!got.mark && /^[a-f0-9]{32}$/.test(got.mark) && timingSafeEqual(Buffer.from(got.mark), Buffer.from(markFor(p, path)));
        if ("error" in got) { fail("unreachable", whyNot(got.error)); break; }
        if (!mine || got.status >= 500 || (got.status >= 300 && got.status < 400)) { fail("unreachable", NOT_ALL(what)); break; }
        checked.push(`${what === "share links" ? "Share links" : "The project bridge"} reached this OS.`);
      }
    }
    // and a shared project opened in ChatGPT or Claude (server/project-ai.ts): said, never held against the address. Each
    // of its doors has to come back as this OS's own answer
    if (r.state === "working" && features.on("projectAi")) {
      passesAi = true;
      for (const path of [`/ai/p/${randomBytes(10).toString("hex")}`, `/.well-known/oauth-protected-resource/ai/p/${randomBytes(10).toString("hex")}`, "/.well-known/oauth-authorization-server/ai", "/ai/oauth/authorize"]) {
        const got = await get(host, path, deadline, PAGE_MAX, p);
        if ("error" in got || !got.mark || got.mark !== markFor(p, path)) { passesAi = false; break; }
      }
      checked.push(passesAi ? "ChatGPT and Claude can reach shared projects." : "ChatGPT and Claude can’t reach shared projects on this address yet.");
    }
    // 3. the rest of the OS must stay out: none of it arriving here; the sign-in page and the data each a complete "not
    //    found" from the edge, the home page any complete answer of the edge's own
    if (r.state === "working") {
      let unsure: string | null = null;
      for (const { path, what, strict } of CLOSED) {
        const got = await get(host, path, deadline, PAGE_MAX, p);
        if ("error" in got || got.mark || (strict && got.status !== 404)) { unsure ??= what; continue; }
        const What = `${what.charAt(0).toUpperCase()}${what.slice(1)}`;
        checked.push(strict || got.status === 404 ? `${What} stayed closed.` : `${What} didn’t reach this OS (the edge server answers it itself).`);
      }
      if (p.leaked) fail("exposed", EXPOSED);
      else if (unsure) fail("unconfirmed", UNSURE(unsure));
    }
  } finally {
    pending.delete(host);
    for (const n of p.nonces.keys()) nonces.delete(n);
    running = null;
  }
  const { state, why } = r;
  const status = readStatus();
  status[host] = { state, at: new Date().toISOString(), why, ...(passesAi !== undefined && { ai: passesAi }) };
  let saveNew = false, message: string;
  if (state === "working") {
    const origin = `https://${host}`;
    const labelChanged = !!label && label !== (known?.label ?? "");
    if (!known || labelChanged) {
      const next = saved.filter((x) => x.url !== origin);
      const at = saved.findIndex((x) => x.url === origin);
      const entry = { url: origin, label: label || (known?.label ?? "") };
      if (at >= 0) next.splice(at, 0, entry); else next.push(entry);
      writeConfig(next); // throws in plain words before anything here changes
      saved = next;
      saveNew = true;
    }
    message = known ? (labelChanged ? `Working. Its name here is now ${label}.` : "Working.") : `Saved. Share links and connect codes can use ${origin} now.`;
  } else message = why ?? NO_ANSWER;
  // a name that wasn't saved keeps no status
  if (entries().some((e) => nameOf(e.origin) === host) && !writeStatus(status)) message = `${message} ${NOT_KEPT}`;
  return { ...list(), host, state, saved: saveNew, message, checked };
}

/** Takes an address Settings added off the list (the setup's own stays; one being checked waits for the check). Projects
 *  that used it go back to the default. */
export function remove(hostInput: unknown): ShareAddressList {
  const host = typeof hostInput === "string" ? hostText(hostInput) : null;
  const entry = host ? entries().find((e) => nameOf(e.origin) === host) : undefined;
  if (!host || !entry) throw bad("That address isn’t on this OS any more.", 404);
  if (entry.setup) throw bad("This address came with the OS’s setup. It can’t be taken off here.", 409);
  if (running === host) throw bad("That address is being checked right now. Wait for the check to finish, then remove it.", 409);
  const next = saved.filter((x) => x.url !== entry.origin);
  writeConfig(next);
  saved = next;
  const status = readStatus();
  delete status[host];
  remembered.delete(host);
  writeStatus(status);
  return list();
}

/** For the tests: forget the rate count. */
export const resetForTests = () => { recent.length = 0; };
/** For the tests: the status this OS worked out, forgotten (as after a restart). */
export const forgetForTests = () => { if (testing()) remembered.clear(); };
