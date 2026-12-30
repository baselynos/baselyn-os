// Voice mode (Settings → Crew and AI → Voice, off until the owner turns it on in a browser): Crew replies read
// aloud by the local voice service on a GPU machine (voice-tts, deploy/voice-tts, config speech.url =
// http://192.168.50.205:8767), the speaking twin of the Whisper service dictation uses. It has several engines (Kokoro,
// always ready; Phonon; Orpheus; Chatterbox), each voice with a sample and its numbers (how long it takes to wake, to
// start talking, how fast, how much of the graphics card), which Settings shows so a person can pick: the service's
// shortlist (featured.json there), the rest staying reachable by id. The pick (voice
// and speed) is kept per person on this server (data/speech-picks.json), so every device of theirs reads in it.
// A voice whose engine has no room on the card right now is read in Kokoro Heart, and the answer says so.
// Where this OS has the owner's xAI sign-in through Hermes (studio.video.xai), xAI's voices are in the same list too
// (xai_eve…, server/speech-xai.ts): those send the words to xAI on that sign-in, never the API key.
// A piece xAI doesn't read (signed out, down, too slow, refused, sent back something that isn't audio, or every xAI
// helper already busy) is read in the home default voice and the answer says so (fallback "xai-signin" / "xai-away"),
// so nobody gets silence because xAI had a bad minute. Nothing the helper or xAI says reaches a log or a client.
// The home voices are on the LAN and free, and xAI's are on the owner's subscription, so unlike Studio → Voice (§6a)
// there's no cap and no per-character log. The owner's own, like dictation: a request carrying an agent key is refused
// (server/index.ts), and a caller's, a viewer's or a family sign-in's never reaches here (server/people.ts lists no route
// of this). The words go to the service that reads them (the home service; xAI only for an xAI voice) and the audio
// comes straight back; nothing is written, logged or kept but the pick (and an xAI voice's one sample, speech-xai.ts).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { config, DATA } from "./config.ts";
import * as xaiVoices from "./speech-xai.ts";

export const MAX_CHARS = 2_000; // one piece; the page never sends more than ~600 at once
const WAIT_MS = 180_000; // a sleeping engine wakes first (up to ~60 s for the biggest), then speaks
export const VOICE_ID = /^[a-z0-9]{2,6}_[a-z0-9-]{2,40}$/; // af_heart, ph_harper, or4_tara, cbt_own…
const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
const XAI_KINDS = new Set(["signin", "away", "refused", "busy"]); // speech-xai.ts XaiFail kinds that fall back

/** Whether this OS has a voice service at all (no url: Settings says so, and no read-aloud is ever offered). */
export const speechOn = () => !!config.speech.url;

export type VoiceStats = { wake_s: number | null; first_s: number | null; x_realtime: number | null; vram_mb: number | null; device: string; measured: string | null };
export type Voice = {
  id: string; name: string; engine: string; engineLabel: string; accent: string; gender: string; grade: string; note: string;
  license: string; status: "ready" | "asleep" | "no-room" | "off"; speedOk: boolean; sample: boolean; stats: VoiceStats;
  featured: boolean; alwaysOn: boolean; // on the picker's shortlist (the service's featured.json); never sleeps
};
export type Engine = { id: string; label: string; license: string; device: string; needMb: number; status: Voice["status"]; note: string };
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
const STATUS = new Set(["ready", "asleep", "no-room", "off"]);

let cache: { at: number; voices: Voice[]; engines: Engine[]; dflt: string; featured: string[] } | null = null;
async function get(path: string, signal?: AbortSignal): Promise<any> {
  const deadline = AbortSignal.timeout(5_000);
  const r = await fetch(`${config.speech.url}${path}`, { signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
const reason = (e: any) => (e?.name === "TimeoutError" ? "it didn't answer in time" : e?.cause?.code === "ECONNREFUSED" ? "nothing is listening there" : String(e?.cause?.code ?? e?.message ?? e));

/** The service's voices and engines (asked again after 10 s: an engine's ready / asleep changes as it's used). */
async function catalog(signal?: AbortSignal): Promise<NonNullable<typeof cache>> {
  if (cache && Date.now() - cache.at < 10_000) return cache;
  const v = await get("/voices", signal);
  const voices: Voice[] = (Array.isArray(v?.voices) ? v.voices : []).filter((x: any) => typeof x?.id === "string" && VOICE_ID.test(x.id)).map((x: any) => ({
    id: x.id, name: str(x.name, 80) || x.id, engine: str(x.engine, 40), engineLabel: str(x.engine_label, 80), accent: str(x.accent, 40), gender: str(x.gender, 20),
    grade: str(x.grade, 4), note: str(x.note, 200), license: str(x.license, 120), status: STATUS.has(x.status) ? x.status : "off", speedOk: !!x.speed_ok, sample: !!x.sample,
    featured: !!x.featured, alwaysOn: !!x.always_on,
    stats: { wake_s: num(x.stats?.wake_s), first_s: num(x.stats?.first_s), x_realtime: num(x.stats?.x_realtime), vram_mb: num(x.stats?.vram_mb), device: str(x.stats?.device, 10), measured: str(x.stats?.measured, 60) || null },
  }));
  const engines: Engine[] = (Array.isArray(v?.engines) ? v.engines : []).filter((x: any) => typeof x?.id === "string").map((x: any) => ({
    id: str(x.id, 40), label: str(x.label, 80), license: str(x.license, 120), device: str(x.device, 10), needMb: num(x.need_mb) ?? 0, status: STATUS.has(x.status) ? x.status : "off", note: str(x.note, 200),
  }));
  // the picker's shortlist, in its order (the service's featured.json): only ids it really lists
  const known = new Set(voices.map((x) => x.id));
  const featured = (Array.isArray(v?.featured) ? v.featured : []).filter((x: unknown): x is string => typeof x === "string" && known.has(x));
  cache = { at: Date.now(), voices, engines, featured, dflt: typeof v?.default === "string" && VOICE_ID.test(v.default) ? v.default : "af_heart" };
  return cache;
}

// ── each person's pick ───────────────────────────────────────────────────────────────────────────────────────────
export type Pick = { voice: string; speed: number };
const PICKS = () => join(DATA, "speech-picks.json");
const keyOf = (person: string) => person.toLowerCase().replace(/[^a-z0-9._-]/g, "_").slice(0, 60) || "owner";
function picks(): Record<string, Pick> {
  try { const d = JSON.parse(readFileSync(PICKS(), "utf8")); return d && typeof d === "object" ? d : {}; } catch { return {}; }
}
export function pickOf(person: string): Pick | null {
  const p = picks()[keyOf(person)];
  return p && VOICE_ID.test(p.voice) && Number.isFinite(p.speed) ? p : null;
}
export async function setPick(person: string, b: any, signal?: AbortSignal): Promise<Pick> {
  if (!speechOn()) throw fail(503, "No voice service is set up on this OS (speech.url).");
  const voice = typeof b?.voice === "string" ? b.voice : "";
  if (!VOICE_ID.test(voice)) throw fail(400, "that isn't a voice id (like af_heart)");
  const speed = b?.speed === undefined ? (pickOf(person)?.speed ?? 1) : Number(b.speed);
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) throw fail(400, "speed is 0.5 to 2");
  if (xaiVoices.isXai(voice)) {
    // an xAI voice: only with the sign-in here and the voice on xAI's list (xAI away: a well-formed id is kept)
    const ok = await xaiVoices.check(voice, signal);
    signal?.throwIfAborted();
    if (ok === "off") throw fail(400, "xAI voices aren't set up on this OS.");
    if (ok === "signin") throw fail(409, "xAI isn't signed in on this OS. Sign in again in Settings → Sign-ins, then pick it.");
    if (ok === "unknown") throw fail(400, "xAI doesn't have that voice any more.");
  } else {
    // a voice the service doesn't have is refused while it can say so; with the service away, a well-formed id is kept
    const c = await catalog(signal).catch(() => null);
    signal?.throwIfAborted();
    if (c && !c.voices.some((v) => v.id === voice)) throw fail(400, `the voice service has no voice ${voice}`);
  }
  const all = picks();
  all[keyOf(person)] = { voice, speed: Math.round(speed * 100) / 100 };
  mkdirSync(dirname(PICKS()), { recursive: true });
  writeFileSync(`${PICKS()}.tmp`, JSON.stringify(all, null, 1), { mode: 0o600 });
  renameSync(`${PICKS()}.tmp`, PICKS());
  return all[keyOf(person)];
}

/** GET /os/api/speech: is there a service, is it up, every voice with its numbers, and this person's pick. */
export async function status(person: string, signal?: AbortSignal) {
  const pick = pickOf(person);
  const base = { pick, defaultVoice: config.speech.voice || "af_heart" };
  if (!speechOn()) return { on: false, ok: false, voices: [] as Voice[], engines: [] as Engine[], featured: [] as string[], voice: "", device: null, error: null, ...base };
  // xAI's voices (only where the sign-in is set up) are asked for side by side with the home service, never after it,
  // and a slow or failed xAI list never holds up or breaks the home one (server/speech-xai.ts)
  const x = xaiVoices.listing(pick?.voice).catch(() => null);
  const withXai = async (voices: Voice[], engines: Engine[]) => {
    const xs = await x;
    return xs ? { voices: [...voices, ...xs.voices], engines: [...engines, xs.engine] } : { voices, engines };
  };
  try {
    const [h, c] = await Promise.all([get("/health", signal), catalog(signal)]);
    const ok = !!h?.ok;
    const dflt = config.speech.voice || c.dflt;
    return { on: true, ok, ...await withXai(c.voices, c.engines), featured: c.featured, voice: pick?.voice ?? dflt, device: typeof h?.device === "string" ? h.device : null,
      error: ok ? null : String(h?.error ?? (h?.loaded === false ? "the voice service is still starting" : "the voice service isn't ready")), ...base, defaultVoice: dflt };
  } catch (e: any) {
    return { on: true, ok: false, ...await withXai(cache?.voices ?? [], cache?.engines ?? []), featured: cache?.featured ?? [], voice: pick?.voice ?? base.defaultVoice, device: null,
      error: `The voice service didn't answer (${reason(e)}).`, ...base };
  }
}

/** POST /os/api/speech { text, voice?, speed? }: one piece of a reply, as MP3, in the voice asked for, else this person's
 *  pick, else the OS's default. `fallback` says when another voice read it: "no-room" (the service read it in Heart
 *  because that voice had no room), "xai-signin" or "xai-away" (an xAI voice: signed out, or xAI down, too slow or
 *  refusing that piece; read in the home default voice), with `asked`, the voice that was asked for. */
export type Spoken = { audio: Buffer; voice: string; asked: string | null; fallback: string | null; ms: number };
export async function speak(person: string, b: any, signal?: AbortSignal, maxBytes?: number): Promise<Spoken> {
  if (!speechOn()) throw fail(503, "No voice service is set up on this OS (speech.url).");
  const text = typeof b?.text === "string" ? b.text.trim() : "";
  if (!text) throw fail(400, "no text");
  if (text.length > MAX_CHARS) throw fail(413, `over ${MAX_CHARS.toLocaleString("en-US")} characters at once; send it a few sentences at a time`);
  const pick = pickOf(person);
  const voice = b?.voice === undefined || b?.voice === "" ? (pick?.voice ?? config.speech.voice) : b.voice;
  if (voice && (typeof voice !== "string" || !VOICE_ID.test(voice))) throw fail(400, "that isn't a voice id (like af_heart)");
  const speed = b?.speed === undefined ? (pick?.speed ?? 1) : Number(b.speed);
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) throw fail(400, "speed is 0.5 to 2");
  if (!xaiVoices.isXai(voice)) return home(text, voice, speed, signal, maxBytes);
  let why: "xai-signin" | "xai-away";
  try {
    const r = await xaiVoices.speak(voice, text, speed, signal, maxBytes);
    return { audio: r.audio, voice, asked: null, fallback: null, ms: r.ms };
  } catch (e: any) {
    if (signal?.aborted || e?.kind === "aborted") throw signal?.reason ?? Object.assign(new Error("stopped"), { name: "AbortError" });
    if (e?.kind === "too-big") throw fail(413, "Read this reply in smaller pieces.");
    why = e?.kind === "signin" ? "xai-signin" : "xai-away";
    // the kind (a fixed word) and xAI's numeric status at most: never the error's message, the helper's words or the text
    const kind = XAI_KINDS.has(e?.kind) ? e.kind : "error", status = Number.isInteger(e?.status) ? `, xAI said ${e.status}` : "";
    console.warn(`bwos: an xAI voice didn't read a piece (${kind}${status}), so the home voice did`);
  }
  // the home default voice reads it instead (not the person's pick: that's the xAI voice); if the home service is down
  // too, this fails plainly, in fixed words: the home service's own error can repeat the words it was sent
  let r: Spoken;
  try { r = await home(text, config.speech.voice, speed, signal, maxBytes); }
  catch (e: any) {
    if (signal?.aborted) throw signal.reason ?? e;
    if (e?.code === 413) throw fail(413, "Read this reply in smaller pieces.");
    throw fail(e?.code === 504 ? 504 : 502, "Neither xAI nor the home voice could read this piece. Try again in a minute.");
  }
  return { ...r, asked: voice, fallback: why };
}

// Never consult a pick, cloud voice, key or alternate engine. This private mode is opt-in per reply.
export async function privateHeart(text: string, signal: AbortSignal): Promise<Buffer> {
  try {
    const origin = new URL(config.speech.url);
    if (origin.origin !== config.speech.url || !/^https?:$/.test(origin.protocol) ||
        !/^(?:127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(origin.hostname) ||
        !text.trim() || text.length > 1800) throw Error();
    const result = await home(text, "af_heart", 1, AbortSignal.any([signal, AbortSignal.timeout(14_000)]), 2_000_000, true);
    if (!xaiVoices.isMp3(result.audio) || result.voice !== "af_heart" || result.fallback) throw Error();
    return result.audio;
  } catch {
    signal.throwIfAborted();
    throw fail(503, "Heart is unavailable. Read the reply in chat.");
  }
}

async function home(text: string, voice: string, speed: number, signal?: AbortSignal, maxBytes?: number, privateOnly = false): Promise<Spoken> {
  let r: Response;
  const deadline = AbortSignal.timeout(WAIT_MS);
  try {
    r = await fetch(`${config.speech.url}/speak`, {
      method: "POST", headers: { "content-type": "application/json" },
      ...(privateOnly ? { redirect: "error" as const } : {}),
      body: JSON.stringify({ text, ...(voice ? { voice } : {}), speed, format: "mp3" }), signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
  } catch (e: any) {
    throw fail(e?.name === "TimeoutError" ? 504 : 502, `The voice service didn't answer (${reason(e)}).`);
  }
  if (privateOnly && (r.status !== 200 || r.headers.get("x-voice") !== "af_heart" ||
      r.headers.has("x-fallback") || r.headers.has("x-voice-asked") ||
      r.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "audio/mpeg")) {
    await r.body?.cancel();
    throw fail(503, "Heart is unavailable.");
  }
  if (!r.ok) {
    const d: any = await r.json().catch(() => null);
    const why = String(d?.error ?? d?.detail ?? `HTTP ${r.status}`).slice(0, 200);
    // what was asked for (a voice it doesn't have) is the asker's to fix; anything else is the service's side
    throw fail(r.status === 400 || r.status === 413 ? 400 : 502, `The voice service: ${why}`);
  }
  let audio: Buffer;
  if (maxBytes === undefined) audio = Buffer.from(await r.arrayBuffer());
  else {
    const reader = r.body?.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) try {
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        size += next.value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw fail(413, "Read this reply in smaller pieces.");
        }
        chunks.push(next.value);
      }
    } finally { reader.releaseLock(); }
    audio = Buffer.concat(chunks, size);
  }
  if (!audio.length) throw fail(502, "The voice service sent back no audio.");
  cache = null; // an engine just woke (or was asked for): the next status reads it fresh
  const fallback = r.headers.get("x-fallback");
  return { audio, voice: r.headers.get("x-voice") ?? voice ?? "", asked: fallback ? r.headers.get("x-voice-asked") : null,
    fallback: fallback && /^[a-z-]{2,20}$/.test(fallback) ? fallback : null, ms: Number(r.headers.get("x-synth-ms")) || 0 };
}

/** GET /os/api/speech/sample/:voice: that voice reading the service's ~25 s sample script (MP3). An xAI voice has no
 *  sample on the service: its first ▶ has xAI read a short script, kept on disk (server/speech-xai.ts). */
export async function sample(voice: string): Promise<Buffer> {
  if (!speechOn()) throw fail(503, "No voice service is set up on this OS (speech.url).");
  if (!VOICE_ID.test(voice)) throw fail(400, "that isn't a voice id (like af_heart)");
  if (xaiVoices.isXai(voice)) return xaiVoices.sample(voice);
  let r: Response;
  try { r = await fetch(`${config.speech.url}/samples/${voice}.mp3`, { signal: AbortSignal.timeout(20_000) }); }
  catch (e: any) { throw fail(502, `The voice service didn't answer (${reason(e)}).`); }
  if (r.status === 404) throw fail(404, "no sample for that voice");
  if (!r.ok) throw fail(502, `The voice service: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export const _forTests = { reset: () => { cache = null; xaiVoices._forTests.reset(); }, picksFile: () => (existsSync(PICKS()) ? PICKS() : null) };
