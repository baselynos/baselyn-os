// The review's twenty-second round, all in what a paragraph is and how it looks when a paragraph kind takes it out of
// its list. 1: which paragraphs went on under a number (continuations) is decided once, from where they are before the
// command: a second-level numbered paragraph made Heading 1 is never one, so it takes no indent, and with Track changes
// on none goes into its change's earlier state. 2: a continuation taken out of its list keeps the look it had there,
// its indent and spacing written out where a body paragraph's would be another (here the document's own first-line
// indent and space after), and Track changes records nothing only when that look is the same. 3: a paragraph quoted
// starts where it did: the quote's indent and its own don't add up, as Word's Quote style and a paragraph's own indent
// don't.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { changes } from "../src/office/doc/track.ts";
import { LIST_INDENT, resolvePara, type PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const NUM = (lvl = 0) => `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="2"/></w:numPr>`;
const STYLE = (id: string, name: string, more = "") => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${more}</w:style>`;
const STYLES = (normal = "") => `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>${normal}</w:style>${STYLE("Heading1", "heading 1", '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>')}${STYLE("Quote", "Quote")}`;
const open = (body: string, normal = "") => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), STYLES(normal), true)));
const docXml = (s: Session) => strFromU8(unzipSync(writeDocx(s.model(), s.r.model.source!))["word/document.xml"]);
const paraXml = (xml: string, words: string) => (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(words)) ?? "";
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const paraOf = (s: Session, words: string) => s.state.doc.resolve(textPos(s, words)).parent;
const up = (s: Session, words: string) => { const $w = s.state.doc.resolve(textPos(s, words)), out: string[] = []; for (let d = 1; d < $w.depth; d++) out.push($w.node(d).type.name); return out.join(">"); };
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };

test("1: a second-level numbered paragraph made Heading 1 takes no indent, its change's earlier state none either", () => {
  for (const track of [false, true]) {
    const s = open(p(run1("Outer item"), NUM(0)) + p(run1("Nested X"), NUM(1)) + p(run1("Outer next"), NUM(0)) + p(run1("After")));
    assert.equal(up(s, "Nested X"), "bulletList>listItem>bulletList>listItem");
    s.track.on = track;
    s.editor.chain().setTextSelection(textPos(s, "Nested X") + 1).paraKind("h1").run();
    const x = paraOf(s, "Nested X"), what = track ? "tracked" : "untracked";
    assert.equal(x.type.name, "heading", what);
    assert.equal(up(s, "Nested X"), "", `${what}: out of every list`);
    assert.equal(x.attrs.indentLeft ?? null, null, `${what}: no indent of its own`);
    assert.doesNotMatch(paraXml(docXml(s), "Nested X"), /w:left="[1-9]/, `${what}: none written`);
    if (track) {
      const c = changes(s.state.doc).find((c) => c.kind === "pChange" && c.from === s.state.doc.resolve(textPos(s, "Nested X")).before());
      assert.ok(c, "its paragraph change");
      assert.equal(x.attrs.pChange.before.indentLeft ?? null, null, "none in its earlier state");
      bothWays(s, "Heading 1 on a second-level item");
    }
    reopensSame(s);
  }
});

test("2: a continuation taken out with its item, in a document with a first-line indent and space after of its own, keeps its look, and Track changes records nothing", () => {
  const normal = '<w:pPr><w:spacing w:after="160"/><w:ind w:firstLine="720"/></w:pPr>';
  for (const track of [false, true]) {
    const s = open(p(run1("Item A"), NUM(0)) + p(run1("Under A"), '<w:ind w:left="720" w:firstLine="0"/>') + p(run1("Item B"), NUM(0)) + p(run1("After")), normal);
    assert.equal(s.settings.indentFirst, 36, "the document's own first-line indent");
    assert.equal(up(s, "Under A"), "bulletList>listItem", "read as A's item's next paragraph");
    // (its look under A's number: an item's paragraph, lined up under the number's text: resolvePara "item")
    const was = { ...resolvePara({}, s.settings, "item"), indentLeft: LIST_INDENT };
    s.track.on = track;
    s.editor.chain().setTextSelection(textPos(s, "Item A") + 1).paraKind("bullet").run();
    const c = paraOf(s, "Under A"), what = track ? "tracked" : "untracked";
    assert.equal(up(s, "Under A"), "", `${what}: out with its item`);
    const now = resolvePara(c.attrs, s.settings, "body");
    for (const k of ["lineHeight", "spaceBefore", "spaceAfter", "indentLeft", "indentFirst"] as const) assert.ok(Math.abs(now[k] - was[k]) < 0.01, `${what}: its ${k} as it was: ${was[k]} → ${now[k]}`);
    assert.equal(now.indentFirst, 0, "no first-line indent");
    assert.equal(now.indentLeft, LIST_INDENT, "lined up where it was");
    assert.match(paraXml(docXml(s), "Under A"), /<w:ind w:left="720" w:firstLine="0"\/>/, `${what}: written out`);
    if (track) {
      assert.ok(!changes(s.state.doc).some((x) => x.kind === "pChange" && x.from === s.state.doc.resolve(textPos(s, "Under A")).before()), "no change of the continuation's");
      bothWays(s, "bullets off");
    }
    reopensSame(s);
  }
});

test("3: a continuation quoted, and a paragraph with an indent of its own quoted, start where they did", () => {
  const s = open(p(run1("Item A"), NUM(0)) + p(run1("Under A"), '<w:ind w:left="720"/>') + p(run1("Indented"), '<w:ind w:left="1440"/>') + p(run1("After")));
  s.editor.chain().setTextSelection(textPos(s, "Under A") + 1).paraKind("quote").run();
  assert.equal(up(s, "Under A"), "blockquote");
  assert.equal(paraOf(s, "Under A").attrs.indentLeft, 36, "its own indent, where it started (round 23's last check: a quote keeps a paragraph's own indent)");
  assert.match(paraXml(docXml(s), "Under A"), /<w:ind w:left="720"/, "written at 720, never 1440");
  assert.equal(up(s, "Item A"), "bulletList>listItem", "its item numbered as it was");
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Indented") + 1)));
  s.editor.chain().paraKind("quote").run();
  assert.equal(paraOf(s, "Indented").attrs.indentLeft, 72, "its own 72 pt, as it was");
  assert.match(paraXml(docXml(s), "Indented"), /<w:ind w:left="1440"/, "written at 1440, never 2160");
  reopensSame(s);
});
