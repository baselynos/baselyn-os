// The review's nineteenth round. Its finding: over a selection of several paragraphs, the core's setParagraph,
// clearNodes and setNode build each paragraph anew, so a paragraph whose kind didn't change lost what it carries: its
// mark's tracked insertion, its section break, its paragraph change, its key. Now a paragraph-kind change is made by
// hand (extensions.ts paraKind): a paragraph whose kind changes is the same node with another type, every attribute of
// its own kept, lists and quotes are left and entered by lifting and wrapping, and a paragraph whose kind doesn't change
// isn't touched; the sequences check it after every kind step. And what the sequences then found, quoting in earnest: a
// quote holds paragraphs only, none of them code (Word's Quote style is on paragraphs); a paragraph quoted, or a heading
// made a paragraph, has its look written out over the file's style (Word's own Quote centres); a list standing for a
// skipped level is numbered with the first list inside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { crossCheck, decidedInXml } from "../src/office/doc/crosscheck.ts";
import { digest } from "../src/office/doc/digest.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const SECT = '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
const QUOTE_CENTRED = '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="200"/><w:jc w:val="center"/></w:pPr></w:style>';
const STYLES = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/></w:style>${QUOTE_CENTRED}`;
const open = (body: string) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), STYLES, true)));
const save = (s: Session) => unzipSync(writeDocx(s.model(), s.r.model.source!));
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };
const paraOf = (s: Session, words: string) => s.state.doc.resolve(textPos(s, words)).parent;

test("a paragraph-kind change over a mixed selection keeps every paragraph's own: an inserted mark, a section break, a paragraph change, its key", () => {
  for (const kind of ["p", "quote", "code"] as const) {
    const body = p(run1("Inserted mark"), `<w:rPr><w:ins ${REV(801)}/></w:rPr>`) + p(run1("Section end"), SECT) + p(run1("Changed one"), `<w:jc w:val="center"/><w:pPrChange ${REV(802)}><w:pPr/></w:pPrChange>`) + p(run1("Head line"), '<w:pStyle w:val="Heading1"/>') + p(run1("After"));
    const s = open(body), was = save(s);
    const keep = (w: string) => { const a = paraOf(s, w).attrs; return JSON.stringify([a.wid, a.pIns?.id ?? null, a.sect ? "sect" : null, a.pChange?.id ?? null]); };
    const before = ["Inserted", "Section", "Changed"].map(keep);
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Inserted") + 1, textPos(s, "Head") + 2)));
    assert.equal(s.editor.chain().paraKind(kind).run(), true, kind);
    assert.deepEqual(["Inserted", "Section", "Changed"].map(keep), before, `${kind}: each paragraph's own, kept`);
    assert.equal(paraOf(s, "Head").type.name, "paragraph", `${kind}: the heading made a paragraph`);
    const xml = strFromU8(save(s)["word/document.xml"]);
    assert.match(xml, /<w:p\b(?:(?!<\/w:p>)[\s\S])*<w:sectPr>(?:(?!<\/w:p>)[\s\S])*Section end/, `${kind}: the section break saved`);
    // Reject all in the file's XML takes the inserted mark back out, as it did before the change
    const rejected = digest(decidedInXml(save(s), s.r.model.source!.main, false)).body.p.map((x) => x.t);
    assert.ok(rejected.includes("Inserted markSection end"), `${kind}: Reject all rejects the inserted mark: ${rejected.join(" / ")}`);
    bothWays(s, kind);
    reopensSame(s);
    void was;
  }
});

test("a quote holds paragraphs only: a table put in one goes out of it, the quote parted round it, and a code paragraph is never quoted too", () => {
  const s = open(p(run1("Quoted one"), '<w:pStyle w:val="Quote"/>') + p(run1("Quoted two"), '<w:pStyle w:val="Quote"/>') + p(run1("After")));
  assert.equal(s.state.doc.firstChild!.type.name, "blockquote");
  s.editor.chain().setTextSelection(textPos(s, "one") + 3).insertTable({ rows: 1, cols: 2, withHeaderRow: false }).run();
  assert.deepEqual(s.state.doc.content.content.slice(0, 3).map((n) => n.type.name), ["blockquote", "table", "blockquote"]);
  reopensSame(s);
  const t = open(p(run1("Quoted one"), '<w:pStyle w:val="Quote"/>') + p(run1("Quoted two"), '<w:pStyle w:val="Quote"/>') + p(run1("After")));
  t.editor.chain().setTextSelection(textPos(t, "two") + 1).command(({ tr }) => { const at = textPos(t, "two") - 8; tr.setNodeMarkup(at, undefined, { ...tr.doc.nodeAt(at)!.attrs, codeStyle: true }); return true; }).run();
  assert.deepEqual(t.state.doc.content.content.slice(0, 2).map((n) => `${n.type.name}:${n.type.name === "paragraph" ? !!n.attrs.codeStyle : ""}`), ["blockquote:", "paragraph:true"], "the code paragraph out of the quote");
  reopensSame(t);
});

test("a paragraph quoted in a file whose own Quote style centres it opens as the editor shows it: left, the spacing it has", () => {
  const s = open(p(run1("Plain words")) + p(run1("After")));
  s.editor.chain().setTextSelection(textPos(s, "Plain") + 1).paraKind("quote").run();
  const para = (strFromU8(save(s)["word/document.xml"]).match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes("Plain words"))!;
  assert.match(para, /<w:pStyle w:val="Quote"\/>/);
  assert.match(para, /<w:jc w:val="left"\/>/, "left, said outright");
  reopensSame(s);
});

test("a list standing for a skipped level is numbered with the first list inside it, whichever is written first", () => {
  const NUM = (id: number, lvl: number) => `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${id}"/></w:numPr>`;
  const s = new Session(zipOf((() => { const f = fileFor((k) => (k.story === "body" ? p(run1("First two"), NUM(1, 1)) + p(run1("Second two"), NUM(3, 1)) + p(run1("Top again"), NUM(1, 0)) + p(run1("After")) : p(run1(`In ${k.story}`))), STYLES, true); f["word/numbering.xml"] = f["word/numbering.xml"].replace("</w:numbering>", '<w:num w:numId="3"><w:abstractNumId w:val="0"/></w:num></w:numbering>'); return f; })()));
  // (the second list edited, the first left as the file has it: the second is written first; the outer item edited too)
  s.dispatch(s.state.tr.insertText("X", textPos(s, "Second") + 6));
  s.dispatch(s.state.tr.insertText("Y", textPos(s, "again") + 5));
  reopensSame(s);
  assert.match((strFromU8(save(s)["word/document.xml"]).match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?Top again[\s\S]*?<\/w:p>/) ?? [""])[0], /<w:numId w:val="1"\/>/, "the outer list's own numbering");
});
