// Office → PDF: government-style forms (test/office-pdf-govforms.ts, all synthetic), filled the way the editor saves
// them and the way an agent fills them, and read back by pdf.js (and, with BWOS_PDFKIT=1, by PDFKit, Preview's engine):
// every value where it should be, calculated totals worked out, check boxes and radio buttons on, comb boxes holding one
// character each in the middle of its box, a field whose widgets are on several pages showing its value on each, an
// XFA hybrid's data updated, read-only fields left alone and required ones known.
process.env.BWOS_DATA ??= (await import("node:fs")).mkdtempSync(`${(await import("node:os")).tmpdir()}/bwos-govforms-`);
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, decodePDFRawStream, type PDFRawStream } from "@cantoo/pdf-lib";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { describeForm, fillFile } from "../src/office/pdf/agentform.ts";
import { GOV_FORMS } from "./office-pdf-govforms.ts";
import { holds, pdfjsSees } from "./office-pdf-govforms-check.ts";

for (const g of GOV_FORMS) {
  test(`gov ${g.name} (${g.notes}): filled as the editor saves it and as an agent fills it, every reader shows it right`, async () => {
    const src = await g.build();
    const edited = await applyEdits(src, { pages: null, objects: [], form: g.fill });
    await holds(g, src, edited, "editor");
    const agent = await fillFile(src, g.fill);
    assert.deepEqual(agent.refused, [], `${g.name}: nothing refused`);
    await holds(g, src, agent.bytes!, "agent");
    // a filled form flattened draws the same values into the page
    const flat = await applyEdits(src, { pages: null, objects: [], form: g.fill, flattenForm: true } as never);
    const text = (await pdfjsSees(flat)).drawn.join(" ");
    const info = await inspect(src), shows = (k: string, v: string) => { const f = info.fields.find((x) => x.name === k), i = f?.options?.indexOf(v) ?? -1; return f?.type === "dropdown" && i >= 0 ? (f.labels ?? f.options!)[i] : v; }; // (a choice is drawn as the words it shows)
    for (const [k, v] of Object.entries(g.expect.text).filter(([, x]) => !/^[\d.]+$/.test(x))) assert.ok(text.replace(/\s+/g, " ").includes(shows(k, v)), `${g.name}: "${shows(k, v)}" drawn into the flattened page (${text.slice(0, 200)})`);
  });
}

test("gov-1040: totals are worked out (SUM, PRD, simplified field notation) in the calculation order, drawn in their number format; what's typed into a total is worked out again, never refused; read-only fields can't be filled; required ones are known", async () => {
  const g = GOV_FORMS.find((x) => x.name === "gov-1040")!, src = await g.build();
  // typed over a total (the read-only one, and one anyone can type in) and a field worked out by a script nothing here
  // runs: the save goes through, the totals are what their inputs give (as Acrobat does), the scripted one keeps
  // what was typed
  const out = await applyEdits(src, { pages: null, objects: [], form: { ...g.fill, f1_99: "tampered", f1_33: "1", f1_43: "99", f1_44: "4333.33" } }); // (round 20: typed without its thousands separator, which Acrobat reads as no number)
  const seen = await pdfjsSees(out), page1 = seen.drawn[0];
  assert.equal(seen.values.get("f1_33"), "52200"); assert.equal(seen.values.get("f1_35"), "52000"); assert.equal(seen.values.get("f1_42"), "500");
  assert.equal(seen.values.get("f1_43"), "52125.5", "a total typed over is worked out again");
  assert.equal(seen.values.get("f1_44"), "4333.33", "a field worked out by the form's own script keeps what was typed");
  for (const t of ["52,200.00", "52,000.00", "500.00", "125.50", "52,125.50"]) assert.ok(page1.includes(t), `drawn as ${t}`);
  assert.equal(seen.values.get("f1_99"), "2026.SYNTH", "a read-only field keeps its value");
  // a total typed over while its inputs don't change: still worked out, the typed value never kept
  const only = await pdfjsSees(await applyEdits(out, { pages: null, objects: [], form: { f1_43: "7" } }));
  assert.equal(only.values.get("f1_43"), "52125.5");
  // in the editor the totals are read-only, the scripted one isn't
  const info = await inspect(src), by = (n: string) => info.fields.find((f) => f.name === n)!;
  assert.ok(by("f1_43").calc && !by("f1_44").calc && by("f1_44").scripted?.includes("calculate"));
  // what a field won't take is still refused, named: too many characters for its boxes, not a date, not a choice
  for (const [name, v, why] of [["f1_04", "1234567890", /"f1_04" \(it takes at most 9 characters \(one per box\)\)/], ["f2_20", "2026-13-45", /"f2_20" \("2026-13-45" isn't a date written yyyy-mm-dd\)/], ["f1_12", "TX", /"f1_12" \("TX" isn't one of its choices/], ["f1_30", "lots", /"f1_30" \("lots" isn't a number\)/]] as const)
    await assert.rejects(applyEdits(src, { pages: null, objects: [], form: { [name]: v } }), (e: Error) => why.test(e.message) && /nothing was saved/.test(e.message), name);
  // an agent is told plainly instead (a total isn't for it to set), and the rest is filled
  const agent = await fillFile(src, { f1_99: "x", f1_33: "1", f1_30: "100" });
  assert.deepEqual(agent.refused.map((r) => r.name).sort(), ["f1_33", "f1_99"]);
  assert.match(agent.refused.find((r) => r.name === "f1_99")!.why, /read-only/);
  assert.match(agent.refused.find((r) => r.name === "f1_33")!.why, /worked out from other fields/);
  assert.ok(agent.calculated.includes("f1_33"), `recalculated reported: ${agent.calculated}`);
  assert.deepEqual(info.fields.filter((f) => f.required).map((f) => f.name).sort(), ["c1_3", "f1_01", "f1_02", "f1_04", "f2_20"]);
});

test("gov-1040 and gov-repeated: a field whose widgets sit on several pages shows its one value on each", async () => {
  for (const name of ["gov-1040", "gov-repeated"]) {
    const g = GOV_FORMS.find((x) => x.name === name)!, src = await g.build(), out = await applyEdits(src, { pages: null, objects: [], form: g.fill });
    const field = name === "gov-1040" ? "f1_01" : "Claimant.Name", value = String(g.fill[field]), seen = await pdfjsSees(out);
    const pagesWith = seen.drawn.map((d, i) => (d.includes(value) ? i : -1)).filter((i) => i >= 0);
    assert.deepEqual(pagesWith, name === "gov-1040" ? [0, 1] : [0, 1, 2], `${name}: "${value}" drawn on every page it has a widget on`);
    const d = await describeForm(src);
    assert.deepEqual(d.fields.find((f) => f.name === field)!.pages, name === "gov-1040" ? [1, 2] : [1, 2, 3]);
  }
});

test("gov-hybrid: the values go into the XFA data too, so Acrobat (which reads the XFA) shows them", async () => {
  const g = GOV_FORMS.find((x) => x.name === "gov-hybrid")!, out = await applyEdits(await g.build(), { pages: null, objects: [], form: g.fill });
  const doc = await PDFDocument.load(out, { preserveXFA: true } as never), xfa = doc.catalog.lookup(PDFName.of("AcroForm"), PDFDict).lookup(PDFName.of("XFA"), PDFArray);
  const ds = new TextDecoder().decode(decodePDFRawStream(xfa.lookup(3) as PDFRawStream).decode());
  for (const v of ["<ApplicantName>Pat Q. Sample</ApplicantName>", "<DOB>01/31/1980</DOB>", "<Phone>6195550100</Phone>", "<Renewal>1</Renewal>", "<Kind>P</Kind>"]) assert.ok(ds.includes(v), `${v} in ${ds}`);
});

test("gov forms, for an agent: every field has a label a person reads beside it, choices with the words they show, MaxLen, comb, format and required", async () => {
  const w9 = await describeForm(await GOV_FORMS[0].build()), r = await describeForm(await GOV_FORMS[1].build()), h = await describeForm(await GOV_FORMS[2].build());
  for (const d of [w9, r, h]) for (const f of d.fields) assert.ok(f.label && !/^(f\d|c\d|topmost)/.test(f.label), `${f.name} has a readable label (${f.label})`);
  const status = r.fields.find((f) => f.name === "c1_3")!;
  assert.deepEqual(status.choices, ["Single", "Married filing jointly", "Married filing separately", "Head of household", "Qualifying surviving spouse"].map((label, i) => ({ value: String(i + 1), label })), "each button labelled from its own page");
  assert.match(status.label, /Filing Status/);
  assert.deepEqual(r.fields.find((f) => f.name === "f1_12")!.choices, [{ value: "CA", label: "California" }, { value: "NV", label: "Nevada" }, { value: "OR", label: "Oregon" }]);
  assert.equal(h.fields.find((f) => f.name.endsWith("Kind[0]"))!.label, "Kind", "a radio group with no words of its own is called by its name, never by a button's");
  const ssn = w9.fields.find((f) => f.name.endsWith("f1_11[0]"))!;
  assert.equal(ssn.maxLength, 3); assert.equal(ssn.comb, true); assert.match(ssn.label, /Social security number/);
  const date = w9.fields.find((f) => f.name.endsWith("Date[0]"))!;
  assert.match(date.format!, /^date, written mm\/dd\/yyyy \(give it that way, or as YYYY-MM-DD\)$/); assert.equal(date.pattern, "mm/dd/yyyy"); assert.equal(date.iso, true);
  assert.ok(w9.fields.find((f) => f.name.endsWith("f1_01[0]"))!.required);
  assert.equal(w9.fields.find((f) => f.name.endsWith("c1_1[5]"))!.label, "Limited liability company");
});

test("gov forms: fill refuses plainly, field by field (unknown, not a choice, too long for its boxes, not a date, read-only), and sets the rest", async () => {
  const w9 = await GOV_FORMS[0].build(), r1040 = await GOV_FORMS[1].build();
  const a = await fillFile(w9, { "no such field": "x", "topmostSubform[0].Page1[0].SSN[0].f1_11[0]": "1234", "topmostSubform[0].Page1[0].Date[0]": "13/45/2026", "topmostSubform[0].Page1[0].f1_01[0]": "Pat" });
  const why = Object.fromEntries(a.refused.map((r) => [r.name, r.why]));
  assert.match(why["no such field"], /no field/i);
  assert.match(why["topmostSubform[0].Page1[0].SSN[0].f1_11[0]"], /at most 3 characters \(one per box\)/);
  assert.match(why["topmostSubform[0].Page1[0].Date[0]"], /date written mm\/dd\/yyyy/);
  assert.deepEqual(a.set, ["topmostSubform[0].Page1[0].f1_01[0]"]);
  const b = await fillFile(r1040, { f1_12: "TX", c1_3: "9", f1_13: "123456" });
  const why2 = Object.fromEntries(b.refused.map((r) => [r.name, r.why]));
  assert.match(why2.f1_12, /isn't one of|choices|CA, NV, OR/);
  assert.match(why2.c1_3, /isn't one of|choices|1, 2, 3/);
  assert.match(why2.f1_13, /at most 5 characters/);
  assert.deepEqual(b.set, [], "nothing set");
  assert.ok(b.bytes && b.calculated.length, "but the totals were worked out (blank before), so the file is written (round 18)");
});
