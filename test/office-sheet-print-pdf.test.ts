// Printing and the PDF of a sheet (print-layout.ts, sheet-pdf.ts): the pages as Excel for Mac lays them out, its sizes
// on paper, page breaks put in by hand (read, written, following rows and columns), and the PDF itself, held to Excel's
// own PDFs of the print fixtures (test/office-sheet-print-oracle.ts keeps their words): the same pages, and every word
// we print within a few points of where Excel prints it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { fromRows, newBook, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { MARGINS, setBreak, setPrint, setPrintArea, setPrintTitles } from "../src/office/sheet/print.ts";
import { digitPt, layoutPages, printSizes, textPt } from "../src/office/sheet/print-layout.ts";
import { fields, sheetPdf } from "../src/office/sheet/sheet-pdf.ts";
import { addItem } from "../src/office/sheet/drawing.ts";
import { FIXTURES, excelAnswers, pdfWords, type PdfPage } from "./office-sheet-print-oracle.ts";

const rows = (n: number, cols = 3) => Array.from({ length: n }, (_, r) => Array.from({ length: cols }, (_, c) => (c ? r * 10 + c : `Row ${r + 1}`)));
const book = (n: number, cols = 3) => fromRows(newBook(["Jobs"]), 0, rows(n, cols));
const spans = (b: Book, si = 0) => layoutPages(b, si).map((p) => `${p.rows[0] + 1}-${p.rows[p.rows.length - 1] + 1}:${p.cols[0]}-${p.cols[p.cols.length - 1]}`);

test("sizes on paper are Excel for Mac's: columns in whole digit widths, rows at 93 % (90 % for a sheet's own default)", async () => {
  // a new workbook: Calibri 11 (a 6-point digit), columns 13 characters wide, rows 18 points set for the sheet
  const b = book(3), s = printSizes(b, 0);
  assert.equal(digitPt(b), 6);
  assert.equal(s.col(0), 78, "13 characters of 6 points, 5 more for the padding (ECMA-376's formula)");
  assert.equal(s.row(0), 16, "the sheet's own 18-point rows print at 16");
  assert.equal(s.colX(3), 234); assert.equal(s.rowY(2), 32);
  // a row and a column set by hand
  const c = ops.setColWidth(ops.setRowHeight(b, 0, [1], 36), 0, [1], 150), t = printSizes(c, 0);
  assert.equal(t.row(1), 25, "27 points at 93 %");
  assert.equal(t.col(1), 124, "(150 - 5) / 7 characters at 6 points, by ECMA-376's formula");
  // Excel's own workbooks: baseColWidth 10 prints 65 points wide, a 16-point row 15, a 15-point row 14
  const { book: x } = await readXlsx(new Uint8Array(readFileSync(`${FIXTURES}print-aptos.xlsx`)));
  const u = printSizes(x, 0);
  assert.equal(u.col(0), 65); assert.equal(u.row(0), 15);
  // hidden rows and columns print as nothing
  const h = ops.setHidden(b, 0, "row", [1], true), v = printSizes(h, 0);
  assert.equal(v.row(1), 0);
  // the widths of words: whole points a character, as Excel for Mac sets them (Calibri 11: digits 6, a point 3)
  assert.equal(textPt("27.2222222", "Calibri", false, 11), 57);
  assert.equal(textPt("-0.0333333", "Calibri", false, 11), 54);
});

test("pages: down then over, page breaks put in by hand, titles on every page after their own, a print area's blocks on pages of their own", () => {
  // 60 rows of 16 points: 42 fit between the margins (684 points)
  let b = book(60);
  assert.deepEqual(spans(b), ["1-42:0-2", "43-60:0-2"]);
  // a break before row 11 (index 10) starts a page there, and the rest go on from it
  b = setBreak(b, 0, "row", 10, true);
  assert.deepEqual(spans(b), ["1-10:0-2", "11-52:0-2", "53-60:0-2"]);
  b = setBreak(b, 0, "row", 10, false);
  // the first row repeated on every page after the first: room for one row fewer
  b = setPrintTitles(b, 0, [0, 0], null);
  const pages = layoutPages(b, 0);
  assert.deepEqual(spans(b), ["1-42:0-2", "43-60:0-2"]);
  assert.deepEqual(pages[1].titleRows, [0]);
  b = book(100);
  b = setPrintTitles(b, 0, [0, 0], null);
  assert.deepEqual(spans(b), ["1-42:0-2", "43-83:0-2", "84-100:0-2"], "a page after the first has the title row on it, so one row fewer");
  // wide: 9 columns of 78 points across 511 points of room, so 6 then 3, the pages down then over
  b = book(50, 9);
  assert.deepEqual(spans(b), ["1-42:0-5", "43-50:0-5", "1-42:6-8", "43-50:6-8"]);
  // a print area of two blocks: each on pages of its own
  b = setPrintArea(book(20), 0, { r1: 0, c1: 0, r2: 1, c2: 1 });
  assert.deepEqual(spans(b), ["1-2:0-1"]);
  // centred: the block sits in the middle of the room
  b = setPrint(book(2), 0, { hCenter: 1 });
  const p0 = layoutPages(b, 0)[0];
  assert.equal(Math.round(p0.x0 * 10) / 10, Math.round((50.4 + (511.2 - 3 * 78) / 2) * 10) / 10);
});

test("fit to pages: the largest whole percent at which the pages are no more than asked", () => {
  let b = setPrint(book(200, 9), 0, { fit: { w: 1, h: 0 } });
  const p = layoutPages(b, 0);
  assert.equal(p[0].scale, 0.72, "9 columns of 78 points into 511: 72 %");
  assert.ok(p.every((x) => x.cols.length === 9));
  b = setPrint(book(200, 9), 0, { fit: { w: 1, h: 1 } });
  assert.equal(layoutPages(b, 0).length, 1);
  b = setPrint(book(200, 9), 0, { scale: 50 });
  assert.equal(layoutPages(b, 0)[0].scale, 0.5);
  // landscape on A4
  b = setPrint(book(10, 9), 0, { orient: "landscape", paper: 9, margins: MARGINS.narrow });
  assert.deepEqual([layoutPages(b, 0)[0].w, layoutPages(b, 0)[0].h], [841.89, 595.28]);
  assert.equal(layoutPages(b, 0).length, 1, "9 columns fit across A4 landscape with narrow margins");
});

test("what prints: the cells in use and the drawings and sparklines over them; blank pages at the end left out, an empty sheet none", () => {
  const b = book(3);
  // a shape anchored out at H30 (to its second corner's cell, even ending at its edge: Excel prints that cell too)
  const { book: c } = addItem(b, 0, { k: "other", anchor: { k: "two", from: { c: 1, dx: 0, r: 1, dy: 0 }, to: { c: 7, dx: 0, r: 29, dy: 0 } }, raw: `<xdr:sp xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:nvSpPr><xdr:cNvPr id="2" name="Box"/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></xdr:spPr></xdr:sp>` });
  assert.deepEqual(spans(c), ["1-30:0-5", "1-30:6-7"]);
  // a page that holds nothing at the end is left out (one in the middle stays, as Excel prints it)
  const d = fromRows(newBook(["S"]), 0, [["a"]]), e = ops.setInputs(d, 0, [{ r: 0, c: 8, text: "far" }]);
  assert.deepEqual(spans(e), ["1-1:0-5", "1-1:6-8"]);
  const f = ops.format(fromRows(newBook(["S"]), 0, [["a"]]), 0, [{ r1: 60, c1: 0, r2: 60, c2: 0 }], { b: 1 });
  assert.deepEqual(spans(f), ["1-42:0-0"], "a bold empty cell on page 2 prints nothing, so page 2 isn't printed");
  assert.deepEqual(layoutPages(newBook(["Empty"]), 0), []);
});

test("page breaks put in by hand: read, written as Excel writes them, kept while unchanged, and moved with rows and columns", async () => {
  let b = setBreak(setBreak(book(40, 9), 0, "row", 20, true), 0, "col", 4, true);
  const x = strFromU8(unzipSync(await writeXlsx(b))["xl/worksheets/sheet1.xml"]);
  assert.match(x, /<rowBreaks count="1" manualBreakCount="1"><brk id="20" max="16383" man="1"\/><\/rowBreaks><colBreaks count="1" manualBreakCount="1"><brk id="4" max="1048575" man="1"\/><\/colBreaks>/);
  const back = (await readXlsx(await writeXlsx(b))).book;
  assert.deepEqual([back.sheets[0].print?.rowBreaks, back.sheets[0].print?.colBreaks], [[20], [4]]);
  // rows going in above a break move it; one going out with its row goes; a break at the very first row means nothing
  assert.deepEqual(ops.shiftCells(b, 0, "row", 5, 3).sheets[0].print?.rowBreaks, [23]);
  assert.deepEqual(ops.shiftCells(b, 0, "row", 25, 3).sheets[0].print?.rowBreaks, [20]);
  assert.equal(ops.shiftCells(b, 0, "row", 20, -1).sheets[0].print?.rowBreaks, undefined);
  assert.deepEqual(ops.shiftCells(b, 0, "col", 0, -2).sheets[0].print?.colBreaks, [2]);
  assert.equal(setBreak(b, 0, "row", 0, true).sheets[0].print?.rowBreaks?.length, 1);
  // a file's own break element, with attributes the editor doesn't model, goes back as it was while it holds the same breaks
  const src = x.replace('<brk id="20" max="16383" man="1"/>', '<brk id="20" min="0" max="16383" man="1" pt="0"/>');
  const files = unzipSync(await writeXlsx(b));
  files["xl/worksheets/sheet1.xml"] = new TextEncoder().encode(src);
  const { zipSync } = await import("fflate");
  const opened = (await readXlsx(zipSync(files))).book;
  const again = strFromU8(unzipSync(await writeXlsx(setPrint(opened, 0, { orient: "landscape" })))["xl/worksheets/sheet1.xml"]);
  assert.match(again, /<brk id="20" min="0" max="16383" man="1" pt="0"\/>/);
});

test("the header and footer's codes", () => {
  const at = { page: 2, pages: 5, file: "Jobs.xlsx", sheet: "Crew", now: new Date(2026, 9, 13, 14, 5) };
  assert.equal(fields("Page &P of &N", at), "Page 2 of 5");
  assert.equal(fields("&P+1 / &[Page]", at), "3 / &[Page]");
  assert.equal(fields('&"Arial,Bold"&14&KFF0000&A — &F', at), "Crew — Jobs.xlsx");
  assert.equal(fields("&D &T", at), "10/13/2026 2:05 PM");
  assert.equal(fields("A&&B &U&Bx", at), "A&B x");
});

test("the PDF: its pages, the words in their cells, numbers that don't fit, the header and footer, headings, rich text, pictures", async () => {
  let b = fromRows(newBook(["Crew"]), 0, [["Name", "Hours", "Rate", "A note that runs over the empty cells beside it"], ["Ana", 40, 1234567.891, ""], ["Ben", 32, 0.123456789123, "漢"]]);
  b = ops.setColWidth(b, 0, [2], 40);
  b = setPrint(b, 0, { grid: 1, headings: 1, header: "&CCrew list", footer: "&LPrinted&RPage &P of &N" });
  const out = await sheetPdf(b, [0], { file: "crew.xlsx", now: new Date(2026, 9, 13) });
  assert.equal(out.pages, 1);
  assert.equal(out.missing, 1, "漢 is past what the PDF's fonts write: shown as ? and counted");
  // (pdf.js joins words side by side on a line into one item: "40 #####")
  const [page] = await pdfWords(out.bytes), words = page.words.flatMap((w) => w[0].split(" "));
  for (const w of ["Crew", "list", "Printed", "Page", "Name", "Ana", "40", "A", "B", "1", "3", "beside"]) assert.ok(words.includes(w), `${w} is printed (${words.join(" | ")})`);
  assert.ok(page.words.some((w) => w[0] === "A note that runs over the empty cells beside it"), "words running over the empty cells beside them");
  assert.ok(page.words.some((w) => w[0] === "Page 1 of 1"));
  // C is 40 px wide (5 characters): 1234567.891 doesn't fit even shortened, so ####; 0.123456789123 shortens
  assert.ok(words.some((w) => /^#+$/.test(w)), "#### where a number doesn't fit");
  assert.ok(words.some((w) => /^0\.1\d*$/.test(w) && w.length < 8), `a number shortened to fit (${words.join(" | ")})`);
  // numbers sit at the right of their cell, words at the left
  const at = (t: string) => page.words.find((w) => w[0] === t || w[0].startsWith(`${t} `))!;
  const s = printSizes(b, 0), left = 50.4 + 6 * 3 + 5; // the row numbers' column: three digits wide
  assert.ok(Math.abs(at("Ana")[1] - (left + 2.5)) < 0.6, `Ana at ${at("Ana")[1]}`);
  assert.ok(Math.abs(at("40")[1] + textPt("40", "Calibri", false, 11) - (left + s.col(0) + s.col(1) - 2.5)) < 0.6, `40 ends at the right of B: ${at("40")[1]}`);
  // bottom-aligned: the baseline a quarter of the size above the row's bottom
  const top = 54 + s.row(0) * 0 + 16; // the headings' row, then row 1
  assert.ok(Math.abs(at("Name")[2] - (top + s.row(0) - 2.75)) < 0.6, `Name's baseline at ${at("Name")[2]}`);
});

test("rich text, wrapped words and a merged block print as the grid shows them", async () => {
  const { book: b } = await readXlsx(new Uint8Array(readFileSync(`${FIXTURES}print-titles.xlsx`)));
  const out = await sheetPdf(b, [0]);
  assert.equal(out.pages, layoutPages(b, 0).length);
  // a merged, centred, wrapped cell made here
  let c = fromRows(newBook(["M"]), 0, [["A heading in a merged block, wrapped over its lines"]]);
  c = ops.merge(c, 0, { r1: 0, c1: 0, r2: 2, c2: 1 });
  c = ops.format(c, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { wrap: 1, ah: "center", av: "middle" });
  const [p] = await pdfWords((await sheetPdf(c, [0])).bytes);
  assert.ok(p.words.length >= 2, `wrapped over lines: ${p.words.map((w) => w[0]).join(" | ")}`);
  const mid = 50.4 + 78; // the middle of A:B
  for (const w of p.words) assert.ok(Math.abs(w[1] + textPt(w[0], "Calibri", false, 11) / 2 - mid) < 1.5, `${w[0]} centred across the block`);
});

test("held to Excel's own PDFs: the same pages, every word we print within 3 points of Excel's", async () => {
  const answers = excelAnswers();
  assert.ok(Object.keys(answers).length >= 10);
  for (const [name, excel] of Object.entries(answers)) {
    const { book: b } = await readXlsx(new Uint8Array(readFileSync(FIXTURES + name)));
    const ours: PdfPage[] = await pdfWords((await sheetPdf(b, b.sheets.flatMap((x, i) => (x.state ? [] : [i])))).bytes);
    assert.equal(ours.length, excel.length, `${name}: pages`);
    // (shapes' words are laid out by our own reading of their text boxes: within 6.5 points)
    const tol = name === "print-shapes.xlsx" ? 6.5 : 3;
    let unmatched = 0;
    ours.forEach((page, i) => {
      const e = excel[i], used = new Set<number>();
      // Excel's whole-workbook PDF can put a sheet with no paper size of its own on the paper before it: measured from the bottom then
      const y = (yy: number, h: number) => (Math.abs(e.h - page.h) > 1 ? h - yy : yy);
      for (const [t, x, yy] of page.words) {
        let best = -1, bd = Infinity;
        e.words.forEach(([et, ex, ey], k) => { if (et !== t || used.has(k)) return; const d = Math.hypot(ex - x, y(ey, e.h) - y(yy, page.h)); if (d < bd) { bd = d; best = k; } });
        assert.ok(best >= 0, `${name} page ${i + 1}: "${t}" isn't on Excel's page`);
        used.add(best);
        assert.ok(bd <= tol, `${name} page ${i + 1}: "${t}" is ${bd.toFixed(1)} points from where Excel prints it`);
      }
      unmatched += e.words.length - used.size;
    });
    // what Excel prints that we don't here: only a chart's words (the editor draws charts; Node has no chart drawing)
    if (name !== "print-chart.xlsx") assert.equal(unmatched, 0, `${name}: every word Excel prints is printed`);
  }
});
