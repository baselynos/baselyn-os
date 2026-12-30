// A small ID3v2 tag editor for Music (server/music.ts): sets the few text fields a song's row edits (title, artist,
// album, album artist, track, disc, year, genre) and keeps every other frame byte for byte: her comments, ratings and
// play counts (POPM, PCNT), pictures, the ISRC, "3/12", anything a player wrote. ffmpeg rebuilds the whole tag and drops
// what it doesn't know, so it's never used on a file the owner already had.
// Only ID3v2.3 and v2.4 tags without whole-tag unsynchronisation, an extended header or a v2.4 footer are edited, and a frame being replaced
// mustn't be compressed, encrypted or unsynchronised; anything else is refused, never guessed at. A file with no tag gets
// a v2.3 one. The new file is built in memory (tag + the audio and anything after it, untouched); the caller writes it
// to a temporary file beside the original and renames it over.

export class Id3Error extends Error {}

export type TextFields = Partial<Record<"title" | "artist" | "album" | "albumArtist" | "track" | "disc" | "year" | "genre", string>>;
const FRAME: Record<keyof TextFields, string> = { title: "TIT2", artist: "TPE1", album: "TALB", albumArtist: "TPE2", track: "TRCK", disc: "TPOS", year: "", genre: "TCON" };

const synchsafe = (b: Buffer, o: number) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
const toSynchsafe = (n: number) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);

type Frame = { id: string; flags: Buffer; data: Buffer };
type Tag = { major: 3 | 4; frames: Frame[]; end: number };

/** The file's ID3v2 tag, or null when it has none. Throws Id3Error for one it won't edit. */
export function readTag(buf: Buffer): Tag | null {
  if (buf.length < 10 || buf.toString("latin1", 0, 3) !== "ID3") return null;
  const major = buf[3], flags = buf[5];
  if (major !== 3 && major !== 4) throw new Id3Error(`an ID3v2.${major} tag isn't edited here`);
  if (flags & 0x80) throw new Id3Error("a tag with unsynchronisation isn't edited here");
  if (major === 4 && flags & 0x10) throw new Id3Error("a tag with a footer isn't edited here");
  if (flags & 0x40) throw new Id3Error("a tag with an extended header isn't edited here");
  const size = synchsafe(buf, 6), end = 10 + size;
  if (end > buf.length) throw new Id3Error("the tag is longer than the file");
  // every frame must read cleanly and what's left after them must be padding (zeros); v2.4 frame sizes are synchsafe,
  // but older iTunes wrote plain ones, so a v2.4 tag that doesn't read one way is tried the other; neither: refused
  const frames = framesOf(buf, major as 3 | 4, end, false) ?? (major === 4 ? framesOf(buf, 4, end, true) : null);
  if (!frames) throw new Id3Error("the tag's frames don't read cleanly");
  return { major: major as 3 | 4, frames, end };
}

const MAX_FRAMES = 4096;
function framesOf(buf: Buffer, major: 3 | 4, end: number, plainSizes: boolean): Frame[] | null {
  const frames: Frame[] = [];
  let o = 10;
  while (o + 10 <= end && buf[o] !== 0) {
    if (frames.length >= MAX_FRAMES) return null;
    const id = buf.toString("latin1", o, o + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) return null;
    if (major === 4 && !plainSizes && (buf[o + 4] | buf[o + 5] | buf[o + 6] | buf[o + 7]) & 0x80) return null; // not synchsafe
    const fsize = major === 4 && !plainSizes ? synchsafe(buf, o + 4) : buf.readUInt32BE(o + 4);
    if (o + 10 + fsize > end) return null;
    frames.push({ id, flags: Buffer.from(buf.subarray(o + 8, o + 10)), data: Buffer.from(buf.subarray(o + 10, o + 10 + fsize)) });
    o += 10 + fsize;
  }
  for (let i = o; i < end; i++) if (buf[i] !== 0) return null; // anything but padding after the last frame
  return frames;
}

/** A text frame's value (the first string), or "" when it isn't a plain text frame. */
export function textOf(f: Frame): string {
  const enc = f.data[0], body = f.data.subarray(1);
  const s = enc === 0 ? body.toString("latin1") : enc === 3 ? body.toString("utf8") : enc === 1 ? decode16(body) : enc === 2 ? swap16(body).toString("utf16le") : "";
  return s.split("\u0000")[0];
}
function decode16(b: Buffer) {
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString("utf16le");
  if (b[0] === 0xfe && b[1] === 0xff) return swap16(b.subarray(2)).toString("utf16le");
  return b.toString("utf16le");
}
function swap16(b: Buffer) { const c = Buffer.from(b.subarray(0, b.length - (b.length % 2))); c.swap16(); return c; }

function textFrame(major: 3 | 4, id: string, value: string): Frame {
  // v2.3: UTF-16 with a byte-order mark (what iPods read); v2.4: UTF-8
  const data = major === 4 ? Buffer.concat([Buffer.from([3]), Buffer.from(value, "utf8")]) : Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(value, "utf16le")]);
  return { id, flags: Buffer.alloc(2), data };
}
// a frame flag that means its bytes aren't plain (v2.3: compression 0x80, encryption 0x40 in the second byte;
// v2.4: compression 0x08, encryption 0x04, unsynchronisation 0x02 in the second byte)
const opaque = (major: 3 | 4, f: Frame) => (major === 3 ? (f.flags[1] & 0xc0) !== 0 : (f.flags[1] & 0x0e) !== 0);

/** The file with these fields set ("" takes the field off) and everything else kept as it was. */
export function setText(buf: Buffer, fields: TextFields): Buffer {
  return rebuild(buf, (major, frames) => {
    for (const [k, raw] of Object.entries(fields) as [keyof TextFields, string | undefined][]) {
      if (raw === undefined) continue;
      const value = String(raw).replace(/\u0000/g, "").trim();
      // the year: v2.3 keeps it in TYER (and the date in TDAT), v2.4 in TDRC
      const id = k === "year" ? (major === 4 ? "TDRC" : "TYER") : FRAME[k];
      const at = frames.findIndex((f) => f.id === id);
      if (at >= 0 && opaque(major, frames[at])) throw new Id3Error(`the ${id} frame is compressed or encrypted, so it isn't changed here`);
      const next = value ? textFrame(major, id, k === "year" && major === 3 ? value.slice(0, 4) : value) : null;
      if (at >= 0) { if (next) frames[at] = next; else frames.splice(at, 1); }
      else if (next) frames.push(next);
    }
  });
}
/** The text fields as the file has them ("" for one it hasn't; the track and disc as written, "3/12"). Throws Id3Error
 *  for a tag it won't edit. */
export function fieldsOf(buf: Buffer): Record<keyof TextFields, string> {
  const tag = readTag(buf);
  const get = (id: string) => { const f = tag?.frames.find((x) => x.id === id); return f && !opaque(tag!.major, f) ? textOf(f).trim() : ""; };
  return { title: get("TIT2"), artist: get("TPE1"), album: get("TALB"), albumArtist: get("TPE2"), track: get("TRCK"), disc: get("TPOS"), year: get(tag?.major === 4 ? "TDRC" : "TYER"), genre: get("TCON") };
}
/** Sniff a plain image's MIME from its first bytes (JPEG, PNG or WebP only). */
export function sniffImage(buf: Buffer): "image/jpeg" | "image/png" | "image/webp" | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return "image/png";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}
/** Extract the front cover (or first valid picture) from an MP3's ID3v2 APIC frames, or null. */
export function pictureOf(buf: Buffer): { mime: "image/jpeg" | "image/png" | "image/webp"; data: Buffer } | null {
  let tag: Tag | null;
  try { tag = readTag(buf); } catch { return null; }
  if (!tag) return null;
  let fallback: { mime: "image/jpeg" | "image/png" | "image/webp"; data: Buffer } | null = null;
  for (const f of tag.frames) {
    if (f.id !== "APIC" || opaque(tag.major, f) || f.data.length < 6) continue;
    // Grouped frames carry a 1-byte group identifier before the text encoding (v2.3: 0x20, v2.4: 0x40 in flags[1])
    const grouped = tag.major === 3 ? (f.flags[1] & 0x20) !== 0 : (f.flags[1] & 0x40) !== 0;
    const base = grouped ? 1 : 0;
    if (f.data.length < base + 6) continue;
    const enc = f.data[base];
    if (enc > 3) continue;
    const z1 = f.data.indexOf(0, base + 1);
    if (z1 < 0 || z1 + 2 >= f.data.length) continue;
    const picType = f.data[z1 + 1];
    let imgStart = -1;
    if (enc === 0 || enc === 3) {
      const z2 = f.data.indexOf(0, z1 + 2);
      if (z2 >= 0) imgStart = z2 + 1;
    } else {
      for (let i = z1 + 2; i + 1 < f.data.length; i += 2) {
        if (f.data[i] === 0 && f.data[i + 1] === 0) { imgStart = i + 2; break; }
      }
    }
    if (imgStart < 0 || imgStart >= f.data.length) continue;
    const data = f.data.subarray(imgStart);
    const mime = sniffImage(data);
    if (!mime) continue;
    if (picType === 3) return { mime, data: Buffer.from(data) };
    if (!fallback) fallback = { mime, data: Buffer.from(data) };
  }
  return fallback;
}
/** Does the file carry a picture (any APIC frame)? */
export const hasPicture = (buf: Buffer) => { try { return !!readTag(buf)?.frames.some((f) => f.id === "APIC"); } catch { return false; } };
/** The file with this JPEG as its front cover, when it has no picture yet (one it has is never replaced). */
export function addCover(buf: Buffer, jpeg: Buffer): Buffer {
  if (hasPicture(buf)) return buf;
  return rebuild(buf, (_major, frames) => {
    // text encoding ISO-8859-1, "image/jpeg", picture type 3 (front cover), an empty description, the picture
    frames.push({ id: "APIC", flags: Buffer.alloc(2), data: Buffer.concat([Buffer.from([0]), Buffer.from("image/jpeg\0", "latin1"), Buffer.from([3, 0]), jpeg]) });
  });
}
/** Read the tag, let `edit` change its frames, write it back with everything else (and the audio) as it was. */
function rebuild(buf: Buffer, edit: (major: 3 | 4, frames: Frame[]) => void): Buffer {
  const tag = readTag(buf) ?? { major: 3 as const, frames: [], end: 0 };
  const frames = [...tag.frames];
  edit(tag.major, frames);
  const body = Buffer.concat([...frames.map((f) => Buffer.concat([Buffer.from(f.id, "latin1"), tag.major === 4 ? toSynchsafe(f.data.length) : u32(f.data.length), f.flags, f.data]))]);
  // the same size as before when it fits, so the audio stays at the same byte (chapter and seek frames point at bytes);
  // a tag that has to grow, with frames like that in it, is refused
  const room = tag.end ? tag.end - 10 : 0;
  if (body.length > room && frames.some((f) => ["CHAP", "CTOC", "ASPI", "SEEK"].includes(f.id))) throw new Id3Error("it has chapter or seek frames that point into the file, and the tag would have to grow");
  const padding = Buffer.alloc(body.length <= room ? room - body.length : 1024);
  const size = body.length + padding.length;
  if (size > 0x0fffffff) throw new Id3Error("the tag would be too big");
  const header = Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.from([tag.major, 0, 0]), toSynchsafe(size)]);
  return Buffer.concat([header, body, padding, buf.subarray(tag.end)]);
}
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
