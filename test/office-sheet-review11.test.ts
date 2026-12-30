// Spreadsheets review round 11 (Codex): a filter criterion the editor can't work out keeps the rows it hid, whatever
// another column's filter does; Unhide reaches filtered rows and costs what the lines around it do; AGGREGATE is the
// engine's own, with its options for hidden rows, errors and nested totals; WEEKDAY's return types 11 to 17; a pair
// function given one cell each still answers as Microsoft's help says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { filterHidden, getCell, newBook, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { evaluate } from "../src/office/sheet/engine.ts";

const valueAt = (b: Book, si: number, r: number, c: number) => { const cell = getCell(b.sheets[si], r, c); return cell?.e ? String(cell.v) : cell?.v; };
const sheetPath = (z: Record<string, Uint8Array>) => Object.keys(z).find((p) => /worksheets\/sheet1\.xml$/.test(p))!;

// finding 1: a Top 1 filter on B hid rows 2 and 3 (10 and 20); filtering column A must not bring them back
test("a criterion the editor can't work out keeps the rows it hid when another column is filtered, and goes only when cleared", async () => {
  const rows = [["Item", "Qty"], ["a", 10], ["b", 20], ["a", 30], ["b", 40], ["a", 50]];
  let b = ops.setInputs(newBook(["S"]), 0, rows.flatMap((row, r) => row.map((v, c) => ({ r, c, text: typeof v === "number" ? String(v) : `'${v}` }))));
  b = ops.setInputs(b, 0, [{ r: 8, c: 1, text: "=SUBTOTAL(9,B2:B6)" }]);
  const z = unzipSync(await writeXlsx(b)), sp = sheetPath(z);
  const x = strFromU8(z[sp]).replace(/<row r="2"/, '<row r="2" hidden="1"').replace(/<row r="3"/, '<row r="3" hidden="1"')
    .replace("</sheetData>", '</sheetData><autoFilter ref="A1:B6"><filterColumn colId="1"><top10 top="0" val="2" filterVal="20"/></filterColumn></autoFilter>');
  let { book } = await readXlsx(zipSync({ ...z, [sp]: strToU8(x) }));
  assert.equal(evaluate(book, 0, "SUBTOTAL(9,B2:B6)"), 120);
  // filter A to "a": rows 2 (10, a) and 3 (20, b) stay hidden by the Top filter, row 5 (40, b) goes too
  book = ops.setFilterRule(book, 0, 0, { only: ["a"] });
  assert.deepEqual([...filterHidden(book.sheets[0])].sort(), [1, 2, 4]);
  assert.equal(valueAt(book, 0, 8, 1), 80);
  // saved: the rows stay hidden and the Top filter stays as the file wrote it
  const saved = unzipSync(await writeXlsx(book)), again = (await readXlsx(zipSync(saved))).book;
  assert.match(strFromU8(saved[sp]), /<top10 top="0" val="2" filterVal="20"\/>/);
  assert.deepEqual([...filterHidden(again.sheets[0])].sort(), [1, 2, 4]);
  // clearing A's filter shows only what A hid; clearing B's (the one the editor can't work out) shows its rows
  book = ops.setFilterRule(book, 0, 0, null);
  assert.deepEqual([...filterHidden(book.sheets[0])].sort(), [1, 2]);
  book = ops.setFilterRule(book, 0, 1, null);
  assert.deepEqual([...filterHidden(book.sheets[0])], []);
  assert.equal(valueAt(book, 0, 8, 1), 150);
  assert.doesNotMatch(strFromU8(unzipSync(await writeXlsx(book))[sp]), /top10/);
  // a row put in above moves the kept-hidden rows with their rows, and a sort carries each with its row
  let k = (await readXlsx(zipSync({ ...z, [sp]: strToU8(x) }))).book;
  k = ops.insertRows(k, 0, 0); // above the header: the filter's range is A2:B7 now
  k = ops.setFilterRule(k, 0, 0, { only: ["a", "b"] });
  assert.deepEqual([...filterHidden(k.sheets[0])].sort(), [2, 3]); // (the Top filter's 10 and 20, now rows 3 and 4)
  k = ops.sortRange(k, 0, { r1: 1, c1: 0, r2: 6, c2: 1 }, 1, true, true); // Qty from the most: 50 40 30 20 10
  assert.deepEqual([...filterHidden(k.sheets[0])].map((r) => getCell(k.sheets[0], r, 1)?.v).sort(), [10, 20], "the hidden rows are still 10 and 20");
});

// findings 2 and 3: Unhide sees filtered rows, and looks only at the lines around the pick
test("Unhide reaches a row a filter hid, and finds the hidden lines around a pick without walking every hidden one", () => {
  let b = ops.setInputs(newBook(["S"]), 0, Array.from({ length: 30 }, (_, r) => ({ r, c: 0, text: String(r) })));
  b = ops.setFilter(b, 0, { r1: 0, c1: 0, r2: 29, c2: 0 });
  b = ops.setFilterRule(b, 0, 0, { only: ["0", "1", "2", "5", "6"] });
  assert.ok(ops.isHiddenLine(b.sheets[0], "row", 3) && ops.isHiddenLine(b.sheets[0], "row", 4));
  assert.deepEqual(ops.hiddenNear(b.sheets[0], "row", 5, 5).sort((x, y) => x - y), [3, 4]);
  b = ops.setHidden(b, 0, "row", [3, 4, 5], false);
  assert.ok(!filterHidden(b.sheets[0]).has(3) && !filterHidden(b.sheets[0]).has(4));
  // 20,000 hidden rows: the lookup takes no time at all
  const big = { ...b.sheets[0], hideR: new Set(Array.from({ length: 20_000 }, (_, i) => 100 + i * 2)) };
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) ops.hiddenNear(big, "row", 40_000, 40_001);
  assert.ok(performance.now() - t0 < 50, "hiddenNear is bounded by the lines around the pick");
  const t1 = performance.now(), wide = ops.setHidden({ ...b, sheets: [big] }, 0, "row", Array.from({ length: 2000 }, (_, i) => 100 + i * 2), false);
  assert.ok(performance.now() - t1 < 500 && wide.sheets[0].hideR!.size === 18_000, "Unhide of 2,000 among 20,000 is linear");
});

// finding 4: AGGREGATE, its options over hidden rows, errors and nested totals (Microsoft's help article)
test("AGGREGATE: options 0 to 7 over hidden rows, errors and nested SUBTOTAL / AGGREGATE, and its 19 functions", () => {
  let b = ops.setInputs(newBook(["S"]), 0, [["1"], ["2"], ["3"], ["=1/0"], ["5"], ["=SUBTOTAL(9,A1:A2)"], ["x"], ["=AGGREGATE(9,6,A1:A3)"]].map(([t], r) => ({ r, c: 0, text: t })));
  b = ops.setHidden(b, 0, "row", [1], true); // row 2 (the 2) hidden by hand
  const ev = (f: string) => evaluate(b, 0, f);
  assert.deepEqual(["AGGREGATE(9,5,A1:A3)", "AGGREGATE(9,4,A1:A3)", "AGGREGATE(9,1,A1:A3)", "AGGREGATE(9,0,A1:A3)"].map(ev), [4, 6, 4, 6]);
  // errors: 4 lets them through, 6 and 7 leave them out; 0–3 leave out the SUBTOTAL (3) and AGGREGATE (6) cells
  assert.deepEqual(["AGGREGATE(9,4,A1:A8)", "AGGREGATE(9,6,A1:A8)", "AGGREGATE(9,7,A1:A8)", "AGGREGATE(9,3,A1:A8)", "AGGREGATE(9,2,A1:A8)"].map(ev), ["#DIV/0!", 20, 18, 9, 11]);
  // the functions: COUNT and COUNTA, MAX, MIN, PRODUCT, MEDIAN, MODE, the k ones (an array of k gives a block)
  // (the numbers with option 6: 1 2 3 5 3 6; with 7, row 2's left out: 1 3 5 3 6)
  assert.deepEqual(["AGGREGATE(2,4,A1:A8)", "AGGREGATE(3,6,A1:A8)", "AGGREGATE(4,7,A1:A8)", "AGGREGATE(5,7,A1:A8)", "AGGREGATE(6,7,A1:A8)", "AGGREGATE(12,7,A1:A8)", "AGGREGATE(13,6,A1:A8)"].map(ev), [6, 7, 6, 1, 270, 3, 3]);
  assert.deepEqual(["AGGREGATE(14,6,A1:A8,2)", "AGGREGATE(15,7,A1:A8,1)", "AGGREGATE(16,6,A1:A8,0.5)", "AGGREGATE(17,6,A1:A8,1)", "AGGREGATE(18,6,A1:A8,0.5)", "AGGREGATE(19,6,A1:A8,1)"].map(ev), [5, 1, 3, 2.25, 3, 1.75]);
  // (functions 1 to 13 take references only: an array is #VALUE!, Excel's answer in round 16's oracle)
  assert.deepEqual(["SUM(AGGREGATE(14,6,A1:A8,{1,2}))", "AGGREGATE(4,6,A1:A5*2)", "AGGREGATE(9,7,A1:A3,A5)"].map(ev), [11, "#VALUE!", 9]);
  // what's wrong: a function or option out of range, a k left out, nothing to work on
  assert.deepEqual(["AGGREGATE(20,6,A1:A8)", "AGGREGATE(9,8,A1:A8)", "AGGREGATE(14,6,A1:A8)", "AGGREGATE(9,6)", "AGGREGATE(1,6,A7)"].map(ev), ["#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#DIV/0!"]);
  // a cell AGGREGATE reads past hidden rows follows Hide and Unhide (worked out again with no cell changing, as SUBTOTAL)
  let h = ops.setInputs(b, 0, [{ r: 0, c: 2, text: "=AGGREGATE(9,5,A1:A3)" }, { r: 1, c: 2, text: '=LEN("SUBTOTAL(x)")' }, { r: 2, c: 2, text: "=SUBTOTAL(9,C2)+AGGREGATE(9,4,C2)" }]);
  assert.equal(valueAt(h, 0, 0, 2), 4);
  h = ops.setHidden(h, 0, "row", [1], false);
  assert.equal(valueAt(h, 0, 0, 2), 6);
  h = ops.setHidden(h, 0, "row", [2], true);
  assert.equal(valueAt(h, 0, 0, 2), 3);
  // a nested total is a call, never the words in a string: =LEN("SUBTOTAL(x)") is counted, C3 isn't
  assert.deepEqual([evaluate(h, 0, "SUBTOTAL(9,C2:C3)"), evaluate(h, 0, "AGGREGATE(9,2,C2:C3)"), evaluate(h, 0, "AGGREGATE(9,6,C2:C3)")], [11, 11, 33]);
  // a filter's rows are hidden rows too
  let f = ops.setInputs(newBook(["S"]), 0, [["k", "v"], ["a", "1"], ["b", "2"], ["a", "3"]].flatMap((row, r) => row.map((text, c) => ({ r, c, text }))));
  f = ops.setFilter(f, 0, { r1: 0, c1: 0, r2: 3, c2: 1 });
  f = ops.setFilterRule(f, 0, 0, { only: ["a"] });
  assert.deepEqual([evaluate(f, 0, "AGGREGATE(9,5,B2:B4)"), evaluate(f, 0, "AGGREGATE(9,4,B2:B4)")], [4, 6]);
});

// findings 5 and 6
test("WEEKDAY's return types 11 to 17, and a pair function given one cell each", () => {
  const b = ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: 0, text: "1" }, { r: 0, c: 1, text: "2" }]);
  // 12 October 2026 is a Monday: 11 counts from Monday, 12 from Tuesday … 17 from Sunday
  assert.deepEqual([1, 2, 3, 11, 12, 13, 14, 15, 16, 17].map((t) => evaluate(b, 0, `WEEKDAY(DATE(2026,10,12),${t})`)), [2, 1, 0, 1, 7, 6, 5, 4, 3, 2]);
  assert.deepEqual([4, 10, 18, 0].map((t) => evaluate(b, 0, `WEEKDAY(DATE(2026,10,12),${t})`)), ["#NUM!", "#NUM!", "#NUM!", "#NUM!"]);
  assert.deepEqual(["COVARIANCE.S(A1,B1)", "CORREL(A1,B1)", "STEYX(A1,B1)", "SLOPE(A1,B1)", "COVAR(A1,B1)"].map((f) => evaluate(b, 0, f)), ["#DIV/0!", "#DIV/0!", "#DIV/0!", "#DIV/0!", 0]);
});
