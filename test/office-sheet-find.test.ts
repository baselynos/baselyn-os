// Find and replace, as Excel's box does it: in the formulas as typed or the values as shown, part or whole of a cell,
// with or without case, Excel's wildcards, this sheet or all of them, row by row; replacing enters the text again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromRows, getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { findAll, findNext, patternOf, replaceAll, replaceOne } from "../src/office/sheet/find.ts";

const at = (b: Book, a: string, si = 0) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const book = () => {
  let b = recalc(fromRows(newBook(["Jobs", "Notes"]), 0, [["Item", "Qty", "Price", "Total"], ["Bolts", 12, 2.5, { f: "B2*C2" }], ["Nuts", 30, 0.4, { f: "B3*C3" }], ["bolt cutter", 1, 42, { f: "B4*C4" }], ["Tape (blue)", 5, 3, { f: "SUM(B5*C5)" }]]));
  b = recalc(fromRows(b, 1, [["Bolts are on order"], ["Check the nuts*"]]));
  return ops.format(b, 0, [{ r1: 1, c1: 2, r2: 4, c2: 2 }], { nf: "$#,##0.00" });
};
const cells = (hits: { si: number; r: number; c: number }[]) => hits.map((h) => `${h.si}:${String.fromCharCode(65 + h.c)}${h.r + 1}`);

test("finds part or all of a cell, with or without case, row by row, on this sheet or every one", () => {
  const b = book();
  assert.deepEqual(cells(findAll(b, 0, { what: "bolt" })), ["0:A2", "0:A4"]);
  assert.deepEqual(cells(findAll(b, 0, { what: "bolt", matchCase: true })), ["0:A4"]);
  assert.deepEqual(cells(findAll(b, 0, { what: "bolts", whole: true })), ["0:A2"]);
  assert.deepEqual(cells(findAll(b, 0, { what: "bolt", everywhere: true })), ["0:A2", "0:A4", "1:A1"]);
  // the formulas as typed, or the values as shown
  assert.deepEqual(cells(findAll(b, 0, { what: "B3" })), ["0:D3"]);
  assert.deepEqual(cells(findAll(b, 0, { what: "$2.50", values: true })), ["0:C2"]);
  assert.deepEqual(cells(findAll(b, 0, { what: "30", values: true })), ["0:D2", "0:B3"], "the total 30 (row 2) before the 30 in row 3");
  // Excel's wildcards, and ~ for the character itself
  assert.deepEqual(cells(findAll(b, 0, { what: "b*s", whole: true })), ["0:A2"]);
  assert.deepEqual(cells(findAll(b, 0, { what: "n?ts" })), ["0:A3"]);
  assert.deepEqual(cells(findAll(b, 1, { what: "nuts~*" })), ["1:A2"]);
  assert.equal(patternOf({ what: "(blue)" })!.test("Tape (blue)"), true, "brackets are just brackets");
});

test("next and previous go round from the cell that's picked, onto the next sheet when searching all of them", () => {
  const b = book();
  assert.deepEqual(findNext(b, 0, { r: 0, c: 0 }, { what: "bolt" }), { si: 0, r: 1, c: 0 });
  assert.deepEqual(findNext(b, 0, { r: 1, c: 0 }, { what: "bolt" }), { si: 0, r: 3, c: 0 });
  assert.deepEqual(findNext(b, 0, { r: 3, c: 0 }, { what: "bolt" }), { si: 0, r: 1, c: 0 }, "round to the first");
  assert.deepEqual(findNext(b, 0, { r: 3, c: 0 }, { what: "bolt", everywhere: true }), { si: 1, r: 0, c: 0 });
  assert.deepEqual(findNext(b, 0, { r: 1, c: 0 }, { what: "bolt" }, true), { si: 0, r: 3, c: 0 }, "back goes round to the last");
  assert.equal(findNext(b, 0, { r: 0, c: 0 }, { what: "washers" }), null);
});

test("replacing enters the text again: numbers stay numbers, formulas are worked out", () => {
  const b = book();
  const one = replaceOne(b, { si: 0, r: 1, c: 0 }, { what: "bolts" }, "Screws");
  assert.equal(at(one, "A2")?.v, "Screws");
  const n = replaceAll(b, 0, { what: "12", whole: true }, "20");
  assert.deepEqual([n.n, at(n.book, "B2")?.v, at(n.book, "D2")?.v], [1, 20, 50], "a number stays a number, and the total follows");
  const f = replaceAll(b, 0, { what: "~*C" }, "*$C");
  assert.deepEqual([f.n, at(f.book, "D3")?.f, at(f.book, "D3")?.v], [4, "B3*$C3", 12]);
  const all = replaceAll(b, 0, { what: "bolt", everywhere: true }, "screw");
  assert.deepEqual([all.n, at(all.book, "A2")?.v, at(all.book, "A4")?.v, at(all.book, "A1", 1)?.v], [3, "screws", "screw cutter", "screws are on order"]);
  assert.equal(replaceAll(b, 0, { what: "$2.50", values: true }, "x").n, 0, "values as shown can be found, not replaced (as in Excel)");
});
