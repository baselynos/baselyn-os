// YouTube downloads — the owner pastes a link (Content → Ideas & sources) and the OS pulls the video into the Library as one
// folder, "<saveTo>/<YYYY-MM-DD> <channel> — <title>/":
//   video.mp4            H.264 + AAC, ≤1080p (plays in Chrome, Remotion and HyperFrames)
//   thumbnail.jpg        the video's own thumbnail (also its Library tile)
//   info.json            the useful part of yt-dlp's info: title, channel, link, date, length, description, chapters…, our tags
//   captions.<lang>.vtt  the video's English captions / auto-captions, when it has them
//   transcript.md        those captions cleaned into timestamped paragraphs — or, with none, Whisper's transcript (content.whisper.url)
// Then one helper call tags it (topics, format, tone, why it fits the channel, confidence) — see TAG_SCHEMA.
// For the owner's own commentary and reference: the source link and the channel's name travel with every file.
// yt-dlp runs with argv (never a shell), no cookies, no config files, one download at a time, capped by length and size.
//   data/youtube/jobs.json   every job: progress, files, transcript, tags     data/youtube/<id>/   one job's scratch space
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { config, DATA, expand } from "./config.ts";
import { modelLabel } from "./model-args.ts";
import * as library from "./library.ts";
import { whisper } from "./talk.ts";
import { ask, onPath, thinkers } from "./ai.ts";
import { codexAnswer, parseJsonAnswer } from "./codex.ts";
import { pickModel } from "./models.ts";
import { notify } from "./notify.ts";
import * as P from "./youtube-parse.ts";
import { aboutOwner, named, OWNER, STOCK } from "./instance.ts";
import { childEnv } from "./child-env.ts";

const Y = config.youtube ?? {};
const LOCAL_BIN = join(homedir(), ".local/bin/yt-dlp");
// BWOS_YTDLP only exists for tests and sandboxes (a fake yt-dlp)
export const YTDLP = process.env.BWOS_YTDLP ? expand(process.env.BWOS_YTDLP) : Y.ytdlp ? (Y.ytdlp.includes("/") ? expand(Y.ytdlp) : Y.ytdlp) : existsSync(LOCAL_BIN) ? LOCAL_BIN : "yt-dlp";
const FFMPEG = process.env.BWOS_FFMPEG ?? "ffmpeg";
const FFPROBE = process.env.BWOS_FFPROBE ?? "ffprobe";
const SAVE_TO = String(Y.saveTo ?? "YouTube").replace(/^\/+|\/+$/g, "") || "YouTube";
const MAX_SECONDS = Math.round((Y.maxMinutes ?? 120) * 60);
const MAX_BYTES = Math.round((Y.maxGB ?? 4) * 1024 ** 3);
const MAX_HEIGHT = Math.max(144, Math.min(4320, Y.maxHeight ?? 1080));
const DOWNLOAD_MS = (Y.downloadMinutes ?? 90) * 60_000;
const DIR = join(DATA, "youtube");
const JOBS_FILE = join(DIR, "jobs.json");
mkdirSync(DIR, { recursive: true });

// yt-dlp needs a JavaScript runtime to solve YouTube's player challenge (since late 2025). Only Deno is on by default;
// "node" means this server's own Node (22+, which yt-dlp requires), passed by path so PATH doesn't matter.
function jsArgs(): string[] {
  const v = String(Y.jsRuntime ?? "node").trim();
  if (!v || v === "default" || v === "deno") return [];
  if (v === "node") return ["--no-js-runtimes", "--js-runtimes", `node:${process.execPath}`];
  if (!/^(deno|node|quickjs|bun)(:[^\s]+)?$/.test(v)) throw new Error(`bwos: youtube.jsRuntime must be "node", "deno", "quickjs" or "<runtime>:<path>" (got "${v}")`);
  return ["--no-js-runtimes", "--js-runtimes", v];
}
const JS = jsArgs();
const BASE = ["--ignore-config", "--no-cookies", "--no-playlist", "--socket-timeout", "30", ...JS];
// best H.264 + AAC no bigger than MAX_HEIGHT on the short side (so Shorts count right), original-language audio first
const FORMAT = ["-f", "bv*+ba/b", "-S", `vcodec:h264,lang,quality,res:${MAX_HEIGHT},fps,hdr:12,acodec:aac`];

// ── Jobs ───────────────────────────────────────────────
type Step = "queued" | "probing" | "downloading" | "processing" | "saving" | "done" | "failed" | "canceled";
type Sub = { state: "none" | "pending" | "working" | "done" | "failed"; error: string | null; at: string | null };
export type Job = {
  id: string; url: string; videoId: string; saveTo: string; via: string; model: string; by: string;
  state: Step; stage: string | null; progress: number | null; bytes: number | null; total: number | null; speed: number | null; eta: number | null;
  title: string | null; channel: string | null; channelUrl: string | null; duration: number | null; uploadDate: string | null;
  captions: { lang: string; auto: boolean } | null;
  folder: string | null; files: { video?: string; thumbnail?: string; info?: string; transcript?: string; captions?: string };
  transcript: Sub & { source: "captions" | "auto-captions" | "whisper" | null; model: string | null; note: string | null };
  tags: Sub & { value: P.Tags | null; by: string | null; schema: string };
  /** Library tags to put on the video once it's saved (server/library.ts), e.g. ["psych class"]: who asked chose them */
  labels?: string[];
  error: string | null; createdAt: string; startedAt: string | null; endedAt: string | null;
};
const now = () => new Date().toISOString();
let jobs: Job[] = [];
try { jobs = JSON.parse(readFileSync(JOBS_FILE, "utf8")); } catch {}
let saveTimer: NodeJS.Timeout | null = null;
function save(soon = false) {
  if (soon) { saveTimer ??= setTimeout(() => { saveTimer = null; save(); }, 2000); return; }
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const tmp = `${JOBS_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(jobs.slice(0, 300), null, 1));
  renameSync(tmp, JOBS_FILE);
}
const find = (id: string) => {
  const j = jobs.find((x) => x.id === id);
  if (!j) throw Object.assign(new Error("no such download"), { code: 404 });
  return j;
};
const set = (j: Job, patch: Partial<Job>, persist: boolean | "soon" = true) => { Object.assign(j, patch); if (persist) save(persist === "soon"); };
const FINAL: Step[] = ["done", "failed", "canceled"];

export const list = () => jobs.slice(0, 100);
export const get = (id: string) => find(id);

// ── Status ─────────────────────────────────────────────
let ver: { at: number; value: { installed: boolean; version: string | null; error: string | null } } | null = null;
async function ytdlpVersion() {
  if (ver && Date.now() - ver.at < 5 * 60_000) return ver.value;
  const r = await run(YTDLP, ["--version"], { timeoutMs: 30_000 });
  const v = r.out.trim().split("\n")[0];
  const value = r.code === 0 && v ? { installed: true, version: v, error: null }
    : { installed: false, version: null, error: /ENOENT/.test(r.err) ? "yt-dlp isn't installed on this machine" : r.err.trim().split("\n").pop() || `yt-dlp --version exited ${r.code}` };
  ver = { at: Date.now(), value };
  return value;
}
const has = (bin: string) => spawnSync(bin, ["-version"], { stdio: "ignore", timeout: 10_000, env: childEnv() }).status === 0;
let tools: { ffmpeg: boolean; ffprobe: boolean } | null = null;
const toolsOk = () => (tools ??= { ffmpeg: has(FFMPEG), ffprobe: has(FFPROBE) });
const helpers = () => thinkers().map(({ id, name, note }) => ({ id, name, note }));
// cheap by default: Claude Haiku when Claude Code is signed in here, else Codex at low effort. A crew agent tags only
// when the owner picks one (each call is a session in that agent's chat list), so with neither CLI there are no tags.
const defaultHelper = () => (helpers().some((h) => h.id === "claude") ? { via: "claude", model: "haiku" } : helpers().some((h) => h.id === "codex") ? { via: "codex", model: "" } : { via: "", model: "" });

export async function status() {
  const v = await ytdlpVersion();
  const m = v.version?.match(/^(\d{4})\.(\d{2})\.(\d{2})/);
  const ageDays = m ? Math.floor((Date.now() - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86_400_000) : null;
  return {
    ytdlp: { ...v, path: YTDLP, ageDays }, jsRuntime: !JS.length ? "Deno (yt-dlp's default)" : JS[2] === `node:${process.execPath}` ? `Node ${process.version} (this server's)` : JS[2],
    ffmpeg: toolsOk().ffmpeg, whisper: !!config.content.whisper.url, saveTo: SAVE_TO,
    caps: { minutes: MAX_SECONDS / 60, gb: Math.round((MAX_BYTES / 1024 ** 3) * 100) / 100, height: MAX_HEIGHT }, helpers: helpers(), defaultHelper: defaultHelper(),
    queued: queue.length, running: running?.job.id ?? null,
  };
}

// ── Start / cancel / retry ─────────────────────────────
function folderArg(v: unknown) {
  const s = String(v ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!s) return SAVE_TO;
  if (s.length > 300 || s.startsWith("@") || s.split("/").some((p) => !p.trim() || p.startsWith(".") || p === "..")) throw new Error("pick a Library folder to save into (like YouTube, or a project's Assets/YouTube)");
  return s;
}
function writable(folder: string) {
  if (!existsSync(config.library.root)) throw Object.assign(new Error("the Library is offline — the NAS share isn't mounted, so nothing can be saved"), { code: 503 });
  return library.writableFolder(folder);
}

export async function start(input: any, by = "bruce") {
  const u = P.parseVideoUrl(input?.url);
  if ("error" in u) throw new Error(u.error);
  const saveTo = folderArg(input?.saveTo);
  const same = jobs.find((j) => j.videoId === u.id && !["failed", "canceled"].includes(j.state));
  if (same && !FINAL.includes(same.state)) return { ...same, existing: true };
  if (same && input?.again !== true && same.folder && existsSync(safeAbs(same.folder))) return { ...same, existing: true };
  if (!(await ytdlpVersion()).installed) throw Object.assign(new Error(`yt-dlp isn't installed on this machine (looked for ${YTDLP}) — see AGENTS.md §6h`), { code: 503 });
  writable(saveTo);
  const h = defaultHelper();
  const via = helpers().some((x) => x.id === input?.via) ? String(input.via) : h.via;
  const model = input?.via === via && typeof input?.model === "string" ? pickModel(via, input.model) : via === "claude" ? "haiku" : "";
  const j: Job = {
    id: randomUUID().replace(/-/g, "").slice(0, 10), url: u.url, videoId: u.id, saveTo, via, model, by, labels: library.cleanTags(input?.labels),
    state: "queued", stage: "Waiting for the download before it", progress: null, bytes: null, total: null, speed: null, eta: null,
    title: null, channel: null, channelUrl: null, duration: null, uploadDate: null, captions: null, folder: null, files: {},
    transcript: { state: "none", error: null, at: null, source: null, model: null, note: null },
    tags: { state: "none", error: null, at: null, value: null, by: null, schema: P.TAG_SCHEMA },
    error: null, createdAt: now(), startedAt: null, endedAt: null,
  };
  jobs.unshift(j);
  save();
  queue.push(j.id);
  pump();
  return j;
}

export function cancel(id: string) {
  const j = find(id);
  if (FINAL.includes(j.state) || j.state === "saving") return j;
  const q = queue.indexOf(id);
  if (q >= 0) { queue.splice(q, 1); set(j, { state: "canceled", stage: null, endedAt: now(), error: "canceled" }); return j; }
  if (running?.job.id === id) { running.canceled = true; if (running.child) kill(running.child); }
  return j;
}

export function retry(id: string, step: unknown) {
  const j = find(id);
  if (j.state !== "done") throw new Error("the video isn't in the Library yet — download it again instead");
  if (step === "tags") {
    if (j.tags.state === "working" || j.tags.state === "pending") return j;
    set(j, { tags: { ...j.tags, state: "pending", error: null } });
    after(j.id, false);
    return j;
  }
  if (j.transcript.state === "working" || j.transcript.state === "pending") return j;
  if (j.transcript.state === "done") throw new Error("it already has a transcript");
  set(j, { transcript: { ...j.transcript, state: "pending", error: null } });
  after(j.id, true);
  return j;
}

// ── The download queue: one at a time ──────────────────
const queue: string[] = [];
let running: { job: Job; child: ChildProcess | null; canceled: boolean } | null = null;
function pump() {
  if (running || !queue.length) return;
  const j = find(queue.shift()!);
  running = { job: j, child: null, canceled: false };
  download(j).catch(() => {}).finally(() => { running = null; pump(); });
}
const live = () => { if (running?.canceled) throw new Error("canceled"); };

async function download(j: Job) {
  let staging = "", over = false;
  try {
    set(j, { state: "probing", stage: "Checking the video", startedAt: now(), error: null });
    const dest = writable(j.saveTo);
    const probe = await run(YTDLP, [...BASE, "-J", ...FORMAT, "--", j.url], { timeoutMs: 3 * 60_000, maxOut: 64 * 1024 ** 2, track: true });
    live();
    if (probe.code !== 0) throw new Error(P.explainError(probe.err || probe.out));
    let info: any;
    try { info = JSON.parse(probe.out); } catch { throw new Error("yt-dlp's answer about the video wasn't readable"); }
    if (info?._type === "playlist" || Array.isArray(info?.entries)) throw new Error("that link is a playlist — paste one video");
    if (info?.id !== j.videoId) throw new Error("yt-dlp answered about a different video");
    if (["is_live", "is_upcoming", "post_live"].includes(info.live_status)) throw new Error(info.live_status === "is_upcoming" ? "that's a premiere or stream that hasn't started" : "that's a live stream — download it once it's a regular video");
    if (!Number.isFinite(info.duration)) throw new Error("YouTube didn't say how long it is, so it wasn't downloaded");
    if (info.duration > MAX_SECONDS) throw new Error(`it's ${P.clock(info.duration)} long — the cap is ${Math.round(MAX_SECONDS / 60)} minutes (youtube.maxMinutes)`);
    const parts: any[] = Array.isArray(info.requested_formats) && info.requested_formats.length ? info.requested_formats : [info];
    const est = parts.reduce((t, f) => t + (Number(f.filesize) || Number(f.filesize_approx) || 0), 0);
    if (est > MAX_BYTES) throw new Error(`it's about ${gb(est)} — the cap is ${gb(MAX_BYTES)} (youtube.maxGB)`);
    set(j, {
      title: String(info.title ?? j.videoId), channel: info.channel ?? info.uploader ?? null, channelUrl: info.channel_url ?? info.uploader_url ?? null,
      duration: info.duration, uploadDate: P.isoDay(info.upload_date), captions: P.pickCaptions(info), total: est || null,
    });

    staging = join(dest.abs, `.yt-${j.id}`);
    mkdirSync(staging, { recursive: true });
    set(j, { state: "downloading", stage: "Downloading", progress: 0 });
    const ids = parts.map((f) => String(f.format_id ?? ""));
    const sizes = parts.map((f) => Number(f.filesize) || Number(f.filesize_approx) || 0);
    const done: Record<string, number> = {};
    let finished = 0;
    const r = await run(YTDLP, [
      ...BASE, ...FORMAT, "--merge-output-format", "mp4", "--remux-video", "mp4",
      "--max-filesize", `${Math.floor(MAX_BYTES / 1024 ** 2)}M`, "--match-filters", `!is_live & duration <= ${MAX_SECONDS}`,
      "--write-thumbnail", "--no-write-subs", "--no-write-auto-subs", "--no-mtime",
      "--newline", "--progress-delta", "0.5", "--progress-template", P.PROGRESS_TEMPLATE, "--progress-template", P.POSTPROCESS_TEMPLATE,
      "-P", staging, "-P", `temp:${staging}`, "-o", "video.%(ext)s", "-o", "thumbnail:thumbnail.%(ext)s",
      "--", j.url,
    ], {
      timeoutMs: DOWNLOAD_MS, track: true,
      onLine: (l) => {
        const p = P.parseProgress(l);
        if (!p) return;
        if (p.kind === "post") { set(j, { state: "processing", stage: P.stepLabel(p.step), progress: null, speed: null, eta: null }, false); return; }
        // each part (video, then audio) reports on its own: by format id when yt-dlp gives it, else by "finished" lines
        const k = p.format && ids.includes(p.format) ? ids.indexOf(p.format) : Math.min(finished, parts.length - 1);
        if (p.status === "finished") finished = Math.max(finished, k + 1);
        if (p.done !== null) done[k] = p.done;
        if (p.total) sizes[k] = p.total;
        const got = Object.values(done).reduce((a, b) => a + b, 0), all = sizes.every(Boolean) ? sizes.reduce((a, b) => a + b, 0) : 0;
        if (got > MAX_BYTES && running?.child && !over) { over = true; kill(running.child); }
        const frac = p.total ? Math.min(1, (p.done ?? 0) / p.total) : 0;
        const kind = parts[k]?.vcodec && parts[k].vcodec !== "none" ? (parts[k].acodec && parts[k].acodec !== "none" ? "Downloading" : "Downloading video") : "Downloading audio";
        // by bytes when every part's size is known (a 1 GB video + a 20 MB audio track isn't half and half), else by part
        set(j, { state: "downloading", stage: parts.length > 1 ? `${kind} (${k + 1} of ${parts.length})` : kind, progress: Math.min(0.999, all ? got / all : (k + frac) / parts.length), bytes: got, total: all || j.total, speed: p.speed, eta: p.eta }, false);
      },
    });
    if (over) throw new Error(`the download passed the ${gb(MAX_BYTES)} cap (youtube.maxGB), so it was stopped`);
    live();
    if (r.timedOut) throw new Error(`the download took longer than ${Math.round(DOWNLOAD_MS / 60_000)} minutes and was stopped (youtube.downloadMinutes)`);
    if (r.code !== 0) throw new Error(P.explainError(`${r.err}\n${r.out}`));
    const names = readdirSync(staging);
    let video = names.find((n) => /^video\.(mp4|mkv|webm|mov)$/i.test(n));
    if (!video) throw new Error(/does not pass filter/.test(r.out + r.err) ? P.explainError(r.out) : "yt-dlp finished but no video file came out");
    set(j, { state: "processing", stage: "Checking it plays everywhere", progress: null, speed: null, eta: null });
    video = await h264(j, join(staging, video), staging);
    live();
    const thumb = await jpegThumb(staging, names);
    for (const n of readdirSync(staging)) if (n !== "video.mp4" && n !== thumb) rmSync(join(staging, n), { recursive: true, force: true });

    set(j, { state: "saving", stage: "Saving to the Library" });
    const base = P.folderName(info);
    let name = base;
    for (let n = 2; existsSync(join(dest.abs, name)); n++) name = `${base} (${n})`;
    const final = join(dest.abs, name);
    await settleRename(staging, final);
    staging = "";
    const folder = libPath(final);
    const files: Job["files"] = { video: `${folder}/video.mp4`, info: `${folder}/info.json` };
    if (thumb) files.thumbnail = `${folder}/thumbnail.jpg`;
    set(j, { folder, files });
    writeInfo(j, info);
    set(j, {
      state: "done", stage: null, progress: 1, speed: null, eta: null, endedAt: now(), bytes: statSync(join(final, "video.mp4")).size,
      transcript: { ...j.transcript, state: "pending" }, tags: { ...j.tags, state: "pending" },
    });
    register(j);
    if (j.labels?.length && j.files.video) { try { library.addTags(j.files.video, j.labels); } catch {} }
    after(j.id, true);
    notify({ category: "studio", title: "YouTube video saved", body: `${j.title ?? j.videoId}${j.channel ? ` · ${j.channel}` : ""}`.slice(0, 140), url: "/?view=library", key: `youtube:${j.id}` });
  } catch (e: any) {
    const canceled = !!running?.canceled;
    set(j, { state: canceled ? "canceled" : "failed", stage: null, progress: null, speed: null, eta: null, endedAt: now(), error: canceled ? "canceled" : String(e?.message ?? e).slice(0, 800) });
    if (!canceled) notify({ category: "studio", title: "YouTube download failed", body: `${j.title ?? j.url} — ${String(j.error).slice(0, 100)}`.slice(0, 160), url: "/?view=content", key: `youtube:${j.id}` });
  } finally {
    // our own half-done files only (never an asset); the NAS dropping out mid-way mustn't take the server down
    try { await dropStaging(staging, j.id); } catch {}
  }
}
const gb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`);
const libPath = (abs: string) => relative(config.library.root, abs).split(sep).join("/");
const safeAbs = (p: string) => { try { return library.resolveAsset(p).abs; } catch { return ""; } };

// Anything that isn't H.264 video + AAC audio in an MP4 is converted (only the stream that needs it), so Chrome,
// Remotion and HyperFrames all play it. No ffprobe on this machine → trust yt-dlp's pick (it prefers H.264/AAC).
async function h264(j: Job, abs: string, dir: string) {
  const out = join(dir, "video.mp4");
  if (!toolsOk().ffprobe) { if (abs !== out) renameSync(abs, out); return "video.mp4"; }
  const pr = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", abs], { timeoutMs: 60_000, track: true });
  let streams: { codec_type: string; codec_name: string }[] = [];
  try { streams = JSON.parse(pr.out).streams ?? []; } catch {}
  const v = streams.find((s) => s.codec_type === "video")?.codec_name, a = streams.find((s) => s.codec_type === "audio")?.codec_name;
  if (v === "h264" && (!a || a === "aac") && abs === out) return "video.mp4";
  if (!v) throw new Error("the download has no video stream");
  set(j, { stage: v === "h264" ? "Converting the audio to AAC" : "Converting to H.264 (this takes a while)", progress: 0 });
  const tmp = join(dir, "video.convert.mp4");
  const r = await run(FFMPEG, [
    "-hide_banner", "-nostdin", "-y", "-i", abs, "-map", "0:v:0", "-map", "0:a:0?",
    ...(v === "h264" ? ["-c:v", "copy"] : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"]),
    ...(!a || a === "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "160k"]),
    "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", tmp,
  ], {
    timeoutMs: DOWNLOAD_MS, track: true,
    onLine: (l) => { const m = l.match(/^out_time_(?:us|ms)=(\d+)/); if (m && j.duration) set(j, { progress: Math.min(0.999, Number(m[1]) / 1e6 / j.duration) }, false); },
  });
  live();
  if (r.code !== 0) throw new Error(`converting to H.264 failed: ${r.err.trim().split("\n").slice(-3).join(" ").slice(0, 300)}`);
  rmSync(abs, { force: true });
  renameSync(tmp, out);
  return "video.mp4";
}

// An SMB share (another person's NAS) refuses to rename a folder for a moment after a file in it was closed or removed
// ("permission denied" / "busy"): try again a few times before calling it a failure.
const RETRY = new Set(["EACCES", "EBUSY", "EPERM", "ENOTEMPTY"]);
async function settleRename(from: string, to: string, still?: () => void) { // (`still` throws when it mustn't go ahead any more: asked before every try)
  for (let i = 0; ; i++) {
    still?.();
    try { renameSync(from, to); return; }
    catch (e: any) { if (!RETRY.has(e?.code) || i >= 7) throw e; await new Promise((r) => setTimeout(r, 300 * (i + 1))); }
  }
}
/** Our own half-done folder (".yt-<job id>"), never anything else; a share that's slow to let go gets a few tries. */
async function dropStaging(dir: string, id: string) {
  if (!dir || !dir.endsWith(`${sep}.yt-${id}`)) return;
  for (let i = 0; i < 6 && existsSync(dir); i++) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { await new Promise((r) => setTimeout(r, 500 * (i + 1))); }
  }
}

// yt-dlp saves YouTube's best thumbnail as it comes (usually WebP); the Library, Motion and editors want a JPG.
async function jpegThumb(dir: string, names: string[]) {
  const src = names.find((n) => /^thumbnail\.(jpe?g|webp|png|avif|gif)$/i.test(n));
  if (!src) return null;
  if (/\.jpg$/i.test(src)) return "thumbnail.jpg";
  try {
    // from memory, not the path: sharp's file cache would keep the original open, and on an SMB share (another person's
    // NAS) a folder with an open file in it can't be renamed into place
    await sharp(readFileSync(join(dir, src)), { animated: false }).flatten({ background: "#000" }).jpeg({ quality: 90 }).toFile(join(dir, "thumbnail.jpg"));
    return "thumbnail.jpg";
  } catch { return null; }
}

// info.json is the OS's own file in the folder: rewritten when the transcript or tags change, never anything else.
function writeInfo(j: Job, info?: any) {
  const abs = safeAbs(`${j.folder}/info.json`);
  if (!abs) return;
  let base: any = null;
  if (info) base = P.trimInfo(info);
  else { try { base = JSON.parse(readFileSync(abs, "utf8")); } catch { return; } }
  base.bwos = {
    downloaded_at: j.endedAt ?? now(), job: j.id, by: j.by, note: `Downloaded for ${OWNER}'s own commentary and reference. Keep the source link and credit the channel.`,
    files: j.files, transcript: { state: j.transcript.state, source: j.transcript.source, model: j.transcript.model },
    tags: j.tags.value ? { ...j.tags.value, by: j.tags.by, schema: j.tags.schema, at: j.tags.at } : null,
  };
  writeFileSync(abs, JSON.stringify(base, null, 1) + "\n");
}

// The Library's view of the folder: the video tile shows the thumbnail and the details; its supporting files point back.
function register(j: Job) {
  if (!j.folder || !j.files.video) return;
  const yt = {
    id: j.videoId, url: j.url, title: j.title, channel: j.channel, channelUrl: j.channelUrl, duration: j.duration, uploadDate: j.uploadDate,
    folder: j.folder, video: j.files.video, thumbnail: j.files.thumbnail ?? null, transcript: j.files.transcript ?? null, captions: j.files.captions ?? null,
    transcriptSource: j.transcript.source, tags: j.tags.value, jobId: j.id,
  };
  const m = { source: j.url, createdAt: j.endedAt ?? now() };
  try {
    library.setMeta(j.files.video, { ...m, poster: j.files.thumbnail, youtube: { ...yt, role: "video" } });
    if (j.files.thumbnail) library.setMeta(j.files.thumbnail, { ...m, youtube: { ...yt, role: "thumbnail" } });
    if (j.files.transcript) library.setMeta(j.files.transcript, { ...m, youtube: { ...yt, role: "transcript" } });
    if (j.files.captions) library.setMeta(j.files.captions, { ...m, youtube: { ...yt, role: "captions" } });
  } catch {}
}

// ── After the download: transcript, then tags (one video at a time — Whisper is one GPU) ──
let chain: Promise<void> = Promise.resolve();
function after(id: string, withTranscript: boolean) {
  chain = chain.then(async () => {
    const j = find(id);
    if (withTranscript && j.transcript.state === "pending") await transcribe(j);
    if (j.tags.state === "pending") await tag(j);
  }).catch(() => {});
}

async function transcribe(j: Job) {
  set(j, { transcript: { ...j.transcript, state: "working", error: null, note: null } });
  const dir = j.folder ? safeAbs(j.folder) : "";
  const tmp = join(DIR, `${j.id}-t`);
  try {
    if (!dir || !existsSync(join(dir, "video.mp4"))) throw new Error("the video's Library folder is gone");
    mkdirSync(tmp, { recursive: true });
    let note: string | null = null;
    if (j.captions) {
      try {
        const vtt = await captions(j, tmp);
        const lines = P.vttLines(readFileSync(join(tmp, vtt), "utf8"));
        if (!lines.length) throw new Error("the caption file was empty");
        const cap = uniqueName(dir, `captions.${j.captions.lang}.vtt`);
        writeFileSync(join(dir, cap), readFileSync(join(tmp, vtt)), { flag: "wx" });
        const source = j.captions.auto ? "auto-captions" : "captions";
        const md = writeTranscript(j, dir, P.paragraphs(lines, chapters(j)), source === "captions" ? `the video's own English captions (${j.captions.lang})` : `YouTube's English auto-captions (${j.captions.lang})`);
        set(j, { files: { ...j.files, captions: `${j.folder}/${cap}`, transcript: `${j.folder}/${md}` }, transcript: { ...j.transcript, state: "done", source, model: null, at: now(), error: null } });
        return;
      } catch (e: any) { note = `The captions didn't download (${String(e?.message ?? e).slice(0, 160)}), so Whisper transcribed it instead.`; }
    }
    if (!config.content.whisper.url) throw new Error("no captions, and no Whisper service is configured on this server (content.whisper.url)");
    const audio = await audioOnly(join(dir, "video.mp4"), tmp);
    let d: Awaited<ReturnType<typeof whisper>>;
    try { d = await whisper(audio, 60 * 60_000); } catch (e: any) {
      const code = e?.cause?.code ?? e?.cause?.errors?.[0]?.code ?? e?.name;
      const why = NET[code] ?? e?.cause?.message ?? code;
      throw new Error(NET[code] || /fetch failed/.test(e?.message) ? `Whisper isn't answering (${why}) — retry when it's back` : `Whisper failed: ${e?.message ?? e}`);
    }
    if (!d.text.trim()) throw new Error("Whisper heard no speech in it");
    const lines = P.whisperLines(d);
    const model = [d.model, d.device].filter(Boolean).join(" on ") || "whisper";
    const md = writeTranscript(j, dir, lines ? P.paragraphs(lines, chapters(j)) : P.plainParagraphs(d.text), `Whisper (${model})${note ? " — the captions didn't download" : ""}`);
    set(j, { files: { ...j.files, transcript: `${j.folder}/${md}` }, transcript: { ...j.transcript, state: "done", source: "whisper", model, note, at: now(), error: null } });
  } catch (e: any) {
    set(j, { transcript: { ...j.transcript, state: "failed", error: String(e?.message ?? e).slice(0, 500), at: now() } });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    writeInfo(j);
    register(j);
  }
}
const NET: Record<string, string> = {
  ECONNREFUSED: "connection refused", EHOSTUNREACH: "can't reach it", ENETUNREACH: "can't reach it", ETIMEDOUT: "timed out", UND_ERR_CONNECT_TIMEOUT: "timed out",
  TimeoutError: "timed out", AbortError: "timed out", ECONNRESET: "the connection dropped", UND_ERR_SOCKET: "the connection dropped", EPIPE: "the connection dropped", ENOTFOUND: "unknown host",
};
const chapters = (j: Job) => { try { return JSON.parse(readFileSync(safeAbs(`${j.folder}/info.json`), "utf8")).chapters ?? []; } catch { return []; } };
function uniqueName(dir: string, name: string) {
  const dot = name.indexOf("."), stem = name.slice(0, dot), ext = name.slice(dot);
  let n = name;
  for (let i = 2; existsSync(join(dir, n)); i++) n = `${stem}-${i}${ext}`;
  return n;
}
function writeTranscript(j: Job, dir: string, body: string, source: string) {
  const name = uniqueName(dir, "transcript.md");
  const bits = [j.channel && `**${j.channel}**`, `[watch on YouTube](${j.url})`, j.duration && P.clock(j.duration), j.uploadDate && `uploaded ${j.uploadDate}`].filter(Boolean);
  writeFileSync(join(dir, name), [
    `# ${j.title ?? j.videoId}`, "", bits.join(" · "), "",
    `Transcript: ${source}, ${now().slice(0, 10)}. For ${OWNER}'s own commentary and reference — keep the link and credit the channel.`, "", "---", "", body.trim(), "",
  ].join("\n"), { flag: "wx" });
  return name;
}

// The chosen caption track, on its own (a caption error must never cost the video): yt-dlp, no download.
async function captions(j: Pick<Job, "captions" | "url">, tmp: string) {
  const c = j.captions!;
  const r = await run(YTDLP, [
    ...BASE, "--skip-download", c.auto ? "--write-auto-subs" : "--write-subs", "--sub-langs", c.lang.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "--sub-format", "vtt",
    "-P", tmp, "-o", "subtitle:captions.%(ext)s", "--", j.url,
  ], { timeoutMs: 3 * 60_000 });
  const vtt = readdirSync(tmp).find((n) => /^captions\..+\.vtt$/.test(n));
  if (r.code !== 0 || !vtt) throw new Error(r.code !== 0 ? P.explainError(r.err || r.out) : "no caption file came back");
  return vtt;
}

// Whisper gets the sound only: 16 kHz mono AAC (a 2-hour video is ~30 MB instead of GBs). No ffmpeg → the MP4 itself.
async function audioOnly(video: string, tmp: string) {
  if (!toolsOk().ffmpeg) return video;
  const out = join(tmp, "audio.m4a");
  const r = await run(FFMPEG, ["-hide_banner", "-nostdin", "-y", "-i", video, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "aac", "-b:a", "32k", out], { timeoutMs: 20 * 60_000 });
  return r.code === 0 && existsSync(out) ? out : video;
}

const CHANNEL = !STOCK ? `${OWNER} saves other creators' videos to react to, comment on, or cite.` : `Bruce's channel is BRUCE WORKS: the host teaches regular people and small businesses to build with AI — agents, automations, self-hosted home-lab setups, and honest tool reviews — in a plain, practical "Field Manual" voice with no hype. The weekly show is "Operation: Y.O.U." (episodes OP-NN), plus Shorts and searchable long-form how-tos. He downloads other creators' videos to react to, comment on, or cite in his own.`;
const TAGGER = named(`You label one YouTube video for Bruce's research library. ${CHANNEL}
Use only the title, channel, description and transcript excerpt given. Don't invent facts about the video.
Return ONLY one JSON object, nothing around it:
{"topics": ["2-8 short lowercase topics, most specific first"], "format": "tutorial|review|commentary|news|interview|vlog|short|other", "tone": "one or two words", "why_useful": "one line, at most 25 words: why this fits Bruce's channel (what he could react to, teach or cite)", "confidence": 0.0}
confidence is 0..1: how sure you are of the format and topics given what you could see.`) + aboutOwner;

async function tag(j: Job) {
  set(j, { tags: { ...j.tags, state: "working", error: null } });
  try {
    const av = helpers();
    const via = av.some((h) => h.id === j.via) ? j.via : defaultHelper().via;
    if (!av.some((h) => h.id === via)) throw new Error("no helper is signed in to tag it: sign in Codex or Claude (Settings → Sign-ins), or pick an agent next to Download");
    const model = pickModel(via, j.model);
    let transcript = "";
    try { if (j.files.transcript) transcript = readFileSync(safeAbs(j.files.transcript), "utf8").split("\n---\n").slice(1).join("\n---\n").trim().slice(0, 4000); } catch {}
    let description = "";
    try { description = String(JSON.parse(readFileSync(safeAbs(j.files.info!), "utf8")).description ?? "").slice(0, 3000); } catch {}
    const prompt = JSON.stringify({ title: j.title, channel: j.channel, length: j.duration ? P.clock(j.duration) : null, description, transcript_excerpt: transcript || null }, null, 1);
    const out = via === "codex"
      ? { ...(await codexAnswer(`${TAGGER}\n\nVIDEO:\n${prompt}`, { effort: "low", timeoutMs: 5 * 60_000, model })), via }
      : await ask(via, TAGGER, `VIDEO:\n${prompt}`, { timeoutMs: 5 * 60_000, model });
    const value = P.validateTags(parseJsonAnswer(out.text));
    const who = `${via}${model || (out.model && out.model !== via) ? ` (${model ? modelLabel(model) : out.model})` : ""}`;
    set(j, { tags: { ...j.tags, state: "done", value, by: who, error: null, at: now() } });
  } catch (e: any) {
    set(j, { tags: { ...j.tags, state: "failed", error: String(e?.message ?? e).slice(0, 400), at: now() } });
  } finally {
    writeInfo(j);
    register(j);
  }
}

// ── Child processes: argv only (never a shell), own process group, the allowlisted environment (server/child-env.ts;
// yt-dlp goes on the internet, so the machine's proxy settings), a time limit ──
const runEnv = () => childEnv({ groups: ["network"], extra: { NO_COLOR: "1", PYTHONIOENCODING: "utf-8" } });
function kill(child: ChildProcess) {
  try { process.kill(-child.pid!, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch {} }
  setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch {} }, 5000).unref();
}
process.on("exit", () => { if (running?.child) try { process.kill(-running.child.pid!, "SIGKILL"); } catch {} });

type Done = { code: number | null; out: string; err: string; timedOut: boolean };
// track: the download's own processes, so Cancel reaches them (never the transcript/tag steps of an earlier video)
function run(cmd: string, args: string[], o: { timeoutMs: number; maxOut?: number; track?: boolean; onLine?: (l: string) => void }): Promise<Done> {
  return new Promise((done) => {
    let out = "", err = "", timedOut = false, settled = false;
    const child = spawn(cmd, args, { env: runEnv(), stdio: ["ignore", "pipe", "pipe"], detached: true, shell: false });
    if (o.track && running) running.child = child;
    const lines = (d: Buffer, buf: { s: string }) => { buf.s += String(d); let i; while ((i = buf.s.search(/[\r\n]/)) >= 0) { const l = buf.s.slice(0, i); buf.s = buf.s.slice(i + 1); if (l.trim()) o.onLine?.(l); } };
    const bo = { s: "" }, be = { s: "" };
    child.stdout.on("data", (d: Buffer) => { if (out.length < (o.maxOut ?? 2_000_000)) out += d; if (o.onLine) lines(d, bo); });
    child.stderr.on("data", (d: Buffer) => { err += d; if (err.length > 400_000) err = err.slice(-200_000); if (o.onLine) lines(d, be); });
    const timer = setTimeout(() => { timedOut = true; kill(child); }, o.timeoutMs);
    const end = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (running?.child === child) running.child = null;
      done({ code, out, err, timedOut });
    };
    child.on("error", (e) => { err += `\n${e.message}`; end(null); });
    child.on("close", (code) => end(code));
  });
}

// ── After a restart: queued downloads carry on, one cut off mid-way is marked failed (download it again), and a
// transcript or tags that were waiting are picked up again. server/index.ts calls it once at startup, before it listens
// (it can start yt-dlp, so never while modules are still loading) ──
let recovered = false;
export function recover() {
  if (recovered) return;
  recovered = true;
  for (const j of jobs) {
    if (j.state === "queued") queue.push(j.id);
    // a failed or canceled download whose half-done folder a share wouldn't let go of last time: tidy it now
    else if (j.state === "failed" || j.state === "canceled") { const d = safeAbs(j.saveTo); if (d) void dropStaging(join(d, `.yt-${j.id}`), j.id).catch(() => {}); }
    else if (!FINAL.includes(j.state)) {
      const staging = join(safeAbs(j.saveTo), `.yt-${j.id}`);
      try { if (safeAbs(j.saveTo) && existsSync(staging)) rmSync(staging, { recursive: true, force: true }); } catch {}
      Object.assign(j, { state: "failed", stage: null, progress: null, endedAt: now(), error: "interrupted by a restart — download it again" });
    }
    if (j.state === "done") {
      if (j.transcript.state === "working") j.transcript.state = "pending";
      if (j.tags.state === "working") j.tags.state = "pending";
      if (j.transcript.state === "pending" || j.tags.state === "pending") after(j.id, true);
    }
  }
  if (jobs.length) save();
  pump();
}

/** Everything that's said in a video, saved nowhere: its English captions, else its sound through Whisper. For
 *  "Watch it for me" (server/watch-for-me.ts). It runs beside the download queue and never touches it. */
export async function said(url: string, captionsOnly = false): Promise<{ title: string; channel: string; seconds: number; text: string }> {
  const link = P.parseVideoUrl(url);
  if ("error" in link) throw new Error(link.error);
  const probe = await run(YTDLP, [...BASE, "-J", "--", link.url], { timeoutMs: 3 * 60_000, maxOut: 64 * 1024 ** 2 });
  if (probe.code !== 0) throw new Error(P.explainError(probe.err || probe.out));
  const info = JSON.parse(probe.out);
  if (info?.id !== link.id) throw new Error("yt-dlp answered about a different video");
  if (info.live_status && !["not_live", "was_live"].includes(info.live_status)) throw new Error("that's a live stream");
  if (!(info.duration <= MAX_SECONDS)) throw new Error("it's too long");
  const about = { title: String(info.title ?? ""), channel: String(info.channel ?? info.uploader ?? ""), seconds: Number(info.duration) };
  const tmp = mkdtempSync(join(DIR, "said-")), track = P.pickCaptions(info), marks = Array.isArray(info.chapters) ? info.chapters : [];
  try {
    if (track) {
      const lines = await captions({ url: link.url, captions: track }, tmp).then((vtt) => P.vttLines(readFileSync(join(tmp, vtt), "utf8")), () => []);
      if (lines.length) return { ...about, text: P.paragraphs(lines, marks) };
    }
    if (captionsOnly) throw new Error("no captions, and it goes by captions only");
    if (!config.content.whisper.url) throw new Error("no captions, and no Whisper service");
    const got = await run(YTDLP, [...BASE, "-f", "ba/b", "--max-filesize", "500M", "-P", tmp, "-o", "sound.%(ext)s", "--", link.url], { timeoutMs: 20 * 60_000 });
    const sound = readdirSync(tmp).find((n) => /^sound\.(?!part$)[a-z0-9]+$/i.test(n));
    if (got.code !== 0 || !sound) throw new Error(P.explainError(got.err || got.out));
    const heard = await whisper(await audioOnly(join(tmp, sound), tmp), 60 * 60_000), lines = P.whisperLines(heard);
    if (!heard.text.trim()) throw new Error("no speech in it");
    return { ...about, text: lines ? P.paragraphs(lines, marks) : P.plainParagraphs(heard.text) };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
/** Is yt-dlp here? Looks, and starts nothing. */
export const hasYtdlp = () => onPath(YTDLP);

// ── Shared with Music (server/music.ts): the same yt-dlp, flags and runner, an SMB-safe rename and scratch cleanup ──
export const tooling = {
  ytdlp: (args: string[], o: { timeoutMs: number; maxOut?: number; onLine?: (l: string) => void }) => run(YTDLP, [...BASE, ...args], o),
  ffmpeg: (args: string[], timeoutMs = 10 * 60_000) => run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], { timeoutMs }),
  ffprobe: (args: string[]) => run(FFPROBE, ["-v", "error", ...args], { timeoutMs: 60_000, maxOut: 4_000_000 }),
  installed: async () => (await ytdlpVersion()).installed,
  ffmpegOk: () => toolsOk().ffmpeg,
  explain: (s: string) => P.explainError(s),
  settleRename, dropStaging,
};
