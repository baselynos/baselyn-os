// Sort with levels (Excel's Sort box) and Remove Duplicates (its Data tool).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromRows, getCell, newBook, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";

const col = (b: Book, c: number, n: number) => Array.from({ length: n }, (_, r) => getCell(b.sheets[0], r, c)?.v ?? null);
const data = () => recalc(fromRows(newBook(["S"]), 0, [["Region", "Item", "Qty", "x2"], ["West", "Nuts", 4, { f: "C2*2" }], ["East", "Bolts", 10, { f: "C3*2" }], ["West", "Bolts", 8, { f: "C4*2" }], ["east", "Bolts", 10, { f: "C5*2" }], [null, "Tape", 1, { f: "C6*2" }], ["East", "Nuts", 6, { f: "C7*2" }]]));
const all = { r1: 0, c1: 0, r2: 6, c2: 3 };

test("sorts by one column, then the next for ties; empty cells last; formulas move with their rows", () => {
  const b = ops.sortBy(data(), 0, all, [{ col: 0 }, { col: 2, desc: true }], true);
  assert.deepEqual(col(b, 0, 7), ["Region", "East", "east", "East", "West", "West", null]);
  assert.deepEqual(col(b, 2, 7), ["Qty", 10, 10, 6, 8, 4, 1]);
  assert.deepEqual([getCell(b.sheets[0], 1, 3)?.f, getCell(b.sheets[0], 1, 3)?.v], ["C2*2", 20], "each formula still reads its own row");
  const one = ops.sortRange(data(), 0, all, 2, false, true);
  assert.deepEqual(col(one, 2, 7), ["Qty", 1, 4, 6, 8, 10, 10]);
});

test("Remove Duplicates keeps the first of each, case aside, and empties what's left at the bottom", () => {
  const r = ops.removeDuplicates(data(), 0, all, [0, 1], true);
  assert.deepEqual([r.removed, r.left], [1, 5], "east Bolts repeats East Bolts");
  assert.deepEqual(col(r.book, 0, 7), ["Region", "West", "East", "West", null, "East", null]);
  assert.deepEqual(col(r.book, 1, 7), ["Item", "Nuts", "Bolts", "Bolts", "Tape", "Nuts", null]);
  assert.deepEqual([getCell(r.book.sheets[0], 5, 3)?.f, getCell(r.book.sheets[0], 5, 3)?.v], ["C6*2", 12]);
  const byItem = ops.removeDuplicates(data(), 0, all, [1], true);
  assert.deepEqual([byItem.removed, col(byItem.book, 1, 5)], [3, ["Item", "Nuts", "Bolts", "Tape", null]]);
  assert.equal(ops.removeDuplicates(data(), 0, all, [0, 1, 2], true).removed, 1);
  assert.equal(ops.removeDuplicates(data(), 0, all, [3], true).removed, 1, "values compared, not formulas (10*2 twice)");
});
