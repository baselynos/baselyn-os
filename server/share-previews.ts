// Small pictures for the share page's file cards (server/project-share.ts): a preview of a shared image and a still from
// a shared video. Made in the background, one at a time, never while a page waits: the page shows a plain card until
// one exists. Only ever started for a file the share link itself just opened (its folder rules checked), and the bytes
// come from that opened descriptor, never by opening the path again.
//
// Decoding happens in a process of its own (server/share-preview-job.ts, the rules in server/share-preview-decode.ts),
// never inside the OS (share page review round 1, 2026-12-09):
//   - on Linux under prlimit: a CPU time cap and no core file for the job, and for ffmpeg (the native decoder a
//     stranger's video reaches) a data cap too; with no prlimit on the machine, no previews are made at all (the cards
//     stay plain). The Node job itself is never under a data cap: V8 counts its up-front reservations against it, and
//     Node 26 can't even start under 512 MB (share-preview-decode.ts jobArgv). Where this OS's user can make a systemd
//     scope (`systemd-run --user --scope`, cgroup v2: a user service, or a login session), the whole job, ffmpeg
//     included, runs in a scope of its own with one hard memory cap for all of it (MemoryMax, no swap); where it can't,
//     the job's own memory is held by Node's heap limit and sharp's pixel cap, and only ffmpeg has a hard one (logged
//     once, so which one runs is known: review round 2)
//   - before the first preview, one self-test job (a probe) runs under the very command the real jobs get: one that
//     can't start turns previews off (plain cards) with one line in the log saying why, instead of every job failing
//     silently. A job that ends without an answer logs one line with the end of what it said on stderr
//   - when the OS stops, every running job's whole process group is killed and the OS waits (2 s at most) until each
//     job has ended, so nothing is left running behind it
//   - one libuv and one libvips thread, a small V8 heap, a bare environment, no stdin
//   - one deadline for the whole job, after which its whole process group (ffmpeg included) is killed
//   - its answer capped in size and checked (a WebP) before anything is kept
// There is no no-network sandbox here: an unprivileged user can't make a network namespace on the machines this runs on
// (Ubuntu turns unprivileged user namespaces off). What stops a file reaching the network or another file is that only
// the containers the page shows are decoded, each named, checked against its own first bytes, and read through the
// `file` protocol alone with QuickTime references off (share-preview-decode.ts).
//
// The cache (data/share-previews/): <key>.webp, <key>.json (a video's length), <key>.fail (a try that failed: not tried
// again for RETRY_MS, then forgotten). A key is the file's real path and its fingerprint as opened (its identity, length,
// modified and changed times: server/files.ts), so a file replaced or changed in place gets a new still, and the
// fingerprint is read again from the descriptor before a still is kept. One limit on entries and bytes covers the whole
// folder, applied after every job (one that failed too); leftover temporary files are cleared.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeSync, type BigIntStats } from "node:fs";
import { join } from "node:path";
import { childEnv } from "./child-env.ts";
import { DATA } from "./config.ts";
import { FFMPEG_UNSTARTABLE, WEBP_MAX, jobArgv, previewKindOf, scopeArgs, type JobAnswer, type JobKind } from "./share-preview-decode.ts";

const JOB = join(import.meta.dirname, "share-preview-job.ts");
const testing = () => process.env.NODE_ENV === "test";
/** One deadline for a whole job (a test run may shorten it). */
const jobSeconds = () => (testing() && Number(process.env.BWOS_SHARE_PREVIEW_SECONDS) > 0 ? Number(process.env.BWOS_SHARE_PREVIEW_SECONDS) : 20);
const QUEUE_MAX = 64, KEEP_ENTRIES = 1500, KEEP_BYTES = 256 * 1024 * 1024, RETRY_MS = 6 * 3600_000, TEMP_MS = 10 * 60_000;
const dir = () => join(DATA, "share-previews");

type PreviewKind = JobKind;
/** What a job is handed: the file as the share link opened it. */
export type OpenedForPreview = { fd: number; real: string; size: number; cacheKey: string; close(): void };

/** The cache name: the file's real path and its fingerprint (server/files.ts openReal's cacheKey). */
const previewKey = (real: string, fingerprint: string) => createHash("sha256").update(`share-preview-v2|${real}|${fingerprint}`).digest("hex");
const fingerprintOf = (st: BigIntStats) => `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
/** The key of a file opened by the share link. */
export const keyOfOpened = (file: { real: string; cacheKey: string }) => previewKey(file.real, file.cacheKey);
/** The key of a file by its path (the page, which hasn't opened it); a file that can't be read has none. */
export function keyOfPath(real: string): string | null {
  try { const st = lstatSync(real, { bigint: true }); return st.isFile() ? previewKey(real, fingerprintOf(st)) : null; } catch { return null; }
}
const webp = (key: string) => join(dir(), `${key}.webp`);
const info = (key: string) => join(dir(), `${key}.json`);
const failed = (key: string) => join(dir(), `${key}.fail`);

/** The preview, if it's made: where it is, its size, and (for a video) how long the video runs. */
export function readyPreview(key: string): { abs: string; size: number; duration: number | null } | null {
  const abs = webp(key);
  let size: number;
  try { const st = lstatSync(abs); if (!st.isFile()) return null; size = st.size; } catch { return null; }
  let duration: number | null = null;
  try { const d = JSON.parse(readFileSync(info(key), "utf8")).duration; if (typeof d === "number" && Number.isFinite(d) && d > 0) duration = d; } catch { /* a picture */ }
  return { abs, size, duration };
}
/** Whether the last try at this key failed within RETRY_MS (an older failure is forgotten, so it's tried again). */
function failedLately(key: string) {
  try {
    if (Date.now() - lstatSync(failed(key)).mtimeMs < RETRY_MS) return true;
    unlinkSync(failed(key));
  } catch { /* never failed, or already forgotten */ }
  return false;
}

// ── Budgets: how many new jobs (each one a process) one link and one visitor may start in an hour ──
// Requests themselves are counted for every share request alike (server/share-limits.ts). Over a job budget nothing
// starts and the page keeps showing a plain card. Sized so a 100-file project gets every preview made within the hour
// even when every visitor looks like one (review round 2).
const JOBS = { window: 3600_000, link: 240, client: 120 };
const seen = new Map<string, number[]>();
function take(key: string, max: number, window: number, now: number, count: boolean) {
  const times = (seen.get(key) ?? []).filter((t) => t > now - window);
  if (times.length >= max) { seen.set(key, times); return false; }
  if (count) times.push(now);
  seen.set(key, times);
  return true;
}
function spend(link: string, client: string) {
  const now = Date.now(), b = JOBS;
  if (seen.size > 20_000) for (const [k, t] of seen) if (!t.some((at) => at > now - JOBS.window)) seen.delete(k);
  const keys = [`job|link|${link}`, `job|client|${link}|${client}`] as const;
  if (!take(keys[0], b.link, b.window, now, false) || !take(keys[1], b.client, b.window, now, false)) return false;
  take(keys[0], b.link, b.window, now, true);
  take(keys[1], b.client, b.window, now, true);
  return true;
}

// ── The queue: one job at a time, in the order asked ──
type Who = { link: string; client: string };
type Job = { key: string; kind: PreviewKind; name: string; open: () => OpenedForPreview };
const queue = new Map<string, Job>();
let runningKey: string | null = null, draining = false;

// ── The self-test: once, before the first preview ──
let health: Promise<boolean> | null = null, off = false;
/** Whether preview jobs start on this machine: a probe job is run once, under the very command the real jobs get. One
 *  that fails turns previews off for as long as the OS runs (plain cards), with one line in the log saying why. */
function ready(): Promise<boolean> {
  return health ??= runJob("probe", "probe", null).then((r) => {
    if (r.answer && "probe" in r.answer) return true;
    off = true;
    console.log(`bwos: share previews off: the preview job can't start on this machine (${r.why}${said(r.stderr, "")}); share pages show plain cards until the OS restarts`);
    return false;
  });
}
/** The end of what a job said on stderr, for one log line: a guest's file name in it replaced, and quoted (escaped). */
function said(stderr: string, name: string) {
  const text = (name ? stderr.split(name).join("<file>") : stderr).trim();
  return text ? `; it said ${JSON.stringify(text)}` : "";
}

/** Ask for a preview; returns at once, true when a job was queued now. Nothing is queued for a key already waiting or
 *  being made, made, failed lately, a full queue, or a link or visitor that has had its share of new jobs. */
export function wantPreview(key: string, name: string, open: () => OpenedForPreview, who: Who): boolean {
  const kind = previewKindOf(name);
  if (off || !kind || queue.has(key) || runningKey === key || queue.size >= QUEUE_MAX || readyPreview(key) || failedLately(key)) return false;
  if (!spend(who.link, who.client)) return false;
  queue.set(key, { key, kind, name, open });
  if (!draining) void drain();
  return true;
}

async function drain() {
  draining = true;
  try {
    if (!(await ready())) { queue.clear(); return; }
    for (let job = queue.values().next().value as Job | undefined; job; job = queue.values().next().value as Job | undefined) {
      queue.delete(job.key);
      runningKey = job.key; // the job keeps its slot while it runs, so a second request can't queue it again
      try { await make(job); } catch { /* the next one goes on */ } finally { runningKey = null; }
      prune();
    }
  } finally { draining = false; }
}

function writeOwn(path: string, data: Buffer | string) {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try { for (let at = 0, b = Buffer.from(data); at < b.length;) at += writeSync(fd, b, at, b.length - at); } finally { closeSync(fd); }
  renameSync(tmp, path);
}
const fail = (key: string) => { try { writeOwn(failed(key), JSON.stringify({ at: new Date().toISOString() })); } catch { /* tried again later */ } };

let ffmpegSaid = false;
async function make(job: Job) {
  let file: OpenedForPreview;
  try { file = job.open(); } catch { return; } // gone, or no longer shared
  try {
    if (keyOfOpened(file) !== job.key) return; // changed since it was asked for: its new key gets its own job
    mkdirSync(dir(), { recursive: true, mode: 0o700 });
    const { answer, why, stderr } = await runJob(job.kind, job.name, file.fd);
    if (!answer) console.log(`bwos: a share preview job ended without an answer (${why}${said(stderr, job.name)})`);
    else if ("refused" in answer && answer.refused === FFMPEG_UNSTARTABLE && !ffmpegSaid) {
      ffmpegSaid = true;
      console.log(`bwos: share previews: ffmpeg couldn't start here, so videos get plain cards${said(stderr, job.name)}`);
    }
    // the file must still be the one the key names (changed in place meanwhile: nothing kept, its new key starts over)
    let now: string;
    try { now = fingerprintOf(fstatSync(file.fd, { bigint: true })); } catch { return; }
    if (now !== file.cacheKey) return;
    const out = answer && "webp" in answer ? Buffer.from(answer.webp, "base64") : null;
    if (!out || !isWebp(out)) return fail(job.key);
    if (answer && "webp" in answer && answer.duration !== null) writeOwn(info(job.key), JSON.stringify({ duration: answer.duration }));
    writeOwn(webp(job.key), out);
  } finally { file.close(); }
}
const isWebp = (b: Buffer) => b.length > 12 && b.length <= WEBP_MAX && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP";

// ── The job's process ──
/** The jobs running now, so a stop of the OS ends each one's whole process group. */
const live = new Set<ReturnType<typeof spawn>>();
const killGroup = (child: ReturnType<typeof spawn>) => {
  try { process.kill(-child.pid!, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
};
/** The OS is stopping: every running job's whole group is killed, and this waits until each job has ended (so it's
 *  reaped), `ms` at most. Its own children (ffmpeg) die with the group. */
export function shutdown(ms = 2000): Promise<void> {
  const waits = [...live].map((child) => new Promise<void>((r) => {
    if (child.exitCode !== null || child.signalCode !== null) return r();
    child.once("exit", () => r());
    killGroup(child);
  }));
  return Promise.race([Promise.all(waits).then(() => undefined), new Promise<void>((r) => setTimeout(r, ms).unref())]);
}
// and if the OS goes without a stop (an error, process.exit), the groups are killed on the way out all the same
process.once("exit", () => { for (const child of live) killGroup(child); });

// systemd-run --user needs the user's runtime folder to find its manager; this is the only thing it adds to the bare
// environment the job gets
const scopeEnv = () => childEnv({ bare: true, extra: { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? (process.getuid ? `/run/user/${process.getuid()}` : undefined) } });
let scopeAt: string | null | undefined;
/** systemd-run, when this OS's user can make a scope with a memory cap on this machine (tried once), else null. */
function systemdScope(): string | null {
  if (scopeAt !== undefined) return scopeAt;
  scopeAt = null;
  if (process.platform === "linux" && !(testing() && process.env.BWOS_SHARE_PREVIEW_SCOPE === "off")) {
    const bin = ["/usr/bin/systemd-run", "/bin/systemd-run"].find((p) => existsSync(p));
    try {
      if (bin && spawnSync(bin, [...scopeArgs(), "true"], { env: scopeEnv(), stdio: "ignore", timeout: 5000 }).status === 0) scopeAt = bin;
    } catch { /* not here */ }
  }
  if (process.platform === "linux") {
    console.log(scopeAt ? "bwos: share previews run in a systemd scope with one memory cap for the whole job (and ffmpeg under prlimit's data cap)"
      : "bwos: share previews run under prlimit only: ffmpeg has a data cap, the job itself Node's heap limit and sharp's pixel cap (this user can't make a systemd scope here)");
  }
  return scopeAt;
}
let prlimitAt: string | null | undefined;
/** prlimit on this machine (util-linux), or null. */
function prlimit(): string | null {
  if (prlimitAt === undefined) prlimitAt = ["/usr/bin/prlimit", "/bin/prlimit", "/usr/sbin/prlimit", "/sbin/prlimit"].find((p) => existsSync(p)) ?? null;
  return prlimitAt;
}
/** The Node a job runs on: this one (a test run may name a stand-in, to see a job that can't start). */
const jobNode = () => (testing() && process.env.BWOS_SHARE_PREVIEW_NODE ? process.env.BWOS_SHARE_PREVIEW_NODE : process.execPath);
/** How the job is started here (share-preview-decode.ts jobArgv): on Linux under prlimit (none there: null, no
 *  previews), inside a systemd scope with one memory cap for the whole job when this user can make one; as it is on a
 *  Mac, which is only ever a development machine and has neither. */
function jobCommand(kind: PreviewKind | "probe", name: string): { bin: string; args: string[]; scoped: boolean } | null {
  const linux = process.platform === "linux";
  const pr = linux ? prlimit() : null, scope = pr ? systemdScope() : null;
  const argv = jobArgv({ node: jobNode(), job: JOB, kind, name, seconds: jobSeconds(), linux, prlimit: pr, scope });
  return argv ? { bin: argv[0], args: argv.slice(1), scoped: Boolean(scope) } : null;
}

/** A job's end: its answer (none: `why` says how it ended instead) and the last STDERR_KEEP bytes it wrote on stderr. */
type JobResult = { answer: JobAnswer | null; why: string; stderr: string };
const STDERR_KEEP = 2048;
function runJob(kind: PreviewKind | "probe", name: string, fd: number | null): Promise<JobResult> {
  const command = jobCommand(kind, name);
  if (!command) return Promise.resolve({ answer: null, why: "prlimit isn't on this machine", stderr: "" });
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command.bin, command.args, {
        stdio: ["ignore", "pipe", "pipe", fd ?? "ignore"], detached: true, // a group of its own, so the deadline kills ffmpeg with it
        // bare: PATH, HOME and LANG only. One libuv and one libvips thread: a preview never needs more, and it keeps a
        // job from taking the machine's cores. NODE_ENV only in a test run, so the job's own child (ffmpeg) is started
        // the way the OS starts its children there (childEnv passes the tests' stand-in settings only in a test run).
        // XDG_RUNTIME_DIR only when it runs in a systemd scope: systemd-run finds the user's manager by it
        env: childEnv({ bare: true, extra: {
          UV_THREADPOOL_SIZE: "1", VIPS_CONCURRENCY: "1", NODE_ENV: testing() ? "test" : undefined,
          XDG_RUNTIME_DIR: command.scoped ? scopeEnv().XDG_RUNTIME_DIR : undefined,
          // (a test run's smaller read budget, share-preview-job.ts READ_BUDGET)
          BWOS_SHARE_READ_MAX: testing() ? process.env.BWOS_SHARE_READ_MAX : undefined,
        } }),
      });
    } catch (e) { return resolve({ answer: null, why: `couldn't be started: ${(e as Error).message}`, stderr: "" }); }
    live.add(child);
    child.once("exit", () => live.delete(child));
    const out: Buffer[] = [];
    let size = 0, settled = false, err = Buffer.alloc(0);
    const done = (answer: JobAnswer | null, why = "") => {
      if (settled) return;
      settled = true; clearTimeout(timer); killGroup(child);
      resolve({ answer, why, stderr: err.toString("utf8").replace(/^\uFFFD+/, "") });
    };
    const timer = setTimeout(() => done(null, `no answer within ${jobSeconds() + 1} s`), jobSeconds() * 1000 + 1000);
    const limit = Math.ceil(WEBP_MAX * 1.4) + 4096;
    child.stdout!.on("data", (d: Buffer) => { size += d.length; if (size > limit) done(null, "its answer was too big"); else out.push(d); });
    // only the end of what it says is kept
    child.stderr!.on("data", (d: Buffer) => { err = Buffer.concat([err, d]); if (err.length > STDERR_KEEP) err = err.subarray(err.length - STDERR_KEEP); });
    child.once("error", (e) => done(null, `couldn't be started: ${e.message}`));
    child.once("close", (code, signal) => {
      const ended = signal ? `ended by ${signal}` : `exited with code ${code}`;
      let answer: unknown;
      try { answer = JSON.parse(Buffer.concat(out).toString("utf8")); } catch { return done(null, `${ended}, no answer`); }
      if (answer && typeof answer === "object") done(answer as JobAnswer); else done(null, `${ended}, no answer`);
    });
  });
}

// ── Housekeeping ──
let clearedTemps = false;
/** The whole folder kept under KEEP_ENTRIES previews and KEEP_BYTES, oldest first; old failure marks and leftover
 *  temporary files go. Run after every job, whatever happened to it. */
function prune() {
  let names: string[];
  try { names = readdirSync(dir()); } catch { return; }
  const now = Date.now(), groups = new Map<string, { at: number; bytes: number; files: string[] }>();
  for (const n of names) {
    let st;
    try { st = lstatSync(join(dir(), n)); } catch { continue; }
    const drop = () => { try { unlinkSync(join(dir(), n)); } catch { /* already gone */ } };
    if (n.endsWith(".tmp")) { if (!clearedTemps || now - st.mtimeMs > TEMP_MS) drop(); continue; }
    const m = /^([a-f0-9]{64})\.(webp|json|fail)$/.exec(n);
    if (!m || !st.isFile()) { drop(); continue; }
    if (m[2] === "fail" && now - st.mtimeMs >= RETRY_MS) { drop(); continue; }
    const g = groups.get(m[1]) ?? { at: 0, bytes: 0, files: [] };
    g.at = Math.max(g.at, st.mtimeMs);
    g.bytes += st.size;
    g.files.push(n);
    groups.set(m[1], g);
  }
  clearedTemps = true;
  let count = groups.size, bytes = [...groups.values()].reduce((s, g) => s + g.bytes, 0);
  if (count <= KEEP_ENTRIES && bytes <= KEEP_BYTES) return;
  for (const [key, g] of [...groups].sort((a, b) => a[1].at - b[1].at)) {
    if (count <= KEEP_ENTRIES && bytes <= KEEP_BYTES) break;
    if (key === runningKey) continue;
    for (const f of g.files) { try { unlinkSync(join(dir(), f)); } catch { /* already gone */ } }
    count--;
    bytes -= g.bytes;
  }
}
