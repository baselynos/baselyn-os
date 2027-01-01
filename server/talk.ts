// Talk it out — the owner talks a video through; the OS keeps the recording, transcribes it, and helps turn it into a
// script in his own words.
//   takes          one recording (an asset in the project's 03-audio/raw/talk-it-out/), its raw Whisper transcript
//                  (never overwritten) and the owner's corrections to it
//   take_versions  each round of suggestions: talking points, suggested cuts, cautions, a draft — plus the feedback
//                  and edits that produced it and exactly which context was sent (attributable, reviewable)
// Transcription: faster-whisper (config.content.whisper; on a configured speech server). Suggestions: Codex on the owner's ChatGPT plan,
// sent only the transcript and whatever project context the owner ticks — never the vault, Honcho or agent memory.
// A draft reaches the script only as a proposal the owner accepts in the Script tab.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, openAsBlob, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.ts";
import { fetchAudio } from "./audio-fetch.ts";
import * as C from "./content.ts";
import * as F from "./content-files.ts";
import { ContentError } from "./content-files.ts";
import { codexAnswer, parseJsonAnswer } from "./codex.ts";
import { aboutOwner, BRAND, named, OWNER, PRODUCT, STOCK } from "./instance.ts";
import { childEnv } from "./child-env.ts";

const db = C.db;
db.exec(`
  create table if not exists takes (
    id text primary key, project_id text not null references projects(id), asset_id text not null, title text not null,
    state text not null default 'transcribing', transcript text, transcript_edited text, language text, duration real,
    model text, error text, transcript_rel text, by text not null, created_at text not null, updated_at text not null);
  create table if not exists take_versions (
    id text primary key, take_id text not null references takes(id), n integer not null, state text not null default 'working',
    feedback text not null default '', base_draft text, context text not null default '[]', talking_points text,
    cuts text, cautions text, draft text, notes text, edited_draft text, model text, error text,
    proposed_draft_id text, created_at text not null, finished_at text);
`);

const now = () => new Date().toISOString();
const newId = () => randomUUID().replace(/-/g, "").slice(0, 12);
const J = <T,>(s: string | null | undefined, f: T): T => { try { return s ? JSON.parse(s) : f; } catch { return f; } };
type Row = Record<string, any>;

// ── Status: is transcription reachable? ────────────────
let health: { at: number; value: { configured: boolean; ok: boolean; model: string | null; error: string | null } } | null = null;
export async function status() {
  const url = config.content.whisper.url;
  if (!url) return { whisper: { configured: false, ok: false, model: null, error: "no Whisper service configured" }, suggestions: "Codex (ChatGPT plan)", httpsUrl, names: NAMES };
  if (!health || Date.now() - health.at > 60_000) {
    try {
      const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(4000) });
      const d: any = await r.json();
      health = { at: Date.now(), value: { configured: true, ok: r.ok && d.ok !== false, model: d.model ?? null, error: null } };
    } catch (e: any) {
      health = { at: Date.now(), value: { configured: true, ok: false, model: null, error: `Whisper didn't answer (${e.message})` } };
    }
  }
  return { whisper: health.value, suggestions: "Codex (ChatGPT plan)", httpsUrl, names: NAMES };
}
// Browsers only allow the microphone on HTTPS: point the owner at the first domain the OS answers on (e.g. os.example.com).
const httpsDomain = config.allowedHosts.find((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(h) && !/^\d+(\.\d+){3}$/.test(h));
export const httpsUrl = httpsDomain ? `https://${httpsDomain}/` : null; // (also in /os/api/config: what needs a secure page, the PDF editor's password protection too, points here)

// ── Takes ──────────────────────────────────────────────
const vShape = (v: Row, transcript: string) => {
  const mark = (xs: { quote: string; why: string }[]) => xs.map((x) => ({ ...x, found: !!x.quote && norm(transcript).includes(norm(x.quote)) }));
  return {
    id: v.id as string, n: Number(v.n), state: v.state as "working" | "done" | "failed", feedback: v.feedback as string,
    context: J<string[]>(v.context, []), talkingPoints: J<string[]>(v.talking_points, []),
    cuts: mark(J(v.cuts, [])), cautions: mark(J(v.cautions, [])), draft: (v.draft ?? "") as string, notes: (v.notes ?? "") as string,
    editedDraft: v.edited_draft as string | null, model: v.model as string | null, error: v.error as string | null,
    proposedDraftId: v.proposed_draft_id as string | null, createdAt: v.created_at as string, finishedAt: v.finished_at as string | null,
  };
};
const norm = (s: string) => s.toLowerCase().replace(/[“”"‘’'`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function tShape(t: Row) {
  let asset: ReturnType<typeof assetInfo> | null = null;
  try { asset = assetInfo(t.asset_id); } catch {}
  const transcript = (t.transcript_edited ?? t.transcript ?? "") as string;
  const versions = (db.prepare("select * from take_versions where take_id = ? order by n").all(t.id) as Row[]).map((v) => vShape(v, transcript));
  return {
    id: t.id as string, projectId: t.project_id as string, title: t.title as string, state: t.state as "transcribing" | "ready" | "failed",
    transcript: t.transcript as string | null, transcriptEdited: t.transcript_edited as string | null, language: t.language as string | null,
    duration: t.duration as number | null, model: t.model as string | null, error: t.error as string | null, transcriptRel: t.transcript_rel as string | null,
    by: t.by as string, createdAt: t.created_at as string, updatedAt: t.updated_at as string, asset, versions,
  };
}
function assetInfo(id: string) {
  const a = C.assetRow(id);
  return { id: a.id as string, name: a.name as string, kind: a.kind as string, size: a.size as number | null, rel: a.rel as string, rootId: a.root_id as string };
}
function takeRow(id: string) {
  const t = db.prepare("select * from takes where id = ?").get(id) as Row | undefined;
  if (!t) throw new ContentError(404, "take not found");
  return t;
}
export const take = (id: string) => tShape(takeRow(id));
export const takes = (projectId: string) => (db.prepare("select * from takes where project_id = ? order by created_at desc").all(projectId) as Row[]).map(tShape);

export function createTake(projectId: string, input: any, by = "bruce") {
  const p = C.get(projectId);
  const assetId = String(input?.assetId ?? "");
  const a = C.assetRow(assetId);
  if (!db.prepare("select 1 from links where asset_id = ? and project_id = ?").get(assetId, projectId)) throw new ContentError(400, "that recording isn't part of this project");
  if (a.kind !== "audio" && a.kind !== "video") throw new ContentError(400, "Talk it out needs an audio or video recording");
  const existing = db.prepare("select id from takes where project_id = ? and asset_id = ?").get(projectId, assetId) as Row | undefined;
  if (existing) return take(existing.id);
  const id = newId(), t = now();
  const title = String(input?.title ?? "").trim().slice(0, 200) || `Take ${new Date().toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
  db.prepare("insert into takes (id, project_id, asset_id, title, state, by, created_at, updated_at) values (?,?,?,?, 'transcribing', ?,?,?)").run(id, projectId, assetId, title, by, t, t);
  C.touch(projectId);
  C.log(by, "take.add", projectId, `${p.code}: recorded “${title}” for Talk it out`);
  queueTranscribe(id);
  return take(id);
}

export function updateTake(id: string, input: any) {
  const t = takeRow(id);
  if (typeof input.title === "string" && input.title.trim()) db.prepare("update takes set title = ? where id = ?").run(input.title.trim().slice(0, 200), id);
  if ("transcriptEdited" in input) {
    const v = typeof input.transcriptEdited === "string" && input.transcriptEdited !== t.transcript ? input.transcriptEdited.slice(0, 2_000_000) : null;
    db.prepare("update takes set transcript_edited = ? where id = ?").run(v, id);
  }
  db.prepare("update takes set updated_at = ? where id = ?").run(now(), id);
  return take(id);
}

// ── Transcription (one at a time — it's one GPU) ───────
let chain: Promise<void> = Promise.resolve();
export function queueTranscribe(id: string) {
  db.prepare("update takes set state = 'transcribing', error = null, updated_at = ? where id = ?").run(now(), id);
  chain = chain.then(() => transcribe(id)).catch(() => {});
}
export function retryTranscribe(id: string) {
  const t = takeRow(id);
  if (t.state === "transcribing") return take(id);
  queueTranscribe(id);
  return take(id);
}

// ── Silence guard ──────────────────────────────────────
// A browser without the Mac's microphone permission records pure digital silence, and Whisper "hears" something in
// it anyway (2026-09-28: three −91 dB takes all came back as "Thank you."). ffmpeg measures the loudest point first;
// a take that never gets above −70 dB isn't sent. No ffmpeg on this host → skip the check (never block on it).
const FFMPEG = process.env.BWOS_FFMPEG ?? "ffmpeg";
let hasFfmpeg: boolean | null = null;
export function peakDb(abs: string): Promise<number | null> {
  if (hasFfmpeg === null) hasFfmpeg = spawnSync(FFMPEG, ["-version"], { stdio: "ignore", timeout: 5000, env: childEnv() }).status === 0;
  if (!hasFfmpeg) return Promise.resolve(null);
  return new Promise((done) => {
    const p = spawn(FFMPEG, ["-hide_banner", "-nostats", "-i", abs, "-vn", "-af", "volumedetect", "-f", "null", "-"], { stdio: ["ignore", "ignore", "pipe"], env: childEnv() });
    let err = "";
    const kill = setTimeout(() => p.kill("SIGKILL"), 120_000);
    p.stderr.on("data", (d) => { err += d; if (err.length > 200_000) err = err.slice(-50_000); });
    p.on("error", () => { clearTimeout(kill); done(null); });
    p.on("close", () => { clearTimeout(kill); const m = err.match(/max_volume:\s*(-?[\d.]+|-inf) dB/); done(m ? (m[1] === "-inf" ? -Infinity : parseFloat(m[1])) : null); });
  });
}
export const SILENT_DB = -70;

async function transcribe(id: string) {
  const t = takeRow(id);
  const url = config.content.whisper.url;
  try {
    if (!url) throw new Error("no Whisper service is configured on this server (content.whisper.url)");
    const abs = C.assetAbs(t.asset_id);
    const size = statSync(abs).size;
    if (size > 1024 ** 3) throw new Error("recordings over 1 GB aren't sent to Whisper — split it or export the audio track");
    const peak = await peakDb(abs);
    if (peak !== null && peak < SILENT_DB) {
      throw new Error(`This recording is silent (loudest point ${peak === -Infinity ? "−∞" : Math.round(peak)} dB) — the browser got no sound from the mic, so it wasn't sent to Whisper. On a Mac: System Settings → Privacy & Security → Microphone → turn on your browser, quit and reopen it, then record again.`);
    }
    const d = await whisper(abs);
    const text = d.text;
    const rel = writeTranscriptFile(t, abs, text, d);
    db.prepare("update takes set state = 'ready', transcript = ?, language = ?, duration = ?, model = ?, transcript_rel = ?, error = null, updated_at = ? where id = ?")
      .run(text, d.language ?? null, typeof d.duration === "number" ? d.duration : null, [d.model, d.device].filter(Boolean).join(" on ") || "whisper", rel, now(), id);
    C.touch(t.project_id);
    C.log("system", "take.transcribed", t.project_id, `${C.get(t.project_id).code}: transcribed “${t.title}” (${Math.round(d.duration ?? 0)} s, ${text.split(/\s+/).length} words)`);
  } catch (e: any) {
    db.prepare("update takes set state = 'failed', error = ?, updated_at = ? where id = ?").run(String(e?.message ?? e).slice(0, 400), now(), id);
  }
}

export const WHISPER_TIMEOUT = 45 * 60_000;
// A recording: timed, silence skipped, in pieces. Something just said (server/spoken.ts): silence skipped, or Whisper
// hears a "Thank you." in it. More than about a minute of it goes in pieces too: in one go a long one is slow, and now and
// then a sentence comes back twice (2026-12-31: 2 minutes took 27 s in one go and 5 s in pieces; 15 minutes, 30 s in pieces
// and no answer in 110 s without).
const WHISPER_FIELDS = { recording: { segments: "true", vad: "true", batch_size: "4" }, said: { vad: "true" }, saidLong: { vad: "true", batch_size: "4" } };

/** `bare`: this Whisper took none of the extra fields, so silence was not skipped either. */
type Heard = { text: string; language?: string; duration?: number; model?: string; device?: string; bare?: boolean };

/** Whisper said it's busy with someone else's audio (409, or `busy: true`): not a failure, so nothing treats it as one
 *  (a phone recording waits for it and never goes to xAI over it, build 10 review 2026-12-02). */
export class WhisperBusy extends Error {}

// Talk it out and Jot's voice notes share this faster-whisper client with phone recordings.
export async function whisper(abs: string, timeoutMs = WHISPER_TIMEOUT, signal?: AbortSignal, privateUrl?: string,
  mode?: keyof typeof WHISPER_FIELDS, hint?: string): Promise<Heard> {
  const url = privateUrl ?? config.content.whisper.url;
  if (!url) throw new Error("no Whisper service is configured on this server (content.whisper.url)");
  const fd = new FormData();
  fd.append("file", await openAsBlob(abs), basename(abs));
  if (config.content.whisper.language) fd.append("language", config.content.whisper.language);
  const deadline = AbortSignal.timeout(timeoutMs);
  const options = { method: "POST", body: fd, redirect: privateUrl ? "error" : "follow",
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline } as const;
  const submit = async () => {
    const r = await fetchAudio(`${url}/transcribe`, options);
    const d: any = await r.json().catch(() => null);
    const valid = r.ok && d?.success !== false && typeof d?.text === "string";
    if (!valid && (r.status === 409 || d?.busy === true)) throw new WhisperBusy("Whisper is busy with another recording. Try again in a few minutes.");
    return { r, d, valid };
  };
  const fields: Record<string, string> = { ...(mode && WHISPER_FIELDS[mode]), ...(hint && { prompt: hint }) };
  for (const [name, value] of Object.entries(fields)) fd.append(name, value);
  let result = await submit(), bare = false;
  // Accept text-only replies. Retry form validation or inference errors with the old form, sharing the deadline.
  if (mode && !result.valid && (result.r.ok || [400, 415, 422, 500, 501].includes(result.r.status))) {
    for (const name of Object.keys(fields)) fd.delete(name);
    result = await submit();
    bare = true;
  }
  const { r, d, valid } = result;
  // (`status`: these are Whisper's own words, and what was said may be in them: never for a log)
  if (!valid) throw Object.assign(new Error(d?.detail ?? d?.error ?? `Whisper answered ${r.status}`), { status: r.status });
  return { ...d, text: d.text.trim(), ...(bare && { bare }) };
}

// The transcript also goes on the NAS next to the recording (the folder is the warehouse, searchable without the OS).
function writeTranscriptFile(t: Row, audioAbs: string, text: string, d: any): string | null {
  const a = C.assetRow(t.asset_id);
  if (a.root_id === "library") return null;
  const p = C.get(t.project_id);
  const ref = C.needFolder(p);
  const stem = basename(audioAbs, extname(audioAbs));
  const dir = dirname(audioAbs);
  let name = `${stem}.transcript.txt`;
  for (let n = 2; existsSync(join(dir, name)); n++) name = `${stem}.transcript-${n}.txt`;
  const header = `# Transcript — ${t.title}\n# ${basename(audioAbs)} · ${Math.round(d.duration ?? 0)} s · ${d.model ?? "whisper"} · ${now().slice(0, 16).replace("T", " ")} UTC\n# Raw speech-to-text; corrections are kept in ${PRODUCT}.\n\n`;
  writeFileSync(join(dir, name), header + text + "\n", { flag: "wx" });
  const rel = `${dirname(a.rel)}/${name}`;
  try { F.appendManifest(ref, { path: rel.slice(ref.folder.length + 1), status: `transcript of ${basename(audioAbs)} (${d.model ?? "whisper"})`, source: `Talk it out via ${PRODUCT}` }); } catch {}
  return rel;
}

// ── Suggestions ────────────────────────────────────────
const INSTRUCTIONS = named(`You are helping Bruce ${STOCK ? "(founder of Bruce Works, who teaches regular people and small businesses to build with AI) " : ""}turn a spoken brain-dump into a YouTube script in HIS OWN WORDS.

Rules:
1. Build the script from his phrasing in the transcript. Tighten, reorder and drop filler (um, you know, repeats, false starts), but keep his voice, rhythm and casual register. Don't turn it into polished marketing copy. No hype words.
2. Never invent facts, numbers, names, stories, quotes or claims. Use only what's in the transcript and the context below. If a line needs something he didn't say, write [CHECK: what's needed] instead of making it up.
3. Shape: a hook in the first two lines, then the beats in a logical order, then a payoff/CTA only if he gave one. Short paragraphs that read well on a teleprompter. Section labels in capitals on their own line (HOOK, BEAT 1 — …, CTA).
4. Suggested cuts: tangents, repeats, dead ends, weak moments. Quote his exact words from the transcript.
5. Cautions: anything that could hurt to publish — private people's names, family details beyond what he chose to share, addresses, money or account details, day-job / military / clearance specifics, claims that need a source, legal or medical advice. Quote his exact words and say why.
6. Talking points: 3–8 short bullets in his words — the spine of the video.

Do not use tools or run commands. Return ONLY one JSON object, nothing around it:
{"talkingPoints": ["…"], "cuts": [{"quote": "…", "why": "…"}], "cautions": [{"quote": "…", "why": "…"}], "draft": "…", "notes": "one or two sentences on what you did"}`) + aboutOwner;

// Speech-to-text mishears names ("Mira" → "Mirror"). With the owner's OK (a visible checkbox, recorded per version) the
// model gets this spelling list — a glossary of names, not his history.
export const NAMES = STOCK ? ["Bruce Works", "Mira", "Apollo", "Jade", "Otto", "Vulcan", "Hermes", "Helios", "Obsidian", "Operation: Y.O.U.", "Pocket Class"]
  : [...new Set([BRAND, OWNER, ...config.hermes.profiles.map((p) => p.name), "Hermes"])];

export function startVersion(takeId: string, input: any, by = "bruce") {
  const t = takeRow(takeId);
  if (t.state !== "ready") throw new ContentError(409, t.state === "transcribing" ? "still transcribing — give it a moment" : "transcribe the take first");
  if (db.prepare("select 1 from take_versions where take_id = ? and state = 'working'").get(takeId)) throw new ContentError(409, "a version is already being written");
  const ctx: string[] = [];
  if (input?.context?.brief) ctx.push("brief");
  if (input?.context?.script) ctx.push("script");
  if (input?.context?.names !== false) ctx.push("names");
  const last = db.prepare("select * from take_versions where take_id = ? order by n desc limit 1").get(takeId) as Row | undefined;
  const base = typeof input?.baseDraft === "string" && input.baseDraft.trim() ? input.baseDraft : last ? (last.edited_draft ?? last.draft) : null;
  const feedback = String(input?.feedback ?? "").trim().slice(0, 5000);
  const id = newId();
  db.prepare("insert into take_versions (id, take_id, n, state, feedback, base_draft, context, created_at) values (?,?,?, 'working', ?,?,?,?)")
    .run(id, takeId, (last?.n ?? 0) + 1, feedback, last ? base : null, JSON.stringify(ctx), now());
  C.log(by, "take.suggest", t.project_id, `${C.get(t.project_id).code}: asked for ${last ? `a revision (v${last.n + 1})` : "suggestions"} on “${t.title}”${ctx.length ? ` with ${ctx.join(" + ")}` : ""}`);
  running++;
  suggest(id).finally(() => { running--; });
  return take(takeId);
}
let running = 0;

export function buildPrompt(t: Row, v: Row) {
  const p = C.get(t.project_id);
  const ctx = J<string[]>(v.context, []);
  const parts = [INSTRUCTIONS, ""];
  if (ctx.includes("brief")) {
    const f = p.fields;
    parts.push(named("PROJECT BRIEF (Bruce chose to include this):"), [`Title: ${p.title}`, f.topic && `Topic: ${f.topic}`, f.outcome && `Outcome for the viewer: ${f.outcome}`, f.context && `Context: ${f.context}`, f.constraints && `Constraints: ${f.constraints}`].filter(Boolean).join("\n"), "");
  }
  if (ctx.includes("script")) {
    let script = "";
    try { script = F.readScript(C.needFolder(p)).text; } catch {}
    if (script.trim()) parts.push(named("CURRENT SCRIPT (Bruce chose to include this; build on it, don't discard what works):"), script.slice(0, 60_000), "");
  }
  if (ctx.includes("names")) parts.push(`NAME SPELLINGS (the transcript may mishear these; use these spellings where they're clearly meant, and say so in notes): ${NAMES.join(", ")}`, "");
  if (v.base_draft) parts.push(named("PREVIOUS DRAFT (Bruce may have edited it — keep his edits unless his feedback says otherwise):"), v.base_draft, "");
  if (v.feedback) parts.push(named("BRUCE'S FEEDBACK FOR THIS VERSION:"), v.feedback, "");
  parts.push("TRANSCRIPT (raw speech-to-text, may contain recognition errors):", (t.transcript_edited ?? t.transcript ?? "").slice(0, 400_000));
  return parts.join("\n");
}

async function suggest(versionId: string) {
  const v = db.prepare("select * from take_versions where id = ?").get(versionId) as Row;
  const t = takeRow(v.take_id);
  try {
    const out = await codexAnswer(buildPrompt(t, v), { effort: "medium", timeoutMs: 8 * 60_000 });
    const j = parseJsonAnswer(out.text);
    const pair = (xs: any) => (Array.isArray(xs) ? xs : []).map((x: any) => ({ quote: String(x?.quote ?? "").slice(0, 1000), why: String(x?.why ?? "").slice(0, 1000) })).filter((x: any) => x.quote || x.why).slice(0, 40);
    const draft = typeof j.draft === "string" ? j.draft.trim() : "";
    if (!draft) throw new Error("the model returned no draft");
    db.prepare("update take_versions set state = 'done', talking_points = ?, cuts = ?, cautions = ?, draft = ?, notes = ?, model = ?, finished_at = ? where id = ?").run(
      JSON.stringify((Array.isArray(j.talkingPoints) ? j.talkingPoints : []).map((x: unknown) => String(x).slice(0, 500)).slice(0, 20)),
      JSON.stringify(pair(j.cuts)), JSON.stringify(pair(j.cautions)), draft.slice(0, 500_000), String(j.notes ?? "").slice(0, 2000), out.model, now(), versionId);
    C.log("system", "take.suggested", t.project_id, `${C.get(t.project_id).code}: v${v.n} of “${t.title}” is ready (${out.model})`);
  } catch (e: any) {
    db.prepare("update take_versions set state = 'failed', error = ?, finished_at = ? where id = ?").run(String(e?.message ?? e).slice(0, 400), now(), versionId);
  }
}

export function updateVersion(versionId: string, input: any) {
  const v = db.prepare("select * from take_versions where id = ?").get(versionId) as Row | undefined;
  if (!v) throw new ContentError(404, "version not found");
  if (typeof input.editedDraft === "string") db.prepare("update take_versions set edited_draft = ? where id = ?").run(input.editedDraft === v.draft ? null : input.editedDraft.slice(0, 500_000), versionId);
  return take(v.take_id);
}

// Hand a draft to the Script tab as a proposal. The owner reviews it side by side and decides; nothing is overwritten here.
export function propose(versionId: string, by = "bruce") {
  const v = db.prepare("select * from take_versions where id = ?").get(versionId) as Row | undefined;
  if (!v) throw new ContentError(404, "version not found");
  if (v.state !== "done") throw new ContentError(409, "that version isn't finished");
  const t = takeRow(v.take_id);
  const d = C.addDraft(t.project_id, { body: v.edited_draft ?? v.draft, note: `From Talk it out — “${t.title}”, v${v.n}${v.edited_draft ? " with your edits" : ""}` }, "talk-it-out");
  db.prepare("update take_versions set proposed_draft_id = ? where id = ?").run(d.id, versionId);
  C.log(by, "take.propose", t.project_id, `${C.get(t.project_id).code}: sent v${v.n} of “${t.title}” to the Script tab for review`);
  return take(t.id);
}

// Anything cut off by a restart: transcriptions are picked up again; unfinished suggestion runs are marked failed.
for (const r of db.prepare("select id from takes where state = 'transcribing'").all() as Row[]) chain = chain.then(() => transcribe(r.id)).catch(() => {});
db.prepare("update take_versions set state = 'failed', error = 'interrupted by a restart — ask again', finished_at = ? where state = 'working'").run(now());
