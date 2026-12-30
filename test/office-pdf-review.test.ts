// Office → PDF: regression tests for the review findings (redaction leaks, the agent API's signature check, saving
// bookmarks, combined forms' calculations, separator styles, the font fallback, replies to new highlights). Each one
// failed on the code before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { unzlibSync } from "fflate";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, StandardFonts, decodePDFRawStream } from "@cantoo/pdf-lib";
import { leftovers, redact } from "../src/office/pdf/redact.ts";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { describeForm, fillFile } from "../src/office/pdf/agentform.ts";
import { combine } from "../src/office/pdf/combine.ts";
import { fillForm, scanForm } from "../src/office/pdf/form.ts";
import { calcInputs, recalc } from "../src/office/pdf/formcalc.ts";
import { editsFrom, emptyDoc, type Mark, type NoteObj, type PageRef } from "../src/office/pdf/model.ts";
import { holds, pdfjsPages, rawText, reopen, resourceOf } from "./office-pdf-helpers.ts";

const N = (s: string) => PDFName.of(s);
const js = (doc: PDFDocument, code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
/** One page whose content is `content`, Helvetica as /F1; `res` adds to the resources (or, with `inherit`, they live on
 *  the /Pages node instead of the page). */
async function page(content: string, more?: (doc: PDFDocument, res: PDFDict) => void, inherit = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([612, 792]), ctx = doc.context;
  const res = ctx.obj({ Font: ctx.obj({ F1: ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" })) }) }) as PDFDict;
  more?.(doc, res);
  if (inherit) { p.node.delete(N("Resources")); doc.catalog.lookup(N("Pages"), PDFDict).set(N("Resources"), res); } else p.node.set(N("Resources"), res);
  p.node.set(N("Contents"), ctx.register(ctx.flateStream(content)));
  return doc.save();
}
/** The pictures in a file, but the soft masks that go with them. */
const images = async (bytes: Uint8Array) => { const d = await reopen(bytes), out: PDFRawStream[] = [], masks = new Set<unknown>(); for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream) { const m = o.dict.lookup(N("SMask")); if (m) masks.add(m); } for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream && o.dict.get(N("Subtype")) === N("Image") && !masks.has(o)) out.push(o); return out; };

test("#1 a page that inherits its pictures from the page tree: the original picture isn't left in the file", async () => {
  const px = new Uint8Array(100 * 100 * 3); for (let k = 0; k < 100 * 100; k++) px.set([17, 99, 201], k * 3);
  const src = await page("q 200 0 0 200 100 400 cm /Im1 Do Q", (doc, res) => res.set(N("XObject"), doc.context.obj({ Im1: doc.context.register(doc.context.flateStream(px, { Type: "XObject", Subtype: "Image", Width: 100, Height: 100, ColorSpace: "DeviceRGB", BitsPerComponent: 8 })) })), true);
  const { bytes } = await redact(src, [{ page: 0, rects: [[100, 450, 100, 100]] }]);
  const imgs = await images(bytes);
  assert.equal(imgs.length, 1, "only the cleaned copy is in the file");
  const data = unzlibSync(imgs[0].contents);
  assert.deepEqual(Array.from(data.subarray((50 * 100 + 10) * 3, (50 * 100 + 10) * 3 + 3)), [0, 0, 0]);
  const out = await reopen(bytes), own = resourceOf(out, 0, "XObject", "Im1") as PDFRawStream;
  assert.ok(own.dict.has(N("SMask")) && unzlibSync(own.contents)[(50 * 100 + 10) * 3 + 1] === 0, "the page's own resources hold the cleaned copy");
  assert.ok(!out.catalog.lookup(N("Pages"), PDFDict).has(N("Resources")), "nothing is handed down the page tree in a rebuilt copy");
});

test("#2 a named property list's actual text goes with the text it described", async () => {
  const src = await page("/Span /Secret BDC BT /F1 12 Tf 50 700 Td (Hidden name) Tj ET EMC", (doc, res) => res.set(N("Properties"), doc.context.obj({ Secret: doc.context.register(doc.context.obj({ ActualText: PDFString.of("ACTUALSECRET"), Alt: PDFString.of("ALTSECRET") })) })));
  const mark = { page: 0, rects: [[45, 695, 120, 20]] as [number, number, number, number][] };
  const { bytes } = await redact(src, [mark]);
  const raw = await rawText(bytes);
  assert.ok(!raw.includes("ACTUALSECRET") && !raw.includes("ALTSECRET") && !holds(raw, "ACTUALSECRET"));
  assert.equal(await leftovers(bytes, [mark]), 0);
});

test("#3 a curve that touches a mark and can't be cut exactly goes whole", async () => {
  const { bytes, report } = await redact(await page("0 0 m 200 200 200 0 400 200 c S"), [{ page: 0, rects: [[190, 90, 20, 20]] }]);
  assert.equal(report.shapes, 1);
  assert.ok(!/200 200 200 0 400 200 c/.test(await rawText(bytes)), "the curve isn't in the file");
});

test("#4 a glyph only partly under a mark is taken out, and leftovers() checks with the same any-overlap rule", async () => {
  const src = await page("BT /F1 12 Tf 50 300 Td (SECRET) Tj ET"), mark = { page: 0, rects: [[45, 308, 100, 2]] as [number, number, number, number][] };
  const { bytes, report } = await redact(src, [mark]);
  assert.equal(report.glyphs, 6);
  assert.doesNotMatch((await pdfjsPages(bytes))[0].text, /S|E|C|R|T/);
  assert.equal(await leftovers(src, [mark]), 6, "on the original, leftovers() sees all six touching the mark");
  assert.equal(await leftovers(bytes, [mark]), 0);
});

test("#5 a removed note's reply and popup don't keep it in the file", async () => {
  const src = await page("BT /F1 12 Tf 50 700 Td (Words) Tj ET", (doc) => {
    const ctx = doc.context, p = doc.getPage(0);
    const note = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [100, 100, 120, 120], Contents: PDFString.of("NOTESECRET") }));
    const popup = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Popup", Rect: [300, 300, 400, 400], Parent: note }));
    const reply = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [500, 500, 520, 520], IRT: note, RT: "R", Contents: PDFHexString.fromText("a reply") }));
    (ctx.lookup(note) as PDFDict).set(N("Popup"), popup);
    const el = ctx.register(ctx.obj({ Type: "StructElem", S: "Annot", Pg: p.ref, K: ctx.obj({ Type: "OBJR", Obj: note }) }));
    doc.catalog.set(N("StructTreeRoot"), ctx.register(ctx.obj({ Type: "StructTreeRoot", K: [el] })));
    p.node.set(N("Annots"), ctx.obj([note, popup, reply]));
  });
  const { bytes } = await redact(src, [{ page: 0, rects: [[95, 95, 30, 30]] }]);
  const raw = await rawText(bytes);
  assert.ok(!holds(raw, "NOTESECRET"), "the note's words aren't anywhere in the file");
  assert.equal((await reopen(bytes)).getPage(0).node.Annots()?.size() ?? 0, 0, "its popup and its reply went with it");
});

test("#7 an invisible digital signature (a 0×0 widget) still makes the PDF signed for the agent API", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 300]), form = doc.getForm(), ctx = doc.context;
  form.createTextField("name").addToPage(p, { x: 20, y: 200, width: 150, height: 20 });
  const sig = ctx.register(ctx.obj({ Type: "Sig", Filter: "Adobe.PPKLite", SubFilter: "adbe.pkcs7.detached", ByteRange: [0, 10, 20, 10], Contents: PDFHexString.of("00") }));
  const field = ctx.register(ctx.obj({ FT: "Sig", T: PDFString.of("Signature1"), V: sig, Type: "Annot", Subtype: "Widget", Rect: [0, 0, 0, 0], F: 132, P: p.ref }));
  form.acroForm.dict.lookup(N("Fields"), PDFArray).push(field); p.node.Annots()!.push(field);
  form.acroForm.dict.set(N("SigFlags"), PDFNumber.of(3));
  const bytes = await doc.save();
  assert.equal((await describeForm(bytes)).signed, true);
  await assert.rejects(fillFile(bytes, { name: "x" }), /digitally signed/);
});

test("#8 bookmarks and page labels made in the editor are in what it saves, and come back on opening", async () => {
  const d0 = await PDFDocument.create(); for (let i = 0; i < 3; i++) d0.addPage([300, 300]);
  const src = await d0.save(), pages: PageRef[] = [0, 1, 2].map((i) => ({ id: `b${i}`, src: "base", index: i, rot: 0, box: [0, 0, 300, 300], rotate: 0 }));
  const doc = { ...emptyDoc(pages), outline: [{ id: "x", title: "Chapter two", page: "b1", top: null, open: false, kids: [] }], labels: [{ start: 0, style: "r" as const, prefix: "", first: 1 }] };
  const e = editsFrom(doc, { author: "Kira Owner" });
  for (const k of Object.keys(emptyDoc(pages)).filter((k) => k !== "objects")) assert.equal((e as any)[k], (doc as any)[k], `the save carries ${k}`);
  const back = await inspect(await applyEdits(src, e));
  assert.deepEqual(back.outline.map((b) => [b.title, b.page]), [["Chapter two", "b1"]]);
  assert.deepEqual(back.labels, doc.labels);
});

/** An order form: qty and price, and a total worked out from them (simplified field notation), in /CO. */
async function order(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 300]), form = doc.getForm();
  const add = (n: string, x: number) => { const f = form.createTextField(n); f.addToPage(p, { x, y: 200, width: 80, height: 20 }); return f; };
  add("qty", 20); add("price", 110); const total = add("total", 200), sum = add("sum", 290);
  total.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, '/** BVCALC qty * price EVCALC **/ event.value = AFMakeNumber(getField("qty").value) * AFMakeNumber(getField("price").value)') }));
  sum.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM", new Array ("total", "qty"));') }));
  form.acroForm.dict.set(N("CO"), doc.context.obj([doc.context.getObjectRef(total.acroField.dict)!, doc.context.getObjectRef(sum.acroField.dict)!]));
  return doc.save();
}
test("#9 a combined form's renamed copy calculates from its own fields, in its own order", async () => {
  const one = await order(), out = await combine([{ kind: "pdf", name: "A.pdf", bytes: one }, { kind: "pdf", name: "B.pdf", bytes: one }]);
  const info = await inspect(out), f = (n: string) => info.fields.find((x) => x.name === n)!;
  assert.equal(f("total (2)").calc?.kind, "sfn"); assert.deepEqual(calcInputs(f("total (2)").calc!), ["qty (2)", "price (2)"]);
  assert.deepEqual(f("sum (2)").calc, { kind: "simple", op: "SUM", fields: ["total (2)", "qty (2)"] });
  assert.ok(f("total (2)").calcOrder !== undefined && f("sum (2)").calcOrder! > f("total (2)").calcOrder!, "the copy's /CO came along, in order");
  const filled = await reopen(await applyEdits(out, { pages: null, objects: [], form: { qty: "1", price: "1", "qty (2)": "2", "price (2)": "5" } }));
  const get = (n: string) => filled.getForm().getTextField(n).getText();
  assert.equal(get("total"), "1"); assert.equal(get("total (2)"), "10"); assert.equal(get("sum (2)"), "12");
});

test("#10 each input of a calculation is read with its own separator style: \"1,50\" in a 1.234,56 field is one and a half", () => {
  assert.deepEqual(recalc([{ name: "t", calc: { kind: "simple", op: "SUM", fields: ["a", "b"] } }], { a: "1,50", b: "2,25" }, ["a", "b", "t"], { a: 2, b: 2 }), { t: "3.75" });
});

test("#11 a field whose /Helv can't write the text gets a standard Helvetica that can, never a blank appearance", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 300]), form = doc.getForm();
  const t = form.createTextField("t"); t.addToPage(p, { x: 20, y: 200, width: 200, height: 20 });
  form.acroForm.dict.set(N("DR"), doc.context.obj({ Font: doc.context.obj({ Helv: doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Symbol" })) }) }));
  t.acroField.dict.set(N("DA"), PDFString.of("/Helv 0 Tf 0 g")); for (const w of t.acroField.getWidgets()) w.dict.delete(N("DA"));
  const d = await PDFDocument.load(await doc.save()), r = fillForm(d, { t: "Hello" });
  assert.deepEqual(r.noAppearance, []);
  const w = scanForm(d).nodes.get("t")!.widgets[0].dict, ap = new TextDecoder("latin1").decode(decodePDFRawStream(w.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFRawStream).decode());
  assert.doesNotMatch(ap, /<>\s*Tj/); assert.match(ap, /\/HelvW \d/);
});

test("#12 a reply to a highlight made in the same session is saved, pointing at it", async () => {
  const d0 = await PDFDocument.create(), font = await d0.embedFont(StandardFonts.Helvetica); d0.addPage([300, 300]).drawText("Words here", { x: 20, y: 200, size: 12, font });
  const date = "2026-03-09T18:00:00.000Z", pages: PageRef[] = [{ id: "b0", src: "base", index: 0, rot: 0, box: [0, 0, 300, 300], rotate: 0 }];
  const mark: Mark = { id: "m1", page: "b0", type: "mark", kind: "highlight", color: "#ffe14a", rects: [[20, 196, 60, 14]], text: [[20, 196, 60, 14]], author: "Kira", date };
  const reply: NoteObj = { id: "n1", page: "b0", type: "note", x: 20, y: 196, w: 20, h: 20, rot: 0, text: "Agreed", author: "Kira", date, color: "#ffd84a", replyTo: "m1" };
  const c = (await inspect(await applyEdits(await d0.save(), { pages, objects: [mark, reply], form: {} }))).comments;
  const hl = c.find((x) => x.kind === "Highlight")!, rep = c.find((x) => x.text === "Agreed");
  assert.ok(rep, "the reply was saved"); assert.equal(rep!.replyTo, hl.key);
});
