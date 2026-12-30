// Family → Kitchen's product pictures cut out of their background (docs/FAMILY-KITCHEN.md "The places, drawn"). The
// thing itself, standing on the drawn shelf in place of the stock picture.
// - Made only from a photo this OS already keeps (server/kitchen-pics.ts), only by the owner's own image service (the
//   one Image Tools uses: studio.imageToolsUrl): no picture of the house goes outside. No service set: no cut-outs, and
//   the stock pictures stand there as before. The work is queued in server/kitchen.ts, one at a time, in the background.
// - A cut that came out wrong is never shown: next to nothing left of it, cropped by its photo, a haze of half
//   see-through, or a side missing where a hand held it. One that passes and still looks wrong is a person's to turn off
//   for that barcode: "Use the plain picture" (src/lib/kitchen.ts `look`).
// - Kept as the photos are (the same limits and the same care, in data/kitchen-cuts/<barcode>.webp), served the same way,
//   and sent to a family copy the same way (server/family-sync.ts), beside them and never instead of them.
// - What the drawing needs to know of one is measured here from its outline and held in memory: its shape, where the
//   food in it starts and ends (a bottle's neck and cap hold none), so it can go down as it's used up, and its color.
import sharp from "sharp";
import type { Cut, KitchenView } from "../src/lib/kitchen.ts";
import { boxOf, codesOn, index, keep, kindOf, PIC_BYTES, read, versionOf, withPics } from "./kitchen-pics.ts";

export const CUT_SIDE = 480; // pixels, the longer side at most
const SECONDS = 4, SOLID = 128;
type Shape = Omit<Cut, "v">;
const shapes = new Map<string, Shape>(); // by version: the same bytes have the same shape
/** The folder of cut-outs, for the shared keeping, serving and sending (server/kitchen-pics.ts). */
export const CUTS = boxOf("kitchen-cuts", made);

type Pixels = { data: Buffer; width: number; height: number };
const pixels = async (b: Buffer, most: number): Promise<Pixels> => {
  const { data, info } = await sharp(b, { limitInputPixels: most, failOn: "error" }).timeout({ seconds: SECONDS }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};
const round = (n: number) => Math.round(n * 1000) / 1000;
/** Its shape, and where the food in it is: between the lowest and the highest row that is a good part of its width (a
 *  bottle narrows at its shoulder, one that stands on its cap at the bottom). */
function shapeOf({ data, width, height }: Pixels): Shape {
  const wide: number[] = [];
  for (let y = 0; y < height; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] >= SOLID) { if (a < 0) a = x; b = x; }
    wide.push(a < 0 ? 0 : b - a + 1);
  }
  const full = [...wide].sort((a, b) => b - a)[Math.floor(height * 0.1)] * 0.6;
  const top = wide.findIndex((w) => w >= full), low = wide.findLastIndex((w) => w >= full);
  let from = Math.max(0.03, 1 - (low + 1) / height), to = Math.min(0.97, 1 - top / height);
  if (!(top >= 0 && to - from >= 0.4)) [from, to] = [0.02, 0.86];
  return { w: width, h: height, from: round(from), to: round(to), color: colorOf({ data, width, height }) };
}
/** Its color, for the bar that says how full it is: the one there's most of down its two sides, beside the label. Never
 *  white (Kira, 2026-12-29): a white bottle's is the color there's most of printed on it, and with none, cream. */
function colorOf({ data, width, height }: Pixels): string {
  type Sum = [number, number, number, number];
  const seen = new Map<number, Sum>(), print = new Map<number, Sum>();
  const note = (all: Map<number, Sum>, k: number, r: number, g: number, l: number) => { const c = all.get(k) ?? [0, 0, 0, 0]; c[0]++; c[1] += r; c[2] += g; c[3] += l; all.set(k, c); };
  let body = 0;
  for (let y = 0; y < height; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] >= SOLID) { if (a < 0) a = x; b = x; }
    const wide = b - a;
    if (a < 0 || wide < width * 0.6) continue; // (a neck, a cap)
    for (let x = a; x <= b; x++) {
      const in01 = (x - a) / wide, side = Math.min(in01, 1 - in01);
      if (side < 0.05) continue; // (its very edge is in shadow)
      const at = (y * width + x) * 4, [r, g, l] = [data[at], data[at + 1], data[at + 2]], k = (r >> 5) << 10 | (g >> 5) << 5 | l >> 5;
      body++;
      if (Math.max(r, g, l) - Math.min(r, g, l) > 60) note(print, k, r, g, l);
      if (side <= 0.18) note(seen, k, r, g, l);
    }
  }
  const top = (all: Map<number, Sum>) => [...all.values()].sort((a, b) => b[0] - a[0])[0];
  const hex = (c: Sum) => `#${c.slice(1).map((n) => Math.round(n / c[0]).toString(16).padStart(2, "0")).join("")}`;
  const most = top(seen);
  if (!most) return "#c9a36a";
  const [r, g, l] = most.slice(1).map((n) => n / most[0]), white = Math.min(r, g, l) > 170 && Math.max(r, g, l) - Math.min(r, g, l) < 34;
  if (!white) return hex(most);
  const printed = top(print);
  return printed && printed[0] >= body * 0.03 ? hex(printed) : "#e6d3a0";
}
/** Is this a cut-out as `trimmed` makes it: a whole WebP, inside the limits, with no metadata (a square box fills its
 *  own picture, with nothing see-through around it). Its shape is noted on the way, so a family copy knows it for one that was sent. */
async function made(b: Buffer): Promise<boolean> {
  if (b.length > PIC_BYTES || kindOf(b) !== "webp" || b.readUInt32LE(4) + 8 !== b.length) return false;
  try {
    const m = await sharp(b, { limitInputPixels: CUT_SIDE * CUT_SIDE, failOn: "error" }).metadata();
    if (!(m.format === "webp" && !!m.width && !!m.height && m.width <= CUT_SIDE && m.height <= CUT_SIDE && !m.exif && !m.icc && !m.xmp && !(m.pages && m.pages > 1))) return false;
    shapes.set(versionOf(b), shapeOf(await pixels(b, CUT_SIDE * CUT_SIDE)));
    return true;
  } catch { return false; }
}
/** How much of a cut-out's height has a side missing (a hand held it, or the photo had something in front): what people
 *  keep is much the same left and right, so the middle of each row falls near one straight line, however it leans. A
 *  bite pushes the middle over. Shares of the height, 0 for a clean one. */
function bitten({ data, width, height }: Pixels): number {
  const mids: { y: number; m: number }[] = [];
  let most = 0;
  for (let y = 0; y < height; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] >= SOLID) { if (a < 0) a = x; b = x; }
    if (a >= 0) { mids.push({ y, m: (a + b) / 2 }); most = Math.max(most, b - a + 1); }
  }
  const half = Math.floor(mids.length / 2), middle = (l: number[]) => l.sort((a, b) => a - b)[Math.floor(l.length / 2)] ?? 0;
  const lean = middle(mids.slice(0, half).map((p, i) => (mids[i + half].m - p.m) / (mids[i + half].y - p.y))), at = middle(mids.map((p) => p.m - lean * p.y));
  return mids.filter((p) => Math.abs(p.m - lean * p.y - at) > most * 0.04).length / height;
}
/** The image service's answer (the photo with its background gone) as it's kept: only the thing itself, its edges tight
 *  around it, small, with no metadata. Null when the cut isn't a good one. */
export async function trimmed(png: Buffer): Promise<Buffer | null> {
  try {
    const { data, width, height } = await pixels(png, 40_000_000);
    let x0 = width, y0 = height, x1 = -1, y1 = -1, solid = 0, haze = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4 + 3, a = data[at];
      if (a < 24) { data[at] = 0; continue; }
      if (a >= 232) solid++; else haze++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1, all = width * height;
    if (solid < all * 0.03 || haze > solid * 0.35 || w < 24 || h < 24) return null;
    // (a box that fills its photo to every edge is whole; anything else the photo cropped on three sides never was, and
    // would stand there with flat edges)
    const cropped = [x0 <= 1, y0 <= 1, x1 >= width - 2, y1 >= height - 2].filter(Boolean).length;
    if (cropped >= 3 && solid < all * 0.94) return null;
    const out = await sharp(data, { raw: { width, height, channels: 4 } }).timeout({ seconds: SECONDS }).extract({ left: x0, top: y0, width: w, height: h })
      .resize({ width: CUT_SIDE, height: CUT_SIDE, fit: "inside", withoutEnlargement: true }).webp({ quality: 82, alphaQuality: 90 }).toBuffer();
    const cut = await pixels(out, CUT_SIDE * CUT_SIDE);
    if (bitten(cut) > 0.06) return null;
    return await made(out) ? out : null;
  } catch { return null; }
}
export const store = (code: string, cut: Buffer) => keep(code, cut, CUTS);
let measuring: Promise<number> | null = null;
/** Cut-outs kept before this OS last started: each one's shape worked out again, once, in the background. Says how many. */
export function measure(): Promise<number> {
  return measuring ??= (async () => {
    let n = 0;
    for (const [code, e] of [...index(CUTS)]) {
      if (shapes.has(e.v)) continue;
      const p = read(code, CUTS);
      if (p && await made(p.bytes)) n++;
    }
    return n;
  })().finally(() => { measuring = null; });
}
/** The page with the photos and the cut-outs of the barcodes on it. A barcode a person gave the plain picture has no
 *  cut-out here, so nothing that draws from the page can show it. */
export function withPictures(view: KitchenView, extra: string[] = []): KitchenView {
  const v = withPics(view, extra), have = index(CUTS), plain = new Set(v.plain), cuts: Record<string, Cut> = {};
  for (const code of have.size ? codesOn(v, extra) : []) {
    const e = plain.has(code) ? undefined : have.get(code), shape = e && shapes.get(e.v);
    if (e && shape) cuts[code] = { v: e.v, ...shape };
  }
  return Object.keys(cuts).length ? { ...v, cuts } : v;
}
