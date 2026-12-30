// Review round 25. Round 24's calculation map, and a multi-line appearance's lines:
//  1. The map is per copy of a source's pages, not per source: a page brought in twice (Insert from another PDF, the
//     same file; Combine with pages 1,1) is two copies, each with fields of its own, and each copy's totals read that
//     copy's fields. Then the property: random forms, random pages with some asked for twice: every total in every copy
//     is what that copy's own fields give, and every script a reader runs (no name that isn't a field).
//  2. (in test/office-pdf-review24.test.ts) a calculation never names a field that isn't there: 0 in simplified field
//     notation, left out of AFSimple_Calculate's list; every name in every script is a field, and each script runs the
//     way a reader runs it.
//  3. A multi-line appearance reads as the lines it draws: a script's "123 MAIN ST" and "BOSTON" on two lines show as
//     two lines, wherever Td, TD, T* or ' moves down a line; words drawn in pieces on one line stay one line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString, type PDFPage } from "@cantoo/pdf-lib";
import { applyEdits, formResult, inspect, insertFrom } from "../src/office/pdf/ops.ts";
import { combine } from "../src/office/pdf/combine.ts";
import { numberText } from "../src/office/pdf/formcalc.ts";
import { own } from "../src/office/pdf/model.ts";
import { calcScripts, namesMissing, runCalcs } from "./office-pdf-calcscripts.ts";

const N = (s: string) => PDFName.of(s);
const js = (doc: PDFDocument, code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
const SUM = (names: string[]) => `AFSimple_Calculate("SUM", new Array (${names.map((n) => JSON.stringify(n)).join(", ")}));`;
const SFN = (expr: string) => `/** BVCALC ${expr} EVCALC **/ event.value = ${expr.replace(/[A-Za-z_][\w.]*/g, (n) => `AFMakeNumber(getField(${JSON.stringify(n)}).value)`)};`;
function field(doc: PDFDocument, page: PDFPage, name: string, value: string, y: number, calc?: string) {
  const t = doc.getForm().createTextField(name);
  t.addToPage(page, { x: 20, y, width: 150, height: 18 }); t.setText(value);
  if (calc) t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, calc) }));
  return t;
}

// ── 1 ────────────────────────────────────────────────────
test("R25-1 page 1 of a form put in twice, from itself: three Amounts and three Totals, each Total reading its own copy's Amount (both read the last copy's)", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]);
  field(doc, p, "Amount", "5", 150); field(doc, p, "Total", "999", 100, SUM(["Amount"])); field(doc, p, "Grand", "999", 60, SFN("Total + Amount"));
  const src = await doc.save(), both = await insertFrom(src, src, [0, 0], 1), info = await inspect(both);
  assert.deepEqual(info.fields.map((f) => f.name).sort(), ["Amount", "Amount (2)", "Amount (3)", "Grand", "Grand (2)", "Grand (3)", "Total", "Total (2)", "Total (3)"]);
  const filled = await inspect(await applyEdits(both, { pages: null, objects: [], form: { "Amount (2)": "7", "Amount (3)": "11" } } as never));
  const v = (n: string) => filled.fields.find((f) => f.name === n)!.value;
  assert.deepEqual([v("Total"), v("Total (2)"), v("Total (3)")], ["5", "7", "11"], "each copy's Total, its own copy's Amount");
  assert.deepEqual([v("Grand"), v("Grand (2)"), v("Grand (3)")], ["10", "14", "22"]);
  const doc2 = await PDFDocument.load(both);
  assert.deepEqual(calcScripts(doc2).filter((c) => c.name.startsWith("Total")).map((c) => c.js).sort(), [SUM(["Amount"]), SUM(["Amount (2)"]), SUM(["Amount (3)"])].sort(), "each copy's Total names its own copy's Amount");
  assert.deepEqual([namesMissing(doc2), runCalcs(doc2)], [[], []], "every name a script reads is a field, and each runs as a reader runs it");
  // and the editor's display, with the pages put in as a pending edit (the save's own steps, sources and all)
  const pages = [{ id: "b0", src: "base", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }, { id: "x0", src: "other", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }, { id: "x1", src: "other", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }];
  const shown = await formResult(src, { pages, objects: [], form: {}, sources: { other: { bytes: src } } } as never);
  assert.deepEqual(["Total", "Total (2)", "Total (3)"].map((n) => own(shown.fields, n)!.field.value), ["5", "5", "5"]);
  // Combine with pages 1,1: two copies too
  const twice = await inspect(await combine([{ kind: "pdf", name: "f.pdf", bytes: src, pages: [0, 0] }]));
  assert.deepEqual(twice.fields.map((f) => f.name).sort(), ["Amount", "Amount (2)", "Grand", "Grand (2)", "Total", "Total (2)"]);
});

const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
test("R25 property: random forms, random pages with some asked for twice or three times, combined: every copy's totals read that copy's own fields (a field whose page that copy doesn't have reads nothing)", { timeout: 300_000 }, async () => {
  const runs = Number(process.env.BWOS_COPIES_PROPERTY ?? 60), POOL = ["Amount", "Tax", "Fee"];
  let totals = 0, repeated = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(25_000 + seed), doc = await PDFDocument.create(), np = 1 + Math.floor(r() * 3), pages = Array.from({ length: np }, () => doc.addPage([300, 300]));
    const inputs = new Map<string, { page: number; value: number }>();
    POOL.forEach((n, k) => { if (r() < 0.8) { const page = Math.floor(r() * np), value = 1 + Math.floor(r() * 90); field(doc, pages[page], n, String(value), 260 - k * 30); inputs.set(n, { page, value }); } });
    const reads = POOL.filter(() => r() < 0.7);
    if (!reads.length) continue;
    const tp = Math.floor(r() * np); field(doc, pages[tp], "Total", "999", 100, SUM(reads));
    const src = await doc.save();
    const which = Array.from({ length: 1 + Math.floor(r() * 5) }, () => Math.floor(r() * np));
    const why = `seed ${seed}: ${np} pages, which ${which.join(",")}, Total on ${tp} reads ${reads.join(",")} (${JSON.stringify([...inputs])})`;
    const out = await combine([{ kind: "pdf", name: "f.pdf", bytes: src, pages: which }]), info = await inspect(out), made = await PDFDocument.load(out);
    assert.deepEqual(namesMissing(made), [], `${why}: every name a calculation reads is a field of the combined file`);
    assert.deepEqual(runCalcs(made), [], `${why}: each calculation runs as a reader runs it, and gives the total the file has`);
    // copy k of the source's pages: the pages asked for more than k times; the combined file's page i is in copy (how many times its page came before it)
    const copyOf = (i: number) => which.slice(0, i).filter((x) => x === which[i]).length, has = (k: number, p: number) => which.filter((x) => x === p).length > k;
    for (const f of info.fields.filter((x) => x.name === "Total" || x.name.startsWith("Total ("))) {
      const k = copyOf(f.widgets[0].page), want = reads.reduce((a, n) => { const x = inputs.get(n); return a + (x && has(k, x.page) ? x.value : 0); }, 0);
      assert.equal(f.value, numberText(want), `${why}: ${f.name} (copy ${k + 1}) reads its own copy's fields`);
      totals++; if (k > 0) repeated++;
    }
    assert.equal(info.fields.filter((x) => x.name === "Total" || x.name.startsWith("Total (")).length, which.filter((p) => p === tp).length, `${why}: a Total for each copy of its page`);
  }
  if (runs >= 60) assert.ok(totals > 60 && repeated > 20, `every kind seen (${totals} totals, ${repeated} in a second or later copy)`);
  console.log(`# copies property: ${runs} forms, ${totals} totals, ${repeated} in a second or later copy`);
});

// ── 3 ────────────────────────────────────────────────────
/** A multi-line field whose format is the form's own script, its appearance drawn exactly as given. */
async function lines(content: string, value = "123 MAIN ST BOSTON") {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), t = doc.getForm().createTextField("addr");
  t.enableMultiline(); t.addToPage(p, { x: 20, y: 100, width: 200, height: 50 }); t.setText(value);
  t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, "event.value = event.value.toUpperCase();") }));
  t.acroField.dict.set(N("DA"), PDFString.of("/Helv 12 Tf 0 g"));
  t.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.flateStream(`/Tx BMC q ${content} Q EMC`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 50], Resources: { Font: { Helv: doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }) } } } as never)) }));
  const src = await doc.save({ updateFieldAppearances: false });
  return own((await formResult(src, { pages: null, objects: [], form: {} } as never)).fields, "addr")!.look.text;
}
test("R25-3 a script's multi-line appearance shows as the lines it draws (Td, TD, T* and ' each down a line); words drawn in pieces on one line stay on it", async () => {
  assert.equal(await lines("BT /Helv 12 Tf 0 g 2 34 Td (123 MAIN ST) Tj 0 -14 Td (BOSTON) Tj ET"), "123 MAIN ST\nBOSTON", "Td");
  assert.equal(await lines("BT /Helv 12 Tf 0 g 2 34 Td (123 MAIN ST) Tj 0 -14 TD (BOSTON) Tj ET"), "123 MAIN ST\nBOSTON", "TD");
  assert.equal(await lines("BT /Helv 12 Tf 14 TL 0 g 2 34 Td (123 MAIN ST) Tj T* (BOSTON) Tj ET"), "123 MAIN ST\nBOSTON", "T*");
  assert.equal(await lines("BT /Helv 12 Tf 14 TL 0 g 2 34 Td (123 MAIN ST) Tj (BOSTON) ' ET"), "123 MAIN ST\nBOSTON", "'");
  assert.equal(await lines("BT /Helv 12 Tf 14 TL 0 g 2 34 Td (123) Tj ( MAIN) Tj ( ST) Tj T* (BOS) Tj (TON) Tj ET"), "123 MAIN ST\nBOSTON", "pieces on each line");
  assert.equal(await lines("BT /Helv 12 Tf 0 g 2 20 Td (123 MAIN ST, BOSTON) Tj ET"), "123 MAIN ST, BOSTON", "one line");
});
