// The differential matrix: every Accept all / Reject all made two ways must give the same document. One way is the
// editor's (the file opened, the decision made in the editor's own state with every plugin it runs, saved); the other
// is the file's own XML decided (stories.ts decideXml, which the Word oracle holds to Word's answers). The files are
// made here from three choices: a kind of tracked change × where it sits × what's next to it. Synthetic words and
// reviewer names only. No DOM.
import { strToU8, unzipSync, zipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { baseline } from "../src/office/doc/docx-keep.ts";
import { decision, decideModel, decideNotes, decided, keptStories, xmlRevisions } from "../src/office/doc/stories.ts";
import { decidedInXml } from "../src/office/doc/crosscheck.ts";
import { digest, disagreements } from "../src/office/doc/digest.ts";
import { docxSaveProblem } from "../src/office/doc/docx-check.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { realEditor, realState, run } from "./doc-editor.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const A = "Reviewer A", DATE = "2026-10-01T09:00:00Z";
const t = (s: string) => `<w:t xml:space="preserve">${s}</w:t>`;
const run1 = (s: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}${t(s)}</w:r>`;
const dRun = (s: string) => `<w:r><w:delText xml:space="preserve">${s}</w:delText></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
type Ctx = { rev: () => string; id: () => number };
const tc = (inner: string, pr = "", w = 2000) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${pr}</w:tcPr>${inner}</w:tc>`;
const tbl = (cols: number, rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="${cols * 2000}" w:type="dxa"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(cols)}</w:tblGrid>${rows}</w:tbl>`;

/** A kind of tracked change, as blocks (`para`: paragraphs only, so it can sit in a table of contents). */
type Kind = { name: string; para?: boolean; blocks: (k: Ctx) => string };
export const KINDS: Kind[] = [
  { name: "ins", para: true, blocks: (k) => p(run1("Keep ") + `<w:ins ${k.rev()}>${run1("NEW")}</w:ins>`) },
  { name: "del", para: true, blocks: (k) => p(run1("Keep ") + `<w:del ${k.rev()}>${dRun("OLD")}</w:del>`) },
  { name: "mark-ins", para: true, blocks: (k) => p(run1("Alpha"), `<w:rPr><w:ins ${k.rev()}/></w:rPr>`) + p(run1("Beta")) },
  { name: "mark-del", para: true, blocks: (k) => p(run1("Alpha"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) + p(run1("Beta")) },
  // a deleted mark right before whatever comes next: its words join that
  { name: "join-next", para: true, blocks: (k) => p(run1("Join"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) },
  { name: "move", blocks: (k) => { const n = k.id(); return p(`<w:moveFromRangeStart w:id="${n}" w:author="${A}" w:date="${DATE}" w:name="mv${n}"/><w:moveFrom ${k.rev()}>${run1("Moved")}</w:moveFrom><w:moveFromRangeEnd w:id="${n}"/>` + run1(" stays")) + p(run1("Here ") + `<w:moveToRangeStart w:id="${n + 1000}" w:author="${A}" w:date="${DATE}" w:name="mv${n}"/><w:moveTo ${k.rev()}>${run1("Moved")}</w:moveTo><w:moveToRangeEnd w:id="${n + 1000}"/>`); } },
  { name: "ppr", para: true, blocks: (k) => p(run1("Centred"), `<w:jc w:val="center"/><w:pPrChange ${k.rev()}><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange>`) },
  { name: "rpr", para: true, blocks: (k) => p(`<w:r><w:rPr><w:b/><w:rPrChange ${k.rev()}><w:rPr/></w:rPrChange></w:rPr>${t("Bold")}</w:r>`) },
  { name: "break-ins", blocks: (k) => p(run1("A") + `<w:ins ${k.rev()}><w:r><w:br w:type="page"/></w:r></w:ins>` + run1("B")) },
  { name: "break-del", blocks: (k) => p(run1("A") + `<w:del ${k.rev()}><w:r><w:br w:type="page"/></w:r></w:del>` + run1("B")) },
  { name: "row-ins", blocks: (k) => tbl(2, `<w:tr>${tc(p(run1("R1")))}${tc(p(run1("S1")))}</w:tr><w:tr><w:trPr><w:ins ${k.rev()}/></w:trPr>${tc(p(run1("R2")))}${tc(p(run1("S2")))}</w:tr>`) },
  { name: "row-del", blocks: (k) => tbl(2, `<w:tr>${tc(p(run1("R1")))}${tc(p(run1("S1")))}</w:tr><w:tr><w:trPr><w:del ${k.rev()}/></w:trPr>${tc(p(run1("R2")))}${tc(p(run1("S2")))}</w:tr>`) },
  { name: "cell-ins", blocks: (k) => tbl(2, `<w:tr>${tc(p(run1("C1")))}${tc(p(run1("C2")), `<w:cellIns ${k.rev()}/>`)}</w:tr>`) },
  { name: "cell-del", blocks: (k) => tbl(2, `<w:tr>${tc(p(run1("C1")))}${tc(p(run1("C2")), `<w:cellDel ${k.rev()}/>`)}</w:tr>`) },
  { name: "merge", blocks: (k) => tbl(1, `<w:tr>${tc(p(run1("Top")), '<w:vMerge w:val="restart"/>')}</w:tr><w:tr>${tc(p(run1("Bottom")), `<w:cellMerge ${k.rev()} w:vMerge="cont" w:vMergeOrig="rest"/>`)}</w:tr>`) },
  // a row deleted whose first cell continues a merge from above (finding 4)
  { name: "merged-row-del", blocks: (k) => tbl(2, `<w:tr>${tc(p(run1("Top")), '<w:vMerge w:val="restart"/>')}${tc(p(run1("A")))}</w:tr><w:tr><w:trPr><w:del ${k.rev()}/></w:trPr>${tc("<w:p/>", "<w:vMerge/>")}${tc(p(run1("Deleted")))}</w:tr><w:tr>${tc(p(run1("Bottom")))}${tc(p(run1("B")))}</w:tr>`) },
  // a row deleted whose first cell starts a merge the row below continues (Word: the merge's words go with the row)
  { name: "restart-row-del", blocks: (k) => tbl(2, `<w:tr>${tc(p(run1("R1")))}${tc(p(run1("S1")))}</w:tr><w:tr><w:trPr><w:del ${k.rev()}/></w:trPr>${tc(p(run1("MERGED")), '<w:vMerge w:val="restart"/>')}${tc(p(run1("T")))}</w:tr><w:tr>${tc("<w:p/>", "<w:vMerge/>")}${tc(p(run1("U")))}</w:tr>`) },
];

/** What comes after the change in its story (or, `before`, ahead of it). */
type Next = { name: string; blocks: (k: Ctx) => string; before?: boolean; table?: boolean };
export const NEXTS: Next[] = [
  { name: "none", blocks: () => "" },
  { name: "table", table: true, blocks: () => tbl(2, `<w:tr>${tc(p(run1("ed")))}${tc(p(run1("T2")))}</w:tr>`) },
  { name: "empty-cell", table: true, blocks: () => tbl(2, `<w:tr>${tc("<w:p/>")}${tc(p(run1("T2")))}</w:tr>`) },
  { name: "merged", table: true, blocks: () => tbl(2, `<w:tr>${tc(p(run1("M1")), '<w:vMerge w:val="restart"/>')}${tc(p(run1("M2")))}</w:tr><w:tr>${tc("<w:p/>", "<w:vMerge/>")}${tc(p(run1("M3")))}</w:tr>`) },
  { name: "grid", table: true, blocks: () => tbl(3, `<w:tr>${tc(p(run1("G1")))}${tc(p(run1("G2")), '<w:vMerge w:val="restart"/>')}${tc(p(run1("G3")))}</w:tr><w:tr><w:trPr><w:gridBefore w:val="1"/><w:wBefore w:w="2000" w:type="dxa"/></w:trPr>${tc("<w:p/>", "<w:vMerge/>")}${tc(p(run1("G4")))}</w:tr>`) },
  { name: "deleted-row", table: true, blocks: (k) => tbl(2, `<w:tr><w:trPr><w:del ${k.rev()}/></w:trPr>${tc(p(run1("GONE")))}${tc(p(run1("GONE2")))}</w:tr><w:tr>${tc(p(run1("STAYS")))}${tc(p(run1("S2")))}</w:tr>`) },
  { name: "kept-table", table: true, blocks: (k) => tbl(2, `<w:tr>${tc(p(run1("K1")))}${tc(p(run1("K2")), `<w:cellIns ${k.rev()}/>`)}</w:tr>`) },
  { name: "table-before", before: true, table: true, blocks: () => tbl(1, `<w:tr>${tc(p(run1("Above")))}</w:tr>`) },
];

/** Where the change sits. */
type Where = "body" | "cell" | "kept-table" | "textbox" | "control" | "toc" | "header" | "footer" | "footnote" | "endnote";
export const WHERES: Where[] = ["body", "cell", "kept-table", "textbox", "control", "toc", "header", "footer", "footnote", "endnote"];

export type Case = { name: string; files: Record<string, string> };
/** The file for one kind of change, in one place, next to one thing (null: a combination Word has no form for). */
export function fileFor(kind: Kind, where: Where, next: Next): Record<string, string> | null {
  if (where === "toc" && (!kind.para || next.table)) return null; // (a table of contents holds its entries' paragraphs)
  let n = 100;
  const k: Ctx = { id: () => n++, rev: () => `w:id="${n++}" w:author="${A}" w:date="${DATE}"` };
  const unit = kind.blocks(k), near = next.blocks(k);
  // blocks in a story end on a paragraph (a cell, a note, a box must)
  const story = (next.before ? near + unit : unit + near) + p(run1("End"));
  const blocks: Record<string, string> = { body: "", header: p(run1("Head")), footer: p(run1("Foot")), footnote: "", endnote: "" };
  const toc1 = (x: string) => x.replace(/<w:p>(?!<w:pPr>)/g, '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>').replace(/<w:p><w:pPr>(?!<w:pStyle)/g, '<w:p><w:pPr><w:pStyle w:val="TOC1"/>');
  const box = (inner: string) => `<w:r><w:pict><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype><v:shape id="Box1" o:spid="_x0000_s1026" type="#_x0000_t202" style="width:240pt;height:160pt"><v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
  switch (where) {
    case "body": blocks.body = story; break;
    case "cell": blocks.body = tbl(1, `<w:tr>${tc(story)}</w:tr>`) + p(run1("After")); break;
    case "kept-table": blocks.body = tbl(2, `<w:tr>${tc(story)}${tc(p(run1("Other")), `<w:cellIns ${k.rev()}/>`)}</w:tr>`) + p(run1("After")); break;
    case "textbox": blocks.body = p(run1("Box: ") + box(story)) + p(run1("After")); break;
    case "control": blocks.body = `<w:sdt><w:sdtPr><w:id w:val="4242"/></w:sdtPr><w:sdtContent>${story}</w:sdtContent></w:sdt>` + p(run1("After")); break;
    case "toc": blocks.body = `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${p(run1("Contents"), '<w:pStyle w:val="TOCHeading"/>')}${toc1(unit)}</w:sdtContent></w:sdt>` + p(run1("After")); break;
    case "header": blocks.header = story; break;
    case "footer": blocks.footer = story; break;
    case "footnote": blocks.footnote = story; break;
    case "endnote": blocks.endnote = story; break;
  }
  const decl = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const ref = (tag: string, id: number) => `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${tag} w:id="${id}"/></w:r>`;
  const noteHead = (tag: string) => p(`<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${tag}/></w:r>${run1(" Note.")}`);
  const seps = (tag: string) => `<w:${tag} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${tag}><w:${tag} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${tag}>`;
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${REL}${type}" Target="${target}"/>`;
  const over = (part: string, type: string) => `<Override PartName="/word/${part}" ContentType="${CT}${type}+xml"/>`;
  const style = (id: string, name: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/></w:style>`;
  const sect = `<w:sectPr><w:headerReference w:type="default" r:id="rId3"/><w:footerReference w:type="default" r:id="rId4"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
  return {
    "[Content_Types].xml": `${decl}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${over("document.xml", "document.main")}${over("styles.xml", "styles")}${over("settings.xml", "settings")}${over("header1.xml", "header")}${over("footer1.xml", "footer")}${over("footnotes.xml", "footnotes")}${over("endnotes.xml", "endnotes")}</Types>`,
    "_rels/.rels": `${decl}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "officeDocument", "word/document.xml")}</Relationships>`,
    "word/_rels/document.xml.rels": `${decl}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "settings", "settings.xml")}${rel("rId2", "styles", "styles.xml")}${rel("rId3", "header", "header1.xml")}${rel("rId4", "footer", "footer1.xml")}${rel("rId5", "footnotes", "footnotes.xml")}${rel("rId6", "endnotes", "endnotes.xml")}</Relationships>`,
    "word/document.xml": `${decl}<w:document ${W}><w:body>${blocks.body}${p(run1("Notes") + ref("footnoteReference", 1) + ref("endnoteReference", 1))}${sect}</w:body></w:document>`,
    "word/styles.xml": `${decl}<w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style("TOC1", "toc 1")}${style("TOCHeading", "TOC Heading")}</w:styles>`,
    "word/settings.xml": `${decl}<w:settings ${W}><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr><w:endnotePr><w:endnote w:id="-1"/><w:endnote w:id="0"/></w:endnotePr></w:settings>`,
    "word/header1.xml": `${decl}<w:hdr ${W}>${blocks.header}</w:hdr>`,
    "word/footer1.xml": `${decl}<w:ftr ${W}>${blocks.footer}</w:ftr>`,
    "word/footnotes.xml": `${decl}<w:footnotes ${W}>${seps("footnote")}<w:footnote w:id="1">${noteHead("footnoteRef")}${blocks.footnote}</w:footnote></w:footnotes>`,
    "word/endnotes.xml": `${decl}<w:endnotes ${W}>${seps("endnote")}<w:endnote w:id="1">${noteHead("endnoteRef")}${blocks.endnote}</w:endnote></w:endnotes>`,
  };
}
/** Every combination there is a file for. */
export function differentialCases(): Case[] {
  const out: Case[] = [];
  for (const kind of KINDS) for (const where of WHERES) for (const next of NEXTS) {
    const files = fileFor(kind, where, next);
    if (files) out.push({ name: `${kind.name} / ${where} / ${next.name}`, files });
  }
  return out;
}

export const zipOf = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
/** The editor's way: opened as the editor opens it, decided in its own state (every plugin it runs), saved. */
export function editorWay(bytes: Uint8Array, accept: boolean): Record<string, Uint8Array> {
  const r = importDocx(bytes), src = r.model.source!;
  let st = realState(r.model.doc as PNode);
  baseline(src, st.doc.toJSON() as PNode, r.model.comments, r.model.notes);
  const islands = src.islands ?? {}, schema = realEditor().schema;
  st = run(st, decision(st, accept, {}, islands));
  const notes = r.model.notes ? decideNotes(r.model.notes, schema, accept, {}, islands) : r.model.notes;
  const decisions = keptStories(src).some((x) => xmlRevisions(decided(x, [])).length) ? [{ accept }] : [];
  return unzipSync(writeDocx({ ...r.model, doc: st.doc.toJSON() as PNode, notes, decisions }, src));
}
/** The model's way (decideModel: what the oracle, the exports and the cross-check use), saved. */
export function modelWay(bytes: Uint8Array, accept: boolean): Record<string, Uint8Array> {
  const r = importDocx(bytes), src = r.model.source!, schema = realEditor().schema;
  const doc = schema.nodeFromJSON(r.model.doc).toJSON() as PNode;
  baseline(src, doc, r.model.comments, r.model.notes);
  return unzipSync(writeDocx(decideModel({ ...r.model, doc }, schema, accept), src));
}
/** Where the ways differ for one file and one decision: the editor's against the XML's, and the model's against the
 *  editor's. */
export function compare(files: Record<string, string>, accept: boolean): string[] {
  const bytes = zipOf(files), opened = unzipSync(bytes), byXml = decidedInXml(opened, "word/document.xml", accept), xml = digest(byXml);
  const out: string[] = [];
  // the XML's way must hold together as well (the content model: docx-check.ts)
  const bad = docxSaveProblem(opened, byXml);
  if (bad) out.push(`xml: ${bad}`);
  let ed: ReturnType<typeof digest> | null = null;
  try { ed = digest(editorWay(bytes, accept)); out.push(...disagreements(ed, xml).map((d) => `editor/xml ${d}`)); }
  catch (e) { out.push(`editor: ${(e as Error).message}`); }
  try { const md = digest(modelWay(bytes, accept)); if (ed) out.push(...disagreements(md, ed).map((d) => `model/editor ${d}`)); }
  catch (e) { out.push(`model: ${(e as Error).message}`); }
  return out;
}
