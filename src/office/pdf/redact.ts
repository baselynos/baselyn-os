// True redaction: what's under a mark is taken out of the file, not covered up. No DOM (pictures go through a codec the
// worker or the test provides). Built from ISO 32000-1/-2: §12.5.6.23 (redaction annotations: what applying one means),
// §7.8 and §8–9 through content.ts, §8.9 (image dictionaries, sample data, masks), §8.10 (form XObjects), §8.11
// (optional content), §11.6.5 (soft masks), §12.5 (annotations), §12.7 (forms), §14.3 (metadata), §14.7 (structure:
// alt and actual text), §14.9.4 (ActualText), §7.11.4 (embedded files), §12.6.4.16 (JavaScript actions); and Adobe's
// help article on removing sensitive content.
// The rule: when in doubt, remove more. Anything that touches a mark at all and can't be cut exactly goes whole.
// By default the copy is flattened first (flatten.ts): every comment, form field and link that shows is drawn into its
// page (one with no appearance drawn from its own entries, markup.ts, or, if a reader draws it and this can't, its page
// made a picture), every annotation goes, and the copy keeps no form, links, bookmarks, labels, layers or title (layers
// worked out as a viewer works them out: what shows stays without its condition, what doesn't goes); every resource
// keeps only what it's drawn with, renamed R1, R2…, and every content stream is written from its tokens (rebuild.ts),
// so nothing outside what the page draws can hold a word. Kept on request (`keepInteractive`, "less safe"), they lose the words under the
// boxes by matching (terms.ts), as below; a copy whose boxed words can't all be read is flattened anyway.
//  - text: every glyph whose box touches a mark leaves the content stream (an outlined glyph's box grows by its
//    stroke); the glyphs after it stay exactly where they were (the gap is written as a TJ adjustment). A font it
//    can't measure loses the whole run that touches a mark.
//  - pictures: the pixels under a mark are blanked, and made see-through (the picture's own mask, or a new one), so
//    the mark shows blank paper; every page and form that draws the picture gets that one cleaned copy. A picture that
//    can't be decoded here (JPEG 2000, JBIG2, fax) is replaced everywhere by nothing. Inline pictures under a mark go.
//  - shapes: one that touches a mark (a stroke counts its width, joins and caps) goes whole; a filled rectangle or a
//    straight stroked line crossing one is cut at the mark's edges. A clip outline that touches one becomes an empty
//    clip; a rectangle clip stays, and what it paints is handled on its own.
//  - forms inside the page (form XObjects): the content under every mark they're drawn under (in their own space,
//    whatever page or form draws them) is taken out of one cleaned copy that replaces the original everywhere. A form
//    draws in the state it's drawn in (§8.10.1), text state included.
//  - a soft mask drawn under a mark is cut the same way (its group, in the space it was set in), and the page is drawn
//    as a picture too.
//  - annotations whose box touches a mark go, with their popups and replies; a form field with any widget under a mark
//    goes whole (its value and every widget, on every page); marked content's alt and actual text goes (in place,
//    wherever that property list is used) for anything taken out or drawn under a mark.
//  - each page is cut under its own marks only: a content stream two pages draw is copied for each.
//  - what this can't take apart exactly (a pattern, a shading, a soft mask, a transparency group or a Type 3 font under
//    a mark) makes that page a picture after the cut: drawn by pdf.js, the marks blank in it, its text gone.
//  - hidden content goes unless it's asked to be kept: hidden layers, invisible text, what's outside the crop box,
//    hidden comments and fields.
// The result is never the source cleaned: it's a new file rebuilt from scratch (rebuild.ts) with only the pages, what
// they use, the comments, fields, links, bookmarks and labels that stay, and the title if asked; attachments,
// thumbnails, tags, XMP, scripts and the rest are never copied. The boxes are drawn in a stream of their own. Before
// it's handed back, verify.ts checks it with a second reader; a page that fails becomes a picture and the file is
// checked again; anything still failing means nothing is saved.
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFObjectCopier, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream, type PDFContext, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import { pruneWidgets } from "./prune.ts";
import {
  NEW_TEXT, Joiner, boxThrough, canonContent, rewriteShow, quoteMoves, keepTokens, daFont, daWith, formContent, placed, sameLine, spaceBetween, fromLatin1, grow, stdWidth, isDict, isName, isStr, latin1, pageContent, parseContent, resourcesOf, streamBytes, strokeReach, textOfStr, touches, walk, writeVal,
  type Font, type Glyph, type Inherited, type MaskSite, type Placed, type Op, type Pen, type Res, type Subpath, type TextState, type Val,
} from "./content.ts";
import { PRODUCER, at, inv, mul, type Mat, type Rect } from "./model.ts";
import { dropSignatures, openDoc } from "./ops.ts";
import { readOutline, writeOutline, type OutlineItem } from "./outline.ts";
import type { Reader } from "./pdfread.ts";
import { saveTidy } from "./tidy.ts";
import { drawMissing } from "./form.ts";
import { annotRect, flattenAnnotations, placeAppearance, type Flattened } from "./flatten.ts";
import { unflatWhy } from "./form.ts";
import { neutralFonts } from "./fontnames.ts";
import { neutralProfiles } from "./profiles.ts";
import { inlineKey, jpegWithoutNotes, rewriteImages, type Rewritten as PictureSamples } from "./images.ts";
import { textPainter, type TextPainter } from "./markup.ts";
import { rebuild, type PageOut } from "./rebuild.ts";
import { codeLength, codesDrawn, drFonts, fingerprint, fontCensus, locateAt, scrubFonts, programBytes, type FontCheck, type Scrubbed } from "./fontscrub.ts";
import { BOXES, pixelsOf, quadTouches, verifyRedaction, withoutBoxes } from "./verify.ts";
import { holds, matcher } from "./terms.ts";
import { hasXfa, removeXfa } from "./xfa.ts";
import { passOn } from "./signals.ts";

const N = (s: string) => PDFName.of(s);
const ID: Mat = [1, 0, 0, 1, 0, 0];
export type RedactMark = { page: number; rects: Rect[] };
export type Codec = {
  /** draws words with the system's fonts (a free-text comment whose letters no standard font has) */
  drawText?: TextPainter;
  decodeJpeg?: (bytes: Uint8Array) => Promise<{ w: number; h: number; rgba: Uint8Array } | null>;
  encodeJpeg?: (rgba: Uint8Array, w: number, h: number) => Promise<Uint8Array | null>;
};
export type RedactReport = {
  pages: number; signed: boolean; glyphs: number; runs: number; images: number; imagesRemoved: number; inline: number; shapes: number; shapesCut: number; shapesKept: number;
  annotations: number; fields: number; tags: number; unreadable: number; boxes: number; metadata: string[]; hidden: string[]; mentions: number;
  /** what the rebuilt copy leaves out that the source had (attachments, thumbnails, tags, scripts…) */
  left: string[];
  /** fonts whose removed glyphs were scrubbed; words from under the marks also taken out of descriptive text */
  fonts: number; implicit: number;
  /** pages made into pictures (zero-based), and why */
  pictures: { page: number; why: string[] }[];
  /** what the second reader checked */
  checked: string[];
  /** the copy is flattened (the default): what was drawn into the pages, what went; null when links, bookmarks and
   *  form fields were kept on request */
  flattened: (Flattened & { bookmarks: boolean; labels: boolean; layers: boolean; title: boolean }) | null;
  /** why a copy asked to keep them was flattened after all */
  flatWhy: string | null;
};
/** `pictures`: every redacted page becomes a picture; `dpi`: how sharp a page made into a picture is (default 300).
 *  Hidden content (hidden layers, invisible text, what's outside the visible page, hidden comments) is taken out unless
 *  `keepHidden`; of the document's properties only the title is ever kept, and only with `keepTitle`. */
/** `inside`: the searched words also match inside longer words ("John" in "Johnson"); without it a search matches whole
 *  words only (terms.ts). `testScrub`: for tests only, a stand-in for the font scrub (to show that a scrub that changes
 *  other text is caught and never saved). */
/** `keepInteractive`: keep links, bookmarks, page labels, layers, comments and form fields (less safe: the words under
 *  the boxes are taken out of them only where they can be matched). Without it (the default) the copy is flattened:
 *  every comment, form field and link that shows is drawn into its page first and the rest of that data never reaches
 *  the copy, and `keepTitle` doesn't apply. */
export type RedactOptions = { color?: string; terms?: string[]; inside?: boolean; password?: string; pictures?: boolean; dpi?: number; keepTitle?: boolean; keepHidden?: boolean; keepInteractive?: boolean; testScrub?: (doc: PDFDocument, removed: Map<PDFDict, Set<number>>) => Scrubbed;
  /** tests only: what writes the fonts' names again (fontnames.ts neutralFonts) */
  testNeutral?: (doc: PDFDocument, words: (s: string) => boolean) => Map<PDFDict, string>;
  /** tests only: the comparison outside the boxes (see outsideHarm), and the round-16 path cut turned off (the
   *  winding and dash phase of the pieces as before) to show the comparison catches it */
  testOutside?: OutsideTest; testCut?: "old" };
const newReport = (): RedactReport => ({ pages: 0, signed: false, glyphs: 0, runs: 0, images: 0, imagesRemoved: 0, inline: 0, shapes: 0, shapesCut: 0, shapesKept: 0, annotations: 0, fields: 0, tags: 0, unreadable: 0, boxes: 0, metadata: [], hidden: [], mentions: 0, left: [], fonts: 0, implicit: 0, pictures: [], checked: [], flattened: null, flatWhy: null });

// pictures: decoded and encoded by the worker (OffscreenCanvas), or by the tests; without one, a JPEG under a mark goes whole
let codec: Codec = {};
export const setCodec = (c: Codec) => { codec = c; };
export const getCodec = () => codec;
if (typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap !== "undefined") {
  codec = {
    drawText: textPainter((w, h) => new OffscreenCanvas(w, h) as never),
    decodeJpeg: async (b) => {
      try {
        const bmp = await createImageBitmap(new Blob([b as BlobPart], { type: "image/jpeg" }), { imageOrientation: "none", colorSpaceConversion: "none" } as ImageBitmapOptions);
        const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext("2d")!;
        g.drawImage(bmp, 0, 0);
        return { w: bmp.width, h: bmp.height, rgba: new Uint8Array(g.getImageData(0, 0, bmp.width, bmp.height).data.buffer) };
      } catch (e) { passOn(e); return null; }
    },
    encodeJpeg: async (rgba, w, h) => {
      try {
        const c = new OffscreenCanvas(w, h), g = c.getContext("2d")!;
        g.putImageData(new ImageData(Uint8ClampedArray.from(rgba), w, h), 0, 0);
        return new Uint8Array(await (await c.convertToBlob({ type: "image/jpeg", quality: 0.92 })).arrayBuffer());
      } catch (e) { passOn(e); return null; }
    },
  };
}
// the second reader (verify.ts, and drawing a page as a picture): pdf.js, loaded when a redaction is applied
let reader: Reader | null = null;
export const setReader = (r: Reader | null) => { reader = r; };
const getReader = async () => reader ?? (await import("./pdfread.ts")).pdfjsReader;

// ── What counts as under a mark ──────────────────────────
const inside = (x: number, y: number, r: Rect) => x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3];
/** Redaction's rule: a glyph whose box touches a mark at all is taken out. When in doubt, more goes, never less. */
export const glyphCovered = (g: Rect, rects: Rect[]) => rects.some((r) => touches(g, r) || inside(g[0] + g[2] / 2, g[1] + g[3] / 2, r));
/** Text editing's rule (the person's own words, nothing to hide): a glyph goes when its middle is in the line's box. */
export const glyphInLine = (g: Rect, rects: Rect[]) => rects.some((r) => inside(g[0] + g[2] / 2, g[1] + g[3] / 2, r));
const n = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : undefined);
const normRect = (a: PDFArray | undefined): Rect | null => { if (!a || a.size() < 4) return null; const v = [0, 1, 2, 3].map((k) => n(a.lookup(k)) ?? 0); return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.abs(v[2] - v[0]), Math.abs(v[3] - v[1])]; };
const TEXT_KEYS = ["ActualText", "Alt", "E"];

/** A rectangle minus other rectangles, as rectangles (all axis-aligned). */
export function subtract(r: Rect, cuts: Rect[]): Rect[] {
  let parts: Rect[] = [r];
  for (const c of cuts) {
    const next: Rect[] = [];
    for (const p of parts) {
      if (!touches(p, c)) { next.push(p); continue; }
      const x0 = p[0], y0 = p[1], x1 = p[0] + p[2], y1 = p[1] + p[3], cx0 = Math.max(x0, c[0]), cy0 = Math.max(y0, c[1]), cx1 = Math.min(x1, c[0] + c[2]), cy1 = Math.min(y1, c[1] + c[3]);
      if (cy0 > y0) next.push([x0, y0, p[2], cy0 - y0]);                 // below
      if (cy1 < y1) next.push([x0, cy1, p[2], y1 - cy1]);                // above
      if (cx0 > x0) next.push([x0, cy0, cx0 - x0, cy1 - cy0]);           // left
      if (cx1 < x1) next.push([cx1, cy0, x1 - cx1, cy1 - cy0]);          // right
    }
    parts = next.filter((q) => q[2] > 1e-3 && q[3] > 1e-3);
  }
  return parts;
}
/** The parts of segment p→q (as fractions 0…1) outside every rectangle. */
function outsideParts(p: [number, number], q: [number, number], rects: Rect[]): [number, number][] {
  let keep: [number, number][] = [[0, 1]];
  const dx = q[0] - p[0], dy = q[1] - p[1];
  for (const r of rects) {
    let t0 = 0, t1 = 1, ok = true; // Liang–Barsky: the part inside r
    for (const [pp, qq] of [[-dx, p[0] - r[0]], [dx, r[0] + r[2] - p[0]], [-dy, p[1] - r[1]], [dy, r[1] + r[3] - p[1]]] as [number, number][]) {
      if (Math.abs(pp) < 1e-12) { if (qq < 0) { ok = false; break; } continue; }
      const t = qq / pp;
      if (pp < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
      if (t0 > t1) { ok = false; break; }
    }
    if (!ok) continue;
    keep = keep.flatMap(([a, b]) => [[a, Math.min(b, t0)], [Math.max(a, t1), b]] as [number, number][]).filter(([a, b]) => b - a > 1e-6);
  }
  return keep;
}

// ── What a redaction collects as it goes ─────────────────
/** Where a content stream's findings go: the forms it draws under a mark, and what it can't take apart exactly. */
type Sink = { forms: Set<FormRec>; flags: Set<string>;
  /** where, in the stream's own space, the cut took out something that reached past a box (a glyph, a path that went
   *  whole, a cut line's ends, a picture's edge pixels): the only places outside the boxes the copy may draw differently */
  wide: Rect[];
  /** where a picture under a box was written again as a JPEG (round 17): it may draw a little differently all over, so
   *  the comparison outside the boxes leaves it out, but nothing of it outside the boxes was taken out, so a page that
   *  falls back to a picture never erases it there */
  loose: Rect[];
  /** every picture drawn here (an image XObject, an inline image by its key), where: one this code can't write again
   *  exactly (pdf.js drew it, or it's a JPEG again) may draw a little differently */
  pics: { x: PDFStream; box: Rect }[]; inl: { key: string; box: Rect }[] };
const newSink = (): Sink => ({ forms: new Set(), flags: new Set(), wide: [], loose: [], pics: [], inl: [] });
type Use = { ctm: Mat; rects: Rect[] };
/** A picture drawn under a mark: one use of it (or several drawn in the same place with the same marks over them), and
 *  the cleaned copy those uses draw instead (`to`). Every other use keeps drawing the picture as it was (round 15). */
type ImgRec = { x: PDFStream; ref: PDFRef; to: PDFRef; uses: Use[]; at?: { sink: Sink; box: Rect } };
/** A form drawn under a mark (or read for hidden content): one use of it, or several drawn in the same state with the
 *  same marks over them, the marks in its own space, and the copy those uses draw instead (`to`). Every other use of
 *  the form keeps drawing it as it was. */
type FormRec = { x: PDFStream; ref: PDFRef; to: PDFRef; bytes: Uint8Array | null; regions: Rect[]; from: Inherited[]; res: { res: Res; dict: PDFDict | undefined }[]; done: number; sink: Sink; mask?: boolean;
  /** where the copy is drawn: the stream that draws it (its sink) and the matrix there */
  placed?: { sink: Sink; ctm: Mat }[];
  /** a soft mask's group: the gs that set it (its copy is set by that gs alone), or `global` when no gs this code can
   *  rewrite set it (then it's swapped everywhere, as before: more goes, never less) */
  site?: MaskSite; global?: boolean };
/** What the cut collects for the rest of the work: pictures and forms to clean, where they went, which codes each font
 *  lost (and where, for the pages to draw as pictures if its program can't be scrubbed), and the words under each mark. */
type Collect = {
  images: Map<string, ImgRec>; forms: Map<string, FormRec>; redirect: Map<string, PDFRef>;
  removed: Map<PDFDict, { codes: Set<number>; sinks: Set<Sink> }>; phrases: Map<Rect, Joiner>;
};
type Ctx = {
  doc: PDFDocument; ctx: PDFContext; rects: Rect[]; report: RedactReport; textOnly?: boolean; hidden: boolean; scan: boolean; // scan: every form is read (hidden content, or layers that are off, may be anywhere)
  /** marks that touch or overlap read as one (a phrase under two overlapping marks is one phrase): each mark's first */
  cluster?: Map<Rect, Rect>;
  ocOff: (props: Val | undefined, res: PDFDict | undefined) => boolean; std: (base: string, ch: string) => number | undefined; depth: number;
  col: Collect | null; sink: Sink;
  /** tests only: the path cut as it was before round 16 */
  testCut?: "old";
};

// ── Pictures (§8.9.5, §8.9.6 masks, §11.6.5.3 soft-mask images) ──
/** Which pixels of a w×h picture drawn through `ctm` are under the marks (a pixel's width of margin around each). */
function coverMask(w: number, h: number, ctm: Mat, rects: Rect[]): Uint8Array | null {
  const det = ctm[0] * ctm[3] - ctm[1] * ctm[2];
  if (!w || !h || Math.abs(det) < 1e-12) return null;
  const im = inv(ctm), mask = new Uint8Array(w * h);
  let any = false;
  for (const r of rects) {
    const quad = ([[r[0], r[1]], [r[0] + r[2], r[1]], [r[0] + r[2], r[1] + r[3]], [r[0], r[1] + r[3]]] as [number, number][]).map(([x, y]) => { const [u, v] = at(im, x, y); return [u * w, (1 - v) * h] as [number, number]; });
    const xs = quad.map((p) => p[0]), ys = quad.map((p) => p[1]);
    const px0 = Math.max(0, Math.floor(Math.min(...xs)) - 1), px1 = Math.min(w - 1, Math.ceil(Math.max(...xs)) + 1), py0 = Math.max(0, Math.floor(Math.min(...ys)) - 1), py1 = Math.min(h - 1, Math.ceil(Math.max(...ys)) + 1);
    if (px0 > px1 || py0 > py1) continue;
    let s = 0; for (let k = 0; k < 4; k++) { const a = quad[k], b = quad[(k + 1) % 4]; s += a[0] * b[1] - b[0] * a[1]; }
    const sign = s >= 0 ? 1 : -1;
    const edges = quad.map((a, k) => { const b = quad[(k + 1) % 4], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return { a, dx: (b[0] - a[0]) / len, dy: (b[1] - a[1]) / len }; });
    for (let y = py0; y <= py1; y++) for (let x = px0; x <= px1; x++) {
      const cx = x + 0.5, cy = y + 0.5;
      if (edges.every((e) => sign * (e.dx * (cy - e.a[1]) - e.dy * (cx - e.a[0])) >= -1.2)) { mask[y * w + x] = 1; any = true; }
    }
  }
  return any ? mask : null;
}
/** Every use's covered pixels together. */
function coverOf(w: number, h: number, uses: Use[]): Uint8Array | null {
  let m: Uint8Array | null = null;
  for (const u of uses) { const k = coverMask(w, h, u.ctm, u.rects); if (!k) continue; if (!m) m = k; else for (let i = 0; i < m.length; i++) m[i] |= k[i]; }
  return m;
}
const filtersOf = (d: PDFDict) => { const f = d.lookup(N("Filter")); return f instanceof PDFArray ? f.asArray().map((x) => (x instanceof PDFName ? x.decodeText() : "")) : f instanceof PDFName ? [f.decodeText()] : []; };
const PLAIN_FILTERS = ["FlateDecode", "Fl", "LZWDecode", "LZW", "ASCIIHexDecode", "AHx", "ASCII85Decode", "A85", "RunLengthDecode", "RL"];
const isTrue = (o: PDFObject | undefined) => o instanceof PDFBool ? o.asBoolean() : o?.toString() === "true";
function components(d: PDFDict): number | null {
  if (isTrue(d.lookup(N("ImageMask")))) return 1;
  const cs = d.lookup(N("ColorSpace")), name = cs instanceof PDFName ? cs.decodeText() : cs instanceof PDFArray ? (cs.lookup(0) as PDFName)?.decodeText?.() : "";
  switch (name) {
    case "DeviceGray": case "G": case "CalGray": case "Indexed": case "I": case "Separation": return 1;
    case "DeviceRGB": case "RGB": case "CalRGB": case "Lab": return 3;
    case "DeviceCMYK": case "CMYK": return 4;
    case "ICCBased": { const s = (cs as PDFArray).lookup(1); return s instanceof PDFStream ? n(s.dict.lookup(N("N"))) ?? null : null; }
    case "DeviceN": { const names = (cs as PDFArray).lookup(1); return names instanceof PDFArray ? names.size() : null; }
  }
  return null;
}
/** Write one sample (`bpc` bits) at a bit offset. */
function putSample(data: Uint8Array, bit: number, bpc: number, v: number) {
  if (bpc === 8) { data[bit >> 3] = v; return; }
  if (bpc === 16) { data[bit >> 3] = v >> 8; data[(bit >> 3) + 1] = v & 255; return; }
  for (let b = 0; b < bpc; b++) { const on = (v >> (bpc - 1 - b)) & 1, k = bit + b; if (on) data[k >> 3] |= 0x80 >> (k & 7); else data[k >> 3] &= ~(0x80 >> (k & 7)); }
}
/** A copy of the dictionary's entries, but these keys. */
const entriesBut = (d: PDFDict, skip: string[]) => { const o: Record<string, PDFObject> = {}; for (const [k, v] of d.entries()) if (!skip.includes(k.decodeText())) o[k.decodeText()] = v; return o; };
/** The covered pixels of a plainly stored picture set to `value` (one number per component), in a new copy. */
function blankRaw(c: Ctx, x: PDFStream, w: number, h: number, comps: number, bpc: number, cover: Uint8Array, value: number[]): PDFRawStream | null {
  if (filtersOf(x.dict).some((f) => !PLAIN_FILTERS.includes(f)) || ![1, 2, 4, 8, 16].includes(bpc)) return null;
  const raw = streamBytes(x), row = Math.ceil((w * comps * bpc) / 8);
  if (!raw || raw.length < row * h) return null;
  const data = raw.slice(0, row * h);
  for (let y = 0; y < h; y++) for (let px = 0; px < w; px++) {
    if (!cover[y * w + px]) continue;
    for (let k = 0; k < comps; k++) putSample(data, y * row * 8 + (px * comps + k) * bpc, bpc, value[k] ?? 0);
  }
  return c.ctx.flateStream(data, entriesBut(x.dict, ["Length", "Filter", "DecodeParms"]) as never);
}
const decodeReversed = (d: PDFDict) => { const a = d.lookup(N("Decode")); return a instanceof PDFArray && (n(a.lookup(0)) ?? 0) > (n(a.lookup(1)) ?? 1); };
/** A soft mask (alpha) or stencil mask with what's under the marks made see-through. "keep": none of it is. */
async function cleanMask(c: Ctx, s: PDFStream, kind: "alpha" | "stencil", uses: Use[]): Promise<PDFStream | null | "keep"> {
  const d = s.dict, w = n(d.lookup(N("Width"))) ?? 0, h = n(d.lookup(N("Height"))) ?? 0, cover = coverOf(w, h, uses);
  if (!cover) return "keep";
  const f = filtersOf(d);
  if (f[f.length - 1] === "DCTDecode") { // an alpha channel stored as a JPEG: decoded, cleaned and kept losslessly
    if (kind !== "alpha" || f.length > 1 || !codec.decodeJpeg || d.has(N("Decode")) || !(s instanceof PDFRawStream)) return null;
    const img = await codec.decodeJpeg(s.contents);
    if (!img || img.w !== w || img.h !== h) return null;
    const a = new Uint8Array(w * h); for (let k = 0; k < w * h; k++) a[k] = cover[k] ? 0 : img.rgba[k * 4];
    return c.ctx.flateStream(a, { ...entriesBut(d, ["Length", "Filter", "DecodeParms", "ColorSpace", "BitsPerComponent"]), ColorSpace: N("DeviceGray"), BitsPerComponent: PDFNumber.of(8) } as never);
  }
  const bpc = kind === "stencil" ? 1 : n(d.lookup(N("BitsPerComponent"))) ?? 8, rev = decodeReversed(d);
  const clear = kind === "stencil" ? (rev ? 0 : 1) : rev ? 2 ** bpc - 1 : 0; // a stencil's "masked out", an alpha of nothing
  return blankRaw(c, s, w, h, 1, bpc, cover, [clear]);
}
const emptyImage = (ctx: PDFContext, alpha = false) => (alpha
  ? ctx.flateStream(Uint8Array.of(0), { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8 })
  : ctx.flateStream(Uint8Array.of(0xff), { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ImageMask: true, BitsPerComponent: 1 })); // paints nothing
/** The cleaned copy of a picture: its covered pixels blanked and see-through; null = it can't be done here. */
async function cleanPicture(c: Ctx, rec: ImgRec, cover: Uint8Array): Promise<PDFRawStream | null> {
  const x = rec.x, d = x.dict, ctx = c.ctx, w = n(d.lookup(N("Width"))) ?? 0, h = n(d.lookup(N("Height"))) ?? 0, f = filtersOf(d);
  const stencil = isTrue(d.lookup(N("ImageMask"))), smask = d.lookup(N("SMask")), mask = d.lookup(N("Mask"));
  const keyed = mask instanceof PDFArray && !(smask instanceof PDFStream);
  // its own mask, cleaned with it for these uses only, into the copy (round 15: never swapped where the picture is used
  // elsewhere, nor where another picture shares the mask)
  const own = async (m: PDFObject | undefined, kind: "alpha" | "stencil"): Promise<boolean> => {
    if (!(m instanceof PDFStream)) return true;
    const r = await cleanMask(c, m, kind, rec.uses); if (r === null) return false;
    if (r !== "keep") direct.set(kind === "alpha" ? "SMask" : "Mask", ctx.register(r));
    return true;
  };
  const direct = new Map<string, PDFRef>();
  if (!stencil && smask instanceof PDFStream && !(await own(smask, "alpha"))) return null;
  if (!stencil && !(smask instanceof PDFStream) && mask instanceof PDFStream && !(await own(mask, "stencil"))) return null;
  let out: PDFRawStream | null;
  if (f[f.length - 1] === "DCTDecode") {
    if (f.length > 1 || !codec.decodeJpeg || d.has(N("Decode")) || !(x instanceof PDFRawStream) || stencil || keyed) return null;
    const img = await codec.decodeJpeg(x.contents);
    if (!img || img.w !== w || img.h !== h) return null;
    for (let k = 0; k < w * h; k++) if (cover[k]) { img.rgba[k * 4] = img.rgba[k * 4 + 1] = img.rgba[k * 4 + 2] = 0; img.rgba[k * 4 + 3] = 255; }
    const dict = { ...entriesBut(d, ["Length", "Filter", "DecodeParms", "ColorSpace", "BitsPerComponent", "Decode"]), ColorSpace: N("DeviceRGB"), BitsPerComponent: PDFNumber.of(8) };
    const jpg = codec.encodeJpeg ? await codec.encodeJpeg(img.rgba, w, h) : null;
    if (jpg) out = ctx.stream(jpg, { ...dict, Filter: N("DCTDecode") } as never) as PDFRawStream;
    else { const rgb = new Uint8Array(w * h * 3); for (let k = 0; k < w * h; k++) { rgb[k * 3] = img.rgba[k * 4]; rgb[k * 3 + 1] = img.rgba[k * 4 + 1]; rgb[k * 3 + 2] = img.rgba[k * 4 + 2]; } out = ctx.flateStream(rgb, dict as never); }
  } else {
    const comps = components(d), bpc = stencil ? 1 : n(d.lookup(N("BitsPerComponent"))) ?? 8;
    if (!comps) return null;
    // a stencil paints nothing there; a colour-key mask hides the key's colour (so the covered pixels take it); else 0
    const value = stencil ? [decodeReversed(d) ? 0 : 1] : keyed ? Array.from({ length: comps }, (_, k) => n((mask as PDFArray).lookup(k * 2)) ?? 0) : new Array(comps).fill(0);
    out = blankRaw(c, x, w, h, comps, bpc, cover, value);
  }
  if (!out) return null;
  for (const [k, v] of direct) out.dict.set(N(k), v);
  if (!stencil && !(smask instanceof PDFStream) && !(mask instanceof PDFStream) && !keyed) { // no mask of its own: one that hides the covered pixels
    const a = new Uint8Array(w * h).fill(255); for (let k = 0; k < w * h; k++) if (cover[k]) a[k] = 0;
    out.dict.set(N("SMask"), ctx.register(ctx.flateStream(a, { Type: "XObject", Subtype: "Image", Width: w, Height: h, ColorSpace: "DeviceGray", BitsPerComponent: 8 })));
  }
  return out;
}
/** Every picture drawn under a mark: each use's copy (ImgRec) cleaned for the marks over that use, its masks with it.
 *  The picture itself is never changed (round 15: another page, or another place on this one, keeps drawing it). */
async function settlePictures(c: Ctx) {
  const col = c.col!, ctx = c.ctx;
  for (const r of col.images.values()) {
    const d = r.x.dict, cover = coverOf(n(d.lookup(N("Width"))) ?? 0, n(d.lookup(N("Height"))) ?? 0, r.uses);
    if (!cover) { ctx.assign(r.to, r.x); continue; } // drawn over a mark's edge, but no pixel of it is under one: this use draws it as it is
    const out = await cleanPicture(c, r, cover);
    ctx.assign(r.to, out ?? emptyImage(ctx));
    if (r.at && !out) r.at.sink.wide.push(r.at.box); // (gone whole)
    else if (r.at && filtersOf(d).includes("DCTDecode")) r.at.sink.loose.push(r.at.box); // (a JPEG again: all of it may draw differently, none of it outside the boxes went)
    if (out) c.report.images++; else c.report.imagesRemoved++;
  }
}

// ── Text ─────────────────────────────────────────────────
// ── One content stream ───────────────────────────────────
/** What a content stream's copy adds to a copy of its resources: by kind (XObject, ExtGState, Properties), each name
 *  (from the stream's allocator) and what it is. */
type Adds = Map<string, Map<string, PDFObject>>;
type Rewritten = { text: string; changed: boolean; adds: Adds; mcids: Set<number>; drop: Set<string> };
/** One name allocator per resources dictionary (round 15): a name for each thing a copy of the content adds, free in
 *  that dictionary's subdictionary of its kind (the dictionary the content draws with: its own, or the one it
 *  inherits, which is the one copied) and never given twice. */
function allocator(res: PDFDict | undefined): (kind: string) => string {
  const taken = new Map<string, Set<string>>();
  return (kind) => {
    let set = taken.get(kind);
    if (!set) { set = new Set((res?.lookupMaybe(N(kind), PDFDict)?.keys() ?? []).map((k) => k.decodeText())); taken.set(kind, set); }
    let n = set.size, nm: string;
    do nm = `R${++n}`; while (set.has(nm));
    set.add(nm);
    return nm;
  };
}
const fmtN = (v: number) => writeVal(Math.round(v * 1e4) / 1e4);
/** A closed path of four straight sides that line up with the axes: a rectangle in all but name. */
function boxy(sp: Subpath): boolean {
  if (sp.curves || sp.pts.length < 4 || sp.pts.length > 5) return false;
  const pts = sp.pts.length === 5 && sp.pts[4][0] === sp.pts[0][0] && sp.pts[4][1] === sp.pts[0][1] ? sp.pts.slice(0, 4) : sp.pts;
  if (pts.length !== 4 || (!sp.closed && sp.pts.length !== 5)) return false;
  return pts.every((p, k) => { const q = pts[(k + 1) % 4]; return Math.abs(p[0] - q[0]) < 1e-6 || Math.abs(p[1] - q[1]) < 1e-6; });
}
const hair = (b: Rect): Rect => [b[0], b[1], Math.max(b[2], 0.01), Math.max(b[3], 0.01)];
/** Marks that touch or overlap, gathered: each mark to the first of its group. */
function clusters(rects: Rect[]): Map<Rect, Rect> {
  const head = rects.map((_, i) => i), find = (i: number): number => (head[i] === i ? i : (head[i] = find(head[i])));
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) if (touches(rects[i], rects[j])) { const a = find(i), b = find(j); if (a !== b) head[Math.max(a, b)] = Math.min(a, b); }
  return new Map(rects.map((r, i) => [r, rects[find(i)]]));
}
/** Add a region (a mark in a form's own space) unless one already there holds it. */
function addRegion(list: Rect[], r: Rect) {
  if (list.some((q) => q[0] <= r[0] + 1e-6 && q[1] <= r[1] + 1e-6 && q[0] + q[2] >= r[0] + r[2] - 1e-6 && q[1] + q[3] >= r[1] + r[3] - 1e-6)) return;
  list.push(r);
}

async function rewrite(c: Ctx, ops: Op[], src: Uint8Array, res: Res, resDict: PDFDict | undefined, ctm0: Mat, from?: Inherited): Promise<Rewritten> {
  const edits = new Map<number, string>(), adds: Adds = new Map(), mcids = new Set<number>(), r = c.report, rects = c.rects, col = c.col;
  const wide = c.sink.wide, name = allocator(resDict), add = (kind: string, v: PDFObject) => { const nm = name(kind); (adds.get(kind) ?? adds.set(kind, new Map()).get(kind)!).set(nm, v); return nm; };
  const later: { i: number; ctm: Mat; x: PDFStream; from: Inherited }[] = []; // text editing: forms redone in a copy for this page
  const marks: { i: number; props: Val | undefined; hit: boolean }[] = [];
  let skipFrom = -1, skipDepth = 0, inherits = false;
  const hitMarks = () => { for (const m of marks) m.hit = true; };
  const flag = (why: string) => c.sink.flags.add(why);
  // a soft mask drawn under a mark is cut too: its group (a form) is cleaned like any form, in the space it was set in
  const throughMask = (pen: Pen, under: Rect[]) => {
    if (!col || !pen.mask || !under.length) return;
    const x = pen.mask.form, ref = c.ctx.getObjectRef(x), m = pen.mask.ctm, det = m[0] * m[3] - m[1] * m[2], site = pen.mask.site;
    if (!ref || Math.abs(det) < 1e-12) return;
    // one cut copy of the mask's group for each gs that set it (copy-on-write per use, round 15): that gs alone is
    // rewritten to set it (below, for a gs in this stream; a form drawn under it was already seen there)
    const key = site ? `mask ${ref.toString()}|${idOf(c, site.ops)}:${site.i}` : `mask ${ref.toString()}`;
    let rec = col.forms.get(key);
    if (!rec) { rec = { x, ref, to: c.ctx.nextRef(), bytes: streamBytes(x), regions: [], from: [], res: [], done: -1, sink: newSink(), mask: true, ...(site ? { site } : {}), global: !site || site.ops !== ops }; col.forms.set(key, rec); }
    if (site && site.ops === ops && !rec.global) sites.set(site.i, rec);
    c.sink.forms.add(rec);
    const im = inv(mul(m, x.dict.lookup(N("Matrix")) instanceof PDFArray ? ((x.dict.lookup(N("Matrix")) as PDFArray).asArray().map((v) => n(v) ?? 0) as Mat) : ID));
    for (const q of under) addRegion(rec.regions, boxThrough(im, q));
    if (!rec.from.length) rec.from.push({ ts: NEW_TEXT, pen: { lw: 1, cap: 0, join: 0, ml: 10, fillPat: false, strokePat: false, smask: false, clip: null } });
  };
  const doName = new Map<number, string>(); // which XObject each Do draws, so names nothing draws any more can be dropped
  const useName = new Map<object, string>(); // (each form or picture copy drawn here, under a name of its own)
  const sites = new Map<number, FormRec>(); // (the soft masks this stream's own gs operators set, cut for what's drawn here under a mark)
  const opText = (j: number) => fromLatin1(src.subarray(ops[j].start, ops[j].end));
  const pathText = (sps: Subpath[]) => sps.map((sp) => sp.ops.map(opText).join("\n")).join("\n");
  walk(c.ctx, ops, res, ctm0, {
    text: (i, glyphs, ts, ctm, tm, pen) => {
      const f = ts.font;
      if (skipFrom >= 0) { // in content a layer hides: none of it is painted, but where the text goes still moves on (§8.11.3.1)
        if (!f || !glyphs.length) { if (!c.textOnly) edits.set(i, ops[i].op === "'" ? "T*" : ops[i].op === "\"" ? quoteMoves(ops[i]) : ""); return; }
        if (c.textOnly) return;
        if (col) { const rec = col.removed.get(f.dict) ?? col.removed.set(f.dict, { codes: new Set(), sinks: new Set() }).get(f.dict)!; rec.sinks.add(c.sink); for (const g of glyphs) rec.codes.add(g.code); }
        edits.set(i, f.measured ? rewriteShow(ops[i], f, ts, glyphs.map(() => true)) : ops[i].op === "'" ? "T*" : ops[i].op === "\"" ? quoteMoves(ops[i]) : "");
        return;
      }
      if (!f || !glyphs.length) return;
      const invisible = c.hidden && ts.mode === 3; // (mode 7 draws nothing either, but it clips: it isn't hidden text)
      const reach = !c.textOnly && [1, 2, 5, 6].includes(ts.mode) ? Math.max(strokeReach(pen, ctm, true), strokeReach(pen, mul(ctm, tm), true)) : 0; // an outlined glyph's stroke reaches past its box
      const under = glyphs.map((g) => (c.textOnly ? glyphInLine(g.box, rects) : glyphCovered(reach ? grow(g.box, reach) : g.box, rects)));
      let gone = under.map((u) => invisible || u);
      if (!f.measured && gone.some(Boolean)) { gone = gone.map(() => true); r.runs++; }
      if (!gone.some(Boolean)) return;
      // text that also sets a clip (render modes 4–7): its glyphs shape what's drawn after it, so they can't simply go;
      // the page is drawn as a picture instead (from the copy with them in it), and their words and codes still count
      const clips = !c.textOnly && ts.mode >= 4 && under.some(Boolean);
      if (clips) flag("text that sets a clip (render mode 4–7)");
      if (!c.textOnly && f.type === "type3" && under.some(Boolean)) flag("a Type 3 font");
      if (!c.textOnly && pen.smask && under.some(Boolean)) { flag("a soft mask"); throughMask(pen, glyphs.filter((_, k) => under[k]).map((g) => g.box)); }
      if (invisible && !r.hidden.includes("invisible text")) r.hidden.push("invisible text");
      if (col) {
        // the codes this font lost (its glyphs are scrubbed from the copy's font), and the words under each mark
        const rec = col.removed.get(f.dict) ?? col.removed.set(f.dict, { codes: new Set(), sinks: new Set() }).get(f.dict)!;
        rec.sinks.add(c.sink);
        glyphs.forEach((g, k) => {
          if (gone[k]) rec.codes.add(g.code);
          if (!under[k]) return;
          if (!g.u || f.unread?.(g.code)) flag(UNREAD); // (its words are read by the second reader instead, below: none is missed silently)
          const m0 = rects.find((q) => glyphCovered(g.box, [q])) ?? rects[0], m = c.cluster?.get(m0) ?? m0;
          let ph = col.phrases.get(m); if (!ph) col.phrases.set(m, (ph = new Joiner()));
          ph.push(g.u || " ", placed(g, f)); // (the one joiner: by where the glyphs are)
        });
      }
      if (clips) { hitMarks(); return; } // (left as it is: the clip stays)
      r.glyphs += gone.filter(Boolean).length;
      glyphs.forEach((g, k) => { if (gone[k]) wide.push(reach ? grow(g.box, reach) : g.box); }); // (a glyph goes whole, whatever of it reaches past a box)
      edits.set(i, f.measured ? rewriteShow(ops[i], f, ts, gone) : ops[i].op === "'" ? "T*" : ops[i].op === "\"" ? quoteMoves(ops[i]) : "");
      hitMarks();
    },
    image: (i, name, ctm, x, pen) => {
      doName.set(i, name);
      if (skipFrom >= 0 && !c.textOnly) { edits.set(i, ""); return; } // (a hidden layer's picture)
      if (c.textOnly || !col) return;
      if (c.ocOff(undefined, x.dict.lookupMaybe(N("OC"), PDFDict))) { edits.set(i, ""); return; }
      const hit = rects.filter((q) => touches(boxThrough(ctm, [0, 0, 1, 1]), q));
      c.sink.pics.push({ x, box: boxThrough(ctm, [0, 0, 1, 1]) });
      if (!hit.length) return;
      hitMarks();
      if (pen.smask) { flag("a soft mask"); throughMask(pen, hit); }
      const ref = c.ctx.getObjectRef(x);
      if (!ref) { flag("a picture stored inside another object"); return; }
      // this use's own cleaned copy (round 15): drawn here instead of the picture; uses in the same place with the same
      // marks over them share one, and every other use (another page, no mark over it) keeps the picture as it was
      const key = `${ref.toString()}|${ctm.map((v) => v.toFixed(4)).join(",")}|${hit.map((q) => q.map((v) => v.toFixed(4)).join(",")).join(";")}`;
      let rec = col.images.get(key);
      if (!rec) { rec = { x, ref, to: c.ctx.nextRef(), uses: [{ ctm, rects: hit }], at: { sink: c.sink, box: boxThrough(ctm, [0, 0, 1, 1]) } }; col.images.set(key, rec); }
      const iw = n(x.dict.lookup(N("Width"))) ?? 1, ih = n(x.dict.lookup(N("Height"))) ?? 1, px = Math.max(Math.hypot(ctm[0], ctm[1]) / iw, Math.hypot(ctm[2], ctm[3]) / ih);
      wide.push(...hit.map((q) => grow(q, 2 * px))); // (whole picture pixels are cleaned, a pixel's margin round the box)
      let nm = useName.get(rec);
      if (!nm) { nm = add("XObject", rec.to); useName.set(rec, nm); }
      edits.set(i, `/${nm} Do`);
    },
    inlineImage: (i, ctm) => { if (skipFrom >= 0 && !c.textOnly) { edits.set(i, ""); return; } if (col && ops[i].image) c.sink.inl.push({ key: inlineKey(ops[i]), box: boxThrough(ctm, [0, 0, 1, 1]) }); if (!c.textOnly && rects.some((q) => touches(boxThrough(ctm, [0, 0, 1, 1]), q))) { edits.set(i, ""); wide.push(boxThrough(ctm, [0, 0, 1, 1])); r.inline++; hitMarks(); } },
    form: (i, name, ctm, x, st) => {
      doName.set(i, name);
      if (!x.dict.has(N("Resources"))) inherits = true;
      if (skipFrom >= 0 && !c.textOnly) { edits.set(i, ""); return; } // (a hidden layer's form: what it changes stays inside it)
      if (c.ocOff(undefined, x.dict.lookupMaybe(N("OC"), PDFDict))) { edits.set(i, ""); return; }
      const bb = x.dict.lookup(N("BBox")), box = bb instanceof PDFArray ? normRect(bb) : null;
      const hit = box ? rects.filter((q) => touches(boxThrough(ctm, box), q)) : rects;
      if (c.textOnly) { if (hit.length) later.push({ i, ctm, x, from: st }); return; }
      if (!col || (!hit.length && !c.scan)) return;
      if (hit.length) { // what encloses it (a span's actual text…) describes what's under the mark too
        hitMarks();
        const g = x.dict.lookup(N("Group"));
        if (g instanceof PDFDict && g.get(N("S")) === N("Transparency")) flag("a transparency group");
        if (st.pen.smask) { flag("a soft mask"); throughMask(st.pen, hit); }
      }
      const ref = c.ctx.getObjectRef(x);
      if (!ref) { if (hit.length) flag("a form stored inside another object"); return; }
      // this use's own copy: the marks over it in its own space, cut in the state it's drawn in. Uses drawn in the same
      // state with the same marks share one; every other use (another page, no mark over it) keeps the form as it was
      const regions: Rect[] = [], det = ctm[0] * ctm[3] - ctm[1] * ctm[2];
      if (hit.length && Math.abs(det) > 1e-12) { const im = inv(ctm); for (const q of hit) addRegion(regions, boxThrough(im, q)); }
      const inheritsRes = !x.dict.has(N("Resources"));
      const key = `${ref.toString()}|${stateKey(c, st)}|${inheritsRes ? idOf(c, resDict) : ""}|${regions.map((q) => q.map((v) => v.toFixed(4)).join(",")).join(";")}`;
      let rec = col.forms.get(key);
      if (!rec) { rec = { x, ref, to: c.ctx.nextRef(), bytes: streamBytes(x), regions, from: [st], res: inheritsRes ? [{ res, dict: resDict }] : [], done: -1, sink: newSink() }; col.forms.set(key, rec); }
      c.sink.forms.add(rec);
      (rec.placed ??= []).push({ sink: c.sink, ctm });
      let nm = useName.get(rec);
      if (!nm) { nm = add("XObject", rec.to); useName.set(rec, nm); }
      edits.set(i, `/${nm} Do`);
    },
    paint: (i, sps, ctm, op, clip, pen) => {
      if (skipFrom >= 0 && !c.textOnly) { if (op !== "n") edits.set(i, "n"); return; } // (a hidden layer's path: not painted, but a clip it sets still clips)
      if (c.textOnly || !sps.length) return;
      const strokes = ["S", "s", "B", "B*", "b", "b*"].includes(op), fills = !["S", "s", "n"].includes(op);
      const reachOf = (sp: Subpath) => (strokes ? strokeReach(pen, ctm, sp.curves || sp.closed || sp.pts.length > 2) : 0);
      const hitBy = (sp: Subpath, by: number) => rects.filter((q) => touches(grow(hair(sp.box), by), q)); // a straight line has no area: it's given a hair's width
      let keepClip = "";
      const wops: number[] = [];
      if (clip) {
        const last = Math.max(...sps.flatMap((sp) => sp.ops));
        for (let j = last + 1; j < i; j++) if (ops[j].op === "W" || ops[j].op === "W*") wops.push(j);
        if (sps.some((sp) => hitBy(sp, 0).length) && !sps.every((sp) => sp.rect || boxy(sp))) { // an outline clip touching a mark: an empty clip (hides more, never less)
          sps.forEach((sp, k) => sp.ops.forEach((j, m) => edits.set(j, k === 0 && m === 0 ? "0 0 0 0 re" : "")));
          if (op !== "n") edits.set(i, "n"); // nothing is painted inside an empty clip
          wide.push(...sps.map((sp) => sp.box)); // (what it let through is gone)
          r.shapes++; hitMarks(); return;
        }
        if (op === "n") return; // a rectangle clip carries nothing
        keepClip = `${pathText(sps)}\n${wops.map((j) => ops[j].op).join(" ") || "W"} n\n`; // the clip stays exactly as it was; what it paints is handled below
      }
      if (!sps.some((sp) => hitBy(sp, reachOf(sp)).length)) return;
      if ((fills && pen.fillPat) || (strokes && pen.strokePat)) flag("a pattern");
      if (pen.smask) { flag("a soft mask"); throughMask(pen, rects.filter((q) => sps.some((sp) => touches(grow(hair(sp.box), reachOf(sp)), q)))); }
      const fillOnly = op === "f" || op === "F" || op === "f*", strokeOnly = op === "S";
      const axis = Math.abs(ctm[1]) < 1e-9 && Math.abs(ctm[2]) < 1e-9;
      // the cut keeps the path's exact geometry (round 16): a rectangle's pieces go round the way it went (its winding,
      // so a hole another subpath makes stays a hole under either fill rule; the pieces never overlap), a line's pieces
      // keep their joins where they're still joined and the dash pattern where they are along it, and what can't be cut
      // exactly goes whole
      const out: string[] = [], apart: string[] = [], old = c.testCut === "old", dash = strokeOnly && !old ? pen.dash : undefined;
      for (const sp of sps) {
        const hit = hitBy(sp, reachOf(sp));
        if (!hit.length) { out.push(sp.ops.map(opText).join("\n")); continue; }
        if (fillOnly && axis && (sp.rect || boxy(sp))) { // a filled rectangle (re, or four straight sides): cut at the marks
          const im = inv(ctm), pts = sp.pts.slice(0, 4);
          let area = 0; for (let k = 0; k < pts.length; k++) { const a = pts[k], b = pts[(k + 1) % pts.length]; area += a[0] * b[1] - b[0] * a[1]; }
          for (const p of subtract(sp.box, hit)) {
            const [x0, y0] = at(im, p[0], p[1]), [x1, y1] = at(im, p[0] + p[2], p[1] + p[3]), lx = Math.min(x0, x1), ly = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
            out.push(area >= 0 || old ? `${fmtN(lx)} ${fmtN(ly)} ${fmtN(w)} ${fmtN(h)} re` : `${fmtN(lx)} ${fmtN(ly + h)} ${fmtN(w)} ${fmtN(-h)} re`); // (the way round it went: counter-clockwise, or clockwise)
          }
          r.shapesCut++; continue;
        }
        if (strokeOnly && !sp.curves && !sp.closed && !sp.rect && sp.pts.length >= 2) { // straight lines: cut where their paint (width and caps) meets a mark
          const by = strokeReach(pen, ctm, false), grown = rects.map((q) => grow(q, by)), runs: { path: string[]; from: number }[] = [];
          let along = 0, joined = false;
          for (let k = 0; k + 1 < sp.pts.length; k++) {
            const p = sp.pts[k], q = sp.pts[k + 1], len = Math.hypot(q[0] - p[0], q[1] - p[1]), pt = (t: number) => `${fmtN(p[0] + (q[0] - p[0]) * t)} ${fmtN(p[1] + (q[1] - p[1]) * t)}`;
            const parts = outsideParts(at(ctm, ...p), at(ctm, ...q), grown);
            parts.forEach(([a, b], n) => {
              if (n === 0 && a < 1e-9 && joined && runs.length) runs[runs.length - 1].path.push(`${pt(b)} l`); // (still joined at the corner: the join stays)
              else runs.push({ path: [`${pt(a)} m`, `${pt(b)} l`], from: along + a * len });
            });
            joined = parts.length > 0 && parts[parts.length - 1][1] > 1 - 1e-9;
            along += len;
          }
          // a dashed line: each piece starts the pattern where the line had it there (§8.4.3.6: every subpath starts it
          // again at the phase), so each is stroked on its own with its own phase
          for (const run of runs) (dash ? apart.push(`q [${dash.arr.map(fmtN).join(" ")}] ${fmtN(dash.phase + run.from)} d\n${run.path.join(" ")}\nS Q`) : out.push(run.path.join(" ")));
          wide.push(...rects.filter((q) => touches(grow(hair(sp.box), by), q)).map((q) => grow(q, 2 * by))); // (what the cut ends gave up: the stroke's own paint round the box)
          r.shapesCut++; continue;
        }
        r.shapes++; // anything else that touches a mark and can't be cut exactly goes whole
        wide.push(grow(hair(sp.box), reachOf(sp)));
      }
      for (const sp of sps) for (const j of sp.ops) edits.set(j, "");
      for (const j of wops) edits.set(j, "");
      // painted first, then the clip it sets (§8.5.4: a clip takes effect after the path is painted)
      edits.set(i, [...(out.length ? [`${out.join("\n")}\n${op}`] : []), ...apart, ...(keepClip ? [keepClip.replace(/\n$/, "")] : [])].join("\n"));
      hitMarks();
    },
    shading: (i, _ctm, pen) => { // a shading paints the whole clip: one reaching a mark is drawn as a picture
      if (skipFrom >= 0 && !c.textOnly) { edits.set(i, ""); return; }
      if (c.textOnly || !rects.length) return;
      const ext = pen.clip;
      if (!ext || rects.some((q) => touches(ext, q))) { flag("a shading"); hitMarks(); }
    },
    mark: (i, kind, tag, props) => {
      if (kind === "begin") {
        if (skipFrom >= 0) { skipDepth++; return; }
        if (tag === "OC" && c.ocOff(props, resDict)) { skipFrom = i; skipDepth = 1; return; }
        marks.push({ i, props, hit: false });
        return;
      }
      // the end of a hidden layer's content: what it painted went op by op above (paths not painted, text moved on
      // without its glyphs, pictures, forms and shadings gone); what it set (q / Q, cm, gs, colours, a clip…) stays, as
      // it does in a reader (§8.11.3.1), and the condition around it goes
      if (skipFrom >= 0) { if (--skipDepth === 0) { edits.set(skipFrom, ""); edits.set(i, ""); skipFrom = -1; if (!r.hidden.includes("hidden layers")) r.hidden.push("hidden layers"); } return; }
      const m = marks.pop();
      if (!m || !m.hit) return;
      const p = m.props;
      if (isName(p)) { // a named property list (/Properties in the resources): this use's own copy without its words (round 15: every other use keeps it as it was)
        const pl = resDict?.lookupMaybe(N("Properties"), PDFDict), pd = pl?.lookup(N(p.n));
        if (pd instanceof PDFDict) {
          const mc = pd.lookup(N("MCID"));
          if (mc instanceof PDFNumber) mcids.add(mc.asNumber());
          if (TEXT_KEYS.some((k) => pd.has(N(k)))) {
            const copy = c.ctx.obj({}) as PDFDict;
            for (const [k, v] of pd.entries()) if (!TEXT_KEYS.includes(k.decodeText())) copy.set(k, v);
            const o = ops[m.i];
            edits.set(m.i, `${writeVal(o.args[0], o.args, 0)} /${add("Properties", c.ctx.register(copy))} BDC`); r.tags++;
          }
        }
      }
      if (isDict(p)) {
        if (typeof p.d.MCID === "number") mcids.add(p.d.MCID);
        if (TEXT_KEYS.some((k) => k in p.d)) {
          const d: Record<string, Val> = {}; for (const [k, v] of Object.entries(p.d)) if (!TEXT_KEYS.includes(k)) d[k] = v;
          const o = ops[m.i]; edits.set(m.i, `${writeVal(o.args[0], o.args, 0)} ${writeVal({ d: keepTokens(p.d, d) as Record<string, Val> })} BDC`); r.tags++;
        }
      }
    },
  }, c.std, from);
  // text editing: a form with words of the line in it is redone in a copy for this page (the person's own words, so
  // other pages keep theirs)
  for (const l of later) {
    if (c.depth > 12) { edits.set(l.i, ""); r.unreadable++; continue; }
    const fc = formContent(c.ctx, l.x, res), b = streamBytes(l.x);
    if (!fc || !b) { edits.set(l.i, ""); r.unreadable++; continue; }
    const own = l.x.dict.lookupMaybe(N("Resources"), PDFDict), sub = await rewrite({ ...c, depth: c.depth + 1 }, fc.ops, b, fc.res, own ?? resDict, l.ctm, l.from);
    if (!sub.changed) continue;
    const dict = entriesBut(l.x.dict, ["Length", "Filter", "DecodeParms", "Resources"]);
    const resources = withResources(c.ctx, own ?? resDict, sub.adds, sub.drop);
    if (resources) dict.Resources = resources;
    const nm = add("XObject", c.ctx.register(c.ctx.flateStream(latin1(sub.text), dict as never))); edits.set(l.i, `/${nm} Do`);
  }
  // each soft mask this stream's own gs set and something under a mark was drawn with: that gs alone sets a copy of its
  // graphics state whose mask is the cut copy (every other use of the graphics state keeps the mask as it was)
  for (const [at, rec] of sites) {
    const site = rec.site!, sm = site.gs.lookup(N("SMask"));
    if (!(sm instanceof PDFDict)) continue;
    const mask = c.ctx.obj({}) as PDFDict, gs = c.ctx.obj({}) as PDFDict;
    for (const [k, v] of sm.entries()) mask.set(k, k === N("G") ? rec.to : v);
    for (const [k, v] of site.gs.entries()) gs.set(k, k === N("SMask") ? mask : v);
    edits.set(at, `/${add("ExtGState", c.ctx.register(gs))} gs`);
  }
  if (!edits.size) return { text: "", changed: false, adds, mcids, drop: new Set() };
  const text = ops.map((o, i) => (edits.has(i) ? edits.get(i)! : fromLatin1(src.subarray(o.start, o.end)))).filter((t) => t !== "").join("\n");
  // a picture or form no longer drawn here (a hidden layer's) leaves these resources
  const used = new Set<string>(), drop = new Set<string>();
  for (const [i, nm] of doName) if (!edits.has(i) || edits.get(i)!.includes(`/${nm} Do`)) used.add(nm);
  if (!inherits) for (const [i, nm] of doName) if (edits.has(i) && !used.has(nm)) drop.add(nm);
  return { text, changed: true, adds, mcids, drop };
}
const addsAny = (a: Adds) => [...a.values()].some((m) => m.size > 0);
/** A copy of a resource dictionary with what a copy of its content adds (pictures and forms, graphics states, property
 *  lists, under the names its allocator gave) and `drop` taken out of its XObjects. The dictionary itself, and every
 *  subdictionary, is left as it was: another page or form may draw with it. */
function withResources(ctx: PDFContext, res: PDFDict | undefined, adds: Adds, drop: Set<string> = new Set()): PDFDict | undefined {
  if (!addsAny(adds) && !drop.size) return res;
  const out = ctx.obj({}) as PDFDict;
  if (res) for (const [k, v] of res.entries()) out.set(k, v);
  for (const kind of new Set(["XObject", ...adds.keys()])) {
    const more = adds.get(kind), cut = kind === "XObject" ? drop : new Set<string>();
    if (!more?.size && !cut.size) continue;
    const sub = ctx.obj({}) as PDFDict, old = res?.lookupMaybe(N(kind), PDFDict);
    if (old) for (const [k, v] of old.entries()) sub.set(k, v);
    for (const k of cut) sub.delete(N(k));
    for (const [k, v] of more ?? []) sub.set(N(k), v);
    out.set(N(kind), sub);
  }
  return out;
}

// ── Forms drawn under a mark, cleaned once for everywhere they're drawn ──
const samePen = (a: Pen, b: Pen) => a.lw === b.lw && a.cap === b.cap && a.join === b.join && a.ml === b.ml && a.fillPat === b.fillPat && a.strokePat === b.strokePat && a.smask === b.smask;
const sameText = (a: TextState, b: TextState) => a.font?.dict === b.font?.dict && a.size === b.size && a.tc === b.tc && a.tw === b.tw && a.th === b.th && a.tl === b.tl && a.rise === b.rise && a.mode === b.mode;
const SHOWS = new Set(["Tj", "TJ", "'", "\""]);
function emptyForm(c: Ctx, f: FormRec, why: string) {
  c.ctx.assign(f.to, c.ctx.flateStream(new Uint8Array(0), { Type: "XObject", Subtype: "Form", BBox: [0, 0, 0, 0] }));
  if (f.global) c.col!.redirect.set(f.ref.toString(), f.to); // (a soft mask no gs here could be rewritten for: swapped everywhere)
  f.sink.flags.add(why); c.report.unreadable++;
}
/** What a form's drawing depends on from where it's drawn: the text state and the pen (identities by number). */
function stateKey(c: Ctx, st: Inherited): string {
  const t = st.ts, p = st.pen;
  return [idOf(c, t.font?.dict), t.size, t.tc, t.tw, t.th, t.tl, t.rise, t.mode, t.fill, p.lw, p.cap, p.join, p.ml, +p.fillPat, +p.strokePat, +p.smask, p.clip ? p.clip.map((v) => v.toFixed(3)).join(",") : "", p.mask ? idOf(c, p.mask.form) : "", p.dash ? `${p.dash.arr.join(",")}@${p.dash.phase}` : ""].join(" ");
}
const ids = new WeakMap<object, number>();
let nextId = 0;
const idOf = (_c: Ctx, o: object | undefined) => { if (!o) return 0; let k = ids.get(o); if (k === undefined) { k = ++nextId; ids.set(o, k); } return k; };
async function cleanForm(c: Ctx, f: FormRec) {
  const ctx = c.ctx;
  f.done = f.regions.length; f.sink = newSink();
  if (!f.bytes) return emptyForm(c, f, "a form that couldn't be read");
  const ownRes = f.x.dict.get(N("Resources")), own = f.x.dict.lookupMaybe(N("Resources"), PDFDict);
  const ops = parseContent(f.bytes);
  // the state it's drawn in: one, the same for every use this copy is for (a soft mask's group: a fresh one)
  const st = f.from.length ? f.from : [{ ts: NEW_TEXT, pen: { lw: 1, cap: 0, join: 0, ml: 10, fillPat: false, strokePat: false, smask: false, clip: null } as Pen }];
  const bb = f.x.dict.lookup(N("BBox")), box = bb instanceof PDFArray ? normRect(bb) : null;
  const pen: Pen = {
    lw: Math.max(...st.map((s) => s.pen.lw)), cap: st[0].pen.cap, join: st.some((s) => s.pen.join === 0) ? 0 : st[0].pen.join, ml: Math.max(...st.map((s) => s.pen.ml)),
    fillPat: st.some((s) => s.pen.fillPat), strokePat: st.some((s) => s.pen.strokePat), smask: st.some((s) => s.pen.smask), clip: box, dash: st[0].pen.dash, // (every use this copy is for has the same dash: stateKey)
  };
  const res = ownRes ? resourcesOf(ctx, ownRes) : f.res[0]?.res ?? resourcesOf(ctx, undefined), resDict = own ?? f.res[0]?.dict;
  const sub = await rewrite({ ...c, rects: f.regions, cluster: clusters(f.regions), depth: c.depth + 1, sink: f.sink }, ops, f.bytes, res, resDict, ID, { ts: st[0].ts, pen });
  if (!sub.changed) { ctx.assign(f.to, f.x); return; } // (nothing in it under the marks: its uses draw the form itself)
  const moved = sub.drop.size || addsAny(sub.adds);
  const dict = entriesBut(f.x.dict, ["Length", "Filter", "DecodeParms", ...(moved ? ["Resources"] : [])]);
  if (moved) { const rr = withResources(ctx, resDict, sub.adds, sub.drop); if (rr) dict.Resources = rr; }
  ctx.assign(f.to, ctx.flateStream(latin1(sub.text), dict as never));
  if (f.global) c.col!.redirect.set(f.ref.toString(), f.to);
}
/** Clean every form drawn under a mark, until no form gains a mark from another (a form inside a form). */
async function settleForms(c: Ctx) {
  const col = c.col!;
  for (let round = 0; ; round++) {
    const todo = [...col.forms.values()].filter((f) => f.done !== f.regions.length);
    if (!todo.length) return;
    if (round >= 24) { for (const f of todo) emptyForm(c, f, "a form that draws itself"); return; }
    for (const f of todo) await cleanForm(c, f);
  }
}
/** What a page's findings come to, through every form it draws under a mark (and the forms those draw). */
function flagsOf(sink: Sink | undefined): string[] {
  const out = new Set<string>(), seen = new Set<Sink>(), stack = sink ? [sink] : [];
  while (stack.length) { const s = stack.pop()!; if (seen.has(s)) continue; seen.add(s); for (const f of s.flags) out.add(f); for (const fr of s.forms) stack.push(fr.sink); }
  return [...out];
}
/** Every reference to an original that was cleaned now points at its cleaned copy, wherever it is in the file. */
function redirect(ctx: PDFContext, map: Map<string, PDFRef>, more: PDFObject[] = []) {
  if (!map.size) return;
  const seen = new Set<PDFObject>();
  const fix = (o: PDFObject, depth: number) => {
    if (seen.has(o) || depth > 64) return;
    seen.add(o);
    const d = o instanceof PDFStream ? o.dict : o;
    if (d instanceof PDFDict) for (const [k, v] of d.entries()) { if (v instanceof PDFRef) { const to = map.get(v.toString()); if (to) d.set(k, to); } else fix(v, depth + 1); }
    else if (d instanceof PDFArray) for (let i = 0; i < d.size(); i++) { const v = d.get(i); if (v instanceof PDFRef) { const to = map.get(v.toString()); if (to) d.set(i, to); } else fix(v, depth + 1); }
  };
  for (const [, o] of ctx.enumerateIndirectObjects()) fix(o, 0);
  for (const o of more) fix(o, 0); // (resource dictionaries made for a page's own copies, not yet in the file)
}

// ── Optional content (§8.11): which layers are off ──────
/** Each optional-content group's state in the default view (§8.11.4.3): /BaseState (ON unless it says OFF), then the
 *  /ON and /OFF lists, then the view usage (§8.11.4.4: a group whose /Usage /View /ViewState is OFF is off; when the
 *  two disagree it's off, so more goes, never less). Null when the document has no optional content. */
function groupStates(doc: PDFDocument): ((g: PDFDict) => boolean) | null {
  const ctx = doc.context, deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const oc = doc.catalog.lookupMaybe(N("OCProperties"), PDFDict);
  if (!oc) return null;
  const d = oc.lookupMaybe(N("D"), PDFDict), list = (k: string) => new Set((d?.lookupMaybe(N(k), PDFArray)?.asArray() ?? []).map(deref).filter((g): g is PDFDict => g instanceof PDFDict));
  const on = list("ON"), off = list("OFF"), baseOff = d?.lookup(N("BaseState")) === N("OFF");
  return (g) => {
    let isOff = off.has(g) || (baseOff && !on.has(g));
    const view = deref(deref(g.get(N("Usage"))) instanceof PDFDict ? (deref(g.get(N("Usage"))) as PDFDict).get(N("View")) : undefined);
    if (view instanceof PDFDict && deref(view.get(N("ViewState"))) === N("OFF")) isOff = true;
    return isOff;
  };
}
/** Whether content under a layer condition is hidden in the default view, the way a viewer works it out: an OCG by its
 *  state; an OCMD (indirect or written straight in) by its visibility expression /VE when it has one (/And, /Or, /Not,
 *  nested, OCGs as operands), else by its /OCGs and policy /P (/AllOn, /AnyOn (the default), /AnyOff, /AllOff). An OCMD
 *  that names no group, or a condition this can't resolve to one, hides nothing (as in a viewer). */
function ocRule(doc: PDFDocument): (props: Val | undefined, res: PDFDict | undefined) => boolean {
  const ctx = doc.context, deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const groupOff = groupStates(doc);
  if (!groupOff) return () => false; // (no optional content in the document: everything shows)
  const visible = (ve: PDFObject | undefined, depth: number): boolean | null => { // null: says nothing
    const v = deref(ve);
    if (depth > 32) return null;
    if (v instanceof PDFDict) return v.get(N("Type")) === N("OCG") || !v.has(N("Type")) ? !groupOff(v) : null;
    if (!(v instanceof PDFArray) || !v.size()) return null;
    const op = deref(v.get(0)), args = v.asArray().slice(1).map((x) => visible(x, depth + 1)).filter((x): x is boolean => x !== null);
    if (op === N("Not")) return args.length ? !args[0] : null;
    if (!args.length) return null;
    return op === N("And") ? args.every(Boolean) : op === N("Or") ? args.some(Boolean) : null;
  };
  const hiddenDict = (x: PDFDict | undefined): boolean => {
    if (!x) return false;
    if (x.get(N("Type")) === N("OCMD")) {
      if (x.has(N("VE"))) { const v = visible(x.get(N("VE")), 0); if (v !== null) return !v; }
      const g = deref(x.get(N("OCGs"))), list = (g instanceof PDFArray ? g.asArray().map(deref) : [g]).filter((y): y is PDFDict => y instanceof PDFDict);
      if (!list.length) return false;
      const offs = list.map(groupOff), p = deref(x.get(N("P"))), pol = p instanceof PDFName ? p.decodeText() : "AnyOn";
      return pol === "AllOn" ? offs.some(Boolean) : pol === "AnyOff" ? offs.every((o) => !o) : pol === "AllOff" ? offs.some((o) => !o) : offs.every(Boolean);
    }
    return x.get(N("Type")) === N("OCG") ? groupOff(x) : false;
  };
  return (props, res) => {
    if (props === undefined) return hiddenDict(res); // an XObject's or annotation's /OC (passed as `res`)
    if (isName(props)) { const p = res?.lookupMaybe(N("Properties"), PDFDict)?.lookup(N(props.n)); return p instanceof PDFDict ? hiddenDict(p) : false; }
    return false; // (a property list written into the content can't name a group: it hides nothing)
  };
}

// ── The document ─────────────────────────────────────────
/** The optional-content groups that are off in the default view (groupStates). */
function offGroups(doc: PDFDocument): Set<PDFDict> {
  const oc = doc.catalog.lookupMaybe(N("OCProperties"), PDFDict), out = new Set<PDFDict>(), state = groupStates(doc);
  if (!oc || !state) return out;
  for (const r of oc.lookupMaybe(N("OCGs"), PDFArray)?.asArray() ?? []) { const g = r instanceof PDFRef ? doc.context.lookup(r) : r; if (g instanceof PDFDict && state(g)) out.add(g); }
  return out;
}
/** Whether a string holds the searched words (whole words unless `inside`) or the words taken out from under the boxes
 *  (whole words), in any form a reader might show it in; `uri`: a web address (terms.ts). */
function wordsIn(typed: string[], inside: boolean, taken: string[]): (s: string, uri?: boolean) => boolean {
  const a = matcher(typed, inside), b = matcher(taken, false);
  return (s, uri = false) => holds(a, s, uri) || holds(b, s, uri);
}
const annotsOf = (doc: PDFDocument) => doc.getPages().flatMap((p) => (p.node.Annots()?.asArray() ?? []).map((r) => (r instanceof PDFRef ? doc.context.lookup(r) : r)).filter((d): d is PDFDict => d instanceof PDFDict));
const isWidget = (d: PDFDict) => d.get(N("Subtype")) === N("Widget");
/** A field with any widget under a mark goes whole: its value, and every widget it has on every page. */
function wholeFields(doc: PDFDocument, gone: Set<PDFDict>, report: RedactReport) {
  const field = (w: PDFDict) => (w.has(N("T")) || w.has(N("FT")) ? w : w.lookupMaybe(N("Parent"), PDFDict) ?? w);
  const widgets = (f: PDFDict): PDFDict[] => (isWidget(f) ? [f] : (f.lookupMaybe(N("Kids"), PDFArray)?.asArray() ?? []).map((k) => (k instanceof PDFRef ? doc.context.lookup(k) : k)).filter((k): k is PDFDict => k instanceof PDFDict && isWidget(k)));
  const fields = new Set<PDFDict>();
  for (const d of [...gone]) if (isWidget(d)) fields.add(field(d));
  for (const f of fields) for (const w of widgets(f)) gone.add(w);
  report.fields = fields.size;
}
/** The words every annotation taken out because of a box held (a comment, a free-text box, a link, a widget…): its
 *  text keys (/Contents, /RC with its tags taken out, /T, /Subj), the text its appearances draw (read the way the cut
 *  reads a page, following forms to any depth, each in the space it's drawn in: the appearance placed on the
 *  annotation's rectangle (§12.5.5), a form inside it through its own matrix), and, for a widget, its field's value,
 *  default and the label its choice shows. `unread`: some text an appearance draws can't be mapped to words (no
 *  ToUnicode, a CMap this doesn't carry), so its words can't be known. */
function annotWords(doc: PDFDocument, gone: Set<PDFDict>, col: Collect): { words: string[]; unread: boolean } {
  const ctx = doc.context, out: string[] = [], deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const dr = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.get(N("DR"));
  let unread = false;
  const inherited = (d: PDFDict, key: string): PDFObject | undefined => { let x: PDFDict | undefined = d; for (let k = 0; x && k < 40; k++) { const v = x.get(N(key)); if (v !== undefined) return deref(v); x = x.lookupMaybe(N("Parent"), PDFDict); } return undefined; };
  const words = (o: PDFObject | undefined): string[] => { const v = deref(o); if (v instanceof PDFString || v instanceof PDFHexString) return [v.decodeText()]; if (v instanceof PDFStream) { const b = streamBytes(v); return b ? [fromLatin1(b)] : []; } if (v instanceof PDFName) return v.decodeText() === "Off" ? [] : [v.decodeText()]; if (v instanceof PDFArray) return v.asArray().flatMap(words); return []; };
  const drawn = (a: PDFDict, st: PDFStream): string[] => { // the text an appearance draws, forms in it followed to any depth
    const b = streamBytes(st);
    if (!b) return [];
    const j = new Joiner(), rect = annotRect(a), place = rect ? placeAppearance(rect, st) : null, mo = st.dict.lookup(N("Matrix"));
    const own: Mat = mo instanceof PDFArray && mo.size() === 6 ? (mo.asArray().map((v) => n(v) ?? 0) as Mat) : ID;
    const run = (ops: Op[], res: Res, ctm: Mat, depth: number, from?: Inherited) => walk(ctx, ops, res, ctm, {
      text: (_i, gl, ts) => {
        // every glyph it draws is removed text: its font is scrubbed of it like the page's (fontscrub.ts)
        if (ts.font) { const rec = col.removed.get(ts.font.dict) ?? col.removed.set(ts.font.dict, { codes: new Set(), sinks: new Set() }).get(ts.font.dict)!; for (const g of gl) rec.codes.add(g.code); }
        for (const g of gl) { if (!g.u || ts.font?.unread?.(g.code)) unread = true; j.push(g.u || " ", placed(g, ts.font)); } // (joined by where the glyphs are, like the page's words)
      },
      form: (_i, _n, m, x, st2) => { if (depth > 32) return; const fc = formContent(ctx, x, res); if (fc) run(fc.ops, fc.res, m, depth + 1, st2); }, // (in the space it's drawn in: its own matrix, and the one it's drawn under)
    }, stdWidth, from);
    // (an appearance with no resources of its own draws with the form's default resources, as readers draw it)
    const res = st.dict.get(N("Resources")) ?? (a.get(N("Subtype")) === N("Widget") ? dr : undefined);
    try { run(parseContent(b), resourcesOf(ctx, res), place ? mul(place, own) : own, 0); } catch { unread = true; /* an appearance this can't read: its words can't be known */ }
    return j.readings(); // (every reading of an unsure gap)
  };
  const appearances = (a: PDFDict): PDFStream[] => {
    const ap = deref(a.get(N("AP"))), list: PDFStream[] = [];
    if (ap instanceof PDFDict) for (const k of ["N", "R", "D"]) { const v = deref(ap.get(N(k))); if (v instanceof PDFStream) list.push(v); else if (v instanceof PDFDict) for (const [, sv] of v.entries()) { const x = deref(sv); if (x instanceof PDFStream) list.push(x); } }
    return list;
  };
  for (const a of gone) {
    for (const k of ["Contents", "T", "Subj"]) out.push(...words(a.get(N(k))));
    for (const rc of words(a.get(N("RC")))) out.push(rc.replace(/<[^>]*>/g, " ").replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e: string) => ({ lt: "<", gt: ">", amp: "&", quot: "\"", apos: "'" } as Record<string, string>)[e.toLowerCase()] ?? (e[1]?.toLowerCase() === "x" ? String.fromCodePoint(parseInt(e.slice(2), 16)) : e[0] === "#" ? String.fromCodePoint(parseInt(e.slice(1), 10)) : m)));
    for (const st of appearances(a)) out.push(...drawn(a, st));
    if (a.get(N("Subtype")) !== N("Widget")) continue;
    const vals = [...words(inherited(a, "V")), ...words(inherited(a, "DV"))];
    out.push(...vals);
    const opt = inherited(a, "Opt");
    if (opt instanceof PDFArray) for (const o of opt.asArray()) { const e = deref(o); if (e instanceof PDFArray && e.size() >= 2) { const [exp, show] = [words(e.get(0))[0], words(e.get(1))[0]]; if (exp !== undefined && vals.includes(exp) && show) out.push(show); } }
  }
  return { words: out.filter((t) => t.trim()), unread };
}
/** What hangs off an annotation that goes, goes with it: its popup, its replies (/IRT), and theirs. */
function withHangers(doc: PDFDocument, gone: Set<PDFDict>) {
  const all = annotsOf(doc), deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? doc.context.lookup(o) : o);
  for (let grew = true; grew;) {
    grew = false;
    for (const d of all) {
      if (gone.has(d)) continue;
      const irt = deref(d.get(N("IRT"))), parent = deref(d.get(N("Parent")));
      if ((irt instanceof PDFDict && gone.has(irt)) || (d.get(N("Subtype")) === N("Popup") && parent instanceof PDFDict && gone.has(parent))) { gone.add(d); grew = true; }
    }
  }
}
/** Hidden comments and fields (hidden or no-view, or in a layer that's off) go, unless hidden content is kept. */
function hiddenAnnots(doc: PDFDocument, gone: Set<PDFDict>, ocOff: Ctx["ocOff"], report: RedactReport) {
  for (const d of annotsOf(doc)) {
    if (gone.has(d)) continue;
    const flags = n(d.lookup(N("F"))) ?? 0;
    if ((flags & (2 | 32)) || ocOff(undefined, d.lookupMaybe(N("OC"), PDFDict))) { gone.add(d); report.annotations++; if (!report.hidden.includes("hidden comments and fields")) report.hidden.push("hidden comments and fields"); }
  }
}
/** What the document's properties and metadata held that the copy leaves out, for the report. */
function propertiesLeft(doc: PDFDocument, keepTitle: boolean, report: RedactReport) {
  const info = doc.context.lookup(doc.context.trailerInfo.Info);
  if (info instanceof PDFDict && info.keys().some((k) => !["Producer", ...(keepTitle ? ["Title"] : [])].includes(k.decodeText()))) report.metadata.push(keepTitle ? "the document's properties but its title" : "the document's properties (title, author and the rest)");
  let xmp = false, pieces = false;
  for (const [, o] of doc.context.enumerateIndirectObjects()) { const d = o instanceof PDFStream ? o.dict : o; if (d instanceof PDFDict) { if (d.has(N("Metadata"))) xmp = true; if (d.has(N("PieceInfo"))) pieces = true; } }
  if (xmp) report.metadata.push("XMP metadata, wherever it was");
  if (pieces) report.metadata.push("the editing apps' private data");
}

/** The parts of the media box outside the crop box (what a reader never shows), as marks. */
function outsideCrop(p: PDFPage): Rect[] {
  const m = p.getMediaBox(), c = p.getCropBox();
  if (Math.abs(m.x - c.x) < 0.5 && Math.abs(m.y - c.y) < 0.5 && Math.abs(m.width - c.width) < 0.5 && Math.abs(m.height - c.height) < 0.5) return [];
  return subtract([m.x, m.y, m.width, m.height], [[c.x, c.y, c.width, c.height]]);
}

/** A copy asked to keep its links, bookmarks and fields that can't be made safely that way: it's made flattened. */
class FlattenInstead extends Error { why: string; constructor(why: string) { super(why); this.why = why; } }
/** Apply the marks: a new file, rebuilt from scratch (rebuild.ts), with what was under them taken out and boxes drawn
 *  in their place, checked by a second reader before it's returned (pages it can't pass become pictures; anything
 *  else that fails is an error). Flattened unless `keepInteractive` (flatten.ts); a copy that would keep them but
 *  can't know every word a box took out of them is flattened instead, and the report says why. */
export async function redact(bytes: Uint8Array, marks: RedactMark[], opts: RedactOptions = {}): Promise<{ bytes: Uint8Array; report: RedactReport }> {
  try { return await redactOnce(bytes, marks, opts, null); }
  catch (e) { if (e instanceof FlattenInstead && opts.keepInteractive) return redactOnce(bytes, marks, { ...opts, keepInteractive: false }, e.why); throw e; }
}
async function redactOnce(bytes: Uint8Array, marks: RedactMark[], opts: RedactOptions, flatWhy: string | null): Promise<{ bytes: Uint8Array; report: RedactReport }> {
  const doc = await openDoc(bytes, opts.password), ctx = doc.context, pages = doc.getPages();
  const report = newReport(), keep = !!opts.keepInteractive;
  let drawnByReader = new Map<number, { kind: string; rect: Rect; entries: Record<string, unknown> }[]>();
  report.flatWhy = flatWhy;
  report.signed = dropSignatures(doc); // a redacted copy can't keep a signature: it would only say "changed after signing"
  // hidden content (invisible text, what's outside the crop box, hidden comments) goes unless it's asked for; a layer
  // that's off goes whenever the copy is flattened (its layers go, so nothing in it could stay hidden)
  const hidden = !opts.keepHidden, layers = hidden || !keep, ocOff = layers ? ocRule(doc) : () => false;
  let stale: Flattened["stale"] = [], made: Flattened["made"] = new Map();
  if (!keep) { // flattened: every annotation that shows is drawn into its page, and every annotation goes (flatten.ts)
    const outline = (() => { try { return readOutline(doc).length > 0; } catch { return true; } })();
    const f = flattenAnnotations(doc, (oc) => ocOff(undefined, oc), codec.drawText);
    stale = f.stale; made = f.made;
    report.flattened = { ...f, bookmarks: outline, labels: doc.catalog.has(N("PageLabels")), layers: doc.catalog.has(N("OCProperties")), title: !!opts.keepTitle };
    if (f.undrawn.size) drawnByReader = await readerDraws(bytes, opts.password, f.undrawn); // (a comment a reader draws that this can't: its page becomes a picture with it)
  }
  const goneAnnots = new Set<PDFDict>(), col: Collect = { images: new Map(), forms: new Map(), redirect: new Map(), removed: new Map(), phrases: new Map() };
  const scan = hidden || layers;
  const c: Ctx = { doc, ctx, rects: [], report, hidden, scan, ocOff, std: stdWidth, depth: 0, col, sink: newSink(), ...(opts.testCut ? { testCut: opts.testCut } : {}) };
  const fill = (opts.color ?? "#000000").match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)?.slice(1).map((h) => parseInt(h, 16) / 255) ?? [0, 0, 0];
  const byPage = new Map<number, Rect[]>();
  for (const m of marks) { if (m.page < 0 || m.page >= pages.length) throw new Error(`There is no page ${m.page + 1}.`); byPage.set(m.page, [...(byPage.get(m.page) ?? []), ...m.rects.filter((r) => r[2] > 0 && r[3] > 0)]); }
  // (round 17) a field whose value nothing here could draw into its page is never left out of the copy unseen: unless
  // a box is over it (it goes then anyway), the redaction is refused, naming it
  const unseen = [...new Set((report.flattened?.unwrittenAt ?? []).filter((u) => !(byPage.get(u.page) ?? []).some((q) => touches(hair(u.rect), q))).map((u) => u.name))];
  if (unseen.length) throw new Error(`The redacted copy draws every form field into its page, but ${unflatWhy(unseen, report.flattened?.why ?? new Map())}, so it would lose what ${unseen.length === 1 ? "that field shows" : "those fields show"}. Nothing was changed. Redact it in the editor in a browser, which draws letters any font has, shorten what doesn't fit, or put a box over ${unseen.length === 1 ? "that field" : "those fields"}.`);
  const sinks = new Map<number, Sink>(), out: PageOut[] = [];

  // each page on its own: its content cut under its own marks only (a content stream another page also draws is
  // copied, never cut for both)
  // what the copy is held to outside the boxes (round 16): the file as it is now, before the cut (flattened, its
  // comments and fields drawn into its pages, when the copy is)
  const base = [...byPage.values()].some((r) => r.length) ? await doc.save({ useObjectStreams: false, updateFieldAppearances: false }) : null, goneAt = new Map<number, Rect[]>();
  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi], drawn = byPage.get(pi) ?? [], cropped = hidden ? outsideCrop(page) : [];
    const src = pageContent(ctx, page.node.get(N("Contents")));
    if (!src) throw new Error(`Page ${pi + 1}'s content is stored in a way this can't read, so it can't be redacted safely. Nothing was changed.`);
    const rects = [...drawn, ...cropped];
    if (!rects.length && !scan) { out.push({ body: src, boxes: [] }); continue; }
    c.rects = rects; c.sink = newSink(); sinks.set(pi, c.sink); c.cluster = clusters(rects);
    const resObj = page.node.get(N("Resources")) ?? page.node.getInheritableAttribute(N("Resources")), resDict = (resObj instanceof PDFRef ? ctx.lookup(resObj) : resObj) as PDFDict | undefined;
    const r = await rewrite(c, parseContent(src), src, resourcesOf(ctx, resDict), resDict, ID);
    const cb = page.getCropBox();
    const ownRes = r.changed && (addsAny(r.adds) || r.drop.size) ? withResources(ctx, resDict, r.adds, r.drop) : undefined; // (a resource dictionary of its own: another page may share the old one)
    out.push({ body: r.changed || drawn.length ? latin1(`q\n${r.changed ? r.text : fromLatin1(src)}\nQ\n`) : src, boxes: drawn, ...(cropped.length ? { media: [cb.x, cb.y, cb.width, cb.height] as Rect } : {}), ...(ownRes ? { res: ownRes } : {}) });
    if (drawn.length) { report.boxes += drawn.length; report.pages++; }
    if (cropped.length && !report.hidden.includes("content outside the page's visible area")) report.hidden.push("content outside the page's visible area");
    // annotations and form fields under a mark go
    const a = page.node.Annots();
    if (a && rects.length) for (const x of a.asArray()) {
      const d = x instanceof PDFRef ? ctx.lookup(x) : x;
      if (!(d instanceof PDFDict)) continue;
      const box = normRect(d.lookupMaybe(N("Rect"), PDFArray));
      if (!box || !rects.some((q) => touches(hair(box), q))) continue;
      goneAnnots.add(d);
      (goneAt.get(pi) ?? goneAt.set(pi, []).get(pi)!).push(box); // (a comment or field a box takes out goes whole)
      if (!isWidget(d)) report.annotations++;
    }
  }
  // what's drawn under a mark from inside a form, a soft mask or a picture, cleaned once for every place it's drawn
  await settleForms(c);
  await settlePictures(c);
  redirect(ctx, col.redirect, out.map((o) => o.res).filter((r): r is PDFDict => !!r));
  wholeFields(doc, goneAnnots, report);
  withHangers(doc, goneAnnots);
  const boxed = annotWords(doc, goneAnnots, col), boxedFields = boxed.words; // (what every annotation taken out by a box held: its words go everywhere, too)
  if (keep && boxed.unread) throw new FlattenInstead("a comment or form field under a box draws text whose words can't be read, so the links, bookmarks and fields holding them couldn't be found");
  if (hidden) hiddenAnnots(doc, goneAnnots, ocOff, report);
  propertiesLeft(doc, !!opts.keepTitle, report);
  // the words the cut took out leave the file's descriptive text too (links, bookmarks, labels, layer names, field
  // values and choices): each mark's whole removed text, and each removed word of two characters or more, as whole words
  const implicit = new Set<string>(), addWords = (text: string) => {
    const p = text.replace(/\s+/g, " ").trim();
    if (p.replace(/\s/g, "").length >= 2) implicit.add(p);
    for (const w of p.split(/[^\p{L}\p{N}\p{M}]+/u)) if (Array.from(w).length >= 2) implicit.add(w);
  };
  for (const j of col.phrases.values()) for (const text of j.readings()) addWords(text); // (every reading of an unsure gap)
  for (const t of boxedFields) addWords(t);
  // a field's appearance drawn over by the one generator (it no longer showed the value) that was under a box: what it
  // drew is taken out like anything under a box, its glyphs from the fonts and its words from the descriptive text
  for (const st of stale) {
    if (!(byPage.get(st.page) ?? []).some((q) => touches(st.rect, q))) continue;
    const dr = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookupMaybe(N("DR"), PDFDict), b = streamBytes(st.ap), sink = sinks.get(st.page) ?? newSink();
    if (!b) continue;
    let words = "";
    const run = (ops: Op[], res: Res, depth: number) => walk(ctx, ops, res, ID, {
      text: (_i, glyphs, ts) => { const f = ts.font; if (!f) return; const rec = col.removed.get(f.dict) ?? col.removed.set(f.dict, { codes: new Set(), sinks: new Set() }).get(f.dict)!; rec.sinks.add(sink); for (const g of glyphs) { rec.codes.add(g.code); words += g.u || " "; } words += " "; },
      form: (_i, _n, _m, x) => { if (depth > 8) return; const fc = formContent(ctx, x, res); if (fc) run(fc.ops, fc.res, depth + 1); },
    }, stdWidth);
    run(parseContent(b), resourcesOf(ctx, st.ap.dict.get(N("Resources")) ?? dr), 0);
    addWords(words);
  }
  // text under a box whose words this reader can't tell (a font with no mapping, or one built on a CMap it doesn't
  // carry): the second reader (pdf.js) reads that page of the original, and every run it finds under a box is taken as
  // removed words too (over-reading is fine; a word missed silently isn't). Those pages also become pictures.
  const unread = keep ? [...sinks].filter(([, s]) => flagsOf(s).includes(UNREAD)).map(([p]) => p) : []; // (from the page's own content and every form drawn in it, at any depth; a flattened copy keeps nothing they could be in, and those pages become pictures)
  if (unread.length) {
    let read = false;
    try {
      const d = await (await getReader()).open(bytes, opts.password);
      try {
        for (const p of unread) for (const t of await d.text(p)) if ((byPage.get(p) ?? []).some((r) => quadTouches(t.quad, r))) {
          const ph = t.str.replace(/\s+/g, " ").trim();
          if (ph.replace(/\s/g, "").length >= 2) implicit.add(ph);
          for (const w of ph.split(/[^\p{L}\p{N}\p{M}]+/u)) if (Array.from(w).length >= 2) implicit.add(w);
        }
        read = true;
      } finally { await d.close(); }
    } catch (e) { passOn(e); read = false; }
    if (!read) throw new FlattenInstead(`the words under a box on page ${unread.map((p) => p + 1).join(", ")} can't be read as text, so the links, bookmarks and fields holding them couldn't be found`);
  }
  report.implicit = implicit.size;
  // the copy: a new file with only what's wanted in it, every picture written again from its samples (images.ts)
  const pictures = await rewriteImages(doc, await getReader(), codec.encodeJpeg);
  const built = await rebuild(doc, { pages: out, fill: fill.map((v) => Math.round(v * 1e4) / 1e4), boxesKey: BOXES, gone: goneAnnots, keepTitle: keep && !!opts.keepTitle, hit: wordsIn(opts.terms ?? [], !!opts.inside, [...implicit]), offGroups: layers ? new Set() : offGroups(doc), flatten: !keep, hidden: ocOff, images: pictures });
  const foreignOn = pagesReaching(built.doc, built.foreign); // (pages drawing something that couldn't be written again: pictures)
  report.left = built.left; report.mentions += built.mentions;
  // the fonts that drew removed text keep none of it (fontscrub.ts): found by walking the copy (fonts written straight
  // into a resource dictionary too), each traced back to the source font the cut took glyphs from
  const lost = new Map<PDFDict, Set<number>>();
  for (const font of fontCensus(built.doc).keys()) { const src = built.originOf(font), r = src ? col.removed.get(src) : undefined; if (r) lost.set(font, new Set(r.codes)); }
  // the copy before any font or profile is written again: what pictures are drawn from, and what the page guard
  // compares with (its fonts are the input's, copied as they were)
  const pre = await saveTidy(built.doc, {});
  // every embedded font called by a neutral name, its program's own names gone (fontnames.ts); a font that can't be
  // (or one not embedded whose name holds the words) is treated as one that can't be cleaned
  const nameless = (opts.testNeutral ?? neutralFonts)(built.doc, wordsIn(opts.terms ?? [], !!opts.inside, [...implicit]));
  neutralProfiles(built.doc); // (and every colour profile's own text is emptied: profiles.ts)
  const sc = (opts.testScrub ?? scrubFonts)(built.doc, lost);
  for (const [f, why] of nameless) if (!sc.unclean.has(f)) sc.unclean.set(f, why);
  const first = await saveTidy(built.doc, {});
  // the guard: every page that uses a font something was changed for is drawn before and after (the marks left out
  // of both); a page that changed means the scrub took something kept text needs, and that font is treated as one that
  // can't be cleaned. Nothing harmed is ever saved, and the unscrubbed font never comes back.
  const marked = new Map([...byPage].filter(([, r]) => r.length));
  const want = new Map<number, string[]>(), add = (p: number, why: string) => { const l = want.get(p) ?? []; if (!l.includes(why)) l.push(why); want.set(p, l); };
  for (const pi of marked.keys()) { for (const w of opts.pictures ? ["you asked for every redacted page as a picture"] : []) add(pi, w); for (const f of flagsOf(sinks.get(pi))) add(pi, `${f} under a box`); }
  for (const pi of foreignOn) add(pi, "a picture this couldn't write again from its samples");
  for (const [pi, u] of drawnByReader) add(pi, `a comment this can't draw itself (${[...new Set(u.map((x) => x.kind))].join(", ")} with no appearance of its own), drawn as a reader draws it`);
  const rd = await getReader(), usedOn = (f: PDFDict) => { const u = sc.census.get(f); return u ? [...u.pages, ...u.annots.keys()] : []; };
  // the glyph guard: every code each changed font's kept content uses, drawn alone in black at 64 pixels with the font
  // as it was and as it is; any difference and that font is unclean (whatever colour the page paints it in)
  const sheet = [...sc.touched].filter((f) => !sc.unclean.has(f) && sc.census.get(f)?.at.length).map((f) => ({ font: f, at: sc.census.get(f)!.at, codes: [...(sc.kept.get(f) ?? [])].sort((a, b) => a - b) })).filter((x) => x.codes.length);
  for (const k of await glyphHarm(pre, first, sheet, rd)) sc.unclean.set(sheet[k].font, HARMED);
  // the rewrite guard (round 15): every font this wrote anything of, each code its kept content draws, against the
  // input's own font, never a copy made on the way. A glyph that changed makes the font one that can't stay
  const drawnWith = codesDrawn(built.doc, sc.census);
  const rewritten = [...sc.census].filter(([f]) => !sc.unclean.has(f) && built.originOf(f) && drawnWith.get(f)?.size && (f.get(N("Subtype")) === N("Type3") || hasProgram(built.doc, f)))
    .map(([f, u]) => ({ font: f, src: built.originOf(f)!, at: u.at, codes: [...drawnWith.get(f)!].sort((a, b) => a - b) }));
  for (const k of await rewriteHarm(doc, first, rewritten, rd)) sc.unclean.set(rewritten[k].font, REWRITE_HARMED);
  const compare = [...new Set([...sc.touched].flatMap(usedOn))].filter((p) => !want.has(p));
  for (const p of await fontHarm(pre, first, compare, marked, rd)) for (const f of sc.touched) if (usedOn(f).includes(p) && !sc.unclean.has(f)) sc.unclean.set(f, HARMED);
  // every page that uses a font that couldn't be cleaned becomes a picture (its annotations drawn with it go into the
  // picture), and the form's default resources forget it: it doesn't survive anywhere
  const bake = new Map<number, Set<string>>(), drop: string[][] = [];
  for (const [f, why] of sc.unclean) {
    const u = sc.census.get(f);
    if (!u) continue;
    for (const p of u.pages) add(p, why);
    for (const [p, list] of u.annots) { add(p, why); for (const a of list) (bake.get(p) ?? bake.set(p, new Set()).get(p)!).add(a); }
    if (u.other) drop.push(u.at);
    const c = sc.checks.find((x) => x.at.join("/") === u.at.join("/")) ?? (sc.checks.push({ at: u.at, tu: [], diff: [], names: [] }), sc.checks[sc.checks.length - 1]);
    c.mustGo = true; delete c.program;
    if (!c.hash && sc.sharing(f).every((x) => sc.unclean.has(x))) { const b = programBytes(built.doc, f); if (b) c.hash = fingerprint(b); }
  }
  report.fonts = sc.checks.filter((c) => !c.mustGo).length;
  // where each marked page may draw differently from `base` outside its boxes: only where the cut took out something
  // that reached past a box (sinks, through every form copy drawn there), and comments or fields a box took out
  // (round 17) what's left out of that comparison isn't what's erased: a page that falls back to a picture loses only
  // its boxes and what the cut took out across them (`erase`), never a picture elsewhere written again (`allowed` only)
  const reach = new Map([...marked.keys()].map((p) => [p, wideOf(sinks.get(p), pictures)] as const));
  const erase = new Map([...marked.keys()].map((p) => [p, [...reach.get(p)!.erase, ...(goneAt.get(p) ?? [])]] as [number, Rect[]]));
  const allowed = new Map([...marked.keys()].map((p) => [p, [...erase.get(p)!, ...reach.get(p)!.exempt]] as [number, Rect[]]));
  const bytesOut = await checked(first, { marked, terms: opts.terms ?? [], inside: !!opts.inside, strings: [...implicit], fonts: sc.checks, want, bake, drop, renderFrom: pre, dpi: opts.dpi ?? 300, report, flat: !keep, extra: new Map([...drawnByReader].map(([p, u]) => [p, u.map((x) => x.entries)])), ours: built.ours, base, allowed, erase, outsideTest: opts.testOutside });
  return { bytes: bytesOut, report };
}
const HARMED = "a font that couldn't be cleaned without changing other text";
/** In page space, through every form copy drawn there (each through the matrix it's drawn with): where the cut took
 *  out something reaching past a box (`erase`: a stream's own `wide`), and where a picture written again may draw a
 *  little differently though nothing of it went (`exempt`: a JPEG written again, a picture written from what pdf.js
 *  drew). */
function wideOf(sink: Sink | undefined, pictures: PictureSamples, depth = 0): { erase: Rect[]; exempt: Rect[] } {
  const out = { erase: [] as Rect[], exempt: [] as Rect[] };
  if (!sink || depth > 24) return out;
  out.erase.push(...sink.wide); out.exempt.push(...sink.loose);
  for (const p of sink.pics) if (pictures.streams.get(p.x)?.kind !== "exact") out.exempt.push(p.box); // (written from what pdf.js drew, or not written at all)
  for (const p of sink.inl) if (pictures.inline.has(p.key)) out.exempt.push(p.box);
  for (const f of sink.forms) for (const pl of f.placed ?? []) if (pl.sink === sink) { const r = wideOf(f.sink, pictures, depth + 1); for (const x of r.erase) out.erase.push(boxThrough(pl.ctm, x)); for (const x of r.exempt) out.exempt.push(boxThrough(pl.ctm, x)); }
  return out;
}
/** Tests only: `scale` and `tolerance` of the comparison outside the boxes (the defaults are the check's). */
export type OutsideTest = { scale?: number; tolerance?: number; off?: boolean };
/** The pages (of `pages`) that draw differently after the cut than `before` did anywhere outside their boxes and
 *  `allowed`, each grown by one pixel for anti-aliasing: pdf.js, at 4 pixels a point (a 1-point line is 4 pixels wide),
 *  the default view, annotations drawn, every channel within 4 of 255 (the rasteriser's own rounding: a path that ends
 *  elsewhere can move a far pixel's coverage by 1; anything drawn wrongly is off by far more). */
async function outsideHarm(before: Uint8Array, after: Uint8Array, pages: number[], marks: Map<number, Rect[]>, allowed: Map<number, Rect[]>, reader: Reader, t: OutsideTest = {}): Promise<number[]> {
  if (!pages.length || t.off) return [];
  const out: number[] = [], scale = t.scale ?? 4, tol = t.tolerance ?? 4, a = await reader.open(before), b = await reader.open(await withoutBoxes(after));
  try {
    for (const p of [...pages].sort((x, y) => x - y)) {
      if (p >= a.count || p >= b.count) continue;
      const ia = await a.render(p, { scale, annotations: true, allLayers: false }), ib = await b.render(p, { scale, annotations: true, allLayers: false });
      if (ia.w !== ib.w || ia.h !== ib.h) { out.push(p); continue; }
      const skip = new Uint8Array(ia.w * ia.h);
      for (const r of [...(marks.get(p) ?? []), ...(allowed.get(p) ?? [])]) {
        const [x0, y0, x1, y1] = pixelsOf(ia, r);
        for (let y = Math.max(0, Math.floor(Math.min(y0, y1)) - 1); y < Math.min(ia.h, Math.ceil(Math.max(y0, y1)) + 1); y++) for (let x = Math.max(0, Math.floor(Math.min(x0, x1)) - 1); x < Math.min(ia.w, Math.ceil(Math.max(x0, x1)) + 1); x++) skip[y * ia.w + x] = 1;
      }
      for (let k = 0; k < skip.length; k++) {
        if (skip[k]) continue;
        const j = k * 4;
        if (Math.abs(ia.rgba[j] - ib.rgba[j]) > tol || Math.abs(ia.rgba[j + 1] - ib.rgba[j + 1]) > tol || Math.abs(ia.rgba[j + 2] - ib.rgba[j + 2]) > tol) { out.push(p); break; }
      }
    }
  } finally { await a.close(); await b.close(); }
  return out;
}
const REWRITE_HARMED = "a font that couldn't be written again without changing how its text draws";
/** Whether a font (or its descendant) has an embedded program. */
function hasProgram(doc: PDFDocument, font: PDFDict): boolean {
  const ctx = doc.context, d = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const desc = font.get(N("Subtype")) === N("Type0") ? d((d(font.get(N("DescendantFonts"))) as PDFArray | undefined)?.get(0)) : font;
  const fd = desc instanceof PDFDict ? d(desc.get(N("FontDescriptor"))) : undefined;
  return fd instanceof PDFDict && ["FontFile", "FontFile2", "FontFile3"].some((k) => fd.has(N(k)));
}
/** The pages (zero-based) whose content or resources reach any of `objs`, at any depth. */
function pagesReaching(doc: PDFDocument, objs: Set<PDFObject>): number[] {
  if (!objs.size) return [];
  const ctx = doc.context, out: number[] = [];
  doc.getPages().forEach((p, i) => {
    const seen = new Set<PDFObject>();
    const walk = (o: PDFObject | undefined, depth: number): boolean => {
      const x = o instanceof PDFRef ? ctx.lookup(o) : o;
      if (x === undefined || depth > 64 || seen.has(x)) return false;
      seen.add(x);
      if (objs.has(x)) return true;
      if (x instanceof PDFArray) return x.asArray().some((v) => walk(v, depth + 1));
      const d = x instanceof PDFStream ? x.dict : x instanceof PDFDict ? x : null;
      return !!d && d.entries().some(([k, v]) => k.decodeText() !== "Parent" && k.decodeText() !== "P" && walk(v, depth + 1));
    };
    if (walk(p.node.get(N("Contents")), 0) || walk(p.node.get(N("Resources")), 0)) out.push(i);
  });
  return out;
}
/** Of the comments a flattened copy couldn't draw (flatten.ts `undrawn`), the ones a reader does draw: the original
 *  page drawn with its comments and without, and any difference inside one's rectangle. */
async function readerDraws(bytes: Uint8Array, password: string | undefined, undrawn: Flattened["undrawn"]): Promise<Flattened["undrawn"]> {
  const out: Flattened["undrawn"] = new Map(), d = await (await getReader()).open(bytes, password);
  try {
    for (const [pi, list] of undrawn) {
      if (pi >= d.count) continue;
      const on = await d.render(pi, { scale: 1, annotations: true, allLayers: false }), off = await d.render(pi, { scale: 1, annotations: false, allLayers: false });
      const drawn = list.filter((u) => {
        const [x0, y0, x1, y1] = pixelsOf(on, u.rect);
        for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(on.h - 1, Math.ceil(y1)); y++) for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(on.w - 1, Math.ceil(x1)); x++) { const k = (y * on.w + x) * 4; if (Math.max(Math.abs(on.rgba[k] - off.rgba[k]), Math.abs(on.rgba[k + 1] - off.rgba[k + 1]), Math.abs(on.rgba[k + 2] - off.rgba[k + 2])) > 8) return true; }
        return false;
      });
      if (drawn.length) out.set(pi, drawn);
    }
  } finally { await d.close(); }
  return out;
}
const UNREAD = "text this can't read";
/** Each font's codes drawn alone, in black at 64 points, in a document of its own (16 × 16 to a page). `from`: the
 *  document the fonts are copied from, each found by `find` (and, with `layers`, its optional content too, so the
 *  sheets draw what a reader's default view of it draws). Which pages are whose: `at`. */
async function glyphSheets(fonts: { codes: number[] }[], from: PDFDocument, find: (k: number) => PDFObject | undefined, layers = false): Promise<{ bytes: Uint8Array; at: { font: number; page: number }[] }> {
  const CELL = 96, COLS = 16, PER = COLS * 16, d = await PDFDocument.create(), ctx = d.context, at: { font: number; page: number }[] = [];
  const copier = PDFObjectCopier.for(from.context, ctx); // (one copier: an object shared by two fonts, or by a font and the layers, is copied once)
  const oc = layers ? from.catalog.get(N("OCProperties")) : undefined;
  if (oc) d.catalog.set(N("OCProperties"), copier.copy(oc));
  fonts.forEach((f, n) => {
    const src = find(n), value = src === undefined ? undefined : copier.copy(src), font = value instanceof PDFRef ? ctx.lookup(value) : value;
    if (!(font instanceof PDFDict) || !value) return;
    for (let c0 = 0; c0 < f.codes.length; c0 += PER) {
      const part = f.codes.slice(c0, c0 + PER), rows = Math.ceil(part.length / COLS), w = COLS * CELL + 32, h = rows * CELL + 32;
      const body = part.map((code, k) => { const len = codeLength(d, font, code), x = 16 + (k % COLS) * CELL + CELL * 0.2, y = h - 16 - (Math.floor(k / COLS) + 1) * CELL + CELL * 0.3; return `BT /F 64 Tf 1 0 0 1 ${x} ${y} Tm <${code.toString(16).padStart(2 * len, "0")}> Tj ET`; }).join("\n");
      const p = d.addPage([w, h]);
      p.node.set(N("Resources"), ctx.obj({ Font: ctx.obj({ F: value }) }));
      p.node.set(N("Contents"), ctx.register(ctx.flateStream(`0 g 0 G 0 Tr\n${body}\n`)));
      at.push({ font: n, page: d.getPageCount() - 1 });
    }
  });
  return { bytes: await d.save({ updateFieldAppearances: false }), at };
}
/** The fonts (by index) whose sheets draw differently in `b` than in `a` (a channel off by more than 4 of 255), or
 *  that aren't in `b` at all. `allLayers`: every layer drawn (else the default view). */
async function sheetsDiffer(a: { bytes: Uint8Array; at: { font: number; page: number }[] }, b: { bytes: Uint8Array; at: { font: number; page: number }[] }, reader: Reader, allLayers = true): Promise<number[]> {
  const out = new Set<number>(), da = await reader.open(a.bytes), db = await reader.open(b.bytes);
  try {
    const nth = (list: { font: number; page: number }[], x: { font: number; page: number }) => `${x.font}:${list.filter((y) => y.font === x.font).indexOf(x)}`;
    const pageB = new Map(b.at.map((x) => [nth(b.at, x), x.page]));
    for (const x of a.at) {
      if (out.has(x.font)) continue;
      const q = pageB.get(nth(a.at, x));
      if (q === undefined) { out.add(x.font); continue; } // the font isn't there any more: something took it
      const ia = await da.render(x.page, { scale: 1, annotations: false, allLayers }), ib = await db.render(q, { scale: 1, annotations: false, allLayers });
      if (ia.w !== ib.w || ia.h !== ib.h) { out.add(x.font); continue; }
      for (let k = 0; k < ia.rgba.length; k += 4) if (Math.abs(ia.rgba[k] - ib.rgba[k]) > 4 || Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]) > 4 || Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2]) > 4) { out.add(x.font); break; }
    }
  } finally { await da.close(); await db.close(); }
  return [...out];
}
/** The glyph guard: each font drawn code by code (every code its kept content uses) as it was in `before` and as it is
 *  in `after` (each found at its `at`); the fonts (by index) that draw any of them differently. */
async function glyphHarm(before: Uint8Array, after: Uint8Array, fonts: { at: string[]; codes: number[] }[], reader: Reader): Promise<number[]> {
  if (!fonts.length) return [];
  const [a, b] = await Promise.all([PDFDocument.load(before, { updateMetadata: false }), PDFDocument.load(after, { updateMetadata: false })]);
  return sheetsDiffer(await glyphSheets(fonts, a, (k) => locateAt(a, fonts[k].at)), await glyphSheets(fonts, b, (k) => locateAt(b, fonts[k].at)), reader);
}
/** The rewrite guard (round 15): every font the copy draws with that this code wrote anything of (its program, names,
 *  encoding, ToUnicode, CIDSystemInfo), drawn code by code against the input's own font (`src` in the input `doc`,
 *  never a copy made on the way), both as a reader's default view draws them (layers off stay off: a Type 3 glyph's
 *  hidden content is meant to go): the fonts (by index) whose glyphs changed. */
async function rewriteHarm(doc: PDFDocument, after: Uint8Array, fonts: { src: PDFDict; at: string[]; codes: number[] }[], reader: Reader): Promise<number[]> {
  if (!fonts.length) return [];
  const b = await PDFDocument.load(after, { updateMetadata: false });
  return sheetsDiffer(await glyphSheets(fonts, doc, (k) => doc.context.getObjectRef(fonts[k].src) ?? fonts[k].src, true), await glyphSheets(fonts, b, (k) => locateAt(b, fonts[k].at), true), reader, false);
}
/** The pages (of `pages`) that draw differently in `after` than in `before`, the marks left out of both (pdf.js, every
 *  layer on, annotations drawn; a channel off by more than 24 of 255 counts, anti-aliasing doesn't). */
async function fontHarm(before: Uint8Array, after: Uint8Array, pages: number[], marks: Map<number, Rect[]>, reader: Reader): Promise<Set<number>> {
  const out = new Set<number>();
  if (!pages.length) return out;
  const a = await reader.open(before), b = await reader.open(after);
  try {
    for (const p of [...pages].sort((x, y) => x - y)) {
      if (p >= a.count) continue;
      const ia = await a.render(p, { scale: 1.5, annotations: true, allLayers: true }), ib = await b.render(p, { scale: 1.5, annotations: true, allLayers: true });
      if (ia.w !== ib.w || ia.h !== ib.h) { out.add(p); continue; }
      const masks = (marks.get(p) ?? []).map((r) => pixelsOf(ia, r)).map(([x0, y0, x1, y1]) => [x0 - 2, y0 - 2, x1 + 2, y1 + 2]);
      scan: for (let y = 0; y < ia.h; y++) for (let x = 0; x < ia.w; x++) {
        const k = (y * ia.w + x) * 4;
        if (Math.abs(ia.rgba[k] - ib.rgba[k]) <= 24 && Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]) <= 24 && Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2]) <= 24) continue;
        if (masks.some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1)) continue;
        out.add(p); break scan;
      }
    }
  } finally { await a.close(); await b.close(); }
  return out;
}

/** Check a redacted file with the second reader; make the pages that need it pictures, and check again. */
async function checked(bytes: Uint8Array, o: { marked: Map<number, Rect[]>; terms: string[]; inside: boolean; strings: string[]; fonts: FontCheck[]; want: Map<number, string[]>; bake: Map<number, Set<string>>; drop: string[][]; renderFrom: Uint8Array; dpi: number; report: RedactReport; flat?: boolean; extra?: Map<number, Record<string, unknown>[]>; ours?: Set<string>; base?: Uint8Array | null; allowed?: Map<number, Rect[]>; erase?: Map<number, Rect[]>; outsideTest?: OutsideTest }): Promise<Uint8Array> {
  const ours = new Set(o.ours ?? []);
  const rd = await getReader(), refuse = (why: string[]) => Object.assign(new Error(`Checking the new file found a problem, so it wasn't saved: ${why.join("; ")}. Nothing was changed.`), { code: "unverified" });
  const check = (b: Uint8Array) => verifyRedaction(b, { marks: o.marked, terms: o.terms, inside: o.inside, strings: o.strings, fonts: o.fonts, reader: rd, flat: o.flat, ours });
  let v = await check(bytes);
  const want = new Map(o.want);
  for (const [p, why] of v.pages) want.set(p, [...(want.get(p) ?? []), ...why]);
  // outside the boxes, every marked page draws pixel for pixel as it did before the cut (round 16), but where the cut
  // took out something that reached past a box, or a picture written again may draw a little differently (`allowed`);
  // one that doesn't is drawn as a picture of the file before the cut with its boxes and what the cut took out across
  // them (`erase`) left out, and nothing else (round 17: a picture elsewhere on it stays as it was), so its geometry is
  // exactly the original's
  const geometry = new Map<number, string[]>();
  if (o.base) for (const p of await outsideHarm(o.base, bytes, [...o.marked.keys()].filter((p) => !want.has(p)), o.marked, o.allowed ?? new Map(), rd, o.outsideTest)) geometry.set(p, ["what's drawn outside the boxes would have changed (a shape the cut couldn't take apart exactly)"]);
  let out = bytes;
  if (want.size || o.drop.length || geometry.size) { // a page it can't pass is drawn as a picture (from the copy as it was before its fonts were touched), and the whole file is checked again
    const unwritten: string[] = [];
    if (want.size || o.drop.length) out = await toPictures(bytes, want, o.marked, { dpi: o.dpi, reader: rd, renderFrom: o.renderFrom, bake: o.bake, drop: o.drop, extra: o.extra, ours, unwritten });
    if (unwritten.length) o.report.left.push(`the appearance of ${unwritten.length === 1 ? "the form field" : "the form fields"} ${unwritten.map((n) => `"${n}"`).join(", ")} (${unwritten.length === 1 ? "its" : "their"} font couldn't stay and Helvetica can't write ${unwritten.length === 1 ? "its" : "their"} letters: readers are asked to draw ${unwritten.length === 1 ? "it" : "them"})`);
    if (geometry.size) out = await toPictures(out, geometry, new Map([...geometry.keys()].map((p) => [p, [...(o.marked.get(p) ?? []), ...(o.erase?.get(p) ?? [])]])), { dpi: o.dpi, reader: rd, renderFrom: o.base!, ours });
    for (const [p, why] of geometry) want.set(p, why);
    v = await check(out);
    o.report.pictures = [...want].sort(([a], [b]) => a - b).map(([page, why]) => ({ page, why: [...new Set(why)] }));
  }
  if (v.file.length || v.pages.size) throw refuse([...v.file, ...[...v.pages].map(([p, why]) => `page ${p + 1}: ${why.join(", ")}`)]);
  o.report.checked = [
    ...(o.marked.size ? ["a second reader (pdf.js) found no text under the boxes, and with the boxes left out every box covers blank paper"] : []),
    "the file holds only what a redacted copy is made of, and nothing in it is left unused",
    ...(o.flat ? ["it holds no comments, links, form fields, bookmarks, page labels, layers or title: they were drawn into the pages or left out"] : []),
    ...(o.terms.length ? ["the words searched for are nowhere in the file"] : []),
    ...(o.fonts.some((f) => !f.mustGo) ? ["no font keeps a glyph, a character mapping or a name for the text taken out"] : []),
    ...(o.fonts.some((f) => f.mustGo) ? ["no font that couldn't be cleaned is left in the file"] : []),
  ];
  return out;
}

/** Make these pages pictures: each drawn by pdf.js (from the file without its boxes) at `dpi`, the marks blank and
 *  see-through in it, and the page's content and resources replaced by that picture and the boxes. The page keeps its
 *  size, turn, links and comments outside the marks; its text is gone. */
async function toPictures(bytes: Uint8Array, want: Map<number, string[]>, marks: Map<number, Rect[]>, o: { dpi: number; reader: Reader; renderFrom?: Uint8Array; bake?: Map<number, Set<string>>; drop?: string[][]; extra?: Map<number, Record<string, unknown>[]>; ours?: Set<string>; unwritten?: string[] }): Promise<Uint8Array> {
  // what the pictures are drawn from: the copy as it was before its fonts were touched (`renderFrom`), without the
  // boxes, and on a page made into a picture only the annotations that go into it (drawn with a font that can't stay)
  const annotKey = (p: PDFPage, r: PDFObject, k: number) => (r instanceof PDFRef ? r.toString() : `${p.ref.toString()}#${k}`);
  const src = await PDFDocument.load(await withoutBoxes(o.renderFrom ?? bytes), { updateMetadata: false });
  src.getPages().forEach((p, i) => {
    if (!want.has(i)) return;
    const a = p.node.Annots(), into = o.bake?.get(i), keep = (a?.asArray() ?? []).filter((r, k) => into?.has(annotKey(p, r, k)));
    // and a comment a flattened copy couldn't draw itself, with its drawing entries only (it goes no further)
    for (const e of o.extra?.get(i) ?? []) keep.push(src.context.register(src.context.obj({ Type: "Annot", ...e } as never)));
    if (keep.length) p.node.set(N("Annots"), src.context.obj(keep)); else p.node.delete(N("Annots"));
  });
  const rd = await o.reader.open(await src.save({ updateFieldAppearances: false })), doc = await PDFDocument.load(bytes, { updateMetadata: false }), ctx = doc.context, pages = doc.getPages();
  const scale = Math.max(36, Math.min(600, o.dpi)) / 72;
  try {
    for (const pi of [...want.keys()].sort((a, b) => a - b)) {
      const page = pages[pi], img = await rd.render(pi, { scale, annotations: !!o.bake?.get(pi)?.size || !!o.extra?.get(pi)?.length, allLayers: false }), { w, h, rgba } = img;
      const alpha = new Uint8Array(w * h).fill(255);
      for (const r of marks.get(pi) ?? []) {
        const k = img.scale, [vx0, , , vy1] = img.view, x0 = Math.max(0, Math.floor((r[0] - vx0) * k) - 1), x1 = Math.min(w, Math.ceil((r[0] + r[2] - vx0) * k) + 1), y0 = Math.max(0, Math.floor((vy1 - r[1] - r[3]) * k) - 1), y1 = Math.min(h, Math.ceil((vy1 - r[1]) * k) + 1); // (pixels per user unit: a /UserUnit page draws bigger)
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const k = y * w + x; rgba[k * 4] = rgba[k * 4 + 1] = rgba[k * 4 + 2] = 255; alpha[k] = 0; }
      }
      const jpg = codec.encodeJpeg ? await codec.encodeJpeg(new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength), w, h) : null;
      const mask = ctx.register(ctx.flateStream(alpha, { Type: "XObject", Subtype: "Image", Width: w, Height: h, ColorSpace: "DeviceGray", BitsPerComponent: 8 }));
      o.ours?.add(fingerprint(alpha)); // (what this wrote: the sweep lets these samples through)
      const dict = { Type: "XObject", Subtype: "Image", Width: w, Height: h, ColorSpace: "DeviceRGB", BitsPerComponent: 8, SMask: mask };
      let pic: PDFRef;
      if (jpg) { const j = jpegWithoutNotes(jpg); pic = ctx.register(ctx.stream(j, { ...dict, Filter: "DCTDecode" })); o.ours?.add(fingerprint(j)); }
      else { const rgb = new Uint8Array(w * h * 3); for (let k = 0; k < w * h; k++) { rgb[k * 3] = rgba[k * 4]; rgb[k * 3 + 1] = rgba[k * 4 + 1]; rgb[k * 3 + 2] = rgba[k * 4 + 2]; } pic = ctx.register(ctx.flateStream(rgb, dict)); o.ours?.add(fingerprint(rgb)); }
      const [x0, y0, x1, y1] = img.view, list = page.node.lookup(N("Contents"));
      const boxes = (list instanceof PDFArray ? list.asArray() : [page.node.get(N("Contents"))]).filter((r): r is PDFRef => r instanceof PDFRef && ctx.lookup(r) instanceof PDFStream && (ctx.lookup(r) as PDFStream).dict.has(N(BOXES)));
      const own = canonContent(parseContent(latin1(`q ${fmtN(x1 - x0)} 0 0 ${fmtN(y1 - y0)} ${fmtN(x0)} ${fmtN(y0)} cm /R1 Do Q`)), (_k, n) => n), body = ctx.register(ctx.flateStream(own)); // (written as a flattened copy writes content)
      o.ours?.add(fingerprint(own));
      page.node.set(N("Contents"), ctx.obj([body, ...boxes]));
      page.node.set(N("Resources"), ctx.obj({ XObject: ctx.obj({ R1: pic }) })); // nothing of the page's old resources stays with it
      page.node.delete(N("Group"));
    }
  } finally { await rd.close(); }
  // the annotations drawn into a picture leave its page. A widget drawn into one leaves its field, which keeps its
  // other widgets on other pages (a field with none left goes)
  const gone = new Set<string>(), goneW = new Set<PDFDict>();
  pages.forEach((p, i) => {
    const a = p.node.Annots();
    if (!want.has(i) || !a) return;
    const keep = a.asArray().filter((r, k) => { const key = annotKey(p, r, k), baked = !!o.bake?.get(i)?.has(key); if (baked) { gone.add(key); const d = r instanceof PDFRef ? ctx.lookup(r) : r; if (d instanceof PDFDict && d.get(N("Subtype")) === N("Widget")) goneW.add(d); } return !baked; });
    if (keep.length !== a.size()) { if (keep.length) p.node.set(N("Annots"), ctx.obj(keep)); else p.node.delete(N("Annots")); }
  });
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict);
  // (round 23) by the one rule every path that drops widgets uses (prune.ts: a button field's /Opt cut with them, one
  // whose widget that was on went left off; a field whose widgets all went goes)
  const fieldList = form?.lookupMaybe(N("Fields"), PDFArray);
  if (goneW.size && form && fieldList) {
    const list = fieldList.asArray(), keep = pruneWidgets(ctx, list, (w) => !goneW.has(w));
    if (keep.some((k) => !k)) form.set(N("Fields"), ctx.obj(list.filter((_, i) => keep[i])));
  }
  // the form's default resources forget a font that can't stay; a field (or the form) whose default appearance named
  // it is set in Helvetica instead, and its text and choice widgets drawn again in it
  const dropped = new Set<string>();
  for (const e of drFonts(doc)) if (o.drop?.some((at) => at.join("/") === e.at.join("/"))) { e.map.delete(N(e.name)); dropped.add(e.name); }
  if (dropped.size && form) {
    const fix = (d: PDFDict) => { const da = d.lookup(N("DA")); if (!(da instanceof PDFString || da instanceof PDFHexString)) return false; const f = daFont(da.decodeText()); if (!f || !dropped.has(f.name)) return false; d.set(N("DA"), PDFString.of(daWith(da.decodeText(), { name: "Helv" }))); return true; }; // (read as a content stream)
    fix(form);
    const redo = new Set<PDFDict>();
    const walkField = (r: PDFObject, inheritedFix: boolean, depth: number): void => {
      const d = r instanceof PDFRef ? ctx.lookup(r) : r;
      if (!(d instanceof PDFDict) || depth > 40) return;
      const mine = fix(d) || inheritedFix, kids = d.lookupMaybe(N("Kids"), PDFArray);
      if (d.get(N("Subtype")) === N("Widget") && mine) redo.add(d);
      for (let k = 0; kids && k < kids.size(); k++) walkField(kids.get(k), mine, depth + 1);
    };
    const top = form.lookupMaybe(N("Fields"), PDFArray);
    for (let k = 0; top && k < top.size(); k++) walkField(top.get(k), false, 0);
    for (const w of redo) { let f: PDFDict | undefined = w; let ft: PDFObject | undefined; for (let k = 0; f && k < 40 && !ft; k++) { ft = f.lookup(N("FT")); f = f.lookupMaybe(N("Parent"), PDFDict); } if (ft === N("Tx") || ft === N("Ch")) w.delete(N("AP")); }
    if (redo.size) for (const n of drawMissing(doc, codec.drawText)) o.unwritten?.push(n); // (one that can't be drawn in Helvetica either: the reader draws it, and the report says so)
  }
  return saveTidy(doc, { pagesChanged: true });
}

/** Take the text under `rects` out of a page's content (and of forms drawn on it, in copies), nothing else: what text
 *  editing does before it writes a line's new words. Returns how many glyphs went. */
export async function removeTextUnder(doc: PDFDocument, page: PDFPage, rects: Rect[]): Promise<number> {
  const ctx = doc.context, report = newReport();
  const src = pageContent(ctx, page.node.get(N("Contents")));
  if (!src) throw new Error("This page's content is stored in a way this can't read, so its text can't be changed here.");
  const resObj = page.node.get(N("Resources")) ?? page.node.getInheritableAttribute(N("Resources")), resDict = (resObj instanceof PDFRef ? ctx.lookup(resObj) : resObj) as PDFDict | undefined;
  const c: Ctx = { doc, ctx, rects, report, textOnly: true, hidden: false, scan: false, ocOff: () => false, std: stdWidth, depth: 0, col: null, sink: newSink() };
  const out = await rewrite(c, parseContent(src), src, resourcesOf(ctx, resDict), resDict, ID);
  if (!out.changed) return 0;
  page.node.set(N("Contents"), ctx.obj([ctx.register(ctx.flateStream(latin1(`q\n${out.text}\nQ\n`)))])); // an array, so more streams can follow it
  const resources = withResources(ctx, resDict, out.adds, out.drop);
  if (resources) page.node.set(N("Resources"), resources);
  return report.glyphs;
}

// ── Finding words (search and redact) and checking a result ──
export type Found = { page: number; rects: Rect[]; text: string };
/** Every glyph on a page (forms included, each in the state it's drawn in), in drawing order, with its box and the
 *  character it stands for. */
export function pageGlyphs(doc: PDFDocument, page: PDFPage, std?: (base: string, ch: string) => number | undefined): { g: Glyph; p: Placed }[] {
  const ctx = doc.context, out: { g: Glyph; p: Placed }[] = [];
  const run = (ops: Op[], res: Res, ctm: Mat, depth: number, from?: Inherited) => walk(ctx, ops, res, ctm, {
    text: (_i, glyphs, ts) => { for (const g of glyphs) out.push({ g, p: placed(g, ts.font) }); },
    form: (_i, _n, m, x, st) => { if (depth > 12) return; const fc = formContent(ctx, x, res); if (fc) run(fc.ops, fc.res, m, depth + 1, st); },
  }, std, from);
  const src = pageContent(ctx, page.node.get(N("Contents")));
  if (!src) return out;
  const resObj = page.node.get(N("Resources")) ?? page.node.getInheritableAttribute(N("Resources"));
  run(parseContent(src), resourcesOf(ctx, resObj), ID, 0);
  return out;
}
/** Where words appear, page by page, as boxes to mark (one per line a match spans; comments and form fields as a
 *  flattened copy draws them). Case and spacing don't matter;
 *  whole words only (terms.ts) unless `inside`. */
export async function findText(bytes: Uint8Array, terms: string[], password?: string, inside = false): Promise<Found[]> {
  const doc = await openDoc(bytes, password), out: Found[] = [];
  const list = terms.map((t) => t.trim()).filter(Boolean);
  if (!list.length) return out;
  // the page as a flattened copy draws it: the words comments and form fields show are found where they're drawn
  // (a redaction draws them into the page by default, so they're marked like the page's own)
  try { const rule = ocRule(doc); flattenAnnotations(doc, (oc) => rule(undefined, oc), codec.drawText, "find"); } catch { /* the page's own words are still searched */ } // (a field nothing here can draw isn't found: its redaction is refused, naming it, until a box is over it)
  const m = matcher(list, inside);
  doc.getPages().forEach((page, pi) => {
    const gs = pageGlyphs(doc, page);
    let text = ""; const at: number[] = [];
    gs.forEach(({ g, p }, k) => {
      const prev = gs[k - 1];
      if (prev) { // a space where a line ends or a gap opens, so words don't run together
        if (spaceBetween(prev.p, p) && !/\s$/.test(text)) { text += " "; at.push(-1); } // (the one joiner)
      }
      const u = g.u || "�";
      text += u; for (let x = 0; x < u.length; x++) at.push(k); // (one entry per UTF-16 unit, the index the matches are in: a character outside the BMP is two)
    });
    for (const [from, to] of m.spans(text)) {
      const idx = [...new Set(at.slice(from, to).filter((k) => k >= 0))];
      const lines: Rect[] = [];
      let last = -1;
      for (const k of idx) { // one box per line the match runs along (its own direction: a turned or vertical line too)
        const b = gs[k].g.box, l = last >= 0 && sameLine(gs[last].p, gs[k].p) ? lines[lines.length - 1] : undefined;
        last = k;
        if (!l) { lines.push([...b] as Rect); continue; }
        const x0 = Math.min(l[0], b[0]), y0 = Math.min(l[1], b[1]); l[2] = Math.max(l[0] + l[2], b[0] + b[2]) - x0; l[3] = Math.max(l[1] + l[3], b[1] + b[3]) - y0; l[0] = x0; l[1] = y0;
      }
      if (lines.length) out.push({ page: pi, rects: lines, text: text.slice(from, to) });
    }
  });
  return out;
}
/** After applying: how many glyphs are still under the marks (should be 0), checked by reading the new file again. */
export async function leftovers(bytes: Uint8Array, marks: RedactMark[], password?: string): Promise<number> {
  const doc = await openDoc(bytes, password), pages = doc.getPages();
  let left = 0;
  for (const m of marks) { const p = pages[m.page]; if (!p) continue; for (const { g } of pageGlyphs(doc, p)) if (glyphCovered(g.box, m.rects)) left++; }
  return left;
}
export { isStr };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** What applying did, in plain sentences for the person who asked for it. `pictures` says which pages became pictures. */
export function describe(r: RedactReport): { removed: string[]; kept: string[]; pictures: string | null } {
  const removed: string[] = [], kept: string[] = [];
  if (r.glyphs) removed.push(`${plural(r.glyphs, "character")} of text${r.runs ? ` (${plural(r.runs, "run")} in a font that couldn't be measured went whole)` : ""}`);
  if (r.images) removed.push(`the part of ${plural(r.images, "picture")} under the boxes (blanked in a new copy of the picture, wherever it's used)`);
  if (r.imagesRemoved) removed.push(`${plural(r.imagesRemoved, "picture")} that couldn't be edited here, removed whole`);
  if (r.inline) removed.push(plural(r.inline, "small inline picture"));
  if (r.shapes) removed.push(`${plural(r.shapes, "shape")} that touched a box (removed whole)`);
  if (r.shapesCut) removed.push(`the part of ${plural(r.shapesCut, "line or bar", "lines or bars")} that ran under the boxes`);
  if (r.annotations) removed.push(plural(r.annotations, "comment or link", "comments or links"));
  if (r.fields) removed.push(plural(r.fields, "form field"));
  if (r.tags) removed.push(`the alt text or actual text of ${plural(r.tags, "tagged item")}`);
  if (r.unreadable) removed.push(`${plural(r.unreadable, "part")} of the page that couldn't be read, removed whole`);
  if (r.implicit) removed.push(`the words taken out from under the boxes, also taken out of links, bookmarks, labels, layer names and form values and choices: each one holding them is replaced or cleared whole (a link loses its action)`);
  if (r.mentions) removed.push(`${plural(r.mentions, "mention")} of the words elsewhere in the file (bookmarks, comments, form values, properties, links…)`);
  for (const m of r.metadata) removed.push(m);
  for (const h of r.hidden) removed.push(h);
  if (r.signed) removed.push("the digital signature (a changed copy can't keep it)");
  if (r.flattened) {
    const f = r.flattened, drawn = [f.widgets ? plural(f.widgets, "form field box", "form field boxes") : "", f.comments ? plural(f.comments, "comment") : ""].filter(Boolean);
    if (drawn.length) removed.push(`the form and comments as such: ${drawn.join(" and ")} drawn into their pages (they look the same and can't be changed or read out of the file any more)`);
    const gone = [f.links ? plural(f.links, "link") : "", f.hidden ? plural(f.hidden, "hidden comment or pop-up", "hidden comments and pop-ups") : "", f.bookmarks ? "the bookmarks" : "", f.labels ? "the page labels" : "", f.layers ? "the layers (what an open one showed is drawn; what a closed one held is gone)" : "", f.title ? "the title (only a copy that keeps links and fields can keep it)" : ""].filter(Boolean);
    if (gone.length) removed.push(`flattened copy: ${gone.join(", ")}`);
    if (f.unpainted) removed.push(`${plural(f.unpainted, "free-text comment")} in letters no standard font has, which nothing here could draw, left out`);
    if (f.unwritten.length) removed.push(`${plural(f.unwritten.length, "form field")} whose value couldn't be drawn whole, under a box, taken out with it (${f.unwritten.join(", ")})`);
  }
  if (r.flatWhy) kept.push(`Links, bookmarks and form fields were to be kept, but the copy was flattened instead: ${r.flatWhy}.`);
  if (r.boxes) kept.push(`${plural(r.boxes, "box", "boxes")} drawn on ${plural(r.pages, "page")}`);
  if (r.left.length) removed.push(`left out of the new file: ${r.left.join(", ")}`);
  for (const ch of r.checked) kept.push(`Checked: ${ch}.`);
  const pictures = r.pictures.length
    ? `${r.pictures.length === 1 ? "Page" : "Pages"} ${r.pictures.map((p) => p.page + 1).join(", ")} ${r.pictures.length === 1 ? "is now a picture: its" : "are now pictures: their"} text can no longer be selected, searched or read aloud. Why: ${[...new Set(r.pictures.flatMap((p) => p.why))].join("; ")}.`
    : null;
  return { removed, kept, pictures };
}
