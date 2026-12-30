// Review round 17 (office-sheet-next: the shortcuts, Format Painter, autofit, print and PDF), each finding held: Ctrl+Enter
// into Text cells, the active cell kept by Ctrl+Space and Shift+Space, Format Painter's rules and widths across sheets
// and down whole columns, and one text layout (textlayout.ts) for the grid, autofit and the PDF: typed line breaks,
// wrapped words, long words broken; a print area printed as set, fit to pages without page breaks, over then down,
// and first and even pages' own headers and footers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { MAX_ROWS, fromRows, getCell, newBook, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { addCf } from "../src/office/sheet/cf.ts";
import { pickKeeping } from "../src/office/sheet/layout.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { setBreak, setPrint, setPrintArea } from "../src/office/sheet/print.ts";
import { layoutPages, printSizes } from "../src/office/sheet/print-layout.ts";
import { sheetPdf } from "../src/office/sheet/sheet-pdf.ts";
import { addItem } from "../src/office/sheet/drawing.ts";
import { gridPx, linesPx, textPt, wrapLines } from "../src/office/sheet/textlayout.ts";
import { pdfWords } from "./office-sheet-print-oracle.ts";

const grid = (n: number, cols = 3) => fromRows(newBook(["S"]), 0, Array.from({ length: n }, (_, r) => Array.from({ length: cols }, (_, c) => (c ? r * 10 + c : `Row ${r + 1}`))));
const spans = (b: Book) => layoutPages(b, 0).map((p) => `${p.rows[0] + 1}-${p.rows[p.rows.length - 1] + 1}:${p.cols[0]}-${p.cols[p.cols.length - 1]}`);

test("#1 Ctrl+Enter into cells formatted as Text puts in what's typed as it is; the others take the formula moved", () => {
  let b = fromRows(newBook(["S"]), 0, [[1], [2], [3]]);
  b = ops.format(b, 0, [{ r1: 0, c1: 1, r2: 2, c2: 1 }], { nf: "@" });
  b = ops.fillWith(b, 0, { r1: 0, c1: 1, r2: 2, c2: 2 }, { r: 0, c: 1 }, "=A1*2");
  const sh = b.sheets[0];
  assert.deepEqual([0, 1, 2].map((r) => getCell(sh, r, 1)?.v), ["=A1*2", "=A1*2", "=A1*2"], "Text cells keep what's typed");
  assert.deepEqual([0, 1, 2].map((r) => getCell(sh, r, 2)?.f), ["B1*2", "B2*2", "B3*2"], "the others take it moved for each");
});

test("#2 Ctrl+Space and Shift+Space keep the active cell where it is", () => {
  const s = pickKeeping({ r: 4, c: 2 }, { r1: 0, c1: 2, r2: MAX_ROWS - 1, c2: 2 });
  assert.deepEqual(s.a, { r: 4, c: 2 });
  assert.deepEqual(s.rect, { r1: 0, c1: 2, r2: MAX_ROWS - 1, c2: 2 });
  assert.deepEqual(s.b, { r: MAX_ROWS - 1, c: 2 });
});

test("#3–#5 Format Painter: to the same place on another sheet with its rules; whole columns whole; a default width carried over", () => {
  // #3: A1:A2's rule painted onto the other sheet's A1
  let b = ops.addSheet(fromRows(newBook(["One"]), 0, [[1], [2]]), "Two");
  b = addCf(b, 0, [{ r1: 0, c1: 0, r2: 1, c2: 0 }], { type: "expression", f: ["A1>1"], look: { b: 1 } });
  const p = ops.paintFormats(b, 0, { r1: 0, c1: 0, r2: 1, c2: 0 }, 1, { r1: 0, c1: 0, r2: 0, c2: 0 });
  assert.deepEqual(p.book.sheets[1].cf?.map((x) => x.ranges), [[{ r1: 0, c1: 0, r2: 1, c2: 0 }]], "the rule came along");
  // #4: a rule on rows past where the column is used, painted down whole columns: all of it
  let c = fromRows(newBook(["S"]), 0, [[1], [2], [3]]);
  c = addCf(c, 0, [{ r1: 4, c1: 0, r2: 4999, c2: 0 }], { type: "expression", f: ["A5>1"], look: { i: 1 } });
  const q = ops.paintFormats(c, 0, { r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: 0 }, 0, { r1: 0, c1: 2, r2: MAX_ROWS - 1, c2: 2 });
  assert.ok(q.book.sheets[0].cf?.some((x) => x.ranges.some((r) => r.c1 === 2 && r.r1 === 4 && r.r2 === 4999)), JSON.stringify(q.book.sheets[0].cf?.map((x) => x.ranges)));
  // #5: column A at its sheet's default width onto a sheet whose default is another: A's width comes along
  let d = ops.addSheet(fromRows(newBook(["One"]), 0, [[1]]), "Two");
  d = { ...d, sheets: [d.sheets[0], { ...d.sheets[1], dw: 64 }] };
  d = ops.setColWidth(d, 1, [2], 200);
  const e = ops.paintFormats(d, 0, { r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: 0 }, 1, { r1: 0, c1: 2, r2: MAX_ROWS - 1, c2: 2 });
  assert.equal(e.book.sheets[1].colW.get(2), 96, "One's default 96 px, not Two's 64");
  const same = ops.paintFormats(ops.setColWidth(d, 0, [3], 150), 0, { r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: 0 }, 0, { r1: 0, c1: 3, r2: MAX_ROWS - 1, c2: 3 });
  assert.equal(same.book.sheets[0].colW.has(3), false, "on its own sheet the default is the default");
});

test("#6, #8, #9 one layout: autofit counts the wrapped lines the PDF prints; typed line breaks and long words", async () => {
  // a wrapped 20-point cell in a 96 px column: as many lines as textlayout.ts makes
  const text = "a longer sentence of words wrapped in its cell";
  let b = ops.format(fromRows(newBook(["S"]), 0, [[text]]), 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { wrap: 1, size: 20 });
  b = ops.fitRows(b, 0, [0]);
  const n = wrapLines(text, 86, true, (t) => textPt(t, "Calibri", false, gridPx(20))).length;
  assert.ok(n >= 3);
  assert.equal(b.sheets[0].rowH.get(0), linesPx(n, 20), "autofit: every wrapped line (review: it measured one)");
  // a typed line break (Alt+Enter) and a word longer than the column, printed
  let c = fromRows(newBook(["S"]), 0, [["first line\nsecond line"], ["Supercalifragilisticexpialidocious"]]);
  c = ops.format(c, 0, [{ r1: 0, c1: 0, r2: 1, c2: 0 }], { wrap: 1 });
  c = ops.fitRows(c, 0, [0, 1]);
  const [page] = await pdfWords((await sheetPdf(c, [0])).bytes), words = page.words.map((w) => w[0]);
  assert.ok(words.includes("first line") && words.includes("second line"), `the line break kept (review: it became a space): ${words.join(" | ")}`);
  const at = (t: string) => page.words.find((w) => w[0] === t)!;
  assert.ok(at("second line")[2] > at("first line")[2], "on a line of its own");
  const bits = page.words.filter((w) => /^[A-Za-z]+$/.test(w[0]) && "Supercalifragilisticexpialidocious".includes(w[0]));
  assert.ok(bits.length >= 2 && bits.map((w) => w[0]).join("") === "Supercalifragilisticexpialidocious", `the long word broken over lines: ${bits.map((w) => w[0]).join(" | ")}`);
  assert.equal(new Set(bits.map((w) => w[1])).size, 1, "each part starting at the cell's left");
});

test("#7 a print area prints as it's set: a picture in it prints though no cell there holds anything", async () => {
  const png = unzipSync(new Uint8Array(readFileSync(new URL("./fixtures/office/sheet/excel-parts.xlsx", import.meta.url))))["xl/media/image1.png"];
  let b = fromRows(newBook(["S"]), 0, [["Title"]]);
  b = addItem(b, 0, { k: "pic", anchor: { k: "two", from: { c: 2, dx: 0, r: 6, dy: 0 }, to: { c: 4, dx: 0, r: 12, dy: 0 } }, pic: { path: "", type: "image/png", data: png } }).book;
  b = setPrintArea(b, 0, { r1: 0, c1: 0, r2: 14, c2: 5 });
  const p = layoutPages(b, 0);
  assert.deepEqual([p.length, p[0].rows.length, p[0].cols.length], [1, 15, 6], "the area as set (review: it was cut to A1)");
  const out = await sheetPdf(b, [0]);
  assert.equal(out.skipped, 0);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const d = await pdfjs.getDocument({ data: out.bytes.slice(), verbosity: 0 }).promise, ops0 = await (await d.getPage(1)).getOperatorList();
  assert.ok(ops0.fnArray.includes(pdfjs.OPS.paintImageXObject), "the picture is drawn");
});

test("#10–#12 fit to pages keeping the breaks across the direction it doesn't fit; over, then down; a first page's and even pages' own header and footer", async () => {
  // #10: fitted to pages, a break put in by hand counts only across the direction that isn't fitted, as Excel's own PDF
  // of a sheet fitted 1 page wide, any number tall, kept its row break and let go of its column break (the next Excel
  // batch's r17p-fit-breaks: 3 pages)
  let b = setBreak(setBreak(grid(100, 9), 0, "row", 10, true), 0, "col", 3, true);
  assert.deepEqual(spans(b)[0], "1-10:0-2");
  b = setPrint(b, 0, { fit: { w: 1, h: 0 } });
  assert.deepEqual(spans(b).slice(0, 2).map((x) => x.replace(/^(\d+)-\d+/, "$1")), ["1:0-8", "11:0-8"], "the row break kept, the column break let go");
  assert.equal(spans(b)[0], "1-10:0-8");
  assert.equal(layoutPages(setPrint(b, 0, { fit: { w: 1, h: 3 } }), 0)[1]?.rows[0] === 10, false, "fitted both ways: every break let go");
  // a page of hidden rows only prints nothing, and goes (gate review), the page break before it too
  let hid = setBreak(setBreak(grid(60, 3), 0, "row", 20, true), 0, "row", 30, true);
  hid = ops.setHidden(hid, 0, "row", Array.from({ length: 10 }, (_, i) => 20 + i), true);
  assert.deepEqual(spans(hid), ["1-20:0-2", "31-60:0-2"], "rows 21–30, hidden, make no page");
  // #11: four pages, over then down
  const four = grid(50, 9);
  assert.deepEqual(spans(four), ["1-42:0-5", "43-50:0-5", "1-42:6-8", "43-50:6-8"]);
  assert.deepEqual(spans(setPrint(four, 0, { order: "over" })), ["1-42:0-5", "1-42:6-8", "43-50:0-5", "43-50:6-8"]);
  // #12: three pages: the first page's header, an even page's, an odd page's
  let h = setPrint(grid(100), 0, { header: "&COdd", diffFirst: 1, firstHeader: "&CFirst", diffOddEven: 1, evenHeader: "&CEven", footer: "&CPage &P" });
  const pages = await pdfWords((await sheetPdf(h, [0])).bytes);
  assert.equal(pages.length, 3);
  assert.deepEqual(pages.map((p) => ["First", "Even", "Odd"].find((w) => p.words.some((x) => x[0] === w))), ["First", "Even", "Odd"]);
  assert.ok(pages[1].words.some((w) => w[0] === "Page 2") === false, "the even page has the even footer: none");
  // written as Excel writes them, and read back
  h = setPrint(h, 0, { order: "over" });
  const back = (await readXlsx(await writeXlsx(h))).book.sheets[0].print!;
  assert.deepEqual([back.order, back.diffFirst, back.firstHeader, back.diffOddEven, back.evenHeader, back.header], ["over", 1, "&CFirst", 1, "&CEven", "&COdd"]);
  assert.ok(printSizes(h, 0).col(0) > 0);
});
