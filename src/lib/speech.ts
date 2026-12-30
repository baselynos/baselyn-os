// Voice mode's player (Settings → Crew and AI → Voice; the words are lib/speech-text.ts, the server is
// server/speech.ts): a Crew reply read aloud a piece at a time, each piece made by the local voice service on the LAN.
// The first piece plays while the next one is made, so the first words come about a quarter of a second after the press.
// One reply at a time across the OS: starting another, or Stop, ends the one playing. One <audio> element for all of it,
// unlocked by a tap: iPhone Safari plays only sound a page started from a tap, so prime() runs on the tap that sends a
// message, and the reply read aloud when it lands seconds later can still play.
import { spokenAs, type Pronunciation } from "./device/names.ts";
import type { DeviceVoice } from "./device/pack.ts";
import type { ReadAmount } from "./device/spoken.ts";
import { STOCK } from "./instance.ts";
import { useSyncExternalStore } from "react";
import { PREFS_KEY, allowOnlineReply, fallbackNotice, pieceSizes, secs, speakable, speechPieces, type SpeechStatus } from "./speech-text.ts";

export type Speaking = { id: string | null; state: "idle" | "loading" | "playing" };
const IDLE: Speaking = { id: null, state: "idle" };
// 0.17 s of silence (ffmpeg anullsrc, 24 kHz mono, 32 kbps): what a tap plays to unlock the element
export const SILENT = "data:audio/mpeg;base64,//NExAAAAANIAAAAAExBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExFMAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKYAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NExKwAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NExKwAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV";

let el: HTMLAudioElement | null = null;
let now: Speaking = IDLE;
let gen = 0; // bumps on every start and stop: anything from an older run lets go
let ctrl: AbortController | null = null;
let settle: (() => void) | null = null; // ends the piece playing now (stop)
const subs = new Set<() => void>();
const set = (s: Speaking) => { now = s; subs.forEach((f) => f()); };
const audio = () => (el ??= Object.assign(new Audio(), { preload: "auto" }));

// The document Read Aloud player uses its own audio element for Pause/Resume. Keep playback exclusive with Crew.
let stopDocument: (() => void) | undefined;
export const speechBusy = () => now.state !== "idle" || !!stopDocument;
export function claimDocumentPlayback(stop: () => void): () => void {
  const previous = stopDocument;
  stopDocument = stop;
  previous?.();
  const crewWasIdle = now.state === "idle";
  stopSpeaking();
  if (crewWasIdle) subs.forEach((f) => f());
  return () => {
    if (stopDocument !== stop) return;
    stopDocument = undefined;
    subs.forEach((f) => f());
  };
}

/** Call from a tap (Send, Read aloud): lets the page play sound later on iPhone. Never interrupts a reply playing. */
export function prime() {
  if (speechBusy()) return;
  try { const a = audio(); a.src = SILENT; void a.play().catch(() => {}); } catch {}
}

/** Stop whatever is being read aloud (nothing playing: nothing happens). */
export function stopSpeaking(onlyId?: string) {
  if (onlyId && onlyId !== now.id) return;
  gen++;
  ctrl?.abort();
  ctrl = null;
  if (el && now.state !== "idle") { el.pause(); el.removeAttribute("src"); try { el.load(); } catch {} } // (idle: a prime() may be playing its silence; leave it)
  settle?.();
  settle = null;
  if (now.state !== "idle") set(IDLE);
}

function play(url: string, my: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const a = audio();
    const done = () => { a.onended = a.onerror = null; settle = null; resolve(); };
    settle = done;
    a.onended = done;
    a.onerror = () => { a.onended = a.onerror = null; settle = null; reject(new Error("the browser couldn't play the audio")); };
    a.src = url;
    a.play().then(() => { if (my === gen) set({ id: now.id, state: "playing" }); }, (e: any) => {
      if (my !== gen) return;
      a.onended = a.onerror = null; settle = null;
      reject(new Error(e?.name === "NotAllowedError" ? "The browser held the sound back. Press Read aloud to hear it." : `the browser couldn't play the audio (${e?.message ?? e})`));
    });
  });
}

// this person's pick and its numbers, asked again after a minute (piece sizes and the "waking up" note use them)
let info: { at: number; s: Promise<SpeechStatus | null> } | null = null;
export function speechInfo(fresh = false): Promise<SpeechStatus | null> {
  if (fresh || !info || Date.now() - info.at > 60_000) {
    info = { at: Date.now(), s: fetch("/os/api/speech").then((r) => (r.ok ? r.json() : null), () => null) };
  }
  return info.s;
}

/** Read a reply aloud (its markdown, as speech-text.ts `speakable` says it; `amount`: the main point or everything) in this person's voice. `id` names it for the
 *  buttons (useSpeaking). `notice` hears what the person should know: a voice waking up, or one with no room on the
 *  card that Heart read instead. Resolves when it's finished or stopped; rejects with a plain message when it can't. */
export async function speak(id: string, markdown: string, o: { literal?: boolean; amount?: ReadAmount; device?: DeviceVoice; names?: Pronunciation[]; notice?: (message: string) => void } = {}): Promise<void> {
  stopDocument?.();
  stopSpeaking();
  const my = ++gen;
  const c = (ctrl = new AbortController());
  set({ id, state: "loading" });
  const st = o.device ? null : await speechInfo();
  if (my !== gen) return;
  const v = st?.voices.find((x) => x.id === st.voice);
  const words = o.literal ? markdown : speakable(markdown, o.amount);
  const pieces = o.device ? speechPieces(spokenAs(words, o.names, STOCK), 56, 104) : speechPieces(words, ...pieceSizes(v));
  if (!pieces.length) { set(IDLE); return; }
  if (v && v.status === "asleep" && v.engine !== "kokoro" && (v.stats.wake_s ?? 0) >= 3) o.notice?.(`Waking ${v.name} up: about ${secs(v.stats.wake_s!)}`);
  let told = false;
  const fetchPiece = async (text: string) => {
    if (o.device) {
      const { deviceAudio } = await import("./device/client.ts");
      return deviceAudio(o.device, text, c.signal);
    }
    // A suspended tab may not have received the storage event yet. Recheck
    // before *every* outbound piece, including the piece prefetched during play.
    if (!allowOnlineReply(localStorage.getItem(PREFS_KEY), id.endsWith(":auto"))) {
      throw new Error("Voice settings changed. Try again.");
    }
    const r = await fetch("/os/api/speech", { method: "POST", headers: { "content-type": "application/json" }, signal: c.signal, body: JSON.stringify({ text }) });
    if (!r.ok) { const d: any = await r.json().catch(() => null); throw new Error(d?.error ?? `HTTP ${r.status}`); }
    const fb = r.headers.get("x-fallback");
    if (fb && !told && my === gen) {
      told = true;
      const asked = st?.voices.find((x) => x.id === r.headers.get("x-voice-asked"))?.name ?? "That voice";
      const reader = st?.voices.find((x) => x.id === r.headers.get("x-voice"))?.name ?? (fb === "no-room" ? "Heart" : "the home voice");
      o.notice?.(fallbackNotice(fb, asked, reader));
      info = null; // its status changed: ask again next time
    }
    return URL.createObjectURL(await r.blob());
  };
  try {
    let next: Promise<string> | null = fetchPiece(pieces[0]);
    for (let i = 0; i < pieces.length && next; i++) {
      const url = await next;
      if (my !== gen) { URL.revokeObjectURL(url); return; }
      next = i + 1 < pieces.length ? fetchPiece(pieces[i + 1]) : null; // the next piece is made while this one plays
      next?.catch(() => {}); // (its failure is reported when its turn comes)
      let played = false;
      try { await play(url, my); played = true; }
      finally {
        URL.revokeObjectURL(url);
        if (!played || my !== gen) void next?.then((unused) => URL.revokeObjectURL(unused), () => {});
      }
      if (my !== gen) return;
    }
  } catch (e: any) {
    if (my !== gen || e?.name === "AbortError") return;
    stopSpeaking();
    throw e;
  }
  if (my === gen) { ctrl = null; set(IDLE); info = null; }
}

/** Play a voice's sample (the service's ~25 s script) as `sample:<voice>` for the buttons. */
export async function playSample(voice: string, local = false): Promise<void> {
  stopDocument?.();
  stopSpeaking();
  const my = ++gen;
  const c = (ctrl = new AbortController());
  if (local) prime();
  const id = local ? `offline-sample:${voice}` : `sample:${voice}`;
  set({ id, state: "loading" });
  try {
    const r = await fetch(local ? `/voices/${encodeURIComponent(voice)}.mp3` : `/os/api/speech/sample/${encodeURIComponent(voice)}`, { signal: c.signal });
    if (!r.ok) { const d: any = await r.json().catch(() => null); throw new Error(d?.error ?? `HTTP ${r.status}`); }
    const url = URL.createObjectURL(await r.blob());
    if (my !== gen) { URL.revokeObjectURL(url); return; }
    try { await play(url, my); } finally { URL.revokeObjectURL(url); }
  } catch (e: any) {
    if (my !== gen || e?.name === "AbortError") return;
    stopSpeaking();
    throw e;
  }
  if (my === gen) { ctrl = null; set(IDLE); }
}

/** What's being read aloud now, for the buttons: re-renders when it starts, plays, or stops. */
export function useSpeaking(): Speaking {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => now, () => IDLE);
}
