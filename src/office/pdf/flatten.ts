// Flattening before a redaction (redact.ts, the default): every annotation that shows is drawn into its page as the
// page's own content, and then every annotation leaves the file, so nothing a comment, a form field or a link holds can
// survive outside what the page draws. No DOM. Built from ISO 32000-1: §12.5.5 (appearance streams, and the algorithm
// that maps an appearance's bounding box, through its /Matrix, onto the annotation's /Rect), §12.5.3 (annotation
// flags: Hidden, NoView), §12.5.6.2 (CA isn't applied to an appearance stream: the stream says its own transparency),
// §12.5.6.19 and §12.7 (widgets and fields; form.ts draws a field that has no appearance yet), §8.10 (form XObjects),
// §8.11.3.3 (an annotation's /OC).
// What it keeps to:
//  - an annotation is drawn only as its normal appearance (/AP /N, the state its /AS picks), as a form XObject at the
//    place §12.5.5 puts it, after the page's own content, in the page's order; hidden (Hidden, NoView, a layer that's
//    off) and popups are never drawn (a signed field is gone before this: a changed copy can't carry a signature, and
//    an empty signature field's box is drawn like any widget);
//  - one with no appearance draws nothing (a link, mostly): it just goes;
//  - the page's content runs first in a q … Q of its own, so whatever state it leaves can't change how the comments
//    are drawn; the page gets its own resource dictionary (a shared or inherited one is never changed).
import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFStream, PDFString, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { fmt, latin1, pageContent } from "./content.ts";
import { prepareForFlatten, type Unflat } from "./form.ts";
import { DRAWN_TYPES, makeAppearance, type TextPainter } from "./markup.ts";
import { canEncode, mul, type Mat, type Rect } from "./model.ts";

const N = (s: string) => PDFName.of(s);
const num = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : undefined);
const rectOf = (a: PDFObject | undefined): Rect | null => {
  if (!(a instanceof PDFArray) || a.size() < 4) return null;
  const v = [0, 1, 2, 3].map((k) => num(a.lookup(k)) ?? 0);
  return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.abs(v[2] - v[0]), Math.abs(v[3] - v[1])];
};

/** An annotation's normal appearance: /AP /N, or the state of it /AS names; null when it has none. */
export function normalAppearance(doc: PDFDocument, a: PDFDict): PDFStream | null {
  const deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? doc.context.lookup(o) : o);
  const ap = deref(a.get(N("AP"))), n = ap instanceof PDFDict ? deref(ap.get(N("N"))) : undefined;
  if (n instanceof PDFStream) return n;
  if (!(n instanceof PDFDict)) return null;
  const as = deref(a.get(N("AS"))), st = as instanceof PDFName ? deref(n.get(as)) : undefined;
  return st instanceof PDFStream ? st : null;
}
/** The matrix that puts an appearance form on an annotation's rectangle (§12.5.5): it maps the form's bounding box,
 *  as its own /Matrix turns it, onto /Rect. Drawn with `cm` before the form's `Do` (which applies /Matrix itself).
 *  Null when the box or the rectangle has no size. */
export function placeAppearance(rect: Rect, ap: PDFStream): Mat | null {
  const box = rectOf(ap.dict.lookup(N("BBox"))), mo = ap.dict.lookup(N("Matrix"));
  if (!box) return null;
  const m: Mat = mo instanceof PDFArray && mo.size() === 6 ? (mo.asArray().map((v) => num(v) ?? 0) as Mat) : [1, 0, 0, 1, 0, 0];
  const pts = [[box[0], box[1]], [box[0] + box[2], box[1]], [box[0], box[1] + box[3]], [box[0] + box[2], box[1] + box[3]]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  const x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0])), y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
  if (x1 - x0 < 1e-9 || y1 - y0 < 1e-9 || rect[2] <= 0 || rect[3] <= 0) return null;
  const sx = rect[2] / (x1 - x0), sy = rect[3] / (y1 - y0);
  return [sx, 0, 0, sy, rect[0] - x0 * sx, rect[1] - y0 * sy];
}
/** The /Rect of an annotation, normalised. */
export const annotRect = (a: PDFDict) => rectOf(a.lookup(N("Rect")));

export type Flattened = {
  /** annotations drawn into their pages: comments and marks, form field widgets */
  comments: number; widgets: number;
  /** links: every one goes (one with an appearance of its own is drawn first) */
  links: number;
  /** annotations that went without being drawn: hidden ones and popups; ones with nothing to draw */
  hidden: number; dropped: number;
  /** fields whose value no font here could write and `paint` couldn't draw (their widgets had nothing to draw: never
   *  what they showed before), and where each of their widgets that shows was (redact.ts refuses a copy that would
   *  lose one no box is over) */
  unwritten: string[]; unwrittenAt: { name: string; page: number; rect: Rect }[]; why: Map<string, Unflat>;
  /** comments drawn from their own entries (they came with no appearance: markup.ts) */
  generated: number;
  /** free-text comments whose words no standard font has, with nothing here to draw them (no canvas): left out */
  unpainted: number;
  /** comments of a type a reader may draw that came with no appearance this can make: their drawing entries alone, by
   *  page, for redact.ts to see whether a reader draws them (and if so, to draw that page as a picture with them) */
  undrawn: Map<number, { kind: string; rect: Rect; entries: Record<string, unknown> }[]>;
  /** where, on each page, an appearance this code drew went (a field drawn for its value, a comment drawn from its
   *  entries): a reader draws the original its own way there */
  made: Map<number, Rect[]>;
  /** a field's appearance drawn over because it no longer showed the value (form.ts freshAppearances): where it was
   *  and what it drew, so a redaction takes its glyphs and words out where a box is over it */
  stale: { page: number; rect: Rect; ap: PDFStream }[];
};
/** The annotation types ISO 32000 defines (Table 169, and PDF 2.0's): any other is an unknown type, which a reader
 *  shows only through its appearance, and not at all when its Invisible flag is set (§12.5.3). */
const KNOWN = new Set(["Text", "Link", "FreeText", "Line", "Square", "Circle", "Polygon", "PolyLine", "Highlight", "Underline", "Squiggly", "StrikeOut", "Stamp", "Caret", "Ink", "Popup", "FileAttachment", "Sound", "Movie", "Widget", "Screen", "PrinterMark", "TrapNet", "Watermark", "3D", "Redact", "Projection", "RichMedia"]);
/** The entries a reader draws an annotation with no appearance from (no words: its text and names stay behind). */
const DRAWING = ["Subtype", "Rect", "F", "C", "IC", "CA", "BS", "Border", "BE", "QuadPoints", "InkList", "Vertices", "L", "LE", "LL", "LLE", "Name", "RD", "Q", "IT"];
function plain(doc: PDFDocument, o: PDFObject | undefined, depth = 0): unknown {
  const v = o instanceof PDFRef ? doc.context.lookup(o) : o;
  if (depth > 6 || v === undefined) return undefined;
  if (v instanceof PDFNumber) return v.asNumber();
  if (v instanceof PDFName) return v;
  if (v instanceof PDFArray) return v.asArray().map((x) => plain(doc, x, depth + 1)).filter((x) => x !== undefined);
  if (v instanceof PDFDict) { const d: Record<string, unknown> = {}; for (const [k, x] of v.entries()) { const p = plain(doc, x, depth + 1); if (p !== undefined && (typeof p === "number" || p instanceof PDFName || Array.isArray(p))) d[k.decodeText()] = p; } return d; }
  return undefined;
}

/** Draw every annotation that shows into its page, and take every annotation out of every page. `hiddenByLayer`: an
 *  annotation's /OC that's off (redact.ts's rule for layers). */
export function flattenAnnotations(doc: PDFDocument, hiddenByLayer: (oc: PDFDict | undefined) => boolean, paint?: TextPainter, via: "redact" | "find" = "redact"): Flattened {
  const ctx = doc.context, deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const out: Flattened = { comments: 0, widgets: 0, links: 0, hidden: 0, dropped: 0, unwritten: [], unwrittenAt: [], why: new Map(), generated: 0, unpainted: 0, undrawn: new Map(), made: new Map(), stale: [] };
  const redrawn = new Set<PDFDict>(), replaced = new Map<PDFDict, PDFStream>();
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict), dr = form?.get(N("DR"));
  let undrawn = new Map<PDFDict, string>();
  if (form) { const f = prepareForFlatten(doc, { via, paint }); // (round 19: the one flatten pipeline: totals worked out again first, never a stale one drawn in)
    out.unwritten = f.unwritten; out.why = f.why; undrawn = f.undrawn; for (const w of f.drawn) redrawn.add(w); for (const [w, old] of f.replaced) replaced.set(w, old); } // (fields drawn for their values, as a reader shows them now: form.ts, the one generator; letters no font has, as a picture by `paint`)
  let uniq = 0;
  for (const [pi, page] of doc.getPages().entries()) {
    const turn = ((page.getRotation().angle % 360) + 360) % 360;
    const list = page.node.Annots()?.asArray() ?? [];
    if (!list.length) continue;
    const draws: string[] = [], forms: [string, PDFRef][] = [];
    const resObj = page.node.get(N("Resources")) ?? page.node.getInheritableAttribute(N("Resources")), res = deref(resObj);
    const taken = new Set<string>([...((res instanceof PDFDict ? res.lookupMaybe(N("XObject"), PDFDict)?.keys() : undefined) ?? []), ...((res instanceof PDFDict ? res.lookupMaybe(N("ExtGState"), PDFDict)?.keys() : undefined) ?? [])].map((k) => k.decodeText()));
    const fresh = (stem: string) => { let nm = ""; do nm = `${stem}${++uniq}`; while (taken.has(nm)); taken.add(nm); return nm; };
    for (const r of list) {
      const a = deref(r);
      if (!(a instanceof PDFDict)) continue;
      const sub = a.get(N("Subtype")), kind = sub instanceof PDFName ? sub.decodeText() : "";
      const flags = num(a.lookup(N("F"))) ?? 0;
      if (kind === "Link") out.links++;
      // not shown: Hidden, NoView, a layer that's off, a pop-up, and an unknown type with Invisible set (§12.5.3)
      if (kind === "Popup" || flags & 2 || flags & 32 || (flags & 1 && !KNOWN.has(kind)) || hiddenByLayer(a.lookupMaybe(N("OC"), PDFDict))) { if (kind !== "Link") out.hidden++; continue; }
      const rect = annotRect(a);
      if (undrawn.has(a) && rect) out.unwrittenAt.push({ name: undrawn.get(a)!, page: pi, rect });
      let ap = normalAppearance(doc, a), own = false;
      if (!ap && rect && DRAWN_TYPES.has(kind)) { const made = makeAppearance(doc, a, rect, paint); if (made) { ap = ctx.lookup(made) as PDFStream; own = true; out.generated++; } } // (drawn from its own entries, as a reader draws it)
      let place: Mat | null = own ? [1, 0, 0, 1, 0, 0] : ap && rect ? placeAppearance(rect, ap) : null; // (one made here is in the page's coordinates already)
      if (!ap || !place) {
        if (kind !== "Link") out.dropped++;
        if (kind === "FreeText" && !paint) { const t = a.lookup(N("Contents")); if ((t instanceof PDFString || t instanceof PDFHexString) && !canEncode(t.decodeText())) out.unpainted++; }
        if (rect && KNOWN.has(kind) && !["Link", "Widget", "Popup"].includes(kind)) { // a reader may draw it from its entries: redact.ts looks
          const entries: Record<string, unknown> = {}; for (const k of DRAWING) { const p = plain(doc, a.get(N(k))); if (p !== undefined) entries[k] = p; }
          (out.undrawn.get(pi) ?? out.undrawn.set(pi, []).get(pi)!).push({ kind, rect, entries });
        }
        continue;
      }
      // NoRotate (§12.5.3; a Text note always behaves so, §12.5.6.4): on a turned page the appearance stays upright,
      // turned about its rectangle's upper-left corner (NoZoom: drawn as at 100 %, which a page's own content always is)
      if ((flags & 16 || kind === "Text") && turn && rect) {
        const t = (turn * Math.PI) / 180, c = Math.round(Math.cos(t)), sn = Math.round(Math.sin(t)), px = rect[0], py = rect[1] + rect[3];
        place = mul([c, sn, -sn, c, px - c * px + sn * py, py - sn * px - c * py], place);
      }
      // a form XObject of its own on the page (an appearance written without the keys still is one, §12.5.5); a
      // widget's appearance with no resources draws with the form's default resources, as readers draw it
      if (!ap.dict.has(N("Subtype"))) ap.dict.set(N("Subtype"), N("Form"));
      if (!ap.dict.has(N("Type"))) ap.dict.set(N("Type"), N("XObject"));
      if (!ap.dict.has(N("Resources")) && kind === "Widget" && dr) ap.dict.set(N("Resources"), dr);
      if ((own || redrawn.has(a)) && rect) (out.made.get(pi) ?? out.made.set(pi, []).get(pi)!).push(rect);
      const was = replaced.get(a); if (was && rect) out.stale.push({ page: pi, rect, ap: was }); // (an appearance this code drew: a reader draws the original its own way there)
      const ref = ctx.getObjectRef(ap) ?? ctx.register(ap), nm = fresh("BWAnnot");
      forms.push([nm, ref]);
      draws.push(`q ${place.map(fmt).join(" ")} cm /${nm} Do Q`); // (no /CA: §12.5.6.2, an appearance stream carries its own transparency)
      if (kind === "Widget") out.widgets++; else if (kind !== "Link") out.comments++;
    }
    page.node.delete(N("Annots"));
    if (!draws.length) continue;
    const src = pageContent(ctx, page.node.get(N("Contents")));
    if (!src) continue; // (content this can't read: the redaction refuses the page anyway)
    const head = latin1("q\n"), tail = latin1(`\nQ\n${draws.join("\n")}\n`), body = new Uint8Array(head.length + src.length + tail.length);
    body.set(head, 0); body.set(src, head.length); body.set(tail, head.length + src.length);
    page.node.set(N("Contents"), ctx.register(ctx.flateStream(body)));
    // the page's own resources: a copy of what it had (shared or inherited ones stay as they are), with the drawings
    const own = ctx.obj({}) as PDFDict;
    if (res instanceof PDFDict) for (const [k, v] of res.entries()) own.set(k, v);
    const merge = (key: string, add: [string, PDFObject][]) => {
      if (!add.length) return;
      const was = own.lookupMaybe(N(key), PDFDict), d = ctx.obj({}) as PDFDict;
      if (was) for (const [k, v] of was.entries()) d.set(k, v);
      for (const [k, v] of add) d.set(N(k), v);
      own.set(N(key), d);
    };
    merge("XObject", forms);
    page.node.set(N("Resources"), own);
  }
  if (form) form.set(N("NeedAppearances"), PDFBool.False);
  return out;
}
