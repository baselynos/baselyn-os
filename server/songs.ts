// Studio → Songs: original songs made on Helios' GPU with ACE-Step 1.5 (deploy/helios-acestep, MIT licensed). A
// description is first turned into a style line and lyrics by a helper on the owner's own plans (Codex by default, or
// Claude; ACE-Step's own small LM writes off-topic lyrics in random languages), sized to the length. The helper gets
// the description and nothing else: Codex isolated (no shell, apps, web, own config). Claude (no tools, but its own
// settings, CLAUDE.md and memory) is offered to the owner only; an agent's description always goes to isolated Codex,
// and crew agents aren't offered at all (they bring their own tools and memory);
// a style and lyrics written by hand go straight on. ACE-Step queues the song (POST /release_task → task_id), the OS
// asks how it's going (POST /query_result) and, when it's done, fetches each take (GET /v1/audio?path=…, same host
// only, no redirects) into the Library with what made it. Nothing is ever written over: a taken name gets " (2)".
// Jobs live in data/songs/jobs.json; only the app writes it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { config, DATA } from "./config.ts";
// the machine the songs are made on, by the name the config gives it ("Helios" on the owner's OS)
const GPU = config.studio.gpuName, Gpu = GPU.charAt(0).toUpperCase() + GPU.slice(1);
import { fileDay, standardName } from "../src/lib/names.ts"; // YYYY-MM-DD_<what>__<who>.<ext>, the NAS's filing rule
import * as library from "./library.ts";
import { notify, SLOW_MS } from "./notify.ts";
import { every } from "./timers.ts";
import * as features from "./features.ts";
import { ask, helperFor, thinkers } from "./ai.ts";
import { codexAnswer } from "./codex.ts";
import { modelsFor, pickModel } from "./models.ts";
import { secret } from "./child-env.ts";

export class SongError extends Error { code: number; constructor(code: number, m: string) { super(m); this.code = code; } }
const bad = (m: string) => new SongError(400, m);

export const LIMITS = { minSeconds: 10, maxSeconds: 600, maxTakes: 4, maxLyrics: 6000, maxText: 1200, maxWaiting: 6, jobMinutes: 20 };
// tests shorten the deadline; nothing else may
const JOB_MS = (process.env.NODE_ENV === "test" && Number(process.env.BWOS_SONGS_JOB_SECONDS) > 0 ? Number(process.env.BWOS_SONGS_JOB_SECONDS) : LIMITS.jobMinutes * 60) * 1000;
const MAX_SEED = 2 ** 32 - 1; // ACE-Step's seeds are unsigned 32-bit
export const FORMATS = { mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac" } as const;
type Format = keyof typeof FORMATS;
export const LANGS = ["en", "es", "fr", "de", "it", "pt", "ja", "ko", "zh", "ru", "hi", "ar", "tr", "vi", "id", "nl", "pl", "sv"];
const KEY_RE = /^[A-G](#|b)?( ?(major|minor|maj|min|m))?$/i;
const SIGS = ["2", "3", "4", "6"];

const url = () => (process.env.BWOS_SONGS_URL ?? config.studio.songsUrl ?? "").replace(/\/+$/, "");
const key = () => secret("ACESTEP_API_KEY") ?? "";
const headers = (json = true): Record<string, string> => ({ ...(json ? { "content-type": "application/json" } : {}), ...(key() ? { authorization: `Bearer ${key()}` } : {}) });

export type Take = { path: string; take: number; seconds?: number; bpm?: number; key?: string; timeSignature?: string; seed?: string; caption?: string; lyrics?: string };
export type SongJob = {
  id: string; by: string; title: string;
  mode: "describe" | "custom";
  description: string; style: string; lyrics: string; instrumental: boolean;
  seconds: number; bpm: number | null; key: string; timeSignature: string; language: string;
  takes: number; format: Format; seed: number | null; think: boolean; saveTo: string;
  status: "writing" | "queued" | "running" | "saving" | "done" | "failed";
  writer: { via: string; model: string } | null; // who wrote the style and lyrics from the description
  taskId: string | null; queuePosition: number | null;
  createdAt: string; startedAt: string | null; endedAt: string | null; error: string | null;
  outputs: Take[]; model: string | null; lm: string | null;
};

// ── Jobs on disk ──
const DIR = join(DATA, "songs"), FILE = join(DIR, "jobs.json");
let jobs: SongJob[] = (() => {
  try { const j = JSON.parse(readFileSync(FILE, "utf8")); return Array.isArray(j) ? j : []; } catch { return []; }
})();
// a restart in the middle of saving: ask Helios again, and only fetch the takes that aren't in the Library yet
for (const j of jobs) if (j.status === "saving") j.status = "running";
function save() {
  if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true });
  const tmp = `${FILE}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(jobs.slice(0, 200), null, 1), { mode: 0o600 });
  renameSync(tmp, FILE);
}
const open = (j: SongJob) => j.status === "writing" || j.status === "queued" || j.status === "running" || j.status === "saving";
export const list = () => jobs.map((j) => ({ ...j }));
export function get(id: string) {
  const j = jobs.find((x) => x.id === id);
  if (!j) throw new SongError(404, "no such song job");
  return { ...j };
}

// ── Helios status (cached briefly) ──
let health: { at: number; value: any } | null = null;
export async function status() {
  const base = url();
  const common = { limits: LIMITS, langs: LANGS, formats: Object.keys(FORMATS), writers: writers() };
  if (!base) return { configured: false, ok: false, error: "no song service configured (studio.songsUrl)", models: [], queue: null, ...common };
  if (health && Date.now() - health.at < 15_000) return { ...health.value, ...common };
  const got = async (path: string) => {
    const r = await fetch(`${base}${path}`, { headers: headers(false), signal: AbortSignal.timeout(4000) });
    const d: any = await r.json().catch(() => null);
    if (!r.ok) throw new Error(d?.detail ?? d?.error ?? `HTTP ${r.status}`);
    return d?.data ?? d;
  };
  let value: any;
  try {
    const [h, m, s] = await Promise.all([got("/health"), got("/v1/models").catch(() => null), got("/v1/stats").catch(() => null)]);
    value = {
      configured: true, ok: h?.status === "ok" || h?.ok === true, error: null,
      models: (m?.models ?? []).map((x: any) => String(x?.name ?? "")).filter(Boolean), defaultModel: m?.default_model ?? null,
      queue: s ? { queued: Number(s.jobs?.queued ?? s.queue_size ?? 0), running: Number(s.jobs?.running ?? 0), avgSeconds: Number(s.avg_job_seconds ?? 0) || null } : null,
    };
  } catch (e: any) {
    value = { configured: true, ok: false, error: `${Gpu} isn't answering (${String(e?.message ?? e).slice(0, 80)})`, models: [], queue: null };
  }
  health = { at: Date.now(), value };
  return { ...value, ...common };
}

// ── Making one ──
const text = (v: unknown, max: number, what: string) => {
  const s = typeof v === "string" ? v.replace(/\r\n/g, "\n").trim() : "";
  if (s.length > max) throw bad(`${what} is ${s.length.toLocaleString()} characters; the limit is ${max.toLocaleString()}`);
  return s;
};
const slug = (s: string) => s.toLowerCase().replace(/\[[^\]]*\]/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "song";
const titleFrom = (s: string) => s.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim().split(/[.,;:\n]/)[0].slice(0, 60).trim();

/** Check what was asked for and turn it into a job (not sent yet). */
export function plan(input: any, by: string): SongJob {
  const description = text(input?.description, LIMITS.maxText, "the description");
  const style = text(input?.style, LIMITS.maxText, "the style");
  const instrumental = input?.instrumental === true;
  const lyrics = instrumental ? "" : text(input?.lyrics, LIMITS.maxLyrics, "the lyrics");
  const mode: SongJob["mode"] = input?.mode === "custom" || (!description && (style || lyrics)) ? "custom" : "describe";
  if (mode === "describe" && !description) throw bad("describe the song (genre, mood, what it's about)");
  if (mode === "custom" && !style) throw bad("give the style: genre, instruments, mood, voice (e.g. \"warm indie folk, acoustic guitar, female vocals\")");
  if (mode === "custom" && !instrumental && !lyrics) throw bad("write the lyrics, or tick Instrumental");
  const seconds = Math.round(Number(input?.seconds ?? input?.duration ?? 60));
  if (!(seconds >= LIMITS.minSeconds && seconds <= LIMITS.maxSeconds)) throw bad(`length goes from ${LIMITS.minSeconds} s to ${LIMITS.maxSeconds / 60} minutes`);
  const bpmIn = input?.bpm === null || input?.bpm === undefined || input?.bpm === "" ? null : Math.round(Number(input.bpm));
  if (bpmIn !== null && !(bpmIn >= 30 && bpmIn <= 300)) throw bad("tempo goes from 30 to 300 BPM (or leave it empty)");
  const keyIn = typeof input?.key === "string" ? input.key.trim() : "";
  if (keyIn && !KEY_RE.test(keyIn)) throw bad("key looks like \"C major\", \"F# minor\" or \"Am\" (or leave it empty)");
  const sig = typeof input?.timeSignature === "string" ? input.timeSignature.trim().replace(/\/4$|\/8$/, "") : "";
  if (sig && !SIGS.includes(sig)) throw bad("time signature is 2/4, 3/4, 4/4 or 6/8 (or leave it empty)");
  const language = LANGS.includes(input?.language) ? input.language : "en";
  const takes = Math.round(Number(input?.takes ?? 1));
  if (!(takes >= 1 && takes <= LIMITS.maxTakes)) throw bad(`1 to ${LIMITS.maxTakes} takes`);
  const format: Format = input?.format in FORMATS ? input.format : "mp3";
  const seedIn = input?.seed === null || input?.seed === undefined || input?.seed === "" ? null : Math.round(Number(input.seed));
  if (seedIn !== null && !(seedIn >= 0 && seedIn <= MAX_SEED)) throw bad("seed is a whole number from 0 (or leave it empty for a random one)");
  const saveTo = typeof input?.saveTo === "string" && input.saveTo.trim() ? input.saveTo.trim() : "Inbox/Studio/Songs";
  const named = text(input?.title, 80, "the title");
  // an agent's text is never handed to a helper that carries the owner's context (Claude's settings and memory, a crew
  // agent's tools and memory): isolated Codex only, and only while it works here
  const via = mode !== "describe" ? "" : by === "owner" ? helperFor(input?.via, () => true, NO_WRITER)
    : helperFor(undefined, (id) => id === "codex", "this OS has no signed-in Codex to write lyrics from a description: write the style and lyrics yourself and send those");
  const model = typeof input?.model === "string" ? input.model.slice(0, 120) : "";
  return {
    id: randomUUID().slice(0, 8), by, title: named || titleFrom(mode === "describe" ? description : style) || "Song",
    mode, description: mode === "describe" ? description : "", style: mode === "custom" ? style : "", lyrics, instrumental,
    seconds, bpm: bpmIn, key: keyIn, timeSignature: sig, language, takes, format, seed: seedIn, think: input?.think !== false, saveTo,
    status: mode === "describe" ? "writing" : "queued", writer: mode === "describe" ? { via, model } : null,
    taskId: null, queuePosition: null, createdAt: new Date().toISOString(), startedAt: null, endedAt: null, error: null,
    outputs: [], model: null, lm: null,
  };
}

const mmss = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;

/** What ACE-Step is asked for: the style and lyrics (written by hand, or by the helper from a description), with the
 *  owner's length, tempo, key and time signature as fields. */
export function request(j: SongJob) {
  const r: Record<string, unknown> = {
    prompt: j.style, lyrics: j.instrumental ? "[Instrumental]" : j.lyrics,
    thinking: j.think, vocal_language: j.language, audio_format: j.format, audio_duration: j.seconds,
    batch_size: j.takes, inference_steps: 8, use_random_seed: j.seed === null, seed: j.seed ?? -1,
  };
  if (j.bpm !== null) r.bpm = j.bpm;
  if (j.key) r.key_scale = j.key;
  if (j.timeSignature) r.time_signature = j.timeSignature;
  return r;
}

// ── The lyric writer (a helper on the owner's plans) ──
const LANG_NAMES: Record<string, string> = { en: "English", es: "Spanish", fr: "French", de: "German", it: "Italian", pt: "Portuguese", ja: "Japanese", ko: "Korean", zh: "Chinese", ru: "Russian", hi: "Hindi", ar: "Arabic", tr: "Turkish", vi: "Vietnamese", id: "Indonesian", nl: "Dutch", pl: "Polish", sv: "Swedish" };
export const WRITER_SYSTEM = `You write original song lyrics and a style line for ACE-Step 1.5, a text-to-music model that sings exactly the lyrics it is given. Answer with one JSON object and nothing else: {"title": "...", "style": "...", "lyrics": "..."}.
- style: one line of comma-separated tags ACE-Step understands: genre and subgenre, 3 to 6 instruments, mood, tempo feel, the voice (e.g. "warm female vocals"), production notes. Under 300 characters. No artist, band or song names.
- lyrics: original words only; never quote, rework or imitate a real song or a named artist. Section tags on their own lines: [Intro], [Verse], [Pre-Chorus], [Chorus], [Bridge], [Outro]. Short lines (4 to 9 words) that are easy to sing, a chorus with a clear hook that repeats, and as many lines as the length asks for (more lines than fit get rushed or cut). Stay on what the song is about.
- title: 1 to 5 words.
- If it's instrumental, lyrics is exactly "[Instrumental]".
- No real people's private details, no slurs; keep it clean unless the request says otherwise.`;
const shape = (seconds: number) =>
  seconds <= 40 ? "one short verse and one chorus" : seconds <= 90 ? "a verse and a chorus, the chorus repeated"
  : seconds <= 200 ? "two verses, the chorus two or three times, maybe a short bridge" : "two or three verses, the chorus three times, a bridge and an outro";
export function writerPrompt(w: { description: string; seconds: number; bpm: number | null; key: string; timeSignature: string; language: string; instrumental: boolean }) {
  const lines = Math.max(4, Math.round(w.seconds / 3.6));
  return [
    `The song: ${w.description}`,
    `Length: ${mmss(w.seconds)} (${w.seconds} seconds): about ${lines} sung lines in all, ${shape(w.seconds)}.`,
    w.bpm !== null ? `Tempo: ${w.bpm} BPM.` : "", w.key ? `Key: ${w.key}.` : "",
    w.timeSignature ? `Time: ${w.timeSignature === "6" ? "6/8" : `${w.timeSignature}/4`}.` : "",
    w.instrumental ? "Instrumental: no vocals." : `Vocals in ${LANG_NAMES[w.language] ?? w.language}: every lyric line in ${LANG_NAMES[w.language] ?? w.language}.`,
  ].filter(Boolean).join("\n");
}
/** The helper's answer: one JSON object, maybe in a code fence. */
export function parseWritten(raw: string, instrumental: boolean) {
  const t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const at = t.indexOf("{"), end = t.lastIndexOf("}");
  let o: any = null;
  try { o = at >= 0 && end > at ? JSON.parse(t.slice(at, end + 1)) : null; } catch {}
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, max) : "");
  const style = str(o?.style, 400), lyrics = instrumental ? "[Instrumental]" : str(o?.lyrics, LIMITS.maxLyrics), title = str(o?.title, 60);
  if (!style || !lyrics || (!instrumental && lyrics.replace(/\[[^\]]*\]/g, "").trim().length < 20)) throw new SongError(502, "the helper didn't send back a style and lyrics");
  return { title, style, lyrics };
}
/** Who may write lyrics for the owner: every helper that works here (Codex and Claude when signed in, the crew agents). */
export const writers = () => thinkers().map((t) => ({ id: t.id, name: t.name }));
const NO_WRITER = "no helper is signed in to write the lyrics: sign in Codex or Claude (Settings → Sign-ins), give an agent a key, or switch to Write it and write them yourself";
async function writeLyrics(w: Parameters<typeof writerPrompt>[0], via: string, model: string) {
  const prompt = writerPrompt(w), timeoutMs = 240_000;
  const r = via === "codex"
    // isolated ignores Codex's own config, so its default model is named here (as Motion does)
    ? await codexAnswer(`${WRITER_SYSTEM}\n\n${prompt}`, { isolated: true, timeoutMs, model: pickModel("codex", model) || modelsFor("codex").default || "", effort: "medium" }).then((x) => ({ ...x, via: "codex" }))
    // Claude Code with no tools and no MCP servers, or one of the owner's crew agents (server/ai.ts): the owner's own requests only
    : await ask(via, WRITER_SYSTEM, prompt, { timeoutMs, model });
  return { ...parseWritten(r.text, w.instrumental), via: r.via, model: r.model };
}

/** Write it: a helper drafts a style line and lyrics from an idea, for the owner to edit. Nothing is saved. */
export async function draftLyrics(input: any) {
  const idea = text(input?.idea, LIMITS.maxText, "the idea");
  if (!idea) throw bad("say what the song is about (or give a style) first");
  const p = plan({ ...input, mode: "describe", description: idea }, "owner");
  const t = Date.now();
  const out = await writeLyrics(p, p.writer!.via, p.writer!.model);
  return { ...out, ms: Date.now() - t };
}

async function call(path: string, payload: unknown, ms = 15_000) {
  const r = await fetch(`${url()}${path}`, { method: "POST", headers: headers(), body: JSON.stringify(payload), signal: AbortSignal.timeout(ms) })
    .catch((e) => { throw new SongError(503, `${Gpu} isn't answering (${String(e?.message ?? e).slice(0, 80)})`); });
  const d: any = await r.json().catch(() => null);
  if (r.status === 429) throw new SongError(429, `${Gpu}'s song queue is full; try again in a minute`);
  if (!r.ok || (d?.code && d.code !== 200)) throw new SongError(r.status === 400 ? 400 : 502, `${Gpu}: ${d?.detail ?? d?.error ?? `HTTP ${r.status}`}`);
  return d?.data ?? d;
}

let sending = 0; // songs being handed to Helios right now: they count against the limit before Helios answers
async function send(j: SongJob) {
  const d = await call("/release_task", request(j));
  if (!d?.task_id) throw new SongError(502, `${Gpu} didn't say which task it queued`);
  j.taskId = String(d.task_id);
  j.queuePosition = Number.isFinite(Number(d.queue_position)) ? Number(d.queue_position) : null;
}
const writingNow = new Set<string>(); // songs whose helper is writing right now: one writer per song, ever
/** A described song: the helper writes it out, then it goes to Helios like one written by hand. */
async function writeThenSend(j: SongJob) {
  if (writingNow.has(j.id)) return;
  writingNow.add(j.id);
  try {
    const w = await writeLyrics(j, j.writer?.via ?? "codex", j.writer?.model ?? "");
    if (j.status !== "writing") return; // ended meanwhile (the deadline)
    j.style = w.style; j.lyrics = w.lyrics;
    if (w.title && j.title === titleFrom(j.description)) j.title = w.title;
    j.writer = { via: w.via, model: w.model };
    await send(j);
    j.status = "queued";
    save();
  } catch (e: any) {
    if (j.status === "writing") finish(j, j.style ? String(e?.message ?? e).slice(0, 300) : `couldn't write the lyrics (${j.writer?.via ?? "codex"}: ${String(e?.message ?? e).slice(0, 200)})`);
  } finally { writingNow.delete(j.id); }
}
/** Start a song: checked, written out if it was described, queued on Helios, followed by the poll loop. */
export async function make(input: any, by = "owner") {
  if (!url()) throw new SongError(503, "songs need a song service (studio.songsUrl)");
  const j = plan(input, by);
  if (jobs.filter(open).length + sending >= LIMITS.maxWaiting) throw new SongError(429, `${LIMITS.maxWaiting} songs are already on the way; let them finish first`);
  if (j.status === "writing") {
    jobs.unshift(j);
    save();
    void writeThenSend(j);
    return { ...j };
  }
  sending++;
  try { await send(j); } finally { sending--; }
  jobs.unshift(j);
  save();
  health = null;
  return { ...j };
}

/** ACE-Step's take list (result is a JSON string of an array). */
export function parseResult(raw: unknown): any[] {
  const v = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return []; } })() : raw;
  return Array.isArray(v) ? v : v && typeof v === "object" ? [v] : [];
}

/** A take's file is a same-host /v1/audio link; anything pointing elsewhere is refused. */
export function audioUrl(file: string) {
  const base = new URL(url());
  const u = new URL(file, `${base.origin}/`);
  if (u.origin !== base.origin || u.pathname !== "/v1/audio" || !u.searchParams.get("path")) throw new SongError(502, `${Gpu} sent back a file link that isn't its own`);
  return u.toString();
}

// ACE-Step marks a value it doesn't have as "N/A" (or "", "unknown", "none"): that's unset, never a value
const known = (v: unknown) => (v === null || v === undefined || /^(n\/?a|unknown|none|null|-)?$/i.test(String(v).trim()) ? undefined : String(v).trim());
const knownNum = (v: unknown) => { const n = Number(known(v)); return Number.isFinite(n) && n > 0 ? n : undefined; };

async function collect(j: SongJob, takes: any[]) {
  j.status = "saving";
  save();
  const ext = j.format;
  const day = fileDay(Date.now(), config.jot.timezone); // the owner's day
  let i = 0;
  for (const t of takes) {
    i++;
    if (!t?.file || Number(t.status ?? 1) === 2 || j.outputs.some((o) => o.take === i)) continue;
    // no redirects: the link was checked to be Helios' own, and a redirect could lead anywhere
    const r = await fetch(audioUrl(String(t.file)), { headers: headers(false), redirect: "manual", signal: AbortSignal.timeout(120_000) });
    if (r.status >= 300 && r.status < 400) throw new SongError(502, `${Gpu} sent take ${i} somewhere else (a redirect); it wasn't followed`);
    if (!r.ok) throw new SongError(502, `${Gpu} wouldn't hand over take ${i} (HTTP ${r.status})`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 1024) throw new SongError(502, `take ${i} came back empty`);
    const m = t.metas ?? {};
    const name = standardName(`${slug(j.title)}${takes.length > 1 ? `-take-${i}` : ""}`, "songs", ext, day);
    const take: Take = {
      path: "", take: i, seconds: knownNum(m.duration) ?? j.seconds, bpm: knownNum(m.bpm) ?? (j.bpm || undefined), key: known(m.keyscale) ?? (j.key || undefined),
      timeSignature: known(m.timesignature)?.replace(/\/(4|8)$/, "") ?? (j.timeSignature || undefined),
      seed: known(t.seed_value) ? known(String(t.seed_value).split(",")[i - 1]) ?? known(t.seed_value) : undefined,
      caption: typeof t.prompt === "string" ? t.prompt.slice(0, 2000) : undefined, lyrics: typeof t.lyrics === "string" ? t.lyrics.slice(0, LIMITS.maxLyrics) : undefined,
    };
    take.path = library.addGeneratedBuffer(buf, j.saveTo, name, {
      prompt: (j.mode === "describe" ? j.description : j.style).slice(0, 2000), preset: "song", aspect: "",
      agent: j.by === "owner" ? "studio" : j.by, jobId: `song-${j.id}`, createdAt: new Date().toISOString(),
      model: [t.dit_model, t.lm_model].filter(Boolean).join(" + ") || undefined,
      song: { title: j.title, style: take.caption ?? j.style, lyrics: take.lyrics ?? j.lyrics, instrumental: j.instrumental, seconds: take.seconds, bpm: take.bpm, key: take.key, timeSignature: take.timeSignature, language: j.language, seed: take.seed, take: i, of: takes.length },
    });
    j.outputs.push(take);
    j.model = t.dit_model ?? j.model;
    j.lm = t.lm_model ?? j.lm;
    save(); // a restart from here on skips this take
  }
  if (!j.outputs.length) throw new SongError(502, `${Gpu} finished but sent back no takes`);
}

function finish(j: SongJob, error: string | null) {
  j.status = error ? "failed" : "done";
  j.error = error;
  j.endedAt = new Date().toISOString();
  save();
  // a summary only: the title and description can be a client's words, and this reaches banners and phones
  if (Date.now() - +new Date(j.createdAt) >= SLOW_MS) notify({
    category: "studio", title: error ? "Song failed" : j.outputs.length > 1 ? `${j.outputs.length} takes ready` : "Song ready",
    body: error ? "A song didn't finish — the reason is in Studio → Songs" : `${mmss(j.seconds)} · ${j.outputs.length} take${j.outputs.length > 1 ? "s" : ""} · in Studio → Songs`,
    url: "/?studio=songs", key: `studio:songs:${j.id}`,
  });
}

let polling = false;
const overdue = (j: SongJob) => Date.now() - +new Date(j.createdAt) > JOB_MS;
const expire = (j: SongJob) => finish(j, `still not done after ${Math.round(JOB_MS / 60_000)} minutes`);
/** One pass over the songs on the way: ask Helios about all of them at once, collect what's done. Helios is always
 *  asked first, so a song that finished while the OS was down is still collected, however late; the deadline only
 *  ends one Helios says is still going, doesn't know, or that can't be asked about at all. */
export async function poll() {
  if (polling) return;
  // songs being written out: past the deadline is over; one whose writer isn't running (the server restarted, or Songs
  // was switched off and on again; this loop only runs while it's on) gets its writer again
  for (const j of jobs) if (j.status === "writing") { if (overdue(j)) expire(j); else if (!writingNow.has(j.id)) void writeThenSend(j); }
  const waiting = jobs.filter((j) => j.status === "queued" || j.status === "running");
  if (!waiting.length) return;
  polling = true;
  try {
    const asked = waiting.filter((j) => j.taskId);
    let rows: any[] | null = null, down = "";
    const askedAt = Date.now(); // a status is only as fresh as this; downloads below can take a while
    if (asked.length && url()) {
      try { rows = await call("/query_result", { task_id_list: asked.map((j) => j.taskId) }); }
      catch (e: any) { down = String(e?.message ?? e).slice(0, 80); }
    }
    const late = (j: SongJob) => askedAt - +new Date(j.createdAt) > JOB_MS;
    for (const j of waiting) {
      const row = rows && Array.isArray(rows) ? rows.find((r: any) => String(r?.task_id) === j.taskId) : undefined;
      if (!row) {
        if (late(j)) expire(j);
        else if (rows && Date.now() - +new Date(j.createdAt) > 2 * 60_000) finish(j, `${Gpu} doesn't know this song any more (it may have restarted)`);
        continue;
      }
      const st = Number(row.status);
      if (st === 0) {
        if (late(j)) { expire(j); continue; }
        if (j.status === "queued") { j.status = "running"; j.startedAt = new Date().toISOString(); save(); }
        continue;
      }
      if (st === 2) {
        const why = parseResult(row.result).map((t) => t?.error ?? t?.generation_info).find(Boolean) ?? row.error ?? "ACE-Step couldn't make it";
        finish(j, String(why).slice(0, 300));
        continue;
      }
      try { await collect(j, parseResult(row.result)); finish(j, null); }
      catch (e: any) { finish(j, String(e?.message ?? e).slice(0, 300)); }
    }
    return down ? { note: `${Gpu}: ${down}`, warn: true } : `${waiting.length} on the way`;
  } finally { polling = false; }
}

/** Ask ACE-Step's LM to tidy a style and lyrics (and suggest tempo, key, length). Nothing is saved. */
export async function polish(input: any) {
  if (!url()) throw new SongError(503, "songs need a song service (studio.songsUrl)");
  const style = text(input?.style, LIMITS.maxText, "the style"), lyrics = text(input?.lyrics, LIMITS.maxLyrics, "the lyrics");
  if (!style && !lyrics) throw bad("give a style or some lyrics to polish");
  const params: Record<string, unknown> = {};
  if (Number(input?.seconds) >= LIMITS.minSeconds) params.duration = Math.round(Number(input.seconds));
  if (LANGS.includes(input?.language)) params.language = input.language;
  const d = await call("/format_input", { prompt: style, lyrics, param_obj: JSON.stringify(params) }, 120_000);
  return {
    style: String(d?.caption ?? style), lyrics: String(d?.lyrics ?? lyrics),
    bpm: Number(d?.bpm) || null, key: typeof d?.key_scale === "string" ? d.key_scale : "", timeSignature: d?.time_signature ? String(d.time_signature) : "",
    seconds: Number(d?.duration) || null, language: typeof d?.vocal_language === "string" ? d.vocal_language : "",
  };
}

// Songs that were on the way when the server stopped are picked up again by the first pass.
every("songs", "Studio songs", 3000, poll, { what: `Collects finished songs from ${GPU} (ACE-Step) into the Library`, on: () => features.on("songs") && jobs.some((j) => j.status === "writing" || j.status === "queued" || j.status === "running") });

