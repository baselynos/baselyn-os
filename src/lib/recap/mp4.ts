// A small MP4 writer for one silent H.264 track: what the browser's own video encoder hands over, put in the boxes a
// phone, Instagram or QuickTime expects. The index comes first, so a player can start before it has the whole file.
export type Frame = { data: Uint8Array; key: boolean; /** when it's shown, in microseconds */ at: number };
export type Track = { width: number; height: number; fps: number; /** the encoder's own description of the stream (avcC) */ avcC: Uint8Array; frames: Frame[] };

const u16 = (v: number) => [(v >> 8) & 255, v & 255], u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
type Part = number[] | Uint8Array;
function join(parts: Part[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const box = (name: string, ...parts: Part[]) => { const body = join(parts); return join([u32(body.length + 8), ascii(name), body]); };
const full = (name: string, version: number, flags: number, ...parts: Part[]) => box(name, [version, ...u32(flags).slice(1)], ...parts);
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(u32);

export function mp4({ width, height, fps, avcC, frames }: Track): Uint8Array<ArrayBuffer> {
  if (!frames.length || !frames[0].key) throw new Error("A video has to start on a whole frame");
  const SCALE = fps * 512, TICK = 512, long = frames.length * TICK, ms = Math.round((frames.length / fps) * 1000);
  // frames come in the order they're decoded; an encoder may show a few in another order
  const shown = frames.map((f, i) => Math.round((f.at / 1e6) * SCALE) - i * TICK), early = Math.max(0, -Math.min(...shown)), moved = shown.some((v) => v !== shown[0]);
  const keys = frames.flatMap((f, i) => (f.key ? [i + 1] : [])), first = shown[0] + early;
  const ftyp = box("ftyp", ascii("isom"), u32(512), ascii("isomiso2avc1mp41"));
  const avc1 = box("avc1", [0, 0, 0, 0, 0, 0], u16(1), new Uint8Array(16), u16(width), u16(height), u32(0x480000), u32(0x480000), u32(0), u16(1), new Uint8Array(32), u16(24), [255, 255],
    box("avcC", avcC), box("colr", ascii("nclx"), u16(1), u16(1), u16(1), [0]));
  const stbl = (offset: number) => box("stbl",
    full("stsd", 0, 0, u32(1), avc1),
    full("stts", 0, 0, u32(1), u32(frames.length), u32(TICK)),
    ...(moved ? [full("ctts", 0, 0, u32(frames.length), join(shown.map((v) => [...u32(1), ...u32(v + early)])))] : []),
    full("stss", 0, 0, u32(keys.length), join(keys.map(u32))),
    full("stsc", 0, 0, u32(1), u32(1), u32(frames.length), u32(1)),
    full("stsz", 0, 0, u32(0), u32(frames.length), join(frames.map((f) => u32(f.data.length)))),
    full("stco", 0, 0, u32(1), u32(offset)));
  const moov = (offset: number) => box("moov",
    full("mvhd", 0, 0, u32(0), u32(0), u32(1000), u32(ms), u32(0x10000), u16(0x100), new Uint8Array(10), MATRIX, new Uint8Array(24), u32(2)),
    box("trak",
      full("tkhd", 0, 3, u32(0), u32(0), u32(1), u32(0), u32(ms), new Uint8Array(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width * 0x10000), u32(height * 0x10000)),
      ...(moved && first ? [box("edts", full("elst", 0, 0, u32(1), u32(ms), u32(first), u16(1), u16(0)))] : []),
      box("mdia",
        full("mdhd", 0, 0, u32(0), u32(0), u32(SCALE), u32(long), u16(0x55c4), u16(0)),
        full("hdlr", 0, 0, u32(0), ascii("vide"), new Uint8Array(12), ascii("Video"), [0]),
        box("minf", full("vmhd", 0, 1, new Uint8Array(8)), box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))), stbl(offset)))));
  const head = ftyp.length + moov(0).length + 8, bytes = frames.reduce((n, f) => n + f.data.length, 0);
  return join([ftyp, moov(head), u32(bytes + 8), ascii("mdat"), ...frames.map((f) => f.data)]);
}
