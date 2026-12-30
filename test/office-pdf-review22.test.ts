// Review round 22. Three classes and their siblings:
//  A. What's on screen is what the save produces, for every save variant: the display runs the save's own steps,
//     Flatten's too (formResult), page edits included; an appearance agrees with its value only when its drawn text
//     and colour are what the value is drawn as (25.00%, never the raw 0.25; red where the style says red).
//  B. Page deletion keeps a form whole: a button field's /Opt is cut down with its widgets, a button known by its place
//     keeps its state, a value naming a button is its widget ("#n") whenever its state is shared by any widget, hidden
//     or on a page being deleted; totals are worked out again from the fields that are left. Then the property: random
//     forms (radio groups across pages with /Opt exports, shared and own states, buttons with no appearance, check
//     boxes with /Opt, totals), random pages deleted: every widget left keeps its export value and its state, and the
//     totals are what Acrobat's rule gives from the fields left, and what the editor showed.
//  C. An async answer never replaces newer state (the helper panel's check: settleCheck).
// And the two P2s on their own: an ISO date is compared as a date (2050-01-02 in mm/dd/yy reads back as 1950), and a
// field may be called "constructor" or "__proto__" (every lookup by a field's name is its own entry, never inherited).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream, PDFString, type PDFPage } from "@cantoo/pdf-lib";
import { applyEdits, formResult, inspect, previewFill } from "../src/office/pdf/ops.ts";
import { combine } from "../src/office/pdf/combine.ts";
import { appearanceLook, scanForm } from "../src/office/pdf/form.ts";
import { checkValue, fillInto, lookAs, sharedState } from "../src/office/pdf/formview.ts";
import { parseFill, settleCheck } from "../src/office/pdf/helper.ts";
import { calcText, recalc, toNumber } from "../src/office/pdf/formcalc.ts";
import { formContent, glyphUnicode, pageContent, parseContent, resourcesOf, walk } from "../src/office/pdf/content.ts";
import { canEncode, own, type FieldValue, type PageRef, type Rect } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
const js = (doc: PDFDocument, code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
const refs = (n: number, drop: number[] = []): PageRef[] => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, src: "base", index: i, rot: 0, box: [0, 0, 0, 0], rotate: 0 }) as PageRef).filter((r) => !drop.includes(r.index));
const edits = (form: Record<string, FieldValue>, pages: PageRef[] | null = null, flattenForm = false) => ({ pages, objects: [], form, flattenForm }) as never;
const sum = (doc: PDFDocument, names: string[]) => js(doc, `AFSimple_Calculate("SUM", new Array (${names.map((n) => `"${n}"`).join(", ")}));`);
const flat = (s: string) => s.replace(/\s+/g, "");

/** A radio group with one widget per entry, on the pages given, each with its state and (if given) its /Opt export. */
function group(doc: PDFDocument, name: string, ws: { page: PDFPage; state: string; at: [number, number] }[], o: { exports?: string[]; on?: number; noAppearance?: boolean; check?: boolean } = {}) {
  const ctx = doc.context, form = doc.getForm(), kids: PDFDict[] = [];
  const field = ctx.obj({ FT: "Btn", Ff: o.check ? 0 : (1 << 15) | (1 << 14), T: PDFString.of(name), Kids: [] }) as PDFDict, fref = ctx.register(field);
  ws.forEach((w, i) => {
    const [x, y] = w.at, ap = (on: boolean) => ctx.register(ctx.flateStream(on ? "q 0 g BT /ZaDb 10 Tf 2 3 Td (l) Tj ET Q" : " ", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 14, 14] } as never));
    const wd = ctx.obj({ Type: "Annot", Subtype: "Widget", Rect: [x, y, x + 14, y + 14], P: w.page.ref, Parent: fref, F: 4, MK: { CA: PDFString.of("l") }, AS: N(o.on === i ? w.state : "Off"), ...(o.noAppearance ? {} : { AP: { N: { [w.state]: ap(true), Off: ap(false) } } }) } as never) as PDFDict;
    const wref = ctx.register(wd);
    (field.lookup(N("Kids")) as PDFArray).push(wref);
    w.page.node.addAnnot(wref);
    kids.push(wd);
  });
  if (o.exports) field.set(N("Opt"), ctx.obj(o.exports.map((e) => PDFString.of(e))));
  field.set(N("V"), N(o.on === undefined ? "Off" : ws[o.on].state));
  form.acroForm.addField(fref);
  return { field, kids };
}
/** Every glyph a page draws (forms inside it too), with its box and the colour it's filled with. */
function drawn(doc: PDFDocument, page: PDFPage): { u: string; box: Rect; fill: string }[] {
  const ctx = doc.context, out: { u: string; box: Rect; fill: string }[] = [];
  const run = (ops: ReturnType<typeof parseContent>, res: ReturnType<typeof resourcesOf>, ctm: [number, number, number, number, number, number], depth: number) => walk(ctx, ops, res, ctm, {
    text: (_i, glyphs, ts) => { for (const g of glyphs) if (g.u.trim() && ts.mode !== 3 && ts.mode !== 7) out.push({ u: g.u, box: g.box, fill: ts.fill }); },
    form: (_i, _n, m, x) => { if (depth > 8) return; const fc = formContent(ctx, x, res); if (fc) run(fc.ops, fc.res, m as never, depth + 1); },
  });
  const src = pageContent(ctx, page.node.get(N("Contents")));
  if (src) run(parseContent(src), resourcesOf(ctx, page.node.get(N("Resources")) ?? page.node.getInheritableAttribute(N("Resources"))), [1, 0, 0, 1, 0, 0], 0);
  return out;
}
/** What a page draws inside a rectangle: its words (in drawing order) and whether every glyph is red. */
function drawnIn(doc: PDFDocument, page: PDFPage, r: Rect) {
  const gs = drawn(doc, page).filter((g) => { const cx = g.box[0] + g.box[2] / 2, cy = g.box[1] + g.box[3] / 2; return cx >= r[0] - 1 && cx <= r[0] + r[2] + 1 && cy >= r[1] - 1 && cy <= r[1] + r[3] + 1; });
  return { text: gs.map((g) => g.u).join(""), red: gs.length > 0 && gs.every((g) => g.fill === "#ff0000"), black: gs.every((g) => g.fill !== "#ff0000") };
}
/** What each text and choice field's appearance draws in a saved file (every widget), by field name. */
async function appearances(b: Uint8Array) {
  const doc = await PDFDocument.load(b), dr = doc.getForm().acroForm.dict.lookupMaybe(N("DR"), PDFDict), out: Record<string, { text: string; red: boolean; black: boolean; hidden: boolean }[]> = {};
  for (const n of scanForm(doc).nodes.values()) {
    if (n.field.type !== "text" && n.field.type !== "dropdown") continue;
    out[n.name] = n.widgets.map((w) => { const ap = w.dict.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N")), r = ap instanceof PDFStream ? appearanceLook(doc, ap, dr) : null; return { text: r?.text ?? "(none)", red: !!r && r.fills.length > 0 && r.fills.every((c) => c === "#ff0000"), black: !r || r.fills.every((c) => c !== "#ff0000"), hidden: !!r?.hidden }; });
  }
  return out;
}

// ── C: an async answer never replaces newer state ────────
test("R22-1 a check of a fill whose values were edited while it ran is dropped: Name=Alice checking, Bob typed meanwhile, the answer leaves Bob, stale; a later check's answer isn't taken by an earlier one", () => {
  type F = { gen: number; asking?: number; checking?: boolean; proposals: Record<string, string>; preview?: string; stale?: boolean };
  const asked: F = { gen: 0, asking: 1, checking: true, proposals: { Name: "Alice" } };
  const edited: F = { ...asked, gen: 1, proposals: { Name: "Bob" }, stale: true };
  const after = settleCheck(edited, 1, 0, { preview: "Alice's preview", stale: false })!;
  assert.deepEqual([after.proposals.Name, after.stale, after.preview, after.checking, after.asking], ["Bob", true, undefined, false, undefined], "the old answer is dropped: Bob stays, stale, no preview to fill from");
  const twice: F = { ...asked, asking: 2 };
  assert.equal(settleCheck(twice, 1, 0, { preview: "old" }), twice, "the first check's answer, after a second was asked: nothing changes");
  const done = settleCheck(asked, 1, 0, { preview: "Alice's preview", stale: false })!;
  assert.deepEqual([done.preview, done.stale, done.checking], ["Alice's preview", false, false], "nothing changed meanwhile: it's put in");
  assert.equal(settleCheck(undefined, 1, 0, {}), undefined, "the turn was taken off the list: nothing");
});

// ── B: page deletion keeps a form whole ──────────────────
test("R22-2 a radio group exporting 100 and 200 from buttons on separate pages, 200 picked, page 1 deleted: the button left still exports 200, and the total is 200 (on screen and saved)", async () => {
  const doc = await PDFDocument.create(), p1 = doc.addPage([300, 200]), p2 = doc.addPage([300, 200]);
  group(doc, "rg", [{ page: p1, state: "0", at: [20, 100] }, { page: p2, state: "1", at: [20, 100] }], { exports: ["100", "200"], on: 1 });
  const t = doc.getForm().createTextField("total"); t.addToPage(p2, { x: 100, y: 100, width: 80, height: 18 });
  t.acroField.dict.set(N("AA"), doc.context.obj({ C: sum(doc, ["rg"]) }));
  const src = await doc.save(), pages = refs(2, [0]);
  assert.equal(own((await formResult(src, edits({}, pages))).fields, "total")!.field.value, "200", "on screen: the total from the button left");
  const out = await applyEdits(src, edits({}, pages)), info = await inspect(out), rg = info.fields.find((f) => f.name === "rg")!;
  assert.deepEqual(rg.widgets.map((w) => [w.on, w.export]), [["1", "200"]], "the button left keeps its own state and export value");
  assert.equal(info.fields.find((f) => f.name === "total")!.value, "200");
  const opt = (await PDFDocument.load(out)).getForm().getField("rg").acroField.dict.lookup(N("Opt"), PDFArray);
  assert.deepEqual(opt.asArray().map((x) => (x as PDFString).decodeText()), ["200"], "/Opt cut down with /Kids");
});

test("R22-2 siblings: a check box with /Opt over two pages, and a radio group with no appearances (Choice1, Choice2…): deleting the first page leaves each widget its own export and its own state", async () => {
  const doc = await PDFDocument.create(), p1 = doc.addPage([300, 200]), p2 = doc.addPage([300, 200]);
  group(doc, "cb", [{ page: p1, state: "Yes", at: [20, 100] }, { page: p2, state: "Yes", at: [20, 60] }], { exports: ["5", "7"], on: 1, check: true });
  group(doc, "bare", [{ page: p1, state: "Choice1", at: [60, 100] }, { page: p2, state: "Choice2", at: [60, 60] }, { page: p2, state: "Choice3", at: [100, 60] }], { noAppearance: true, on: 2 });
  const t = doc.getForm().createTextField("total"); t.addToPage(p2, { x: 150, y: 100, width: 80, height: 18 });
  t.acroField.dict.set(N("AA"), doc.context.obj({ C: sum(doc, ["cb"]) }));
  const src = await doc.save(), out = await applyEdits(src, edits({}, refs(2, [0]))), info = await inspect(out);
  assert.deepEqual(info.fields.find((f) => f.name === "cb")!.widgets.map((w) => w.export), ["7"], "the check box left exports its own 7");
  const bare = info.fields.find((f) => f.name === "bare")!;
  assert.deepEqual(bare.widgets.map((w) => w.on), ["Choice2", "Choice3"], "the buttons left keep the states they had");
  assert.equal(bare.value, "Choice3"); assert.equal(bare.picked, bare.widgets[1].index, "and the one that was on is on");
});

test("R22-3 two buttons share /Yes, A's page is being deleted, the helper fills B: the row holds B's widget (#1), so the save turns B on (it put Yes, and the save, reading the group before the page goes, turned A on)", async () => {
  const doc = await PDFDocument.create(), p1 = doc.addPage([300, 200]), p2 = doc.addPage([300, 200]);
  group(doc, "rg", [{ page: p1, state: "Yes", at: [20, 100] }, { page: p2, state: "Yes", at: [20, 100] }]);
  const src = await doc.save(), pages = refs(2, [0]);
  const now = await formResult(src, edits({}, pages)), rg = own(now.fields, "rg")!.field;
  assert.deepEqual(rg.shared, ["Yes"], "the state is shared, counting the button on the page being deleted");
  assert.ok(sharedState(rg, "Yes"));
  const pv = await previewFill(src, edits({}, pages), { rg: "Yes" });
  assert.equal(pv.rows[0].value, "#1", "the button, by its widget");
  const out = await applyEdits(src, edits(fillInto({}, pv.rows), pages)), f = (await inspect(out)).fields.find((x) => x.name === "rg")!;
  assert.equal(f.value, "Yes"); assert.equal(f.widgets.length, 1); assert.equal(f.picked, f.widgets[0].index, "B is on");
});

// ── A: the screen is the save, every variant ─────────────
test("R22-4 page 1 has A = 10, page 2 Total = SUM(A), page 1 deleted: on screen and saved, plain and flattened, Total is 0 (worked out from the fields left)", async () => {
  const doc = await PDFDocument.create(), p1 = doc.addPage([300, 200]), p2 = doc.addPage([300, 200]), f = doc.getForm();
  f.createTextField("A").addToPage(p1, { x: 20, y: 100, width: 80, height: 18 });
  const t = f.createTextField("Total"); t.addToPage(p2, { x: 20, y: 100, width: 80, height: 18 }); t.enableReadOnly();
  t.acroField.dict.set(N("AA"), doc.context.obj({ C: sum(doc, ["A"]) }));
  const src = await doc.save(), pages = refs(2, [0]);
  for (const flatten of [false, true]) {
    const shown = own((await formResult(src, edits({ A: "10" }, pages, flatten))).fields, "Total")!;
    assert.equal(shown.look.text, "0", `on screen${flatten ? ", Flatten on" : ""}`);
    const out = await PDFDocument.load(await applyEdits(src, edits({ A: "10" }, pages, flatten)));
    if (flatten) assert.equal(drawnIn(out, out.getPage(0), [20, 100, 80, 18]).text, "0", "the flattened page draws 0");
    else assert.equal(out.getForm().getTextField("Total").getText(), "0");
  }
  assert.equal(own((await formResult(src, edits({ A: "10" }))).fields, "Total")!.look.text, "10", "no page deleted: 10");
});

test("R22-5 an appearance agrees with its value only when it draws what the value is drawn as: /V 0.25 in a percent field drawn 0.25 is drawn again as 25.00%; -12 in a red style drawn as a black 12.00 is drawn again in red", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm();
  const pc = f.createTextField("pc"); pc.addToPage(p, { x: 20, y: 150, width: 100, height: 18 }); pc.setText("0.25");
  pc.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, "AFPercent_Format(2, 0);"), K: js(doc, "AFPercent_Keystroke(2, 0);") }));
  const neg = f.createTextField("neg"); neg.addToPage(p, { x: 20, y: 100, width: 100, height: 18 }); neg.setText("-12");
  neg.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'AFNumber_Format(2, 0, 1, 0, "", true);'), K: js(doc, 'AFNumber_Keystroke(2, 0, 1, 0, "", true);') }));
  // each appearance drawn as another tool might: the raw 0.25, and exactly "12.00" in black (the right words, the wrong colour)
  const helv = doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" });
  const draw = (t: typeof pc, words: string) => { t.acroField.dict.set(N("DA"), PDFString.of("/Helv 12 Tf 0 g")); t.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.flateStream(`/Tx BMC q BT /Helv 12 Tf 0 g 2 4 Td (${words}) Tj ET Q EMC`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 18], Resources: { Font: { Helv: helv } } } as never)) })); };
  draw(pc, "0.25"); draw(neg, "12.00");
  const src = await doc.save({ updateFieldAppearances: false }), before = await appearances(src);
  assert.deepEqual([before.pc[0].text, before.neg[0].text, before.neg[0].black], ["0.25", "12.00", true], "as the file has them");
  const shown = await formResult(src, edits({}));
  assert.deepEqual([own(shown.fields, "pc")!.look, own(shown.fields, "neg")!.look], [{ text: "25.00%", red: false }, { text: "12.00", red: true }], "on screen");
  const after = await appearances(await applyEdits(src, edits({})));
  assert.deepEqual([after.pc[0].text, after.pc[0].black], ["25.00%", true], "saved: 25.00%, as on screen");
  assert.deepEqual([after.neg[0].text, after.neg[0].red], ["12.00", true], "saved: 12.00 in red, as on screen");
  // what already agrees is left as it is (round 17's rule, under this definition): saved again, nothing is drawn anew
  const again = await PDFDocument.load(await applyEdits(await applyEdits(src, edits({})), edits({})));
  assert.deepEqual((await appearances(await again.save())).pc[0].text, "25.00%");
});

// ── the two P2s on their own ─────────────────────────────
test("R22-8 an ISO date is compared with what it reads back as, as a date: 2050-01-02 in mm/dd/yy is written 01/02/50, which Acrobat reads as 1950: refused; 2049-01-02 (01/02/49, 2049) goes in", () => {
  const f = { name: "d", type: "text", value: "", readOnly: false, required: false, widgets: [], format: { kind: "date", fmt: "mm/dd/yy" }, keystroke: { kind: "date", fmt: "mm/dd/yy" } } as never;
  const bad = checkValue(f, "2050-01-02", false, true);
  assert.ok("why" in bad && /01\/02\/50 in this field, which Acrobat reads as 01\/02\/50 \(1950-01-02\)/.test(bad.why), JSON.stringify(bad));
  assert.deepEqual(checkValue(f, "2049-01-02", false, true), { ok: "01/02/49" });
  const t = { ...(f as object), format: { kind: "time", fmt: "HH:MM" }, keystroke: { kind: "time", fmt: "HH:MM" } } as never;
  assert.deepEqual(checkValue(t, "2026-03-08T02:30", false, true), { ok: "02:30" }, "a time-only pattern compares the time it writes");
});

test("R22-9 fields called constructor, __proto__, toString, valueOf and hasOwnProperty: totals over them, the display, a fill, the helper's answer and the editor's lookups all treat them as names", async () => {
  const names = ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"];
  const doc = await PDFDocument.create(), p = doc.addPage([400, 300]), f = doc.getForm();
  names.forEach((n, i) => f.createTextField(n).addToPage(p, { x: 20, y: 260 - i * 30, width: 100, height: 18 }));
  const t = f.createTextField("total"); t.addToPage(p, { x: 200, y: 260, width: 100, height: 18 });
  t.acroField.dict.set(N("AA"), doc.context.obj({ C: sum(doc, names) }));
  const src = await doc.save(), values: Record<string, FieldValue> = Object.fromEntries(names.map((n, i) => [n, String(i + 1)]));
  assert.ok(Object.prototype.hasOwnProperty.call(values, "__proto__"), "(an entry of its own)");
  const shown = await formResult(src, edits(values));
  for (const n of names) assert.ok(Object.prototype.hasOwnProperty.call(shown.fields, n), `${n} read back as a field`);
  assert.equal(own(shown.fields, "total")!.field.value, "15", "the total over them on screen");
  assert.equal(own(shown.fields, "constructor")!.field.value, "1");
  assert.deepEqual(shown.refused, []);
  assert.equal((await inspect(await applyEdits(src, edits(values)))).fields.find((x) => x.name === "total")!.value, "15", "and saved");
  assert.equal(recalc([{ name: "t", calc: { kind: "simple", op: "SUM", fields: ["constructor", "toString"] } }], {}, ["constructor", "toString", "t"]).t, "0", "nothing typed: 0, not NaN");
  const pv = await previewFill(src, edits({}), Object.fromEntries([["__proto__", "4"], ["valueOf", "6"]]));
  assert.deepEqual(pv.calculated.map((c) => [c.name, c.after]), [["total", "10"]]);
  const ans = parseFill('{"__proto__": "5", "constructor": "2"}', names);
  assert.ok(!("problem" in ans));
  if (!("problem" in ans)) { assert.deepEqual(Object.keys(ans.values).sort(), ["__proto__", "constructor"]); assert.equal(Object.getPrototypeOf(ans.values), Object.prototype, "never the prototype"); }
  assert.equal(own({}, "constructor"), undefined, "a lookup never finds an inherited property");
  assert.equal(calcText({ type: "text", value: "3", widgets: [] }), "3");
  void toNumber;
});

// ── B: the property ──────────────────────────────────────
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
test("R22 property: random forms (radio groups across pages with /Opt exports, own and shared states, buttons with no appearance, check boxes with /Opt, totals), random pages deleted, saved and opened again: every widget left keeps its export value and its state, the totals are worked out from the fields left, and the editor showed exactly that", { timeout: 300_000 }, async () => {
  const runs = Number(process.env.BWOS_PAGES_PROPERTY ?? 80);
  let cut = 0, gone = 0, kept = 0, totals = 0, combines = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(9000 + seed), pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)];
    const doc = await PDFDocument.create(), np = 2 + Math.floor(r() * 3), pages = Array.from({ length: np }, () => doc.addPage([400, 300]));
    // every widget gets a place of its own (its identity through the save) and remembers what it was
    type W = { field: string; at: [number, number]; page: number; state: string; exp: string; on: boolean };
    const ws: W[] = [], names: string[] = [];
    let y = 270;
    for (let g = 0; g < 1 + Math.floor(r() * 3); g++) {
      const name = `g${g}`, n = 2 + Math.floor(r() * 3), check = r() < 0.25, bare = !check && r() < 0.2, shared = !check && !bare && r() < 0.3;
      const states = Array.from({ length: n }, (_, i) => (check ? "Yes" : bare ? `Choice${i + 1}` : shared ? pick(["Yes", "On"]) : String(i)));
      const exports = r() < 0.75 ? states.map(() => String(10 * (1 + Math.floor(r() * 50)))) : undefined;
      const on = r() < 0.8 ? Math.floor(r() * n) : undefined, list = states.map((st, i) => ({ page: Math.floor(r() * np), state: st, at: [20 + i * 40, y] as [number, number] }));
      y -= 30;
      group(doc, name, list.map((x) => ({ page: pages[x.page], state: x.state, at: x.at })), { exports, on, noAppearance: bare, check });
      // what's on: a check box's widgets with its state all go on together; a radio button by itself (two sharing a state: the one picked)
      list.forEach((x, i) => ws.push({ field: name, at: x.at, page: x.page, state: x.state, exp: exports?.[i] ?? x.state, on: check ? on !== undefined : on === i }));
      names.push(name);
    }
    for (let k = 0; k < 2; k++) { const t = doc.getForm().createTextField(`n${k}`), pg = Math.floor(r() * np); t.addToPage(pages[pg], { x: 250, y: 250 - k * 30, width: 80, height: 18 }); t.setText(String(1 + Math.floor(r() * 9))); names.push(`n${k}`); ws.push({ field: `n${k}`, at: [250, 250 - k * 30], page: pg, state: "", exp: "", on: false }); }
    const tp = Math.floor(r() * np), total = doc.getForm().createTextField("total"); total.addToPage(pages[tp], { x: 250, y: 150, width: 120, height: 18 }); total.enableReadOnly();
    total.acroField.dict.set(N("AA"), doc.context.obj({ C: sum(doc, names) }));
    const src = await doc.save(), dropped = [...new Set(Array.from({ length: 1 + Math.floor(r() * (np - 1)) }, () => Math.floor(r() * np)))], pageEdits = refs(np, dropped);
    const why = `seed ${seed}: ${np} pages, deleted ${dropped.join(",")}`;
    const shown = await formResult(src, edits({}, pageEdits));
    const out = await PDFDocument.load(await applyEdits(src, edits({}, pageEdits))), info = await inspect(await out.save());
    const left = ws.filter((w) => !dropped.includes(w.page)), newPage = (p: number) => p - dropped.filter((d) => d < p).length;
    for (const w of left) {
      if (!w.state) continue;
      const f = info.fields.find((x) => x.name === w.field), at = f?.widgets.find((x) => x.page === newPage(w.page) && Math.abs(x.rect[0] - w.at[0]) < 0.5 && Math.abs(x.rect[1] - w.at[1]) < 0.5);
      assert.ok(f && at, `${why}: ${w.field}'s widget at ${w.at} is still there`);
      assert.equal(at!.on, w.state, `${why}: ${w.field} at ${w.at} keeps its state`);
      assert.equal(at!.export, w.exp, `${why}: ${w.field} at ${w.at} keeps its export value`);
      const isOn = f!.type === "checkbox" ? f!.value === true : f!.picked === at!.index;
      assert.equal(isOn, w.on, `${why}: ${w.field} at ${w.at} is ${w.on ? "on" : "off"} as it was`);
      kept++;
    }
    cut += ws.length - left.length;
    for (const g of new Set(ws.map((w) => w.field))) if (!left.some((w) => w.field === g)) { gone++; assert.ok(!info.fields.some((x) => x.name === g), `${why}: ${g} went with its pages`); }
    // the total, from the fields left, as Acrobat's AFSimple_Calculate reads each (a button's export value when on)
    if (!dropped.includes(tp)) {
      const texts = Object.fromEntries(info.fields.map((x) => [x.name, calcText(x)]));
      const want = recalc([{ name: "total", calc: { kind: "simple", op: "SUM", fields: names } }], texts, info.fields.map((x) => x.name)).total;
      // (a check box's widgets go on together; the field's value is the first one's export value, in the form's order: page, then place on it)
      const first = (l: W[]) => [...l].sort((a, b) => a.page - b.page || ws.indexOf(a) - ws.indexOf(b));
      const fromLeft = first(left.filter((w) => w.on && w.state)).reduce((a, w, i, l) => (l.findIndex((x) => x.field === w.field) === i ? a + toNumber(w.exp) : a), 0) + left.filter((w) => !w.state).reduce((a, w) => a + toNumber(String(doc.getForm().getTextField(w.field).getText() ?? "")), 0);
      assert.equal(info.fields.find((x) => x.name === "total")!.value, want, `${why}: the total from the fields left`);
      assert.equal(toNumber(want), fromLeft, `${why}: worked out by hand from the widgets left (${JSON.stringify(left)})`);
      assert.equal(own(shown.fields, "total")!.field.value, want, `${why}: what the editor showed`);
      totals++;
    }
    for (const [n, x] of Object.entries(shown.fields)) { const s = info.fields.find((y) => y.name === n); if (s) assert.deepEqual(lookAs(s), x.look, `${why}: ${n} shows on screen as saved`); else assert.ok(x.field.widgets.length === 0 || x.field.widgets.every((w) => dropped.includes(w.page)), `${why}: ${n} on screen but not saved`); }
    // (round 23) combining the pages left into a new file does what deleting the others does: the same fields, each
    // widget with its own state and export value, the same one on, the same totals
    const combined = await inspect(await combine([{ kind: "pdf", name: "f.pdf", bytes: src, pages: refs(np, dropped).map((p) => p.index) }]));
    const sig = (fs: typeof info.fields) => fs.map((f) => ({ name: f.name, value: f.value, widgets: f.widgets.map((w) => [w.page, w.rect.map((v) => Math.round(v)), w.on ?? null, w.export ?? null, f.picked === w.index]) })).sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(sig(combined.fields), sig(info.fields), `${why}: combined, as deleted`);
    combines++;
  }
  if (runs >= 80) assert.ok(cut > 40 && gone > 5 && kept > 100 && totals > 30, `every kind seen (${cut} widgets cut, ${gone} fields gone, ${kept} widgets kept, ${totals} totals)`);
  console.log(`# pages property: ${runs} forms, ${cut} widgets cut, ${gone} fields gone, ${kept} widgets kept whole, ${totals} totals, ${combines} combined as deleted`);
});

// ── A: the display is the saved file, plain and flattened ─
test("R22 property: random forms with read-only totals, multi-line formatted fields, red negatives and percents, random values, random pages deleted: every text field shows on screen (text and colour) what its saved appearance draws, and with Flatten on, what the flattened page draws there", { timeout: 300_000 }, async () => {
  const runs = Number(process.env.BWOS_SHOW_PROPERTY ?? 50);
  let fields = 0, red = 0, flats = 0, multi = 0, scripted = 0, hiddenMade = 0, asked = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(7000 + seed), pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)];
    const doc = await PDFDocument.create(), np = 1 + Math.floor(r() * 3), pages = Array.from({ length: np }, () => doc.addPage([500, 400])), f = doc.getForm(), names: string[] = [];
    for (let i = 0; i < 4 + Math.floor(r() * 3); i++) {
      const name = `f${i}`, kind = pick(["plain", "number", "red", "percent", "multi", "readonly", "script", "invisible", "scriptcolour"] as const), t = f.createTextField(name);
      t.addToPage(pick(pages), { x: 20 + (i % 2) * 240, y: 340 - Math.floor(i / 2) * 60, width: 200, height: kind === "multi" ? 50 : 18 });
      if (kind === "multi") { t.enableMultiline(); multi++; }
      const fmt = kind === "red" || kind === "multi" ? `2, 0, ${pick([1, 3])}, 0, "", true` : kind === "number" || kind === "readonly" ? '2, 0, 0, 0, "", true' : null;
      if (fmt) t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, `AFNumber_Format(${fmt});`), K: js(doc, `AFNumber_Keystroke(${fmt});`) }));
      if (kind === "percent") t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, "AFPercent_Format(2, 0);"), K: js(doc, "AFPercent_Keystroke(2, 0);") }));
      if (r() < 0.6) t.setText(pick(["-12", "0.25", "7", "1234.5", "hello"]));
      if (kind === "readonly") t.enableReadOnly();
      if (kind === "script") { // a format the form's own script works out (not run here): the file's appearance shows its output, $12
        t.setText("12"); t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'event.value = "$" + event.value;') }));
        t.acroField.dict.set(N("DA"), PDFString.of("/Helv 12 Tf 0 g"));
        t.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.flateStream("/Tx BMC q BT /Helv 12 Tf 0 g 2 4 Td ($12) Tj ET Q EMC", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 18], Resources: { Font: { Helv: doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }) } } } as never)) }));
        scripted++;
      }
      // (round 23) the value drawn where no one sees it (an invisible render mode, white, clipped out, outside the box,
      // no size): never kept; and a script's own format in its own colour (red, black, blue): shown as it's drawn
      const helvRes = () => ({ Font: { Helv: doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }) } });
      const ap = (content: string) => { t.acroField.dict.set(N("DA"), PDFString.of("/Helv 12 Tf 0 g")); t.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.flateStream(`/Tx BMC q ${content} Q EMC`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 18], Resources: helvRes() } as never)) })); };
      if (kind === "invisible") { const v = pick(["7", "-12", "hello"]); t.setText(v); ap(pick([`BT /Helv 12 Tf 0 g 3 Tr 2 4 Td (${v}) Tj ET`, `BT /Helv 12 Tf 1 g 2 4 Td (${v}) Tj ET`, `0 0 0 0 re W n BT /Helv 12 Tf 0 g 2 4 Td (${v}) Tj ET`, `BT /Helv 12 Tf 0 g 900 4 Td (${v}) Tj ET`, `BT /Helv 0 Tf 0 g 2 4 Td (${v}) Tj ET`])); hiddenMade++; }
      if (kind === "scriptcolour") { t.setText("-12"); t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, "if (event.value < 0) event.target.textColor = color.red;") })); ap(`BT /Helv 12 Tf ${pick(["1 0 0 rg", "0 g", "0 0 1 rg"])} 2 4 Td (-12) Tj ET`); scripted++; }
      names.push(name);
    }
    const t = f.createTextField("total"); t.addToPage(pick(pages), { x: 20, y: 40, width: 200, height: 18 }); t.enableReadOnly();
    t.acroField.dict.set(N("AA"), doc.context.obj({ C: sum(doc, names.slice(0, 3)), ...(r() < 0.6 ? { F: js(doc, `AFNumber_Format(2, 0, ${pick([0, 1])}, 0, "", true);`) } : {}) } as never));
    const src = await doc.save({ updateFieldAppearances: r() < 0.3 }), form: Record<string, FieldValue> = Object.fromEntries(names.filter(() => r() < 0.5).map((n) => [n, pick(["-3", "0.5", "42", "-1234.5", ""])]));
    // (round 23) sometimes words no font here writes, with nothing to paint them: the save asks readers to draw that field (NeedAppearances), and every other field shows what it showed
    const plainOne = names.find((n) => !Object.prototype.hasOwnProperty.call(form, n) && r() < 0.15);
    if (plainOne) { form[plainOne] = "漢字"; asked++; }
    const pageEdits = np > 1 && r() < 0.5 ? refs(np, [Math.floor(r() * np)]) : null, why = `seed ${seed}: pages ${pageEdits?.map((p) => p.index).join(",") ?? "all"}, on screen ${JSON.stringify(form)}`;
    // a plain save: each field's saved appearance draws what the editor shows
    const shown = await formResult(src, edits(form, pageEdits));
    if (shown.refused.length) continue;
    const saved = await appearances(await applyEdits(src, edits(form, pageEdits)));
    for (const [n, x] of Object.entries(shown.fields)) {
      if (x.field.type !== "text") continue;
      if (!canEncode(x.look.text)) { assert.ok((saved[n] ?? []).every((a) => a.text === "(none)"), `${why}: ${n} holds words no font here writes: no appearance, readers draw it`); continue; }
      for (const a of saved[n] ?? []) {
        assert.equal(a.hidden, false, `${why}: ${n} saved draws nothing no one sees`);
        assert.equal(flat(a.text), flat(x.look.text), `${why}: ${n} saved draws "${a.text}", on screen "${x.look.text}"`);
        assert.ok(x.look.red ? a.red : a.black, `${why}: ${n} saved ${a.red ? "red" : "not red"}, on screen ${x.look.red ? "red" : "not red"}`);
        fields++; if (x.look.red) red++;
      }
    }
    // a flattened save: each field's place on its page draws what the editor shows with Flatten on (one holding words
    // nothing here can draw can't go into the page: the flatten is refused, naming it)
    if (plainOne && own(shown.fields, plainOne)?.field.value === "漢字") { await assert.rejects(applyEdits(src, edits(form, pageEdits, true)), /flatten|draw|letters/i, `${why}: a flatten that would lose ${plainOne} is refused`); continue; }
    const flatShown = await formResult(src, edits(form, pageEdits, true)), out = await PDFDocument.load(await applyEdits(src, edits(form, pageEdits, true)));
    for (const [n, x] of Object.entries(flatShown.fields)) {
      if (x.field.type !== "text") continue;
      for (const w of x.field.widgets) {
        const d = drawnIn(out, out.getPage(w.page), w.rect);
        assert.equal(flat(d.text), flat(x.look.text), `${why}: ${n} flattened draws "${d.text}", on screen "${x.look.text}"`);
        assert.ok(x.look.red ? d.red : d.black, `${why}: ${n} flattened ${d.red ? "red" : "not red"}, on screen ${x.look.red ? "red" : "not red"}`);
        flats++;
      }
    }
  }
  if (runs >= 50) assert.ok(fields > 150 && red > 10 && flats > 100 && multi > 20 && scripted > 15 && hiddenMade > 15 && asked > 5, `every kind seen (${fields} saved, ${red} red, ${flats} flattened, ${multi} multi-line, ${scripted} scripted, ${hiddenMade} drawn where no one sees, ${asked} asking readers to draw)`);
  console.log(`# display property: ${runs} forms, ${fields} fields saved, ${red} red, ${flats} flattened, ${multi} multi-line, ${scripted} with a script's own format, ${hiddenMade} drawn where no one sees, ${asked} asking readers to draw`);
});

test("R22-9 siblings: names a file controls are looked up as their own entries too: a glyph called constructor or toString is no punctuation, a key called __proto__ in a content stream's dictionary or an inline image's is a key like any other (never the dictionary's prototype)", () => {
  for (const n of ["constructor", "toString", "valueOf", "__proto__", "hasOwnProperty"]) assert.equal(glyphUnicode(n), "", n);
  assert.equal(glyphUnicode("comma"), ",");
  const ops = parseContent(new TextEncoder().encode("/P <</__proto__ <</MCID 7>> /Lang (en)>> BDC EMC BI /__proto__ <</W 99>> /W 2 /H 1 /CS /G /BPC 8 ID \u0001\u0002 EI"));
  const bdc = ops.find((o) => o.op === "BDC")!, d = (bdc.args[1] as { d: Record<string, unknown> }).d;
  assert.equal(Object.getPrototypeOf(d), Object.prototype, "the dictionary's prototype is untouched");
  assert.ok(Object.prototype.hasOwnProperty.call(d, "__proto__"), "__proto__ is an entry of its own");
  assert.equal((d as { MCID?: unknown }).MCID, undefined, "and nothing is read through it");
  const bi = ops.find((o) => o.op === "BI" || o.image)!, id = bi.image!.dict.d as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(id), Object.prototype); assert.equal(id.W, 2); assert.ok(Object.prototype.hasOwnProperty.call(id, "__proto__"));
});
