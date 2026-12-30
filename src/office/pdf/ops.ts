// What actually changes a PDF (pdf-lib). No DOM: it runs in the editor's worker and straight in Node for the tests.
// Rules it keeps:
//  - The opened file is changed IN PLACE, never rebuilt from copies: pages are moved by taking the page object out of
//    the page tree and putting the same object back, so a fillable form (whose fields point at those pages) keeps
//    working. Only pages that come from another PDF are copied in (their form fields don't come across).
//  - Form values are written as field values (fields stay fields) unless the form is flattened on purpose.
//  - Everything the user placed is flattened into the page content: highlights with transparency over the text, pen
//    strokes as filled outlines, typed text in a standard font, pictures and signatures as image XObjects.
//  - The Producer is set to this OS's name (model.ts PRODUCER), which is how the editor later knows the file is its own.
import {
  AnnotationFlags, BlendMode, LineCapStyle, beginMarkedContent, endMarkedContent, PDFArray, PDFBool, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFHexString, PDFName, PDFOptionList,
  PDFHeader, PDFPage, PDFRadioGroup, PDFRef, PDFSignature, PDFStream, PDFString, PDFTextField, StandardFonts, decodePDFRawStream, degrees, rgb,
  type PDFField, type PDFFont, type PDFImage, type PDFObject, type PDFRawStream,
} from "@cantoo/pdf-lib";
import { preparePassword, PRODUCER, at, baseline, viewSize, canEncode, combCells, hasOwn, isOurs, norm, put, objMatrix, textLines, type Box, type Doc, type FieldValue, type FontName, type NoteObj, type Obj, type PageRef, type PageStamp, type Rect, type TextEditObj, type TextObj, type Bookmark, type LabelRange, pageTurn, stampPages, stampPlace, stampText } from "./model.ts";
import { inkPath } from "./pen.ts";
import { bringCopy, byCopy, copyIn, scriptNote } from "./combine.ts";
import { customScripts, pinOwnForm } from "./follow.ts";
import { fieldState, permits, refusal, updateRefusal } from "./mdp.ts";
import { saveTidy } from "./tidy.ts";
import { addFields, findIn, type Found, type Made } from "./findfields.ts";
import { applyPlan, fillForm, freshAppearances, flattenReady, keepButtonStates, nodeLook, openedState, planFill, prepareForFlatten, scanForm, unflatWhy, type FillPlan, type FormField, type FormNode, type Opened as FormOpened, type Unflat } from "./form.ts";
import { addMarkup, addNote, dropComments, readComments, type Comment } from "./comments.ts";
import { getCodec, removeTextUnder } from "./redact.ts";
import { readLabels, readOutline, toBookmarks, writeBookmarks, writeLabels } from "./outline.ts";
import { inOwnFont, reusable } from "./textedit.ts";
import { passOn } from "./signals.ts";
import { encryptDocument, makeEncryption, readEncrypted, readPlain } from "./encrypt.ts";
import { fillInto, fillRows, lookAs, settlePreview, type FillPreview, type FormResult } from "./formview.ts";
import type { TextPainter } from "./markup.ts";

export { PRODUCER, baseRefs, canEncode, editDecision } from "./model.ts";

export type ImageData = { bytes: Uint8Array; type: "png" | "jpeg" };
export type Source = { bytes: Uint8Array; password?: string; name?: string };
/** Everything to apply: the edit model plus the pictures and the other PDFs it refers to. `pages: null` = untouched (ids "b0", "b1"…). */
export type Edits = { pages: PageRef[] | null; objects: Obj[]; form: Record<string, FieldValue>; flattenForm?: boolean; images?: Record<string, ImageData>; sources?: Record<string, Source>; dropAnnots?: string[]; author?: string; stamps?: PageStamp[]; fileName?: string; outline?: Bookmark[] | null; labels?: LabelRange[] | null };
export { editsFrom, preparePassword, passwordChanged, composedLetters } from "./model.ts";

export type { FormField } from "./form.ts";
export type PdfInfo = {
  pages: { box: Box; rotate: number }[]; fields: FormField[];
  producer: string; ours: boolean;   // ours = last written by the OS (so not "imported")
  comments: Comment[]; outline: Bookmark[]; labels: LabelRange[];
  encrypted: boolean; xfa: boolean; xfaOnly: boolean; scripts: boolean; scripted: string[]; // scripted: fields worked out by scripts the OS doesn't run
};

/** Why a PDF couldn't be opened for editing: "password" (wrong or missing), "locked" (protection this can't undo), "broken". */
export class PdfError extends Error {
  code: "password" | "locked" | "broken";
  constructor(code: PdfError["code"], message: string) { super(message); this.code = code; this.name = "PdfError"; }
}

// ── Opening ──────────────────────────────────────────────
const N = (s: string) => PDFName.of(s);
type Opened = { doc: PDFDocument; encrypted: boolean };
async function open(bytes: Uint8Array, password?: string): Promise<Opened> {
  let doc: PDFDocument;
  try { doc = await PDFDocument.load(bytes, { password: password ?? "", updateMetadata: false, preserveXFA: true }); }
  catch (e: any) {
    passOn(e);
    const msg = String(e?.message ?? e);
    if (/password incorrect|needs password/i.test(msg)) throw new PdfError("password", password ? "That password didn't open it." : "This PDF needs a password.");
    if (/encrypt/i.test(msg)) throw new PdfError("locked", "This PDF is protected in a way that can't be edited here.");
    throw new PdfError("broken", `This PDF can't be read for editing (${msg.slice(0, 140)}).`);
  }
  // a decrypted file is saved without its protection: drop the old Encrypt dictionary so nothing points at it
  let encrypted = false;
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.lookup(N("Filter")) === N("Standard") && obj.has(N("O")) && obj.has(N("U"))) { doc.context.delete(ref); encrypted = true; }
  }
  if (doc.isEncrypted) throw new PdfError("locked", "This PDF is protected in a way that can't be edited here.");
  return { doc, encrypted };
}
/** A copy of a PDF the viewer (pdf.js) can't read, written again by pdf-lib, which reads a file object by object and
 *  so doesn't need its cross-reference table: one that's missing, wrong or cut off (a damaged download, a file a
 *  mail gateway truncated) comes out whole. For viewing only: saves still start from the file itself, which pdf-lib
 *  reads the same way. Null when pdf-lib can't read it either (or it's protected: the viewer asks for that first). */
export async function repairForView(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true } as never);
    if (doc.isEncrypted || !doc.getPageCount()) return null;
    return await doc.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false });
  } catch (e) { passOn(e); return null; }
}
/** A PDF opened with pdf-lib for changing (its protection, if the password opened it, already taken off). */
export const openDoc = async (bytes: Uint8Array, password?: string) => (await open(bytes, password)).doc;
const acroForm = (doc: PDFDocument) => doc.catalog.lookupMaybe(N("AcroForm"), PDFDict);
const hasFields = (doc: PDFDocument) => { const f = acroForm(doc)?.lookup(N("Fields")); return f instanceof PDFArray && f.size() > 0; };
const text = (o: unknown) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : o instanceof PDFStream ? new TextDecoder("latin1").decode(decodePDFRawStream(o as PDFRawStream).decode()) : "");

function pageOfAnnot(doc: PDFDocument): (ref: PDFRef | undefined, p: PDFRef | undefined) => number {
  const pages = doc.getPages(), byAnnot = new Map<string, number>(), byPage = new Map<string, number>();
  pages.forEach((p, i) => {
    byPage.set(p.ref.toString(), i);
    const annots = p.node.Annots();
    for (let k = 0; annots && k < annots.size(); k++) { const r = annots.get(k); if (r instanceof PDFRef) byAnnot.set(r.toString(), i); }
  });
  return (ref, p) => (ref && byAnnot.get(ref.toString())) ?? (p && byPage.get(p.toString())) ?? -1;
}
const boxOf = (p: PDFPage): Box => { const c = p.getCropBox(), m = p.getMediaBox(); const x0 = Math.max(c.x, m.x), y0 = Math.max(c.y, m.y), x1 = Math.min(c.x + c.width, m.x + m.width), y1 = Math.min(c.y + c.height, m.y + m.height); return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : [m.x, m.y, m.x + m.width, m.y + m.height]; };

/** What the editor needs to know about a PDF before anything is changed: its pages, its form, who wrote it. */
export async function inspect(bytes: Uint8Array, password?: string): Promise<PdfInfo> {
  const { doc, encrypted } = await open(bytes, password);
  const form = acroForm(doc), producer = (() => { try { return doc.getProducer() ?? ""; } catch { return ""; } })();
  const names = doc.catalog.lookupMaybe(N("Names"), PDFDict), fields = scanForm(doc).fields;
  return {
    pages: doc.getPages().map((p) => ({ box: boxOf(p), rotate: norm(p.getRotation().angle) })),
    fields, comments: readComments(doc), outline: (() => { try { return toBookmarks(readOutline(doc)); } catch { return []; } })(), labels: readLabels(doc), producer, ours: isOurs(producer), encrypted,
    xfa: !!form?.has(N("XFA")), xfaOnly: !!form?.has(N("XFA")) && !fields.length,
    scripted: fields.filter((f) => f.scripted?.length).map((f) => f.name),
    scripts: !!names?.has(N("JavaScript")) || !!doc.catalog.lookupMaybe(N("AA"), PDFDict),
  };
}
const bare = (n: number): PageRef[] => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, src: "base", index: i, rot: 0, box: [0, 0, 0, 0] as Box, rotate: 0 }));

// ── Form values: form.ts (values, calculated fields, appearances) ──
export { MULTILINE_SIZE } from "./form.ts";

// ── Pages, in place ──────────────────────────────────────
const INHERITED = ["Resources", "MediaBox", "CropBox", "Rotate"];
async function arrange(doc: PDFDocument, refs: PageRef[], sources: Record<string, Source>, notes?: string[], name?: string): Promise<PDFPage[]> {
  const base = doc.getPages();
  if (refs.length === base.length && refs.every((r, i) => r.src === "base" && r.index === i)) return base;
  if (!refs.length) throw new Error("A PDF needs at least one page.");
  const used = new Set<number>(), incoming = refs.some((r) => r.src !== "base" && r.src !== "blank");
  for (const r of refs) if (r.src === "base") {
    if (r.index < 0 || r.index >= base.length) throw new Error(`There is no page ${r.index + 1} in this PDF.`);
    if (used.has(r.index)) throw new Error("A page can only be in the PDF once.");
    used.add(r.index);
  }
  // (round 28) when pages come in and this file has scripts of its own, that's said, as for every file going in (the
  // file as it is, as every other file's are counted)
  if (incoming && notes) { const n = customScripts(doc); if (n) notes.push(scriptNote(name ?? "This file", n)); }
  // fields that lived only on pages being deleted go with them
  if (hasFields(doc) && used.size < base.length) {
    const where = pageOfAnnot(doc), form = doc.getForm();
    for (const f of form.getFields()) {
      const on = f.acroField.getWidgets().map((w) => where(doc.context.getObjectRef(w.dict), w.P()));
      if (on.length && on.every((i) => i >= 0 && !used.has(i))) { try { form.removeField(f as PDFField); } catch { /* left behind, harmless */ } }
    }
  }
  // (rounds 26 to 29) then, before anything comes in, the file's own actions name only what it still has, read from the
  // pages that stay (an entry naming a field that went with its page taken out; a deleted field's name as words stays
  // held, so a field coming in by that name takes another), and its Clear all pinned to its own form when pages come in
  const keep = base.filter((_, i) => used.has(i)).map((p) => p.node as PDFDict);
  const reserved = incoming || used.size < base.length ? pinOwnForm(doc, { keep, pin: incoming }) : undefined;
  // pages from other PDFs: copied once per source (shared fonts and images stay shared); their fields are adopted
  // into this form once the pages are in place
  const copies = new Map<PageRef, PDFPage>(), adopt: { pages: PDFPage[]; from: PDFDocument; srcPages: number[]; name?: string }[] = [];
  for (const src of new Set(refs.filter((r) => r.src !== "base" && r.src !== "blank").map((r) => r.src))) {
    const s = sources[src];
    if (!s) throw new Error("A PDF these pages came from is no longer loaded.");
    const other = (await open(s.bytes, s.password)).doc, want = refs.filter((r) => r.src === src);
    const rounds: number[] = [], made = await copyIn(doc, other, want.map((r) => r.index), rounds);
    want.forEach((r, i) => copies.set(r, made[i]));
    const srcPages = byCopy(want.map((r) => r.index), rounds);
    byCopy(made, rounds).forEach((pages, k) => adopt.push({ pages, from: other, srcPages: srcPages[k], name: s.name })); // (round 25: a page brought in twice is two copies, each its own fields and calculations)
  }
  // what a page inherits from the tree above it has to travel with it
  for (const i of used) for (const k of INHERITED) { const node = base[i].node; if (!node.get(N(k))) { const v = node.getInheritableAttribute(N(k)); if (v) node.set(N(k), v); } }
  for (let i = base.length - 1; i >= 0; i--) { doc.removePage(i); if (used.has(i)) doc.context.assign(base[i].ref, base[i].node); } // removePage forgets the page object; a page being moved is kept
  const out = refs.map((r, i) => {
    if (r.src === "base") return doc.insertPage(i, base[r.index]);
    if (r.src === "blank") return doc.insertPage(i, [Math.max(1, r.box[2] - r.box[0]), Math.max(1, r.box[3] - r.box[1])]);
    return doc.insertPage(i, copies.get(r)!);
  });
  for (const a of adopt) bringCopy(doc, a.pages, a.from, { srcPages: a.srcPages, reserved, notes, name: a.name }); // (round 28: its links and scripts too, form or not)
  return out;
}

// ── Drawing what was placed ──────────────────────────────
const FONT: Record<FontName, StandardFonts> = { Helvetica: StandardFonts.Helvetica, Times: StandardFonts.TimesRoman, Courier: StandardFonts.Courier };
export const color = (hex: string) => { const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i); return m ? rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255) : rgb(0, 0, 0); };
export const HIGHLIGHT_OPACITY = 0.45;
type Res = { doc: PDFDocument; fonts: Map<FontName, { font: PDFFont; set: Set<number> }>; images: Map<string, PDFImage>; data: Record<string, ImageData> };

async function fontFor(res: Res, name: FontName) {
  let f = res.fonts.get(name);
  if (!f) { const font = await res.doc.embedFont(FONT[name] ?? StandardFonts.Helvetica); f = { font, set: new Set(font.getCharacterSet()) }; res.fonts.set(name, f); }
  return f;
}
const writable = (set: Set<number>, s: string) => Array.from(s.replace(/\t/g, "    ")).map((ch) => (set.has(ch.codePointAt(0)!) ? ch : "?")).join("");

async function drawText(page: PDFPage, o: TextObj, res: Res) {
  const { font, set } = await fontFor(res, o.font), m = objMatrix(o), opts = { size: o.size, font, color: color(o.color), rotate: degrees(o.rot) };
  if (o.comb) { // one character per cell, centred in it
    const cell = (o.w ?? 120) / o.comb, [, v] = baseline(o, 0);
    combCells(o).forEach((ch, i) => {
      const c = writable(set, ch);
      if (!c.trim()) return;
      const [x, y] = at(m, i * cell + (cell - font.widthOfTextAtSize(c, o.size)) / 2, v);
      page.drawText(c, { ...opts, x, y });
    });
    return;
  }
  textLines(o).forEach((line, i) => {
    const s = writable(set, line);
    if (!s.trim()) return;
    const [u, v] = baseline(o, i), [x, y] = at(m, u, v);
    page.drawText(s, { ...opts, x, y });
  });
}
async function draw(page: PDFPage, o: Obj, res: Res) {
  if (o.type === "mark") {
    const hl = o.kind === "highlight";
    for (const r of o.rects) page.drawRectangle({ x: r[0], y: r[1], width: r[2], height: r[3], color: color(o.color), ...(hl ? { opacity: HIGHLIGHT_OPACITY, blendMode: BlendMode.Multiply } : {}) });
  } else if (o.type === "ink") {
    const d = inkPath(o, true);
    if (d) page.drawSvgPath(d, { x: 0, y: 0, color: color(o.color), borderWidth: 0, ...(o.tool === "highlighter" ? { opacity: HIGHLIGHT_OPACITY, blendMode: BlendMode.Multiply } : {}) });
  } else if (o.type === "text") await drawText(page, o, res);
  else if (o.type === "stamp") {
    const m = objMatrix(o), c = color(o.color), p = (u: number, v: number) => { const [x, y] = at(m, u * o.w, v * o.h); return { x, y }; };
    const thick = Math.max(0.8, Math.min(o.w, o.h) * 0.13), line = (a: [number, number], b: [number, number], t = thick) => page.drawLine({ start: p(...a), end: p(...b), thickness: t, color: c, lineCap: LineCapStyle.Round });
    if (o.kind === "check") { line([0.12, 0.5], [0.4, 0.16]); line([0.4, 0.16], [0.9, 0.88]); }
    else if (o.kind === "cross") { line([0.14, 0.14], [0.86, 0.86]); line([0.14, 0.86], [0.86, 0.14]); }
    else if (o.kind === "line") line([0, 0.5], [1, 0.5], Math.max(0.6, Math.min(2.5, o.h * 0.15)));
    else { const ctr = p(0.5, 0.5); page.drawEllipse({ x: ctr.x, y: ctr.y, xScale: o.w / 2, yScale: o.h / 2, color: c, rotate: degrees(o.rot) }); }
  } else if (o.type === "image") {
    let img = res.images.get(o.image);
    if (!img) {
      const d = res.data[o.image];
      if (!d) return;
      img = d.type === "jpeg" ? await res.doc.embedJpg(d.bytes) : await res.doc.embedPng(d.bytes);
      res.images.set(o.image, img);
    }
    page.drawImage(img, { x: o.x, y: o.y, width: o.w, height: o.h, rotate: degrees(o.rot) });
  }
}

/** A line of the page's text changed: its glyphs taken out, then the new words in its own font if it can, else the
 *  closest standard font at the same size, slope and colour. */
async function rewriteLine(doc: PDFDocument, page: PDFPage, te: TextEditObj, res: Res) {
  await removeTextUnder(doc, page, [te.rect]);
  if (!te.text) return;
  const own = te.reuse ? reusable(doc, page, te, te.text) : null;
  page.node.normalize();
  if (own) { page.node.addContentStream(doc.context.register(doc.context.flateStream(inOwnFont(own, te, te.text)))); return; }
  const name: StandardFonts = te.font === "Times" ? (te.bold && te.italic ? StandardFonts.TimesRomanBoldItalic : te.bold ? StandardFonts.TimesRomanBold : te.italic ? StandardFonts.TimesRomanItalic : StandardFonts.TimesRoman)
    : te.font === "Courier" ? (te.bold && te.italic ? StandardFonts.CourierBoldOblique : te.bold ? StandardFonts.CourierBold : te.italic ? StandardFonts.CourierOblique : StandardFonts.Courier)
    : te.bold && te.italic ? StandardFonts.HelveticaBoldOblique : te.bold ? StandardFonts.HelveticaBold : te.italic ? StandardFonts.HelveticaOblique : StandardFonts.Helvetica;
  const font = await doc.embedFont(name), set = new Set(font.getCharacterSet()), t = te.trm;
  page.drawText(writable(set, te.text), { x: t[4], y: t[5], size: Math.hypot(t[2], t[3]), font, color: color(te.color), rotate: degrees((Math.atan2(t[1], t[0]) * 180) / Math.PI) });
  void res;
}

/** Page numbers, headers and footers, Bates numbers and watermarks, drawn on the pages they're for. Each is marked as
 *  a pagination artifact (§14.8.2.2), so screen readers and text reflow skip it, as they do Acrobat's. */
async function drawStamps(doc: PDFDocument, pages: PDFPage[], refs: PageRef[], edits: Edits, res: Res) {
  const total = refs.length;
  for (const st of edits.stamps!) {
    const on = stampPages(st, total), bold = !!st.bold;
    const fname: StandardFonts = st.font === "Times" ? (bold ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman) : st.font === "Courier" ? (bold ? StandardFonts.CourierBold : StandardFonts.Courier) : bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
    const font = await doc.embedFont(fname), set = new Set(font.getCharacterSet());
    let img: PDFImage | null = null;
    if (st.kind === "picture") {
      const d = st.image ? res.data[st.image] : undefined;
      if (!d) continue;
      img = res.images.get(st.image!) ?? (d.type === "jpeg" ? await doc.embedJpg(d.bytes) : await doc.embedPng(d.bytes));
      res.images.set(st.image!, img);
    }
    on.forEach((pi, k) => {
      const page = pages[pi];
      if (!page) return;
      const box = boxOf(page), turn = norm(page.getRotation().angle);
      page.node.normalize();
      page.pushOperators(beginMarkedContent("Artifact"));
      if (img) {
        const [W] = viewSize(box, turn, 1), w = W * Math.max(0.05, Math.min(1, st.scale ?? 0.5)), h = (w * img.height) / img.width, p = stampPlace(st, box, turn, w, h);
        page.drawImage(img, { x: p.x, y: p.y, width: w, height: h, rotate: degrees(p.rot), opacity: st.opacity });
      } else {
        const t = writable(set, stampText(st, pi + 1, total, k, edits.fileName ?? "")), w = font.widthOfTextAtSize(t, st.size), p = stampPlace(st, box, turn, w);
        page.drawText(t, { x: p.x, y: p.y, size: st.size, font, color: color(st.color), rotate: degrees(p.rot), opacity: st.opacity });
      }
      page.pushOperators(endMarkedContent());
    });
  }
}
/** An empty signature field that had a drawn signature placed in its box is used up: the picture is the signature now,
 *  and a reader shouldn't keep asking for one on top of it. (Signing digitally is a separate thing: see signapi.ts.) */
function useSignatureFields(doc: PDFDocument, edits: Edits) {
  const sigs = edits.objects.filter((o) => o.type === "image" && o.sig);
  if (!sigs.length) return;
  const where = pageOfAnnot(doc), form = doc.getForm(), baseOf = (id: string) => { const r = (edits.pages ?? bare(doc.getPageCount())).find((p) => p.id === id); return r?.src === "base" ? r.index : -1; };
  for (const f of form.getFields()) {
    if (!(f instanceof PDFSignature) || f.acroField.dict.get(N("V"))) continue;
    const hit = f.acroField.getWidgets().some((w) => {
      const r = w.getRectangle(), page = where(doc.context.getObjectRef(w.dict), w.P());
      return sigs.some((o) => { if (o.type !== "image" || baseOf(o.page) !== page) return false; const [x, y] = at(objMatrix(o), o.w / 2, o.h / 2); return x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height; });
    });
    if (hit) { try { form.removeField(f as PDFField); } catch { /* it stays an empty field */ } }
  }
}

/** Take the digital signatures out (a changed copy can't keep them: they'd only say "changed after signing"). */
export function dropSignatures(doc: PDFDocument): boolean {
  let had = false;
  if (hasFields(doc)) {
    const form = doc.getForm();
    for (const f of form.getFields()) {
      const v = f instanceof PDFSignature ? f.acroField.dict.get(N("V")) : undefined;
      if (!v) continue;
      had = true;
      if (v instanceof PDFRef) doc.context.delete(v);
      try { form.removeField(f as PDFField); } catch { f.acroField.dict.delete(N("V")); }
    }
    acroForm(doc)?.delete(N("SigFlags"));
  }
  doc.catalog.delete(N("Perms"));
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) if (obj instanceof PDFDict && obj.has(N("ByteRange")) && obj.has(N("Contents"))) { doc.context.delete(ref); had = true; }
  return had;
}

/** A signed file changed without touching what was signed: opened for an incremental update (§7.5.6), so the save
 *  appends the changes and the signature still covers its revision, the way Acrobat saves a signed form. Null when the
 *  file isn't signed, is protected, or the edits rearrange its pages (that can't be appended: it's rewritten). */
async function appendable(bytes: Uint8Array, edits: Edits): Promise<PDFDocument | null> {
  let doc: PDFDocument;
  try { doc = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true, forIncrementalUpdate: true } as never); } catch (e) { passOn(e); return null; }
  if (doc.isEncrypted || !doc.context.snapshot || !doc.context.pdfFileDetails?.prevStartXRef) return null;
  const n = doc.getPageCount(), refs = edits.pages;
  if (refs && !(refs.length === n && refs.every((r, i) => r.src === "base" && r.index === i))) return null;
  return doc;
}
/** (round 30) Why a signed file's changes can't go after its signatures, in a sentence. */
export function signedRewrite(edits: Edits, count: number): string {
  if (edits.flattenForm) return "Flattening the form of a signed PDF takes its signatures out.";
  const refs = edits.pages;
  if (refs && !(refs.length === count && refs.every((r, i) => r.src === "base" && r.index === i))) return "Moving, adding or deleting pages of a signed PDF breaks its signatures.";
  return "This signed PDF can't take changes after its signatures here (it's protected, or its structure can't be added to).";
}
/** Whether the edits make a signed file need writing whole (round 30: Flatten, or its pages moved, added or deleted). */
export const rewrites = (edits: Pick<Edits, "flattenForm" | "pages">, count: number) => !!edits.flattenForm || !!(edits.pages && !(edits.pages.length === count && edits.pages.every((r, i) => r.src === "base" && r.index === i)));
/** Whether the file holds a signature dictionary (§12.8.1: /ByteRange with /Contents), read through the parser, so
 *  /Byte#52ange is /ByteRange (round 15: never a search for one spelling of its bytes). A field's /V written straight
 *  into it counts too. */
export function signedIn(doc: PDFDocument): boolean {
  const isSig = (o: PDFObject | undefined) => o instanceof PDFDict && o.has(N("ByteRange")) && o.has(N("Contents"));
  for (const [, o] of doc.context.enumerateIndirectObjects()) if (isSig(o) || (o instanceof PDFDict && isSig(o.get(N("V"))))) return true;
  return false;
}

/** Why a form can't be flattened: fields whose values no font in it can write, which nothing here could draw. */
export const unflattenable = (names: string[], why: Map<string, Unflat> = new Map()) => `${unflatWhy(names, why)}, so flattening would lose what ${names.length === 1 ? "it shows" : "they show"}. Nothing was saved. Save without flattening (the field${names.length === 1 ? " keeps its value" : "s keep their values"}), shorten what doesn't fit or set its text size to auto, or flatten it in the editor in a browser.`;

// ── Find fields (findfields.ts) ──────────────────────────
/** Where a flat PDF asks to be filled in, page by page (a scanned page read from its pixels by pdf.js). */
export async function findFields(bytes: Uint8Array, opts: { password?: string } = {}): Promise<Found[]> {
  const { doc } = await open(bytes, opts.password);
  return findIn(doc, { bytes, password: opts.password, reader: (await import("./pdfread.ts")).pdfjsReader });
}
/** A place to make a field of, and what's written in it already (typed into a suggestion in the editor). */
export type ToMake = Found & { value?: string | boolean };
/** The fillable copy: the file as it is on screen (`edits`, if any, put in first; what was typed into the suggestions
 *  left out of them, since it becomes the fields' values), with a real form field at every place in `list` (named
 *  from its label, unique, its label its tooltip) holding what was typed there. A new file's bytes: never over the
 *  original. A signed PDF is refused (making fields would break its signature). Never signed, never flattened. */
export async function makeFillable(bytes: Uint8Array, edits: Edits | null, list: ToMake[], opts: { password?: string } = {}): Promise<{ bytes: Uint8Array; fields: Made[]; refused: { name: string; why: string }[] }> {
  const opened = (await open(bytes, opts.password)).doc;
  if (signedIn(opened)) throw Object.assign(new Error("This PDF is digitally signed: making it fillable would break the signature. Ask for an unsigned copy."), { code: 409 });
  const doc = edits ? (await open(await applyEdits(bytes, edits, { password: opts.password }))).doc : opened;
  const fields = addFields(doc, list), values: Record<string, FieldValue> = {};
  list.forEach((f, i) => { if (typeof f.value === "string" ? f.value !== "" : f.value === true) values[fields[i].name] = f.kind === "check" ? true : f.value as string; });
  const paint = getCodec().drawText, r = fillForm(doc, values, { strict: false, paint });
  freshAppearances(doc, { paint }); // (every new field drawn by the one generator: empty ones too)
  doc.setProducer(PRODUCER); doc.setModificationDate(new Date());
  return { bytes: await saveTidy(doc), fields, refused: r.refused };
}

/** The bytes a printout is made from (round 19): the file with its edits, its form gone through the one flatten
 *  pipeline (prepareForFlatten: totals worked out, every field drawn fresh and measured) and drawn into its pages,
 *  so paper shows what a flattened copy would. A field that can't go into the page whole stays a field, printed as
 *  it shows, and `cut` says which. A signed PDF is printed as it is (with its edits, if any, as they'd be saved):
 *  its form isn't worked out again under its signature; one with edits it can't be saved with (Flatten, pages moved,
 *  added or deleted: an unsigned copy's, round 30) is printed as any file is. */
export async function forPrint(bytes: Uint8Array, edits: Edits | null, opts: { password?: string } = {}): Promise<{ bytes: Uint8Array; cut: string }> {
  const opened = (await open(bytes, opts.password)).doc;
  if (signedIn(opened) && !(edits && rewrites(edits, opened.getPageCount()))) return { bytes: edits ? await applyEdits(bytes, edits, opts) : bytes, cut: "" }; // (round 30: edits a signed file can't be saved with, on screen in a copy to be, print as any file's do)
  const print = { cut: "" };
  const out = await applyEdits(bytes, edits ?? { pages: null, objects: [], form: {} }, { ...opts, print });
  return { bytes: out, cut: print.cut };
}
/** The save's form and page steps, in its order (round 21: the editor's display and the helper panel's preview run
 *  exactly these, on a copy): the values put in (before the pages are arranged, so a button named by its place is the
 *  one the screen meant), empty signature fields under a placed signature taken out, the pages arranged (fields that
 *  lived only on pages being deleted go with them), and (round 22) when pages were deleted, moved or brought in, every
 *  total worked out again from the fields that are left, as Acrobat's rule gives it from them (round 18: with or
 *  without a value typed, so a stale total never goes out); then every field drawn as it shows (form.ts, the one
 *  generator). What a field won't take is left out and reported; a save refuses the lot. */
async function prepare(doc: PDFDocument, edits: Edits, paint: TextPainter | undefined, incremental = false): Promise<{ refs: PageRef[]; pages: PDFPage[]; refused: { name: string; why: string }[]; opened: FormOpened }> {
  const form = hasFields(doc), count = doc.getPageCount(), opened = openedState(doc);
  // (countersigning review) a signed file appended to: only the fields whose values this save changes are drawn
  // again; a field nobody changed keeps the appearance it was signed with (a script's ***-**-6789 stays so)
  const was = incremental && form ? fieldState(doc) : null;
  let refused: { name: string; why: string }[] = [];
  if (form) refused = fillForm(doc, edits.form ?? {}, { strict: false, paint }).refused;
  if (form) useSignatureFields(doc, edits);
  const refs = edits.pages ?? bare(count), same = refs.length === count && refs.every((r, i) => r.src === "base" && r.index === i);
  // (round 22) a button known only by its place among its field's widgets (one with no appearance: Choice1, Choice2…)
  // keeps the state it has now when a deleted page takes widgets before it out of its field; a radio group whose button
  // that was on goes with its page has none on (never another turned on in its place)
  const kept = form && !same ? keepButtonStates(doc, new Set(Array.from({ length: count }, (_, i) => i).filter((i) => !refs.some((r) => r.src === "base" && r.index === i)))) : () => {};
  const pages = await arrange(doc, refs, edits.sources ?? {});
  kept();
  if (!same && hasFields(doc)) fillForm(doc, {}, { strict: false, paint });
  const only = was ? new Set([...fieldState(doc)].filter(([k, v]) => was.get(k) !== v).map(([k]) => k)) : undefined;
  if (hasFields(doc)) freshAppearances(doc, { paint, opened, only }); // every field shows its value in every reader: drawn when it has no appearance, NeedAppearances asks, or what it shows isn't what its value is drawn as (round 22: its text and colour; round 23: judged by the form as it was opened)
  return { refs, pages, refused, opened };
}
/** The form as a save would leave it (round 21): the save's own steps run on a copy of the file (`prepare`, and round
 *  22: a flattening save's own last step too, `prepareForFlatten`, so with Flatten on the screen shows what's drawn into
 *  the pages), then every field read back, hidden ones too: its value as stored, which buttons are on, and how it shows
 *  (the text and colour its appearance is drawn with). What a field won't take (a save would refuse it) and the fields
 *  deleted pages take with them are named. The editor's display and the helper panel's preview are read from this. */
export async function formResult(bytes: Uint8Array, edits: Edits, opts: { password?: string } = {}): Promise<FormResult> {
  return (await prepared(bytes, edits, opts.password)).result;
}
type Prepared = { doc: PDFDocument; count: number; pristine: Map<string, FormField>; order: FormField[]; had: Set<string>; nodes: Map<string, FormNode>; result: FormResult; opened: FormOpened };
/** The copy made whole: opened, the form as the file has it noted (every field, `pristine`, untouched), the save's
 *  steps run, and every field read back. */
async function prepared(bytes: Uint8Array, edits: Edits, password?: string): Promise<Prepared> {
  const { doc } = await open(bytes, password), paint = getCodec().drawText, scan0 = scanForm(doc);
  const pristine = new Map([...scan0.nodes].map(([k, n]) => [k, structuredClone(n.field)])), order = scan0.fields.map((f) => pristine.get(f.name)!);
  const had = new Set(scan0.nodes.keys()), count = doc.getPageCount(), { refused, opened } = await prepare(doc, edits, paint, signedIn(doc) && !rewrites(edits, doc.getPageCount()));
  if (edits.flattenForm && hasFields(doc)) prepareForFlatten(doc, { via: "view", paint });
  const scan = scanForm(doc);
  return { doc, count, pristine, order, had, nodes: scan.nodes, result: readForm(doc, scan.nodes, had, refused), opened };
}
const needsAppearances = (doc: PDFDocument) => { const na = acroForm(doc)?.lookup(N("NeedAppearances")); return na instanceof PDFBool && na.asBoolean(); };
/** What the form holds for every field at once (round 23): NeedAppearances (every text field drawn again), the default
 *  appearance and the default resources' names (the fonts an appearance with no resources of its own is read with). A
 *  change that alters it changes how fields it never wrote are drawn or read, so the kept copy is made whole again. */
function formWide(doc: PDFDocument): string {
  const f = acroForm(doc);
  if (!f) return "";
  const dr = f.lookup(N("DR")), sub = (o: PDFObject | undefined) => (o instanceof PDFDict ? o.keys().map((k) => k.decodeText()).sort() : String(o));
  return JSON.stringify([needsAppearances(doc), text(f.lookup(N("DA"))), dr instanceof PDFDict ? dr.keys().map((k) => [k.decodeText(), sub(dr.lookup(k))]).sort() : String(dr)]);
}
/** Every field of a prepared copy, read back (hidden ones too), with how it shows (form.ts nodeLook). */
function readForm(doc: PDFDocument, nodes: Map<string, FormNode>, had: Set<string>, refused: { name: string; why: string }[]): FormResult {
  const fields: FormResult["fields"] = {};
  for (const n of nodes.values()) put(fields, n.name, { field: n.field, look: nodeLook(doc, n) });
  return { fields, refused, gone: [...had].filter((n) => !hasOwn(fields, n)) };
}

// ── The editor's display, kept warm (round 22) ───────────
// The display is formResult after every change, and it has to keep up with typing: a 1,000-field form took 300 ms a
// run (open the file, put every value in, draw every field), so the copy is made once per opening and kept here (in
// the worker), and a change writes only what it changes: planFill (the save's own rule) is worked out against the
// file's own form for the values on screen now, and the copy gets the values whose writing changed and the totals whose
// worked-out value changed, each drawn again; then it's read back. When the change can't be made that way exactly
// (pages deleted, moved or brought in, Flatten on, a placed signature, a field that would go back to the file's own
// state, a different password) the copy is made whole again. `test/office-pdf-formlive.test.ts` holds the kept copy to
// formResult over random forms and random sequences of edits. Every answer carries the generation (`gen`) it was
// worked out for; requests for one opening are worked out one at a time, in order, and one already overtaken by a newer
// generation isn't worked out at all (the editor shows only the answer for its latest change).
type Live = { bytes: Uint8Array; password?: string; at: number; latest: number; queue: Promise<unknown>; made: (Prepared & { shape: string; targets: Map<string, string>; saved: Map<string, Snap> }) | null };
/** A field as the copy had it before it was first written here (its own dictionary, every widget's, their appearance
 *  dictionaries): what everything a write or a drawing touches goes back to when the save wouldn't write it any more
 *  (typed back to the file's own value, emptied, a value it turns down). */
type Snap = [PDFDict, [PDFName, PDFObject][]][];
const snapOf = (n: FormNode): Snap => {
  const out: Snap = [], take = (d: PDFDict | undefined) => { if (d && !out.some(([x]) => x === d)) out.push([d, d.entries()]); };
  take(n.dict);
  const dict = (o: PDFObject | undefined) => (o instanceof PDFDict ? o : undefined);
  for (const w of n.all) { take(w); const ap = dict(w.lookup(N("AP"))); take(ap); take(dict(ap?.lookup(N("N")))); take(dict(ap?.lookup(N("D")))); }
  return out;
};
const restore = (s: Snap) => { for (const [d, entries] of s) { for (const k of d.keys()) d.delete(k); for (const [k, v] of entries) d.set(k, v); } };
const LIVE = new Map<string, Live>(), LIVE_MAX = 2;
export type LiveAnswer = { gen: number; res: FormResult | null; need?: "bytes"; how?: "whole" | "changed" | "same" | "overtaken"; why?: string; ms?: number };
/** The form as a save of `edits` would leave it, for the opening `key` (the editor's display). The first call for an
 *  opening (or one the worker no longer holds) is answered `need: "bytes"`: call again with the file's bytes. */
export async function formLive(key: string, gen: number, edits: Edits, opts: { password?: string; bytes?: Uint8Array } = {}): Promise<LiveAnswer> {
  let s = LIVE.get(key);
  if (!s && !opts.bytes) return { gen, res: null, need: "bytes" };
  if (!s) {
    s = { bytes: opts.bytes!, password: opts.password, at: 0, latest: 0, queue: Promise.resolve(), made: null };
    LIVE.set(key, s);
    for (const [k] of [...LIVE].sort((a, b) => a[1].at - b[1].at)) if (LIVE.size > LIVE_MAX && k !== key) LIVE.delete(k);
  }
  const live = s;
  live.at = Date.now(); live.latest = Math.max(live.latest, gen);
  const run = live.queue.then(async (): Promise<LiveAnswer> => { if (gen < live.latest) return { gen, res: null, how: "overtaken" }; const t0 = performance.now(), r = await liveStep(live, edits); return { gen, ...r, ms: performance.now() - t0 }; });
  live.queue = run.catch(() => undefined);
  return run;
}
/** Forget an opening's kept copy (the editor closed it, or opened it again). */
export async function formLiveDrop(key: string): Promise<void> { LIVE.delete(key); }

const sameRefs = (refs: PageRef[] | null, count: number) => !refs || (refs.length === count && refs.every((r, i) => r.src === "base" && r.index === i));
/** Everything a change can differ in besides the values (if it does, the copy is made whole again). */
const shapeOf = (e: Edits) => JSON.stringify([e.pages, e.objects.filter((o) => o.type === "image" && o.sig), Object.keys(e.sources ?? {}), !!e.flattenForm]);
/** What a plan writes into a field, as one string per field (a value and its button, or a total). */
const targetsOf = (p: FillPlan) => new Map<string, string>([...p.writes.map((w) => [w.name, JSON.stringify(["v", w.ok, w.widget ?? null])] as [string, string]), ...p.calcs.map((c) => [c.name, JSON.stringify(["c", c.v])] as [string, string])]);

async function liveStep(s: Live, edits: Edits): Promise<{ res: FormResult; how: "whole" | "changed" | "same"; why?: string }> {
  const shape = shapeOf(edits), form = edits.form ?? {}, m = s.made;
  const whole = async (why: string) => {
    const p = await prepared(s.bytes, edits, s.password);
    s.made = { ...p, shape, targets: targetsOf(planFill(p.pristine, p.order, form, { strict: false })), saved: new Map() };
    return { res: p.result, how: "whole" as const, why };
  };
  if (!m) return whole("first");
  if (m.shape !== shape || edits.flattenForm || !sameRefs(edits.pages, m.count) || !hasFields(m.doc)) return whole(m.shape !== shape ? "shape" : "pages or flatten"); // (pages as the file has them: the copy's own count may be after a deletion)
  const plan = planFill(m.pristine, m.order, form, { strict: false }), targets = targetsOf(plan);
  // a field the copy wrote that the save wouldn't write now goes back to the state the copy had it in before it was
  // first written here (one the copy was made with written can't: made whole again)
  const back = [...m.targets.keys()].filter((k) => !targets.has(k));
  if (back.some((k) => !m.saved.has(k))) return whole("back");
  const changed = new Set([...targets].filter(([k, v]) => m.targets.get(k) !== v).map(([k]) => k));
  if ([...changed].some((k) => !m.nodes.has(k))) return whole("missing");
  if (!changed.size && !back.length) { m.result = { ...m.result, refused: plan.refused }; return { res: m.result, how: "same" }; }
  for (const k of back) restore(m.saved.get(k)!);
  for (const k of changed) if (!m.targets.has(k) && !m.saved.has(k)) m.saved.set(k, snapOf(m.nodes.get(k)!));
  const paint = getCodec().drawText, wide = formWide(m.doc);
  // each field written as a save writes it into the file's own form: a radio value named by its state picks the button
  // the file had picked (not the one this copy picked last), exactly as the save's fillForm sees it
  for (const w of plan.writes) if (changed.has(w.name)) { const n = m.nodes.get(w.name)!, f0 = m.pristine.get(w.name)!; if (f0.type === "radio") n.field.picked = f0.picked; }
  applyPlan(m.doc, m.nodes, { writes: plan.writes.filter((w) => changed.has(w.name)), calcs: plan.calcs.filter((c) => changed.has(c.name)) }, { paint });
  freshAppearances(m.doc, { paint, nodes: m.nodes, only: changed, opened: m.opened });
  // (round 23) what's written may change what the form holds for every field (NeedAppearances, a font put in its
  // default resources): then every field it touches is drawn or read differently, and the copy is made whole again
  if (formWide(m.doc) !== wide) return whole("form-wide");
  m.targets = targets;
  m.nodes = scanForm(m.doc).nodes;
  m.result = readForm(m.doc, m.nodes, m.had, plan.refused);
  return { res: m.result, how: "changed" };
}
/** A fill worked out by the save itself (round 21; the helper panel's preview IS the change): the form as a save would
 *  leave it now (`edits`, the editor's pending values and page edits), each value checked as pdf.fill checks it against
 *  that, then the save's steps run again with the fill put in the way the editor puts it in (`fillInto`), and each
 *  field read from both: what it shows before and after (text and colour), every total that changes, a value a save
 *  would refuse (a fill's: refused; one already on screen: the fill blocked, since a save keeps none of it), a field
 *  whose page is being deleted. A signed PDF is refused: the helper never fills one. */
export async function previewFill(bytes: Uint8Array, edits: Edits, values: Record<string, FieldValue>, opts: { password?: string } = {}): Promise<FillPreview> {
  if (signedIn((await open(bytes, opts.password)).doc)) throw Object.assign(new Error("This PDF is digitally signed: the helper never fills a signed PDF (it would break the signature)."), { code: 409 });
  const form = edits.form ?? {}, before = await formResult(bytes, edits, opts);
  let rows = fillRows(before, values), after = await formResult(bytes, { ...edits, form: fillInto(form, rows) }, opts);
  // a value only a save turns down (checked against the file's own field): that row is refused, and the rest worked out again without it
  const late = rows.filter((r) => r.value !== undefined && after.refused.some((x) => x.name === r.name));
  if (late.length) {
    rows = rows.map((r) => { const x = late.includes(r) ? after.refused.find((y) => y.name === r.name) : undefined; return x ? { name: r.name, before: r.before, after: r.before, beforeRed: r.beforeRed, afterRed: r.beforeRed, refused: x.why } : r; });
    after = await formResult(bytes, { ...edits, form: fillInto(form, rows) }, opts);
  }
  return settlePreview(rows, before, after, form);
}

/** The file with every edit applied: form values written, pages arranged in place, everything placed baked into the
 *  pages. A signed file whose pages stay as they are gets the changes appended (incremental update), so its signature
 *  still holds for what was signed; anything else is written whole. */
export async function applyEdits(bytes: Uint8Array, edits: Edits, opts: { password?: string; dropSignatures?: boolean; print?: { cut: string } } = {}): Promise<Uint8Array> {
  const opened = (await open(bytes, opts.password)).doc, signed = signedIn(opened);
  const append = opts.dropSignatures || edits.flattenForm || opts.print || !signed ? null : await appendable(bytes, edits);
  // (round 30) a signed file is saved only by adding the changes after its signatures; anything that can't be (Flatten,
  // pages moved, added or deleted, a protected file) is refused, never written whole with its signatures gone or broken.
  // An unsigned copy is asked for by name (dropSignatures); a printout isn't a save
  if (signed && !append && !opts.dropSignatures && !opts.print) throw Object.assign(new Error(`${signedRewrite(edits, opened.getPageCount())} Nothing was saved: a signed PDF is saved only by adding the changes after its signatures. Undo that, or make an unsigned copy to do it in.`), { code: 409, signed: true });
  const doc = append ?? opened;
  // (a signed file, appended to) what its signatures still allow (mdp.ts): read before anything changes, each field's
  // value then, so a change they forbid (a locked field, a total over one, comments or page changes on a certified
  // file) refuses the save with a sentence instead of going in after them
  const perms = append ? permits(doc) : null, held = perms?.signed ? fieldState(doc) : null;
  if (opts.dropSignatures) dropSignatures(doc);
  const cut = edits.dropAnnots?.length ? dropComments(doc, edits.dropAnnots) : new Set<string>();
  const form = hasFields(doc);
  // (round 17) what fillForm and the generator couldn't do is never passed over: a value a field won't take stops the
  // save, naming it; one no font can write is drawn as a picture of the words (the browser's fonts), else the field
  // keeps it with no appearance showing the old one and readers are asked to draw it (form.ts). fillForm's notes (a
  // script not run, XFA kept in step or taken out) are what the editor's banners say when the file opens
  const paint = getCodec().drawText, count = doc.getPageCount();
  const { refs, pages, refused } = await prepare(doc, edits, paint, !!append);
  if (refused.length) throw new Error(`${refused.length === 1 ? "A field" : "Some fields"} couldn't take what was entered, so nothing was saved: ${refused.map((x) => `"${x.name}" (${x.why})`).join("; ")}.`);
  // flattened after the pages are arranged, so fields that came in with another PDF's pages are flattened too
  if ((edits.flattenForm || opts.print) && hasFields(doc)) { // (round 19: the one pipeline, prepareForFlatten: totals worked out, every field drawn fresh, fields brought in with other pages too, and measured as drawn)
    const f = prepareForFlatten(doc, { via: opts.print ? "print" : "editor", paint });
    if (f.unwritten.length && !opts.print) throw new Error(unflattenable(f.unwritten, f.why)); // (never a field gone with its value unseen, or cut off)
    if (f.unwritten.length && opts.print) opts.print.cut = unflatWhy(f.unwritten, f.why); // (a printout keeps its fields, drawn as they show, and the editor says which don't show whole)
    else {
      const unpin = flattenReady(doc); // (each button drawn as its /AS shows it, an empty signature field as nothing)
      try { doc.getForm().flatten({ updateFieldAppearances: false }); } catch (e: any) { if (!opts.print) throw new Error(`This form couldn't be flattened (${String(e?.message ?? e).slice(0, 120)}).`); unpin(); }
    }
  }
  const res: Res = { doc, fonts: new Map(), images: new Map(), data: edits.images ?? {} };
  for (let i = 0; i < refs.length; i++) {
    const page = pages[i], r = refs[i];
    if (r.rot) page.setRotation(degrees(norm(page.getRotation().angle + r.rot)));
    // changed lines of the page's own text: the old glyphs come out, the new words go in (textedit.ts)
    for (const te of edits.objects) if (te.type === "textedit" && te.page === r.id) await rewriteLine(doc, page, te, res);
    const mine = edits.objects.filter((o) => o.page === r.id && o.type !== "mark" && o.type !== "note" && o.type !== "textedit"); // marks and notes are annotations (below)
    if (!mine.length) continue;
    page.node.normalize(); // wraps what's already on the page so its leftover graphics state can't move what we add
    for (const o of mine) await draw(page, o, res);
  }
  if (edits.stamps?.length) await drawStamps(doc, pages, refs, edits, res);
  if (edits.outline) writeBookmarks(doc, edits.outline, (id) => refs.findIndex((r) => r.id === id)); // bookmarks as edited (null: as the file has them)
  if (edits.labels) writeLabels(doc, edits.labels);
  // comments: highlights / underlines / strike-throughs and sticky notes become annotations, not page content
  const at = (id: string) => refs.findIndex((r) => r.id === id), now = new Date().toISOString(), made = new Map<string, PDFRef>();
  for (const o of edits.objects) {
    if (o.type !== "mark" || at(o.page) < 0) continue;
    const mref = addMarkup(doc, pages, { kind: o.kind === "highlight" ? "Highlight" : o.kind === "underline" ? "Underline" : "StrikeOut", page: at(o.page), quads: o.text?.length ? o.text : o.rects, lines: o.rects, color: o.color, opacity: o.kind === "highlight" ? HIGHLIGHT_OPACITY : 1, author: o.author ?? edits.author ?? "", date: o.date ?? now });
    if (mref) made.set(o.id, mref); // a reply to this highlight, made in the same session, finds it
  }
  const notes = edits.objects.filter((o): o is NoteObj => o.type === "note" && at(o.page) >= 0);
  for (const n of [...notes.filter((x) => !x.replyTo), ...notes.filter((x) => x.replyTo)]) addNote(doc, pages, { id: n.id, page: at(n.page), x: n.x, y: n.y, text: n.text, author: n.author, date: n.date, color: n.color, replyTo: n.replyTo }, made);
  doc.setProducer(PRODUCER);
  doc.setModificationDate(new Date());
  if (perms && held) {
    const now = fieldState(doc), changed = [...new Set([...held.keys(), ...now.keys()])].filter((k) => held.get(k) !== now.get(k));
    const annots = edits.objects.some((o) => o.type === "mark" || o.type === "note") || !!edits.dropAnnots?.length;
    const content = edits.objects.some((o) => o.type !== "mark" && o.type !== "note") || !!edits.stamps?.length || refs.some((r) => r.rot) || !!edits.outline || !!edits.labels;
    const why = refusal(perms, { fields: changed, annots, content });
    if (why) throw Object.assign(new Error(why), { code: 409 });
  }
  if (append) { // only the changes, after the signed revision as it was (its cross-reference written the way the file's is)
    const tail = doc.context.pdfFileDetails.prevStartXRef, table = new TextDecoder("latin1").decode(bytes.subarray(tail, tail + 4)) === "xref"; // (the keyword at the offset the parser read from startxref: a keyword has one spelling)
    const more = await doc.saveIncremental(doc.context.snapshot!, { useObjectStreams: !table });
    const out = new Uint8Array(bytes.length + more.length); out.set(bytes, 0); out.set(more, bytes.length);
    // (countersigning review) and what the update really holds, object by object, against what the signatures allow:
    // whichever code made a change, one they don't allow is refused here, named
    const why = await updateRefusal(bytes, out);
    if (why) throw Object.assign(new Error(why), { code: 409 });
    return out;
  }
  // a removed page, or a page another PDF brought with it, must not ride along unseen
  return saveTidy(doc, { pagesChanged: !(refs.length === count && refs.every((r, i) => r.src === "base" && r.index === i)), cut });
}

// ── A password-protected copy (gap list #6) ──────────────
/** What a protected copy lets someone who opens it with the open password do (ISO 32000-2 §7.6.4.2 Table 22: the /P
 *  bits). Printing at full quality, low quality or not at all; the rest each on or off. Text and pictures are always
 *  readable by accessibility tools (PDF 2.0 says that bit is always set). */
export type CopyRights = { print: "high" | "low" | "none"; copy: boolean; edit: boolean; comment: boolean; fill: boolean; assemble: boolean };
export const ALL_RIGHTS: CopyRights = { print: "high", copy: true, edit: true, comment: true, fill: true, assemble: true };
/** A new copy of the file, as the edits leave it, protected by the Standard security handler at its strongest (AES-256,
 *  revision 6: ISO 32000-2 §7.6.4): `open` the password it asks for when it's opened (none: it opens without one),
 *  `owner` the one that lifts the restrictions (`rights`; none given while there are restrictions: one nobody knows,
 *  so they hold). The original is never written: this is only for new copies. A signed PDF is refused (encrypting it
 *  writes it whole, which breaks its signatures). What comes out is read back with the open password before it's
 *  handed over: the same pages, AES-256 revision 6. */
export async function protectCopy(bytes: Uint8Array, edits: Edits | null, o: { password?: string; open: string; owner?: string; rights: CopyRights }): Promise<Uint8Array> {
  if (!globalThis.crypto?.subtle) throw Object.assign(new Error("Password protection needs the OS's secure (https) address: on a plain http page the browser won't encrypt. Nothing was saved."), { code: 400 }); // (gate review: nothing attempted)
  const opened = (await open(bytes, o.password)).doc;
  if (signedIn(opened)) throw Object.assign(new Error("This PDF is digitally signed. A password-protected copy is written whole, which breaks its signatures, so nothing was saved. Make an unsigned copy first if a protected one is what's needed."), { code: 409 });
  const user = preparePassword(o.open ?? "", "open password"), restricted = Object.entries(o.rights).some(([k, v]) => (k === "print" ? v !== "high" : !v));
  let owner = o.owner ? preparePassword(o.owner, "permissions password") : "";
  if (!user && !restricted) throw Object.assign(new Error("Give the copy an open password, or turn something off it may be used for: as it is, it wouldn't be protected at all. Nothing was saved."), { code: 400 });
  if (restricted && owner && owner === user) throw Object.assign(new Error("The permissions password has to differ from the open password: anyone who can open the copy could lift its restrictions. Nothing was saved."), { code: 400 });
  if (!owner) owner = restricted || !user ? Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("") : user; // (restrictions with no password of their own: one nobody knows, so they hold)
  const r = { ...o.rights, fill: o.rights.fill || o.rights.comment }; // (comments allow filling in: ISO 32000-1 Table 22, bit 6)
  const plainCopy = await applyEdits(bytes, edits ?? { pages: null, objects: [], form: {} }, { password: o.password });
  const doc = await PDFDocument.load(plainCopy, { updateMetadata: false, preserveXFA: true } as never);
  // the version the cipher needs: AES-256 revision 6 is PDF 2.0's, or Adobe's extension level 8 to 1.7 (its supplement)
  const ext = doc.catalog.lookupMaybe(N("Extensions"), PDFDict) ?? doc.context.obj({});
  if (!ext.has(N("ADBE"))) { ext.set(N("ADBE"), doc.context.obj({ BaseVersion: N("1.7"), ExtensionLevel: 8 })); doc.catalog.set(N("Extensions"), ext); }
  if (doc.context.header.toString() < "%PDF-1.7") doc.context.header = PDFHeader.forVersion(1, 7);
  // (Codex's review of #6) written here, from the spec (encrypt.ts): every string of every object, wherever it sits, and
  // every stream; the fork left strings nested in arrays in direct dictionaries (a page label's prefix) in plain
  const P = (0xfffff0c0 | 512 | (r.print !== "none" ? 4 : 0) | (r.print === "high" ? 2048 : 0) | (r.edit ? 8 : 0) | (r.copy ? 16 : 0) | (r.comment ? 32 : 0) | (r.fill ? 256 : 0) | (r.assemble ? 1024 : 0)) | 0;
  const utf8 = (s: string) => new TextEncoder().encode(s), before = await readPlain(doc);
  await encryptDocument(doc, await makeEncryption(utf8(user), utf8(owner), P));
  const out = await doc.save({ updateFieldAppearances: false, useObjectStreams: false });
  // read back before anyone gets it, with each password: every string and every stream of every object, decrypted, is
  // what the unprotected copy holds, byte for byte (Algorithm 2.A, then 1.A); and the OS's own reader opens it
  const raw = await PDFDocument.load(out, { ignoreEncryption: true, updateMetadata: false } as never), problem = (why: string) => new Error(`The protected copy didn't read back as written (${why}), so nothing was saved.`);
  const same = (a: Uint8Array | null, b: Uint8Array | null) => a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]));
  for (const pw of new Set([user, owner])) {
    const after = await readEncrypted(raw, utf8(pw));
    if (!after) throw problem("a password doesn't open it");
    if (after.size !== before.size) throw problem("its objects");
    for (const [ref, want] of before) {
      const got = after.get(ref);
      if (!got || got.bad || got.strings.length !== want.strings.length || !want.strings.every((s, i) => same(s, got.strings[i])) || !same(got.stream, want.stream)) throw problem(`object ${ref}`);
    }
    const back = await PDFDocument.load(out, { password: pw, updateMetadata: false } as never);
    if (back.getPageCount() !== doc.getPageCount()) throw problem("its pages");
  }
  return out;
}

// ── The page operations on their own (each returns the new file) ──
const plain = (pages: PageRef[]): Edits => ({ pages, objects: [], form: {} });
const count = async (bytes: Uint8Array, password?: string) => (await open(bytes, password)).doc.getPageCount();
/** `order[i]` = which of the old pages comes i-th. Leaving a page out deletes it. */
export const reorderPages = (bytes: Uint8Array, order: number[]) => applyEdits(bytes, plain(order.map((i) => bare(i + 1)[i])));
/** Turn pages clockwise by 90 / 180 / 270 (which = page numbers from 0; left out = all). */
export const rotatePages = async (bytes: Uint8Array, by: number, which?: number[]) => applyEdits(bytes, plain(bare(await count(bytes)).map((p, i) => (!which || which.includes(i) ? { ...p, rot: norm(by) } : p))));
export const deletePages = async (bytes: Uint8Array, which: number[]) => applyEdits(bytes, plain(bare(await count(bytes)).filter((_, i) => !which.includes(i))));
export const extractPages = (bytes: Uint8Array, which: number[]) => reorderPages(bytes, which);
export async function insertBlank(bytes: Uint8Array, atIndex: number, w = 612, h = 792) {
  const pages = bare(await count(bytes));
  pages.splice(Math.max(0, Math.min(pages.length, atIndex)), 0, { id: "new", src: "blank", index: -1, rot: 0, box: [0, 0, w, h], rotate: 0 });
  return applyEdits(bytes, plain(pages));
}
/** Pages of another PDF put in before page `atIndex` (which = its page numbers from 0; null = all of them). */
export async function insertFrom(bytes: Uint8Array, other: Uint8Array, which: number[] | null, atIndex: number, password?: string) {
  const pages = bare(await count(bytes)), idx = which ?? Array.from({ length: await count(other, password) }, (_, i) => i);
  pages.splice(Math.max(0, Math.min(pages.length, atIndex)), 0, ...idx.map((index, k) => ({ id: `x${k}`, src: "other", index, rot: 0, box: [0, 0, 0, 0] as Box, rotate: 0 })));
  return applyEdits(bytes, { ...plain(pages), sources: { other: { bytes: other, password } } });
}
/** What's said when pages from other PDFs come in (round 28: a file going in that has scripts of its own, this one
 *  included, and how many), so the editor says so when the pages are added, as Combine does: never kept silently. */
export async function pageNotes(bytes: Uint8Array, edits: Edits, opts: { password?: string } = {}): Promise<string[]> {
  const { doc } = await open(bytes, opts.password), notes: string[] = [];
  await arrange(doc, edits.pages ?? bare(doc.getPageCount()), edits.sources ?? {}, notes, edits.fileName);
  return notes;
}
/** Whole PDFs added after the last page, in order. */
export async function mergePdfs(bytes: Uint8Array, others: Uint8Array[]) {
  const pages = bare(await count(bytes)), sources: Record<string, Source> = {};
  for (let k = 0; k < others.length; k++) {
    sources[`m${k}`] = { bytes: others[k] };
    for (let i = 0, n = await count(others[k]); i < n; i++) pages.push({ id: `m${k}_${i}`, src: `m${k}`, index: i, rot: 0, box: [0, 0, 0, 0], rotate: 0 });
  }
  return applyEdits(bytes, { ...plain(pages), sources });
}
