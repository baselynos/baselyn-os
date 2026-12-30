// Review round 29. Three findings:
//  1. Insert from another PDF with some of the file's pages deleted: the file's own actions are pinned after the fields
//     that went with those pages are gone (they were pinned before, so a deleted field's name was free and a field
//     coming in by that name took it: the file's Reset reset the incoming field). An entry naming a deleted field by its
//     dictionary is taken out; by its name, the name stays held.
//  2. One go-to that can't go (its page didn't come, or went with a deleted page) goes alone from a /Next chain, the
//     rest of the chain staying: a link that opens a web page and then goes to page 2 still opens the web page.
//  3. A standard format helper is standard only when every argument is a value written out (AFNumber_Format(…,
//     this.getField("Currency").value, …) is a script of the file's own: counted, and the note said).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, type PDFPage } from "@cantoo/pdf-lib";
import { applyEdits, insertFrom, pageNotes, reorderPages } from "../src/office/pdf/ops.ts";
import { combine, combineNoted, scriptNote } from "../src/office/pdf/combine.ts";
import { pdfText } from "../src/office/pdf/follow.ts";
import { readActions } from "../src/office/pdf/formcalc.ts";
import { explicitDest } from "../src/office/pdf/outline.ts";
import { actionTargets, allActions, formTree } from "./office-pdf-calcscripts.ts";

const N = (s: string) => PDFName.of(s);
const act = (doc: PDFDocument, o: Record<string, unknown>) => doc.context.obj(o as never) as PDFDict;
function text(doc: PDFDocument, page: PDFPage, name: string, y: number, value = "") { const t = doc.getForm().createTextField(name); t.addToPage(page, { x: 20, y, width: 150, height: 18 }); if (value) t.setText(value); return t; }
function button(doc: PDFDocument, page: PDFPage, name: string, y: number, a: PDFDict) { const b = doc.getForm().createButton(name); b.addToPage("", page, { x: 200, y, width: 60, height: 18 }); b.acroField.getWidgets()[0].dict.set(N("A"), a); return b; }
const save = (doc: PDFDocument) => doc.save({ updateFieldAppearances: false });
const page = (id: string, src: string, index: number) => ({ id, src, index, rot: 0, box: [0, 0, 0, 0], rotate: 0 });
const targets = (doc: PDFDocument, holder: string) => allActions(doc).filter((h) => h.holder === holder).map((h) => actionTargets(doc, h.act));

// ── 1 ────────────────────────────────────────────────────
async function withTarget() {
  const doc = await PDFDocument.create(), p1 = doc.addPage([400, 300]), p2 = doc.addPage([400, 300]);
  text(doc, p1, "Amount", 250, "5");
  const target = text(doc, p2, "Target", 250, "SECRET-1234");
  button(doc, p1, "Reset", 200, act(doc, { S: "ResetForm", Fields: [PDFString.of("Target")] }));
  button(doc, p1, "Hide", 170, act(doc, { S: "Hide", T: PDFString.of("Target") }));
  button(doc, p1, "By ref", 140, act(doc, { S: "ResetForm", Fields: [target.acroField.ref] }));
  button(doc, p1, "All but", 110, act(doc, { S: "ResetForm", Fields: [target.acroField.ref], Flags: 1 }));
  return save(doc);
}
async function bringsTarget() {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 300]);
  text(doc, p, "Target", 250, "incoming");
  return save(doc);
}
test("R29-1 page 2 (with Target) deleted and another PDF bringing Target inserted: the field coming in takes another name, and none of the file's own buttons acts on it", async () => {
  const edits = { pages: [page("b0", "base", 0), page("x0", "o", 0)], objects: [], form: {}, sources: { o: { bytes: await bringsTarget(), name: "o.pdf" } } } as never;
  const out = await PDFDocument.load(await applyEdits(await withTarget(), edits));
  assert.deepEqual(formTree(out).map((f) => f.name).sort(), ["All but", "Amount", "By ref", "Hide", "Reset", "Target (2)"], "Target went with its page; the one coming in is Target (2)");
  assert.deepEqual(targets(out, "Reset"), [[null]], "Reset still names Target, which no field of the file is");
  assert.deepEqual(targets(out, "Hide"), [[null]], "and so does Hide");
  assert.deepEqual(targets(out, "By ref"), [], "a reset naming the deleted field itself acts on nothing now: it goes");
  const allBut = targets(out, "All but");
  assert.equal(allBut.length, 1);
  assert.ok(Array.isArray(allBut[0]) && !allBut[0].includes("Target (2)") && allBut[0].includes("Amount"), `all but the deleted field is every field of the file's own, never the one coming in: ${JSON.stringify(allBut)}`);
});
test("R29-1 Delete pages alone: the file's own lists keep no reference to a field that went with its page (nothing of it is kept)", async () => {
  const bytes = await reorderPages(await withTarget(), [0]), out = await PDFDocument.load(bytes);
  assert.ok(!Buffer.from(bytes).toString("latin1").includes("SECRET-1234"), "the deleted field's value is nowhere in the file");
  for (const h of allActions(out)) {
    const list = h.act.get(N("S")) === N("Hide") ? h.act.get(N("T")) : h.act.get(N("Fields"));
    for (const v of list instanceof PDFArray ? list.asArray() : list ? [list] : []) if (v instanceof PDFRef) assert.ok(out.context.lookup(v) instanceof PDFDict, `${h.holder}: every entry is something in the file`);
  }
  assert.deepEqual(targets(out, "Reset"), [[null]], "a name as words is kept as it was");
  assert.deepEqual(targets(out, "By ref"), [], "a list naming only the deleted field goes");
  assert.equal(targets(out, "All but")[0], "all", "all but the deleted field is every field, as it was");
});

test("R29-1 a total over a field that went with its page reads only the fields the file has (as a copy's does, round 25), so a field coming in by that name is never added up; the calculation order keeps no entry for it", async () => {
  const doc = await PDFDocument.create(), p1 = doc.addPage([400, 300]), p2 = doc.addPage([400, 300]);
  text(doc, p1, "Fee", 250, "2"); text(doc, p2, "Amount", 250, "100");
  const total = text(doc, p1, "Total", 200);
  total.acroField.dict.set(N("AA"), doc.context.obj({ C: act(doc, { S: "JavaScript", JS: pdfText('AFSimple_Calculate("SUM", new Array ("Amount", "Fee"));') }) }));
  doc.getForm().acroForm.dict.set(N("CO"), doc.context.obj([total.acroField.ref, doc.getForm().getTextField("Amount").acroField.ref]));
  const other = await PDFDocument.create(), q = other.addPage([400, 300]);
  text(other, q, "Amount", 250, "7");
  const out = await PDFDocument.load(await applyEdits(await save(doc), { pages: [page("b0", "base", 0), page("x0", "o", 0)], objects: [], form: {}, sources: { o: { bytes: await save(other), name: "o.pdf" } } } as never));
  const calc = allActions(out).find((h) => h.holder === "Total" && h.trigger === "C")!;
  assert.deepEqual(readActions({ C: (calc.act.lookup(N("JS")) as PDFString).decodeText() }).calc, { kind: "simple", op: "SUM", fields: ["Fee"] });
  assert.equal(out.getForm().getTextField("Total").getText(), "2", "the total is the file's own Fee, never the 7 coming in");
  const co = out.getForm().acroForm.dict.lookup(N("CO"), PDFArray).asArray().map((r) => ((out.context.lookup(r) as PDFDict).lookup(N("T")) as PDFString).decodeText());
  assert.deepEqual(co, ["Total"]);
});

// ── 2 ────────────────────────────────────────────────────
/** Two pages; on page 1, links that open a web page and go to page 2, in either order, a go-to alone, and one that goes
 *  to page 2 and then page 1. */
async function chained() {
  const doc = await PDFDocument.create(), ctx = doc.context, p1 = doc.addPage([400, 300]), p2 = doc.addPage([400, 300]);
  const uri = () => act(doc, { S: "URI", URI: PDFString.of("https://example.com/") }), go = (p: PDFPage) => act(doc, { S: "GoTo", D: [p.ref, "Fit"] });
  const link = (id: string, a: PDFDict) => ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 50, 50], Contents: PDFString.of(id), A: a }));
  const web1 = uri(); web1.set(N("Next"), go(p2));
  const go2 = go(p2); go2.set(N("Next"), uri());
  const both = go(p2); both.set(N("Next"), ctx.obj([go(p1), uri()]));
  p1.node.set(N("Annots"), ctx.obj([link("web then 2", web1), link("2 then web", go2), link("2 alone", go(p2)), link("2 then 1 and web", both)]));
  return save(doc);
}
/** Each link: its words, then what its chain does ("web", or "page N" of the file; "nowhere" for a go-to to no page). */
function chains(doc: PDFDocument): string[] {
  const pages = doc.getPages(), out: string[] = [];
  pages.forEach((p, i) => {
    const an = p.node.lookupMaybe(N("Annots"), PDFArray);
    for (let k = 0; an && k < an.size(); k++) {
      const l = an.lookupMaybe(k, PDFDict);
      if (l?.get(N("Subtype")) !== N("Link")) continue;
      const steps: string[] = [], walk = (o: unknown) => { const a = o instanceof PDFRef ? doc.context.lookup(o) : o; if (a instanceof PDFArray) { for (const x of a.asArray()) walk(x); return; } if (!(a instanceof PDFDict)) return; if (a.get(N("S")) === N("URI")) steps.push("web"); else { const d = explicitDest(doc, a.get(N("D"))), q = pages.findIndex((x) => x.node === d?.lookup(0)); steps.push(q >= 0 ? `page ${q + 1}` : "nowhere"); } walk(a.get(N("Next"))); };
      walk(l.get(N("A")));
      out.push(`${(l.lookup(N("Contents")) as PDFString).decodeText()} (on ${i + 1}): ${steps.join(", ")}`);
    }
  });
  return out;
}
test("R29-2 a link whose chain goes to a page that didn't come keeps the rest of its chain: combined, inserted, and with that page deleted", async () => {
  const src = await chained();
  const whole = await PDFDocument.load(await combine([{ kind: "pdf", name: "a.pdf", bytes: src }]));
  assert.deepEqual(chains(whole), ["web then 2 (on 1): web, page 2", "2 then web (on 1): page 2, web", "2 alone (on 1): page 2", "2 then 1 and web (on 1): page 2, page 1, web"], "whole: every step");
  const want = ["web then 2 (on 1): web", "2 then web (on 1): web", "2 then 1 and web (on 1): page 1, web"];
  assert.deepEqual(chains(await PDFDocument.load(await combine([{ kind: "pdf", name: "a.pdf", bytes: src, pages: [0] }]))), want, "page 1 alone: the go-to to page 2 goes, the rest stays; the go-to alone goes with its link");
  const host = await PDFDocument.create(); host.addPage([400, 300]);
  const ins = await PDFDocument.load(await insertFrom(await save(host), src, [0], 1));
  assert.deepEqual(chains(ins), want.map((x) => x.replace("(on 1)", "(on 2)").replace("page 1,", "page 2,")), "inserted after another page: the same, page 1 being page 2 there");
  assert.deepEqual(chains(await PDFDocument.load(await reorderPages(src, [0]))), want, "page 2 deleted: the same");
});

// ── 3 ────────────────────────────────────────────────────
test("R29-3 a format helper given anything but values written out is a script of the file's own: counted, and said", async () => {
  const live = 'AFNumber_Format(2, 0, 0, 0, this.getField("Currency").value, true);', plain = 'AFNumber_Format(2, 0, 0, 0, "$", true);';
  assert.deepEqual(readActions({ F: live }).scripted, ["format"]);
  assert.equal(readActions({ F: live }).format, undefined, "the OS doesn't show it in a format it can't know");
  assert.deepEqual(readActions({ F: plain }), { scripted: [], format: { kind: "number", dec: 2, sep: 0, neg: 0, curr: "$", prepend: true } });
  assert.deepEqual(readActions({ K: 'AFNumber_Keystroke(2, 0, 0, 0, sym, true);' }).scripted, ["keystroke"]);
  assert.deepEqual(readActions({ F: 'AFDate_FormatEx(this.fmt);' }).scripted, ["format"]);
  const make = async (f: string) => { const doc = await PDFDocument.create(), p = doc.addPage([400, 300]), t = text(doc, p, "Price", 250, "12"); t.acroField.dict.set(N("AA"), doc.context.obj({ F: act(doc, { S: "JavaScript", JS: pdfText(f) }) })); return save(doc); };
  const other = await PDFDocument.create(); other.addPage([400, 300]);
  const { notes } = await combineNoted([{ kind: "pdf", name: "price.pdf", bytes: await make(live) }, { kind: "pdf", name: "other.pdf", bytes: await save(other) }]);
  assert.deepEqual(notes, [scriptNote("price.pdf", 1)]);
  assert.deepEqual((await combineNoted([{ kind: "pdf", name: "price.pdf", bytes: await make(plain) }, { kind: "pdf", name: "other.pdf", bytes: await save(other) }])).notes, [], "the standard helper with values written out is no script of its own");
  assert.deepEqual(await pageNotes(await make(live), { pages: [page("b0", "base", 0), page("x0", "o", 0)], objects: [], form: {}, sources: { o: { bytes: await save(other), name: "other.pdf" } }, fileName: "price.pdf" } as never), [scriptNote("price.pdf", 1)], "inserted into: said too");
});
