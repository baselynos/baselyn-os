// The review's eighth round, and the classes behind it: a join into an empty kept cell, a join before a deleted row, a
// table's gaps the table plugin mustn't "fix", a deleted row a merge ran through, a table of contents' changes, tracked
// page breaks, a code paragraph's section break; the content model checked before every save; one registry of the
// kinds that keep XML whole; every paragraph-level kind keeping what it doesn't show; and the cross-check that refuses
// a decision the editor and the XML would make differently. Tables and typing go through the editor's own plugins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { baseline } from "../src/office/doc/docx-keep.ts";
import { KEPT_KINDS, decideModel, decision, islandRevisions } from "../src/office/doc/stories.ts";
import { accepted } from "../src/office/doc/accepted.ts";
import { changes } from "../src/office/doc/track.ts";
import { toText } from "../src/office/doc/markdown.ts";
import { docxSaveProblem, modelProblems } from "../src/office/doc/docx-check.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { all, kid, parseXml } from "../src/office/xml.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { posOf, realEditor, realState, run, typeAt } from "./doc-editor.ts";

const schema = realEditor().schema;
const WNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const W = `xmlns:w="${WNS}" xmlns:r="${RNS}"`;
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const T = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const REV = (id: number) => `w:id="${id}" w:author="Lee Park" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const dRun = (t: string) => `<w:r><w:delText xml:space="preserve">${t}</w:delText></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${inner}</w:tc>`;
const tbl = (cols: number, rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="${cols * 2000}" w:type="dxa"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(cols)}</w:tblGrid>${rows}</w:tbl>`;
const SECT = "<w:sectPr/>";
type Part = [string, string, string, string];
function docx(body: string, extra: Part[] = []) {
  const rel = (id: string, kind: string, target: string) => `<Relationship Id="${id}" Type="${T}${kind}" Target="${target}"/>`;
  const style = (id: string, name: string, more = "") => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${more}</w:style>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${CT}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}styles+xml"/>${extra.map(([n, ct]) => `<Override PartName="/word/${n}" ContentType="${CT}${ct}+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${T}officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships xmlns="${RELS}">${rel("rId2", "styles", "styles.xml")}${extra.map(([n, , kind], i) => rel(`rId${10 + i}`, kind, n)).join("")}</Relationships>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}</w:body></w:document>`,
    "word/styles.xml": `<?xml version="1.0"?><w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style("Code", "Code")}${style("Heading1", "heading 1", '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>')}${style("TOC1", "toc 1")}${style("TOCHeading", "TOC Heading")}</w:styles>`,
    ...Object.fromEntries(extra.map(([n, , , xml]) => [`word/${n}`, xml])),
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}
/** Opened as the editor opens it: its own state, every plugin, its baseline taken from what it holds. */
function open(bytes: Uint8Array) {
  const r = importDocx(bytes);
  const st = realState(r.model.doc as PNode);
  baseline(r.model.source!, st.doc.toJSON() as PNode, r.model.comments, r.model.notes);
  return { r, st };
}
/** The document as the editor holds it, saved. */
const save = (r: ReturnType<typeof importDocx>, doc: PNode) => unzipSync(writeDocx({ ...r.model, doc }, r.model.source!));
const xmlOf = (files: Record<string, Uint8Array>, part = "word/document.xml") => strFromU8(files[part]);
/** Accept / Reject all made in the editor's own state (its plugins append what they do). */
const decideIn = (st: ReturnType<typeof realState>, accept: boolean, islands: Record<string, string>) => run(st, decision(st, accept, {}, islands));
const cellTexts = (xml: string) => all(parseXml(xml), "w:tr").map((tr) => all(tr, "w:tc").map((c) => all(c, "w:t").map((t) => t.kids.join("")).join("")));

test("#1 a join into a kept table whose first cell is an empty <w:p/> puts the words inside it: valid XML, and in every export", async () => {
  const body = p(run1("LIVE"), `<w:rPr><w:del ${REV(1)}/></w:rPr>`) + tbl(2, `<w:tr>${tc("<w:p/>")}${tc(p(run1("Other")), `<w:cellIns ${REV(2)}/>`)}</w:tr>`) + p(run1("End")) + SECT;
  const { r, st } = open(docx(body));
  const done = decideIn(st, true, r.model.source!.islands);
  const out = save(r, done.doc.toJSON() as PNode), xml = xmlOf(out);
  assert.deepEqual(modelProblems("word/document.xml", parseXml(xml)), [], "no run outside a paragraph");
  assert.deepEqual(cellTexts(xml)[0], ["LIVE", "Other"]);
  assert.match(toText(done.doc.toJSON() as PNode), /LIVE/);
  assert.match(toText(accepted({ ...r.model }).doc), /LIVE/, "the accepted exports read it too");
});

test("#2 a join before a table whose first row is deleted keeps the words: they go into that row, which stays (as Word leaves it)", () => {
  const body = p(run1("MUST_SURVIVE"), `<w:rPr><w:del ${REV(1)}/></w:rPr>`) + tbl(2, `<w:tr><w:trPr><w:del ${REV(2)}/></w:trPr>${tc(p(run1("Gone")))}${tc(p(run1("Gone too")))}</w:tr><w:tr>${tc(p(run1("Stays")))}${tc(p(run1("Here")))}</w:tr>`) + p(run1("End")) + SECT;
  const { r, st } = open(docx(body));
  const done = decideIn(st, true, r.model.source!.islands);
  assert.match(done.doc.textContent, /MUST_SURVIVEGone/);
  assert.match(toText(r.model.doc), /MUST_SURVIVEGone/, "and the accepted exports read the words where Accept all puts them");
  assert.deepEqual(changes(done.doc).map((c) => c.kind), ["rDel"], "the row's own deletion is left to decide, as Word leaves it");
  assert.deepEqual(cellTexts(xmlOf(save(r, done.doc.toJSON() as PNode))), [["MUST_SURVIVEGone", "Gone too"], ["Stays", "Here"]]);
});

test("#3 a row's gridBefore is a gap the table plugin leaves alone: typing in the table keeps Word's grid and widths", () => {
  const gb = '<w:trPr><w:gridBefore w:val="1"/><w:wBefore w:w="2000" w:type="dxa"/></w:trPr>';
  const table = tbl(3, `<w:tr>${tc(p(run1("X")))}${tc(p(run1("A")), '<w:vMerge w:val="restart"/>')}${tc(p(run1("B")))}</w:tr><w:tr>${gb}${tc("<w:p/>", "<w:vMerge/>")}${tc(p(run1("D")))}</w:tr>`);
  const { r, st } = open(docx(table + p(run1("End")) + SECT));
  const typed = typeAt(st, posOf(st.doc, "X") + 1, "2");
  const t = typed.doc.child(0);
  assert.deepEqual(t.content.content.map((row) => row.childCount), [3, 2], "no cell added: row 2 is its gap and D, under A");
  const xml = xmlOf(save(r, typed.doc.toJSON() as PNode)), tblX = all(parseXml(xml), "w:tbl")[0];
  assert.equal(all(tblX, "w:gridCol").length, 3);
  assert.deepEqual(all(tblX, "w:gridCol").map((g) => g.attrs["w:w"]), ["2000", "2000", "2000"], "the widths as they were");
  const rows = all(tblX, "w:tr");
  assert.equal(kid(kid(rows[1], "w:trPr"), "w:gridBefore")?.attrs["w:val"], "1");
  assert.deepEqual(all(rows[1], "w:tc").map((c) => !!kid(kid(c, "w:tcPr"), "w:vMerge")), [true, false], "A's continuation, then D");
  assert.deepEqual(modelProblems("word/document.xml", parseXml(xml)), []);
});

test("#4 accepting a deleted row a merge ran into shortens the merge: the table keeps its two columns", () => {
  const table = tbl(2, `<w:tr>${tc(p(run1("Top")), '<w:vMerge w:val="restart"/>')}${tc(p(run1("A")))}</w:tr><w:tr><w:trPr><w:del ${REV(1)}/></w:trPr>${tc("<w:p/>", "<w:vMerge/>")}${tc(p(run1("Deleted")))}</w:tr><w:tr>${tc(p(run1("Bottom")))}${tc(p(run1("B")))}</w:tr>`);
  const { r, st } = open(docx(table + p(run1("End")) + SECT));
  const done = decideIn(st, true, r.model.source!.islands);
  const t = done.doc.child(0);
  assert.deepEqual(t.content.content.map((row) => row.childCount), [2, 2]);
  assert.equal(t.child(0).child(0).attrs.rowspan, 1, "Top no longer reaches into Bottom's row");
  const xml = xmlOf(save(r, done.doc.toJSON() as PNode));
  assert.deepEqual(cellTexts(xml), [["Top", "A"], ["Bottom", "B"]]);
  assert.equal(all(all(parseXml(xml), "w:tbl")[0], "w:gridCol").length, 2);
  // and a deleted row that started a merge the row below continues: the merge's words go with it, as in Word
  const restart = tbl(2, `<w:tr>${tc(p(run1("R1")))}${tc(p(run1("S1")))}</w:tr><w:tr><w:trPr><w:del ${REV(1)}/></w:trPr>${tc(p(run1("MERGED")), '<w:vMerge w:val="restart"/>')}${tc(p(run1("T")))}</w:tr><w:tr>${tc("<w:p/>", "<w:vMerge/>")}${tc(p(run1("U")))}</w:tr>`);
  const b = open(docx(restart + p(run1("End")) + SECT));
  const x2 = xmlOf(save(b.r, decideIn(b.st, true, b.r.model.source!.islands).doc.toJSON() as PNode));
  assert.deepEqual(cellTexts(x2), [["R1", "S1"], ["", "U"]]);
  assert.deepEqual(modelProblems("word/document.xml", parseXml(x2)), [], "no cell left continuing nothing");
});

test("#5 a table of contents' tracked changes are counted, decided, and out of the exports and the XML", async () => {
  const entry = (inner: string) => p(inner, '<w:pStyle w:val="TOC1"/>');
  const toc = `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${p(run1("Contents"), '<w:pStyle w:val="TOCHeading"/>')}${entry(run1("Heading one") + `<w:ins ${REV(1)}>${run1(" NEW")}</w:ins><w:r><w:tab/></w:r>` + run1("1"))}</w:sdtContent></w:sdt>`;
  const { r, st } = open(docx(toc + p(run1("Heading one"), '<w:pStyle w:val="Heading1"/>') + SECT));
  assert.equal(st.doc.child(0).type.name, "toc");
  assert.equal(islandRevisions(st.doc, r.model.source!.islands).length, 1, "counted");
  assert.match(toText(accepted({ ...r.model }).doc), /Heading one NEW/, "accepted: in the exports");
  const rejected = decideIn(st, false, r.model.source!.islands);
  assert.equal(islandRevisions(rejected.doc, r.model.source!.islands).length, 0, "decided");
  assert.deepEqual(rejected.doc.child(0).attrs.entries.map((e: { text: string }) => e.text), ["Heading one"]);
  assert.doesNotMatch(toText(rejected.doc.toJSON() as PNode), /NEW/);
  assert.doesNotMatch(xmlOf(save(r, rejected.doc.toJSON() as PNode)), /NEW/);
});

test("#6 a page break inside a tracked deletion or insertion carries the change: decided like words, never written as a plain break", () => {
  const body = p(run1("A") + `<w:del ${REV(1)}><w:r><w:br w:type="page"/></w:r></w:del>` + run1("B")) + p(run1("C") + `<w:ins ${REV(2)}><w:r><w:br w:type="page"/></w:r></w:ins>` + run1("D")) + SECT;
  const { r, st } = open(docx(body));
  assert.equal(changes(st.doc).length, 2, "both breaks are changes");
  // editing A and saving keeps the deletion a deletion (never a permanent break)
  const edited = typeAt(st, posOf(st.doc, "A") + 1, "a");
  const xml = xmlOf(save(r, edited.doc.toJSON() as PNode));
  assert.match(xml, /<w:del\b[^>]*>(?:(?!<\/w:del>).)*<w:br w:type="page"\/>/s, "still inside its deletion");
  assert.match(xml, /<w:ins\b[^>]*>(?:(?!<\/w:ins>).)*<w:br w:type="page"\/>/s, "still inside its insertion");
  const acc = save(r, decideIn(st, true, r.model.source!.islands).doc.toJSON() as PNode), rej = save(r, decideIn(st, false, r.model.source!.islands).doc.toJSON() as PNode);
  assert.equal((xmlOf(acc).match(/w:type="page"/g) ?? []).length, 1, "accepted: the inserted break only");
  assert.equal((xmlOf(rej).match(/w:type="page"/g) ?? []).length, 1, "rejected: the deleted break only");
  assert.doesNotMatch(xmlOf(acc) + xmlOf(rej), /<w:(ins|del) /);
});

test("#7 a code-styled paragraph that ends a section stays a paragraph: edited, its section and its header references stay", () => {
  const sect = '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>';
  const header: Part = ["header1.xml", "header", "header", `<?xml version="1.0"?><w:hdr ${W}>${p(run1("Head"))}</w:hdr>`];
  const body = p(run1("let x = 1;"), `<w:pStyle w:val="Code"/>${sect}`) + p(run1("After")) + SECT;
  const { r, st } = open(docx(body, [header]));
  assert.equal(st.doc.child(0).type.name, "paragraph");
  const edited = typeAt(st, posOf(st.doc, "let x") + 1, "e");
  const x = parseXml(xmlOf(save(r, edited.doc.toJSON() as PNode)));
  const first = all(x, "w:p")[0], sp = kid(kid(first, "w:pPr"), "w:sectPr");
  assert.ok(sp, "the section break is still on its paragraph");
  assert.equal(kid(sp, "w:headerReference")?.attrs["r:id"], "rId10");
  assert.equal(kid(sp, "w:pgSz")?.attrs["w:orient"], "landscape");
});

test("B: the content model before every save: each break of it refuses, and a fault the file already had is let through", () => {
  const story = (body: string) => `<w:document ${W}><w:body>${body}</w:body></w:document>`;
  const problems = (body: string) => modelProblems("word/document.xml", parseXml(story(body)));
  assert.deepEqual(problems(tbl(2, `<w:tr>${tc(p(run1("a")))}${tc(p(run1("b")))}</w:tr>`) + p(run1("ok"))), []);
  assert.match(problems(tbl(1, `<w:tr>${tc("<w:p/>" + run1("loose"))}</w:tr>`)).join(), /a run outside a paragraph \(in a tc\)/);
  assert.match(problems(tbl(1, `<w:tr>${tc(tbl(1, `<w:tr>${tc(p(run1("x")))}</w:tr>`))}</w:tr>`)).join(), /a table cell that doesn't end with a paragraph/);
  assert.match(problems(tbl(1, "<w:tr><w:trPr/></w:tr>")).join(), /a table row with no cell/);
  assert.match(problems(tbl(3, `<w:tr>${tc(p(run1("a")))}</w:tr>`)).join(), /a table row 1 columns wide in a table of 3/);
  assert.match(problems(tbl(1, `<w:tr>${tc(p(run1("a")))}</w:tr><w:tr>${tc("<w:p/>", "<w:vMerge/>")}</w:tr>`)).join(), /a merged cell with nothing above it to continue/);
  assert.match(problems(run1("loose in the body")).join(), /a run outside a paragraph \(in a body\)/);
  // the save: refused when an edit brings one in, let through when the file had it
  const ok = unzipSync(docx(p(run1("fine")) + SECT)), broken = { ...ok, "word/document.xml": strToU8(story(tbl(2, `<w:tr>${tc(p(run1("a")))}</w:tr>`) + SECT)) };
  assert.match(docxSaveProblem(ok, broken) ?? "", /^Not saved: the Word file wouldn't hold together \(word\/document\.xml has a table row 1 columns wide in a table of 2\)/);
  assert.equal(docxSaveProblem(broken, broken), null);
});

test("D: every kind that keeps Word XML whole is in the one registry, and its changes are counted, decided and gone from the exports", () => {
  // every node kind the editor has: the ones that keep XML whole (registry), the ones that hold blocks or inline
  // content, and the leaves that hold nothing to decide. A kind missing from all three fails here.
  const HOLDS = new Set(["doc", "paragraph", "heading", "blockquote", "bulletList", "orderedList", "listItem", "table", "tableRow", "tableCell", "tableHeader"]);
  const INLINE = new Set(["text", "hardBreak", "image", "noteRef"]); // (carry their changes as marks)
  const NOTHING = new Set(["codeBlock", "horizontalRule", "pageBreak"]); // (no marks, no attributes of a change: made only from paragraphs with none, docx-import.ts)
  for (const name of Object.keys(schema.nodes)) assert.ok(name in KEPT_KINDS || HOLDS.has(name) || INLINE.has(name) || NOTHING.has(name), `${name}: not in any list`);
  assert.equal(schema.nodes.codeBlock.spec.marks, "", "a code block can't hold a change's mark");
  // each registry kind with a change inside: counted, decided both ways, and the accepted text reads it accepted
  const xml = `<w:p><w:r><w:t>keep </w:t></w:r><w:ins ${REV(9)}><w:r><w:t>INSERTED</w:t></w:r></w:ins></w:p>`;
  const holder = (name: string): PNode => name === "toc"
    ? { type: "toc", attrs: { id: "t1", xml: `<w:sdt><w:sdtContent>${xml.replace("<w:p>", '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>')}</w:sdtContent></w:sdt>`, levels: { TOC1: 1 }, entries: [] } }
    : name === "islandBlock" ? { type: "islandBlock", attrs: { id: "b1", kind: "control", xml: `<w:sdt><w:sdtContent>${xml}</w:sdtContent></w:sdt>` } }
    : { type: "paragraph", content: [{ type: name, attrs: { id: "i1", kind: name === "islandMark" ? "marker" : "control", xml: `<w:sdt><w:sdtContent>${xml.replace(/<\/?w:p>/g, "")}</w:sdtContent></w:sdt>` } }] };
  for (const name of Object.keys(KEPT_KINDS)) {
    const doc = { type: "doc", content: [holder(name), { type: "paragraph" }] } as PNode;
    const st = realState(doc);
    assert.equal(islandRevisions(st.doc, {}).length, 1, `${name}: counted`);
    for (const accept of [true, false]) assert.equal(islandRevisions(run(st, decision(st, accept, {}, {})).doc, {}).length, 0, `${name}: decided (${accept ? "accept" : "reject"})`);
    const exported = toText(accepted({ doc, settings: undefined } as never).doc);
    if (name !== "islandMark") assert.match(exported, /INSERTED/, `${name}: the accepted text reads its insertion`);
    assert.equal(islandRevisions(schema.nodeFromJSON(accepted({ doc } as never).doc), {}).length, 0, `${name}: nothing left in the accepted text`);
  }
  // an inline kind's change: counted and decided by the text's own walker
  for (const name of INLINE) {
    if (name === "text") continue;
    const ins = { type: "insertion", attrs: { id: "7", author: "Lee Park", date: "2026-10-01" } };
    const node: PNode = name === "image" ? { type: "image", attrs: { src: "data:image/png;base64,AA==" }, marks: [ins] } as PNode : name === "noteRef" ? { type: "noteRef", attrs: { nid: "n1", kind: "footnote" }, marks: [ins] } as PNode : { type: name, marks: [ins] } as PNode;
    const st = realState({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "a" }, node] }] } as PNode);
    assert.equal(changes(st.doc).length, 1, `${name}: counted`);
    assert.equal(changes(run(st, decision(st, false, {}, {})).doc).length, 0, `${name}: decided`);
  }
});

test("D: every paragraph-level kind keeps the paragraph properties it doesn't show (its section, its own change, its mark's look)", () => {
  const sect = '<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>';
  const change = `<w:pPrChange ${REV(5)}><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange>`;
  const markLook = "<w:rPr><w:b/><w:color w:val=\"C00000\"/></w:rPr>";
  // each kind as Word writes it, each carrying all three; then something else in the document is edited and it's saved
  const kinds: [string, string][] = [
    ["paragraph", p(run1("Plain"), `<w:jc w:val="center"/>${markLook}${sect}${change}`)],
    ["heading", p(run1("Title"), `<w:pStyle w:val="Heading1"/>${markLook}${sect}${change}`)],
    ["code", p(run1("x = 1"), `<w:pStyle w:val="Code"/>${markLook}${sect}${change}`)],
    ["rule", p("", `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="808080"/></w:pBdr>${markLook}${sect}${change}`)],
    ["page break", p('<w:r><w:br w:type="page"/></w:r>', `${markLook}${sect}${change}`)],
  ];
  for (const [what, para] of kinds) {
    const { r, st } = open(docx(para + p(run1("Other")) + SECT));
    // made a kind that can carry all three (a code block, a rule, a page break can't: then it stays a paragraph)
    let at = -1;
    st.doc.forEach((n, pos) => { if (at < 0 && n.attrs.sect) at = pos; });
    assert.ok(at >= 0, `${what}: the node that ends the section carries it`);
    assert.ok(["paragraph", "heading"].includes(st.doc.nodeAt(at)!.type.name), `${what}: a ${st.doc.nodeAt(at)!.type.name}`);
    // rewritten (its alignment changed here), then saved
    const changed = run(st, st.tr.setNodeMarkup(at, undefined, { ...st.doc.nodeAt(at)!.attrs, textAlign: "justify" }));
    const x = parseXml(xmlOf(save(r, changed.doc.toJSON() as PNode)));
    const host = all(x, "w:p").find((q) => kid(kid(q, "w:pPr"), "w:sectPr"));
    assert.ok(host, `${what}: its section break is still there`);
    const pPr = kid(host!, "w:pPr")!;
    assert.equal(kid(kid(pPr, "w:sectPr"), "w:pgSz")?.attrs["w:orient"], "landscape", `${what}: its section's page`);
    assert.ok(kid(pPr, "w:pPrChange"), `${what}: its own change`);
    assert.ok(kid(kid(pPr, "w:rPr"), "w:b") && kid(kid(pPr, "w:rPr"), "w:color"), `${what}: its mark's look`);
    assert.equal(kid(pPr, "w:jc")?.attrs["w:val"], "both", `${what}: and the change made here`);
  }
});

test("A: Accept / Reject all is refused when the editor's way and the XML's way would differ, and let through when they agree", () => {
  const body = p(run1("Keep ") + `<w:ins ${REV(1)}>${run1("NEW")}</w:ins>`) + tbl(2, `<w:tr><w:trPr><w:del ${REV(2)}/></w:trPr>${tc(p(run1("Old")))}${tc(p(run1("Row")))}</w:tr><w:tr>${tc(p(run1("A")))}${tc(p(run1("B")))}</w:tr>`) + p(run1("End")) + SECT;
  const r = importDocx(docx(body));
  const doc = schema.nodeFromJSON(r.model.doc).toJSON() as PNode;
  baseline(r.model.source!, doc, r.model.comments, r.model.notes);
  const m = { ...r.model, doc };
  for (const accept of [true, false]) assert.deepEqual(crossCheck(m, schema, accept), [], `${accept ? "accept" : "reject"}: they agree`);
  // an editor that got it wrong (here: rows left undecided) is caught before anything changes
  const wrong = decideModel(m, schema, true);
  const kept = JSON.parse(JSON.stringify(m.doc)) as PNode;
  wrong.doc = { ...wrong.doc, content: [wrong.doc.content![0], kept.content![1], ...wrong.doc.content!.slice(2)] };
  assert.ok(crossCheck(m, schema, true, {}, wrong).length > 0, "a decision that differs is refused");
});
