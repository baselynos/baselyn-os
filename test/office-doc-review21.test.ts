// The review's fifteenth round. All five findings came from one design: Word's paragraphs in a code style turned into
// the editor's code block (one node, a line per paragraph) and back. Word has no code blocks, only paragraphs with a
// style, so now every paragraph from a Word file stays a paragraph, whatever its style, drawn in the code look from its
// style (`codeStyle`); the code block is Markdown's (extensions.ts WordCode). 1: a code paragraph's own indent and
// alignment stay. 2: Ctrl+Enter in code is one edit Undo takes back, after the typing before it. 3: a paragraph keeps
// its own code style (Source Code), Rejected too. 4: Ctrl+Enter over a selection in code replaces it. 5: Ctrl+Enter at
// the start of an empty first line of code puts in the break and nothing else, Track changes on too.
// Typing and deciding go through the editor's own plugins (a headless editor: office-doc-sequences.ts Session).
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decision } from "../src/office/doc/stories.ts";
import { crossCheck, decidedInXml } from "../src/office/doc/crosscheck.ts";
import { changes } from "../src/office/doc/track.ts";
import { toMarkdown } from "../src/office/doc/markdown.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Editor } from "@tiptap/core";
import { docEditor } from "../src/office/doc/extensions.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const SRC = '<w:pStyle w:val="SourceCode"/>';
const STYLES = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="SourceCode"><w:name w:val="Source Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/></w:rPr></w:style>`;
const open = (body: string) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), STYLES, true)));
const save = (s: Session) => unzipSync(writeDocx(s.model(), s.r.model.source!));
const docXml = (s: Session) => strFromU8(save(s)["word/document.xml"]);
const paraXml = (xml: string, words: string) => (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(words)) ?? "";
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };
const bodyText = (files: Record<string, Uint8Array>) => [...strFromU8(files["word/document.xml"]).matchAll(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g)].map((m) => [...m[0].matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(""));

test("1: a code paragraph's own indent and alignment stay through typing beside it and a line break taken out", () => {
  // an empty Source Code paragraph indented half an inch, then typing in the next one
  const s = open(p("", `${SRC}<w:ind w:left="720"/>`) + p(run1("next"), SRC) + p(run1("After")));
  s.dispatch(s.state.tr.insertText("X", textPos(s, "next")));
  const first = s.state.doc.firstChild!;
  assert.equal(first.type.name, "paragraph", "a paragraph still");
  assert.equal(first.attrs.codeStyle, true, "in the code look");
  assert.equal(first.attrs.indentLeft, 36, "its indent kept");
  assert.match(docXml(s), /<w:p><w:pPr><w:pStyle w:val="SourceCode"\/><w:ind w:left="720"\/><\/w:pPr><\/w:p>/, "written back as it was");
  reopensSame(s);
  // a code paragraph with a line break in it, centred, then the break taken out
  const t = open(p(run1("one") + "<w:r><w:br/></w:r>" + run1("two"), SRC) + p(run1("After")));
  t.editor.chain().setTextSelection(textPos(t, "one") + 1).setPara({ textAlign: "center" }).run();
  const br = textPos(t, "one") + 3;
  t.dispatch(t.state.tr.delete(br, br + 1));
  assert.equal(t.state.doc.firstChild!.type.name, "paragraph");
  assert.equal(t.state.doc.firstChild!.attrs.textAlign, "center", "still centred");
  assert.match(paraXml(docXml(t), "two"), /<w:jc w:val="center"\/>/);
  reopensSame(t);
});

test("2: Ctrl+Enter in code is an edit like any other: Undo takes it back, then the typing before it, and nothing is left", () => {
  const s = open(p(run1("line one"), SRC) + p(run1("line two"), SRC) + p(run1("After")));
  const was = s.state.doc;
  s.dispatch(s.state.tr.insertText("X", textPos(s, "two")));
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "two"))));
  s.editor.commands.setPageBreak();
  for (let i = 0; i < 4 && !s.state.doc.eq(was); i++) s.editor.commands.undo();
  assert.ok(s.state.doc.eq(was), "Undo gives back the document as it was, the X gone too");
});

test("3: a paragraph keeps its own code style (Source Code, never the OS's Code), with a break put in and Reject all too", () => {
  const s = open(p(run1("line one"), SRC) + p(run1("line two"), SRC) + p(run1("After")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "two"))));
  s.editor.commands.setPageBreak();
  assert.equal(s.refusals, 0);
  const files = save(s), xml = strFromU8(files["word/document.xml"]);
  assert.match(paraXml(xml, "two"), /<w:pStyle w:val="SourceCode"\/>/, "its own style");
  assert.doesNotMatch(xml, /<w:pStyle w:val="Code"\/>/, "never the OS's");
  const rejected = strFromU8(decidedInXml(files, s.r.model.source!.main, false)["word/document.xml"]);
  assert.match(paraXml(rejected, "two"), /<w:pStyle w:val="SourceCode"\/>/, "Reject all leaves it in its own style");
  bothWays(s, "a break in Source Code");
  s.dispatch(decision(s.state, false, {}, s.islands));
  assert.match(paraXml(docXml(s), "two"), /<w:pStyle w:val="SourceCode"\/>/);
  reopensSame(s);
});

test("4: Ctrl+Enter over a selection in code replaces the selection with the break", () => {
  for (const track of [false, true]) {
    const s = open(p(run1("keep GONE keep"), SRC) + p(run1("After")));
    s.track.on = track;
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "GONE"), textPos(s, "GONE") + 4)));
    s.editor.commands.setPageBreak();
    const first = s.state.doc.firstChild!;
    const live = (n: typeof first) => { const out: string[] = []; n.forEach((c) => { if (!c.marks.some((m) => m.type.name === "deletion")) out.push(c.isText ? c.text! : c.attrs.kind === "break" ? "[break]" : "?"); }); return out.join(""); };
    assert.equal(live(first), "keep [break] keep", `${track ? "tracked" : "untracked"}: the selection replaced`);
    if (track) bothWays(s, "a break over a selection in code");
    reopensSame(s);
  }
});

test("5: Ctrl+Enter at the start of an empty first line of code puts in the break and nothing else, with Track changes on too", () => {
  for (const track of [false, true]) {
    const s = open(p("", SRC) + p(run1("abc"), SRC) + p(run1("After")));
    const blocks = s.state.doc.childCount;
    s.track.on = track;
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, 1)));
    s.editor.commands.setPageBreak();
    assert.equal(s.refusals, 0, "not stopped");
    assert.equal(s.state.doc.childCount, blocks, "no lines added");
    assert.deepEqual(bodyText(save(s)).slice(0, 3), ["", "abc", "After"]);
    if (track) {
      assert.deepEqual(changes(s.state.doc).map((c) => c.kind), ["insertion"], "the break the one change");
      bothWays(s, "a break on an empty code line");
    }
    reopensSame(s);
  }
});

test("Word's code paragraphs export to Markdown as one fenced block, and a Markdown document's code block stays one", () => {
  const s = open(p(run1("let a = 1;"), SRC) + p(run1("a++;"), SRC) + p(run1("After")));
  assert.match(toMarkdown(s.editor.getJSON() as PNode), /^```\nlet a = 1;\na\+\+;\n```\n\nAfter/);
  // making a paragraph code is a style change, tracked as one: Reject all gives the paragraph back as it was
  const t = open(p(run1("plain words")) + p(run1("After")));
  t.track.on = true;
  t.editor.chain().setTextSelection(textPos(t, "plain") + 1).toggleCodeStyle().run();
  assert.equal(t.state.doc.firstChild!.attrs.codeStyle, true);
  assert.deepEqual(changes(t.state.doc).map((c) => c.kind), ["pChange"]);
  assert.match(paraXml(docXml(t), "plain words"), /<w:pStyle w:val="Code"\/>[\s\S]*<w:pPrChange /, "the Code style, the earlier pPr remembered");
  bothWays(t, "made code");
  t.dispatch(decision(t.state, false, {}, t.islands));
  assert.equal(t.state.doc.firstChild!.attrs.codeStyle, null, "Reject: a paragraph again");
  assert.doesNotMatch(paraXml(docXml(t), "plain words"), /pStyle/);
  reopensSame(t);
  // a code block that comes into a Word document (a web page's code, a command) is the code paragraphs it stands for
  const u = open(p(run1("Top")) + p(run1("After")));
  u.editor.chain().setTextSelection(textPos(u, "Top") + 3).insertContent({ type: "codeBlock", content: [{ type: "text", text: "x = 1\ny = 2" }] }).run();
  assert.deepEqual(u.state.doc.content.content.slice(0, 3).map((n) => `${n.type.name}:${n.textContent}:${!!n.attrs.codeStyle}`), ["paragraph:Top:false", "paragraph:x = 1:true", "paragraph:y = 2:true"]);
  reopensSame(u);
  // a Markdown document keeps its code block (docEditor word: false)
  const md = new Editor({ element: null, extensions: docEditor({ author: () => "", on: () => false }, { word: false }), content: { type: "doc", content: [{ type: "codeBlock", content: [{ type: "text", text: "a\nb" }] }, { type: "paragraph" }] } });
  md.commands.command(({ tr }) => { tr.insertText("z", 3); return true; });
  assert.equal(md.state.doc.firstChild!.type.name, "codeBlock");
  md.destroy();
});
