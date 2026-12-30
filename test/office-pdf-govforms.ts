// Synthetic government-style forms, shaped like the ones people really get (none is a copy of any real form; every word
// and number here is made up): a W-9-style request for a taxpayer number, a two-page 1040-style return, an XFA-plus-
// AcroForm hybrid like a Designer form, and a short form whose name and date fields repeat on every page. Between them:
// comb fields (an SSN in 3 + 2 + 4 boxes, an EIN in 2 + 7, a 9-box SSN), a radio group with buttons on two pages, check
// boxes with odd export values (/1…/6, /Ja, an /Opt export value), dates with AFDate formats, totals made with
// AFSimple_Calculate (SUM and PRD) and with simplified field notation, required and read-only fields, a field whose
// widgets sit on two pages (kids), /MaxLen, a dropdown whose choices show other words than their values, tooltips on
// some fields and printed labels beside every one, and a signature field. Each comes with what filling it should give.
// Used by test/office-pdf-govforms.test.ts, the agent-fill test, the editor's browser test and scripts/pdf-corpus.ts.
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts, rgb, type PDFFont, type PDFPage } from "@cantoo/pdf-lib";
import type { FieldValue } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
export type GovForm = {
  name: string; notes: string; pages: number;
  build: () => Promise<Uint8Array>;
  /** what an editor or an agent fills in (by field name) */
  fill: Record<string, FieldValue>;
  /** what the filled file should hold: text fields' values (calculated ones too), check boxes on and off, radio picks */
  expect: { text: Record<string, string>; on: string[]; off: string[]; radio: Record<string, string> };
  /** comb fields: their boxes and what's typed in them */
  comb: { field: string; boxes: number; value: string }[];
};

// ── building blocks ──────────────────────────────────────
type Ctx = { doc: PDFDocument; font: PDFFont; bold: PDFFont };
const text = (c: Ctx, p: PDFPage, s: string, x: number, y: number, size = 9, bold = false) => p.drawText(s, { x, y, size, font: bold ? c.bold : c.font, color: rgb(0, 0, 0) });
const js = (c: Ctx, code: string) => c.doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
/** A text field, its label printed to its left (or above, `above`). */
function field(c: Ctx, p: PDFPage, name: string, label: string, r: [number, number, number, number], o: { maxLen?: number; comb?: boolean; required?: boolean; readOnly?: boolean; value?: string; tip?: string; above?: boolean; date?: string; number?: number; calc?: string; multiline?: boolean } = {}) {
  if (label) text(c, p, label, o.above ? r[0] : Math.max(10, r[0] - 6 - c.font.widthOfTextAtSize(label, 9)), o.above ? r[1] + r[3] + 3 : r[1] + r[3] / 2 - 3);
  const form = c.doc.getForm(), t = form.createTextField(name);
  if (o.maxLen) t.setMaxLength(o.maxLen);
  if (o.comb) t.enableCombing();
  if (o.multiline) t.enableMultiline();
  if (o.value) t.setText(o.value);
  t.addToPage(p, { x: r[0], y: r[1], width: r[2], height: r[3], font: c.font, borderWidth: 1 });
  if (o.required) t.enableRequired();
  if (o.readOnly) t.enableReadOnly();
  const d = t.acroField.dict;
  if (o.tip) d.set(N("TU"), PDFHexString.fromText(o.tip));
  const aa: Record<string, unknown> = {};
  if (o.date) { aa.F = js(c, `AFDate_FormatEx("${o.date}");`); aa.K = js(c, `AFDate_KeystrokeEx("${o.date}");`); }
  if (o.number !== undefined) { aa.F = js(c, `AFNumber_Format(${o.number}, 0, 0, 0, "", true);`); aa.K = js(c, `AFNumber_Keystroke(${o.number}, 0, 0, 0, "", true);`); }
  if (o.calc) aa.C = js(c, o.calc);
  if (Object.keys(aa).length) d.set(N("AA"), c.doc.context.obj(aa as never));
  return t;
}
/** A check box whose on state is `on` (an odd export value), its label printed to its right. */
function check(c: Ctx, p: PDFPage, name: string, label: string, x: number, y: number, on: string, o: { opt?: string; tip?: string } = {}) {
  text(c, p, label, x + 16, y + 2);
  const cb = c.doc.getForm().createCheckBox(name);
  cb.addToPage(p, { x, y, width: 11, height: 11, borderWidth: 1 });
  const w = cb.acroField.getWidgets()[0].dict;
  for (const k of ["N", "D"]) { const d = w.lookup(N("AP"), PDFDict).lookupMaybe(N(k), PDFDict); const v = d?.get(N("Yes")); if (d && v) { d.delete(N("Yes")); d.set(N(on), v); } }
  if (o.opt) cb.acroField.dict.set(N("Opt"), c.doc.context.obj([PDFHexString.fromText(o.opt)]));
  if (o.tip) cb.acroField.dict.set(N("TU"), PDFHexString.fromText(o.tip));
  return cb;
}
/** A radio group: each button (page, x, y, its label printed to its right, its state name). */
function radio(c: Ctx, name: string, buttons: { p: PDFPage; x: number; y: number; label: string; state: string }[], o: { required?: boolean } = {}) {
  const r = c.doc.getForm().createRadioGroup(name);
  buttons.forEach((b, i) => { text(c, b.p, b.label, b.x + 16, b.y + 2); r.addOptionToPage(String(i), b.p, { x: b.x, y: b.y, width: 11, height: 11, borderWidth: 1 }); });
  r.acroField.dict.delete(N("Opt"));
  r.acroField.getWidgets().forEach((w, i) => { for (const k of ["N", "D"]) { const d = w.dict.lookup(N("AP"), PDFDict).lookupMaybe(N(k), PDFDict); const v = d?.get(N(String(i))); if (d && v) { d.delete(N(String(i))); d.set(N(buttons[i].state), v); } } });
  if (o.required) r.enableRequired();
  return r;
}
/** A signature field (empty): agents can't reach it, a person signs in the editor. */
function signature(c: Ctx, p: PDFPage, name: string, label: string, r: [number, number, number, number]) {
  text(c, p, label, r[0], r[1] + r[3] + 3);
  const ctx = c.doc.context, form = c.doc.getForm();
  const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", T: PDFString.of(name), Rect: [r[0], r[1], r[0] + r[2], r[1] + r[3]], F: 4, P: p.ref, MK: { BC: [0, 0, 0] } }));
  const annots = p.node.lookupMaybe(N("Annots"), PDFArray); if (annots) annots.push(w); else p.node.set(N("Annots"), ctx.obj([w]));
  form.acroForm.dict.lookup(N("Fields"), PDFArray).push(w);
}
async function start(pages: number): Promise<{ c: Ctx; ps: PDFPage[] }> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle("Synthetic form (made up for testing)");
  return { c: { doc, font, bold }, ps: Array.from({ length: pages }, () => doc.addPage([612, 792])) };
}
const done = (c: Ctx) => c.doc.save({ useObjectStreams: false });

// ── a W-9-style request ──────────────────────────────────
const W9 = "topmostSubform[0].Page1[0].";
export const W9_FIELDS = {
  name: `${W9}f1_01[0]`, business: `${W9}f1_02[0]`, llc: `${W9}f1_03[0]`, exempt: `${W9}f1_04[0]`, fatca: `${W9}f1_05[0]`,
  address: `${W9}f1_07[0]`, city: `${W9}f1_08[0]`, ssn1: `${W9}SSN[0].f1_11[0]`, ssn2: `${W9}SSN[0].f1_12[0]`, ssn3: `${W9}SSN[0].f1_13[0]`,
  ein1: `${W9}EIN[0].f1_14[0]`, ein2: `${W9}EIN[0].f1_15[0]`, date: `${W9}Date[0]`,
  classes: ["Individual or sole proprietor", "C corporation", "S corporation", "Partnership", "Trust or estate", "Limited liability company"].map((label, i) => ({ name: `${W9}c1_1[${i}]`, label, on: String(i + 1) })),
  foreign: `${W9}c1_2[0]`,
};
async function w9(): Promise<Uint8Array> {
  const { c, ps: [p] } = await start(1), F = W9_FIELDS;
  text(c, p, "Form W-9-SYNTH   Request for Taxpayer Identification Number (a made-up test form)", 40, 750, 11, true);
  field(c, p, F.name, "", [40, 690, 530, 18], { required: true, above: true, tip: "Name (as shown on your income tax return)" });
  text(c, p, "1 Name (as shown on your income tax return). Name is required on this line.", 40, 711);
  field(c, p, F.business, "", [40, 650, 530, 18], { above: true });
  text(c, p, "2 Business name/disregarded entity name, if different from above", 40, 671);
  text(c, p, "3 Federal tax classification (check only one):", 40, 630);
  F.classes.forEach((k, i) => check(c, p, k.name, k.label, 40 + (i % 3) * 180, 610 - Math.floor(i / 3) * 18, k.on));
  field(c, p, F.llc, "Tax classification (C, S or P)", [500, 592, 20, 14], { maxLen: 1 });
  field(c, p, F.exempt, "4 Exempt payee code (if any)", [200, 550, 60, 16], { maxLen: 2 });
  field(c, p, F.fatca, "Exemption from FATCA reporting code (if any)", [500, 550, 70, 16], { maxLen: 2 });
  check(c, p, F.foreign, "3b Has foreign partners, owners or beneficiaries", 40, 520, "Ja", { opt: "Yes" });
  field(c, p, F.address, "5 Address (number, street, and apt. or suite no.)", [270, 480, 300, 18], { required: true });
  field(c, p, F.city, "6 City, state, and ZIP code", [270, 455, 300, 18], { required: true });
  text(c, p, "Part I  Taxpayer Identification Number (TIN)", 40, 420, 10, true);
  text(c, p, "Social security number", 40, 400);
  field(c, p, F.ssn1, "", [40, 378, 42, 18], { maxLen: 3, comb: true, tip: "Social security number, first 3 digits" });
  text(c, p, "-", 86, 383);
  field(c, p, F.ssn2, "", [92, 378, 28, 18], { maxLen: 2, comb: true, tip: "Social security number, middle 2 digits" });
  text(c, p, "-", 124, 383);
  field(c, p, F.ssn3, "", [130, 378, 56, 18], { maxLen: 4, comb: true, tip: "Social security number, last 4 digits" });
  text(c, p, "or", 210, 383);
  text(c, p, "Employer identification number", 260, 400);
  field(c, p, F.ein1, "", [260, 378, 28, 18], { maxLen: 2, comb: true, tip: "Employer identification number, first 2 digits" });
  text(c, p, "-", 292, 383);
  field(c, p, F.ein2, "", [298, 378, 98, 18], { maxLen: 7, comb: true, tip: "Employer identification number, last 7 digits" });
  text(c, p, "Part II  Certification", 40, 340, 10, true);
  signature(c, p, `${W9}Signature[0]`, "Signature of U.S. person", [40, 280, 300, 28]);
  field(c, p, F.date, "Date", [420, 284, 120, 18], { date: "mm/dd/yyyy" });
  return done(c);
}

// ── a two-page 1040-style return ─────────────────────────
const statuses = ["Single", "Married filing jointly", "Married filing separately", "Head of household", "Qualifying surviving spouse"];
async function r1040(): Promise<Uint8Array> {
  const { c, ps: [p1, p2] } = await start(2);
  text(c, p1, "Form 1040-SYNTH   Individual Return (a made-up test form)   Page 1", 40, 750, 11, true);
  field(c, p1, "f1_01", "Your first name and middle initial", [230, 700, 200, 18], { required: true });
  field(c, p1, "f1_02", "Last name", [480, 700, 100, 18], { required: true });
  field(c, p1, "f1_04", "Your social security number", [230, 672, 126, 18], { maxLen: 9, comb: true, required: true });
  field(c, p1, "f1_10", "Home address (number and street)", [230, 644, 340, 18]);
  field(c, p1, "f1_11", "City, town, or post office", [230, 616, 180, 18]);
  // a state picked from a list: each choice shows its name, its value is the two-letter code
  text(c, p1, "State", 430, 621);
  const st = c.doc.getForm().createDropdown("f1_12"); st.setOptions(["CA", "NV", "OR"]); st.addToPage(p1, { x: 460, y: 616, width: 60, height: 18, font: c.font });
  st.acroField.dict.set(N("Opt"), c.doc.context.obj([["CA", "California"], ["NV", "Nevada"], ["OR", "Oregon"]].map(([v, l]) => c.doc.context.obj([PDFHexString.fromText(v), PDFHexString.fromText(l)]))));
  field(c, p1, "f1_13", "ZIP code", [530, 616, 50, 18], { maxLen: 5 });
  text(c, p1, "Filing Status (check only one box; the rest are on page 2)", 40, 585, 10, true);
  // the filing status: one radio group, three buttons here and two on page 2
  radio(c, "c1_3", [
    { p: p1, x: 40, y: 560, label: statuses[0], state: "1" }, { p: p1, x: 200, y: 560, label: statuses[1], state: "2" }, { p: p1, x: 380, y: 560, label: statuses[2], state: "3" },
    { p: p2, x: 40, y: 700, label: statuses[3], state: "4" }, { p: p2, x: 220, y: 700, label: statuses[4], state: "5" },
  ], { required: true });
  check(c, p1, "c1_5", "Someone can claim you as a dependent", 40, 530, "On1");
  check(c, p1, "c1_6", "You were born before January 2, 1961", 300, 530, "Ja");
  text(c, p1, "Income", 40, 495, 10, true);
  field(c, p1, "f1_30", "1a Total amount from wages", [450, 470, 110, 18], { number: 2 });
  field(c, p1, "f1_31", "2b Taxable interest", [450, 444, 110, 18], { number: 2 });
  field(c, p1, "f1_32", "3b Ordinary dividends", [450, 418, 110, 18], { number: 2 });
  field(c, p1, "f1_33", "9 Total income (add lines 1a, 2b, 3b)", [450, 392, 110, 18], { number: 2, readOnly: true, calc: 'AFSimple_Calculate("SUM", new Array ("f1_30", "f1_31", "f1_32"));' });
  field(c, p1, "f1_34", "10 Adjustments to income", [450, 366, 110, 18], { number: 2 });
  field(c, p1, "f1_35", "11 Adjusted gross income (line 9 minus line 10)", [450, 340, 110, 18], { number: 2, readOnly: true, calc: "/** BVCALC f1_33 - f1_34 EVCALC **/ event.value = AFMakeNumber(getField(\"f1_33\").value) - AFMakeNumber(getField(\"f1_34\").value);" });
  field(c, p1, "f1_40", "Hours", [300, 300, 60, 18], { number: 1 });
  field(c, p1, "f1_41", "Rate", [420, 300, 60, 18], { number: 2 });
  field(c, p1, "f1_42", "Hours times rate", [450, 274, 110, 18], { number: 2, readOnly: true, calc: 'AFSimple_Calculate("PRD", new Array ("f1_40", "f1_41"));' });
  // a total the owner can type over (not read-only), worked out by Acrobat's standard SUM; and one worked out by a
  // script of the form's own, which nothing here runs (it stays a field anyone types in)
  field(c, p1, "f1_43", "12 Wages plus interest (worked out)", [450, 240, 110, 18], { number: 2, calc: 'AFSimple_Calculate("SUM", new Array ("f1_30", "f1_31"));' });
  field(c, p1, "f1_44", "13 Monthly wages (the form's own script)", [450, 214, 110, 18], { number: 2, calc: 'var w = this.getField("f1_30").value; event.value = w ? w / 12 : "";' });
  field(c, p1, "f1_99", "Form version", [450, 60, 110, 16], { readOnly: true, value: "2026.SYNTH" });
  // page 2: the rest of the filing status, the name again (the same field, a second widget), and the date
  text(c, p2, "Form 1040-SYNTH   Page 2", 40, 750, 11, true);
  const again = c.doc.getForm().getTextField("f1_01");
  text(c, p2, "Your first name (as on page 1)", 40, 655);
  again.addToPage(p2, { x: 230, y: 650, width: 200, height: 18, font: c.font, borderWidth: 1 });
  field(c, p2, "f2_20", "Date you signed", [230, 600, 100, 18], { date: "yyyy-mm-dd", required: true });
  field(c, p2, "f2_21", "Your occupation", [230, 570, 200, 18], { maxLen: 30 });
  signature(c, p2, "Sign2", "Your signature", [40, 500, 260, 28]);
  // the calculation order (§12.7.5.3): the total, then what's worked out from it
  const co = ["f1_33", "f1_35", "f1_42", "f1_43", "f1_44"].map((n) => c.doc.context.getObjectRef(c.doc.getForm().getTextField(n).acroField.dict)!);
  c.doc.getForm().acroForm.dict.set(N("CO"), c.doc.context.obj(co));
  return done(c);
}

// ── an XFA-plus-AcroForm hybrid, the way a Designer form is saved ──
const X = "form1[0].#subform[0].";
async function hybrid(): Promise<Uint8Array> {
  const { c, ps: [p] } = await start(1);
  text(c, p, "Application for a Permit (a made-up XFA hybrid test form)", 40, 750, 11, true);
  field(c, p, `${X}ApplicantName[0]`, "Applicant name", [200, 700, 300, 18], { required: true });
  field(c, p, `${X}DOB[0]`, "Date of birth", [200, 670, 120, 18], { date: "mm/dd/yyyy" });
  field(c, p, `${X}Phone[0]`, "Telephone", [200, 640, 140, 18], { maxLen: 10 });
  check(c, p, `${X}Renewal[0]`, "This is a renewal", 200, 610, "1");
  radio(c, `${X}Kind[0]`, [{ p, x: 200, y: 580, label: "Business", state: "B" }, { p, x: 300, y: 580, label: "Personal", state: "P" }]);
  const again = await PDFDocument.load(await done(c), { preserveXFA: true } as never); // (pdf-lib leaves XFA out of a form it made itself)
  const tmpl = `<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"><subform name="form1" layout="tb"><subform><field name="ApplicantName"/><field name="DOB"/><field name="Phone"/><field name="Renewal"/><exclGroup name="Kind"/></subform></subform></template>`;
  const ds = `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><form1><ApplicantName/><DOB/><Phone/><Renewal>0</Renewal><Kind/></form1></xfa:data></xfa:datasets>`;
  again.catalog.lookup(N("AcroForm"), PDFDict).set(N("XFA"), again.context.obj([PDFString.of("template"), again.context.register(again.context.flateStream(tmpl)), PDFString.of("datasets"), again.context.register(again.context.flateStream(ds))]));
  return again.save({ useObjectStreams: false });
}

// ── a short form whose name and date repeat on every page (one field, a widget on each) ──
async function repeated(): Promise<Uint8Array> {
  const { c, ps } = await start(3);
  ps.forEach((p, i) => text(c, p, `Notice of Change (a made-up test form)   Page ${i + 1} of 3`, 40, 750, 11, true));
  const name = field(c, ps[0], "Claimant.Name", "Claimant name", [200, 700, 250, 18], { required: true, maxLen: 40 });
  const date = field(c, ps[0], "Claimant.Date", "Date", [200, 670, 100, 18], { date: "dd/mm/yyyy" });
  for (const p of ps.slice(1)) {
    text(c, p, "Claimant name", 110, 705); name.addToPage(p, { x: 200, y: 700, width: 250, height: 18, font: c.font, borderWidth: 1 });
    text(c, p, "Date", 168, 675); date.addToPage(p, { x: 200, y: 670, width: 100, height: 18, font: c.font, borderWidth: 1 });
  }
  field(c, ps[1], "Change.Reason", "Reason for the change", [200, 600, 300, 60], { multiline: true, maxLen: 200 });
  check(c, ps[2], "Change.Agree", "I agree the above is true", 200, 600, "Yes", { tip: "I agree the above is true" });
  return done(c);
}

export const GOV_FORMS: GovForm[] = [
  {
    name: "gov-w9", notes: "W-9-style: cryptic field names with tooltips and printed labels, SSN in 3 + 2 + 4 comb boxes and EIN in 2 + 7, check boxes /1…/6, one with /Opt, MaxLen codes, an AFDate date, required fields, a signature field", pages: 1, build: w9,
    fill: { [W9_FIELDS.name]: "Pat Q. Sample", [W9_FIELDS.business]: "Sample Repairs LLC", [W9_FIELDS.classes[5].name]: true, [W9_FIELDS.llc]: "S", [W9_FIELDS.foreign]: true, [W9_FIELDS.address]: "123 Example Street, Suite 4", [W9_FIELDS.city]: "Testville, CA 90000", [W9_FIELDS.ssn1]: "123", [W9_FIELDS.ssn2]: "45", [W9_FIELDS.ssn3]: "6789", [W9_FIELDS.date]: "10/12/2026" },
    expect: { text: { [W9_FIELDS.name]: "Pat Q. Sample", [W9_FIELDS.ssn1]: "123", [W9_FIELDS.ssn2]: "45", [W9_FIELDS.ssn3]: "6789", [W9_FIELDS.date]: "10/12/2026", [W9_FIELDS.llc]: "S" }, on: [W9_FIELDS.classes[5].name, W9_FIELDS.foreign], off: W9_FIELDS.classes.slice(0, 5).map((k) => k.name), radio: {} },
    comb: [{ field: W9_FIELDS.ssn1, boxes: 3, value: "123" }, { field: W9_FIELDS.ssn2, boxes: 2, value: "45" }, { field: W9_FIELDS.ssn3, boxes: 4, value: "6789" }],
  },
  {
    name: "gov-1040", notes: "1040-style, two pages: a 9-box SSN, a filing-status radio group with buttons on both pages, check boxes /On1 and /Ja, totals by AFSimple SUM and PRD and by simplified field notation (read-only, in a calculation order), number formats, a state dropdown showing names for codes, a name field with a widget on each page, an AFDate date, MaxLen", pages: 2, build: r1040,
    fill: { f1_01: "Pat Q.", f1_02: "Sample", f1_04: "987654321", f1_10: "123 Example Street", f1_11: "Testville", f1_12: "NV", f1_13: "90000", c1_3: "4", c1_6: true, f1_30: "52000", f1_31: "125.50", f1_32: "74.50", f1_34: "200", f1_40: "12.5", f1_41: "40", f2_20: "2026-10-12", f2_21: "Repair technician" },
    expect: { text: { f1_01: "Pat Q.", f1_04: "987654321", f1_12: "NV", f1_33: "52200", f1_35: "52000", f1_42: "500", f1_43: "52125.5", f2_20: "2026-10-12", f1_99: "2026.SYNTH" }, on: ["c1_6"], off: ["c1_5"], radio: { c1_3: "4" } },
    comb: [{ field: "f1_04", boxes: 9, value: "987654321" }],
  },
  {
    name: "gov-hybrid", notes: "an XFA-plus-AcroForm hybrid (a static Designer form): the values go into the XFA data too", pages: 1, build: hybrid,
    fill: { [`${X}ApplicantName[0]`]: "Pat Q. Sample", [`${X}DOB[0]`]: "01/31/1980", [`${X}Phone[0]`]: "6195550100", [`${X}Renewal[0]`]: true, [`${X}Kind[0]`]: "P" },
    expect: { text: { [`${X}ApplicantName[0]`]: "Pat Q. Sample", [`${X}DOB[0]`]: "01/31/1980", [`${X}Phone[0]`]: "6195550100" }, on: [`${X}Renewal[0]`], off: [], radio: { [`${X}Kind[0]`]: "P" } },
    comb: [],
  },
  {
    name: "gov-repeated", notes: "three pages whose name and date are one field each with a widget on every page (kids), a multi-line MaxLen field, a dd/mm/yyyy date", pages: 3, build: repeated,
    fill: { "Claimant.Name": "Pat Q. Sample", "Claimant.Date": "12/10/2026", "Change.Reason": "Moved to a new address.", "Change.Agree": true },
    expect: { text: { "Claimant.Name": "Pat Q. Sample", "Claimant.Date": "12/10/2026", "Change.Reason": "Moved to a new address." }, on: ["Change.Agree"], off: [], radio: {} },
    comb: [],
  },
];
