import { createHash } from "node:crypto";
import { closeSync, fstatSync } from "node:fs";
import { appendUpload } from "./upload-append.ts";
import type { PrivateStore } from "./private-store.ts";

export const ALBUM_BYTES = 24 * 1024 * 1024;
export const SLOT_BYTES = 65_498;
// A preview never leaves the OS that made it. It is sized to fill the chat's picture face on a phone or tablet
// (720 on the long edge) and capped to fit one file read.
export const THUMB_BYTES = 96_000;
export const blob = (id: string) => "blob-" + id;
export const thumb = (id: string) => "thumb-" + id;

export function appendPart(disk: PrivateStore, id: string, offset: number, data: Buffer, duplicate = false) {
  const name = blob(id);
  if (!offset && !duplicate) disk.write(name, "");
  disk.extend(name, fd => {
    if (fstatSync(fd).size < offset) throw new Error("Incomplete upload");
    if (appendUpload(fd, offset, data, duplicate) === "changed") throw new Error("The repeated file part changed.");
  });
}

export async function digest(disk: PrivateStore, id: string, size: number) {
  const hash = createHash("sha256");
  if (disk.size(blob(id)) !== size) throw new Error("Incomplete upload");
  for (let at = 0; at < size; at += 262144) {
    hash.update(disk.range(blob(id), at, Math.min(size - at, 262144)));
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return hash.digest("hex");
}

// Decode from the private descriptor. Only the first frame is used. Re-encoding by
// default strips EXIF, GPS, colour profiles and comments. Never pass through the source.
export async function thumbnail(disk: PrivateStore, id: string, mime: string) {
  const fd = disk.openRead(blob(id));
  try { return await still("/dev/fd/" + fd, mime); } finally { closeSync(fd); }
}
/** The same still from a picture held in memory (one sent on its own, before albums, is kept in parts). */
export const thumbnailOf = (picture: Buffer, mime: string) => still(picture, mime);
async function still(from: string | Buffer, mime: string) {
  const sharp = (await import("sharp")).default;
  const image = sharp(from, { limitInputPixels: 50000000, pages: 1, failOn: "error" });
  const meta = await image.metadata();
  if (meta.format !== (mime === "image/heic" ? "heif" : mime.slice(6)) || !meta.width || !meta.height || Math.max(meta.width, meta.height) > 16384)
    throw new Error("Unsupported picture");
  for (const side of [720, 560, 400, 240, 160, 96, 64]) {
    const bytes = await image.clone().rotate().resize(side, side, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 60 }).toBuffer();
    if (bytes.length <= THUMB_BYTES) return bytes;
  }
  throw new Error("Picture preview too large");
}

/** Stills made one at a time, for pictures with none kept beside them. The same one asked for twice at once is made once,
 *  at most `most` are in line (undefined: it's full, ask again), and one nobody waits for any more is never started. */
export function stillLine(most: number) {
  type Job = { wanted: number; started: boolean; made: Promise<Buffer> };
  const line = new Map<string, Job>();
  let last: Promise<unknown> = Promise.resolve();
  return async (key: string, make: () => Promise<Buffer>, signal?: AbortSignal): Promise<Buffer | undefined> => {
    signal?.throwIfAborted();
    let job = line.get(key);
    if (!job) {
      if (line.size >= most) return undefined;
      const mine: Job = { wanted: 0, started: false, made: last.then(() => {
        if (!mine.wanted) throw new Error("Nobody is waiting for it");
        mine.started = true;
        return make();
      }) };
      last = mine.made.catch(() => {}).then(() => { if (line.get(key) === mine) line.delete(key); });
      line.set(key, job = mine);
    }
    const mine = job;
    let leave = () => {};
    const left = new Promise<never>((_ok, no) => { leave = () => no(signal!.reason); signal?.addEventListener("abort", leave, { once: true }); });
    mine.wanted++;
    try { return await Promise.race([mine.made, left]); } finally {
      signal?.removeEventListener("abort", leave);
      if (!--mine.wanted && !mine.started && line.get(key) === mine) line.delete(key); // its place goes to the next one
    }
  };
}

// The common prebuilt Sharp supports AVIF but has no HEVC decoder. Require
// an ISO BMFF file-type box with a HEIC brand even on those installations.
export async function canDecodeHeic() {
  const sharp = (await import("sharp")).default;
  return !!sharp.format.heif.input.fileSuffix?.includes(".heic");
}

// Check the container before accepting a non-image or an opaque HEIC. No network fetches or players.
export function checkContainer(disk: PrivateStore, id: string, mime: string, size: number) {
  const bytes = disk.range(blob(id), 0, Math.min(32, size));
  const magic = (text: string, at = 0) => bytes.toString("latin1", at, at + text.length) === text;
  switch (mime) {
    case "image/heic": {
      if (!magic("ftyp", 4)) return false;
      const n = bytes.readUInt32BE();
      if (n < 16 || n > 1024 || n % 4 || n + 8 > size) return false;
      const brands = disk.range(blob(id), 0, n);
      for (let i = 8; i < n; i += 4) {
        if (i !== 12 && /^(heic|heix|hevc|hevx)$/.test(brands.toString("latin1", i, i + 4))) return true;
      }
      return false;
    }
    case "audio/wav": case "audio/x-wav": return magic("RIFF") && magic("WAVE", 8);
    case "audio/ogg": return magic("OggS");
    case "audio/flac": return magic("fLaC");
    case "audio/aac": case "audio/mpeg": return magic("ID3") || (bytes[0] === 255 && (bytes[1] & 224) === 224);
    case "audio/webm": case "video/webm": return bytes.length >= 4 && bytes.readUInt32BE() === 0x1a45dfa3;
    case "audio/mp4": case "audio/x-m4a": case "video/quicktime": case "video/mp4":
      return magic("ftyp", 4) || magic("moov", 4) || magic("mdat", 4);
    default: return false;
  }
}
