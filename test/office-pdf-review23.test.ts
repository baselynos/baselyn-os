// Review round 23. Four P2s, each with its class:
//  1. The kept copy (ops.ts formLive) is made whole again whenever a change alters what the form holds for every field
//     (NeedAppearances for words no font here writes, a font put in the default resources): $123, a script's format
//     kept as it is, is drawn again as 123 by a whole run once a field holds 漢, and the kept copy shows the same.
//  2. Every path that drops widgets uses one rule (prune.ts): a button field whose widget that was on goes is left off,
//     never another that shares its state turned on in its place (combine, tidy, the redaction's rebuild, the display).
//  3. An appearance that draws what no one sees (render mode 3, white on white, clipped out, a font of no size) never
//     agrees with a value: it's drawn again, and Flatten never keeps it in place of a field.
//  4. A kept appearance's look is what it draws, words and colour, every time: a script's red -12 is red on screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream, PDFString, type PDFPage } from "@cantoo/pdf-lib";
import { applyEdits, formLive, formLiveDrop, formResult, inspect } from "../src/office/pdf/ops.ts";
import { combine } from "../src/office/pdf/combine.ts";
import { appearanceLook, scanForm } from "../src/office/pdf/form.ts";
import { formContent, pageContent, parseContent, resourcesOf, walk } from "../src/office/pdf/content.ts";
import { own, type FieldValue } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
const js = (doc: PDFDocument, code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
const edits = (form: Record<string, FieldValue>, flattenForm = false) => ({ pages: null, objects: [], form, flattenForm }) as never;
const helv = (doc: PDFDocument) => doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" });
/** A widget's normal appearance, drawn exactly as given (Helvetica as /Helv), its field's /DA black 12 pt Helvetica. */
function drawn(doc: PDFDocument, t: { acroField: { dict: PDFDict; getWidgets(): { dict: PDFDict }[] } }, content: string, w = 150, h = 18) {
  t.acroField.dict.set(N("DA"), PDFString.of("/Helv 12 Tf 0 g"));
  t.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.flateStream(`/Tx BMC q ${content} Q EMC`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, w, h], Resources: { Font: { Helv: helv(doc) } } } as never)) }));
}
async function live(key: string, gen: number, bytes: Uint8Array, e: never) { const a = await formLive(key, gen, e); return a.need === "bytes" ? formLive(key, gen, e, { bytes }) : a; }

// ── 1: what the form holds for every field ──────────────
test("R23-1 a field holding 漢 (no font here writes it, nothing to paint it) asks readers to draw it (NeedAppearances): an untouched $123 (a script's format, kept) is judged by the form as it was opened, so it stays $123, in a whole run and in the kept copy alike, at every step", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 200]), f = doc.getForm();
  f.createTextField("A").addToPage(p, { x: 20, y: 150, width: 150, height: 18 });
  const s = f.createTextField("S"); s.addToPage(p, { x: 20, y: 100, width: 150, height: 18 }); s.setText("123");
  s.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'event.value = "$" + event.value;') }));
  drawn(doc, s, "BT /Helv 12 Tf 0 g 2 4 Td ($123) Tj ET");
  const bytes = await doc.save({ updateFieldAppearances: false }), key = "r23-1";
  const steps: Record<string, FieldValue>[] = [{}, { A: "x" }, { A: "漢" }, { A: "漢字" }, { A: "y" }, { A: "y", S: "5" }, {}];
  const shows: string[] = [];
  for (const [i, form] of steps.entries()) {
    const a = await live(key, i + 1, bytes, edits(form)), b = await formResult(bytes, edits(form));
    assert.deepEqual(a.res, b, `step ${i} ${JSON.stringify(form)}: the kept copy (${a.how} ${a.why ?? ""}) answers what a whole run does`);
    shows.push(own(b.fields, "S")!.look.text);
  }
  assert.deepEqual(shows, ["$123", "$123", "$123", "$123", "$123", "5", "$123"], "S as a save draws it at each step: never over as 123 because another field holds 漢");
  const saved = await PDFDocument.load(await applyEdits(bytes, edits({ A: "漢" })));
  assert.equal(String(saved.getForm().acroForm.dict.lookup(N("NeedAppearances"))), "true", "readers are asked to draw (A has no appearance)");
  assert.equal(appearanceLook(saved, saved.getForm().getTextField("S").acroField.getWidgets()[0].dict.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFStream, undefined)!.text, "$123", "S kept as it was");
  await formLiveDrop(key);
});

test("R23-1 a form with no default resources: the first value written puts a font in them, and a field nothing wrote (read with the form's resources) is judged by the resources the form was opened with: the kept copy and a whole run agree at every step", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 200]), f = doc.getForm();
  for (const [i, n] of ["A", "B"].entries()) f.createTextField(n).addToPage(p, { x: 20, y: 150 - i * 40, width: 150, height: 18 });
  const s = f.createTextField("S"); s.addToPage(p, { x: 200, y: 150, width: 150, height: 18 }); s.setText("7");
  s.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'event.value = "#" + event.value;') }));
  s.acroField.dict.set(N("DA"), PDFString.of("/Helv 12 Tf 0 g"));
  s.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.flateStream("/Tx BMC q BT /Helv 12 Tf 0 g 2 4 Td (#7) Tj ET Q EMC", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 150, 18] } as never)) })); // (no resources of its own: read with the form's)
  f.acroForm.dict.delete(N("DR"));
  const bytes = await doc.save({ updateFieldAppearances: false }), key = "r23-1b";
  const hows: string[] = [];
  for (const [i, form] of ([{}, { A: "1" }, { A: "1", B: "2" }, { B: "2" }] as Record<string, FieldValue>[]).entries()) {
    const a = await live(key, i + 1, bytes, edits(form)), b = await formResult(bytes, edits(form));
    assert.deepEqual(a.res, b, `step ${i}: the kept copy (${a.how} ${a.why ?? ""}) answers what a whole run does`);
    hows.push(`${a.how}${a.why ? `: ${a.why}` : ""}`);
  }
  await formLiveDrop(key);
  console.log(`# ${hows.join(", ")}`);
});

// ── 2: one rule for every path that drops widgets ────────
async function threeYes() {
  const doc = await PDFDocument.create(), ctx = doc.context, pages = [0, 1, 2].map(() => doc.addPage([300, 200]));
  const field = ctx.obj({ FT: "Btn", Ff: (1 << 15) | (1 << 14), T: PDFString.of("rg"), V: N("Yes"), Kids: [] }) as PDFDict, fref = ctx.register(field);
  pages.forEach((p, i) => {
    const ap = (on: boolean) => ctx.register(ctx.flateStream(on ? "q 0 g BT /ZaDb 10 Tf 2 3 Td (l) Tj ET Q" : " ", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 14, 14] } as never));
    const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", Rect: [20, 100, 34, 114], P: p.ref, Parent: fref, F: 4, AS: N(i === 0 ? "Yes" : "Off"), AP: { N: { Yes: ap(true), Off: ap(false) } } } as never));
    (field.lookup(N("Kids")) as PDFArray).push(w); p.node.addAnnot(w);
  });
  doc.getForm().acroForm.addField(fref);
  return doc.save();
}
test("R23-2 A, B and C share /Yes, A on: combining pages 2 and 3 leaves the group off (never B on), as deleting page 1 does, and as the display says", async () => {
  const src = await threeYes();
  const combined = await inspect(await combine([{ kind: "pdf", name: "f.pdf", bytes: src, pages: [1, 2] }]));
  const rg = combined.fields.find((f) => f.name === "rg")!;
  assert.equal(rg.value, "", "the group is off"); assert.equal(rg.picked, undefined);
  const saved = (await inspect(await applyEdits(src, { pages: [1, 2].map((index) => ({ id: `b${index}`, src: "base", index, rot: 0, box: [0, 0, 0, 0], rotate: 0 })), objects: [], form: {} } as never))).fields.find((f) => f.name === "rg")!;
  assert.deepEqual([saved.value, saved.picked], ["", undefined], "deleting page 1: the same");
  const raw = (await PDFDocument.load(await combine([{ kind: "pdf", name: "f.pdf", bytes: src, pages: [1, 2] }]))).getForm().getRadioGroup("rg").acroField;
  assert.equal(raw.dict.get(N("V"))?.toString(), "/Off");
  assert.deepEqual(raw.getWidgets().map((w) => w.dict.get(N("AS"))?.toString()), ["/Off", "/Off"]);
  const kept = await inspect(await combine([{ kind: "pdf", name: "f.pdf", bytes: src, pages: [0, 2] }]));
  assert.equal(kept.fields.find((f) => f.name === "rg")!.picked, kept.fields.find((f) => f.name === "rg")!.widgets[0].index, "A kept: A stays on");
});

// ── 3: what no one sees never agrees ─────────────────────
const HIDDEN: [string, string][] = [
  ["render mode 3 (invisible)", "BT /Helv 12 Tf 0 g 3 Tr 2 4 Td (12) Tj ET"],
  ["white on the white the appearance painted under it", "1 g 0 0 150 18 re f BT /Helv 12 Tf 1 g 2 4 Td (12) Tj ET"],
  ["blue on the blue the appearance painted under it", "0 0 1 rg 0 0 150 18 re f BT /Helv 12 Tf 0 0 1 rg 2 4 Td (12) Tj ET"],
  ["clipped out entirely", "0 0 0 0 re W n BT /Helv 12 Tf 0 g 2 4 Td (12) Tj ET"],
  ["outside its box", "BT /Helv 12 Tf 0 g 400 4 Td (12) Tj ET"],
  ["a font of no size", "BT /Helv 0 Tf 0 g 2 4 Td (12) Tj ET"],
  ["render mode 7 (clip only)", "BT /Helv 12 Tf 0 g 7 Tr 2 4 Td (12) Tj ET"],
  ["the value shown, and more drawn invisibly after it", "BT /Helv 12 Tf 0 g 2 4 Td (12) Tj 3 Tr (99) Tj ET"],
  ["stroked as well as filled (its outline's colour unread)", "BT /Helv 12 Tf 0 g 2 Tr 2 4 Td (12) Tj ET"],
];
test("R23-3 an appearance that draws its value where no one sees it (invisible, white on white, clipped out, outside its box, no size) never agrees: a save draws it again, and Flatten draws what shows", async () => {
  for (const [what, content] of HIDDEN) {
    const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), t = doc.getForm().createTextField("v");
    t.addToPage(p, { x: 20, y: 100, width: 150, height: 18 }); t.setText("12"); drawn(doc, t, content);
    const src = await doc.save({ updateFieldAppearances: false }), before = await PDFDocument.load(src), dr = before.getForm().acroForm.dict.lookupMaybe(N("DR"), PDFDict);
    const ap0 = before.getForm().getTextField("v").acroField.getWidgets()[0].dict.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFStream;
    assert.equal(appearanceLook(before, ap0, dr)!.hidden, true, `${what}: read as drawing what no one sees`);
    const out = await PDFDocument.load(await applyEdits(src, edits({}))), ap = out.getForm().getTextField("v").acroField.getWidgets()[0].dict.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFStream;
    const r = appearanceLook(out, ap, out.getForm().acroForm.dict.lookupMaybe(N("DR"), PDFDict))!;
    assert.deepEqual([r.text, r.hidden], ["12", false], `${what}: drawn again, so it shows 12`);
    const flat = await PDFDocument.load(await applyEdits(src, edits({}, true)));
    assert.equal(visible(flat, flat.getPage(0)), "12", `${what}: the flattened page shows 12`);
  }
});
/** The words a page shows (forms inside it too): glyphs filled, of some size, not white. */
function visible(doc: PDFDocument, page: PDFPage) {
  const ctx = doc.context; let out = "";
  const run = (ops: ReturnType<typeof parseContent>, res: ReturnType<typeof resourcesOf>, ctm: [number, number, number, number, number, number], depth: number) => walk(ctx, ops, res, ctm, {
    text: (_i, glyphs, ts, _c, _t, pen) => { for (const g of glyphs) if (g.u.trim() && ts.mode === 0 && ts.size > 0 && ts.fill !== "#ffffff" && g.box[2] > 0 && (!pen.clip || (g.box[0] < pen.clip[0] + pen.clip[2] && g.box[0] + g.box[2] > pen.clip[0]))) out += g.u; },
    form: (_i, _n, m, x) => { if (depth > 8) return; const fc = formContent(ctx, x, res); if (fc) run(fc.ops, fc.res, m as never, depth + 1); },
  });
  const src = pageContent(ctx, page.node.get(N("Contents")));
  if (src) run(parseContent(src), resourcesOf(ctx, page.node.get(N("Resources"))), [1, 0, 0, 1, 0, 0], 0);
  return out;
}

// ── 4: a kept appearance's look is what it draws ─────────
test("R23-4 a script's own format drawn red (-12, the letters the value has): on screen it's red, kept by the save, and red in the file", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), t = doc.getForm().createTextField("n");
  t.addToPage(p, { x: 20, y: 100, width: 150, height: 18 }); t.setText("-12");
  t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'if (event.value < 0) event.target.textColor = color.red; event.value = event.value;') }));
  drawn(doc, t, "BT /Helv 12 Tf 1 0 0 rg 2 4 Td (-12) Tj ET");
  const src = await doc.save({ updateFieldAppearances: false });
  const shown = own((await formResult(src, edits({}))).fields, "n")!;
  assert.ok(shown.field.scripted?.includes("format"), "(a format the OS doesn't run)");
  assert.deepEqual(shown.look, { text: "-12", red: true }, "red on screen, as it's drawn");
  const out = await PDFDocument.load(await applyEdits(src, edits({}))), r = appearanceLook(out, out.getForm().getTextField("n").acroField.getWidgets()[0].dict.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFStream, undefined)!;
  assert.deepEqual([r.text, r.fills.every((c) => c === "#ff0000")], ["-12", true], "kept by the save, red");
  void scanForm;
});
