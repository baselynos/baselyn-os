// The review's sixteenth round, all of it about code since round 15 made Word's code paragraphs in a code style.
// 1 (and 7): Word has no inline code mark, so in a Word document nothing makes one (Mod-E, backticks, a command), and one
// that comes in is the font it stands for: no comment, run or tracked change is pushed off words by it, and words put
// in with it are tracked. 2: a paragraph change's earlier pPr holds the style as it was before the change, code or not.
// 3: code over a quote of several paragraphs is one transaction with one mapping. 4: every paragraph-kind command sets
// the code style as its kind says, in one place (paraKind). 5: code paragraphs export to Markdown through the same walk
// as any paragraph: a page break, a field's words and a note's number kept. 6: a code paragraph's words keep what's said
// of them (since round 17, whatever its value). 8: code in a note is the Code style's size, not shrunk twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decision } from "../src/office/doc/stories.ts";
import { crossCheck, decidedInXml } from "../src/office/doc/crosscheck.ts";
import { changes } from "../src/office/doc/track.ts";
import { docEditor } from "../src/office/doc/extensions.ts";
import { toMarkdown } from "../src/office/doc/markdown.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const CODE = '<w:pStyle w:val="Code"/>', QUOTE = '<w:pStyle w:val="Quote"/>';
const STYLES = `<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="20"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>`;
const open = (body: string, notes?: (k: { story: string }) => string) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : notes ? notes(k) : p(run1(`In ${k.story}`))), STYLES, true)));
const save = (s: Session) => unzipSync(writeDocx(s.model(), s.r.model.source!));
const docXml = (s: Session) => strFromU8(save(s)["word/document.xml"]);
const paraXml = (xml: string, words: string) => (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(words)) ?? "";
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };
const markNames = (s: Session, words: string) => { const at = textPos(s, words); return s.state.doc.nodeAt(at)!.marks.map((m) => m.type.name).sort(); };

test("1: inline code is never made in a Word document: a comment, a run's look and a tracked change stay on the words; code that comes in is its font, and tracked", () => {
  const s = open(p(run1("Plain words")) + p(run1("After")));
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Plain"), textPos(s, "Plain") + 5)));
  s.editor.commands.setMark("comment", { id: "c1" });
  const before = markNames(s, "Plain");
  assert.ok(before.includes("comment"), "commented");
  assert.equal(s.editor.commands.toggleCode(), false, "Mod-E's command does nothing in a Word document");
  assert.deepEqual(markNames(s, "Plain"), before, "the comment stays");
  // code that comes in (a command, a paste from a web page) is Courier New, a font; with Track changes on, tracked
  const t = open(p(run1("Plain words")) + p(run1("After")));
  t.track.on = true;
  t.editor.chain().setTextSelection(textPos(t, "After") + 5).insertContent({ type: "text", text: "x()", marks: [{ type: "code" }] }).run();
  const names = markNames(t, "x()");
  assert.ok(!names.includes("code"), "no code mark");
  assert.ok(names.includes("insertion"), "tracked");
  assert.equal(t.state.doc.nodeAt(textPos(t, "x()"))!.marks.find((m) => m.type.name === "textStyle")?.attrs.fontFamily, "Courier New");
  bothWays(t, "code that came in");
  reopensSame(t);
  // a Markdown document keeps inline code
  const md = new Editor({ element: null, extensions: docEditor({ author: () => "", on: () => false }, { word: false }), content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "abc" }] }] } });
  md.chain().setTextSelection({ from: 1, to: 4 }).toggleCode().run();
  assert.ok(md.state.doc.firstChild!.firstChild!.marks.some((m) => m.type.name === "code"), "Markdown's code span");
  md.destroy();
});

test("2: Normal, made code, then made a paragraph again with Track changes on: the change's earlier pPr is the code style, and Reject gives Code both ways", () => {
  // (a paragraph with a pPr of its own, keep with next: the earlier pPr starts from it)
  const s = open(p(run1("Some words"), "<w:keepNext/>") + p(run1("After")));
  s.editor.chain().setTextSelection(textPos(s, "Some") + 1).setCodeStyle().run();
  s.track.on = true;
  s.editor.chain().setTextSelection(textPos(s, "Some") + 1).unsetCodeStyle().run();
  assert.deepEqual(changes(s.state.doc).map((c) => c.kind), ["pChange"]);
  const files = save(s), xml = strFromU8(files["word/document.xml"]);
  assert.match(paraXml(xml, "Some words"), /<w:pPrChange [^>]*><w:pPr><w:pStyle w:val="Code"\/><w:keepNext\/>/, "the earlier pPr in Code, the rest of it as it was");
  assert.match(paraXml(strFromU8(decidedInXml(files, s.r.model.source!.main, false)["word/document.xml"]), "Some words"), /<w:pStyle w:val="Code"\/>/, "Word's Reject: Code");
  bothWays(s, "made a paragraph again");
  s.dispatch(decision(s.state, false, {}, s.islands));
  assert.equal(s.state.doc.firstChild!.attrs.codeStyle, true, "the editor's Reject: Code");
  reopensSame(s);
});

test("3: code over a quote of two paragraphs: one transaction, the quote gone and both paragraphs code", () => {
  for (const how of ["chain", "kind"] as const) {
    const s = open(p(run1("First quoted"), QUOTE) + p(run1("Second quoted"), QUOTE) + p(run1("After")));
    assert.equal(s.state.doc.firstChild!.type.name, "blockquote");
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "First"), textPos(s, "Second") + 3)));
    if (how === "chain") s.editor.chain().toggleBlockquote().setCodeStyle().run();
    else s.editor.chain().paraKind("code").run();
    assert.deepEqual(s.state.doc.content.content.slice(0, 2).map((n) => `${n.type.name}:${n.attrs.codeStyle}`), ["paragraph:true", "paragraph:true"], how);
    reopensSame(s);
  }
});

test("4: every paragraph kind sets the code style as it says: a quote, a list, a heading and Normal are never code", () => {
  for (const kind of ["quote", "bullet", "ordered", "h2", "p"] as const) {
    const s = open(p(run1("Code words"), CODE) + p(run1("After")));
    assert.equal(s.state.doc.firstChild!.attrs.codeStyle, true);
    s.editor.chain().setTextSelection(textPos(s, "Code") + 1).paraKind(kind).run();
    let code = false; s.state.doc.descendants((n) => { if (n.textContent === "Code words" && n.isTextblock && n.attrs.codeStyle) code = true; return true; });
    assert.equal(code, false, `${kind}: not code`);
    assert.doesNotMatch(paraXml(docXml(s), "Code words"), /<w:pStyle w:val="Code"\/>/, `${kind}: not written in Code`);
    reopensSame(s);
  }
  // and code is code, out of a list too
  const t = open(p(run1("Listed"), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>') + p(run1("After")));
  t.editor.chain().setTextSelection(textPos(t, "Listed") + 1).paraKind("code").run();
  let code = false; t.state.doc.descendants((n) => { if (n.textContent === "Listed" && n.isTextblock && n.attrs.codeStyle) code = true; return true; });
  assert.ok(code);
});

test("5: code paragraphs go to Markdown through the same walk as any paragraph: a page break, a field's words and a note's number kept", () => {
  const field = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run1("7")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const s = open(p(run1("a = ") + field, CODE) + p(run1("b") + '<w:r><w:br w:type="page"/></w:r>' + run1("c") + '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>', CODE) + p(run1("After")));
  const md = toMarkdown(s.editor.getJSON() as PNode, { notes: s.notes, source: s.r.model.source });
  assert.match(md, /^```\na = 7\nb\n```\n\n<!-- pagebreak -->\n\n```\nc\[\^1\]\n```\n\nAfter/, md);
});

test("6: a code paragraph's words keep what's said of them: Times New Roman 12 and Courier New 10 both stay their own (round 17: never read against a base)", () => {
  const s = open(p(run1("serif", '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/>') + run1(" mono", '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="20"/>'), CODE) + p(run1("After")));
  const ts = (w: string) => s.state.doc.nodeAt(textPos(s, w))!.marks.find((m) => m.type.name === "textStyle")?.attrs;
  assert.deepEqual([s.settings.font, s.settings.size], ["Times New Roman", 12]);
  assert.deepEqual([ts("serif")?.fontFamily, ts("serif")?.fontSize], ["Times New Roman", "12pt"], "said of the words: kept");
  assert.deepEqual([ts("mono")?.fontFamily, ts("mono")?.fontSize], ["Courier New", "10pt"], "said of the words: kept, whatever the look");
  reopensSame(s);
});

test("8: code in a footnote is the Code style's size, as in the text, never shrunk twice", async () => {
  const s = open(p(run1("Text") + '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>') + p(run1("After")), (k) => (k.story === "footnote" ? p(run1("noted code"), CODE) : p(run1(`In ${k.story}`))));
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const d = await pdfjs.getDocument({ data: (await exportPdf(s.model())).bytes.slice(), verbosity: 0 }).promise;
  let size = 0;
  for (const i of (await (await d.getPage(1)).getTextContent()).items as any[]) if (String(i.str).includes("noted")) size = Math.abs(i.transform[3]);
  assert.equal(s.settings.size, 12);
  assert.equal(size, 10, "the Code style's 10 pt");
});
