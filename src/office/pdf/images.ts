// Pictures in a redacted copy are written by this code, never copied (round 14): a picture's bytes are only its
// samples, which can't carry anything but colours, so nothing can hide after them, in a JPEG's comment or EXIF, or in
// a JPEG 2000 box. Every picture (an image XObject, its soft mask or stencil mask, an inline image) is decoded first:
//  - stored with filters this code reads (Flate, LZW, ASCIIHex, ASCII85, run length, with or without a predictor):
//    its samples exactly, exactly width × height × components × bits per component (each row to a whole byte), in its
//    own colour space, canonical (round 16): every bit of a row past its last sample (the padding to a whole byte)
//    zero, nothing after the last row; and as they draw (round 17): its /Decode applied (written without one), an
//    Indexed value above hival brought down to it, two of its colours that are the same bytes written as one;
//  - any other (DCT, JPX, JBIG2, CCITT, a broken one): as the second reader (pdf.js) draws it, alone on a page of its
//    own size, one pixel a sample: 8-bit RGB, grey when every pixel is grey, one bit when every pixel is black or
//    white, and a stencil mask as a stencil (painted where pdf.js painted).
// Then it's written again: Flate-compressed samples (lossless; the copy can be bigger than the original), or, where
// the platform can make one, a JPEG for a picture that was a JPEG, keeping only SOI, DQT, SOF, DHT, SOS and EOI.
// A picture this can't do that for (too big to draw, a colour key on samples that changed space, a matte that would
// change) stays out: redact.ts draws the pages that use it as pictures. What this wrote is listed by fingerprint
// (`ours`): the sweep (sweep.ts) lets only those samples through unsearched. No DOM. Built from ISO 32000-1 §7.4
// (filters), §8.9.5 (image dictionaries), §8.9.6 (masks), §8.9.7 (inline images), §11.6.5.3 (soft-mask images).
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFContext, type PDFObject } from "@cantoo/pdf-lib";
import { fromLatin1, isDict, isName, latin1, parseContent, streamBytes, type Op, type Val } from "./content.ts";
import { fingerprint } from "./fontscrub.ts";
import type { Reader } from "./pdfread.ts";
import { passOn } from "./signals.ts";
import { own } from "./model.ts";

const N = (s: string) => PDFName.of(s);
/** A picture's samples as this code will write them. `exact`: the picture's own samples in its own colour space (its
 *  dictionary's colour space and bits per component stay; its /Decode is applied to them and goes); otherwise what
 *  pdf.js drew. */
export type Samples =
  | { kind: "exact"; data: Uint8Array }
  | { kind: "rgb" | "gray"; w: number; h: number; data: Uint8Array; jpeg?: Uint8Array }
  | { kind: "bits"; w: number; h: number; data: Uint8Array } // (1 bit, DeviceGray: 0 black, 1 white)
  | { kind: "mask"; w: number; h: number; data: Uint8Array }; // (a stencil: 0 is painted, /Decode [0 1])
/** What every picture became: by its stream (an image XObject or mask), or by its key (an inline image, `inlineKey`).
 *  `null`: it couldn't be, and the pages that draw it go as pictures. */
export type Rewritten = { streams: Map<PDFStream, Samples | null>; inline: Map<string, Samples | null> };
export const NONE: Rewritten = { streams: new Map(), inline: new Map() };
const MAX_PIXELS = 32_000_000; // (pdfread.ts draws no more than that at once)
const READABLE = new Set(["FlateDecode", "Fl", "LZWDecode", "LZW", "ASCIIHexDecode", "AHx", "ASCII85Decode", "A85", "RunLengthDecode", "RL"]);
const ABBR: Record<string, string> = { W: "Width", H: "Height", BPC: "BitsPerComponent", CS: "ColorSpace", D: "Decode", DP: "DecodeParms", F: "Filter", IM: "ImageMask", I: "Interpolate" };
const FILTER_ABBR: Record<string, string> = { AHx: "ASCIIHexDecode", A85: "ASCII85Decode", LZW: "LZWDecode", Fl: "FlateDecode", RL: "RunLengthDecode", CCF: "CCITTFaxDecode", DCT: "DCTDecode" };
const COLOUR_ABBR: Record<string, string> = { G: "DeviceGray", RGB: "DeviceRGB", CMYK: "DeviceCMYK", I: "Indexed" };

/** How many components a colour space has (null: not one a picture can be drawn in, or unreadable). */
export function componentsOf(ctx: PDFContext, cs: PDFObject | undefined, depth = 0): number | null {
  const v = cs instanceof PDFRef ? ctx.lookup(cs) : cs;
  if (depth > 8 || v === undefined) return null;
  if (v instanceof PDFName) { const n = own(COLOUR_ABBR, v.decodeText()) ?? v.decodeText(); return n === "DeviceGray" ? 1 : n === "DeviceRGB" ? 3 : n === "DeviceCMYK" ? 4 : null; }
  if (!(v instanceof PDFArray) || !v.size()) return null;
  const fam = v.lookup(0), name = fam instanceof PDFName ? own(COLOUR_ABBR, fam.decodeText()) ?? fam.decodeText() : "";
  if (name === "CalGray" || name === "Indexed" || name === "Separation") return 1;
  if (name === "CalRGB" || name === "Lab") return 3;
  if (name === "ICCBased") { const s = v.lookup(1); const n = s instanceof PDFStream ? s.dict.lookup(N("N")) : undefined; return n instanceof PDFNumber ? n.asNumber() : null; }
  if (name === "DeviceN") { const names = v.lookup(1); return names instanceof PDFArray ? names.size() : null; }
  return name ? componentsOf(ctx, fam, depth + 1) : null;
}
const num = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : undefined);
/** The bytes exactly a picture's samples take: each row to a whole byte. */
export const sampleBytes = (w: number, h: number, comps: number, bpc: number) => Math.ceil((w * comps * bpc) / 8) * h;
/** A picture's samples as this code writes them (round 16): exactly its rows, every bit past a row's last sample zero
 *  (the padding each row has to a whole byte when width × components × bits isn't a multiple of 8); nothing after the
 *  last row. Only samples in this form are ever let through the sweep unsearched (they carry colours, nothing else). */
export function canonSamples(data: Uint8Array, w: number, h: number, comps: number, bpc: number): Uint8Array {
  const rowBits = w * comps * bpc, row = Math.ceil(rowBits / 8), out = data.slice(0, row * h), tail = rowBits % 8;
  if (tail) { const keep = (0xff << (8 - tail)) & 0xff; for (let y = 0; y < h; y++) out[y * row + row - 1] &= keep; }
  return out;
}
/** What a picture's colour space is, for writing its samples as they draw (round 17): its components, the range each
 *  decodes into by default (§8.9.5.2, Table 90: an Indexed picture's index from 0 to 2^bits − 1, Lab's and ICCBased's
 *  their /Range, every other space 0 to 1), and an Indexed space's hival and colour table. */
export type Space = { comps: number; range: number[]; indexed?: { hival: number; m: number; table: Uint8Array | null } };
const bytesOf = (ctx: PDFContext, o: PDFObject | undefined): Uint8Array | null => {
  const v = o instanceof PDFRef ? ctx.lookup(o) : o;
  if (v instanceof PDFString || v instanceof PDFHexString) return v.asBytes();
  return v instanceof PDFStream ? streamBytes(v) : null;
};
export function spaceOf(ctx: PDFContext, cs: PDFObject | undefined, bpc: number, depth = 0): Space | null {
  const v = cs instanceof PDFRef ? ctx.lookup(cs) : cs, comps = componentsOf(ctx, v);
  if (depth > 8 || !comps) return null;
  const unit = () => Array.from({ length: comps * 2 }, (_, k) => k % 2);
  if (!(v instanceof PDFArray)) return { comps, range: unit() };
  const fam = v.lookup(0), name = fam instanceof PDFName ? own(COLOUR_ABBR, fam.decodeText()) ?? fam.decodeText() : "";
  const nums = (a: PDFObject | undefined, n: number) => { const x = a instanceof PDFRef ? ctx.lookup(a) : a; if (!(x instanceof PDFArray) || x.size() < n) return null; const out = x.asArray().slice(0, n).map((e) => num(e instanceof PDFRef ? ctx.lookup(e) : e)); return out.every((e) => e !== undefined) ? out as number[] : null; };
  if (name === "Indexed") {
    const base = componentsOf(ctx, v.lookup(1)), hival = num(v.lookup(2));
    if (!base || hival === undefined) return null;
    return { comps: 1, range: [0, 2 ** bpc - 1], indexed: { hival: Math.max(0, Math.floor(hival)), m: base, table: bytesOf(ctx, v.get(3)) } };
  }
  if (name === "Lab") { const d = v.lookup(1); return { comps: 3, range: [0, 100, ...(nums(d instanceof PDFDict ? d.get(N("Range")) : undefined, 4) ?? [-100, 100, -100, 100])] }; }
  if (name === "ICCBased") { const s = v.lookup(1); return { comps, range: nums(s instanceof PDFStream ? s.dict.get(N("Range")) : undefined, comps * 2) ?? unit() }; }
  return { comps, range: unit() };
}
/** The samples a picture is written with (round 17): its own, with no more in them than what they draw. A sample's
 *  value is what its /Decode makes it (§8.9.5.2), written so the default /Decode gives the same (the picture is then
 *  written without one): a /Decode [1 1] draws every sample white, so every sample is written white. Two colours of an
 *  Indexed space's table that are the same bytes draw the same, so every sample of one is written as the first, and a
 *  value past hival as hival. A 16-bit sample's low byte draws (finer shades), so it stays. Null: the picture can't be
 *  written exactly that way (a /Decode no whole sample stands for, a colour key over samples that change, a /Decode
 *  that isn't one pair a component): the pages that draw it go as pictures. */
export function drawnSamples(data: Uint8Array, w: number, h: number, bpc: number, sp: Space, decode: number[] | null, mask: boolean, colourKey: boolean): Uint8Array | null {
  const comps = mask ? 1 : sp.comps, max = 2 ** bpc - 1, out = canonSamples(data, w, h, comps, bpc);
  const range = mask ? [0, 1] : sp.range, hi = sp.indexed && !mask ? Math.min(max, sp.indexed.hival) : max;
  if (decode && (decode.length < comps * 2 || decode.slice(0, comps * 2).some((x) => !Number.isFinite(x)))) return null;
  // each component's map from a sample to the sample the default /Decode draws the same
  const maps: (Uint32Array | null)[] = [];
  for (let c = 0; c < comps; c++) {
    const d0 = decode ? decode[c * 2] : range[c * 2], d1 = decode ? decode[c * 2 + 1] : range[c * 2 + 1], r0 = range[c * 2], r1 = range[c * 2 + 1];
    if (r1 === r0) return null;
    const t = new Uint32Array(max + 1); let same = true;
    for (let s = 0; s <= max; s++) {
      const v = d0 + (s * (d1 - d0)) / max, raw = ((v - r0) * max) / (r1 - r0), k = Math.round(raw);
      if (Math.abs(raw - k) > 1e-6 * Math.max(1, max)) return null; // (no whole sample draws it)
      t[s] = Math.max(0, Math.min(hi, k));
      if (t[s] !== s) same = false;
    }
    maps.push(same ? null : t);
  }
  // an Indexed space: every value written as the first colour in the table with the same bytes (one past the table's
  // end drawn alike with every other past it)
  if (sp.indexed && !mask) {
    const { m, table } = sp.indexed, first = new Map<string, number>(), t = maps[0] ?? Uint32Array.from({ length: max + 1 }, (_, s) => s);
    const keyOf = (i: number) => (table && (i + 1) * m <= table.length ? Array.from(table.subarray(i * m, i * m + m)).join(",") : "past");
    const to = new Uint32Array(max + 1);
    for (let i = 0; i <= hi; i++) { const k = keyOf(i); if (!first.has(k)) first.set(k, i); to[i] = first.get(k)!; }
    let same = true;
    for (let s = 0; s <= max; s++) { t[s] = to[t[s]]; if (t[s] !== s) same = false; }
    maps[0] = same ? null : t;
  }
  if (maps.every((t) => !t)) return out;
  if (colourKey) return null; // (the key is over the samples as they were)
  const rowBits = w * comps * bpc, row = Math.ceil(rowBits / 8);
  for (let y = 0; y < h; y++) for (let x = 0; x < w * comps; x++) {
    const t = maps[x % comps];
    if (!t) continue;
    const bit = y * row * 8 + x * bpc;
    if (bpc === 16) { const at = bit >> 3, v = t[(out[at] << 8) | out[at + 1]]; out[at] = v >> 8; out[at + 1] = v & 255; continue; }
    if (bpc === 8) { out[bit >> 3] = t[out[bit >> 3]]; continue; }
    const at = bit >> 3, shift = 8 - bpc - (bit & 7), msk = max << shift;
    out[at] = (out[at] & ~msk) | (t[(out[at] & msk) >> shift] << shift);
  }
  return out;
}
/** The filters a picture's dictionary names, by their full names. */
function filtersOf(f: PDFObject | Val | undefined): string[] | null {
  const list = f instanceof PDFArray ? f.asArray() : Array.isArray(f) ? f : f === undefined || f === null ? [] : [f];
  const out: string[] = [];
  for (const x of list) { const n = x instanceof PDFName ? x.decodeText() : isName(x as Val) ? (x as { n: string }).n : null; if (n === null) return null; out.push(own(FILTER_ABBR, n) ?? n); }
  return out;
}
const decodeOf = (ctx: PDFContext, o: PDFObject | undefined): number[] | null | false => {
  const v = o instanceof PDFRef ? ctx.lookup(o) : o;
  if (v === undefined) return null;
  if (!(v instanceof PDFArray)) return false;
  const out = v.asArray().map((e) => num(e instanceof PDFRef ? ctx.lookup(e) : e));
  return out.every((e) => e !== undefined) ? out as number[] : false;
};
/** An image XObject's (or mask's) samples as they draw (drawnSamples), when its filters are ones this reads; null when
 *  they aren't (pdf.js draws it); false when they are but can't be written exactly (its pages go as pictures). */
export function exactSamples(ctx: PDFContext, s: PDFStream): Uint8Array | null | false {
  const d = s.dict, fs = filtersOf(d.lookup(N("Filter")));
  if (!fs || !fs.every((f) => READABLE.has(f))) return null;
  const w = num(d.lookup(N("Width"))), h = num(d.lookup(N("Height"))), mask = d.lookup(N("ImageMask"))?.toString() === "true";
  const bpc = mask ? 1 : num(d.lookup(N("BitsPerComponent"))), sp = mask ? { comps: 1, range: [0, 1] } : bpc ? spaceOf(ctx, d.get(N("ColorSpace")), bpc) : null;
  if (!w || !h || !bpc || !sp || ![1, 2, 4, 8, 16].includes(bpc) || w * h > MAX_PIXELS * 4) return null;
  const data = streamBytes(s), need = sampleBytes(w, h, sp.comps, bpc);
  if (!data || data.length < need) return null;
  const dec = decodeOf(ctx, d.get(N("Decode")));
  if (dec === false) return false;
  return drawnSamples(data, w, h, bpc, sp, dec, mask, d.lookup(N("Mask")) instanceof PDFArray) ?? false;
}

// ── inline images ────────────────────────────────────────
/** The key an inline image is known by: its dictionary and its data. */
export const inlineKey = (op: Op) => `${fingerprint(latin1(JSON.stringify(op.image?.dict.d ?? {})))}:${fingerprint(op.image?.data ?? new Uint8Array(0))}`;
const ival = (d: Record<string, Val>, k: string) => own(d, k) ?? own(d, Object.keys(ABBR).find((a) => ABBR[a] === k) ?? "");
/** An inline image's colour space as an object (§8.9.7: an abbreviated name, a name in the resources' /ColorSpace, or
 *  an Indexed array written in place). */
export function inlineSpace(ctx: PDFContext, v: Val | undefined, res: PDFDict | undefined): PDFObject | undefined {
  const conv = (x: Val, depth: number): PDFObject | undefined => {
    if (depth > 4) return undefined;
    if (typeof x === "number") return PDFNumber.of(x);
    if (isName(x)) return N(own(COLOUR_ABBR, x.n) ?? x.n);
    if (x && typeof x === "object" && "s" in x) return PDFHexString.of(Array.from(x.s, (b) => b.toString(16).padStart(2, "0")).join(""));
    if (Array.isArray(x)) { const a = x.map((e) => conv(e, depth + 1)); return a.every(Boolean) ? ctx.obj(a as PDFObject[]) : undefined; }
    return undefined;
  };
  if (isName(v)) { const full = own(COLOUR_ABBR, v.n) ?? v.n; return ["DeviceGray", "DeviceRGB", "DeviceCMYK"].includes(full) ? N(full) : res?.lookupMaybe(N("ColorSpace"), PDFDict)?.get(N(v.n)); }
  return v === undefined ? undefined : conv(v, 0);
}
/** An inline image's samples as they draw (exactSamples), its colour space resolved through `space`. */
export function inlineSamples(ctx: PDFContext, op: Op, space: (v: Val | undefined) => PDFObject | undefined): Uint8Array | null | false {
  if (!op.image) return null;
  const d = op.image.dict.d, fs = filtersOf(ival(d, "Filter"));
  if (!fs || !fs.every((f) => READABLE.has(f))) return null;
  const n = (v: Val | undefined) => (typeof v === "number" ? v : undefined), mask = ival(d, "ImageMask") === true;
  const w = n(ival(d, "Width")), h = n(ival(d, "Height")), bpc = mask ? 1 : n(ival(d, "BitsPerComponent")), sp = mask ? { comps: 1, range: [0, 1] } : bpc ? spaceOf(ctx, space(ival(d, "ColorSpace")), bpc) : null;
  if (!w || !h || !bpc || !sp || ![1, 2, 4, 8, 16].includes(bpc)) return null;
  // the same filters and parameters on a stream of its own, undone by the code every stream is (§7.4)
  const dict = ctx.obj({}) as PDFDict, dp = ival(d, "DecodeParms");
  if (fs.length) dict.set(N("Filter"), ctx.obj(fs.map((f) => N(f))));
  if (isDict(dp)) dict.set(N("DecodeParms"), toParms(ctx, dp.d)); else if (Array.isArray(dp)) dict.set(N("DecodeParms"), ctx.obj(dp.map((x) => (isDict(x) ? toParms(ctx, x.d) : null))));
  const data = fs.length ? streamBytes(PDFRawStream.of(dict, op.image.data)) : op.image.data, need = sampleBytes(w, h, sp.comps, bpc);
  if (!data || data.length < need) return null;
  const dv = ival(d, "Decode");
  if (dv !== undefined && !(Array.isArray(dv) && dv.every((x) => typeof x === "number"))) return false;
  return drawnSamples(data, w, h, bpc, sp, (dv as number[] | undefined) ?? null, mask, Array.isArray(ival(d, "Mask"))) ?? false;
}
/** Everything under content that draws (pages, forms, patterns, Type 3 glyphs): its inline images. */
function inlineImages(doc: PDFDocument): Op[] {
  const ctx = doc.context, out: Op[] = [], seen = new Set<PDFObject>();
  const scan = (s: PDFObject | undefined) => { const x = s instanceof PDFRef ? ctx.lookup(s) : s; if (!(x instanceof PDFStream) || seen.has(x)) return; seen.add(x); const b = streamBytes(x); if (b && b.includes(73)) for (const o of parseContent(b)) if (o.op === "BI" && o.image) out.push(o); };
  for (const p of doc.getPages()) { const c = p.node.get(N("Contents")), cv = c instanceof PDFRef ? ctx.lookup(c) : c; for (const r of cv instanceof PDFArray ? cv.asArray() : [c]) scan(r); }
  for (const [, o] of ctx.enumerateIndirectObjects()) {
    if (o instanceof PDFStream && (o.dict.get(N("Subtype")) === N("Form") || o.dict.has(N("PatternType")))) scan(o);
    if (o instanceof PDFDict) { const cp = o.lookupMaybe(N("CharProcs"), PDFDict); if (cp) for (const [, v] of cp.entries()) scan(v); }
  }
  return out;
}

// ── decoding the rest with the second reader ─────────────
type Job = { key: PDFStream | string; w: number; h: number; mask: boolean; jpeg: boolean; image: (ctx: PDFContext) => PDFRef };
/** Every picture in `doc` decoded (see the top): exactly where this can, else drawn by `reader`. `encodeJpeg`: the
 *  platform's JPEG encoder, for a picture that was a JPEG (none: Flate). */
export async function rewriteImages(doc: PDFDocument, reader: Reader, encodeJpeg?: (rgba: Uint8Array, w: number, h: number) => Promise<Uint8Array | null>): Promise<Rewritten> {
  const ctx = doc.context, out: Rewritten = { streams: new Map(), inline: new Map() }, jobs: Job[] = [];
  for (const [, o] of ctx.enumerateIndirectObjects()) {
    if (!(o instanceof PDFStream) || o.dict.get(N("Subtype")) !== N("Image")) continue;
    const exact = exactSamples(ctx, o);
    if (exact) { out.streams.set(o, { kind: "exact", data: exact }); continue; }
    if (exact === false) { out.streams.set(o, null); continue; } // (read, but no samples draw it exactly: its pages go as pictures)
    const w = num(o.dict.lookup(N("Width"))), h = num(o.dict.lookup(N("Height")));
    if (!w || !h || w * h > MAX_PIXELS) { out.streams.set(o, null); continue; }
    const fs = filtersOf(o.dict.lookup(N("Filter"))) ?? [];
    jobs.push({ key: o, w, h, mask: o.dict.lookup(N("ImageMask"))?.toString() === "true", jpeg: fs.includes("DCTDecode"), image: (c) => { const d = o.dict.clone(c); d.delete(N("SMask")); d.delete(N("Mask")); return c.register(PDFRawStream.of(d, o instanceof PDFRawStream ? o.contents : new Uint8Array(0))); } });
  }
  for (const op of inlineImages(doc)) {
    const key = inlineKey(op);
    if (out.inline.has(key) || !op.image) continue;
    const d = op.image.dict.d, w = typeof ival(d, "Width") === "number" ? ival(d, "Width") as number : 0, h = typeof ival(d, "Height") === "number" ? ival(d, "Height") as number : 0;
    const fs = filtersOf(ival(d, "Filter")) ?? [];
    if (fs.every((f) => READABLE.has(f))) continue; // (decoded exactly where it's written: canonContent's hook)
    if (!w || !h || w * h > MAX_PIXELS) { out.inline.set(key, null); continue; }
    const cs = ival(d, "ColorSpace"), csName = isName(cs) ? own(COLOUR_ABBR, cs.n) ?? cs.n : null;
    if (cs !== undefined && !(csName && ["DeviceGray", "DeviceRGB", "DeviceCMYK"].includes(csName)) && ival(d, "ImageMask") !== true) { out.inline.set(key, null); continue; } // (a named or indexed space: not worth guessing)
    out.inline.set(key, null);
    jobs.push({ key, w, h, mask: ival(d, "ImageMask") === true, jpeg: fs.includes("DCTDecode"), image: (c) => {
      const dict = c.obj({ Type: "XObject", Subtype: "Image", Width: w, Height: h }) as PDFDict;
      if (ival(d, "ImageMask") === true) dict.set(N("ImageMask"), c.obj(true)); else { dict.set(N("ColorSpace"), N(csName ?? "DeviceGray")); const b = ival(d, "BitsPerComponent"); if (typeof b === "number") dict.set(N("BitsPerComponent"), PDFNumber.of(b)); }
      dict.set(N("Filter"), c.obj(fs.map((f) => N(f))));
      const dp = ival(d, "DecodeParms"); if (isDict(dp)) dict.set(N("DecodeParms"), toParms(c, dp.d)); else if (Array.isArray(dp)) dict.set(N("DecodeParms"), c.obj(dp.map((x) => (isDict(x) ? toParms(c, x.d) : null))));
      const dec = ival(d, "Decode"); if (Array.isArray(dec)) dict.set(N("Decode"), c.obj(dec.filter((x): x is number => typeof x === "number")));
      return c.register(PDFRawStream.of(dict, op.image!.data));
    } });
  }
  if (!jobs.length) return out;
  // each picture alone on a page its own size, one point a sample, drawn in black when it's a stencil
  const tmp = await PDFDocument.load(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), { updateMetadata: false }), tc = tmp.context;
  const at = new Map<number, Job>();
  for (const j of jobs) {
    const page = tmp.addPage([j.w, j.h]), ref = j.image(tc);
    page.node.set(N("Resources"), tc.obj({ XObject: tc.obj({ I: ref }) }));
    // (a picture over magenta: one pdf.js can't draw at all leaves the page magenta, and is known by that)
    page.node.set(N("Contents"), tc.register(tc.flateStream(j.mask ? `q 0 g ${j.w} 0 0 ${j.h} 0 0 cm /I Do Q` : `q 1 0 1 rg 0 0 ${j.w} ${j.h} re f Q q ${j.w} 0 0 ${j.h} 0 0 cm /I Do Q`)));
    at.set(tmp.getPageCount() - 1, j);
  }
  const rd = await reader.open(await tmp.save({ useObjectStreams: false, updateFieldAppearances: false }));
  try {
    for (const [pi, j] of at) {
      let s: Samples | null = null;
      try {
        const img = await rd.render(pi, { scale: 1, annotations: false, allLayers: true });
        if (img.w === j.w && img.h === j.h) s = samplesFrom(img.rgba, j.w, j.h, j.mask);
        if (s && s.kind === "rgb" && j.jpeg && encodeJpeg) { const jpg = await encodeJpeg(new Uint8Array(img.rgba.buffer, img.rgba.byteOffset, img.rgba.byteLength), j.w, j.h); if (jpg) s.jpeg = jpegWithoutNotes(jpg); }
      } catch (e) { passOn(e); s = null; }
      if (typeof j.key === "string") out.inline.set(j.key, s); else out.streams.set(j.key, s);
    }
  } finally { await rd.close(); }
  return out;
}
function toParms(c: PDFContext, d: Record<string, Val>): PDFDict {
  const o = c.obj({}) as PDFDict;
  for (const [k, v] of Object.entries(d)) if (typeof v === "number") o.set(N(k), PDFNumber.of(v)); else if (typeof v === "boolean") o.set(N(k), c.obj(v));
  return o;
}
/** What pdf.js drew of a picture as samples (see the top); null when it drew nothing (the magenta under it shows). */
function samplesFrom(rgba: Uint8ClampedArray, w: number, h: number, mask: boolean): Samples | null {
  const n = w * h, row = Math.ceil(w / 8);
  const bits = (painted: (k: number) => boolean) => { const out = new Uint8Array(row * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!painted(y * w + x)) out[y * row + (x >> 3)] |= 0x80 >> (x & 7); return out; };
  if (mask) return { kind: "mask", w, h, data: bits((k) => rgba[k * 4] < 128) };
  let blank = true;
  for (let k = 0; k < n && blank; k++) if (rgba[k * 4] !== 255 || rgba[k * 4 + 1] !== 0 || rgba[k * 4 + 2] !== 255) blank = false;
  if (blank) return null;
  let grey = true, bw = true;
  for (let k = 0; k < n && grey; k++) { const r = rgba[k * 4], g = rgba[k * 4 + 1], b = rgba[k * 4 + 2]; if (r !== g || g !== b) grey = false; else if (r !== 0 && r !== 255) bw = false; }
  if (grey && bw) return { kind: "bits", w, h, data: bits((k) => rgba[k * 4] === 0) };
  if (grey) { const out = new Uint8Array(n); for (let k = 0; k < n; k++) out[k] = rgba[k * 4]; return { kind: "gray", w, h, data: out }; }
  const out = new Uint8Array(n * 3); for (let k = 0; k < n; k++) { out[k * 3] = rgba[k * 4]; out[k * 3 + 1] = rgba[k * 4 + 1]; out[k * 3 + 2] = rgba[k * 4 + 2]; }
  return { kind: "rgb", w, h, data: out };
}

/** A JPEG with nothing but what decoding needs (ISO/IEC 10918-1 B.1.1: the whole marker structure, through every scan
 *  of a progressive JPEG and the tables between scans): COM and every APPn but APP14 (Adobe's colour transform) go,
 *  and so does anything after EOI. Anything it can't follow comes back as it was. */
export function jpegWithoutNotes(b: Uint8Array): Uint8Array {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b;
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  for (;;) {
    while (i < b.length && b[i] === 0xff && b[i + 1] === 0xff) i++; // fill bytes
    if (i + 2 > b.length || b[i] !== 0xff) return b;
    const m = b[i + 1];
    if (m === 0xd9) { parts.push(b.subarray(i, i + 2)); break; } // EOI: nothing after it is kept
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { parts.push(b.subarray(i, i + 2)); i += 2; continue; }
    if (i + 4 > b.length) return b;
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) return b;
    const note = m === 0xfe || (m >= 0xe0 && m <= 0xef && m !== 0xee); // (APP14, Adobe's colour transform, is how the samples are to be read)
    if (!note) parts.push(b.subarray(i, i + 2 + len));
    i += 2 + len;
    if (m === 0xda) { // a scan: its entropy-coded data runs to the next marker that isn't a stuffed 0xFF00 or a restart
      const start = i;
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++;
      if (i + 1 >= b.length) return b;
      parts.push(b.subarray(start, i));
    }
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ── writing them ─────────────────────────────────────────
/** The dictionary entries and bytes a picture is written with: its own entries (`keep`, already copied) adjusted for
 *  what its samples became, Flate (or our JPEG), and the fingerprint the sweep knows it by. Null: it can't be. */
export function writeSamples(ctx: PDFContext, s: Samples, keep: PDFDict, colourKey: boolean): { stream: PDFRawStream; mark: string } | null {
  if (s.kind !== "exact" && (colourKey || keep.has(N("Matte")))) return null; // (a colour key or matte in the old colour space wouldn't mean the same)
  const d = keep.clone(ctx);
  for (const k of ["Filter", "DecodeParms", "Length", "SMaskInData", "Decode"]) d.delete(N(k)); // (exact samples are as the default /Decode draws them: drawnSamples)
  if (s.kind !== "exact") {
    d.set(N("Width"), PDFNumber.of(s.w)); d.set(N("Height"), PDFNumber.of(s.h));
    if (s.kind === "mask") { d.set(N("ImageMask"), ctx.obj(true)); d.delete(N("ColorSpace")); d.delete(N("BitsPerComponent")); d.set(N("Decode"), ctx.obj([0, 1])); }
    else { d.delete(N("ImageMask")); d.set(N("ColorSpace"), N(s.kind === "rgb" ? "DeviceRGB" : "DeviceGray")); d.set(N("BitsPerComponent"), PDFNumber.of(s.kind === "bits" ? 1 : 8)); }
    if (s.kind === "rgb" && s.jpeg) { d.set(N("Filter"), N("DCTDecode")); return { stream: PDFRawStream.of(d, s.jpeg), mark: fingerprint(s.jpeg) }; }
  }
  const z = ctx.flateStream(s.data);
  for (const [k, v] of z.dict.entries()) if (k.decodeText() !== "Length") d.set(k, v);
  return { stream: PDFRawStream.of(d, z.contents), mark: fingerprint(s.data) };
}
/** An inline image written again (canonContent's hook): its dictionary's drawing keys and its samples, in hex
 *  (ASCIIHex can't hold "EI", so a reader can't end it early). Null: it can't be, and it goes. */
export function inlineAgain(op: Op, samples: Samples | null): { dict: Record<string, Val>; data: Uint8Array } | null {
  if (!op.image || !samples) return null;
  const src = op.image.dict.d, d: Record<string, Val> = {};
  const hex = (b: Uint8Array) => latin1(`${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}>`);
  if (samples.kind === "exact") {
    for (const [k, v] of Object.entries(src)) { const full = ABBR[k] ?? k; if (["Width", "Height", "BitsPerComponent", "ColorSpace", "ImageMask", "Interpolate", "Intent"].includes(full)) d[k] = v; } // (no /Decode: drawnSamples)
    d.F = { n: "AHx" };
    return { dict: d, data: hex(samples.data) };
  }
  d.W = samples.w; d.H = samples.h;
  if (samples.kind === "mask") { d.IM = true; d.D = [0, 1]; } else { d.CS = { n: samples.kind === "rgb" ? "RGB" : "G" }; d.BPC = samples.kind === "bits" ? 1 : 8; }
  if (ival(src, "Interpolate") === true) d.I = true;
  d.F = { n: "AHx" };
  return { dict: d, data: hex(samples.data) };
}
/** The fingerprint the sweep knows an inline image this wrote by: its samples. */
export const inlineMark = (data: Uint8Array) => fingerprint(data);
export { fromLatin1 };
