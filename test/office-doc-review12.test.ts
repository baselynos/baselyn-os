// The review's seventh round: parts read by namespace, not by prefix; Reject all reaches every value read from a header
// or footer; merges placed on the grid past a row's gridBefore; a merge change accepted writes the merge it names;
// notes, joins and restored words inside a table kept whole decided as Word decides them; a code block holds only
// line breaks, and a page or column break lost refuses the save.
import { test } from "node:test";
import { posOf, realState, typeAt } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getSchema } from "@tiptap/core";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { BAND_FIELDS, importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { baseline } from "../src/office/doc/docx-keep.ts";
import { decideModel, keptStories, xmlRevisions } from "../src/office/doc/stories.ts";
import { accepted } from "../src/office/doc/accepted.ts";
import { toText } from "../src/office/doc/markdown.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { Pkg, canonicalXml } from "../src/office/doc/ooxml.ts";
import { packageProblems } from "../src/office/doc/docx-check.ts";
import { all, kid, parseXml } from "../src/office/xml.ts";
import type { PNode } from "../src/office/doc/model.ts";

const schema = getSchema(docExtensions());
const WNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const W = `xmlns:w="${WNS}" xmlns:r="${RNS}"`;
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const T = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const REV = (id: number) => `w:id="${id}" w:author="Lee Park" w:date="2026-10-01T09:00:00Z"`;
const run = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const dRun = (t: string) => `<w:r><w:delText xml:space="preserve">${t}</w:delText></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${p(run(inner))}</w:tc>`;
const tbl = (cols: number, rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="${cols * 2000}" w:type="dxa"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(cols)}</w:tblGrid>${rows}</w:tbl>`;
const SECT = "<w:sectPr/>";
type Part = [string, string, string, string]; // name, content type kind, relationship kind, xml
/** A small Word file's parts: its body, and parts besides; `rels` replaces word/_rels/document.xml.rels. */
function parts(body: string, extra: Part[] = [], over: Record<string, string> = {}) {
  const rel = (id: string, kind: string, target: string) => `<Relationship Id="${id}" Type="${T}${kind}" Target="${target}"/>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${CT}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}styles+xml"/>${extra.map(([n, ct]) => `<Override PartName="/word/${n}" ContentType="${CT}${ct}+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${T}officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships xmlns="${RELS}">${rel("rId2", "styles", "styles.xml")}${extra.map(([n, , kind], i) => rel(`rId${10 + i}`, kind, n)).join("")}</Relationships>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}</w:body></w:document>`,
    "word/styles.xml": `<?xml version="1.0"?><w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr></w:style></w:styles>`,
    ...Object.fromEntries(extra.map(([n, , , xml]) => [`word/${n}`, xml])),
    ...over,
  };
  return files;
}
const zip = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
const docx = (body: string, extra: Part[] = [], over: Record<string, string> = {}) => zip(parts(body, extra, over));
/** Opened as the editor opens it (its baseline from the schema-checked document). */
function open(bytes: Uint8Array) {
  const r = importDocx(bytes);
  const doc = schema.nodeFromJSON(r.model.doc).toJSON() as PNode;
  if (r.model.source) baseline(r.model.source, doc, r.model.comments, r.model.notes);
  return { ...r, model: { ...r.model, doc } };
}
const texts = (n: PNode): PNode[] => (n.type === "text" ? [n] : (n.content ?? []).flatMap(texts));
const saved = async (m: Parameters<typeof exportDocx>[0]) => unzipSync(await exportDocx(m));
const pdfText = async (m: Parameters<typeof exportPdf>[0]) => {
  const pdf = await exportPdf(m);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: pdf.bytes.slice(), verbosity: 0 }).promise;
  let out = "";
  for (let i = 1; i <= doc.numPages; i++) out += ((await (await doc.getPage(i)).getTextContent()).items as { str: string }[]).map((x) => x.str).join(" ");
  return out;
};

test("#1 a part is read by namespace: prefixed relationships keep their ids, and a document under another prefix opens", async () => {
  // the relationships under a prefix of their own: rId1 is the link already there
  const rels = `<?xml version="1.0"?><rel:Relationships xmlns:rel="${RELS}"><rel:Relationship Id="rId1" Type="${T}hyperlink" Target="https://old.example/" TargetMode="External"/><rel:Relationship Id="rId2" Type="${T}styles" Target="styles.xml"/></rel:Relationships>`;
  const body = p(`<w:hyperlink r:id="rId1">${run("Old link")}</w:hyperlink>`) + p(run("New link here.")) + SECT;
  const bytes = docx(body, [], { "word/_rels/document.xml.rels": rels });
  assert.deepEqual(new Pkg(unzipSync(bytes)).rels("word/document.xml").map((r) => r.id), ["rId1", "rId2"]);
  const r = open(bytes);
  const t = texts(r.model.doc).find((x) => /New link/.test(x.text ?? ""))!;
  t.marks = [...(t.marks ?? []), { type: "link", attrs: { href: "https://new.example/" } } as never];
  const out = await saved(r.model);
  const list = all(parseXml(canonicalXml(strFromU8(out["word/_rels/document.xml.rels"]))), "Relationship");
  const ids = list.map((x) => x.attrs.Id);
  assert.equal(new Set(ids).size, ids.length, `no id twice: ${ids.join(", ")}`);
  assert.equal(list.find((x) => x.attrs.Id === "rId1")?.attrs.Target, "https://old.example/", "the old link still points where it did");
  const doc = strFromU8(out["word/document.xml"]);
  const newId = list.find((x) => x.attrs.Target === "https://new.example/")?.attrs.Id;
  assert.ok(newId && newId !== "rId1");
  assert.match(doc, new RegExp(`r:id="${newId}"[^>]*>[\\s\\S]*New link`));
  // G1 reads them the same way: two prefixed relationships with one id are caught
  const twice = `<?xml version="1.0"?><rel:Relationships xmlns:rel="${RELS}"><rel:Relationship Id="rId2" Type="${T}styles" Target="styles.xml"/><rel:Relationship Id="rId2" Type="${T}hyperlink" Target="https://x.example/" TargetMode="External"/></rel:Relationships>`;
  assert.match(packageProblems(unzipSync(docx(p(run("x")) + SECT, [], { "word/_rels/document.xml.rels": twice }))).join("\n"), /two relationships with the id rId2/);
  // a whole document under the default namespace, or under ns0: read as w:
  for (const doc0 of [
    `<?xml version="1.0"?><document xmlns="${WNS}" xmlns:r="${RNS}"><body><p><r><t>Default namespace</t></r></p><sectPr/></body></document>`,
    `<?xml version="1.0"?><ns0:document xmlns:ns0="${WNS}"><ns0:body><ns0:p><ns0:pPr><ns0:jc ns0:val="center"/></ns0:pPr><ns0:r><ns0:t>Under ns0</ns0:t></ns0:r></ns0:p><ns0:sectPr/></ns0:body></ns0:document>`,
  ]) {
    const back = open(docx("", [], { "word/document.xml": doc0 }));
    assert.match(toText(back.model.doc), /Default namespace|Under ns0/);
    if (/ns0/.test(doc0)) assert.equal(back.model.doc.content![0].attrs?.textAlign, "center");
    // edited and saved: the package holds together, and the words are there
    texts(back.model.doc)[0].text += ", edited";
    const again = importDocx(await exportDocx(back.model));
    assert.match(toText(again.model.doc), /, edited/);
  }
  // a known prefix bound to some other namespace isn't taken for ours
  assert.equal(canonicalXml(`<x:a xmlns:x="${WNS}" xmlns:w="urn:other"><w:b/></x:a>`), `<w:a xmlns:w="${WNS}" xmlns:ns-w="urn:other"><ns-w:b/></w:a>`);
  // Word's own text: unchanged, character for character
  const word = `<w:document xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w="${WNS}"  mc:Ignorable="w14"><w:body/></w:document>`;
  assert.equal(canonicalXml(word), word);
});

test("#2 Reject all reaches every value read from the headers and footers: the page number's words too, in the PDF", async () => {
  const ins = (n: number, t: string) => `<w:ins ${REV(n)}>${run(t)}</w:ins>`;
  const page = '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>';
  const band = (tag: string, inner: string) => `<?xml version="1.0"?><w:${tag} ${W}>${p(inner)}</w:${tag}>`;
  const make = (decided: boolean) => {
    const extra: Part[] = [
      ["header1.xml", "header", "header", band("hdr", (decided ? "" : ins(1, "PRIVATE_PREFIX ")) + page)],
      ["footer1.xml", "footer", "footer", band("ftr", (decided ? "" : ins(2, "PRIVATE_FOOTER ")) + run("Foot"))],
      ["header2.xml", "header", "header", band("hdr", (decided ? "" : ins(3, "PRIVATE_EVEN_HEAD ")) + run("Even head"))],
      ["footer2.xml", "footer", "footer", band("ftr", (decided ? "" : ins(4, "PRIVATE_EVEN_FOOT ")) + run("Even foot"))],
    ];
    const sect = `<w:sectPr><w:headerReference w:type="default" r:id="rId10"/><w:footerReference w:type="default" r:id="rId11"/><w:headerReference w:type="even" r:id="rId12"/><w:footerReference w:type="even" r:id="rId13"/></w:sectPr>`;
    return docx(p(run("Body text.")) + sect, extra);
  };
  const r = open(make(false));
  assert.equal(r.model.settings.pageNumberPrefix, "PRIVATE_PREFIX ", "as opened: the inserted words are accepted");
  const rejected = decideModel(r.model, schema, false);
  const now = accepted(rejected).settings, want = importDocx(make(true)).model.settings;
  // every cached value, walked: each is what the importer reads from the rejected parts
  for (const f of BAND_FIELDS) {
    assert.equal(now[f], want[f], `${f} after Reject all`);
    assert.doesNotMatch(String(now[f]), /PRIVATE/, f);
  }
  assert.equal(now.pageNumber, "header-left");
  const printed = await pdfText(rejected);
  assert.doesNotMatch(printed, /PRIVATE_PREFIX/);
  assert.match(printed, /Body text\./);
  // a value the owner set in Page setup stays his own
  const own = accepted({ ...rejected, settings: { ...rejected.settings, pageNumberPrefix: "Page " } }).settings;
  assert.equal(own.pageNumberPrefix, "Page ");
});

test("#3 a vertical merge lands on the grid past the row's gridBefore and before its gridAfter, written and read", async () => {
  const gb = (n: number) => `<w:trPr><w:gridBefore w:val="${n}"/><w:wBefore w:w="2000" w:type="dxa"/></w:trPr>`;
  const ga = (n: number) => `<w:trPr><w:gridAfter w:val="${n}"/><w:wAfter w:w="2000" w:type="dxa"/></w:trPr>`;
  // row 1: X, A (merging down), B; row 2 starts one column in: A continues, then D
  const table = tbl(3, `<w:tr>${tc("X")}${tc("A", '<w:vMerge w:val="restart"/>')}${tc("B")}</w:tr><w:tr>${gb(1)}${tc("", "<w:vMerge/>")}${tc("D")}</w:tr>`);
  // and one whose rows stop a column short: Y, C (merging down); Z, C continues
  const after = tbl(3, `<w:tr>${ga(1)}${tc("Y")}${tc("C", '<w:vMerge w:val="restart"/>')}</w:tr><w:tr>${ga(1)}${tc("Z")}${tc("", "<w:vMerge/>")}</w:tr>`);
  const r = open(docx(table + p(run("Between")) + after + SECT));
  const [t1, t2] = r.model.doc.content!.filter((n) => n.type === "table");
  assert.equal(t1.content![0].content![1].attrs?.rowspan, 2, "A spans two rows");
  assert.equal(t2.content![0].content![1].attrs?.rowspan, 2, "C spans two rows");
  // edited (typed into, through the editor's own plugins: its table plugin leaves the gaps alone), so both tables are
  // written out again
  let st = realState(r.model.doc);
  st = typeAt(st, posOf(st.doc, "X") + 1, "2");
  st = typeAt(st, posOf(st.doc, "Y") + 1, "2");
  r.model.doc = st.doc.toJSON() as PNode;
  const out = await saved(r.model);
  const tbls = all(parseXml(strFromU8(out["word/document.xml"])), "w:tbl");
  const cells = (tr: ReturnType<typeof all>[number]) => all(tr, "w:tc").map((c) => { const vm = kid(kid(c, "w:tcPr"), "w:vMerge"); return `${vm ? (vm.attrs["w:val"] === "restart" ? "R" : "C") : "-"}${all(c, "w:t").map((x) => x.kids.join("")).join("")}`; });
  const rows1 = all(tbls[0], "w:tr");
  assert.deepEqual(rows1.map(cells), [["-X2", "RA", "-B"], ["C", "-D"]], "row 2: A's continuation first, then D");
  assert.equal(kid(kid(rows1[1], "w:trPr"), "w:gridBefore")?.attrs["w:val"], "1");
  assert.equal(all(tbls[0], "w:gridCol").length, 3);
  const rows2 = all(tbls[1], "w:tr");
  assert.deepEqual(rows2.map(cells), [["-Y2", "RC"], ["-Z", "C"]], "no empty cell where gridAfter is");
  assert.equal(all(tbls[1], "w:gridCol").length, 3, "the grid keeps the column the rows leave out");
  // read back: the same merges
  const back = importDocx(zipSync(out)).model.doc.content!.filter((n) => n.type === "table");
  assert.equal(back[0].content![0].content![1].attrs?.rowspan, 2);
  assert.equal(back[1].content![0].content![1].attrs?.rowspan, 2);
  // reading: a merge doesn't run through a row's gridBefore: the third row's continuation starts its own
  const gap = tbl(2, `<w:tr>${tc("Top", '<w:vMerge w:val="restart"/>')}${tc("1")}</w:tr><w:tr>${gb(1)}${tc("2")}</w:tr><w:tr>${tc("Orphan", "<w:vMerge/>")}${tc("3")}</w:tr>`);
  const g = importDocx(docx(gap + SECT)).model.doc.content!.find((n) => n.type === "table")!;
  assert.equal(g.content![0].content![0].attrs?.rowspan ?? 1, 1, "Top doesn't reach past the gap");
});

test("#4 a merge change accepted writes the merge it names (cellMerge's vMerge alone, as Microsoft's example has it); rejected, the earlier one", async () => {
  const tcm = (inner: string, pr: string) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${pr}</w:tcPr>${p(run(inner))}</w:tc>`;
  const table = `<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${tcm("Top", '<w:vMerge w:val="restart"/>')}</w:tr><w:tr>${tcm("Bottom", `<w:cellMerge ${REV(1)} w:vMerge="cont" w:vMergeOrig="rest"/>`)}</w:tr></w:tbl>`;
  const r = open(docx(table + p(run("End")) + SECT));
  const second = async (accept: boolean) => {
    const xml = strFromU8((await saved(decideModel(r.model, schema, accept)))["word/document.xml"]);
    assert.doesNotMatch(xml, /cellMerge/);
    return all(all(parseXml(xml), "w:tr")[1], "w:tc")[0];
  };
  const a = await second(true);
  const vm = kid(kid(a, "w:tcPr"), "w:vMerge");
  assert.ok(vm && vm.attrs["w:val"] === undefined, "accepted: the cell continues the one above");
  assert.deepEqual(kid(a, "w:tcPr")!.kids.filter((k) => typeof k !== "string").map((k) => (k as { tag: string }).tag), ["w:tcW", "w:vMerge"], "in its place in tcPr");
  assert.equal(all(a, "w:t").length, 0, "and keeps no words of its own, as Word empties it");
  const b = await second(false);
  assert.equal(kid(kid(b, "w:tcPr"), "w:vMerge")?.attrs["w:val"], "restart", "rejected: it starts its own again (vMergeOrig)");
  assert.match(all(b, "w:t").map((x) => x.kids.join("")).join(""), /Bottom/);
});

const NOTES = (extra: string) => `<?xml version="1.0"?><w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>${extra}</w:footnotes>`;
test("#5 a note referred to only from a table kept whole is decided with everything else, counted, and saved decided", async () => {
  const note = `<w:footnote w:id="3"><w:p><w:r><w:footnoteRef/></w:r>${run(" Kept ")}<w:ins ${REV(5)}>${run("NEWNOTE")}</w:ins></w:p></w:footnote>`;
  const table = tbl(2, `<w:tr>${`<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(run("Cell") + '<w:r><w:footnoteReference w:id="3"/></w:r>')}</w:tc>`}${tc("Gone", `<w:cellDel ${REV(6)}/>`)}</w:tr>`);
  const r = open(docx(table + p(run("End")) + SECT, [["footnotes.xml", "footnotes", "footnotes", NOTES(note)]]));
  // the note's change is counted with the others
  assert.equal(keptStories(r.model.source!).flatMap((x) => xmlRevisions(x)).length, 1);
  const notesAfter = async (accept: boolean) => strFromU8((await saved(decideModel(r.model, schema, accept)))["word/footnotes.xml"]);
  const rejected = await notesAfter(false);
  assert.doesNotMatch(rejected, /NEWNOTE/);
  assert.match(rejected, /Kept/);
  const acc = await notesAfter(true);
  assert.match(acc, /NEWNOTE/);
  assert.doesNotMatch(acc, /<w:ins\b/);
  // nothing left to decide once it's decided
  const done = decideModel(r.model, schema, false);
  assert.equal(keptStories(done.source!).flatMap((x) => xmlRevisions(x)).length, 1, "(the opened XML)");
  assert.deepEqual(decideModel(done, schema, true).decisions, done.decisions, "a second Accept all records nothing more");
});

test("#6 a paragraph whose mark is deleted joins a table kept whole: its words go into the first cell, as Word does", async () => {
  const body = p(run("Join"), `<w:rPr><w:del ${REV(7)}/></w:rPr>`) + tbl(2, `<w:tr>${tc("ed")}${tc("Gone", `<w:cellDel ${REV(8)}/>`)}</w:tr>`) + p(run("End")) + SECT;
  const r = open(docx(body));
  const island = r.model.doc.content!.find((n) => n.type === "islandBlock")!;
  assert.match(String(island.attrs?.text), /^Join\ned/, "the paragraph is kept with the table");
  const accept = decideModel(r.model, schema, true);
  assert.match(toText(accept.doc), /Joined/);
  const xml = strFromU8((await saved(accept))["word/document.xml"]);
  const rows = all(parseXml(xml), "w:tr");
  assert.equal(all(rows[0], "w:tc").length, 1, "the deleted cell is gone");
  assert.equal(all(all(rows[0], "w:tc")[0], "w:t").map((x) => x.kids.join("")).join(""), "Joined");
  assert.doesNotMatch(xml, />Join<\/w:t><\/w:r><\/w:p><w:tbl/, "no paragraph of its own before the table");
  // rejected: the paragraph stays one of its own, the cell stays
  const reject = strFromU8((await saved(decideModel(r.model, schema, false)))["word/document.xml"]);
  assert.match(reject, /Join<\/w:t><\/w:r><\/w:p><w:tbl>/);
  assert.match(reject, /Gone/);
});

test("#7 rejecting words all deleted inside something kept whole (a content control, a table) brings them back to the editor's text and every export", async () => {
  const gone = `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(`<w:del ${REV(9)}>${dRun("RESTORED_TEXT")}</w:del>`)}</w:tc>`;
  const island = (m: PNode) => m.content!.find((n) => n.type === "islandBlock")!;
  // a content control whose only words are deleted: it opens showing nothing
  const bare = open(docx(`<w:sdt><w:sdtPr><w:alias w:val="Box"/></w:sdtPr><w:sdtContent>${p(`<w:del ${REV(11)}>${dRun("RESTORED_TEXT")}</w:del>`)}</w:sdtContent></w:sdt>` + p(run("End")) + SECT));
  assert.equal(island(bare.model.doc).attrs?.text ?? "", "", "as opened: deleted");
  const back = decideModel(bare.model, schema, false);
  assert.equal(island(back.doc).attrs?.text, "RESTORED_TEXT");
  assert.match(toText(back.doc), /RESTORED_TEXT/);
  assert.match(await pdfText(back), /RESTORED_TEXT/);
  assert.match(strFromU8((await saved(back))["word/document.xml"]), /<w:t[^>]*>RESTORED_TEXT</);
  // with other words beside them: the same, and the inserted cell goes; accepted, they're gone and it stays
  const r = open(docx(tbl(2, `<w:tr>${tc("Keep")}${gone}</w:tr><w:tr>${tc("x")}${tc("y", `<w:cellIns ${REV(10)}/>`)}</w:tr>`) + p(run("End")) + SECT));
  const rejected = decideModel(r.model, schema, false);
  assert.equal(island(rejected.doc).attrs?.text, "Keep\nRESTORED_TEXT\nx");
  const acc = decideModel(r.model, schema, true);
  assert.doesNotMatch(toText(acc.doc), /RESTORED_TEXT/);
  assert.equal(island(acc.doc).attrs?.text, "Keep\nx\ny");
});

test("#8 a code block holds text and tabs only: a line, column or page break keeps the paragraph (in the code style's look), and losing one refuses the save", async () => {
  const code = (inner: string) => p(inner, '<w:pStyle w:val="Code"/>');
  const body = code('<w:r><w:t>let a = 1;</w:t><w:br/><w:t>let b = 2;</w:t></w:r>') + code('<w:r><w:t>left</w:t><w:br w:type="column"/><w:t>right</w:t></w:r>') + code('<w:r><w:t>wrap</w:t><w:br w:type="textWrapping"/><w:t>ped</w:t></w:r>') + p(run("End")) + SECT;
  const bytes = docx(body);
  const r = open(bytes);
  // (a code block's lines are its paragraphs, so a line break in one would come back as two: review round 9, #4)
  assert.deepEqual(r.model.doc.content!.map((n) => n.type), ["paragraph", "paragraph", "paragraph", "paragraph"]);
  assert.deepEqual(r.model.doc.content!.map((n) => !!n.attrs?.codeStyle), [true, true, true, false], "in the code style's look");
  // the column break is still there once the paragraph is edited and saved
  texts(r.model.doc.content![1])[0].text = "left, edited";
  assert.match(strFromU8((await saved(r.model))["word/document.xml"]), /left, edited[\s\S]*<w:br w:type="column"\/>[\s\S]*right/);
  // G2 counts breaks by type: one the editor never had (as the code block once dropped it) refuses the save
  for (const [kind, br] of [["column", '<w:br w:type="column"/>'], ["page", '<w:br w:type="page"/>']] as const) {
    const b = docx(p(`<w:r><w:t>one</w:t>${br}<w:t>two</w:t></w:r>`) + p(run("Other.")) + SECT);
    const m = importDocx(b);
    const lost = JSON.parse(JSON.stringify(m.model.doc)) as PNode;
    // (either break is a piece of its paragraph: extensions.ts PageBreak)
    lost.content![0].content = lost.content![0].content!.filter((n) => n.type !== "island");
    baseline(m.model.source!, lost, m.model.comments, m.model.notes);
    texts(lost)[0].text = "one, edited";
    await assert.rejects(exportDocx({ ...m.model, doc: lost }), (e: Error) => new RegExp(`^Not saved: a ${kind} break would have been lost`).test(e.message), kind);
    // taken out by the owner: allowed
    const own = open(b);
    own.model.doc.content![0].content = own.model.doc.content![0].content!.filter((n) => n.type !== "island");
    await exportDocx(own.model);
  }
});
