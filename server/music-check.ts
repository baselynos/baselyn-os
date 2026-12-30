// Music's Shazam check (server/music.ts runs it; the rules are server/music-match.ts): is the MP3 the song on the list?
//   soundLength(file)        the file's length, and its length without the silence at either end (ffprobe, ffmpeg)
//   listen(file, length)     a 12 s clip from the middle → what Shazam heard (a third and two thirds in, if it didn't know the middle)
//   realLength(song, heard)  the song's real length: Deezer by the list's ISRC, else by the ISRC Shazam heard, else a search
//   checkSound(file, song)   all three → the verdict (Verified, Needs a look, Shazam didn't know it)
// Shazam is asked by deploy/music-check/listen.py (shazamio, unofficial) in its own venv (`music.check.python`, default
// ~/.local/share/bwos-shazam/bin/python; install.sh), one clip at a time and at least `music.check.gapSeconds` (18) apart
// across the whole OS: measured 2026-11-02 from home, Shazam takes about three a minute from one address and turns the
// rest away for a minute or two ("slow down": wait 90 s and ask once more, then the caller backs off). Deezer's public
// API needs no key. Clips are 16 kHz mono WAVs in a temp folder, gone after each song.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, DATA, expand, ROOT } from "./config.ts";
import { tooling as T } from "./youtube.ts";
import { judge, sameArtist, sameTitle, silenceEnds, versionOf, type Heard, type Verdict } from "./music-match.ts";
import { childEnv } from "./child-env.ts";

type Rec = Record<string, any>;
const C: Rec = ((config as Rec).music ?? {}).check ?? {};
const LISTEN = join(ROOT, "deploy", "music-check", "listen.py");
const PYTHON = C.python ? expand(String(C.python)) : expand("~/.local/share/bwos-shazam/bin/python");
// BWOS_SHAZAM only exists for tests: "off" (no check, the tests' default) or a fake listener run with each clip;
// BWOS_DEEZER points the length lookups elsewhere (tests: a stand-in, or a closed port)
const OFF = process.env.BWOS_SHAZAM === "off" || C.python === "off";
const FAKE = process.env.BWOS_SHAZAM && !OFF ? expand(process.env.BWOS_SHAZAM) : "";
const DEEZER = (process.env.BWOS_DEEZER ?? String(C.lengthsUrl ?? "https://api.deezer.com")).replace(/\/+$/, "");
export const GAP_MS = Math.max(1, Number(C.gapSeconds ?? 18)) * 1000;
const BUSY_WAIT_MS = Math.max(1, Number(C.busySeconds ?? 90)) * 1000;
const CLIP_SECONDS = 12;

export class Busy extends Error {}

type Done = { code: number | null; out: string; err: string; timedOut?: boolean };
// the listener gets a bare environment (no keys); the tests' fake reads its spec from its FAKE_* settings (child-env.ts)
const bareEnv = () => childEnv({ bare: true });
function run(cmd: string, args: string[], timeoutMs: number): Promise<Done> {
  return new Promise((done) => {
    let out = "", err = "", settled = false, timedOut = false;
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], shell: false, env: bareEnv() });
    child.stdout.on("data", (d: Buffer) => { if (out.length < 200_000) out += d; });
    child.stderr.on("data", (d: Buffer) => { err += d; if (err.length > 100_000) err = err.slice(-50_000); });
    const timer = setTimeout(() => { timedOut = true; try { child.kill("SIGKILL"); } catch {} }, timeoutMs);
    const end = (code: number | null) => { if (settled) return; settled = true; clearTimeout(timer); done({ code, out, err, timedOut }); };
    child.on("error", (e) => { err += `\n${e.message}`; end(null); });
    child.on("close", (code) => end(code));
  });
}

// ── is Shazam set up here? (asked again every 5 minutes, so running install.sh needs no restart) ──
let ready: { at: number; value: { ready: boolean; version: string | null; error: string | null } } | null = null;
let told = "";
function tell(plain: string, detail: string) {
  const line = `bwos: music: ${plain} (${detail})`;
  if (line !== told) { told = line; console.error(line); }
  return plain;
}
export async function shazamStatus() {
  if (ready && Date.now() - ready.at < 5 * 60_000) return ready.value;
  let value;
  // `error` is what the page shows (Music's note and the Check button's hint): plain words only. The settings name, the
  // installer's path and the helper's own last line go to the log (`told`: once per reason, not every 5 minutes).
  if (OFF) value = { ready: false, version: null, error: tell("the Shazam check is turned off on this machine", "music.check.python is \"off\"") };
  else if (FAKE) value = { ready: true, version: "test", error: null };
  else if (!existsSync(PYTHON)) value = { ready: false, version: null, error: tell("the Shazam check isn't installed on this machine yet", `no ${PYTHON}: run deploy/music-check/install.sh`) };
  else {
    const r = await run(PYTHON, ["-I", LISTEN, "--version"], 30_000);
    const v = r.out.trim().split("\n").pop() ?? "";
    value = r.code === 0 && /^\d/.test(v) ? { ready: true, version: v, error: null } : { ready: false, version: null, error: tell("the Shazam check didn't start on this machine", (r.err.trim().split("\n").pop() || `exit ${r.code}`).slice(0, 200)) };
  }
  ready = { at: Date.now(), value };
  return value;
}

// ── one Shazam question at a time, GAP_MS apart, whoever asks (a check pass and a download can both want one) ──
let chain: Promise<unknown> = Promise.resolve();
let last = 0;
function spaced<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(async () => {
    const wait = last + GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try { return await fn(); } finally { last = Date.now(); }
  });
  chain = p.catch(() => {});
  return p;
}
async function ask(clip: string): Promise<Heard | null> {
  try { return await askOnce(clip); }
  catch (e) {
    if (!(e instanceof Busy)) throw e;
    // Shazam lets go after a minute or two: wait, then once more (the next question waits for this one)
    await spaced(() => new Promise((r) => setTimeout(r, BUSY_WAIT_MS)));
    return askOnce(clip);
  }
}
async function askOnce(clip: string): Promise<Heard | null> {
  return spaced(async () => {
    const r = FAKE ? await run(FAKE, [clip], 60_000) : await run(PYTHON, ["-I", LISTEN, clip], 90_000);
    // a question that never came back is Shazam holding us off as much as a "slow down" is
    if (r.timedOut) throw new Busy("Shazam didn't answer in time");
    const line = r.out.trim().split("\n").pop() ?? "";
    let a: Rec;
    try { a = JSON.parse(line); } catch { if (r.err) console.error(`bwos: music: Shazam's answer wasn't readable (${r.err.trim().split("\n").pop()?.slice(0, 300)})`); throw new Error("Shazam's answer wasn't readable"); } // (the helper's own words: the log, never a song's row)
    if (a.error) { if (a.busy) throw new Busy("Shazam asked us to slow down"); console.error(`bwos: music: Shazam couldn't be asked (${String(a.error).slice(0, 300)})`); throw new Error("Shazam couldn't be asked"); }
    return a.title ? { title: String(a.title), artist: a.artist ? String(a.artist) : null, isrc: a.isrc ? String(a.isrc) : null, album: a.album ? String(a.album) : null } : null;
  });
}

/** What Shazam hears in the file: the middle first, then a third and two thirds in. null: it didn't know any of them. */
export async function listen(file: string, length: number | null, tag = "file") {
  const dir = mkdtempSync(join(tmpdir(), `bwos-music-${tag.replace(/[^\w-]/g, "").slice(0, 40)}-`));
  try {
    const at = length && length > CLIP_SECONDS * 2 ? [0.5, 0.33, 0.67].map((f) => Math.max(0, length * f - CLIP_SECONDS / 2)) : [0];
    for (const [i, s] of at.entries()) {
      const clip = join(dir, `clip-${i + 1}.wav`);
      const r = await T.ffmpeg(["-ss", s.toFixed(1), "-t", String(CLIP_SECONDS), "-i", file, "-vn", "-ac", "1", "-ar", "16000", clip], 60_000);
      if (r.code !== 0 || !existsSync(clip)) { console.error(`bwos: music: a clip couldn't be cut (${r.err.trim().split("\n").pop()?.slice(0, 300) ?? `exit ${r.code}`})`); throw new Error("a clip couldn't be cut from it"); }
      const heard = await ask(clip);
      if (heard) return heard;
    }
    return null;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** The file's length in seconds, and without the silence at its start and end (a lyric video's padding). */
export async function soundLength(file: string) {
  const p = await T.ffprobe(["-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]);
  const length = Number(p.out.trim());
  if (p.code !== 0 || !Number.isFinite(length) || length <= 0) return { length: null, trimmed: null };
  // silencedetect reports at info level; the later -loglevel wins over tooling's "error"
  const s = await T.ffmpeg(["-i", file, "-vn", "-loglevel", "info", "-af", "silencedetect=noise=-50dB:d=0.4", "-f", "null", "-"], 3 * 60_000);
  if (s.code !== 0) return { length, trimmed: null };
  const { head, tail } = silenceEnds(s.err, length);
  return { length, trimmed: Math.max(0, length - head - tail) };
}

// ── the song's real length, from Deezer (cached: data/music-lengths.json) ──
const CACHE_FILE = join(DATA, "music-lengths.json");
let cache: Record<string, number> = {};
try { cache = JSON.parse(readFileSync(CACHE_FILE, "utf8")); } catch {}
const misses = new Set<string>(); // this run only: Deezer didn't know it
let saveTimer: NodeJS.Timeout | null = null;
function remember(key: string, v: number) {
  cache[key] = v;
  saveTimer ??= setTimeout(() => {
    saveTimer = null;
    try { const tmp = `${CACHE_FILE}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(cache)); renameSync(tmp, CACHE_FILE); } catch {}
  }, 2000);
  saveTimer.unref?.();
}
export async function deezer(path: string, opts: { strict?: boolean } = {}): Promise<Rec | null> {
  try {
    const r = await fetch(`${DEEZER}${path}`, { redirect: "error", signal: AbortSignal.timeout(15_000), headers: { accept: "application/json" } });
    if (!r.ok) { if (opts.strict && r.status !== 404) throw new Error(`Deezer answered ${r.status}`); return null; }
    const j = await r.json();
    // Deezer says "slow down" (code 4) and "not found" (800) in the body
    if (opts.strict && j?.error && j.error.code !== 800) throw new Error(`Deezer: ${j.error.message ?? j.error.type ?? "error"}`);
    return j && typeof j === "object" && !j.error ? j : null;
  } catch (e) { if (opts.strict) throw e; return null; }
}
async function byIsrc(isrc: string) {
  const key = `isrc:${isrc.toUpperCase()}`;
  if (key in cache) return cache[key];
  if (misses.has(key) || !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(isrc)) return null;
  const j = await deezer(`/track/isrc:${encodeURIComponent(isrc.toUpperCase())}`);
  const d = Number(j?.duration);
  if (d > 0) { remember(key, d); return d; }
  misses.add(key); return null;
}
async function bySearch(artist: string, title: string) {
  const key = `q:${artist.toLowerCase()}|${title.toLowerCase()}`;
  if (key in cache) return cache[key];
  if (misses.has(key) || !artist || !title) return null;
  // a plain search, held to the same title and artist below (Deezer's artist:"…" track:"…" form answered nothing, 2026-11-03)
  const j = await deezer(`/search?limit=25&q=${encodeURIComponent(`${artist} ${title}`)}`);
  const hit = (Array.isArray(j?.data) ? j!.data : []).find((x: Rec) => sameTitle(x.title, title) && sameArtist(x.artist?.name, artist) && !versionOf(x.title, title) && Number(x.duration) > 0);
  if (hit) { remember(key, Number(hit.duration)); return Number(hit.duration); }
  misses.add(key); return null;
}
/** The song's real length in seconds, or null when nobody knows it. */
export async function realLength(song: { title: string; artist: string; isrc?: string | null }, heard?: Heard | null) {
  if (song.isrc) { const d = await byIsrc(song.isrc); if (d) return d; }
  if (heard?.isrc && sameTitle(heard.title, song.title) && sameArtist(heard.artist, song.artist) && !versionOf(heard.title, song.title)) { const d = await byIsrc(heard.isrc); if (d) return d; }
  return bySearch(song.artist, song.title);
}

/** Is this sound file the song? Throws Busy when Shazam asks us to slow down. */
export async function checkSound(file: string, song: { title: string; artist: string; isrc?: string | null }, tag?: string): Promise<Verdict> {
  const len = await soundLength(file);
  const heard = await listen(file, len.length, tag);
  const expected = await realLength(song, heard);
  return judge(song, heard, { expected, length: len.length, trimmed: len.trimmed });
}
