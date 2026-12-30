// Spreadsheets' shortcuts (item #2), the edits behind them: a double-click on the fill handle fills down as far as the
// data beside the block goes; Ctrl+Enter puts what's typed into every cell picked, a formula's relative references
// moved for each; F4 gives the reference at the cursor the next of Excel's four kinds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getCell, newBook, rectA1, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";

const typed = (rows: (string | number | null)[][], at = { r: 0, c: 0 }) => rows.flatMap((row, r) => row.flatMap((v, c) => (v === null ? [] : [{ r: at.r + r, c: at.c + c, text: String(v) }])));
const v = (b: Book, r: number, c: number) => getCell(b.sheets[0], r, c)?.v;
const f = (b: Book, r: number, c: number) => getCell(b.sheets[0], r, c)?.f;

test("the fill handle double-clicked: down as far as the data beside goes, left column first, never over data", () => {
  // A1:A6 holds data; B1 a formula to fill down beside it
  let b = ops.setInputs(newBook(["S"]), 0, typed([[1, "=A1*2"], [2, null], [3, null], [4, null], [5, null], [6, null]]));
  const end = ops.fillEnd(b.sheets[0], { r1: 0, c1: 1, r2: 0, c2: 1 })!;
  assert.equal(rectA1(end), "B1:B6");
  b = ops.fill(b, 0, { r1: 0, c1: 1, r2: 0, c2: 1 }, end);
  assert.deepEqual([f(b, 5, 1), v(b, 5, 1)], ["A6*2", 12]);
  // the column to the right when the left one has nothing beside; a gap in it ends the fill there
  let r = ops.setInputs(newBook(["S"]), 0, typed([["x", 10], [null, 20], [null, 30], [null, null], [null, 50]]));
  assert.equal(rectA1(ops.fillEnd(r.sheets[0], { r1: 0, c1: 0, r2: 0, c2: 0 })!), "A1:A3");
  // data already under the block stops it there, never written over
  r = ops.setInputs(r, 0, [{ r: 2, c: 0, text: "kept" }]);
  assert.equal(rectA1(ops.fillEnd(r.sheets[0], { r1: 0, c1: 0, r2: 0, c2: 0 })!), "A1:A2");
  // nothing beside: nothing to follow
  assert.equal(ops.fillEnd(newBook(["S"]).sheets[0], { r1: 0, c1: 0, r2: 0, c2: 0 }), null);
});

test("Ctrl+Enter: what's typed into every cell picked, a formula moved for each from where it was typed, merged cells but their first left alone", () => {
  let b = ops.setInputs(newBook(["S"]), 0, typed([[1], [2], [3]]));
  b = ops.fillWith(b, 0, { r1: 0, c1: 1, r2: 2, c2: 2 }, { r: 1, c: 1 }, "=$A2+A2");
  assert.deepEqual([f(b, 0, 1), f(b, 1, 1), f(b, 2, 2), v(b, 2, 2)], ["$A1+A1", "$A2+A2", "$A3+B3", 9]);
  b = ops.fillWith(b, 0, { r1: 4, c1: 0, r2: 5, c2: 1 }, { r: 4, c: 0 }, "done");
  assert.deepEqual([v(b, 4, 0), v(b, 5, 1)], ["done", "done"]);
  let m = ops.merge(newBook(["S"]), 0, { r1: 0, c1: 0, r2: 0, c2: 1 });
  m = ops.fillWith(m, 0, { r1: 0, c1: 0, r2: 1, c2: 1 }, { r: 0, c: 0 }, "7");
  assert.deepEqual([v(m, 0, 0), v(m, 0, 1), v(m, 1, 0), v(m, 1, 1)], [7, undefined, 7, 7]);
  assert.throws(() => ops.fillWith(newBook(["S"]), 0, { r1: 0, c1: 0, r2: 1000, c2: 200 }, { r: 0, c: 0 }, "x"), /100,000/);
});

test("F4: the reference at the cursor, or just before it, A1 → $A$1 → A$1 → $A1 → A1; a range alike; a whole column", () => {
  const cyc = (t: string, at: number) => ops.cycleRef(t, at);
  let x = { text: "=A1+B2", caret: 3 };
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) { x = cyc(x.text, x.caret)!; seen.push(x.text); }
  assert.deepEqual(seen, ["=$A$1+B2", "=A$1+B2", "=$A1+B2", "=A1+B2"]);
  assert.deepEqual(cyc("=SUM(A1:B2)", 6), { text: "=SUM($A$1:$B$2)", caret: 14 });
  assert.deepEqual(cyc("=Data!C3*2", 8), { text: "=Data!$C$3*2", caret: 10 });
  assert.deepEqual(cyc("=COUNT(A:A)", 10), { text: "=COUNT($A:$A)", caret: 12 });
  assert.deepEqual(cyc("=A1+B2", 6), { text: "=A1+$B$2", caret: 8 }, "the one just before the cursor");
  assert.equal(cyc("=1+2", 4), null); assert.equal(cyc("plain", 2), null);
});
