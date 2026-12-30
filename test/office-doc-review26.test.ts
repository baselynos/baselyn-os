// The review's twentieth round, all in paraKind's handling of the paragraphs round a kind. 1: lists are put on and
// taken off by hand too (never the core's toggleList, whose fallback is clearNodes): a quoted paragraph with a pending
// inserted mark and a Normal one bulleted keep every attribute of their own. 2: the writer judges a quote by the pPr
// it writes, so a Heading 1 made Quote and rejected keeps its exact spacing. 3: a paragraph in a quote style is a quote,
// an outline level notwithstanding, and the quote normaliser touches only what an edit reached, never a paragraph
// nobody edited. 4: no loop stops at a fixed count: 120 quoted paragraphs made Normal, 120 list items made Heading 1.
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

const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const QUOTE = '<w:pStyle w:val="Quote"/>', H1 = '<w:pStyle w:val="Heading1"/>', NUM = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
const STYLES = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/></w:style>`;
const open = (body: string) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), STYLES, true)));
const docXml = (s: Session) => strFromU8(unzipSync(writeDocx(s.model(), s.r.model.source!))["word/document.xml"]);
const paraXml = (xml: string, words: string) => (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(words)) ?? "";
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };
const own = (n: { attrs: Record<string, any> }) => JSON.stringify([n.attrs.wid, n.attrs.pIns?.id ?? null, n.attrs.pMark?.id ?? null, n.attrs.sect ? "sect" : null]);

test("1: a quoted paragraph with a pending inserted mark and a Normal one, bulleted: both list items, every attribute of their own kept", () => {
  for (const kind of ["bullet", "ordered"] as const) {
    const s = open(p(run1("Quoted words"), `${QUOTE}<w:rPr><w:ins ${REV(901)}/><w:b/><w:rPrChange ${REV(902)}><w:rPr/></w:rPrChange></w:rPr>`) + p(run1("Normal words")) + p(run1("After")));
    const at = (w: string) => s.state.doc.resolve(textPos(s, w)).parent;
    const before = [own(at("Quoted")), own(at("Normal"))];
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Quoted") + 1, textPos(s, "Normal") + 2)));
    s.editor.chain().paraKind(kind).run();
    assert.deepEqual([own(at("Quoted")), own(at("Normal"))], before, `${kind}: their own kept`);
    for (const w of ["Quoted", "Normal"]) { const $p = s.state.doc.resolve(textPos(s, w)); assert.equal($p.node($p.depth - 1).type.name, "listItem", `${kind}: ${w} a list item`); }
    bothWays(s, kind);
    reopensSame(s);
  }
});

test("2: a Heading 1 made Quote, rejected: the heading back with its exact spacing, as the pPr written says", () => {
  const s = open(p(run1("Head words"), `${QUOTE}<w:pPrChange ${REV(911)}><w:pPr>${H1}<w:spacing w:line="480" w:lineRule="exact"/></w:pPr></w:pPrChange>`) + p(run1("After")));
  s.dispatch(decision(s.state, false, {}, s.islands));
  assert.equal(s.state.doc.resolve(textPos(s, "Head")).parent.type.name, "heading");
  const para = paraXml(docXml(s), "Head words");
  assert.match(para, /<w:spacing w:line="480" w:lineRule="exact"\/>/, "24 pt exact, as rejected");
  assert.doesNotMatch(para, /w:lineRule="auto"/);
  reopensSame(s);
});

test("3: a Quote paragraph with an outline level is a quote, and an edit elsewhere leaves it exactly as the file has it", () => {
  const q = p(run1("Quoted with a level"), `${QUOTE}<w:outlineLvl w:val="0"/>`);
  const s = open(q + p(run1("Other words")) + p(run1("After")));
  assert.equal(s.state.doc.firstChild!.type.name, "blockquote");
  assert.equal(s.state.doc.firstChild!.firstChild!.type.name, "paragraph", "a quote, not a heading");
  s.dispatch(s.state.tr.insertText("X", textPos(s, "Other")));
  assert.ok(docXml(s).includes(q), "written back byte for byte");
  reopensSame(s);
});

test("4: 120 quoted paragraphs made Normal and 120 list items made Heading 1, each paragraph's own kept, nothing left behind", () => {
  const many = (pPr: string) => Array.from({ length: 120 }, (_, i) => p(run1(`Line ${i}`), pPr)).join("") + p(run1("After"));
  for (const [what, pPr, kind, check] of [["quoted", QUOTE, "p", (s: Session) => { let q = 0; s.state.doc.descendants((n) => { if (n.type.name === "blockquote") q++; return true; }); return q === 0; }], ["listed", NUM, "h1", (s: Session) => { let h = 0; s.state.doc.descendants((n) => { if (n.type.name === "heading") h++; return !n.isTextblock; }); return h === 120; }]] as const) {
    const s = open(many(pPr));
    const wids = () => { const out: string[] = []; s.state.doc.descendants((n) => { if (n.isTextblock) { out.push(String(n.attrs.wid)); return false; } return true; }); return out; };
    const before = wids();
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Line 0") + 1, textPos(s, "Line 119") + 2)));
    assert.doesNotThrow(() => s.editor.chain().paraKind(kind).run(), what);
    assert.ok(check(s), `${what}: every one of them`);
    assert.deepEqual(wids(), before, `${what}: each paragraph's key kept`);
    reopensSame(s);
  }
  // and 120 paragraphs bulleted and unbulleted, each its own kept
  const t = open(many(""));
  t.dispatch(t.state.tr.setSelection(TextSelection.create(t.state.doc, textPos(t, "Line 0") + 1, textPos(t, "Line 119") + 2)));
  t.editor.chain().paraKind("bullet").run();
  let items = 0; t.state.doc.descendants((n) => { if (n.type.name === "listItem") items++; return true; });
  assert.equal(items, 120);
  t.dispatch(t.state.tr.setSelection(TextSelection.create(t.state.doc, textPos(t, "Line 0") + 1, textPos(t, "Line 119") + 2)));
  t.editor.chain().paraKind("bullet").run();
  items = 0; t.state.doc.descendants((n) => { if (n.type.name === "listItem") items++; return true; });
  assert.equal(items, 0, "taken off again");
  reopensSame(t);
});
