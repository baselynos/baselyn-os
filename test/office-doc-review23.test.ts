// The review's seventeenth round. 1: Quote quotes, a plain paragraph and a bulleted one too (paraKind's steps each
// taken on the transaction as the one before left it, none cut short by another's answer). 2, 3 and 4 had one root:
// a word's marks were held against a base (the document's look or the code look), so a paragraph's style changing
// meant rewriting its words' marks. Word never does that: a paragraph style leaves direct run formatting alone. Now a
// word's marks are what was said of it, whatever the value, the same as a base too; drawing reads them against the
// paragraph's look; making a paragraph code or not changes its style alone. 2: Courier New 10 said of a word saves as
// that. 3: formatting a Reject gives back stays while a code change is pending. 4: making a paragraph code with Track
// changes on is one paragraph change, never refused for its words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decision } from "../src/office/doc/stories.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { changes } from "../src/office/doc/track.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const CODE = '<w:pStyle w:val="Code"/>';
const COURIER10 = '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="20"/>';
const STYLES = `<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="20"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/></w:style>`;
const open = (body: string) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), STYLES, true)));
const save = (s: Session) => unzipSync(writeDocx(s.model(), s.r.model.source!));
const docXml = (s: Session) => strFromU8(save(s)["word/document.xml"]);
const paraXml = (xml: string, words: string) => (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(words)) ?? "";
const runXml = (xml: string, words: string) => (xml.match(/<w:r\b(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g) ?? []).find((x) => x.includes(words)) ?? "";
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };
const look = (s: Session, words: string) => s.state.doc.nodeAt(textPos(s, words))!.marks.find((m) => m.type.name === "textStyle")?.attrs;

test("1: Quote quotes: a plain paragraph, a bulleted one (out of its list) and a heading", () => {
  for (const [what, body] of [["plain", p(run1("Words here"))], ["bulleted", p(run1("Words here"), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>')], ["heading", p(run1("Words here"), '<w:pStyle w:val="Heading1"/>')]] as const) {
    const s = open(body + p(run1("After")));
    const ok = s.editor.chain().setTextSelection(textPos(s, "Words") + 1).paraKind("quote").run();
    assert.equal(ok, true, `${what}: done`);
    const $p = s.state.doc.resolve(textPos(s, "Words"));
    const kinds: string[] = []; for (let d = 1; d <= $p.depth; d++) kinds.push($p.node(d).type.name);
    assert.deepEqual(kinds, ["blockquote", "paragraph"], `${what}: a quoted paragraph`);
    reopensSame(s);
  }
});

test("2: Courier New 10 said of a word in a code paragraph saves as Courier New 10, the word edited and the paragraph made code and back", () => {
  const s = open(p(run1("mono words", COURIER10), CODE) + p(run1("After")));
  assert.deepEqual([look(s, "mono")?.fontFamily, look(s, "mono")?.fontSize], ["Courier New", "10pt"]);
  s.dispatch(s.state.tr.insertText("X", textPos(s, "words")));
  s.editor.chain().setTextSelection(textPos(s, "mono") + 1).unsetCodeStyle().setCodeStyle().run();
  const run = runXml(docXml(s), "mono");
  assert.match(run, /<w:rFonts w:ascii="Courier New"[^>]*\/>/, "Courier New");
  assert.match(run, /<w:sz w:val="20"\/>/, "10 pt");
  assert.doesNotMatch(run, /Times New Roman|w:val="24"/, "never the document's");
  reopensSame(s);
});

test("3: a Reject that gives a word back its Courier New 10 keeps it, while the paragraph's change to Code is pending", () => {
  const body = p(run1("was mono", `<w:rPrChange ${REV(701)}><w:rPr>${COURIER10}</w:rPr></w:rPrChange>`), `${CODE}<w:pPrChange ${REV(702)}><w:pPr/></w:pPrChange>`) + p(run1("After"));
  const s = open(body);
  const fc = changes(s.state.doc).find((c) => c.kind === "formatChange")!;
  s.dispatch(decision(s.state, false, { ids: [fc.id] }, s.islands));
  assert.deepEqual([look(s, "was mono")?.fontFamily, look(s, "was mono")?.fontSize], ["Courier New", "10pt"], "given back");
  assert.deepEqual(changes(s.state.doc).map((c) => c.kind), ["pChange"], "the Code change still pending");
  assert.match(runXml(docXml(s), "was mono"), /<w:rFonts w:ascii="Courier New"[^>]*\/>[\s\S]*<w:sz w:val="20"\/>/, "written as given back");
  bothWays(s, "a pending Code change");
  reopensSame(s);
});

test("4: making a paragraph code with Track changes on is one paragraph change, its words as they were, never stopped", () => {
  const s = open(p(run1("red mono", `${COURIER10}<w:color w:val="C00000"/>`) + run1(" plain")) + p(run1("After")));
  const before = JSON.stringify(s.state.doc.firstChild!.content.toJSON());
  s.track.on = true;
  s.editor.chain().setTextSelection(textPos(s, "plain") + 1).setCodeStyle().run();
  assert.equal(s.refusals, 0, "not stopped");
  assert.equal(s.state.doc.firstChild!.attrs.codeStyle, true);
  assert.deepEqual(changes(s.state.doc).map((c) => c.kind), ["pChange"]);
  assert.equal(JSON.stringify(s.state.doc.firstChild!.content.toJSON()), before, "the words' own formatting untouched");
  bothWays(s, "made code");
  reopensSame(s);
});

test("a word's own formatting the same as the document's is what was said of it too: kept, written back, the paragraph unchanged in Word", () => {
  const s = open(p(run1("twelve", '<w:sz w:val="24"/>') + run1(" plain")) + p(run1("After")));
  assert.equal(look(s, "twelve")?.fontSize, "12pt", "explicit, though the document's size");
  assert.equal(look(s, "plain"), undefined);
  s.dispatch(s.state.tr.insertText("X", textPos(s, "plain") + 2));
  assert.match(runXml(docXml(s), "twelve"), /<w:sz w:val="24"\/>/);
  reopensSame(s);
  // an untouched paragraph goes back as the file had it, byte for byte
  const t = open(p(run1("untouched", '<w:sz w:val="24"/>')) + p(run1("Other")));
  t.dispatch(t.state.tr.insertText("Y", textPos(t, "Other")));
  assert.ok(docXml(t).includes(p(run1("untouched", '<w:sz w:val="24"/>'))), "byte for byte");
});
