// Voice mode's words (src/lib/speech.ts plays them; server/speech.ts sends them to the local voice service): a Crew reply
// as it should sound, and cut into pieces so the first one plays while the next is being made. Pure: no DOM, no React,
// so the tests import it.
import { READ_AMOUNT, spokenReply, type ReadAmount } from "./device/spoken.ts";

/** Settings → Crew and AI → Voice, kept in this browser (lib/store.tsx Prefs). Off until the owner turns it on:
 *  off, no read-aloud button and no mic anywhere. "button": a Read aloud button on each reply and a mic in the Crew
 *  message box. "auto": that, and each reply in the chat on screen is read aloud when it finishes. `readAmount`: the main point of a reply, or everything. Which voice reads
 *  (and how fast) is the person's pick, kept on the server (server/speech.ts), so every device of theirs uses it. */
export const PREFS_KEY = "bwos.prefs.v1";
export type VoiceMode = "off" | "button" | "auto";
export type VoicePrefs = { voiceMode: VoiceMode; readAmount: ReadAmount; deviceVoice?: import("./device/pack.ts").DeviceVoice };
/** Rechecked for each online piece, even before another tab's event arrives. */
export function allowOnlineReply(raw: string | null, automatic: boolean) {
  if (!raw) return false;
  try {
    const value = JSON.parse(raw);
    return !value.deviceVoice && (value.voiceMode === "auto" || (!automatic && value.voiceMode === "button"));
  } catch { return false; }
}
export const VOICE_DEFAULTS: VoicePrefs = { voiceMode: "off", readAmount: READ_AMOUNT };
export const VOICE_SPEEDS = [0.9, 1, 1.1, 1.25] as const;
/** xAI's voices (server/speech-xai.ts): their engine id, and the line Settings shows above their group. */
export const XAI = "xai";
export const XAI_NOTE = "These voices send the words to xAI on your Grok sign-in. The home voices stay in the house.";
/** What the person is told when another voice read part of a reply (the server's X-Fallback): `asked` is the voice they
 *  picked, `reader` the one that read it instead (names, never ids). */
export function fallbackNotice(fallback: string, asked: string, reader: string): string {
  if (fallback === "no-room") return `${asked} has no room on the graphics card right now, so ${reader} is reading`;
  if (fallback === "xai-signin") return `xAI isn't signed in right now, so ${reader} is reading. Sign in again in Settings → Sign-ins.`;
  if (fallback === "xai-away") return `xAI didn't answer, so ${reader} is reading`;
  return `${asked} couldn't start, so ${reader} is reading`;
}

// ── the voices and their numbers (GET /os/api/speech), in plain words ─────────────────────────────────────────────
export type VoiceStatus = "ready" | "asleep" | "no-room" | "off";
export type VoiceStats = { wake_s: number | null; first_s: number | null; x_realtime: number | null; vram_mb: number | null; device: string; measured: string | null };
export type VoiceRow = {
  id: string; name: string; engine: string; engineLabel: string; accent: string; gender: string; grade: string; note: string;
  license: string; status: VoiceStatus; speedOk: boolean; sample: boolean; stats: VoiceStats;
  featured?: boolean; alwaysOn?: boolean; // on the picker's shortlist; never sleeps (Kokoro, and Phonon on the CPU)
};
export type EngineRow = { id: string; label: string; license: string; device: string; needMb: number; status: VoiceStatus; note: string };
export type SpeechStatus = {
  on: boolean; ok: boolean; voices: VoiceRow[]; engines: EngineRow[]; featured?: string[]; voice: string; error: string | null;
  pick: { voice: string; speed: number } | null; defaultVoice: string;
};

/** "0.1 s", "2.6 s", "12 s" */
export function secs(s: number): string {
  if (s < 10) return `${Math.max(0.1, Math.round(s * 10) / 10)} s`;
  return `${Math.round(s)} s`;
}
const always = (v: VoiceRow) => !!v.alwaysOn || v.engine === "kokoro"; // an engine that never sleeps
/** How long, at worst, before the first sound: waking (if it sleeps) and then starting to talk. */
export function wait(v: VoiceRow): number {
  const first = v.stats.first_s ?? 1, wake = always(v) || v.status === "ready" ? 0 : v.stats.wake_s ?? 30;
  return v.status === "no-room" || v.status === "off" ? 1e6 + first : wake + first;
}
/** The one line on a voice's row: "fast", "starts in 1.4 s", "wakes in ~8 s", "no room right now", "not installed". */
export function summary(v: VoiceRow): string {
  if (v.engine === XAI && v.status === "off") return "xAI isn't signed in";
  if (v.status === "off") return "not installed";
  if (v.status === "no-room") return "no room on the card right now";
  const first = v.stats.first_s;
  if (v.status === "asleep" && !always(v) && (v.stats.wake_s ?? 0) >= 3) return `wakes in ~${secs(v.stats.wake_s!)}`;
  if (first === null) return v.status === "ready" ? "ready" : "wakes on first use";
  return first <= 0.5 ? "fast" : `starts in ${secs(first)}`;
}
/** The numbers behind the stats button, as label and words. */
export function statLines(v: VoiceRow): { label: string; value: string }[] {
  const s = v.stats;
  if (v.engine === XAI) return [
    { label: "Right now", value: v.status === "off" ? "xAI isn't signed in on this OS: the home voice reads instead until it is" : "Ready on your Grok sign-in" },
    { label: "Where it runs", value: "On xAI's servers: the words of each reply go to xAI to be read" },
    { label: "First sound", value: s.first_s !== null ? `About ${secs(s.first_s)} for each piece, lately` : "Not measured yet" },
    { label: "If xAI doesn't answer", value: "The home voice reads that part instead, and you're told" },
    { label: "License", value: v.license || "Not stated" },
  ];
  const now = { ready: "Ready", asleep: "Asleep: wakes when it's first asked to read", "no-room": "Asleep, and the graphics card has no room for it right now: Heart reads instead until there is", off: "Not installed on the voice service" }[v.status];
  const mem = s.device === "cpu" ? "None: it runs on the processor"
    : s.vram_mb ? `${(s.vram_mb / 1024).toFixed(1)} GB of the card's 16 GB${always(v) ? " (always loaded)" : " while it's awake"}` : "Not measured yet";
  return [
    { label: "Right now", value: now },
    { label: "Wake-up", value: always(v) ? "Never sleeps" : s.wake_s !== null ? `About ${secs(s.wake_s)}, the first time after a few idle minutes` : "Not measured yet" },
    { label: "First sound", value: s.first_s !== null ? `Starts talking in ${secs(s.first_s)}${always(v) ? "" : " once it's awake"}` : "Not measured yet" },
    { label: "Speed", value: s.x_realtime !== null ? `${s.x_realtime >= 10 ? Math.round(s.x_realtime) : s.x_realtime}× real time: a minute of speech in ${secs(60 / s.x_realtime)}` : "Not measured yet" },
    { label: "Graphics memory", value: mem },
    { label: "License", value: v.license || "Not stated" },
    { label: "Measured", value: s.measured ? s.measured.replace("T", " ").replace(/([+-]\d\d:\d\d|Z)$/, "") : "Not yet" },
  ];
}
export type VoiceGroup = { engine: string; label: string; line: string; voices: VoiceRow[] };
/** The voices a picker shows, by engine. With a shortlist (the service's featured.json): only those, in its order, the
 *  engines in the order their first voice comes, and the person's pick too if it's off the list (it goes last in its
 *  engine). Without one: every voice, the engines fastest first (what it takes to hear the first word, waking included). */
export function voiceGroups(all: VoiceRow[], featured: string[] = [], keep = ""): VoiceGroup[] {
  // xAI's voices (on the owner's sign-in) are their own group under the home ones, in xAI's order, never on the shortlist
  const xai = all.filter((v) => v.engine === XAI), voices = all.filter((v) => v.engine !== XAI);
  const tail: VoiceGroup[] = xai.length ? [{ engine: XAI, label: xai[0].engineLabel || "xAI", voices: xai,
    line: xai.every((v) => v.status === "off") ? "xAI isn't signed in right now" : `on your Grok sign-in${xai[0].stats.first_s !== null ? `, starts talking in about ${secs(xai[0].stats.first_s)}` : ""}` }] : [];
  return [...homeGroups(voices, featured, keep), ...tail];
}
function homeGroups(voices: VoiceRow[], featured: string[], keep: string): VoiceGroup[] {
  const order = new Map(featured.map((id, i) => [id, i]));
  const shown = order.size ? voices.filter((v) => order.has(v.id) || v.id === keep).sort((a, b) => (order.get(a.id) ?? 1e6) - (order.get(b.id) ?? 1e6)) : voices;
  const by = new Map<string, VoiceRow[]>();
  for (const v of shown) by.set(v.engine, [...(by.get(v.engine) ?? []), v]);
  const typical = (list: VoiceRow[]) => Math.min(...list.map(wait));
  const engines = order.size ? [...by.entries()] : [...by.entries()].sort((a, b) => typical(a[1]) - typical(b[1]));
  return engines.map(([engine, list]) => {
    const v = list[0], firsts = list.map((x) => x.stats.first_s).filter((x): x is number => x !== null).sort((a, b) => a - b);
    const first = firsts.length ? firsts[Math.floor(firsts.length / 2)] : null;
    const then = first !== null ? `starts talking in ${secs(first)}` : "";
    const line = v.status === "off" ? "not installed"
      : v.status === "no-room" ? `needs ${((v.stats.vram_mb ?? 0) / 1024).toFixed(1)} GB of the card, which isn't free right now`
      : always(v) ? `always ready${then ? `, ${then}` : ""}`
      : v.status === "ready" ? `awake now${then ? `, ${then}` : ""}`
      : `wakes in about ${secs(v.stats.wake_s ?? 30)} on first use${then ? `, then ${then}` : ""}`;
    return { engine, label: v.engineLabel || engine, line, voices: list };
  });
}
/** Piece sizes for a voice: a slow engine gets a short first piece, so the first words don't wait for a long one. */
export function pieceSizes(v: VoiceRow | undefined): [number, number] {
  // an xAI voice: each piece is a round trip to xAI (a few seconds, AGENTS.md §6ac), so a short first piece
  if (v?.engine === XAI) return [120, 320];
  const x = v?.stats.x_realtime ?? 50;
  // 2 to 10 times real time: the next piece has to be made while this one plays, so it's no more than about twice as long
  return x >= 10 ? [220, 600] : x >= 2 ? [130, 250] : [80, 200];
}

/** A reply's words as they should be heard (device/spoken.ts, the app's copy is the same): the main point of it, or all
 *  of it, with code, a page or a table named instead of read. */
export const speakable = (md: string, amount: ReadAmount = "all"): string => spokenReply(md, amount);

// a "sentence" that ends in one of these isn't one ("Mr. Smith", "St. Croix", "U.S. Army"): it joins the next
const ABBR = /(?:\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|Mt|Ft|vs|etc|e\.g|i\.e|Inc|Co|Corp|Ltd|No|Ave|Blvd|Rd|approx|Sgt|Cpl|Pvt|Capt|Lt|Col|Gen)\.|\b[A-Z]\.)$/;

/** Sentences (and lines), in order. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/(?<=[.!?…]["')\]”’]?)\s+|\n+/)) {
    const s = raw.trim();
    if (!s) continue;
    if (out.length && ABBR.test(out[out.length - 1])) out[out.length - 1] += ` ${s}`;
    else out.push(s);
  }
  return out;
}

/** The pieces a reply is sent in: the first short (it's what the owner waits for), the rest longer (fewer requests, and
 *  the voice flows better over a few sentences). Every word is in exactly one piece, in order; none is over `restMax`. */
export function speechPieces(text: string, firstMax = 220, restMax = 600): string[] {
  const out: string[] = [];
  let cur = "";
  const lim = () => (out.length ? restMax : firstMax); // the first piece is held to firstMax while it's being built
  for (let s of sentences(text)) {
    // one long sentence: cut at a comma, else a space (a piece being built goes first, so the cut is a later piece's)
    while (s.length > (out.length || cur ? restMax : firstMax)) {
      const l = out.length || cur ? restMax : firstMax;
      let cut = Math.max(s.lastIndexOf(", ", l), s.lastIndexOf("; ", l));
      if (cut > 40) cut += 1;
      else { const sp = s.lastIndexOf(" ", l); cut = sp > 40 ? sp : l; }
      if (cur) { out.push(cur); cur = ""; }
      out.push(s.slice(0, cut).trim());
      s = s.slice(cut).trim();
    }
    if (!s) continue;
    if (!/[.!?…:;,"')\]”’]$/.test(s)) s += "."; // a line on its own (a quote, a cell) is said as one
    if (cur && cur.length + 1 + s.length > lim()) { out.push(cur); cur = s; }
    else cur = cur ? `${cur} ${s}` : s;
    if (!out.length && cur.length >= 60) { out.push(cur); cur = ""; } // the first piece goes as soon as it's a real sentence
  }
  if (cur) out.push(cur);
  return out;
}
