// The accept / reject oracle's two halves (test/office-doc-oracle.test.ts, scripts/office-revisions-oracle.mjs): a
// matrix of small Word files, made here, each holding one kind of tracked change in every story (the text, a header, a
// footer, a footnote, an endnote, a text box, a content control in a footnote); and a digest of a saved file, story by
// story, that Word's copy and the OS's copy are compared by: each paragraph's words, the bold / italic / underline /
// hidden runs in it, its numbering, its alignment, its mark's formatting, and how many revision elements are left.
// Synthetic words and reviewer names only. No DOM.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// ── the files ──
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const A = "Reviewer A", B = "Reviewer B", DATE = "2026-10-01T09:00:00Z";
export type Story = "body" | "header" | "footer" | "footnote" | "endnote" | "textbox" | "noteControl";
export const STORIES: Story[] = ["body", "header", "footer", "footnote", "endnote", "textbox", "noteControl"];
/** What is done to a file: Accept all, Reject all, or one reviewer's changes after another's (the text only). */
export type Op = { accept: boolean; author?: string };
export type Case = { name: string; what: string; files: Record<string, string>; ops: Record<string, Op[]> };

const t = (s: string) => `<w:t xml:space="preserve">${s}</w:t>`;
const run = (s: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}${t(s)}</w:r>`;
const dRun = (s: string) => `<w:r><w:delText xml:space="preserve">${s}</w:delText></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const END = p(run("End"));

/** One kind of change, as the blocks of a story (each kind ends on a plain paragraph, so nothing joins past it). */
type Kind = { name: string; what: string; blocks: (k: Ctx) => string; seq?: boolean; seqs?: Record<string, Op[]>; notes?: (k: Ctx) => string; styles?: string; bullets?: boolean; moreNums?: boolean };
/** Paragraph styles a kind's file needs (its own styles part: the other cases' files, and Word's answers for them, stay
 *  as they were). */
const STYLE = (id: string, name: string, more = "") => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${more}</w:style>`;
const STYLES = (...more: string[]) => `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${more.join("")}`;
type Ctx = { rev: (author?: string) => string; id: () => number; story: Story };
const KINDS: Kind[] = [
  { name: "ins", what: "an insertion", blocks: (k) => p(`${run("Keep ")}<w:ins ${k.rev()}>${run("added")}</w:ins>${run(" end")}`) },
  { name: "del", what: "a deletion", blocks: (k) => p(`${run("Keep ")}<w:del ${k.rev()}>${dRun("gone")}</w:del>${run(" end")}`) },
  { name: "ins-in-del", what: "an insertion deleted by another reviewer, the deletion outside", blocks: (k) => p(`${run("A ")}<w:del ${k.rev(B)}><w:ins ${k.rev(A)}>${dRun("NEW")}</w:ins></w:del>${run(" Z")}`) },
  { name: "del-in-ins", what: "an insertion deleted by another reviewer, the insertion outside", blocks: (k) => p(`${run("A ")}<w:ins ${k.rev(A)}><w:del ${k.rev(B)}>${dRun("NEW")}</w:del></w:ins>${run(" Z")}`) },
  {
    name: "move-runs", what: "words moved within a paragraph", blocks: (k) => {
      const n = `move${k.story}`, f = k.id(), to = k.id();
      return p(`${run("One ")}<w:moveFromRangeStart w:id="${f}" ${k.rev().replace(/w:id="\d+" /, "")} w:name="${n}"/><w:moveFrom ${k.rev()}>${run("moved")}</w:moveFrom><w:moveFromRangeEnd w:id="${f}"/>${run(" two ")}<w:moveToRangeStart w:id="${to}" ${k.rev().replace(/w:id="\d+" /, "")} w:name="${n}"/><w:moveTo ${k.rev()}>${run("moved")}</w:moveTo><w:moveToRangeEnd w:id="${to}"/>${run(" three")}`) + END;
    },
  },
  {
    name: "move-paras", what: "a whole paragraph moved (its mark moved too)", blocks: (k) => {
      const n = `para${k.story}`, f = k.id(), to = k.id();
      const ms = (tag: string) => `<w:rPr><w:${tag} ${k.rev()}/></w:rPr>`;
      return p(run("First")) +
        `<w:moveFromRangeStart w:id="${f}" ${k.rev().replace(/w:id="\d+" /, "")} w:name="${n}"/>` + p(`<w:moveFrom ${k.rev()}>${run("Moved para")}</w:moveFrom>`, ms("moveFrom")) + `<w:moveFromRangeEnd w:id="${f}"/>` +
        p(run("Middle")) +
        `<w:moveToRangeStart w:id="${to}" ${k.rev().replace(/w:id="\d+" /, "")} w:name="${n}"/>` + p(`<w:moveTo ${k.rev()}>${run("Moved para")}</w:moveTo>`, ms("moveTo")) + `<w:moveToRangeEnd w:id="${to}"/>` +
        p(run("Last"));
    },
  },
  { name: "mark-ins", what: "a paragraph mark inserted (a split), the two halves aligned differently", blocks: (k) => p(run("Split"), `<w:jc w:val="center"/><w:rPr><w:ins ${k.rev()}/></w:rPr>`) + p(run("here"), `<w:jc w:val="right"/><w:rPr><w:b/></w:rPr>`) + END },
  { name: "mark-del", what: "a paragraph mark deleted (a join), the two halves aligned differently", blocks: (k) => p(run("Join"), `<w:jc w:val="center"/><w:rPr><w:del ${k.rev()}/></w:rPr>`) + p(run("ed"), `<w:jc w:val="right"/><w:rPr><w:b/></w:rPr>`) + END },
  { name: "rpr", what: "a run's formatting changed (was italic, now bold)", blocks: (k) => p(`${run("Plain ")}${run("styled", `<w:b/><w:rPrChange ${k.rev()}><w:rPr><w:i/></w:rPr></w:rPrChange>`)}`) },
  { name: "ppr", what: "a paragraph's properties changed (was right, now centred)", blocks: (k) => p(run("Centred"), `<w:jc w:val="center"/><w:pPrChange ${k.rev()}><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange>`) + END },
  {
    name: "ppr-mark", what: "a paragraph's properties and its mark's formatting changed together, and a mark's formatting alone", blocks: (k) =>
      p(run("Both"), `<w:jc w:val="center"/><w:rPr><w:b/><w:rPrChange ${k.rev()}><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:pPrChange ${k.rev()}><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange>`) +
      p(run("Mark only"), `<w:rPr><w:u w:val="single"/><w:rPrChange ${k.rev()}><w:rPr><w:b/></w:rPr></w:rPrChange></w:rPr>`) + END,
  },
  {
    name: "num", what: "numbering added to a paragraph, and a numbered paragraph's level changed", blocks: (k) =>
      p(run("Now numbered"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:pPrChange ${k.rev()}><w:pPr/></w:pPrChange>`) +
      p(run("Now level two"), `<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr><w:pPrChange ${k.rev()}><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:pPrChange>`) + END,
  },
  {
    name: "rows", what: "a table row inserted and another deleted", blocks: (k) => {
      const cell = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
      const tr = (trPr: string, inner: string) => `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ""}${cell(inner)}</w:tr>`;
      return `<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>` +
        tr("", p(run("Kept row"))) +
        tr(`<w:ins ${k.rev()}/>`, p(`<w:ins ${k.rev()}>${run("New row")}</w:ins>`, `<w:rPr><w:ins ${k.rev()}/></w:rPr>`)) +
        tr(`<w:del ${k.rev()}/>`, p(`<w:del ${k.rev()}>${dRun("Old row")}</w:del>`, `<w:rPr><w:del ${k.rev()}/></w:rPr>`)) +
        `</w:tbl>` + END;
    },
  },
  {
    name: "reviewers", what: "two reviewers on neighbouring paragraph marks: A deleted the first, B inserted the second", seq: true, blocks: (k) =>
      p(run("A"), `<w:rPr><w:del ${k.rev(A)}/></w:rPr>`) + p(run("B"), `<w:rPr><w:ins ${k.rev(B)}/></w:rPr>`) + p(run("C")) + END,
  },
  {
    name: "join-list", what: "a numbered paragraph's mark deleted before a plain one, and a plain one's before a numbered one", blocks: (k) =>
      p(run("One"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:rPr><w:del ${k.rev()}/></w:rPr>`) + p(run("two")) +
      p(run("Three"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) + p(run("four"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`) + END,
  },
  {
    name: "join-after-del", what: "deleted words, then a paragraph whose mark is deleted: the join lands after them", blocks: (k) =>
      p(`<w:del ${k.rev()}>${dRun("XXXXX")}</w:del>${run("A")}`) + p(run("B"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) + p(run("C")) + END,
  },
  {
    name: "joins-after-dels", what: "deleted words before and inside paragraphs, two marks deleted in a row", blocks: (k) =>
      p(`<w:del ${k.rev()}>${dRun("XX")}</w:del>${run("A")}`) +
      p(`<w:del ${k.rev()}>${dRun("YY")}</w:del>${run("B")}`, `<w:rPr><w:del ${k.rev()}/></w:rPr>`) +
      p(`${run("C")}<w:del ${k.rev()}>${dRun("ZZ")}</w:del>`, `<w:rPr><w:del ${k.rev()}/></w:rPr>`) +
      p(run("D")) + END,
  },
  {
    name: "cells", what: "a table cell deleted and another inserted (their tcPr's cellDel / cellIns)", blocks: (k) => {
      const tc = (inner: string, mark = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${mark}</w:tcPr>${p(run(inner))}</w:tc>`;
      return `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr>${tc("Keep A")}${tc("Gone cell", `<w:cellDel ${k.rev()}/>`)}</w:tr>` +
        `<w:tr>${tc("Keep B")}${tc("New cell", `<w:cellIns ${k.rev()}/>`)}</w:tr>` +
        `</w:tbl>` + END;
    },
  },
  {
    name: "cell-merge", what: "a cell's vertical merge changed (cellMerge: now continuing, was starting one)", blocks: (k) => {
      const tc = (inner: string, pr: string) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${pr}</w:tcPr>${p(run(inner))}</w:tc>`;
      return `<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>` +
        `<w:tr>${tc("Top", '<w:vMerge w:val="restart"/>')}</w:tr>` +
        `<w:tr>${tc("Bottom", `<w:vMerge/><w:cellMerge ${k.rev()} w:vMerge="cont" w:vMergeOrig="rest"/>`)}</w:tr>` +
        `</w:tbl>` + END;
    },
  },
  {
    name: "cell-merge-attr", what: "a cell's merge changed, the new state only in cellMerge's vMerge (Microsoft's own example form)", blocks: (k) => {
      const tc = (inner: string, pr: string) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${pr}</w:tcPr>${p(run(inner))}</w:tc>`;
      return `<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>` +
        `<w:tr>${tc("Top", '<w:vMerge w:val="restart"/>')}</w:tr>` +
        `<w:tr>${tc("Bottom", `<w:cellMerge ${k.rev()} w:vMerge="cont" w:vMergeOrig="rest"/>`)}</w:tr>` +
        `</w:tbl>` + END;
    },
  },
  {
    name: "note-in-kept-table", what: "a footnote referred to only from a table whose cells changed, the note holding an insertion", blocks: (k) => {
      if (k.story !== "body") return END;
      const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${inner}</w:tc>`;
      return `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr>${tc(p(run("Cell") + '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="3"/></w:r>'))}${tc(p(run("Gone")), `<w:cellDel ${k.rev()}/>`)}</w:tr>` +
        `</w:tbl>` + END;
    },
    notes: (k) => `<w:footnote w:id="3">${p(`<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r>${run(" Kept ")}<w:ins ${k.rev()}>${run("NEWNOTE")}</w:ins>`)}</w:footnote>`,
  },
  {
    name: "join-into-kept-table", what: "a paragraph whose mark is deleted, then a table whose cells changed: the words go into its first cell", blocks: (k) => {
      const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${p(run(inner))}</w:tc>`;
      return p(run("Join"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) +
        `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr>${tc("ed")}${tc("Gone", `<w:cellDel ${k.rev()}/>`)}</w:tr>` +
        `</w:tbl>` + END;
    },
  },
  {
    name: "restore-in-kept-table", what: "a cell's words all deleted, in a table whose cells changed: rejected, they're back", blocks: (k) => {
      const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${p(inner)}</w:tc>`;
      return `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr>${tc(run("Keep"))}${tc(`<w:del ${k.rev()}>${dRun("RESTORED_TEXT")}</w:del>`)}</w:tr>` +
        `<w:tr>${tc(run("x"))}${tc(run("y"), `<w:cellIns ${k.rev()}/>`)}</w:tr>` +
        `</w:tbl>` + END;
    },
  },
  {
    name: "join-into-empty-cell", what: "a paragraph whose mark is deleted, then a kept table whose first cell is an empty <w:p/>", blocks: (k) => {
      const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${inner}</w:tc>`;
      return p(run("LIVE"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) +
        `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr>${tc("<w:p/>")}${tc(p(run("Other")), `<w:cellIns ${k.rev()}/>`)}</w:tr></w:tbl>` + END;
    },
  },
  {
    name: "join-before-deleted-row", what: "a paragraph whose mark is deleted, then a table whose first row is deleted and second stays", blocks: (k) => {
      const tc = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(run(inner))}</w:tc>`;
      return p(run("MUST_SURVIVE"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) +
        `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr><w:trPr><w:del ${k.rev()}/></w:trPr>${tc("Gone")}${tc("Gone too")}</w:tr><w:tr>${tc("Stays")}${tc("Here")}</w:tr></w:tbl>` + END;
    },
  },
  {
    name: "merged-row-deleted", what: "a deleted row whose first cell continues a merge from the row above", blocks: (k) => {
      const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${inner}</w:tc>`;
      return `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr>${tc(p(run("Top")), '<w:vMerge w:val="restart"/>')}${tc(p(run("A")))}</w:tr>` +
        `<w:tr><w:trPr><w:del ${k.rev()}/></w:trPr>${tc("<w:p/>", "<w:vMerge/>")}${tc(p(run("Deleted")))}</w:tr>` +
        `<w:tr>${tc(p(run("Bottom")))}${tc(p(run("B")))}</w:tr></w:tbl>` + END;
    },
  },
  {
    name: "restart-row-deleted", what: "a deleted row whose first cell starts a merge that the row below continues", blocks: (k) => {
      const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${inner}</w:tc>`;
      return `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr>${tc(p(run("R1")))}${tc(p(run("S1")))}</w:tr>` +
        `<w:tr><w:trPr><w:del ${k.rev()}/></w:trPr>${tc(p(run("MERGED")), '<w:vMerge w:val="restart"/>')}${tc(p(run("T")))}</w:tr>` +
        `<w:tr>${tc("<w:p/>", "<w:vMerge/>")}${tc(p(run("U")))}</w:tr></w:tbl>` + END;
    },
  },
  // a selection across a table's edge taken out with Track changes on, as the editor writes it (rows.ts): whole rows
  // deleted, the words outside deleted, each paragraph mark inside deleted but the one right before a table, the words
  // typed over it inserted after the deleted ones; one change, so one id for all of it
  {
    name: "rows-from-text", what: "words and whole rows deleted from a paragraph into a table's second row, words typed over them", blocks: (k) => {
      const r = k.rev(), tc = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(inner)}</w:tc>`, gone = (w: string) => `<w:del ${r}>${dRun(w)}</w:del>`;
      return p(run("Keep ") + gone("gone words"), `<w:rPr><w:del ${r}/></w:rPr>`) + p(gone("Also gone") + `<w:ins ${k.rev()}>${run("Typed")}</w:ins>`) +
        `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr><w:trPr><w:del ${r}/></w:trPr>${tc(gone("R1a"))}${tc(gone("R1b"))}</w:tr><w:tr><w:trPr><w:del ${r}/></w:trPr>${tc(gone("R2a"))}${tc(gone("R2b"))}</w:tr>` +
        `<w:tr>${tc(run("R3a"))}${tc(run("R3b"))}</w:tr></w:tbl>` + END;
    },
  },
  {
    name: "rows-to-text", what: "whole rows deleted from a table's second row out into the words after it", blocks: (k) => {
      const r = k.rev(), tc = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(inner)}</w:tc>`, gone = (w: string) => `<w:del ${r}>${dRun(w)}</w:del>`;
      return p(run("Start")) + `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr>${tc(run("R1a"))}${tc(run("R1b"))}</w:tr><w:tr><w:trPr><w:del ${r}/></w:trPr>${tc(gone("R2a"))}${tc(gone("R2b"))}</w:tr><w:tr><w:trPr><w:del ${r}/></w:trPr>${tc(gone("R3a"))}${tc(gone("R3b"))}</w:tr></w:tbl>` +
        p(gone("Gone after"), `<w:rPr><w:del ${r}/></w:rPr>`) + p(gone("Tail ") + run("rest")) + END;
    },
  },
  {
    name: "rows-between-tables", what: "a table's last row, the words after it and the next table's first row deleted", blocks: (k) => {
      const r = k.rev(), tc = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(inner)}</w:tc>`, gone = (w: string) => `<w:del ${r}>${dRun(w)}</w:del>`;
      const tbl = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
      return p(run("Start")) + tbl(`<w:tr>${tc(run("A1"))}${tc(run("A2"))}</w:tr><w:tr><w:trPr><w:del ${r}/></w:trPr>${tc(gone("A3"))}${tc(gone("A4"))}</w:tr>`) +
        p(gone("Between"), `<w:rPr><w:del ${r}/></w:rPr>`) + p(gone("Right before")) +
        tbl(`<w:tr><w:trPr><w:del ${r}/></w:trPr>${tc(gone("B1"))}${tc(gone("B2"))}</w:tr><w:tr>${tc(run("B3"))}${tc(run("B4"))}</w:tr>`) + END;
    },
  },
  {
    name: "mark-ins-del-before-deleted-row", what: "an empty paragraph whose mark one reviewer inserted and another deleted, then a table whose first row is deleted", seq: true, blocks: (k) => {
      const tc = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(run(inner))}</w:tc>`;
      return p(run("Before")) + p("", `<w:rPr><w:ins ${k.rev(A)}/><w:del ${k.rev(B)}/></w:rPr>`) +
        `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr><w:trPr><w:del ${k.rev(B)}/></w:trPr>${tc("Gone")}${tc("Gone too")}</w:tr><w:tr>${tc("Stays")}${tc("Here")}</w:tr></w:tbl>` + END;
    },
  },
  {
    name: "nested-row-deleted", what: "a deleted row holding a table whose first row is deleted, after a paragraph whose mark is deleted: one id for all", blocks: (k) => {
      const r = k.rev(), tc = (inner: string, w = 2000) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${inner}</w:tc>`, gone = (w: string) => `<w:del ${r}>${dRun(w)}</w:del>`;
      const inner = `<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:trPr><w:del ${r}/></w:trPr>${tc(p(gone("Inner gone")), 3000)}</w:tr><w:tr><w:trPr><w:del ${r}/></w:trPr>${tc(p(gone("Inner too")), 3000)}</w:tr></w:tbl>`;
      return `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>` +
        `<w:tr><w:trPr><w:del ${r}/></w:trPr>${tc(p(gone("Outer words"), `<w:rPr><w:del ${r}/></w:rPr>`) + inner + p(gone("After inner")), 4000)}</w:tr>` +
        `<w:tr>${tc(p(run("Outer kept")), 4000)}</w:tr></w:tbl>` + END;
    },
  },
  {
    name: "toc-insertion", what: "a table of contents (its content control) with words inserted in an entry", blocks: (k) => {
      if (k.story !== "body") return END;
      const entry = (inner: string) => p(inner, '<w:pStyle w:val="TOC1"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9350"/></w:tabs>');
      return `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>` +
        p(run("Contents"), '<w:pStyle w:val="TOCHeading"/>') + entry(run("Heading one") + `<w:ins ${k.rev()}>${run(" NEW")}</w:ins>` + "<w:r><w:tab/></w:r>" + run("1")) +
        entry(run("Heading two") + `<w:del ${k.rev()}>${dRun(" OLD")}</w:del>` + "<w:r><w:tab/></w:r>" + run("2")) +
        `</w:sdtContent></w:sdt>` + END;
    },
  },
  {
    name: "page-break-tracked", what: "a page break deleted, and one inserted, inside paragraphs", blocks: (k) =>
      p(run("A") + `<w:del ${k.rev()}><w:r><w:br w:type="page"/></w:r></w:del>` + run("B")) +
      p(run("C") + `<w:ins ${k.rev()}><w:r><w:br w:type="page"/></w:r></w:ins>` + run("D")) + END,
  },
  {
    name: "cell-marks", what: "a deleted mark just before a table, and one inside a cell", blocks: (k) => {
      const tbl = (inner: string) => `<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${inner}</w:tc></w:tr></w:tbl>`;
      return p(run("Before"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) + tbl(p(run("X"))) + p(run("After")) +
        tbl(p(run("In"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) + p(run("cell"))) + END;
    },
  },
  {
    // review round 9, #1: a heading in a deleted row (its table of contents lists it until the row is decided)
    name: "toc-row-heading", what: "a table of contents, and a heading in a table row that's deleted", styles: STYLES(STYLE("Heading1", "heading 1", '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>'), STYLE("TOC1", "toc 1")), blocks: (k) => {
      if (k.story !== "body") return END;
      const tc = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
      const toc = `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>` +
        p(`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("SECRET HEADING")}`, '<w:pStyle w:val="TOC1"/>') +
        p(run("Visible heading"), '<w:pStyle w:val="TOC1"/>') + p('<w:r><w:fldChar w:fldCharType="end"/></w:r>') + `</w:sdtContent></w:sdt>`;
      return toc + `<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>` +
        `<w:tr>${tc(p(run("Keep")))}</w:tr><w:tr><w:trPr><w:del ${k.rev()}/></w:trPr>${tc(p(run("SECRET HEADING"), '<w:pStyle w:val="Heading1"/>'))}</w:tr></w:tbl>` +
        p(run("Visible heading"), '<w:pStyle w:val="Heading1"/>') + END;
    },
  },
  {
    // review round 9, #4: a paragraph with a line break whose deleted mark joins it to a code paragraph; Reviewer B's
    // insertion beside it, so deciding one reviewer's is deciding that one change
    name: "join-into-code", what: "a deleted paragraph mark joining a paragraph with a line break to a code paragraph", seq: true, styles: STYLES(STYLE("Code", "Code")), blocks: (k) =>
      p(run("A") + "<w:r><w:br/></w:r>" + run("B"), `<w:rPr><w:del ${k.rev(A)}/></w:rPr>`) + p(run("Code"), '<w:pStyle w:val="Code"/>') +
      p(`${run("Keep ")}<w:ins ${k.rev(B)}>${run("added")}</w:ins>`) + END,
  },
  // what Track changes records for a list put in or taken out, a level, another kind of list, a paragraph numbered
  // that went on under the number before (Word's paragraph change, its earlier numPr or none), a table of contents
  // put in (its field's words and paragraph marks inserted), a section break put in (a paragraph mark inserted, holding
  // the section's sectPr) and a section's start changed (sectPrChange)
  {
    name: "list-off", what: "a numbered paragraph taken out of its list", blocks: (k) =>
      p(run("Item one"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`) +
      p(run("Was item two"), `<w:pPrChange ${k.rev()}><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:pPrChange>`) +
      p(run("Item three"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`) + END,
  },
  {
    name: "list-kind", what: "a bulleted list made a numbered one", bullets: true, blocks: (k) =>
      p(run("Now numbered"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:pPrChange ${k.rev()}><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr></w:pPrChange>`) +
      p(run("Also numbered"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:pPrChange ${k.rev()}><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr></w:pPrChange>`) + END,
  },
  {
    name: "list-continue", what: "a paragraph that went on under a number, numbered", blocks: (k) =>
      p(run("Item"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`) +
      p(run("Was under it"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:pPrChange ${k.rev()}><w:pPr><w:ind w:left="720" w:firstLine="0"/></w:pPr></w:pPrChange>`) + END,
  },
  {
    name: "toc-inserted", what: "a table of contents put in: its field's words and paragraph marks inserted", blocks: (k) => {
      if (k.story !== "body") return END;
      const mark = () => `<w:rPr><w:ins ${k.rev()}/></w:rPr>`;
      return p(run("Before")) + `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>` +
        p(`<w:ins ${k.rev()}><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("Heading one")}</w:ins>`, `<w:pStyle w:val="TOC1"/>${mark()}`) +
        p(`<w:ins ${k.rev()}><w:r><w:fldChar w:fldCharType="end"/></w:r></w:ins>`, mark()) + `</w:sdtContent></w:sdt>` + p(run("After")) + END;
    },
  },
  {
    name: "toc-inserted-mid", what: "a table of contents put in mid-paragraph: the mark that splits the paragraph inserted too, and a reviewer's new paragraph before another", blocks: (k) => {
      if (k.story !== "body") return END;
      const mark = () => `<w:rPr><w:ins ${k.rev()}/></w:rPr>`;
      const toc = () => `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>` +
        p(`<w:ins ${k.rev()}><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("Heading one")}</w:ins>`, `<w:pStyle w:val="TOC1"/>${mark()}`) +
        p(`<w:ins ${k.rev()}><w:r><w:fldChar w:fldCharType="end"/></w:r></w:ins>`, mark()) + `</w:sdtContent></w:sdt>`;
      return p(run("Spl"), mark()) + toc() + p(run("it here")) + p(run("Kept")) + p(`<w:ins ${k.rev()}>${run("New words")}</w:ins>`, mark()) + toc() + p(run("After")) + END;
    },
  },
  {
    name: "pieces-reviewers", what: "a section's last paragraph, then one paragraph of two reviewers' inserted words with a page break between them: rejected one reviewer at a time",
    seqs: { "reject A, then B": [{ accept: false, author: A }, { accept: false, author: B }], "reject B, then A": [{ accept: false, author: B }, { accept: false, author: A }] }, blocks: (k) => {
      if (k.story !== "body") return END;
      return p(run("Ends section one"), `<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1300" w:bottom="1100" w:left="1700" w:header="600" w:footer="650" w:gutter="0"/></w:sectPr>`) +
        p(`<w:ins ${k.rev(A)}>${run("A")}</w:ins><w:r><w:br w:type="page"/></w:r><w:ins ${k.rev(B)}>${run("B")}</w:ins>`) + END;
    },
  },
  {
    name: "pieces-pchange", what: "a paragraph with a page break in it, centred, its earlier pPr left-aligned", blocks: (k) =>
      p(run("Top half") + '<w:r><w:br w:type="page"/></w:r>' + run("Bottom half"), `<w:jc w:val="center"/><w:pPrChange ${k.rev()}><w:pPr/></w:pPrChange>`) + END,
  },
  {
    name: "pieces-section-change", what: "a section's last paragraph with a page break in it, its layout changed (landscape, was portrait)", blocks: (k) => {
      if (k.story !== "body") return END;
      return p(run("Top half") + '<w:r><w:br w:type="page"/></w:r>' + run("Bottom half"), `<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:sectPrChange ${k.rev()}><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:sectPrChange></w:sectPr>`) + p(run("Next section")) + END;
    },
  },
  {
    name: "nested-numids", what: "two second-level items of two different numberings, each numbered by its own reviewer: rejected one reviewer at a time, both ways", moreNums: true,
    seqs: { "reject A, then B": [{ accept: false, author: A }, { accept: false, author: B }], "reject B, then A": [{ accept: false, author: B }, { accept: false, author: A }] }, blocks: (k) =>
      p(run("Top item"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`) +
      p(run("First level two"), `<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr><w:pPrChange ${k.rev(A)}><w:pPr><w:ind w:left="720" w:firstLine="0"/></w:pPr></w:pPrChange>`) +
      p(run("Second level two"), `<w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr><w:pPrChange ${k.rev(B)}><w:pPr><w:ind w:left="720" w:firstLine="0"/></w:pPr></w:pPrChange>`) + END,
  },
  {
    name: "join-nested-cont", what: "a second-level item's mark inserted, then a paragraph lined up under level two and one under level one", blocks: (k) =>
      p(run("Top item"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`) +
      p(run("Level two "), `<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr><w:rPr><w:ins ${k.rev()}/></w:rPr>`) +
      p(run("under two"), `<w:ind w:left="1440" w:firstLine="0"/>`) + p(run("under one"), `<w:ind w:left="720" w:firstLine="0"/>`) + END,
  },
  {
    name: "list-to-heading", what: "a numbered paragraph made a heading: its earlier pPr numbered, in the Normal style", styles: STYLES(STYLE("Heading1", "heading 1", '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>')), blocks: (k) =>
      p(run("Item one"), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`) +
      p(run("Now a heading"), `<w:pStyle w:val="Heading1"/><w:pPrChange ${k.rev()}><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:pPrChange>`) + END,
  },
  {
    name: "heading-style-back", what: "a heading in a style of the file's own made Heading 1: its earlier style comes back", styles: STYLES(STYLE("Heading1", "heading 1", '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>'), STYLE("SpecialHeading", "Special Heading", '<w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:color w:val="C00000"/></w:rPr>')), blocks: (k) =>
      p(run("Special words"), `<w:pStyle w:val="Heading1"/><w:pPrChange ${k.rev()}><w:pPr><w:pStyle w:val="SpecialHeading"/></w:pPr></w:pPrChange>`) + END,
  },
  {
    name: "section-inserted", what: "a section break put in: a paragraph mark inserted, holding the section's sectPr", blocks: (k) => {
      if (k.story !== "body") return END;
      return p(run("First section"), `<w:rPr><w:ins ${k.rev()}/></w:rPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`) + p("") + p(run("Second section")) + END;
    },
  },
  {
    name: "section-type", what: "how a section starts changed: continuous, was a new page", blocks: (k) => {
      if (k.story !== "body") return END;
      const was = `<w:sectPrChange ${k.rev()}><w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:sectPrChange>`;
      return p(run("First section")) + p(run("Ends the second"), `<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>${was}</w:sectPr>`) + p(run("Third section")) + END;
    },
  },
  {
    name: "joins", what: "several joins in a row: two inserted marks, then two deleted marks", blocks: (k) =>
      p(run("A"), `<w:rPr><w:ins ${k.rev()}/></w:rPr>`) + p(run("B"), `<w:rPr><w:ins ${k.rev()}/></w:rPr>`) + p(run("C")) +
      p(run("D"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) + p(run("E"), `<w:rPr><w:del ${k.rev()}/></w:rPr>`) + p(run("F")) + END,
  },
];

/** A file of the matrix's shape (its notes, text box, header and footer) with these blocks in each story: other
 *  tests' files. */
export const fileFor = (blocks: (k: Ctx) => string, styles?: string, bullets?: boolean) => fileOf({ name: "custom", what: "custom", blocks, styles, bullets });
function fileOf(kind: Kind): Record<string, string> {
  let n = 100;
  const ctx = (story: Story): Ctx => ({ story, id: () => n++, rev: (author = A) => `w:id="${n++}" w:author="${author}" w:date="${DATE}"` });
  const blocks = Object.fromEntries(STORIES.map((s) => [s, kind.blocks(ctx(s))])) as Record<Story, string>;
  const extraNotes = kind.notes?.(ctx("footnote")) ?? "";
  const box = `<w:r><w:pict><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype><v:shape id="Box1" o:spid="_x0000_s1026" type="#_x0000_t202" style="width:240pt;height:160pt"><v:textbox><w:txbxContent>${blocks.textbox}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
  const ref = (tag: string, id: number) => `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${tag} w:id="${id}"/></w:r>`;
  const noteHead = (tag: string) => p(`<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${tag}/></w:r>${run(" Note.")}`);
  const seps = (tag: string) => `<w:${tag} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${tag}><w:${tag} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${tag}>`;
  const control = `<w:sdt><w:sdtPr><w:id w:val="4242"/></w:sdtPr><w:sdtContent>${blocks.noteControl}</w:sdtContent></w:sdt>`;
  const sect = `<w:sectPr><w:headerReference w:type="default" r:id="rId3"/><w:footerReference w:type="default" r:id="rId4"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
  const lvl = (i: number) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${i + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
  const bullet = (i: number) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
  const decl = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${REL}${type}" Target="${target}"/>`;
  const over = (part: string, type: string) => `<Override PartName="/word/${part}" ContentType="${CT}${type}+xml"/>`;
  return {
    "[Content_Types].xml": `${decl}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${over("document.xml", "document.main")}${over("settings.xml", "settings")}${over("numbering.xml", "numbering")}${over("header1.xml", "header")}${over("footer1.xml", "footer")}${over("footnotes.xml", "footnotes")}${over("endnotes.xml", "endnotes")}${kind.styles ? over("styles.xml", "styles") : ""}</Types>`,
    "_rels/.rels": `${decl}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "officeDocument", "word/document.xml")}</Relationships>`,
    "word/_rels/document.xml.rels": `${decl}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "settings", "settings.xml")}${rel("rId2", "numbering", "numbering.xml")}${rel("rId3", "header", "header1.xml")}${rel("rId4", "footer", "footer1.xml")}${rel("rId5", "footnotes", "footnotes.xml")}${rel("rId6", "endnotes", "endnotes.xml")}${kind.styles ? rel("rId7", "styles", "styles.xml") : ""}</Relationships>`,
    "word/document.xml": `${decl}<w:document ${W}><w:body>${blocks.body}${p(run("Box: ") + box)}${p(run("Notes") + ref("footnoteReference", 1) + ref("footnoteReference", 2) + ref("endnoteReference", 1))}${sect}</w:body></w:document>`,
    "word/settings.xml": `${decl}<w:settings ${W}><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr><w:endnotePr><w:endnote w:id="-1"/><w:endnote w:id="0"/></w:endnotePr></w:settings>`,
    // (a bulleted list too, numId 2, for the cases that change one kind of list into the other)
    "word/numbering.xml": `${decl}<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${[0, 1, 2].map(lvl).join("")}</w:abstractNum>${kind.bullets ? `<w:abstractNum w:abstractNumId="1">${[0, 1, 2].map(bullet).join("")}</w:abstractNum>` : ""}<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${kind.bullets ? '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>' : ""}${kind.moreNums ? '<w:num w:numId="3"><w:abstractNumId w:val="0"/></w:num>' : ""}</w:numbering>`,
    "word/header1.xml": `${decl}<w:hdr ${W}>${blocks.header}</w:hdr>`,
    "word/footer1.xml": `${decl}<w:ftr ${W}>${blocks.footer}</w:ftr>`,
    "word/footnotes.xml": `${decl}<w:footnotes ${W}>${seps("footnote")}<w:footnote w:id="1">${noteHead("footnoteRef")}${blocks.footnote}</w:footnote><w:footnote w:id="2">${noteHead("footnoteRef")}${control}${END}</w:footnote>${extraNotes}</w:footnotes>`,
    "word/endnotes.xml": `${decl}<w:endnotes ${W}>${seps("endnote")}<w:endnote w:id="1">${noteHead("endnoteRef")}${blocks.endnote}</w:endnote></w:endnotes>`,
    ...(kind.styles ? { "word/styles.xml": `${decl}<w:styles ${W}>${kind.styles}</w:styles>` } : {}),
  };
}

/** The matrix: one file per kind of change, that kind in every story; then the Word-made test file with revisions. */
export function cases(): Case[] {
  const both = { accept: [{ accept: true }], reject: [{ accept: false }] };
  const made = KINDS.map((k) => ({
    name: k.name, what: k.what, files: fileOf(k),
    ops: { ...both, ...(k.seq ? { "accept A, reject B": [{ accept: true, author: A }, { accept: false, author: B }] } : {}), ...(k.seqs ?? {}) },
  }));
  const word = unzipSync(new Uint8Array(readFileSync(new URL("./fixtures/office/doc/word-revisions.docx", import.meta.url))));
  return [...made, { name: "word-revisions", what: "the file Word itself made with tracked changes (test/fixtures/office/doc/word-revisions.docx)", files: Object.fromEntries(Object.entries(word).map(([k, v]) => [k, strFromU8(v)])), ops: both }];
}
export const zipOf = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, [strToU8(v), { mtime: new Date("2026-10-01T00:00:00Z") }]])) as Parameters<typeof zipSync>[0]);
/** What a case's file holds, so a recorded Word answer can tell it was made from this very file. */
export const fileHash = (files: Record<string, string>) => createHash("sha256").update(Object.keys(files).sort().map((k) => `${k}\n${files[k]}`).join("\n")).digest("hex").slice(0, 16);

// ── the digest (src/office/doc/digest.ts) ──
export { differences, digest, type Digest, type Para, type StoryDigest } from "../src/office/doc/digest.ts";

// ── the OS's side: open the file, decide as the review bar does, save ──
import { getSchema } from "@tiptap/core";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { baseline } from "../src/office/doc/docx-keep.ts";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { decideModel } from "../src/office/doc/stories.ts";
import type { PNode } from "../src/office/doc/model.ts";
/** The file opened in Documents, the ops done with the review bar, the file saved. */
export async function osRun(bytes: Uint8Array, ops: Op[]): Promise<Uint8Array> {
  const schema = getSchema(docExtensions());
  const r = importDocx(bytes);
  // the editor's baseline: the document as the editor holds it right after opening (index.tsx)
  const doc = schema.nodeFromJSON(r.model.doc).toJSON() as PNode;
  if (r.model.source) baseline(r.model.source, doc, r.model.comments, r.model.notes);
  let m = { ...r.model, doc };
  for (const op of ops) m = decideModel(m, schema, op.accept, op.author === undefined ? {} : { author: op.author });
  return exportDocx(m);
}
