// The review's eighteenth round. 1: a paragraph-kind command looks at every paragraph the selection reaches, never only
// the first: a paragraph and a heading made Normal are both Normal, quoted both quoted, made code both code. 2: applying
// a heading, like any paragraph style, never touches the words' own formatting (Word keeps direct formatting when a
// style is applied): the heading's look is its style's, drawn from the paragraph, and what's said of a word in a heading
// stays, read from the file and written back; with Track changes on, a heading made is one paragraph change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { changes } from "../src/office/doc/track.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const run1 = (t: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const H1 = '<w:pStyle w:val="Heading1"/>';
const STYLES = `<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/></w:style>`;
const open = (body: string) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), STYLES, true)));
const save = (s: Session) => unzipSync(writeDocx(s.model(), s.r.model.source!));
const runXml = (xml: string, words: string) => (xml.match(/<w:r\b(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g) ?? []).find((x) => x.includes(words)) ?? "";
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };
const kinds = (s: Session, words: string[]) => words.map((w) => { const $p = s.state.doc.resolve(textPos(s, w)); const up: string[] = []; for (let d = 1; d <= $p.depth; d++) up.push($p.node(d).type.name + ($p.node(d).attrs.codeStyle ? "+code" : "")); return up.join(">"); });

test("1: a paragraph and a heading after it, made Normal, quoted or made code: both of them, every time", () => {
  for (const [kind, want] of [["p", "paragraph"], ["quote", "blockquote>paragraph"], ["code", "paragraph+code"]] as const) {
    const s = open(p(run1("Plain one")) + p(run1("Head two"), H1) + p(run1("After")));
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Plain") + 1, textPos(s, "Head") + 2)));
    const ok = s.editor.chain().paraKind(kind).run();
    assert.equal(ok, true, `${kind}: done`);
    assert.deepEqual(kinds(s, ["Plain", "Head"]), [want, want], kind);
    reopensSame(s);
  }
});

test("2: a heading applied keeps its words' own formatting, with Track changes on one paragraph change and never stopped; read and written back as said", () => {
  for (const track of [false, true]) {
    const s = open(p(run1("big bold", '<w:b/><w:sz w:val="28"/>') + run1(" plain")) + p(run1("After")));
    const words = JSON.stringify(s.state.doc.firstChild!.content.toJSON());
    s.track.on = track;
    s.editor.chain().setTextSelection(textPos(s, "plain") + 1).paraKind("h1").run();
    assert.equal(s.refusals, 0, `${track ? "tracked" : "untracked"}: not stopped`);
    assert.equal(s.state.doc.firstChild!.type.name, "heading");
    assert.equal(JSON.stringify(s.state.doc.firstChild!.content.toJSON()), words, "the words as they were");
    if (track) { assert.deepEqual(changes(s.state.doc).map((c) => c.kind), ["pChange"]); bothWays(s, "a heading made"); }
    assert.match(runXml(strFromU8(save(s)["word/document.xml"]), "big bold"), /<w:b\/>[\s\S]*<w:sz w:val="28"\/>/, "written back as said");
    reopensSame(s);
  }
  // a heading in the file whose words say a size of their own: kept, as Word shows it
  const t = open(p(run1("Own size", '<w:sz w:val="20"/>'), H1) + p(run1("After")));
  assert.equal(t.state.doc.nodeAt(textPos(t, "Own"))!.marks.find((m) => m.type.name === "textStyle")?.attrs.fontSize, "10pt");
  reopensSame(t);
});
