// Office → PDF: the nineteenth review (Codex's round 19 on office-parity 65d2940), forms. One test per finding, each
// failing before its fix, and the classes behind them:
//  A. one pipeline for every flatten (prepareForFlatten: totals worked out, appearances fresh, measured as drawn): the
//     editor's flattened copy, an agent's flattened fill, a redaction, the search a redaction runs, a printout (#11);
//  B. fits is measured on what's drawn: the formatted text, inside the widget's clip and every clip in its appearance;
//     a comb shows no more characters than it has boxes (#1, #8);
//  C. dates and times are calendar arithmetic, no clock, no time zone, no daylight saving; a pattern is read by its own
//     tokens, literals and widths (#2, #3, #4);
//  D. a radio button is its own choice, by widget, never by state name (#5);
//  E. a calculation reads the fields' values, a button's export value (#6);
//  F. a helper is recognised only when it's fully read; AFRange_Validate is enforced (#7, #10);
//  G. numbers read by AFNumber_Keystroke's rules: one sign, one decimal mark, grouping only where the style has it (#9).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts, type PDFTextField } from "@cantoo/pdf-lib";
import { applyEdits, forPrint, inspect } from "../src/office/pdf/ops.ts";
import { describeForm, fillFile } from "../src/office/pdf/agentform.ts";
import { flattenTrail } from "../src/office/pdf/form.ts";
import { formatValue, fromIso, readActions, typedProblem, type Format } from "../src/office/pdf/formcalc.ts";
import { parseDate } from "../src/office/pdf/model.ts";
import { findText, getCodec, redact, setCodec } from "../src/office/pdf/redact.ts";
import { pdfjsPages, reopen } from "./office-pdf-helpers.ts";
import { at, render } from "./office-pdf-redact-kit.ts";

const N = (s: string) => PDFName.of(s);
const js = (doc: PDFDocument, code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
const save = (b: Uint8Array, form: Record<string, unknown>, flattenForm = false) => applyEdits(b, { pages: null, objects: [], form, flattenForm } as never);
const da = (f: PDFTextField, s: string) => f.acroField.dict.set(N("DA"), PDFString.of(s));
const raw = (doc: PDFDocument) => doc.save({ updateFieldAppearances: false });
/** A painter that draws each character as a block an em wide, as R18's does (standing in for the browser's letters). */
const blocks = (o: { text: string; size: number; w: number; h: number; scale: number; nowrap?: boolean }) => {
  const W = Math.ceil(o.w * o.scale), H = Math.ceil(o.h * o.scale), rgba = new Uint8Array(W * H * 4), px = o.size * o.scale, chars = Array.from(o.text);
  chars.forEach((_, i) => { for (let y = Math.round(px * 0.15); y < Math.min(H, px * 0.95); y++) for (let x = Math.round(i * px + px * 0.15); x < Math.min(W, (i + 1) * px - px * 0.15); x++) rgba[(y * W + x) * 4 + 3] = 255; });
  return { w: W, h: H, rgba, textW: chars.length * o.size, lines: 1 };
};
const NUM2: Format = { kind: "number", dec: 2, sep: 0, neg: 0, curr: "", prepend: true };
/** A four-box comb holding `value`, with AFNumber_Format(2, 0, 0, 0, "", true) or no format. */
async function comb(value: string, number = true): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm().createTextField("amt");
  f.setMaxLength(4); f.enableCombing(); f.addToPage(p, { x: 50, y: 100, width: 80, height: 20 }); da(f, "/Helv 0 Tf 0 g");
  f.acroField.dict.set(N("V"), PDFHexString.fromText(value)); // (as another tool wrote it: no check on the way in)
  if (number) f.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'AFNumber_Format(2, 0, 0, 0, "", true);'), K: js(doc, 'AFNumber_Keystroke(2, 0, 0, 0, "", true);') }));
  return raw(doc);
}

// ── 1 and B ──────────────────────────────────────────────
test("R19-1 a four-box comb with AFNumber_Format(2…) holding 1234 shows 1,234.00, more than its boxes: refused as it's typed, and a flatten never drops it as 1,23", async () => {
  assert.match(typedProblem("1234", { maxLength: 4, comb: true, format: NUM2 }) ?? "", /1,234\.00.*4 boxes/);
  assert.equal(typedProblem("12", { maxLength: 4, comb: true, format: { ...NUM2, dec: 0 } }), null, "12 shown as 12 fits");
  await assert.rejects(save(await comb("1234"), {}, true), (e: Error) => /"amt" doesn't fit/.test(e.message));
  await assert.rejects(save(await comb("12345", false), {}, true), (e: Error) => /"amt" doesn't fit/.test(e.message), "five characters in four boxes, no format");
  const r = await fillFile(await comb(""), { amt: "1234" });
  assert.match(r.refused.map((x) => x.why).join(" "), /1,234\.00/);
  const was = getCodec();
  try { // the picture of the words (letters no font here has): the same count of boxes
    setCodec({ drawText: blocks as never });
    await assert.rejects(save(await comb("山田太郎山", false), {}, true), (e: Error) => /"amt" doesn't fit/.test(e.message));
    const ok = await save(await comb("山田太郎", false), {}, true);
    assert.equal((await reopen(ok)).getForm().getFields().length, 0, "four in four boxes is flattened");
  } finally { setCodec(was); }
});

// ── 2 and C ──────────────────────────────────────────────
test("R19-2 an agent's 2026-03-08T02:30 stays 02:30 in a time zone whose clocks go forward that night", async () => {
  const tz = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    assert.equal(fromIso("2026-03-08T02:30", "yyyy-mm-dd HH:MM"), "2026-03-08 02:30");
    const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm().createTextField("when");
    f.addToPage(p, { x: 50, y: 100, width: 150, height: 20 }); f.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'AFDate_FormatEx("yyyy-mm-dd HH:MM");'), K: js(doc, 'AFDate_KeystrokeEx("yyyy-mm-dd HH:MM");') }));
    const r = await fillFile(await raw(doc), { when: "2026-03-08T02:30" });
    assert.equal((await reopen(r.bytes!)).getForm().getTextField("when").getText(), "2026-03-08 02:30");
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
});

// ── 3 and C ──────────────────────────────────────────────
test("R19-3 a pattern without a year (m/d): 2/29 is a day only when this year has one, as Acrobat reads it (round 20, the AF oracle); 2/30 is never one", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm().createTextField("day");
  f.addToPage(p, { x: 50, y: 100, width: 100, height: 20 }); f.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'AFDate_FormatEx("m/d");'), K: js(doc, 'AFDate_KeystrokeEx("m/d");') }));
  const leap = new Date(new Date().getFullYear(), 1, 29).getDate() === 29; // (Acrobat reads a date without a year in this year)
  const r = await fillFile(await raw(doc), { day: "2024-02-29" });
  if (leap) assert.equal((await reopen(r.bytes!)).getForm().getTextField("day").getText(), "2/29");
  else { assert.equal(r.bytes, null); assert.match(r.refused[0]?.why ?? "", /Acrobat reads as no date/); }
  assert.equal(typedProblem("2/29", { format: { kind: "date", fmt: "m/d" } }) === null, leap);
  assert.equal((await fillFile(await raw(doc), { day: "2024-03-01" })).refused.length, 0, "a day every year has goes in");
  assert.ok(typedProblem("2/30", { format: { kind: "date", fmt: "m/d" } }));
});

// ── 4 and C ──────────────────────────────────────────────
test("R19-4 a pattern is read by its own literals and widths: yyyymmdd takes 20261012, and yyyy-mm-ddTHH:MM takes what it writes", () => {
  const compact: Format = { kind: "date", fmt: "yyyymmdd" }, stamp: Format = { kind: "date", fmt: "yyyy-mm-ddTHH:MM" };
  assert.equal(typedProblem("20261012", { format: compact }), null);
  assert.equal(formatValue("20261012", compact).text, "20261012");
  assert.ok(typedProblem("2026101", { format: compact }), "seven digits are no date");
  assert.ok(typedProblem("20261312", { format: compact }), "month 13 is no date");
  const written = fromIso("2026-10-12T14:30", stamp.fmt)!;
  assert.equal(written, "2026-10-12T14:30");
  assert.equal(typedProblem(written, { format: stamp }), null);
  assert.equal(formatValue(written, stamp).text, written);
  assert.deepEqual(parseDate("2026-10-12T14:30", stamp.fmt), { y: 2026, mo: 10, d: 12, H: 14, M: 30, S: 0 });
});

// ── 5 and D ──────────────────────────────────────────────
/** Two radio buttons labelled Yes and No (by /Opt) that both turn on as /Shared. */
async function sharedState(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), r = doc.getForm().createRadioGroup("ok");
  r.addOptionToPage("A", p, { x: 30, y: 100, width: 14, height: 14 }); r.addOptionToPage("B", p, { x: 90, y: 100, width: 14, height: 14 });
  for (const w of r.acroField.getWidgets()) {
    const ap = w.dict.lookup(N("AP"), PDFDict);
    for (const k of ["N", "D"]) { const d = ap.lookupMaybe(N(k), PDFDict); if (!d) continue; for (const key of d.keys()) if (key.decodeText() !== "Off") { const v = d.get(key)!; d.delete(key); d.set(N("Shared"), v); } }
    w.dict.set(N("AS"), N("Off"));
  }
  r.acroField.dict.set(N("Opt"), doc.context.obj([PDFString.of("Yes"), PDFString.of("No")]));
  r.acroField.dict.set(N("V"), N("Off"));
  return raw(doc);
}
const states = async (b: Uint8Array) => (await reopen(b)).getForm().getRadioGroup("ok").acroField.getWidgets().map((w) => w.dict.lookup(N("AS"))?.toString());
test("R19-5 radio buttons Yes and No sharing /Shared: filling No turns on No, and pdf.fields lists both", async () => {
  const src = await sharedState();
  const d = (await describeForm(src)).fields.find((f) => f.name === "ok")!;
  assert.deepEqual(d.choices!.map((c) => c.label), ["Yes", "No"]);
  assert.equal(new Set(d.choices!.map((c) => c.value)).size, 2, "two choices, each its own value");
  assert.deepEqual(await states((await fillFile(src, { ok: "No" })).bytes!), ["/Off", "/Shared"]);
  assert.deepEqual(await states((await fillFile(src, { ok: d.choices![1].value })).bytes!), ["/Off", "/Shared"], "by the value pdf.fields gives");
  assert.deepEqual(await states((await fillFile(src, { ok: "Yes" })).bytes!), ["/Shared", "/Off"]);
  assert.deepEqual(await states(await save(src, { ok: "#1" })), ["/Off", "/Shared"], "the editor names a button by its widget");
  const after = (await inspect(await save(src, { ok: "#1" }))).fields.find((f) => f.name === "ok")!;
  assert.equal(after.picked, 1, "read back as the second button");
});

// ── 6 and E ──────────────────────────────────────────────
test("R19-6 a checked box whose on-state is /10 adds 10 to a SUM, as Acrobat reads its value, not 1", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), form = doc.getForm();
  const cb = form.createCheckBox("cb"), a = form.createTextField("a"), t = form.createTextField("total");
  cb.addToPage(p, { x: 20, y: 160, width: 14, height: 14 }); a.addToPage(p, { x: 20, y: 120, width: 60, height: 18 }); t.addToPage(p, { x: 20, y: 90, width: 60, height: 18 });
  for (const w of cb.acroField.getWidgets()) { const ap = w.dict.lookup(N("AP"), PDFDict); for (const k of ["N", "D"]) { const d = ap.lookupMaybe(N(k), PDFDict); if (!d) continue; for (const key of d.keys()) if (key.decodeText() !== "Off") { const v = d.get(key)!; d.delete(key); d.set(N("10"), v); } } w.dict.set(N("AS"), N("10")); }
  cb.acroField.dict.set(N("V"), N("10")); a.setText("2");
  t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM", new Array ("cb", "a"));') }));
  const src = await raw(doc);
  assert.equal((await reopen(await save(src, {}))).getForm().getTextField("total").getText(), "12");
  assert.equal((await reopen((await fillFile(src, { a: "3" })).bytes!)).getForm().getTextField("total").getText(), "13");
  assert.equal((await reopen(await save(src, { cb: false }))).getForm().getTextField("total").getText(), "2", "unchecked: Off, nothing");
});

// ── 7 and F ──────────────────────────────────────────────
test("R19-7 AFSimple_Calculate with names it can't read ([\"a\"].concat([\"b\"])) isn't worked out: editable, kept as typed, warned, never 0", async () => {
  const code = 'AFSimple_Calculate("SUM", ["a"].concat(["b"]));';
  const r = readActions({ C: code });
  assert.equal(r.calc, undefined); assert.deepEqual(r.scripted, ["calculate"]);
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), form = doc.getForm();
  for (const [i, n] of ["a", "b", "total"].entries()) form.createTextField(n).addToPage(p, { x: 20, y: 150 - i * 30, width: 60, height: 18 });
  form.getTextField("total").setText("7");
  form.getTextField("total").acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, code) }));
  const src = await raw(doc);
  assert.equal((await reopen(await save(src, { a: "3", b: "4" }))).getForm().getTextField("total").getText(), "7");
  const f = await fillFile(src, { a: "3", b: "4" });
  assert.ok(f.warnings.some((w) => /scripts the OS doesn't run/.test(w)), f.warnings.join(" | "));
  assert.equal((await reopen(f.bytes!)).getForm().getTextField("total").getText(), "7");
});

// ── 8 and B ──────────────────────────────────────────────
test("R19-8 an appearance that clips its own text (0 0 10 30 re W n) isn't taken as showing it whole: a flatten draws it again, all of it", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm().createTextField("who"), font = await doc.embedFont(StandardFonts.Helvetica);
  f.setText("HELLO"); f.addToPage(p, { x: 50, y: 100, width: 120, height: 30 }); da(f, "/Helv 12 Tf 0 g");
  const ap = doc.context.register(doc.context.stream("/Tx BMC q 0 0 10 30 re W n BT /Helv 12 Tf 0 g 2 10 Td (HELLO) Tj ET Q EMC", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 120, 30], Resources: { Font: { Helv: font.ref } } }));
  f.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: ap }));
  const flat = await save(await doc.save({ updateFieldAppearances: false }), {}, true), img = await render(flat, 0);
  let ink = 0;
  for (let x = 64; x < 88; x += 0.5) for (let y = 104; y < 122; y += 0.5) if (at(img, x, y)[0] < 128) ink++;
  assert.ok(ink > 20, `the letters past the clip are drawn (${ink} dark samples)`);
});

// ── 9 and G ──────────────────────────────────────────────
test("R19-9 ++12 is no number for AFNumber (one sign at most); nor are +-12, (-12), 1.2.3, or 1,234 where the style has no grouping (round 20: nor (12) or 1,234.5, which Acrobat reads as 12 and nan)", () => {
  for (const v of ["++12", "+-12", "--12", "(-12)", "1.2.3", "12-", "(12)", "1,234.5"]) assert.ok(typedProblem(v, { keystroke: NUM2 }), v);
  for (const v of ["12", "-12", "+12", ".5", "1234.5"]) assert.equal(typedProblem(v, { keystroke: NUM2 }), null, v);
  assert.ok(typedProblem("1,234", { keystroke: { ...NUM2, sep: 1 } }), "sepStyle 1 has no grouping");
  assert.ok(typedProblem("1,234.5", { keystroke: { ...NUM2, sep: 2 } }), "a 1.234,56 field");
  assert.ok(typedProblem("1.234,5", { keystroke: { ...NUM2, sep: 2 } }), "grouped: Acrobat reads it as no number");
  assert.equal(typedProblem("1234,5", { keystroke: { ...NUM2, sep: 2 } }), null);
  assert.equal(formatValue("++12", NUM2).text, "12.00", "refused, and shown as Acrobat shows it");
});

// ── 10 and F ─────────────────────────────────────────────
async function ranged(v = 'AFRange_Validate(true, 0, true, 100);'): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm().createTextField("pct");
  f.addToPage(p, { x: 50, y: 100, width: 100, height: 20 });
  f.acroField.dict.set(N("AA"), doc.context.obj({ V: js(doc, v), K: js(doc, 'AFNumber_Keystroke(0, 0, 0, 0, "", true);'), F: js(doc, 'AFNumber_Format(0, 0, 0, 0, "", true);') }));
  return raw(doc);
}
test("R19-10 AFRange_Validate(true, 0, true, 100) is enforced: 101 and -1 refused, 0 and 100 taken; it isn't a script left unrun", async () => {
  const src = await ranged(), f = (await inspect(src)).fields.find((x) => x.name === "pct")!;
  assert.deepEqual(f.range, { lo: 0, hi: 100 }); assert.ok(!f.scripted?.length, `not scripted (${f.scripted})`);
  for (const v of ["101", "-1"]) { const r = await fillFile(src, { pct: v }); assert.equal(r.bytes, null); assert.match(r.refused[0]?.why ?? "", /from 0 to 100/); }
  for (const v of ["0", "100"]) assert.ok((await fillFile(src, { pct: v })).bytes, v);
  await assert.rejects(save(src, { pct: "101" }), /from 0 to 100/);
  assert.deepEqual((await describeForm(src)).fields.find((x) => x.name === "pct")!.range, { lo: 0, hi: 100 });
});

// ── 11 and A ─────────────────────────────────────────────
/** a + b = total, the total written as a stale 0. */
async function staleSum(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), form = doc.getForm();
  const a = form.createTextField("a"), b = form.createTextField("b"), t = form.createTextField("total");
  a.setText("2"); b.setText("3"); t.setText("0");
  a.addToPage(p, { x: 20, y: 150, width: 60, height: 18 }); b.addToPage(p, { x: 20, y: 120, width: 60, height: 18 }); t.addToPage(p, { x: 20, y: 90, width: 60, height: 18 });
  t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM", new Array ("a", "b"));') }));
  return doc.save();
}
const totalShown = async (b: Uint8Array) => (await pdfjsPages(b))[0].items.filter((i) => i.y >= 88 && i.y <= 110 && i.x < 85).map((i) => i.str).join("").trim();
test("R19-11 a redaction flattens a stale total (0 for 2 + 3) as worked out, 5", async () => {
  const { bytes } = await redact(await staleSum(), [{ page: 0, rects: [[200, 20, 20, 20]] }]);
  assert.equal(await totalShown(bytes), "5");
});

// ── the classes ──────────────────────────────────────────
test("R19-A every way a form goes into its pages goes through prepareForFlatten: the editor, an agent, a redaction, its search, a printout", async () => {
  const src = await staleSum();
  const ways: [string, () => Promise<Uint8Array | unknown>][] = [
    ["editor", () => save(src, {}, true)],
    ["agent", async () => (await fillFile(src, { a: "2" }, { flatten: true })).bytes],
    ["redact", async () => (await redact(src, [{ page: 0, rects: [[200, 20, 20, 20]] }])).bytes],
    ["find", () => findText(src, ["5"])],
    ["print", async () => (await forPrint(src, null)).bytes],
  ];
  for (const [via, run] of ways) {
    flattenTrail.length = 0;
    const out = await run();
    assert.ok(flattenTrail.includes(via as never), `${via} went through it (${flattenTrail})`);
    if (out instanceof Uint8Array) assert.equal(await totalShown(out), "5", `${via}: the total worked out`);
  }
  assert.ok((await findText(src, ["5"])).length > 0, "the search finds the total as it would be drawn");
  // and nothing flattens a form any other way: each pdf-lib flatten follows prepareForFlatten in its function, the
  // annotation flattener starts with it, and freshAppearances is only ever asked to flatten from inside it
  const dir = join(import.meta.dirname, "../src/office/pdf"), srcs = readdirSync(dir).filter((f) => /\.tsx?$/.test(f)).map((f) => [f, readFileSync(join(dir, f), "utf8")] as const);
  const flatteners = srcs.filter(([, s]) => /getForm\(\)\.flatten\(/.test(s)).map(([f]) => f).sort();
  assert.deepEqual(flatteners, ["agentform.ts", "ops.ts"], "the known pdf-lib flattens (a new one must go through prepareForFlatten and be added here)");
  for (const [f, s] of srcs) {
    for (const m of s.matchAll(/getForm\(\)\.flatten\(/g)) { const before = s.slice(Math.max(0, m.index! - 1200), m.index); assert.ok(/prepareForFlatten\(/.test(before), `${f}: a flatten after prepareForFlatten`); }
    for (const m of s.matchAll(/freshAppearances\(doc, \{ flatten: true/g)) assert.equal(f, "form.ts", `${f} asks freshAppearances to flatten (${m.index})`);
  }
  const fl = srcs.find(([f]) => f === "flatten.ts")![1], body = fl.slice(fl.indexOf("export function flattenAnnotations("));
  assert.ok(body.indexOf("prepareForFlatten(") > 0 && body.indexOf("prepareForFlatten(") < body.indexOf("for (const [pi, page]"), "flattenAnnotations prepares the form first");
  const form = srcs.find(([f]) => f === "form.ts")![1];
  assert.equal([...form.matchAll(/freshAppearances\(doc, \{ flatten: true/g)].length, 1, "once, in prepareForFlatten");
});

test("R19-C dates are calendar arithmetic: the same written date and time in every time zone, across daylight saving and leap days", () => {
  const tz = process.env.TZ;
  try {
    for (const zone of ["UTC", "America/Los_Angeles", "Europe/London", "Australia/Lord_Howe", "Pacific/Apia", "America/Sao_Paulo"]) {
      process.env.TZ = zone;
      for (const [iso, fmt, want] of [["2026-03-08T02:30", "yyyy-mm-dd HH:MM", "2026-03-08 02:30"], ["2026-03-29T01:30", "dd.mm.yyyy HH:MM", "29.03.2026 01:30"], ["2026-10-04T02:15", "d mmm yyyy h:MM tt", "4 Oct 2026 2:15 am"], ["2024-02-29", "mm/dd/yyyy", "02/29/2024"], ["2011-12-30", "dddd d mmmm yyyy", "Friday 30 December 2011"]] as const) {
        assert.equal(fromIso(iso, fmt), want, `${zone} ${iso}`);
        assert.equal(typedProblem(want, { format: { kind: "date", fmt } }), null, `${zone} ${want} read back`);
        assert.equal(formatValue(want, { kind: "date", fmt }).text, want, `${zone} ${want} shown as it is`);
      }
      assert.equal(fromIso("2025-02-29", "mm/dd/yyyy"), null, "no 29 February in 2025");
    }
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
  const calc = readFileSync(join(import.meta.dirname, "../src/office/pdf/formcalc.ts"), "utf8");
  assert.ok(!/new Date\(/.test(calc), "formcalc.ts reads no clock");
});

test("R19-E a radio group's export values (/Opt) are what a SUM adds", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), form = doc.getForm(), r = form.createRadioGroup("pts"), t = form.createTextField("total");
  r.addOptionToPage("lo", p, { x: 30, y: 150, width: 14, height: 14 }); r.addOptionToPage("hi", p, { x: 90, y: 150, width: 14, height: 14 });
  t.addToPage(p, { x: 20, y: 90, width: 60, height: 18 });
  r.acroField.dict.set(N("Opt"), doc.context.obj([PDFString.of("5"), PDFString.of("25")]));
  t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM", new Array ("pts"));') }));
  const src = await raw(doc);
  assert.equal((await reopen(await save(src, { pts: "#1" }))).getForm().getTextField("total").getText(), "25");
  assert.equal((await reopen((await fillFile(src, { pts: "5" })).bytes!)).getForm().getTextField("total").getText(), "5", "by its export value");
});

test("R19-F a range with one bound: AFRange_Validate(true, 10, false, 0) takes 10 and up, AFRange_Validate(false, 0, true, 5) 5 and down; other arguments are a script", () => {
  const lo = readActions({ V: "AFRange_Validate(true, 10, false, 0);" }), hi = readActions({ V: "AFRange_Validate(false, 0, true, 5);" });
  assert.deepEqual([lo.range, hi.range], [{ lo: 10 }, { hi: 5 }]);
  assert.equal(typedProblem("10", { range: lo.range }), null); assert.match(typedProblem("9.5", { range: lo.range }) ?? "", /10 or more/);
  assert.equal(typedProblem("-3", { range: hi.range }), null); assert.match(typedProblem("6", { range: hi.range }) ?? "", /5 or less/);
  assert.match(typedProblem("abc", { range: lo.range }) ?? "", /isn't a number/);
  for (const v of ["AFRange_Validate(true, x, true, 5);", "AFRange_Validate(true, 0, true);", "AFRange_Validate(true, 0, true, 5); event.rc = true;"]) assert.deepEqual(readActions({ V: v }).scripted, ["validate"], v);
  for (const c of ['AFSimple_Calculate("SUM", names);', 'AFSimple_Calculate("SUM", new Array(a, b));', 'AFSimple_Calculate("SUM", getField("x").value);']) assert.equal(readActions({ C: c }).calc, undefined, c);
});

test("R19-B a printout of a form whose field doesn't fit prints it as it shows, and says which", async () => {
  const p = await forPrint(await comb("1234"), null);
  assert.match(p.cut, /"amt" doesn't fit/);
  assert.equal((await reopen(p.bytes)).getForm().getFields().length, 1, "the field stays a field");
  const ok = await forPrint(await staleSum(), null);
  assert.equal(ok.cut, ""); assert.equal((await reopen(ok.bytes)).getForm().getFields().length, 0, "a form that fits is printed flattened");
});
