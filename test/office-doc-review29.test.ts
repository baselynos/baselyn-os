// The review's twenty-third round. 1: the lists made here are named, when a change is decided, by the very rule the
// writer numbers lists by (model.ts listNumbering, through levels Word skips), so after a deletion leaves a third-level
// list under a first-level item, a change decided is never stopped by the editor and the file disagreeing. 2 to 5: a
// quote keeps a paragraph's own indent attributes as they are, as Word's Quote style leaves a direct indent (the last
// check: no bookkeeping, nothing taken off or given back), so a quote on and off is the identity and a Reject that
// brings an earlier pPr back gives its indent exactly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decision } from "../src/office/doc/stories.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const open = (body: string) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))))));
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const select = (s: Session, a: number, b = a) => s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, a, b)));
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};

test("1: lists made here at three levels, A's end to B's end deleted, then A made bold with Track changes on: Accept and Reject agree both ways and go through", () => {
  for (const accept of [true, false]) {
    const s = open(p(run1("Alpha words")) + p(run1("Bravo words")) + p(run1("Charlie words")) + p(run1("After")));
    select(s, textPos(s, "Alpha") + 1, textPos(s, "Charlie") + 2);
    s.editor.chain().paraKind("bullet").run();
    select(s, textPos(s, "Bravo") + 1); s.editor.chain().sinkListItem("listItem").run();
    for (let k = 0; k < 2; k++) { select(s, textPos(s, "Charlie") + 1); s.editor.chain().sinkListItem("listItem").run(); }
    const depth = (w: string) => { const $w = s.state.doc.resolve(textPos(s, w)); let n = 0; for (let d = 1; d < $w.depth; d++) if ($w.node(d).type.name === "bulletList") n++; return n; };
    assert.deepEqual(["Alpha", "Bravo", "Charlie"].map(depth), [1, 2, 3], "three levels");
    s.dispatch(s.state.tr.delete(textPos(s, "Alpha words") + "Alpha words".length, textPos(s, "Bravo words") + "Bravo words".length));
    assert.deepEqual(["Alpha", "Charlie"].map(depth), [1, 3], "a third-level item under a first-level one, the second level skipped");
    s.track.on = true;
    select(s, textPos(s, "Alpha"), textPos(s, "Alpha") + 5);
    s.editor.chain().toggleBold().run();
    assert.equal(s.refusals, 0, "neither stopped");
    assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${accept ? "Accept" : "Reject"} all agrees both ways`);
    s.dispatch(decision(s.state, accept, {}, s.islands));
    reopensSame(s);
  }
});

test("2: a quote put on and taken off gives each paragraph the left indent it had", () => {
  const s = open(p(run1("Seventy two"), '<w:ind w:left="1440"/>') + p(run1("Thirty six"), '<w:ind w:left="720"/>') + p(run1("Eighteen"), '<w:ind w:left="360"/>') + p(run1("None at all")) + p(run1("After")));
  const left = () => ["Seventy", "Thirty", "Eighteen", "None"].map((w) => s.state.doc.resolve(textPos(s, w)).parent.attrs.indentLeft ?? null);
  const was = left();
  assert.deepEqual(was, [72, 36, 18, null]);
  select(s, textPos(s, "Seventy") + 1, textPos(s, "None") + 2);
  s.editor.chain().paraKind("quote").run();
  assert.equal(s.state.doc.firstChild!.type.name, "blockquote");
  s.editor.chain().paraKind("p").run();
  assert.equal(s.state.doc.firstChild!.type.name, "paragraph");
  assert.deepEqual(left(), was, "as they were");
  reopensSame(s);
});

test("3: a pending indent change from 24 to 72 pt, quoted, then rejected: 24 pt, out of the quote", () => {
  const s = open(p(run1("Changed indent"), '<w:ind w:left="1440"/><w:pPrChange w:id="901" w:author="Lee Park" w:date="2026-10-01T09:00:00Z"><w:pPr><w:ind w:left="480"/></w:pPr></w:pPrChange>') + p(run1("After")));
  assert.equal(s.state.doc.resolve(textPos(s, "Changed")).parent.attrs.indentLeft, 72);
  select(s, textPos(s, "Changed") + 1);
  s.editor.chain().paraKind("quote").run();
  assert.equal(s.state.doc.firstChild!.type.name, "blockquote");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], "Reject all agrees both ways");
  s.dispatch(decision(s.state, false, {}, s.islands));
  const para = s.state.doc.resolve(textPos(s, "Changed")).parent;
  assert.equal(s.state.doc.firstChild!.type.name, "paragraph", "out of the quote");
  assert.equal(para.attrs.indentLeft, 24, "the earlier pPr's 24 pt");
  assert.match(strFromU8(unzipSync(writeDocx(s.model(), s.r.model.source!))["word/document.xml"]), /<w:ind w:left="480"\/>/, "written as it was");
  reopensSame(s);
});

test("4 (the fixes' check, 3): a quoted 60 pt paragraph's spacing change rejected, then made Normal again: 60 pt", () => {
  const s = open(p(run1("Sixty points"), '<w:ind w:left="1200"/>') + p(run1("After")));
  select(s, textPos(s, "Sixty") + 1);
  s.editor.chain().paraKind("quote").run();
  assert.equal(s.state.doc.resolve(textPos(s, "Sixty")).parent.attrs.indentLeft, 60, "its own 60 pt, quoted");
  s.track.on = true;
  select(s, textPos(s, "Sixty") + 1);
  s.editor.chain().setPara({ spaceAfter: 18 }).run();
  assert.equal(s.refusals, 0);
  assert.ok(s.state.doc.resolve(textPos(s, "Sixty")).parent.attrs.pChange, "a spacing change");
  s.dispatch(decision(s.state, false, {}, s.islands));
  s.track.on = false;
  select(s, textPos(s, "Sixty") + 1);
  s.editor.chain().paraKind("p").run();
  assert.equal(s.state.doc.firstChild!.type.name, "paragraph");
  assert.equal(s.state.doc.resolve(textPos(s, "Sixty")).parent.attrs.indentLeft, 60, "back at 60 pt");
});

test("5 (the last check): a 72 pt heading with a pending change, quoted, its indent set to 72 again, then rejected: 72 pt, out of the quote, written as it was", () => {
  const H1 = '<w:pStyle w:val="Heading1"/>';
  const s = new Session(zipOf(fileFor((k) => (k.story === "body" ? p(run1("Head words"), `${H1}<w:ind w:left="1440"/><w:pPrChange w:id="902" w:author="Lee Park" w:date="2026-10-01T09:00:00Z"><w:pPr>${H1}<w:ind w:left="1440"/><w:spacing w:after="0"/></w:pPr></w:pPrChange>`) + p(run1("After")) : p(run1(`In ${k.story}`))), '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>')));
  assert.equal(s.state.doc.firstChild!.type.name, "heading");
  assert.equal(s.state.doc.firstChild!.attrs.indentLeft, 72);
  select(s, textPos(s, "Head") + 1);
  s.editor.chain().paraKind("quote").run();
  assert.equal(s.state.doc.firstChild!.type.name, "blockquote");
  s.editor.chain().setPara({ indentLeft: 72 }).run();
  assert.equal(s.state.doc.resolve(textPos(s, "Head")).parent.attrs.indentLeft, 72, "quoted, at 72 pt");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], "Reject all agrees both ways");
  s.dispatch(decision(s.state, false, {}, s.islands));
  const para = s.state.doc.resolve(textPos(s, "Head")).parent;
  assert.equal(s.state.doc.firstChild!.type.name, "heading", "a heading again, out of the quote");
  assert.equal(para.attrs.indentLeft, 72, "72 pt");
  const xml = strFromU8(unzipSync(writeDocx(s.model(), s.r.model.source!))["word/document.xml"]);
  assert.match(xml, /<w:ind w:left="1440"\/>/, "written as the earlier pPr has it");
  assert.doesNotMatch(xml, /w:left="2160"/, "never 108 pt");
  reopensSame(s);
});

test("6 (its check): a quote's w:ind keeps what the editor doesn't hold: an explicit first line of 0 over the Quote style's, and a right indent", () => {
  const STYLES = '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:firstLine="360"/></w:pPr></w:style>';
  const at = (s: Session, words: string) => (strFromU8(unzipSync(writeDocx(s.model(), s.r.model.source!))["word/document.xml"]).match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(words)) ?? "";
  // (a quote whose own first line of 0 overrides its style's 18 pt, its left indent changed: the 0 stays)
  const s = new Session(zipOf(fileFor((k) => (k.story === "body" ? p(run1("Quoted words"), '<w:pStyle w:val="Quote"/><w:ind w:left="1440" w:firstLine="0"/>') + p(run1("After")) : p(run1(`In ${k.story}`))), STYLES)));
  select(s, textPos(s, "Quoted") + 1);
  s.editor.chain().setPara({ indentLeft: 54 }).run();
  assert.match(at(s, "Quoted words"), /<w:ind w:left="1080" w:firstLine="0"\/>/, "the first line's 0 kept");
  reopensSame(s);
  // (a paragraph with only a right indent, quoted: the right indent stays)
  const t = new Session(zipOf(fileFor((k) => (k.story === "body" ? p(run1("Right indented"), '<w:ind w:right="720"/>') + p(run1("After")) : p(run1(`In ${k.story}`))), STYLES)));
  select(t, textPos(t, "Right") + 1);
  t.editor.chain().paraKind("quote").run();
  assert.equal(t.state.doc.firstChild!.type.name, "blockquote");
  assert.match(at(t, "Right indented"), /<w:ind w:right="720"\/>/, "the right indent kept");
  reopensSame(t);
});
