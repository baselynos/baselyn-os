// A throwaway OS with made-up data and one paired test phone, for a phone page's test and for
// `node scripts/phone-page.ts <area>` (which prints the page the phone would get). Each area keeps its made-up data
// in test/phone-pages/<area>.ts as `export const demo: Demo`, so its test and the script show the same thing.
// The made-up data, the OS and the checks all read the test clock (test/clock.ts), so "today" is one day for all three.
import "../clock-on.ts";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectLocal } from "../../server/app-line/local.ts";
import type { Area, FileRef, Methods, PageAct, PageBlock, PageDoc } from "../../server/app-line/protocol/messages.ts";
import { client, configure, sandbox, start, stop, type Box } from "../helpers.ts";
import { CLOCK_ZONES, TEST_ZONE } from "../clock.ts";

export type Demo = {
  /** Change the sandbox's config before the OS starts (switches, a made-up crew, folders under `box.dir`). */
  config?: (cfg: any, box: Box) => void;
  /** Write the made-up data the page reads, before the OS starts. */
  seed?: (box: Box) => void | Promise<void>;
  /** Extra environment for the OS (stand-ins for outside services; never a real address or key). */
  env?: (box: Box) => NodeJS.ProcessEnv;
  /** Release resources opened when seeding, even if the OS failed to start. */
  cleanup?: (box: Box) => void | Promise<void>;
  /** Once the OS is up, before any phone is paired (to look at an OS no phone has touched yet). */
  started?: (box: Box, owner: ReturnType<typeof client>) => void | Promise<void>;
};
export type PageAsk = { path?: string; q?: string; cursor?: string; act?: PageAct; can?: string[] };

const API = "/os/api/app-line", LOCAL_KEY = "47".repeat(32);

export async function phone(demo: Demo = {}) {
  const box = await sandbox(), owner = client(box), socket = join(box.dir, "data", "app-line", "sockets", "os.sock");
  let server: Awaited<ReturnType<typeof start>> | undefined;
  let line!: Awaited<ReturnType<typeof link>>;
  const hellos: (() => Promise<void>)[] = [];
  async function cleanup() {
    line?.ws.terminate();
    const force = server && setTimeout(() => server?.kill("SIGKILL"), 2000).unref();
    try {
      try { if (server) await stop(server); }
      finally { await demo.cleanup?.(box); }
    } finally {
      clearTimeout(force);
      // a helper the OS started can still be writing its last file under hermes/ for a moment after the OS exits
      // (ENOTEMPTY, seen 2026-11-27 in the full run): retry the removal rather than fail a test that passed
      rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
  try {
    // privateSocketPath in server/app-line/local.ts limits paths to 100 bytes.
    if (Buffer.byteLength(socket) > 100) throw new Error("The phone test socket path is too long. Use a shorter TMPDIR.");
    rmdirSync(join(box.library, "Inbox", "Bruce")); // the generic OS fixture starts with a different owner
    let zone = TEST_ZONE;
    configure(box, (cfg) => {
      cfg.instance = { product: "Sample OS", owner: "Alex" };
      cfg.library.inboxes = ["Alex"];
      cfg.features = { appLine: true };
      cfg.jot = { timezone: zone };
      demo.config?.(cfg, box);
      zone = cfg.jot?.timezone ?? zone;
    });
    // (the test clock keeps clear of midnight in its own zones only)
    if (!CLOCK_ZONES.includes(zone)) throw new Error(`A phone test's OS runs in one of ${CLOCK_ZONES.join(", ")} (test/clock.ts), not ${zone}`);
    await demo.seed?.(box);
    // Stand-ins that list nothing keep Schedules away from this computer's timers and crontab.
    const bin = join(box.dir, "bin");
    mkdirSync(bin, { recursive: true });
    for (const tool of ["systemctl", "crontab"]) if (!existsSync(join(bin, tool))) writeFileSync(join(bin, tool), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const env = { BWOS_APP_LINE_DEV: "1", BWOS_APP_LINE_LOCAL_KEY: LOCAL_KEY, PATH: `${bin}:${process.env.PATH}`, ...demo.env?.(box) };
    server = await start(box, env);
    await demo.started?.(box, owner);
    // The OS takes one connection on its private socket, and every phone's frames go over it.
    line = await link();
    const first = await pair("Test phone");
    return {
      box, owner, ...first,
      /** A second (third, …) paired phone on the same OS. */
      another: (name = "Another phone", platform: Methods["boot"]["p"]["platform"] = "ios") => pair(name, platform),
      /** Every phone on the line goes away in the middle of whatever it asked for: the connection is cut. */
      hangUp: () => line.ws.terminate(),
      /** A new connection after `hangUp`. The phones already paired are on it again (each says hello, as the app does). */
      async redial() { line = await link(); for (const hello of hellos) await hello(); },
      /** The OS stops and starts again on the same data (what it kept only in memory is gone), and every phone already
       *  paired says hello on the new connection, as the app does. */
      async restart() {
        line.ws.terminate();
        if (server) await stop(server);
        server = await start(box, env);
        line = await link();
        for (const hello of hellos) await hello();
      },
      /** The next event the OS sends a phone that `match` picks (talk.changed, rec.changed, …): `{ e, p }`. `device`:
       *  only one sent to that phone (events go to each phone on its own). */
      event: (match: (ev: { e: string; p: any }) => boolean, device?: string) =>
        line.wait((f) => !!f.event && (!device || f.device === device) && match(f.event)).then((f) => f.event as { e: string; p: any }),
      /** Everything the OS has printed so far (its log lines), to check that something never reaches them. */
      log: (): string => (server as any)?.bwosLog?.() ?? "",
      /** Switch an area on or off, as Settings → Features does. */
      async feature(id: string, on: boolean) { const r = await owner.put("/os/api/features", { [id]: on }); if (r.status !== 200) throw new Error(`Could not switch ${id}`); },
      stop: cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
  async function link() {
    let ws!: Awaited<ReturnType<typeof connectLocal>>;
    // (the OS lets go of a cut connection a moment after it is cut)
    for (let tries = 0; ; tries++) {
      try { ws = await connectLocal(socket, API + "/local", "os", LOCAL_KEY); break; }
      catch (error) { if (tries >= 20) throw error; await new Promise((done) => setTimeout(done, 50)); }
    }
    const frames: any[] = [], waiting = new Set<() => void>();
    ws.on("message", (raw) => { frames.push(JSON.parse(raw.toString())); for (const check of waiting) check(); });
    let count = 0;
    const wait = (match: (frame: any) => boolean) => new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(check); reject(new Error("The test OS did not answer in time")); }, 20_000);
      function check() {
        const at = frames.findIndex(match);
        if (at < 0) return;
        clearTimeout(timer); waiting.delete(check); resolve(frames.splice(at, 1)[0]);
      }
      waiting.add(check); check();
    });
    return { ws, wait, next: () => String(++count) };
  }

  /** Pair the way a phone does: a code from Settings, the check number approved by the owner, then boot. */
  async function pair(deviceName: string, platform: Methods["boot"]["p"]["platform"] = "ios") {
    // (whichever connection is the line right now: see `redial`)
    const wait = (match: (frame: any) => boolean) => line.wait(match), next = () => line.next(), ws = { send: (text: string) => line.ws.send(text) };
    const frame = (payload: object) => { const id = next(); ws.send(JSON.stringify({ id, ...payload })); return wait((f) => f.id === id); };
    const deviceKey = generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x!;
    // (the OS makes one pairing code every second and a half at most)
    let issued = (await owner.post(API + "/pair")).data;
    for (let tries = 0; !issued?.pairing && tries < 5; tries++) { await new Promise((done) => setTimeout(done, 800)); issued = (await owner.post(API + "/pair")).data; }
    const { paired } = await frame({ pair: { code: issued.pairing.code, deviceKey, deviceName, platform }, verifiedKey: deviceKey });
    await owner.post(`${API}/waiting/${paired.deviceId}`, { action: "approve", check: paired.check });
    const device: string = paired.deviceId;

    /** One call on the phone line, as the app makes it: `{ ok: true, r }` or `{ ok: false, error: { kind, say } }`. */
    async function call<M extends keyof Methods>(m: M, p: unknown = {}): Promise<{ ok: true; r: Methods[M]["r"] } | { ok: false; error: { kind: string; say: string } }> {
      const id = next();
      ws.send(JSON.stringify({ device, req: { t: "req", id, m, p } }));
      return (await wait((f) => f.res?.id === id)).res;
    }
    const hello = async () => {
      const booted = await call("boot", { protocol: 0, platform, app: "test" });
      if (!booted.ok) throw new Error("The test phone could not connect: " + booted.error.say);
    };
    await hello();
    hellos.push(hello);

    /** One part of a download, as the app asks for it: its bytes and whether it is the last. A refusal throws. */
    async function part(transfer: string, seq: number) {
      const got = await frame({ device, pull: { transfer, seq } });
      if (got.error) throw Object.assign(new Error(got.error.say), { kind: got.error.kind });
      return { bytes: Buffer.from(got.data ?? "", "base64"), last: got.last === true || got.end === true };
    }
    /** A download's bytes, pulled chunk by chunk as the app pulls them. */
    async function pull(transfer: string) {
      const parts: Buffer[] = [];
      for (let seq = 0; seq < 64; seq++) {
        const got = await part(transfer, seq);
        if (got.bytes.length) parts.push(got.bytes);
        if (got.last) break;
      }
      return Buffer.concat(parts);
    }
    return {
      device, call, pull, part,
      /** One frame exactly as the app sends it (an upload's chunk, offset or finish), answered as the OS framed it. */
      frame: (payload: object) => frame({ device, ...payload }),
      /** One part of a download exactly as the OS framed it (`data` and `last`, `end`, or `error`). */
      pullFrame: (transfer: string, seq: number) => frame({ device, pull: { transfer, seq } }),
      /** A random-access read exactly as the OS framed it (`data`, `total` and `last`, or `error`), as the home's
       *  direct route asks for a part of a video. `as`: ask as another device id. */
      rangeFrame: (transfer: string, offset: number, length: number, as = device) => frame({ device: as, range: { transfer, offset, length } }),
      /** The areas the phone lists, and one of them by id. */
      async areas(): Promise<Area[]> {
        const res = await call("os.areas");
        if (!res.ok) throw new Error(res.error.say);
        return res.r.areas;
      },
      /** `os.page`, pulled and parsed. A refusal throws with the plain words, and `.kind` set. */
      async page(area: string, ask: PageAsk = {}): Promise<PageDoc> {
        const res = await call("os.page", { area, ...ask });
        if (!res.ok) throw Object.assign(new Error(res.error.say), { kind: res.error.kind });
        return JSON.parse((await pull((res.r as { transfer: string }).transfer)).toString("utf8"));
      },
      /** Open a file a page sent, as a tap on it does. */
      open: (file: FileRef) => call("files.open", { ref: file.ref }),
    };
  }
}
export type Phone = Awaited<ReturnType<typeof phone>>;

/** The blocks of one kind, for a test to look at. */
export const blocksOf = <K extends PageBlock["kind"]>(page: PageDoc, kind: K) =>
  page.blocks.filter((block): block is Extract<PageBlock, { kind: K }> => block.kind === kind);
/** Every string anywhere in a page (to check that something never shows). */
export function wordsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(wordsOf);
  return value && typeof value === "object" ? Object.values(value).flatMap(wordsOf) : [];
}
