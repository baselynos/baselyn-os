// Office → PDF forms (src/office/pdf/form.ts, formcalc.ts, xfa.ts): values a reader sees. Every filled file is read back
// with pdf-lib (the field values), with pdf.js (its form data, and the text its appearance streams actually draw), and
// the raw appearance streams are checked for the field's own font, size, colour and layout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, StandardFonts, decodePDFRawStream } from "@cantoo/pdf-lib";
import { AnnotationMode, OPS, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { checkValue, fillForm, scanForm } from "../src/office/pdf/form.ts";
import { formatValue, readActions, recalc, toNumber, keystrokeOk } from "../src/office/pdf/formcalc.ts";
import { dataPath, parseXml } from "../src/office/pdf/xfa.ts";
import { reopen } from "./office-pdf-helpers.ts";

const N = (s: string) => PDFName.of(s);
const js = (doc: PDFDocument, code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
const fill = (bytes: Uint8Array, form: Record<string, any>) => applyEdits(bytes, { pages: null, objects: [], form });
/** What pdf.js sees: each widget's field name, value and (for buttons) its export value, and the text it draws. */
async function pdfjsForm(bytes: Uint8Array) {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, standardFontDataUrl: "node_modules/pdfjs-dist/standard_fonts/" }), pdf = await task.promise;
  try {
    const out: { widgets: { name: string; value: unknown; export?: string; checked?: boolean }[]; drawn: string }[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i), ann = (await page.getAnnotations()) as any[];
      const ops = await page.getOperatorList({ annotationMode: AnnotationMode.ENABLE }); // appearance streams drawn, as a reader prints them
      let drawn = "";
      ops.fnArray.forEach((f: number, k: number) => { if (f === OPS.showText) drawn += (ops.argsArray[k][0] as any[]).map((g) => (g && typeof g === "object" ? g.unicode ?? "" : "")).join(""); });
      out.push({ widgets: ann.filter((a) => a.subtype === "Widget").map((a) => ({ name: a.fieldName, value: a.fieldValue, export: a.exportValue ?? a.buttonValue, checked: a.checkBox || a.radioButton ? a.fieldValue === (a.exportValue ?? a.buttonValue) : undefined })), drawn });
    }
    return out;
  } finally { await task.destroy(); }
}
const apOf = (doc: PDFDocument, name: string, k = 0) => { const f = scanForm(doc).nodes.get(name)!; const n = f.widgets[k].dict.lookup(N("AP"), PDFDict).lookup(N("N")); return n instanceof PDFStream ? new TextDecoder("latin1").decode(decodePDFRawStream(n as PDFRawStream).decode()) : n; };
const stateKeys = (d: PDFDict) => (d.lookup(N("AP"), PDFDict).lookup(N("N"), PDFDict)).keys().map((k) => k.decodeText());

/** A form with buttons whose states have their own names, the way many real forms are made. */
async function buttons(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 400]), form = doc.getForm();
  const cb = form.createCheckBox("agree"); cb.addToPage(p, { x: 20, y: 340, width: 14, height: 14 });
  const rename = (w: PDFDict, from: string, to: string) => { for (const k of ["N", "D"]) { const d = w.lookup(N("AP"), PDFDict).lookupMaybe(N(k), PDFDict); const v = d?.get(N(from)); if (d && v) { d.delete(N(from)); d.set(N(to), v); } } };
  rename(cb.acroField.getWidgets()[0].dict, "Yes", "Agreed");
  const pay = form.createRadioGroup("pay"); pay.addOptionToPage("x", p, { x: 20, y: 300, width: 14, height: 14 }); pay.addOptionToPage("y", p, { x: 60, y: 300, width: 14, height: 14 }); pay.addOptionToPage("z", p, { x: 100, y: 300, width: 14, height: 14 });
  pay.acroField.dict.delete(N("Opt"));
  const ws = pay.acroField.getWidgets(); ["Cash", "Card", "Cash"].forEach((s, i) => rename(ws[i].dict, String(i), s)); // two buttons share "Cash"
  pay.acroField.dict.set(N("Ff"), PDFNumber.of((1 << 15) | (1 << 14) | (1 << 25))); // radio, NoToggleToOff, RadiosInUnison
  const size = form.createRadioGroup("size"); size.addOptionToPage("Small", p, { x: 20, y: 260, width: 14, height: 14 }); size.addOptionToPage("Large", p, { x: 60, y: 260, width: 14, height: 14 }); // with /Opt: states 0 and 1
  const bare = form.createCheckBox("bare"); bare.addToPage(p, { x: 20, y: 220, width: 14, height: 14 }); bare.acroField.getWidgets()[0].dict.delete(N("AP")); // no appearances at all
  return doc.save();
}

test("check boxes and radios: their own state names, per widget; /V and every /AS agree; unison and no-toggle-off", async () => {
  const src = await buttons(), info = await inspect(src), f = (n: string) => info.fields.find((x) => x.name === n)!;
  assert.deepEqual(f("agree").widgets.map((w) => w.on), ["Agreed"]);
  assert.deepEqual(f("pay").widgets.map((w) => w.on), ["Cash", "Card", "Cash"]);
  assert.equal(f("pay").noToggleOff, true); assert.equal(f("pay").unison, true);
  assert.deepEqual(f("size").widgets.map((w) => [w.on, w.label]), [["0", "Small"], ["1", "Large"]]);
  const out = await fill(src, { agree: true, pay: "Cash", size: "1", bare: true });
  const doc = await reopen(out), nodes = scanForm(doc).nodes, as = (n: string) => nodes.get(n)!.widgets.map((w) => (w.dict.get(N("AS")) as PDFName).decodeText());
  assert.equal((nodes.get("agree")!.dict.get(N("V")) as PDFName).decodeText(), "Agreed"); assert.deepEqual(as("agree"), ["Agreed"]);
  assert.equal((nodes.get("pay")!.dict.get(N("V")) as PDFName).decodeText(), "Cash"); assert.deepEqual(as("pay"), ["Cash", "Off", "Cash"], "radios in unison: both Cash buttons on");
  assert.deepEqual(as("size"), ["Off", "1"]);
  for (const n of ["agree", "pay", "size", "bare"]) for (const w of nodes.get(n)!.widgets) { const st = (w.dict.get(N("AS")) as PDFName).decodeText(); assert.ok(st === "Off" || stateKeys(w.dict).includes(st), `${n}: ${st} has an appearance`); }
  assert.deepEqual(stateKeys(nodes.get("bare")!.widgets[0].dict).sort(), ["Off", "Yes"], "a check box without appearances gets drawn ones");
  const seen = (await pdfjsForm(out))[0].widgets;
  assert.equal(seen.find((w) => w.name === "agree")!.checked, true);
  assert.deepEqual(seen.filter((w) => w.name === "pay").map((w) => w.checked), [true, false, true]);
  assert.equal(seen.filter((w) => w.name === "size")[1].checked, true);
  assert.equal(seen.find((w) => w.name === "bare")!.checked, true);
  // pdf-lib reads them back too
  assert.equal(doc.getForm().getCheckBox("agree").isChecked(), true);
  assert.equal(doc.getForm().getRadioGroup("size").getSelected(), "Large");
  // the rules a reader keeps
  const pay = (await inspect(out)).fields.find((x) => x.name === "pay")!;
  assert.deepEqual(checkValue(pay, ""), { why: "once one of its buttons is on, one has to stay on" });
  assert.equal((checkValue(pay, "card") as { ok: string }).ok, "Card"); // (round 19: and which button, its widget)
  assert.match((checkValue(pay, "Cheque") as any).why, /isn't one of its choices \(Cash, Card\)/);
});

/** Text fields with their own looks: Times in red, centred; a comb; a date; a multi-line; a dropdown with labels. */
async function looks(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([500, 500]), form = doc.getForm();
  const t = form.createTextField("title"); t.addToPage(p, { x: 20, y: 440, width: 200, height: 24 });
  if (!form.acroForm.dict.has(N("DR"))) form.acroForm.dict.set(N("DR"), doc.context.obj({ Font: doc.context.obj({}) }));
  const dr = form.acroForm.dict.lookup(N("DR"), PDFDict).lookup(N("Font"), PDFDict);
  dr.set(N("TiRo"), doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Times-Roman", Encoding: "WinAnsiEncoding" })));
  t.acroField.dict.set(N("DA"), PDFString.of("/TiRo 10 Tf 1 0 0 rg")); t.acroField.dict.set(N("Q"), PDFNumber.of(1));
  for (const w of t.acroField.getWidgets()) w.dict.delete(N("DA"));
  const zip = form.createTextField("zip"); zip.setMaxLength(5); zip.enableCombing(); zip.addToPage(p, { x: 20, y: 400, width: 100, height: 20 });
  const when = form.createTextField("when"); when.addToPage(p, { x: 20, y: 360, width: 120, height: 20 });
  when.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'AFDate_FormatEx("dd/mm/yyyy");'), K: js(doc, 'AFDate_KeystrokeEx("dd/mm/yyyy");') }));
  const notes = form.createTextField("notes"); notes.enableMultiline(); notes.addToPage(p, { x: 20, y: 250, width: 200, height: 90 });
  const dd = form.createDropdown("state"); dd.addToPage(p, { x: 20, y: 210, width: 150, height: 20 });
  dd.acroField.dict.set(N("Opt"), doc.context.obj([[PDFString.of("CA"), PDFString.of("California")], [PDFString.of("NV"), PDFString.of("Nevada")]]));
  form.createTextField("intl").addToPage(p, { x: 20, y: 170, width: 200, height: 20 });
  return doc.save();
}

test("text fields are drawn in their own font, size, colour and alignment; comb, date, multi-line and choice labels", async () => {
  const out = await fill(await looks(), { title: "Quarterly report", zip: "92101", when: "9-3-2026", notes: "First line\nSecond line", state: "Nevada", intl: "Żółć" });
  const doc = await reopen(out);
  const title = apOf(doc, "title") as string;
  assert.match(title, /\/TiRo 10 Tf/); assert.match(title, /1 0 0 rg/); assert.match(title, /\/Tx BMC/);
  const tx = Number(title.match(/\n([\d.]+) [\d.]+ Td/)![1]);
  assert.ok(tx > 40 && tx < 80, `centred (${tx})`);
  const zip = apOf(doc, "zip") as string;
  assert.equal((zip.match(/ Tj/g) ?? []).length, 5, "one character per comb cell");
  const xs = [...zip.matchAll(/\n([\d.]+) [\d.]+ Td/g)].map((m) => +m[1]); assert.ok(xs.every((x, i) => !i || Math.abs(x - xs[i - 1] - 20) < 2), "cells 20 apart");
  assert.equal(doc.getForm().getTextField("when").getText(), "09/03/2026", "a date typed another way is stored the field's way");
  assert.equal(doc.getForm().getDropdown("state").getSelected()[0], "NV", "the export value is stored");
  const seen = await pdfjsForm(out);
  for (const t of ["Quarterly report", "92101", "09/03/2026", "First line", "Second line", "Nevada"]) assert.ok(seen[0].drawn.replace(/\s+/g, " ").includes(t) || seen[0].drawn.includes(t.replace(/ /g, "")), `pdf.js draws "${t}" from the appearance (${seen[0].drawn})`);
  assert.equal(seen[0].widgets.find((w) => w.name === "intl")!.value, "Żółć", "a value the fonts can't write is still the field's value");
  const af = doc.catalog.lookup(N("AcroForm"), PDFDict);
  assert.equal(af.get(N("NeedAppearances"))?.toString(), "true", "…and the reader is asked to draw that one");
  const res = fillForm(await reopen(await looks()), { intl: "日本" });
  assert.deepEqual(res.noAppearance, ["intl"]);
});

/** A small order form: quantities and prices, line totals (simplified field notation), a sum, an average, a percent. */
async function order(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([500, 500]), form = doc.getForm();
  const add = (name: string, y: number, x = 20) => { const f = form.createTextField(name); f.addToPage(p, { x, y, width: 90, height: 18 }); return f; };
  add("qty.0", 400); add("qty.1", 370); add("price.0", 400, 120); add("price.1", 370, 120);
  const money = 'AFNumber_Format(2, 0, 0, 0, "$", true);', moneyK = 'AFNumber_Keystroke(2, 0, 0, 0, "$", true);';
  for (const n of ["price.0", "price.1"]) form.getTextField(n).acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, money), K: js(doc, moneyK) }));
  const l0 = add("line.0", 400, 220), l1 = add("line.1", 370, 220), total = add("total", 330, 220), avg = add("avg", 300, 220), tax = add("tax", 270, 220), weird = add("weird", 240, 220);
  l0.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, '/** BVCALC qty.0 * price.0 EVCALC **/ event.value = AFMakeNumber(getField("qty.0").value) * AFMakeNumber(getField("price.0").value)'), F: js(doc, money) }));
  l1.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, '/** BVCALC qty.1 * price.1 EVCALC **/ event.value = 0'), F: js(doc, money) }));
  total.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM", new Array ("line"));'), F: js(doc, 'AFNumber_Format(2, 0, 2, 0, "$", true);') }));
  avg.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("AVG", "price.0, price.1");'), F: js(doc, money) }));
  tax.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, '/** BVCALC (total - 0) / 100 * 8.25 / 100 EVCALC **/'), F: js(doc, "AFPercent_Format(1, 0);") }));
  weird.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, "event.value = this.getField('total').value > 100 ? 'big' : 'small';") }));
  const ref = (f: { acroField: { dict: PDFDict } }) => doc.context.getObjectRef(f.acroField.dict)!;
  form.acroForm.dict.set(N("CO"), doc.context.obj([ref(l0), ref(l1), ref(total), ref(avg), ref(tax), ref(weird)]));
  return doc.save();
}

test("calculated fields: line totals, a sum over a group, an average and a percent are worked out in order; formats are shown", async () => {
  const src = await order(), info = await inspect(src), f = (n: string) => info.fields.find((x) => x.name === n)!;
  assert.deepEqual(f("line.0").calc, { kind: "sfn", expr: "qty.0 * price.0" });
  assert.deepEqual(f("total").calc, { kind: "simple", op: "SUM", fields: ["line"] });
  // (round 18) a calculation is the standard one only when the script is exactly that: line.1's comment says
  // qty.1 * price.1 but its script sets 0, and tax's is a comment alone, so both are scripts the OS doesn't run (as
  // Acrobat runs the script, never the comment): kept as they are, and the fields stay ones anyone types in
  assert.deepEqual(info.scripted, ["line.1", "tax", "weird"]);
  assert.ok(!f("line.1").calc && !f("tax").calc);
  const out = await fill(src, { "qty.0": "3", "price.0": "$1200.50", "qty.1": "2", "price.1": "15" }); // (round 20: typed without its thousands separator, which Acrobat reads as no number)
  const doc = await reopen(out), get = (n: string) => doc.getForm().getTextField(n).getText();
  assert.equal(get("line.0"), "3601.5"); assert.equal(get("line.1") ?? "", ""); assert.equal(get("total"), "3601.5");
  assert.equal(get("avg"), "607.75"); assert.equal(get("tax") ?? "", "");
  assert.equal(get("weird") ?? "", "", "a script the OS doesn't run is left alone");
  const seen = (await pdfjsForm(out))[0].drawn;
  for (const t of ["$3,601.50", "$607.75", "$1,200.50"]) assert.ok(seen.includes(t), `drawn formatted: ${t} (${seen})`);
});

test("the built-in helpers: numbers, percents, dates, special formats and keystroke checks", () => {
  assert.deepEqual(readActions({ F: 'AFNumber_Format(0, 1, 3, 0, "€", false);' }).format, { kind: "number", dec: 0, sep: 1, neg: 3, curr: "€", prepend: false });
  assert.deepEqual(formatValue("-1234.5", { kind: "number", dec: 2, sep: 0, neg: 2, curr: "$", prepend: true }), { text: "($1,234.50)", red: false });
  assert.deepEqual(formatValue("-1234.5", { kind: "number", dec: 1, sep: 2, neg: 3, curr: "", prepend: true }), { text: "(1.234,5)", red: true });
  assert.equal(formatValue("0.0825", { kind: "percent", dec: 2, sep: 0 }).text, "8.25%");
  assert.equal(formatValue("march 9 2026", { kind: "date", fmt: "mmm d, yyyy" }).text, "Mar 9, 2026");
  assert.equal(formatValue("6195550199", { kind: "special", style: 2 }).text, "(619) 555-0199");
  assert.equal(formatValue("123456789", { kind: "special", style: 3 }).text, "123-45-6789");
  assert.equal(formatValue("921011234", { kind: "special", style: 1 }).text, "92101-1234");
  assert.equal(formatValue("14:05", { kind: "time", fmt: "h:MM tt" }).text, "2:05 pm");
  // (round 20) as the AF oracle answered: three runs of digits are no number, parentheses don't make one negative, no
  // digits is 0, and a comma between two runs is the decimal point
  assert.ok(Number.isNaN(toNumber("1.234,56"))); assert.equal(toNumber("($12.00)"), 12); assert.equal(toNumber("abc"), 0); assert.equal(toNumber("1234,56"), 1234.56);
  assert.equal(keystrokeOk("12a", { kind: "number", dec: 2, sep: 0, neg: 0, curr: "", prepend: true }), "isn't a number");
  assert.equal(keystrokeOk("31/02/2026", { kind: "date", fmt: "dd/mm/yyyy" }), "isn't a date written dd/mm/yyyy");
  assert.deepEqual(recalc([{ name: "t", calc: { kind: "simple", op: "MAX", fields: ["a", "b"] } }, { name: "u", calc: { kind: "sfn", expr: "t / (a - 2)" } }], { a: "2", b: "7" }, ["a", "b", "t", "u"]), { t: "7", u: "Infinity" }); // (round 20: 7 / 0 as Acrobat works it out)
  assert.deepEqual(readActions({ C: "event.value = 1 + 1" }).scripted, ["calculate"]);
});

/** AcroForm fields made from an XFA form, with the XFA datasets alongside (the way Designer saves a static form). */
async function withXfa(extraUnmapped = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([500, 500]), form = doc.getForm();
  form.createTextField("form1[0].#subform[0].LastName[0]").addToPage(p, { x: 20, y: 400, width: 150, height: 20 });
  const cb = form.createCheckBox("form1[0].#subform[0].Agree[0]"); cb.addToPage(p, { x: 20, y: 360, width: 14, height: 14 });
  const w = cb.acroField.getWidgets()[0].dict; for (const k of ["N", "D"]) { const d = w.lookup(N("AP"), PDFDict).lookupMaybe(N(k), PDFDict); if (d) { d.set(N("1"), d.get(N("Yes"))!); d.delete(N("Yes")); } }
  if (extraUnmapped) form.createTextField("form1[0].#subform[0].NotInData[0]").addToPage(p, { x: 20, y: 320, width: 150, height: 20 });
  const again = await PDFDocument.load(await doc.save(), { preserveXFA: true } as any); // (pdf-lib drops XFA from a form it made itself on save)
  const ds = `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">\n<xfa:data>\n<form1><LastName>Old</LastName><Agree>0</Agree><Other/></form1>\n</xfa:data>\n</xfa:datasets>`;
  const tmpl = `<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"><subform name="form1"/></template>`;
  again.catalog.lookup(N("AcroForm"), PDFDict).set(N("XFA"), again.context.obj([PDFString.of("template"), again.context.register(again.context.flateStream(tmpl)), PDFString.of("datasets"), again.context.register(again.context.flateStream(ds))]));
  return again.save();
}
const datasets = async (bytes: Uint8Array) => { const d = await PDFDocument.load(bytes, { preserveXFA: true } as any), x = d.catalog.lookup(N("AcroForm"), PDFDict).lookupMaybe(N("XFA"), PDFArray); return x ? new TextDecoder().decode(decodePDFRawStream(x.lookup(3) as PDFRawStream).decode()) : null; };

test("XFA alongside the fields: the values go into its data too; if a field can't be matched, the XFA comes out", async () => {
  assert.deepEqual(dataPath("form1[0].#subform[0].LastName[2]"), [{ name: "form1", n: 0 }, { name: "LastName", n: 2 }]);
  assert.equal(parseXml("<a><b x='>'>t</b><c/><!-- <d> --></a>")[0].kids.map((k) => k.name).join(","), "b,c");
  const out = await fill(await withXfa(), { "form1[0].#subform[0].LastName[0]": "Quill & Sons", "form1[0].#subform[0].Agree[0]": true });
  const xml = (await datasets(out))!;
  assert.match(xml, /<LastName>Quill &amp; Sons<\/LastName><Agree>1<\/Agree><Other\/>/);
  assert.equal((await inspect(out)).xfa, true);
  assert.equal((await reopen(out)).getForm().getTextField("form1[0].#subform[0].LastName[0]").getText(), "Quill & Sons");
  const res = fillForm(await PDFDocument.load(await withXfa(true), { preserveXFA: true } as any), { "form1[0].#subform[0].NotInData[0]": "x" });
  assert.equal(res.xfa, "removed"); assert.match(res.warnings.join(" "), /XFA was taken out/);
  const out2 = await fill(await withXfa(true), { "form1[0].#subform[0].NotInData[0]": "x" });
  assert.equal(await datasets(out2), null); assert.equal((await inspect(out2)).xfa, false);
});

test("a dynamic XFA form with no regular fields is recognised, so it can be refused plainly", async () => {
  const doc = await PDFDocument.create(); doc.addPage([300, 300]);
  doc.catalog.set(N("AcroForm"), doc.context.obj({ Fields: [], XFA: doc.context.register(doc.context.flateStream("<xdp:xdp xmlns:xdp='http://ns.adobe.com/xdp/'/>")) }));
  doc.catalog.set(N("NeedsRendering"), doc.context.obj(true));
  const info = await inspect(await doc.save());
  assert.equal(info.xfaOnly, true); assert.equal(info.fields.length, 0);
});

test("refusals say why: unknown field, a choice that isn't one, read-only, too long for the boxes, not a date", async () => {
  const doc = await reopen(await looks());
  doc.getForm().getTextField("title").enableReadOnly();
  const r = fillForm(doc, { nope: "x", state: "Texas", title: "x", zip: "921011", when: "soon", notes: "ok" });
  const why = Object.fromEntries(r.refused.map((x) => [x.name, x.why]));
  assert.equal(why.nope, "there's no field by that name");
  assert.match(why.state, /"Texas" isn't one of its choices \(California, Nevada\)/);
  assert.equal(why.title, "it's read-only");
  assert.equal(why.zip, "it takes at most 5 characters (one per box)");
  assert.match(why.when, /isn't a date written dd\/mm\/yyyy/);
  assert.deepEqual(r.set, ["notes"]);
});
