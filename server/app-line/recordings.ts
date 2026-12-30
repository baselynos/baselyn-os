import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "../config.ts";
import * as features from "../features.ts";
import * as files from "../files.ts";
import * as jot from "../jot.ts";
import * as projects from "../projects.ts";
import { phoneWhisper, transcribeAudio } from "./whisper.ts";
import { summariesEnabled, transcriptSource, xaiWhenHomeDown } from "./recording-settings.ts";
import { notesFailed, recordingLines, summariesOff, writeRecordingNotes } from "./recording-notes.ts";
import { redact } from "../redact.ts";
import { CHUNK, type LineFiles } from "./files.ts";
import { lookupProject } from "./project-named.ts";
import { LineFailure, fail, iso, lookup, pageOffset, readJson, requireOn, timeLimit, words, writePrivate } from "./shared.ts";
import { readiness, transcriptByVoice, type PartInput, type Transcript } from "./transcript.ts";
import { transcriptByXai } from "./transcript-xai.ts";
import { transferId } from "./uploads.ts";
import type { Ev, Methods, Recording, Segment, Speaker } from "./protocol/messages.ts";
import { childEnv } from "../child-env.ts";
import { WHISPER_TIMEOUT } from "../talk.ts";
import { xai } from "../video.ts";

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_SECONDS = 24 * 60 * 60;
const MAX_PARTS = 32;
const MAX_CHUNKS = Math.ceil(MAX_BYTES / CHUNK) * 4;
const WHISPER_CLIP_SECONDS = 32 * 60;
/** Home voice diarization (services/transcript/audio.py MAX_SECONDS) rejects recordings over 60 minutes. */
export const HOME_VOICE_MAX_SECONDS = 60 * 60;
const DEFAULT_SPEAKER: Speaker = { id: "you", label: "You", kind: "you", guess: null, sure: false };
// Builds 7 and 8 format the title with the phone's clock, including 12- and 24-hour settings.
// A recording that failed for want of a transcript (home down, xAI down) is tried again by itself this long after each
// failure: four tries, then it waits for the owner's Try again (the owner's 31-minute recording, 2026-12-02: the audio was
// whole, home transcription was down, and nothing but hand-edited JSON could start it again).
export const RETRY_AFTER = [10 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000];
/** How long home gets for one recording, per try, voice and plain Whisper together (one deadline, shared: the owner's
 *  31-minute recording waited 51 minutes when each had its own): ten minutes plus half the audio's length, never over
 *  45 minutes. The services answer only when they're done, so a stalled tunnel looks like a slow answer; this keeps one
 *  from holding a recording far past what real work takes. Each service also gets a 5-second check first
 *  (transcript.ts `readiness`), so one that's plainly down is passed over at once. */
export const homeDeadline = (seconds: number) => Math.min(45 * 60_000, 10 * 60_000 + Math.ceil(Math.max(0, seconds) * 500));
/** A busy home service (409, or `busy: true`) is asked again every 15 s, for this long. A busy voice service is then
 *  passed over for plain Whisper; busy Whisper is a failure with the automatic tries. A try in which home said busy never
 *  goes to xAI: busy isn't down (build 10 review, 2026-12-02). */
export const BUSY_LIMIT = 30 * 60_000;
const BUSY_AGAIN = 15_000;
/** A planned try whose start (or a failure whose next try) couldn't be saved is looked at again this soon. */
const SAVE_AGAIN = 60_000;
const PHONE_DEFAULT_TITLE = /^Recording, (?:(?:0?[1-9]|1[0-2]):[0-5]\d[ \u00a0\u202f](?:AM|PM)|(?:[01]?\d|2[0-4]):[0-5]\d)$/;
const exec = promisify(execFile);

type Capture = Methods["rec.part"]["p"];
type Part = Recording["parts"][number] & Pick<Capture, "side" | "aec" | "headphones"> & { transfer: string; finished?: boolean; empty?: boolean };
type Format = Methods["rec.begin"]["p"]["format"];
type Stored = { owner: string; key?: string; format?: Format; recording: Recording; parts: Part[]; segments: Segment[];
  audio: string | null; transcriptVersion?: number; editedVersion?: number; autoTitle?: boolean; manualTitle?: true; notesPending?: true;
  transcriptMs?: number; transcriptFallback?: true; xaiFallbackPending?: true; notesRun?: { by: string; ms: number }; notesFailure?: { ms: number };
  /** Automatic tries made since the last success or the owner's own Try again, and when the next one is due. */
  autoRetries?: number; retryAt?: string;
  /** When the voice service first answered busy in this try; cleared when the try ends or starts over. */
  busySince?: string;
  /** Optional one-run source override requested by the owner when redoing speakers ("home" or "xai"). */
  retrySource?: "home" | "xai";
  /** xAI wrote this transcript (fallback when home couldn't, over-60-min diarization, or explicit redo). Never sent to a phone. */
  transcriptBy?: "xai-fallback" | "xai-over-60" | "xai-redo" };
type RetryOptions = { redo?: boolean; source?: "home" | "xai" };
type TranscribeParts = (parts: PartInput[], signal?: AbortSignal) => Promise<Transcript>;

const seconds = (value: unknown) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_SECONDS) fail("failed", "Check the recording time and try again.");
  return value;
};
const timestamp = (value: unknown) => {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) fail("failed", "Check when this recording started.");
  return iso(value);
};

function recordingFormat(value: Format) {
  if (value?.codec !== "aac-adts" || !Number.isInteger(value.sampleRate) || value.sampleRate < 7350 || value.sampleRate > 96000
    || (value.channels !== 1 && value.channels !== 2) || !Number.isInteger(value.bitrate) || value.bitrate < 1)
    fail("failed", "Choose a supported recording format.");
  return { codec: value.codec, sampleRate: value.sampleRate, channels: value.channels, bitrate: value.bitrate };
}

function capture(p: Capture) {
  const { kind, app, side, offset, gap, aec, headphones } = p;
  if (kind !== "in-person" && kind !== "phone-call" && kind !== "computer-call") fail("failed", "Choose how this part was recorded.");
  if (kind === "computer-call" ? side !== "you" && side !== "them" : side !== undefined)
    fail("failed", "Choose the microphone or call sound for this track.");
  if (app !== undefined && (typeof app !== "string" || app.length > 80 || /[\p{Cc}\p{Cf}]/u.test(app)))
    fail("failed", "Use a short name for the call app.");
  if (offset !== undefined) seconds(offset);
  if (gap !== undefined && (!gap || !["call", "other-app", "paused", "unknown"].includes(gap.why)
      || !Number.isFinite(gap.from) || !Number.isFinite(gap.to) || gap.from < 0 || gap.to < gap.from))
    fail("failed", "Check the pause before this audio part.");
  if ((aec !== undefined && typeof aec !== "boolean") || (headphones !== undefined && typeof headphones !== "boolean"))
    fail("failed", "Check the microphone settings for this audio part.");
  return { kind, app, side, offset, gap: gap && { from: gap.from, to: gap.to, why: gap.why }, aec, headphones };
}

function audioGroups(parts: Part[]) {
  const groups: { tracks: Part[]; offset?: number }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.kind !== "computer-call") {
      groups.push({ tracks: [part], offset: part.offset });
      continue;
    }
    const peer = parts[++i];
    if (peer?.kind !== "computer-call" || peer.side === part.side || peer.started !== part.started)
      fail("failed", "Finish uploading both sides of this call, with their start times.");
    groups.push({ tracks: [part, peer], offset: part.offset ?? peer.offset });
  }
  return groups;
}

async function audioLength(abs: string, format: string) {
  // Decode to a null output to count actual samples. ADTS container duration can be an estimate.
  const { stdout } = await exec("ffmpeg", ["-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", "-f", format, "-i", abs,
    "-map", "0:a:0", "-stats_period", "60", "-progress", "pipe:1", "-f", "null", "-"], { timeout: 120_000, env: childEnv() });
  const final = [...stdout.matchAll(/^out_time_us=(\d+)$/gm)].at(-1);
  if (!final) fail("failed", "This audio part's length couldn't be read.");
  return Number(final[1]) / 1_000_000;
}

export function audioFormat(abs: string) {
  const header = Buffer.alloc(16), fd = openSync(abs, "r");
  let count: number;
  try { count = readSync(fd, header); } finally { closeSync(fd); }
  if (count >= 12 && header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WAVE") return "wav";
  if (count >= 12 && header.toString("ascii", 4, 8) === "ftyp") return "mov";
  if (count >= 4 && header.readUInt32BE(0) === 0x1a45dfa3) return "matroska";
  if (count >= 4 && header.toString("ascii", 0, 4) === "OggS") return "ogg";
  if (count >= 4 && header.toString("ascii", 0, 4) === "fLaC") return "flac";
  if (count >= 7 && header[0] === 0xff && (header[1] & 0xf6) === 0xf0) return "aac";
  if (count >= 3 && (header.toString("ascii", 0, 3) === "ID3" || (header[0] === 0xff && (header[1] & 0xe0) === 0xe0))) return "mp3";
  fail("failed", "This audio format couldn't be opened.");
}

async function* whisperClips(part: PartInput, signal?: AbortSignal) {
  if (part.seconds <= WHISPER_CLIP_SECONDS) {
    yield part;
    return;
  }
  // The speech server holds one GPU lock for a whole request. Give other callers a turn between long clips.
  const dir = part.abs + ".whisper-clips";
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    const { stdout } = await exec("ffmpeg", ["-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file,pipe",
      "-f", audioFormat(part.abs), "-i", part.abs, "-map", "0:a:0", "-ar", "16000", "-ac", "1", "-c:a", "flac",
      "-f", "segment", "-segment_time", String(WHISPER_CLIP_SECONDS), "-segment_list", "pipe:1", "-segment_list_type", "csv",
      join(dir, "clip-%03d.flac")], { signal, env: childEnv() });
    for (const entry of stdout.trim().split("\n")) {
      const [name, from, to] = entry.split(",");
      const start = Math.min(part.seconds, Number(from)), end = Math.min(part.seconds, Number(to));
      yield { abs: join(dir, name), offset: part.offset + start, seconds: end - start };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const transcribe: TranscribeParts = async (parts, deadline) => {
  const segments: Segment[] = [];
  for (const part of parts) {
    const signal = deadline ?? (part.seconds > WHISPER_CLIP_SECONDS ? AbortSignal.timeout(WHISPER_TIMEOUT) : undefined);
    for await (const clip of whisperClips(part, signal)) {
      const result = await transcribeAudio(clip.abs, undefined, signal, "recording");
      if (!result.text) continue;
      const spans: unknown = (result as { segments?: unknown }).segments;
      const start = clip.offset, end = start + clip.seconds;
      const timed = Array.isArray(spans) ? spans.flatMap((span): Segment[] => {
        if (typeof span?.text !== "string" || !Number.isFinite(span.start) || !Number.isFinite(span.end) || span.start < 0 || span.end < span.start) return [];
        return [{ t0: Math.min(end, start + span.start), t1: Math.min(end, start + span.end), text: redact(span.text.trim()), speaker: "you", marked: false }];
      }) : [];
      if (timed.length) segments.push(...timed);
      else segments.push({ t0: start, t1: end, text: redact(result.text), speaker: "you", marked: false });
    }
  }
  return { speakers: [DEFAULT_SPEAKER], segments };
};

export function makeRecordings(dir: string, transfers: LineFiles, emit: (ev: Ev, device?: string) => void, ownerId: () => Promise<string>,
  transcribeParts: TranscribeParts = transcribe, onReady?: (id: string) => void) {
  const active = new Set<string>(), queue = new Set<string>(), uploadOwners = new Map<string, string>(), timers = new Map<string, NodeJS.Timeout>();
  const progress = new Map<string, { next: number; bytes: number }>();
  /** A failure whose save didn't go through, kept here for its planned try: on disk the row still says "working" with
   *  the last try's count and xAI mark, which must not carry over into the next try. */
  const unsaved = new Map<string, Pick<Stored, "retryAt" | "autoRetries">>();
  let restored = false;
  const capacity = () => config.appLine.transcript ? 1 : 2;
  const root = join(dir, "recordings");
  const folder = (id: string) => join(root, id);
  const meta = (id: string) => join(folder(id), "recording.json");
  const partFolder = (id: string, part: string) => join(folder(id), part);
  const chunkPath = (id: string, transfer: string, seq: number) => join(partFolder(id, transfer), String(seq));
  const list = (): Stored[] => existsSync(root) ? readdirSync(root).filter((id) => UUID.test(id))
    .flatMap((id) => { const row = readJson<Stored | null>(meta(id), null); return row ? [migrate(row)] : []; }) : [];
  function migrate(row: Stored) {
    row.recording.speakers = row.recording.speakers.map((speaker) => ({ ...speaker, sure: speaker.sure ?? false }));
    row.recording.parts = row.recording.parts.map((part) => ({ ...part, app: part.app ?? null }));
    return row;
  }
  // Each directory owns a single manifest. No caller-supplied path is opened.
  const read = (id: string) => {
    if (typeof id !== "string" || !UUID.test(id)) fail("not-found", "That recording isn't available.");
    return migrate(lookup(readJson<Stored | null>(meta(id), null), "That recording isn't available."));
  };
  const get = (id: string, owner: string) => {
    const row = read(id);
    if (row.owner !== owner) fail("not-found", "Open this recording on the phone that started it.");
    return row;
  };
  /** Any paired device on this single-owner OS can view/manage a recording once it is no longer actively recording
   *  or uploading on another device; in-progress uploads stay private to the device sending them. */
  const getVisible = (id: string, owner: string) => {
    const row = read(id);
    if (row.owner !== owner && ["recording", "uploading"].includes(row.recording.state)) {
      fail("not-found", "Open this recording on the phone that started it.");
    }
    return row;
  };
  const save = (stored: Stored) => {
    stored.recording.parts = stored.parts.filter((part) => !part.empty)
      .map(({ kind, started, seconds, app, offset, gap }) => ({ kind, started, seconds, app: app ?? null, offset, gap }));
    writePrivate(meta(stored.recording.id), stored);
    if (features.on("appLine")) {
      const target = ["recording", "uploading"].includes(stored.recording.state) ? stored.owner : undefined;
      emit({ t: "ev", e: "rec.changed", p: { recording: visible(stored) } }, target);
    }
  };
  function visible({ recording: stored, notesRun, retryAt }: Stored): Recording {
    const recording = stored.state === "failed" && retryAt ? { ...stored, retryAt } : stored;
    if (!summariesEnabled()) return { ...recording, summary: null, notesBy: undefined, todos: [] };
    return { ...recording, notesBy: recording.summary ? notesRun?.by ?? recording.notesBy : undefined };
  }
  // The phone can save thoughts and a title while transcription or notes are in flight.
  function saveProgress(row: Stored, title?: string) {
    const rec = row.recording, latest = read(rec.id);
    rec.thoughts = latest.recording.thoughts;
    if (latest.manualTitle) {
      row.manualTitle = true;
      rec.title = latest.recording.title;
    } else if (title && ((row.autoTitle ?? rec.title === "New recording") || PHONE_DEFAULT_TITLE.test(rec.title))) {
      row.autoTitle = true;
      rec.title = title;
    }
    save(row);
  }
  function finish(row: Stored, title?: string) {
    row.recording.state = "ready";
    saveProgress(row, title);
    onReady?.(row.recording.id);
  }
  const editable = (row: Stored) => {
    if (row.recording.state !== "recording" && row.recording.state !== "uploading") fail("busy", "This recording has already stopped.");
  };
  const check = () => requireOn(features.on("appLine"));
  function chunks(id: string, transfer: string) {
    const dir = partFolder(id, transfer);
    return existsSync(dir) ? readdirSync(dir).filter((name) => /^\d+$/.test(name)).map(Number).sort((a, b) => a - b) : [];
  }
  function partOf(owner: string, transfer: string) {
    if (typeof transfer !== "string") fail("not-found", "This audio part isn't available.");
    const id = uploadOwners.get(transfer);
    const row = id ? get(id, owner) : lookup(list().find((item) => item.owner === owner && item.parts.some((part) => part.transfer === transfer)),
      "This audio part isn't available.");
    uploadOwners.set(transfer, row.recording.id);
    return { row, part: lookup(row.parts.find((item) => item.transfer === transfer)) };
  }
  function offset(id: string, transfer: string) {
    const cached = progress.get(transfer);
    if (cached) return cached;
    const entries = chunks(id, transfer);
    const state = { next: entries.length, bytes: entries.reduce((n, seq) => n + statSync(chunkPath(id, transfer, seq)).size, 0) };
    progress.set(transfer, state);
    return state;
  }
  function prepare(id: string, part: Part, format?: Format) {
    const path = join(folder(id), part.transfer + (format ? ".aac" : ".m4a")), temporary = path + ".tmp";
    const fd = openSync(temporary, "w", 0o600);
    try {
      for (let seq = 0; seq < offset(id, part.transfer).next; seq++) {
        const data = readFileSync(chunkPath(id, part.transfer, seq));
        let offset = 0;
        while (offset < data.length) offset += writeSync(fd, data, offset);
      }
    } finally { closeSync(fd); }
    renameSync(temporary, path);
    return path;
  }
  function readout(row: Stored) {
    const recording = visible(row);
    return [recording.title, recording.summary, recording.todos.map((line) => "- " + line).join("\n"),
      row.segments.map((seg) => seg.text).join("\n")].filter(Boolean).join("\n\n");
  }

  async function writeNotes(row: Stored) {
    const rec = row.recording, started = performance.now();
    let title: string | undefined;
    try {
      const result = await writeRecordingNotes(rec, row.segments);
      if (result && summariesEnabled()) {
        row.notesRun = { by: result.by, ms: Math.round(performance.now() - started) };
        delete row.notesFailure;
        rec.summary = result.summary;
        rec.todos = result.todos;
        title = result.title;
      }
    } catch {
      row.notesFailure = { ms: Math.round(performance.now() - started) };
      console.warn("[app-line] Could not write recording notes.");
    }
    delete row.notesPending;
    finish(row, title);
  }

  async function process(row: Stored) {
    const rec = row.recording, id = rec.id;
    let transcribing = false;
    try {
      const groups = audioGroups(row.parts.filter((part) => offset(id, part.transfer).next));
      const inputs: (PartInput & { format: string })[] = [];
      let start = 0;
      for (const [i, group] of groups.entries()) {
        const tracks = group.tracks.map((part) => {
          const abs = prepare(id, part, row.format), format = audioFormat(abs);
          if (row.format && format !== "aac") fail("failed", "This part doesn't match the recording format.");
          return { part, abs, format };
        });
        const next = groups[i + 1];
        // For old clients that omit offsets, continue where the preceding audio actually ends.
        const end = !next ? rec.seconds : next.offset ?? Math.min(rec.seconds,
          start + Math.max(...await Promise.all(tracks.map(({ abs, format }) => audioLength(abs, format)))));
        if (end < start) fail("failed", "Check when this recording ended.");
        const gap = group.tracks.find((track) => track.gap)?.gap;
        for (const [j, { part, abs, format }] of tracks.entries()) {
          part.offset = start;
          part.seconds = end - start;
          part.gap = j === 0 ? gap : undefined;
          inputs.push({ abs, format, offset: start, seconds: part.seconds, kind: part.kind, side: part.side, aec: part.aec, headphones: part.headphones });
        }
        start = end;
      }
      try {
        if (inputs.length === 1 && inputs[0].format === "aac") {
          // Single-part phone AAC: stream-copy into a fast-start M4A (half the size of MP3, zero quality loss, seekable).
          const m4a = join(folder(id), "audio.tmp.m4a");
          writeFileSync(m4a, "", { mode: 0o600 });
          chmodSync(m4a, 0o600);
          await exec("ffmpeg", ["-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file,pipe",
            "-f", "aac", "-i", inputs[0].abs, "-c:a", "copy", "-movflags", "+faststart", m4a], { timeout: 60_000, env: childEnv() });
          renameSync(m4a, join(folder(id), "audio.m4a"));
          row.audio = "audio.m4a";
        } else {
          const audio = join(folder(id), "audio.tmp.mp3");
          writeFileSync(audio, "", { mode: 0o600 });
          chmodSync(audio, 0o600);
          // Delay tracks only by preceding audio, overlapping earlier tracks. Wall-clock pauses add no playback time.
          const paths = inputs.flatMap((input) => ["-protocol_whitelist", "file,pipe", "-f", input.format, "-i", input.abs]);
          const delays = inputs.flatMap((input, i) => {
            const normalize = `[${i}:a]aformat=sample_rates=44100:channel_layouts=stereo,atrim=duration=${input.seconds.toFixed(6)}`;
            return [`${normalize},adelay=${Math.round(input.offset * 44100)}S:all=1[a${i}]`];
          });
          const tracks = inputs.map((_, i) => `[a${i}]`).join("");
          const filter = [...delays, `${tracks}amix=inputs=${inputs.length}:normalize=0[a]`].join(";");
          await exec("ffmpeg", ["-nostdin", "-v", "error", "-y", ...paths, "-filter_complex", filter, "-map", "[a]", audio], { timeout: 120_000, env: childEnv() });
          renameSync(audio, join(folder(id), "audio.mp3"));
          row.audio = "audio.mp3";
        }
      } catch {
        console.warn("[app-line] Could not join recording playback audio.");
        if (inputs.length === 1) row.audio = basename(inputs[0].abs);
      }
      // For multi-part in-person phone recordings, send the single joined audio file to xAI so speaker IDs stay
      // consistent across parts instead of restarting at Person 1/2 for each part. Two-track calls keep separate tracks.
      const xaiInputs: (PartInput & { format: string })[] = inputs.length > 1
        && inputs.every((p) => p.kind === "in-person" && !p.side)
        && row.audio === "audio.mp3"
        && lstatSync(join(folder(id), row.audio), { throwIfNoEntry: false })?.isFile()
        ? [{ abs: join(folder(id), row.audio), format: "mp3", offset: 0, seconds: rec.seconds, kind: "in-person" }]
        : inputs;
      transcribing = true;
      const beganTranscribing = performance.now();
      let result: Transcript | undefined;
      const audioSeconds = Math.max(rec.seconds, inputs.reduce((max, item) => Math.max(max, item.offset + item.seconds), 0));
      const overHomeLimit = audioSeconds > HOME_VOICE_MAX_SECONDS;
      const source = row.retrySource ?? transcriptSource();
      delete row.transcriptBy;
      if (!row.xaiFallbackPending) {
        delete row.transcriptFallback;
        const routeOver60 = source === "home" && overHomeLimit;
        const signIn = source === "xai" || routeOver60 ? xai() : null;
        if (signIn) {
          // This try is going to xAI: marked on disk before anything is sent, so neither a restart mid-upload nor a
          // home retry (busy) sends it again. Saved without telling the phone (nothing it shows has changed); only
          // the mark is written over the latest saved copy.
          row.xaiFallbackPending = true;
          writePrivate(meta(rec.id), { ...read(rec.id), xaiFallbackPending: true });
          try {
            if (routeOver60) console.warn("[app-line] Recording is over 60 minutes. Using xAI for speaker separation.");
            result = await transcriptByXai(xaiInputs, signIn);
            if (row.retrySource === "xai") row.transcriptBy = "xai-redo";
            else if (routeOver60) row.transcriptBy = "xai-over-60";
          } catch {
            console.warn(routeOver60
              ? "[app-line] Could not transcribe over-60-minute recording with xAI. Falling back to home transcription."
              : "[app-line] Could not transcribe with xAI. Falling back to home transcription.");
            row.transcriptFallback = true;
            writePrivate(meta(rec.id), { ...read(rec.id), transcriptFallback: true, xaiFallbackPending: true });
          }
        }
      } else if (source === "xai" || overHomeLimit) {
        // xAI already had this try (a restart or a busy home since): home writes it, as the fallback.
        row.transcriptFallback = true;
      }
      // One deadline for home's steps together, started when home starts.
      const home = result ? null : timeLimit(homeDeadline(rec.seconds), "Home took too long to transcribe this recording.");
      try {
        const busyFor = row.busySince ? Date.now() - Date.parse(row.busySince) : 0;
        if (!result && config.appLine.transcript && overHomeLimit) {
          // Home voice diarization caps at 60 minutes (services/transcript/audio.py MAX_SECONDS): skip straight to plain Whisper.
          row.transcriptFallback = true;
        } else if (!result && config.appLine.transcript && busyFor >= BUSY_LIMIT) {
          console.warn("[app-line] The voice service stayed busy for 30 minutes. Using plain transcription.");
          row.transcriptFallback = true;
        } else if (!result && config.appLine.transcript) {
          try {
            const ready = await readiness(config.appLine.transcript, home!.signal);
            if (ready === "busy") fail("busy", "The voice service is finishing another recording.");
            if (ready === "down") {
              console.warn("[app-line] The voice service isn't answering. Falling back to plain transcription.");
              row.transcriptFallback = true;
            } else result = await transcriptByVoice(inputs, await ownerId(), rec.marks, home!.signal);
          } catch (error) {
            if (error instanceof LineFailure && error.kind === "busy") {
              row.busySince ??= new Date().toISOString();
              throw error;
            }
            console.warn("[app-line] Could not use voice recognition. Falling back to plain transcription.");
            row.transcriptFallback = true;
          }
        }
        if (!result) {
          try {
            // Plain Whisper that's plainly down goes straight on to the fallback. Busy or unsure: it queues the audio.
            if (phoneWhisper && await readiness(phoneWhisper, home!.signal) === "down") fail("failed", "Whisper isn't answering.");
            result = await transcribeParts(inputs, home!.signal);
          } catch (error) {
            if (error instanceof LineFailure && error.kind === "busy") {
              // Busy is never down (build 10 review, 2026-12-02): the audio waits for home and never goes to xAI over it.
              // Busy past the bound: a failure with the OS's own tries, still at home.
              row.busySince ??= new Date().toISOString();
              if (Date.now() - Date.parse(row.busySince) < BUSY_LIMIT) throw error;
              console.warn("[app-line] Home stayed busy for 30 minutes. The OS tries this recording again later.");
              fail("failed", "Home stayed busy.");
            }
            // Home can't listen. Once per try, never after xAI already had this try (its own failure set the mark), and never
            // in a try where home said it was busy.
            const signIn = source === "home" && xaiWhenHomeDown() && !row.xaiFallbackPending && !row.busySince ? xai() : null;
            if (!signIn) throw error;
            console.warn("[app-line] Home couldn't transcribe a recording. Trying xAI.");
            row.xaiFallbackPending = true;
            // Saved before anything is sent, as above: a restart mid-send finds it and stays at home.
            writePrivate(meta(rec.id), { ...read(rec.id), xaiFallbackPending: true, ...row.transcriptFallback && { transcriptFallback: true } });
            result = await transcriptByXai(xaiInputs, signIn);
            row.transcriptBy = "xai-fallback";
          }
        }
      } finally { home?.done(); }
      delete row.xaiFallbackPending;
      delete row.busySince;
      delete row.autoRetries;
      delete row.retryAt;
      delete row.retrySource;
      row.transcriptMs = Math.round(performance.now() - beganTranscribing);
      rec.speakers = result.speakers;
      row.segments = result.segments.map((s) => ({ ...s, marked: rec.marks.some((at) => at >= s.t0 && at < s.t1) }));
      row.transcriptVersion = (row.transcriptVersion ?? 0) + 1;
    } catch (error) {
      if (error instanceof LineFailure && error.kind === "busy") {
        // One timer per recording, whatever asked for this round: never two rounds side by side.
        later(id, BUSY_AGAIN, () => { queue.add(id); pump(); });
      } else {
        console.error("[app-line] Could not transcribe a recording.");
        delete row.xaiFallbackPending;
        delete row.busySince;
        delete row.retrySource;
        rec.state = "failed";
        // The audio is whole and only the listening failed: try again later. A recording that can't be read can't be.
        const tries = row.autoRetries ?? 0;
        if (transcribing && tries < RETRY_AFTER.length && audioKept(row)) row.retryAt = new Date(Date.now() + RETRY_AFTER[tries]).toISOString();
        else delete row.retryAt;
      }
      // The next try is planned before it's written down: if the save fails, the timer still runs (`again` finds
      // the row still "working" on disk and takes it up).
      if (rec.state === "failed" && row.retryAt) arm(id, row.retryAt);
      try { saveProgress(row); unsaved.delete(id); }
      catch (error) {
        if (!(rec.state === "failed" && row.retryAt)) throw error;
        unsaved.set(id, { retryAt: row.retryAt, autoRetries: row.autoRetries });
        console.error("[app-line] Could not save a recording's next try. It runs as planned.");
      }
      return;
    }
    row.notesPending = true;
    saveProgress(row);
    await writeNotes(row);
  }

  function pump() {
    if (!features.on("appLine")) return;
    for (const id of queue) {
      if (active.size >= capacity()) return;
      queue.delete(id);
      if (active.has(id)) continue;
      try {
        const row = read(id);
        if (row.recording.state !== "working") continue;
        if (!row.notesPending && row.editedVersion !== undefined) {
          finish(row);
          continue;
        }
        active.add(id);
        void (row.notesPending ? writeNotes(row) : process(row)).catch(() => {
          console.error("[app-line] Could not save a recording.");
          restored = false;
        }).finally(() => { active.delete(id); pump(); });
      } catch { console.error("[app-line] Could not reopen a recording."); }
    }
  }
  function resume() {
    if (!features.on("appLine")) return;
    if (!restored) {
      restored = true;
      try {
        for (const row of list()) {
          if (row.recording.state === "working" && !active.has(row.recording.id)) queue.add(row.recording.id);
          // A try that came due while the OS was down runs now; a later one keeps its time.
          else if (row.recording.state === "failed" && row.retryAt) arm(row.recording.id, row.retryAt);
        }
      } catch { console.error("[app-line] Could not restore unfinished recordings."); }
    }
    pump();
  }
  /** Every part that had audio still has all of it on disk. */
  function audioKept(row: Stored) {
    const id = row.recording.id, parts = row.parts.filter((part) => !part.empty);
    return parts.length > 0 && parts.every((part) => {
      const kept = chunks(id, part.transfer);
      return kept.length > 0 && kept.every((seq, index) => seq === index);
    });
  }
  /** The one timer a recording has (a planned try, or the next round with a busy voice service), replacing any other. */
  function later(id: string, ms: number, then: () => void) {
    clearTimeout(timers.get(id));
    const wait = Math.min(Math.max(0, ms), 2 ** 31 - 1);
    timers.set(id, setTimeout(() => { timers.delete(id); then(); }, Number.isFinite(wait) ? wait : 0).unref());
  }
  const arm = (id: string, at: string) => later(id, Date.parse(at) - Date.now(), () => again(id));
  function again(id: string) {
    // With the phone line off, look again in ten minutes rather than lose the try.
    if (!features.on("appLine")) { later(id, 10 * 60_000, () => again(id)); return; }
    try {
      const row = read(id), failure = unsaved.get(id), idle = row.recording.state === "working" && !active.has(id) && !queue.has(id);
      if (failure && idle) {
        // A failure whose save didn't go through: taken up from here, so the next try starts as a new one (counted, and
        // without the last try's marks), written down before it starts (`restart`).
        Object.assign(row, failure);
        row.recording.state = "failed";
      } else if (idle) { queue.add(id); pump(); return; } // nothing kept here: take the row up as it is
      if (row.recording.state !== "failed" || !row.retryAt) return;
      if (Date.parse(row.retryAt) > Date.now() + 1000) { arm(id, row.retryAt); return; }
      restart(row, true);
    } catch (error) {
      if (error instanceof LineFailure) return;
      // The try couldn't be started (or saved): the row still says it's due, so the timer mustn't go with it.
      console.error("[app-line] Could not try a recording again. Trying again in a minute.");
      later(id, SAVE_AGAIN, () => again(id));
    }
  }
  /** Try again: the owner's (the count starts over) or the OS's own (one more of the four). With `redo: true`,
   *  a finished (`ready`) recording can also be re-transcribed / re-diarized (optionally forcing `source`). */
  function restart(row: Stored, automatic: boolean, options?: RetryOptions) {
    const rec = row.recording, id = rec.id;
    const redo = options?.redo === true;
    const source = options?.source;
    if (source !== undefined && source !== "home" && source !== "xai") fail("failed", "Choose Home or xAI.");
    if (source === "xai" && !xai()) fail("off", "Your Grok sign-in isn't set up on this OS.");
    if (rec.state === "ready" && !redo) fail("failed", "This recording already finished.");
    if (rec.state === "working" || active.has(id) || queue.has(id)) fail("busy", "It's already being worked on.");
    if (rec.state !== "failed" && !(rec.state === "ready" && redo)) fail("busy", "Finish the recording first.");
    if (!audioKept(row)) {
      if (row.retryAt) { delete row.retryAt; save(row); }
      fail("not-found", "The audio for this recording is no longer on your OS.");
    }
    row.autoRetries = automatic ? (row.autoRetries ?? 0) + 1 : 0;
    // A fresh try: the marks of the last one go. xAI gets at most one send per try, as before.
    delete row.retryAt;
    delete row.xaiFallbackPending;
    delete row.transcriptFallback;
    delete row.transcriptBy;
    delete row.busySince;
    delete row.notesPending;
    delete row.editedVersion;
    if (source) row.retrySource = source;
    else delete row.retrySource;
    rec.state = "working";
    save(row);
    unsaved.delete(id);
    // Only once the start is saved does the planned try's timer go (a save that throws leaves it, or `again` re-plans).
    clearTimeout(timers.get(id));
    timers.delete(id);
    queue.add(id);
    pump();
  }
  function ready(id: string, owner: string) {
    const row = getVisible(id, owner);
    if (row.recording.state !== "ready") fail("busy", "Wait for the recording to finish.");
    return row;
  }
  function saveEdit(row: Stored) {
    row.transcriptVersion ??= 1;
    row.editedVersion = row.transcriptVersion;
    save(row);
  }

  function details(row: Stored) {
    const recording = visible(row);
    const enabled = summariesEnabled();
    return { recording, segments: row.segments,
      summaryNote: recording.state !== "ready" ? null : !enabled ? summariesOff : row.notesFailure ? notesFailed : null };
  }
  function audioPath(row: Stored) {
    if (!row.audio || !["ready", "failed"].includes(row.recording.state) || !/^(audio\.(mp3|m4a)|[a-f0-9]{32}\.(aac|m4a))$/.test(row.audio)) return null;
    const path = join(folder(row.recording.id), row.audio);
    return lstatSync(path, { throwIfNoEntry: false })?.isFile() ? path : null;
  }
  const listing = (cursor: unknown, owner?: string) => {
    const offset = pageOffset(cursor), rows = list()
      .filter((row) => owner === undefined || row.owner === owner || !["recording", "uploading"].includes(row.recording.state))
      .map(visible).sort((a, b) => b.started.localeCompare(a.started) || a.id.localeCompare(b.id));
    return { recordings: rows.slice(offset, offset + 40), next: offset + 40 < rows.length ? String(offset + 40) : null, summarizeRecordings: summariesEnabled() };
  };

  return {
    resume,
    offset(owner: string, transfer: string) {
      check();
      const { row, part } = partOf(owner, transfer);
      return { next: offset(row.recording.id, transfer).next, done: part.finished === true || !["recording", "uploading"].includes(row.recording.state) };
    },
    finish(owner: string, transfer: string) {
      check();
      const { row, part } = partOf(owner, transfer), state = offset(row.recording.id, transfer);
      if (!part.finished && ["recording", "uploading"].includes(row.recording.state)) {
        part.finished = true;
        part.empty = state.next === 0;
        save(row);
      }
      return { next: state.next, done: true };
    },
    chunk(owner: string, transfer: string, seq: number, bytes: Buffer) {
      check();
      if (!Number.isInteger(seq) || seq < 0 || seq >= MAX_CHUNKS || !bytes.length || bytes.length > CHUNK) fail("too-big", "This audio part is too large.");
      const { row, part } = partOf(owner, transfer), id = row.recording.id, state = offset(id, transfer), file = chunkPath(id, transfer, seq);
      if (seq < state.next) {
        if (readFileSync(file).equals(bytes)) return state.next;
        fail("failed", "This audio part changed. Start a new part.");
      }
      editable(row);
      if (part.finished || seq !== state.next) fail("failed", "Resume from the last saved audio part.");
      const total = row.parts.reduce((sum, p) => sum + offset(id, p.transfer).bytes, 0);
      if (total + bytes.length > MAX_BYTES) fail("too-big", "This recording is too large to keep uploading.");
      mkdirSync(partFolder(id, transfer), { recursive: true, mode: 0o700 });
      const temp = file + ".tmp";
      try { writeFileSync(temp, bytes, { mode: 0o600, flush: true }); renameSync(temp, file); }
      finally { rmSync(temp, { force: true }); }
      state.next++;
      state.bytes += bytes.length;
      return state.next;
    },
    begin(owner: string, p: Omit<Methods["rec.begin"]["p"], "device">) {
      check();
      const owned = list().filter((row) => row.owner === owner);
      if (p.key !== undefined) {
        words(p.key, 160, "Start this recording again on your phone.");
        const earlier = owned.find((row) => row.key === p.key);
        if (earlier) return { recording: earlier.recording.id, transfer: earlier.parts[0].transfer };
      }
      const format = recordingFormat(p.format);
      if (owned.filter((r) => ["recording", "uploading"].includes(r.recording.state)).length >= 3)
        fail("busy", "Finish an open recording before starting another.");
      const id = randomUUID(), transfer = transferId(), started = timestamp(p.started);
      const title = p.title === undefined ? "New recording" : words(p.title, 120, "Use a shorter recording name.");
      const recording: Recording = { id, title, started, seconds: 0, state: "recording", parts: [], marks: [],
        speakers: [], summary: null, todos: [], project: null };
      save({ owner, key: p.key, format, recording, autoTitle: p.title === undefined,
        parts: [{ transfer, kind: "in-person", started, seconds: 0, app: null }], segments: [], audio: null });
      uploadOwners.set(transfer, id);
      return { recording: id, transfer };
    },
    mark(owner: string, p: Methods["rec.mark"]["p"]) {
      check();
      const row = get(p.recording, owner);
      const at = seconds(p.at);
      if (row.recording.marks.includes(at)) return {};
      editable(row);
      if (row.recording.marks.length >= 1000) fail("too-big", "This recording has too many marks.");
      row.recording.marks.push(at);
      save(row);
      return {};
    },
    part(owner: string, p: Methods["rec.part"]["p"]) {
      check();
      const row = get(p.recording, owner), started = timestamp(p.started);
      editable(row);
      const info = capture(p);
      const existing = row.parts.find((part) => p.transfer ? part.transfer === p.transfer
        : !part.empty && part.started === started && part.kind === info.kind && part.side === info.side);
      if (existing) {
        // The recorder may assign the empty initial transfer to the first computer track.
        const placeholder = existing === row.parts[0] && !existing.finished && existing.kind === "in-person" &&
          offset(row.recording.id, existing.transfer).next === 0 && started === existing.started;
        if (!placeholder && (existing.kind !== info.kind || existing.started !== started || existing.side !== info.side))
          fail("failed", "This audio part has already started.");
        Object.assign(existing, Object.fromEntries(Object.entries(info).filter(([, value]) => value !== undefined)));
        save(row);
        return { transfer: existing.transfer };
      }
      if (p.transfer) fail("not-found", "That audio part doesn't belong to this recording.");
      if (row.parts.length >= MAX_PARTS) fail("too-big", "This recording has too many parts.");
      if (started < row.parts.at(-1)!.started) fail("failed", "Add each audio part in the order it was recorded.");
      const transfer = transferId();
      row.parts.push({ ...info, app: info.app ?? null, started, seconds: 0, transfer });
      save(row);
      uploadOwners.set(transfer, row.recording.id);
      return { transfer };
    },
    end(owner: string, p: Methods["rec.end"]["p"]) {
      check();
      const row = get(p.recording, owner), id = row.recording.id;
      // Once an end was taken the recording is working, failed or ready: a replay (the phone lost the first answer)
      // changes nothing. Starting again after a failure is Try again's (rec.retry), never a repeated end.
      if (["working", "failed", "ready"].includes(row.recording.state) || row.editedVersion !== undefined || active.has(id) || queue.has(id)) return {};
      const parts = row.parts.filter((part) => offset(id, part.transfer).bytes);
      if (!parts.length) fail("failed", "Finish uploading the audio before stopping.");
      const duration = seconds(p.seconds);
      let previous = 0;
      for (const [index, group] of audioGroups(parts).entries()) {
        const start = group.offset;
        if (group.tracks.some((track) => track.offset !== undefined && track.offset !== start))
          fail("failed", "Both sides of the call must start in the same place.");
        if (start === undefined) continue;
        if ((!index && start !== 0) || start < previous || start > duration) fail("failed", "Check when this recording ended.");
        previous = start;
      }
      for (const part of row.parts) part.empty = !parts.includes(part);
      row.recording.seconds = duration;
      row.recording.state = "working";
      save(row);
      queue.add(id);
      pump();
      return {};
    },
    list(owner: string, p: Methods["rec.list"]["p"]) {
      check();
      return listing(p.cursor, owner);
    },
    get(owner: string, id: string) {
      check();
      const row = getVisible(id, owner);
      const path = audioPath(row);
      return { ...details(row), audio: path ? transfers.fileDownload(owner, () => path, `rec-audio:${row.recording.id}`) : null };
    },
    browserList(cursor: unknown) {
      check();
      const { recordings, next } = listing(cursor);
      return { next, recordings: recordings.map(({ id, title, started, seconds }) => ({ id, title, started, seconds })) };
    },
    browserGet(id: string) {
      check();
      const row = read(id);
      return { ...details(row), audio: !!audioPath(row), xaiAvailable: !!xai(), transcriptMs: row.transcriptMs ?? null,
        notesRun: summariesEnabled() ? row.notesRun ?? null : null,
        notesAttemptMs: summariesEnabled() ? row.notesFailure?.ms ?? null : null };
    },
    retry(owner: string, id: string, options?: RetryOptions) {
      check();
      restart(getVisible(id, owner), false, options);
      return {};
    },
    browserRetry(id: string, options?: RetryOptions) {
      check();
      restart(read(id), false, options);
      return {};
    },
    browserAudio(id: string) {
      check();
      return lookup(audioPath(read(id)), "Playback isn't available for this recording.");
    },
    thoughts(owner: string, p: Methods["rec.thoughts"]["p"]) {
      check();
      const row = getVisible(p.recording, owner);
      if (typeof p.text !== "string") fail("failed", "Enter your recording thoughts as text.");
      if (p.text.length > 20_000) fail("too-big", "Use up to 20,000 characters for your recording thoughts.");
      row.recording.thoughts = p.text;
      save(row);
      return {};
    },
    rewrite(owner: string, id: string) {
      check();
      const row = ready(id, owner);
      requireOn(summariesEnabled(), summariesOff);
      row.notesPending = true;
      row.recording.state = "working";
      save(row);
      queue.add(id);
      pump();
      return {};
    },
    discussion(owner: string, id: string) {
      check();
      const row = ready(id, owner), rec = visible(row);
      const title = redact(rec.title).replace(/\s+/g, " ").trim() || "Recording";
      const file = [`# ${title}`, rec.summary, rec.todos.length ? "## To-dos\n\n" + rec.todos.map((todo) => "- " + todo).join("\n") : null,
        rec.thoughts?.trim() ? "## My thoughts\n\n" + rec.thoughts : null,
        "## Transcript\n\n" + recordingLines(rec, row.segments).join("\n\n")].filter(Boolean).join("\n\n") + "\n";
      return { title, text: `I'd like to discuss the recording “${title}”.`, file: redact(file) };
    },
    fix(owner: string, p: Methods["rec.fix"]["p"]) {
      check();
      const row = ready(p.recording, owner);
      lookup(row.recording.speakers.find((s) => s.id === p.speaker), "Choose a voice from this recording.");
      const segment = lookup(row.segments.find((s) => s.t0 === p.t0), "That line isn't in the transcript.");
      segment.speaker = p.speaker;
      saveEdit(row);
      return {};
    },
    merge(owner: string, p: Methods["rec.merge"]["p"]) {
      check();
      const row = ready(p.recording, owner);
      if (p.from === p.into) return {};
      for (const id of [p.from, p.into]) lookup(row.recording.speakers.find((s) => s.id === id), "Choose two voices from this recording.");
      for (const segment of row.segments) if (segment.speaker === p.from) segment.speaker = p.into;
      row.recording.speakers = row.recording.speakers.filter((s) => s.id !== p.from);
      saveEdit(row);
      return {};
    },
    name(owner: string, p: Methods["rec.name"]["p"]) {
      check();
      const row = ready(p.recording, owner);
      const speaker = lookup(row.recording.speakers.find((s) => s.id === p.speaker));
      speaker.label = words(p.name, 80, "Use a shorter speaker name.");
      saveEdit(row);
      return {};
    },
    title(owner: string, p: Methods["rec.title"]["p"]) {
      check();
      const row = getVisible(p.recording, owner);
      row.recording.title = redact(words(p.title, 80, "Enter a name of 80 characters or fewer."));
      row.manualTitle = true;
      save(row);
      return {};
    },
    async send(owner: string, p: Methods["rec.send"]["p"], handoff: (text: string) => Promise<void>) {
      check();
      const row = ready(p.recording, owner);
      const text = readout(row);
      if (p.to === "jot") {
        requireOn(features.on("jot"));
        jot.create({ kind: "note", text, source: "voice" }, config.instance.owner);
        return { say: "Saved in Jot." };
      }
      if (p.to === "project") {
        requireOn(features.on("projects"));
        const project = lookupProject(projects.find(p.project ?? ""), p.project, "Choose a project to file this recording.");
        const ws = `p:${project.id}` as const;
        const prefix = existsSync(join(project.path, "Docs")) ? "Docs/" : "";
        files.writeText(ws, `${prefix}Recording ${row.recording.started.slice(0, 10)}.md`, text, true);
        row.recording.project = project.name;
        save(row);
        return { say: "Saved in the project." };
      }
      if (p.to !== "agent") fail("failed", "Choose where to send the recording.");
      requireOn(features.on("crew"));
      await handoff(text);
      return { say: "Sent to your agent." };
    },
  };
}
