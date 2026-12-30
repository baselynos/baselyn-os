// Rounds 20 and 21: the helper panel's fill preview and the editor's display come from the save itself. ops.ts
// formResult runs the save's own form and page steps on a copy (every field, hidden ones too; the pending values put
// in as a save puts them; the page edits made) and reads every field back: its value, its text and its colour.
// previewFill is two of those, before and after the fill. Its base is everything a fill reads, page edits included;
// a value on screen a save refuses blocks it, named; a button is its widget; a field shows its value as its appearance
// does (25.00%, red for a negative in a red style). Then the property: random forms (totals over hidden fields,
// formats with red negatives, ranges, times and dates a save writes its way, radio buttons sharing states, choices,
// fields on pages being deleted), random edits on screen (some a save refuses, some it writes its way) and random fills:
// what a save keeps, read back field by field, is the preview, or the preview was blocked and the save keeps nothing.
// And the totals: chains through very large and very small numbers saved, opened and worked out again stay exactly
// the numbers they are (round 21: a total's number is handed on as a number and stored in full, never as 1e-7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, PDFString, decodePDFRawStream, type PDFPage } from "@cantoo/pdf-lib";
import { applyEdits, formResult, inspect, previewFill } from "../src/office/pdf/ops.ts";
import { fillBase, fillInto, lookAs, type FillPreview, type Look } from "../src/office/pdf/formview.ts";
import { readActions, toNumber } from "../src/office/pdf/formcalc.ts";
import { appearanceLook, nodeLook, rectOf, scanForm } from "../src/office/pdf/form.ts";
import type { FieldValue, PageRef } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
const js = (doc: PDFDocument, code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
const refs = (n: number, drop: number[] = []): PageRef[] => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, src: "base", index: i, rot: 0, box: [0, 0, 0, 0], rotate: 0 }) as PageRef).filter((r) => !drop.includes(r.index));
const edits = (form: Record<string, FieldValue>, pages: PageRef[] | null = null) => ({ pages, objects: [], form }) as never;
const save = (b: Uint8Array, form: Record<string, FieldValue>, pages: PageRef[] | null = null) => applyEdits(b, edits(form, pages));
/** Every field of a saved file as it shows (hidden ones too), read back through the save's own reading. */
const kept = async (b: Uint8Array) => { const doc = await PDFDocument.load(b); return Object.fromEntries([...scanForm(doc).nodes.values()].map((n) => [n.name, nodeLook(doc, n)])); };
/** (round 22) What each text field's saved appearance draws: its words and whether they're red, widget by widget. */
async function drawnAs(b: Uint8Array) {
  const doc = await PDFDocument.load(b), dr = doc.getForm().acroForm.dict.lookupMaybe(N("DR"), PDFDict), out: Record<string, Look[]> = {};
  for (const n of scanForm(doc).nodes.values()) if (n.field.type === "text") out[n.name] = n.widgets.filter((w) => { const r = rectOf(w.dict); return !!r && r[2] > 0 && r[3] > 0; }).map((w) => { const ap = w.dict.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N")), r = ap instanceof PDFStream ? appearanceLook(doc, ap, dr) : null; return { text: (r?.text ?? "(none)").replace(/\s+/g, ""), red: !!r && r.fills.length > 0 && r.fills.every((c) => c === "#ff0000") }; });
  return out;
}
/** Simplified field notation as Acrobat writes it: the expression, then the script working it out. */
/** A field with no box to show (its widget's rectangle has no size), as a form hides a field it only calculates with. */
const hide = (doc: PDFDocument, t: { acroField: { getWidgets(): { dict: PDFDict }[] } }) => { for (const w of t.acroField.getWidgets()) { const r = w.dict.lookup(N("Rect")) as any, x = r.lookup(0).asNumber(), y = r.lookup(1).asNumber(); w.dict.set(N("Rect"), doc.context.obj([x, y, x, y])); } };
const sfn = (expr: string) => `/** BVCALC ${expr} EVCALC **/ event.value = ${expr.replace(/[A-Za-z_][\w.]*/g, (n) => `AFMakeNumber(getField("${n}").value)`)};`;

/** A radio group whose buttons have the states given (two may share one), with /Opt labels or none, button `on` on. */
function radio(doc: PDFDocument, p: PDFPage, name: string, states: string[], o: { labels?: string[]; on?: number; unison?: boolean; y?: number } = {}) {
  const r = doc.getForm().createRadioGroup(name);
  states.forEach((_, i) => r.addOptionToPage(`o${i}`, p, { x: 30 + i * 40, y: o.y ?? 40, width: 14, height: 14 }));
  r.acroField.dict.delete(N("Opt"));
  r.acroField.getWidgets().forEach((w, i) => {
    const ap = w.dict.lookup(N("AP"), PDFDict);
    for (const k of ["N", "D"]) { const d = ap.lookupMaybe(N(k), PDFDict); if (!d) continue; for (const key of d.keys()) if (key.decodeText() !== "Off") { const v = d.get(key)!; d.delete(key); d.set(N(states[i]), v); } }
    w.dict.set(N("AS"), N(o.on === i ? states[i] : "Off"));
  });
  if (o.labels) r.acroField.dict.set(N("Opt"), doc.context.obj(o.labels.map((l) => PDFString.of(l))));
  r.acroField.dict.set(N("V"), N(o.on === undefined ? "Off" : states[o.on]));
  if (o.unison) r.acroField.dict.set(N("Ff"), doc.context.obj(((r.acroField.dict.lookup(N("Ff")) as any)?.asNumber?.() ?? 0) | (1 << 25)));
}

// ── the base ─────────────────────────────────────────────
test("R20-2 and R21-5 the base: this opening, the revision, every pending value (valid or not) and the page edits; the same inputs, the same base", () => {
  const base = fillBase("s1", "r1", 100, {}, refs(2));
  assert.equal(fillBase("s1", "r1", 100, {}, refs(2)), base);
  for (const other of [fillBase("s2", "r1", 100, {}, refs(2)), fillBase("s1", "r2", 100, {}, refs(2)), fillBase("s1", "r1", 100, { name: "Bob" }, refs(2)), fillBase("s1", "r1", 100, { rg: "#1" }, refs(2)), fillBase("s1", "r1", 100, { nope: "x" }, refs(2)), fillBase("s1", "r1", 100, {}, refs(2, [1])), fillBase("s1", "r1", 100, {}, [...refs(2)].reverse())])
    assert.notEqual(other, base);
});

// ── 3: a value on screen a save refuses ─────────────────
async function ranged(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm();
  for (const [i, n] of ["a", "b", "total"].entries()) f.createTextField(n).addToPage(p, { x: 20, y: 150 - i * 30, width: 60, height: 18 });
  f.getTextField("a").setText("5");
  f.getTextField("a").acroField.dict.set(N("AA"), doc.context.obj({ V: js(doc, "AFRange_Validate(true, 0, true, 10);") }));
  f.getTextField("total").acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM", new Array ("a", "b"));') }));
  return doc.save();
}
test("R20-3 saved a = 5, on screen a = 15 (at most 10), total = a + b: a fill of b = 2 is blocked, naming a, and a save of it keeps nothing; one that puts a right too goes in as shown", async () => {
  const src = await ranged();
  const pv = await previewFill(src, edits({ a: "15" }), { b: "2" });
  assert.deepEqual(pv.blocked.map((x) => x.name), ["a"]); assert.match(pv.blocked[0].why, /"15" must be from 0 to 10/);
  await assert.rejects(save(src, fillInto({ a: "15" }, pv.rows)), /couldn't take what was entered/, "a save keeps none of it");
  const ok = await previewFill(src, edits({ a: "15" }), { a: "3", b: "4" });
  assert.deepEqual(ok.blocked, []);
  assert.deepEqual(ok.calculated.map((c) => [c.name, c.before, c.after]), [["total", "5", "7"]], "before: as a save would leave the screen (15 refused, so 5); after: 3 + 4");
  assert.equal((await inspect(await save(src, fillInto({ a: "15" }, ok.rows)))).fields.find((x) => x.name === "total")!.value, "7");
  const both = await previewFill(src, edits({ a: "15" }), { a: "11" });
  assert.match(both.rows[0].refused ?? "", /must be from 0 to 10/); assert.equal(both.rows[0].value, undefined);
  assert.deepEqual(both.blocked.map((x) => x.name), ["a"]);
});

// ── 4: a button is its widget ────────────────────────────
test("R20-4 two buttons both /Yes (no /Opt, not in unison), the first on: a fill of #1 is a change, shown by which button, and goes in as button 2", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]);
  radio(doc, p, "rg", ["Yes", "Yes"], { on: 0 });
  const src = await doc.save();
  const row = (await previewFill(src, edits({}), { rg: "#1" })).rows[0];
  assert.equal(row.same, undefined, "not the same: another button");
  assert.deepEqual([row.before, row.after, row.value], ["Yes (button 1)", "Yes (button 2)", "#1"]);
  const k = (await inspect(await save(src, fillInto({}, [row])))).fields[0];
  assert.equal(k.picked, 1); assert.equal(lookAs(k).text, "Yes (button 2)");
  assert.equal((await previewFill(src, edits({}), { rg: "#0" })).rows[0].same, true, "the button that's on: the same");
  assert.equal((await previewFill(src, edits({ rg: "#1" }), { rg: "Yes" })).rows[0].same, true, "a state two share picks the one on now: the same");
});

// ── 5 and 6: as the field shows it, red too ──────────────
test("R20-5 and R21-6 a field shows as its appearance is drawn: 0.25 in a percent field is 25.00%; -12 in a red negative style is 12.00 in red, on screen, in the preview and in the saved appearance", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm();
  const rate = f.createTextField("rate"); rate.addToPage(p, { x: 20, y: 150, width: 80, height: 18 }); rate.setText("0.1");
  rate.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, "AFPercent_Format(2, 0);"), K: js(doc, "AFPercent_Keystroke(2, 0);") }));
  const amt = f.createTextField("amt"); amt.addToPage(p, { x: 20, y: 110, width: 80, height: 18 });
  amt.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'AFNumber_Format(2, 0, 1, 0, "", true);'), K: js(doc, 'AFNumber_Keystroke(2, 0, 1, 0, "", true);') }));
  const src = await doc.save();
  const pv = await previewFill(src, edits({}), { rate: "0.25", amt: "-12" }), row = (n: string) => pv.rows.find((r) => r.name === n)!;
  assert.deepEqual([row("rate").before, row("rate").after, row("rate").value], ["10.00%", "25.00%", "0.25"]);
  assert.deepEqual([row("amt").after, row("amt").afterRed], ["12.00", true]);
  const screen = await formResult(src, edits({ amt: "-12" }));
  assert.deepEqual(screen.fields.amt.look, { text: "12.00", red: true }, "the editor's display");
  const out = await save(src, fillInto({}, pv.rows)), w = (await PDFDocument.load(out)).getForm().getTextField("amt").acroField.getWidgets()[0];
  const ap = new TextDecoder("latin1").decode(decodePDFRawStream(w.dict.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFRawStream).decode());
  assert.match(ap, /1 0 0 rg[\s\S]*(\(12\.00\)|<31322e3030>) Tj/, "drawn red");
  assert.deepEqual((await kept(out)).amt, { text: "12.00", red: true });
});

// ── 1 and 2: the save's own totals ───────────────────────
test("R21-1 and R21-2 totals as a save works them out: over a hidden field (Fee 100 + Amount), and over a pending time a save writes its way (1:30 pm is 13:30)", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 300]), f = doc.getForm();
  const fee = f.createTextField("Fee"); fee.addToPage(p, { x: 20, y: 250, width: 40, height: 18 }); fee.setText("100"); hide(doc, fee); // (a hidden field: no box to show)
  for (const [i, n] of ["Amount", "Time", "Total", "Clock"].entries()) f.createTextField(n).addToPage(p, { x: 20, y: 200 - i * 30, width: 80, height: 18 });
  f.getTextField("Amount").setText("1");
  f.getTextField("Time").acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'AFTime_FormatEx("HH:MM");'), K: js(doc, 'AFTime_KeystrokeEx("HH:MM");') }));
  f.getTextField("Total").acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM", new Array ("Fee", "Amount"));') }));
  f.getTextField("Clock").acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM", new Array ("Time", "Amount"));') }));
  const src = await doc.save();
  assert.ok(!(await inspect(src)).fields.some((x) => x.name === "Fee"), "Fee isn't among the fields on screen");
  const pv = await previewFill(src, edits({ Time: "1:30 pm" }), { Amount: "2" }), calc = Object.fromEntries(pv.calculated.map((c) => [c.name, c.after]));
  assert.deepEqual(calc, { Total: "102", Clock: "15.3" });
  const out = await save(src, fillInto({ Time: "1:30 pm" }, pv.rows)), k = await kept(out);
  assert.deepEqual([k.Total.text, k.Clock.text, k.Time.text], ["102", "15.3", "13:30"]);
  const screen = await formResult(src, edits({ Time: "1:30 pm" }));
  assert.deepEqual([screen.fields.Total.field.value, screen.fields.Clock.field.value, screen.fields.Time.look.text], ["101", "14.3", "13:30"], "the display before the fill: the save's own totals");
});

// ── 4: an ISO date reads back as itself or goes nowhere ──
test("R21-4 an agent's ISO date goes in only when what's written reads back as that date: 2026-10-12 in ddd, mm/dd/yyyy (read as 10 December) is refused; 2026-05-05 goes in", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), t = doc.getForm().createTextField("when");
  t.addToPage(p, { x: 20, y: 150, width: 160, height: 18 });
  t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'AFDate_FormatEx("ddd, mm/dd/yyyy");'), K: js(doc, 'AFDate_KeystrokeEx("ddd, mm/dd/yyyy");') }));
  const src = await doc.save();
  const bad = (await previewFill(src, edits({}), { when: "2026-10-12" })).rows[0];
  assert.match(bad.refused ?? "", /Mon, 10\/12\/2026 in this field, which Acrobat reads as Thu, 12\/10\/2026/); assert.equal(bad.value, undefined);
  const good = (await previewFill(src, edits({}), { when: "2026-05-05" })).rows[0];
  assert.deepEqual([good.value, good.after], ["Tue, 05/05/2026", "Tue, 05/05/2026"]);
});

// ── 5: a field on a page being deleted ──────────────────
test("R21-5 a fill of a field on a page being deleted is refused (a save takes the field with the page); deleting a page after the preview changes its base", async () => {
  const doc = await PDFDocument.create(), f = doc.getForm();
  for (const [i, n] of ["one", "two"].entries()) f.createTextField(n).addToPage(doc.addPage([300, 200]), { x: 20, y: 100 + i, width: 80, height: 18 });
  const src = await doc.save();
  const pv = await previewFill(src, edits({}, refs(2, [1])), { one: "a", two: "b" });
  assert.equal(pv.rows.find((r) => r.name === "one")!.value, "a");
  assert.match(pv.rows.find((r) => r.name === "two")!.refused ?? "", /page is being deleted/);
  const k = await kept(await save(src, fillInto({}, pv.rows), refs(2, [1])));
  assert.deepEqual(Object.keys(k), ["one"]); assert.equal(k.one.text, "a");
  assert.notEqual(fillBase("s", "r", 1, {}, refs(2)), fillBase("s", "r", 1, {}, refs(2, [1])));
});

// ── the property ─────────────────────────────────────────
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
type Kind = "plain" | "number" | "red" | "percent" | "range" | "date" | "time" | "hidden";
async function randomForm(r: () => number) {
  const pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)];
  const doc = await PDFDocument.create(), form = doc.getForm(), npages = 1 + Math.floor(r() * 3), pages = Array.from({ length: npages }, () => doc.addPage([600, 400]));
  const kinds: Record<string, Kind> = {}, count = 3 + Math.floor(r() * 3);
  for (let i = 0; i < count; i++) {
    const name = `n${i}`, k = pick(["plain", "number", "red", "percent", "range", "date", "time", "hidden"] as const), t = form.createTextField(name);
    t.addToPage(pick(pages), { x: 20, y: 360 - i * 30, width: 120, height: 18 });
    if (k === "hidden") hide(doc, t);
    kinds[name] = k;
    const aa: Record<string, unknown> = {};
    if (k === "number" || k === "red" || (k === "range" && r() < 0.5)) { const a = `${pick([0, 2])}, ${pick([0, 1, 2])}, ${k === "red" ? pick([1, 3]) : 0}, 0, "", true`; aa.F = js(doc, `AFNumber_Format(${a});`); aa.K = js(doc, `AFNumber_Keystroke(${a});`); }
    if (k === "percent") { aa.F = js(doc, "AFPercent_Format(2, 0);"); aa.K = js(doc, "AFPercent_Keystroke(2, 0);"); }
    if (k === "date") { aa.F = js(doc, 'AFDate_FormatEx("mm/dd/yyyy");'); aa.K = js(doc, 'AFDate_KeystrokeEx("mm/dd/yyyy");'); }
    if (k === "time") { aa.F = js(doc, 'AFTime_FormatEx("HH:MM");'); aa.K = js(doc, 'AFTime_KeystrokeEx("HH:MM");'); }
    if (k === "range") aa.V = js(doc, "AFRange_Validate(true, -10, true, 10);");
    if (Object.keys(aa).length) t.acroField.dict.set(N("AA"), doc.context.obj(aa as never));
    if (r() < 0.5) t.setText(k === "date" ? "01/02/2026" : k === "time" ? "09:15" : k === "percent" ? "0.5" : String(Math.floor(r() * 10) - (k === "red" ? 5 : 0)));
  }
  const cb = form.createCheckBox("cb"); cb.addToPage(pick(pages), { x: 300, y: 360, width: 14, height: 14 }); if (r() < 0.5) cb.check();
  const states = pick([["Yes", "Yes"], ["Yes", "No", "Yes"], ["A", "B"]] as const) as readonly string[];
  radio(doc, pick(pages), "rg", [...states], { labels: r() < 0.4 ? states.map((_, i) => `Choice ${i + 1}`) : undefined, on: r() < 0.6 ? Math.floor(r() * states.length) : undefined, unison: r() < 0.25, y: 300 });
  const dd = form.createDropdown("dd"); dd.addOptions(["a", "b"]); dd.addToPage(pick(pages), { x: 300, y: 250, width: 100, height: 18 });
  dd.acroField.dict.set(N("Opt"), doc.context.obj([[PDFString.of("a"), PDFString.of("Apple")], [PDFString.of("b"), PDFString.of("Banana")]]));
  const nums = Object.keys(kinds).filter((n) => kinds[n] !== "date");
  if (nums.length && r() < 0.85) {
    const t = form.createTextField("total"); t.addToPage(pick(pages), { x: 300, y: 200, width: 100, height: 18 });
    const fmt = r() < 0.5 ? { F: js(doc, `AFNumber_Format(2, 0, ${pick([0, 1, 3])}, 0, "", true);`) } : {};
    t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, `AFSimple_Calculate("${pick(["SUM", "AVG", "MIN"])}", new Array (${nums.map((n) => `"${n}"`).join(", ")}));`), ...fmt } as never));
  }
  return { bytes: await doc.save(), kinds, states, npages };
}
/** A value for a field, good or not (some a field refuses, some a save writes its way, 1:30 pm as 13:30). */
function valueFor(r: () => number, name: string, kind: Kind | undefined, states: readonly string[], fill: boolean): FieldValue {
  const pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)];
  if (name === "cb") return fill ? pick([true, false, "yes", "x", "off", "maybe"]) : r() < 0.5;
  if (name === "rg") return fill ? pick(["#0", "#1", `#${states.length - 1}`, states[0], states[states.length - 1], "Choice 2", "Maybe", ""]) : pick(["#0", "#1", states[0], ""]);
  if (name === "dd") return pick(["a", "b", "Banana", "", ...(fill ? ["zzz"] : [])]);
  if (name === "total") return pick(["99", ""]);
  if (kind === "date") return pick(fill ? ["2026-10-12", "2024-02-29", "2026-02-30", "10/12/2026", "soon"] : ["03/04/2026", "13/45/2026", "", "1/2/2026", "1/2/26"]);
  if (kind === "time") return pick(fill ? ["13:30", "1:30 pm", "25:00", "noon"] : ["1:30 pm", "14:05", "9:5", "14.30", ""]);
  if (kind === "percent") return pick(["0.25", "1", "abc", ""]);
  if (kind === "range") return pick(["3", "10", "15", "-1", "abc", "7.5"]);
  if (kind === "number" || kind === "red" || kind === "hidden") return pick(["3", "1,234", "abc", "", "-2", "-0.004", "1234.5"]);
  return pick(["hello", "", "42", "Ada Quill"]);
}
const lookEq = (a: Look | undefined, b: Look | undefined) => !!a && !!b && a.text === b.text && a.red === b.red;

test("R20/R21 property: random forms (hidden fields, red negatives, times and dates written their way, pages being deleted), random edits on screen and random fills: a save keeps exactly the preview, field for field as each shows (red too), or the preview was blocked and the save keeps nothing; and the editor's display is what a save of the screen keeps", { timeout: 300_000 }, async () => {
  let blocked = 0, applied = 0, changed = 0, gone = 0, hidden = 0, red = 0;
  const runs = Number(process.env.BWOS_FILL_PROPERTY ?? 60); // (BWOS_FILL_PROPERTY=<n> runs more)
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(seed), { bytes, kinds, states, npages } = await randomForm(r), names = [...scanForm(await PDFDocument.load(bytes)).nodes.keys()];
    const some = (fill: boolean) => Object.fromEntries(names.filter(() => r() < 0.45).map((n) => [n, valueFor(r, n, kinds[n], states, fill)]));
    const form = some(false), values = { ...some(true), ...(r() < 0.2 ? { nope: "x" } : {}) };
    const pages = npages > 1 && r() < 0.4 ? refs(npages, [Math.floor(r() * npages)]) : null;
    const why = `seed ${seed}: pages ${pages ? pages.map((p) => p.index).join(",") : "all"}, on screen ${JSON.stringify(form)}, fill ${JSON.stringify(values)}`;
    const pv: FillPreview = await previewFill(bytes, edits(form, pages), values), next = fillInto(form, pv.rows);
    hidden += Object.values(kinds).filter((k) => k === "hidden").length;
    if (pv.blocked.length) {
      blocked++;
      await assert.rejects(save(bytes, next, pages), /couldn't take what was entered/, `${why}: blocked, and a save keeps nothing`);
      continue;
    }
    applied++;
    const before = await formResult(bytes, edits(form, pages)), expect: Record<string, Look> = Object.fromEntries(Object.entries(before.fields).map(([n, x]) => [n, x.look]));
    for (const row of pv.rows) if (row.value !== undefined) { expect[row.name] = { text: row.after, red: !!row.afterRed }; if (!row.same) changed++; } else assert.ok(row.refused, `${why}: ${row.name} refused or put in`);
    for (const c of pv.calculated) expect[c.name] = { text: c.after, red: !!c.afterRed };
    gone += before.gone.length;
    const k = await kept(await save(bytes, next, pages));
    assert.deepEqual(Object.keys(k).sort(), Object.keys(expect).sort(), `${why}: the fields a save keeps (pages deleted take theirs)`);
    for (const [n, look] of Object.entries(k)) { assert.ok(lookEq(look, expect[n]), `${why}: ${n} as saved ${JSON.stringify(look)}, previewed ${JSON.stringify(expect[n])}`); if (look.red) red++; }
    // the editor's display before the fill: what a save of the screen keeps
    let plain: Record<string, Look> | null = null, drawn: Record<string, Look[]> = {};
    try { const out = await save(bytes, form, pages); plain = await kept(out); drawn = await drawnAs(out); } catch { /* a save of the screen alone is refused: nothing to compare */ }
    if (plain) for (const [n, look] of Object.entries(plain)) assert.ok(lookEq(look, before.fields[n]?.look), `${why}: ${n} on screen ${JSON.stringify(before.fields[n]?.look)}, a save keeps ${JSON.stringify(look)}`);
    // (round 22) and what its appearance draws, words and colour: what the reader shows is what the screen showed
    for (const [n, list] of Object.entries(drawn)) for (const d of list) assert.ok(lookEq(d, { text: before.fields[n]!.look.text.replace(/\s+/g, ""), red: before.fields[n]!.look.red }), `${why}: ${n} on screen ${JSON.stringify(before.fields[n]?.look)}, its saved appearance draws ${JSON.stringify(d)}`);
  }
  if (runs >= 60) assert.ok(blocked > 3 && applied > 20 && changed > 30 && gone > 3 && hidden > 10 && red > 3, `every kind seen (${blocked} blocked, ${applied} applied, ${changed} changed, ${gone} gone with pages, ${hidden} hidden, ${red} red)`);
  console.log(`# fill property: ${runs} forms, ${blocked} blocked, ${applied} applied, ${changed} fields changed, ${gone} gone with pages, ${hidden} hidden, ${red} red`);
});

// ── 3: totals keep their numbers ─────────────────────────
test("R21-3 totals keep their numbers: Input 1, A = Input / 10000000, B = A * 10000000 stores A as 0.0000001 and B as 1, and a total is never read back as text it was written as (1e-7 would read as 1.7)", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm();
  for (const [i, n] of ["Input", "A", "B"].entries()) f.createTextField(n).addToPage(p, { x: 20, y: 150 - i * 30, width: 120, height: 18 });
  f.getTextField("A").acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, sfn("Input / 10000000")) }));
  f.getTextField("B").acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, sfn("A * 10000000")) }));
  assert.ok(readActions({ C: sfn("A * 10000000") }).calc, "written as Acrobat writes it");
  const out = await save(await doc.save(), { Input: "1" }), k = await kept(out);
  assert.deepEqual([k.A.text, k.B.text], ["0.0000001", "1"]);
  const again = await kept(await save(out, {}));
  assert.deepEqual([again.A.text, again.B.text], ["0.0000001", "1"], "opened again and worked out again: the same");
});

test("R21-3 property: random chains of totals through very large and very small numbers: saved, opened and worked out again, each stays exactly the number the chain makes", { timeout: 300_000 }, async () => {
  const runs = Number(process.env.BWOS_CALC_PROPERTY ?? 40);
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(1000 + seed), pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)];
    const doc = await PDFDocument.create(), p = doc.addPage([600, 800]), f = doc.getForm();
    const inputs = ["x0", "x1"], vals: Record<string, string> = {};
    for (const [i, n] of inputs.entries()) { f.createTextField(n).addToPage(p, { x: 20, y: 760 - i * 24, width: 160, height: 18 }); vals[n] = pick(["1", "3", "7", "0.5", "123456789", "0.000002", "-4"]); }
    const chain: { name: string; js: string; work: (v: Record<string, number>) => number }[] = [];
    const len = 3 + Math.floor(r() * 5);
    for (let i = 0; i < len; i++) {
      const name = `c${i}`, prev = [...inputs, ...chain.map((c) => c.name)], a = pick(prev), b = pick(prev), big = pick(["10000000", "0.0000001", "1000000000000", "3", "0.001"]);
      const kind = pick(["mul", "div", "add", "sum", "avg"] as const);
      if (kind === "sum" || kind === "avg") {
        const r6 = (n: number) => (isFinite(n) ? Math.sign(n) * Math.round(Math.abs(n) * 1e6) / 1e6 + 0 : n);
        chain.push({ name, js: `AFSimple_Calculate("${kind === "sum" ? "SUM" : "AVG"}", new Array ("${a}", "${b}"));`, work: (v) => r6(kind === "sum" ? v[a] + v[b] : (v[a] + v[b]) / 2) });
      } else {
        const expr = kind === "mul" ? `${a} * ${big}` : kind === "div" ? `${a} / ${big}` : `${a} + ${b}`;
        chain.push({ name, js: sfn(expr), work: (v) => (kind === "mul" ? v[a] * Number(big) : kind === "div" ? v[a] / Number(big) : v[a] + v[b]) });
      }
      const t = f.createTextField(name); t.addToPage(p, { x: 220, y: 760 - i * 24, width: 300, height: 18 });
      t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, chain[i].js) }));
    }
    doc.getForm().acroForm.dict.set(N("CO"), doc.context.obj(chain.map((c) => doc.getForm().getTextField(c.name).acroField.ref)));
    // the numbers the chain makes, each total handed on as the number it is
    const v: Record<string, number> = Object.fromEntries(inputs.map((n) => [n, toNumber(vals[n])]));
    for (const c of chain) v[c.name] = c.work(v);
    const out = await save(await doc.save(), vals), k = await kept(out), again = await kept(await save(out, {}));
    for (const c of chain) {
      const why = `seed ${seed}: ${c.name} = ${c.js.replace(/ event\.value[\s\S]*/, "")} (inputs ${JSON.stringify(vals)})`;
      assert.equal(toNumber(k[c.name].text), v[c.name], `${why}: saved ${k[c.name].text}, the chain makes ${v[c.name]}`);
      assert.ok(!/e/i.test(k[c.name].text), `${why}: written in full (${k[c.name].text})`);
      assert.equal(again[c.name].text, k[c.name].text, `${why}: opened and worked out again, the same`);
    }
  }
});
