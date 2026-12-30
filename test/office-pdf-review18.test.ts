// Office → PDF: the eighteenth review (Codex's round 18 on office-parity 09ecd82), forms. One test per finding, each
// failing before its fix, and the classes behind them:
//  A. a drawn value is exact and whole, or refused: every appearance is measured, scrolled or made smaller the way
//     Acrobat does (a list to its /TI or its selection, "auto" text smaller), else it isn't flattened (#1, #3);
//  B. one numbering of radio buttons with no appearances, over all the field's widgets (#2);
//  C. formats and checks as the Acrobat AF* helpers define them, one reader per format for the check and the display
//     (#4, #8, #9, #10);
//  D. a script is a standard one only when it is exactly the helper call (#7);
//  E. totals worked out on every save, fill and flatten, and a fill that only works one out still writes (#5, #6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts, type PDFTextField } from "@cantoo/pdf-lib";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { describeForm, fillFile } from "../src/office/pdf/agentform.ts";
import { formatValue, readActions, typedProblem, type Format } from "../src/office/pdf/formcalc.ts";
import { getCodec, setCodec } from "../src/office/pdf/redact.ts";
import { pdfjsPages, reopen } from "./office-pdf-helpers.ts";
import { at, render } from "./office-pdf-redact-kit.ts";

const N = (s: string) => PDFName.of(s);
const js = (doc: PDFDocument, code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
const save = (b: Uint8Array, form: Record<string, unknown>, flattenForm = false) => applyEdits(b, { pages: null, objects: [], form, flattenForm } as never);
const da = (f: PDFTextField | { acroField: { dict: PDFDict } }, s: string) => f.acroField.dict.set(N("DA"), PDFString.of(s));
/** A painter that draws each character as a block an em wide (standing in for the browser's letters), breaking lines
 *  at the width unless told not to, and saying how wide its widest line is and how many lines it made, as the real
 *  one does (markup.ts textPainter). */
const blocks = (o: { text: string; size: number; w: number; h: number; scale: number; nowrap?: boolean }) => {
  const W = Math.ceil(o.w * o.scale), H = Math.ceil(o.h * o.scale), rgba = new Uint8Array(W * H * 4), px = o.size * o.scale, per = Math.max(1, Math.floor(W / px));
  const lines: string[][] = [];
  for (const para of o.text.split("\n")) { const chars = Array.from(para); if (o.nowrap) lines.push(chars); else for (let k = 0; k < Math.max(1, chars.length); k += per) lines.push(chars.slice(k, k + per)); }
  lines.forEach((line, l) => line.forEach((_, i) => { for (let y = Math.round(l * px * 1.16 + px * 0.15); y < Math.min(H, l * px * 1.16 + px * 0.95); y++) for (let x = Math.round(i * px + px * 0.15); x < Math.min(W, (i + 1) * px - px * 0.15); x++) rgba[(y * W + x) * 4 + 3] = 255; }));
  return { w: W, h: H, rgba, textW: Math.max(0, ...lines.map((l) => l.length)) * o.size, lines: lines.length };
};
/** The text pdf.js reads on a page, each item with its box. */
const items = async (b: Uint8Array, page = 0) => (await pdfjsPages(b))[page].items;
/** Whether every item of `text` pdf.js reads lies inside a rectangle (a point of slack). */
const within = (its: { str: string; x: number; y: number; w: number; h: number }[], r: [number, number, number, number]) => its.filter((i) => i.str.trim() && i.x >= r[0] - 4 && i.x <= r[0] + r[2] && i.y >= r[1] - 4 && i.y <= r[1] + r[3]).every((i) => i.x >= r[0] - 1 && i.x + i.w <= r[0] + r[2] + 1);

// ── 1 and A ──────────────────────────────────────────────
test("R18-1 letters no font has, in a 100×20 field of auto size, are drawn whole on one line, smaller, never cut off after the first line", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm().createTextField("Who");
  f.addToPage(p, { x: 50, y: 100, width: 100, height: 20 }); da(f, "/Helv 0 Tf 0 g");
  const src = await doc.save({ updateFieldAppearances: false }), was = getCodec(), NAME = "山田太郎山田太郎山田太郎";
  try {
    setCodec({ drawText: blocks as never });
    const flat = await save(src, { Who: NAME }, true), img = await render(flat, 0);
    let runs = 0, inside = false;
    for (let x = 53; x < 148; x += 0.25) { const ink = at(img, x, 110)[0] < 128; if (ink && !inside) runs++; inside = ink; } // (inside the field's border)
    assert.equal(runs, 12, `all twelve letters drawn (${runs})`);
  } finally { setCodec(was); }
});

// ── 2 and B ──────────────────────────────────────────────
test("R18-2 three radio buttons with no appearances, the first hidden: Choice2 is the second button everywhere (scanned, drawn, listed for an agent, filled)", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), r = doc.getForm().createRadioGroup("pick");
  for (const [i, o] of ["a", "b", "c"].entries()) r.addOptionToPage(o, p, { x: 30 + i * 60, y: 100, width: 14, height: 14 });
  r.acroField.dict.delete(N("Opt"));
  const ws = r.acroField.getWidgets();
  for (const w of ws) w.dict.delete(N("AP"));
  ws[0].dict.set(N("F"), PDFNumber.of(2)); // (hidden)
  const src = await doc.save();
  const d = await describeForm(src);
  assert.deepEqual(d.fields.find((f) => f.name === "pick")!.choices!.map((c) => c.value), ["Choice2", "Choice3"]);
  for (const out of [await save(src, { pick: "Choice2" }), (await fillFile(src, { pick: "Choice2" })).bytes!]) {
    const w = (await reopen(out)).getForm().getRadioGroup("pick").acroField.getWidgets();
    assert.deepEqual(w.map((x) => x.dict.lookup(N("AS"))?.toString()), ["/Off", "/Choice2", "/Off"], "the second button is on");
  }
});

// ── 3 and A ──────────────────────────────────────────────
test("R18-3 a 30-point list box of ten choices filled with the last: flattened, the list is scrolled to it and it shows", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), l = doc.getForm().createOptionList("pick");
  l.addOptions(["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliet"]); l.addToPage(p, { x: 50, y: 100, width: 100, height: 30 });
  da(l, "/Helv 12 Tf 0 g");
  const flat = await save(await doc.save({ updateFieldAppearances: false }), { pick: ["Juliet"] }, true);
  const its = await items(flat), juliet = its.find((i) => i.str.includes("Juliet"));
  assert.ok(juliet && juliet.y >= 100 && juliet.y <= 130, `Juliet drawn inside the box (${JSON.stringify(its.map((i) => [i.str, Math.round(i.y)]))})`);
  assert.ok(!its.some((i) => i.str.includes("Alpha")), "scrolled: the top of the list isn't what shows");
});

// ── 4 and C ──────────────────────────────────────────────
test("R18-4 AFPercent keeps the sign: -0.25 with AFPercent_Format(2, 0) is -25.00%, on screen and drawn", async () => {
  assert.deepEqual(formatValue("-0.25", { kind: "percent", dec: 2, sep: 0 }), { text: "-25.00%", red: false });
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm().createTextField("rate");
  f.addToPage(p, { x: 50, y: 100, width: 120, height: 20 }); f.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, "AFPercent_Format(2, 0);"), K: js(doc, "AFPercent_Keystroke(2, 0);") }));
  assert.ok((await pdfjsPages(await save(await doc.save(), { rate: "-0.25" }, true)))[0].text.includes("-25.00%"));
});

// ── 5, 6 and E ───────────────────────────────────────────
/** a + b = total, the total written as a stale 99. */
async function staleSum(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), form = doc.getForm();
  const a = form.createTextField("a"), b = form.createTextField("b"), t = form.createTextField("total");
  a.setText("2"); b.setText("3"); t.setText("99");
  a.addToPage(p, { x: 20, y: 150, width: 60, height: 18 }); b.addToPage(p, { x: 20, y: 120, width: 60, height: 18 }); t.addToPage(p, { x: 20, y: 90, width: 60, height: 18 });
  t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM", new Array ("a", "b"));') }));
  return doc.save();
}
test("R18-5 a stale total (99 for 2 + 3), saved and flattened with nothing typed: worked out again, 5, not 99", async () => {
  const src = await staleSum();
  const flat = await save(src, {}, true), text = (await pdfjsPages(flat))[0].text;
  assert.ok(text.includes("5") && !text.includes("99"), text);
  assert.equal((await reopen(await save(src, {}))).getForm().getTextField("total").getText(), "5", "a plain save too");
});
test("R18-6 an agent's fill that sets nothing new but works a stale total out again still writes its file", async () => {
  const r = await fillFile(await staleSum(), { a: "2" });
  assert.deepEqual(r.set, []); assert.deepEqual(r.calculated, ["total"]);
  assert.ok(r.bytes, "a file");
  assert.equal((await reopen(r.bytes!)).getForm().getTextField("total").getText(), "5");
});

// ── 7 and D ──────────────────────────────────────────────
test("R18-7 a total whose script does more than the helper (SUM, then × 1.1) is a script the OS doesn't run: typeable, kept as typed, and said so", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), form = doc.getForm();
  for (const [i, n] of ["a", "b", "total"].entries()) form.createTextField(n).addToPage(p, { x: 20, y: 150 - i * 30, width: 60, height: 18 });
  form.getTextField("total").acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM",["a","b"]); event.value *= 1.1;') }));
  const src = await doc.save(), t = (await inspect(src)).fields.find((f) => f.name === "total")!;
  assert.ok(!t.calc && !t.readOnly && t.scripted?.includes("calculate"));
  assert.equal((await reopen(await save(src, { a: "3", b: "4", total: "7.7" }))).getForm().getTextField("total").getText(), "7.7");
  const r = await fillFile(src, { a: "3", b: "4" });
  assert.ok(r.warnings.some((w) => /scripts the OS doesn't run/.test(w)), r.warnings.join(" | "));
  assert.equal((await reopen(r.bytes!)).getForm().getTextField("total").getText() ?? "", "", "never 7 in place of 7.7");
});

// ── 8, 9, 10 and C ───────────────────────────────────────
test("R18-8 AFDate_Format(3) takes 03/26 and AFDate_Format(12) a date with its time; each is shown as typed", () => {
  const f3 = readActions({ F: "AFDate_Format(3);" }).format!, f12 = readActions({ F: "AFDate_Format(12);" }).format!;
  assert.deepEqual([f3, f12], [{ kind: "date", fmt: "mm/yy" }, { kind: "date", fmt: "m/d/yy h:MM tt" }]);
  assert.equal(typedProblem("03/26", { format: f3 }), null); assert.equal(formatValue("03/26", f3).text, "03/26");
  assert.equal(typedProblem("3/14/26 1:30 pm", { format: f12 }), null); assert.equal(formatValue("3/14/26 1:30 pm", f12).text, "3/14/26 1:30 pm");
});
test("R18-9 1.2.3 isn't a number: refused, never drawn as 1.20 (round 20: shown as nan, as Acrobat shows it)", () => {
  const f: Format = { kind: "number", dec: 2, sep: 0, neg: 0, curr: "", prepend: true };
  assert.match(typedProblem("1.2.3", { format: f }) ?? "", /isn't a number/);
  assert.equal(formatValue("1.2.3", f).text, "nan");
});
test("R18-10 ABCDE12345 isn't a ZIP code: only five digits are", () => {
  const f: Format = { kind: "special", style: 0 };
  assert.match(typedProblem("ABCDE12345", { format: f }) ?? "", /5-digit ZIP/);
  assert.equal(typedProblem("12345", { format: f }), null);
});

// ── A: every kind of field with a value too big for it ───
test("A every field kind with a value that overflows: auto size makes it smaller and it's drawn whole inside its box; a size of its own that can't is refused when flattened (named, saying it doesn't fit) and kept, whole in the field, when not", async () => {
  const LONG = "A rather long value that cannot possibly fit", doc = await PDFDocument.create(), p = doc.addPage([400, 400]), form = doc.getForm();
  const rects: Record<string, [number, number, number, number]> = {};
  const text = (n: string, y: number, size: number, o: { multi?: boolean; comb?: number } = {}) => {
    const f = form.createTextField(n), r: [number, number, number, number] = [20, y, o.comb ? 40 : 120, o.multi ? 36 : 18];
    if (o.multi) f.enableMultiline(); if (o.comb) { f.setMaxLength(o.comb); f.enableCombing(); }
    f.addToPage(p, { x: r[0], y: r[1], width: r[2], height: r[3] }); da(f, `/Helv ${size} Tf 0 g`); rects[n] = r;
  };
  text("autoLine", 360, 0); text("autoMulti", 310, 0, { multi: true }); text("autoComb", 280, 0, { comb: 4 });
  const combo = form.createDropdown("autoCombo"); combo.addOptions([LONG, "short"]); combo.addToPage(p, { x: 20, y: 250, width: 80, height: 18 }); da(combo, "/Helv 0 Tf 0 g"); rects.autoCombo = [20, 250, 80, 18];
  const auto = await doc.save({ updateFieldAppearances: false }); // (pdf-lib would write its own size into each /DA)
  const flat = await save(auto, { autoLine: LONG, autoMulti: `${LONG} ${LONG} ${LONG}`, autoComb: "WWWW", autoCombo: LONG }, true), its = await items(flat);
  for (const [n, r] of Object.entries(rects)) assert.ok(within(its, r), `${n}: every character inside its box (${JSON.stringify(its.filter((i) => i.y >= r[1] - 4 && i.y <= r[1] + r[3]).map((i) => [i.str, Math.round(i.x), Math.round(i.w)]))})`);
  // a size of its own that's too big for what it holds
  const fixed = async (build: (d: PDFDocument, p: ReturnType<PDFDocument["addPage"]>) => void, value: Record<string, unknown>, name: string) => {
    const d = await PDFDocument.create(), pg = d.addPage([400, 400]); build(d, pg); const b = await d.save({ updateFieldAppearances: false });
    await assert.rejects(save(b, value, true), (e: Error) => e.message.includes(`"${name}"`) && /doesn't fit/.test(e.message), name);
    await assert.rejects(fillFile(b, value, { flatten: true }), (e: Error & { code?: number }) => e.code === 409 && e.message.includes(name), `${name} (agent)`);
    const kept = await save(b, value); // (not flattened: saved, the field holding all of it)
    const f = (await reopen(kept)).getForm().getField(name) as unknown as { getText?: () => string; getSelected?: () => string[] };
    const got = f.getText ? f.getText() : f.getSelected!(), want = Object.values(value)[0];
    assert.deepEqual(Array.isArray(want) ? got : Array.isArray(got) ? got[0] : got, want, `${name} holds all of it`);
  };
  await fixed((d, pg) => { const f = d.getForm().createTextField("line"); f.addToPage(pg, { x: 20, y: 300, width: 120, height: 18 }); da(f, "/Helv 12 Tf 0 g"); }, { line: LONG }, "line");
  await fixed((d, pg) => { const f = d.getForm().createTextField("multi"); f.enableMultiline(); f.addToPage(pg, { x: 20, y: 300, width: 120, height: 36 }); da(f, "/Helv 12 Tf 0 g"); }, { multi: `${LONG} ${LONG}` }, "multi");
  await fixed((d, pg) => { const f = d.getForm().createTextField("comb"); f.setMaxLength(4); f.enableCombing(); f.addToPage(pg, { x: 20, y: 300, width: 40, height: 18 }); da(f, "/Helv 14 Tf 0 g"); }, { comb: "WWWW" }, "comb");
  await fixed((d, pg) => { const f = d.getForm().createDropdown("combo"); f.addOptions([LONG, "x"]); f.addToPage(pg, { x: 20, y: 300, width: 80, height: 18 }); da(f, "/Helv 12 Tf 0 g"); }, { combo: LONG }, "combo");
  await fixed((d, pg) => { const f = d.getForm().createOptionList("list"); f.addOptions(["One", "Two", "Three", "Four", "Five", "Six"]); f.enableMultiselect(); f.addToPage(pg, { x: 20, y: 300, width: 80, height: 30 }); da(f, "/Helv 12 Tf 0 g"); }, { list: ["One", "Six"] }, "list");
  // a picture of letters no font has, at a size of its own too big for its box
  const was = getCodec();
  try {
    setCodec({ drawText: blocks as never });
    await fixed((d, pg) => { const f = d.getForm().createTextField("pic"); f.addToPage(pg, { x: 20, y: 300, width: 60, height: 18 }); da(f, "/Helv 12 Tf 0 g"); }, { pic: "山田太郎山田太郎" }, "pic");
  } finally { setCodec(was); }
});

// ── C: a table per format, from the AF definitions ──────
test("C each format's reader, from the AF* helpers' definitions: what it takes, what it refuses, and what it shows for what it takes", () => {
  const num = (sep: number, neg = 0, curr = "", prepend = true): Format => ({ kind: "number", dec: 2, sep, neg, curr, prepend });
  const rows: [Format, string, string | null][] = [ // (format, typed, shown; null: refused)
    // (round 20: as the AF oracle answered, a number typed with its thousands separators is no number to Acrobat (nan), and
    // (12) is 12 there, so both are refused; an AFSpecial_KeystrokeEx mask used as a format shows the value as it is)
    [num(0), "1234.5", "1,234.50"], [num(0), "1,234.5", null], [num(0), "-1,234,567.891", null], [num(0), "-1234567.891", "-1,234,567.89"], [num(0), ".5", "0.50"], [num(0), "1.2.3", null], [num(0), "12,34", null], [num(0), "1e3", null], [num(0), "abc", null], [num(0), "--5", null],
    [num(1), "1234.5", "1234.50"], [num(1), "1,234.5", null],
    [num(2), "1.234,5", null], [num(2), "1234,5", "1.234,50"], [num(2), "1234.5", "1.234,50"], [num(2), "1234567,8", "1.234.567,80"], [num(2), "1.23,4", null],
    [num(3), "1234,5", "1234,50"], [num(3), "1.234,5", null],
    [num(4), "1'234.5", null], [num(4), "1234.5", "1'234.50"], [num(4), "1,234.5", null],
    [num(0, 0, "$"), "-1234.5", "-$1,234.50"], [num(0, 1, "$"), "-1234.5", "$1,234.50"], [num(0, 2, "$"), "-1234.5", "($1,234.50)"], [num(0, 3, "$"), "-1234.5", "($1,234.50)"], [num(0, 0, "€", false), "1234.5", "1,234.50€"], [num(0, 0, "$"), "$1234.50", "$1,234.50"], [num(0, 0, "$"), "(12)", null], [num(0, 0, "$"), "-$12", "-$12.00"], [num(0, 0, "$"), "€12", null],
    [{ kind: "percent", dec: 2, sep: 0 }, "0.0825", "8.25%"], [{ kind: "percent", dec: 1, sep: 2 }, "-0,5", "-50,0%"], [{ kind: "percent", dec: 0, sep: 0, prepend: true }, "0.3", "%30"], [{ kind: "percent", dec: 2, sep: 0 }, "25%", null],
    ...([["m/d", "3/14", "3/14"], ["m/d/yy", "3/14/26", "3/14/26"], ["mm/dd/yy", "03/14/26", "03/14/26"], ["mm/yy", "3/26", "03/26"], ["d-mmm", "14-mar", "14-Mar"], ["d-mmm-yy", "14 March 26", "14-Mar-26"], ["dd-mmm-yy", "4-Mar-26", "04-Mar-26"], ["yy-mm-dd", "26-3-14", "26-03-14"], ["mmm-yy", "Mar-26", "Mar-26"], ["mmmm-yy", "march 2026", "March-26"], ["mmm d, yyyy", "Mar 14, 2026", "Mar 14, 2026"], ["mmmm d, yyyy", "March 14 2026", "March 14, 2026"], ["m/d/yy h:MM tt", "3/14/26 1:30 PM", "3/14/26 1:30 pm"], ["m/d/yy HH:MM", "3/14/26 13:30", "3/14/26 13:30"],
      ["mm/dd/yyyy", "10/12/2026", "10/12/2026"], ["mm/dd/yyyy", "1/2/2026", "01/02/2026"], ["dd/mm/yyyy", "31/12/2026", "31/12/2026"], ["yyyy-mm-dd", "2026-10-12", "2026-10-12"], ["dddd, mmmm d, yyyy", "Monday, October 12, 2026", "Monday, October 12, 2026"]] as const).map(([fmt, v, out]) => [{ kind: "date", fmt }, v, out] as [Format, string, string]),
    ...([["mm/dd/yyyy", "13/45/2026"], ["mm/dd/yyyy", "2026-10-12"], ["dd/mm/yyyy", "31/02/2026"], ["mm/yy", "13/26"], ["m/d/yy HH:MM", "3/14/26 24:00"], ["m/d/yy h:MM tt", "3/14/26 13:30 pm"], ["mmm d, yyyy", "Smarch 14, 2026"], ["mm/dd/yyyy", "10/12/2026/1"]] as const).map(([fmt, v]) => [{ kind: "date", fmt }, v, null] as [Format, string, null]),
    ...([["HH:MM", "13:30", "13:30"], ["HH:MM", "1:30 pm", "13:30"], ["h:MM tt", "13:30", "1:30 pm"], ["HH:MM:ss", "13:30:05", "13:30:05"], ["h:MM:ss tt", "1:30:05 am", "1:30:05 am"]] as const).map(([fmt, v, out]) => [{ kind: "time", fmt }, v, out] as [Format, string, string]),
    ...([["HH:MM", "25:00"], ["HH:MM", "13:60"], ["h:MM tt", "13:30 pm"], ["HH:MM", "noon"]] as const).map(([fmt, v]) => [{ kind: "time", fmt }, v, null] as [Format, string, null]),
    [{ kind: "special", style: 0 }, "92101", "92101"], [{ kind: "special", style: 0 }, "9210", null], [{ kind: "special", style: 0 }, "92101-1234", null], [{ kind: "special", style: 0 }, "ABCDE12345", null],
    [{ kind: "special", style: 1 }, "921011234", "92101-1234"], [{ kind: "special", style: 1 }, "92101-1234", "92101-1234"], [{ kind: "special", style: 1 }, "92101 1234", "92101-1234"], [{ kind: "special", style: 1 }, "92101/1234", null],
    [{ kind: "special", style: 2 }, "6195550100", "(619) 555-0100"], [{ kind: "special", style: 2 }, "(619) 555-0100", "(619) 555-0100"], [{ kind: "special", style: 2 }, "619-555-0100", "(619) 555-0100"], [{ kind: "special", style: 2 }, "555-0100", "555-0100"], [{ kind: "special", style: 2 }, "(619 555-0100", null], [{ kind: "special", style: 2 }, "619555010", null], [{ kind: "special", style: 2 }, "61955501OO", null],
    [{ kind: "special", style: 3 }, "123456789", "123-45-6789"], [{ kind: "special", style: 3 }, "123-45-6789", "123-45-6789"], [{ kind: "special", style: 3 }, "123 45 6789", "123-45-6789"], [{ kind: "special", style: 3 }, "123.45.6789", null], [{ kind: "special", style: 3 }, "12-345-6789", null],
    [{ kind: "special", style: "AA-999" }, "AB-123", "AB-123"], [{ kind: "special", style: "AA-999" }, "AB123", "AB123"], [{ kind: "special", style: "AA-999" }, "A1-123", null],
  ];
  const wrong = rows.filter(([f, v, out]) => (out === null ? typedProblem(v, { format: f }) === null : typedProblem(v, { format: f }) !== null || formatValue(v, f).text !== out));
  assert.deepEqual(wrong.map(([f, v, out]) => `${JSON.stringify(f)} ${v} → ${out} (got ${typedProblem(v, { format: f }) ?? formatValue(v, f).text})`), []);
});

// ── D: only exactly a helper call is one ─────────────────
test("D a script is a standard helper only when it is exactly the call (white space and a closing semicolon aside); anything more makes it one the OS doesn't run", () => {
  const ok = ['AFSimple_Calculate("SUM", new Array ("a", "b"));', '  AFSimple_Calculate("SUM", ["a","b"])  ', 'AFSimple_Calculate("AVG", "a, b");\n'];
  for (const c of ok) assert.ok(readActions({ C: c }).calc, c);
  const not = ['AFSimple_Calculate("SUM",["a","b"]); event.value *= 1.1;', '// a total\nAFSimple_Calculate("SUM", ["a"]);', 'if (true) AFSimple_Calculate("SUM", ["a"]);', 'AFSimple_Calculate("SUM", ["a"]); AFSimple_Calculate("SUM", ["b"]);', '/** BVCALC a + b EVCALC **/ event.value = 0', '/** BVCALC a + b EVCALC **/', 'AFSimple_Calculate("MEDIAN", ["a"]);'];
  for (const c of not) assert.deepEqual(readActions({ C: c }), { scripted: ["calculate"] }, c);
  assert.ok(readActions({ C: '/** BVCALC a + b * 2 EVCALC **/ event.value = AFMakeNumber(getField("a").value) + AFMakeNumber(getField("b").value) * 2;' }).calc);
  assert.deepEqual(readActions({ F: 'AFNumber_Format(2, 0, 0, 0, "", true); event.value = "x";' }).scripted, ["format"]);
  assert.ok(readActions({ F: ' AFDate_FormatEx("mm/dd/yyyy") ' }).format);
  assert.deepEqual(readActions({ V: "AFRange_Validate(true, 0, true, 10); app.alert('x');" }).scripted, ["validate"]);
});
