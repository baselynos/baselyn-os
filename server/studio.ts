// Studio: image generation through the local Codex CLI, signed in with ChatGPT (Pro plan — no API key).
// Codex writes images to $CODEX_HOME/generated_images/<thread_id>/; we copy them into the library.
// A second engine, where the config sets it up (studio.google): Google's image model through the Antigravity CLI
// (agy), signed in with the owner's Google AI plan. agy saves into <brain>/<conversation id>/; we copy from there.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import sharp from "sharp";
import { extname, join, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { config, DATA } from "./config.ts";
import * as features from "./features.ts";
import { fileDay, standardName } from "../src/lib/names.ts"; // YYYY-MM-DD_<what>__<who>.<ext>, the NAS's filing rule
import { mentioned } from "../src/lib/mentions.ts";
import { helperFor, thinkers } from "./ai.ts";
import { codexArgs } from "./model-args.ts";
import { agyEnv } from "./agy.ts";
import { recordRun, tokensOf, type Tokens } from "./agy-usage.ts";
import { observe } from "./signin-watch.ts";
import * as library from "./library.ts";
import * as projects from "./projects.ts";
import * as comms from "./comms.ts";
import { pickModel } from "./models.ts";
import { notify, SLOW_MS } from "./notify.ts";
import { named, OWNER, STOCK } from "./instance.ts";
import { childEnv } from "./child-env.ts";

const GEN = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "generated_images");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

// codex: ChatGPT's image model through Codex; google: Google's through the Antigravity CLI
export type Engine = "codex" | "google";
export type Job = {
  id: string; engine: Engine; prompt: string; preset: string; aspect: string; count: number; refs: string[]; saveTo: string; size: { w: number; h: number } | null;
  status: "queued" | "running" | "done" | "failed"; queuedAt: string; startedAt: string | null; endedAt: string | null;
  error: string | null; outputs: string[]; thread: string | null; note: string | null;
  made: number; parts: number; partsDone: number; // a job of N images runs as N one-image runs side by side
  by: string; // "owner" (Studio), or the agent that asked (images.make): its pictures are named and filed as its own
};
// Google is there only where the config sets it up and its switch is on (Settings → Features)
const googleOn = () => !!config.studio.google && features.on("googleImages");
const GOOGLE_TOOL = "google (antigravity)"; // what the Library says made it
const GOOGLE_REFS = 3; // agy's image tool takes up to 3 images to follow, edit or combine
const engines = () => [
  { id: "codex" as const, label: "ChatGPT", where: "Codex" },
  ...(googleOn() ? [{ id: "google" as const, label: "Google", where: "Antigravity" }] : []),
];

// The four styled presets are the owner's Field Manual brand, so they're his OS's only. Anyone can add their own in the
// config: studio.presets = [{ "id": "sticker", "label": "Sticker", "prefix": "Die-cut sticker, thick white outline, " }].
type Preset = { label: string; prefix: string };
const OWN: Record<string, Preset> = Object.fromEntries((config.studio.presets ?? [])
  .filter((p) => p && /^[a-z0-9][a-z0-9-]{0,29}$/.test(String(p.id)) && p.id !== "none" && typeof p.label === "string" && p.label.trim() && typeof p.prefix === "string")
  .slice(0, 24).map((p) => [p.id, { label: p.label.trim().slice(0, 40), prefix: `${p.prefix.trim().slice(0, 600)} ` }]));
const FIELD_MANUAL: Record<string, Preset> = {
  thumbnail: {
    label: "YouTube thumbnail",
    prefix: "YouTube thumbnail, bold and readable at small size, one clear focal subject, high contrast, flat Field Manual palette (near-black #15181C, signal yellow #FEB019, bone #E8E4DA, olive #3A4139). Leave clean space for a 2–4 word headline; do NOT render any text. ",
  },
  poster: {
    label: "Field Manual poster",
    prefix: "Flat graphic poster in a military field-manual style: square corners, flat fills, no gradients, 45° hazard stripes as accents, palette near-black #15181C, signal yellow #FEB019, bone #E8E4DA, olive #3A4139. No text. ",
  },
  bot: {
    label: "Bot portrait",
    prefix: "Anime cel-shaded upper-body portrait of a friendly robot crew member with cyan eyes, clean line art, plain white background, consistent with a squad of four helper bots. ",
  },
  gear: {
    label: "Gear shot",
    prefix: "Clean product photograph of the subject on a matte near-black surface, soft single key light, shallow depth of field, minimal, no text. ",
  },
};
export const PRESETS: Record<string, Preset> = { none: { label: "No preset", prefix: "" }, ...(STOCK ? FIELD_MANUAL : {}), ...OWN };

const ASPECTS: Record<string, string> = { "1:1": "square", "16:9": "wide landscape", "9:16": "tall portrait", "4:5": "portrait", "3:2": "landscape" };
const jobs = new Map<string, Job>();
const queue: { id: string; n: number }[] = []; // one entry per image still to start
let running = 0;

// Who can rewrite a prompt, of the helpers that work here: Codex (fast, stateless) or any Hermes agent with an API key
// (slower, knows the owner's taste). Not Claude Code: headless with its tools off, it can't see the reference images.
const canEnhance = (id: string) => id !== "claude";
const enhancers = () => thinkers().filter((t) => canEnhance(t.id)).map((t) => ({ id: t.id, name: t.name }));

// The side panel's Recent: the newest files Studio made, in any mode, in the Library or one project's Assets. They're
// picked out before the count is cut, so a pile of newer agent files can't push them off. A motion graphic counts as
// its video, not its poster frame; an Image tools result counts once it's saved (it carries the Studio tag); a song
// counts whoever asked for it (an agent's song for a project carries the agent's name).
export const isStudioFile = (a: { path: string; type: string; meta: { agent?: string | null; engine?: string; preset?: string } | null }) =>
  (a.meta?.agent === "studio" || a.meta?.preset === "song" || a.path.startsWith("Inbox/Studio/")) && !(a.type === "image" && !!a.meta?.engine);
export async function recent(folder: string, limit = 9) {
  // not scoped (folder ""): the Library and every project's Assets, the way "everything" means everything
  const everywhere = folder === "" ? { projects: projects.assetAreas().map((p) => p.id) } : {};
  return (await library.list(folder, { recursive: true, limit: 100_000, ...everywhere })).filter(isStudioFile).slice(0, Math.max(1, Math.min(Math.round(limit) || 9, 30)));
}

export function state() {
  return {
    jobs: [...jobs.values()].filter((j) => j.by === "owner").sort((a, b) => b.queuedAt.localeCompare(a.queuedAt)).slice(0, 30), // the crew's are in the Library
    presets: Object.entries(PRESETS).map(([id, p]) => ({ id, label: p.label })),
    aspects: Object.keys(ASPECTS),
    model: config.studio.model || "codex default",
    engines: engines(),
    saveTo: config.studio.saveTo,
    enhancers: enhancers(),
  };
}

const imageRefs = (refs: unknown) =>
  (Array.isArray(refs) ? refs.map(String) : []).filter((r) => { try { return library.typeOf(r) === "image" && existsSync(library.resolveAsset(r).abs); } catch { return false; } }).slice(0, 4);

export function generate(input: { prompt?: string; engine?: string; preset?: string; aspect?: string; count?: number; refs?: string[]; saveTo?: string; size?: { w?: number; h?: number } | null }) {
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) throw new Error("prompt required");
  const engine: Engine = input.engine === "google" ? "google" : "codex";
  if (engine === "google" && !googleOn()) throw Object.assign(new Error("Google images aren't on in this OS (Settings → Features)"), { code: 409 });
  const saveTo = input.saveTo || config.studio.saveTo;
  if (library.resolveAsset(saveTo).readOnly) throw new Error("pick a library folder to save into");
  const refs = imageRefs(input.refs);
  const job: Job = {
    id: randomUUID().slice(0, 8), engine, prompt, saveTo,
    preset: input.preset && PRESETS[input.preset] ? input.preset : "none",
    aspect: input.aspect && ASPECTS[input.aspect] ? input.aspect : "1:1",
    count: Math.min(Math.max(Number(input.count) || 1, 1), 4),
    refs: engine === "google" ? refs.slice(0, GOOGLE_REFS) : refs,
    size: cleanSize(input.size),
    status: "queued", queuedAt: new Date().toISOString(), startedAt: null, endedAt: null,
    error: null, outputs: [], thread: null, note: engine === "google" && refs.length > GOOGLE_REFS ? `Google takes ${GOOGLE_REFS} references at most: used the first ${GOOGLE_REFS}` : null,
    made: 0, parts: 0, partsDone: 0, by: "owner",
  };
  return start(job);
}

function start(job: Job) {
  job.parts = job.count;
  jobs.set(job.id, job);
  for (let n = 0; n < job.count; n++) queue.push({ id: job.id, n });
  pump();
  return job;
}

// maxConcurrent counts image runs (Codex or Google), not jobs: 4 images with room for 4 take about as long as 1. The
// owner's takes start first, and the crew's leave one run free for the owner (when there's room for more than one).
let crewRunning = 0;
const crewTake = (q: { id: string }) => (jobs.get(q.id)?.by ?? "owner") !== "owner";
function pump() {
  const max = Math.max(1, config.studio.maxConcurrent);
  while (queue.length && running < max) {
    let i = queue.findIndex((q) => !crewTake(q));
    if (i < 0 && crewRunning < Math.max(1, max - 1)) i = 0; // only the crew's are waiting
    if (i < 0) break;
    const { id, n } = queue.splice(i, 1)[0];
    const job = jobs.get(id);
    if (job) { running++; if (job.by !== "owner") crewRunning++; run(job, n); }
  }
}

// ── The crew's pictures (agent actions images.make / images.list / images.get) ─────────────────────────────────────
// Agents make pictures with the Google engine only: it's inside the owner's Google AI plan, while ChatGPT stays the
// owner's. A picture lands in the agent's own inbox (Inbox/<Agent>/), a folder it names, or a project's Assets/Images,
// named YYYY-MM-DD_<what>__<agent>.jpg, Google's file byte for byte (its made-with-AI label kept). A day's count per
// agent and for the whole crew (studio.google.agentDaily / crewDaily, defaults 10 and 30, in the owner's time zone)
// keeps one busy agent from spending the week's Google allowance. It's kept in data/studio-crew-images.json, so a
// restart doesn't reset it; a take that fails gives its count back.
const CREW_FILE = join(DATA, "studio-crew-images.json");
const CREW_MAX = 2; // images per request
type CrewDay = { day: string; by: Record<string, number> };
let crewDay: CrewDay = (() => {
  try { const d = JSON.parse(readFileSync(CREW_FILE, "utf8")); if (typeof d?.day === "string" && d.by && typeof d.by === "object") return d; } catch {}
  return { day: "", by: {} };
})();
const today = () => fileDay(Date.now(), config.jot.timezone);
function crewCounts() {
  if (crewDay.day !== today()) crewDay = { day: today(), by: {} };
  return crewDay;
}
function crewAdd(agent: string, n: number) {
  const c = crewCounts();
  c.by[agent] = Math.max(0, (c.by[agent] ?? 0) + n);
  if (!c.by[agent]) delete c.by[agent];
  try { writeFileSync(CREW_FILE, JSON.stringify(c)); } catch (e: any) { console.error(`bwos: couldn't save the crew's image count (${e.message})`); }
}
const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
const Agent = (a: string) => a.charAt(0).toUpperCase() + a.slice(1);

/** Where the crew stands today: each count and its cap. */
export function crewToday(agent: string) {
  const g = config.studio.google, c = crewCounts();
  return { day: c.day, you: c.by[agent] ?? 0, yourCap: g?.agentDaily ?? 0, crew: Object.values(c.by).reduce((s, n) => s + n, 0), crewCap: g?.crewDaily ?? 0, timezone: config.jot.timezone };
}
const forAgent = (j: Job) => ({
  id: j.id, status: j.status, prompt: j.prompt, aspect: j.aspect, preset: j.preset, count: j.count, refs: j.refs, folder: j.saveTo,
  size: j.size ? `${j.size.w}x${j.size.h}` : null, made: j.made, images: j.outputs, error: j.error, note: j.note,
  queuedAt: j.queuedAt, startedAt: j.startedAt, endedAt: j.endedAt,
});
export const agentList = (agent: string) => ({
  today: crewToday(agent),
  jobs: [...jobs.values()].filter((j) => j.by === agent).sort((a, b) => b.queuedAt.localeCompare(a.queuedAt)).slice(0, 30).map(forAgent),
});
export function agentGet(id: string, agent: string) {
  const j = jobs.get(id);
  if (!j || j.by !== agent) throw fail(404, "that image job isn't yours, or the OS restarted since (its pictures are in the Library either way)");
  return forAgent(j);
}

export function agentMake(input: any, agent: string) {
  const g = config.studio.google;
  if (!g || !googleOn()) throw fail(404, "Google images aren't on in this OS");
  const prompt = typeof input?.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) throw fail(400, "say what to make: prompt");
  if (prompt.length > 2000) throw fail(400, "the prompt is over 2,000 characters");
  const count = input?.count === undefined ? 1 : Math.round(Number(input.count));
  if (!(count >= 1 && count <= CREW_MAX)) throw fail(400, `1 or ${CREW_MAX} images at a time`);
  const aspect = input?.aspect === undefined ? "1:1" : String(input.aspect);
  if (!ASPECTS[aspect]) throw fail(400, `aspect is one of ${Object.keys(ASPECTS).join(", ")}`);
  const preset = input?.preset === undefined ? "none" : String(input.preset);
  if (!PRESETS[preset]) throw fail(400, `preset is one of ${Object.keys(PRESETS).join(", ")}`);
  const given = input?.refs === undefined ? [] : Array.isArray(input.refs) ? input.refs.map(String) : null;
  if (!given) throw fail(400, "refs is a list of Library image paths");
  if (given.length > GOOGLE_REFS) throw fail(400, `Google takes ${GOOGLE_REFS} references at most`);
  const refs = imageRefs(given), missing = given.filter((r: string) => !refs.includes(r));
  if (missing.length) throw fail(400, `not an image in the Library: ${missing.join(", ")} (paths from library.list)`);
  let size: Job["size"] = null;
  if (input?.size !== undefined && input.size !== null && input.size !== "") {
    const m = String(input.size).match(/^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i);
    size = m ? cleanSize({ w: m[1], h: m[2] }) : null;
    if (!size) throw fail(400, "size looks like \"1280x720\" (16 to 8192 pixels each way)");
  }
  let saveTo = typeof input?.folder === "string" && input.folder.trim() ? input.folder.trim().replace(/^\/+|\/+$/g, "") : "";
  if (!saveTo && input?.project !== undefined && input.project !== null && input.project !== "") {
    const s = String(input.project).trim();
    const p = projects.resolveRef(s);
    if (!p) throw projects.absent(s) ?? fail(400, `there's no project "${s}" (projects.list has them)`);
    saveTo = `~${p.id}/Images`;
  }
  saveTo ||= `Inbox/${Agent(agent)}`;
  try { if (library.resolveAsset(saveTo).readOnly) throw new Error(); } catch { throw fail(400, `can't save into "${saveTo}": pick a Library folder (library.list) or a project`); }
  // the day's caps, counted when asked so two requests at once can't both slip under them
  const t = crewToday(agent);
  if (!g.agentDaily || !g.crewDaily) throw fail(403, `the crew doesn't make Google images on this OS (studio.google.agentDaily / crewDaily is 0); ask ${OWNER}`);
  if (t.you + count > t.yourCap) throw fail(429, `you've made ${t.you} of your ${t.yourCap} Google images for today; the count starts over at midnight (${t.timezone}). Ask ${OWNER} if it can't wait.`);
  if (t.crew + count > t.crewCap) throw fail(429, `the crew has made ${t.crew} of its ${t.crewCap} Google images for today; the count starts over at midnight (${t.timezone}). Ask ${OWNER} if it can't wait.`);
  crewAdd(agent, count);
  const job: Job = {
    id: randomUUID().slice(0, 8), engine: "google", prompt, saveTo, preset, aspect, count, refs, size,
    status: "queued", queuedAt: new Date().toISOString(), startedAt: null, endedAt: null,
    error: null, outputs: [], thread: null, note: null, made: 0, parts: 0, partsDone: 0, by: agent,
  };
  return forAgent(start(job));
}

// Each engine picks its own resolution; an exact size (1280×720 for YouTube, 1080×1350 for a feed post, custom) is made
// afterwards — cropped to fill around the most interesting part of the picture, never stretched.
function cleanSize(v: unknown) {
  const w = Math.round(Number((v as any)?.w)), h = Math.round(Number((v as any)?.h));
  return w >= 16 && h >= 16 && w <= 8192 && h <= 8192 ? { w, h } : null;
}
async function sized(src: string, size: { w: number; h: number }) {
  const out = join(tmpdir(), `bwos-studio-${randomUUID().slice(0, 8)}.png`);
  await sharp(src).rotate().resize(size.w, size.h, { fit: "cover", position: sharp.strategy.attention, kernel: "lanczos3" }).png().toFile(out);
  return out;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "image";

const IMG = /\.(png|webp|jpe?g)$/i;
const brief = (job: Job, n: number) => [
  job.count > 1 ? `This is take ${n + 1} of ${job.count} of the same brief, made side by side with the others: give it its own composition or angle so the takes differ.` : "",
  `Aspect ratio ${job.aspect} (${ASPECTS[job.aspect]}).`,
];
// @1, @2… in the prompt name the references in the order they're attached (the owner picks them by typing @ in Studio):
// a line that says which picture each one is, in the engine's own words for them. Mentions with no picture are left out.
const mentionLine = (job: Job, name: (k: number) => string) => {
  const ks = mentioned(job.prompt).filter((k) => k <= job.refs.length);
  return ks.length ? `In the prompt, ${ks.map((k) => `@${k} means ${name(k)}`).join(", ")}.` : "";
};
// One image run's result: the picture files the engine made (absolute paths, left where they are) or why there are none
type Take = { files: string[]; error: string | null };

function run(job: Job, n: number) {
  job.status = "running";
  job.startedAt ??= new Date().toISOString();
  Promise.resolve().then(() => (job.engine === "google" ? googleTake : codexTake)(job, n)) // a throw is a failed take, never a stuck slot
    .catch((e: any): Take => ({ files: [], error: e?.message ?? String(e) }))
    .then((t) => land(job, n, t));
}

function codexTake(job: Job, n: number): Promise<Take> {
  let thread: string | null = null, error: string | null = null;
  const text = [
    "Use your built-in image generation tool to create exactly 1 image.",
    ...brief(job, n),
    job.refs.length ? "Use the attached image(s) as visual reference." : "",
    mentionLine(job, (k) => `attached image ${k}`),
    `Prompt: ${PRESETS[job.preset].prefix}${job.prompt}`,
    "Do not run shell commands and do not save or copy files — the host collects the generated images automatically. Reply with one short line when finished.",
  ].filter(Boolean).join("\n");

  const args = ["exec", "--skip-git-repo-check", "--json", "-s", "read-only", "-c", 'model_reasoning_effort="low"', "-C", config.library.root];
  if (config.studio.model) args.push("-m", config.studio.model);
  for (const r of job.refs) args.push("-i", library.resolveAsset(r).abs);
  args.push("--", text); // `-i` takes several files, so without `--` it swallows the prompt as another image

  return new Promise((done) => {
    const child = spawn("codex", args, { stdio: ["ignore", "pipe", "pipe"], env: childEnv({ groups: ["network"] }) }); // codex signs in from CODEX_HOME / ~/.codex
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try {
          const e = JSON.parse(line);
          if (e.type === "thread.started") job.thread = thread = e.thread_id;
          if (e.type === "turn.failed") error = e.error?.message ?? "codex turn failed";
          if (e.type === "error") error = e.message ?? "codex error";
          if (e.item?.type === "agent_message") job.note = String(e.item.text).slice(0, 300);
        } catch {}
      }
    });
    child.on("error", (e) => { error = `could not start codex: ${e.message}`; });
    child.on("close", (code) => {
      const dir = thread ? join(GEN, thread) : null;
      const files = dir && existsSync(dir) ? readdirSync(dir).filter((f) => IMG.test(f)).sort().map((f) => join(dir, f)) : [];
      if (files.length) { observe("codex", true); return done({ files, error: null }); }
      if (error) { try { error = JSON.parse(error).error?.message ?? error; } catch {} }
      error ??= code === 0 ? "Codex finished without producing an image" : `codex exited ${code}`;
      observe("codex", false, error);
      done({ files: [], error });
    });
  });
}

// ── Google (the Antigravity CLI) ─────────────────────────────────────────────
// agy runs headless (-p) in its terminal sandbox, so it can't run commands; its image-generator subagent makes the
// picture and saves it in agy's own folder for the conversation. Never --dangerously-skip-permissions: headless, a tool
// that needs approval is simply refused, and the image tool doesn't need any. agy works in a folder of its own that
// holds nothing but the take's reference copies, so it never sees the Library. Its updater is off for these runs:
// what's installed on this machine changes only when the owner updates it (agy.ts). Each take tells Settings → Sign-ins
// what it learned (signin-watch.ts): a run Google answered means signed in, a sign-in error means signed out. Crew → AI
// usage counts each take, who asked, its pictures and the tokens agy reported (agy-usage.ts).
const GOOGLE_WORK = join(DATA, "studio-google");
const CONVERSATION = /^[0-9a-f][0-9a-f-]{7,63}$/i;

function googleTake(job: Job, n: number): Promise<Take> {
  const g = config.studio.google!;
  const refDir = join(GOOGLE_WORK, `refs-${job.id}-${n + 1}`);
  mkdirSync(GOOGLE_WORK, { recursive: true });
  const refs = job.refs.map((r, i) => {
    const src = library.resolveAsset(r).abs, dst = join(refDir, `reference-${i + 1}${extname(src).toLowerCase()}`);
    mkdirSync(refDir, { recursive: true });
    copyFileSync(src, dst);
    return dst;
  });
  const text = [
    "Use your built-in image-generator subagent to make exactly 1 image.",
    ...brief(job, n),
    refs.length ? `Give the image tool ${refs.length > 1 ? "these reference images" : "this reference image"} (ImagePaths) and follow ${refs.length > 1 ? "them" : "it"}: ${refs.join(", ")}` : "",
    mentionLine(job, (k) => `the reference image ${refs[k - 1].split(sep).pop()}`),
    `Prompt: ${PRESETS[job.preset].prefix}${job.prompt}`,
    "Do not run terminal commands, do not write code, and do not edit, copy or move any file: the host collects the saved image itself. Reply with the exact file path of the saved image.",
  ].filter(Boolean).join("\n");
  const args = ["--sandbox", "--model", g.model, "--output-format", "stream-json", "--print-timeout", `${g.minutes * 60}s`, "-p", text];

  return new Promise((done) => {
    const started = Date.now();
    let conv: string | null = null, reply = "", error: string | null = null, buf = "", err = "", answered = false, tokens: Tokens | null = null;
    const child = spawn(g.bin, args, { cwd: GOOGLE_WORK, stdio: ["ignore", "pipe", "pipe"], env: agyEnv(childEnv({ groups: ["network", "desktop"] })) });
    const kill = setTimeout(() => child.kill("SIGTERM"), (g.minutes * 60 + 60) * 1000); // agy's own limit, plus a minute
    child.stdout.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try {
          const e = JSON.parse(line);
          if (e.event === "init" && CONVERSATION.test(String(e.conversation_id))) job.thread = conv = e.conversation_id;
          if (e.event === "result") {
            const r = e.result ?? {};
            reply = String(r.response ?? "");
            tokens = tokensOf(r.usage);
            if (r.status === "SUCCESS") answered = true;
            if (r.status && r.status !== "SUCCESS") error = String((typeof r.error === "string" ? r.error : r.error?.message) || `Google's run ended ${String(r.status).toLowerCase()}`);
          }
        } catch {}
      }
    });
    child.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    child.on("error", (e) => { error = `could not start the Antigravity CLI (${g.bin}): ${e.message}`; });
    child.on("close", (code) => {
      clearTimeout(kill);
      rmSync(refDir, { recursive: true, force: true }); // the take's own reference copies, never the Library's
      const files = conv ? googleFiles(g.brain, conv, reply, started) : [];
      recordRun({ what: "studio", by: job.by, ok: files.length > 0, images: files.length, model: g.model, tokens });
      if (files.length) { observe("agy", true); return done({ files, error: null }); }
      // agy's reason: its AGY_ERROR line, else (when it failed) the last thing it said on stderr, where progress goes too
      const said = err.match(/AGY_ERROR[:\s]+(.+)/)?.[1] ?? (code !== 0 ? err.trim().split("\n").filter(Boolean).at(-1) : undefined);
      const why = error ?? (said ? clip(said.trim(), 300) : code === 0 ? "Google finished without producing an image" : code === null ? "Google took too long" : `agy exited ${code}`);
      observe("agy", answered, why); // no picture, but Google answered: still signed in
      done({ files: [], error: why });
    });
  });
}

// The picture agy saved: the one its reply names, if that's an image file of agy's own (in its folder, made during this
// run), else the newest image that appeared in this conversation's folder. A path anywhere else is never taken. One per
// take: agy's image subagent can try up to three times, and the reply names the one it kept.
function googleFiles(brain: string, conv: string, reply: string, since: number): string[] {
  let top: string;
  try { top = realpathSync(brain); } catch { return []; }
  const ours = (p: string) => {
    try {
      const real = realpathSync(p), st = statSync(real);
      return real.startsWith(top + sep) && IMG.test(real) && st.isFile() && st.mtimeMs >= since - 5000 ? { real, at: st.mtimeMs } : null;
    } catch { return null; }
  };
  const named = [...reply.matchAll(/(?:file:\/\/)?(\/[^\s`'"()<>[\]]+?\.(?:png|jpe?g|webp))(?![a-z0-9])/gi)]
    .map((m) => { try { return ours(decodeURIComponent(m[1])); } catch { return null; } }).filter((x) => !!x);
  if (named.length) return [named.at(-1)!.real];
  const dir = join(top, conv);
  const made = (existsSync(dir) ? readdirSync(dir) : []).map((f) => ours(join(dir, f))).filter((x) => !!x).sort((a, b) => a.at - b.at);
  return made.length ? [made.at(-1)!.real] : [];
}

// A take's pictures go into the Library. Google's file goes in exactly as it came, so its C2PA "made with AI" label
// stays in it (its SynthID mark is in the pixels); an exact size is then a second, resized copy beside it, which can't
// carry the label. Codex's picture is saved at the exact size when there is one, as before.
async function land(job: Job, n: number, t: Take) {
  const day = fileDay(Date.now(), config.jot.timezone), google = job.engine === "google";
  const who = job.by === "owner" ? "studio" : job.by; // the crew's pictures carry the agent's name, in the file name and the Library
  for (const [i, f] of t.files.entries()) {
    const ext = f.slice(f.lastIndexOf(".")).toLowerCase();
    const take = job.count > 1 ? `-${n + 1}${t.files.length > 1 ? `${"abcdefgh"[i] ?? i}` : ""}` : t.files.length > 1 ? `-${i + 1}` : "";
    const name = (sized: boolean, e: string) => standardName(`${slug(job.prompt)}${sized && job.size ? `-${job.size.w}x${job.size.h}` : ""}${take}`, who, e, day);
    const meta = () => ({ prompt: job.prompt, preset: job.preset, aspect: job.aspect, agent: who, jobId: job.id, createdAt: new Date().toISOString(), ...(google ? { tool: GOOGLE_TOOL } : {}) });
    try {
      if (google) job.outputs.push(library.addGenerated(f, job.saveTo, name(false, ext), meta()));
      if (google && !job.size) continue;
      let src = f, e = ext;
      if (job.size) { try { src = await sized(f, job.size); e = ".png"; } catch (err: any) { job.note = `couldn't resize to ${job.size.w}×${job.size.h}: ${err.message}`; if (google) continue; } }
      job.outputs.push(library.addGenerated(src, job.saveTo, name(true, e), meta()));
      if (src !== f) rmSync(src, { force: true }); // the resized copy in the temp folder, never the engine's own file
    } catch (err: any) { job.note = `couldn't save to the Library: ${err.message}`; }
  }
  job.made += t.files.length;
  if (!t.files.length) job.error = t.error ?? "no image came back";
  running--;
  if (job.by !== "owner") { crewRunning--; if (!t.files.length) crewAdd(job.by, -1); } // a take that failed gives its count back
  if (++job.partsDone === job.parts) {
    job.endedAt = new Date().toISOString();
    if (job.made) {
      job.status = "done";
      if (job.made < job.count) job.note = `${job.made} of ${job.count} made${job.error ? ` — ${job.error}` : ""}`;
      job.error = null;
    } else job.status = "failed";
    // once per job, when its last image is in (a 4-image job runs 4 side by side); the crew's don't ping the owner
    if (job.by === "owner" && Date.parse(job.endedAt) - Date.parse(job.startedAt!) >= SLOW_MS) notify({
      category: "studio", title: job.status === "done" ? `${job.made > 1 ? `${job.made} images` : "Image"} ready` : "Image job failed",
      body: job.status === "done" ? clip(`${job.made < job.count ? `${job.made} of ${job.count} made · ` : ""}${job.prompt}`, 110) : `${clip(job.prompt, 60)} — ${clip(job.error ?? "failed", 100)}`, url: "/?studio=generate", key: `studio:image:${job.id}`,
    });
  }
  pump();
}

// ── Prompt enhance / describe ────────────────────────────────────────────────
// Another model rewrites the owner's idea into a production prompt, or (no text + a reference) describes the
// reference so it can be recreated. Returns text only; nothing is generated or saved here.
const REWRITER = named([
  "You write prompts for an image generation model in Bruce Works Studio.",
  "Turn Bruce's idea into one production-ready image prompt. Keep his intent and every specific he gave (subject, names, colors, any text he asked for, framing); never swap in a different idea.",
  "Add what the generator needs: subject detail, setting, composition and camera or medium, lighting, palette, mood and style.",
  "If reference images are attached, pull out what matters from them (who or what the subject is, style, palette, composition) and write it into the prompt so the result matches or remixes them the way Bruce asked.",
  "Keep every @1, @2… exactly as written: each names one of Bruce's reference images, in the order they're attached.",
  "Don't add text or lettering to the image unless Bruce asked for it.",
  "Reply with the prompt only: one paragraph, under 120 words, no preamble, no quotes, no markdown.",
].join(" "));

const cleanPrompt = (s: string) =>
  s.trim().replace(/^```[a-z]*\s*|\s*```$/g, "").replace(/^(image\s+)?prompt\s*:\s*/i, "").replace(/^["“]([\s\S]*)["”]$/, "$1").trim();

function viaCodex(text: string, refs: string[], model = ""): Promise<string> {
  return new Promise((done, fail) => {
    const args = ["exec", "--skip-git-repo-check", "--json", "-s", "read-only", ...codexArgs(model, "low"), "-C", config.library.root];
    for (const r of refs) args.push("-i", r);
    args.push("--", `${REWRITER}\nDo not run shell commands or use tools; just answer.\n\n${text}`);
    const child = spawn("codex", args, { stdio: ["ignore", "pipe", "pipe"], env: childEnv({ groups: ["network"] }) });
    const kill = setTimeout(() => child.kill("SIGTERM"), 180_000);
    let buf = "", answer = "", err = "";
    child.stdout.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try {
          const e = JSON.parse(line);
          if (e.item?.type === "agent_message") answer = String(e.item.text ?? "");
          if (e.type === "turn.failed") err = e.error?.message ?? "codex turn failed";
          if (e.type === "error") err = e.message ?? "codex error";
        } catch {}
      }
    });
    child.on("error", (e) => { clearTimeout(kill); fail(new Error(`could not start codex: ${e.message}`)); });
    child.on("close", (code) => {
      clearTimeout(kill);
      if (answer.trim()) { observe("codex", true); return done(answer); }
      observe("codex", false, err);
      fail(new Error(err || (code === null ? "Codex took too long" : `codex exited ${code}`)));
    });
  });
}

async function viaHermes(profile: string, text: string, refs: string[]): Promise<string> {
  const key = comms.guard(profile);
  const imgs = refs.length ? await comms.imageParts(refs) : [];
  const r = await fetch(`${comms.base(profile)}/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      stream: false,
      messages: [
        { role: "system", content: REWRITER },
        { role: "user", content: imgs.length ? [{ type: "text", text }, ...imgs] : text },
      ],
    }),
    signal: AbortSignal.timeout(240_000),
  });
  const data: any = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error?.message ?? data?.error ?? `Hermes ${r.status}`);
  const c = data?.choices?.[0]?.message?.content;
  return typeof c === "string" ? c : Array.isArray(c) ? c.map((x: any) => x.text ?? "").join("") : "";
}

export async function enhance(input: { prompt?: string; refs?: string[]; preset?: string; aspect?: string; via?: string; model?: string }) {
  const prompt = String(input.prompt ?? "").trim();
  const refs = imageRefs(input.refs).map((r) => library.resolveAsset(r).abs);
  if (!prompt && !refs.length) throw new Error("write an idea or add a reference image first");
  const preset = input.preset && PRESETS[input.preset] ? input.preset : "none";
  const aspect = input.aspect && ASPECTS[input.aspect] ? input.aspect : "1:1";
  const via = helperFor(input.via, canEnhance, "no helper can rewrite prompts here: sign in Codex (Settings → Sign-ins), or give an agent a key");
  const text = [
    prompt
      ? `${OWNER}'s idea: ${prompt}`
      : named("Bruce gave no text.") + " Describe the attached reference image so the generator can recreate it closely: subject, pose, clothing or materials, setting, composition, lighting, palette and art style.",
    `Aspect ratio: ${aspect} (${ASPECTS[aspect]}).`,
    preset !== "none" ? `A style preset is prepended separately, so don't repeat it: "${PRESETS[preset].prefix.trim()}"` : "",
    refs.length ? `${refs.length} reference image${refs.length > 1 ? "s" : ""} attached.` : "",
  ].filter(Boolean).join("\n");
  const started = Date.now();
  const out = cleanPrompt(via === "codex" ? await viaCodex(text, refs, pickModel("codex", input.model)) : await viaHermes(via, text, refs));
  if (!out) throw new Error(`${via} returned an empty prompt`);
  return { prompt: out, via, mode: prompt ? "enhance" : "describe", ms: Date.now() - started };
}
