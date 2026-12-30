// Voice mode's xAI voices (server/speech.ts): where this OS has the owner's xAI sign-in through Hermes (studio.video.xai,
// the one Studio → Voice and Video use, §6a/§6s), xAI's voices sit in the same list as the home voices, as ids
// `xai_<xAI's id>` (xai_eve). xAI for read-aloud on his subscription sign-in, never the API key, and
// he's fine with the words going to xAI. So these, unlike the home voices, send the words out of the house; Settings says
// so above the group. Same helper as Studio → Voice (server/xai-voice.py in Hermes' Python, bare environment, `voices`
// and `speak`), never XAI_API_KEY, even on an OS that has one. Nothing is saved to the Library and nothing counts against
// the crew's Studio → Voice caps: this is the owner's own read-aloud, like the home voices.
// When xAI is signed out, down, too slow or refuses a piece, speech.ts reads that piece in the home default voice and
// says so (`fallback`); this module only says what went wrong (XaiFail.kind). What a run says about the sign-in goes to
// signin-watch.ts, as Studio → Voice's do. An OS without the sign-in never starts the helper: no list, no waits, no log.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DATA, ROOT } from "./config.ts";
import { xai } from "./video.ts";
import { observe } from "./signin-watch.ts";
import { childEnv } from "./child-env.ts";

const PREFIX = "xai_";
const ENGINE = "xai";
const LABEL = "xAI (Grok)";
export const isXai = (voice: unknown): voice is string => typeof voice === "string" && voice.startsWith(PREFIX);
/** This OS has the owner's xAI sign-in set up (studio.video.xai). Signed in or not is the helper's to say. */
const xaiOn = () => !!xai();
const helperPath = () => process.env.BWOS_XAI_VOICE_HELPER ?? join(ROOT, "server", "xai-voice.py");

// xAI's speed range for /v1/tts is 0.7 to 1.5 (docs.x.ai text-to-speech guide, checked 2026-12-01); voice mode's
// choices (0.9 to 1.25) sit inside it, and a pick outside it is held to it.
const SPEED = [0.7, 1.5] as const;
// MP3 at 24 kHz / 64 kbps: both values on xAI's list; speech doesn't need Studio's 44.1 kHz / 192 kbps, and a piece
// comes back a third the size (the app line caps a piece at 4 MB).
const FORMAT = { codec: "mp3", sample_rate: 24000, bit_rate: 64000 };

/** How long one piece may take before the home voice reads it instead: 6 s plus 10 ms a character, 25 s at most. Measured
 *  on the live host with the real sign-in (2026-12-01): 26 characters 0.73 s, 240 characters 1.35 s, so this is several
 *  times what a healthy xAI needs. The phone line's relay gives a `speak` 65 s (bw-app home/src/os.ts methodTimeout), so a
 *  piece that waits out the full 25 s still leaves the home voice 40 s to read it inside that.
 *  BWOS_SPEECH_XAI_MS overrides the 6 s base (tests only). */
const limitMs = (chars: number) => Math.min(25_000, (Number(process.env.BWOS_SPEECH_XAI_MS) || 6_000) + 10 * chars);
// After xAI timed out, couldn't be reached or sent back something that isn't audio, the next pieces go straight to the
// home voice for a minute, so a long reply doesn't wait out the limit on every piece. A refusal (one piece xAI turned
// down) and a busy fallback (no free helper slot) don't count.
const REST_MS = () => Number(process.env.BWOS_SPEECH_XAI_REST_MS) || 60_000; // (the override: tests only)
let restUntil = 0;

// What a failure says is chosen by its kind alone: never the helper's words, its stderr, xAI's answer or the text being
// read (a refusal can echo the words, and these reach the server log, the sign-in watch and the page).
type Kind = "signin" | "away" | "refused" | "aborted" | "too-big" | "busy";
const SAY: Record<Kind, string> = {
  signin: "xAI isn't signed in on this OS. Sign in again in Settings → Sign-ins.",
  away: "xAI didn't answer.",
  refused: "xAI turned that piece down.",
  aborted: "stopped",
  "too-big": "Read this reply in smaller pieces.",
  busy: "xAI is already reading as much as it can at once.",
};
class XaiFail extends Error {
  kind: Kind;
  status: number | null; // xAI's HTTP status, when the helper gave a plain number (fine in a log line)
  constructor(kind: Kind, status?: unknown) { super(SAY[kind]); this.kind = kind; this.status = Number.isInteger(status) ? status as number : null; }
}

// At most HELPERS helper processes at once, counted across read-aloud pieces and samples (the voice list, one at a time,
// sits outside the count). A slot is held from spawn until the child has exited, whatever ended it: an answer, a
// failure, the time limit or the page stopping. None free: the caller is told "busy" at once, and nothing is started.
const HELPERS = 4;
let helpers = 0;

/** Whether `b` is MP3: an MPEG audio frame sync (not layer "reserved", so not ADTS AAC either) at the start, or right
 *  after an ID3 tag, with enough after it to hold some audio. Anything else (an empty file, a tag with no audio behind
 *  it, JSON, an error page) isn't audio. */
const MIN_MP3 = 256;
export function isMp3(b: Buffer): boolean {
  let at = 0;
  if (b.length >= 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) // "ID3": the audio starts after the tag (and its footer)
    at = 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f)) + (b[5] & 0x10 ? 10 : 0);
  if (b.length - at < MIN_MP3) return false;
  return b[at] === 0xff && (b[at + 1] & 0xe0) === 0xe0 && ((b[at + 1] >> 3) & 3) !== 1 && (b[at + 1] & 0x06) !== 0;
}

// One run of the helper, with a time limit and the caller's abort (both kill it). In tests the FAKE_* settings go along.
// `counted` runs take one of the HELPERS slots. The helper's stderr isn't even collected: nothing it says is kept.
function run(cmd: "voices" | "speak", input: object | undefined, o: { ms: number; signal?: AbortSignal; counted?: boolean }): Promise<any> {
  const X = xai();
  if (!X) return Promise.reject(new XaiFail("signin"));
  if (o.signal?.aborted) return Promise.reject(new XaiFail("aborted"));
  if (o.counted && helpers >= HELPERS) return Promise.reject(new XaiFail("busy"));
  return new Promise((resolve, reject) => {
    const env = childEnv({ bare: true, extra: { HOME: homedir() } }); // (in tests the FAKE_* settings go along: child-env.ts)
    if (o.counted) helpers++;
    let held = !!o.counted;
    const release = () => { if (held) { held = false; helpers--; } };
    const begin = () => spawn(X.python, ["-I", "-B", helperPath(), X.hermes, cmd], { env, stdio: ["pipe", "pipe", "ignore"] });
    let child: ReturnType<typeof begin>;
    try { child = begin(); }
    catch { release(); reject(new XaiFail("away")); return; } // (a path spawn won't take: nothing started, the slot goes back)
    child.once("exit", release);
    let out = "", done = false;
    const finish = (f: () => void) => { if (done) return; done = true; clearTimeout(timer); o.signal?.removeEventListener("abort", onAbort); f(); };
    const kill = () => { try { child.kill("SIGKILL"); } catch {} };
    const timer = setTimeout(() => finish(() => { kill(); reject(new XaiFail("away")); }), o.ms);
    const onAbort = () => finish(() => { kill(); reject(new XaiFail("aborted")); });
    o.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (d) => { if (out.length < 1_000_000) out += d; });
    child.stdin.on("error", () => {}); // a helper that died early: its close says why
    // never started (no Python there): no exit will come, so the slot goes back here
    child.on("error", () => { if (child.pid === undefined) release(); finish(() => reject(new XaiFail("away"))); });
    child.on("close", () => finish(() => {
      let d: any;
      try { d = JSON.parse(out.trim().split("\n").pop() ?? ""); }
      catch { return reject(new XaiFail("away")); }
      if (!d?.ok) {
        if (d?.signedIn === false) { observe("xai-oauth", false, SAY.signin); signedIn = false; return reject(new XaiFail("signin")); }
        // xAI turning down what was asked (a voice it doesn't have, words it won't say) vs. xAI's side failing
        return reject(new XaiFail([400, 404, 422].includes(d?.status) ? "refused" : "away", d?.status));
      }
      observe("xai-oauth", true);
      signedIn = true;
      resolve(d);
    }));
    child.stdin.end(input ? JSON.stringify(input) : "");
  });
}

// ── xAI's voices ─────────────────────────────────────────────────────────────────────────────────────────────────
// Kept an hour (xAI's list rarely changes); a failed ask is tried again after a minute, keeping the last good list.
// A status call never waits on it once there's a list (the old one answers, a fresh one is asked for behind it), and
// waits at most LIST_WAIT for the very first one, side by side with the home service's own answer.
type XVoice = { id: string; real: string; name: string };
const LIST_TTL = 3600_000, LIST_RETRY = 60_000, LIST_WAIT = 2_500, LIST_MS = 20_000, PICK_WAIT = 3_000;
let list: { at: number; ok: boolean; voices: XVoice[] } | null = null;
let pending: Promise<void> | null = null;
let signedIn: boolean | null = null; // what the last run said; null until one has
const mapId = (real: string) => `${PREFIX}${real.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40)}`;
const ID = /^[a-z0-9]{2,6}_[a-z0-9-]{2,40}$/; // speech.ts's VOICE_ID (not imported: speech.ts imports this module)

function refresh(): Promise<void> {
  pending ??= run("voices", undefined, { ms: LIST_MS }).then((d) => {
    const seen = new Set<string>(), voices: XVoice[] = [];
    for (const v of Array.isArray(d?.voices) ? d.voices : []) {
      const real = typeof v?.id === "string" ? v.id : "";
      if (!/^[\w.-]{1,64}$/.test(real)) continue; // (sent as JSON to the helper, never through a shell)
      const id = mapId(real);
      if (!ID.test(id) || seen.has(id)) continue;
      seen.add(id);
      voices.push({ id, real, name: typeof v?.name === "string" && v.name.trim() ? v.name.trim().slice(0, 80) : real });
    }
    list = { at: Date.now(), ok: true, voices };
  }, () => { list = { at: Date.now(), ok: false, voices: list?.voices ?? [] }; }).finally(() => { pending = null; });
  return pending;
}
/** xAI's voices as this OS last heard them (null: no sign-in set up here). `wait` caps how long a first ask may take. */
async function voices(wait = LIST_WAIT): Promise<XVoice[] | null> {
  if (!xaiOn()) return null;
  // signed out as far as the last run knows: asked again after a minute, so signing in again shows without a restart
  const fresh = list && Date.now() - list.at < (list.ok && signedIn !== false ? LIST_TTL : LIST_RETRY);
  if (!fresh) {
    const p = refresh();
    if (!list) await Promise.race([p, new Promise((r) => setTimeout(r, wait).unref())]);
  }
  return list?.voices ?? [];
}
const nameOf = (real: string) => real.charAt(0).toUpperCase() + real.slice(1);
/** xAI's own id for one of ours: from the list, else (no list yet) the id itself, which is how xAI's lowercase ids map. */
function realOf(id: string): string | null {
  const v = list?.voices.find((x) => x.id === id);
  if (v) return v.real;
  if (list?.ok) return null; // xAI listed its voices and this isn't one
  const s = id.slice(PREFIX.length);
  return /^[a-z0-9-]{2,40}$/.test(s) ? s : null;
}

// how long the last pieces took, request to bytes (shown as the voices' "first sound"); in memory only
const took: number[] = [];
const median = () => { if (!took.length) return null; const s = [...took].sort((a, b) => a - b); return Math.round(s[Math.floor(s.length / 2)] / 100) / 10; };
let measuredAt: string | null = null;

/** The rows speech.status() adds: xAI's voices and their engine, plus the person's pick if xAI no longer lists it. */
export async function listing(pick = "") {
  const vs = await voices();
  if (vs === null) return null;
  const status = signedIn === false ? "off" as const : "ready" as const;
  const row = (v: XVoice) => ({
    id: v.id, name: v.name, engine: ENGINE, engineLabel: LABEL, accent: "", gender: "", grade: "", note: "", license: "xAI's terms",
    status, speedOk: true, sample: status === "ready", featured: false, alwaysOn: true,
    stats: { wake_s: null, first_s: median(), x_realtime: null, vram_mb: null, device: "xai", measured: measuredAt },
  });
  const rows = vs.map(row);
  if (isXai(pick) && !rows.some((r) => r.id === pick)) { const real = pick.slice(PREFIX.length); rows.push({ ...row({ id: pick, real, name: nameOf(real) }), status: "off" as const, sample: false }); }
  return {
    voices: rows,
    engine: { id: ENGINE, label: LABEL, license: "xAI's terms", device: "xai", needMb: 0, status, note: "The words go to xAI on your Grok sign-in." },
  };
}

/** Whether a pick of `id` can be kept: "ok", "unknown" (xAI doesn't list it), "signin" (signed out), "off" (no sign-in
 *  set up here). With xAI unreachable, or slower than PICK_WAIT, a well-formed id is kept, as with the home voices. */
export async function check(id: string, signal?: AbortSignal): Promise<"ok" | "unknown" | "signin" | "off"> {
  if (!xaiOn()) return "off";
  // no list yet, or signed out at the last run (maybe signed in again since): ask xAI now, up to PICK_WAIT. The phone
  // line's relay gives a `voices.use` 5 s in all (bw-app home/src/os.ts), and xAI's list took 0.58 s on the live host.
  if (!list?.ok || signedIn === false) { await Promise.race([refresh(), new Promise((r) => setTimeout(r, PICK_WAIT).unref())]); signal?.throwIfAborted(); }
  if (signedIn === false) return "signin";
  if (list?.ok && !list.voices.some((v) => v.id === id)) return "unknown";
  return "ok";
}

/** One piece of a reply in an xAI voice, as MP3. Throws XaiFail; the caller reads it in the home voice instead. */
export async function speak(id: string, text: string, speed: number, signal?: AbortSignal, maxBytes?: number): Promise<{ audio: Buffer; ms: number }> {
  if (!xaiOn()) throw new XaiFail("signin");
  if (Date.now() < restUntil) throw new XaiFail("away");
  await voices(0); // (starts the list's first ask if none has run; never waits on it)
  const real = realOf(id);
  if (!real) throw new XaiFail("refused");
  const t = Date.now(), dir = mkdtempSync(join(tmpdir(), "bwos-speech-"));
  try {
    const file = join(dir, "piece.mp3");
    try {
      await run("speak", { text, voice: real, language: "en", speed: Math.min(SPEED[1], Math.max(SPEED[0], speed)), format: FORMAT, out: file }, { ms: limitMs(text.length), signal, counted: true });
    } catch (e) {
      // ("busy", no free helper slot, isn't xAI's doing: the home voice reads this piece and the next one tries xAI again)
      if (e instanceof XaiFail && e.kind === "away" && !signal?.aborted) restUntil = Date.now() + REST_MS();
      throw e;
    }
    let size = -1;
    try { size = statSync(file).size; } catch {}
    if (maxBytes !== undefined && size > maxBytes) throw new XaiFail("too-big");
    const audio = size >= 0 ? readFileSync(file) : Buffer.alloc(0);
    // the helper said ok and what's there isn't audio: as if xAI hadn't answered
    if (!isMp3(audio)) { restUntil = Date.now() + REST_MS(); throw new XaiFail("away"); }
    const ms = Date.now() - t;
    restUntil = 0;
    took.push(ms); if (took.length > 15) took.shift();
    measuredAt = new Date().toISOString();
    return { audio, ms };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ── samples ──────────────────────────────────────────────────────────────────────────────────────────────────────
// The home service has a sample file for each of its voices; xAI has none, so the first ▶ for a voice has it read a short
// script through the sign-in and the OS keeps it (data/speech-samples/<id>.mp3, 600): spoken once per voice, not per click.
const SAMPLES = () => join(DATA, "speech-samples");
const making = new Map<string, Promise<Buffer>>();
const sampleScript = (name: string) => `Hi, I'm ${name}, one of xAI's voices. This is how your replies will sound when I read them aloud.`;
const sampleFail = (kind: Kind | "missing") => Object.assign(new Error(
  kind === "signin" ? "xAI isn't signed in on this OS. Sign in again in Settings → Sign-ins."
    : kind === "refused" ? "xAI wouldn't read a sample in that voice."
    : kind === "missing" ? "xAI has no voice by that name."
    : kind === "busy" ? "xAI is busy reading right now. Try again in a moment."
    : "xAI didn't answer. Try again in a minute."),
{ code: kind === "signin" ? 409 : kind === "refused" || kind === "missing" ? 404 : kind === "busy" ? 503 : 502 });
export function sample(id: string): Promise<Buffer> {
  const file = join(SAMPLES(), `${id}.mp3`);
  if (existsSync(file)) {
    const kept = readFileSync(file);
    if (isMp3(kept)) return Promise.resolve(kept);
    rmSync(file, { force: true }); // a kept sample that isn't audio: made again
  }
  if (!xaiOn()) return Promise.reject(Object.assign(new Error("xAI voices aren't set up on this OS."), { code: 404 }));
  let p = making.get(id);
  if (!p) {
    p = (async () => {
      await voices(10_000);
      const real = realOf(id);
      if (!real) throw sampleFail("missing");
      const name = list?.voices.find((v) => v.id === id)?.name ?? nameOf(real);
      mkdirSync(SAMPLES(), { recursive: true, mode: 0o700 });
      chmodSync(SAMPLES(), 0o700);
      const tmp = join(SAMPLES(), `.${id}.${process.pid}.${Date.now()}.mp3`);
      try {
        const text = sampleScript(name);
        await run("speak", { text, voice: real, language: "en", speed: 1, format: FORMAT, out: tmp }, { ms: limitMs(text.length), counted: true });
        if (!isMp3(readFileSync(tmp))) throw new XaiFail("away"); // never kept: it would be played back for good
        chmodSync(tmp, 0o600); // (the helper writes it 600; kept so whatever wrote it)
        renameSync(tmp, file);
      } catch (e: any) {
        rmSync(tmp, { force: true });
        throw sampleFail(e instanceof XaiFail ? e.kind : "away");
      }
      return readFileSync(file);
    })().finally(() => making.delete(id));
    making.set(id, p);
  }
  return p;
}

export const _forTests = { reset: () => { list = null; pending = null; signedIn = null; restUntil = 0; took.length = 0; measuredAt = null; }, limitMs, PICK_WAIT, HELPERS };
