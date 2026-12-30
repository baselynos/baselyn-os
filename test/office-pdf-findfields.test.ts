// Office → PDF: Find fields (src/office/pdf/findfields.ts). Flat forms with their truth lists (test/office-pdf-flatforms.ts):
// a W-9-like page and a purchase order, drawn as vector lines and text, and scanned (a picture of the page, no text
// layer). Where each asks to be filled in is found (precision and recall against the truth, printed), labelled from
// the words beside it, on pages turned every way; nothing where text or a real field already is; and the fillable copy
// is a form every reader fills: pdf-lib, pdf.js, and PDFKit with BWOS_PDFKIT=1. Round 20: a form already marked (an X,
// a filled circle, a tick, a slash, a box and a blank struck through) has suggestions only where nothing is drawn, and a
// box on a turned page gets a field sized to it as it's turned.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, StandardFonts, decodePDFRawStream, degrees } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { findIn, namesFor, viewOf, type Found } from "../src/office/pdf/findfields.ts";
import { findFields, makeFillable } from "../src/office/pdf/ops.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { FLAT_FORMS, SCAN_TRUTH, scanned, score, type Truth } from "./office-pdf-flatforms.ts";
import { PDFKIT_ON, pdfkit } from "./office-pdf-readers.ts";

const find = async (b: Uint8Array) => findIn(await PDFDocument.load(b), { bytes: b, reader: pdfjsReader });
const report = (what: string, s: ReturnType<typeof score>, n: number) => console.log(`${what}: ${n} found, recall ${s.recall.toFixed(2)}, precision ${s.precision.toFixed(2)}, labels ${s.labels.toFixed(2)}`);
const fail = (s: ReturnType<typeof score>) => JSON.stringify({ missed: s.missed, extra: s.extra.map((e) => [e.kind, e.how, e.rect.map(Math.round), e.label]), labels: s.wrongLabels });

test("a vector flat form: every fill-in line, labelled box, check square, comb and empty table cell is found and named from its words, and nothing else", async () => {
  for (const ff of FLAT_FORMS) {
    const found = await find(await ff.build()), s = score(found, ff.truth);
    report(`${ff.name} (vector)`, s, found.length);
    assert.equal(s.recall, 1, `${ff.name}: ${fail(s)}`);
    assert.equal(s.precision, 1, `${ff.name}: ${fail(s)}`);
    assert.equal(s.labels, 1, `${ff.name}: ${fail(s)}`);
    assert.ok(found.every((f) => !f.scan && f.rot === (ff.turned ?? 0)));
  }
});

test("a scanned copy (a picture, no text layer): the same places from its pixels, with no labels to name them by", async () => {
  for (const ff of FLAT_FORMS) {
    const found = await find(await scanned(await ff.build())), s = score(found, SCAN_TRUTH[ff.name]);
    report(`${ff.name} (scan)`, s, found.length);
    assert.ok(s.recall >= 0.95, `${ff.name}: ${fail(s)}`);
    assert.ok(s.precision >= 0.95, `${ff.name}: ${fail(s)}`);
    assert.ok(found.every((f) => f.scan && f.label === ""));
  }
});

test("a page turned 90°, 180° or 270° (its content drawn to read upright): the same places in its view, each turned with the page", async () => {
  const turn = async (b: Uint8Array, rot: number) => {
    const d = await PDFDocument.load(b), p = d.getPage(0), W = 612, H = 792, m = rot === 90 ? `0 1 -1 0 ${H} 0` : rot === 180 ? `-1 0 0 -1 ${W} ${H}` : `0 -1 1 0 0 ${W}`;
    p.node.wrapContentStreams(d.context.register(d.context.flateStream(`q ${m} cm\n`)), d.context.register(d.context.flateStream("\nQ")));
    for (const a of p.node.Annots()?.asArray() ?? []) p.node.Annots()!.remove(p.node.Annots()!.indexOf(a)); // (the real field's box isn't turned with it: left out)
    if (rot !== 180) p.setMediaBox(0, 0, H, W);
    p.setRotation(degrees(rot));
    return d.save();
  };
  for (const ff of FLAT_FORMS.filter((x) => !x.turned)) for (const rot of [90, 180, 270]) for (const scan of [false, true]) {
    let b = await turn(await ff.build(), rot); if (scan) b = await scanned(b);
    const found = await find(b), v = viewOf(rot === 180 ? [0, 0, 612, 792] : [0, 0, 792, 612], rot);
    const inView = found.map((f) => { const p = [v.to(f.rect[0], f.rect[1]), v.to(f.rect[0] + f.rect[2], f.rect[1] + f.rect[3])]; return { ...f, rect: [Math.min(p[0][0], p[1][0]), Math.min(p[0][1], p[1][1]), Math.abs(p[0][0] - p[1][0]), Math.abs(p[0][1] - p[1][1])] }; });
    const truth: Truth[] = (scan ? SCAN_TRUTH[ff.name] : ff.truth.concat(ff.name === "w9" ? [{ kind: "text", rect: [36, 200, 264, 14] }] : []));
    const s = score(inView, truth);
    assert.ok(s.recall >= 0.95 && s.precision >= 0.95, `${ff.name} turned ${rot}${scan ? ", scanned" : ""}: ${fail(s)}`);
    assert.ok(found.every((f) => f.rot === rot), "each place turned with its page");
  }
});

test("nothing is suggested where words or a real form field already are: the title box, the instructions, a heavy separator, a box holding a field", async () => {
  const w9 = FLAT_FORMS.find((f) => f.name === "w9")!, found = await find(await w9.build());
  const hits = (r: number[]) => found.filter((f) => f.rect[0] < r[0] + r[2] && f.rect[0] + f.rect[2] > r[0] && f.rect[1] < r[1] + r[3] && f.rect[1] + f.rect[3] > r[1]);
  assert.deepEqual(hits([36, 730, 540, 50]), [], "the title box (words across it)");
  assert.deepEqual(hits([36, 300, 540, 45]), [], "the certification paragraph");
  assert.deepEqual(hits([36, 285, 540, 10]), [], "the heavy separator line");
  assert.deepEqual(hits([36, 200, 264, 24]), [], "the box that already holds a real form field");
  // a line under words isn't a place: underlined text
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = await doc.embedFont(StandardFonts.Helvetica);
  p.drawText("Important notice", { x: 20, y: 100, size: 12, font: f }); p.drawLine({ start: { x: 20, y: 98 }, end: { x: 112, y: 98 }, thickness: 0.6 });
  p.drawText("Name", { x: 20, y: 60, size: 10, font: f }); p.drawLine({ start: { x: 52, y: 58 }, end: { x: 250, y: 58 }, thickness: 0.6 });
  const got = await find(await doc.save());
  assert.deepEqual(got.map((x) => [x.kind, x.label, Math.round(x.rect[0]), Math.round(x.rect[1])]), [["text", "Name", 52, 58]]);
});

test("field names come from the labels: the line number and asides go, dots go, each is unique, and a place with no label is Box 1, a square Check 1", () => {
  const list: { label: string; kind: Found["kind"] }[] = [
    { label: "1 Name (as shown on your income tax return)", kind: "text" }, { label: "5a. Address (number, street)", kind: "text" }, { label: "C Corporation", kind: "check" },
    { label: "Signature of U.S. person", kind: "text" }, { label: "Item", kind: "text" }, { label: "Item", kind: "text" }, { label: "", kind: "text" }, { label: "", kind: "check" }, { label: "", kind: "comb" },
    { label: "x".repeat(80), kind: "text" },
  ];
  assert.deepEqual(namesFor(list, ["Box 1"]), ["Name", "Address", "C Corporation", "Signature of US person", "Item", "Item 2", "Box 2", "Check 1", "Box 3", "x".repeat(60)]);
});

test("the fillable copy is a form every reader fills: text fields, check boxes and combs (MaxLen, one character a box) named from their labels, with their labels as tooltips, holding what was typed", async () => {
  const w9 = FLAT_FORMS.find((f) => f.name === "w9")!, src = await w9.build(), found = await findFields(src);
  const typed = found.map((f) => ({ ...f, value: f.label.startsWith("1 Name") ? "Ada Quill" : f.label === "C Corporation" ? true : f.kind === "comb" && f.cells === 3 && f.rect[1] > 400 ? "123" : undefined }));
  const r = await makeFillable(src, null, typed);
  assert.deepEqual(r.refused, []);
  assert.equal(r.fields.length, found.length);
  const form = (await PDFDocument.load(r.bytes)).getForm();
  assert.equal(form.getFields().length, found.length + 1, "plus the field the page already had");
  assert.equal(form.getTextField("Name").getText(), "Ada Quill");
  assert.equal(form.getCheckBox("C Corporation").isChecked(), true);
  assert.equal(form.getCheckBox("S Corporation").isChecked(), false);
  const ssn = form.getTextField("Social security number");
  assert.equal(ssn.getMaxLength(), 3); assert.ok(ssn.isCombed()); assert.equal(ssn.getText(), "123");
  assert.equal((form.getTextField("Name").acroField.dict.lookup(PDFName.of("TU")) as PDFString).decodeText(), "1 Name (as shown on your income tax return)");
  // pdf.js: every widget, the comb's MaxLen, the values
  const task = getDocument({ data: r.bytes.slice(), verbosity: 0 }), pdf = await task.promise;
  try {
    const w = ((await (await pdf.getPage(1)).getAnnotations()) as any[]).filter((a) => a.subtype === "Widget");
    assert.equal(w.length, found.length + 1);
    assert.equal(w.find((a) => a.fieldName === "Name").fieldValue, "Ada Quill");
    assert.equal(w.find((a) => a.fieldName === "Social security number").maxLen, 3);
    assert.equal(w.find((a) => a.fieldName === "C Corporation").fieldValue, w.find((a) => a.fieldName === "C Corporation").exportValue);
  } finally { await task.destroy(); }
  if (PDFKIT_ON) {
    const kit = pdfkit(r.bytes), annots = kit.pages!.flatMap((p) => p.annotations).filter((a) => a.field);
    assert.equal(annots.length, found.length + 1, "PDFKit sees every field");
    assert.ok(annots.some((a) => a.field === "Name" && a.value === "Ada Quill"), "PDFKit reads the name");
    assert.ok(annots.some((a) => a.field === "C Corporation" && a.state === "on"), "PDFKit sees the box ticked");
    assert.ok(annots.some((a) => a.field === "Social security number" && a.value === "123"), "PDFKit reads the comb");
  }
  // the original is never touched, and a signed PDF is refused
  assert.deepEqual(await findFields(src), found, "found the same again: nothing was written into it");
  const sd = await PDFDocument.load(src);
  sd.context.register(sd.context.obj({ Type: "Sig", Filter: "Adobe.PPKLite", ByteRange: [0, 10, 20, 10], Contents: PDFString.of("x") }));
  sd.getForm().acroForm.dict.set(PDFName.of("SigFlags"), sd.context.obj(3));
  await assert.rejects(makeFillable(await sd.save(), null, typed), /digitally signed/);
});

test("R20-6 a box 20 by 150 on a page turned 90° (150 by 20 as it's shown): its field's size is auto, so what's typed is drawn to fit the box as it's turned, never at 133 points", async () => {
  const src = await FLAT_FORMS.find((f) => f.name === "turned")!.build(), found = await findFields(src), name = found.find((f) => f.label === "Name")!;
  assert.deepEqual([name.rot, name.rect.map(Math.round)], [90, [72, 80, 20, 150]]);
  const r = await makeFillable(src, null, found.map((f) => ({ ...f, value: f === name ? "Ada Quill" : undefined })));
  const tf = (await PDFDocument.load(r.bytes)).getForm().getTextField("Name"), w = tf.acroField.getWidgets()[0];
  const da = (d: PDFDict) => (d.lookup(PDFName.of("DA")) as PDFString | undefined)?.decodeText();
  assert.match(da(tf.acroField.dict) ?? "", /\/\S+ 0 Tf/, "auto size");
  for (const d of [w.dict]) if (da(d)) assert.match(da(d)!, /\/\S+ 0 Tf/, "auto size on its widget too");
  assert.equal(w.dict.lookup(PDFName.of("MK"), PDFDict).lookup(PDFName.of("R"))?.toString(), "90", "turned with its page");
  const ap = w.dict.lookup(PDFName.of("AP"), PDFDict).lookup(PDFName.of("N")) as PDFRawStream;
  const sizes = [...new TextDecoder("latin1").decode(decodePDFRawStream(ap).decode()).matchAll(/([\d.]+) Tf/g)].map((m) => +m[1]);
  assert.ok(sizes.length && sizes.every((z) => z > 4 && z <= 16), `drawn to fit 20 points (${sizes.join(", ")})`);
  assert.equal(tf.getText(), "Ada Quill");
});

test("a PDF whose places already hold fields, or that has none, gets no suggestions", async () => {
  const doc = await PDFDocument.create(); doc.addPage([300, 200]).drawText("A letter, nothing to fill in.", { x: 20, y: 100, size: 11, font: await doc.embedFont(StandardFonts.Helvetica) });
  assert.deepEqual(await find(await doc.save()), []);
  const table = FLAT_FORMS.find((f) => f.name === "table")!, made = await makeFillable(await table.build(), null, await findFields(await table.build()));
  assert.deepEqual(await find(made.bytes), [], "its fillable copy: every place is a field now");
});
