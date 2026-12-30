// Paste Special (values, formulas, formats, transpose) and AutoSum, checked against what Excel for Mac does: its own
// Paste Special through AppleScript turned =$A1+A$1+$A$1+B1 in C1, copied with A1:C1 and transposed to E1, into
// =E$1+$E1+$E$1+E2 in E3.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromRows, getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { transposeFormula } from "../src/office/sheet/formula.ts";

const at = (b: Book, a: string) => { const p = parseA1(a)!; return getCell(b.sheets[0], p.r, p.c); };
const q = (a: string, b = a) => { const p = parseA1(a)!, e = parseA1(b)!; return { r1: p.r, c1: p.c, r2: e.r, c2: e.c }; };

test("transposed formulas turn with their cells, the way Excel's Paste Special turns them", () => {
  assert.equal(transposeFormula("A1*2", { r: 0, c: 0 }, { r: 0, c: 4 }), "E1*2");
  assert.equal(transposeFormula("$A1+A$1+$A$1+B1", { r: 0, c: 0 }, { r: 0, c: 4 }), "E$1+$E1+$E$1+E2");
  assert.equal(transposeFormula("A3+1", { r: 2, c: 0 }, { r: 0, c: 6 }), "G1+1");
  let b = recalc(fromRows(newBook(["S"]), 0, [[1, { f: "A1*2" }, { f: "$A1+A$1+$A$1+B1" }]]));
  b = ops.format(b, 0, [q("A1", "C1")], { b: 1 });
  const clip = ops.copy(b, 0, q("A1", "C1"));
  const t = ops.pasteSpecial(b, 0, 0, 4, clip, "transpose");
  assert.deepEqual([at(t, "E1")?.v, at(t, "E2")?.f, at(t, "E2")?.v, at(t, "E3")?.f, at(t, "E3")?.v, t.styles.list[at(t, "E3")!.s!]?.b], [1, "E1*2", 2, "E$1+$E1+$E$1+E2", 5, 1]);
});

test("values, formulas and formats only, as Excel pastes them", () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[1, { f: "A1*2" }, { f: "$A1+A$1+$A$1+B1" }]]));
  b = ops.format(b, 0, [q("A1", "C1")], { b: 1 });
  b = ops.format(b, 0, [q("A12", "C12")], { i: 1 });
  const clip = ops.copy(b, 0, q("A1", "C1"));
  const v = ops.pasteSpecial(b, 0, 9, 0, clip, "values");
  assert.deepEqual([at(v, "A10")?.v, at(v, "B10")?.v, at(v, "B10")?.f, at(v, "C10")?.v, at(v, "C10")?.s], [1, 2, undefined, 5, undefined], "Excel: 1, 2, 5, and the place's own look");
  const f = ops.pasteSpecial(b, 0, 11, 0, clip, "formulas");
  assert.deepEqual([at(f, "B12")?.f, at(f, "C12")?.f, at(f, "C12")?.v, f.styles.list[at(f, "C12")!.s!]?.i, f.styles.list[at(f, "C12")!.s!]?.b], ["A12*2", "$A12+A$1+$A$1+B12", 5, 1, undefined], "Excel: =A12*2 and =$A12+A$1+$A$1+B12, keeping the italic there");
  const m = ops.pasteSpecial(ops.setInput(b, 0, 4, 0, "keep"), 0, 4, 0, clip, "formats");
  assert.deepEqual([at(m, "A5")?.v, m.styles.list[at(m, "A5")!.s!]?.b], ["keep", 1]);
});

test("AutoSum: a SUM of the numbers above (or to the left), and totals under a picked block", () => {
  const b = recalc(fromRows(newBook(["S"]), 0, [["Item", "Qty", "Price"], ["Bolts", 12, 2.5], ["Nuts", 30, 0.4], ["Tape", 5, 3], [null, null, null], ["Total"]]));
  assert.deepEqual(ops.autoRange(b.sheets[0], 4, 1), q("B2", "B4"), "the run of numbers straight above");
  assert.deepEqual(ops.autoRange(b.sheets[0], 5, 1), q("B2", "B4"), "a blank right above is stepped over");
  assert.deepEqual(ops.autoRange(b.sheets[0], 1, 3), q("B2", "C2"), "nothing above: the numbers to the left");
  assert.equal(ops.autoRange(b.sheets[0], 0, 0), null);
  const s = ops.autoSum(b, 0, q("B2", "C4"));
  assert.deepEqual([s.at, at(s.book, "B5")?.f, at(s.book, "B5")?.v, at(s.book, "C5")?.f], [q("B5", "C5"), "SUM(B2:B4)", 47, "SUM(C2:C4)"]);
  const avg = ops.autoSum(b, 0, q("B2", "B5"), "AVERAGE");
  assert.deepEqual([avg.at, at(avg.book, "B5")?.f, at(avg.book, "B5")?.v], [q("B5"), "AVERAGE(B2:B4)", 15.6666666666667], "an empty last row takes the totals");
});
