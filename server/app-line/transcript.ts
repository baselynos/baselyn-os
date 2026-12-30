import { openAsBlob } from "node:fs";
import { basename } from "node:path";
import { config } from "../config.ts";
import { fetchAudio } from "../audio-fetch.ts";
import { redact } from "../redact.ts";
import { fail, timeLimit } from "./shared.ts";
import type { Segment, Speaker } from "./protocol/messages.ts";

export type PartInput = { abs: string; offset: number; seconds: number; kind: "in-person" | "phone-call" | "computer-call";
  side?: "you" | "them"; aec?: boolean; headphones?: boolean };
export type Transcript = { speakers: Speaker[]; segments: Segment[] };

const url = () => config.appLine.transcript;
const POST = async (endpoint: string, body: FormData, timeout: number, hasHints = false, signal?: AbortSignal) => {
  if (!url()) fail("off", "Voice recognition isn't set up on this OS.");
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetchAudio(url() + endpoint, { method: "POST", headers: { "X-Local-Transcript": "1" }, body, redirect: "error",
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
  if (response.status === 409) fail("busy", "The voice service is finishing another recording.");
  if (!response.ok) {
    const answer = await response.json().catch(() => null) as { busy?: unknown; detail?: unknown } | null;
    // Busy in the words of its answer is busy too, whatever the status: never a failure that sends the audio elsewhere.
    if (answer?.busy === true) fail("busy", "The voice service is finishing another recording.");
    if (hasHints && response.status === 422 && answer?.detail === "The recording information is invalid.") return undefined;
    fail("failed", "The voice service couldn't open this recording.");
  }
  return response.json();
};

/** `signal` = the caller's own, shorter deadline for this recording (recordings.ts `homeDeadline`); 45 minutes is the most
 *  the service is ever given. */
export async function transcriptByVoice(parts: PartInput[], owner: string, marks: number[], signal?: AbortSignal): Promise<Transcript> {
  const form = new FormData();
  for (const part of parts) form.append("files", await openAsBlob(part.abs), basename(part.abs));
  form.append("owner", owner);
  const timeout = 45 * 60_000;
  form.append("manifest", JSON.stringify({ parts: parts.map(({ kind, side, offset, aec, headphones }) =>
    ({ kind, side, start: offset, aec, headphones })), marks }));
  let value = await POST("/transcribe", form, timeout, parts.some(({ aec, headphones }) => aec !== undefined || headphones !== undefined), signal);
  if (value === undefined) {
    // Older services reject unknown hint fields before transcription starts.
    form.set("manifest", JSON.stringify({ parts: parts.map(({ kind, side, offset }) => ({ kind, side, start: offset })), marks }));
    value = await POST("/transcribe", form, timeout, false, signal);
  }
  if (!Array.isArray(value?.speakers) || !Array.isArray(value?.segments)) fail("failed", "The voice service didn't return a transcript.");
  const speakers: Speaker[] = value.speakers.map((speaker: Speaker) => {
    if (typeof speaker?.id !== "string" || !speaker.id || typeof speaker.label !== "string"
      || !["you", "room", "phone"].includes(speaker.kind) || typeof speaker.sure !== "boolean") fail("failed", "The voice labels couldn't be read.");
    return { id: speaker.id, label: redact(speaker.label), kind: speaker.kind, guess: typeof speaker.guess === "string" ? redact(speaker.guess) : null, sure: speaker.sure };
  });
  const ids = new Set(speakers.map((speaker) => speaker.id));
  if (ids.size !== speakers.length) fail("failed", "The voice service returned duplicate labels.");
  const segments: Segment[] = value.segments.map((segment: Segment) => {
    if (!Number.isFinite(segment?.t0) || !Number.isFinite(segment.t1) || segment.t0 < 0 || segment.t1 < segment.t0
      || !ids.has(segment.speaker) || typeof segment.text !== "string") fail("failed", "The timed words couldn't be read.");
    return { t0: segment.t0, t1: segment.t1, speaker: segment.speaker, text: redact(segment.text), marked: segment.marked === true };
  });
  return { speakers, segments };
}
export async function enrollVoice(abs: string, owner: string, signal?: AbortSignal) {
  const form = new FormData();
  form.append("owner", owner);
  form.append("sample", await openAsBlob(abs), basename(abs));
  await POST("/enroll", form, 120_000, false, signal);
  return { say: "I saved your voice." };
}

/** How long a home service's readiness check may take. */
export const PROBE_MS = 5_000;
export type Readiness = "up" | "busy" | "down" | "unsure";
/** Connection failures that say plainly nothing is there to take the audio: refused, no route, no such name, or no
 *  connection made in time. Anything after a connection (a gateway's 502 or 504, a reset, a slow answer) is unsure. */
const UNREACHABLE = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "EHOSTDOWN", "ENETDOWN", "EADDRNOTAVAIL", "ENOTFOUND",
  "EAI_AGAIN", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"]);
function unreachable(error: unknown) {
  const cause = (error as { cause?: { code?: unknown; errors?: { code?: unknown }[] } } | null)?.cause;
  if (!cause) return false;
  if (UNREACHABLE.has(String(cause.code))) return true;
  return Array.isArray(cause.errors) && cause.errors.length > 0 && cause.errors.every((one) => UNREACHABLE.has(String(one?.code)));
}
let probing: import("undici").Agent | undefined;
/** A quick look at a home service before a recording waits on it (GET <base>/health: the voice service answers
 *  `{ ok, busy }`, helios-whisper `{ ok, model }`). Down only on a clear connection failure (above), or when the
 *  recording's own deadline for home has passed. 409, or `busy: true`, is busy. Anything else (a gateway's 502 or 504,
 *  no such check, an odd answer, a slow one) says nothing, and the usual upload goes ahead: a busy home must never
 *  look down (build 10 review, 2026-12-02: a 504 in front of a busy service sent the audio to xAI). */
export async function readiness(base: string, within: AbortSignal): Promise<Readiness> {
  const limit = timeLimit(PROBE_MS, "The service didn't answer its check.");
  try {
    // Its own connection limit, inside the check's: a connection that can't be made is down, a slow answer isn't.
    const { Agent } = await import("undici");
    probing ??= new Agent({ connect: { timeout: PROBE_MS - 1_000 } });
    const init = { redirect: "manual", headers: { accept: "application/json" }, signal: AbortSignal.any([within, limit.signal]), dispatcher: probing } as const;
    const response = await fetch(`${base}/health`, init);
    if (response.status === 409) { void response.body?.cancel().catch(() => {}); return "busy"; }
    const value = await response.json().catch(() => null) as { ok?: unknown; busy?: unknown } | null;
    if (value?.busy === true) return "busy";
    return response.ok && value?.ok === true ? "up" : "unsure";
  } catch (error) {
    return within.aborted || unreachable(error) ? "down" : "unsure";
  } finally { limit.done(); }
}
