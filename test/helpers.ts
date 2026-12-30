// Runs the real server (node server/index.ts) against a throwaway config, data dir, library and content roots.
import "./own-data.ts"; // first: where this test's own copy of the OS's modules keeps its data
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomInt } from "node:crypto";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { ADDON_DEFS } from "../addons/defs.ts";
import { CONFIG as BRUCE_CONFIG } from "./bruce-instance.ts";
import { clockChild } from "./clock.ts";

const REPO = resolve(import.meta.dirname, "..");
const SIGNIN_STAND_IN = join(import.meta.dirname, "fixtures", "fake-signin-cli.mjs");
const GH_STAND_IN = join(import.meta.dirname, "fixtures", "fake-gh.mjs");
/** The switches the add-ons on this branch bring (addons/defs.ts). A core test leaves them out, so it holds on main, on a
 *  branch with add-ons, and on main once they've gone; each add-on's own tests cover its switches. */
export const ADDON_FEATURES = new Set<string>((ADDON_DEFS as readonly { features?: readonly { id: string }[] }[]).flatMap((a) => (a.features ?? []).map((f) => f.id)));
export const coreOnly = <T extends string>(keys: readonly T[]): T[] => keys.filter((k) => !ADDON_FEATURES.has(k));
/** The background loops the add-ons on this branch start (addons/defs.ts `loops`). */
export const ADDON_LOOPS = new Set<string>((ADDON_DEFS as readonly { loops?: readonly string[] }[]).flatMap((a) => a.loops ?? []));
/** The notification categories the add-ons on this branch bring (addons/defs.ts `notify`). */
export const ADDON_NOTIFY = new Set<string>((ADDON_DEFS as readonly { notify?: Record<string, unknown> }[]).flatMap((a) => Object.keys(a.notify ?? {})));
/** The owner's own OS, as his config says who it is (plan Phase E: an OS with no instance block is a plain one, nobody's). */
export const BRUCE_INSTANCE = BRUCE_CONFIG;
export const TOKEN = "test-token-" + "x".repeat(24);
export const AGENT_KEY = "mira-key-" + "k".repeat(30);

// A port for an OS a test starts a moment from now. Never one the machine hands out by itself (listen(0), and every
// outgoing connection, draw from 32768-60999 on Linux and 49152-65535 on a Mac): between asking for such a port and the
// OS listening on it, something else on a busy machine can be given the same one, and the test then talks to that
// instead (once in 3,771 tests).
// So: a random port below those ranges that nothing listens on, never handed out twice by one test process, nor by two
// running side by side: a port is claimed with a file (made only if it isn't there) until its process ends. Without it, two
// test files could pick the same one before either listened, and one's texts went to the other's phone door (2026-12-24: a
// START that "didn't lift" a STOP, once in a whole suite).
const PORT_FROM = 20000, PORT_TO = 32768, handed = new Set<number>();
const canListen = (port: number) => new Promise<boolean>((res) => {
  const s = createServer();
  s.once("error", () => res(false));
  s.listen(port, "127.0.0.1", () => s.close(() => res(true)));
});
const CLAIMS = join(tmpdir(), `bwos-test-ports-${process.getuid?.() ?? 0}`);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; } };
let claiming = false;
/** Take a port for this process until it ends; false when another live one has it. */
export function claimPort(port: number): boolean {
  if (!claiming) {
    claiming = true;
    mkdirSync(CLAIMS, { recursive: true, mode: 0o700 });
    // what a stopped run left behind: an hour old, and its process gone
    for (const f of readdirSync(CLAIMS)) try {
      const file = join(CLAIMS, f);
      if (Date.now() - statSync(file).mtimeMs > 3_600_000 && !alive(Number(readFileSync(file, "utf8")))) rmSync(file, { force: true });
    } catch { /* another test file cleared it first */ }
    process.on("exit", () => { for (const p of claimed) rmSync(join(CLAIMS, String(p)), { force: true }); });
  }
  try { writeFileSync(join(CLAIMS, String(port)), String(process.pid), { flag: "wx" }); }
  catch (e: any) { if (e?.code === "EEXIST") return false; throw e; }
  claimed.add(port);
  return true;
}
const claimed = new Set<number>();
export async function freePort(): Promise<number> {
  for (let i = 0; i < 500; i++) {
    const port = PORT_FROM + randomInt(PORT_TO - PORT_FROM);
    if (handed.has(port) || !claimPort(port) || !(await canListen(port))) continue;
    handed.add(port);
    return port;
  }
  throw new Error(`No free port between ${PORT_FROM} and ${PORT_TO} for a test OS.`);
}

export async function sandbox(parent = tmpdir()) {
  const dir = mkdtempSync(join(parent, "bwos-content-"));
  const port = await freePort();
  const yt = join(dir, "nas", "channels", "bruceworks-ai", "projects");
  mkdirSync(yt, { recursive: true });
  mkdirSync(join(dir, "library", "Inbox", "Bruce"), { recursive: true });
  const cfg = {
    // The owner's own OS, as his config says it (plan Phase E: no instance block is a plain OS now, nobody's). A test of
    // another person's OS sets its own instance block, which replaces this one, stock flag and all.
    instance: BRUCE_INSTANCE,
    host: "127.0.0.1", port, auth: { token: "" }, terminals: false, workspaces: [],
    mira: { exec: "local", ssh: "", missionControl: "http://127.0.0.1:9", financeOS: "" },
    library: { root: join(dir, "library"), inboxes: ["Bruce"], projects: [], sources: [] },
    studio: { model: "", maxConcurrent: 1, saveTo: "Inbox/Studio" },
    // (the owner's numbers, as his config gives them: the core's own default is INV / Q)
    finance: { db: join(dir, "finance.sqlite"), invoiceDir: join(dir, "invoices"), invoicePrefix: "BW-INV", quotePrefix: "BW-Q" },
    sites: join(REPO, "test", "fixtures", "sites.json"),
    content: {
      roots: [
        { id: "yt", name: "YouTube · test", path: yt },
        { id: "offline", name: "Unmounted NAS", path: join(dir, "not-mounted", "projects") },
      ],
      maxUploadGB: 1,
      digest: { dir: join(dir, "digest") },
    },
    office: { timestampUrl: "off" }, // (no time server in tests unless a test sets its stand-in: never DigiCert)
  };
  writeFileSync(join(dir, "config.json"), JSON.stringify(cfg));
  return { dir, port, yt, library: join(dir, "library"), base: `http://127.0.0.1:${port}` };
}

export type Box = Awaited<ReturnType<typeof sandbox>>;

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Boot takes about 3 s, but over 10 s on a Mac at load 150 (2026-10-13), so start() waits on the server itself: its health
// check answering, or the process ending. The deadline only catches a server that hangs; it's far above any real boot.
const BOOT_DEADLINE_MS = 120_000;

/** The home folder and the Hermes home of a throwaway OS: inside its own sandbox, never this machine's. */
export const homes = (box: Pick<Box, "dir">) => ({ HOME: join(box.dir, "home"), BWOS_HERMES_HOME: join(box.dir, "home", ".hermes") });
/** Hermes's own command: none, so a throwaway OS never starts the one this machine has. Started under a made-up home, the
 *  real one installed itself there (1.5 GB a test, still going after the test had cleaned up) and rewrote the machine's
 *  own `hermes` command to run from that folder (2026-12-27, the owner's Mac). A test about Hermes passes its own stand-in. */
const noHermes = (box: Pick<Box, "dir">) => ({ BWOS_HERMES_CLI: join(box.dir, "no-hermes") });
/** Basic tool, temp and locale settings for a throwaway OS, with the sandbox's own homes.
 *  EVERY test and script that starts an OS goes through `start`, which
 *  uses this, so none can read or write the real home folder or the real Hermes home by forgetting to say so. A test
 *  that wants another made-up home passes its own `HOME` / `BWOS_HERMES_HOME` (under `box.dir`). */
export function sandboxEnv(box: Pick<Box, "dir">): NodeJS.ProcessEnv {
  const own: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "LC_CTYPE", "TZ"]) {
    const value = process.env[key];
    if (value !== undefined) own[key] = value;
  }
  const made = homes(box);
  // private (700), as a real home is: a umask of 002 (Ubuntu's default) would leave it writable by the group
  mkdirSync(made.BWOS_HERMES_HOME, { recursive: true, mode: 0o700 });
  return { ...own, ...made, ...noHermes(box) };
}

/** The OS's data folder, private (700) as server/start.ts and install.sh make it, if it isn't there yet: under a umask
 *  of 002 (Ubuntu's default) the server's modules would make it writable by the group, and the Catalog refuses to
 *  stage add-on changes under a folder like that. One a test made already, or a data folder of its own, is left alone. */
function makeData(box: Pick<Box, "dir">, env: NodeJS.ProcessEnv = {}) {
  if ("BWOS_DATA" in env) return;
  const data = join(box.dir, "data");
  try { lstatSync(data); } catch { mkdirSync(data, { recursive: true, mode: 0o700 }); }
}

/** The OS's own folder as far as its change lock goes (server/catalog-txn.ts, BWOS_CATALOG_REPO_ROOT): one per sandbox,
 *  as every real OS has a folder of its own. Left as this checkout, every test's OS would share one lock, and a save of
 *  a switch or a look in one test was turned away (a 409 at once: server/data-change.ts never waits) whenever another
 *  test's OS held it for a moment. A test of the Catalog's own folder passes its own, or starts a copy of an OS (whose
 *  folder is its own already). */
function osFolder(box: Pick<Box, "dir">, env: NodeJS.ProcessEnv, repo = REPO): NodeJS.ProcessEnv {
  if ("BWOS_CATALOG_REPO_ROOT" in env || resolve(repo) !== REPO) return {};
  const dir = join(box.dir, "os-folder");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return { BWOS_CATALOG_REPO_ROOT: dir };
}

/** For a test that loads the OS's modules into its own process instead of starting an OS: the sandbox's config,
 *  data and homes, set before the first module is imported. */
export function useSandbox(box: Pick<Box, "dir">) {
  Object.assign(process.env, { ...homes(box), ...noHermes(box), BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data"), NODE_ENV: "test", ...osFolder(box, process.env) });
  mkdirSync(homes(box).BWOS_HERMES_HOME, { recursive: true, mode: 0o700 });
  makeData(box);
}

/** `repo`: another checkout's server to run instead of this one (a test of an older OS against this one). `entry`: the
 *  file to start (server/start.ts is how every launcher starts the OS: an interrupted Catalog add-on change is put back
 *  before the server loads; server/index.ts, the default here, is the server alone). */
export async function start(box: Box, env: NodeJS.ProcessEnv = {}, repo = REPO, entry = "server/index.ts"): Promise<ChildProcess> {
  makeData(box, env);
  // a test process on the test clock (test/clock.ts) starts its OS on the same clock
  const clock = clockChild();
  const child = spawn(process.execPath, [...clock.args, entry], {
    cwd: repo,
    env: { ...sandboxEnv(box), BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data"), BWOS_TOKEN: TOKEN, BWOS_AGENT_KEYS: `mira:${AGENT_KEY}`, NODE_ENV: "test",
      // Book a call with the owner: a closed port, so no test ever reaches the owner's real calendar (test/fake-cal.ts stands in)
      BWOS_BOOKING_URL: "http://127.0.0.1:9",
      // Music's Shazam check off and its song lengths at a closed port, so no test asks Shazam or Deezer (music-check tests set their stand-ins)
      BWOS_SHAZAM: "off", BWOS_DEEZER: "http://127.0.0.1:9",
      // the business line: no Twilio keys and a closed port, so no test ever reaches Twilio (test/fake-twilio.ts stands in)
      TWILIO_ACCOUNT_SID: "", TWILIO_AUTH_TOKEN: "", BWOS_TWILIO_API: "http://127.0.0.1:9",
      // Claude Code and Codex: the sign-in stand-in, answering "signed in" (its folder is empty), never this machine's own
      // CLIs. Run under the made-up home, the real ones said "signed out" and the OS put two "… is signed out" notices over
      // the top of every page (2026-12-05: on Mira they sat on the tabs, and taps and long presses landed on them). A test
      // about sign-ins, or one that wants a CLI missing, passes its own (or undefined).
      BWOS_CLAUDE_BIN: SIGNIN_STAND_IN, BWOS_CODEX_BIN: SIGNIN_STAND_IN, FAKE_SIGNIN_DIR: join(box.dir, "fake-signin"), CODEX_HOME: join(box.dir, "no-codex-home"),
      // GitHub's gh (project repo invites, server/project-repo.ts): the stand-in, answering "not signed in", never this
      // machine's own gh and never GitHub. A test about invites passes FAKE_GH_DIR (and FAKE_GH_LOG) to make it answer.
      BWOS_GH_BIN: GH_STAND_IN,
      ...osFolder(box, env, repo), ...clock.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout!.on("data", (d) => (log += d));
  child.stderr!.on("data", (d) => (log += d));
  (child as any).bwosLog = () => log;
  let exited = false;
  const exit = new Promise<void>((r) => {
    const done = () => { exited = true; r(); };
    child.once("exit", done);
    // a spawn that failed (EAGAIN on a busy machine) says so with "error" and an exit code, and never "exit"
    child.on("error", (e) => { log += `${e}\n`; if (child.exitCode !== null) done(); });
  });
  // "close" comes once its output has all been read; bounded, since something the server started could hold the pipes open
  const closed = new Promise<void>((r) => child.once("close", () => r()));
  const fail = async (why: string) => {
    if (!exited) child.kill("SIGKILL"); // a hung server can't run its SIGTERM handler
    await exit;
    await Promise.race([closed, tick(2000)]);
    return new Error(`${why}:\n${log}`);
  };
  const until = Date.now() + BOOT_DEADLINE_MS;
  while (!exited && Date.now() < until) {
    let r: Response | undefined;
    try { r = await fetch(`${box.base}/os/api/health`, { headers: { cookie: `bwos=${TOKEN}` }, signal: AbortSignal.timeout(Math.max(1, until - Date.now())) }); } catch {}
    if (r?.ok) return child;
    // it only listens once it's set up, so any other answer is final
    if (r) throw await fail(`server answered its health check with ${r.status} ${await r.text().catch(() => "")}`);
    await Promise.race([exit, tick(100)]);
  }
  if (exited) throw await fail(`server exited (${child.exitCode ?? child.signalCode})`);
  throw await fail(`server didn't start in ${BOOT_DEADLINE_MS / 1000} s`);
}
/** Everything the server has printed so far (stdout + stderr). */
export const logOf = (child: ChildProcess): string => (child as any).bwosLog?.() ?? "";
/** Change the sandbox's config before the server starts. */
export function configure(box: Box, change: (cfg: any) => void) {
  const file = join(box.dir, "config.json"), cfg = JSON.parse(readFileSync(file, "utf8"));
  change(cfg);
  writeFileSync(file, JSON.stringify(cfg));
}
/** A stand-in for the built UI (dist/): the repo's own index.html, manifest and icons, so the server serves the shell in tests. */
export function fakeDist(box: Box) {
  const dist = join(box.dir, "dist");
  mkdirSync(join(dist, "icons"), { recursive: true });
  writeFileSync(join(dist, "index.html"), readFileSync(join(REPO, "index.html"), "utf8").replace("</head>", '    <link rel="stylesheet" crossorigin href="/assets/index-test.css">\n  </head>'));
  for (const f of ["manifest.webmanifest", "icons/icon-192.png", "icons/favicon.svg", "icons/apple-touch-icon.png"]) cpSync(join(REPO, "public", f), join(dist, f));
  return dist;
}
export async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return; // killed by a signal, "exit" has been and gone
  const done = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await done;
}

// The owner in the browser (login cookie)
export function client(box: Box) {
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(box.base + path, {
      method, headers: { cookie: `bwos=${TOKEN}`, ...(body !== undefined && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body),
    });
    const text = await r.text();
    let data: any = text;
    try { data = JSON.parse(text); } catch {}
    return { status: r.status, data, headers: r.headers };
  };
  return {
    get: (p: string) => call("GET", p), post: (p: string, b?: unknown) => call("POST", p, b ?? {}),
    put: (p: string, b: unknown, h?: Record<string, string>) => call("PUT", p, b, h), patch: (p: string, b: unknown) => call("PATCH", p, b),
    del: (p: string) => call("DELETE", p), raw: call,
  };
}
