// Cutting a saved MP3 down to the part worth keeping (Trim, server/music.ts). An MP3 is a tag, the sound, and sometimes an
// old tag behind it. Only the sound is made again, once, at 320 kbps; both tags go back round it byte for byte, so the
// name, the cover and whatever another program wrote there stay. One that can't be carried over truthfully isn't cut, and
// NotCut says why. Nothing here touches the song itself: it's read, and the new one is made in the folder it's given.
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { join } from "node:path";
import { Id3Error, readTag } from "./id3.ts";

/** Why this song isn't cut, in words for its owner. `code`: 400 for what was asked, 409 for the song itself. */
export class NotCut extends Error {
  code: number;
  constructor(message: string, code = 409) { super(message); this.code = code; }
}

export const SHORTEST = 5000; // ms of a song that are always left
const LARGEST = 200 * 1024 * 1024, NEAR_END = 50, PAST_END = 250, OFF_BY = 150; // ms: an end this close to the song's own is its own; how far past it is still a slip; how far the result may be from what was asked
const secs = (ms: number) => ms / 1000;
export const toMs = (seconds: number) => Math.round(seconds * 1000);
export const sumOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${((ms % 60_000) / 1000).toFixed(1).padStart(4, "0")}`;

/** 75.5, "75.5", "1:15.5" or "1:02:03" in milliseconds; null for anything else. */
export function msFrom(said: unknown): number | null {
  if (typeof said === "number") return Number.isFinite(said) ? toMs(said) : null;
  const m = /^(?:(?:(\d{1,3}):)?(\d{1,3}):)?(\d{1,5}(?:\.\d{1,3})?)$/.exec(String(said ?? "").trim());
  if (!m) return null;
  const [h, min, s] = m.slice(1).map((x) => (x === undefined ? null : Number(x))) as [number | null, number | null, number];
  if ((min !== null && s >= 60) || (h !== null && min! >= 60)) return null;
  return toMs(((h ?? 0) * 60 + (min ?? 0)) * 60 + s);
}

// ── the file ──
export type Mp3 = { bytes: Buffer; sum: string; mode: number; /** the same only while it's this very file, untouched */ mark: string };
/** An MP3 as it is on disk now: a plain file with one name, that held still while it was read. */
export function openMp3(path: string): Mp3 {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (e: any) { throw e?.code === "ELOOP" ? new NotCut("its MP3 is a link to another file, so it's left alone") : e; }
  try {
    const was = fstatSync(fd), mark = (s: Stats) => [s.dev, s.ino, s.size, s.mtimeMs].join(":");
    if (!was.isFile()) throw new NotCut("its MP3 isn't a plain file, so it's left alone");
    if (was.nlink > 1) throw new NotCut("its MP3 is on the disk under another name too, so it's left alone");
    if (was.size > LARGEST) throw new NotCut("that MP3 is too big to trim here");
    const bytes = readFileSync(fd);
    if (bytes.length !== was.size || [fstatSync(fd), lstatSync(path)].some((s) => mark(s) !== mark(was))) throw new NotCut("its MP3 changed while it was being read; try again in a moment");
    const sum = sumOf(bytes);
    return { bytes, sum, mode: was.mode & 0o777, mark: `${mark(was)}:${sum}` };
  } finally { closeSync(fd); }
}
/** A file that wasn't there, whole and on the disk before this returns; on any trouble it isn't there after either. */
export function writeNew(path: string, bytes: Buffer, mode: number) {
  const fd = openSync(path, "wx", mode);
  let whole = false;
  try {
    try { fchmodSync(fd, mode); } catch { /* a share that keeps its own modes */ }
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    whole = true;
  } finally {
    closeSync(fd);
    if (!whole) try { unlinkSync(path); } catch { /* it never got there */ }
  }
}

// ── the tags round the sound ──
const COUNTS = new Set("ASPI CHAP CTOC ETCO MLLT POSS SEEK SYLT SYTC TLEN".split(" ")); // these count time or bytes from the start
const BEHIND = { APETAGEX: 32, LYRICS200: 9, LYRICSEND: 9, "3DI": 10 }; // other tags' last words, and how far from the end they start
/** The tag in front of the sound and the old kind behind it, each empty when there's none. */
export function tagsAround(bytes: Buffer): { front: Buffer; back: Buffer } {
  const says = (at: number, word: string) => at >= 0 && bytes.toString("latin1", at, at + word.length) === word;
  let tag: ReturnType<typeof readTag>;
  try { tag = readTag(bytes); } catch (e) { throw e instanceof Id3Error ? new NotCut(`its tag can't be carried over (${e.message}), so it's left alone`) : e; }
  const sound = tag?.end ?? 0, counts = tag?.frames.find((f) => COUNTS.has(f.id));
  if (counts) throw new NotCut(`its tag keeps times in the song (${counts.id}), which a cut would make wrong, so it's left alone`);
  if (says(sound, "ID3")) throw new NotCut("it has two tags in front, and only one can be carried over, so it's left alone");
  const old = bytes.length - 128, end = says(old, "TAG") ? old : bytes.length;
  if (Object.entries(BEHIND).some(([word, far]) => says(end - far, word)) || (end === old && says(end - 227, "TAG+"))) throw new NotCut("it has another kind of tag at its end that can't be carried over, so it's left alone");
  return { front: bytes.subarray(0, sound), back: bytes.subarray(end) };
}

// ── the sound ──
const KBPS = [[8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]]; // [the lower sample rates, the usual ones]
/** How long the MP3 frame that starts here is, or 0 when none does. */
function frameAt(b: Buffer, at: number) {
  if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1] & 0xe6) !== 0xe2) return 0; // (the sync, and Layer III)
  const version = (b[at + 1] >> 3) & 3, kbps = KBPS[+(version === 3)][(b[at + 2] >> 4) - 1], hz = [44_100, 48_000, 32_000][(b[at + 2] >> 2) & 3];
  if (version === 1 || !kbps || !hz) return 0;
  return Math.floor((version === 3 ? 144_000 : 72_000) * kbps / (version === 3 ? hz : version === 2 ? hz / 2 : hz / 4)) + ((b[at + 2] >> 1) & 1);
}
/** Whether it's really an MP3, by its bytes: past any tags, three frames in a row. Other kinds of sound turn up with the
 *  name, and a tag put in front of one would leave it unplayable. */
export function hasMp3Sound(b: Buffer) {
  let from = 0;
  while (b.toString("latin1", from, from + 3) === "ID3" && from + 10 <= b.length) from += 10 + b.subarray(from + 6, from + 10).reduce((n, x) => n * 128 + (x & 127), 0) + (b[from + 5] & 16 ? 10 : 0);
  if (["fLaC", "OggS", "RIFF", "FORM"].includes(b.toString("latin1", from, from + 4)) || b.toString("latin1", from + 4, from + 8) === "ftyp") return false;
  for (let at = from, last = Math.min(b.length, from + 262_144); at < last; at++) {
    let next = at, n = 0;
    for (let size; n < 3 && (size = frameAt(b, next)); n++) next += size;
    if (n === 3) return true;
  }
  return false;
}
type Ran = { code: number | null; out: string; err: string };
export type Tools = { ffprobe: (args: string[]) => Promise<Ran>; ffmpeg: (args: string[], ms?: number) => Promise<Ran> };
/** What ffprobe hears in it, or null when it isn't a plain MP3 with one sound of some length. */
export async function soundOf(tools: Tools, path: string) {
  const ran = await tools.ffprobe(["-of", "json", "-show_entries", "format=duration,format_name:stream=channels,codec_name,codec_type,sample_rate:stream_disposition=attached_pic", path]);
  let said: any = null;
  if (ran.code === 0) try { said = JSON.parse(ran.out); } catch { /* not an answer */ }
  const streams: any[] = said?.streams ?? [], sounds = streams.filter((s) => s.codec_type === "audio"), length = toMs(Number(said?.format?.duration));
  if (said?.format?.format_name !== "mp3" || sounds.length !== 1 || sounds[0].codec_name !== "mp3" || !(length > 0)) return null;
  return { length, rate: Number(sounds[0].sample_rate), mono: Number(sounds[0].channels) === 1, pictures: streams.filter((s) => s.disposition?.attached_pic === 1).length };
}

export type Cut = { path: string; sum: string; from: number; to: number | null; before: number; length: number };
/** The song from `from` to `to` (ms; null: to its end) as `new.mp3` in `dir`, looked at again before it's given back. */
export async function cutMp3(tools: Tools, dir: string, song: Mp3, ask: { from: number; to: number | null }, longest: number): Promise<Cut> {
  const { front, back } = tagsAround(song.bytes), at = (name: string) => join(dir, name);
  writeNew(at("source.mp3"), song.bytes, 0o600); // what's cut is what was read, whatever happens to the song meanwhile
  const was = await soundOf(tools, at("source.mp3"));
  if (!was) throw new NotCut("it doesn't read as a plain MP3, so it's left alone");
  if (was.length > longest + 1000) throw new NotCut("that song is longer than Music downloads, so it isn't trimmed here");
  const { from } = ask;
  if (ask.to !== null && ask.to > was.length + PAST_END) throw new NotCut(`the song is ${clock(was.length)} long: pick an end before that`, 400);
  const to = ask.to !== null && ask.to < was.length - NEAR_END ? ask.to : null, want = (to ?? was.length) - from;
  if (from <= 0 && to === null) throw new NotCut("move the start or the end, so part of the song is left out", 400);
  if (want < SHORTEST) throw new NotCut(`the song is ${clock(was.length)} long: keep at least ${secs(SHORTEST)} seconds of it`, 400);

  const rate = [32_000, 44_100, 48_000].includes(was.rate) ? was.rate : 44_100;
  // the song's first sample is 0, as a player counts it, and the cut is to the sample
  const keep = `asetpts=PTS-STARTPTS,atrim=start=${secs(from).toFixed(3)}${to === null ? "" : `:end=${secs(to).toFixed(3)}`},asetpts=PTS-STARTPTS`;
  const ran = await tools.ffmpeg(["-i", at("source.mp3"), "-map", "0:a:0", "-af", keep,
    "-c:a", "libmp3lame", "-b:a", "320k", "-ar", `${rate}`, "-ac", was.mono ? "1" : "2", "-write_xing", "1",
    "-map_metadata", "-1", "-map_chapters", "-1", "-id3v2_version", "0", "-write_id3v1", "0", "-f", "mp3", at("cut.mp3")], 300_000);
  if (ran.code !== 0 || !existsSync(at("cut.mp3"))) {
    console.error(`bwos: music: a trim couldn't be made (${ran.err.trim().split("\n").at(-1)?.slice(0, 300) || `exit ${ran.code}`})`);
    throw new Error("the trimmed MP3 couldn't be made; the song is as it was");
  }
  // the encoder's own first frame says how much silence it put in front; without it a player would start late
  const sound = openMp3(at("cut.mp3")).bytes;
  if (sound.length < 1000 || sound.readUInt16BE(0) < 0xffe0 || !/Xing|Info/.test(sound.toString("latin1", 0, 200))) throw new Error("the trimmed MP3 came out without its first frame; the song is as it was");
  const whole = Buffer.concat([front, sound, back]);
  writeNew(at("new.mp3"), whole, song.mode);
  const is = await soundOf(tools, at("new.mp3"));
  if (!is || is.rate !== rate || is.pictures !== was.pictures || Math.abs(is.length - want) > OFF_BY) throw new Error(`the trimmed MP3 didn't come out right (${is ? `${clock(is.length)}, not ${clock(want)}` : "it doesn't read as an MP3"}); the song is as it was`);
  return { path: at("new.mp3"), sum: sumOf(whole), from, to, before: was.length, length: is.length };
}
