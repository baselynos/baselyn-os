// Studio → Video: a prompt (and, for some models, a still from the Library) becomes a short clip in the Library. Two
// kinds of engine:
//   Helios, free   ComfyUI on Helios' 3090 Ti (studio.video.comfyUrl): Wan 2.2 5B (a quick silent draft) and LTX-2.5
//                  (video and sound in one pass). The job graphs are ComfyUI's own templates in API form
//                  (server/video-graphs/); only the prompt, seed, length, shape and start image are set.
//   Higgsfield     paid per second through the Higgsfield API (HIGGSFIELD_KEY="<key id>:<key secret>" in the env file).
//   xAI            Grok Imagine on the owner's xAI sign-in that Hermes holds (SuperGrok / X Premium+), through
//                  server/xai-video.py in Hermes' own Python (studio.video.xai). NEVER the xAI API key: the helper gets a bare environment and asks Hermes for the OAuth sign-in only; signed
//                  out, it's refused. On the subscription, so nothing is counted against the month's cap.
// Money: a paid run's price is Higgsfield's own estimate for exactly those settings. The owner sees it on the button and
// the request carries the price that was shown; the server asks again and refuses when it's higher, or when it would
// take the month past the cap (studio.video.capUsd, default $20, changeable in Studio → Video). A paid run is written
// to data/video/spend.json the moment it's sent, so two at once can't both slip under the cap; one that fails, is
// refused as NSFW or is canceled is taken back out (Higgsfield refunds those). Owner only: agents never spend money,
// and there is no agent route.
// Higgsfield keeps results for 7 days, so each clip is fetched into the Library as soon as it's done. Nothing is ever
// written over: a taken name gets " (2)". Jobs live in data/video/jobs.json; only the app writes it.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { config, DATA, ROOT, expand } from "./config.ts";
const GPU = config.studio.gpuName; // the machine the free clips are made on ("Helios" on the owner's OS)
import { fileDay, standardName } from "../src/lib/names.ts"; // YYYY-MM-DD_<what>__<who>.<ext>, the NAS's filing rule
import * as library from "./library.ts";
import { notify, SLOW_MS } from "./notify.ts";
import { every } from "./timers.ts";
import * as features from "./features.ts";
import { childEnv } from "./child-env.ts";
import * as higgs from "./video-higgsfield.ts";
import { observe } from "./signin-watch.ts";

export class VideoError extends Error {
  code: number; extra?: Record<string, unknown>;
  constructor(code: number, m: string, extra?: Record<string, unknown>) { super(m); this.code = code; this.extra = extra; }
}
const bad = (m: string) => new VideoError(400, m);

export const LIMITS = { maxPrompt: 2500, maxWaiting: 4, jobMinutes: 45, maxCapUsd: 500 };
const JOB_MS = (process.env.NODE_ENV === "test" && Number(process.env.BWOS_VIDEO_JOB_SECONDS) > 0 ? Number(process.env.BWOS_VIDEO_JOB_SECONDS) : LIMITS.jobMinutes * 60) * 1000;
const MAX_SEED = 2 ** 31 - 1; // every engine here takes it (Wan 3.0 Prime stops at 2147483647); random seeds are 1 and up

const comfyUrl = () => (process.env.BWOS_COMFY_URL ?? config.studio.video?.comfyUrl ?? "").replace(/\/+$/, "");
export const helios = () => !!comfyUrl();

// ── The models ──
export type Model = {
  id: string; name: string; engine: "local" | "higgsfield" | "xai"; note: string;
  seconds: number[]; aspects: string[]; resolutions: string[]; audio: "always" | "never" | "optional"; image: boolean;
  imageSetsShape?: boolean; // with a start image, the clip follows the picture's shape (no shape is sent)
};
const HELIOS: Model[] = [
  { id: "ltx-2.5", name: "LTX-2.5", engine: "local", note: "video and sound in one pass · about 3 min for 5 s", seconds: [3, 5, 8, 10], aspects: ["16:9", "9:16", "1:1"], resolutions: ["720p"], audio: "always", image: false },
  { id: "wan-2.2-5b", name: "Wan 2.2 5B", engine: "local", note: "a quick silent draft · about 5 min for 5 s", seconds: [2, 3, 4, 5], aspects: ["16:9", "9:16"], resolutions: ["720p"], audio: "never", image: true },
];
// xAI: Hermes' Python and code (studio.video.xai: { python, hermes }); the helper is this repo's server/xai-video.py
export const xai = () => {
  const x = config.studio.video?.xai;
  if (!x || typeof x !== "object") return null;
  return { python: expand(x.python ?? "~/.hermes/hermes-agent/venv/bin/python"), hermes: expand(x.hermes ?? "~/.hermes/hermes-agent"), helper: process.env.BWOS_XAI_VIDEO_HELPER ?? join(ROOT, "server", "xai-video.py") };
};
const XAI_MODELS: Model[] = [
  { id: "grok-imagine", name: "Grok Imagine", engine: "xai", note: "on your xAI sign-in, never the API key · about 1 to 4 min", seconds: [5, 8, 10, 15], aspects: ["16:9", "9:16", "1:1", "4:3", "3:4"], resolutions: ["720p", "480p"], audio: "optional", image: true, imageSetsShape: true },
];
export function models(): Model[] {
  return [...(helios() ? HELIOS : []), ...(xai() ? XAI_MODELS : []), ...(higgs.configured() ? higgs.MODELS : [])];
}
const model = (id: unknown) => models().find((m) => m.id === id) ?? null;

// ── Jobs on disk ──
export type VideoJob = {
  id: string; by: string; title: string; prompt: string;
  model: string; engine: Model["engine"]; seconds: number; aspect: string; resolution: string; audio: boolean;
  image: string | null; seed: number | null; saveTo: string;
  status: "queued" | "running" | "saving" | "done" | "failed" | "canceled";
  remoteId: string | null; queuePosition: number | null;
  usd: number; credits: number | null; // what it costs (Higgsfield's estimate); 0 on Helios
  createdAt: string; startedAt: string | null; endedAt: string | null; error: string | null;
  output: string | null; // the Library path of the clip
  sendTries?: number; saveTries?: number; // a paid submit Higgsfield didn't answer, resent; a finished clip that didn't save, fetched again
  saveTriedAt?: string; // the last time saving a made clip was tried (and didn't work)
  workingAt?: string; // the last time ComfyUI or Higgsfield itself said it was still on it: the deadlines go by this, never by when a pass got round to it
  request?: higgs.Prepared; // the paid request as sent (route and body, start picture link included): a resend sends exactly this
};
const DIR = join(DATA, "video"), FILE = join(DIR, "jobs.json"), SPEND = join(DIR, "spend.json"), SETTINGS = join(DIR, "settings.json");
const readJson = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(f, "utf8")) as T; } catch { return d; } };
const writeJson = (f: string, v: unknown) => {
  if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true });
  const tmp = `${f}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(v, null, 1), { mode: 0o600 });
  renameSync(tmp, f);
};
let jobs: VideoJob[] = (() => { const j = readJson<VideoJob[]>(FILE, []); return Array.isArray(j) ? j : []; })();
for (const j of jobs) if (j.status === "saving") j.status = "running"; // a restart mid-save: ask again, save again
// a restart while a free clip was being sent to ComfyUI: it may or may not have it, and has no id to ask about
for (const j of jobs) if ((j.engine === "local" || j.engine === "xai") && !j.remoteId && (j.status === "queued" || j.status === "running")) Object.assign(j, { status: "failed", error: `the OS restarted while sending it to ${j.engine === "xai" ? "xAI" : "ComfyUI"}; make it again`, endedAt: new Date().toISOString() });
const open = (j: VideoJob) => j.status === "queued" || j.status === "running" || j.status === "saving";
// history is the newest 200 finished clips; a clip still on the way is always kept, however many came after it
// (dropped, a restart would never ask about it again: a paid one stays charged, uncollected, never refunded)
const KEEP_ENDED = 200;
const save = () => { let ended = 0; jobs = jobs.filter((j) => open(j) || ended++ < KEEP_ENDED); writeJson(FILE, jobs); };
export const list = () => jobs.map((j) => ({ ...j }));
/** Every clip on the way, plus the newest `n` finished ones: a waiting clip (its status, its Cancel) never drops off the page. */
export const recent = (n: number) => { let ended = 0; return jobs.filter((j) => open(j) || ended++ < n).map((j) => ({ ...j })); };
export function get(id: string) {
  const j = jobs.find((x) => x.id === id);
  if (!j) throw new VideoError(404, "no such video job");
  return { ...j };
}

// ── Money: the month's spend and the cap ──
type Spent = { job: string; model: string; usd: number; at: string };
const month = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: config.jot.timezone }).slice(0, 7);
let spend: Record<string, Spent[]> = readJson(SPEND, {});
const saveSpend = () => writeJson(SPEND, spend);
const round = (n: number) => Math.round(n * 1000) / 1000;
export const spentThisMonth = () => round((spend[month()] ?? []).reduce((s, x) => s + x.usd, 0));
export function cap() {
  const s = readJson<{ capUsd?: number }>(SETTINGS, {});
  const v = Number(s.capUsd ?? config.studio.video?.capUsd ?? 20);
  return Number.isFinite(v) && v >= 0 ? v : 20;
}
export function setCap(input: any) {
  const v = Number(input?.capUsd);
  if (!Number.isFinite(v) || v < 0 || v > LIMITS.maxCapUsd) throw bad(`the cap is a dollar amount from 0 to ${LIMITS.maxCapUsd}`);
  writeJson(SETTINGS, { ...readJson(SETTINGS, {}), capUsd: round(v) });
  return money();
}
export const money = () => ({ month: month(), spent: spentThisMonth(), cap: cap(), left: round(Math.max(0, cap() - spentThisMonth())) });
const charge = (j: VideoJob) => { (spend[month()] ??= []).push({ job: j.id, model: j.model, usd: j.usd, at: new Date().toISOString() }); saveSpend(); };
// Higgsfield refunds a failed, NSFW or canceled run: so does the month's total
const refund = (j: VideoJob) => {
  let changed = false;
  for (const m of Object.keys(spend)) { const n = spend[m].filter((x) => x.job !== j.id); if (n.length !== spend[m].length) { spend[m] = n; changed = true; } }
  if (changed) saveSpend();
};

// ── Status ──
let comfyHealth: { at: number; value: { ok: boolean; error?: string; vramFreeGb?: number } } | null = null;
async function comfyStatus() {
  if (!helios()) return { ok: false, error: "ComfyUI isn't connected (studio.video.comfyUrl)" };
  if (comfyHealth && Date.now() - comfyHealth.at < 15_000) return comfyHealth.value;
  let value: { ok: boolean; error?: string; vramFreeGb?: number };
  try {
    const r = await fetch(`${comfyUrl()}/system_stats`, { signal: AbortSignal.timeout(4000) });
    const d: any = await r.json();
    value = { ok: r.ok, vramFreeGb: d?.devices?.[0]?.vram_free ? Math.round(d.devices[0].vram_free / 2 ** 30 * 10) / 10 : undefined };
  } catch (e: any) { value = { ok: false, error: `ComfyUI isn't answering (${String(e?.message ?? e).slice(0, 60)})` }; }
  comfyHealth = { at: Date.now(), value };
  return value;
}
export async function status() {
  return {
    models: models(), local: helios() ? await comfyStatus() : null, higgsfield: higgs.configured() ? { ok: true } : null, xai: xai() ? await xaiStatus() : null,
    money: money(), limits: { maxPrompt: LIMITS.maxPrompt },
  };
}

// ── Checking a request ──
const text = (v: unknown, max: number, what: string) => {
  const s = typeof v === "string" ? v.replace(/\r\n/g, "\n").trim() : "";
  if (s.length > max) throw bad(`keep ${what} under ${max} characters (that was ${s.length})`);
  return s;
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-+$/, "") || "clip";
const titleFrom = (s: string) => s.replace(/\s+/g, " ").trim().split(/[.,;:\n]/)[0].slice(0, 60).trim();
export function plan(input: any, by = "owner"): VideoJob {
  const m = model(input?.model);
  if (!m) throw bad(models().length ? `pick a model: ${models().map((x) => x.name).join(", ")}` : "no video engine is connected here (studio.video.comfyUrl, or a Higgsfield key)");
  const prompt = text(input?.prompt, LIMITS.maxPrompt, "the prompt");
  if (!prompt) throw bad("describe the clip first");
  const seconds = Math.round(Number(input?.seconds ?? m.seconds[0]));
  if (!m.seconds.includes(seconds)) throw bad(`${m.name} makes ${m.seconds.join(", ")} second clips`);
  // with a start image, some models follow the picture's shape instead of taking one
  const followsImage = !!input?.image && !!m.imageSetsShape;
  const aspect = followsImage ? "image" : String(input?.aspect ?? m.aspects[0]);
  if (!followsImage && !m.aspects.includes(aspect)) throw bad(`${m.name}'s shapes are ${m.aspects.join(", ")}`);
  const resolution = String(input?.resolution ?? m.resolutions[0]);
  if (!m.resolutions.includes(resolution)) throw bad(`${m.name} makes ${m.resolutions.join(", ")}`);
  const audio = m.audio === "always" ? true : m.audio === "never" ? false : input?.audio !== false;
  let image: string | null = null;
  if (input?.image) {
    if (!m.image) throw bad(`${m.name} starts from a prompt only; pick a model that can start from a still`);
    const p = String(input.image);
    if (library.typeOf(p) !== "image") throw bad("the start image has to be a picture in the Library");
    if (!existsSync(library.resolveAsset(p).abs)) throw bad("that start image isn't in the Library any more");
    image = p;
  }
  const seedIn = input?.seed === null || input?.seed === undefined || input?.seed === "" ? null : Math.round(Number(input.seed));
  if (seedIn !== null && !(seedIn >= 1 && seedIn <= MAX_SEED)) throw bad(`seed is a whole number from 1 to ${MAX_SEED} (or leave it empty for a random one)`);
  const saveTo = typeof input?.saveTo === "string" && input.saveTo.trim() ? input.saveTo.trim() : "Inbox/Studio/Video";
  const named = text(input?.title, 80, "the title");
  return {
    id: randomUUID().slice(0, 8), by, title: named || titleFrom(prompt) || "Clip", prompt,
    model: m.id, engine: m.engine, seconds, aspect, resolution, audio, image, seed: seedIn ?? 1 + Math.floor(Math.random() * (MAX_SEED - 1)), saveTo,
    status: "queued", remoteId: null, queuePosition: null, usd: 0, credits: null,
    createdAt: new Date().toISOString(), startedAt: null, endedAt: null, error: null, output: null,
  };
}

/** What a clip with these settings costs: Higgsfield's own estimate, or nothing on Helios. */
export async function estimate(input: any) {
  const j = plan(input);
  if (j.engine === "local" || j.engine === "xai") return { usd: 0, credits: null, free: true, ...money() };
  const e = await higgs.estimate(j);
  return { usd: e.usd, credits: e.credits, free: false, ...money(), over: round(spentThisMonth() + e.usd) > cap() };
}

let sending = 0; // requests being checked and sent right now: they count against the waiting limit too
const submitting = new Set<string>(); // paid jobs whose submit hasn't come back yet: never resent alongside it
export async function make(input: any, by = "owner") {
  if (by !== "owner") throw new VideoError(403, "only the owner makes videos (a paid one spends money)");
  if (jobs.filter(open).length + sending >= LIMITS.maxWaiting) throw new VideoError(429, `${LIMITS.maxWaiting} videos are already on the way — wait for one to finish`);
  const j = plan(input, by);
  // somewhere to put it before anything is spent: a project folder that's gone or a NAS that's away stops it here
  try { library.writableFolder(j.saveTo); } catch (e: any) { throw bad(`it can't be saved into ${j.saveTo}: ${String(e?.message ?? e).slice(0, 120)} — pick another folder`); }
  sending++;
  let counted = true; // in `sending` until the job is in `jobs`, then counted there instead (never twice)
  const listed = () => { if (counted) { sending--; counted = false; } };
  try {
    if (j.engine === "higgsfield") {
      const prepared = await higgs.request(j);
      const e = await higgs.quote(prepared);
      const shown = Number(input?.confirmUsd);
      if (!Number.isFinite(shown) || e.usd > round(shown) + 0.0005) throw new VideoError(409, `the price is $${e.usd.toFixed(2)} now, not what was shown — check it and press again`, { usd: e.usd, credits: e.credits });
      // checked and charged in one step, with nothing awaited in between: two at once can't both fit under the cap
      if (round(spentThisMonth() + e.usd) > cap()) throw new VideoError(402, `that would pass this month's $${cap()} cap ($${spentThisMonth().toFixed(2)} spent so far) — raise the cap or wait for next month`, { ...money(), usd: e.usd });
      // sendTries before the first send, kept on disk: a restart mid-send finds it and sends the same request again
      j.usd = e.usd; j.credits = e.credits; j.request = prepared; j.sendTries = 1;
      charge(j);
      jobs.unshift(j); listed(); save();
      submitting.add(j.id);
      try { j.remoteId = await higgs.submit(j.id, prepared); save(); }
      catch (err: any) {
        // refused: not taken, not charged. No answer: it may have been taken, so it stays counted and is sent again
        // with the same idempotency key until Higgsfield answers (the same request, charged once)
        if (!higgs.refused(err)) { j.error = `Higgsfield didn't answer (${String(err?.message ?? err).slice(0, 120)}); sending the same request again`; save(); return { ...j }; }
        refund(j); finish(j, `Higgsfield didn't take it (not charged): ${String(err?.message ?? err).slice(0, 200)}`);
        throw err instanceof VideoError ? err : new VideoError(typeof err?.code === "number" ? err.code : 502, String(err?.message ?? err));
      } finally { submitting.delete(j.id); }
    } else if (j.engine === "xai") {
      jobs.unshift(j); listed(); save();
      try {
        const r = await xaiRun("submit", { prompt: j.prompt, seconds: j.seconds, aspect: j.aspect, resolution: j.resolution, audio: j.audio, image: j.image ? library.resolveAsset(j.image).abs : undefined });
        Object.assign(j, { remoteId: String(r.requestId), status: "running", startedAt: new Date().toISOString() }); save();
      } catch (err: any) { finish(j, String(err?.message ?? err).slice(0, 300)); throw err instanceof VideoError ? err : new VideoError(502, String(err?.message ?? err)); }
    } else {
      jobs.unshift(j); listed(); save();
      try { j.remoteId = await comfySubmit(j); save(); }
      catch (err: any) { finish(j, String(err?.message ?? err).slice(0, 300)); throw err instanceof VideoError ? err : new VideoError(typeof err?.code === "number" ? err.code : 502, String(err?.message ?? err)); }
    }
  } finally { listed(); }
  return { ...j };
}

export async function cancel(id: string) {
  const j = jobs.find((x) => x.id === id);
  if (!j) throw new VideoError(404, "no such video job");
  if (!open(j)) return { ...j };
  if (j.engine === "xai") throw new VideoError(409, "xAI can't stop a clip once it has it; it'll land in the Library when it's done");
  if (j.engine === "higgsfield") {
    if (!j.remoteId) throw new VideoError(409, "Higgsfield hasn't confirmed it has this one yet, so it can't be canceled; it'll be followed until it does");
    if (!(await higgs.cancel(j.remoteId))) throw new VideoError(409, "Higgsfield has started on it, so it can't be canceled any more (it'll be charged)");
    refund(j);
  } else if (!j.remoteId) {
    throw new VideoError(409, "it's still being sent to ComfyUI — cancel it in a moment");
  } else {
    // ComfyUI's word or nothing: a cancel it didn't confirm leaves the job followed, so a clip it still makes is collected
    const down = (e: any) => { throw new VideoError(503, `ComfyUI isn't answering, so it wasn't canceled (${String(e?.message ?? e).slice(0, 60)})`); };
    const queue = async () => { const r = await fetch(`${comfyUrl()}/queue`, { signal: AbortSignal.timeout(8000) }).catch(down); if (!r.ok) throw new VideoError(502, `ComfyUI didn't say what's queued (HTTP ${r.status}); not canceled`);
      const q: any = await r.json().catch(() => null);
      if (!q || !Array.isArray(q.queue_running) || !Array.isArray(q.queue_pending)) throw new VideoError(502, "ComfyUI's queue didn't come back readable; not canceled");
      return q; };
    const has = (q: any, k: string) => (q?.[k] ?? []).some((r: any) => r?.[1] === j.remoteId);
    let q = await queue();
    if (has(q, "queue_pending")) {
      const r = await fetch(`${comfyUrl()}/queue`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ delete: [j.remoteId] }), signal: AbortSignal.timeout(8000) }).catch(down);
      if (!r.ok) throw new VideoError(502, `ComfyUI wouldn't take it off the queue (HTTP ${r.status})`);
    } else if (has(q, "queue_running")) {
      // targeted: ComfyUI stops it only if it's this job that's running, never whichever clip happens to be on now
      const r = await fetch(`${comfyUrl()}/interrupt`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt_id: j.remoteId }), signal: AbortSignal.timeout(8000) }).catch(down);
      if (!r.ok) throw new VideoError(502, `ComfyUI wouldn't stop it (HTTP ${r.status})`);
      await new Promise((ok) => setTimeout(ok, 1500));
    }
    q = await queue();
    if (has(q, "queue_pending") || has(q, "queue_running")) throw new VideoError(409, "ComfyUI is still on it; it wasn't canceled");
    // off the queue: taken off, stopped, or it finished just before (the next pass would collect it). Only ComfyUI's
    // history tells which, so a clip it already made is never thrown away by a late Cancel
    const hr = await fetch(`${comfyUrl()}/history/${encodeURIComponent(j.remoteId)}`, { signal: AbortSignal.timeout(8000) }).catch(down);
    const h: any = hr.ok ? await hr.json().catch(() => undefined) : undefined;
    if (!h || typeof h !== "object") throw new VideoError(502, "ComfyUI didn't say whether it had already finished it; not canceled");
    const row = h[j.remoteId];
    if (row && row.status?.status_str !== "error" && clipIn(row)) throw new VideoError(409, "ComfyUI had already finished it, so it's going into the Library");
  }
  if (!open(j)) return { ...j }; // a pass ended it (collected, failed) while this was asking: that stands
  j.status = "canceled"; j.endedAt = new Date().toISOString(); save();
  return { ...j };
}

// ── Helios (ComfyUI) ──
const GRAPHS = join(ROOT, "server", "video-graphs");
const graph = (name: string) => JSON.parse(readFileSync(join(GRAPHS, name), "utf8"));
const LTX_ASPECT: Record<string, string> = { "16:9": "16:9 (Widescreen)", "9:16": "9:16 (Portrait Widescreen)", "1:1": "1:1 (Square)" };
const WAN_SIZE: Record<string, [number, number]> = { "16:9": [1280, 704], "9:16": [704, 1280] };
async function comfyUpload(path: string) {
  const a = library.resolveAsset(path);
  const fd = new FormData();
  fd.append("image", new Blob([new Uint8Array(readFileSync(a.abs))]), `bwos-${randomUUID().slice(0, 8)}-${basename(path)}`);
  fd.append("overwrite", "false");
  const r = await fetch(`${comfyUrl()}/upload/image`, { method: "POST", body: fd, signal: AbortSignal.timeout(60_000) });
  const d: any = await r.json().catch(() => null);
  if (!r.ok || !d?.name) throw new VideoError(502, `ComfyUI wouldn't take the start image (HTTP ${r.status})`);
  return d.subfolder ? `${d.subfolder}/${d.name}` : d.name;
}
export async function comfyGraph(j: VideoJob) {
  const prefix = `bwos/${j.id}`;
  if (j.model === "ltx-2.5") {
    const g = graph("ltx-2.5-t2v.json");
    g["405:376"].inputs.value = j.prompt;
    g["405:362"].inputs.value = j.seconds;
    g["409"].inputs.aspect_ratio = LTX_ASPECT[j.aspect];
    g["405:338"].inputs.noise_seed = j.seed;
    g["405:339"].inputs.noise_seed = (Number(j.seed) + 1) % MAX_SEED;
    g["405:383"].inputs.value = false; // the prompt goes in as written
    g["75"].inputs.filename_prefix = prefix;
    return g;
  }
  const g = graph("wan-2.2-5b-t2v.json");
  const [w, h] = WAN_SIZE[j.aspect];
  g["6"].inputs.text = j.prompt;
  Object.assign(g["55"].inputs, { width: w, height: h, length: j.seconds * 24 + 1 });
  g["3"].inputs.seed = j.seed;
  g["58"].inputs.filename_prefix = prefix;
  if (j.image) {
    g["56"] = { class_type: "LoadImage", inputs: { image: await comfyUpload(j.image) } };
    g["55"].inputs.start_image = ["56", 0];
  }
  return g;
}
async function comfySubmit(j: VideoJob) {
  const r = await fetch(`${comfyUrl()}/prompt`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: await comfyGraph(j), client_id: `bwos-${j.id}` }), signal: AbortSignal.timeout(30_000),
  }).catch((e) => { throw new VideoError(503, `ComfyUI isn't answering (${String(e?.message ?? e).slice(0, 60)})`); });
  const d: any = await r.json().catch(() => null);
  if (!r.ok || !d?.prompt_id) {
    // the node that failed says the most ("Value not in list: ckpt_name …"); else ComfyUI's own line ("node X does not exist")
    const node = Object.values(d?.node_errors ?? {}).flatMap((n: any) => n?.errors ?? []).map((e: any) => [e?.message, e?.details].filter(Boolean).join(": ")).find(Boolean);
    const why = node || d?.error?.message || null;
    throw new VideoError(502, `ComfyUI refused the job${why ? `: ${String(why).slice(0, 160)}` : ` (HTTP ${r.status})`}`);
  }
  return String(d.prompt_id);
}
// a job ComfyUI has in neither its queue nor its history this long after it was sent is gone (ComfyUI restarted)
const GONE_MS = (process.env.NODE_ENV === "test" && Number(process.env.BWOS_VIDEO_GONE_SECONDS) > 0 ? Number(process.env.BWOS_VIDEO_GONE_SECONDS) * 1000 : 2 * 60_000);
/** The video file a ComfyUI history entry saved (SaveVideo lists it under `images`), if any. */
const clipIn = (row: any): any => Object.values(row?.outputs ?? {}).flatMap((o: any) => [...(o?.videos ?? []), ...(o?.images ?? []), ...(o?.gifs ?? [])]).find((f: any) => /\.(mp4|webm|mov)$/i.test(f?.filename ?? ""));
async function comfyPoll(open: VideoJob[]) {
  // the ids known before the queue is read: a job whose id arrived later (its send was still under way) isn't in this
  // reading by rights, and is judged on the next one, never as "gone"
  const known = new Map(open.map((j) => [j.id, j.remoteId]));
  const qr = await fetch(`${comfyUrl()}/queue`, { signal: AbortSignal.timeout(8000) });
  const q: any = qr.ok ? await qr.json().catch(() => null) : null;
  // a queue answer that isn't one says nothing about the jobs (not even that they're gone): this pass is over
  if (!q || !Array.isArray(q.queue_running) || !Array.isArray(q.queue_pending)) throw new VideoError(502, `ComfyUI's queue didn't come back readable (HTTP ${qr.status})`);
  const seenAt = Date.now(); // when ComfyUI said this, not when the loop below reaches a job (a download can take minutes)
  const running = new Set(q.queue_running.map((r: any) => r?.[1]));
  const pending: string[] = [...q.queue_pending].sort((a: any, b: any) => a?.[0] - b?.[0]).map((r: any) => r?.[1]);
  for (const j of open) {
    if (!j.remoteId || known.get(j.id) !== j.remoteId || !(j.status === "queued" || j.status === "running")) continue; // sent since, or ended (canceled) since the list was taken
    if (running.has(j.remoteId)) { stillOn(j, seenAt); if (j.status === "queued") { j.status = "running"; j.startedAt = new Date().toISOString(); j.queuePosition = null; save(); } continue; }
    const at = pending.indexOf(j.remoteId);
    if (at >= 0) { stillOn(j, seenAt); if (j.queuePosition !== at + 1) { j.queuePosition = at + 1; save(); } continue; }
    // a read that didn't work says nothing about the job: try again next pass. Only ComfyUI answering without it counts.
    const hr = await fetch(`${comfyUrl()}/history/${encodeURIComponent(j.remoteId)}`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    const h: any = hr?.ok ? await hr.json().catch(() => undefined) : undefined;
    if (h === undefined || h === null || typeof h !== "object") continue;
    if (!(j.status === "queued" || j.status === "running")) continue;
    const row = h[j.remoteId];
    if (!row) { if (seenAt - +new Date(j.createdAt) > GONE_MS) finish(j, "ComfyUI doesn't know this job any more (it may have restarted)"); continue; }
    const st = row.status ?? {};
    if (st.status_str === "error") {
      const m = (st.messages ?? []).find((x: any) => x?.[0] === "execution_error")?.[1];
      finish(j, `ComfyUI stopped${m?.node_type ? ` at ${m.node_type}` : ""}: ${String(m?.exception_message ?? "it hit an error").split("\n")[0].slice(0, 200)}`);
      continue;
    }
    const file = clipIn(row);
    if (!file) { if (st.completed) finish(j, "ComfyUI finished but saved no video"); continue; }
    await saving(j, async () => {
      const u = `${comfyUrl()}/view?${new URLSearchParams({ filename: file.filename, subfolder: file.subfolder ?? "", type: file.type ?? "output" })}`;
      // no redirects: this is ComfyUI's own file route, and a redirect could lead anywhere
      const r = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(300_000) });
      if (!r.ok) throw new VideoError(502, `ComfyUI wouldn't hand over the clip (HTTP ${r.status})`);
      return Buffer.from(await r.arrayBuffer());
    });
  }
}

// ── Into the Library ──
// A finished clip that doesn't save (the NAS away for a moment, a download cut off) goes back to "running", so the next
// pass fetches it again; after SAVE_TRIES it fails with the reason. Higgsfield keeps a result 7 days, ComfyUI on disk.
const SAVE_TRIES = 10;
async function saving(j: VideoJob, fetchClip: () => Promise<Buffer>) {
  j.status = "saving"; save();
  try { store(j, await fetchClip(), "mp4"); j.error = null; finish(j, null); }
  catch (e: any) {
    j.saveTries = (j.saveTries ?? 0) + 1; j.saveTriedAt = new Date().toISOString();
    const why = String(e?.message ?? e).slice(0, 200);
    if (j.saveTries >= SAVE_TRIES) { finish(j, `it finished, but the clip couldn't be saved after ${SAVE_TRIES} tries: ${why}`); return; }
    j.status = "running"; j.error = `saving didn't work yet (try ${j.saveTries} of ${SAVE_TRIES}): ${why}`; save();
  }
}
export function store(j: VideoJob, buf: Buffer, ext: string) {
  if (buf.length < 4096) throw new VideoError(502, "the clip came back empty");
  const name = standardName(slug(j.title), "video", ext, fileDay(Date.now(), config.jot.timezone));
  const m = models().find((x) => x.id === j.model);
  j.output = library.addGeneratedBuffer(buf, j.saveTo, name, {
    // the whole prompt (plan() already holds it to LIMITS.maxPrompt): exactly what made it
    prompt: j.prompt, preset: `video:${j.model}`, aspect: j.aspect, agent: "studio", jobId: `video-${j.id}`,
    createdAt: new Date().toISOString(), model: m?.name ?? j.model, // (no top-level engine: that marks a Motion job)
    video: { model: m?.name ?? j.model, engine: j.engine, seconds: j.seconds, aspect: j.aspect, resolution: j.resolution, audio: j.audio, seed: j.seed, usd: j.usd, credits: j.credits, image: j.image },
  });
  save();
}

function finish(j: VideoJob, error: string | null) {
  j.status = error ? "failed" : "done";
  j.error = error;
  j.endedAt = new Date().toISOString();
  j.queuePosition = null;
  save();
  // a summary only: the prompt can be a client's words, and this reaches banners and phones
  if (Date.now() - +new Date(j.createdAt) >= SLOW_MS) notify({
    category: "studio", title: error ? "Video failed" : "Video ready",
    body: error ? "A clip didn't finish — the reason is in Studio → Video" : `${j.seconds} s · ${j.usd ? `$${j.usd.toFixed(2)}` : j.engine === "xai" ? "on your xAI sign-in" : `free on ${GPU}`} · in Studio → Video`,
    url: "/?studio=video", key: `studio:video:${j.id}`,
  });
}

let polling = false;
/** The engine said it's still on this job, at `at`. Kept exactly in memory; written to disk at most once a minute
 *  (counted from the last write, so what a restart reads is never more than a minute old). */
const wroteWorking = new Map<string, number>();
const WORKING_WRITE_MS = process.env.NODE_ENV === "test" && Number(process.env.BWOS_VIDEO_WRITE_SECONDS) > 0 ? Number(process.env.BWOS_VIDEO_WRITE_SECONDS) * 1000 : 60_000;
function stillOn(j: VideoJob, at: number) {
  j.workingAt = new Date(at).toISOString();
  if (at - (wroteWorking.get(j.id) ?? 0) > WORKING_WRITE_MS) { wroteWorking.set(j.id, at); save(); }
}
const age = (j: VideoJob, at: number) => at - +new Date(j.createdAt);
// a Helios job nobody has said anything about for this long (ComfyUI away, its history unreadable) is given up
const LOCAL_QUIET_MS = (process.env.NODE_ENV === "test" && Number(process.env.BWOS_VIDEO_QUIET_SECONDS) > 0 ? Number(process.env.BWOS_VIDEO_QUIET_SECONDS) * 1000 : 2 * 3600_000);
// paid runs: how long a submit Higgsfield never answered is sent again, and how long one it's working on is followed
const PAID_UNSURE_MS = (process.env.NODE_ENV === "test" && Number(process.env.BWOS_VIDEO_UNSURE_SECONDS) > 0 ? Number(process.env.BWOS_VIDEO_UNSURE_SECONDS) * 1000 : 30 * 60_000);
const PAID_DAY_MS = 24 * 3600_000;
/** One pass over the clips on the way: ComfyUI's queue and history for Helios jobs, Higgsfield's status for paid ones;
 *  a finished clip is fetched into the Library. A failed, NSFW or canceled paid run is taken off the month's spend. */
export async function poll() {
  if (polling) return;
  const waiting = jobs.filter((j) => j.status === "queued" || j.status === "running");
  if (!waiting.length) return;
  polling = true;
  const notes: string[] = [];
  try {
    const local = waiting.filter((j) => j.engine === "local");
    if (local.length && helios()) { try { await comfyPoll(local); } catch (e: any) { notes.push(`ComfyUI: ${String(e?.message ?? e).slice(0, 60)}`); } }
    // xAI: ask about each one it has; a finished clip is fetched from xAI's own address into the Library
    const onXai = (x: VideoJob) => (x.status === "queued" || x.status === "running") && x.engine === "xai" && !!x.remoteId;
    for (const j of waiting.filter(onXai)) {
      if (!onXai(j) || !xai()) continue;
      try {
        const asked = Date.now();
        const s = await xaiRun("check", { requestId: j.remoteId });
        if (!onXai(j)) continue;
        if (s.state === "pending") { stillOn(j, asked); continue; }
        if (s.state !== "done") { finish(j, String(s.error ?? `xAI ended it (${s.state})`).slice(0, 300)); continue; }
        if (s.moderated) { finish(j, "xAI held it back under its content rules"); continue; }
        if (!s.videoUrl) { finish(j, "xAI finished but sent no video link"); continue; }
        await saving(j, () => xaiDownload(String(s.videoUrl)));
      } catch (e: any) { notes.push(`xAI: ${String(e?.message ?? e).slice(0, 80)}`); }
    }
    // a paid submit Higgsfield never answered: the same request again (same idempotency key: charged once)
    // the list was taken before the awaits above, and a job can have ended since (its own submit refused): ask again,
    // for each one, right before acting on it
    const resend = (x: VideoJob) => (x.status === "queued" || x.status === "running") && x.engine === "higgsfield" && !x.remoteId && !!x.sendTries && !!x.request && !submitting.has(x.id);
    for (const j of waiting.filter(resend)) {
      if (!resend(j)) continue;
      // past the window it's never sent again (a send now could start a paid clip hours after it was asked for, say
      // after a restart): it stays counted, for the owner to check by hand
      if (Date.now() - +new Date(j.createdAt) > PAID_UNSURE_MS) { finish(j, `Higgsfield never confirmed whether it took this one; its $${j.usd.toFixed(2)} stays counted — check console.higgsfield.ai`); continue; }
      submitting.add(j.id);
      try { j.remoteId = await higgs.submit(j.id, j.request!); j.error = null; save(); }
      catch (e: any) {
        // a refusal now doesn't undo the first send, which may have been taken: it stays counted until Higgsfield says
        j.sendTries = (j.sendTries ?? 0) + 1;
        j.error = `Higgsfield hasn't confirmed this one yet (${String(e?.message ?? e).slice(0, 120)}); still counted, trying again`; save();
        if (Date.now() - +new Date(j.createdAt) > PAID_UNSURE_MS) finish(j, `Higgsfield never confirmed whether it took this one; its $${j.usd.toFixed(2)} stays counted — check console.higgsfield.ai`);
      } finally { submitting.delete(j.id); }
    }
    const following = (x: VideoJob) => (x.status === "queued" || x.status === "running") && x.engine === "higgsfield" && !!x.remoteId;
    for (const j of waiting.filter(following)) {
      if (!following(j)) continue;
      try {
        const asked = Date.now();
        const s = await higgs.status(j.remoteId!);
        if (!following(j)) continue; // canceled or ended while asking
        if (s.state === "queued" || s.state === "in_progress") {
          stillOn(j, asked);
          if (s.state === "in_progress" && j.status === "queued") { j.status = "running"; j.startedAt = new Date().toISOString(); save(); }
          continue;
        }
        // only these three come off the month: Higgsfield's own word that it wasn't charged; anything else unknown is followed
        if (s.state === "failed" || s.state === "nsfw" || s.state === "canceled") { refund(j); finish(j, s.state === "nsfw" ? "Higgsfield turned it down as unsafe (not charged)" : s.state === "canceled" ? "canceled (not charged)" : `Higgsfield couldn't make it (not charged)${s.error ? `: ${s.error.slice(0, 160)}` : ""}`); continue; }
        if (s.state !== "completed") { notes.push(`Higgsfield: a status "${s.state.slice(0, 20)}" it hasn't explained`); continue; }
        if (!s.videoUrl) { finish(j, "Higgsfield finished but sent no video link"); continue; }
        await saving(j, () => higgs.download(s.videoUrl!));
      } catch (e: any) { notes.push(`Higgsfield: ${String(e?.message ?? e).slice(0, 60)}`); }
    }
    // the deadline: a Helios job is over; a paid one is only refunded on Higgsfield's own word (failed, NSFW, canceled),
    // so one it's still working on is followed for a day, and then stays counted.
    // Past it only on the engine's own word, dated when it said it (workingAt): a job reported working just before the
    // deadline, then finished while this pass was busy saving another clip, is collected on the next pass, not failed.
    // One nobody has said anything about for long enough is given up too.
    // (a clip that's made and only waiting to be saved, saveTries > 0, is past every deadline: SAVE_TRIES ends it)
    const rendering = (x: VideoJob) => (x.status === "queued" || x.status === "running") && !x.saveTries;
    const now = Date.now(), said = (x: VideoJob) => (x.workingAt ? +new Date(x.workingAt) : null);
    for (const j of jobs.filter((x) => rendering(x) && (x.engine === "local" || x.engine === "xai"))) {
      const at = said(j);
      if (at !== null && age(j, at) > JOB_MS) finish(j, `still not done after ${Math.round(JOB_MS / 60_000)} minutes`);
      else if (now - (at ?? +new Date(j.createdAt)) > LOCAL_QUIET_MS) finish(j, j.engine === "xai" ? "xAI hasn't said anything about it for 2 hours (signed out, or xAI is down)" : `ComfyUI hasn't said anything about it for 2 hours (${GPU} may be off)`);
    }
    // a made clip whose save is waiting on an engine that stopped answering (so SAVE_TRIES stops counting): the same
    // quiet time from the last try, then it's given up with where the clip still is
    for (const j of jobs.filter((x) => (x.status === "queued" || x.status === "running") && x.saveTries)) {
      const local = j.engine === "local";
      if (now - +new Date(j.saveTriedAt ?? j.createdAt) > (local ? LOCAL_QUIET_MS : PAID_DAY_MS)) finish(j, local
        ? `it finished on ${GPU}, but ComfyUI stopped answering before it could be saved (it's in ComfyUI's output folder)`
        : `Higgsfield made it, but it couldn't be fetched for a day; its $${j.usd.toFixed(2)} stays counted — it's at console.higgsfield.ai for 7 days`);
    }
    for (const j of jobs.filter((x) => rendering(x) && x.engine === "higgsfield" && x.remoteId)) {
      const at = said(j);
      if (at !== null && age(j, at) > PAID_DAY_MS) finish(j, `Higgsfield still hadn't finished after a day; its $${j.usd.toFixed(2)} stays counted — check console.higgsfield.ai`);
      else if (now - (at ?? +new Date(j.createdAt)) > PAID_DAY_MS) finish(j, `Higgsfield hasn't answered about it for a day; its $${j.usd.toFixed(2)} stays counted — check console.higgsfield.ai`);
    }
    return notes.length ? { note: notes.join("; "), warn: true } : `${waiting.length} on the way`;
  } finally { polling = false; }
}

// ── xAI (server/xai-video.py in Hermes' Python; the OAuth sign-in only) ──
// A bare environment, like Family's helper: no key and no base-URL override can reach it. In tests the FAKE_XAI_*
// settings go along so the stand-in can be steered. Settings → Sign-ins uses it too (its xAI (Grok) card), and what a
// run says about the sign-in goes to signin-watch.ts: xAI answering a clip's submit or check = signed in, the helper
// saying signed out = signed out (a status check alone never asks xAI, so it only counts when it says signed out).
export function xaiRun(cmd: "status" | "submit" | "check", input?: object): Promise<any> {
  const X = xai();
  if (!X) return Promise.reject(new VideoError(404, "xAI video isn't set up here (studio.video.xai)"));
  return new Promise((resolve, reject) => {
    const env = childEnv({ bare: true, extra: { HOME: homedir() } }); // (in tests the FAKE_* settings go along: child-env.ts)
    const child = spawn(X.python, ["-I", "-B", X.helper, X.hermes, cmd], { env, stdio: ["pipe", "pipe", "pipe"], timeout: 120_000 });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    child.on("error", (e: any) => reject(new VideoError(503, e.code === "ENOENT" ? `Can't find Hermes' Python at ${X.python}` : `Couldn't start Hermes' Python: ${e.message}`)));
    child.on("close", (code) => {
      let d: any;
      try { d = JSON.parse(out.trim().split("\n").pop() ?? ""); } catch { return reject(new VideoError(502, `the xAI helper didn't answer (${(err.trim().split("\n").pop() || `exit ${code}`).slice(0, 160)})`)); }
      if (!d?.ok) {
        if (d?.signedIn === false) observe("xai-oauth", false, String(d?.error ?? "signed out"));
        return reject(new VideoError(d?.signedIn === false ? 409 : 502, String(d?.error ?? "xAI refused").slice(0, 300), d?.signedIn === false ? { signedIn: false } : undefined));
      }
      if (cmd !== "status") observe("xai-oauth", true);
      resolve(d);
    });
    child.stdin.end(input ? JSON.stringify(input) : "");
  });
}
let xaiHealth: { at: number; value: { ok: boolean; signedIn: boolean; error?: string } } | null = null;
async function xaiStatus() {
  if (xaiHealth && Date.now() - xaiHealth.at < 60_000) return xaiHealth.value;
  let value: { ok: boolean; signedIn: boolean; error?: string };
  try { await xaiRun("status"); value = { ok: true, signedIn: true }; }
  catch (e: any) { value = { ok: false, signedIn: e?.extra?.signedIn !== false, error: String(e?.message ?? e).slice(0, 240) }; }
  xaiHealth = { at: Date.now(), value };
  return value;
}
// the clip itself: only from xAI's own address (its link is temporary, so it's fetched as soon as it's done)
async function xaiDownload(url: string) {
  let u: URL;
  try { u = new URL(url); } catch { throw new VideoError(502, "xAI's video link isn't a link"); }
  const testHost = process.env.NODE_ENV === "test" ? process.env.BWOS_XAI_TEST_HOST : undefined; // the tests' stand-in for xAI
  if (!(u.host === testHost || (u.protocol === "https:" && (u.hostname === "x.ai" || u.hostname.endsWith(".x.ai"))))) throw new VideoError(502, `xAI's video link points somewhere else (${u.hostname}); not fetched`);
  const r = await fetch(u, { signal: AbortSignal.timeout(300_000) });
  if (!r.ok) throw new VideoError(502, `xAI wouldn't hand over the clip (HTTP ${r.status})`);
  const len = Number(r.headers.get("content-length") ?? 0);
  if (len > 1024 ** 3) throw new VideoError(502, "xAI's clip is over 1 GB; not fetched");
  return Buffer.from(await r.arrayBuffer());
}

every("video", "Studio video", 5000, poll, { what: `Collects finished clips from ComfyUI on ${GPU}, xAI and Higgsfield into the Library`, on: () => features.on("video") && jobs.some((j) => j.status === "queued" || j.status === "running") });
