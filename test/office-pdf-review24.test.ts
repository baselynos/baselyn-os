// Review round 24. Three issues, each with its class:
//  1. A calculation in a combined file reads only its own source's fields: every name it reads (AFSimple_Calculate's
//     list, simplified field notation, the calculation order) goes through that source's own map, and a name whose
//     field didn't come across reads as nothing, never as another source's field of that name. Then the property:
//     random sources with clashing names and totals, random pages of each, combined in a random order: every total is
//     what its own source gives from its own fields that came, and what combining that source alone gives.
//  2. What's under an appearance's text is only ever what the appearance paints there: with nothing painted under it
//     (no background), white words on a dark page are seen, and a script's "USD 123" stays as it is.
//  3. A script's own format shows exactly what its kept appearance draws: 1234567890 written 123 456 7890 shows so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName, PDFStream, PDFString, type PDFPage } from "@cantoo/pdf-lib";
import { applyEdits, formResult, inspect } from "../src/office/pdf/ops.ts";
import { combine, type Part } from "../src/office/pdf/combine.ts";
import { appearanceLook } from "../src/office/pdf/form.ts";
import { numberText, sfnText, toNumber } from "../src/office/pdf/formcalc.ts";
import { calcScripts, namesMissing, runCalcs } from "./office-pdf-calcscripts.ts";
import { own } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
const js = (doc: PDFDocument, code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
const SUM = (names: string[]) => `AFSimple_Calculate("SUM", new Array (${names.map((n) => JSON.stringify(n)).join(", ")}));`;
const SFN = (expr: string) => `/** BVCALC ${expr} EVCALC **/ event.value = ${expr.replace(/[A-Za-z_][\w.]*/g, (n) => `AFMakeNumber(getField(${JSON.stringify(n)}).value)`)};`;
/** A text field on a page, holding `value`, its tooltip saying whose it is (so it's found again however it's renamed). */
function field(doc: PDFDocument, page: PDFPage, name: string, value: string, tag: string, y: number, calc?: string) {
  const t = doc.getForm().createTextField(name);
  t.addToPage(page, { x: 20, y, width: 150, height: 18 }); t.setText(value);
  t.acroField.dict.set(N("TU"), PDFString.of(tag));
  if (calc) t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, calc) }));
  return t;
}
const byTag = (info: Awaited<ReturnType<typeof inspect>>, tag: string) => info.fields.find((f) => f.tooltip === tag);
// ── 1 ────────────────────────────────────────────────────
async function invoice(tag: string, amount: string, two: boolean) {
  const doc = await PDFDocument.create(), p1 = doc.addPage([300, 200]), p2 = two ? doc.addPage([300, 200]) : p1;
  field(doc, p1, "Amount", amount, `${tag}:Amount`, 150);
  const t = field(doc, p2, "Total", "999", `${tag}:Total`, 100, SUM(["Amount"]));
  const g = field(doc, p2, "Grand", "999", `${tag}:Grand`, 60, SFN("Total + Amount"));
  doc.getForm().acroForm.dict.set(N("CO"), doc.context.obj([t.acroField.ref, g.acroField.ref]));
  return doc.save();
}
test("R24-1 all of invoice A (Amount 100) with page 2 of invoice B (Total = SUM(Amount), Grand = Total + Amount): B's totals read nothing of A's, so they're 0, as combining B's page 2 alone gives; A's are 100 and 200", async () => {
  const a = await invoice("A", "100", false), b = await invoice("B", "50", true);
  const both = await inspect(await combine([{ kind: "pdf", name: "a.pdf", bytes: a }, { kind: "pdf", name: "b.pdf", bytes: b, pages: [1] }]));
  assert.deepEqual([byTag(both, "A:Total")!.value, byTag(both, "A:Grand")!.value], ["100", "200"]);
  assert.deepEqual([byTag(both, "B:Total")!.name, byTag(both, "B:Total")!.value, byTag(both, "B:Grand")!.value], ["Total (2)", "0", "0"], "B's own Amount didn't come: nothing, never A's");
  assert.equal(byTag(both, "B:Amount"), undefined);
  const alone = await inspect(await combine([{ kind: "pdf", name: "b.pdf", bytes: b, pages: [1] }]));
  assert.deepEqual([byTag(alone, "B:Total")!.value, byTag(alone, "B:Grand")!.value], ["0", "0"], "B's page 2 alone: the same");
  // and the other way round: B whole first, then A: A's totals read A's Amount, renamed
  const rev = await inspect(await combine([{ kind: "pdf", name: "b.pdf", bytes: b }, { kind: "pdf", name: "a.pdf", bytes: a }]));
  assert.deepEqual([byTag(rev, "B:Total")!.value, byTag(rev, "B:Grand")!.value, byTag(rev, "A:Total")!.value, byTag(rev, "A:Grand")!.value, byTag(rev, "A:Amount")!.name], ["50", "100", "100", "200", "Amount (2)"]);
  // (round 25) the combined file's calculations name only fields it has: B's Total reads nothing (0), its Grand Total + 0
  const doc = await PDFDocument.load(await combine([{ kind: "pdf", name: "a.pdf", bytes: a }, { kind: "pdf", name: "b.pdf", bytes: b, pages: [1] }]));
  const calcOf = (n: string) => (doc.getForm().getTextField(n).acroField.dict.lookup(N("AA"), PDFDict).lookup(N("C"), PDFDict).lookup(N("JS")) as PDFString).decodeText();
  assert.equal(calcOf("Total (2)"), "/** BVCALC 0 EVCALC **/ event.value = 0;");
  assert.equal(calcOf("Grand (2)"), '/** BVCALC Total\\ \\(2\\) + 0 EVCALC **/ event.value = AFMakeNumber(getField("Total (2)").value) + 0;');
  assert.equal(calcOf("Total"), 'AFSimple_Calculate("SUM", new Array ("Amount"));');
  assert.deepEqual(namesMissing(doc), [], "every name a calculation reads is a field of the file");
  assert.deepEqual(runCalcs(doc), [], "and each runs in a reader's way, getField giving null for a name that isn't a field");
  assert.ok(own((await formResult(await doc.save(), { pages: null, objects: [], form: {} } as never)).fields, "Total (2)")!.field.calc, "still a standard total");
});

const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
test("R24 property: random sources with clashing field names and totals, random pages of each, combined in a random order: every total is what its own source gives from its own fields that came, and what combining that source alone gives", { timeout: 300_000 }, async () => {
  const runs = Number(process.env.BWOS_COMBINE_PROPERTY ?? 60), POOL = ["Amount", "Tax", "Fee", "Qty"];
  let totals = 0, renamed = 0, missing = 0, scripts = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(24_000 + seed), pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)];
    type Src = { tag: string; bytes: Uint8Array; np: number; inputs: Map<string, { page: number; value: string }>; total?: { page: number; reads: string[] }; grand?: { page: number } };
    const srcs: Src[] = [];
    for (let s = 0; s < 2 + Math.floor(r() * 2); s++) {
      const doc = await PDFDocument.create(), np = 1 + Math.floor(r() * 3), pages = Array.from({ length: np }, () => doc.addPage([300, 300])), tag = `S${s}`;
      const inputs = new Map<string, { page: number; value: string }>();
      POOL.forEach((n, k) => { if (r() < 0.65) { const page = Math.floor(r() * np), value = String(1 + Math.floor(r() * 90)); field(doc, pages[page], n, value, `${tag}:${n}`, 260 - k * 30); inputs.set(n, { page, value }); } });
      const src: Src = { tag, bytes: new Uint8Array(), np, inputs };
      const reads = POOL.filter(() => r() < 0.6); // (some it reads may not be fields of its own)
      if (reads.length) {
        const page = Math.floor(r() * np), t = field(doc, pages[page], "Total", "999", `${tag}:Total`, 100, SUM(reads)); src.total = { page, reads };
        const co = [t.acroField.ref];
        if (r() < 0.6) { const gp = Math.floor(r() * np), g = field(doc, pages[gp], "Grand", "999", `${tag}:Grand`, 60, SFN("Total + Fee")); src.grand = { page: gp }; co.push(g.acroField.ref); }
        doc.getForm().acroForm.dict.set(N("CO"), doc.context.obj(co));
      }
      src.bytes = await doc.save();
      srcs.push(src);
    }
    const subsets = srcs.map((s) => { const all = Array.from({ length: s.np }, (_, i) => i), sub = all.filter(() => r() < 0.6); return sub.length ? sub : [Math.floor(r() * s.np)]; });
    const order = srcs.map((_, i) => i).sort(() => r() - 0.5), parts: Part[] = order.map((i) => ({ kind: "pdf", name: `${srcs[i].tag}.pdf`, bytes: srcs[i].bytes, pages: subsets[i] }));
    const why = `seed ${seed}: order ${order.join(",")}, pages ${JSON.stringify(subsets)}`;
    const out = await combine(parts), info = await inspect(out), doc = await PDFDocument.load(out);
    assert.deepEqual(namesMissing(doc), [], `${why}: every name a calculation reads is a field of the combined file`);
    assert.deepEqual(runCalcs(doc), [], `${why}: each calculation runs as a reader runs it, and gives the total the file has`);
    scripts += calcScripts(doc).length;
    for (const [i, s] of srcs.entries()) {
      const came = (p: number) => subsets[i].includes(p), val = (n: string) => { const x = s.inputs.get(n); return x && came(x.page) ? toNumber(x.value) : 0; };
      const alone = await inspect(await combine([{ kind: "pdf", name: "x.pdf", bytes: s.bytes, pages: subsets[i] }]));
      if (s.total && came(s.total.page)) {
        const sum = s.total.reads.reduce((a, n) => a + val(n), 0), got = byTag(info, `${s.tag}:Total`)!;
        assert.equal(got.value, numberText(sum), `${why}: ${s.tag}'s Total reads ${s.total.reads.join(", ")} of its own (${JSON.stringify([...s.inputs])}), as ${got.name}`);
        assert.equal(byTag(alone, `${s.tag}:Total`)!.value, got.value, `${why}: ${s.tag}'s Total, combined alone`);
        totals++; if (got.name !== "Total") renamed++; if (s.total.reads.some((n) => !s.inputs.has(n) || !came(s.inputs.get(n)!.page))) missing++;
      }
      if (s.grand && came(s.grand.page)) {
        const t = s.total && came(s.total.page) ? s.total.reads.reduce((a, n) => a + val(n), 0) : 0, got = byTag(info, `${s.tag}:Grand`)!;
        assert.equal(got.value, sfnText(t + val("Fee")), `${why}: ${s.tag}'s Grand = its own Total + its own Fee`);
        assert.equal(byTag(alone, `${s.tag}:Grand`)!.value, got.value, `${why}: ${s.tag}'s Grand, combined alone`);
        totals++;
      }
    }
  }
  if (runs >= 60) assert.ok(totals > 80 && renamed > 30 && missing > 30 && scripts > 100, `every kind seen (${totals} totals, ${renamed} renamed, ${missing} reading a field that didn't come, ${scripts} scripts run)`);
  console.log(`# combine property: ${runs} combinations, ${totals} totals, ${renamed} renamed, ${missing} reading a field that didn't come, ${scripts} calculation scripts run as a reader runs them`);
});

// ── 2 and 3 ──────────────────────────────────────────────
/** A field whose format is the form's own script, its appearance drawn exactly as given (Helvetica as /Helv). */
async function scripted(value: string, content: string, page?: string) {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), t = doc.getForm().createTextField("s");
  if (page) p.node.set(N("Contents"), doc.context.register(doc.context.flateStream(page)));
  t.addToPage(p, { x: 20, y: 100, width: 150, height: 18 }); t.setText(value);
  t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, "event.value = format(event.value);") }));
  t.acroField.dict.set(N("DA"), PDFString.of("/Helv 12 Tf 0 g"));
  t.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.flateStream(`/Tx BMC q ${content} Q EMC`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 150, 18], Resources: { Font: { Helv: doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }) } } } as never)) }));
  return doc.save({ updateFieldAppearances: false });
}
const apOf = async (b: Uint8Array) => { const d = await PDFDocument.load(b); return appearanceLook(d, d.getForm().getTextField("s").acroField.getWidgets()[0].dict.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFStream, undefined)!; };
test("R24-2 white words with nothing painted under them (no background: the page shows through, here a dark one) are seen: a script's USD 123 is kept as it is and shown so; white on the white the appearance itself paints isn't", async () => {
  const src = await scripted("123", "BT /Helv 12 Tf 1 g 2 4 Td (USD 123) Tj ET", "0.1 g 0 0 300 200 re f");
  assert.deepEqual([(await apOf(src)).text, (await apOf(src)).hidden], ["USD 123", false]);
  assert.equal(own((await formResult(src, { pages: null, objects: [], form: {} } as never)).fields, "s")!.look.text, "USD 123", "on screen as it's drawn");
  assert.equal((await apOf(await applyEdits(src, { pages: null, objects: [], form: {} } as never))).text, "USD 123", "kept by the save, not drawn again as 123");
  const painted = await scripted("123", "1 g 0 0 150 18 re f BT /Helv 12 Tf 1 g 2 4 Td (USD 123) Tj ET");
  assert.equal((await apOf(painted)).hidden, true, "on the white its appearance paints under it: no one sees it");
  assert.equal((await apOf(await applyEdits(painted, { pages: null, objects: [], form: {} } as never))).text, "123", "so it's drawn again");
});

test("R24-3 a script that writes 1234567890 as 123 456 7890: the editor shows 123 456 7890, exactly as its kept appearance draws it, never the raw value", async () => {
  const src = await scripted("1234567890", "BT /Helv 12 Tf 0 g 2 4 Td (123 456 7890) Tj ET");
  const shown = own((await formResult(src, { pages: null, objects: [], form: {} } as never)).fields, "s")!;
  assert.ok(shown.field.scripted?.includes("format"));
  assert.deepEqual(shown.look, { text: "123 456 7890", red: false });
  assert.equal((await apOf(await applyEdits(src, { pages: null, objects: [], form: {} } as never))).text, "123 456 7890", "and the save keeps it");
});
