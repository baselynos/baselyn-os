// Making a PDF smaller ("Reduce file size"). No DOM: pictures are decoded and encoded through the same codec redaction
// uses (the worker's OffscreenCanvas, or the tests'). Built from ISO 32000-1 §7.3.8 and §7.4 (streams and filters),
// §7.5.7 (object streams), §8.9.5 (image dictionaries, sample data), §8.3 (how big a picture is drawn: the CTM), and
// Adobe's help article on reducing file size. What it does:
//  - every picture drawn at more than 1.5× the chosen resolution is resampled down to it (an average of the pixels each
//    new pixel covers) and stored as JPEG (photos) or Flate, whichever is smaller; its soft mask goes with it;
//  - streams stored without compression are compressed;
//  - everything nothing points at is dropped (tidy.ts), and objects go into object streams.
// Pictures it can't read (JPEG 2000, JBIG2, fax, indexed or 16-bit colour, masks with odd decodes) are left as they are.
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, type PDFContext, type PDFDocument } from "@cantoo/pdf-lib";
import { formContent, pageContent, parseContent, resourcesOf, streamBytes, walk, type Op, type Res } from "./content.ts";
import type { Mat } from "./model.ts";
import { PRODUCER } from "./model.ts";
import { dropSignatures, openDoc } from "./ops.ts";
import { getCodec } from "./redact.ts";
import { saveTidy } from "./tidy.ts";

const N = (s: string) => PDFName.of(s);
export type OptimiseReport = { before: number; after: number; pictures: number; kept: number; compressed: number; dropped: number; /** a digital signature, which a smaller copy can't keep (it's written whole) */ unsigned?: boolean };
const num = (o: unknown) => (o instanceof PDFNumber ? o.asNumber() : 0);

/** How big each picture is drawn (the largest, in points), over every page and the forms drawn on them. */
function drawnSizes(doc: PDFDocument): Map<PDFStream, { w: number; h: number }> {
  const ctx = doc.context, out = new Map<PDFStream, { w: number; h: number }>();
  const run = (ops: Op[], res: Res, ctm: Mat, depth: number) => walk(ctx, ops, res, ctm, {
    image: (_i, _n, m, x) => { const w = Math.hypot(m[0], m[1]), h = Math.hypot(m[2], m[3]), was = out.get(x); out.set(x, { w: Math.max(w, was?.w ?? 0), h: Math.max(h, was?.h ?? 0) }); },
    form: (_i, _n, m, x) => { if (depth > 8) return; const fc = formContent(ctx, x, res); if (fc) run(fc.ops, fc.res, m, depth + 1); },
  });
  for (const p of doc.getPages()) {
    const src = pageContent(ctx, p.node.get(N("Contents")));
    if (src) run(parseContent(src), resourcesOf(ctx, p.node.get(N("Resources")) ?? p.node.getInheritableAttribute(N("Resources"))), [1, 0, 0, 1, 0, 0], 0);
  }
  return out;
}
/** Average the pixels each new pixel covers (8 bits per sample, `n` samples a pixel). */
export function resample(src: Uint8Array, w: number, h: number, n: number, nw: number, nh: number): Uint8Array {
  const out = new Uint8Array(nw * nh * n), sx = w / nw, sy = h / nh;
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(h, Math.floor((y + 1) * sy)));
    for (let x = 0; x < nw; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(w, Math.floor((x + 1) * sx))), count = (y1 - y0) * (x1 - x0);
      for (let c = 0; c < n; c++) {
        let sum = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) sum += src[(yy * w + xx) * n + c];
        out[(y * nw + x) * n + c] = Math.round(sum / count);
      }
    }
  }
  return out;
}
const space = (d: PDFDict): 1 | 3 | null => {
  const cs = d.lookup(N("ColorSpace")), name = cs instanceof PDFName ? cs.decodeText() : cs instanceof PDFArray ? (cs.lookup(0) as PDFName | undefined)?.decodeText?.() : "";
  if (name === "DeviceGray" || name === "CalGray") return 1;
  if (name === "DeviceRGB" || name === "CalRGB") return 3;
  if (name === "ICCBased") { const s = (cs as PDFArray).lookup(1); const n = s instanceof PDFStream ? num(s.dict.lookup(N("N"))) : 0; return n === 1 ? 1 : n === 3 ? 3 : null; }
  return null;
};
const filtersOf = (d: PDFDict) => { const f = d.lookup(N("Filter")); return f instanceof PDFArray ? f.asArray().map((x) => (x as PDFName).decodeText?.() ?? "") : f instanceof PDFName ? [f.decodeText()] : []; };

/** A picture's samples (8-bit, 1 or 3 per pixel), or null when it isn't one this can read. */
async function samples(x: PDFStream): Promise<{ w: number; h: number; n: 1 | 3; data: Uint8Array; jpeg: boolean } | null> {
  const d = x.dict, w = num(d.lookup(N("Width"))), h = num(d.lookup(N("Height"))), filters = filtersOf(d);
  if (!w || !h || d.has(N("Decode")) || d.lookup(N("ImageMask"))?.toString() === "true" || d.has(N("Mask"))) return null;
  const n = space(d), codec = getCodec();
  if (filters[filters.length - 1] === "DCTDecode") {
    if (filters.length > 1 || !codec.decodeJpeg || !(x instanceof PDFRawStream) || !n) return null;
    const img = await codec.decodeJpeg(x.contents);
    if (!img || img.w !== w || img.h !== h) return null;
    const data = new Uint8Array(w * h * n);
    for (let k = 0; k < w * h; k++) { if (n === 1) data[k] = img.rgba[k * 4]; else { data[k * 3] = img.rgba[k * 4]; data[k * 3 + 1] = img.rgba[k * 4 + 1]; data[k * 3 + 2] = img.rgba[k * 4 + 2]; } }
    return { w, h, n, data, jpeg: true };
  }
  if (!n || num(d.lookup(N("BitsPerComponent"))) !== 8 || filters.some((f) => !["FlateDecode", "Fl", "LZWDecode", "RunLengthDecode", "ASCIIHexDecode", "ASCII85Decode"].includes(f))) return null;
  const raw = streamBytes(x);
  return raw && raw.length >= w * h * n ? { w, h, n, data: raw.subarray(0, w * h * n), jpeg: false } : null;
}

/** A smaller copy of the PDF. `dpi`: the resolution pictures are brought down to. */
export async function optimise(bytes: Uint8Array, opts: { dpi?: number; quality?: number; password?: string } = {}): Promise<{ bytes: Uint8Array; report: OptimiseReport }> {
  const dpi = opts.dpi ?? 150, doc = await openDoc(bytes, opts.password), ctx = doc.context, codec = getCodec();
  const report: OptimiseReport = { before: bytes.length, after: 0, pictures: 0, kept: 0, compressed: 0, dropped: 0 };
  if (dropSignatures(doc)) report.unsigned = true; // (a smaller copy is written whole: a signature in it would only say the file changed after signing)
  const sizes = drawnSizes(doc), replaced = new Map<PDFStream, PDFRef>();
  for (const [x, drawn] of sizes) {
    const w = num(x.dict.lookup(N("Width"))), h = num(x.dict.lookup(N("Height")));
    const nw = Math.max(1, Math.ceil((drawn.w / 72) * dpi)), nh = Math.max(1, Math.ceil((drawn.h / 72) * dpi));
    if (w <= nw * 1.5 && h <= nh * 1.5) continue; // close enough already
    const img = await samples(x);
    if (!img) { report.kept++; continue; }
    const tw = Math.min(w, nw), th = Math.min(h, nh), small = resample(img.data, w, h, img.n, tw, th);
    // the soft mask, brought down the same way
    let smask: PDFRef | undefined;
    const sm = x.dict.lookup(N("SMask"));
    if (sm instanceof PDFStream) {
      const m = await samples(sm);
      if (!m || m.n !== 1) { report.kept++; continue; }
      smask = ctx.register(ctx.flateStream(resample(m.data, m.w, m.h, 1, tw, th), { Type: "XObject", Subtype: "Image", Width: tw, Height: th, ColorSpace: "DeviceGray", BitsPerComponent: 8 } as any));
    }
    const dict: Record<string, unknown> = { Type: "XObject", Subtype: "Image", Width: tw, Height: th, ColorSpace: img.n === 1 ? "DeviceGray" : "DeviceRGB", BitsPerComponent: 8, ...(smask ? { SMask: smask } : {}) };
    for (const k of ["Intent", "Interpolate", "OC", "Metadata"]) { const v = x.dict.get(N(k)); if (v) dict[k] = v; }
    let jpg: Uint8Array | null = null;
    if (codec.encodeJpeg) {
      const rgba = new Uint8Array(tw * th * 4);
      for (let k = 0; k < tw * th; k++) { const r = img.n === 1 ? small[k] : small[k * 3], g = img.n === 1 ? small[k] : small[k * 3 + 1], b = img.n === 1 ? small[k] : small[k * 3 + 2]; rgba.set([r, g, b, 255], k * 4); }
      jpg = await codec.encodeJpeg(rgba, tw, th);
      if (jpg) { dict.ColorSpace = "DeviceRGB"; }
    }
    const flate = ctx.flateStream(small, { ...dict, ColorSpace: img.n === 1 ? "DeviceGray" : "DeviceRGB" } as any);
    const stream = jpg && (img.jpeg || jpg.length < flate.contents.length) ? ctx.stream(jpg, { ...dict, Filter: "DCTDecode" } as any) : flate;
    const was = x instanceof PDFRawStream ? x.contents.length : Infinity;
    if (stream.contents.length >= was) { report.kept++; continue; }
    replaced.set(x, ctx.register(stream));
    report.pictures++;
  }
  // point every resource dictionary at the smaller pictures
  if (replaced.size) for (const [, o] of ctx.enumerateIndirectObjects()) {
    const d = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : null, xo = d?.lookup(N("XObject"));
    if (!(xo instanceof PDFDict)) continue;
    for (const [k, v] of xo.entries()) { const t = v instanceof PDFRef ? ctx.lookup(v) : v; if (t instanceof PDFStream && replaced.has(t)) xo.set(k, replaced.get(t)!); }
  }
  for (const p of doc.getPages()) { const xo = (p.node.Resources())?.lookup(N("XObject")); if (xo instanceof PDFDict) for (const [k, v] of xo.entries()) { const t = v instanceof PDFRef ? ctx.lookup(v) : v; if (t instanceof PDFStream && replaced.has(t)) xo.set(k, replaced.get(t)!); } }
  report.compressed = compressRaw(ctx);
  doc.setProducer(PRODUCER);
  const before = [...ctx.enumerateIndirectObjects()].length;
  const out = await saveTidy(doc, { pagesChanged: false });
  report.dropped = Math.max(0, before - [...ctx.enumerateIndirectObjects()].length);
  report.after = out.length;
  return { bytes: out, report };
}
/** Streams stored without any filter get Flate (pictures and fonts included; what's already compressed is left). */
function compressRaw(ctx: PDFContext): number {
  let n = 0;
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream) || o.dict.has(N("Filter")) || o.contents.length < 512) continue;
    const d: Record<string, unknown> = {};
    for (const [k, v] of o.dict.entries()) if (k.decodeText() !== "Length") d[k.decodeText()] = v;
    const z = ctx.flateStream(o.contents, d as any);
    if (z.contents.length < o.contents.length * 0.9) { ctx.assign(ref, z); n++; }
  }
  return n;
}
