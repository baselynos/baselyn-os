// Keep-everything save (docx-write.ts): a Word file opened and saved in the OS keeps what the editor doesn't model.
// Untouched, every part comes back byte for byte (document.xml included); edited, only the edited paragraphs are
// rewritten — from their own properties — and text boxes, shapes, charts, SmartArt, equations, fields, bookmarks,
// comments, notes, tracked changes, content controls, sections and custom parts all go back as they were. The Word-made
// files in test/fixtures/office/doc were made by Word on the Mac (names swapped for a made-up reviewer).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { baseline } from "../src/office/doc/docx-keep.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { DEFAULT_INSTANCE } from "../src/lib/instance-defs.ts";
// the OS's own name, which the editors write as the author: this test runs without a page, so the plain default
const OS_NAME = DEFAULT_INSTANCE.product;

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/doc/${name}`, import.meta.url)));
const parts = (b: Uint8Array) => Object.fromEntries(Object.entries(unzipSync(b)).map(([k, v]) => [k, strFromU8(v)]));
const body = (xml: string) => xml.slice(xml.indexOf("<w:body>"), xml.lastIndexOf("</w:body>"));
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
/** Every node in document order. */
const nodes = (n: PNode, out: PNode[] = []) => { out.push(n); for (const c of n.content ?? []) nodes(c, out); return out; };
const textNodes = (doc: PNode) => nodes(doc).filter((n) => n.type === "text");
const edit = (doc: PNode, find: string, to: string) => { const t = textNodes(doc).find((n) => n.text!.includes(find)); assert.ok(t, `no text "${find}"`); t!.text = t!.text!.replace(find, to); };

const WORD = ["word-comments-notes.docx", "word-revisions.docx", "word-shapes-columns.docx", "word-toc-fields.docx", "word-equation.docx"];

test("a Word file saved untouched comes back part for part, byte for byte (only who saved it changes)", async () => {
  for (const name of WORD) {
    const bytes = fixture(name), r = importDocx(bytes);
    assert.deepEqual(r.warnings, [], `${name}: nothing is lost, so nothing to warn about`);
    const a = unzipSync(bytes), b = unzipSync(await exportDocx(r.model));
    assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort(), `${name}: the same parts`);
    for (const k of Object.keys(a)) if (k !== "docProps/core.xml") assert.ok(Buffer.from(a[k]).equals(Buffer.from(b[k])), `${name}: ${k} unchanged`);
    assert.match(strFromU8(b["docProps/core.xml"]), new RegExp(`<cp:lastModifiedBy>${OS_NAME}</cp:lastModifiedBy>`));
  }
});

test("edited Word files keep their comments, notes, tracked changes, shapes, sections, fields and equations", async () => {
  // comments and notes: the edited paragraph is rewritten, the rest stays as Word wrote it
  {
    const bytes = fixture("word-comments-notes.docx"), r = importDocx(bytes), was = parts(bytes);
    edit(r.model.doc, "Checklists reduce errors", "Checklists cut errors");
    const now = parts(await exportDocx(r.model));
    for (const k of ["word/comments.xml", "word/commentsExtended.xml", "word/commentsIds.xml", "word/footnotes.xml", "word/endnotes.xml", "word/styles.xml", "word/settings.xml"]) assert.equal(now[k], was[k], k);
    const d = now["word/document.xml"];
    assert.match(d, /Checklists cut errors in surgery and aviation<\/w:t><\/w:r><w:r><w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr><w:footnoteReference w:id="1"\/><\/w:r>/, "the footnote reference stays where it was, with its style");
    for (const re of [/<w:commentRangeStart w:id="0"\/>/g, /<w:commentRangeEnd w:id="0"\/>/g, /<w:commentReference w:id="0"\/>/g, /<w:commentReference w:id="1"\/>/g, /<w:endnoteReference w:id="1"\/>/g]) assert.equal(count(d, re), 1, String(re));
    assert.match(d, /<w:p w14:paraId="034B8480"/, "the rewritten paragraph keeps its id");
  }
  // tracked changes (kept as they are), and a run's unmodelled properties (its rPrChange) when its paragraph is edited
  {
    const bytes = fixture("word-revisions.docx"), r = importDocx(bytes), was = parts(bytes)["word/document.xml"];
    edit(r.model.doc, "Nobody skips", "Nobody ever skips");
    edit(r.model.doc, "g changes are tracked", "g changes are all tracked");
    const d = parts(await exportDocx(r.model))["word/document.xml"];
    for (const re of [/<w:ins /g, /<w:del /g, /<w:rPrChange /g, /<w:pPrChange /g, /<w:delText>/g]) assert.equal(count(d, re), count(was, re), String(re));
    assert.match(d, /<w:ins w:id="1" w:author="Sam Reviewer"[^>]*><w:r><w:t xml:space="preserve">always <\/w:t><\/w:r><\/w:ins><w:r><w:t>he list before each flight. Nobody ever skips a step.<\/w:t><\/w:r>/);
    assert.match(d, /<w:rPr><w:b\/><w:rPrChange w:id="6"[^>]*><w:rPr\/><\/w:rPrChange><\/w:rPr><w:t>Formattin<\/w:t>/, "the tracked bold keeps its revision");
    assert.match(parts(await exportDocx(r.model))["word/settings.xml"], /<w:trackRevisions\/>/);
  }
  // a text box and a shape (floating, with their VML fallbacks), two sections, two columns
  {
    const bytes = fixture("word-shapes-columns.docx"), r = importDocx(bytes), was = parts(bytes)["word/document.xml"];
    const islands = nodes(r.model.doc).filter((n) => n.type === "island");
    assert.deepEqual(islands.map((n) => [n.attrs!.kind, n.attrs!.label, n.attrs!.text ?? ""]), [["shape", "Shape", ""], ["textbox", "Text box", "Inside a text box"]]);
    edit(r.model.doc, "Column text one.", "Column text one, edited.");
    const d = parts(await exportDocx(r.model))["word/document.xml"];
    const ac = (s: string) => s.match(/<mc:AlternateContent>[\s\S]*?<\/mc:AlternateContent>/g) ?? [];
    assert.deepEqual(ac(d), ac(was), "both drawings, byte for byte");
    assert.equal(count(d, /<w:sectPr\b/g), 2);
    assert.match(d, /<w:cols w:num="2" w:space="720"\/>/);
    assert.match(d, /Column text one, edited\./);
  }
  // a cross-reference field and the table of contents (a field over several paragraphs) stay whole
  {
    const bytes = fixture("word-toc-fields.docx"), r = importDocx(bytes), was = parts(bytes)["word/document.xml"];
    const toc = nodes(r.model.doc).find((n) => n.type === "toc")!;
    assert.deepEqual(toc.attrs!.entries.map((e: any) => [e.level, e.text, e.page]), [[1, "Introduction", ""], [1, "Method", ""], [1, "Findings", ""], [2, "Detail", ""]], "\\n: this one lists no page numbers");
    assert.equal(toc.attrs!.instr, 'TOC \\o "1-3" \\n \\p " "');
    const field = nodes(r.model.doc).find((n) => n.type === "island" && n.attrs!.kind === "field")!;
    assert.deepEqual([field.attrs!.label, field.attrs!.text], ["PAGEREF field", "1"]);
    edit(r.model.doc, "See the method section", "See the Method section");
    edit(r.model.doc, "We timed each step", "We timed every step");
    const d = parts(await exportDocx(r.model))["word/document.xml"];
    for (const re of [/<w:fldChar w:fldCharType="begin"\/>/g, /<w:fldChar w:fldCharType="end"\/>/g, /<w:bookmarkStart /g, /<w:bookmarkEnd /g, /PAGEREF timing \\h/g, /TOC \\o "1-3"/g]) assert.equal(count(d, re), count(was, re), String(re));
    assert.match(d, /<w:bookmarkStart w:id="6" w:name="timing"\/><w:r><w:t>We timed every step\.<\/w:t><\/w:r>/, "the bookmark the cross-reference points at is still on its paragraph");
  }
  // an equation (Office Math) next to edited text
  {
    const bytes = fixture("word-equation.docx"), r = importDocx(bytes), was = parts(bytes)["word/document.xml"];
    edit(r.model.doc, "The area is", "The area of a circle is");
    const d = parts(await exportDocx(r.model))["word/document.xml"];
    assert.equal(d.match(/<m:oMath>[\s\S]*?<\/m:oMath>/)![0], was.match(/<m:oMath>[\s\S]*?<\/m:oMath>/)![0]);
    assert.match(d, /The area of a circle is /);
  }
});

// What Word on the Mac couldn't make through its scripting: a chart, SmartArt, a content control, a floating picture,
// custom XML and custom properties — written here the way ECMA-376 lays them out.
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAk+Uzr4AAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
function kitchen(): Uint8Array {
  const chart = `<w:r><w:drawing><wp:inline><wp:extent cx="4572000" cy="2743200"/><wp:docPr id="11" name="Chart 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId20"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const smart = `<w:r><w:drawing><wp:inline><wp:extent cx="4572000" cy="1828800"/><wp:docPr id="12" name="Diagram 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId21" r:lo="rId22" r:qs="rId23" r:cs="rId24"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const floating = `<w:r><w:rPr><w:noProof/></w:rPr><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="5" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>3200400</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="952500" cy="952500"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="13" name="Picture 13" descr="dot"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="13" name="dot.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId25"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>
<w:p w14:paraId="00000001"><w:pPr><w:keepLines/><w:spacing w:after="120"/><w:rPr><w:lang w:val="en-GB"/></w:rPr></w:pPr><w:r><w:rPr><w:spacing w:val="10"/><w:kern w:val="2"/><w:lang w:val="en-GB"/></w:rPr><w:t xml:space="preserve">Spaced words with kerning </w:t></w:r><w:r><w:t>and a plain tail.</w:t></w:r></w:p>
<w:p w14:paraId="00000002"><w:r><w:t>Chart here: </w:t></w:r>${chart}</w:p>
<w:p w14:paraId="00000003">${smart}<w:r><w:t xml:space="preserve"> SmartArt before this.</w:t></w:r></w:p>
<w:p w14:paraId="00000004"><w:r><w:t xml:space="preserve">Name: </w:t></w:r><w:sdt><w:sdtPr><w:alias w:val="Name"/><w:tag w:val="name"/><w:id w:val="42"/></w:sdtPr><w:sdtContent><w:r><w:t>Click to type</w:t></w:r></w:sdtContent></w:sdt><w:r><w:t xml:space="preserve"> and a floating picture </w:t></w:r>${floating}</w:p>
<w:sdt><w:sdtPr><w:id w:val="7"/><w:docPartObj><w:docPartGallery w:val="Cover Pages"/></w:docPartObj></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Cover title</w:t></w:r></w:p></w:sdtContent></w:sdt>
<w:bookmarkStart w:id="9" w:name="spansTwo"/>
<w:p w14:paraId="00000005"><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>Listed item</w:t></w:r></w:p>
<w:p w14:paraId="00000006"><w:r><w:t>Last line.</w:t></w:r></w:p>
<w:bookmarkEnd w:id="9"/>
<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/></w:sectPr>
</w:body></w:document>`;
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const rels = (...r: string[]) => strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.join("")}</Relationships>`);
  return zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>'),
    "_rels/.rels": rels(rel("rId1", "officeDocument", "word/document.xml"), rel("rId2", "custom-properties", "docProps/custom.xml")),
    "word/document.xml": strToU8(doc),
    "word/_rels/document.xml.rels": rels(rel("rId20", "chart", "charts/chart1.xml"), rel("rId21", "diagramData", "diagrams/data1.xml"), rel("rId22", "diagramLayout", "diagrams/layout1.xml"), rel("rId23", "diagramQuickStyle", "diagrams/quickStyle1.xml"), rel("rId24", "diagramColors", "diagrams/colors1.xml"), rel("rId25", "image", "media/dot.png"), rel("rId26", "numbering", "numbering.xml")),
    "word/numbering.xml": strToU8(`<?xml version="1.0"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/></w:lvl></w:abstractNum><w:num w:numId="3"><w:abstractNumId w:val="0"/></w:num></w:numbering>`),
    "word/charts/chart1.xml": strToU8('<?xml version="1.0"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart/></c:chartSpace>'),
    ...Object.fromEntries([["data1", "dataModel"], ["layout1", "layoutDef"], ["quickStyle1", "styleDef"], ["colors1", "colorsDef"]].map(([f, root]) => [`word/diagrams/${f}.xml`, strToU8(`<dgm:${root} xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>`)])),
    "word/media/dot.png": PNG,
    "customXml/item1.xml": strToU8('<?xml version="1.0"?><data xmlns="urn:example:review"><owner>made-up</owner></data>'),
    "docProps/custom.xml": strToU8('<?xml version="1.0"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"/>'),
  });
}

test("charts, SmartArt, content controls, a floating picture, custom XML: shown, kept, and written back as they were", async () => {
  const bytes = kitchen(), r = importDocx(bytes);
  const isl = nodes(r.model.doc).filter((n) => n.type === "island" || n.type === "islandBlock").map((n) => [n.type, n.attrs!.kind, n.attrs!.label]);
  assert.deepEqual(isl, [["island", "chart", "Chart"], ["island", "smartart", "SmartArt"], ["island", "control", "Content control"], ["islandBlock", "control", "Cover page"]]);
  assert.match(r.kept.join(" "), /Shown here but not edited: a chart, a SmartArt, a content control, a cover page\./);
  const pic = nodes(r.model.doc).find((n) => n.type === "image")!;
  assert.equal(pic.attrs!.width, 100, "the floating picture is shown (in line)");
  // untouched: identical (the line breaks between this hand-written file's paragraphs aren't content; Word writes none)
  const same = unzipSync(await exportDocx(r.model));
  assert.equal(body(strFromU8(same["word/document.xml"])), body(strFromU8(unzipSync(bytes)["word/document.xml"])).replace(/\n/g, ""));
  // every paragraph edited, the picture resized: the islands and the picture's anchoring survive, unmodelled
  // paragraph and run properties too
  for (const t of textNodes(r.model.doc)) t.text = t.text!.toUpperCase();
  pic.attrs!.width = 50; pic.attrs!.height = 50;
  const out = parts(await exportDocx(r.model)), d = out["word/document.xml"], was = strFromU8(unzipSync(bytes)["word/document.xml"]);
  for (const k of ["customXml/item1.xml", "docProps/custom.xml", "word/charts/chart1.xml", "word/diagrams/data1.xml", "word/numbering.xml"]) assert.equal(out[k], strFromU8(unzipSync(bytes)[k]), k);
  assert.ok(d.includes(was.match(/<w:r><w:drawing><wp:inline><wp:extent cx="4572000" cy="2743200"\/>[\s\S]*?<\/w:r>/)![0]), "the chart");
  assert.ok(d.includes(was.match(/<w:r><w:drawing><wp:inline><wp:extent cx="4572000" cy="1828800"\/>[\s\S]*?<\/w:r>/)![0]), "the SmartArt");
  assert.ok(d.includes(was.match(/<w:sdt><w:sdtPr><w:alias[\s\S]*?<\/w:sdt>/)![0]), "the inline content control");
  assert.ok(d.includes(was.match(/<w:sdt><w:sdtPr><w:id w:val="7"\/>[\s\S]*?<\/w:sdt>/)![0]), "the cover page block");
  assert.match(d, /<w:pPr><w:keepLines\/><w:spacing w:after="120"\/><w:rPr><w:lang w:val="en-GB"\/><\/w:rPr><\/w:pPr><w:r><w:rPr><w:spacing w:val="10"\/><w:kern w:val="2"\/><w:lang w:val="en-GB"\/><\/w:rPr><w:t xml:space="preserve">SPACED WORDS WITH KERNING <\/w:t><\/w:r>/, "paragraph and run properties the editor doesn't show");
  assert.match(d, /<wp:anchor [^>]*><wp:simplePos x="0" y="0"\/><wp:positionH relativeFrom="column"><wp:posOffset>3200400<\/wp:posOffset><\/wp:positionH>[\s\S]*?<wp:extent cx="476250" cy="476250"\/><wp:wrapSquare wrapText="bothSides"\/>[\s\S]*?<a:ext cx="476250" cy="476250"\/>/, "resized, still floating where it was");
  assert.match(d, /<w:bookmarkStart w:id="9" w:name="spansTwo"\/><w:p w14:paraId="00000005"><w:pPr><w:numPr><w:ilvl w:val="0"\/><w:numId w:val="3"\/><\/w:numPr><\/w:pPr><w:r><w:t>LISTED ITEM<\/w:t><\/w:r><\/w:p>/, "a list item keeps its numbering; loose markup before it stays before it");
  assert.match(d, /LAST LINE\.<\/w:t><\/w:r><\/w:p><w:bookmarkEnd w:id="9"\/><w:sectPr>/);
  // and it reads back the same
  const again = importDocx(zipSync({ ...unzipSync(bytes), "word/document.xml": strToU8(d) }));
  assert.deepEqual(textNodes(again.model.doc).map((t) => t.text), textNodes(r.model.doc).map((t) => t.text));
});

test("edits Word would see: bold on part of a run, a new paragraph, a new list, a deleted island, a pasted copy, page setup", async () => {
  const bytes = kitchen(), r = importDocx(bytes), doc = r.model.doc;
  const first = doc.content![0];
  // bold on the first word: the run's spacing / kerning / language stay on both halves
  const run = first.content![0];
  first.content!.splice(0, 1, { ...run, text: "Spaced", marks: [...run.marks!, { type: "bold" }] }, { ...run, text: " words with kerning " });
  // a new paragraph after it, and a new numbered list at the end
  doc.content!.splice(1, 0, { type: "paragraph", content: [{ type: "text", text: "Typed in the OS." }] });
  doc.content!.push({ type: "orderedList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "new one" }] }] }, { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "new two" }] }] }] });
  // the chart deleted (the user selected it and pressed Delete); the SmartArt paragraph pasted again further down
  const chartPara = doc.content!.find((n) => n.content?.some((c) => c.attrs?.kind === "chart"))!;
  chartPara.content = chartPara.content!.filter((c) => c.attrs?.kind !== "chart");
  const smartPara = doc.content!.find((n) => n.content?.some((c) => c.attrs?.kind === "smartart"))!;
  doc.content!.push(JSON.parse(JSON.stringify(smartPara)));
  r.model.settings.margins.left = 1.5;
  r.model.settings.font = "Georgia";
  const out = parts(await exportDocx(r.model)), d = out["word/document.xml"];
  assert.match(d, /<w:r><w:rPr><w:b\/><w:spacing w:val="10"\/><w:kern w:val="2"\/><w:lang w:val="en-GB"\/><\/w:rPr><w:t>Spaced<\/w:t><\/w:r><w:r><w:rPr><w:spacing w:val="10"\/><w:kern w:val="2"\/><w:lang w:val="en-GB"\/><\/w:rPr><w:t xml:space="preserve"> words with kerning <\/w:t><\/w:r>/);
  assert.match(d, /<w:p><w:r><w:t>Typed in the OS\.<\/w:t><\/w:r><\/w:p>/, "a new paragraph is plain Normal text");
  assert.equal(count(d, /<c:chart /g), 0, "the deleted chart is gone");
  assert.equal(count(d, /<dgm:relIds /g), 1, "a pasted island is written once: its ids can't appear twice in one file");
  assert.equal(count(d, /w14:paraId="00000003"/g), 1, "nor can a paragraph id");
  const newNum = /<w:p><w:pPr><w:numPr><w:ilvl w:val="0"\/><w:numId w:val="(\d+)"\/><\/w:numPr>[^]*?new one/.exec(d)?.[1];
  assert.ok(newNum && newNum !== "3", "the new list has numbering of its own");
  assert.match(out["word/numbering.xml"], new RegExp(`<w:num w:numId="${newNum}"><w:abstractNumId w:val="1"/></w:num>`));
  assert.match(out["word/numbering.xml"], /<w:abstractNum w:abstractNumId="1">.*<w:numFmt w:val="decimal"\/><w:lvlText w:val="%1\."\/>/);
  assert.match(out["word/numbering.xml"], /^<\?xml version="1.0"\?><w:numbering [^>]*><w:abstractNum w:abstractNumId="0">.*<\/w:abstractNum><w:abstractNum w:abstractNumId="1">.*<w:num w:numId="3">.*<w:num w:numId="4">/, "abstract definitions first, then the nums");
  assert.match(d, /<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="2160" w:header="720" w:footer="720" w:gutter="0"\/>/, "page setup lands in the section");
  // and the result reads back with everything in it
  const back = importDocx(zipSync({ ...Object.fromEntries(Object.entries(out).map(([k, v]) => [k, strToU8(v)])), "word/media/dot.png": PNG }));
  assert.equal(back.model.settings.margins.left, 1.5);
  assert.deepEqual(nodes(back.model.doc).filter((n) => n.type === "orderedList").map((n) => n.content!.length), [1, 2]);
});

test("after the editor tidies a document, unchanged still means unchanged", async () => {
  // the editor adds its own defaults (null attributes, link targets); the baseline is taken from what it holds
  const bytes = fixture("word-comments-notes.docx"), r = importDocx(bytes);
  const tidy = (n: PNode): PNode => ({ ...n, attrs: n.type === "paragraph" ? { textAlign: null, lineHeight: null, spaceBefore: null, spaceAfter: null, indentLeft: null, indentFirst: null, sect: null, breakBefore: null, ...n.attrs } : n.attrs, content: n.content?.map(tidy) });
  const doc = tidy(r.model.doc);
  baseline(r.model.source!, doc);
  const out = unzipSync(await exportDocx({ ...r.model, doc }));
  assert.equal(body(strFromU8(out["word/document.xml"])), body(strFromU8(unzipSync(bytes)["word/document.xml"])));
});
