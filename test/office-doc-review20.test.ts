// The review's fourteenth round. 1: a paragraph in the code style's look whose pPr says more than the code style (an
// indent, keep with next), as Reject gives one back, stays that paragraph with its pPr; only one that's the code style
// alone is a code block's line, in the editor as in the importer. 2: Ctrl+Enter keeps the look of the words typed after
// it. 3: a page or column break, or a symbol in its font, copied from another document comes along. 4: Ctrl+Enter in
// code puts the break at the cursor, the line it's in a paragraph in the code style's look, as it is in the file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { Slice } from "@tiptap/pm/model";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decision } from "../src/office/doc/stories.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { islandIds, stripForeign } from "../src/office/doc/extensions.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const NUM = (id: number, lvl = 0) => `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${id}"/></w:numPr>`;
const BR = '<w:r><w:br w:type="page"/></w:r>';
const STYLES = `<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/></w:style><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="SpecialHeading"><w:name w:val="Special Heading"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>`;
const A4 = `<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1300" w:bottom="1100" w:left="1700" w:header="600" w:footer="650" w:gutter="0"/>`;
const LETTER = `<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>`;
/** A file with these body blocks; numbering 1 and 3 decimal (one definition, two lists), 2 bullets. */
const file = (body: string) => zipOf((() => { const f = fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), STYLES, true); f["word/numbering.xml"] = f["word/numbering.xml"].replace("</w:numbering>", '<w:num w:numId="3"><w:abstractNumId w:val="0"/></w:num></w:numbering>'); return f; })());
const open = (body: string) => new Session(file(body));
const docXml = (s: Session) => strFromU8(unzipSync(writeDocx(s.model(), s.r.model.source!))["word/document.xml"]);
const bodyOf = (xml: string) => xml.replace(/^[\s\S]*?<w:body>/, "").replace(/<w:sectPr\b(?:(?!<w:sectPr\b)[\s\S])*<\/w:body>[\s\S]*$/, "");
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const paraXml = (xml: string, words: string) => (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(words)) ?? "";
/** Saved and opened again, the editor's document as it was (the sequence test's own comparison). */
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const sectsIn = (xml: string) => (bodyOf(xml).match(/<w:sectPr\b(?:(?!<\/w:sectPr>)[\s\S])*<\/w:sectPr>/g) ?? []);

const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };
const LEGAL = `<w:pgSz w:w="12240" w:h="20160"/><w:pgMar w:top="900" w:right="900" w:bottom="900" w:left="2000" w:header="500" w:footer="500" w:gutter="0"/>`;

const CODE = '<w:pStyle w:val="Code"/>';

test("1: a change from the code style with an indent and keep with next, rejected: a paragraph in the code style's look with that whole pPr, never a code block's line", () => {
  const s = open(p(run1("Some code words"), `<w:pPrChange ${REV(601)}><w:pPr>${CODE}<w:keepNext/><w:ind w:left="720"/></w:pPr></w:pPrChange>`) + p(run1("After")));
  bothWays(s, "back to Code with more");
  s.dispatch(decision(s.state, false, {}, s.islands));
  const n = s.state.doc.firstChild!;
  assert.equal(n.type.name, "paragraph");
  assert.equal(n.attrs.codeStyle, true);
  assert.match(paraXml(docXml(s), "Some code words"), /<w:pPr><w:pStyle w:val="Code"\/><w:keepNext\/><w:ind w:left="720"\/><\/w:pPr>/, "the earlier pPr whole");
  reopensSame(s);
  // (the code style alone: a paragraph in it too, as the importer reads every one since review round 15)
  const t = open(p(run1("Plain code"), `<w:pPrChange ${REV(602)}><w:pPr>${CODE}</w:pPr></w:pPrChange>`) + p(run1("After")));
  t.dispatch(decision(t.state, false, {}, t.islands));
  assert.equal(t.state.doc.firstChild!.type.name, "paragraph");
  assert.equal(t.state.doc.firstChild!.attrs.codeStyle, true);
  reopensSame(t);
  // (and one opened that way from the file is the same paragraph)
  const u = open(p(run1("Opened code"), `${CODE}<w:keepNext/>`) + p(run1("After")));
  assert.equal(u.state.doc.firstChild!.type.name, "paragraph");
  assert.equal(u.state.doc.firstChild!.attrs.codeStyle, true);
});

test("2: Ctrl+Enter keeps the look of the words typed after it, with Track changes on and off", () => {
  for (const track of [false, true]) {
    const s = open(p(run1("AB", ) .replace("<w:r>", "<w:r><w:rPr><w:b/></w:rPr>")) + p(run1("After")));
    s.track.on = track;
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "AB") + 1)));
    s.editor.commands.setPageBreak();
    s.dispatch(s.state.tr.insertText("Qz"));
    let x: readonly { type: { name: string } }[] = [];
    s.state.doc.descendants((n) => { if (n.isText && n.text!.includes("Qz")) x = n.marks; return true; });
    assert.ok(x.some((m) => m.type.name === "bold"), `${track ? "tracked" : "untracked"}: typed bold, as the words round it`);
    if (track) bothWays(s, "a break and words after it");
  }
});

test("3: a page break, a column break and a symbol in its font copied from another document come along", () => {
  const other = open(p(run1("A") + BR + run1("B") + '<w:r><w:br w:type="column"/></w:r>' + run1("C") + '<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>' + run1("D")) + p(run1("Other end")));
  const s = open(p(run1("Into here")) + p(run1("After")));
  const from = textPos(other, "A"), to = textPos(other, "D") + 1;
  // (as a paste from another document arrives: read in this editor's own schema, then stripped)
  const slice = stripForeign(Slice.fromJSON(s.editor.schema, other.state.doc.slice(from, to).toJSON()), s.tag, islandIds(s.state.doc));
  let kinds: string[] = [];
  slice.content.descendants((n) => { if (n.type.name === "island") kinds.push(`${n.attrs.kind}:${n.attrs.label}`); return true; });
  assert.deepEqual(kinds, ["break:Page break", "break:Column break", "symbol:Symbol"]);
  s.dispatch(s.state.tr.replace(textPos(s, "here") + 4, textPos(s, "here") + 4, slice));
  const xml = paraXml(docXml(s), "Into here");
  assert.match(xml, /<w:br w:type="page"\/>[\s\S]*<w:br w:type="column"\/>[\s\S]*<w:sym w:font="Wingdings" w:char="F0FC"\/>/);
  reopensSame(s);
});

test("4: Ctrl+Enter in code puts the break at the cursor, in its paragraph, and with Track changes on only the break is a change", () => {
  for (const track of [false, true]) {
    const s = open(p(run1("line one"), CODE) + p(run1("line two"), CODE) + p(run1("line three"), CODE) + p(run1("After")));
    assert.deepEqual(s.state.doc.content.content.slice(0, 3).map((n) => `${n.type.name}:${!!n.attrs.codeStyle}`), ["paragraph:true", "paragraph:true", "paragraph:true"], "Word's paragraphs, each in the code style");
    s.track.on = track;
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "two"))));
    s.editor.commands.setPageBreak();
    assert.deepEqual(s.state.doc.content.content.slice(0, 3).map((n) => `${n.type.name}:${n.textContent}`), ["paragraph:line one", "paragraph:line two", "paragraph:line three"]);
    const xml = docXml(s), para = paraXml(xml, "two");
    assert.match(para, /<w:pStyle w:val="Code"\/>[\s\S]*line [\s\S]*<w:br w:type="page"\/>[\s\S]*two/, "the break at the cursor, in the Code paragraph");
    if (track) {
      assert.equal((xml.match(/<w:ins /g) ?? []).length, 1, "the break is the one change");
      bothWays(s, "a break in code");
    }
    reopensSame(s);
  }
});

// ── the Word reader reads XML as the shared reader does ──
import { readdirSync, readFileSync } from "node:fs";
import { parseXml, type X } from "../src/office/xml.ts";
import { parseAt, readXml } from "../src/office/doc/ooxml.ts";
const plainTree = (x: X | string): unknown => (typeof x === "string" ? x : { tag: x.tag, attrs: x.attrs, kids: x.kids.map(plainTree) });

test("the Word reader reads every part of Word's own files as the shared reader does: the same tree, white space, line ends and attribute values", () => {
  const dir = new URL("./fixtures/office/doc/", import.meta.url);
  let parts = 0;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".docx"))) {
    const zip = unzipSync(new Uint8Array(readFileSync(new URL(f, dir))));
    for (const [name, bytes] of Object.entries(zip)) {
      if (!/\.(xml|rels)$/.test(name)) continue;
      const text = readXml(bytes);
      assert.deepEqual(plainTree(parseAt(text)), plainTree(parseXml(text)), `${f} ${name}`);
      parts++;
    }
  }
  assert.ok(parts > 20);
  // (line ends and attribute values as XML reads them, from a file written with CR LF and tabs in a value)
  const crlf = '<w:document xmlns:w="w">\r\n  <w:body>\r\n    <w:p w:x="a\tb\r\nc"><w:r><w:t xml:space="preserve">one\r\ntwo\rthree</w:t></w:r></w:p>\r\n  </w:body>\r\n</w:document>';
  assert.deepEqual(plainTree(parseAt(crlf)), plainTree(parseXml(crlf)));
  const p = (parseAt(crlf).kids[0] as X).kids[0] as X;
  assert.equal(p.attrs["w:x"], "a b c", "a value's tab and line end each a space, as §3.3.3 reads it");
  assert.equal(((p.kids[0] as X).kids[0] as X).kids[0], "one\ntwo\nthree", "line ends as line feeds");
  // (and a no-break space is words, never XML's white space)
  const nbsp = '<w:r xmlns:w="w"><w:t> </w:t></w:r>';
  assert.deepEqual(plainTree(parseAt(nbsp)), plainTree(parseXml(nbsp)));
});
