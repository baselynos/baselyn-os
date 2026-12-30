// The gate review of office-sheet-next (25a1562…f0e824d), its findings held: Format Painter keeps the values under a
// painted merge; an argument written but left empty isn't one left out (one table, EMPTY_AS); a page of hidden rows
// prints nothing and goes (and fit to pages keeps the breaks across the direction it doesn't fit: the next Excel
// batch). The grid's wrapped lines, the autofit folded into the edit's undo step and the font size fitting every row
// picked are held in the browser (office-sheet-browser.test.ts); the PDF's count of characters printing as "?" is
// asked before it's saved (index.tsx okWithMissing; the count, sheet-pdf.ts missing, is held here).
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_ROWS, fromRows, getCell, newBook } from "../src/office/sheet/model.ts";
import { evaluate, recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { setBreak, setPrint } from "../src/office/sheet/print.ts";
import { layoutPages } from "../src/office/sheet/print-layout.ts";
import { sheetPdf } from "../src/office/sheet/sheet-pdf.ts";

test("Format Painter: painting a merge over cells keeps their values under it, as Excel does", () => {
  let b = fromRows(newBook(["S"]), 0, [["a", "kept 1"], [null, "kept 2"]]);
  b = ops.merge(b, 0, { r1: 0, c1: 0, r2: 1, c2: 0 });
  const p = ops.paintFormats(b, 0, { r1: 0, c1: 0, r2: 1, c2: 0 }, 0, { r1: 0, c1: 1, r2: 1, c2: 1 }).book;
  assert.ok(p.sheets[0].merges.some((m) => m.c1 === 1 && m.r1 === 0 && m.r2 === 1), "B1:B2 merged");
  assert.deepEqual([getCell(p.sheets[0], 0, 1)?.v, getCell(p.sheets[0], 1, 1)?.v], ["kept 1", "kept 2"], "B2's value stays, hidden under the merge");
});

test("an argument written but left empty: MATCH's and the lookups' exact match, INDIRECT's R1C1; others as left out", () => {
  const b = recalc(fromRows(newBook(["S"]), 0, [[1, "a"], [3, "b"], [5, "c"]]));
  const ev = (f: string) => { const v = evaluate(b, 0, f); return v instanceof Error ? v.message : v; };
  assert.deepEqual(["MATCH(2,A1:A3,)", "MATCH(2,A1:A3)", "MATCH(3,A1:A3,)", "MATCH(2,A1:A3,D9)"].map(ev), ["#N/A", 1, 2, "#N/A"], "empty or a blank cell: exact; left out: 1");
  assert.deepEqual(["VLOOKUP(2,A1:B3,2,)", "VLOOKUP(2,A1:B3,2)", "VLOOKUP(3,A1:B3,2,)", "HLOOKUP(2,A1:C1,1,)", "HLOOKUP(2,A1:B3,1)"].map(ev), ["#N/A", "a", "b", "#N/A", 1], "empty: exact; left out: TRUE");
  assert.equal(ev('INDIRECT("R1C1",)'), 1);
  assert.equal(ev("ROWS(SEQUENCE(5,,10))"), 5, "SEQUENCE's empty columns: left out, as Excel's own example writes it");
});

test("a page of hidden rows or columns prints nothing and goes, wherever it falls", () => {
  let b = fromRows(newBook(["S"]), 0, Array.from({ length: 60 }, (_, r) => [`Row ${r + 1}`, r, r * 2]));
  b = setBreak(setBreak(b, 0, "row", 20, true), 0, "row", 30, true);
  const before = layoutPages(b, 0).map((p) => p.rows[0] + 1);
  b = ops.setHidden(b, 0, "row", Array.from({ length: 10 }, (_, i) => 20 + i), true);
  const after = layoutPages(b, 0).map((p) => p.rows[0] + 1);
  assert.deepEqual([before, after], [[1, 21, 31], [1, 31]]);
  let c = setBreak(fromRows(newBook(["S"]), 0, [Array.from({ length: 12 }, (_, i) => `c${i}`)]), 0, "col", 4, true);
  c = setBreak(c, 0, "col", 8, true);
  c = ops.setHidden(c, 0, "col", [4, 5, 6, 7], true);
  assert.deepEqual(layoutPages(c, 0).map((p) => p.cols[0]), [0, 8], "columns E:H, hidden, make no page");
});

test("characters the PDF's fonts can't write are counted, for the export to say before it saves", async () => {
  const b = fromRows(newBook(["S"]), 0, [["東京 Tokyo"], ["서울"], ["café"]]);
  const out = await sheetPdf(b, [0]);
  assert.equal(out.missing, 4, "東京 and 서울: four characters as ?; é is written");
});

// the narrow check after it (a6c464b…0552947)
test("an optional value of its own written but left empty is left out; a required or repeating one is an empty value; a blank cell is a value", () => {
  const b = recalc(fromRows(newBook(["S"]), 0, [[1, "a"], [3, "b"], [5, "c"]]));
  const ev = (f: string) => { const v = evaluate(b, 0, f); return v instanceof Error ? v.message : v; };
  assert.deepEqual(["INDEX(EXPAND({1},2,2,),2,2)", "INDEX(EXPAND({1},2,2),2,2)", "INDEX(EXPAND({1},2,2,D9),2,2)"].map(ev), ["#N/A", "#N/A", 0], "pad_with left empty: #N/A, as left out; a blank cell pads with its value");
  assert.deepEqual(['TEXTAFTER("a","x",,,,)', 'TEXTAFTER("a","x")'].map(ev), ["#N/A", "#N/A"], "if_not_found left empty: #N/A, as left out (it was 0)");
  assert.deepEqual(["SUM(1,,2)", "ROUND(2.5,)", 'CONCAT("a",,"b")'].map(ev), [3, 3, "ab"], "a required or repeating value left empty is an empty value");
  assert.deepEqual(["MATCH(2,A1:A3,)", "VLOOKUP(2,A1:B3,2,)"].map(ev), ["#N/A", "#N/A"], "EMPTY_AS's exceptions still exact");
});

test("a font size on whole columns fits every row picked by the columns' own format, cells or not", () => {
  const b0 = newBook(["S"]), col = { r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: 0 };
  const b = ops.fitRows(ops.format(b0, 0, [col], { size: 24 }), 0, Array.from({ length: 1000 }, (_, i) => i));
  const sh = b.sheets[0], cells = [...sh.chunks.values()].reduce((n, m) => n + m.size, 0);
  assert.ok(cells < 1000, `${cells} cells made`);
  assert.deepEqual([sh.rowH.get(0), sh.rowH.get(500), sh.rowH.get(999)], [42, 42, 42], "row 1, 501 and 1,000 alike (only the rows with cells were fitted)");
  // a row set by hand keeps its height, and a column at the workbook's own size fits nothing
  const hand = ops.setRowHeight(ops.format(b0, 0, [col], { size: 24 }), 0, [3], 30);
  assert.equal(ops.fitRows(hand, 0, [3]).sheets[0].rowH.get(3), 30);
});

test("the ? count is what's drawn: once per character printed, nothing measured on the way counted again", async () => {
  let b = fromRows(newBook(["S"]), 0, [["東京 Tokyo"], ["서울"], ["café"], ["一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十"]]);
  b = ops.format(b, 0, [{ r1: 3, c1: 0, r2: 3, c2: 0 }], { wrap: 1 });
  b = setPrint(b, 0, { header: "&C東京" });
  assert.equal((await sheetPdf(b, [0])).missing, 2 + 2 + 30 + 2, "two cells, thirty wrapped over lines, the header's two");
});
