// The review's thirteenth round. Five of its seven findings came from the editor holding a paragraph with page breaks
// in it as several blocks (pieces), as most of round twelve's did: a page break is now an inline piece of its
// paragraph (extensions.ts PageBreak), so the paragraph is one node with one mark, one set of properties and one
// change, by construction. The other two: the code style's look follows the restored pPr in the one step that makes a
// paragraph a heading or a list item again, and a paragraph under the number before is told by its whole indent.
// Typing, pasting and deciding go through the editor's own plugins (a headless editor: office-doc-sequences.ts Session).
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decideXml, decision } from "../src/office/doc/stories.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { insertBreak } from "../src/office/doc/doc-ops.ts";
import { listAt } from "../src/office/doc/track.ts";
import { clipOf } from "../src/office/doc/clipboard.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { toText } from "../src/office/doc/markdown.ts";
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

test("1: a paragraph starting with its page break, its change rejected: the earlier pPr comes back whole, keep with next too, one paragraph", () => {
  const s = open(p(BR + run1("Words after"), `<w:jc w:val="center"/><w:pPrChange ${REV(501)}><w:pPr><w:keepNext/></w:pPr></w:pPrChange>`) + p(run1("Next")));
  bothWays(s, "a paragraph starting with its break");
  s.dispatch(decision(s.state, false, {}, s.islands));
  const para = paraXml(docXml(s), "Words after");
  assert.match(para, /<w:pPr><w:keepNext\/><\/w:pPr><w:r><w:br w:type="page"\/><\/w:r>/, "keep with next, and the break in the paragraph");
  assert.doesNotMatch(para, /<w:jc /);
  reopensSame(s);
});

test("2: a paragraph that's only its page break, its mark's formatting change rejected: the mark's earlier look comes back", () => {
  const s = open(p(run1("Before")) + p(BR, `<w:rPr><w:b/><w:rPrChange ${REV(511)}><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr>`) + p(run1("After")));
  bothWays(s, "a break's mark");
  s.dispatch(decision(s.state, false, {}, s.islands));
  const xml = docXml(s), para = (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes('w:type="page"')) ?? "";
  assert.match(para, /<w:pPr><w:rPr><w:i\/><\/w:rPr><\/w:pPr>/, "italic, as it was");
  assert.doesNotMatch(para, /<w:b\/>/);
  reopensSame(s);
});

test("3: a section break put in at a paragraph with a page break in it takes the layout of the section it splits, never the last one's", () => {
  const s = open(p(run1("Top") + BR + run1("Bottom")) + p(run1("Ends one"), `<w:sectPr>${A4}</w:sectPr>`) + p(run1("Last section")));
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Bottom") + 2)));
  insertBreak(s.editor, "continuous", s.settings, () => {});
  const sects = sectsIn(docXml(s));
  assert.equal(sects.length, 2);
  assert.match(sects[0], /w:w="11906"[\s\S]*w:left="1700"/, "the new section: section one's A4 and margins, not the last section's Letter");
  assert.match(paraXml(docXml(s), "Bottom"), /Top[\s\S]*<w:br w:type="page"\/>[\s\S]*Bottom/, "one paragraph, its break in it");
});

test("4: a paragraph made Code with Track changes, rejected back to no style: no code look, and no Code style written", () => {
  const s = open(p(run1("Some words"), `<w:pStyle w:val="Code"/><w:pPrChange ${REV(521)}><w:pPr/></w:pPrChange>`) + p(run1("After")));
  assert.equal(s.state.doc.firstChild!.attrs.codeStyle, true);
  bothWays(s, "a Code change");
  s.dispatch(decision(s.state, false, {}, s.islands));
  assert.equal(s.state.doc.firstChild!.attrs.codeStyle ?? null, null);
  assert.doesNotMatch(paraXml(docXml(s), "Some words"), /Code/);
  reopensSame(s);
});

test("5: an earlier pPr lined up at a list's text but with a first-line indent of its own isn't under the number: rejected, it's that paragraph again", () => {
  const s = open(p(run1("Item one"), NUM(1)) + p(run1("Made an item"), NUM(1) + `<w:pPrChange ${REV(531)}><w:pPr><w:ind w:left="720" w:firstLine="360"/></w:pPr></w:pPrChange>`) + p(run1("After")));
  bothWays(s, "an indent with a first line");
  s.dispatch(decision(s.state, false, {}, s.islands));
  assert.equal(listAt(s.state.doc.resolve(textPos(s, "Made an item"))), null, "out of the list");
  assert.match(paraXml(docXml(s), "Made an item"), /<w:ind w:left="720" w:firstLine="360"\/>/, "its own indent, first line too");
  reopensSame(s);
});

test("6: a deleted paragraph mark before a paragraph of two page breaks: Accept and Reject agree, and the decision is made", () => {
  for (const words of ["Gone words", ""]) {
    const s = open(p(words ? `<w:del ${REV(541)}><w:r><w:delText>${words}</w:delText></w:r></w:del>` : run1("Kept words"), `<w:rPr><w:del ${REV(542)}/></w:rPr>`) + p(BR + BR) + p(run1("After")));
    bothWays(s, "two breaks");
    s.dispatch(decision(s.state, true, {}, s.islands));
    assert.equal((docXml(s).match(/w:type="page"/g) ?? []).length, 2, "both breaks");
    reopensSame(s);
  }
});

test("7: a centred paragraph's words and the next paragraph pasted after a page break with Track changes on go in, not stopped", () => {
  const s = open(p(run1("Centred source"), '<w:jc w:val="center"/>') + p(run1("Second source")) + p(run1("Top") + BR + run1("Bottom")) + p(run1("After")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "source"), textPos(s, "Second") + 3)));
  s.paste(clipOf(s.state.selection.content(), s.where()), textPos(s, "Bottom") + 3);
  assert.equal(s.refusals, 0, "not stopped");
  assert.ok(s.state.doc.textContent.includes("TopBotsource"), "pasted into the paragraph after its break");
  bothWays(s, "a formatted paste after a break");
  reopensSame(s);
});

test("the page break inside a paragraph: drawn as the PDF's next page, the paragraph going on there; a deleted one is gone; text export marks it", async () => {
  const s = open(p(run1("Top words") + BR + run1("Bottom words")) + p(run1("Then") + `<w:del ${REV(551)}><w:r><w:br w:type="page"/></w:r></w:del>` + run1("more")));
  const pages = async () => {
    const r = await exportPdf(s.model());
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: r.bytes.slice(), useSystemFonts: false, isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
    const out: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) out.push(((await (await doc.getPage(i)).getTextContent()).items as { str: string }[]).map((x) => x.str).join(" "));
    return out;
  };
  const got = await pages();
  assert.equal(got.length, 2, "two pages: the deleted break makes none");
  assert.match(got[0], /Top words/);
  assert.match(got[1], /Bottom words[\s\S]*Then[\s\S]*more/);
  assert.doesNotMatch(got.join(" "), /Page break/, "never its name");
  assert.match(toText(s.model().doc, s.model()), /Top words\fBottom words/);
});

test("Ctrl+Enter puts a page break in at the cursor, inside the paragraph, as Word does; with Track changes on it's an insertion", () => {
  const s = open(p(run1("Left right")) + p(run1("After")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "right"))));
  s.editor.commands.setPageBreak();
  const para = paraXml(docXml(s), "Left");
  assert.match(para, /Left [\s\S]*<w:ins [^>]*><w:r><w:br w:type="page"\/><\/w:r><\/w:ins>[\s\S]*right/, "one paragraph, the break inserted in it");
  bothWays(s, "a break put in");
  reopensSame(s);
});
