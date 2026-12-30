// A whole-area review of Documents: joins land where Word puts them, tracked cell changes are changes, a code
// paragraph never drops what it holds, cross-references and the PDF read the accepted text, relationships are read
// with the parser, merged rows survive a save; and two guards before every save: the package holds together, and
// nothing is lost without the owner's doing.
import { test } from "node:test";
import { posOf, realEditor, realState, typeAt } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, decide } from "../src/office/doc/track.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { baseline } from "../src/office/doc/docx-keep.ts";
import { decideModel, islandRevisions } from "../src/office/doc/stories.ts";
import { toText } from "../src/office/doc/markdown.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { refUpdates } from "../src/office/doc/xref.ts";
import { Pkg } from "../src/office/doc/ooxml.ts";
import { docxSaveProblem, packageProblems } from "../src/office/doc/docx-check.ts";
import { all, parseXml } from "../src/office/xml.ts";
import type { PNode } from "../src/office/doc/model.ts";

const schema = realEditor().schema;
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const T = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const REV = (id: number) => `w:id="${id}" w:author="Lee Park" w:date="2026-10-01T09:00:00Z"`;
const run = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${p(run(inner))}</w:tc>`;
const tbl = (cols: number, rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="${cols * 2000}" w:type="dxa"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(cols)}</w:tblGrid>${rows}</w:tbl>`;
/** A small Word file: its body, and parts besides (each `[name, content type kind, relationship kind, xml]`). */
function docx(body: string, extra: [string, string, string, string][] = [], opts: { relsQuote?: "'" } = {}) {
  const q = opts.relsQuote ?? '"';
  const rel = (id: string, kind: string, target: string) => `<Relationship Id=${q}${id}${q} Type=${q}${T}${kind}${q} Target=${q}${target}${q}/>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${CT}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}styles+xml"/>${extra.map(([n, ct]) => `<Override PartName="/word/${n}" ContentType="${CT}${ct}+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${T}officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships xmlns="${RELS}">${rel("rId2", "styles", "styles.xml")}${extra.map(([n, , kind], i) => rel(`rId${10 + i}`, kind, n)).join("")}</Relationships>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}</w:body></w:document>`,
    "word/styles.xml": `<?xml version="1.0"?><w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr></w:style></w:styles>`,
    ...Object.fromEntries(extra.map(([n, , , xml]) => [`word/${n}`, xml])),
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}
const SECT = "<w:sectPr/>";
/** Opened as the editor opens it (its baseline from the schema-checked document). */
function open(bytes: Uint8Array) {
  const r = importDocx(bytes);
  const doc = schema.nodeFromJSON(r.model.doc).toJSON() as PNode;
  if (r.model.source) baseline(r.model.source, doc, r.model.comments, r.model.notes);
  return { ...r, model: { ...r.model, doc } };
}
const firstText = (n: PNode): PNode | undefined => (n.type === "text" ? n : (n.content ?? []).map(firstText).find(Boolean));
const docXml = async (m: Parameters<typeof exportDocx>[0]) => strFromU8(unzipSync(await exportDocx(m))["word/document.xml"]);

test("#1 a deleted paragraph mark after deleted words joins the right paragraphs, as Word does (and the oracle has Word's own answer)", () => {
  const rev = { id: "1", author: "Lee Park", date: "2026-10-01T09:00:00Z" };
  const D = [{ type: "deletion", attrs: rev }];
  const t = (text: string, marks?: object[]) => ({ type: "text", text, ...(marks ? { marks } : {}) });
  const para = (content: object[], attrs?: object) => ({ type: "paragraph", ...(attrs ? { attrs } : {}), content });
  const decideTexts = (content: object[], accept: boolean) => { const st = realState({ type: "doc", content }); return st.apply(decide(st, accept)).doc.content.content.map((n) => n.textContent); };
  // [deleted XXXXX]A / B (its mark deleted) / C: Word gives A, BC
  assert.deepEqual(decideTexts([para([t("XXXXX", D), t("A")]), para([t("B")], { pDel: rev }), para([t("C")])], true), ["A", "BC"]);
  // deleted words before and inside, two marks deleted in a row: A, BCD
  assert.deepEqual(decideTexts([para([t("XX", D), t("A")]), para([t("YY", D), t("B")], { pDel: rev }), para([t("C"), t("ZZ", D)], { pDel: rev }), para([t("D")])], true), ["A", "BCD"]);
  // rejected inserted marks after inserted words: the same rule the other way round
  const I = [{ type: "insertion", attrs: rev }];
  assert.deepEqual(decideTexts([para([t("XXXXX", I), t("A")]), para([t("B")], { pIns: rev }), para([t("C")])], false), ["A", "BC"]);
});

test("#2 a deleted, inserted or merged table cell is a tracked change: counted, decided, and out of the accepted text", async () => {
  const body = tbl(2, `<w:tr>${tc("Keep A")}${tc("PRIVATE_CELL", `<w:cellDel ${REV(5)}/>`)}</w:tr><w:tr>${tc("Keep B")}${tc("New cell", `<w:cellIns ${REV(6)}/>`)}</w:tr>`) + p(run("End")) + SECT;
  const r = open(docx(body));
  const island = r.model.doc.content!.find((n) => n.type === "islandBlock")!;
  assert.ok(island, "kept whole, its changes decided in its XML");
  assert.equal(islandRevisions(schema.nodeFromJSON(r.model.doc), r.model.source!.islands).length, 2, "two changes to accept or reject");
  // the accepted text: the deleted cell's words aren't in it, the inserted cell's are
  const text = toText(r.model.doc, r.model);
  assert.doesNotMatch(text, /PRIVATE_CELL/);
  assert.match(text, /New cell/);
  // Accept all: the deleted cell goes, the inserted one stays, no marker left; Reject all the other way round
  const yes = await docXml(decideModel(r.model, schema, true)), no = await docXml(decideModel(r.model, schema, false));
  assert.doesNotMatch(yes, /PRIVATE_CELL|cellDel|cellIns/);
  assert.match(yes, /New cell/);
  assert.match(no, /PRIVATE_CELL/);
  assert.doesNotMatch(no, /New cell|cellDel|cellIns/);
  // a merge: accepted it stays (the cell continuing one keeps no words), rejected the earlier merge comes back
  const merged = open(docx(tbl(1, `<w:tr>${tc("Top", '<w:vMerge w:val="restart"/>')}</w:tr><w:tr>${tc("Bottom", `<w:vMerge/><w:cellMerge ${REV(7)} w:vMerge="cont" w:vMergeOrig="rest"/>`)}</w:tr>`) + p(run("End")) + SECT));
  const mYes = await docXml(decideModel(merged.model, schema, true)), mNo = await docXml(decideModel(merged.model, schema, false));
  assert.doesNotMatch(mYes, /cellMerge|Bottom/);
  assert.match(mNo, /<w:vMerge w:val="restart"\/>[\s\S]*<w:vMerge w:val="restart"\/>[\s\S]*Bottom/);
  assert.doesNotMatch(mNo, /cellMerge/);
});

test("#3 a code-styled paragraph is a code block only when it's plain runs: a note, field, bookmark, comment, picture or link keeps it a paragraph, and an edit keeps them", async () => {
  const notes: [string, string, string, string] = ["footnotes.xml", "footnotes", "footnotes", `<?xml version="1.0"?><w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>${run(" A note.")}</w:p></w:footnote></w:footnotes>`];
  const code = (inner: string) => p(inner, '<w:pStyle w:val="Code"/>');
  const r = open(docx(code(run("let x = 1;") + '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>') + SECT, [notes]));
  assert.equal(r.model.doc.content![0].type, "paragraph");
  firstText(r.model.doc)!.text = "let x = 2;";
  const xml = await docXml(r.model);
  assert.match(xml, /<w:footnoteReference w:id="1"\/>/, "the note's number is still there after an edit");
  assert.match(xml, /<w:pStyle w:val="Code"\/>/, "in the code style");
  for (const inner of [
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("1")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`,
    `<w:bookmarkStart w:id="0" w:name="here"/>${run("x")}<w:bookmarkEnd w:id="0"/>`,
    `<w:hyperlink w:anchor="here">${run("link")}</w:hyperlink>`,
  ]) assert.equal(open(docx(code(run("code ") + inner) + SECT)).model.doc.content![0].type, "paragraph", inner);
  assert.deepEqual(open(docx(code(run("a") + "<w:r><w:tab/></w:r>" + run("b")) + code(run("c")) + SECT)).model.doc.content!.map((n) => `${n.type}:${!!n.attrs?.codeStyle}`), ["paragraph:true", "paragraph:true"], "plain runs are paragraphs in the code style too (review round 15)");
});

test("#4 Update cross-references never brings deleted words back: a bookmark in a deleted row, or around deleted words, leaves the field as it was", () => {
  const rev = { id: "3", author: "Lee Park", date: "2026-10-01T09:00:00Z" };
  const islands: Record<string, string> = {
    s1: '<w:bookmarkStart w:id="1" w:name="Secret"/>', e1: '<w:bookmarkEnd w:id="1"/>',
    s2: '<w:bookmarkStart w:id="2" w:name="Struck"/>', e2: '<w:bookmarkEnd w:id="2"/>',
    s3: '<w:bookmarkStart w:id="3" w:name="Live"/>', e3: '<w:bookmarkEnd w:id="3"/>',
  };
  const ref = (id: string, name: string, shown: string) => ({ type: "island", attrs: { id, kind: "field", text: shown, xml: `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF ${name} \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${shown}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>` } });
  const m = (id: string) => ({ type: "islandMark", attrs: { id, kind: "marker" } });
  const doc = { type: "doc", content: [
    { type: "table", content: [
      { type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Kept" }] }] }] },
      { type: "tableRow", attrs: { rRev: { kind: "del", ...rev } }, content: [{ type: "tableCell", content: [{ type: "paragraph", content: [m("s1"), { type: "text", text: "PRIVATE_TOKEN" }, m("e1")] }] }] },
    ] },
    { type: "paragraph", content: [m("s2"), { type: "text", text: "STRUCK_TOKEN", marks: [{ type: "deletion", attrs: rev }] }, m("e2"), { type: "text", text: " and " }, m("s3"), { type: "text", text: "live words" }, m("e3")] },
    { type: "paragraph", content: [ref("f1", "Secret", "old"), { type: "text", text: " " }, ref("f2", "Struck", "old2"), { type: "text", text: " " }, ref("f3", "Live", "old3")] },
  ] } as PNode;
  const next = refUpdates(schema.nodeFromJSON(doc).toJSON() as PNode, islands, [], {});
  assert.equal(next.has("f1"), false, "the deleted row's bookmark: left as it was");
  assert.equal(next.has("f2"), false, "a bookmark round deleted words only: left as it was");
  assert.equal(next.get("f3")?.text, "live words", "a live bookmark updates as before");
  assert.doesNotMatch(JSON.stringify([...next.values()]), /PRIVATE_TOKEN|STRUCK_TOKEN/);
});

test("#5 the PDF's header and footer are their stories' accepted text, after Accept / Reject all", async () => {
  const header = `<?xml version="1.0"?><w:hdr ${W}>${tbl(1, `<w:tr><w:trPr><w:del ${REV(8)}/></w:trPr>${tc("PRIVATE_ROW")}</w:tr>`)}${p(`<w:ins ${REV(9)}>${run("PRIVATE_HEADER ")}</w:ins>${run("Title")}`)}</w:hdr>`;
  const body = p(run("Body text.")) + `<w:sectPr><w:headerReference w:type="default" r:id="rId10"/></w:sectPr>`;
  const r = open(docx(body, [["header1.xml", "header", "header", header]]));
  const pdfText = async (m: Parameters<typeof exportPdf>[0]) => {
    const pdf = await exportPdf(m);
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: pdf.bytes.slice(), verbosity: 0 }).promise;
    let all = "";
    for (let i = 1; i <= doc.numPages; i++) all += ((await (await doc.getPage(i)).getTextContent()).items as { str: string }[]).map((x) => x.str).join(" ");
    return all;
  };
  // as opened: the deleted row isn't printed, the inserted words are (accepted)
  assert.doesNotMatch(r.model.settings.header, /PRIVATE_ROW/);
  assert.doesNotMatch(await pdfText(r.model), /PRIVATE_ROW/);
  // Reject all: the inserted words are gone from the header part, and from the PDF too
  const rejected = decideModel(r.model, schema, false);
  assert.doesNotMatch(strFromU8(unzipSync(await exportDocx(rejected))["word/header1.xml"]), /PRIVATE_HEADER/);
  const printed = await pdfText(rejected);
  assert.doesNotMatch(printed, /PRIVATE_HEADER/);
  assert.match(printed, /Body text\./);
});

test("#6 relationships written in either quote are read, so a new one never takes an id already used", async () => {
  const bytes = docx(p(run("A link here.")) + SECT, [], { relsQuote: "'" });
  const pkg = new Pkg(unzipSync(bytes));
  assert.deepEqual(pkg.rels("word/document.xml").map((r) => r.id), ["rId2"]);
  const r = open(bytes);
  const t = firstText(r.model.doc)!;
  t.marks = [...(t.marks ?? []), { type: "link", attrs: { href: "https://example.com/" } } as never];
  const out = unzipSync(await exportDocx(r.model));
  const ids = all(parseXml(strFromU8(out["word/_rels/document.xml.rels"])), "Relationship").map((x) => x.attrs.Id);
  assert.equal(new Set(ids).size, ids.length, `no id twice: ${ids.join(", ")}`);
  assert.equal(ids.length, 2);
});

test("#7 a row made only of merged cells survives an edit and a save: 3 rows of 2 columns stay 3 rows of 2", async () => {
  const merged = tbl(2, `<w:tr>${tc("A", '<w:vMerge w:val="restart"/>')}${tc("B", '<w:vMerge w:val="restart"/>')}</w:tr><w:tr>${tc("", "<w:vMerge/>")}${tc("", "<w:vMerge/>")}</w:tr><w:tr>${tc("C")}${tc("D")}</w:tr>`);
  const r = open(docx(merged + p(run("End")) + SECT));
  const table = r.model.doc.content!.find((n) => n.type === "table")!;
  assert.equal(table.content!.length, 3, "the row of merged cells is kept");
  // edited (typed into, through the editor's own plugins) and saved
  const st = typeAt(realState(r.model.doc), posOf(realState(r.model.doc).doc, "C") + 1, "2");
  r.model.doc = st.doc.toJSON() as PNode;
  const xml = await docXml(r.model);
  const rows = all(parseXml(xml), "w:tr");
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((tr) => all(tr, "w:tc").length), [2, 2, 2]);
  assert.match(xml, /C2/);
  // and read back the same
  const back = importDocx(await exportDocx(r.model)).model.doc.content!.find((n) => n.type === "table")!;
  assert.equal(back.content!.length, 3);
  assert.deepEqual(back.content![0].content!.map((cell) => cell.attrs?.rowspan), [2, 2]);
});

test("G1: the package must hold together; what the opened file already had wrong is let through, occurrence by occurrence", () => {
  const bytes = docx(p(run("Hello")) + SECT);
  const files = unzipSync(bytes);
  assert.deepEqual(packageProblems(files), []);
  const broken = { ...files };
  broken["word/_rels/document.xml.rels"] = strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id='rId2' Type='${T}styles' Target='styles.xml'/><Relationship Id="rId2" Type="${T}image" Target="media/none.png"/></Relationships>`);
  broken["word/document.xml"] = strToU8(`<?xml version="1.0"?><w:document ${W}><w:body><w:p><w:commentRangeStart w:id="4"/><w:r><w:t>Hi</w:t></w:r><w:r><w:footnoteReference w:id="9"/></w:r><w:bookmarkStart w:id="7" w:name="x"/><w:r><w:drawing><a:blip xmlns:a="a" r:embed="rId99"/></w:drawing></w:r></w:p><w:sectPr/></w:body></w:document>`);
  broken["word/media/odd.bin"] = new Uint8Array([1]);
  const found = packageProblems(broken).join("\n");
  for (const want of [/two relationships with the id rId2/, /points at word\/media\/none\.png, which isn't there/, /word\/media\/odd\.bin has no content type/, /refers to r:embed="rId99"/, /marks comment 4/, /refers to footnote 9/, /starts bookmark 7 and never ends it/]) assert.match(found, want);
  // the same problems in the original: let through; one more of the same: refused
  assert.equal(docxSaveProblem(broken, broken), null);
  const more = { ...broken, "word/media/odd2.bin": new Uint8Array([2]) };
  assert.match(docxSaveProblem(broken, more) ?? "", /^Not saved: the Word file wouldn't hold together \(word\/media\/odd2\.bin has no content type\)/);
});

test("G2: nothing the document held is lost without the owner's doing: a loss the editor didn't make refuses the save", async () => {
  const notes: [string, string, string, string] = ["footnotes.xml", "footnotes", "footnotes", `<?xml version="1.0"?><w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>${run(" A note.")}</w:p></w:footnote></w:footnotes>`];
  const bytes = docx(p(run("Claim") + '<w:r><w:footnoteReference w:id="1"/></w:r>') + p(run("Other.")) + SECT, [notes]);
  // the owner deletes the note's number: allowed
  let r = open(bytes);
  r.model.doc.content![0].content = r.model.doc.content![0].content!.filter((n) => n.type !== "noteRef");
  await exportDocx(r.model);
  // the editor never had it (as a code block once dropped it): the next edit of that paragraph must not lose it
  r = importDocx(bytes) as ReturnType<typeof open>;
  const lost = JSON.parse(JSON.stringify(r.model.doc)) as PNode;
  lost.content![0].content = lost.content![0].content!.filter((n) => n.type !== "noteRef");
  baseline(r.model.source!, lost, r.model.comments, r.model.notes);
  r.model.doc = lost;
  firstText(lost)!.text = "Claim, edited";
  await assert.rejects(exportDocx(r.model), (e: Error) => /^Not saved: a footnote or endnote number would have been lost \(the document had 1, the save would write 0, and none was taken out here\)/.test(e.message));
  // the same for a table row the editor dropped (as merged rows once were)
  const rows = docx(tbl(1, `<w:tr>${tc("one")}</w:tr><w:tr>${tc("two")}</w:tr>`) + SECT);
  r = importDocx(rows) as ReturnType<typeof open>;
  const t = r.model.doc.content!.find((n) => n.type === "table")!;
  t.content!.pop();
  baseline(r.model.source!, r.model.doc, r.model.comments, r.model.notes);
  firstText(r.model.doc)!.text = "one, edited";
  await assert.rejects(exportDocx(r.model), (e: Error) => /a table row would have been lost/.test(e.message) || /2 of the table cells|a table cell would have been lost/.test(e.message));
});
