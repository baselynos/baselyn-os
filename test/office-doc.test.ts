// Documents, without the editor: the model → Word (.docx) → model round trip, what the Word file really contains
// (unzipped and read: spacing, indents, page setup, the PAGE field), importing a file the way Word writes one (styles,
// numbering, tables, tracked changes, footnotes, a text box, a header field) with honest warnings, Markdown and text,
// and the PDF layout (pages, double spacing, page numbers, the hanging indent) read back with pdf.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { PDFDocument } from "@cantoo/pdf-lib";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { fromMarkdown, fromText, toMarkdown, toText } from "../src/office/doc/markdown.ts";
import { DEFAULTS, newModel, normalizeDoc, pageBreakParagraph, stats, type DocModel, type PNode } from "../src/office/doc/model.ts";
import { parseXml, all, kid, textOf } from "../src/office/xml.ts";
import { DEFAULT_INSTANCE } from "../src/lib/instance-defs.ts";
// the OS's own name, which the editors write as the author: this test runs without a page, so the plain default
const OS_NAME = DEFAULT_INSTANCE.product;

const t = (text: string, ...marks: any[]): PNode => ({ type: "text", text, ...(marks.length ? { marks } : {}) });
const p = (content: PNode[] | string, attrs?: Record<string, unknown>): PNode => ({ type: "paragraph", ...(attrs ? { attrs } : {}), content: typeof content === "string" ? [t(content)] : content });
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAk+Uzr4AAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
const PNG_URL = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;
const LONG = "Checklists seem too simple to matter, which is exactly why they are skipped. A surgeon with twenty years of practice does not want to be told to confirm the patient’s name. ";

function essay(): DocModel {
  const m = newModel({ lineHeight: 2, spaceAfter: 0, indentFirst: 36, pageNumber: "header-right", pageNumberPrefix: "Bruce ", footer: "ENG 101", margins: { top: 1, right: 1.25, bottom: 1, left: 1.25 } });
  m.doc = { type: "doc", content: [
    { type: "heading", attrs: { level: 1, textAlign: "center" }, content: [t("Why Checklists Work")] },
    p([t("Checklists "), t("reduce", { type: "bold" }), t(" errors "), t("every day", { type: "italic" }, { type: "underline" }), t(". See "), t("the study", { type: "link", attrs: { href: "https://example.com/study" } }),
      t(" and H"), t("2", { type: "subscript" }), t("O in "), t("red", { type: "textStyle", attrs: { color: "#ff0000", fontSize: "14pt", fontFamily: "Arial" } }), t(" and "), t("marked", { type: "highlight", attrs: { color: "#ffff00" } }), t(" and "), t("gone", { type: "strike" }), t(".")]),
    p(LONG.repeat(6)),
    p([t("Gawande, Atul. "), t("The Checklist Manifesto", { type: "italic" }), t(". Metropolitan Books, 2009. A long citation line that wraps so the hanging indent shows.")], { indentLeft: 36, indentFirst: -36 }),
    p("Single spaced, with room around it.", { lineHeight: 1, spaceBefore: 6, spaceAfter: 12, textAlign: "justify", indentFirst: 0 }),
    { type: "bulletList", content: [
      { type: "listItem", content: [p("one"), { type: "orderedList", content: [{ type: "listItem", content: [p("nested a")] }, { type: "listItem", content: [p("nested b")] }] }] },
      { type: "listItem", content: [p("two")] },
    ] },
    { type: "orderedList", content: [{ type: "listItem", content: [p("first")] }, { type: "listItem", content: [p("second")] }] },
    { type: "blockquote", content: [p("The volume of what we know has exceeded our ability to deliver it.")] },
    pageBreakParagraph(),
    { type: "table", content: [
      { type: "tableRow", content: [{ type: "tableHeader", content: [p("Item")] }, { type: "tableHeader", content: [p("Cost")] }, { type: "tableHeader", content: [p("Note")] }] },
      { type: "tableRow", content: [{ type: "tableCell", attrs: { rowspan: 2 }, content: [p("Wrench")] }, { type: "tableCell", content: [p("$12", { textAlign: "right" })] }, { type: "tableCell", content: [p("steel")] }] },
      { type: "tableRow", content: [{ type: "tableCell", attrs: { colspan: 2 }, content: [p("spans two")] }] },
    ] },
    { type: "horizontalRule" },
    { type: "codeBlock", content: [t("const a = 1;\nconst b = 2;")] },
    p([t("Tab\there"), { type: "hardBreak" }, t("line two "), { type: "image", attrs: { src: PNG_URL, alt: "dot", width: 40, height: 40 } }]),
  ] };
  return m;
}

test("docx export: the Word file really contains the text, the spacing, the indents, the page setup and a live page number", async () => {
  const zip = unzipSync(await exportDocx(essay(), "Essay"));
  const xml = (name: string) => strFromU8(zip[name]);
  const doc = xml("word/document.xml"), styles = xml("word/styles.xml"), header = xml("word/header1.xml");
  assert.match(doc, /Why Checklists Work/);
  assert.match(doc, /<w:pStyle w:val="Heading1"\/>/);
  assert.match(doc, /<w:b\/>.*?reduce/s, "bold run");
  assert.match(doc, /<w:ind w:left="720" w:hanging="720"\/>/, "the hanging indent is Word's own: left 0.5 in, hanging 0.5 in");
  assert.match(doc, /<w:spacing w:after="240" w:before="120" w:line="240" w:lineRule="auto"\/>|<w:spacing[^>]*w:line="240"[^>]*\/>/, "a single-spaced paragraph overrides the document's double spacing");
  assert.match(doc, /<w:jc w:val="both"\/>/);
  assert.match(doc, /<w:br w:type="page"\/>/);
  assert.match(doc, /<w:gridSpan w:val="2"\/>/);
  assert.match(doc, /<w:vMerge w:val="restart"\/>/);
  assert.match(doc, /<w:tab\/>/, "a tab is a real Word tab");
  // page: Letter, 1.25 in side margins (twips), and the header is wired to the section
  assert.match(doc, /<w:pgSz w:w="12240" w:h="15840"/);
  assert.match(doc, /<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/);
  assert.match(doc, /<w:headerReference w:type="default"/);
  assert.match(doc, /<w:footerReference w:type="default"/);
  // Normal style: Times New Roman 12, double spaced (line 480, auto), half-inch first lines
  const normal = parseXml(styles);
  const defaults = kid(normal, "w:docDefaults")!;
  assert.equal(all(defaults, "w:sz")[0].attrs["w:val"], "24");
  assert.equal(all(defaults, "w:rFonts")[0].attrs["w:ascii"], "Times New Roman");
  assert.deepEqual([all(defaults, "w:spacing")[0].attrs["w:line"], all(defaults, "w:spacing")[0].attrs["w:lineRule"], all(defaults, "w:spacing")[0].attrs["w:after"]], ["480", "auto", "0"]);
  assert.equal(all(defaults, "w:ind")[0].attrs["w:firstLine"], "720");
  // header: "Bruce " then a PAGE field, on the right tab stop
  assert.match(header, /Bruce /);
  assert.match(header, /<w:instrText[^>]*>PAGE<\/w:instrText>/);
  assert.match(header, /<w:tab w:val="right"/);
  assert.match(xml("word/footer1.xml"), /ENG 101/);
  assert.match(xml("word/numbering.xml"), /<w:numFmt w:val="bullet"\/>/);
  assert.match(xml("word/numbering.xml"), /<w:numFmt w:val="decimal"\/>/);
  assert.match(xml("word/_rels/document.xml.rels"), /https:\/\/example\.com\/study/);
  assert.ok(Object.keys(zip).some((n) => /^word\/media\/.+\.png$/.test(n)), "the picture is inside the file");
  assert.match(xml("docProps/core.xml"), new RegExp(`<cp:lastModifiedBy>${OS_NAME}</cp:lastModifiedBy>`));
});

test("docx import → model → export round trip: nothing the editor holds is lost, twice over", async () => {
  const m = essay();
  const bytes = await exportDocx(m, "Essay");
  const back = importDocx(bytes);
  assert.equal(back.ours, true, "a file the OS wrote is recognised (no original needs keeping)");
  assert.deepEqual(back.warnings, []);
  assert.deepEqual(back.model.settings, m.settings);
  // (a code block is written as Word holds code, a paragraph in the Code style a line, and opens as those: review round 15)
  const asWord = (d: PNode): PNode => ({ ...d, content: d.content?.flatMap((n) => (n.type === "codeBlock" ? (n.content ?? []).map((t) => t.text ?? "").join("").split("\n").map((l) => ({ type: "paragraph", attrs: { codeStyle: true }, content: l ? [{ type: "text", text: l }] : undefined } as PNode)) : [n])) });
  assert.deepEqual(normalizeDoc(back.model.doc), normalizeDoc(asWord(m.doc)));
  const again = importDocx(await exportDocx(back.model, "Essay"));
  assert.deepEqual(normalizeDoc(again.model.doc), normalizeDoc(asWord(m.doc)));
  assert.deepEqual(again.model.settings, m.settings);
  // the defaults too, and a title page with a centred footer number
  const plain = newModel({ pageNumber: "footer-center", titlePage: true, page: "a4" });
  plain.doc = { type: "doc", content: [p("Hello")] };
  const b2 = importDocx(await exportDocx(plain));
  assert.deepEqual(b2.model.settings, { ...DEFAULTS, pageNumber: "footer-center", titlePage: true, page: "a4" });
  assert.deepEqual(normalizeDoc(b2.model.doc), normalizeDoc(plain.doc));
});

// A .docx the way Word itself writes one: formatting lives in styles, lists in numbering.xml, the page number is a
// complex field, and there are things the editor has no place for.
function wordFile(): Uint8Array {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
  const run = (text: string, rpr = "") => `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr>${run("Lab Report")}</w:p>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run("Method")}</w:p>
<w:p>${run("Plain text, ")}${run("bold", "<w:b/>")}${run(" and ")}${run("not bold", '<w:b w:val="0"/>')}${run(" &amp; ")}${run("big blue", '<w:color w:val="1F4E79"/><w:sz w:val="32"/>')}<w:ins w:id="1" w:author="T"><w:r><w:t> inserted</w:t></w:r></w:ins><w:del w:id="2" w:author="T"><w:r><w:delText> deleted</w:delText></w:r></w:del><w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:commentReference w:id="0"/></w:r></w:p>
<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto" w:after="200"/><w:ind w:left="720" w:hanging="720"/><w:jc w:val="both"/></w:pPr>${run("Hanging, single spaced, justified.")}</w:p>
<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run("bullet one")}</w:p>
<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr>${run("bullet nested")}</w:p>
<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>${run("step one")}</w:p>
<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>${run("step two")}</w:p>
<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid>
<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p>${run("Wide header")}</w:p></w:tc><w:tc><w:p>${run("H3")}</w:p></w:tc></w:tr>
<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p>${run("tall")}</w:p></w:tc><w:tc><w:p><w:pPr><w:jc w:val="right"/></w:pPr>${run("1")}</w:p></w:tc><w:tc><w:p>${run("a")}</w:p></w:tc></w:tr>
<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p>${run("2")}</w:p></w:tc><w:tc><w:p>${run("b")}</w:p></w:tc></w:tr></w:tbl>
<w:p>${run("See ")}<w:hyperlink r:id="rId9"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>the source</w:t></w:r></w:hyperlink>${run(" or ")}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> HYPERLINK "https://example.org/b" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("this one")}<w:r><w:fldChar w:fldCharType="end"/></w:r>${run(".")}</w:p>
<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wps:wsp><wps:txbx><w:txbxContent><w:p>${run("Inside a text box")}</w:p></w:txbxContent></wps:txbx></wps:wsp></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent></w:r></w:p>
<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="476250"/><wp:docPr id="1" name="Picture 1" descr="a dot"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId7"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>${run(" E = ")}<m:oMath><m:r><m:t>mc^2</m:t></m:r></m:oMath></w:p>
<w:p><w:r><w:br w:type="page"/></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr>${run("Quoted words.")}</w:p>
<w:p/>
<w:sectPr><w:headerReference w:type="default" r:id="rId8"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1080" w:bottom="1440" w:left="1080" w:header="708" w:footer="708"/><w:cols w:num="2"/><w:titlePg/></w:sectPr>
</w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8"?><w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:line="480" w:lineRule="auto" w:after="0"/><w:ind w:firstLine="720"/></w:pPr><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="120"/><w:ind w:firstLine="0"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="2F5496"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:firstLine="0"/></w:pPr><w:rPr><w:sz w:val="56"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720" w:firstLine="0"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`;
  const numbering = `<?xml version="1.0"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
  const header = `<?xml version="1.0"?><w:hdr ${W}><w:p><w:pPr><w:pStyle w:val="Header"/><w:jc w:val="right"/></w:pPr>${run("Okafor ")}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE   \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("7")}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:hdr>`;
  const footnotes = `<?xml version="1.0"?><w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r>${run(" The footnote text.")}</w:p></w:footnote></w:footnotes>`;
  const rel = (id: string, type: string, target: string, ext = false) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"${ext ? ' TargetMode="External"' : ""}/>`;
  const rels = (...r: string[]) => strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.join("")}</Relationships>`);
  return zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'),
    "_rels/.rels": rels(rel("rId1", "officeDocument", "word/document.xml")),
    "word/document.xml": strToU8(document), "word/styles.xml": strToU8(styles), "word/numbering.xml": strToU8(numbering), "word/header1.xml": strToU8(header), "word/footnotes.xml": strToU8(footnotes),
    "word/comments.xml": strToU8(`<?xml version="1.0"?><w:comments ${W}><w:comment w:id="0"><w:p>${run("Check this")}</w:p></w:comment></w:comments>`),
    "word/theme/theme1.xml": strToU8('<?xml version="1.0"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri Light"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>'),
    "word/media/image1.png": PNG,
    "word/_rels/document.xml.rels": rels(rel("rId7", "image", "media/image1.png"), rel("rId8", "header", "header1.xml"), rel("rId9", "hyperlink", "https://example.org/a", true)),
    "docProps/core.xml": strToU8('<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><cp:lastModifiedBy>A Teacher</cp:lastModifiedBy></cp:coreProperties>'),
  });
}

test("importing a file the way Word writes one: styles resolved, structure kept, the rest kept as islands", async () => {
  const r = importDocx(wordFile());
  const s = r.model.settings, c = r.model.doc.content!;
  assert.equal(r.ours, false, "not the OS's own file: the first save will keep the original");
  // the Normal style became the document's defaults
  assert.deepEqual([s.font, s.size, s.lineHeight, s.spaceAfter, s.indentFirst], ["Georgia", 12, 2, 0, 36]);
  assert.deepEqual([s.page, s.margins, s.titlePage], ["a4", { top: 1, right: 0.75, bottom: 1, left: 0.75 }, true]);
  assert.deepEqual([s.pageNumber, s.pageNumberPrefix], ["header-right", "Okafor "], "a complex PAGE field in a right-aligned header, its cached “7” dropped");
  const text = (n: PNode): string => (n.text ?? "") + (n.content ?? []).map(text).join("");
  const isl = (n: PNode) => (n.content ?? []).filter((x) => x.type === "island" || x.type === "islandMark").map((x) => [x.type === "islandMark" ? "mark" : x.attrs!.kind, x.attrs!.text ?? ""]);
  const kinds = c.map((n) => n.type);
  // (a page break is a piece of its paragraph, a paragraph that's nothing but its break too)
  assert.deepEqual(kinds, ["heading", "heading", "paragraph", "paragraph", "bulletList", "orderedList", "table", "paragraph", "paragraph", "paragraph", "paragraph", "blockquote", "paragraph"]);
  assert.deepEqual([normalizeDoc(c[0]).attrs, text(c[0])], [{ level: 1, textAlign: "center", spaceBefore: 0, spaceAfter: 0 }, "Lab Report"], "Title → a centred heading; its own spacing kept where it differs");
  assert.deepEqual([normalizeDoc(c[1]).attrs, normalizeDoc(c[1]).content], [{ level: 1 }, [t("Method")]], "Heading 1's bold / size / colour belong to the heading, not to each run");
  // direct formatting; the tracked insertion and deletion, the footnote mark and the comment kept as they are
  const blue = { type: "textStyle", attrs: { color: "#1f4e79", fontSize: "16pt" } };
  const ins = { type: "insertion", attrs: { id: "1", author: "T", date: "" } }, del = { type: "deletion", attrs: { id: "2", author: "T", date: "" } };
  assert.deepEqual(normalizeDoc(c[2]).content!.filter((n) => n.type === "text"), [t("Plain text, "), t("bold", { type: "bold" }), t(" and not bold & "), t("big blue", blue), t(" inserted", ins), t(" delete", del), t("d", del, { type: "comment", attrs: { id: "0" } })], "tracked changes are marks on their text; a comment with no range sits on the character before it");
  assert.deepEqual(isl(c[2]), []);
  const ref = c[2].content!.find((n) => n.type === "noteRef")!;
  assert.deepEqual([ref.attrs!.kind, ref.attrs!.id], ["footnote", "2"], "the footnote is a reference in the text…");
  assert.equal(text({ type: "doc", content: r.model.notes![ref.attrs!.nid].content }), " The footnote text.", "…and its words, kept beside the document");
  assert.deepEqual(r.model.comments, [{ id: "0", author: "", initials: "", date: "", text: "Check this" }]);
  assert.deepEqual(normalizeDoc(c[3]).attrs, { textAlign: "justify", lineHeight: 1, spaceAfter: 10, indentLeft: 36, indentFirst: -36 });
  // lists from numbering.xml: a bullet list with a nested level, then a separate numbered list
  assert.deepEqual(c[4].content!.map((li) => li.content!.map((x) => x.type)), [["paragraph", "bulletList"]]);
  assert.equal(text(c[4]), "bullet onebullet nested");
  assert.deepEqual(c[5].content!.map(text), ["step one", "step two"]);
  // the table: a header row, a column span and a row span
  const rows = c[6].content!;
  assert.deepEqual(rows.map((row) => row.content!.map((cell) => [cell.type, cell.attrs!.colspan, cell.attrs!.rowspan, text(cell)])), [
    [["tableHeader", 2, 1, "Wide header"], ["tableHeader", 1, 1, "H3"]], [["tableCell", 1, 2, "tall"], ["tableCell", 1, 1, "1"], ["tableCell", 1, 1, "a"]], [["tableCell", 1, 1, "2"], ["tableCell", 1, 1, "b"]],
  ]);
  assert.deepEqual(rows[0].content![0].attrs!.colwidth, [200, 100]);
  assert.equal(rows[1].content![1].content![0].attrs?.textAlign, "right");
  // links: a relationship hyperlink and a HYPERLINK field, without the link style's blue underline as formatting
  assert.deepEqual(normalizeDoc(c[7]).content, [t("See "), t("the source", { type: "link", attrs: { href: "https://example.org/a" } }), t(" or "), t("this one", { type: "link", attrs: { href: "https://example.org/b" } }), t(".")]);
  assert.deepEqual(isl(c[8]), [["textbox", "Inside a text box"]], "the text box stays a text box");
  assert.equal(c[9].content![0].type, "image");
  assert.deepEqual([c[9].content![0].attrs!.width, c[9].content![0].attrs!.height, c[9].content![0].attrs!.alt], [100, 50, "a dot"]);
  assert.match(c[9].content![0].attrs!.src, /^data:image\/png;base64,/);
  assert.deepEqual(isl(c[9]), [["equation", "mc^2"]]);
  assert.equal(text(c[11]), "Quoted words.");
  // nothing is lost, and what isn't edited here is said plainly
  assert.deepEqual(r.warnings, []);
  const k = r.kept.join(" | ");
  assert.match(k, /a text box, an equation/);
  assert.deepEqual([s.columns, s.titlePage], [2, true], "the section's two columns and title page are the document's own layout now");
  // and the imported document exports to a Word file that reads back the same
  const again = importDocx(await exportDocx(r.model));
  assert.deepEqual(normalizeDoc(again.model.doc), normalizeDoc(r.model.doc));
  assert.deepEqual(again.model.settings, r.model.settings);
  // not a Word file at all
  assert.throws(() => importDocx(new TextEncoder().encode("hello")), /doesn't look like a Word document/);
  assert.throws(() => importDocx(zipSync({ "xl/workbook.xml": strToU8("<x/>") })), /no document inside/);
});

test("Markdown and plain text: structure in, the same structure out", () => {
  const md = `# Title\n\nA **bold** and *italic* and ~~gone~~ word, \`code\`, a [link](https://example.com/a) and <u>under</u> H<sub>2</sub>O.\n\n- one\n  1. nested\n- two\n\n> quoted\n\n| Item | Cost |\n| --- | --- |\n| Wrench | $12 |\n\n\`\`\`\nlet a = 1;\n\`\`\`\n\n---\n\n<!-- pagebreak -->\n\nLast * literal star.\n`;
  const doc = fromMarkdown(md);
  assert.deepEqual(doc.content!.map((n) => n.type), ["heading", "paragraph", "bulletList", "blockquote", "table", "codeBlock", "horizontalRule", "paragraph", "paragraph"]);
  const para = normalizeDoc(doc.content![1]).content!;
  assert.deepEqual(para.map((n) => [n.text, (n.marks ?? []).map((m) => m.type).join("+")]), [["A ", ""], ["bold", "bold"], [" and ", ""], ["italic", "italic"], [" and ", ""], ["gone", "strike"], [" word, ", ""], ["code", "code"], [", a ", ""], ["link", "link"], [" and ", ""], ["under", "underline"], [" H", ""], ["2", "subscript"], ["O.", ""]]);
  assert.equal(doc.content![2].content![0].content![1].type, "orderedList");
  const out = toMarkdown(doc);
  assert.deepEqual(normalizeDoc(fromMarkdown(out)), normalizeDoc(doc), "md → document → md → document is stable");
  assert.match(out, /^# Title\n\nA \*\*bold\*\* and \*italic\*/);
  assert.match(out, /\| Item \| Cost \|\n\| --- \| --- \|\n\| Wrench \| \$12 \|/);
  assert.match(out, /Last \\\* literal star\./);
  // plain text: one paragraph per line, blank lines kept
  const txt = "First line\n\nThird line\n";
  assert.equal(toText(fromText(txt)), txt);
  assert.deepEqual(stats(fromText("Two words here.\nAnd four more words.")), { words: 7, chars: 35, charsNoSpaces: 30 });
});

test("PDF export: real pages, double spacing, the running header with page numbers, a hanging indent, and honesty about characters it can't draw", async () => {
  const m = essay();
  m.doc.content!.push(p("Unicode: naïve café “quotes” — fine; 日本 is not."));
  const r = await exportPdf(m, { title: "Essay" });
  assert.equal(r.missing, 2, "two characters outside the built-in fonts, reported rather than silently dropped");
  assert.equal(r.skippedImages, 0);
  const pdf = await PDFDocument.load(r.bytes, { updateMetadata: false });
  assert.equal(pdf.getPageCount(), r.pages);
  assert.ok(r.pages >= 2);
  assert.deepEqual(pdf.getPage(0).getSize(), { width: 612, height: 792 });
  assert.equal(pdf.getProducer(), OS_NAME);
  // read the text back with pdf.js: where each line sits
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: r.bytes.slice(), useSystemFonts: false, isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
  const lines = async (n: number) => {
    const items = ((await (await doc.getPage(n)).getTextContent()).items as any[]).filter((i) => i.str.trim());
    const by = new Map<number, { y: number; x: number; text: string }>();
    for (const i of items) { const y = Math.round(i.transform[5] * 10) / 10, cur = by.get(y); if (cur) { cur.text += ` ${i.str}`; cur.x = Math.min(cur.x, i.transform[4]); } else by.set(y, { y, x: i.transform[4], text: i.str }); }
    return [...by.values()].sort((a, b) => b.y - a.y);
  };
  const p1 = await lines(1);
  assert.match(p1[0].text, /^Bruce\s*1$/, "the header: the prefix and the page number");
  assert.ok(p1[0].x > 400, "on the right");
  assert.ok(p1[0].y > 792 - 60, "half an inch from the top");
  assert.match(p1[p1.length - 1].text, /ENG 101/);
  const body = p1.filter((l) => /Checklists seem|surgeon|confirm the patient/.test(l.text));
  assert.ok(body.length > 6);
  const gaps = body.slice(1).map((l, i) => Math.round((body[i].y - l.y) * 10) / 10).filter((g) => g > 1);
  assert.ok(gaps.every((g) => Math.abs(g - 27.6) < 0.2), `double spacing is 2 × 1.15 × 12 pt = 27.6 pt between lines (got ${[...new Set(gaps)].join(", ")})`);
  const left = 1.25 * 72;
  const firstLine = body.find((l) => l.text.startsWith("Checklists seem too simple"))!;
  assert.ok(Math.abs(firstLine.x - (left + 36)) < 0.5, "first line indented half an inch");
  assert.ok(body.some((l) => Math.abs(l.x - left) < 0.5), "the other lines start at the margin");
  const cite = p1.findIndex((l) => l.text.startsWith("Gawande, Atul"));
  assert.ok(Math.abs(p1[cite].x - left) < 0.5 && Math.abs(p1[cite + 1].x - (left + 36)) < 0.5, "hanging indent: first line at the margin, the rest half an inch in");
  const p2 = await lines(2);
  assert.match(p2[0].text, /^Bruce\s*2$/);
  // the manual page break: the quote ends one page, the table starts the next one at the top margin
  const pageOf = async (re: RegExp) => { for (let n = 1; n <= r.pages; n++) if ((await lines(n)).some((l) => re.test(l.text))) return n; return 0; };
  const quoteAt = await pageOf(/exceeded our ability/), tableAt = await pageOf(/Wrench/);
  assert.equal(tableAt, quoteAt + 1);
  const tablePage = (await lines(tableAt)).filter((l) => !/^Bruce/.test(l.text));
  assert.match(tablePage[0].text, /Item/);
  assert.ok(tablePage[0].y > 792 - 72 - 30, "right under the top margin");
  // title page: no header on page 1; a link annotation exists
  const tp = await exportPdf({ ...m, settings: { ...m.settings, titlePage: true } });
  const t1 = ((await (await (await pdfjs.getDocument({ data: tp.bytes.slice(), verbosity: 0 }).promise).getPage(1)).getTextContent()).items as any[]).map((i) => i.str).join(" ");
  assert.doesNotMatch(t1, /Bruce 1/);
  const annots = await (await doc.getPage(1)).getAnnotations();
  assert.ok(annots.some((a: any) => a.subtype === "Link" && a.url === "https://example.com/study"));
});
