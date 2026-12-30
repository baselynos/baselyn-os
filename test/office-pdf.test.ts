// Office → PDF: the part that changes files (src/office/pdf/ops.ts), the edit model and the pen, all without a browser.
// Every input PDF is built here with pdf-lib; results are read back with pdf-lib (structure, form values, content
// streams) and with pdf.js (where text actually lands on the page).
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, StandardFonts, decodePDFRawStream, type PDFPage } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDF_EDIT_MAX } from "../src/lib/office.ts";
import {
  ASCENT, LINE, addObj, at, blankPage, commit, deletePages as dropPages, dropObj, emptyDoc, formatDate, insertPages, inv, keepPages, mergeRects, movePage, mul, parseDate, parseRange, redo,
  startHistory, textAt, turnPages, undo, viewMatrix, viewSize, withText, type Doc, type ImageObj, type Ink, type Mark, type Obj, type PageRef, type Pt, type Stamp, type TextObj,
} from "../src/office/pdf/model.ts";
import { eraseAt, inkFrom, penInput, penStart, setFingerDraw, strokeHit, strokeOutline, type PenEvent, type PenState, type PenTool } from "../src/office/pdf/pen.ts";
import { HIGHLIGHT_OPACITY, PRODUCER, PdfError, applyEdits, baseRefs, canEncode, deletePages, editDecision, extractPages, insertBlank, insertFrom, inspect, mergePdfs, reorderPages, rotatePages, type Edits } from "../src/office/pdf/ops.ts";
import { demoPdf } from "../src/office/pdf/demo.ts";
import { DEFAULT_INSTANCE } from "../src/lib/instance-defs.ts";
// the OS's own name, which the editors write as the author: this test runs without a page, so the plain default
const OS_NAME = DEFAULT_INSTANCE.product;

// ── Building and reading PDFs ────────────────────────────
const SIZES: [number, number][] = [[300, 400], [310, 400], [320, 400], [330, 400]];
/** A fillable PDF: pages of different widths (so order shows), "Page N" on each, fields on pages 1 and 2. */
async function formPdf(pages = 3): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) doc.addPage(SIZES[i]).drawText(`Page ${i + 1}`, { x: 30, y: 350, size: 18, font });
  const form = doc.getForm(), p1 = doc.getPage(0), p2 = doc.getPage(1);
  form.createTextField("name").addToPage(p1, { x: 30, y: 300, width: 160, height: 18 });
  form.createCheckBox("agree").addToPage(p1, { x: 30, y: 270, width: 12, height: 12 });
  const dd = form.createDropdown("size"); dd.addOptions(["Small", "Medium", "Large"]); dd.addToPage(p1, { x: 30, y: 240, width: 100, height: 18 });
  const rg = form.createRadioGroup("ship"); rg.addOptionToPage("Pickup", p1, { x: 30, y: 210, width: 12, height: 12 }); rg.addOptionToPage("Deliver", p1, { x: 60, y: 210, width: 12, height: 12 });
  const notes = form.createTextField("notes"); notes.enableMultiline(); notes.addToPage(p2, { x: 30, y: 200, width: 200, height: 60 });
  doc.setProducer("Some Other App");
  return doc.save();
}
async function flatPdf(pages = 2, words = "Hello highlight world"): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) { const p = doc.addPage(SIZES[i]); p.drawText(i ? `Flat ${i + 1}` : words, { x: 40, y: 300, size: 14, font }); }
  doc.setProducer("Some Other App");
  return doc.save();
}
const widths = async (bytes: Uint8Array) => (await PDFDocument.load(bytes, { updateMetadata: false })).getPages().map((p) => Math.round(p.getWidth()));
/** A page's content streams, decoded, as one string. */
function content(page: PDFPage): string {
  const c = page.node.Contents(), refs = c instanceof PDFArray ? c.asArray() : c ? [c] : [];
  return refs.map((r) => { const s = r instanceof PDFRef ? page.doc.context.lookup(r) : r; return s instanceof PDFRawStream ? new TextDecoder("latin1").decode(decodePDFRawStream(s).decode()) : String(s); }).join("\n");
}
const reopen = (bytes: Uint8Array) => PDFDocument.load(bytes, { updateMetadata: false });
/** The text pdf.js finds on a page, with where each piece starts. */
async function textOn(bytes: Uint8Array, pageNo: number) {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, standardFontDataUrl: "node_modules/pdfjs-dist/standard_fonts/" }), pdf = await task.promise;
  const items = (await (await pdf.getPage(pageNo)).getTextContent()).items as { str: string; transform: number[]; width: number }[];
  await task.destroy();
  return items.filter((i) => i.str.trim());
}
const refs = (n: number): PageRef[] => baseRefs(SIZES.slice(0, n).map(([w, h]) => ({ box: [0, 0, w, h], rotate: 0 })));
const edits = (pages: PageRef[], objects: Obj[] = [], extra: Partial<Edits> = {}): Edits => ({ pages, objects, form: {}, ...extra });
const cmProduct = (s: string): number[] => { // the matrices between the last "q" before the image and its "Do", multiplied out
  const seg = s.slice(s.lastIndexOf("q", s.lastIndexOf(" Do")), s.lastIndexOf(" Do"));
  let m: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
  for (const x of seg.matchAll(/(-?[\d.e-]+) (-?[\d.e-]+) (-?[\d.e-]+) (-?[\d.e-]+) (-?[\d.e-]+) (-?[\d.e-]+) cm/g)) m = mul(m, x.slice(1, 7).map(Number) as typeof m);
  return m;
};
// a small PNG made by hand (4×2, red, opaque)
function png(w = 4, h = 2): Uint8Array {
  const crc = (b: Uint8Array) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (type: string, data: Uint8Array) => { const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer); dv.setUint32(0, data.length); out.set([...type].map((c) => c.charCodeAt(0)), 4); out.set(data, 8); dv.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length))); return out; };
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer); dv.setUint32(0, w); dv.setUint32(4, h); ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = new Uint8Array(h * (1 + w * 4)); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([200, 30, 30, 255], y * (1 + w * 4) + 1 + x * 4);
  return Buffer.concat([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array(0))]);
}
const PNG = png();

// ── Forms ────────────────────────────────────────────────
test("form: a text field, a checkbox, a dropdown and a radio are written as field values and stay fields", async () => {
  const src = await formPdf(), info = await inspect(src);
  assert.deepEqual(info.fields.map((f) => `${f.name}:${f.type}:${f.widgets[0].page}`), ["name:text:0", "agree:checkbox:0", "size:dropdown:0", "ship:radio:0", "notes:text:1"]);
  assert.deepEqual(info.fields.find((f) => f.name === "size")!.options, ["Small", "Medium", "Large"]);
  assert.equal(info.fields.find((f) => f.name === "notes")!.multiline, true);
  assert.deepEqual(info.fields.find((f) => f.name === "ship")!.widgets.map((w) => [w.on, w.label]), [["0", "Pickup"], ["1", "Deliver"]], "a radio button's state, and the export value it shows");
  assert.equal(info.ours, false);

  const out = await applyEdits(src, { pages: null, objects: [], form: { name: "Ada Quill", agree: true, size: "Large", ship: "Deliver", notes: "Line one\nLine two" } });
  const form = (await reopen(out)).getForm();
  assert.equal(form.getTextField("name").getText(), "Ada Quill");
  assert.equal(form.getCheckBox("agree").isChecked(), true);
  assert.deepEqual(form.getDropdown("size").getSelected(), ["Large"]);
  assert.equal(form.getRadioGroup("ship").getSelected(), "Deliver");
  assert.equal(form.getTextField("notes").getText(), "Line one\nLine two");
  assert.equal(form.getFields().length, 5, "fields stay fields");
  const again = await inspect(out);
  assert.equal(again.fields.find((f) => f.name === "name")!.value, "Ada Quill");
  assert.equal(again.ours, true);
});

test("form: a value the standard fonts can't write is still stored; read-only and over-long values are handled", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 300]), form = doc.getForm();
  form.createTextField("a").addToPage(p, { x: 10, y: 10, width: 100, height: 20 });
  const ro = form.createTextField("locked"); ro.setText("keep"); ro.enableReadOnly(); ro.addToPage(p, { x: 10, y: 40, width: 100, height: 20 });
  const short = form.createTextField("short"); short.setMaxLength(4); short.addToPage(p, { x: 10, y: 70, width: 100, height: 20 });
  const src = await doc.save();
  // too long for its /MaxLen: refused, naming the field (the editor's box stops at the limit, and says so if a value
  // gets there another way); nothing is cut short behind anyone's back
  await assert.rejects(applyEdits(src, { pages: null, objects: [], form: { a: "Żółć 東京", short: "123456" } }), /"short" \(it takes at most 4 characters\)/);
  const out = await applyEdits(src, { pages: null, objects: [], form: { a: "Żółć 東京", locked: "changed", short: "1234" } });
  const f = (await reopen(out)).getForm();
  assert.equal(f.getTextField("a").getText(), "Żółć 東京");
  assert.equal(f.getTextField("locked").getText(), "keep");
  assert.equal(f.getTextField("short").getText(), "1234");
  assert.equal(canEncode("Café – “ok” €"), true);
  assert.equal(canEncode("東京"), false);
});

test("form: flatten is explicit — the values become page content and the fields are gone", async () => {
  const out = await applyEdits(await formPdf(), { pages: null, objects: [], form: { name: "Ada Quill" }, flattenForm: true });
  const doc = await reopen(out);
  assert.equal(doc.getForm().getFields().length, 0);
  assert.ok((await textOn(out, 1)).some((i) => i.str.includes("Ada Quill")));
});

test("form: a date field's format is read from its script", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 300]), f = doc.getForm().createTextField("when");
  f.addToPage(p, { x: 10, y: 10, width: 100, height: 20 });
  f.acroField.dict.set(PDFName.of("AA"), doc.context.obj({ F: doc.context.obj({ S: PDFName.of("JavaScript"), JS: PDFString.of('AFDate_FormatEx("dd/mm/yyyy");') }) }));
  const info = await inspect(await doc.save());
  assert.equal(info.fields[0].dateFormat, "dd/mm/yyyy");
  const d = new Date(2026, 2, 9);
  assert.equal(formatDate(d, "dd/mm/yyyy"), "09/03/2026");
  assert.equal(formatDate(d, "mmm d, yyyy"), "Mar 9, 2026");
  const cal = { y: 2026, mo: 3, d: 9, H: 0, M: 0, S: 0 }; // (round 19: a calendar date, no clock)
  assert.deepEqual(parseDate("09/03/2026", "dd/mm/yyyy"), cal);
  assert.deepEqual(parseDate("Mar 9, 2026", "mmm d, yyyy"), cal);
  assert.equal(parseDate("31/02/2026", "dd/mm/yyyy"), null);
});

// ── Marks ────────────────────────────────────────────────
test("highlight, underline and strike-through are text markup annotations over the words, as Acrobat makes them", async () => {
  const src = await flatPdf(), before = content((await reopen(src)).getPage(0));
  const mark: Mark = { id: "m1", page: "b0", type: "mark", kind: "highlight", color: "#ffe14a", rects: [[38, 296, 130, 18]], text: [[38, 296, 130, 18]], author: "Ada Quill", date: "2026-03-09T10:00:00.000Z" };
  const out = await applyEdits(src, edits(refs(2), [mark]));
  const page = (await reopen(out)).getPage(0);
  assert.equal(content(page), before, "the page's own content isn't touched: the highlight is an annotation");
  const a = page.node.Annots()!.lookup(0, PDFDict);
  assert.equal(a.lookup(PDFName.of("Subtype")), PDFName.of("Highlight"));
  assert.deepEqual(a.lookup(PDFName.of("QuadPoints"), PDFArray).asArray().map((n) => (n as PDFNumber).asNumber()), [38, 314, 168, 314, 38, 296, 168, 296], "upper left, upper right, lower left, lower right");
  assert.equal((a.lookup(PDFName.of("T")) as PDFHexString).decodeText(), "Ada Quill");
  assert.match((a.lookup(PDFName.of("M")) as PDFString).decodeText(), /^D:20260309100000Z$/);
  const ap = a.lookup(PDFName.of("AP"), PDFDict).lookup(PDFName.of("N")) as PDFRawStream;
  const gs = ap.dict.lookup(PDFName.of("Resources"), PDFDict).lookup(PDFName.of("ExtGState"), PDFDict).lookup(PDFName.of("GS0"), PDFDict);
  assert.equal((gs.lookup(PDFName.of("ca")) as PDFNumber).asNumber(), HIGHLIGHT_OPACITY);
  assert.equal(gs.lookup(PDFName.of("BM")), PDFName.of("Multiply"));
  assert.ok((await textOn(out, 1)).some((i) => i.str.includes("Hello highlight")), "the text is still text");
  // underline and strike-through: their own subtypes, the line drawn opaque in the appearance
  const under: Mark = { ...mark, id: "m2", kind: "underline", rects: [[38, 296, 130, 1]] };
  const u = (await reopen(await applyEdits(src, edits(refs(2), [under])))).getPage(0).node.Annots()!.lookup(0, PDFDict);
  assert.equal(u.lookup(PDFName.of("Subtype")), PDFName.of("Underline"));
  const uap = new TextDecoder("latin1").decode(decodePDFRawStream(u.lookup(PDFName.of("AP"), PDFDict).lookup(PDFName.of("N")) as PDFRawStream).decode());
  assert.ok(!/\bgs\b/.test(uap) && /38 296 130 1 re/.test(uap), "no transparency on an underline");
});

test("selection rectangles on one line join into one fill", () => {
  const out = mergeRects([[10, 100, 40, 12], [50, 100, 30, 12], [10, 80, 60, 12], [82, 100.5, 20, 11.5]]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].map(Math.round), [10, 100, 92, 12]);
});

// ── Pages ────────────────────────────────────────────────
test("reorder: the pages move, and the form still works afterwards", async () => {
  const src = await formPdf();
  const out = await reorderPages(src, [2, 0, 1]);
  assert.deepEqual(await widths(out), [320, 300, 310]);
  assert.deepEqual((await textOn(out, 1)).map((i) => i.str), ["Page 3"]);
  const info = await inspect(out);
  assert.equal(info.fields.find((f) => f.name === "name")!.widgets[0].page, 1, "the name field moved with its page");
  assert.equal(info.fields.find((f) => f.name === "notes")!.widgets[0].page, 2);
  const filled = await applyEdits(out, { pages: null, objects: [], form: { name: "After the move", agree: true, size: "Medium" } });
  const form = (await reopen(filled)).getForm();
  assert.equal(form.getTextField("name").getText(), "After the move");
  assert.equal(form.getCheckBox("agree").isChecked(), true);
  assert.deepEqual(form.getDropdown("size").getSelected(), ["Medium"]);
  // the field's appearance is drawn on the page it lives on now
  const page2 = (await reopen(filled)).getPage(1), annots = page2.node.Annots()!;
  assert.equal(annots.size(), 5, "its widgets are still that page's annotations");
  // filling and moving in one save
  const both = await applyEdits(src, { pages: [refs(3)[1], refs(3)[0], refs(3)[2]], objects: [], form: { name: "One save" } });
  assert.deepEqual(await widths(both), [310, 300, 320]);
  assert.equal((await reopen(both)).getForm().getTextField("name").getText(), "One save");
});

test("rotate: one page or all, added to the turn a page already has", async () => {
  const src = await formPdf();
  const one = await rotatePages(src, 90, [1]);
  assert.deepEqual((await reopen(one)).getPages().map((p) => p.getRotation().angle), [0, 90, 0]);
  const all = await rotatePages(one, 270);
  assert.deepEqual((await reopen(all)).getPages().map((p) => p.getRotation().angle), [270, 0, 270]);
  assert.deepEqual((await inspect(all)).pages.map((p) => p.rotate), [270, 0, 270]);
});

test("delete: the page goes, and so do the fields that lived only on it", async () => {
  const src = await formPdf();
  const out = await deletePages(src, [1]);
  assert.deepEqual(await widths(out), [300, 320]);
  const form = (await reopen(out)).getForm();
  assert.deepEqual(form.getFields().map((f) => f.getName()), ["name", "agree", "size", "ship"]);
  await assert.rejects(() => reorderPages(src, []), /at least one page/);
  await assert.rejects(() => reorderPages(src, [0, 0]), /only be in the PDF once/);
});

test("insert pages from another PDF, merge whole files, insert a blank, extract", async () => {
  const src = await formPdf(), other = await flatPdf(4, "From the other file");
  const out = await insertFrom(src, other, [3, 0], 1);
  assert.deepEqual(await widths(out), [300, 330, 300, 310, 320]);
  assert.deepEqual((await textOn(out, 2)).map((i) => i.str), ["Flat 4"]);
  assert.deepEqual((await textOn(out, 3)).map((i) => i.str), ["From the other file"]);
  const form = (await reopen(out)).getForm();
  form.getTextField("name").setText("still a form");
  assert.equal(form.getFields().length, 5);
  assert.equal((await inspect(out)).fields.find((f) => f.name === "notes")!.widgets[0].page, 3);

  const all = await insertFrom(src, other, null, 99);
  assert.deepEqual(await widths(all), [300, 310, 320, 300, 310, 320, 330]);
  const merged = await mergePdfs(src, [other, await flatPdf(1)]);
  assert.deepEqual(await widths(merged), [300, 310, 320, 300, 310, 320, 330, 300]);
  const twice = await insertFrom(src, other, [1, 1], 0);
  assert.deepEqual(await widths(twice), [310, 310, 300, 310, 320]);

  const blank = await insertBlank(src, 1, 200, 250);
  assert.deepEqual(await widths(blank), [300, 200, 310, 320]);
  assert.equal((await textOn(blank, 2)).length, 0);

  const part = await extractPages(src, [1]);
  assert.deepEqual(await widths(part), [310]);
  assert.deepEqual((await reopen(part)).getForm().getFields().map((f) => f.getName()), ["notes"], "an extracted page keeps its own fields");
});

test("a page that inherits its size from the page tree keeps it when it is moved", async () => {
  // two groups of pages, each group's node carrying the MediaBox its pages inherit
  const doc = await PDFDocument.create(), ctx = doc.context, font = await doc.embedFont(StandardFonts.Helvetica);
  const root = doc.catalog.Pages(), rootRef = doc.catalog.get(PDFName.of("Pages")) as PDFRef;
  const groups = [[200, 300], [400, 500]].map(([w, h], g) => {
    const node = ctx.obj({ Type: "Pages", Parent: rootRef, Kids: [], Count: 2, MediaBox: [0, 0, w, h], Resources: { Font: { F1: font.ref } } }), ref = ctx.register(node);
    for (let i = 0; i < 2; i++) {
      const stream = ctx.stream(`BT /F1 12 Tf 20 100 Td (G${g}P${i}) Tj ET`);
      (node.lookup(PDFName.of("Kids"), PDFArray)).push(ctx.register(ctx.obj({ Type: "Page", Parent: ref, Contents: ctx.register(stream) })));
    }
    return ref;
  });
  root.set(PDFName.of("Kids"), ctx.obj(groups)); root.set(PDFName.of("Count"), ctx.obj(4));
  const src = await doc.save({ useObjectStreams: false, addDefaultPage: false });
  assert.deepEqual(await widths(src), [200, 200, 400, 400]);
  const out = await reorderPages(src, [3, 0, 2, 1]);
  assert.deepEqual(await widths(out), [400, 200, 400, 200]);
  assert.deepEqual((await textOn(out, 1)).map((i) => i.str), ["G1P1"]);
  assert.deepEqual((await textOn(out, 4)).map((i) => i.str), ["G0P1"]);
});

test("the page list: move, turn, delete, insert, keep, and page ranges", () => {
  let d: Doc = emptyDoc(refs(4));
  d = addObj(d, { id: "x", page: "b1", type: "stamp", kind: "check", x: 0, y: 0, w: 10, h: 10, rot: 0, color: "#000000" });
  assert.deepEqual(movePage(d, 0, 2).pages.map((p) => p.id), ["b1", "b2", "b0", "b3"]);
  assert.deepEqual(movePage(d, 3, 0).pages.map((p) => p.id), ["b3", "b0", "b1", "b2"]);
  assert.deepEqual(turnPages(turnPages(d, ["b1"], 90), null, 270).pages.map((p) => p.rot), [270, 0, 270, 270]);
  const gone = dropPages(d, ["b1"]);
  assert.deepEqual([gone.pages.length, gone.objects.length], [3, 0]);
  assert.equal(dropPages(d, ["b0", "b1", "b2", "b3"]), d, "the last page can't be deleted");
  assert.deepEqual(insertPages(d, 1, [blankPage(100, 100)]).pages.map((p) => p.src), ["base", "blank", "base", "base", "base"]);
  assert.deepEqual(keepPages(d, ["b3", "b1"]).pages.map((p) => p.id), ["b3", "b1"]);
  assert.deepEqual(parseRange("1-3, 5, 8-", 9), [0, 1, 2, 4, 7, 8]);
  assert.deepEqual(parseRange("3-1", 9), [2, 1, 0]);
  assert.equal(parseRange("0", 9), null);
  assert.equal(parseRange("2-12", 9), null);
  assert.equal(parseRange("two", 9), null);
});

// ── Fill & Sign on a flat PDF ────────────────────────────
test("typed text lands where it was clicked", async () => {
  const src = await flatPdf();
  const t = { ...textAt("b1", 100, 200, 0, { size: 12 }), text: "Filled in" };
  const out = await applyEdits(src, edits(refs(2), [t]));
  const item = (await textOn(out, 2)).find((i) => i.str === "Filled in")!;
  assert.ok(item, "the text is on page 2");
  const baselineY = 200 + (LINE / 2 - ASCENT) * 12; // the clicked point is the middle of the first line
  assert.ok(Math.abs(item.transform[4] - 100) < 1, `x ${item.transform[4]}`);
  assert.ok(Math.abs(item.transform[5] - baselineY) < 1, `baseline ${item.transform[5]} vs ${baselineY}`);
  assert.ok(item.transform[5] < 200 && item.transform[5] + 12 * 0.75 > 200, "the clicked point is inside the letters' height");
  assert.equal((await textOn(out, 1)).some((i) => i.str === "Filled in"), false);

  // a second line goes below the first, which stays put
  const two = withText(t, { text: "Filled in\nand more" });
  const o2 = await applyEdits(src, edits(refs(2), [two]));
  const lines = (await textOn(o2, 2)).filter((i) => /Filled|more/.test(i.str));
  assert.ok(Math.abs(lines[0].transform[5] - baselineY) < 1);
  assert.ok(Math.abs(lines[1].transform[5] - (baselineY - 12 * LINE)) < 1);

  // on a page seen turned 90° the text is written turned, so it reads upright there
  const turned = { ...textAt("b0", 100, 200, 90, { size: 10 }), text: "Sideways" };
  const o3 = await applyEdits(src, edits(refs(2), [turned]));
  const s = (await textOn(o3, 1)).find((i) => i.str === "Sideways")!;
  assert.ok(Math.abs(s.transform[0]) < 0.01 && s.transform[1] > 9, "written up the page");
  // characters the standard fonts don't have become "?" instead of failing the save
  const odd = await applyEdits(src, edits(refs(2), [{ ...t, text: "Tokyo 東京" }]));
  assert.ok((await textOn(odd, 2)).some((i) => i.str.startsWith("Tokyo ??")));
});

test("comb text puts one character in each cell", async () => {
  const src = await flatPdf();
  const comb: TextObj = { id: "c", page: "b0", type: "text", x: 50, y: 100, rot: 0, text: "AB12", size: 10, color: "#000000", font: "Courier", comb: 8, w: 160 };
  const out = await applyEdits(src, edits(refs(2), [comb]));
  const s = content((await reopen(out)).getPage(0));
  const tm = [...s.matchAll(/1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm/g)].slice(-4).map((m) => [+m[1], +m[2]]);
  assert.equal(tm.length, 4);
  const cell = 160 / 8, glyph = 6; // Courier is 0.6 em wide
  tm.forEach(([x, y], i) => {
    assert.ok(x >= 50 + i * cell && x + glyph <= 50 + (i + 1) * cell, `character ${i} sits inside cell ${i} (x ${x})`);
    assert.ok(Math.abs(x + glyph / 2 - (50 + (i + 0.5) * cell)) < 0.6, "centred in its cell");
    assert.ok(Math.abs(y - (100 + (LINE - ASCENT) * 10)) < 0.01);
  });
  const over = await applyEdits(src, edits(refs(2), [{ ...comb, text: "ABCDEFGHIJKL" }]));
  assert.equal([...content((await reopen(over)).getPage(0)).matchAll(/ Tm/g)].length - 1, 8, "no more characters than cells");
});

test("a placed signature is an image drawn at its rectangle on its page", async () => {
  const src = await flatPdf();
  const sig: ImageObj = { id: "s", page: "b1", type: "image", image: "sig1", x: 60, y: 120, w: 140, h: 40, rot: 0, sig: true };
  const out = await applyEdits(src, edits(refs(2), [sig], { images: { sig1: { bytes: PNG, type: "png" } } }));
  const doc = await reopen(out), p2 = doc.getPage(1), s = content(p2);
  assert.match(s, /\/Image-?\w+ Do/);
  const m = cmProduct(s);
  assert.deepEqual([at(m as any, 0, 0), at(m as any, 1, 1)].flat().map((n) => Math.round(n * 100) / 100), [60, 120, 200, 160], "the unit image square maps onto the rectangle");
  const x = p2.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
  assert.equal(x.keys().length, 1);
  assert.equal((doc.context.lookup(x.get(x.keys()[0])) as PDFRawStream).dict.get(PDFName.of("Subtype")), PDFName.of("Image"));
  assert.ok(!/ Do/.test(content(doc.getPage(0))), "nothing on the other page");
  // stamps are vector strokes in the same place
  const check: Stamp = { id: "k", page: "b0", type: "stamp", kind: "check", x: 10, y: 10, w: 20, h: 20, rot: 0, color: "#0a0a0a" };
  const st = content((await reopen(await applyEdits(src, edits(refs(2), [check])))).getPage(0));
  assert.match(st, /12\.4 20 m\s+18 13\.2 l/);
});

// ── Pen ──────────────────────────────────────────────────
const ev = (type: PenEvent["type"], pointerType: string, x: number, y: number, pressure = 0.5, more: Partial<PenEvent> = {}): PenEvent => ({ type, pointerType, pointerId: pointerType === "pen" ? 1 : pointerType === "touch" ? 2 : 3, x, y, pressure, buttons: type === "up" ? 0 : 1, ...more });
/** Feed events through the machine; returns the finished strokes, what was erased at, and how far it scrolled. */
function run(state: PenState, events: PenEvent[], tool: PenTool = "pen") {
  const strokes: { points: Pt[]; real: boolean }[] = [], erased: [number, number][] = [];
  let pan = 0, firstPen = 0;
  for (const e of events) {
    const step = penInput(state, e, tool);
    state = step.state;
    if (step.penFirstSeen) firstPen++;
    const a = step.action;
    if (a.kind === "draw" && a.done) strokes.push({ points: a.points, real: a.real });
    if (a.kind === "erase") erased.push([a.x, a.y]);
    if (a.kind === "pan") pan += Math.hypot(a.dx, a.dy);
  }
  return { state, strokes, erased, pan, firstPen };
}
const line = (type: string, y: number, pressure: (t: number) => number, more: Partial<PenEvent> = {}): PenEvent[] => {
  const n = 40, out = [ev("down", type, 0, y, pressure(0), more)];
  for (let i = 1; i <= n; i++) out.push(ev("move", type, (i / n) * 200, y, pressure(i / n), more));
  return [...out, ev("up", type, 200, y, 0, more)];
};
/** How tall the outline is around x (a level stroke's width there). */
const widthAt = (outline: [number, number][], x: number) => { const ys = outline.filter((p) => Math.abs(p[0] - x) < 12).map((p) => p[1]); return Math.max(...ys) - Math.min(...ys); };

test("pen: pressure sets the stroke width — wider where it was pressed harder", () => {
  const { strokes, state } = run(penStart(), line("pen", 50, (t) => 0.1 + 0.8 * t));
  assert.equal(strokes.length, 1);
  assert.equal(strokes[0].real, true, "real pressure, not simulated");
  assert.equal(strokes[0].points.length, 41);
  assert.ok(strokes[0].points[40][2] > strokes[0].points[1][2] + 0.5, "the points keep their pressure");
  const outline = strokeOutline(strokes[0].points, { tool: "pen", size: 6, real: true });
  const light = widthAt(outline, 40), firm = widthAt(outline, 160);
  assert.ok(firm > light * 1.5, `light ${light.toFixed(2)} → firm ${firm.toFixed(2)}`);
  assert.ok(light > 0.5 && firm < 6 * 1.7);
  // pressing and easing off: widest in the middle
  const hump = run(penStart(), line("pen", 50, (t) => 0.15 + 0.8 * Math.sin(Math.PI * t))).strokes[0];
  const o2 = strokeOutline(hump.points, { tool: "pen", size: 6, real: true });
  assert.ok(widthAt(o2, 100) > widthAt(o2, 25) * 1.4 && widthAt(o2, 100) > widthAt(o2, 175) * 1.4);
  // a highlighter is an even band whatever the pressure
  const band = strokeOutline(strokes[0].points, { tool: "highlighter", size: 12, real: true });
  assert.ok(Math.abs(widthAt(band, 40) - widthAt(band, 160)) < 0.6);
  // tilt (the side of the pencil) paints wider at the same pressure
  const flat = run(penStart(), line("pen", 50, () => 0.4, { tiltX: 70 })).strokes[0], upright = run(penStart(), line("pen", 50, () => 0.4)).strokes[0];
  assert.ok(flat.points[5][2] > upright.points[5][2]);
  assert.equal(state.penSeen, true);
});

test("pen: palm rejection — once a pen has been seen a touch scrolls instead of drawing, until Draw with finger is on", () => {
  // before any pen: a finger draws (a phone has no pen)
  const first = run(penStart(), line("touch", 10, () => 0));
  assert.equal(first.strokes.length, 1);
  assert.equal(first.strokes[0].real, false);
  // the pen shows up
  const pen = run(first.state, line("pen", 20, (t) => 0.2 + 0.5 * t));
  assert.equal(pen.strokes.length, 1);
  assert.equal(pen.firstPen, 1, "told once, so the toolbar can say fingers now scroll");
  assert.equal(pen.state.fingerDraw, false);
  // now a finger makes no stroke: it scrolls
  const touch = run(pen.state, line("touch", 30, () => 0));
  assert.equal(touch.strokes.length, 0);
  assert.ok(touch.pan > 190, "the finger's movement is handed back as scrolling");
  // a palm resting while the pen writes does nothing at all, and doesn't interrupt the stroke
  const events = line("pen", 40, (t) => 0.3 + 0.4 * t);
  events.splice(10, 0, ev("down", "touch", 150, 90), ev("move", "touch", 155, 95));
  events.splice(30, 0, ev("up", "touch", 155, 95, 0));
  const palm = run(touch.state, events);
  assert.equal(palm.strokes.length, 1);
  assert.equal(palm.pan, 0);
  assert.ok(palm.strokes[0].points.every((p) => p[1] === 40));
  // Draw with finger: fingers draw again
  const on = run(setFingerDraw(palm.state, true), line("touch", 50, () => 0));
  assert.equal(on.strokes.length, 1);
  // two fingers are a pinch, never a line: the stroke the first finger started is dropped
  let s = setFingerDraw(palm.state, true), aborted = 0, kept = 0;
  for (const e of [ev("down", "touch", 0, 0), ev("move", "touch", 5, 5), ev("down", "touch", 50, 50, 0, { pointerId: 9 }), ev("move", "touch", 9, 9), ev("up", "touch", 9, 9, 0), ev("up", "touch", 50, 50, 0, { pointerId: 9 })]) {
    const step = penInput(s, e, "pen"); s = step.state;
    if (step.action.kind === "abort") aborted++;
    if (step.action.kind === "draw" && step.action.done) kept++;
  }
  assert.deepEqual([aborted, kept], [1, 0]);
  // a mouse always draws; its right button doesn't
  assert.equal(run(palm.state, line("mouse", 60, () => 0.5)).strokes.length, 1);
  assert.equal(run(palm.state, line("mouse", 60, () => 0.5, { button: 2 })).strokes.length, 0);
});

test("eraser: the tool, the pen's eraser end and its barrel button erase; a touched stroke is removed whole; undo and redo go stroke by stroke", () => {
  const style = { tool: "pen" as const, color: "#112233", size: 3 };
  let h = startHistory(emptyDoc(refs(1)));
  for (const y of [100, 200, 300]) {
    const st = run(penStart(), line("pen", y, (t) => 0.3 + 0.4 * t)).strokes[0];
    h = commit(h, addObj(h.now, inkFrom("b0", st.points, st.real, style)));
  }
  assert.equal(h.now.objects.length, 3);
  assert.deepEqual([strokeHit(h.now.objects[1] as Ink, 100, 203, 4), strokeHit(h.now.objects[1] as Ink, 100, 230, 4)], [true, false]);

  // the eraser tool, dragged across the middle stroke only
  const drag = run(penStart(), [ev("down", "pen", 90, 180), ev("move", "pen", 95, 190), ev("move", "pen", 100, 201), ev("up", "pen", 100, 201, 0)], "eraser");
  assert.equal(drag.strokes.length, 0, "the eraser draws nothing");
  let d = h.now;
  for (const [x, y] of drag.erased) d = eraseAt(d, "b0", x, y, 4);
  h = commit(h, d);
  assert.deepEqual(h.now.objects.map((o) => (o as Ink).points[0][1]), [100, 300], "the whole middle stroke is gone, the others untouched");

  // the eraser end of the pen (buttons 32) and the barrel button (buttons 2) erase while the pen tool is selected
  for (const buttons of [32, 2]) {
    const flip = run(penStart(), [ev("down", "pen", 50, 100, 0.5, { buttons }), ev("move", "pen", 60, 100, 0.5, { buttons }), ev("up", "pen", 60, 100, 0, { buttons: 0 })], "pen");
    assert.deepEqual([flip.strokes.length, flip.erased.length], [0, 3]);
  }
  assert.equal(run(penStart(), [ev("down", "pen", 50, 100, 0.5, { button: 5 }), ev("up", "pen", 50, 100, 0, { buttons: 0 })], "pen").erased.length, 2);

  // undo / redo: one step per stroke (and per erase)
  h = undo(h); assert.equal(h.now.objects.length, 3, "undo brings the erased stroke back");
  h = undo(h); assert.equal(h.now.objects.length, 2);
  h = undo(h); assert.equal(h.now.objects.length, 1);
  h = redo(h); assert.equal(h.now.objects.length, 2);
  h = commit(h, dropObj(h.now, [h.now.objects[0].id]));
  assert.equal(redo(h), h, "a new action clears redo");
  h = undo(undo(undo(undo(h)))); assert.equal(h.now.objects.length, 0);
  assert.equal(undo(h), h);
  // typing in one field folds into a single step
  let t = startHistory(emptyDoc(refs(1)));
  for (const v of ["A", "Ad", "Ada"]) t = commit(t, { ...t.now, form: { name: v } }, "field:name");
  assert.equal(t.past.length, 1);
  assert.deepEqual(undo(t).now.form, {});
});

test("a pen stroke is saved as a filled outline; a highlighter stroke is see-through", async () => {
  const src = await flatPdf();
  const st = run(penStart(), line("pen", 150, (t) => 0.2 + 0.7 * t)).strokes[0];
  const pen = inkFrom("b0", st.points, st.real, { tool: "pen", color: "#1a3fb0", size: 3 });
  const hl = inkFrom("b0", st.points.map((p) => [p[0], p[1] + 40, p[2]] as Pt), st.real, { tool: "highlighter", color: "#ffe14a", size: 12 });
  const out = await applyEdits(src, edits(refs(2), [pen, hl]));
  const s = content((await reopen(out)).getPage(0));
  const added = s.slice(s.indexOf("Hello highlight") > -1 ? s.indexOf("ET") : 0);
  assert.ok((added.match(/ c\n| c /g) ?? []).length > 40, "curves, not straight segments");
  assert.match(added, /0\.10\d* 0\.24\d* 0\.69\d* rg/, "filled with the pen's colour");
  assert.equal((added.match(/\bgs\b/g) ?? []).length, 1, "only the highlighter stroke sets transparency");
  assert.ok(!/\bS\b/.test(added.replace(/BT[\s\S]*?ET/g, "")), "filled, not stroked");
});

// ── The rest ─────────────────────────────────────────────
test("the view matrix agrees with pdf.js for every turn, and sizes swap when a page is on its side", async () => {
  const task = getDocument({ data: new Uint8Array(await flatPdf()), verbosity: 0 }), page = await (await task.promise).getPage(1);
  for (const rot of [0, 90, 180, 270]) {
    const vp = page.getViewport({ scale: 1.5, rotation: rot }), m = viewMatrix([0, 0, 300, 400], rot, 1.5);
    assert.deepEqual(m.map((n) => Math.round(n * 1e6) / 1e6), vp.transform.map((n: number) => Math.round(n * 1e6) / 1e6), `turn ${rot}`);
    assert.deepEqual(viewSize([0, 0, 300, 400], rot, 1.5), [vp.width, vp.height]);
    const [x, y] = at(inv(m), ...at(m, 123, 45));
    assert.ok(Math.abs(x - 123) < 1e-9 && Math.abs(y - 45) < 1e-9);
  }
  await task.destroy();
});

test("saving sets the Producer, which is how the OS knows its own PDFs; big PDFs are refused for editing", async () => {
  const src = await flatPdf();
  assert.equal((await inspect(src)).ours, false);
  const out = await applyEdits(src, { pages: null, objects: [], form: {} });
  assert.equal((await reopen(out)).getProducer(), PRODUCER);
  assert.equal(PRODUCER, OS_NAME);
  assert.equal((await inspect(out)).ours, true);
  assert.deepEqual(editDecision(PDF_EDIT_MAX), { edit: true, why: null });
  const big = editDecision(PDF_EDIT_MAX + 1);
  assert.equal(big.edit, false);
  assert.match(big.why!, /50 MB/);
  assert.deepEqual(editDecision(0), { edit: true, why: null });
});

test("a password-protected PDF: the wrong password is refused by name, the right one opens it, and it is saved without the password", async () => {
  const doc = await PDFDocument.create(); doc.addPage([200, 200]).drawText("Secret plan", { x: 20, y: 100, size: 12 });
  doc.encrypt({ userPassword: "open sesame", ownerPassword: "owner" });
  const locked = await doc.save();
  await assert.rejects(() => inspect(locked), (e: any) => e instanceof PdfError && e.code === "password");
  await assert.rejects(() => inspect(locked, "nope"), (e: any) => e instanceof PdfError && e.code === "password");
  const info = await inspect(locked, "open sesame");
  assert.equal(info.encrypted, true);
  const out = await applyEdits(locked, edits(baseRefs(info.pages), [{ ...textAt("b0", 20, 50, 0), text: "Added" }]), { password: "open sesame" });
  assert.equal((await inspect(out)).encrypted, false, "no password needed any more");
  assert.deepEqual((await textOn(out, 1)).map((i) => i.str).sort(), ["Added", "Secret plan"]);
  await assert.rejects(() => inspect(new TextEncoder().encode("not a pdf at all")), (e: any) => e instanceof PdfError && e.code === "broken");
});

test("the demo sample is a two-page order form with real fields and a flat second page", async () => {
  const bytes = await demoPdf(), info = await inspect(bytes);
  assert.equal(info.pages.length, 2);
  const types = info.fields.map((f) => f.type);
  for (const t of ["text", "dropdown", "checkbox", "radio"]) assert.ok(types.includes(t as any), t);
  assert.equal(info.fields.filter((f) => f.type === "checkbox").length, 2);
  assert.ok(info.fields.some((f) => f.type === "text" && f.multiline));
  assert.ok(info.fields.some((f) => f.dateFormat));
  assert.ok(info.fields.every((f) => f.widgets.every((w) => w.page === 0)), "page 2 is flat");
  assert.ok((await textOn(bytes, 1)).some((i) => /Parts Order Form/i.test(i.str)));
  assert.ok(bytes.length < 200_000);
});

test("a multi-line field set to automatic size is drawn at a reading size, not blown up to fill the box; its /DA is left as the file had it (countersigning round 2: filling in never changes a field's settings)", async () => {
  const src = await formPdf(), out = await applyEdits(src, { pages: null, objects: [], form: { notes: "Leave at the side door.\nCall first." } });
  const doc = await reopen(out), f = doc.getForm().getTextField("notes");
  assert.equal(f.acroField.getDefaultAppearance(), (await reopen(src)).getForm().getTextField("notes").acroField.getDefaultAppearance(), "its /DA as it was (a size too big for two lines, which reads as auto)");
  // what a reader draws for the field: its appearance stream
  const ap = new TextDecoder("latin1").decode(decodePDFRawStream(f.acroField.getWidgets()[0].dict.lookup(PDFName.of("AP"), PDFDict).lookup(PDFName.of("N")) as PDFRawStream).decode());
  assert.match(ap, /\b11 Tf\b/);
  assert.equal((ap.match(/ Tj\b/g) ?? []).length, 2, "both lines are drawn");
});

test("signing a changed copy of a signed PDF: the old signature is taken out, so the copy isn't 'already signed'", async () => {
  // a signature field with a (made-up) signature value, the way a signed PDF carries one
  const doc = await PDFDocument.create(), page = doc.addPage([300, 300]), ctx = doc.context;
  page.drawText("Agreement", { x: 20, y: 250, size: 14 });
  doc.getForm().createTextField("name").addToPage(page, { x: 20, y: 200, width: 120, height: 18 });
  const sig = ctx.register(ctx.obj({ Type: "Sig", Filter: "Adobe.PPKLite", SubFilter: "adbe.pkcs7.detached", ByteRange: [0, 10, 20, 30], Contents: PDFString.of("00") }));
  const field = ctx.register(ctx.obj({ FT: "Sig", T: PDFString.of("Signature1"), V: sig, Type: "Annot", Subtype: "Widget", Rect: [20, 100, 160, 140], P: page.ref, F: 132 }));
  (doc.catalog.lookup(PDFName.of("AcroForm"), PDFDict).lookup(PDFName.of("Fields"), PDFArray)).push(field);
  page.node.addAnnot(field);
  const src = await doc.save({ useObjectStreams: false });
  const has = (b: Uint8Array) => Buffer.from(b).includes("/ByteRange");
  assert.equal(has(src), true);
  assert.deepEqual((await inspect(src)).fields.map((f) => `${f.name}:${f.type}:${f.signed ?? ""}`), ["name:text:", "Signature1:signature:true"]);

  const kept = await applyEdits(src, { pages: null, objects: [], form: { name: "Ada" } });
  assert.equal(Buffer.from(await (await reopen(kept)).save({ useObjectStreams: false })).includes("/ByteRange"), true, "an ordinary save leaves the (now broken) signature in place, so it still reads as signed-then-changed");

  const dropped = await applyEdits(src, { pages: null, objects: [], form: { name: "Ada" } }, { dropSignatures: true });
  const again = await reopen(dropped);
  assert.equal(Buffer.from(await again.save({ useObjectStreams: false })).includes("/ByteRange"), false, "no signature dictionary is left");
  assert.deepEqual(again.getForm().getFields().map((f) => f.getName()), ["name"]);
  assert.equal(again.getForm().getTextField("name").getText(), "Ada");
  assert.equal(again.getPage(0).node.Annots()!.size(), 1, "the signature's widget is off the page too");
});

test("a drawn signature placed in an empty signature field's box uses the field up; one placed elsewhere leaves it", async () => {
  const doc = await PDFDocument.create(), page = doc.addPage([300, 300]), ctx = doc.context;
  doc.getForm().createTextField("name").addToPage(page, { x: 20, y: 200, width: 120, height: 18 });
  const field = ctx.register(ctx.obj({ FT: "Sig", T: PDFString.of("sign_here"), Type: "Annot", Subtype: "Widget", Rect: [20, 100, 160, 140], P: page.ref, F: 4 }));
  (doc.catalog.lookup(PDFName.of("AcroForm"), PDFDict).lookup(PDFName.of("Fields"), PDFArray)).push(field);
  page.node.addAnnot(field);
  const src = await doc.save();
  assert.deepEqual((await inspect(src)).fields.map((f) => `${f.name}:${f.type}:${f.signed}`), ["name:text:undefined", "sign_here:signature:false"]);
  const sig = (x: number, y: number): ImageObj => ({ id: "s", page: "b0", type: "image", image: "i", x, y, w: 100, h: 30, rot: 0, sig: true });
  const images = { i: { bytes: PNG, type: "png" as const } };
  const inBox = await applyEdits(src, { pages: null, objects: [sig(35, 105)], form: {}, images });
  assert.deepEqual((await reopen(inBox)).getForm().getFields().map((f) => f.getName()), ["name"]);
  const elsewhere = await applyEdits(src, { pages: null, objects: [sig(150, 200)], form: {}, images });
  assert.deepEqual((await reopen(elsewhere)).getForm().getFields().map((f) => f.getName()), ["name", "sign_here"]);
  const picture = await applyEdits(src, { pages: null, objects: [{ ...sig(35, 105), sig: false }], form: {}, images });
  assert.equal((await reopen(picture)).getForm().getFields().length, 2, "an ordinary picture isn't a signature");
});
