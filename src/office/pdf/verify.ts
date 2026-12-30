// The check every redacted file passes before it's saved, made with readers that share nothing with the redaction's
// own interpreter (content.ts), so its blind spots can't hide here:
//  (a) pdf.js's text on every page with marks: no run of text it finds may touch a mark;
//  (b) pdf.js draws each of those pages with the boxes left out (they're a stream of their own, marked RedactionBoxes)
//      and every hidden layer on: inside every mark the page must be blank paper (a pixel and a half of anti-aliasing
//      allowed at the edges);
//  (c) the file, read with pdf-lib from the trailer: every object in it is reachable, and it holds only what a rebuilt
//      copy may (rebuild.ts): no XMP, attachments, thumbnails, tags, scripts or other actions, piece info, XFA, and no
//      catalog, page or information entry outside the short list a copy is made with;
//  (d) the words searched for: in no string, and in no stream, raw or decoded (pictures and fonts included), and not in
//      the file's own bytes: as typed, in hex and in UTF-16. Case doesn't matter in text; in binary data (pictures, fonts,
//      compressed bytes) a word is looked for as typed, in capitals and in small letters, and only from 4 letters up
//      (any shorter, pixels match it by chance).
//  (e) the sweep (sweep.ts): the words searched for and the words taken out from under the boxes, everywhere, each
//      object read for what it is (strings, names and keys; content, calculator functions, CMaps and XMP through their
//      tokens; fonts' and colour profiles' own text; binary payloads byte for byte, from 4 characters up).
// A page that fails (a) or (b), or holds the words in its own content or in anything only pages draw with, is
// reported; redact.ts makes it a picture and checks again. Anything else that fails is a reason not to save at all.
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream, type PDFObject } from "@cantoo/pdf-lib";
import { canonContent, daNormal, isDict, isName, isStr, parseContent, type Op, type Val } from "./content.ts";
import { ALLOW, DEFAULT_SPACES, INTENTS, MAP_ITEM, NEUTRAL, OWN_INFO, RES_HINT, RESERVED_SPACES, childOf, itemsOf, kindOf, tableValue, type Hint } from "./allow.ts";
import type { Rect } from "./model.ts";
import type { ReadImage, Reader } from "./pdfread.ts";
import { fingerprint, type FontCheck } from "./fontscrub.ts";
import { holds as inForms, matcher, type Matcher } from "./terms.ts";
import { sweep } from "./sweep.ts";

const N = (s: string) => PDFName.of(s);
export type Verdict = { pages: Map<number, string[]>; file: string[] };
/** The key that marks the stream of boxes a redaction draws over each page (§7.3.7: a stream dictionary may carry more). */
export const BOXES = "RedactionBoxes";
const isBoxes = (o: PDFObject | undefined) => o instanceof PDFStream && o.dict.has(N(BOXES));
const deref = (doc: PDFDocument, o: PDFObject | undefined) => (o instanceof PDFRef ? doc.context.lookup(o) : o);
const isPageNode = (o: PDFObject | undefined) => o instanceof PDFDict && (o.get(N("Type")) === N("Page") || o.get(N("Type")) === N("Pages"));

/** The same file without the redaction boxes (what (a) and (b) look at, and what a page made into a picture is drawn from). */
export async function withoutBoxes(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  for (const p of doc.getPages()) {
    const c = p.node.get(N("Contents")), list = deref(doc, c);
    if (list instanceof PDFArray) { const keep = list.asArray().filter((r) => !isBoxes(deref(doc, r))); if (keep.length !== list.size()) p.node.set(N("Contents"), doc.context.obj(keep)); }
    else if (isBoxes(list)) p.node.set(N("Contents"), doc.context.obj([]));
  }
  return doc.save({ updateFieldAppearances: false });
}

// ── (a) text, (b) pixels ─────────────────────────────────
/** Whether a quadrilateral (a run of text, any angle) overlaps a rectangle by more than `eps` (separating axes). */
export function quadTouches(q: [number, number][], r: Rect, eps = 0.05): boolean {
  const rp: [number, number][] = [[r[0], r[1]], [r[0] + r[2], r[1]], [r[0] + r[2], r[1] + r[3]], [r[0], r[1] + r[3]]];
  const axes: [number, number][] = [[1, 0], [0, 1]];
  for (let k = 0; k < 4; k++) { const a = q[k], b = q[(k + 1) % 4], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > 1e-9) axes.push([-(b[1] - a[1]) / l, (b[0] - a[0]) / l]); }
  for (const [ax, ay] of axes) {
    const proj = (ps: [number, number][]) => { const v = ps.map(([x, y]) => x * ax + y * ay); return [Math.min(...v), Math.max(...v)]; };
    const [a0, a1] = proj(q), [b0, b1] = proj(rp);
    if (Math.min(a1, b1) - Math.max(a0, b0) <= eps) return false;
  }
  return true;
}
/** A user-space rectangle in a rendered page's pixels (x0, y0, x1, y1; y down). */
export function pixelsOf(img: ReadImage, r: Rect): [number, number, number, number] {
  const [vx0, , , vy1] = img.view, s = img.scale;
  return [(r[0] - vx0) * s, (vy1 - (r[1] + r[3])) * s, (r[0] + r[2] - vx0) * s, (vy1 - r[1]) * s];
}
const TOL = 1.5, PAPER = 250; // pixels of edge allowed for anti-aliasing; how light "blank paper" is (of 255)

async function checkPages(bytes: Uint8Array, marks: Map<number, Rect[]>, reader: Reader, out: Map<number, string[]>) {
  if (!marks.size) return;
  const add = (p: number, why: string) => { const l = out.get(p) ?? []; if (!l.includes(why)) l.push(why); out.set(p, l); };
  const doc = await reader.open(await withoutBoxes(bytes));
  try {
    for (const [p, rects] of marks) {
      if (p >= doc.count || !rects.length) continue;
      const left = (await doc.text(p)).filter((t) => rects.some((r) => quadTouches(t.quad, r)));
      if (left.length) add(p, "the check found text under a box");
      const img = await doc.render(p, { scale: 2, annotations: true, allLayers: true });
      let inked = 0;
      for (const r of rects) {
        const [x0, y0, x1, y1] = pixelsOf(img, r);
        const px0 = Math.max(0, Math.ceil(x0 + TOL)), py0 = Math.max(0, Math.ceil(y0 + TOL)), px1 = Math.min(img.w, Math.floor(x1 - TOL)), py1 = Math.min(img.h, Math.floor(y1 - TOL));
        for (let y = py0; y < py1; y++) for (let x = px0; x < px1; x++) { const k = (y * img.w + x) * 4; if (img.rgba[k] < PAPER || img.rgba[k + 1] < PAPER || img.rgba[k + 2] < PAPER) inked++; }
      }
      if (inked) add(p, "the check found something drawn under a box");
    }
  } finally { await doc.close(); }
}

// ── (c) what the file holds ──────────────────────────────
function reachable(doc: PDFDocument): Set<string> {
  const ctx = doc.context, seen = new Set<string>(), stack: PDFObject[] = [];
  for (const r of [ctx.trailerInfo.Root, ctx.trailerInfo.Info]) if (r) stack.push(r);
  while (stack.length) {
    let o: PDFObject | undefined = stack.pop()!;
    if (o instanceof PDFRef) { const k = o.toString(); if (seen.has(k)) continue; seen.add(k); o = ctx.lookup(o); if (!o) continue; }
    if (o instanceof PDFStream) o = o.dict;
    if (o instanceof PDFDict) for (const [, v] of o.entries()) stack.push(v);
    else if (o instanceof PDFArray) for (let i = 0; i < o.size(); i++) stack.push(o.get(i));
  }
  return seen;
}
const CATALOG_OK = new Set(["Type", "Pages", "Outlines", "PageLabels", "AcroForm", "OCProperties", "PageMode", "PageLayout"]);
const INFO_OK = new Set(["Title", "Producer", "CreationDate", "ModDate"]);
const PAGE_OK = new Set(["Type", "Parent", "MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox", "Rotate", "UserUnit", "Contents", "Resources", "Annots", "Group", "Tabs"]);
const NEVER: [string, string][] = [["Metadata", "XMP metadata"], ["AF", "attachments"], ["EmbeddedFiles", "attachments"], ["EF", "attachments"], ["Thumb", "page thumbnails"], ["StructTreeRoot", "tags"],
  ["StructParent", "tags"], ["StructParents", "tags"], ["AA", "scripts"], ["OpenAction", "scripts"], ["JS", "scripts"], ["JavaScript", "scripts"], ["PieceInfo", "private app data"], ["XFA", "XFA"],
  ["Alternates", "alternate pictures"], ["OPI", "OPI"], ["Threads", "articles"], ["Perms", "permissions"], ["Names", "a name tree"]];
const MAPS = new Set(["CharProcs", "Font", "XObject", "ExtGState", "ColorSpace", "Pattern", "Shading", "Properties"]);
const FLAT_NEVER: [string, string][] = [["Outlines", "bookmarks (a flattened copy keeps none)"], ["PageLabels", "page labels (a flattened copy keeps none)"], ["AcroForm", "a form (a flattened copy draws its fields into the page)"], ["OCProperties", "layers (a flattened copy has none)"], ["Dests", "named destinations"]];
const ACTIONS_OK = new Set(["GoTo", "URI", "Named"]), ANNOTS_NOT = new Set(["FileAttachment", "Sound", "Movie", "Screen", "RichMedia", "3D", "Redact", "Projection"]);
/** `flat`: a flattened copy (the default): it holds no comments, links, form, bookmarks, page labels, layers or title
 *  at all. */
function checkFile(doc: PDFDocument, out: string[], flat = false) {
  const ctx = doc.context, live = reachable(doc), found = new Set<string>();
  let loose = 0;
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    const t = o instanceof PDFStream ? o.dict.get(N("Type")) : undefined;
    if (t === N("ObjStm") || t === N("XRef")) continue; // the file's own packing, not content
    if (!live.has(ref.toString())) loose++;
  }
  if (loose) out.push(`${loose} object${loose === 1 ? "" : "s"} nothing uses would be written into the file`);
  // only what a rebuilt copy is made of
  for (const k of doc.catalog.keys()) if (!CATALOG_OK.has(k.decodeText())) found.add(`the document's /${k.decodeText()}`);
  const info = deref(doc, ctx.trailerInfo.Info);
  if (info instanceof PDFDict) for (const k of info.keys()) if (!INFO_OK.has(k.decodeText())) found.add(`the document property ${k.decodeText()}`);
  for (const p of doc.getPages()) for (const k of p.node.keys()) if (!PAGE_OK.has(k.decodeText())) found.add(`a page's /${k.decodeText()}`);
  if (flat) { // what a flattened copy never holds, whatever words are in it
    for (const [k, why] of FLAT_NEVER) if (doc.catalog.has(N(k))) found.add(why);
    if (info instanceof PDFDict && info.has(N("Title"))) found.add("the title (a flattened copy keeps none)");
    if (doc.getPages().some((p) => p.node.has(N("Annots")))) found.add("comments, links or form fields (a flattened copy draws them into the page)");
  }
  // walked from the trailer, so a dictionary is known for what it is: in a name-keyed map (a Type 3 font's glyph
  // procedures, appearance states, Font, XObject, ExtGState, ColorSpace, Pattern, Shading, Properties) the keys are
  // names the file chose (a glyph may be called /Metadata or /AA), so they aren't read as entries; what they hold is
  const seen = new Map<PDFObject, Set<string>>(), todo: [PDFObject | undefined, "map" | "ap" | undefined][] = [[ctx.trailerInfo.Root, undefined], [info, undefined]];
  while (todo.length) {
    let [o, role] = todo.pop()!;
    if (o === undefined) continue;
    if (o instanceof PDFRef) { const t = ctx.lookup(o); if (t instanceof PDFStream || t instanceof PDFDict || t instanceof PDFArray) todo.push([t, role]); continue; }
    if (o instanceof PDFStream) role = undefined; // (a stream is content with a dictionary of its own, never a map)
    const r = role ?? "", s = seen.get(o) ?? seen.set(o, new Set()).get(o)!;
    if (s.has(r)) continue;
    s.add(r);
    const d = o instanceof PDFStream ? o.dict : o;
    if (d instanceof PDFDict) {
      if (!role) {
        for (const [k, why] of NEVER) if (d.has(N(k))) found.add(why);
        if (flat && (d.get(N("Type")) === N("Annot") || d.get(N("Subtype")) === N("Widget"))) found.add("comments, links or form fields (a flattened copy draws them into the page)");
        if (flat && (d.get(N("Type")) === N("OCG") || d.get(N("Type")) === N("OCMD") || d.has(N("OC")))) found.add("layers (a flattened copy has none)");
        if (d.get(N("Type")) === N("EmbeddedFile") || d.get(N("Type")) === N("Filespec")) found.add("attachments");
        const sub = d.get(N("Subtype"));
        if (d.get(N("Type")) === N("Annot") && sub instanceof PDFName && ANNOTS_NOT.has(sub.decodeText())) found.add(`a ${sub.decodeText()} annotation`);
        for (const k of ["A", "Next"]) { const a = deref(doc, d.get(N(k))); if (a instanceof PDFDict) { const t = a.get(N("S")); if (t instanceof PDFName && !ACTIONS_OK.has(t.decodeText())) found.add(`a ${t.decodeText()} action`); } }
      }
      for (const [k, v] of d.entries()) {
        const key = k.decodeText();
        todo.push([v, role === "ap" ? "map" : role === "map" ? undefined : MAPS.has(key) ? "map" : key === "AP" ? "ap" : undefined]);
      }
    } else if (d instanceof PDFArray) for (let i = 0; i < d.size(); i++) todo.push([d.get(i), undefined]);
  }
  if (found.size) out.push(`the copy holds what a redacted copy never keeps: ${[...found].join(", ")}`);
}

// ── (d) the words searched for ───────────────────────────
// What isn't read for words here, and who wrote it (round 15 audit; nothing copied from the input is let through by
// its key): a /DA exactly as rebuild.ts writes it (content.ts daNormal: its own operators and numbers; sweep.ts reads
// its font's name), a CIDSystemInfo's Registry and Ordering with the values fontnames.ts writes from allow.ts
// COLLECTIONS, the trailer /Info's Producer, CreationDate and ModDate (rebuild.ts: this OS's name, the time of the
// save). A value written as an indirect object is read as that object. Streams are read whole as text and byte for
// byte; pictures' own codecs as stored. Everything else is sweep.ts's, which says what it lets through and why.
const hexOf = (s: string) => Array.from(s, (ch) => ch.charCodeAt(0).toString(16).padStart(2, "0")).join("");
/** Where each object is used: the pages that reach it through their content, resources and annotations. */
function pagesOf(doc: PDFDocument): Map<string, Set<number>> {
  const ctx = doc.context, out = new Map<string, Set<number>>();
  doc.getPages().forEach((p, i) => {
    const stack: PDFObject[] = [], seen = new Set<string>();
    for (const k of ["Contents", "Resources", "Annots"]) { const v = p.node.get(N(k)) ?? (k === "Resources" ? p.node.getInheritableAttribute(N(k)) : undefined); if (v) stack.push(v); }
    while (stack.length) {
      let o: PDFObject | undefined = stack.pop()!;
      if (o instanceof PDFRef) { const k = o.toString(); if (seen.has(k)) continue; seen.add(k); o = ctx.lookup(o); if (!o || isPageNode(o)) continue; (out.get(k) ?? out.set(k, new Set()).get(k)!).add(i); }
      if (o instanceof PDFStream) o = o.dict;
      if (o instanceof PDFDict) { for (const [k, v] of o.entries()) if (k !== N("Parent") && k !== N("P")) stack.push(v); }
      else if (o instanceof PDFArray) for (let j = 0; j < o.size(); j++) stack.push(o.get(j));
    }
  });
  return out;
}

/** A /DA exactly as the copy writes one (`daNormal`: operators and operands only, no comment, no string) is let
 *  through as operators; any other /DA, and every /DS, is read for words like any string. */
const operatorsOnly = (key: string, text: string) => key === "DA" && !/[%()]/.test(text) && daNormal(text) === text;
/** Where `needle` first appears in `hay` (bytes), or -1. */
function find(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  if (!needle.length) return -1;
  for (let i = hay.indexOf(needle[0], from); i >= 0 && i + needle.length <= hay.length; i = hay.indexOf(needle[0], i + 1)) {
    let k = 1; while (k < needle.length && hay[i + k] === needle[k]) k++;
    if (k === needle.length) return i;
  }
  return -1;
}
const bytesOf = (s: string) => Uint8Array.from(s, (ch) => ch.charCodeAt(0) & 255);
/** Whether a match at [a, b) in `text` stands as whole words: a letter or digit right before or after it (when the
 *  word's own first or last character is one) means it's part of a longer word. */
const WORDCH = /[\p{L}\p{N}\p{M}]/u;
function checkWords(doc: PDFDocument, bytes: Uint8Array, terms: string[], file: string[], stringTerms: string[] = [], inside = false) {
  const list = terms.map((t) => t.trim()).filter(Boolean), more = stringTerms.map((t) => t.trim()).filter(Boolean);
  if (!list.length && !more.length) return;
  const ctx = doc.context, binary = new Set<string>(), uses = pagesOf(doc);
  // pictures, font programs and colour profiles are binary: words are looked for in them byte for byte
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    const d = o instanceof PDFDict ? o : null;
    if (d?.get(N("Type")) === N("FontDescriptor")) for (const k of ["FontFile", "FontFile2", "FontFile3"]) { const r = d.get(N(k)); if (r instanceof PDFRef) binary.add(r.toString()); }
    if (o instanceof PDFArray && o.size() === 2 && o.get(0) === N("ICCBased")) { const r = o.get(1); if (r instanceof PDFRef) binary.add(r.toString()); }
    if (o instanceof PDFStream && o.dict.get(N("Subtype")) === N("Image")) binary.add(ref.toString());
  }
  // the words searched for: whole words unless the search said "inside words" (terms.ts), and the words the cut took
  // out: always whole words
  const typed: Matcher = matcher(list, inside), taken: Matcher = matcher(more, false);
  const edge = (t: string) => { const ch = Array.from(t); return { first: !inside && WORDCH.test(ch[0] ?? ""), last: !inside && WORDCH.test(ch[ch.length - 1] ?? "") }; };
  // a coded form found in decoded text (hex, UTF-16 hex, UTF-16 bytes) counts unless what's next to it, decoded,
  // continues the word
  const codedForms = list.flatMap((t) => { const e = edge(t); return [
    { c: hexOf(t).toLowerCase(), w: 2, e }, { c: Array.from(t, (ch) => `00${ch.charCodeAt(0).toString(16).padStart(2, "0")}`).join("").toLowerCase(), w: 4, e }, { c: `\0${t.split("").join("\0")}`.toLowerCase(), w: 0, e }]; });
  const neighbour = (low: string, i: number, w: number, before: boolean): string => {
    if (w === 0) { const k = before ? i - 1 : i; return low[k] ?? ""; }
    const h = before ? low.slice(i - w, i) : low.slice(i, i + w);
    return new RegExp(`^[0-9a-f]{${w}}$`).test(h) ? String.fromCharCode(parseInt(h, 16)) : "";
  };
  const codedHit = (low: string) => codedForms.some(({ c, w, e }) => {
    for (let i = low.indexOf(c); i >= 0; i = low.indexOf(c, i + 1)) {
      const end = i + c.length + (w === 0 ? 1 : 0);
      if (e.first && WORDCH.test(neighbour(low, i, w, true))) continue;
      if (e.last && WORDCH.test(neighbour(low, end, w, false))) continue;
      return true;
    }
    return false;
  });
  const holds = (text: string) => typed.test(text) || codedHit(text.toLowerCase());
  const inString = (text: string, key: string) => inForms(typed, text, key === "URI") || inForms(taken, text, key === "URI"); // (in every form a reader might show it in: terms.ts)
  // byte for byte (binary data): as typed, in capitals, in small letters; plain, in hex and in UTF-16
  const pats = list.filter((t) => t.replace(/\s+/g, "").length >= 4).flatMap((t) => [...new Set([t, t.toUpperCase(), t.toLowerCase()])].map((v) => ({ v, e: edge(t) })))
    .flatMap(({ v, e }) => [{ p: bytesOf(v), w: 1, e }, { p: bytesOf(hexOf(v)), w: 2, e }, { p: bytesOf(hexOf(v).toUpperCase()), w: 2, e }, { p: bytesOf(Array.from(v, (ch) => `\0${ch}`).join("")), w: -2, e }]);
  const ascii = (x: number | undefined) => x !== undefined && ((x >= 48 && x <= 57) || (x >= 65 && x <= 90) || (x >= 97 && x <= 122));
  const hexByte = (b: Uint8Array, at: number) => { const s = String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0); return /^[0-9a-fA-F]{2}$/.test(s) ? parseInt(s, 16) : undefined; };
  const inBytes = (b: Uint8Array) => pats.some(({ p, w, e }) => {
    for (let i = find(b, p, 0); i >= 0; i = find(b, p, i + 1)) {
      const end = i + p.length;
      const before = w === 1 ? b[i - 1] : w === 2 ? hexByte(b, i - 2) : b[i - 1], after = w === 1 ? b[end] : w === 2 ? hexByte(b, end) : b[end + 1];
      if (e.first && ascii(before)) continue;
      if (e.last && ascii(after)) continue;
      return true;
    }
    return false;
  });
  const where = new Set<number>();
  let outside = false, any = false;
  const hit = (ref: string) => { any = true; const on = uses.get(ref); if (on?.size) for (const p of on) where.add(p); else outside = true; };
  const infoObj = deref(doc, ctx.trailerInfo.Info);
  const strings = (o: PDFObject | undefined, depth: number, key = ""): boolean => {
    if (!o || depth > 32) return false;
    // the only strings not read for words are ones this code wrote, each by its value and where it is (round 15): a /DA
    // as rebuild.ts writes it, a CIDSystemInfo's Registry and Ordering from fontnames.ts's table, and the trailer /Info's
    // producer and dates (rebuild.ts: this OS's name, the time of the save)
    if (o instanceof PDFString || o instanceof PDFHexString) return !operatorsOnly(key, o.decodeText()) && !tableValue(key, o.decodeText()) && inString(o.decodeText(), key);
    if (o instanceof PDFStream) return strings(o.dict, depth + 1);
    if (o instanceof PDFDict) return o.entries().some(([k, v]) => !(v instanceof PDFRef) && !(o === infoObj && OWN_INFO.has(k.decodeText())) && strings(v, depth + 1, k.decodeText()));
    if (o instanceof PDFArray) return o.asArray().some((v) => !(v instanceof PDFRef) && strings(v, depth + 1));
    return false;
  };
  // state names are words too: a check box's /V, /DV and /AS, and the states its appearances are kept under
  const nameWords = (o: PDFObject | undefined): boolean => {
    const d = o instanceof PDFStream ? undefined : o;
    if (!(d instanceof PDFDict)) return false;
    const name = (x: PDFObject | undefined) => { const v = deref(doc, x); return v instanceof PDFName && inString(v.decodeText(), ""); };
    if (["V", "DV", "AS"].some((k) => name(d.get(N(k))))) return true;
    const ap = deref(doc, d.get(N("AP")));
    if (ap instanceof PDFDict) for (const k of ["N", "D", "R"]) { const m = deref(doc, ap.get(N(k))); if (m instanceof PDFDict && m.keys().some((x) => x.decodeText() !== "Off" && inString(x.decodeText(), ""))) return true; }
    return false;
  };
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    const k = ref.toString();
    if (strings(o, 0) || nameWords(o)) hit(k);
    if (!(o instanceof PDFRawStream)) continue;
    if (inBytes(o.contents)) { hit(k); continue; } // the stream as stored (a JPEG's comment, an uncompressed stream…)
    let data: Uint8Array;
    try { data = decodePDFRawStream(o).decode(); } catch { continue; } // pictures' own codecs (DCT, JPX, JBIG2, fax): searched as stored, above
    if (binary.has(k)) { if (inBytes(data)) hit(k); continue; }
    let text = ""; for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
    if (holds(text)) hit(k);
  }
  if (!any && inBytes(bytes)) outside = true; // the file's own bytes, outside every object
  if (where.size) file.push(`the words searched for (or taken out from under a box) are still on page ${[...where].sort((a, b) => a - b).map((p) => p + 1).join(", ")}, somewhere the search couldn't find them; mark them there with a box and apply again`);
  if (outside) file.push("the words searched for (or taken out from under a box) are still in the file outside the pages");
}

// ── (e) fonts: nothing of the removed text left in a font ──
/** The codes a ToUnicode CMap maps (bfchar and bfrange), read on its own here. */
function cmapCodes(text: string): Set<number> {
  const out = new Set<number>(), hexes = (s: string) => [...s.matchAll(/<([0-9A-Fa-f]*)>|\[([^\]]*)\]/g)];
  for (const m of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) { const h = hexes(m[1]); for (let k = 0; k + 1 < h.length; k += 2) if (h[k][1] !== undefined) out.add(parseInt(h[k][1] || "0", 16)); }
  for (const m of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) { const h = hexes(m[1]); for (let k = 0; k + 2 < h.length; k += 3) { const lo = parseInt(h[k][1] || "0", 16), hi = parseInt(h[k + 1][1] || "0", 16); for (let c = lo; c <= hi && c - lo < 65536; c++) out.add(c); } }
  return out;
}
const be16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1], be32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
/** The glyphs among `gids` that still have an outline: TrueType (glyf / loca) or CFF (a charstring that isn't endchar). */
function glyphsLeft(b: Uint8Array, kind: "sfnt" | "cff", gids: number[]): number[] {
  let cff: Uint8Array | null = kind === "cff" ? b : null;
  if (kind === "sfnt") {
    const n = be16(b, 4), table = (tag: string) => { for (let i = 0; i < n; i++) { const o = 12 + 16 * i; if (String.fromCharCode(...b.subarray(o, o + 4)) === tag) return b.subarray(be32(b, o + 8), be32(b, o + 8) + be32(b, o + 12)); } return null; };
    const head = table("head"), loca = table("loca");
    if (head && loca && table("glyf")) { const long = be16(head, 50) === 1, at = (g: number) => (long ? be32(loca, 4 * g) : be16(loca, 2 * g) * 2); return gids.filter((g) => at(g + 1) > at(g)); }
    cff = table("CFF ");
  }
  if (!cff) return gids;
  // the CFF's CharStrings INDEX, found from its top dict (operator 17)
  const index = (o: number) => { const count = be16(cff!, o); if (!count) return { items: [] as Uint8Array[], end: o + 2 }; const size = cff![o + 2], off = (k: number) => { let v = 0; for (let j = 0; j < size; j++) v = v * 256 + cff![o + 3 + k * size + j]; return v; }; const base = o + 3 + (count + 1) * size - 1, items: Uint8Array[] = []; for (let k = 0; k < count; k++) items.push(cff!.subarray(base + off(k), base + off(k + 1))); return { items, end: base + off(count) }; };
  const names = index(cff[2]), top = index(names.end).items[0];
  let csAt = -1, stack: number[] = [];
  for (let i = 0; top && i < top.length;) {
    const v = top[i];
    if (v <= 21) { if (v === 17) csAt = stack[0]; stack = []; i += v === 12 ? 2 : 1; continue; }
    if (v === 28) { stack.push((top[i + 1] << 8 | top[i + 2]) << 16 >> 16); i += 3; } else if (v === 29) { stack.push(be32(top, i + 1) | 0); i += 5; } else if (v === 30) { i++; while (i < top.length && (top[i] & 15) !== 15 && top[i] >> 4 !== 15) i++; i++; stack.push(0); }
    else if (v <= 246) { stack.push(v - 139); i++; } else if (v <= 250) { stack.push((v - 247) * 256 + top[i + 1] + 108); i += 2; } else { stack.push(-(v - 251) * 256 - top[i + 1] - 108); i += 2; }
  }
  if (csAt < 0) return gids;
  const cs = index(csAt).items;
  return gids.filter((g) => g < cs.length && !(cs[g].length === 1 && cs[g][0] === 14));
}
function checkFonts(doc: PDFDocument, fonts: FontCheck[], out: string[]) {
  const ctx = doc.context;
  // where a font is: an indirect object, or one and the keys down to it (read here on their own)
  const locate = (at: string[]): PDFObject | undefined => {
    const m = /^(\d+) (\d+) R$/.exec(at[0] ?? "");
    if (!m) return undefined;
    let o: PDFObject | undefined = ctx.lookup(PDFRef.of(Number(m[1]), Number(m[2])));
    for (const k of at.slice(1)) { if (o instanceof PDFRef) o = ctx.lookup(o); if (o instanceof PDFStream) o = o.dict; if (!(o instanceof PDFDict)) return undefined; o = o.get(N(k)); }
    return o instanceof PDFRef ? ctx.lookup(o) : o;
  };
  const decoded = (s: PDFObject | undefined) => { if (!(s instanceof PDFRawStream)) return null; try { return decodePDFRawStream(s).decode(); } catch { return null; } };
  let left = 0, stayed = 0;
  let prints: Set<string> | null = null;
  const printsOf = () => { if (!prints) { prints = new Set(); for (const [, o] of ctx.enumerateIndirectObjects()) { const b = decoded(o); if (b) prints.add(fingerprint(b)); } } return prints; };
  for (const f of fonts) {
    const font = locate(f.at);
    if (f.mustGo) { if (font instanceof PDFDict || (f.hash && printsOf().has(f.hash))) stayed++; continue; }
    if (!(font instanceof PDFDict)) continue; // the font went with its pages
    let bad = 0;
    const tu = deref(doc, font.get(N("ToUnicode"))), tb = decoded(tu);
    if (tb && f.tu.length) { let t = ""; for (let i = 0; i < tb.length; i += 8192) t += String.fromCharCode(...tb.subarray(i, i + 8192)); const codes = cmapCodes(t); if (f.tu.some((c) => codes.has(c))) bad++; }
    const procs = font.lookupMaybe(N("CharProcs"), PDFDict);
    if (procs && f.names.some((nm) => procs.has(N(nm)))) bad++;
    const enc = deref(doc, font.get(N("Encoding"))), d = enc instanceof PDFDict ? enc.lookupMaybe(N("Differences"), PDFArray) : undefined;
    if (d && f.diff.length) { let c = 0; for (const x0 of d.asArray()) { const x = deref(doc, x0); if (x instanceof PDFName) { if (f.diff.includes(c)) bad++; c++; } else if (x instanceof Object && "asNumber" in x) c = (x as { asNumber(): number }).asNumber(); } }
    if (f.program && f.program.gids.length) {
      const b = decoded(locate([f.program.ref]));
      if (!b || glyphsLeft(b, f.program.kind, f.program.gids).length) bad++;
    }
    if (bad) left++;
  }
  if (left) out.push(`${left} font${left === 1 ? "" : "s"} still hold${left === 1 ? "s" : ""} a glyph, a character mapping or a name for the text taken out`);
  if (stayed) out.push(`${stayed} font${stayed === 1 ? "" : "s"} that couldn't be cleaned ${stayed === 1 ? "is" : "are"} still in the file`);
}

// ── (f) a flattened copy: what a page draws with, and nothing else ──
const TEXT_OPS = new Set(["Tj", "TJ", "'", "\""]);
const RES_OPS: Record<string, number> = { Tf: 0, Do: 0, gs: 0, cs: 0, CS: 0, sh: 0, scn: -1, SCN: -1 };
/** A flattened copy holds, for every resource a page draws with, only the keys its kind keeps (allow.ts), under a
 *  neutral name (R1, R2…); every content stream is exactly what writing it from its tokens gives (no comments, no
 *  marked content, no other operators), names its resources neutrally, and holds no searched word or word taken out
 *  from under a box anywhere but in the text it draws (`words`). */
function checkFlat(doc: PDFDocument, out: string[], words: (s: string) => boolean) {
  const ctx = doc.context, keys = new Set<string>(), names = new Set<string>(), streams = new Set<string>(), found = new Set<string>(), seen = new Set<string>();
  const content = (o: PDFObject | undefined, where: string, extra: string[] = []) => {
    const st = deref(doc, o);
    if (!(st instanceof PDFStream)) return;
    for (const k of st.dict.keys()) if (!["Length", "Filter", "DecodeParms", ...extra].includes(k.decodeText())) keys.add(`/${k.decodeText()} on ${where}`);
    let b: Uint8Array;
    try { b = decodePDFRawStream(st as PDFRawStream).decode(); } catch { streams.add(where); return; }
    const ops = parseContent(b), again = canonContent(ops, (_k, n) => n);
    if (again.length !== b.length || again.some((x, i) => x !== b[i])) streams.add(where);
    for (const o2 of ops as Op[]) {
      const at = RES_OPS[o2.op];
      const inside = (v: Val, depth: number): void => { // (what an operand holds, at any depth: an array's, a dictionary's)
        if (depth > 16) return;
        if (isName(v)) { if (words(v.n)) found.add(where); }
        else if (isStr(v)) { if (words(String.fromCharCode(...v.s))) found.add(where); }
        else if (Array.isArray(v)) for (const x of v) inside(x, depth + 1);
        else if (isDict(v)) for (const [k, x] of Object.entries(v.d)) { if (words(k)) found.add(where); inside(x, depth + 1); }
      };
      o2.args.forEach((a, i) => {
        const res = at !== undefined && i === (at < 0 ? o2.args.length - 1 : at);
        if (isName(a) && res) { if (!NEUTRAL.test(a.n) && !((o2.op === "cs" || o2.op === "CS") && RESERVED_SPACES.has(a.n))) names.add(`/${a.n}`); return; }
        if (isName(a) && o2.op === "ri" && INTENTS.has(a.n)) return;
        if (TEXT_OPS.has(o2.op) && (isStr(a) || Array.isArray(a))) return; // (the text it draws: the page's own words)
        inside(a, 0);
      });
    }
  };
  const resources = (r: PDFObject | undefined, depth: number) => {
    const d = deref(doc, r);
    if (!(d instanceof PDFDict)) return;
    for (const [k, v] of d.entries()) {
      const hint = RES_HINT[k.decodeText()], sub = deref(doc, v);
      if (!hint) { keys.add(`/${k.decodeText()} in a resources dictionary`); continue; }
      if (!(sub instanceof PDFDict)) continue;
      for (const [nm, x] of sub.entries()) { if (!NEUTRAL.test(nm.decodeText()) && !(hint === "colorspace" && DEFAULT_SPACES.has(nm.decodeText()))) names.add(`/${nm.decodeText()}`); value(x, hint, depth + 1); }
    }
  };
  const value = (o0: PDFObject | undefined, hint: Hint, depth: number): void => {
    if (o0 === undefined || depth > 64) return;
    if (o0 instanceof PDFRef) { const key = `${o0.toString()}|${hint}`; if (seen.has(key)) return; seen.add(key); }
    const o = deref(doc, o0);
    if (o instanceof PDFArray) { const items = itemsOf(hint, o, (x) => deref(doc, x)); o.asArray().forEach((x, i) => value(x, items[i] ?? "plain", depth + 1)); return; }
    if (!(o instanceof PDFDict || o instanceof PDFStream)) return;
    const d = o instanceof PDFStream ? o.dict : o, item = MAP_ITEM[hint];
    if (hint === "plain") { keys.add("a dictionary where a reader takes only numbers and names"); return; }
    if (item) { for (const [k, x] of d.entries()) { if (item === "content") content(x, "a glyph procedure"); else value(x, item, depth + 1); void k; } return; }
    const kind = kindOf(hint, o), allow = kind ? ALLOW[kind] : undefined;
    if (!kind || !allow) { keys.add(`something a reader doesn't draw with (as ${hint})`); return; }
    for (const [k, x] of d.entries()) {
      const key = k.decodeText();
      if (!allow.has(key)) { keys.add(`/${key} in ${kind}`); continue; }
      if (key === "Resources") resources(x, depth + 1); else value(x, childOf(kind, key), depth + 1);
    }
    if ((kind === "form" || kind === "pattern1") && o instanceof PDFStream) content(o, kind === "form" ? "a form" : "a pattern", [...allow]);
  };
  doc.getPages().forEach((p, i) => {
    resources(p.node.get(N("Resources")), 0);
    const c = deref(doc, p.node.get(N("Contents")));
    for (const r of c instanceof PDFArray ? c.asArray() : [p.node.get(N("Contents"))]) content(r, `page ${i + 1}'s content`, [BOXES]);
    const g = p.node.get(N("Group")); if (g) value(g, "group", 0);
  });
  if (keys.size) out.push(`the copy keeps what a reader doesn't need to draw it: ${[...keys].slice(0, 6).join(", ")}`);
  if (names.size) out.push(`resources named other than R1, R2…: ${[...names].slice(0, 6).join(", ")}`);
  if (streams.size) out.push(`content not written from its tokens alone (comments, marked content or other operators left in it): ${[...streams].slice(0, 4).join(", ")}`);
  if (found.size) out.push(`the words searched for (or taken out from under a box) are in content outside the text it draws: ${[...found].slice(0, 4).join(", ")}`);
}

/** Which pages draw with each indirect object: everything their content and resources reach, at any depth, and the
 *  page object itself. */
function drawnBy(doc: PDFDocument): Map<string, Set<number>> {
  const ctx = doc.context, out = new Map<string, Set<number>>();
  doc.getPages().forEach((p, i) => {
    const seen = new Set<string>();
    const walk = (o: PDFObject | undefined, depth: number): void => {
      if (o === undefined || depth > 64) return;
      if (o instanceof PDFRef) { const k = o.toString(); if (seen.has(k)) return; seen.add(k); (out.get(k) ?? out.set(k, new Set()).get(k)!).add(i); walk(ctx.lookup(o), depth + 1); return; }
      if (o instanceof PDFArray) { for (const x of o.asArray()) walk(x, depth + 1); return; }
      const d = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : null;
      if (d) for (const [k, v] of d.entries()) if (k.decodeText() !== "Parent" && k.decodeText() !== "P") walk(v, depth + 1);
    };
    walk(p.node.get(N("Contents")), 0); walk(p.node.get(N("Resources")), 0);
    (out.get(p.ref.toString()) ?? out.set(p.ref.toString(), new Set()).get(p.ref.toString())!).add(i); // (the page itself: resources written straight into it are found there)
  });
  return out;
}

/** Check a redacted file. `marks`: the boxes on each page (zero-based), as the redaction drew them. */
export async function verifyRedaction(bytes: Uint8Array, o: { marks: Map<number, Rect[]>; terms: string[]; strings?: string[]; inside?: boolean; fonts?: FontCheck[]; reader: Reader; flat?: boolean; ours?: Set<string> }): Promise<Verdict> {
  const pages = new Map<number, string[]>(), file: string[] = [];
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  checkFile(doc, file, !!o.flat);
  if (o.flat) { const typed = matcher(o.terms, !!o.inside), taken = matcher(o.strings ?? [], false); checkFlat(doc, file, (s) => inForms(typed, s) || inForms(taken, s)); }
  checkWords(doc, bytes, o.terms, file, o.strings ?? [], !!o.inside);
  // the sweep: every word, everywhere, in every form (sweep.ts). A find in something only pages draw with fails those
  // pages (redact.ts draws them as pictures, which leaves it out); anywhere else, the file.
  const all = [...o.terms, ...(o.strings ?? [])].map((t) => t.trim()).filter((t) => t.replace(/\s+/g, "").length >= 4);
  const swept = sweep(doc, matcher(o.terms, !!o.inside), matcher(o.strings ?? [], false), [...new Set(all)], o.ours ?? new Set());
  if (swept.length) {
    const by = drawnBy(doc), left: string[] = [];
    for (const s of swept) {
      const at = s.ref ? by.get(s.ref.toString()) : undefined;
      if (at?.size) for (const p of at) (pages.get(p) ?? pages.set(p, []).get(p)!).push(`something it's drawn with still holds the words searched for or taken out from under a box: ${s.where}`);
      else left.push(s.where);
    }
    if (left.length) file.push(`the words searched for (or taken out from under a box) are still in the file: ${left.slice(0, 6).join(", ")}`);
  }
  checkFonts(doc, o.fonts ?? [], file);
  await checkPages(bytes, o.marks, o.reader, pages);
  return { pages, file };
}
