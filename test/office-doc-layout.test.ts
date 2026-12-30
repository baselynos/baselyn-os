// The PDF lays a Word file out the way Word does: the numbers here are read from Word's own PDFs of these files (Word
// on the Mac, Save As PDF, through scripts/office-check.mjs): where each line's baseline sits, where lines break in two
// columns, how big a note's number is. Aptos, Word's default font since 2023: its line (17 pt for 12 pt at 1.16
// lines), its baseline (11 pt under the line's top), its width; the larger of two paragraphs' spacings between them;
// the file's own heading styles (20 pt Heading 1, 16 pt Heading 2). And a Times New Roman essay the OS made (double
// spaced, a heading, lists, a table, a rule, code, a picture): Word's PDF of it, line for line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { newModel, type PNode } from "../src/office/doc/model.ts";

const fixture = (name: string) => importDocx(new Uint8Array(readFileSync(new URL(`./fixtures/office/doc/${name}.docx`, import.meta.url)))).model;
/** Each page's lines: baseline from the top, the words on it, the size. */
async function linesOf(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise, out: { page: number; y: number; text: string; size: number }[][] = [];
  for (let p = 1; p <= d.numPages; p++) {
    const pg = await d.getPage(p), h = pg.view[3], rows = new Map<number, { page: number; y: number; text: string; size: number }>();
    for (const i of (await pg.getTextContent()).items as any[]) {
      if (!i.str.trim()) continue;
      const y = Math.round((h - i.transform[5]) * 2) / 2, r = rows.get(y);
      if (r) r.text += (r.text.endsWith(" ") || i.str.startsWith(" ") ? "" : " ") + i.str; else rows.set(y, { page: p, y, text: i.str, size: Math.abs(i.transform[3]) });
    }
    out.push([...rows.values()].sort((a, b) => a.y - b.y));
  }
  return out;
}
const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) <= 1, `${what}: ${got} (Word: ${want})`);

test("headings and spacing: every baseline within a point of Word's", async () => {
  const pages = await linesOf((await exportPdf(fixture("word-toc-fields"))).bytes);
  const at = (text: string, nth = 0) => pages[0].filter((l) => l.text.trim().startsWith(text))[nth];
  // Word's PDF of this file: the title, the four entries (5 pt apart: "toc N" spacing), then the text
  const word: [string, number, number][] = [["Report", 0, 83], ["Introduction", 0, 108], ["Method", 0, 130], ["Findings", 0, 152], ["Detail", 0, 174],
    ["Introduction", 1, 217], ["Checklists started", 0, 241], ["Method", 1, 284], ["We timed", 0, 309], ["Findings", 1, 351], ["Errors fell", 0, 376], ["Detail", 1, 405], ["See the method", 0, 428]];
  for (const [text, nth, y] of word) near(at(text, nth)?.y ?? NaN, y, `${text} (${nth + 1})`);
  assert.equal(Math.round(at("Introduction", 1).size), 20, "Heading 1 is the file's 20 pt");
  assert.equal(Math.round(at("Detail", 1).size), 16, "Heading 2 is the file's 16 pt");
  assert.ok(!pages[0].some((l) => /\.{5}/.test(l.text)), "a TOC field with \\n has no dot leaders");
});

test("notes: their numbers at Word's size, footnotes at the foot, endnotes after the text, where Word puts them", async () => {
  const pages = await linesOf((await exportPdf(fixture("word-comments-notes"))).bytes);
  const p = pages[0], line = (re: RegExp) => p.find((l) => re.test(l.text))!;
  near(line(/^Field notes/).y, 83, "title");
  near(line(/^The third paragraph/).y, 158, "last paragraph");
  near(line(/An endnote at the end/).y, 196, "the endnote");
  near(line(/Gawande/).y, 717, "the footnote");
  const raised = p.filter((l) => /^[1i]$/.test(l.text.trim()) && l.size < 8);
  assert.ok(raised.some((l) => Math.abs(l.y - 104) <= 1), "the footnote's number raised 4 pt over its line (Word: 104 over 108)");
});

test("two columns of Aptos break their lines where Word breaks them", async () => {
  const m = fixture("word-shapes-columns");
  // the same words as the copy Word laid out
  const walk = (n: PNode) => { if (n.type === "text" && n.text?.includes("Column text one.")) n.text = n.text.replace("Column text one.", "Column text one (edited in the OS)."); n.content?.forEach(walk); };
  walk(m.doc);
  const pages = await linesOf((await exportPdf(m)).bytes);
  const col = pages[1].filter((l) => l.y > 100).map((l) => l.text.trim());
  assert.deepEqual(col.slice(0, 4), ["Column text one (edited in the OS).", "Column text two runs long enough to fill a", "few lines in two columns of text on this", "page, and then a bit more so the second"]);
  assert.equal(pages[0].find((l) => l.text.startsWith("This page has"))!.text.trim().endsWith("should"), true, "page 1's long line ends where Word's does");
});

test("a Times New Roman essay made here: every line within a point of where Word's PDF puts it", async () => {
  const t = (text: string, ...marks: any[]): PNode => ({ type: "text", text, ...(marks.length ? { marks } : {}) });
  const p = (text: string, attrs?: any): PNode => ({ type: "paragraph", ...(attrs ? { attrs } : {}), content: [t(text)] });
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAk+Uzr4AAAAASUVORK5CYII=";
  const m = newModel({ lineHeight: 2, spaceAfter: 0, indentFirst: 36, pageNumber: "header-right", pageNumberPrefix: "Rivera ", footer: "ENG 101", titlePage: true });
  m.doc = { type: "doc", content: [
    { type: "heading", attrs: { level: 1, textAlign: "center" }, content: [t("A new essay")] },
    { type: "paragraph", content: [t("Bold", { type: "bold" }), t(" and "), t("a link", { type: "link", attrs: { href: "https://example.com" } }), t(" and "), t("red", { type: "textStyle", attrs: { color: "#ff0000", fontSize: "14pt", fontFamily: "Arial" } }), t(" H"), t("2", { type: "subscript" }), t("O "), t("marked", { type: "highlight", attrs: { color: "#ffff00" } })] },
    p("Hanging indent citation that wraps around to show the indent on the second line of the entry.", { indentLeft: 36, indentFirst: -36 }),
    { type: "bulletList", content: [{ type: "listItem", content: [p("one"), { type: "orderedList", content: [{ type: "listItem", content: [p("nested a")] }] }] }, { type: "listItem", content: [p("two")] }] },
    { type: "orderedList", content: [{ type: "listItem", content: [p("first")] }, { type: "listItem", content: [p("second")] }] },
    { type: "blockquote", content: [p("Quoted.")] },
    { type: "pageBreak" },
    { type: "table", content: [
      { type: "tableRow", content: [{ type: "tableHeader", content: [p("Item")] }, { type: "tableHeader", content: [p("Cost")] }] },
      { type: "tableRow", content: [{ type: "tableCell", attrs: { rowspan: 2 }, content: [p("Wrench")] }, { type: "tableCell", content: [p("$12")] }] },
      { type: "tableRow", content: [{ type: "tableCell", content: [p("$3")] }] },
    ] },
    { type: "horizontalRule" },
    { type: "codeBlock", content: [t("let a = 1;\nlet b = 2;")] },
    { type: "paragraph", content: [t("Tab\there "), { type: "image", attrs: { src: PNG, alt: "dot", width: 40, height: 40 } }] },
  ] };
  const pages = await linesOf((await exportPdf(importDocx(await exportDocx(m, "A new essay")).model)).bytes);
  const y = (page: number, re: RegExp) => pages[page].find((l) => re.test(l.text.trim()))?.y ?? NaN;
  // Word's PDF of the same file (Word 16 on the Mac)
  const word: [number, RegExp, number][] = [[0, /^A new essay/, 102], [0, /^Bold and/, 147], [0, /^Hanging indent/, 177], [0, /one$/, 205], [0, /nested a$/, 232], [0, /two$/, 260],
    [0, /first$/, 288], [0, /second$/, 315], [0, /^Quoted/, 343], [1, /^Rivera 2/, 47], [1, /^Item/, 87], [1, /^Wrench/, 121], [1, /^\$3/, 155], [1, /^let a/, 225], [1, /^let b/, 236], [1, /^Tab/, 269], [1, /^ENG 101/, 754]];
  for (const [page, re, want] of word) near(y(page, re), want, `${re.source} (page ${page + 1})`);
  assert.equal(Math.round(pages[0].find((l) => l.text.trim() === "2")!.size), 8, "H₂O's 2: Word's 8 pt under 12 pt Times");
});

test("Calibri, Arial, Georgia and Cambria: Word's line heights, baselines and line breaks", async () => {
  // Word's PDF of these four files (11 pt, single spaced, then a double-spaced paragraph): each line's baseline and
  // the words it starts with
  const words = "The quick brown fox jumps over the lazy dog while the crew checks every item on the list before the flight leaves the gate. ";
  const word: Record<string, [number, string][]> = {
    Calibri: [[82.5, "First line"], [95.8, "The quick"], [109.3, "flight leaves"], [122.8, "the list"], [136.3, "checks every"], [149.8, "The quick"], [176.5, "flight leaves"], [203.3, "the list"]],
    Arial: [[82.5, "First line"], [95, "The quick"], [107.8, "the flight"], [120.3, "every item"], [133, "dog while"], [145.5, "The quick"], [170.8, "the flight"], [196.1, "every item"]],
    Georgia: [[82, "First line"], [94.5, "The quick"], [107, "the flight"], [119.5, "every item"], [132, "dog while"], [144.5, "The quick"], [169.5, "the flight"], [194.5, "every item"]],
    Cambria: [[82.5, "First line"], [95.3, "The quick"], [108.3, "the flight"], [121, "item on"], [134, "the crew"], [147, "The quick"], [172.8, "the flight"], [198.6, "item on"]],
  };
  for (const [font, want] of Object.entries(word)) {
    const m = newModel({ font, size: 11, lineHeight: 1, spaceAfter: 0, indentFirst: 0 });
    m.doc = { type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: "First line at the top" }] },
      { type: "paragraph", content: [{ type: "text", text: words.repeat(3) }] },
      { type: "paragraph", attrs: { lineHeight: 2 }, content: [{ type: "text", text: words.repeat(2) }] },
    ] };
    const lines = (await linesOf((await exportPdf(importDocx(await exportDocx(m, font)).model)).bytes))[0];
    want.forEach(([y, start], i) => {
      assert.ok(Math.abs(lines[i].y - y) <= 0.5, `${font} line ${i + 1}: ${lines[i].y} (Word: ${y})`);
      assert.ok(lines[i].text.trim().startsWith(start), `${font} line ${i + 1} starts "${lines[i].text.trim().slice(0, 20)}" (Word: "${start}")`);
    });
  }
});
