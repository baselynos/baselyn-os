// Review round 27. Only what is fully parsed is rewritten when a form is copied (Combine, Insert from another PDF); the
// form's own JavaScript comes byte for byte, and (since round 28) the operation says so whenever a file going in has
// scripts of its own (test/office-pdf-review26.test.ts holds that, and its property). The structural findings:
//  1. a ResetForm's or SubmitForm's list is read as the terminal fields each entry stands for: an Exclude naming a
//     child (Person.name) leaves out just that child, never all of Person; written as the explicit list of terminal
//     fields, included.
//  6. a name the file's own structured lists (a reset, a submit, a hide) give and the file doesn't have is held by its
//     full name, a nested one too, against every name a field coming in brings (itself and every field under it).
//     Round 28: a script's look-ups are never read for names (static analysis of JavaScript); the note covers them.
//  7. a go-to whose page came across goes to the copy's page (they all went: the copied action still pointed at the
//     source's page, a page in no page tree).
//  9. the file's own every-field lists are pinned to its own fields wherever they are: its pages' open and close
//     actions and the document's /OpenAction and /AA too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, type PDFPage } from "@cantoo/pdf-lib";
import { insertFrom } from "../src/office/pdf/ops.ts";
import { combine } from "../src/office/pdf/combine.ts";
import { pdfText } from "../src/office/pdf/follow.ts";
import { actionProblems, actionTargets, allActions, formTree } from "./office-pdf-calcscripts.ts";

const N = (s: string) => PDFName.of(s);
const act = (doc: PDFDocument, o: Record<string, unknown>) => doc.context.obj(o as never) as PDFDict;
function text(doc: PDFDocument, page: PDFPage, name: string, y: number) { const t = doc.getForm().createTextField(name); t.addToPage(page, { x: 20, y, width: 150, height: 18 }); return t; }
function button(doc: PDFDocument, page: PDFPage, name: string, y: number, a: PDFDict) { const b = doc.getForm().createButton(name); b.addToPage("", page, { x: 200, y, width: 60, height: 18 }); b.acroField.getWidgets()[0].dict.set(N("A"), a); return b; }
const save = (doc: PDFDocument) => doc.save({ updateFieldAppearances: false });
const targets = (doc: PDFDocument, holder: string) => allActions(doc).filter((h) => h.holder === holder).map((h) => actionTargets(doc, h.act));

test("R27-1 an Exclude naming a child leaves out just that child; an Include naming a parent takes every field under it; a child named by its dictionary too; written as the terminal fields, included", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 400]);
  text(doc, p, "Person.name", 360); text(doc, p, "Person.age", 330); text(doc, p, "Amount", 300);
  const age = doc.getForm().getTextField("Person.age").acroField.ref;
  button(doc, p, "Clear but name", 240, act(doc, { S: "ResetForm", Fields: [PDFString.of("Person.name")], Flags: 1 }));
  button(doc, p, "Clear person", 210, act(doc, { S: "ResetForm", Fields: [PDFString.of("Person")] }));
  button(doc, p, "Send but age", 180, act(doc, { S: "SubmitForm", F: PDFString.of("https://forms.example/in"), Fields: [age], Flags: 1 }));
  const src = await save(doc);
  for (const [how, bytes] of [["combined", await combine([{ kind: "pdf", name: "f.pdf", bytes: src }, { kind: "pdf", name: "f.pdf", bytes: src }])], ["inserted", await insertFrom(src, src, [0], 1)]] as const) {
    const out = await PDFDocument.load(bytes);
    assert.deepEqual(actionProblems(out), [], how);
    assert.deepEqual(targets(out, "Clear but name (2)"), [["Person (2).age", "Amount (2)", "Clear but name (2)", "Clear person (2)", "Send but age (2)"]], `${how}: everything of the copy but Person (2).name (it took out all of Person)`);
    assert.deepEqual(targets(out, "Clear person (2)"), [["Person (2).name", "Person (2).age"]], how);
    assert.deepEqual(targets(out, "Send but age (2)"), [["Person (2).name", "Amount (2)", "Clear but name (2)", "Clear person (2)", "Send but age (2)"]], how);
    assert.ok(allActions(out).filter((h) => h.holder.endsWith("(2)")).every((h) => ((h.act.lookup(N("Flags")) as never as { asNumber?: () => number })?.asNumber?.() ?? 0) % 2 === 0), `${how}: included`);
  }
});

test("R27-6 a nested name the file's own structured list gives and the file doesn't have (Person.name): a field coming in that would bring it (Person, with name under it) takes another name", async () => {
  const base = await PDFDocument.create(), p = base.addPage([400, 300]);
  text(base, p, "Amount", 250);
  button(base, p, "Clear", 200, act(base, { S: "ResetForm", Fields: [PDFString.of("Amount"), PDFString.of("Person.name")] }));
  button(base, p, "Hide", 170, act(base, { S: "Hide", T: PDFString.of("Person.name") }));
  const other = await PDFDocument.create(), q = other.addPage([400, 300]);
  text(other, q, "Person.name", 250); text(other, q, "Person.age", 220);
  const out = await PDFDocument.load(await insertFrom(await save(base), await save(other), [0], 1));
  assert.deepEqual(formTree(out).map((f) => f.name).sort(), ["Amount", "Clear", "Hide", "Person (2).age", "Person (2).name"], "Person.name stays a name nothing in the file has");
  assert.deepEqual(targets(out, "Clear"), [["Amount", null]], "the file's own reset clears its own Amount, and its Person.name is still no field of the file, never the one coming in");
  assert.deepEqual(targets(out, "Hide"), [[null]], "the file's own hide still hides nothing in the file");
});

test("R27-7 a go-to whose page came across goes to the copy's page, whatever order the pages come in, a page twice too; one whose page didn't come goes", async () => {
  const doc = await PDFDocument.create(), p0 = doc.addPage([400, 300]), p1 = doc.addPage([400, 300]);
  button(doc, p0, "Go", 20, act(doc, { S: "GoTo", D: [p1.ref, "Fit"] }));
  button(doc, p1, "Back", 20, act(doc, { S: "GoTo", D: [p0.ref, "Fit"] }));
  button(doc, p1, "Chain", 50, act(doc, { S: "Named", N: "NextPage", Next: act(doc, { S: "GoTo", D: [p0.ref, "Fit"] }) }));
  const src = await save(doc);
  const goes = (out: PDFDocument, holder: string) => allActions(out).filter((h) => h.holder === holder && h.act.get(N("S")) === N("GoTo")).map((h) => out.getPages().findIndex((x) => x.node === (h.act.lookup(N("D")) as PDFArray).lookup(0)));
  for (const [which, want] of [[[0, 1], { Go: [1], Back: [0], Chain: [0] }], [[1, 0], { Go: [0], Back: [1], Chain: [1] }], [[0, 1, 0], { Go: [1], Back: [0], Chain: [0], "Go (2)": [] }], [[0, 0, 1], { Go: [2], Back: [0], Chain: [0], "Go (2)": [] }], [[1], { Back: [], Chain: [] }]] as const) {
    const out = await PDFDocument.load(await combine([{ kind: "pdf", name: "a", bytes: src, pages: [...which] }]));
    assert.deepEqual(actionProblems(out), [], JSON.stringify(which));
    for (const [h, pages] of Object.entries(want)) assert.deepEqual(goes(out, h), pages, `${JSON.stringify(which)}: ${h}`);
  }
  // inserted beside the file's own pages
  const out = await PDFDocument.load(await insertFrom(src, src, [1, 0], 2));
  assert.deepEqual([goes(out, "Go"), goes(out, "Back"), goes(out, "Go (2)"), goes(out, "Back (2)")], [[1], [0], [2], [3]]);
});

test("R27-9 inserting into a file pins its own every-field lists wherever they are: a page's open action, the document's /OpenAction and its /AA", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 300]);
  text(doc, p, "Amount", 250);
  p.node.set(N("AA"), doc.context.obj({ O: act(doc, { S: "ResetForm" }), C: act(doc, { S: "SubmitForm", F: PDFString.of("https://forms.example/in"), Fields: [PDFString.of("Fee")], Flags: 1 }) }));
  doc.catalog.set(N("OpenAction"), act(doc, { S: "ResetForm" }));
  doc.catalog.set(N("AA"), doc.context.obj({ WC: act(doc, { S: "SubmitForm", F: PDFString.of("https://forms.example/in") }) }));
  const other = await PDFDocument.create(), q = other.addPage([400, 300]);
  text(other, q, "Fee", 250);
  const out = await PDFDocument.load(await insertFrom(await save(doc), await save(other), [0], 1)), list = (a: PDFDict | undefined) => (a?.lookup(N("Fields")) as PDFArray | undefined)?.asArray().map((x) => ((out.context.lookup(x) as PDFDict).lookup(N("T")) as PDFString).decodeText());
  const aa = out.getPage(0).node.lookup(N("AA"), PDFDict);
  assert.deepEqual([list(aa.lookup(N("O"), PDFDict)), list(aa.lookup(N("C"), PDFDict)), list(out.catalog.lookup(N("OpenAction"), PDFDict)), list(out.catalog.lookup(N("AA"), PDFDict).lookup(N("WC"), PDFDict))], [["Amount"], ["Amount"], ["Amount"], ["Amount"]], "each acts on the file's own Amount, never the Fee coming in");
});
