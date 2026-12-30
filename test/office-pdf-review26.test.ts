// Review round 26, as rounds 27 and 28 left it. A copied form brings what its fields depend on (Combine, and Insert from
// another PDF; src/office/pdf/follow.ts, combine.ts bringCopy and adoptFields), and what is fully parsed follows the
// copy's own names:
//  1. every action's structure: a widget's /A, every /AA trigger, each /Next chain, a page's and a link's too; a
//     ResetForm's, SubmitForm's or Hide's fields; a GoTo's page. The second copy's Reset button resets the second copy's
//     Amount (it reset the first's). The form's own JavaScript comes across byte for byte (round 27: it isn't
//     rewritten; round 28: nor read for names, and one note says a file going in has scripts, with how many).
//  2. the document's own scripts come along (a calculation calling tax() worked in no reader after Combine), once per
//     source, byte for byte, under the note.
//  3. the fonts a field's /DA names: /F1 Courier coming in where the combined form's /F1 is Helvetica comes under a name
//     of its own, and the field's /DA follows (it was drawn again in Helvetica).
//  Then the property (round 28's): random PDFs, forms or plain, with links as Word writes them, reset, submit, hide,
//  script and go-to buttons, nested fields, document helpers and clashing fonts, random pages of each, some twice,
//  combined or inserted.
//  4. a kept appearance's blank line is a blank line: one line break for every line it moves down.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString, PDFStream, type PDFPage } from "@cantoo/pdf-lib";
import { applyEdits, formResult, insertFrom, pageNotes } from "../src/office/pdf/ops.ts";
import { combine, combineNoted, scriptNote } from "../src/office/pdf/combine.ts";
import { pdfText, docScripts, scriptOf } from "../src/office/pdf/follow.ts";
import { explicitDest } from "../src/office/pdf/outline.ts";
import { calcInputs } from "../src/office/pdf/form.ts";
import { readActions } from "../src/office/pdf/formcalc.ts";
import { own } from "../src/office/pdf/model.ts";
import { scanForm } from "../src/office/pdf/form.ts";
import { actionProblems, actionTargets, allActions, formTree, pagesOf, runScripts } from "./office-pdf-calcscripts.ts";
import { watchSources } from "./office-pdf-untouched.ts";

const N = (s: string) => PDFName.of(s);
const act = (doc: PDFDocument, o: Record<string, unknown>) => doc.context.obj(o as never) as PDFDict;
const js = (doc: PDFDocument, code: string) => act(doc, { S: "JavaScript", JS: pdfText(code) });
function fonts(doc: PDFDocument, f1: string) {
  const form = doc.getForm().acroForm.dict, ctx = doc.context;
  form.set(N("DR"), ctx.obj({ Font: { F1: ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: f1, Encoding: "WinAnsiEncoding" })), Helv: ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" })) } }));
  form.set(N("DA"), PDFString.of("/F1 10 Tf 0 g"));
}
function text(doc: PDFDocument, page: PDFPage, name: string, value: string, y: number, calc?: string) {
  const t = doc.getForm().createTextField(name);
  t.addToPage(page, { x: 20, y, width: 150, height: 18 }); t.setText(value);
  t.acroField.dict.set(N("DA"), PDFString.of("/F1 10 Tf 0 g"));
  if (calc) t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, calc) }));
  return t;
}
function button(doc: PDFDocument, page: PDFPage, name: string, y: number, a: PDFDict) {
  const b = doc.getForm().createButton(name);
  b.addToPage("", page, { x: 200, y, width: 60, height: 18 });
  b.acroField.getWidgets()[0].dict.set(N("A"), a);
  return b;
}
function docJs(doc: PDFDocument, key: string, code: string) {
  const ctx = doc.context;
  doc.catalog.set(N("Names"), ctx.obj({ JavaScript: ctx.obj({ Names: [PDFHexString.fromText(key), ctx.register(js(doc, code))] }) }));
}
const save = (doc: PDFDocument) => doc.save({ updateFieldAppearances: false });
/** The copy each page of a combined file is in: [part, copy], pages laid out part by part, a page asked for again in the
 *  next copy. */
const copiesOf = (parts: number[][]) => parts.flatMap((which, p) => which.map((x, i) => `${p}:${which.slice(0, i).filter((y) => y === x).length}`));
/** Every action's targets (fields and pages) on the pages of the copy its holder is in. */
function scoped(doc: PDFDocument, copy: string[]): string[] {
  const out: string[] = [];
  for (const h of allActions(doc)) {
    if (h.page < 0) continue;
    const t = actionTargets(doc, h.act), mine = copy[h.page];
    const check = (name: string) => { for (const p of pagesOf(doc, name)) if (copy[p] !== mine) out.push(`${h.holder} (copy ${mine}) names ${name}, on page ${p + 1} (copy ${copy[p]})`); };
    if (Array.isArray(t)) t.forEach((x) => x && check(x));
    if (t === "all" && new Set(copy).size > 1) out.push(`${h.holder} (copy ${mine}) acts on every field of the file, other copies' too`); // (round 28: every copy's, and the file's own, is pinned)
    const calc = h.trigger === "C" && h.act.get(N("S")) === N("JavaScript") ? readActions({ C: scriptOf(h.act) }).calc : undefined;
    if (calc) for (const x of calcInputs(calc)) { if (!pagesOf(doc, x).length) out.push(`${h.holder} adds up ${x}, no field of the file`); else check(x); } // (a standard calculation: fully parsed, followed)
    if (h.act.get(N("S")) === N("GoTo")) { // (its page: one of its own copy's)
      const d = explicitDest(doc, h.act.get(N("D")));
      const p = doc.getPages().findIndex((x) => x.node === d?.lookup(0));
      if (p >= 0 && copy[p] !== mine) out.push(`${h.holder} (copy ${mine}) goes to page ${p + 1} (copy ${copy[p]})`);
    }
  }
  return out;
}

// ── 1 ────────────────────────────────────────────────────
async function resetForm() {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 300]);
  text(doc, p, "Amount", "5", 250); text(doc, p, "Fee", "2", 220);
  button(doc, p, "Reset", 180, act(doc, { S: "ResetForm", Fields: [PDFString.of("Amount")] }));
  button(doc, p, "Clear all", 150, act(doc, { S: "ResetForm" })); // (no list: every field of its form)
  button(doc, p, "Hide fee", 120, act(doc, { S: "Hide", T: PDFString.of("Fee") }));
  button(doc, p, "Script", 90, act(doc, { S: "JavaScript", JS: pdfText('this.resetForm(["Amount", "Fee"]); this.getField("Amount").value = "";'), Next: act(doc, { S: "SubmitForm", F: PDFString.of("https://forms.example/in"), Fields: [PDFString.of("Fee")], Flags: 1 }) }));
  fonts(doc, "Helvetica");
  return save(doc);
}
test("R26-1 page 1 of a form put in twice, from itself: each copy's Reset, Clear all and Hide buttons (and the SubmitForm in a /Next chain) name that copy's own fields (the second copy's Reset reset the first's Amount); its script comes as it was, and that's said", async () => {
  const src = await resetForm(), both = await PDFDocument.load(await insertFrom(src, src, [0, 0], 1));
  assert.deepEqual(actionProblems(both), []);
  assert.deepEqual(scoped(both, ["base", "x0", "x1"]), [], "every action names its own copy's fields");
  const targets = (holder: string, s: string) => allActions(both).filter((h) => h.holder === holder && h.act.get(N("S")) === N(s)).map((h) => actionTargets(both, h.act));
  assert.deepEqual(targets("Reset (2)", "ResetForm"), [["Amount (2)"]]);
  assert.deepEqual(targets("Reset (3)", "ResetForm"), [["Amount (3)"]]);
  assert.deepEqual(targets("Clear all (3)", "ResetForm"), [["Amount (3)", "Fee (3)", "Reset (3)", "Clear all (3)", "Hide fee (3)", "Script (3)"]], "every field of the copy's own form, never the other copies'");
  assert.deepEqual(targets("Hide fee (2)", "Hide"), [["Fee (2)"]]);
  assert.deepEqual(targets("Script (2)", "SubmitForm"), [["Amount (2)", "Reset (2)", "Clear all (2)", "Hide fee (2)", "Script (2)"]], "a /Next chain's SubmitForm too: every field but Fee, of its own copy, included");
  assert.equal(scriptOf(allActions(both).find((h) => h.holder === "Script (3)" && h.act.get(N("S")) === N("JavaScript"))!.act), 'this.resetForm(["Amount", "Fee"]); this.getField("Amount").value = "";', "the form's own script, byte for byte");
  const edits = { pages: [{ id: "b0", src: "base", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }, { id: "x0", src: "o", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }, { id: "x1", src: "o", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }], objects: [], form: {}, sources: { o: { bytes: src, name: "f.pdf" } } };
  assert.deepEqual(await pageNotes(src, { ...edits, fileName: "f.pdf" } as never), [scriptNote("f.pdf", 1)], "said, as Combine says it (round 28: one line for a file with scripts of its own, however many copies)");
  assert.equal(scriptNote("f.pdf", 1), "f.pdf has form scripts (1). In the combined file, scripts that look fields up by name, or clear or submit the whole form, can act on the other file's fields too. Check the combined file, or keep the files separate if those scripts matter.");
  // the file's own buttons: its Clear all goes on clearing its own form (pinned to its own fields before the others came)
  assert.deepEqual(targets("Clear all", "ResetForm"), [["Amount", "Fee", "Reset", "Clear all", "Hide fee", "Script"]]);
  assert.deepEqual(allActions(both).filter((h) => h.holder === "Script" && h.act.get(N("S")) === N("SubmitForm")).map((h) => [actionTargets(both, h.act), h.act.lookup(N("Flags"))?.toString()]), [[["Amount", "Reset", "Clear all", "Hide fee", "Script"], "0"]], "its SubmitForm, every field but Fee: of its own form, included");
});
test("R26-1 a copy without the page its fields were on: a list leaves them out (a Reset with nothing left to reset goes, what came after it in its chain taking its place), never naming a field the file hasn't; a script comes as it was", async () => {
  const doc = await PDFDocument.create(), p1 = doc.addPage([400, 300]), p2 = doc.addPage([400, 300]);
  text(doc, p1, "Amount", "5", 250); text(doc, p2, "Fee", "2", 250);
  button(doc, p2, "Reset", 180, act(doc, { S: "ResetForm", Fields: [PDFString.of("Amount")], Next: act(doc, { S: "Hide", T: PDFString.of("Fee") }) }));
  button(doc, p2, "Both", 150, act(doc, { S: "ResetForm", Fields: [PDFString.of("Amount"), PDFString.of("Fee")] }));
  button(doc, p2, "Script", 120, js(doc, 'var a = this.getField("Amount"); event.target.value = a.value; this.resetForm(["Amount", "Fee"]);'));
  fonts(doc, "Helvetica");
  const out = await PDFDocument.load(await combine([{ kind: "pdf", name: "f.pdf", bytes: await save(doc), pages: [1] }]));
  assert.deepEqual(actionProblems(out), []);
  const of = (h: string) => allActions(out).filter((x) => x.holder === h).map((x) => [x.act.get(N("S"))?.toString(), actionTargets(out, x.act)]);
  assert.deepEqual(of("Reset"), [["/Hide", ["Fee"]]], "the reset of a field that didn't come goes; what came after it in its chain stays");
  assert.deepEqual(of("Both"), [["/ResetForm", ["Fee"]]]);
  assert.equal(scriptOf(allActions(out).find((x) => x.holder === "Script")!.act), 'var a = this.getField("Amount"); event.target.value = a.value; this.resetForm(["Amount", "Fee"]);');
});

test("R26-1 a file's own script looking for a field it hasn't: round 28 doesn't read scripts for names, so a field coming in by that name keeps it, and that the file has scripts is said", async () => {
  const base = await PDFDocument.create(), p = base.addPage([400, 300]);
  text(base, p, "Amount", "5", 250); text(base, p, "Total", "", 220, 'var f = this.getField("Fee"); event.value = Number(this.getField("Amount").value) + (f ? Number(f.value) : 0);');
  fonts(base, "Helvetica");
  const other = await PDFDocument.create(), q = other.addPage([400, 300]);
  text(other, q, "Fee", "40", 250); fonts(other, "Helvetica");
  const b = await save(base), o = await save(other), edits = { pages: [{ id: "b0", src: "base", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }, { id: "x0", src: "o", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }], objects: [], form: {}, sources: { o: { bytes: o, name: "fee.pdf" } }, fileName: "total.pdf" };
  const out = await PDFDocument.load(await insertFrom(b, o, [0], 1));
  assert.deepEqual(scanForm(out).fields.map((f) => f.name).sort(), ["Amount", "Fee", "Total"]);
  assert.deepEqual(await pageNotes(b, edits as never), [scriptNote("total.pdf", 1)], "the file's own Total script may find the Fee coming in: said");
});

// ── 2 ────────────────────────────────────────────────────
async function taxForm(rate: number, amount: string, extra = "") {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 300]);
  text(doc, p, "Amount", amount, 250); text(doc, p, "Tax", "", 220, 'event.value = tax(this.getField("Amount").value);');
  docJs(doc, "helpers", `${extra}var RATE = ${rate};\nfunction tax(x) { return Number(x) * RATE; }`);
  fonts(doc, "Helvetica");
  return save(doc);
}
test("R26-2 two invoices each with a document script tax(): combined (and one inserted into the other), the scripts come along byte for byte, once per source, and that each file has scripts of its own is said (in the combined file the later tax is in effect)", async () => {
  const a = await taxForm(0.1, "100"), b = await taxForm(0.2, "40");
  const combined = await combineNoted([{ kind: "pdf", name: "a.pdf", bytes: a }, { kind: "pdf", name: "b.pdf", bytes: b }]);
  const edits = { pages: [{ id: "b0", src: "base", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }, { id: "x0", src: "o", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }], objects: [], form: {}, sources: { o: { bytes: b, name: "b.pdf" } } };
  for (const [how, bytes, notes] of [["combined", combined.bytes, combined.notes], ["inserted", await insertFrom(a, b, [0], 1), await pageNotes(a, edits as never)]] as const) {
    const out = await PDFDocument.load(bytes), r = runScripts(out);
    assert.deepEqual([actionProblems(out), r.errors], [[], []], how);
    assert.deepEqual(docScripts(out).map((d) => d.js), ["var RATE = 0.1;\nfunction tax(x) { return Number(x) * RATE; }", "var RATE = 0.2;\nfunction tax(x) { return Number(x) * RATE; }"], `${how}: byte for byte`);
    assert.deepEqual(notes, [scriptNote(how === "combined" ? "a.pdf" : "This file", 2), scriptNote("b.pdf", 2)], `${how}: each file's Tax script and helpers, counted and said`);
    assert.deepEqual([r.values.get("Tax"), r.values.get("Tax (2)")], [20, 20], `${how}: as said, one tax (the later file's) for both, and b's Tax reads a's Amount`);
  }
  // the same file twice: its scripts once (nothing clashes), and only that its Tax names a field renamed in the second
  const twice = await combineNoted([{ kind: "pdf", name: "a.pdf", bytes: a }, { kind: "pdf", name: "a.pdf", bytes: a }]);
  assert.deepEqual([docScripts(await PDFDocument.load(twice.bytes)).length, twice.notes], [1, [scriptNote("a.pdf", 2)]]);
});

// ── 3 ────────────────────────────────────────────────────
test("R26-3 /F1 Helvetica in one form and /F1 Courier in the other: the second's comes as /F1_2, its fields' /DA follow (and a field with none of its own keeps its form's), and a value typed in it is drawn in Courier", async () => {
  const one = async (font: string, own: boolean) => { const doc = await PDFDocument.create(), p = doc.addPage([400, 300]); const t = text(doc, p, "Name", "", 250); if (!own) t.acroField.dict.delete(N("DA")); fonts(doc, font); return save(doc); };
  const out = await combine([{ kind: "pdf", name: "a.pdf", bytes: await one("Helvetica", true) }, { kind: "pdf", name: "b.pdf", bytes: await one("Courier", true) }, { kind: "pdf", name: "c.pdf", bytes: await one("Courier", false) }]);
  const d = await PDFDocument.load(out), dr = d.getForm().acroForm.dict.lookup(N("DR"), PDFDict).lookup(N("Font"), PDFDict);
  assert.deepEqual(dr.entries().map(([k, v]) => [k.decodeText(), (d.context.lookup(v) as PDFDict).get(N("BaseFont"))?.toString()]).sort(), [["F1", "/Helvetica"], ["F1_2", "/Courier"], ["Helv", "/Helvetica"]]);
  const da = (n: string) => (d.getForm().getTextField(n).acroField.dict.lookup(N("DA")) as PDFString | undefined)?.decodeText();
  assert.deepEqual([da("Name"), da("Name (2)"), da("Name (3)")], ["/F1 10 Tf 0 g", "/F1_2 10 Tf 0 g", "/F1_2 10 Tf 0 g"], "the third had none of its own: it takes its own form's, Courier, never the combined form's Helvetica");
  const filled = await PDFDocument.load(await applyEdits(out, { pages: null, objects: [], form: { "Name (2)": "Hello", "Name (3)": "There" } } as never));
  for (const n of ["Name (2)", "Name (3)"]) {
    const ap = filled.getForm().getTextField(n).acroField.getWidgets()[0].dict.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFStream, res = ap.dict.lookup(N("Resources"), PDFDict).lookup(N("Font"), PDFDict);
    assert.deepEqual(res.entries().map(([, v]) => (filled.context.lookup(v) as PDFDict).get(N("BaseFont"))?.toString()), ["/Courier"], `${n}: drawn in its own form's Courier`);
  }
});

// ── the property ─────────────────────────────────────────
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
/** A random PDF: links on its pages to its pages (an explicit /Dest, a named one in its /Names tree as Word writes
 *  them, or a GoTo action), each saying where it goes in its /Contents; and, unless it's a plain one, a form: Amount,
 *  Fee and a Person (name, age under it) on random pages, a Sum of Amount and Fee (a standard calculation: fully
 *  parsed, followed), a Tax, and buttons that reset (some fields, a parent, a child, all of them, all but some),
 *  submit, hide, and go to a page (by its page, or by a name); now and then scripts of its own (Tax's, a button's, a
 *  document helper: byte for byte, counted, said); its /F1 a font of its own. */
async function randomForm(r: () => number, font: string) {
  const doc = await PDFDocument.create(), np = 1 + Math.floor(r() * 3), pages = Array.from({ length: np }, () => doc.addPage([400, 400]));
  const pick = () => Math.floor(r() * np), names: string[] = [], gotos = new Map<string, number>(), links = new Map<string, { to: number; web: boolean }>(), custom: string[] = [];
  const plain = r() < 0.25, scripted = !plain && r() < 0.6, ctx = doc.context;
  // links, as a word processor exports them: named destinations in the /Names tree, and explicit ones
  const destNames: [string, number][] = pages.map((_, i) => [`_Toc${i}`, i]);
  doc.catalog.set(N("Names"), ctx.obj({ Dests: ctx.obj({ Names: destNames.flatMap(([n, i]) => [PDFString.of(n), ctx.obj([pages[i].ref, "XYZ", 0, 400, 0])]) }) }));
  for (let l = 0; l < 3; l++) {
    const on = pick(), to = pick(), how = Math.floor(r() * 5), id = `Link ${l + 1}`;
    const link = ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [20, 20 + 30 * l, 120, 40 + 30 * l], Border: [0, 0, 0], Contents: PDFString.of(id) });
    if (how === 0) link.set(N("Dest"), ctx.obj([pages[to].ref, "Fit"]));
    else if (how === 1) link.set(N("Dest"), PDFString.of(`_Toc${to}`));
    else if (how === 2) link.set(N("A"), act(doc, { S: "GoTo", D: PDFString.of(`_Toc${to}`) }));
    else { // (round 29) a web page, then the page; or the page, then a web page
      const web = act(doc, { S: "URI", URI: PDFString.of("https://example.com/") }), go = act(doc, { S: "GoTo", D: r() < 0.5 ? PDFString.of(`_Toc${to}`) : ctx.obj([pages[to].ref, "Fit"]) });
      (how === 3 ? web : go).set(N("Next"), how === 3 ? go : web);
      link.set(N("A"), how === 3 ? web : go);
    }
    const annots = pages[on].node.lookupMaybe(N("Annots"), PDFArray);
    if (annots) annots.push(ctx.register(link)); else pages[on].node.set(N("Annots"), ctx.obj([ctx.register(link)]));
    links.set(id, { to, web: how >= 3 });
  }
  // a link or a page that clears, submits or hides, now and then: in a plain file, names that are another file's fields
  // (Amount), and "every field" when it has none
  const acting = () => [() => act(doc, { S: "ResetForm" }), () => act(doc, { S: "ResetForm", Fields: [PDFString.of("Amount")] }), () => act(doc, { S: "Hide", T: PDFString.of("Fee") }), () => act(doc, { S: "SubmitForm", F: PDFString.of("https://forms.example/in") }), () => act(doc, { S: "ResetForm", Fields: [PDFString.of("Amount")], Flags: 1 })][Math.floor(r() * 5)]();
  for (const [i, pg] of pages.entries()) {
    if (r() < 0.4) { const a = pg.node.lookupMaybe(N("Annots"), PDFArray), l = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [200, 20, 300, 40], Border: [0, 0, 0], Contents: PDFString.of(`Acting ${i + 1}`), A: acting() })); if (a) a.push(l); else pg.node.set(N("Annots"), ctx.obj([l])); }
    if (r() < 0.3) pg.node.set(N("AA"), ctx.obj({ O: acting() }));
  }
  if (plain) return { bytes: await save(doc), np, gotos, links, custom, scripts: 0, plain };
  for (const [i, n] of ["Amount", "Fee"].entries()) if (r() < 0.85) { text(doc, pages[pick()], n, String(1 + Math.floor(r() * 90)), 360 - i * 30); names.push(n); }
  if (r() < 0.6) { const person = doc.getForm().createTextField("Person.name"); person.addToPage(pages[pick()], { x: 200, y: 360, width: 150, height: 18 }); const age = doc.getForm().createTextField("Person.age"); age.addToPage(pages[pick()], { x: 200, y: 330, width: 150, height: 18 }); for (const t of [person, age]) t.acroField.dict.set(N("DA"), PDFString.of("/F1 10 Tf 0 g")); names.push("Person", "Person.name", "Person.age"); }
  const adds = ["Amount", "Fee"].filter((x) => names.includes(x)); // (a form's own calculation names its own fields)
  if (adds.length) { text(doc, pages[pick()], "Sum", "", 300, `AFSimple_Calculate("SUM", new Array (${adds.map((x) => JSON.stringify(x)).join(", ")}));`); names.push("Sum"); }
  const tax = "event.value = tax(this.getField(\"Amount\").value);";
  text(doc, pages[pick()], "Tax", "", 270, scripted ? tax : undefined); if (scripted) custom.push(tax);
  names.push("Tax");
  const there = pick();
  if (r() < 0.5) doc.catalog.set(N("Dests"), ctx.obj({ There: [pages[there].ref, "XYZ", 0, 400, 0] }));
  const some = () => names.filter(() => r() < 0.5), str = (l: string[]) => l.map((x) => PDFString.of(x));
  const actions: (() => PDFDict)[] = [
    () => act(doc, { S: "ResetForm", Fields: str(some()) }),
    () => act(doc, { S: "ResetForm" }),
    () => act(doc, { S: "ResetForm", Fields: str(some()), Flags: 1 }),
    () => act(doc, { S: "SubmitForm", F: PDFString.of("https://forms.example/in"), ...(r() < 0.5 ? { Fields: str(some()) } : {}), ...(r() < 0.3 ? { Flags: 1 } : {}) }),
    () => act(doc, { S: "Hide", T: r() < 0.5 ? PDFString.of(names[0]) : ctx.obj(str(some())) }),
    ...(scripted ? [() => { const code = `var f = this.getField(${JSON.stringify(names[0])}); if (f) f.value = ""; this.resetForm(${JSON.stringify(some())});`; custom.push(code); return js(doc, code); }] : []),
  ];
  for (let b = 0; b < 4; b++) {
    const name = `Button ${b + 1}`, k = pick();
    if (r() < 0.3) { // a go-to of its own (no chain): where it goes is checked exactly
      const to = pick(), named = doc.catalog.has(N("Dests")) && r() < 0.5;
      gotos.set(name, named ? there : to);
      button(doc, pages[k], name, 240 - b * 30, act(doc, { S: "GoTo", D: named ? N("There") : [pages[to].ref, "XYZ", 0, 400, 0] }));
      continue;
    }
    const a = actions[Math.floor(r() * actions.length)]();
    if (r() < 0.4) a.set(N("Next"), r() < 0.5 ? actions[Math.floor(r() * actions.length)]() : ctx.obj([actions[Math.floor(r() * actions.length)](), actions[Math.floor(r() * actions.length)]()]));
    button(doc, pages[k], name, 240 - b * 30, a);
  }
  if (scripted) { const helper = `var RATE = ${0.1 + Math.floor(r() * 3) / 10};\nfunction tax(x) { return Number(x) * RATE; }`; (doc.catalog.lookup(N("Names"), PDFDict)).set(N("JavaScript"), ctx.obj({ Names: [PDFHexString.fromText("helpers"), ctx.register(js(doc, helper))] })); }
  fonts(doc, font);
  return { bytes: await save(doc), np, gotos, links, custom, scripts: custom.length + (scripted ? 1 : 0), plain };
}
test("R26 property (rounds 28 and 29): random PDFs, forms or plain, with links (explicit and named, as Word writes them, some opening a web page before or after), nested fields, reset, submit, hide and go-to buttons (some chained), scripts of their own now and then, and their own /F1, random pages of each, some twice, combined or inserted (some of the file's own pages deleted in the same edit): every structured reference names its own copy's fields and pages, a link or go-to is kept exactly when its page came in its copy and goes to that copy's page (a link opening a web page keeps that, whatever its page), scripts come byte for byte, a note is given exactly for each file with scripts of its own, each field's font is its own form's", { timeout: 300_000 }, async () => {
  const runs = Number(process.env.BWOS_FOLLOW_PROPERTY ?? 60), watch = watchSources(); // (round 31: and no source changes from its first copy on)
  let actions = 0, gone = 0, kept = 0, linksKept = 0, linksGone = 0, noted = 0, inserts = 0, plains = 0, webOnly = 0, deleted = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(28_000 + seed), faces = ["Helvetica", "Courier"];
    const srcs = [await randomForm(r, faces[0]), await randomForm(r, faces[1])];
    const order = r() < 0.5 ? [0, 1] : [1, 0], which = order.map((s) => Array.from({ length: 1 + Math.floor(r() * 4) }, () => Math.floor(r() * srcs[s].np)));
    // combined, or (now and then) the second's pages inserted into the first, where it keeps its own form: all its pages,
    // or (round 29) some of them deleted in the same edit
    const insert = r() < 0.3, all0 = Array.from({ length: srcs[order[0]].np }, (_, i) => i);
    if (insert) { which[0] = r() < 0.4 ? all0 : all0.filter(() => r() < 0.6); if (!which[0].length) which[0] = [Math.floor(r() * all0.length)]; }
    const n0 = which[0].length, at = Math.floor(r() * (n0 + 1));
    const why = `seed ${seed}: sources in order ${order.join(",")}${srcs.map((x, i) => (x.plain ? ` (${i} plain)` : "")).join("")}, pages ${JSON.stringify(which)}${insert ? `, the second's inserted at ${at}` : ""}`;
    let bytes: Uint8Array, notes: string[];
    if (insert) {
      const pagesRef: unknown[] = which[0].map((i) => ({ id: `b${i}`, src: "base", index: i, rot: 0, box: [0, 0, 0, 0], rotate: 0 }));
      pagesRef.splice(at, 0, ...which[1].map((index, k) => ({ id: `x${k}`, src: "o", index, rot: 0, box: [0, 0, 0, 0], rotate: 0 })));
      const edits = { pages: pagesRef, objects: [], form: {}, sources: { o: { bytes: srcs[order[1]].bytes, name: `${order[1]}.pdf` } }, fileName: `${order[0]}.pdf` } as never;
      bytes = await applyEdits(srcs[order[0]].bytes, edits); notes = await pageNotes(srcs[order[0]].bytes, edits);
    } else ({ bytes, notes } = await combineNoted(order.map((s, i) => ({ kind: "pdf" as const, name: `${s}.pdf`, bytes: srcs[s].bytes, pages: which[i] }))));
    assert.deepEqual(watch.changed(), [], `${why}: no source changed from its first copy on`);
    const out = await PDFDocument.load(bytes);
    const laid = copiesOf(which), copy = insert ? [...laid.slice(0, at), ...laid.slice(n0), ...laid.slice(at, n0)] : laid, srcPage = (() => { const flat = which.flatMap((w) => w); return insert ? [...flat.slice(0, at), ...flat.slice(n0), ...flat.slice(at, n0)] : flat; })();
    const inCopy = (c: string, to: number) => { const i = Number(c.split(":")[0]), k = Number(c.split(":")[1]), here = which[i]; return insert && i === 0 ? here.includes(to) : here.some((x, j) => x === to && here.slice(0, j).filter((y) => y === x).length === k); };
    inserts += insert ? 1 : 0; deleted += insert && n0 < all0.length ? 1 : 0; plains += srcs.filter((x) => x.plain).length;
    // (the file's own lists, when its pages are put in, are its own as they were: a name that was no field of it still
    // isn't, and scoped says if it became another copy's)
    assert.deepEqual(actionProblems(out, (h) => insert && copy[h.page] === "0:0"), [], `${why}: every action names a field or page of the file`);
    assert.deepEqual(scoped(out, copy), [], `${why}: every structured reference names its own copy's fields and pages`);
    // links: each kept exactly when its page came in its copy, and going to that copy's page
    const seenLinks = new Map<string, number>();
    out.getPages().forEach((pg, p) => {
      const an = pg.node.lookupMaybe(N("Annots"), PDFArray);
      for (let i = 0; an && i < an.size(); i++) {
        const l = an.lookupMaybe(i, PDFDict);
        if (l?.get(N("Subtype")) !== N("Link")) continue;
        const id = (l.lookup(N("Contents")) as PDFString).decodeText(), c = copy[p], info = srcs[order[Number(c.split(":")[0])]].links.get(id);
        if (!info) continue; // (one that acts: scoped holds it)
        const to = info.to;
        // (a name resolves in the combined file's own names: a copy's name left as it was would find the wrong copy)
        const d = goOf(out, l), q = out.getPages().findIndex((x) => x.node === d?.lookup(0));
        if (!d && info.web) { assert.ok(!inCopy(c, to) && webOf(out, l), `${why}: ${id} on page ${p + 1} (copy ${c}) keeps its web page and loses only its go-to, whose page ${to + 1} didn't come`); seenLinks.set(`${c}|${srcPage[p]}|${id}`, -1); webOnly++; continue; }
        assert.ok(q >= 0 && copy[q] === c && srcPage[q] === to, `${why}: ${id} on page ${p + 1} (copy ${c}) goes to its own copy's page ${to + 1}`);
        seenLinks.set(`${c}|${srcPage[p]}|${id}`, q); linksKept++;
      }
    });
    // a go-to of its own: kept exactly when its page is in its copy, and going to that copy's page
    for (const h of allActions(out)) {
      const base = h.holder.replace(/ \(\d+\)$/, ""), c = copy[h.page], src = srcs[order[Number(c.split(":")[0])]], to = src.gotos.get(base);
      if (to === undefined || h.act.get(N("S")) !== N("GoTo")) continue;
      let d = h.act.lookup(N("D")); if (d instanceof PDFName) d = out.catalog.lookupMaybe(N("Dests"), PDFDict)?.lookup(d);
      const p = out.getPages().findIndex((x) => d instanceof PDFArray && x.node === d.lookup(0));
      assert.ok(p >= 0 && copy[p] === c && srcPage[p] === to, `${why}: ${h.holder} goes to its own copy's page ${to + 1}`);
      kept++;
    }
    for (const f of formTree(out)) {
      const base = f.name.split(".")[0].replace(/ \(\d+\)$/, ""), page = f.widgets[0]?.page ?? -1, c = copy[page];
      if (page < 0) continue;
      const to = srcs[order[Number(c.split(":")[0])]].gotos.get(base);
      if (to === undefined) continue;
      const has = allActions(out).some((h) => h.holder === f.name && h.act.get(N("S")) === N("GoTo"));
      assert.equal(has, inCopy(c, to), `${why}: ${f.name} (copy ${c}) keeps its go-to exactly when its page ${to + 1} came in its copy`);
      if (!has) gone++;
    }
    // the file's own scripts, byte for byte
    const customs = new Set(srcs.flatMap((x) => x.custom));
    for (const h of allActions(out)) if (h.act.get(N("S")) === N("JavaScript") && !(h.trigger === "C" && readActions({ C: scriptOf(h.act) }).calc)) assert.ok(customs.has(scriptOf(h.act)), `${why}: ${h.holder}'s script is its form's own, as it was: ${scriptOf(h.act)}`);
    // a note exactly for each file going in that has scripts of its own, with how many
    const want = order.filter((s) => srcs[s].scripts > 0).map((s) => scriptNote(`${s}.pdf`, srcs[s].scripts));
    assert.deepEqual([...notes].sort(), [...new Set(want)].sort(), `${why}: the notes`);
    noted += notes.length;
    // each field's /DA font is its own file's
    const fontsDr = out.getForm().acroForm.dict.lookupMaybe(N("DR"), PDFDict)?.lookupMaybe(N("Font"), PDFDict), nodes = scanForm(out).nodes, copyOf = (name: string) => copy[pagesOf(out, name)[0]];
    for (const n of nodes.values()) {
      if (n.field.type !== "text") continue;
      let da = (n.dict.lookup(N("DA")) as PDFString | PDFHexString | undefined)?.decodeText();
      for (let up = n.dict.lookupMaybe(N("Parent"), PDFDict); !da && up; up = up.lookupMaybe(N("Parent"), PDFDict)) da = (up.lookup(N("DA")) as PDFString | undefined)?.decodeText();
      da ??= (out.getForm().acroForm.dict.lookup(N("DA")) as PDFString).decodeText();
      const f = /\/(\S+)\s+[\d.]+\s+Tf/.exec(da)![1], face = (out.context.lookup(fontsDr!.get(N(f))!) as PDFDict).get(N("BaseFont"))?.toString();
      assert.equal(face, `/${faces[order[Number(copyOf(n.name).split(":")[0])]]}`, `${why}: ${n.name}'s font is its own form's`);
    }
    // every link a copy's pages had whose page came in that copy is there (none lost)
    for (const c of new Set(copy)) {
      const i = Number(c.split(":")[0]), src = srcs[order[i]], pagesHere = copy.map((x, p) => (x === c ? srcPage[p] : -1)).filter((x) => x >= 0);
      const want = await linksOn(src.bytes, pagesHere);
      for (const [id, { on, to, web }] of want) if (pagesHere.includes(to) || web) { assert.ok(seenLinks.has(`${c}|${on}|${id}`), `${why}: ${id} (page ${on + 1} to ${to + 1}) kept in copy ${c}`); }
      linksGone += [...want.values()].filter((x) => !pagesHere.includes(x.to) && !x.web).length;
    }
    actions += allActions(out).length;
  }
  watch.stop();
  if (runs >= 60) assert.ok(actions > 300 && kept > 10 && gone > 5 && linksKept > 100 && linksGone > 10 && noted > 20 && inserts > 10 && plains > 10 && webOnly > 5 && deleted > 3, `every kind seen (${actions} actions, ${kept} go-tos kept, ${gone} gone, ${linksKept} links kept, ${linksGone} gone, ${webOnly} kept for their web page alone, ${noted} notes, ${inserts} inserted, ${deleted} with pages deleted, ${plains} plain)`);
  console.log(`# follow property: ${runs} combinations (${inserts} inserted, ${deleted} of them with pages deleted, ${plains} plain files), ${actions} actions, ${kept} go-tos kept and ${gone} gone, ${linksKept} links kept and ${linksGone} gone, ${webOnly} kept for their web page alone, ${noted} notes`);
});
/** A link's actions, its /A and each /Next after it, in order. */
function chainOf(doc: PDFDocument, l: PDFDict): PDFDict[] {
  const out: PDFDict[] = [], walk = (o: unknown, depth: number) => { const a = o instanceof PDFRef ? doc.context.lookup(o) : o; if (depth > 20) return; if (a instanceof PDFArray) { for (const x of a.asArray()) walk(x, depth + 1); return; } if (!(a instanceof PDFDict)) return; out.push(a); walk(a.get(N("Next")), depth + 1); };
  walk(l.get(N("A")), 0);
  return out;
}
/** Where a link goes: its /Dest, else its first go-to's (round 29: a go-to may come after a web page). */
const goOf = (doc: PDFDocument, l: PDFDict) => explicitDest(doc, l.get(N("Dest")) ?? chainOf(doc, l).find((a) => a.get(N("S")) === N("GoTo"))?.get(N("D")));
/** Whether a link opens a web page. */
const webOf = (doc: PDFDocument, l: PDFDict) => chainOf(doc, l).some((a) => a.get(N("S")) === N("URI"));
/** The links on these pages of a source: where each is and where it goes (source page numbers). */
async function linksOn(bytes: Uint8Array, pages: number[]) {
  const d = await PDFDocument.load(bytes), out = new Map<string, { on: number; to: number; web: boolean }>(), all = d.getPages();
  for (const on of new Set(pages)) {
    const an = all[on].node.lookupMaybe(N("Annots"), PDFArray);
    for (let i = 0; an && i < an.size(); i++) {
      const l = an.lookupMaybe(i, PDFDict);
      if (l?.get(N("Subtype")) !== N("Link")) continue;
      const dest = goOf(d, l);
      if (!dest) continue; // (one that acts)
      out.set((l.lookup(N("Contents")) as PDFString).decodeText(), { on, to: all.findIndex((x) => x.node === dest?.lookup(0)), web: webOf(d, l) });
    }
  }
  return out;
}

// ── 4 ────────────────────────────────────────────────────
async function look(content: string, value: string) {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), t = doc.getForm().createTextField("addr");
  t.enableMultiline(); t.addToPage(p, { x: 20, y: 100, width: 200, height: 60 }); t.setText(value);
  t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, "event.value = event.value.toUpperCase();") }));
  t.acroField.dict.set(N("DA"), PDFString.of("/Helv 12 Tf 0 g"));
  t.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.flateStream(`/Tx BMC q ${content} Q EMC`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 60], Resources: { Font: { Helv: doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }) } } } as never)) }));
  return own((await formResult(await doc.save({ updateFieldAppearances: false }), { pages: null, objects: [], form: {} } as never)).fields, "addr")!.look.text;
}
test("R26-4 a blank line drawn between two is a blank line: a line break for every line the text moves down (by Td, T*, ' or its leading), so ALPHA, a blank line, BETA reads as three lines (it read as two)", async () => {
  assert.equal(await look("BT /Helv 12 Tf 0 g 2 46 Td (ALPHA) Tj 0 -28 Td (BETA) Tj ET", "ALPHA BETA"), "ALPHA\n\nBETA", "Td by two lines");
  assert.equal(await look("BT /Helv 12 Tf 14 TL 0 g 2 46 Td (ALPHA) Tj T* T* (BETA) Tj ET", "ALPHA BETA"), "ALPHA\n\nBETA", "T* twice, by its leading");
  assert.equal(await look("BT /Helv 12 Tf 14 TL 0 g 2 46 Td (ALPHA) Tj T* (BETA) ' ET", "ALPHA BETA"), "ALPHA\n\nBETA", "T* then '");
  assert.equal(await look("BT /Helv 12 Tf 0 g 2 46 Td (ONE) Tj 0 -14 Td (TWO) Tj 0 -28 Td (THREE) Tj ET", "ONE TWO THREE"), "ONE\nTWO\n\nTHREE", "a line, then a blank line");
  assert.equal(await look("BT /Helv 12 Tf 0 g 2 46 Td (ONE) Tj 0 -18 Td (TWO) Tj 0 -36 Td (THREE) Tj ET", "ONE TWO THREE"), "ONE\nTWO\n\nTHREE", "a wider leading (1.5 lines), read from its own steps");
  assert.equal(await look("BT /Helv 12 Tf 0 g 2 46 Td (ONE) Tj 0 -14 Td (TWO) Tj 0 -14 Td (THREE) Tj ET", "ONE TWO THREE"), "ONE\nTWO\nTHREE", "lines one after another");
  void PDFArray; void PDFNumber;
});
