// Connected computers that render.
// A computer connected in Settings → Sign-ins → Connect a computer (server/connect.ts) runs scripts/bwos-worker.mjs:
// it says hello with what it has (CPU, memory, GPU), fetches its own render kit (Remotion pinned to this OS's lockfile
// and Remotion's headless Chrome, behind the same fence as here: server/motion-chrome.sh), then waits for work. In the
// Edit Bay the owner picks it under Render; that version goes to that computer and no other.
// This OS keeps everything: films, versions, notes, the Library. The computer gets one version's built preview (the
// bundle the Edit Bay played), renders it and sends the MP4 back; the OS files it the way it files its own renders.
// The door is /os/api/worker/*, a bearer key only (an agent key from the env file, or a connected computer's own key):
// never the owner's cookie (trusted() in server/index.ts). A worker sees a job only once it's been given that job, and
// only while it's its job; a stopped job answers it 409.
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, createWriteStream, existsSync, mkdirSync, openSync, readSync, closeSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { config, DATA } from "./config.ts";
import * as connect from "./connect.ts";
import { childEnv } from "./child-env.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FILE = join(DATA, "workers.json");
const ms = (env: string, dflt: number) => Number(process.env[env]) || dflt;
const PICKUP_MS = ms("BWOS_WORKER_PICKUP_MS", 2 * 60_000); // given a job, it has this long to take it
const SILENT_MS = ms("BWOS_WORKER_SILENT_MS", 90_000); // a job it took: a word from it at least this often
const ONLINE_MS = ms("BWOS_WORKER_ONLINE_MS", 75_000); // it asks for work every ~25 s; quiet longer than this = away
const WAIT_MS = ms("BWOS_WORKER_WAIT_MS", 25_000); // how long one ask for work is held open
const MAX_WORKERS = 20;

// ── The render kit: what a worker installs, from this OS's own files ──
// The lockfile is the one the shared install here uses (server/motion-base), so the computer renders with exactly the
// Remotion that built the bundle. A deploy that bumps it changes the lock, and every worker installs again before it
// may take another job.
const KIT = join(ROOT, "server", "motion-base");
const KIT_FILES: Record<string, string> = {
  "package.json": join(KIT, "package.json"),
  "package-lock.json": join(KIT, "package-lock.json"),
  "motion-chrome.sh": join(ROOT, "server", "motion-chrome.sh"),
  "motion-tools.mjs": join(ROOT, "server", "motion-tools.mjs"),
};
const sha1 = (b: Buffer | string) => createHash("sha1").update(b).digest("hex");
/** Same value as the shared install's own (server/motion.ts LOCK). */
export const lock = () => (existsSync(KIT_FILES["package-lock.json"]) ? sha1(readFileSync(KIT_FILES["package-lock.json"])) : "");
/** What the fence and the Chrome finder hash to: a worker rewrites its copies when this changes (scripts/bwos-worker.mjs). */
export const toolsHash = () => createHash("sha1").update(readFileSync(KIT_FILES["motion-chrome.sh"])).update("\0").update(readFileSync(KIT_FILES["motion-tools.mjs"])).digest("hex");
export function kit() {
  return { lock: lock(), files: Object.fromEntries(Object.entries(KIT_FILES).map(([name, abs]) => [name, readFileSync(abs, "utf8")])) };
}

// ── Who's a worker ──────────────────────────────────────
export type Caps = { platform: string; arch: string; cpu: string; cores: number; memGB: number; gpus: { name: string; cores: number | null; memGB: number | null }[]; node: string };
export type KitState = { state: "missing" | "installing" | "ready" | "failed"; lock: string | null; step: string | null; progress: number | null; error: string | null; bytes: number | null };
type Stored = { id: string; principal: string; device: string; label: string; caps: Caps; kit: KitState; version: string; firstSeen: string; lastSeen: string };
export type Shown = Omit<Stored, "principal" | "device"> & { by: "computer" | "agent"; online: boolean; ready: boolean; busy: boolean; why: string | null };

const clean = (v: unknown, max: number) => String(v ?? "").replace(/\u2019/g, "'").replace(/[^\p{L}\p{N} ._()+,/@:'-]/gu, "").replace(/\s+/g, " ").trim().slice(0, max);
const num = (v: unknown, lo: number, hi: number) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : 0; };
const numOrNull = (v: unknown, lo: number, hi: number) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : num(v, lo, hi));
const now = () => new Date().toISOString();

let workers: Stored[] = load();
function load(): Stored[] {
  try {
    const j = JSON.parse(readFileSync(FILE, "utf8"));
    return Array.isArray(j) ? j.filter((w) => w && typeof w.id === "string" && typeof w.principal === "string") : [];
  } catch { return []; }
}
let savedAt = 0, saveTimer: NodeJS.Timeout | null = null;
function save(soon = false) {
  // lastSeen moves every ~25 s per worker: written down at most every 30 s unless something that matters changed
  if (soon && Date.now() - savedAt < 30_000) { saveTimer ??= setTimeout(() => { saveTimer = null; save(); }, 30_000).unref(); return; }
  savedAt = Date.now();
  mkdirSync(dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(workers, null, 1), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, FILE);
}

/** Who a worker is: the key itself, not just whose it is. An agent key from the env file is "agent:<name>:<its
 *  fingerprint>" (two keys for one agent are two principals, and a key that's taken out of the env file stops working);
 *  a connected computer's key is "computer:<its id>". server/index.ts workerOf() makes these. */
export const keyPrint = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 24);
/** A key this OS still takes: an agent's in the env file, or a computer that's still connected. */
function valid(principal: string) {
  const [kind, ...rest] = principal.split(":");
  if (kind === "agent") return [...config.agentKeys].some(([key, agent]) => `${agent}:${keyPrint(key)}` === rest.join(":"));
  if (kind === "computer") return connect.list().some((c) => c.id === rest.join(":"));
  return false;
}
const online = (w: Stored) => Date.now() - Date.parse(w.lastSeen) < ONLINE_MS;
const busyWith = (w: Stored) => tasks.find((t) => t.worker === w.id && (t.state === "claimed" || t.state === "uploading"));
const ago = (iso: string) => { const s = Math.round((Date.now() - Date.parse(iso)) / 1000); return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 129600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`; };
/** Why this computer can't take a render right now, in the owner's words; null = it can. */
function why(w: Stored): string | null {
  if (!online(w)) return `${w.label} isn't on right now (last heard from ${ago(w.lastSeen)} ago). Wake it, or render here.`;
  if (w.kit.state === "installing") return `${w.label} is still getting its render kit${w.kit.progress != null ? ` (${w.kit.progress}%)` : ""}. Try again in a minute.`;
  if (w.kit.state === "failed") return `${w.label} couldn't get its render kit: ${w.kit.error ?? "no reason given"}`;
  if (w.kit.state !== "ready" || w.kit.lock !== lock()) return `${w.label} hasn't got this OS's render kit yet. It gets it by itself; try again in a few minutes.`;
  if (busyWith(w)) return `${w.label} is rendering something else. Try again when it's done.`;
  return null;
}
const shown = (w: Stored): Shown => {
  const { principal, device: _d, ...rest } = w;
  const reason = why(w);
  return { ...rest, by: principal.startsWith("computer:") ? "computer" : "agent", online: online(w), ready: !reason, busy: !!busyWith(w), why: reason };
};
export const list = (): Shown[] => workers.filter((w) => valid(w.principal)).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)).map(shown);
export function find(id: string) {
  const w = workers.find((x) => x.id === id && valid(x.principal));
  if (!w) throw Object.assign(new Error("That computer isn't rendering for this OS (connect it in Settings → Sign-ins)."), { code: 404 });
  return { shown: shown(w), why: why(w) };
}
export function forget(id: string) {
  const i = workers.findIndex((w) => w.id === id);
  if (i < 0) throw Object.assign(new Error("no such computer"), { code: 404 });
  for (const t of tasks.filter((x) => x.worker === id && x.state !== "over")) end(t, `${workers[i].label} was taken off`);
  workers.splice(i, 1);
  save();
  return list();
}

function capsOf(v: any): Caps {
  const c = v && typeof v === "object" ? v : {};
  return {
    platform: clean(c.platform, 20), arch: clean(c.arch, 20), cpu: clean(c.cpu, 80), cores: num(c.cores, 0, 1024), memGB: num(c.memGB, 0, 65536), node: clean(c.node, 20),
    gpus: (Array.isArray(c.gpus) ? c.gpus : []).slice(0, 8).map((g: any) => ({ name: clean(g?.name, 80), cores: numOrNull(g?.cores, 0, 100_000), memGB: numOrNull(g?.memGB, 0, 4096) })).filter((g: any) => g.name),
  };
}
function kitOf(v: any): KitState {
  const k = v && typeof v === "object" ? v : {};
  const state = ["missing", "installing", "ready", "failed"].includes(k.state) ? k.state : "missing";
  return { state, lock: /^[0-9a-f]{40}$/.test(String(k.lock ?? "")) ? k.lock : null, step: k.step ? clean(k.step, 120) : null, progress: numOrNull(k.progress, 0, 100), error: k.error ? clean(k.error, 300) : null, bytes: numOrNull(k.bytes, 0, 1e13) };
}

/** POST /os/api/worker/hello — a computer says what it is and what it has. Its id is its key's and its device's. */
export function hello(principal: string, keyLabel: string | null, body: any) {
  const device = clean(body?.device, 64);
  if (!/^[A-Za-z0-9-]{8,64}$/.test(device)) throw Object.assign(new Error("hello needs this computer's device id"), { code: 400 });
  const id = createHash("sha256").update(`${principal}\0${device}`).digest("hex").slice(0, 16);
  let w = workers.find((x) => x.id === id);
  if (!w) {
    if (workers.filter((x) => valid(x.principal)).length >= MAX_WORKERS) throw Object.assign(new Error(`${MAX_WORKERS} computers render for this OS already`), { code: 409 });
    w = { id, principal, device, label: "", caps: capsOf(null), kit: kitOf(null), version: "", firstSeen: now(), lastSeen: now() };
    workers = workers.filter((x) => valid(x.principal)); // computers taken off since don't stay listed
    workers.push(w);
  }
  Object.assign(w, { label: clean(body?.label, 60) || keyLabel || "A computer", caps: capsOf(body?.caps), kit: kitOf(body?.kit), version: clean(body?.version, 20), lastSeen: now() });
  // a worker that's just started can't still be rendering what it had: that job stops here, not after a long silence
  if (body?.fresh) for (const t of tasks.filter((x) => x.worker === id && (x.state === "claimed" || x.state === "uploading"))) end(t, `${w.label} restarted during the render`);
  save();
  return { worker: id, lock: lock(), tools: toolsHash(), waitMs: WAIT_MS };
}
function mine(principal: string, wid: unknown) {
  // asked again on every call (and before a claim or a result is kept): a key taken off since the request began is out
  if (!valid(principal)) throw Object.assign(new Error("this OS doesn't take that key any more"), { code: 403 });
  const w = workers.find((x) => x.id === wid);
  if (!w || w.principal !== principal) throw Object.assign(new Error("say hello first (this computer isn't known under that id)"), { code: 409 });
  return w;
}
/** A computer taken off in Settings (or a key out of the env file): whatever it had is ended now, not when it next calls. */
export function revoke() {
  for (const t of tasks.filter((x) => x.state !== "over")) {
    const w = workers.find((x) => x.id === t.worker);
    if (!w || !valid(w.principal)) end(t, `${t.label} was taken off`);
  }
}
function touch(w: Stored, body: any) {
  w.lastSeen = now();
  if (body && typeof body === "object" && body.kit) w.kit = kitOf(body.kit);
  save(true);
}

// ── Jobs given to a worker ──────────────────────────────
// What another part of the OS hands over (server/motion.ts: a Remotion version's render). In memory only: a restart of
// the OS ends them (the version goes back to ready, saying so) and the worker's next word gets 404.
export type Task = {
  worker: string;
  dir: string; // the folder the worker gets, as a .tar.gz (a version's built preview)
  spec: Record<string, string | number>; // what it needs to run it (composition, size, fps, frames)
  result: string; // where the MP4 it sends back is written
  maxBytes: number; timeoutMs: number;
  claim(label: string): void;
  progress(p: number | null, activity: string, label: string): void;
  done(file: string): Promise<string | null>; // null: kept; otherwise why it wasn't (the computer is told)
  fail(message: string): void; // ended without an MP4: failed, lost touch, stopped, never taken
};
type Live = Task & { jid: string; state: "offered" | "claimed" | "uploading" | "over"; at: number; seen: number; label: string; abort: (() => void) | null };
const tasks: Live[] = [];
const wake = new Map<string, () => void>(); // worker id → its open ask for work

/** Give a job to one worker. Returns its id; refuses (409) when that worker can't take it now. */
export function offer(t: Task) {
  const w = workers.find((x) => x.id === t.worker && valid(x.principal));
  if (!w) throw Object.assign(new Error("That computer isn't rendering for this OS any more."), { code: 409 });
  const reason = why(w);
  if (reason) throw Object.assign(new Error(reason), { code: 409 });
  if (tasks.some((x) => x.worker === w.id && x.state === "offered")) throw Object.assign(new Error(`${w.label} has a job waiting already.`), { code: 409 });
  const live: Live = { ...t, jid: randomBytes(12).toString("hex"), state: "offered", at: Date.now(), seen: Date.now(), label: w.label, abort: null };
  tasks.push(live);
  wake.get(w.id)?.();
  return live.jid;
}
/** Stop a job: the worker hears it on its next word, and anything it sends back is refused. */
export function stop(jid: string, why = "stopped") {
  const t = tasks.find((x) => x.jid === jid && x.state !== "over");
  if (t) end(t, why, false);
}
const uploadOf = (t: Live) => `${t.result}.${t.jid}.upload`; // each attempt its own: an old one can't touch a newer one's
function end(t: Live, message: string, tellOwner = true) {
  if (t.state === "over") return;
  t.state = "over";
  t.abort?.(); // an upload in progress stops here (its own cleanup removes its file)
  if (tellOwner) t.fail(message);
  // forgotten a minute later (long enough for the worker to hear it was stopped)
  setTimeout(() => { const i = tasks.indexOf(t); if (i >= 0) tasks.splice(i, 1); }, 60_000).unref();
}
function task(principal: string, wid: unknown, jid: string) {
  const w = mine(principal, wid);
  const t = tasks.find((x) => x.jid === jid && x.worker === w.id);
  if (!t) throw Object.assign(new Error("no such job (the OS may have restarted)"), { code: 404 });
  if (t.state === "over") throw Object.assign(new Error("this job is over (done, or stopped)"), { code: 409 });
  return { w, t };
}
// the clock on every job: taken in time, heard from often enough, done within its limit
setInterval(() => {
  const n = Date.now();
  for (const t of tasks) {
    if (t.state === "offered" && n - t.at > PICKUP_MS) end(t, `${t.label} didn't take it within ${Math.round(PICKUP_MS / 60_000) || 1} min. Is it awake and on the network? Render here instead, or try again.`);
    else if (t.state === "claimed" && n - t.seen > SILENT_MS) end(t, `lost touch with ${t.label} during the render (asleep, or off the network)`);
    else if ((t.state === "claimed" || t.state === "uploading") && n - t.at > t.timeoutMs + PICKUP_MS) end(t, `the render on ${t.label} took longer than ${Math.round(t.timeoutMs / 60_000)} min and was stopped`);
  }
}, 2_000).unref();

/** POST /os/api/worker/next — a worker asks for work and is held up to ~25 s. Answers { job } or { job: null }. */
export async function next(principal: string, wid: unknown, body: any, gone: () => boolean, onGone: (f: () => void) => void) {
  const w = mine(principal, wid);
  touch(w, body);
  const L = lock();
  // a worker without this OS's kit can't take a job: it installs first (its hello said so)
  if (body?.lock !== L) return { job: null, lock: L };
  if (busyWith(w)) return { job: null, lock: L };
  const pick = () => tasks.find((t) => t.worker === w.id && t.state === "offered");
  if (!pick()) {
    await new Promise<void>((done) => {
      const finish = () => { clearTimeout(timer); if (wake.get(w.id) === finish) wake.delete(w.id); done(); };
      const timer = setTimeout(finish, Math.min(WAIT_MS, Math.max(0, Number(body?.waitMs) || WAIT_MS)));
      wake.get(w.id)?.(); // an older ask from this worker gives way
      wake.set(w.id, finish);
      onGone(finish);
    });
  }
  touch(w, null);
  const t = pick();
  if (!t || gone() || !valid(w.principal)) return { job: null, lock: L };
  Object.assign(t, { state: "claimed", seen: Date.now() });
  t.claim(w.label);
  return { job: { jid: t.jid, timeoutMs: t.timeoutMs, maxBytes: t.maxBytes, ...t.spec }, lock: L };
}

/** GET /os/api/worker/jobs/:jid/files — the job's folder as a .tar.gz, streamed. */
export function files(principal: string, wid: unknown, jid: string, res: ServerResponse) {
  const { w, t } = task(principal, wid, jid);
  if (t.state !== "claimed") throw Object.assign(new Error("this job isn't yours to fetch now"), { code: 409 });
  t.seen = Date.now();
  touch(w, null);
  const tar = spawn("tar", ["-czf", "-", "-C", t.dir, "."], { stdio: ["ignore", "pipe", "ignore"], env: childEnv() });
  res.writeHead(200, { "content-type": "application/gzip", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  tar.stdout.pipe(res);
  tar.on("close", (code) => { if (code !== 0) res.destroy(); });
  res.on("close", () => { if (tar.exitCode === null) tar.kill("SIGKILL"); });
}

/** POST /os/api/worker/jobs/:jid/progress — how far it is. Answers { stop: true } once the job was stopped. */
export function progress(principal: string, wid: unknown, jid: string, body: any) {
  let found;
  try { found = task(principal, wid, jid); } catch (e: any) { if (e.code === 409) return { stop: true }; throw e; }
  const { w, t } = found;
  t.seen = Date.now();
  touch(w, null);
  const p = numOrNull(body?.progress, 0, 100);
  if (t.state === "claimed") t.progress(p == null ? null : Math.round(p), clean(body?.activity, 80) || "rendering", w.label);
  return { stop: false };
}

/** POST /os/api/worker/jobs/:jid/fail — it couldn't render it, and says why. */
export function failed(principal: string, wid: unknown, jid: string, body: any) {
  const { w, t } = task(principal, wid, jid);
  touch(w, null);
  const text = String(body?.error ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").slice(-4000).trim();
  end(t, `on ${w.label}: ${text || "it stopped without saying why"}`);
  return { ok: true };
}

/** PUT /os/api/worker/jobs/:jid/result — the MP4, streamed to where the job wants it, checked, then handed over. */
export async function result(principal: string, wid: unknown, jid: string, req: IncomingMessage) {
  const { w, t } = task(principal, wid, jid);
  if (t.state !== "claimed") throw Object.assign(new Error("this job isn't waiting for a result"), { code: 409 });
  const size = Number(req.headers["content-length"]);
  if (!Number.isFinite(size) || size <= 0) throw Object.assign(new Error("send the file with its length"), { code: 411 });
  if (size > t.maxBytes) throw Object.assign(new Error(`the MP4 is over ${Math.round(t.maxBytes / 1e6)} MB`), { code: 413 });
  t.state = "uploading";
  t.seen = Date.now();
  touch(w, null);
  const tmp = uploadOf(t);
  mkdirSync(dirname(tmp), { recursive: true });
  const ac = new AbortController();
  t.abort = () => ac.abort();
  try {
    // one pipeline: a cut-off request, too many bytes, a stop or a full disk ends both ends and closes the file
    let got = 0;
    const count = new Transform({ transform(c: Buffer, _e, done) { got += c.length; t.seen = Date.now(); done(got > size ? new Error("more bytes than it said") : null, c); } });
    await pipeline(req, count, createWriteStream(tmp, { mode: 0o644 }), { signal: ac.signal });
    if (got !== size) throw new Error(`the upload was cut off (${got} of ${size} bytes)`);
    // an MP4 says so in its first box ("ftyp" at byte 4); anything else isn't filed
    const fd = openSync(tmp, "r"), head = Buffer.alloc(12);
    readSync(fd, head, 0, 12, 0);
    closeSync(fd);
    if (head.toString("latin1", 4, 8) !== "ftyp") throw Object.assign(new Error("that isn't an MP4"), { code: 422 });
  } catch (e: any) {
    rmSync(tmp, { force: true });
    const state = t.state as Live["state"]; // end() may have changed it while this awaited
    if (state === "over") throw Object.assign(new Error("this job was stopped"), { code: 409 });
    if (state === "uploading") t.state = "claimed"; // it may send it again while the job is still its
    throw Object.assign(e, { code: typeof e.code === "number" ? e.code : 400 });
  } finally { t.abort = null; }
  if ((t.state as Live["state"]) !== "uploading" || !valid(w.principal)) {
    rmSync(tmp, { force: true });
    if ((t.state as Live["state"]) === "uploading") end(t, `${t.label} was taken off`);
    throw Object.assign(new Error("this job was stopped"), { code: 409 });
  }
  renameSync(tmp, t.result);
  t.state = "over";
  setTimeout(() => { const i = tasks.indexOf(t); if (i >= 0) tasks.splice(i, 1); }, 60_000).unref();
  const problem = await t.done(t.result);
  if (problem) throw Object.assign(new Error(problem), { code: 422 });
  return { ok: true, bytes: size };
}
