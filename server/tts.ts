// Studio → Voice: text to speech through xAI (the same provider Hermes uses for the crew's voice replies).
// POST https://api.x.ai/v1/tts { text, voice_id, language, speed, output_format } → audio bytes; voices from
// GET /v1/tts/voices. Inline tags like [pause] [laugh] and <whisper>…</whisper> pass straight through.
// Which credential: where this OS has the owner's xAI sign-in through Hermes (studio.video.xai, §6s), that sign-in and
// NEVER the API key: server/xai-voice.py, run like Studio →
// Video's helper. Only an OS without that sign-in uses the key (XAI_API_KEY in the OS env, priced per character).
// The crew speaks on the sign-in only (agent actions voice.speak / voice.list), inside a day's characters (below).
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { config, DATA, ROOT } from "./config.ts";
import { fileDay, standardName } from "../src/lib/names.ts"; // YYYY-MM-DD_<what>__<who>.<ext>, the NAS's filing rule
import * as library from "./library.ts";
import * as projects from "./projects.ts";
import { notify, SLOW_MS } from "./notify.ts";
import { OWNER } from "./instance.ts";
import { xai } from "./video.ts";
import { observe } from "./signin-watch.ts";
import { childEnv, secret } from "./child-env.ts";

export class TtsError extends Error {
  code: number; refused: boolean;
  constructor(code: number, m: string, refused = false) { super(m); this.code = code; this.refused = refused; }
}
/** Where a call with the xAI key goes (fix pass 2, F): xAI's own https address. A stand-in (BWOS_XAI_API) only under the
 *  test runner (NODE_ENV=test), so a setting on a real OS can never send the key anywhere else. */
export const xaiBase = (nodeEnv = process.env.NODE_ENV, standIn = process.env.BWOS_XAI_API) =>
  nodeEnv === "test" && standIn ? standIn : "https://api.x.ai/v1";
const API = xaiBase();
// what goes wrong on the key, in the OS's own fixed words: xAI's reply (its status text, its error body) never reaches
// the page, a log or a notice
const KEY_REFUSED = "xAI didn't accept the key. Nothing was saved.";
const key = () => secret("XAI_API_KEY") ?? "";
export const MAX_CHARS = 20_000; // xAI allows 60k; this keeps one click from being an expensive surprise
export const USD_PER_CHAR = 15 / 1_000_000; // xAI TTS: $15 per 1M characters (checked 2026-09-28)
const LANGS = ["auto", "en", "es-MX", "es-ES", "fr", "de", "it", "pt-BR", "pt-PT", "ja", "ko", "zh", "hi", "ar-EG", "ar-SA", "ar-AE", "bn", "id", "ru", "tr", "vi"];
type Format = { codec: string; ext: string; type: string; extra: Record<string, number> };
const FORMATS: Record<string, Format> = {
  mp3: { codec: "mp3", ext: "mp3", type: "audio/mpeg", extra: { sample_rate: 44100, bit_rate: 192000 } },
  wav: { codec: "wav", ext: "wav", type: "audio/wav", extra: { sample_rate: 48000 } },
};

// the sign-in (the helper, in Hermes' Python) or, on an OS without one, the key
const signIn = () => { const X = xai(); return X && { ...X, helper: process.env.BWOS_XAI_VOICE_HELPER ?? join(ROOT, "server", "xai-voice.py") }; };
export const via = () => (signIn() ? "xai-oauth" : "key") as "xai-oauth" | "key";

let voicesCache: { at: number; list: { id: string; name: string }[] } | null = null;
export async function status() {
  const on = via(), usdPerChar = on === "key" ? USD_PER_CHAR : 0;
  if (on === "key" && !key()) return { ok: false, error: "No xAI key on this server (XAI_API_KEY)", via: on, voices: [], langs: LANGS, maxChars: MAX_CHARS, usdPerChar };
  try { return { ok: true, error: null, via: on, voices: await voices(), langs: LANGS, maxChars: MAX_CHARS, usdPerChar }; }
  catch (e: any) { return { ok: false, error: e.message, via: on, voices: [], langs: LANGS, maxChars: MAX_CHARS, usdPerChar }; }
}
async function voices() {
  if (voicesCache && Date.now() - voicesCache.at < 3600_000) return voicesCache.list;
  let list: { id: string; name: string }[];
  if (signIn()) list = (await helper("voices")).voices ?? [];
  else {
    const r = await fetch(`${API}/tts/voices`, { headers: { authorization: `Bearer ${key()}` }, redirect: "error", signal: AbortSignal.timeout(10_000) })
      .catch(() => { throw new TtsError(502, "Couldn't reach xAI for its voices. Try again."); });
    const d: any = await r.json().catch(() => null);
    if (!r.ok) throw new TtsError(502, r.status === 401 || r.status === 403 ? "xAI didn't accept the key." : "xAI didn't give its voices just now. Try again.");
    list = (d?.voices ?? []).filter((v: any) => typeof v?.voice_id === "string").map((v: any) => ({ id: String(v.voice_id), name: String(v.name ?? v.voice_id) }));
  }
  voicesCache = { at: Date.now(), list };
  return list;
}

// server/xai-voice.py in Hermes' Python with a bare environment (PATH, HOME, LANG): no key and no base-URL override can
// reach it. In tests the FAKE_XAI_* settings go along so the stand-in can be steered. What it says about the sign-in goes
// to signin-watch.ts (Settings → Sign-ins' xAI card, Command's "needs you"), as Studio → Video's runs do.
function helper(cmd: "voices" | "speak", input?: object): Promise<any> {
  const X = signIn();
  if (!X) return Promise.reject(new TtsError(503, "this OS has no xAI sign-in through Hermes (studio.video.xai)", true));
  return new Promise((resolve, reject) => {
    const env = childEnv({ bare: true, extra: { HOME: homedir() } }); // (in tests the FAKE_* settings go along: child-env.ts)
    const child = spawn(X.python, ["-I", "-B", X.helper, X.hermes, cmd], { env, stdio: ["pipe", "pipe", "pipe"], timeout: 240_000 });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    child.on("error", (e: any) => reject(new TtsError(503, e.code === "ENOENT" ? `Can't find Hermes' Python at ${X.python}` : `Couldn't start Hermes' Python: ${e.message}`, true)));
    child.on("close", (code) => {
      let d: any;
      try { d = JSON.parse(out.trim().split("\n").pop() ?? ""); } catch { return reject(new TtsError(502, `the xAI helper didn't answer (${(err.trim().split("\n").pop() || `exit ${code}`).slice(0, 160)})`)); }
      if (!d?.ok) {
        if (d?.signedIn === false) { observe("xai-oauth", false, String(d?.error ?? "signed out")); return reject(new TtsError(409, String(d?.error ?? "xAI isn't signed in on Hermes").slice(0, 300), true)); }
        // xAI turning down what was asked (a voice it doesn't have) is the asker's to fix; anything else is xAI's side
        return reject(new TtsError([400, 404, 422].includes(d?.status) ? 400 : 502, String(d?.error ?? "xAI refused").slice(0, 300), d?.refused !== false));
      }
      observe("xai-oauth", true);
      resolve(d);
    });
    child.stdin.end(input ? JSON.stringify(input) : "");
  });
}

const slug = (s: string) => s.toLowerCase().replace(/<[^>]+>|\[[^\]]+\]/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "voice";
const usd = (chars: number) => +(chars * USD_PER_CHAR).toFixed(4);

/** Speak `text`; the audio is saved into the Library (never over anything) and returned as its Library path. One that
 *  took a while raises a notification when it's done or fails (the page may well be in the background by then). */
export async function speak(input: any) {
  const t = Date.now(), what = String(input?.text ?? "").trim().replace(/\s+/g, " ");
  const tell = (ok: boolean, why = "") => Date.now() - t >= SLOW_MS && notify({
    category: "studio", title: ok ? "Voice ready" : "Voice failed", url: "/?studio=voice", key: `studio:voice:${t}`,
    body: `${what.length > 90 ? `${what.slice(0, 89)}…` : what}${ok ? "" : ` — ${why.slice(0, 100)}`}`,
  });
  try { const out = await say(input); tell(true); return out; } catch (e: any) { tell(false, String(e?.message ?? e)); throw e; }
}
async function say(input: any) {
  if (!signIn() && !key()) throw new TtsError(503, "No xAI key on this server (XAI_API_KEY)");
  const text = String(input?.text ?? "").trim();
  if (!text) throw new TtsError(400, "write something to say");
  if (text.length > MAX_CHARS) throw new TtsError(413, `that's ${text.length.toLocaleString()} characters — the limit here is ${MAX_CHARS.toLocaleString()}`);
  return take({
    text,
    voice: typeof input?.voice === "string" && /^[\w-]{1,64}$/.test(input.voice) ? input.voice : "eve",
    language: LANGS.includes(input?.language) ? input.language : "en",
    speed: Math.min(1.5, Math.max(0.7, Number(input?.speed) || 1)),
    fmt: FORMATS[input?.format] ?? FORMATS.mp3,
    folder: typeof input?.saveTo === "string" && input.saveTo.trim() ? input.saveTo.trim() : "Inbox/Studio/Voice",
    what: slug(text), who: "voice", agent: "studio",
  });
}

type Take = { text: string; voice: string; language: string; speed: number; fmt: Format; folder: string; what: string; who: string; agent: string };
// One take: xAI speaks, the audio is saved into the Library. An answer from xAI that isn't audio is a refusal
// (refused: nothing was made, so nothing was used); a timeout, a cut connection or an empty answer isn't, since
// xAI may have spoken it anyway.
async function take(o: Take) {
  const t = Date.now(), on = via();
  const audio = on === "xai-oauth" ? await signInAudio(o) : await keyAudio(o);
  const name = standardName(o.what, o.who, o.fmt.ext, fileDay(Date.now(), config.jot.timezone));
  const path = library.addGeneratedBuffer(audio, o.folder, name, { prompt: o.text.slice(0, 2000), preset: `voice:${o.voice}`, aspect: "", agent: o.agent, jobId: `tts-${t}`, createdAt: new Date().toISOString(), ...(on === "xai-oauth" ? { tool: "xAI (sign-in)" } : {}) });
  // on the sign-in nothing is billed per character (xAI publishes no allowance for it); on the key it's $15 per million
  return { path, bytes: audio.length, ms: Date.now() - t, chars: o.text.length, usd: on === "key" ? usd(o.text.length) : 0, via: on, voice: o.voice, language: o.language, type: o.fmt.type };
}
async function signInAudio(o: Take) {
  const dir = mkdtempSync(join(tmpdir(), "bwos-voice-"));
  try {
    const file = join(dir, `take.${o.fmt.ext}`);
    await helper("speak", { text: o.text, voice: o.voice, language: o.language, speed: o.speed, format: { codec: o.fmt.codec, ...o.fmt.extra }, out: file });
    return readFileSync(file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
async function keyAudio(o: Take) {
  const r = await fetch(`${API}/tts`, {
    method: "POST", headers: { authorization: `Bearer ${key()}`, "content-type": "application/json" },
    body: JSON.stringify({ text: o.text, voice_id: o.voice, language: o.language, speed: o.speed, output_format: { codec: o.fmt.codec, ...o.fmt.extra } }),
    redirect: "error", signal: AbortSignal.timeout(180_000),
  }).catch((e: any) => {
    // never reached xAI (it's down, or the name doesn't resolve): nothing was spoken
    const unreached = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(e?.cause?.code);
    throw new TtsError(502, e?.name === "TimeoutError" ? "xAI didn't answer in 3 minutes" : "Couldn't reach xAI. Nothing was saved. Try again.", unreached);
  });
  if (!r.ok) {
    await r.body?.cancel().catch(() => {});
    if (r.status === 401 || r.status === 403) throw new TtsError(502, KEY_REFUSED, true);
    throw new TtsError(r.status === 400 || r.status === 422 ? 400 : 502, r.status === 400 || r.status === 422 ? "xAI turned this take down. Nothing was saved." : "xAI couldn't speak it just now. Nothing was saved. Try again.", true);
  }
  const audio = Buffer.from(await r.arrayBuffer());
  if (audio.length < 64) throw new TtsError(502, "xAI sent back no audio");
  return audio;
}

// ── The crew's takes (agent actions voice.speak / voice.list) ───────────────────────────────────────────────────────
// Agents speak on the owner's xAI sign-in only, never the API key, with the same voices, filed as their own:
// YYYY-MM-DD_<what>__<agent>.mp3 in their inbox (Inbox/<Agent>/), a folder they name, or a project's Assets/Voice, with
// the text, voice and agent in the Library like the owner's takes. xAI publishes no allowance for the sign-in, so a
// day's characters per agent and for the whole crew (studio.voiceAgents.agentDaily / crewDaily, defaults 30,000 /
// 100,000, in the owner's time zone) are counted before xAI is asked, so two takes at once can't both slip under and
// one agent can't use the sign-in up. They're kept in data/studio-crew-voice.json (a restart doesn't reset them) with
// the recent takes. A take xAI refused gives its characters back; one that timed out keeps them (xAI may have spoken
// it). The owner's own takes aren't counted, and the crew's never ping him.
const CREW_FILE = join(DATA, "studio-crew-voice.json");
const CREW_TAKES = 200; // the recent takes kept, all agents together
type CrewTake = { at: string; by: string; path: string; chars: number; usd: number; voice: string; language: string };
type CrewVoice = { day: string; by: Record<string, number>; takes: CrewTake[] };
let crew: CrewVoice = (() => {
  try {
    const d = JSON.parse(readFileSync(CREW_FILE, "utf8"));
    if (typeof d?.day === "string" && d.by && typeof d.by === "object") return { day: d.day, by: d.by, takes: Array.isArray(d.takes) ? d.takes : [] };
  } catch {}
  return { day: "", by: {}, takes: [] };
})();
const today = () => fileDay(Date.now(), config.jot.timezone);
function crewCounts() {
  if (crew.day !== today()) crew = { day: today(), by: {}, takes: crew.takes };
  return crew;
}
function crewSave() {
  try { writeFileSync(CREW_FILE, JSON.stringify(crew)); } catch (e: any) { console.error(`bwos: couldn't save the crew's voice count (${e.message})`); }
}
function crewAdd(agent: string, chars: number) {
  const c = crewCounts();
  c.by[agent] = Math.max(0, (c.by[agent] ?? 0) + chars);
  if (!c.by[agent]) delete c.by[agent];
  crewSave();
}
const n = (x: number) => x.toLocaleString("en-US");
const Agent = (a: string) => a.charAt(0).toUpperCase() + a.slice(1);

/** Where the crew stands today: characters spoken, each against its cap, and what's left for you. */
export function crewToday(agent: string) {
  const v = config.studio.voiceAgents, c = crewCounts();
  const you = c.by[agent] ?? 0, all = Object.values(c.by).reduce((s, x) => s + x, 0);
  return {
    day: c.day, you, yourCap: v.agentDaily, crew: all, crewCap: v.crewDaily, left: Math.max(0, Math.min(v.agentDaily - you, v.crewDaily - all)),
    maxPerTake: MAX_CHARS, usdPerChar: USD_PER_CHAR, timezone: config.jot.timezone,
  };
}

/** voice.list: xAI's voices and languages, today's count, and your recent takes (newest first). */
export async function agentList(agent: string) {
  const st = await status();
  return {
    status: { ok: st.ok, error: st.ok ? null : st.error, voices: st.voices, langs: st.langs },
    today: crewToday(agent),
    takes: crew.takes.filter((t) => t.by === agent).slice(-30).reverse(),
  };
}

/** voice.speak: one take for an agent, counted against the day's characters. */
export async function agentSpeak(input: any, agent: string) {
  const caps = config.studio.voiceAgents;
  if (!caps.agentDaily || !caps.crewDaily) throw new TtsError(403, `the crew doesn't make voice takes on this OS (studio.voiceAgents.agentDaily / crewDaily is 0); ask ${OWNER}`);
  if (!signIn()) throw new TtsError(503, `this OS has no xAI sign-in through Hermes (studio.video.xai), and the crew never speaks on the xAI API key; ask ${OWNER}`);
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  if (!text) throw new TtsError(400, "say what to speak: text (the CLI reads a file with --text @narration.txt)");
  if (text.length > MAX_CHARS) throw new TtsError(413, `that's ${n(text.length)} characters; one take is ${n(MAX_CHARS)} at most, so split it`);
  const voice = input?.voice === undefined || input.voice === "" ? "eve" : String(input.voice).trim();
  if (!/^[\w-]{1,64}$/.test(voice)) throw new TtsError(400, "voice is a voice id like eve (voice.list has them)");
  const language = input?.language === undefined || input.language === "" ? "en" : String(input.language).trim();
  if (!LANGS.includes(language)) throw new TtsError(400, `language is one of ${LANGS.join(", ")}`);
  const speed = input?.speed === undefined || input.speed === "" ? 1 : Number(input.speed);
  if (!(speed >= 0.7 && speed <= 1.5)) throw new TtsError(400, "speed is 0.7 to 1.5 (1 is normal)");
  const format = input?.format === undefined || input.format === "" ? "mp3" : String(input.format).toLowerCase();
  if (!FORMATS[format]) throw new TtsError(400, `format is ${Object.keys(FORMATS).join(" or ")}`);
  const named = typeof input?.name === "string" ? slug(input.name.trim().replace(/\.(mp3|wav)$/i, "")) : "";
  let folder = typeof input?.folder === "string" && input.folder.trim() ? input.folder.trim().replace(/^\/+|\/+$/g, "") : "";
  if (!folder && input?.project !== undefined && input.project !== null && input.project !== "") {
    const s = String(input.project).trim();
    const p = projects.resolveRef(s);
    const away = p ? null : projects.absent(s);
    if (away) throw new TtsError(503, away.message);
    if (!p) throw new TtsError(400, `there's no project "${s}" (projects.list has them)`);
    folder = `~${p.id}/Voice`;
  }
  folder ||= `Inbox/${Agent(agent)}`;
  // a folder the take can't be saved into is refused before xAI is paid to speak it
  try { library.writableFolder(folder); } catch (e: any) { throw new TtsError(400, `can't save into "${folder}" (${e.message}): pick a Library folder (library.list) or a project`); }
  // the day's characters, counted before xAI is asked
  const t = crewToday(agent), chars = text.length;
  const wait = `the count starts over at midnight (${t.timezone}). Ask ${OWNER} if it can't wait.`;
  if (t.you + chars > t.yourCap) throw new TtsError(429, `that take is ${n(chars)} characters and you've used ${n(t.you)} of your ${n(t.yourCap)} voice characters for today; ${wait}`);
  if (t.crew + chars > t.crewCap) throw new TtsError(429, `that take is ${n(chars)} characters and the crew has used ${n(t.crew)} of its ${n(t.crewCap)} voice characters for today; ${wait}`);
  crewAdd(agent, chars);
  try {
    const out = await take({ text, voice, language, speed, fmt: FORMATS[format], folder, what: named || slug(text), who: agent, agent });
    crewCounts().takes.push({ at: new Date().toISOString(), by: agent, path: out.path, chars, usd: out.usd, voice, language });
    crew.takes = crew.takes.slice(-CREW_TAKES);
    crewSave();
    return { ...out, today: crewToday(agent) };
  } catch (e: any) {
    if (e instanceof TtsError && e.refused) { crewAdd(agent, -chars); e.message += ` (its ${n(chars)} characters weren't counted)`; }
    else Object.assign(e, { billed: chars, message: `${e?.message ?? e} (its ${n(chars)} characters stay counted: xAI may have spoken it)` });
    throw e;
  }
}

export { config };
