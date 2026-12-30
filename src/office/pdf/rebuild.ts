// A redacted copy is rebuilt, never cleaned: a fresh document that holds only what's known to be wanted, copied out of
// the redacted source on purpose. No DOM. Built from ISO 32000-1: §7.7.2–7.7.3 (catalog, page tree, page objects),
// §7.8.3 (resource dictionaries), §8.10 (form XObjects), §8.7.3 (patterns), §9.6.5 (Type 3 fonts), §12.3.2–12.3.3
// (destinations, outline), §12.4.2 (page labels), §12.5 (annotations), §12.6.4 (actions), §12.7 (interactive forms),
// §8.11.4 (optional content configuration), §14.3.3 (the document information dictionary).
// What the new file holds:
//  - the pages, each with its own content (the cleaned content the redaction made, or the page's own when nothing on
//    it changed) and its own resource dictionary, holding only the fonts, pictures, forms, patterns, shadings,
//    graphics states, colour spaces and property lists that content actually uses (and, inside a form, pattern or
//    Type 3 font, only what that uses); each such object is copied once and shared where the source shared it;
//  - the annotations and form fields that survive, with their appearances; jumps to pages and web links (a named
//    destination becomes an explicit one); form scripts are not kept;
//  - bookmarks (page jumps and web links), page labels, and the optional-content groups the kept content uses;
//  - the document's title, only when asked; this OS as the producer.
// A flattened copy (`flatten`, redact.ts's default: its annotations were drawn into the pages already) holds the pages
// alone: no form, bookmarks, labels, layers or title. Every object a page draws with is copied by its kind's allow-list
// (allow.ts: only the keys a reader draws it with) under a neutral name, R1, R2… in each resources dictionary, and every
// content stream (pages, forms, patterns, Type 3 glyphs) is written again from its tokens with those names
// (content.ts canonContent): no comments, no marked content, nothing but the operators that draw.
// Left out, whatever the source had: XMP metadata anywhere (catalog, pages, pictures, fonts…), attachments (the
// embedded-files tree, /AF anywhere, file-attachment annotations), page thumbnails, the structure tree (tags),
// JavaScript and every other action but GoTo, URI and Named, piece info, alternate and reference pictures, OPI,
// threads, the document's other properties, signatures, XFA, and anything not named above. Every string copied is read
// in every form a reader might show it in (terms.ts) and, if it holds the searched words or the words taken out from
// under the boxes, replaced whole, never edited inside: a string becomes "[redacted]", a field's value or default is
// cleared, a link loses its action (and with no destination left, the link goes), a bookmark's title becomes
// "[redacted]", a page label's prefix is emptied. A /DA is written again from its tokens alone (operators and operands,
// no comments), so it is never words; a /DS loses its comments, and goes when it still holds the words. A JPEG keeps
// none of its comment, EXIF or XMP segments.
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFObject } from "@cantoo/pdf-lib";
import { cutRule } from "./prune.ts";
import { applyEdits, canonCalculator, canonContent, daFont, daNormal, hiddenEdits, isName, latin1, pageContent, parseContent, resourcesOf, streamBytes, type Op, type Val } from "./content.ts";
import { ALLOW, DEFAULT_SPACES, MAP_ITEM, RES_HINT, childOf, itemsOf, kindOf, type Hint } from "./allow.ts";
import { PRODUCER, type Rect } from "./model.ts";
import { rebuildProfile } from "./profiles.ts";
import { NONE, componentsOf, exactSamples, inlineAgain, inlineKey, inlineSamples, inlineSpace, jpegWithoutNotes, writeSamples, type Rewritten, type Samples } from "./images.ts";
import { fingerprint } from "./fontscrub.ts";
import { actsAtAll, explicitDest, readLabels, readOutline, writeLabels, writeOutline, type OutlineItem } from "./outline.ts";

const N = (s: string) => PDFName.of(s);
/** A page of the new file: its content (already cleaned), the boxes drawn over it, and a media box when the parts
 *  outside the crop box were cut away. */
export type PageOut = { body: Uint8Array; boxes: Rect[]; media?: Rect; /** the resources the body draws with, when they aren't the page's own (redact.ts: a form's copy drawn under a name of its own) */ res?: PDFDict };
export type RebuildOptions = {
  pages: PageOut[]; fill: number[]; boxesKey: string;
  /** annotations (and widgets) that don't go into the new file */
  gone: Set<PDFDict>;
  keepTitle: boolean;
  /** whether a string holds the searched words or the words taken out from under the boxes, in any form a reader
   *  might show it in (terms.ts); `uri`: it's a web address */
  hit: (s: string, uri?: boolean) => boolean;
  /** optional-content groups that are off (their content was taken out unless hidden content is kept) */
  offGroups: Set<PDFDict>;
  /** a flattened copy (redact.ts, the default): no form, bookmarks, page labels, layers or title; resources by their
   *  allow-lists under neutral names, content written from its tokens (see the top) */
  flatten?: boolean;
  /** a flattened copy: whether a layer condition hides what it holds (redact.ts ocRule): every content stream drops
   *  what a hidden layer paints before it's written (patterns and Type 3 glyphs too, which the cut never reads) */
  hidden?: (props: Val | undefined, res: PDFDict | undefined) => boolean;
  /** every picture's samples, decoded before (images.ts rewriteImages): pictures are written again from them */
  images?: Rewritten;
};
/** `originOf`: the source dictionary a copied one was made from (direct ones too: a font written straight into a
 *  resource dictionary is found by walking the copy, then traced back here). */
export type Rebuilt = { doc: PDFDocument; left: string[]; mentions: number; copiesOf: (src: PDFObject) => PDFRef[]; originOf: (copy: PDFDict) => PDFDict | undefined;
  /** fingerprints of what this wrote itself (pictures' samples, content written from its tokens) */
  ours: Set<string>;
  /** objects copied as they were because they couldn't be written again (a picture, content holding an inline one) */
  foreign: Set<PDFObject> };

// keys never copied out of an ordinary dictionary (carriers of what a redacted copy must not hold). A name-keyed map is
// copied whole (MAPS): its keys are names the file chose (glyph names, resource names, appearance states), not these.
const NEVER = new Set(["Metadata", "AF", "PieceInfo", "LastModified", "StructParent", "StructParents", "OPI", "Alternates", "Thumb", "AA", "Ref", "Parent",
  "Measure", "PtData", "JS", "Names", "EmbeddedFiles", "OpenAction", "Outlines", "AcroForm", "OCProperties", "Threads", "SpiderInfo", "URLS", "Collection",
  "Perms", "Legal", "DSS", "Extensions", "XFA"]);
/** Keys whose value is a name-keyed map: Type 3 glyph procedures, resource subdictionaries, and (under /AP) the
 *  appearance states. */
const MAPS = new Set(["CharProcs", "Font", "XObject", "ExtGState", "ColorSpace", "Pattern", "Shading", "Properties"]);
/** Strings written again rather than copied (on every path that copies one): a date from its numbers (dropped when it
 *  doesn't read as one, or still holds the words), a field's or annotation's default appearance from its own operators,
 *  a default style without its comments. Nothing is left as it came by its key alone (round 15: a CID font's character
 *  collection is written from a table by fontnames.ts). */
export const NOT_WORDS = new Set(["M", "CreationDate", "ModDate", "DA", "DS"]);
const DATES = new Set(["M", "CreationDate", "ModDate"]);
/** A date (§7.9.4) written again from its numbers alone: D:YYYYMMDDHHmmSS as far as it says, and its offset (Z, or
 *  +HH'mm'); null when it doesn't read as one. */
export function pdfDate(t: string): string | null {
  const m = /^\s*(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?\s*(?:([Z+-])\s*(?:(\d{2})'?\s*(?:(\d{2})'?)?)?)?\s*$/.exec(t);
  if (!m) return null;
  const off = !m[7] ? "" : m[7] === "Z" ? "Z" : `${m[7]}${m[8] ?? "00"}'${m[9] ?? "00"}'`;
  return `D:${m.slice(1, 7).filter((x) => x !== undefined).join("")}${off}`;
}
const PAGE_BOXES = ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"];
const ANNOT_KEYS = new Set(["Type", "Subtype", "Rect", "Contents", "NM", "M", "F", "AP", "AS", "Border", "C", "BS", "BE", "CA", "ca", "BM", "IC", "IT", "T", "Subj", "CreationDate",
  "RC", "DA", "DS", "Q", "MK", "H", "QuadPoints", "InkList", "Vertices", "L", "LE", "LL", "LLE", "LLO", "Cap", "CP", "CL", "Open", "Name", "State", "StateModel", "RD", "Sy", "OC", "LI", "RT"]);
const FIELD_KEYS = new Set(["FT", "T", "TU", "TM", "Ff", "V", "DV", "DA", "Q", "DS", "RV", "Opt", "TI", "I", "MaxLen"]);
const DROP_SUBTYPES = new Set(["FileAttachment", "Sound", "Movie", "Screen", "RichMedia", "3D", "Redact", "Projection"]);
const RES_KINDS = ["Font", "XObject", "ExtGState", "ColorSpace", "Pattern", "Shading", "Properties"];

/** The resource names a content stream uses, by kind (§7.8.3): the only ones a copy of it needs. */
export function resourceNames(ops: Op[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>(), add = (k: string, v: unknown) => { if (isName(v as never)) (out.get(k) ?? out.set(k, new Set()).get(k)!).add((v as { n: string }).n); };
  const names = (v: unknown, k: string) => { if (Array.isArray(v)) v.forEach((x) => add(k, x)); else add(k, v); };
  for (const o of ops) {
    switch (o.op) {
      case "Tf": add("Font", o.args[0]); break;
      case "Do": add("XObject", o.args[0]); break;
      case "gs": add("ExtGState", o.args[0]); break;
      case "cs": case "CS": add("ColorSpace", o.args[0]); break;
      case "scn": case "SCN": add("Pattern", o.args[o.args.length - 1]); break;
      case "sh": add("Shading", o.args[0]); break;
      case "BDC": case "DP": add("Properties", o.args[1]); break;
      case "BI": { const d = o.image?.dict.d; names(d?.CS ?? d?.ColorSpace, "ColorSpace"); break; } // an inline picture may name a colour space
    }
  }
  // the default colour spaces (§8.6.5.6): every device colour the content paints with (its colour operators, the
  // pictures and shadings it draws) is drawn in them, though nothing names them
  if (ops.length) for (const k of ["DefaultGray", "DefaultRGB", "DefaultCMYK"]) add("ColorSpace", { n: k });
  return out;
}
const opsOf = (s: PDFStream) => { const b = streamBytes(s); return b ? parseContent(b) : []; };
export { jpegWithoutNotes };

/** Copies objects out of the source into the new document: resources and appearances, filtered by what uses them. */
class Copier {
  private memo = new Map<PDFObject, Map<PDFDict | undefined, PDFRef> | PDFRef>();
  ocgs = new Map<PDFDict, PDFRef>();
  origin = new Map<PDFDict, PDFDict>();
  mentions = 0;
  /** the field names replaced (each made unique against every final name once the form is built) */
  renamed = new Set<PDFObject>();
  private src: PDFDocument; private out: PDFDocument; private pageRefs: Map<PDFDict, PDFRef>;
  hit: (s: string, uri?: boolean) => boolean;
  /** a flattened copy: no layers (see RebuildOptions) */
  flat: boolean;
  hidden?: (props: Val | undefined, res: PDFDict | undefined) => boolean;
  /** pictures' samples (images.ts); what this wrote (fingerprints the sweep lets through: samples, content written from
   *  its tokens); what it had to copy as it was (the pages that draw any of it go as pictures) */
  images: Rewritten; ours = new Set<string>(); foreign = new Set<PDFObject>();
  constructor(src: PDFDocument, out: PDFDocument, pageRefs: Map<PDFDict, PDFRef>, hit: (s: string, uri?: boolean) => boolean, flat = false, hidden?: RebuildOptions["hidden"], images: Rewritten = NONE) { this.src = src; this.out = out; this.pageRefs = pageRefs; this.hit = hit; this.flat = flat; this.hidden = hidden; this.images = images; }
  /** A picture written again from its samples; as it was (and listed foreign) when it can't be. `o`: its entries,
   *  copied (Filter and DecodeParms among them). */
  picture(t: PDFStream, o: PDFDict): PDFRawStream {
    let smp: Samples | null | undefined = this.images.streams.get(t);
    if (smp === undefined) { const ex = exactSamples(this.src.context, t); smp = ex ? { kind: "exact", data: ex } : null; }
    const w = smp ? writeSamples(this.out.context, smp, o, o.get(N("Mask")) instanceof PDFArray) : null;
    if (w) { this.ours.add(w.mark); return w.stream; }
    let data = t instanceof PDFRawStream ? t.contents : (t as unknown as { getContents(): Uint8Array }).getContents();
    const f = t.dict.lookup(N("Filter")), filters = f instanceof PDFArray ? f.asArray() : f ? [f] : [];
    if (filters.length === 1 && filters[0] === N("DCTDecode")) data = jpegWithoutNotes(data);
    const out = PDFRawStream.of(o, data);
    this.foreign.add(out);
    return out;
  }
  /** A content stream's operators with what a hidden layer paints taken out (`hidden`), read with `res`. */
  private shown(b: Uint8Array, ops: Op[], res: PDFDict | undefined): Op[] {
    const h = this.hidden;
    if (!h) return ops;
    return applyEdits(b, ops, hiddenEdits(this.src.context, ops, resourcesOf(this.src.context, res), (p, oc) => (p === undefined ? h(undefined, oc) : h(p, res))));
  }
  /** A string as it is, or, holding the words, replaced whole by "[redacted]" (a field's name by one of its own, so
   *  two fields never come to share a name). */
  str(o: PDFString | PDFHexString, key = ""): PDFObject {
    if (!this.hit(o.decodeText())) return o;
    this.mentions++;
    if (key === "T") { const t = PDFHexString.fromText("[redacted]"); this.renamed.add(t); return t; }
    return PDFHexString.fromText("[redacted]");
  }
  /** A string written again, direct or indirect, inline: a date from its numbers (`pdfDate`), a /DA from its own
   *  operators and numbers (`daNormal`), a /DS (a style, CSS-like) without its comments; a date or style still holding
   *  the words, or a date that doesn't read as one, is dropped. Undefined: not a string; null: leave the key out. */
  opString(v: PDFObject | undefined, key = "DA"): PDFObject | null | undefined {
    const d = v instanceof PDFRef ? this.src.context.lookup(v) : v;
    if (!(d instanceof PDFString || d instanceof PDFHexString)) return undefined;
    const t = d.decodeText();
    if (DATES.has(key)) { const n = pdfDate(t); if (n !== null && this.hit(n)) { this.mentions++; return null; } return n === null ? null : PDFString.of(n); }
    if (key === "DA") { const n = daNormal(t); return /[\\()\r\n]/.test(n) ? PDFHexString.of(Array.from(n, (ch) => (ch.charCodeAt(0) & 255).toString(16).padStart(2, "0")).join("")) : PDFString.of(n); }
    if (key === "DS") { const n = t.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\s+/g, " ").trim(); if (this.hit(n)) { this.mentions++; return null; } return PDFHexString.fromText(n); }
    return d;
  }
  /** Whether a field's value or default (a string, or a list of them) holds the words: then it's cleared. */
  holdsWords(v: PDFObject | undefined): boolean {
    const d = v instanceof PDFRef ? this.src.context.lookup(v) : v;
    if (d instanceof PDFString || d instanceof PDFHexString) return this.hit(d.decodeText());
    if (d instanceof PDFArray) return d.asArray().some((x) => this.holdsWords(x));
    return false;
  }
  /** Where each source object went (fonts, for the glyph scrubbing). */
  copiesOf(o: PDFObject): PDFRef[] { const m = this.memo.get(o); return m instanceof PDFRef ? [m] : m instanceof Map ? [...m.values()] : []; }
  /** A copy of any value; `res` is the resource dictionary an old-style form or Type 3 font inside it would draw with;
   *  `role` says a dictionary is a name-keyed map (copied whole) or an appearance dictionary (whose states are maps). */
  value(o: PDFObject | undefined, res?: PDFDict, depth = 0, role?: "map" | "ap", key = ""): PDFObject | undefined {
    if (o === undefined || depth > 64) return undefined;
    if (o instanceof PDFRef) {
      const t = this.src.context.lookup(o);
      if (t === undefined) return undefined;
      if (t instanceof PDFDict && (t.get(N("Type")) === N("Page") || t.get(N("Type")) === N("Pages"))) return this.pageRefs.get(t) ?? PDFNull; // a page is never copied: it's the new one, or nothing
      if (!(t instanceof PDFDict || t instanceof PDFArray || t instanceof PDFStream)) return this.value(t, res, depth + 1, role, key); // (an indirect string keeps what it's the value of)
      return this.indirect(t, res, depth, role);
    }
    if (o instanceof PDFString || o instanceof PDFHexString) return this.str(o, key);
    if (o instanceof PDFStream) return this.out.context.register(this.stream(o, res, depth)); // (a stream is always indirect in a written file)
    if (o instanceof PDFDict) return this.dict(o, res, depth, role);
    if (o instanceof PDFArray) { const a = this.out.context.obj([]) as PDFArray; for (let i = 0; i < o.size(); i++) a.push(this.value(o.get(i), res, depth + 1) ?? PDFNull); return a; }
    return o; // names, numbers, booleans, null
  }
  private inherits(t: PDFObject) { return t instanceof PDFDict ? !t.has(N("Resources")) && (t.get(N("Subtype")) === N("Type3")) : t instanceof PDFStream && !t.dict.has(N("Resources")) && (t.dict.get(N("Subtype")) === N("Form") || t.dict.has(N("PatternType"))); }
  private indirect(t: PDFDict | PDFArray | PDFStream, res: PDFDict | undefined, depth: number, role?: "map" | "ap"): PDFRef {
    const ctxKey = this.inherits(t) ? res : undefined; // an old-style form draws with the resources it's drawn with: one copy for each
    const m = this.memo.get(t);
    if (m instanceof PDFRef) return m;
    if (m instanceof Map && m.has(ctxKey)) return m.get(ctxKey)!;
    const ref = this.out.context.nextRef();
    if (this.inherits(t)) { const mm = m instanceof Map ? m : new Map<PDFDict | undefined, PDFRef>(); mm.set(ctxKey, ref); this.memo.set(t, mm); } else this.memo.set(t, ref);
    const copy = t instanceof PDFStream ? this.stream(t, res, depth) : t instanceof PDFDict ? this.dict(t, res, depth, role) : (this.value(t, res, depth + 1) as PDFArray);
    this.out.context.assign(ref, copy);
    if (t instanceof PDFDict && t.get(N("Type")) === N("OCG") && !this.flat) this.ocgs.set(t, ref);
    return ref;
  }
  private entries(d: PDFDict, res: PDFDict | undefined, depth: number, skip: Set<string> = NEVER, role?: "map" | "ap"): PDFDict {
    const o = this.out.context.obj({}) as PDFDict;
    for (const [k, v] of d.entries()) {
      const key = k.decodeText();
      if (!role && (skip.has(key) || (this.flat && key === "OC"))) continue; // (a flattened copy has no layers: nothing is in one)
      if (NOT_WORDS.has(key)) { const op = this.opString(v, key); if (op === null) continue; if (op) { o.set(k, op); continue; } } // (an operator string, direct or not, normalised: never words)
      if (!role && (key === "V" || key === "DV") && this.holdsWords(v)) { this.mentions++; continue; } // a value holding the words is cleared
      const sub = role === "ap" ? "map" : role === "map" ? undefined : MAPS.has(key) ? "map" : key === "AP" ? "ap" : undefined; // (an appearance dictionary's N/R/D may be state maps)
      const c = this.value(v, res, depth + 1, sub, role ? "" : key);
      if (c !== undefined) o.set(k, c);
    }
    return o;
  }
  private dict(d: PDFDict, res: PDFDict | undefined, depth: number, role?: "map" | "ap"): PDFDict {
    const out = this.dictCopy(d, res, depth, role);
    this.origin.set(out, d);
    return out;
  }
  private dictCopy(d: PDFDict, res: PDFDict | undefined, depth: number, role?: "map" | "ap"): PDFDict {
    if (role) return this.entries(d, res, depth, NEVER, role);
    if (this.flat && d.get(N("Type")) === N("OCG")) return this.out.context.obj({ Type: "OCG", Name: PDFString.of("Layer") }) as PDFDict; // (a layer something still names, with no name of its own: none should be left)
    if (d.get(N("Subtype")) === N("Type3")) { // a Type 3 font: its glyphs are content streams, drawn with its resources (or the page's)
      const own = d.lookupMaybe(N("Resources"), PDFDict) ?? res, procs = d.lookupMaybe(N("CharProcs"), PDFDict), used = new Map<string, Set<string>>();
      if (procs) for (const [, v] of procs.entries()) { const s = v instanceof PDFRef ? this.src.context.lookup(v) : v; if (s instanceof PDFStream) for (const [k, names] of resourceNames(opsOf(s))) for (const nm of names) (used.get(k) ?? used.set(k, new Set()).get(k)!).add(nm); }
      const o = this.entries(d, own, depth, new Set([...NEVER, "Resources"]));
      const r = this.resources(own, used, depth);
      if (r) o.set(N("Resources"), r);
      return o;
    }
    return this.entries(d, res, depth);
  }
  private stream(s: PDFStream, res: PDFDict | undefined, depth: number): PDFRawStream {
    const d = s.dict, pt = d.lookup(N("PatternType")), form = d.get(N("Subtype")) === N("Form") || (pt instanceof PDFNumber && pt.asNumber() === 1);
    const dict = this.entries(d, res, depth, form ? new Set([...NEVER, "Resources", "Length"]) : new Set([...NEVER, "Length"]));
    if (d.get(N("Subtype")) === N("Image")) return this.picture(s, dict); // (a picture is written again from its samples, in either copy)
    let data = s instanceof PDFRawStream ? s.contents : (s as unknown as { getContents(): Uint8Array }).getContents();
    const f = d.lookup(N("Filter")), filters = f instanceof PDFArray ? f.asArray() : f ? [f] : [];
    if (filters.length === 1 && filters[0] === N("DCTDecode")) data = jpegWithoutNotes(data);
    if (form) { // a form or a tiling pattern: only the resources its content uses
      const own = d.lookupMaybe(N("Resources"), PDFDict) ?? res, r = this.resources(own, resourceNames(opsOf(s)), depth);
      if (r) dict.set(N("Resources"), r);
    }
    return PDFRawStream.of(dict, data);
  }
  // ── the flattened copy: only what each object is drawn with, every resource renamed ──
  private fmemo = new Map<PDFObject, Map<string, PDFRef>>();
  private resIds = new Map<PDFDict, number>();
  private resId(res: PDFDict | undefined): number { if (!res) return 0; let k = this.resIds.get(res); if (k === undefined) { k = this.resIds.size + 1; this.resIds.set(res, k); } return k; }
  /** A resources dictionary of its own for a flattened copy: only the kinds RES_HINT lists and the names `used` lists,
   *  each object copied by its kind's allow-list (allow.ts), each given a neutral name (R1, R2…: the source's own
   *  names, which can be words, never reach the copy); `rename` says what a name became (null: not there). */
  flatResources(res: PDFDict | undefined, used: Map<string, Set<string>>, depth = 0): { dict: PDFDict | undefined; rename: (kind: string, name: string) => string | null } {
    const names = new Map<string, Map<string, string>>(), o = this.out.context.obj({}) as PDFDict;
    let n = 0;
    if (res) for (const kind of Object.keys(RES_HINT)) {
      const want = used.get(kind), sub = res.lookupMaybe(N(kind), PDFDict);
      if (!want || !sub) continue;
      const d = this.out.context.obj({}) as PDFDict, map = new Map<string, string>();
      for (const nm of want) { const v = sub.get(N(nm)); if (v === undefined) continue; const c = this.typed(v, RES_HINT[kind], res, depth + 1); if (c === undefined) continue; const to = kind === "ColorSpace" && DEFAULT_SPACES.has(nm) ? nm : `R${++n}`; d.set(N(to), c); map.set(nm, to); } // (a default colour space keeps its name: that's how a reader finds it)
      if (d.keys().length) { o.set(N(kind), d); names.set(kind, map); }
    }
    return { dict: o.keys().length ? o : undefined, rename: (k, nm) => names.get(k)?.get(nm) ?? null };
  }
  /** Content written again from its tokens with its own resources (a page's, a form's, a pattern's): the body and the
   *  resources dictionary. */
  flatContent(b: Uint8Array | null, res: PDFDict | undefined, depth = 0): { body: Uint8Array; res: PDFDict | undefined; foreign: boolean } {
    const ops = b ? this.shown(b, parseContent(b), res) : [], r = this.flatResources(res, resourceNames(ops), depth);
    // an inline picture written again from its samples (images.ts); one that can't be stays as it was, and the content
    // holding it is foreign (its page goes as a picture)
    let lost = false;
    const space = (v: Val | undefined) => inlineSpace(this.src.context, v, res); // (a named space is the resources')
    const inline = (op: Op) => { const ex = inlineSamples(this.src.context, op, space), smp: Samples | null = ex ? { kind: "exact", data: ex } : ex === false ? null : this.images.inline.get(inlineKey(op)) ?? null, again = inlineAgain(op, smp); if (!again) { lost = true; return "keep" as const; } return again; };
    const body = canonContent(ops, r.rename, inline);
    if (!lost) this.ours.add(fingerprint(body));
    return { body, res: r.dict, foreign: lost };
  }
  /** A copy of a value as what `hint` says it is (allow.ts): only the keys its kind keeps, each value in turn as what
   *  its key says. Undefined: nothing of it is kept. */
  typed(o: PDFObject | undefined, hint: Hint, res: PDFDict | undefined, depth: number): PDFObject | undefined {
    if (o === undefined || depth > 64) return undefined;
    if (o instanceof PDFRef) {
      const t = this.src.context.lookup(o);
      if (t === undefined) return undefined;
      if (!(t instanceof PDFDict || t instanceof PDFArray || t instanceof PDFStream)) return this.typed(t, hint, res, depth + 1);
      if ((t instanceof PDFDict || t instanceof PDFStream) && hint !== "plain" && !MAP_ITEM[hint] && hint !== "colorspace" && hint !== "functions" && hint !== "transfer" && hint !== "fonts" && hint !== "decodeparms" && !kindOf(hint, t)) return undefined;
      if (t instanceof PDFDict && hint === "plain") return undefined;
      const key = `${hint}${this.inherits(t) ? `@${this.resId(res)}` : ""}`, m = this.fmemo.get(t) ?? this.fmemo.set(t, new Map()).get(t)!, had = m.get(key);
      if (had) return had;
      const ref = this.out.context.nextRef();
      m.set(key, ref);
      this.out.context.assign(ref, this.typedValue(t, hint, res, depth) ?? PDFNull);
      return ref;
    }
    return this.typedValue(o, hint, res, depth);
  }
  private typedValue(t: PDFObject, hint: Hint, res: PDFDict | undefined, depth: number): PDFObject | undefined {
    const ctx = this.out.context;
    if (t instanceof PDFArray && hint === "colorspace" && this.flat) { const cs = this.colourSpace(t, res, depth); if (cs) return cs; }
    if (t instanceof PDFArray) {
      const items = itemsOf(hint, t, (x) => (x instanceof PDFRef ? this.src.context.lookup(x) : x)), a = ctx.obj([]) as PDFArray;
      for (let i = 0; i < t.size(); i++) { const h = items[i] ?? "plain"; const c = this.typed(t.get(i), h, res, depth + 1); a.push(c ?? PDFNull); }
      return a;
    }
    if (!(t instanceof PDFDict || t instanceof PDFStream)) return t; // (numbers, names, strings, booleans, null)
    if (hint === "plain") return undefined; // (a dictionary where only plain values are drawn with)
    const d = t instanceof PDFStream ? t.dict : t;
    const item = MAP_ITEM[hint];
    if (item) { // a map of names the file chose (glyph procedures, descriptors by glyph class, colorants)
      const o = ctx.obj({}) as PDFDict;
      for (const [k, v] of d.entries()) { const c = item === "content" ? this.contentStream(v, res, depth + 1) : this.typed(v, item, res, depth + 1); if (c !== undefined) o.set(k, c); }
      return o;
    }
    const kind = kindOf(hint, t), allow = kind ? ALLOW[kind] : undefined;
    if (!kind || !allow) return undefined;
    const o = ctx.obj({}) as PDFDict;
    if (kind === "font3") { // its glyph procedures are content, drawn with its own resources (or the page's)
      const own = d.lookupMaybe(N("Resources"), PDFDict) ?? res, procs = d.lookupMaybe(N("CharProcs"), PDFDict), used = new Map<string, Set<string>>(), parsed = new Map<string, Op[]>();
      if (procs) for (const [k, v] of procs.entries()) { const st = v instanceof PDFRef ? this.src.context.lookup(v) : v; if (!(st instanceof PDFStream)) continue; const b = streamBytes(st), ops = b ? this.shown(b, parseContent(b), own) : []; parsed.set(k.decodeText(), ops); for (const [kk, names] of resourceNames(ops)) for (const nm of names) (used.get(kk) ?? used.set(kk, new Set()).get(kk)!).add(nm); }
      const r = this.flatResources(own, used, depth + 1), cp = ctx.obj({}) as PDFDict;
      for (const [name, ops] of parsed) cp.set(N(name), ctx.register(this.flate(canonContent(ops, r.rename), ctx.obj({}) as PDFDict)));
      for (const key of allow) { if (key === "CharProcs" || key === "Resources") continue; const c = this.typed(d.get(N(key)), childOf(kind, key), res, depth + 1); if (c !== undefined) o.set(N(key), c); }
      o.set(N("CharProcs"), cp);
      if (r.dict) o.set(N("Resources"), r.dict);
      this.origin.set(o, d);
      return o;
    }
    const content = kind === "form" || kind === "pattern1";
    for (const key of allow) {
      if (key === "Length" || (t instanceof PDFStream && (key === "Filter" || key === "DecodeParms") && content) || (content && key === "Resources")) continue;
      const v = d.get(N(key));
      if (v === undefined) continue;
      const c = key === "FontFamily" ? this.typedString(v) : this.typed(v, childOf(kind, key), res, depth + 1);
      if (c !== undefined) o.set(N(key), c);
    }
    this.origin.set(o, d);
    if (!(t instanceof PDFStream)) return o;
    if (content) { // a form or a tiling pattern: its content written again from its tokens, with resources of its own
      const fc = this.flatContent(streamBytes(t), d.lookupMaybe(N("Resources"), PDFDict) ?? res, depth + 1);
      if (fc.res) o.set(N("Resources"), fc.res);
      const st = this.flate(fc.body, o);
      if (fc.foreign) this.foreign.add(st);
      return st;
    }
    if (kind === "image") return this.picture(t, o); // (written again from its samples: images.ts)
    if (kind === "function" && (d.lookup(N("FunctionType")) as PDFNumber | undefined)?.asNumber?.() === 0) { // a sampled function: exactly its samples
      const num = (k: string) => (d.lookup(N(k)) instanceof PDFArray ? (d.lookup(N(k)) as PDFArray).asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : NaN)) : []);
      const size = num("Size"), outs = num("Range").length / 2, bps = (d.lookup(N("BitsPerSample")) as PDFNumber | undefined)?.asNumber?.() ?? 0, b = streamBytes(t);
      const need = Math.ceil((size.reduce((a, x) => a * x, 1) * outs * bps) / 8);
      if (b && size.length && size.every((x) => Number.isInteger(x) && x > 0) && Number.isInteger(outs) && outs > 0 && [1, 2, 4, 8, 12, 16, 24, 32].includes(bps) && need <= 64 * 1024 * 1024) {
        const exact = new Uint8Array(need); exact.set(b.subarray(0, need));
        o.delete(N("Filter")); o.delete(N("DecodeParms"));
        return this.flate(exact, o);
      }
    }
    if (kind === "function" && (d.lookup(N("FunctionType")) as PDFNumber | undefined)?.asNumber?.() === 4) { // a calculator: its program written from its tokens (no comments)
      const b = streamBytes(t), prog = b ? canonCalculator(b) : null;
      o.delete(N("Filter")); o.delete(N("DecodeParms"));
      return this.flate(prog ?? latin1("{ }"), o);
    }
    // anything else: decoded and written again (a CIDToGIDMap, a font program fontnames.ts writes again after), or,
    // a mesh shading's or one that can't be decoded, copied as it was and listed foreign (its pages go as pictures)
    const st = d.lookup(N("ShadingType")), mesh = st instanceof PDFNumber && st.asNumber() >= 4;
    const b = mesh || kind === "fontfile" || kind === "cmap" ? null : streamBytes(t);
    if (b) { o.delete(N("Filter")); o.delete(N("DecodeParms")); return this.flate(b, o); }
    const data = t instanceof PDFRawStream ? t.contents : (t as unknown as { getContents(): Uint8Array }).getContents();
    const out = PDFRawStream.of(o, data);
    if (kind !== "fontfile" && kind !== "cmap") this.foreign.add(out); // (fonts and CMaps: fontnames.ts writes them again, or they can't stay)
    return out;
  }
  /** A colour space array a flattened copy writes again (round 14): an ICC profile written from its numbers
   *  (profiles.ts), or, one it can't, the device space with as many components; an indexed space's lookup table exactly
   *  as long as its colours need. Undefined: copied by its kind as usual. */
  private colourSpace(t: PDFArray, res: PDFDict | undefined, depth: number): PDFObject | undefined {
    const ctx = this.out.context, sctx = this.src.context, at = (i: number) => { const v = t.get(i); return v instanceof PDFRef ? sctx.lookup(v) : v; };
    const fam = at(0), f = fam instanceof PDFName ? fam.decodeText() : "";
    if (f === "ICCBased") {
      const s = at(1), b = s instanceof PDFStream ? streamBytes(s) : null, n = s instanceof PDFStream ? (s.dict.lookup(N("N")) as PDFNumber | undefined)?.asNumber?.() : undefined, p = b ? rebuildProfile(b) : null;
      if (p && n) return ctx.obj([N("ICCBased"), ctx.register(this.flate(p, ctx.obj({ N: n }) as PDFDict))]);
      return N(n === 1 ? "DeviceGray" : n === 4 ? "DeviceCMYK" : "DeviceRGB");
    }
    if (f === "Indexed" || f === "I") {
      const base = this.typed(t.get(1), "colorspace", res, depth + 1), hival = at(2), comps = componentsOf(sctx, t.get(1)), lk = at(3);
      const bytes = lk instanceof PDFString || lk instanceof PDFHexString ? lk.asBytes() : lk instanceof PDFStream ? streamBytes(lk) : null;
      if (!base || !(hival instanceof PDFNumber) || !comps || !bytes) return undefined;
      const need = (Math.max(0, Math.min(255, Math.floor(hival.asNumber()))) + 1) * comps, table = new Uint8Array(need);
      table.set(bytes.subarray(0, need));
      return ctx.obj([N("Indexed"), base, PDFNumber.of(hival.asNumber()), PDFHexString.of(Array.from(table, (x) => x.toString(16).padStart(2, "0")).join(""))]);
    }
    return undefined;
  }
  /** A glyph procedure: content written again from its tokens (its font's resources named as `flatResources` named
   *  them; the font's own copy does this, so one reached any other way is written with none). */
  private contentStream(v: PDFObject | undefined, res: PDFDict | undefined, depth: number): PDFObject | undefined {
    const st = v instanceof PDFRef ? this.src.context.lookup(v) : v;
    if (!(st instanceof PDFStream)) return undefined;
    const fc = this.flatContent(streamBytes(st), res, depth), out = this.flate(fc.body, this.out.context.obj({}) as PDFDict);
    if (fc.foreign) this.foreign.add(out);
    return this.out.context.register(out);
  }
  private typedString(v: PDFObject): PDFObject | undefined { const x = v instanceof PDFRef ? this.src.context.lookup(v) : v; return x instanceof PDFString || x instanceof PDFHexString ? this.str(x) : x; }
  /** Bytes as a Flate stream with this dictionary. */
  private flate(body: Uint8Array, dict: PDFDict): PDFRawStream {
    const z = this.out.context.flateStream(body);
    for (const [k, v] of z.dict.entries()) if (k.decodeText() !== "Length") dict.set(k, v);
    return PDFRawStream.of(dict, z.contents);
  }
  /** A resource dictionary of its own, with only the names `used` lists (each object copied once, filtered in turn). */
  resources(res: PDFDict | undefined, used: Map<string, Set<string>>, depth = 0): PDFDict | undefined {
    if (!res || !used.size) return undefined;
    const o = this.out.context.obj({}) as PDFDict;
    for (const kind of RES_KINDS) {
      const names = used.get(kind), sub = res.lookupMaybe(N(kind), PDFDict);
      if (!names || !sub) continue;
      const d = this.out.context.obj({}) as PDFDict;
      for (const nm of names) { const v = sub.get(N(nm)); if (v === undefined) continue; const c = this.value(v, res, depth + 1); if (c !== undefined) d.set(N(nm), c); }
      if (d.keys().length) o.set(N(kind), d);
    }
    return o.keys().length ? o : undefined;
  }
  /** An action kept only when it's a jump to a page here, a web link or a named navigation (§12.6.4). */
  action(a: PDFObject | undefined): PDFObject | undefined {
    const d = a instanceof PDFRef ? this.src.context.lookup(a) : a;
    if (!(d instanceof PDFDict)) return undefined;
    const s = d.get(N("S"));
    if (s === N("GoTo")) { const dest = this.dest(d.get(N("D"))); return dest ? this.out.context.obj({ S: "GoTo", D: dest }) : undefined; }
    if (s === N("URI")) { // a web address holding the words: the link loses its action (the words on the page stay)
      const u = d.lookup(N("URI"));
      if (!(u instanceof PDFString || u instanceof PDFHexString)) return undefined;
      if (this.hit(u.decodeText(), true)) { this.mentions++; return undefined; }
      return this.out.context.obj({ S: "URI", URI: u });
    }
    if (s === N("Named")) { const nm = d.get(N("N")); return nm instanceof PDFName ? this.out.context.obj({ S: "Named", N: nm }) : undefined; }
    return undefined;
  }
  /** A destination as an explicit one onto the new page, its fit type and numbers as they were (a name is looked up
   *  first, §12.3.2.3). */
  dest(o: PDFObject | undefined): PDFArray | undefined {
    const a = explicitDest(this.src, o);
    if (!a) return undefined;
    const t = a.get(0), page = t instanceof PDFRef ? this.src.context.lookup(t) : t, to = page instanceof PDFDict ? this.pageRefs.get(page) : t instanceof PDFNumber ? this.pageRefs.get(this.src.getPages()[t.asNumber()]?.node) : undefined;
    if (!to) return undefined;
    const out = this.out.context.obj([to]) as PDFArray;
    for (let i = 1; i < a.size(); i++) { const v = a.lookup(i); out.push(v instanceof PDFName || v instanceof PDFNumber ? v : PDFNull); }
    return out;
  }
}

/** Build the redacted copy from the redacted source. */
export async function rebuild(src: PDFDocument, o: RebuildOptions): Promise<Rebuilt> {
  const out = await PDFDocument.create({ updateMetadata: false }), sctx = src.context, octx = out.context, srcPages = src.getPages(), left = new Set<string>();
  // the pages first, so everything that points at one points at its new self
  const pageRefs = new Map<PDFDict, PDFRef>(), newPages = srcPages.map((sp) => { const p = out.addPage([1, 1]); pageRefs.set(sp.node, p.ref); return p; });
  const cp = new Copier(src, out, pageRefs, o.hit, !!o.flatten, o.flatten ? o.hidden : undefined, o.images);
  // annotations kept, page by page; each gets its new reference before any is written (they point at each other)
  const kept = new Map<PDFDict, PDFRef>();
  const isWidget = (d: PDFDict) => d.lookup(N("Subtype")) === N("Widget");
  const fieldOf = (w: PDFDict): PDFDict => (w.has(N("FT")) || w.has(N("T")) ? w : (w.lookup(N("Parent")) as PDFDict | undefined) ?? w);
  const inherited = (d: PDFDict, key: string): PDFObject | undefined => { let x: PDFDict | undefined = d; for (let k = 0; x && k < 40; k++) { const v = x.get(N(key)); if (v !== undefined) return v; x = x.lookupMaybe(N("Parent"), PDFDict); } return undefined; };
  for (const sp of srcPages) {
    const a = sp.node.Annots();
    for (let i = 0; a && i < a.size(); i++) {
      const d = a.lookup(i);
      if (!(d instanceof PDFDict) || o.gone.has(d) || kept.has(d)) continue;
      const sub = d.get(N("Subtype")), name = sub instanceof PDFName ? sub.decodeText() : "";
      if (DROP_SUBTYPES.has(name)) { left.add(name === "FileAttachment" ? "attachments" : "media and 3D annotations"); continue; }
      if (isWidget(d) && inherited(fieldOf(d), "FT") === N("Sig")) continue; // a signature can't survive a change
      kept.set(d, octx.nextRef());
    }
  }
  // form fields: the tree, with only what has a widget left (a field with no widget left goes)
  const srcForm = src.catalog.lookupMaybe(N("AcroForm"), PDFDict), fields: PDFRef[] = [], fieldRefs = new Map<PDFDict, PDFRef>(), redraw = new Set<PDFDict>();
  let needAppearances = srcForm?.lookup(N("NeedAppearances")) instanceof PDFBool && (srcForm!.lookup(N("NeedAppearances")) as PDFBool).asBoolean();
  const fieldNode = (ref: PDFObject, parent: PDFRef | null, depth: number, seen: Set<PDFDict>): PDFRef | null => {
    const d = ref instanceof PDFRef ? sctx.lookup(ref) : ref;
    if (!(d instanceof PDFDict) || seen.has(d) || depth > 40) return null;
    seen.add(d);
    if (isWidget(d)) { if (!kept.has(d)) return null; if (d.has(N("T")) || d.has(N("FT"))) fieldRefs.set(d, kept.get(d)!); if (parent) widgetParent.set(d, parent); return kept.get(d)!; }
    const my = octx.nextRef(), kids = d.lookupMaybe(N("Kids"), PDFArray), keptKids: PDFRef[] = [], keptAt: number[] = [];
    for (let i = 0; kids && i < kids.size(); i++) { const k = fieldNode(kids.get(i), my, depth + 1, seen); if (k) { keptKids.push(k); keptAt.push(i); } }
    if (!keptKids.length) return null;
    const f = octx.obj({}) as PDFDict;
    let changed = false;
    for (const [k, v] of d.entries()) {
      const key = k.decodeText();
      if (!FIELD_KEYS.has(key)) continue;
      if (NOT_WORDS.has(key)) { const op = cp.opString(v, key); if (op === null) continue; if (op) { f.set(k, op); continue; } } // (its /DA, direct or not, normalised: operators, never words)
      if ((key === "V" || key === "DV") && cp.holdsWords(v)) { cp.mentions++; changed ||= key === "V"; continue; } // a value holding the words is cleared
      const m0 = cp.mentions, c = cp.value(v, srcForm?.lookupMaybe(N("DR"), PDFDict), 0, undefined, key);
      if (c !== undefined) f.set(k, c);
      if (cp.mentions !== m0 && key !== "T" && key !== "TU" && key !== "TM") changed = true;
    }
    if (changed) for (let i = 0; kids && i < kids.size(); i++) { const w = kids.lookup(i); if (w instanceof PDFDict) redraw.add(w); } // what it shows changed: drawn again by the reader
    if (inherited(d, "FT") === N("Sig")) return null;
    // (rounds 22 and 23) the one rule every path that drops widgets uses (prune.ts): a button field's export values run
    // one to one with its widgets (§12.7.4.2.4), so the ones kept keep theirs, and one whose widget that was on goes is
    // left off
    if (kids && keptKids.length < kids.size()) {
      const mask = kids.asArray().map((_, i) => keptAt.includes(i)), cut = cutRule(sctx, kids.asArray(), mask, { ft: inherited(d, "FT"), ff: inherited(d, "Ff"), opt: inherited(d, "Opt"), v: inherited(d, "V") }), opt = f.lookupMaybe(N("Opt"), PDFArray);
      if (cut.cutOpt && opt && opt.size() === kids.size()) f.set(N("Opt"), octx.obj(opt.asArray().filter((_, i) => mask[i])));
      if (cut.off) f.set(N("V"), N("Off"));
    }
    f.set(N("Kids"), octx.obj(keptKids));
    if (parent) f.set(N("Parent"), parent);
    octx.assign(my, f); fieldRefs.set(d, my);
    return my;
  };
  const widgetParent = new Map<PDFDict, PDFRef>();
  const top = srcForm?.lookupMaybe(N("Fields"), PDFArray), seenFields = new Set<PDFDict>();
  for (let i = 0; top && i < top.size(); i++) { const r = fieldNode(top.get(i), null, 0, seenFields); if (r) fields.push(r); }
  // the annotations themselves
  const DR = srcForm?.lookupMaybe(N("DR"), PDFDict);
  for (const [d, ref] of kept) {
    const a = octx.obj({}) as PDFDict, merged = isWidget(d) && (d.has(N("T")) || d.has(N("FT")));
    let changed = false;
    for (const [k, v] of d.entries()) {
      const key = k.decodeText();
      if (!(ANNOT_KEYS.has(key) || (merged && FIELD_KEYS.has(key)))) continue;
      if (NOT_WORDS.has(key)) { const op = cp.opString(v, key); if (op === null) continue; if (op) { a.set(k, op); continue; } } // (an operator string, direct or not, normalised: never words)
      if (merged && (key === "V" || key === "DV") && cp.holdsWords(v)) { cp.mentions++; changed ||= key === "V"; continue; } // a value holding the words is cleared
      const m0 = cp.mentions, c = cp.value(v, isWidget(d) ? DR : undefined, 0, key === "AP" ? "ap" : undefined, key); // (its appearance states are names the file chose)
      if (cp.mentions !== m0 && key !== "AP" && key !== "T" && key !== "TU" && key !== "TM" && key !== "NM") changed = true; // what it shows changed
      if (c === undefined) continue;
      a.set(k, c);
    }
    if (changed || redraw.has(d)) { a.delete(N("AP")); a.delete(N("RC")); if (isWidget(d)) needAppearances = true; } // its words changed: the old drawing of them goes
    const pop = d.lookup(N("Popup")), irt = d.lookup(N("IRT")), par = d.lookup(N("Parent"));
    if (pop instanceof PDFDict && kept.has(pop)) a.set(N("Popup"), kept.get(pop)!);
    if (irt instanceof PDFDict && kept.has(irt)) a.set(N("IRT"), kept.get(irt)!);
    if (d.get(N("Subtype")) === N("Popup") && par instanceof PDFDict && kept.has(par)) a.set(N("Parent"), kept.get(par)!);
    if (isWidget(d) && widgetParent.has(d)) a.set(N("Parent"), widgetParent.get(d)!);
    const act = cp.action(d.get(N("A"))), dest = d.has(N("Dest")) ? cp.dest(d.get(N("Dest"))) : undefined;
    if (act) a.set(N("A"), act);
    if (dest) a.set(N("Dest"), dest);
    if (d.get(N("Subtype")) === N("Link") && !actsAtAll(octx, a)) continue; // a link to nowhere (a script, another file) is left out (round 32: by the one rule)
    octx.assign(ref, a);
  }
  // the pages
  srcPages.forEach((sp, i) => {
    const p = newPages[i], node = p.node, po = o.pages[i];
    for (const k of PAGE_BOXES) { const v = k === "MediaBox" || k === "CropBox" ? sp.node.getInheritableAttribute(N(k)) ?? sp.node.get(N(k)) : sp.node.get(N(k)); const c = v === undefined ? undefined : cp.value(v); if (c instanceof PDFArray && c.size() === 4) node.set(N(k), c); else if (k === "MediaBox") node.set(N(k), octx.obj([0, 0, 612, 792])); else node.delete(N(k)); }
    if (po.media) { const m = po.media; node.set(N("MediaBox"), octx.obj([m[0], m[1], m[0] + m[2], m[1] + m[3]])); for (const k of ["CropBox", "BleedBox", "TrimBox", "ArtBox"]) node.delete(N(k)); }
    const rot0 = sp.node.getInheritableAttribute(N("Rotate")), rot = rot0 instanceof PDFRef ? sctx.lookup(rot0) : rot0;
    if (rot instanceof PDFNumber && rot.asNumber() % 360) node.set(N("Rotate"), PDFNumber.of(rot.asNumber()));
    for (const k of ["UserUnit", "Tabs", "Group"]) { const v = sp.node.get(N(k)), c = o.flatten ? (k === "Group" ? cp.typed(v, "group", undefined, 0) : k === "UserUnit" ? cp.typed(v, "plain", undefined, 0) : undefined) : cp.value(v); if (c) node.set(N(k), c); }
    const res = po.res ?? (sp.node.lookupMaybe(N("Resources"), PDFDict) ?? (() => { const r = sp.node.getInheritableAttribute(N("Resources")); return r instanceof PDFRef ? sctx.lookup(r) : r; })()) as PDFDict | undefined;
    // a flattened copy: the content written again from its tokens (no marked content, no comments), its resources
    // renamed R1, R2… and copied by their kinds' allow-lists (allow.ts)
    const flat = o.flatten ? cp.flatContent(po.body, res) : null, body = flat ? flat.body : po.body;
    const r = flat ? flat.res : cp.resources(res, resourceNames(parseContent(body)));
    if (r) node.set(N("Resources"), r); else node.set(N("Resources"), octx.obj({}));
    const first = octx.flateStream(body);
    if (flat?.foreign) cp.foreign.add(first);
    const list = [octx.register(first)];
    if (po.boxes.length) { const bx = latin1(`q ${o.fill.join(" ")} rg\n${po.boxes.map((b) => `${b[0]} ${b[1]} ${b[2]} ${b[3]} re`).join("\n")}\nf Q\n`); list.push(octx.register(octx.flateStream(o.flatten ? canonContent(parseContent(bx), () => null) : bx, { [o.boxesKey]: true } as never))); }
    node.set(N("Contents"), octx.obj(list));
    const annots = (sp.node.Annots()?.asArray() ?? []).map((x) => (x instanceof PDFRef ? sctx.lookup(x) : x)).filter((d): d is PDFDict => d instanceof PDFDict && kept.has(d) && octx.lookup(kept.get(d)!) !== undefined).map((d) => kept.get(d)!);
    if (annots.length) node.set(N("Annots"), octx.obj(annots));
    for (const ref of annots) { const a = octx.lookup(ref); if (a instanceof PDFDict) a.set(N("P"), p.ref); }
  });
  // the form (a flattened copy has none: its fields are drawn into the pages)
  if (fields.length && !o.flatten) {
    const f = octx.obj({ Fields: fields }) as PDFDict, da = srcForm!.lookup(N("DA")), q = srcForm!.lookup(N("Q"));
    const daOp = cp.opString(srcForm!.get(N("DA")), "DA"); if (daOp) f.set(N("DA"), daOp); // (operators, direct or not, normalised, never words)
    if (q instanceof PDFNumber) f.set(N("Q"), q);
    // the fonts the fields' text is set in (their /DA), from the form's resources
    // (every kept DA, direct or indirect: the form's, each field's and each kept widget's own)
    const fonts = new Set<string>(["Helv", "ZaDb"]), das = [da, ...[...fieldRefs.keys()].map((d) => inherited(d, "DA")), ...[...kept.keys()].filter(isWidget).map((w) => w.lookup(N("DA")))];
    for (const x0 of das) { const x = x0 instanceof PDFRef ? sctx.lookup(x0) : x0; const f = x instanceof PDFString || x instanceof PDFHexString ? daFont(x.decodeText()) : null; if (f) fonts.add(f.name); } // (read as a content stream: comments, signs, line breaks)
    const dr = cp.resources(DR, new Map([["Font", fonts]]));
    if (dr) f.set(N("DR"), dr);
    if (needAppearances) f.set(N("NeedAppearances"), PDFBool.True);
    out.catalog.set(N("AcroForm"), octx.register(f));
    buttonStates(out, o.hit, cp);
    uniqueNames(out, cp.renamed);
  }
  // bookmarks (page jumps and web links) and page labels, the words searched for taken out of both (a flattened copy
  // keeps neither)
  if (!o.flatten) try {
    const conv = (items: OutlineItem[]): OutlineItem[] => items.map((it) => { const t = o.hit(it.title) ? "[redacted]" : it.title; if (t !== it.title) cp.mentions++; const action = it.page === null && it.action ? cp.action(it.action) : undefined; return { ...it, title: t, action, dest: it.page !== null ? cp.dest(it.dest) : undefined, kids: conv(it.kids) }; });
    const items = conv(readOutline(src)).filter((it) => it.page !== null || it.action || it.kids.length);
    if (items.length) writeOutline(out, items);
  } catch { left.add("bookmarks that couldn't be read"); }
  if (!o.flatten) try { const labels = readLabels(src); if (labels.length) writeLabels(out, labels.map((l) => { if (!l.prefix || !o.hit(l.prefix)) return l; cp.mentions++; return { ...l, prefix: "" }; })); } catch { /* none */ }
  const mode = src.catalog.lookup(N("PageMode")), layout = src.catalog.lookup(N("PageLayout"));
  if (mode instanceof PDFName && (o.flatten ? ["UseNone", "FullScreen"] : ["UseNone", "UseOutlines", "UseOC", "FullScreen"]).includes(mode.decodeText())) out.catalog.set(N("PageMode"), mode);
  if (layout instanceof PDFName) out.catalog.set(N("PageLayout"), layout);
  // the optional-content groups the kept content uses, on or off as the file had them
  if (cp.ocgs.size && !o.flatten) {
    const refs = [...cp.ocgs.values()], off = [...cp.ocgs].filter(([g]) => o.offGroups.has(g)).map(([, r]) => r);
    out.catalog.set(N("OCProperties"), octx.obj({ OCGs: refs, D: octx.obj({ Order: refs, ON: refs.filter((r) => !off.includes(r)), OFF: off }) }));
  }
  // the document's properties: only the title, and only when asked
  const info = sctx.lookup(sctx.trailerInfo.Info), title = info instanceof PDFDict ? info.lookup(N("Title")) : undefined;
  if (o.keepTitle && (title instanceof PDFString || title instanceof PDFHexString)) { const t = o.hit(title.decodeText()) ? "[redacted]" : title.decodeText(); if (t !== title.decodeText()) cp.mentions++; out.setTitle(t); }
  out.setProducer(PRODUCER); out.setCreationDate(new Date()); out.setModificationDate(new Date());
  // what the source had that the copy leaves out, for the report
  const cat = src.catalog, names = cat.lookupMaybe(N("Names"), PDFDict);
  if (names?.has(N("EmbeddedFiles")) || cat.has(N("AF")) || srcPages.some((p) => p.node.has(N("AF")))) left.add("attachments");
  if (srcPages.some((p) => p.node.has(N("Thumb")))) left.add("page thumbnails");
  if (cat.has(N("StructTreeRoot"))) left.add("accessibility tags");
  if (names?.has(N("JavaScript")) || cat.has(N("OpenAction")) || cat.has(N("AA")) || srcForm?.has(N("CO"))) left.add("scripts");
  return { doc: out, left: [...left], mentions: cp.mentions, copiesOf: (x) => cp.copiesOf(x), originOf: (x) => cp.origin.get(x), ours: cp.ours, foreign: cp.foreign };
}

/** A check box's or radio button's state names hold the words (/V /Ada, /AS /Ada, an appearance state /Ada…): each such
 *  state is renamed /On1, /On2… for the whole field at once, in its /V and /DV, every widget's /AS and the keys of its
 *  /AP /N, /D and /R (copied first, never changed where something else shares them), so the box shows checked or
 *  unchecked exactly as before. */
function buttonStates(doc: PDFDocument, hit: (s: string) => boolean, cp: { mentions: number }) {
  const ctx = doc.context, deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const ftOf = (d: PDFDict) => { let x: PDFDict | undefined = d; for (let k = 0; x && k < 40; k++) { const v = x.lookup(N("FT")); if (v) return v; x = x.lookupMaybe(N("Parent"), PDFDict); } return undefined; };
  const visit = (r: PDFObject, depth: number): void => {
    const d = deref(r);
    if (!(d instanceof PDFDict) || depth > 40) return;
    const kids = (d.lookupMaybe(N("Kids"), PDFArray)?.asArray() ?? []).map(deref).filter((k): k is PDFDict => k instanceof PDFDict);
    const widgets = d.lookup(N("Subtype")) === N("Widget") ? [d] : kids.filter((k) => k.lookup(N("Subtype")) === N("Widget"));
    for (const k of kids) if (k.lookup(N("Subtype")) !== N("Widget")) visit(k, depth + 1);
    if (!widgets.length || ftOf(d) !== N("Btn")) return;
    const names = new Set<string>(), nameOf = (o: PDFObject | undefined) => { const x = deref(o); return x instanceof PDFName ? x.decodeText() : undefined; };
    for (const key of ["V", "DV"]) { const n = nameOf(d.get(N(key))); if (n) names.add(n); }
    for (const w of widgets) {
      const as = nameOf(w.get(N("AS"))); if (as) names.add(as);
      const ap = deref(w.get(N("AP")));
      if (ap instanceof PDFDict) for (const key of ["N", "D", "R"]) { const m = deref(ap.get(N(key))); if (m instanceof PDFDict) for (const k of m.keys()) names.add(k.decodeText()); }
    }
    const to = new Map<string, string>();
    let n = 1;
    for (const s of names) { if (s === "Off" || !hit(s)) continue; while (names.has(`On${n}`) || [...to.values()].includes(`On${n}`)) n++; to.set(s, `On${n++}`); }
    if (!to.size) return;
    cp.mentions += to.size;
    const rename = (o: PDFObject | undefined) => { const x = nameOf(o); return x !== undefined && to.has(x) ? N(to.get(x)!) : undefined; };
    for (const key of ["V", "DV"]) { const r2 = rename(d.get(N(key))); if (r2) d.set(N(key), r2); }
    for (const w of widgets) {
      const as = rename(w.get(N("AS"))); if (as) w.set(N("AS"), as);
      const ap = deref(w.get(N("AP")));
      if (!(ap instanceof PDFDict)) continue;
      const nap = ctx.obj({}) as PDFDict;
      for (const [k, v] of ap.entries()) {
        const m = deref(v);
        if (!["N", "D", "R"].includes(k.decodeText()) || !(m instanceof PDFDict)) { nap.set(k, v); continue; }
        const nm = ctx.obj({}) as PDFDict;
        for (const [sk, sv] of m.entries()) nm.set(to.has(sk.decodeText()) ? N(to.get(sk.decodeText())!) : sk, sv);
        nap.set(k, nm);
      }
      w.set(N("AP"), nap);
    }
  };
  const top = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookupMaybe(N("Fields"), PDFArray);
  for (const r of top?.asArray() ?? []) visit(r, 0);
}
/** Every field name replaced for holding the words becomes "[redacted N]", unique against every final fully-qualified
 *  name in the form (the ones already there included), and the whole tree is checked for it. */
function uniqueNames(doc: PDFDocument, renamed: Set<PDFObject>) {
  const ctx = doc.context, deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const all: { d: PDFDict; prefix: string; mine: boolean }[] = [];
  const walk = (r: PDFObject, prefix: string, depth: number): void => {
    const d = deref(r);
    if (!(d instanceof PDFDict) || depth > 40) return;
    const t = d.get(N("T")), td = deref(t), name = td instanceof PDFString || td instanceof PDFHexString ? td.decodeText() : null;
    if (name !== null) all.push({ d, prefix, mine: renamed.has(t!) || renamed.has(td!) });
    const fqn = name === null ? prefix : prefix ? `${prefix}.${name}` : name;
    for (const k of d.lookupMaybe(N("Kids"), PDFArray)?.asArray() ?? []) walk(k, fqn, depth + 1);
  };
  const top = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookupMaybe(N("Fields"), PDFArray);
  for (const r of top?.asArray() ?? []) walk(r, "", 0);
  const full = (prefix: string, name: string) => (prefix ? `${prefix}.${name}` : name);
  const taken = new Set(all.filter((x) => !x.mine).map((x) => full(x.prefix, (deref(x.d.get(N("T"))) as PDFString).decodeText())));
  for (const x of all.filter((y) => y.mine)) {
    let k = 1; while (taken.has(full(x.prefix, `[redacted ${k}]`))) k++;
    x.d.set(N("T"), PDFHexString.fromText(`[redacted ${k}]`));
    taken.add(full(x.prefix, `[redacted ${k}]`));
  }
}
