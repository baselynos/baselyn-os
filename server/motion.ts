// Studio → Motion: the owner describes a motion graphic, picks the engine — Remotion (React → MP4) or HyperFrames
// (HTML + GSAP → MP4) — and who writes it (Claude Code or Codex, on the model he picks). The model writes a
// composition in the job's own folder, in the style of the skill the config names for that engine (the owner's: the two
// Field Manual skills); THIS server renders it, one run at a time, and files the MP4 and a poster frame in the
// Library. Since the Edit Bay (2026-11-15, the owner), a version is
// PREVIEW FIRST: written, then built into the page the Edit Bay plays live from code (no render), and rendered only
// when the owner presses Render. Notes pinned to frames (with what he drew) go back to the writer with Send notes, which
// makes the next version; old ones stay.
//   data/motion/<id>/job.json        the job, every version (run) and every note, so the history survives a restart
//   data/motion/<id>/work/           the model's folder: the skill's reference project, SKILL.md, BRIEF.md, the brand
//                                    art and the owner's reference images. The only place it can edit.
//   data/motion/<id>/renders/vN.mp4  what the server rendered (+ vN.jpg poster); versions/vN/ = the source at vN
//   data/motion/<id>/preview/vN/     the built page the Edit Bay plays (Remotion's bundle, or the HyperFrames project
//                                    as written) — the very thing Render renders. The newest PREVIEWS_KEPT are kept.
//   data/motion/<id>/notes/<note>.png the frame a note is on, with what the owner drew on it (the writer sees this)
//   data/motion/_remotion-base/      ONE Remotion install (npm ci from server/motion-base), read-only, linked into
//                                    every Remotion job as work/node_modules
// The model gets no shell and no network. Claude Code runs with only Read/Write/Edit/Glob/Grep, scoped to work/, and
// no settings, hooks, MCP servers or skills; Codex runs with its shell, apps, plugins, hooks and web search off, so
// apply_patch (inside work/) is all it has. Anything a renderer would execute or load from the folder
// (remotion.config.*, .env, .npmrc, agent settings) is removed before every step, and a composition that reaches for
// the network goes back to the model instead of into Chrome. Renders are time-limited and killed on cancel.
// A ready Remotion version can also render on a computer the owner connected (Render on…, server/workers.ts, 2026-11-16):
// it gets that version's preview, renders it with its own copy of the same Remotion and fenced Chrome, and sends the MP4
// back; everything after that (the poster, the Library) is as for a render here.
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { config, DATA, ROOT, expand } from "./config.ts";
import { fileDay, standardName } from "../src/lib/names.ts"; // YYYY-MM-DD_<what>__<who>.<ext>, the NAS's filing rule
import * as library from "./library.ts";
import { CLAUDE_BIN, helperFor, thinkers } from "./ai.ts";
import { CODEX_BIN } from "./codex.ts";
import { modelsFor, pickModel } from "./models.ts";
import { claudeArgs, codexArgs, modelLabel } from "./model-args.ts";
import { observe } from "./signin-watch.ts";
import { notify, SLOW_MS } from "./notify.ts";
import * as preview from "./preview.ts";
import * as workers from "./workers.ts";
import sharp from "sharp";
import { named, PRODUCT, STOCK } from "./instance.ts";
import { childEnv, type Group } from "./child-env.ts";

const M = config.studio.motion ?? {};
const DIR = join(DATA, "motion");
const BASE = join(DIR, "_remotion-base");
const KIT = join(ROOT, "server", "motion-base"); // pinned package.json + lockfile for BASE
const SKILLS = expand(process.env.BWOS_MOTION_SKILLS ?? (M.skills || "~/.hermes/skills/media"));
const SAVE_TO = M.saveTo ?? "Inbox/Studio/Motion";
// studio.motion.remotion / .hyperframes name each engine's skill folder inside SKILLS. `hyperframes` used to be the
// HyperFrames CLI's path (now hyperframesBin): a value that reads as a path still is one, so an older config works.
const asPath = (s: string | undefined) => !!s && /[\\/~]/.test(s);
const HF_BIN = process.env.BWOS_HYPERFRAMES_BIN ?? (M.hyperframesBin ? expand(M.hyperframesBin) : asPath(M.hyperframes) ? expand(M.hyperframes!) : "hyperframes");
const folder = (v: unknown) => (v == null ? "" : String(v).trim());
// tests swap the renderer for a fake (no Chrome, no Remotion install) and shorten the clocks
const RENDER_CMD = process.env.BWOS_MOTION_RENDER_CMD ?? "";
// …and the two Edit Bay steps (build the preview page, draw frames from it): `<cmd> bundle <engine> <work> <out>`,
// `<cmd> stills <engine> <preview> <out dir> <frame,…>`
const TOOLS_CMD = process.env.BWOS_MOTION_TOOLS_CMD ?? "";
const TOOLS = join(ROOT, "server", "motion-tools.mjs"), BRIDGE = join(ROOT, "server", "motion-bay-bridge.js");
// Every Chrome that runs a composition on this server is this wrapper around Remotion's headless Chrome: no network
// beyond this machine and Google's fonts (server/motion-chrome.sh). HyperFrames is pointed at it too.
const CHROME_WRAP = join(ROOT, "server", "motion-chrome.sh");
const PREVIEWS_KEPT = 3, MAX_NOTES = 300, NOTE_TEXT = 1000, MAX_MARKS = 24, MARK_POINTS = 400;
const WRITE_MS = Number(process.env.BWOS_MOTION_WRITE_TIMEOUT_MS) || (M.writeMinutes ?? 20) * 60_000;
const RENDER_MS = Number(process.env.BWOS_MOTION_RENDER_TIMEOUT_MS) || (M.renderMinutes ?? 10) * 60_000;
const INSTALL_MS = 20 * 60_000;
export const MAX_SECONDS = 60, MAX_TEXT = 4000, MAX_REFS = 4, FPS = 30;

export const SHAPES: Record<string, { w: number; h: number; label: string }> = {
  "16:9": { w: 1920, h: 1080, label: "YouTube, slides" },
  "9:16": { w: 1080, h: 1920, label: "Shorts, Reels, Stories" },
  "1:1": { w: 1080, h: 1080, label: "square feed post" },
};
type Engine = "remotion" | "hyperframes";
export const ENGINES: Record<Engine, { name: string; note: string; skill: string }> = {
  remotion: { name: "Remotion", note: "React → MP4", skill: folder(M.remotion) || "remotion-field-manual" },
  hyperframes: { name: "HyperFrames", note: "HTML + GSAP → MP4", skill: (asPath(M.hyperframes) ? "" : folder(M.hyperframes)) || "hyperframes-field-manual" },
};

// ready = written and built: it plays live in the Edit Bay. done = rendered too, and filed in the Library.
type Status = "queued" | "preparing" | "writing" | "building" | "ready" | "rendering" | "saving" | "done" | "failed" | "canceled";
export type Run = {
  n: number; feedback: string | null; via: string; model: string; by: string | null;
  status: Status; progress: number | null; activity: string | null;
  phase: "write" | "render"; // what the run is doing (or last did): writing a version, or rendering one that's ready
  preview: string | null; comp: string | null; // preview/vN in the job folder (gone once older than PREVIEWS_KEPT), and the composition
  notes: string[]; // the notes this version was asked to fix
  renderError: string | null; buildMs: number | null;
  queuedAt: string; startedAt: string | null; endedAt: string | null; error: string | null;
  fixed: boolean; note: string | null; changed: string[]; adjusted: string[]; // what the model touched / what the server undid or pinned
  file: string | null; posterFile: string | null; // in the job folder: renders/vN.mp4, renders/vN.jpg
  video: string | null; poster: string | null; saveError: string | null; // the Library copies
  writeMs: number | null; renderMs: number | null;
  on: string | null; onLabel: string | null; // the render's computer (server/workers.ts), or null: this OS
};
// A note the owner pinned to a frame (or a stretch of frames) of one version: what's wrong, in his words, and what he drew.
// open → (Send notes) sent → the writer says fixed (or not: open again, with why) → the owner checks it: done, or open again.
type Mark = { kind: "pen" | "arrow" | "box" | "circle" | "pin"; pts: number[]; color: string }; // pts: x,y pairs, 0–1 of the frame
export type Note = {
  id: string; n: number; frame: number; to: number | null; text: string; marks: Mark[];
  status: "open" | "sent" | "fixed" | "done"; at: string; sentIn: number | null; reply: string | null; again: number;
  picture: string | null; pictureError: string | null; // notes/<id>.png once it's drawn
};
export type MotionJob = {
  id: string; prompt: string; engine: Engine; aspect: string; seconds: number; width: number; height: number; fps: number;
  refs: string[]; saveTo: string; createdAt: string; runs: Run[]; notes: Note[];
  trusted: Record<string, string>; // sha1 of every file the server copied into work/ (never scanned for network use)
};

const ID = /^[0-9a-f]{8}$/;
const OVER = new Set<Status>(["ready", "done", "failed", "canceled"]); // nothing running for it
const now = () => new Date().toISOString();
const sha1 = (b: Buffer | string) => createHash("sha1").update(b).digest("hex");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-$/, "") || "motion";
const mins = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);
const jobDir = (id: string) => join(DIR, id);
const workDir = (id: string) => join(DIR, id, "work");
const frames = (j: MotionJob) => Math.round(j.seconds * j.fps);
const save = (j: MotionJob) => writeFileSync(join(jobDir(j.id), "job.json"), JSON.stringify(j, null, 1));

// ── Jobs on disk ─────────────────────────────────────────
// A run that was mid-flight when the OS stopped can't be picked up again: a version being written is marked failed,
// never re-run; a render of a version that was ready goes back to ready, saying why. Jobs from before the Edit Bay get
// its fields (their versions were all rendered, so they have no preview).
const jobs = new Map<string, MotionJob>();
mkdirSync(DIR, { recursive: true });
for (const id of readdirSync(DIR)) {
  if (!ID.test(id)) continue;
  try {
    const j: MotionJob = JSON.parse(readFileSync(join(DIR, id, "job.json"), "utf8"));
    j.notes ??= [];
    for (const r of j.runs) Object.assign(r, { phase: r.phase ?? "write", preview: r.preview ?? null, comp: r.comp ?? null, notes: r.notes ?? [], renderError: r.renderError ?? null, buildMs: r.buildMs ?? null, on: r.on ?? null, onLabel: r.onLabel ?? null });
    const stale = j.runs.filter((r) => !OVER.has(r.status));
    for (const r of stale) {
      if (r.phase === "render") Object.assign(r, { status: "ready", renderError: "stopped — the OS restarted during the render", progress: null, activity: null });
      else Object.assign(r, { status: "failed", error: "stopped — the OS restarted during this run", endedAt: r.endedAt ?? now(), progress: null, activity: null });
    }
    let back = 0; // notes sent to a version that never got written go back to open, to be sent again
    for (const nt of j.notes) {
      const r = j.runs.find((x) => x.n === nt.sentIn);
      if (nt.status === "sent" && (!r || r.status === "failed" || r.status === "canceled")) { Object.assign(nt, { status: "open", sentIn: null }); back++; }
    }
    if (stale.length || back) save(j);
    jobs.set(id, j);
  } catch {}
}

// One thing at a time on this machine: writing a version (then building its preview) or rendering a ready one.
type Kind = "write" | "render";
const queue: { id: string; n: number; kind: Kind }[] = [];
let active: { id: string; n: number; kind: Kind; child: ChildProcess | null; canceled: boolean } | null = null;

// ── Who writes it, and with what ────────────────────────
// Codex or Claude only, of the helpers that work here: the job is editing files in work/ and fixing what the render
// says, which a coding CLI does; a Hermes agent answers in chat
const canWrite = (id: string) => id === "claude" || id === "codex";
const helpers = () => thinkers().filter((t) => canWrite(t.id));
const onPath = (bin: string) => (bin.includes("/") ? existsSync(bin) : (process.env.PATH ?? "").split(":").some((d) => d && existsSync(join(d, bin))));
function engines() {
  return (Object.keys(ENGINES) as Engine[]).map((id) => {
    let style: string | null = null, why: string | null = null;
    try { style = skillOf(id).style?.name ?? null; } catch (e: any) { why = e.message; }
    why ??= id === "hyperframes" && !RENDER_CMD && !onPath(HF_BIN) ? "the HyperFrames CLI isn't installed on this machine (npm i -g hyperframes)" : null;
    return { id, ...ENGINES[id], style, ok: !why, why };
  });
}

// ── The style: whichever skill the config names ─────────
// A skill folder is SKILL.md (the style guide the model follows) and reference/ (the starter project every job begins
// as). An optional motion.json beside them tells the OS what it can't know about a style of its own:
//   { "name": "Midnight Plush",                          the style's name, wherever the OS would say "Field Manual"
//     "short": ["…"],                                    the style in a few bullets, for the brief
//     "contract": ["…"],                                 contract lines for ITS project (which files hold the tokens…)
//     "art": [{ "path": "brand/mascot.svg", "note": "the mascot — …" }] }   images shipped in reference/public|assets/
// No motion.json = the Field Manual skills: the owner's wording below, word for word, and the OS's own stock art.
// It is read fresh each time (like SKILL.md), and checked strictly: a bad one makes that engine unavailable, with why.
type Style = { name: string; short: string[]; contract: string[]; art: { path: string; note: string }[] };
const ART_DIR: Record<Engine, string> = { remotion: "public", hyperframes: "assets" };
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const STYLE_KEYS = ["name", "short", "contract", "art"], STYLE_BYTES = 64 * 1024;

/** The engine's skill folder and its style (null = Field Manual). Throws the reason the engine can't be used. */
function skillOf(engine: Engine): { name: string; dir: string; style: Style | null } {
  const name = ENGINES[engine].skill, dir = join(SKILLS, name);
  if (!FOLDER.test(name)) throw new Error(`studio.motion.${engine} has to be the name of a skill folder (letters, digits, . _ -), not "${name.slice(0, 60)}"`);
  if (!existsSync(join(dir, "SKILL.md"))) throw new Error(`the ${name} skill isn't at ${dir}`);
  if (!existsSync(join(dir, "motion.json"))) return { name, dir, style: null };
  try { return { name, dir, style: readStyle(engine, dir) }; } catch (e: any) { throw new Error(`the ${name} skill's motion.json isn't usable: ${e.message}`); }
}

function readStyle(engine: Engine, dir: string): Style {
  const file = join(dir, "motion.json"), st = statSync(file);
  if (!st.isFile()) throw new Error("it isn't a file");
  if (st.size > STYLE_BYTES) throw new Error(`it's larger than ${STYLE_BYTES / 1024} KB`);
  let j: any;
  try { j = JSON.parse(readFileSync(file, "utf8")); } catch (e: any) { throw new Error(`it isn't valid JSON (${String(e.message).slice(0, 120)})`); }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("it has to be an object");
  const extra = Object.keys(j).find((k) => !k.startsWith("_") && !STYLE_KEYS.includes(k));
  if (extra) throw new Error(`"${extra.slice(0, 40)}" isn't a key it takes (${STYLE_KEYS.join(", ")})`);
  const line = (v: unknown, what: string, max: number) => {
    if (typeof v !== "string" || !v.trim()) throw new Error(`${what} has to be a line of text`);
    if (v.length > max) throw new Error(`${what} is longer than ${max} characters`);
    if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(v)) throw new Error(`${what} has to be one line (no line breaks or control characters)`);
    return v.trim();
  };
  const list = (v: unknown, what: string, min: number, most: number) => {
    if (!Array.isArray(v)) throw new Error(`${what} has to be a list`);
    if (v.length < min || v.length > most) throw new Error(`${what} takes ${min}–${most} entries (it has ${v.length})`);
    return v as unknown[];
  };
  const lines = (v: unknown, what: string, min: number, most: number) => list(v, what, min, most).map((x, i) => line(x, `${what}[${i}]`, 400));
  const root = join(dir, "reference", ART_DIR[engine]), inside = realpathSync(dir) + sep;
  const art = (j.art === undefined ? [] : list(j.art, "art", 0, 12)).map((x: any, i) => {
    if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error(`art[${i}] has to be { "path", "note" }`);
    const path = line(x.path, `art[${i}].path`, 200), where = `reference/${ART_DIR[engine]}/`;
    if (!/^[\w][\w./-]*$/.test(path) || path.split("/").some((seg) => !seg || seg.startsWith("."))) throw new Error(`art[${i}].path has to be a plain path inside ${where} (letters, digits, . _ - /)`);
    if (path.startsWith("refs/")) throw new Error(`art[${i}].path can't be in refs/ — that's where a job's own reference images go`);
    if (!/\.(svg|png|jpe?g|webp|gif)$/i.test(path)) throw new Error(`art[${i}].path isn't an image (svg, png, jpg, webp, gif)`);
    let real: string;
    try { real = realpathSync(join(root, path)); } catch { throw new Error(`art[${i}].path isn't in the skill: ${where}${path}`); }
    if (!real.startsWith(inside) || !statSync(real).isFile()) throw new Error(`art[${i}].path leads outside the skill folder`);
    return { path, note: line(x.note, `art[${i}].note`, 200) };
  });
  return {
    name: line(j.name, "name", 60), short: lines(j.short, "short", 1, 12),
    contract: j.contract === undefined ? [] : lines(j.contract, "contract", 0, 8), art,
  };
}

export function state() {
  const ready = readyInfo();
  return {
    jobs: [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 40).map(({ trusted: _t, ...j }) => j),
    engines: engines(),
    helpers: helpers().map(({ id, name, note }) => ({ id, name, note })),
    shapes: Object.entries(SHAPES).map(([id, s]) => ({ id, ...s })),
    maxSeconds: MAX_SECONDS, maxText: MAX_TEXT, maxRefs: MAX_REFS, saveTo: SAVE_TO,
    remotion: RENDER_CMD ? { state: "ready", step: null, error: null, bytes: null } : ready ? { ...baseStatus, state: "ready", bytes: ready.bytes } : baseStatus,
    queued: queue.length,
    // the computers a ready Remotion version can render on instead (server/workers.ts), and why one can't right now
    workers: workers.list().map((w) => ({ id: w.id, label: w.label, ready: w.ready, why: w.why, online: w.online, busy: w.busy, cpu: w.caps.cpu, cores: w.caps.cores, gpus: w.caps.gpus.map((g) => g.name) })),
  };
}

export function get(id: string) {
  const j = ID.test(id) ? jobs.get(id) : undefined;
  if (!j) throw Object.assign(new Error("no such motion job"), { code: 404 });
  return j;
}

// ── Create / revise / cancel ────────────────────────────
function text(v: unknown, empty: string) {
  const s = String(v ?? "").trim();
  if (!s) throw new Error(empty);
  if (s.length > MAX_TEXT) throw new Error(`keep it under ${MAX_TEXT} characters (that was ${s.length})`);
  return s;
}
function helper(via: unknown, model: unknown) {
  const id = helperFor(via, canWrite, "Motion needs Codex or Claude signed in on this OS to write the composition (Settings → Sign-ins)");
  return { via: id, model: pickModel(id, model) }; // a model the helper really offers, or its default — never free text on a CLI
}
const imageRefs = (refs: unknown) =>
  (Array.isArray(refs) ? refs.map(String) : []).filter((r) => { try { return library.typeOf(r) === "image" && existsSync(library.resolveAsset(r).abs); } catch { return false; } }).slice(0, MAX_REFS);

export function create(input: { prompt?: unknown; engine?: unknown; aspect?: unknown; seconds?: unknown; via?: unknown; model?: unknown; refs?: unknown; saveTo?: unknown }) {
  const prompt = text(input.prompt, "describe the motion graphic");
  const engine = String(input.engine ?? "") as Engine;
  const e = engines().find((x) => x.id === engine);
  if (!e) throw new Error("pick Remotion or HyperFrames");
  if (!e.ok) throw new Error(`${e.name} can't run here: ${e.why}`);
  const aspect = String(input.aspect ?? "");
  if (!SHAPES[aspect]) throw new Error("pick a shape: 16:9, 9:16 or 1:1");
  const seconds = Math.round(Number(input.seconds) * 10) / 10;
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > MAX_SECONDS) throw new Error(`length is 1–${MAX_SECONDS} seconds`);
  const { via, model } = helper(input.via, input.model);
  const saveTo = String(input.saveTo || SAVE_TO);
  if (library.resolveAsset(saveTo).readOnly) throw new Error("pick a Library folder to save into");
  const job: MotionJob = {
    id: randomUUID().slice(0, 8), prompt, engine, aspect, seconds, width: SHAPES[aspect].w, height: SHAPES[aspect].h, fps: FPS,
    refs: imageRefs(input.refs), saveTo, createdAt: now(), runs: [], notes: [], trusted: {},
  };
  mkdirSync(jobDir(job.id), { recursive: true });
  jobs.set(job.id, job);
  enqueue(job, null, via, model);
  return job;
}

// Send notes: every open note (and anything typed beside them) goes to the writer, which makes the next version.
export function revise(id: string, input: { feedback?: unknown; via?: unknown; model?: unknown }) {
  const job = get(id);
  const open = job.notes.filter((x) => x.status === "open");
  const typed = String(input.feedback ?? "").trim();
  if (!typed && !open.length) throw new Error("say what should change, or leave a note on a frame first");
  const feedback = typed ? text(typed, "") : null;
  if (job.runs.some((r) => !OVER.has(r.status))) throw Object.assign(new Error("this one is still working — wait for it or cancel it first"), { code: 409 });
  const last = job.runs.at(-1)!;
  const { via, model } = input.via ? helper(input.via, input.model) : { via: last.via, model: last.model };
  const n = job.runs.length + 1;
  for (const nt of open) Object.assign(nt, { status: "sent", sentIn: n, reply: null });
  return enqueue(job, feedback, via, model, open.map((x) => x.id));
}

// Render a version that's ready: the page the Edit Bay played, rendered to MP4 and filed in the Library. `on`: a
// connected computer's id (server/workers.ts) to render it there; none (or "here"): this OS.
export function renderVersion(id: string, input: { n?: unknown; on?: unknown }) {
  const job = get(id);
  const r = job.runs.find((x) => x.n === (Number(input.n) || job.runs.at(-1)?.n));
  if (!r) throw Object.assign(new Error("no such version"), { code: 404 });
  if (r.status === "done") throw Object.assign(new Error(`v${r.n} is already rendered — it's in the Library`), { code: 409 });
  if (r.status !== "ready") throw Object.assign(new Error(`v${r.n} isn't ready to render`), { code: 409 });
  if (!previewAbs(job, r)) throw Object.assign(new Error(`v${r.n}'s preview isn't kept any more (only the newest ${PREVIEWS_KEPT} are) — send a note to make it again`), { code: 409 });
  if (job.runs.some((x) => !OVER.has(x.status))) throw Object.assign(new Error("this one is still working — wait for it or cancel it first"), { code: 409 });
  const on = typeof input.on === "string" && input.on && input.on !== "here" ? input.on : null;
  if (on) return renderAway(job, r, on);
  Object.assign(r, { status: "queued", phase: "render", renderError: null, progress: null, activity: "waiting to render", on: null, onLabel: null });
  save(job);
  queue.push({ id: job.id, n: r.n, kind: "render" });
  pump();
  return r;
}

// ── Rendering on a connected computer ───────────────────
// The version's preview goes to that computer (as it is: the bundle the Edit Bay played, fence and all), the MP4 comes
// back to renders/, then it's kept and filed as a render here is. It never takes this OS's one-at-a-time slot, so a
// version of another film can be written meanwhile. In memory, like the queue: a restart ends it (the version goes
// back to ready, saying so) and the computer's next word is refused.
const RESULT_MAX = 2 * 1024 ** 3;
const away = new Map<string, string>(); // "<job>:<n>" → the worker's job id
function renderAway(job: MotionJob, r: Run, wid: string) {
  if (job.engine !== "remotion") throw Object.assign(new Error("HyperFrames versions render on this OS for now. Pick This OS."), { code: 409 });
  const src = previewAbs(job, r)!;
  const label = workers.find(wid).shown.label, key = `${job.id}:${r.n}`;
  const partial = join(jobDir(job.id), "renders", `.v${r.n}.partial.mp4`);
  mkdirSync(dirname(partial), { recursive: true });
  rmSync(partial, { force: true });
  const set = (p: Partial<Run>) => { Object.assign(r, p); save(job); };
  let t0 = 0, jid = "";
  jid = workers.offer({
    worker: wid, dir: src, result: partial, maxBytes: RESULT_MAX, timeoutMs: RENDER_MS,
    spec: { kind: "remotion-render", comp: r.comp ?? "Main", width: job.width, height: job.height, fps: job.fps, frames: frames(job), version: r.n },
    claim: (who) => { t0 = Date.now(); set({ status: "rendering", progress: 0, activity: `starting on ${who}`, onLabel: who }); },
    progress: (p, what, who) => set({ progress: p ?? r.progress, activity: `${what} · on ${who}` }),
    done: async (file) => {
      if (away.get(key) !== jid) return "this render was stopped"; // not this attempt any more
      try {
        r.renderMs = (r.renderMs ?? 0) + (t0 ? Date.now() - t0 : 0);
        set({ status: "saving", progress: null, activity: "checking the MP4" });
        // what came back has to be this version: a video that plays, at its size and length (not just a file that says MP4)
        const bad = await probe(job, file);
        if (bad) throw new Error(`the MP4 from ${label} isn't right: ${bad}`);
        set({ activity: "saving to the Library" });
        await keep(job, r, file, false);
        set({ status: "done", progress: 100, activity: null, endedAt: now() });
        return null;
      } catch (e: any) {
        try { rmSync(file, { force: true }); } catch {}
        // ready again even when job.json can't be written (a full disk): in memory at least, so Render and Stop work
        Object.assign(r, { status: "ready", renderError: String(e?.message ?? e).slice(0, 5000), progress: null, activity: null });
        try { save(job); } catch {}
        return String(e?.message ?? e);
      } finally { away.delete(key); try { tell(job, r); } catch {} }
    },
    fail: (message) => {
      if (away.get(key) !== jid) return;
      away.delete(key);
      set({ status: "ready", renderError: message.slice(0, 5000), progress: null, activity: null });
      tell(job, r);
    },
  });
  away.set(key, jid);
  Object.assign(r, { status: "queued", phase: "render", renderError: null, progress: null, activity: `waiting for ${label} to take it`, on: wid, onLabel: label });
  save(job);
  return r;
}

export function cancel(id: string) {
  const job = get(id);
  const r = job.runs.find((x) => !OVER.has(x.status));
  if (!r) throw Object.assign(new Error("nothing is running for this one"), { code: 409 });
  const jid = away.get(`${id}:${r.n}`);
  // back from a computer and being filed: a moment, and it's done (stopping it now would leave half a save)
  if (jid && r.status === "saving") throw Object.assign(new Error("it's being saved to the Library right now — it's done in a moment"), { code: 409 });
  if (jid) { // on a connected computer: it hears "stop" on its next word, and what it sends back is refused
    workers.stop(jid);
    away.delete(`${id}:${r.n}`);
    Object.assign(r, { status: "ready", renderError: "canceled", progress: null, activity: null });
    save(job);
  } else if (active?.id === id && active.n === r.n) {
    active.canceled = true;
    Object.assign(r, { activity: "canceling…" });
    if (active.child) kill(active.child);
  } else {
    const i = queue.findIndex((q) => q.id === id && q.n === r.n);
    if (i >= 0) queue.splice(i, 1);
    if (r.phase === "render") Object.assign(r, { status: "ready", renderError: "canceled before it started", activity: null });
    else {
      Object.assign(r, { status: "canceled", error: "canceled before it started", endedAt: now() });
      reopen(job, r);
    }
    save(job);
  }
  return job;
}

function enqueue(job: MotionJob, feedback: string | null, via: string, model: string, notes: string[] = []) {
  const r: Run = {
    n: job.runs.length + 1, feedback, via, model, by: null, status: "queued", progress: null, activity: null,
    phase: "write", preview: null, comp: null, notes, renderError: null, buildMs: null,
    queuedAt: now(), startedAt: null, endedAt: null, error: null, fixed: false, note: null, changed: [], adjusted: [],
    file: null, posterFile: null, video: null, poster: null, saveError: null, writeMs: null, renderMs: null, on: null, onLabel: null,
  };
  job.runs.push(r);
  save(job);
  queue.push({ id: job.id, n: r.n, kind: "write" });
  pump();
  return r;
}

function pump() {
  if (active || !queue.length) return;
  const { id, n, kind } = queue.shift()!;
  const job = jobs.get(id), r = job?.runs.find((x) => x.n === n);
  if (!job || !r || r.status !== "queued") return pump();
  void (kind === "render" ? renderRun(job, r) : execute(job, r));
}

// A version: write it, build its preview (the model fixes a failed build once), and it's ready to watch.
async function execute(job: MotionJob, r: Run) {
  active = { id: job.id, n: r.n, kind: "write", child: null, canceled: false };
  const set = (p: Partial<Run>) => { Object.assign(r, p); save(job); };
  set({ status: "preparing", startedAt: now(), activity: "setting up the job folder" });
  try {
    prepare(job, r);
    if (!TOOLS_CMD && !readyInfo()) { // both engines: Remotion's bundler, and the headless Chrome every composition runs in
      const tick = setInterval(() => set({ activity: baseStatus.step, progress: baseStatus.progress }), 700);
      try { await ensureBase(); } finally { clearInterval(tick); }
    }
    await picturesOf(job, r, set);
    stageNotes(job, r);
    let said = await write(job, r, set, firstTask(job, r));
    let out = await build(job, r, set);
    if ("error" in out) {
      const first = out.error;
      set({ fixed: true, activity: "the preview didn't build — sending the error back to fix" });
      // the repair says again where each note stands: what it had to undo to make it build counts, not the first answer
      try { said += `\n${await write(job, r, set, fixTask(first, noteLines(job, r)))}`; } catch (e: any) {
        throw active?.canceled ? e : new Error(`the preview didn't build:\n${first}\n\n…and the fix attempt didn't land: ${e.message}`);
      }
      out = await build(job, r, set);
      if ("error" in out) throw new Error(`the preview still didn't build after one fix:\n${out.error}`);
    }
    live();
    verdicts(job, r, said);
    set({ status: "ready", progress: null, activity: null, endedAt: now() });
    prune(job);
  } catch (e: any) {
    const canceled = !!active?.canceled;
    set({ status: canceled ? "canceled" : "failed", error: canceled ? "canceled" : String(e?.message ?? e).slice(0, 5000), progress: null, activity: null, endedAt: now() });
    reopen(job, r);
  } finally {
    if (r.status === "ready" || r.status === "failed") tell(job, r);
    try { snapshot(job, r.n); } catch {}
    active = null;
    pump();
  }
}

// Render a ready version from its preview, then file the MP4. A failed or canceled render leaves it ready.
async function renderRun(job: MotionJob, r: Run) {
  active = { id: job.id, n: r.n, kind: "render", child: null, canceled: false };
  const set = (p: Partial<Run>) => { Object.assign(r, p); save(job); };
  try {
    const out = await render(job, r, set);
    if ("error" in out) throw new Error(out.error);
    live();
    set({ status: "saving", progress: null, activity: "saving to the Library" });
    await keep(job, r, out.file);
    set({ status: "done", progress: 100, activity: null, endedAt: now() });
  } catch (e: any) {
    const canceled = !!active?.canceled;
    set({ status: "ready", renderError: canceled ? "canceled" : String(e?.message ?? e).slice(0, 5000), progress: null, activity: null });
  } finally {
    if (r.status === "done" || (r.renderError && r.renderError !== "canceled")) tell(job, r);
    active = null;
    pump();
  }
}
const live = () => { if (active?.canceled) throw new Error("canceled"); };
// a version that didn't get written: its notes go back to open, to be sent again
function reopen(job: MotionJob, r: Run) {
  for (const nt of job.notes) if (nt.status === "sent" && nt.sentIn === r.n) Object.assign(nt, { status: "open", sentIn: null });
  save(job);
}
// a version, a render or a failure that took a while → a notification (a canceled one doesn't: the owner did that himself)
function tell(job: MotionJob, r: Run) {
  if (Date.parse(r.endedAt ?? now()) - Date.parse(r.startedAt ?? now()) < SLOW_MS && r.phase === "write") return;
  const what = job.prompt.length > 90 ? `${job.prompt.slice(0, 89).trimEnd()}…` : job.prompt;
  const why = (r.renderError ?? r.error ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "failed";
  const title = r.status === "done" ? `Motion v${r.n} rendered` : r.status === "ready" && !r.renderError ? `Motion v${r.n} ready to review`
    : r.status === "ready" ? `Motion v${r.n} didn't render` : `Motion v${r.n} failed`;
  notify({
    category: "studio", title, url: `/?studio=bay&job=${job.id}`, key: `studio:motion:${job.id}:${r.n}:${r.status}`,
    body: r.status === "done" ? `${what}${r.saveError ? " — rendered, but not saved to the Library" : ""}` : r.status === "ready" && !r.renderError ? what : `${what.slice(0, 60)} — ${why.slice(0, 100)}`,
  });
}

// ── Child processes: own process group (a render is node + Chrome + ffmpeg), the allowlisted environment, time limit ──
// The OS's own secrets never reach a model CLI or a renderer (server/child-env.ts): the model CLIs sign in from their own
// files and the network group carries this machine's proxy settings. npm's cache and registry settings go to `npm ci`
// alone (groups: ["network", "npm"] there), never to a model CLI, a render, Chrome or ffmpeg.
function kill(child: ChildProcess) {
  try { process.kill(-child.pid!, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch {} }
  setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch {} }, 5000).unref();
}
// every child it started (the one-at-a-time slot's, and the untracked ones: installs, checks, posters) ends with the server
const kids = new Set<ChildProcess>();
process.on("exit", () => { for (const c of new Set([...(active?.child ? [active.child] : []), ...kids])) try { process.kill(-c.pid!, "SIGKILL"); } catch {} });

type Done = { code: number | null; out: string; err: string; timedOut: boolean };
function exec(cmd: string, args: string[], o: { cwd: string; timeoutMs: number; input?: string; env?: Record<string, string>; groups?: Group[]; onLine?: (l: string) => void; track?: boolean }): Promise<Done> {
  return new Promise((done) => {
    let out = "", err = "", timedOut = false, settled = false;
    const child = spawn(cmd, args, { cwd: o.cwd, env: childEnv({ groups: o.groups ?? ["network"], extra: o.env }), stdio: ["pipe", "pipe", "pipe"], detached: true });
    kids.add(child);
    if (o.track !== false && active) active.child = child;
    const lines = (onChunk: (s: string) => void) => { let buf = ""; return (d: Buffer) => { const s = String(d); onChunk(s); buf += s; let i; while ((i = buf.search(/[\r\n]/)) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) o.onLine?.(l); } }; };
    const cap = (s: string) => (s.length > 400_000 ? s.slice(-200_000) : s); // a chatty renderer can't fill memory
    child.stdout.on("data", lines((s) => (out = cap(out + s))));
    child.stderr.on("data", lines((s) => (err = cap(err + s))));
    const timer = setTimeout(() => { timedOut = true; kill(child); }, Math.max(1, o.timeoutMs));
    const end = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      kids.delete(child);
      if (active?.child === child) active.child = null;
      done({ code, out, err, timedOut });
    };
    child.on("error", (e) => { err += `\n${e.message}`; end(null); });
    child.on("close", (code) => end(code));
    child.stdin.on("error", () => {});
    child.stdin.end(o.input ?? "");
  });
}
// the part of a failed run worth reading: errors, not progress bars
const NOISE = /^\s*(Bundling \d+%|Rendered \d+\/\d+|Encoded \d+\/\d+|Getting composition|\[INFO\]|[▀-▟]|⚡)/;
function tail(r: { out: string; err: string }, max = 3500) {
  const s = `${r.out}\n${r.err}`.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/[\r\n]+/).map((l) => l.trimEnd()).filter((l) => l.trim() && !NOISE.test(l)).slice(-60).join("\n");
  return s.length > max ? "…" + s.slice(-max) : s || "it exited without saying why";
}

// ── The shared Remotion install ─────────────────────────
// Installed once (npm ci from the pinned lockfile), plus Remotion's headless Chrome, then made read-only: every
// Remotion job links to it, so nothing written through that link can change what the server later runs. A new
// lockfile (a deploy that bumps Remotion) reinstalls on the next job.
const baseStatus: { state: "missing" | "installing" | "ready" | "failed"; step: string | null; progress: number | null; error: string | null; bytes: number | null } =
  { state: "missing", step: null, progress: null, error: null, bytes: null };
const LOCK = existsSync(join(KIT, "package-lock.json")) ? sha1(readFileSync(join(KIT, "package-lock.json"))) : "";
function readyInfo(): { lock: string; bytes: number; at: string } | null {
  try { const r = JSON.parse(readFileSync(join(BASE, ".ready"), "utf8")); return r.lock === LOCK ? r : null; } catch { return null; }
}
let installing: Promise<void> | null = null;
export function ensureBase() {
  if (RENDER_CMD || readyInfo()) return Promise.resolve();
  installing ??= install().finally(() => { installing = null; });
  return installing;
}
async function install() {
  const step = (s: string, p: number | null) => Object.assign(baseStatus, { state: "installing", step: s, progress: p, error: null });
  try {
    step("installing Remotion (npm ci — first run only, about a minute)", 2);
    if (existsSync(join(BASE, "node_modules"))) await exec("chmod", ["-R", "u+w", join(BASE, "node_modules")], { cwd: DIR, timeoutMs: 120_000, track: false });
    rmSync(BASE, { recursive: true, force: true });
    mkdirSync(BASE, { recursive: true });
    for (const f of ["package.json", "package-lock.json"]) cpSync(join(KIT, f), join(BASE, f));
    const npm = await exec("npm", ["ci", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: BASE, timeoutMs: INSTALL_MS, track: false, groups: ["network", "npm"] });
    if (npm.code !== 0) throw new Error(`npm ci failed${npm.timedOut ? " (timed out)" : ""}: ${tail(npm, 1500)}`);
    step("downloading Remotion's headless Chrome", 50);
    const br = await exec(process.execPath, [join(BASE, "node_modules/@remotion/cli/remotion-cli.js"), "browser", "ensure"], {
      cwd: BASE, timeoutMs: INSTALL_MS, track: false,
      onLine: (l) => { const m = l.match(/([\d.]+) Mb\/([\d.]+) Mb/); if (m) step(`downloading Remotion's headless Chrome · ${m[1]}/${m[2]} MB`, 50 + Math.round((45 * +m[1]) / +m[2])); },
    });
    if (br.code !== 0) throw new Error(`couldn't get Remotion's Chrome: ${tail(br, 1500)}`);
    await exec("chmod", ["-R", "a-w", join(BASE, "node_modules")], { cwd: BASE, timeoutMs: 120_000, track: false });
    const du = await exec("du", ["-sk", BASE], { cwd: BASE, timeoutMs: 60_000, track: false });
    const bytes = (parseInt(du.out) || 0) * 1024;
    writeFileSync(join(BASE, ".ready"), JSON.stringify({ lock: LOCK, bytes, at: now() }));
    chromePath = null;
    Object.assign(baseStatus, { state: "ready", step: null, progress: null, bytes });
  } catch (e: any) {
    Object.assign(baseStatus, { state: "failed", step: null, progress: null, error: e.message });
    throw e;
  }
}

// Where Remotion's headless Chrome is (asked once of the shared install). Without it nothing runs: fail closed.
let chromePath: string | null = null;
async function fenced(): Promise<Record<string, string>> {
  if (TOOLS_CMD || RENDER_CMD) return { BWOS_CHROME_WRAPPER: CHROME_WRAP, BWOS_CHROME_REAL: "", HYPERFRAMES_BROWSER_PATH: CHROME_WRAP, PRODUCER_HEADLESS_SHELL_PATH: CHROME_WRAP }; // the tests' stand-ins start no Chrome
  if (!chromePath || !existsSync(chromePath)) {
    await ensureBase();
    const r = await exec(process.execPath, [TOOLS, "chrome", BASE], { cwd: BASE, timeoutMs: 120_000, track: false, env: { BWOS_CHROME_WRAPPER: CHROME_WRAP } });
    const p = lastJson(r.out)?.path;
    if (r.code !== 0 || typeof p !== "string" || !existsSync(p)) throw new Error(`there's no headless Chrome to run the composition in: ${tail(r, 600)}`);
    chromePath = p;
  }
  return { BWOS_CHROME_WRAPPER: CHROME_WRAP, BWOS_CHROME_REAL: chromePath, HYPERFRAMES_BROWSER_PATH: CHROME_WRAP, PRODUCER_HEADLESS_SHELL_PATH: CHROME_WRAP };
}

// ── The job folder ──────────────────────────────────────
const artDir = (j: MotionJob) => ART_DIR[j.engine];
const refFiles = (j: MotionJob) => { const d = join(workDir(j.id), artDir(j), "refs"); return existsSync(d) ? readdirSync(d).filter((f) => !f.startsWith(".")).sort().map((f) => `${artDir(j)}/refs/${f}`) : []; };
const LINK = join("..", "..", "_remotion-base", "node_modules"); // from data/motion/<id>/work
function walk(dir: string, base = dir, out: string[] = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".DS_Store") continue;
    const f = join(dir, e.name);
    if (e.isDirectory()) walk(f, base, out);
    else if (e.isFile()) out.push(relative(base, f).split(sep).join("/"));
  }
  return out;
}

function prepare(job: MotionJob, r: Run) {
  const work = workDir(job.id);
  const { dir: skill, style } = skillOf(job.engine);
  if (!existsSync(work)) {
    mkdirSync(work, { recursive: true });
    // the skill's proven starter project (not its node_modules or sample renders), the skill itself, the brand art
    cpSync(join(skill, "reference"), work, { recursive: true, filter: (s) => !/(^|[/\\])(node_modules|renders|out|\.DS_Store)$/.test(relative(join(skill, "reference"), s)) });
    cpSync(join(skill, "SKILL.md"), join(work, "SKILL.md"));
    if (existsSync(join(skill, "references"))) cpSync(join(skill, "references"), join(work, "references"), { recursive: true });
    const art = join(work, artDir(job));
    // The owner's crew portraits and photos are his brand art; another instance's pieces use the references it's given
    if (STOCK) for (const d of ["bots", "brand"]) {
      const folder = join(ROOT, "public", d);
      if (existsSync(folder)) cpSync(folder, join(art, d), { recursive: true });
    }
    // a style of its own (motion.json) ships its art in reference/; the Field Manual skills get the OS's logo and Otto
    if (!style) {
      for (const f of ["logo-reversed.svg", "logo-brand.svg"]) if (existsSync(join(ROOT, "public", f))) cpSync(join(ROOT, "public", f), join(art, "brand", f));
      cpSync(join(ROOT, "public/bots/otto.png"), join(art, "otto.png")); // the worked example's staticFile('otto.png') / assets/otto.png
    }
    job.refs.forEach((p, i) => {
      const abs = library.resolveAsset(p).abs;
      cpSync(abs, join(art, "refs", `${i + 1}-${slug(p.split("/").pop()!.replace(/\.[^.]+$/, ""))}${extname(abs).toLowerCase()}`));
    });
    for (const f of walk(work)) job.trusted[f] = sha1(readFileSync(join(work, f)));
  }
  if (job.engine === "remotion") {
    linkBase(work);
    writeFileSync(join(work, "src", "job.ts"), `// Written by the ${PRODUCT} server for this job — don't edit: the render uses exactly these values.
export const JOB = {id: 'Main', width: ${job.width}, height: ${job.height}, fps: ${job.fps}, durationInFrames: ${frames(job)}} as const;
`);
    job.trusted["src/job.ts"] = sha1(readFileSync(join(work, "src", "job.ts")));
  }
  writeFileSync(join(work, "BRIEF.md"), brief(job, r));
  save(job);
}

// work/node_modules must be exactly our link to the shared install — put it back if anything changed it
function linkBase(work: string) {
  const nm = join(work, "node_modules");
  try { if (lstatSync(nm).isSymbolicLink() && readlinkSync(nm) === LINK) return; rmSync(nm, { recursive: true, force: true }); } catch {}
  symlinkSync(LINK, nm);
}

// Things in the folder that a renderer or an agent CLI would load or run: config files, env files, agent settings.
const SCRUB = /^(remotion\.config\.[cm]?[jt]s|\.env.*|\.npmrc|\.yarnrc.*|\.claude|\.codex|\.agents|\.mcp\.json|CLAUDE(\.local)?\.md|AGENTS\.md|hyperframes\.json)$/;
function scrub(job: MotionJob, r: Run) {
  const work = workDir(job.id);
  for (const name of readdirSync(work)) {
    if (!SCRUB.test(name)) continue;
    rmSync(join(work, name), { recursive: true, force: true });
    if (!r.adjusted.includes(`removed ${name}`)) r.adjusted.push(`removed ${name}`);
  }
  if (job.engine === "remotion") linkBase(work);
}

// Anything that fetches at render time is refused before Chrome sees it: the model has no network, and neither does
// what it writes. Fonts come from @remotion/google-fonts or the local fonts/ folder; SVG namespaces are fine.
const NET = /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|import\s*\(\s*["'`]https?:|\bhttps?:\/\/(?!www\.w3\.org\/|fonts\.(?:googleapis|gstatic)\.com)[^\s"'`)<>]+/;
const CODE = /\.(tsx?|jsx?|mjs|cjs|html?|css|svg)$/i;
// a webpack inline loader ("!!./x.cjs!./y"): code the bundler would run on this server. motion-tools.mjs refuses any
// loader that isn't Remotion's own too; this says it plainly before anything is bundled
// (any string shaped like one, wherever it is: a comment between "from" and the string doesn't hide it)
const LOADER = /(["'`])(?:!!|-!)[^"'`\n]*\1|(["'`])[^"'`\n]*!\.{1,2}\/[^"'`\n]*\2/;
function problems(job: MotionJob): string | null {
  const work = workDir(job.id);
  for (const f of walk(work)) {
    if (!CODE.test(f)) continue;
    const body = readFileSync(join(work, f));
    if (job.trusted[f] === sha1(body)) continue;
    const m = String(body).match(NET);
    if (m) return `${f} reaches for the network (${m[0].slice(0, 80)}). A composition can't load anything remote — use the files in ${artDir(job)}/ and the fonts already set up.`;
    const l = String(body).match(LOADER);
    if (l) return `${f} imports through a loader of its own (${l[0].slice(0, 80)}). Import files plainly: no "!" in an import.`;
  }
  if (job.engine === "remotion" && !["src/index.ts", "src/index.tsx"].some((f) => existsSync(join(work, f)))) return "src/index.ts is missing — it has to call registerRoot(RemotionRoot)";
  if (job.engine === "hyperframes") {
    if (!existsSync(join(work, "index.html"))) return "index.html is missing";
    if (!/data-composition-id\s*=/.test(readFileSync(join(work, "index.html"), "utf8"))) return "index.html has no root element with data-composition-id";
  }
  return null;
}

// HyperFrames reads size and length from the root element: hold it to what the owner picked.
function pinRoot(job: MotionJob) {
  const f = join(workDir(job.id), "index.html"), html = readFileSync(f, "utf8");
  const m = html.match(/<[a-z][^>]*\bdata-composition-id\s*=\s*["'][^"']*["'][^>]*>/i);
  if (!m) return [];
  let tag = m[0];
  const fixed: string[] = [];
  for (const [k, v] of Object.entries({ "data-start": 0, "data-width": job.width, "data-height": job.height, "data-duration": job.seconds })) {
    const re = new RegExp(`\\s${k}\\s*=\\s*["']([^"']*)["']`, "i"), cur = tag.match(re);
    if (cur && Number(cur[1]) === v) continue;
    tag = cur ? tag.replace(re, ` ${k}="${v}"`) : tag.replace(/\s*\/?>$/, (end) => ` ${k}="${v}"${end}`);
    fixed.push(`${k}="${v}"`);
  }
  if (fixed.length) writeFileSync(f, html.replace(m[0], tag));
  return fixed;
}

function snapshot(job: MotionJob, n: number) {
  const work = workDir(job.id), to = join(jobDir(job.id), "versions", `v${n}`);
  if (!existsSync(work)) return;
  rmSync(to, { recursive: true, force: true });
  for (const f of walk(work)) {
    // what the model wrote, plus the brief it had — not the files copied in untouched
    if (!/\.(tsx?|jsx?|mjs|cjs|html?|css|json|md)$/i.test(f) || job.trusted[f] === sha1(readFileSync(join(work, f)))) continue;
    mkdirSync(dirname(join(to, f)), { recursive: true });
    cpSync(join(work, f), join(to, f));
  }
}

// ── What the model is told ──────────────────────────────
const CREW = "apollo, jade, mira, otto, vulcan";
// named() puts this instance's names into the OS's wording. What the owner typed, the file names and the skill's own lines
// aren't the OS's wording: they're set aside (keep) and put back afterwards, exactly as written.
function worded(build: (keep: (s: string) => string) => string) {
  const kept: string[] = [];
  return named(build((s) => `\u0001${kept.push(s) - 1}\u0001`)).replace(/\u0001(\d+)\u0001/g, (_m, i) => kept[+i]);
}

function brief(job: MotionJob, r: Run) {
  const { style } = skillOf(job.engine);
  const a = artDir(job), use = (p: string) => (job.engine === "remotion" ? `staticFile('${p}')` : `${a}/${p}`);
  const refs = refFiles(job).map((f) => f.split("/").pop()!);
  const revisions = job.runs.filter((x) => (x.feedback || x.notes?.length) && x.n <= r.n);
  return worded((keep) => `# Motion brief — job ${job.id}, version ${r.n}

## What Bruce asked for
${keep(job.prompt)}

## Format — the server renders exactly this
- ${job.width}×${job.height} (${job.aspect}, ${SHAPES[job.aspect].label}) · ${job.fps} fps · ${job.seconds} s = ${frames(job)} frames
- Engine: ${job.engine === "remotion" ? "Remotion 4 (React 18 → MP4)" : "HyperFrames (HTML + GSAP → MP4)"}
${contract(job, style, keep).map((l) => `- ${l}`).join("\n")}

## Images you can use
${STOCK ? `- The crew (${CREW}): ${use("bots/otto.png")} and the others in ${a}/bots/ — white-background cel-shade art; always inside a photo panel, never floating on dark.
${existsSync(join(ROOT, "public/brand/bruce-full.jpg")) ? `- Bruce: ${use("brand/bruce-full.jpg")}, ${use("brand/bruce-poses.jpg")}\n` : ""}- Logo: ${use("brand/logo-reversed.svg")} (on dark grounds), ${use("brand/logo-brand.svg")}
` : ""}${style?.art.length ? `${keep(style.art.map((x) => `- ${x.note}: ${use(x.path)}`).join("\n"))}\n` : ""}${refs.length ? `- Bruce's reference images — look at them and use them the way he described:\n${keep(refs.map((f) => `  - ${use(`refs/${f}`)}`).join("\n"))}` : "- No reference images for this one."}
${revisions.length ? `\n## Revisions so far\n${revisions.map((x) => `- v${x.n} — Bruce: ${x.feedback ? `“${keep(x.feedback)}”` : ""}${x.notes?.length ? `${x.feedback ? " + " : ""}${x.notes.length} note${x.notes.length > 1 ? "s" : ""} on frames` : ""}`).join("\n")}\n` : ""}
${style ? keep(`## ${style.name}, short (SKILL.md has all of it — it wins)\n${style.short.map((l) => `- ${l}`).join("\n")}`) : `## The Field Manual, short (SKILL.md has all of it — it wins)
- Grounds: Night Ops #15181C by default, Bone #E8E4DA for document-style shots. Olive #3A4139 lines and panels.
- Signal Yellow #FEB019 marks ONE hero element per shot. Alert Red #C7392B only for section numbers and warnings.
- Type: Big Shoulders 800 ALL CAPS display (never wraps — shorten or step down), Barlow body, Barlow Condensed chips, IBM Plex Mono labels (caps, tracked).
- Motion: STAMP, TYPE-ON, WIPE, SLIDE-CLIP, TICK, CUT — nothing else. One ease. Animate in, then HOLD. No spring(), bounces, fades between shots, blur, glow, Ken Burns or rotation tweens.
- Square corners, flat fills, no gradients or shadows (the hazard and texture stripes are the only patterns). ${job.aspect === "9:16" ? "64" : "96"}px gutters.
- Voice: mission-brief copy, OP-NN // TOPIC tags, no hype words, no emoji. Placeholder numbers and dates are TBD, never invented.`}
`);
}

// The lines every project must keep (the server depends on them), plus the ones about this style's own project: the
// skill's motion.json "contract", or, for the Field Manual skills, the lines that have always been here.
function contract(job: MotionJob, style: Style | null, keep: (s: string) => string) {
  const own = style ? style.contract.map(keep) : null;
  return job.engine === "remotion" ? [
    "Entry src/index.ts → src/Root.tsx. Register exactly ONE <Composition id=\"Main\"> and give it {...JOB} from src/job.ts (width, height, fps, durationInFrames) — the server renders \"Main\" at exactly those values.",
    ...(own ?? ["Build with src/brand.ts (tokens + motion helpers) and src/components/FieldManual.tsx (motifs); add components under src/ as needed, don't delete those two."]),
    `Only remotion, @remotion/google-fonts and react are installed.${own ? "" : " Keep the font imports in brand.ts (module BigShoulders, not BigShouldersDisplay)."}`,
    "Images only from public/ via staticFile(). No remote URLs, no fetch().",
    "Don't add remotion.config.ts, .env or package changes — the server removes them.",
  ] : [
    `index.html is the composition. Its root element: id="root" data-composition-id="main" data-start="0" data-width="${job.width}" data-height="${job.height}" data-duration="${job.seconds}" — the server renders it at exactly that size and length.`,
    `Register the paused GSAP timeline at window.__timelines["main"].${own ? "" : " Use vendor/gsap.min.js and the @font-face rules for fonts/ already in the file."}`,
    `Put the ground colour on a full-bleed child, not the root.${own ? "" : " Hard cuts between shots."}`,
    ...(own ?? []),
    "Images only from assets/. No remote URLs, no fetch().",
    "Don't add .env or hyperframes.json — the server removes them.",
  ];
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(2).padStart(5, "0")}`;
const MARK_WORDS: Record<Mark["kind"], string> = { pen: "a line drawn", arrow: "an arrow", box: "a box", circle: "a circle", pin: "a pin" };
function firstTask(job: MotionJob, r: Run) {
  if (r.n === 1) return named(job.engine === "remotion"
    ? `Make version 1 now. src/Root.tsx is still the skill's worked example${skillOf(job.engine).style ? "" : " (the OpBrief composition)"} — replace it with Bruce's piece.`
    : "Make version 1 now. index.html is still the skill's worked example — rewrite it as Bruce's piece.");
  const prev = job.runs.find((x) => x.n === r.n - 1);
  const saw = prev?.status === "done" || prev?.status === "ready" ? `watched version ${r.n - 1}` : prev?.status === "canceled" ? `stopped version ${r.n - 1} before it finished`
    : `saw version ${r.n - 1} fail${prev?.error ? ` (${prev.error.split("\n")[0].slice(0, 200)})` : ""}`;
  const notes = job.notes.filter((x) => r.notes.includes(x.id));
  const pics = new Set(notePics(job));
  const lines = noteLines(job, r);
  return `${named(`Bruce ${saw} and wants this for version ${r.n}:`)}
${r.feedback ? `“${r.feedback}”\n` : ""}${notes.length ? `${named(`His notes, each pinned to a frame (${job.fps} fps; frame 0 is the first; times are m:ss.hh):`)}
${lines.join("\n")}
${pics.size ? `${named("Look at every picture first (they're PNGs in this folder): the marks show the exact spot.")}\n` : ""}` : ""}${named("Revise the composition in place: change what he asked for, keep the rest.")}${notes.length ? `
${named("End your reply with one line per note, exactly like this (the OS reads them):")}
NOTE <id>: fixed — what you changed
NOTE <id>: not fixed — why` : ""}`;
}

// The notes this version was asked to fix, one line each, with where its picture is in the folder
function noteLines(job: MotionJob, r: Run) {
  const pics = new Set(notePics(job));
  return job.notes.filter((x) => r.notes.includes(x.id)).map((x, i) => {
    const pic = `notes/v${r.n}/${x.id}.png`, marked = [...new Set(x.marks.map((m) => MARK_WORDS[m.kind]))].join(", ");
    const at = `at ${clock(x.frame / job.fps)} (frame ${x.frame}${x.to !== null ? `, through ${clock(x.to / job.fps)}, frame ${x.to}` : ""}) of version ${x.n}`;
    return `${i + 1}. NOTE ${x.id}, ${at}${x.again ? `, sent back ${x.again}× because it was still there` : ""}: “${x.text}”`
      + (pics.has(pic) ? `\n   Picture: ${pic} — that frame${marked ? `, with ${marked} where he means` : ""}.` : "");
  });
}

const fixTask = (error: string, notes: string[] = []) => `THE BUILD FAILED. The server tried to build your composition into the page it previews and renders, and got this:
\`\`\`
${error}
\`\`\`
Fix the composition so it builds — change only what's needed and keep the design. You can't run anything, so read the error carefully.${notes.length ? `
${named("This version was also asked to fix these notes (the folder has the changes made for them):")}
${notes.join("\n")}
${named("End your reply with one line per note, as each stands once it builds (the OS reads these, not the first answer):")}
NOTE <id>: fixed — what you changed
NOTE <id>: not fixed — why` : ""}`;

// Notes are sent with their pictures: one still being drawn is waited for (a minute at most), so a note marked and sent
// at once doesn't go without it (Codex review, 2026-11-15). One that can't be drawn goes without, its words still sent.
async function picturesOf(job: MotionJob, r: Run, set: (p: Partial<Run>) => void) {
  const pending = () => job.notes.filter((x) => r.notes.includes(x.id) && !x.picture && !x.pictureError);
  if (!pending().length) return;
  set({ activity: "waiting for the notes' pictures" });
  for (const x of pending()) ensurePicture(job, x); // one lost to a restart
  const until = Date.now() + 60_000;
  while (pending().length && Date.now() < until) { live(); await new Promise((ok) => setTimeout(ok, 250)); }
}

// The note pictures the writer gets for this version: copied into work/notes/vN/ (the only folder it can read), the
// ones from earlier versions taken out. Not part of the composition: nothing under notes/ is bundled or rendered.
function stageNotes(job: MotionJob, r: Run) {
  const to = join(workDir(job.id), "notes");
  rmSync(to, { recursive: true, force: true });
  for (const x of job.notes.filter((nt) => r.notes.includes(nt.id) && nt.picture)) {
    const from = join(jobDir(job.id), x.picture!);
    if (!existsSync(from)) continue;
    mkdirSync(join(to, `v${r.n}`), { recursive: true });
    cpSync(from, join(to, `v${r.n}`, `${x.id}.png`));
  }
}
function notePics(job: MotionJob) {
  const r = job.runs.at(-1), d = r ? join(workDir(job.id), "notes", `v${r.n}`) : "";
  return d && existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".png")).sort().map((f) => `notes/v${r!.n}/${f}`) : [];
}
// What the writer said about each note ("NOTE <id>: fixed — …" / "not fixed — …"). Fixed ones wait for the owner's check;
// a "not fixed" goes back to open with the reason. A note it didn't mention counts as fixed, for the owner to check.
// horizontal space only: a bare "fixed" line must not take the next note's line as its words (Codex review, 2026-11-15)
const VERDICT = /^[ \t>*-]*NOTE[ \t]+([0-9a-f]{6,12})[ \t]*:[ \t]*(fixed|not fixed)\b[ \t]*(?:[—–:-]+[ \t]*)?(.*)$/gim;
function verdicts(job: MotionJob, r: Run, said: string) {
  const got = new Map<string, { fixed: boolean; line: string }>();
  for (const m of said.matchAll(VERDICT)) got.set(m[1], { fixed: m[2].toLowerCase() === "fixed", line: m[3].trim().slice(0, 400) });
  for (const nt of job.notes) {
    if (!r.notes.includes(nt.id) || nt.status !== "sent") continue;
    const v = got.get(nt.id);
    if (v && !v.fixed) Object.assign(nt, { status: "open", sentIn: null, reply: v.line || "not fixed" });
    else Object.assign(nt, { status: "fixed", reply: v ? v.line || null : null });
  }
  save(job);
}

const INTRO = (job: MotionJob) => worded((keep) => `You are the motion designer for Bruce Works${STOCK ? " (Bruce's company; YouTube channel BRUCE WORKS)" : ""}. This folder is a prepared ${ENGINES[job.engine].name} project. Make the motion graphic in BRIEF.md.

How this works:
- You can read and edit files in this folder only. You have no shell and no network: don't try to install, build, preview or render anything. The render, still and snapshot steps in SKILL.md are done for you.
- When you finish, the Baselyn OS server renders it to MP4. If the render fails you get the error back once to fix it.
- SKILL.md is the ${keep(skillOf(job.engine).style?.name ?? "Field Manual")} style guide: follow its motion doctrine and brand checklist exactly.
- Keep every piece of on-screen copy in one CONFIG object at the top of the main file, so Bruce can change words without touching the animation.
- Finish with a 1–3 line reply: what you made, and anything left as a placeholder.`);

function briefing(job: MotionJob, task: string) {
  const work = workDir(job.id);
  const files = walk(work).filter((f) => job.engine === "remotion" ? /^src\/.*\.(tsx?|jsx?|css)$/.test(f) : /\.(html?|css|m?js)$/.test(f) && !f.startsWith("vendor/"));
  let room = 150_000;
  const shown = files.map((f) => {
    const body = readFileSync(join(work, f), "utf8");
    if (body.length > room) return `--- ${f} --- (${body.length} characters; read it from the folder)`;
    room -= body.length;
    return `--- ${f} ---\n${body}`;
  });
  return `${INTRO(job)}

=== BRIEF.md ===
${readFileSync(join(work, "BRIEF.md"), "utf8")}
=== SKILL.md — the style guide ===
${readFileSync(join(work, "SKILL.md"), "utf8")}
=== The files in the folder now ===
${shown.join("\n\n")}

=== Your task ===
${task}`;
}

// ── The model writes ────────────────────────────────────
function fingerprint(work: string) {
  return new Map(walk(work).map((f) => [f, sha1(readFileSync(join(work, f)))] as const));
}
async function write(job: MotionJob, r: Run, set: (p: Partial<Run>) => void, task: string) {
  live();
  const work = workDir(job.id), who = r.via === "claude" ? "Claude" : "Codex";
  scrub(job, r);
  writeFileSync(join(work, "BRIEF.md"), brief(job, r));
  const before = fingerprint(work);
  set({ status: "writing", progress: null, activity: `${who} is writing the composition` });
  const t0 = Date.now();
  const act = (a: string) => set({ activity: a });
  const res = r.via === "claude" ? await viaClaude(work, briefing(job, task), r.model, act) : await viaCodex(job, briefing(job, task), r.model, act);
  r.writeMs = (r.writeMs ?? 0) + Date.now() - t0;
  live();
  scrub(job, r);
  const after = fingerprint(work);
  const changed = [...after].filter(([f, h]) => before.get(f) !== h).map(([f]) => f).concat([...before.keys()].filter((f) => !after.has(f)));
  set({ by: `${r.via}${res.model ? ` (${res.model})` : ""}`, note: res.text.trim().slice(0, 1500) || r.note, changed: [...new Set([...r.changed, ...changed])] });
  if (!changed.length) throw new Error(`${who} finished without changing the composition${res.text.trim() ? ` — it said: ${res.text.trim().slice(0, 400)}` : ""}`);
  return res.text;
}

const rel = (work: string, p: unknown) => (typeof p === "string" ? relative(work, resolve(work, p)) || p : "a file");

// Claude Code, headless: only file tools exist, and only for this folder. No settings files (so no hooks or extra
// permissions from anywhere), no MCP servers, no skills, no CLAUDE.md/AGENTS.md from the folders above.
function viaClaude(work: string, prompt: string, model: string, act: (a: string) => void) {
  const args = [
    "-p", "--output-format", "stream-json", "--verbose", // session saved, so its usage is counted (AI spend, the 8 AM report)
    "--tools", "Read,Write,Edit,Glob,Grep",
    "--allowedTools", ...["Read", "Write", "Edit", "Glob", "Grep"].map((t) => `${t}(./**)`),
    "--disallowedTools", "Write(./node_modules/**)", "Edit(./node_modules/**)",
    "--permission-mode", "dontAsk", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands",
    "--settings", JSON.stringify({ claudeMdExcludes: ["**/CLAUDE.md", "**/CLAUDE.local.md", "**/AGENTS.md"] }),
    ...claudeArgs(model),
    "--append-system-prompt", `You are running headless inside ${PRODUCT} (Studio → Motion). Edit files only in the current folder. There is no shell and no network; the server renders the video after you finish.`,
  ];
  let result: any = null, seen = "";
  return exec(CLAUDE_BIN, args, {
    cwd: work, timeoutMs: WRITE_MS, input: prompt,
    onLine: (l) => {
      let e: any;
      try { e = JSON.parse(l); } catch { return; }
      if (e.type === "system" && e.subtype === "init" && typeof e.model === "string") seen = e.model;
      if (e.type === "assistant") for (const c of e.message?.content ?? []) {
        if (c.type === "tool_use") act(`${({ Write: "wrote", Edit: "edited", Read: "read" } as Record<string, string>)[c.name] ?? c.name.toLowerCase()} ${rel(work, c.input?.file_path ?? c.input?.pattern ?? c.input?.path)}`);
      }
      if (e.type === "result") result = e;
    },
  }).then((x) => {
    if (x.timedOut) throw new Error(`Claude took longer than ${mins(WRITE_MS)} and was stopped`);
    if (!result) { observe("claude", false, x.err); throw new Error(tail({ out: "", err: x.err }, 600) || `claude exited ${x.code}`); }
    if (result.is_error) { observe("claude", false, String(result.result ?? result.subtype ?? "")); throw new Error(`Claude: ${String(result.result || result.subtype || "error").slice(0, 600)}`); }
    observe("claude", true);
    return { text: String(result.result ?? ""), model: modelLabel(model, Object.keys(result.modelUsage ?? {})[0] || seen) };
  });
}

// Codex: its shell, apps, plugins, hooks, image tools and web search are switched off and its own config ignored,
// so apply_patch inside the workspace is the only thing it can do. It can't read files without a shell, which is
// why the current files travel in the prompt; reference images are attached.
const CODEX_OFF = ["shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "image_generation", "goals", "view_image", "hooks"];
function viaCodex(job: MotionJob, prompt: string, model: string, act: (a: string) => void) {
  const work = workDir(job.id), m = model || modelsFor("codex").default || "";
  const refs = [...refFiles(job), ...notePics(job)].map((f) => join(work, f));
  const args = [
    "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
    "-s", "workspace-write", ...CODEX_OFF.flatMap((f) => ["--disable", f]),
    "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0", ...codexArgs(m, "medium"),
    "-C", work, ...refs.flatMap((f) => ["-i", f]), "--", "-",
  ];
  let answer = "", err = "", seen = "";
  return exec(CODEX_BIN, args, {
    cwd: work, timeoutMs: WRITE_MS, input: prompt,
    onLine: (l) => {
      let e: any;
      try { e = JSON.parse(l); } catch { return; }
      if (e.item?.type === "file_change") for (const c of e.item.changes ?? []) act(`${c.kind === "add" ? "wrote" : c.kind === "delete" ? "deleted" : "edited"} ${rel(work, c.path)}`);
      if (e.item?.type === "agent_message") answer = String(e.item.text ?? "");
      if (e.type === "turn.failed") err = e.error?.message ?? "codex turn failed";
      if (e.type === "error") err = e.message ?? "codex error";
      if (typeof e.model === "string") seen = e.model;
    },
  }).then((x) => {
    if (x.timedOut) throw new Error(`Codex took longer than ${mins(WRITE_MS)} and was stopped`);
    if (x.code !== 0 || err) { observe("codex", false, `${err}\n${x.err}`); throw new Error(`Codex: ${(err || tail({ out: "", err: x.err }, 600) || `exited ${x.code}`).slice(0, 600)}`); }
    observe("codex", true);
    return { text: answer, model: modelLabel(m, seen) };
  });
}

// ── The server renders ──────────────────────────────────
function progressOf(line: string): { p: number; a: string } | null {
  const s = line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  let m;
  if ((m = s.match(/Bundling (\d+)%/))) return { p: Math.round(+m[1] / 10), a: "bundling" };
  if ((m = s.match(/Rendered (\d+)\/(\d+)/))) return { p: 10 + Math.round((80 * +m[1]) / +m[2]), a: `rendered ${m[1]}/${m[2]} frames` };
  if ((m = s.match(/Encoded (\d+)\/(\d+)/))) return { p: 90 + Math.round((10 * +m[1]) / +m[2]), a: "encoding" };
  if ((m = s.match(/(?:[▀-▟]|^|\s)(\d{1,3})%\s+([A-Z][^[\n]*)/))) return { p: Math.min(100, +m[1]), a: m[2].trim().toLowerCase() }; // HyperFrames' bar
  return null;
}

// ── The preview: built once per version; the Edit Bay plays it live and Render renders exactly it ──
const previewRel = (n: number) => `preview/v${n}`;
export function previewAbs(job: MotionJob, r: Run) {
  if (!r.preview) return null;
  const d = join(jobDir(job.id), r.preview);
  return existsSync(d) ? d : null;
}
const lastJson = (out: string) => { for (const l of out.split("\n").reverse()) { try { const v = JSON.parse(l); if (v && typeof v === "object") return v; } catch {} } return null; };
const HF_SKIP = /(^|[/\\])(node_modules|\.hyperframes|renders|out|notes|\.DS_Store)$/;
// The built page runs in headless Chrome on this server too (the check, note pictures, the render), and there nothing
// else fences it: this policy, written into the page itself, lets it reach only where it's served from and Google's
// fonts, so a composition can't call anything else on this machine or the home network (scripts can't lift a policy
// already in the page). Remotion's bundle gets it from motion-tools.mjs (BWOS_FENCE), a HyperFrames copy here. The
// Edit Bay's live page (server/preview.ts) takes it out and sends its own, stricter one.
export const FENCE = `<meta http-equiv="Content-Security-Policy" data-bwos-fence content="default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://fonts.gstatic.com https://fonts.googleapis.com; form-action 'none'; base-uri 'self'; object-src 'none'">`;
export const UNFENCE = /<meta http-equiv="Content-Security-Policy" data-bwos-fence[^>]*>/g;
function fenceHtml(file: string) {
  writeFileSync(file, preview.atTop(readFileSync(file, "utf8").replace(UNFENCE, ""), FENCE));
}

async function build(job: MotionJob, r: Run, set: (p: Partial<Run>) => void): Promise<{ ok: true } | { error: string }> {
  live();
  const dir = jobDir(job.id), work = workDir(job.id);
  scrub(job, r);
  const problem = problems(job);
  if (problem) return { error: problem };
  if (job.engine === "hyperframes") {
    const fixed = pinRoot(job);
    if (fixed.length) r.adjusted.push(`set ${fixed.join(" ")} on the index.html root`);
  }
  const out = join(dir, previewRel(r.n)), tmp = `${out}.partial`;
  rmSync(tmp, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(dirname(out), { recursive: true });
  set({ status: "building", progress: null, activity: "building the preview" });
  const t0 = Date.now();
  if (job.engine === "remotion") {
    const onLine = (l: string) => { const p = progressOf(l); if (p) set({ progress: p.p * 6, activity: "building the preview" }); };
    const env = { BWOS_FENCE: FENCE, ...(await fenced()) };
    const res = TOOLS_CMD
      ? await exec(TOOLS_CMD, ["bundle", "remotion", work, tmp], { cwd: dir, timeoutMs: RENDER_MS, onLine, env })
      : await exec(process.execPath, [TOOLS, "bundle", BASE, work, tmp], { cwd: dir, timeoutMs: RENDER_MS, onLine, env });
    live();
    const info = lastJson(res.out);
    if (res.timedOut) return { error: `building the preview took longer than ${mins(RENDER_MS)}` };
    if (res.code !== 0 || !info?.ok) return { error: tail(res) };
    // the composition has to be what the owner picked: the render pins it, so the preview has to be it too
    if (info.width !== job.width || info.height !== job.height || info.fps !== job.fps || info.frames !== frames(job))
      return { error: `The composition "${info.id}" is ${info.width}×${info.height}, ${info.fps} fps, ${info.frames} frames. It has to take {...JOB} from src/job.ts: ${job.width}×${job.height}, ${job.fps} fps, ${frames(job)} frames.` };
    r.comp = String(info.id);
  } else {
    cpSync(work, tmp, { recursive: true, filter: (f) => !HF_SKIP.test(relative(work, f)) || relative(work, f) === "" });
    fenceHtml(join(tmp, "index.html"));
    r.comp = "main";
  }
  // the check: a few frames drawn headless, the way the render draws them (a composition that throws stops here, not
  // in the owner's preview), and the held last frame is the version's poster
  set({ activity: "checking a few frames" });
  const held = Math.max(0, Math.min(frames(job) - 1, Math.round((job.seconds - 0.25) * job.fps)));
  const shots = await stills(job, r, tmp, [0, Math.floor((frames(job) - 1) / 2), held], join(dir, ".stills", `v${r.n}`), true);
  live();
  if ("error" in shots) { rmSync(tmp, { recursive: true, force: true }); return { error: shots.error }; }
  renameSync(tmp, out);
  try {
    mkdirSync(join(dir, "renders"), { recursive: true });
    await sharp(shots.get(held)!).jpeg({ quality: 82 }).toFile(join(dir, "renders", `v${r.n}.jpg`));
    r.posterFile = `renders/v${r.n}.jpg`;
  } catch {}
  rmSync(join(dir, ".stills", `v${r.n}`), { recursive: true, force: true });
  Object.assign(r, { preview: previewRel(r.n), buildMs: Date.now() - t0 });
  return { ok: true };
}

// Only the newest previews are kept (a bundle is ~10 MB); an older version keeps its poster, its MP4 if it was rendered,
// and its notes. A version that was never rendered can't be once its preview is gone: send a note to make it again.
function prune(job: MotionJob) {
  const kept = job.runs.filter((x) => x.preview).slice(-PREVIEWS_KEPT);
  for (const x of job.runs) {
    if (!x.preview || kept.includes(x)) continue;
    rmSync(join(jobDir(job.id), x.preview), { recursive: true, force: true });
    x.preview = null;
  }
  save(job);
}

// Frames drawn from a version's preview, headless: Remotion's renderer from the bundle, or `hyperframes snapshot` on
// the project. Each frame becomes a PNG in `out`. `check` = part of a version's build (tracked: cancel stops it).
async function stills(job: MotionJob, r: Run, src: string, list: number[], out: string, check = false): Promise<Map<number, string> | { error: string }> {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const want = [...new Set(list.map((f) => Math.max(0, Math.min(frames(job) - 1, Math.round(f)))))];
  let env: Record<string, string>;
  try { env = await fenced(); } catch (e: any) { return { error: e.message }; }
  const o = { cwd: jobDir(job.id), timeoutMs: 3 * 60_000, track: check, env };
  let res: Done;
  if (TOOLS_CMD) res = await exec(TOOLS_CMD, ["stills", job.engine, src, out, want.join(",")], o);
  else if (job.engine === "remotion") res = await exec(process.execPath, [TOOLS, "stills", BASE, src, r.comp ?? "Main", out, want.join(",")], o);
  // run from the job folder, not the project: HyperFrames loads a .env from its working directory
  else res = await exec(HF_BIN, ["snapshot", src, "--at", want.map((f) => +(f / job.fps).toFixed(3)).join(","), "--no-end", "--keep", "-o", out, "--json"], o);
  if (res.timedOut) return { error: "drawing frames took longer than 3 min" };
  if (res.code !== 0) return { error: tail(res) };
  const got = new Map<number, string>();
  if (job.engine === "hyperframes" && !TOOLS_CMD) {
    for (const m of res.out.matchAll(/"path"\s*:\s*"((?:[^"\\]|\\.)*)"\s*,\s*"time"\s*:\s*([\d.]+)/g)) {
      const f = Math.round(Number(m[2]) * job.fps), abs = JSON.parse(`"${m[1]}"`);
      if (want.includes(f) && existsSync(abs)) got.set(f, abs);
    }
  } else for (const f of want) if (existsSync(join(out, `f${f}.png`))) got.set(f, join(out, `f${f}.png`));
  const missing = want.filter((f) => !got.has(f));
  return missing.length ? { error: `frame${missing.length > 1 ? "s" : ""} ${missing.join(", ")} didn't come out:\n${tail(res, 1500)}` } : got;
}

// ── The server renders (a version that's ready, from its preview) ──
async function render(job: MotionJob, r: Run, set: (p: Partial<Run>) => void): Promise<{ file: string } | { error: string }> {
  live();
  const dir = jobDir(job.id), src = previewAbs(job, r);
  if (!src) return { error: `v${r.n}'s preview isn't kept any more` };
  mkdirSync(join(dir, "renders"), { recursive: true });
  const out = join(dir, "renders", `.v${r.n}.partial.mp4`);
  rmSync(out, { force: true });
  set({ status: "rendering", progress: 0, activity: "starting the renderer" });
  const t0 = Date.now();
  let last = -1;
  const onLine = (l: string) => { const p = progressOf(l); if (p && p.p !== last) { last = p.p; set({ progress: p.p, activity: p.a }); } };
  // renders run at low priority, so the OS (and everything else on this machine) stays quick meanwhile
  const low = (cmd: string, args: string[]) => (existsSync("/usr/bin/nice") ? ["/usr/bin/nice", ["-n", "10", cmd, ...args]] as const : [cmd, args] as const);
  let res: Done;
  let env: Record<string, string>;
  try { env = await fenced(); } catch (e: any) { return { error: e.message }; }
  if (RENDER_CMD) {
    res = await exec(RENDER_CMD, [job.engine, src, out], {
      cwd: dir, timeoutMs: RENDER_MS, onLine,
      env: { ...env, MOTION_WIDTH: String(job.width), MOTION_HEIGHT: String(job.height), MOTION_FPS: String(job.fps), MOTION_FRAMES: String(frames(job)) },
    });
  } else if (job.engine === "remotion") {
    // Remotion's CLI from the read-only install, rendering the bundle the preview played (no second bundle)
    const [cmd, args] = low(process.execPath, [
      join(BASE, "node_modules/@remotion/cli/remotion-cli.js"), "render", src, r.comp ?? "Main", out, "--overwrite", "--log=info",
      `--width=${job.width}`, `--height=${job.height}`, `--fps=${job.fps}`, `--duration=${frames(job)}`, `--browser-executable=${CHROME_WRAP}`,
    ]);
    res = await exec(cmd, [...args], { cwd: dir, timeoutMs: RENDER_MS, onLine, env });
  } else {
    const [cmd, args] = low(HF_BIN, ["render", src, "-o", out, "--fps", String(job.fps), "--quality", "standard", "--strict"]);
    res = await exec(cmd, [...args], { cwd: dir, timeoutMs: RENDER_MS, onLine, env });
  }
  r.renderMs = (r.renderMs ?? 0) + Date.now() - t0;
  live();
  if (res.timedOut) return { error: `the render took longer than ${mins(RENDER_MS)} and was stopped — look for something that never finishes (a loop, a delayRender that's never continued, a huge image)` };
  if (res.code !== 0 || !existsSync(out) || !statSync(out).size) return { error: tail(res) };
  return { file: out };
}

// ── Notes on frames ─────────────────────────────────────
const NID = /^[0-9a-f]{8}$/;
const KINDS = new Set<Mark["kind"]>(["pen", "arrow", "box", "circle", "pin"]);
const bad = (m: string) => Object.assign(new Error(m), { code: 400 });
function marksOf(v: unknown): Mark[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_MARKS) throw bad(`marks: up to ${MAX_MARKS}`);
  return v.map((m: any, i) => {
    const kind = String(m?.kind) as Mark["kind"];
    if (!KINDS.has(kind)) throw bad(`marks[${i}]: pen, arrow, box, circle or pin`);
    const pts = Array.isArray(m.pts) ? m.pts.map(Number) : [];
    const need = kind === "pin" ? 2 : 4;
    if (pts.length < need || pts.length % 2 || pts.length > MARK_POINTS * 2 || (kind !== "pen" && pts.length !== need)) throw bad(`marks[${i}]: the wrong number of points for a ${kind}`);
    if (pts.some((p: number) => !Number.isFinite(p) || p < 0 || p > 1)) throw bad(`marks[${i}]: points are 0–1 of the frame`);
    const color = String(m.color ?? "#FEB019");
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw bad(`marks[${i}]: a colour like #FEB019`);
    return { kind, pts: pts.map((p: number) => Math.round(p * 10000) / 10000), color: color.toUpperCase() };
  });
}
function noteText(v: unknown) {
  const t = String(v ?? "").trim();
  if (!t) throw bad("say what's wrong here");
  if (t.length > NOTE_TEXT) throw bad(`keep a note under ${NOTE_TEXT} characters`);
  return t;
}
function frameOf(job: MotionJob, v: unknown, what: string) {
  const f = Number(v);
  if (!Number.isInteger(f) || f < 0 || f >= frames(job)) throw bad(`${what} is a frame from 0 to ${frames(job) - 1}`);
  return f;
}
// something to look at: a kept preview, or the rendered MP4
const watchable = (job: MotionJob, r: Run) => !!previewAbs(job, r) || !!(r.file && existsSync(join(jobDir(job.id), r.file)));
export function note(id: string, nid: string) {
  const job = get(id), nt = NID.test(nid) ? job.notes.find((x) => x.id === nid) : undefined;
  if (!nt) throw Object.assign(new Error("no such note"), { code: 404 });
  return { job, nt };
}

export function addNote(id: string, input: { n?: unknown; frame?: unknown; to?: unknown; text?: unknown; marks?: unknown }) {
  const job = get(id);
  if (job.notes.length >= MAX_NOTES) throw Object.assign(new Error(`${MAX_NOTES} notes is the most one film takes`), { code: 409 });
  const r = job.runs.find((x) => x.n === Number(input.n));
  if (!r) throw bad("which version is the note on?");
  if (!watchable(job, r)) throw Object.assign(new Error(`v${r.n} has nothing to watch (no preview kept, not rendered)`), { code: 409 });
  const frame = frameOf(job, input.frame, "frame");
  const to = input.to === undefined || input.to === null || input.to === "" ? null : frameOf(job, input.to, "to");
  if (to !== null && to <= frame) throw bad("a stretch ends after it starts");
  const nt: Note = {
    id: randomUUID().slice(0, 8), n: r.n, frame, to, text: noteText(input.text), marks: marksOf(input.marks),
    status: "open", at: now(), sentIn: null, reply: null, again: 0, picture: null, pictureError: null,
  };
  job.notes.push(nt);
  save(job);
  picture(job, nt);
  return nt;
}

// Change a note's words, marks or frame while it's still open; check a fixed one: "done" (looks good) or "open" (still there).
export function updateNote(id: string, nid: string, input: { text?: unknown; marks?: unknown; frame?: unknown; to?: unknown; status?: unknown; redraw?: unknown }) {
  const { job, nt } = note(id, nid);
  const edits = ["text", "marks", "frame", "to"].some((k) => (input as any)[k] !== undefined);
  if (edits && nt.status !== "open") throw Object.assign(new Error("only an open note can be changed — this one was sent"), { code: 409 });
  // every value is checked before anything changes: a refused edit leaves the note as it was (Codex review round 2)
  const text = input.text !== undefined ? noteText(input.text) : nt.text;
  const marks = input.marks !== undefined ? marksOf(input.marks) : nt.marks;
  const frame = input.frame !== undefined ? frameOf(job, input.frame, "frame") : nt.frame;
  const to = input.to === undefined ? nt.to : input.to === null || input.to === "" ? null : frameOf(job, input.to, "to");
  if (to !== null && to <= frame) throw bad("a stretch ends after it starts");
  let status = nt.status, again = nt.again, sentIn = nt.sentIn;
  if (input.status !== undefined) {
    const want = String(input.status);
    if (want === "done" && nt.status === "fixed") status = "done";
    else if (want === "open" && (nt.status === "fixed" || nt.status === "done")) { status = "open"; sentIn = null; again = nt.again + 1; }
    else if (want !== nt.status) throw Object.assign(new Error(`a ${nt.status} note can't become ${want}`), { code: 409 });
  }
  // "Try again" on a picture that didn't come out works on any note; new marks or a new frame need a new picture
  const redraw = input.redraw === true || input.marks !== undefined || frame !== nt.frame;
  Object.assign(nt, { text, marks, frame, to, status, again, sentIn });
  save(job);
  if (redraw) picture(job, nt);
  return nt;
}

// Only an open note that was never sent can be taken back (a sent one is part of a version's history).
export function deleteNote(id: string, nid: string) {
  const { job, nt } = note(id, nid);
  if (nt.status !== "open" || nt.again || job.runs.some((x) => x.notes.includes(nt.id))) throw Object.assign(new Error("only a new note can be taken back — this one was sent"), { code: 409 });
  job.notes = job.notes.filter((x) => x !== nt);
  rmSync(join(jobDir(job.id), "notes", `${nt.id}.png`), { force: true });
  save(job);
  return { ok: true };
}

// A note's picture: its frame, drawn from the version's preview (or taken from its MP4), with the owner's marks on it.
// Drawn in the background, a few notes at a time per version; never part of the one-at-a-time queue.
const waiting: { id: string; note: string }[] = [];
const inFlight = new Set<string>(); // "<job>/<note>" being drawn right now
const revs = new Map<string, number>(); // "<job>/<note>" → which drawing is current: an older one finishing never wins
let drawing = false;
function picture(job: MotionJob, nt: Note) {
  revs.set(`${job.id}/${nt.id}`, (revs.get(`${job.id}/${nt.id}`) ?? 0) + 1);
  Object.assign(nt, { picture: null, pictureError: null });
  save(job); // on disk too: a restart before it's drawn again mustn't bring the old picture back with new marks
  if (!waiting.some((w) => w.id === job.id && w.note === nt.id)) waiting.push({ id: job.id, note: nt.id });
  void drawPictures();
}
// a picture that should be there and isn't (lost to a restart): drawn, unless it's already waiting or being drawn
function ensurePicture(job: MotionJob, nt: Note) {
  if (nt.picture || nt.pictureError || inFlight.has(`${job.id}/${nt.id}`) || waiting.some((w) => w.id === job.id && w.note === nt.id)) return;
  picture(job, nt);
}
async function drawPictures() {
  if (drawing) return;
  drawing = true;
  try {
    while (waiting.length) {
      const first = waiting.shift()!, job = jobs.get(first.id);
      const nt0 = job?.notes.find((x) => x.id === first.note);
      if (!job || !nt0) continue;
      const batch = [nt0];
      for (let i = waiting.length - 1; i >= 0; i--) {
        const x = waiting[i].id === job.id ? job.notes.find((y) => y.id === waiting[i].note) : undefined;
        if (x && x.n === nt0.n) { batch.push(x); waiting.splice(i, 1); }
      }
      for (const x of batch) inFlight.add(`${job.id}/${x.id}`);
      const rev = new Map(batch.map((x) => [x.id, revs.get(`${job.id}/${x.id}`) ?? 0]));
      const current = (x: Note) => job.notes.includes(x) && revs.get(`${job.id}/${x.id}`) === rev.get(x.id);
      const r = job.runs.find((x) => x.n === nt0.n)!, dir = jobDir(job.id), out = join(dir, ".stills", `notes-${randomUUID().slice(0, 8)}`);
      const src = r && previewAbs(job, r);
      let shots: Map<number, string> | { error: string };
      try {
        shots = src ? await stills(job, r, src, batch.map((x) => x.frame), out)
          : r?.file && existsSync(join(dir, r.file)) ? await grab(job, join(dir, r.file), batch.map((x) => x.frame), out)
          : { error: `v${nt0.n} has nothing to draw from any more` };
      } catch (e: any) { shots = { error: String(e?.message ?? e) }; }
      for (const x of batch) {
        // asked to draw again (new marks, a new frame) since this pass began: this drawing is old, the next pass has it
        // (checked again after every wait; Codex review round 3)
        if (!current(x)) { inFlight.delete(`${job.id}/${x.id}`); continue; }
        const shot = "error" in shots ? null : shots.get(x.frame);
        if (!shot) { x.pictureError = "error" in shots ? shots.error.slice(0, 400) : "that frame didn't come out"; inFlight.delete(`${job.id}/${x.id}`); continue; }
        const tmp = join(dir, "notes", `.${x.id}-${rev.get(x.id)}.png`);
        try {
          mkdirSync(join(dir, "notes"), { recursive: true });
          await markUp(shot, x.marks, tmp);
          if (current(x)) { renameSync(tmp, join(dir, "notes", `${x.id}.png`)); Object.assign(x, { picture: `notes/${x.id}.png`, pictureError: null }); }
          else rmSync(tmp, { force: true });
        } catch (e: any) { rmSync(tmp, { force: true }); if (current(x)) x.pictureError = String(e?.message ?? e).slice(0, 400); }
        inFlight.delete(`${job.id}/${x.id}`);
      }
      rmSync(out, { recursive: true, force: true });
      save(job);
    }
  } finally { drawing = false; }
}
// pictures that were on the way when the OS stopped: drawn again (the queue lives in memory)
setTimeout(() => { for (const j of jobs.values()) for (const x of j.notes) if (x.status !== "done") ensurePicture(j, x); }, 2000).unref();

// frames from a rendered MP4 (an older version whose preview isn't kept)
async function grab(job: MotionJob, mp4: string, list: number[], out: string): Promise<Map<number, string> | { error: string }> {
  mkdirSync(out, { recursive: true });
  const got = new Map<number, string>();
  for (const f of new Set(list)) {
    const png = join(out, `f${f}.png`);
    const res = await exec("ffmpeg", ["-y", "-loglevel", "error", "-ss", ((f + 0.5) / job.fps).toFixed(4), "-i", mp4, "-frames:v", "1", png], { cwd: out, timeoutMs: 60_000, track: false });
    if (res.code === 0 && existsSync(png)) got.set(f, png);
  }
  return got.size ? got : { error: "couldn't take the frame from the MP4" };
}
// The owner's marks drawn over the frame (the same shapes the Edit Bay draws), 1280 px wide at most
export async function markUp(frame: string, marks: Mark[], to: string) {
  const img = sharp(frame), { width: W = 1920, height: H = 1080 } = await img.metadata();
  const w = Math.max(3, Math.round(W / 240)), x = (v: number) => (v * W).toFixed(1), y = (v: number) => (v * H).toFixed(1);
  const shapes = marks.map((m) => {
    const s = `stroke="${m.color}" stroke-width="${w}" fill="none" stroke-linecap="round" stroke-linejoin="round"`, p = m.pts;
    if (m.kind === "pin") return `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="${w * 3}" fill="${m.color}" stroke="#15181C" stroke-width="${Math.round(w / 2)}"/>`;
    if (m.kind === "box") return `<rect x="${x(Math.min(p[0], p[2]))}" y="${y(Math.min(p[1], p[3]))}" width="${x(Math.abs(p[2] - p[0]))}" height="${y(Math.abs(p[3] - p[1]))}" ${s}/>`;
    if (m.kind === "circle") return `<ellipse cx="${x((p[0] + p[2]) / 2)}" cy="${y((p[1] + p[3]) / 2)}" rx="${x(Math.abs(p[2] - p[0]) / 2)}" ry="${y(Math.abs(p[3] - p[1]) / 2)}" ${s}/>`;
    if (m.kind === "arrow") {
      const ax = p[0] * W, ay = p[1] * H, bx = p[2] * W, by = p[3] * H, a = Math.atan2(by - ay, bx - ax), h = w * 5;
      const wing = (d: number) => `${(bx - h * Math.cos(a + d)).toFixed(1)},${(by - h * Math.sin(a + d)).toFixed(1)}`;
      return `<path d="M${ax.toFixed(1)},${ay.toFixed(1)} L${bx.toFixed(1)},${by.toFixed(1)} M${wing(0.45)} L${bx.toFixed(1)},${by.toFixed(1)} L${wing(-0.45)}" ${s}/>`;
    }
    const pts = []; for (let i = 0; i < p.length; i += 2) pts.push(`${x(p[i])},${y(p[i + 1])}`);
    return `<polyline points="${pts.join(" ")}" ${s}/>`;
  }).join("");
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${shapes}</svg>`);
  // drawn at the frame's own size first, then made smaller: sharp resizes before it composites in one pipeline
  const full = await img.composite([{ input: svg, top: 0, left: 0 }]).png().toBuffer();
  await sharp(full).resize({ width: Math.min(W, 1280), withoutEnlargement: true }).png().toFile(to);
}

// ── The Edit Bay's live preview: a stage ticket for a version's kept preview (server/preview.ts) ──
// The page runs sandboxed, with no origin and no network apart from Google's fonts (Remotion's own fonts load from
// there in the render too); the bridge (motion-bay-bridge.js) moves it frame by frame when the Edit Bay asks.
let hfRuntime: string | null | undefined;
function runtimeOf() {
  if (hfRuntime !== undefined) return hfRuntime;
  hfRuntime = null;
  const env = process.env.BWOS_HYPERFRAMES_RUNTIME;
  if (env) return (hfRuntime = existsSync(env) ? env : null);
  try {
    const bin = HF_BIN.includes("/") ? HF_BIN : (process.env.PATH ?? "").split(":").map((d) => join(d, HF_BIN)).find((f) => existsSync(f));
    let d = bin ? dirname(realpathSync(bin)) : "";
    for (let i = 0; d && i < 6; i++, d = dirname(d)) {
      const f = join(d, "dist", "hyperframe.runtime.iife.js");
      if (existsSync(f) && JSON.parse(readFileSync(join(d, "package.json"), "utf8")).name === "hyperframes") return (hfRuntime = f);
    }
  } catch {}
  return hfRuntime;
}
export function stage(id: string, input: { n?: unknown; frame?: unknown }) {
  const job = get(id);
  const r = job.runs.find((x) => x.n === Number(input.n));
  if (!r) throw Object.assign(new Error("no such version"), { code: 404 });
  const d = previewAbs(job, r);
  if (!d) throw Object.assign(new Error(r.status === "done" ? `v${r.n}'s preview isn't kept any more: its MP4 plays instead`
    : r.status === "ready" ? `v${r.n}'s preview isn't kept any more (only the newest ${PREVIEWS_KEPT} are)` : `v${r.n} has no preview`), { code: 409 });
  const start = Math.max(0, Math.min(frames(job) - 1, Math.round(Number(input.frame) || 0)));
  const cfg = JSON.stringify({ engine: job.engine, fps: job.fps, frames: frames(job), width: job.width, height: job.height, start }).replace(/</g, "\\u003c");
  // Remotion's page starts the way its renderer starts a page (@remotion/renderer set-props-and-env.js): no Studio UI,
  // "rendering" (NODE_ENV production + a timeout is what makes the composition draw), at the frame asked for; then the
  // bridge picks the composition
  const rem = job.engine === "remotion" ? "window.remotion_puppeteerTimeout=30000;window.remotion_isMainTab=true;window.remotion_sampleRate=48000;"
    + "window.process=window.process||{};window.process.env=window.process.env||{};window.process.env.NODE_ENV='production';"
    + `window.remotion_inputProps='{}';window.remotion_initialFrame=${start};window.remotion_attempt=1;window.remotion_audioEnabled=false;window.remotion_videoEnabled=true;window.remotion_logLevel='error';` : "";
  // a sandboxed page has no storage (reading localStorage throws), and Remotion's page reads it: a throwaway one in
  // memory, gone with the page
  const mem = "(function(){function m(){var d={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(e2){}}})})();";
  const files: Record<string, string> = { "__bwos-bay.js": BRIDGE };
  if (job.engine === "hyperframes") {
    const rt = runtimeOf();
    if (!rt) throw Object.assign(new Error("the HyperFrames runtime isn't on this machine (npm i -g hyperframes)"), { code: 409 });
    files["__bwos-hf.js"] = rt;
  }
  return preview.mintStage(d, { entry: "index.html", drop: UNFENCE, head: `${mem}window.__bwosBay=${cfg};${rem}`, tail: job.engine === "hyperframes" ? ["__bwos-hf.js", "__bwos-bay.js"] : ["__bwos-bay.js"], files, fonts: job.engine === "remotion" });
}

// What a render from elsewhere has to be before it's kept: one video stream that plays, at this version's size, about
// its length. null = it is; otherwise why not.
// Every frame is decoded (-count_frames), so a file whose header is right but whose picture data is broken is caught.
async function probe(job: MotionJob, file: string): Promise<string | null> {
  const p = await exec("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=codec_type,width,height,nb_read_frames:format=duration", "-of", "json", file], { cwd: jobDir(job.id), timeoutMs: 3 * 60_000, track: false });
  let j: any = null;
  try { j = JSON.parse(p.out); } catch {}
  const v = j?.streams?.[0], dur = Number(j?.format?.duration), got = Number(v?.nb_read_frames);
  if (p.code !== 0 || p.timedOut || v?.codec_type !== "video") return `it doesn't play as a video (${tail(p, 200)})`;
  if (v.width !== job.width || v.height !== job.height) return `it's ${v.width}×${v.height}, not ${job.width}×${job.height}`;
  if (!(dur > 0) || Math.abs(dur - job.seconds) > Math.max(0.5, job.seconds * 0.1)) return `it's ${Number.isFinite(dur) ? dur.toFixed(2) : "no"} s long, not ${job.seconds} s`;
  if (p.err.trim()) return `its pictures don't decode (${p.err.trim().split("\n")[0].slice(0, 200)})`;
  if (!(Math.abs(got - frames(job)) <= 2)) return `it has ${Number.isFinite(got) ? got : "no"} frames, not ${frames(job)}`;
  return null;
}

// The finished MP4 + a poster frame: kept in the job folder (always playable) and filed in the Library. `local` = this
// OS's own render, whose poster step belongs to the one-at-a-time slot; one from a computer runs beside it, untracked.
async function keep(job: MotionJob, r: Run, partial: string, local = true) {
  const dir = jobDir(job.id), mp4 = join(dir, "renders", `v${r.n}.mp4`), jpg = join(dir, "renders", `v${r.n}.jpg`);
  renameSync(partial, mp4);
  const at = Math.max(0, job.seconds - 0.25); // the doctrine: animate in, then hold — so the end is the held frame
  const grab = (t: number) => exec("ffmpeg", ["-y", "-loglevel", "error", "-ss", t.toFixed(2), "-i", mp4, "-frames:v", "1", "-q:v", "3", jpg], { cwd: dir, timeoutMs: 60_000, track: local });
  if ((await grab(at)).code !== 0 || !existsSync(jpg)) await grab(0); // shorter than it should be: the first frame will do
  const poster = existsSync(jpg);
  Object.assign(r, { file: `renders/v${r.n}.mp4`, posterFile: poster ? `renders/v${r.n}.jpg` : null });
  try {
    const stem = standardName(`${slug(job.prompt)}-v${r.n}`, "motion", "", fileDay(Date.now(), config.jot.timezone));
    const meta: library.Meta = {
      prompt: job.prompt, aspect: job.aspect, agent: "studio", jobId: `${job.id}/v${r.n}`, createdAt: now(),
      via: r.via, model: r.by?.match(/\((.+)\)$/)?.[1] ?? (r.model || undefined), engine: job.engine, note: r.feedback ?? undefined,
    };
    r.video = library.addGenerated(mp4, job.saveTo, `${stem}.mp4`, meta);
    if (poster) r.poster = library.addGenerated(jpg, job.saveTo, `${stem}.jpg`, meta);
  } catch (e: any) { r.saveError = `kept here, but couldn't file it in the Library: ${e.message}`; }
}

// Files from inside one job's folder, and nothing else (a link out of it — work/node_modules — is refused too).
export function fileAbs(id: string, relPath: string) {
  const dir = jobDir(get(id).id);
  const abs = resolve(dir, relPath.replace(/^\/+/, ""));
  if (!abs.startsWith(dir + sep)) throw new Error("path escapes the job folder");
  let real: string;
  try { real = realpathSync(abs); } catch { throw Object.assign(new Error("not found"), { code: 404 }); }
  if (!real.startsWith(realpathSync(dir) + sep)) throw new Error("path escapes the job folder");
  if (!statSync(real).isFile()) throw Object.assign(new Error("not a file"), { code: 404 });
  return real;
}

// ── Agents: read-only (bwos motion list / get) ──────────
// What a crew agent may know about a film: what was asked, its versions (where each is at, its Library MP4 once
// rendered) and the notes on frames with where they stand. Never the job folder, the prompt sent to the model, or a key.
const runFor = (r: Run) => ({ n: r.n, status: r.status, by: r.by, feedback: r.feedback, notes: r.notes, note: r.note, error: r.error, renderError: r.renderError, video: r.video, poster: r.poster, endedAt: r.endedAt });
const noteFor = (j: MotionJob, x: Note) => ({ id: x.id, version: x.n, frame: x.frame, to: x.to, at: clock(x.frame / j.fps), text: x.text, marks: x.marks.length, status: x.status, sentIn: x.sentIn, reply: x.reply, again: x.again, createdAt: x.at });
export function agentList() {
  return { films: [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 40).map((j) => ({
    id: j.id, prompt: j.prompt, engine: j.engine, aspect: j.aspect, seconds: j.seconds, createdAt: j.createdAt,
    versions: j.runs.length, latest: j.runs.at(-1)?.status ?? null, rendered: j.runs.filter((r) => r.status === "done").map((r) => r.n),
    notes: { open: j.notes.filter((x) => x.status === "open").length, sent: j.notes.filter((x) => x.status === "sent").length, fixed: j.notes.filter((x) => x.status === "fixed").length, done: j.notes.filter((x) => x.status === "done").length },
  })) };
}
export function agentGet(id: string) {
  const j = get(id);
  return { id: j.id, prompt: j.prompt, engine: j.engine, aspect: j.aspect, seconds: j.seconds, fps: j.fps, frames: frames(j), createdAt: j.createdAt, saveTo: j.saveTo, versions: j.runs.map(runFor), notes: j.notes.map((x) => noteFor(j, x)) };
}

// "Install Remotion now" in Studio → Motion: warm it up before the first job needs it.
export function prepareBase() {
  ensureBase().catch(() => {});
  return state().remotion;
}
