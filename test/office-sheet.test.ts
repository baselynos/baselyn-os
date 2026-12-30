// The spreadsheet editor's engine and file formats, in plain Node (no server, no DOM): formulas and their
// recalculation, the operations (fill, insert/delete, sort, filter, merge, paste, undo), number formats, and the two
// file formats: .xlsx through exceljs with the cached results Excel and Quick Look need, and our own CSV reader/writer.
import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { SHEET_MAX_CELLS } from "../src/lib/office.ts";
import { filterHidden, a1, bounds, countCells, fromRows, getCell, newBook, parseA1, styleId, styleOf, withSheet, editor, type Book, type Scalar } from "../src/office/sheet/model.ts";
import { evaluate, recalc } from "../src/office/sheet/engine.ts";
import { adjustFormula, formulaProblem, parse, shiftFormula, toExcel, fromExcel } from "../src/office/sheet/formula.ts";
import { changeDecimals, dateSerial, formatText, formatValue, parseInput } from "../src/office/sheet/format.ts";
import { functionNames } from "../src/office/sheet/functions.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { APP, checkSize, csvLoses, readCsv, readXlsx, writeCsv, writeXlsx } from "../src/office/sheet/io.ts";
import { cellRuns } from "../src/office/sheet/rich.ts";
import { blankXlsx } from "../src/office/sheet/blank.ts";
import { demoBook } from "../src/office/sheet/demo.ts";

type In = Scalar | { f: string } | undefined;
const make = (rows: In[][], more: Record<string, In[][]> = {}): Book => {
  let b = newBook(["Sheet1", ...Object.keys(more)]);
  b = fromRows(b, 0, rows);
  Object.values(more).forEach((r, i) => { b = fromRows(b, i + 1, r); });
  return recalc(b);
};
const at = (b: Book, ref: string, si = 0) => { const p = parseA1(ref)!; return getCell(b.sheets[si], p.r, p.c); };
const val = (b: Book, ref: string, si = 0) => at(b, ref, si)?.v ?? null;
/** A cell's look without the file format it was read as (that's for writing it back). */
const look = (b: Book, cell: ReturnType<typeof at>) => { const { xf: _xf, ...s } = styleOf(b, cell); return s; };
const col = (b: Book, c: number, from: number, to: number, si = 0) => Array.from({ length: to - from + 1 }, (_, i) => getCell(b.sheets[si], from + i, c)?.v ?? null);

// ── Formulas ─────────────────────────────────────────────
test("formulas: arithmetic, precedence, text, comparisons", () => {
  const b = make([[1, 2, 3], ["x", true, null]]);
  const ev = (f: string) => evaluate(b, 0, f);
  assert.equal(ev("1+2*3"), 7);
  assert.equal(ev("(1+2)*3"), 9);
  assert.equal(ev("-2^2"), 4, "unary minus binds tighter than ^, as in Excel");
  assert.equal(ev("2^3^2"), 64, "^ goes left to right, as in Excel");
  assert.equal(ev("50%*200"), 100);
  assert.equal(ev("0.1+0.2"), 0.3);
  assert.equal(ev('"a"&1&TRUE'), "a1TRUE");
  assert.equal(ev('"5"+1'), 6);
  assert.equal(ev("A1<B1"), true);
  assert.equal(ev('"apple"="APPLE"'), true);
  assert.equal(ev('1="1"'), false);
  assert.equal(ev("C2=0"), true, "an empty cell is 0");
  assert.equal(ev("A1+B1+C1"), 6);
  assert.equal(ev("SUM(A1:C1)/COUNT(A1:C2)"), 2);
  assert.equal(ev("SUM({1,2;3,4})"), 10);
});

test("functions: the common ones give Excel's answers", () => {
  const b = make([
    ["Item", "Qty", "Price", "Kind"],
    ["Bolt", 10, 0.5, "metal"],
    ["Nut", 25, 0.2, "metal"],
    ["Washer", 40, 0.1, "metal"],
    ["Glue", 3, 4.75, "other"],
    ["Tape", null, 2, "other"],
  ]);
  const ev = (f: string) => evaluate(b, 0, f);
  assert.equal(ev("SUM(B2:B6)"), 78);
  assert.equal(ev("AVERAGE(B2:B6)"), 19.5, "empty cells aren't counted");
  assert.deepEqual([ev("MIN(B2:B6)"), ev("MAX(B2:B6)"), ev("COUNT(B2:B6)"), ev("COUNTA(A2:B6)"), ev("MEDIAN(B2:B5)")], [3, 40, 4, 9, 17.5]);
  assert.equal(ev('IF(B2>5,"many","few")'), "many");
  assert.equal(ev('IFS(B5>5,"many",B5>1,"some",TRUE,"one")'), "some");
  assert.deepEqual([ev("AND(B2>1,B3>1)"), ev("OR(B2>100,B3>100)"), ev("NOT(B2>1)")], [true, false, false]);
  assert.equal(ev('IFERROR(1/0,"n/a")'), "n/a");
  assert.equal(ev('IFERROR(VLOOKUP("Nope",A2:C6,3,FALSE),0)'), 0);
  assert.deepEqual([ev("ROUND(2.345,2)"), ev("ROUNDUP(2.341,2)"), ev("ROUNDDOWN(2.349,2)"), ev("INT(-1.5)"), ev("MOD(7,3)"), ev("ABS(-3)")], [2.35, 2.35, 2.34, -2, 1, 3]);
  assert.equal(ev('VLOOKUP("Washer",A2:C6,3,FALSE)'), 0.1);
  assert.equal(ev('VLOOKUP("washer",A2:D6,4,FALSE)'), "metal");
  assert.equal(ev('HLOOKUP("Price",A1:D6,3,FALSE)'), 0.2);
  assert.equal(ev('XLOOKUP("Glue",A2:A6,C2:C6)'), 4.75);
  assert.equal(ev('XLOOKUP("Nope",A2:A6,C2:C6,"none")'), "none");
  assert.equal(ev('INDEX(C2:C6,MATCH("Nut",A2:A6,0))'), 0.2);
  assert.equal(ev("INDEX(A2:D6,4,3)"), 4.75);
  assert.deepEqual([ev('SUMIF(D2:D6,"metal",B2:B6)'), ev('SUMIF(B2:B6,">9")'), ev('COUNTIF(D2:D6,"METAL")'), ev('COUNTIF(A2:A6,"*t*")'), ev('AVERAGEIF(D2:D6,"other",C2:C6)')], [75, 75, 3, 3, 3.375]);
  assert.deepEqual([ev('SUMIFS(B2:B6,D2:D6,"metal",C2:C6,"<0.5")'), ev('COUNTIFS(D2:D6,"metal",B2:B6,">=25")')], [65, 2]);
  assert.equal(ev("SUMPRODUCT(B2:B5,C2:C5)"), 28.25);
  assert.equal(ev('SUMPRODUCT((D2:D6="metal")*B2:B6)'), 75, "operators work cell by cell over ranges");
  assert.deepEqual([ev('CONCAT(A2,"-",A3)'), ev('LEFT("hello",2)'), ev('RIGHT("hello",3)'), ev('MID("hello",2,3)'), ev('LEN("hello")'), ev('TRIM("  a  b ")'), ev('UPPER("a")'), ev('LOWER("A")')], ["Bolt-Nut", "he", "llo", "ell", 5, "a b", "A", "a"]);
  assert.deepEqual([ev('TEXT(1234.5,"$#,##0.00")'), ev('TEXT(0.256,"0.0%")'), ev('TEXT(DATE(2026,3,4),"yyyy-mm-dd")')], ["$1,234.50", "25.6%", "2026-03-04"]);
  assert.deepEqual([ev("DATE(2024,1,15)"), ev("YEAR(DATE(2024,1,15))"), ev("MONTH(45306)"), ev("DAY(45306)"), ev("EDATE(DATE(2024,1,31),1)"), ev("DATE(2024,3,1)-DATE(2024,2,1)")], [45306, 2024, 1, 15, dateSerial(2024, 2, 29), 29]);
  assert.equal(typeof ev("TODAY()"), "number");
  assert.ok((ev("NOW()") as number) >= (ev("TODAY()") as number));
  assert.equal(ev("ROUND(PMT(0.05/12,60,10000),2)"), -188.71);
  assert.equal(ev("ROUND(STDEV(B2:B5),4)"), 16.4621);
  assert.deepEqual([ev("ROW(B5)"), ev("COLUMN(C1)"), ev("ROWS(A1:B6)"), ev("SUM(OFFSET(B2,0,0,2,1))"), ev('SUM(INDIRECT("B2:B3"))')], [5, 3, 6, 35, 35]);
  assert.ok(functionNames().length > 400, `${functionNames().length} functions`);
  for (const gone of ["STDEVS", "TDIST.RT", "CEILINGMATH", "NETWORKDAYSINTL"]) assert.ok(!functionNames().includes(gone), `${gone} isn't a name Excel has`);
  for (const kept of ["STDEV.S", "STDEVP", "NORMDIST", "NORM.DIST", "CEILING.MATH", "T.DIST.RT"]) assert.ok(functionNames().includes(kept), kept);
  assert.equal(ev("STDEVS(B2:B5)"), "#NAME?");
  for (const name of ["SUM", "AVERAGE", "MIN", "MAX", "COUNT", "COUNTA", "IF", "IFS", "AND", "OR", "NOT", "IFERROR", "ROUND", "VLOOKUP", "HLOOKUP", "XLOOKUP", "INDEX", "MATCH", "SUMIF", "SUMIFS", "COUNTIF", "COUNTIFS", "AVERAGEIF", "SUMPRODUCT", "CONCAT", "LEFT", "RIGHT", "MID", "LEN", "TRIM", "UPPER", "LOWER", "TEXT", "TODAY", "NOW", "DATE", "YEAR", "MONTH", "DAY", "EDATE", "PMT", "MEDIAN", "STDEV"]) assert.ok(functionNames().includes(name), name);
});

test("references: $ absolutes, whole columns, other sheets (quoted names too)", () => {
  const b = make([[1, { f: "Data!A1+'My Sheet'!B2" }], [2, { f: "SUM(A:A)" }], [3, { f: "SUM($A$1:A3)" }], [null, { f: "SUM(Data!A1:A3)" }], [null, { f: "Missing!A1" }]], { Data: [[10], [20], [30]], "My Sheet": [[null, null], [null, 5]] });
  assert.deepEqual(col(b, 1, 0, 4), [15, 6, 6, 60, "#REF!"]);
  assert.equal(at(b, "B5")?.e, 1);
});

test("errors are values: #DIV/0!, #NAME?, #VALUE!, #N/A, #REF!, and they travel", () => {
  const b = make([[{ f: "1/0" }, { f: "NOPE(1)" }, { f: '"a"*2' }, { f: 'VLOOKUP("x",A5:B6,2,FALSE)' }, { f: "A1+1" }, { f: "SUM(A1:D1)" }, { f: "ISERROR(A1)" }, { f: "IFERROR(D1,7)" }, { f: "SUM(" }]]);
  assert.deepEqual(col(b, 0, 0, 0).concat(["B1", "C1", "D1", "E1", "F1", "G1", "H1"].map((r) => val(b, r))), ["#DIV/0!", "#NAME?", "#VALUE!", "#N/A", "#DIV/0!", "#DIV/0!", true, 7]);
  assert.equal(val(b, "I1"), "#NAME?", "a formula that can't be read");
  for (const r of ["A1", "B1", "C1", "D1", "E1", "F1"]) assert.equal(at(b, r)?.e, 1, r);
  assert.equal(at(b, "G1")?.e, undefined);
});

test("a circular reference is #CIRC!, never a hang, and clears when the loop is broken", () => {
  let b = make([[{ f: "B1+1" }, { f: "C1+1" }, { f: "A1+1" }, { f: "A1*2" }, 5, { f: "E1+1" }], [{ f: "A2" }]]);
  assert.deepEqual(["A1", "B1", "C1", "D1", "A2"].map((r) => val(b, r)), ["#CIRC!", "#CIRC!", "#CIRC!", "#CIRC!", "#CIRC!"]);
  assert.equal(val(b, "F1"), 6, "cells outside the loop still work");
  b = ops.setInput(b, 0, 0, 2, "10");
  assert.deepEqual(["A1", "B1", "C1", "D1"].map((r) => val(b, r)), [12, 11, 10, 24]);
  b = ops.setInput(b, 0, 0, 2, "=A1+1");
  assert.equal(val(b, "D1"), "#CIRC!");
});

test("recalculation: an edit reaches its dependents (and only them), across sheets, through ranges", () => {
  let b = make([[1, { f: "A1*2" }, { f: "B1+1" }], [2, { f: "SUM(A1:A2)" }, { f: "Other!A1" }], [100, 200, 300]], { Other: [[{ f: "Sheet1!B2*10" }]] });
  assert.deepEqual(["B1", "C1", "B2", "C2"].map((r) => val(b, r)), [2, 3, 3, 30]);
  const untouched = b.sheets[0].chunks;
  const before = at(b, "A3");
  b = ops.setInput(b, 0, 0, 0, "5");
  assert.deepEqual(["B1", "C1", "B2", "C2"].map((r) => val(b, r)), [10, 11, 7, 70]);
  assert.equal(val(b, "A1", 1), 70);
  assert.equal(at(b, "A3"), before, "a cell nothing changed for is the very same object");
  assert.notEqual(b.sheets[0].chunks, untouched);
  b = ops.setInput(b, 0, 0, 0, "=A2+1");
  assert.deepEqual(["A1", "B1", "B2"].map((r) => val(b, r)), [3, 6, 5]);
  b = ops.setInput(b, 0, 0, 1, "");
  assert.equal(val(b, "C1"), 1, "cleared formula: dependents see an empty cell");
});

test("a long chain of formulas recalculates in order without nesting", () => {
  const rows: In[][] = [[1]];
  for (let i = 1; i < 20_000; i++) rows.push([{ f: `A${i}+1` }]);
  let b = make(rows);
  assert.equal(val(b, "A20000"), 20_000);
  b = ops.setInput(b, 0, 0, 0, "11");
  assert.equal(val(b, "A20000"), 20_010);
});

test("typing: what becomes a number, a date, a percent, text, a formula", () => {
  let b = newBook();
  b = ops.setInputs(b, 0, [{ r: 0, c: 0, text: "12.5" }, { r: 1, c: 0, text: "$1,200.50" }, { r: 2, c: 0, text: "12%" }, { r: 3, c: 0, text: "3/4/2026" }, { r: 4, c: 0, text: "007" }, { r: 5, c: 0, text: "'123" },
    { r: 6, c: 0, text: "=SUM(A1:A2" }, { r: 7, c: 0, text: "true" }, { r: 8, c: 0, text: "hello" }, { r: 9, c: 0, text: "=TODAY()" }, { r: 10, c: 0, text: "9:30 AM" }]);
  assert.deepEqual(col(b, 0, 0, 8), [12.5, 1200.5, 0.12, dateSerial(2026, 3, 4), "007", "123", 1213, true, "hello"]);
  assert.deepEqual(["A2", "A3", "A4", "A10", "A11"].map((r) => styleOf(b, at(b, r)).nf), ["$#,##0.00", "0%", "m/d/yyyy", "m/d/yyyy", "h:mm AM/PM"]);
  assert.equal(at(b, "A7")?.f, "SUM(A1:A2)", "an open bracket is closed");
  assert.deepEqual(["A1", "A3", "A4", "A5", "A6", "A7"].map((r) => ops.inputText(b, at(b, r))), ["12.5", "12%", "3/4/2026", "007", "'123", "=SUM(A1:A2)"]);
  b = ops.setInput(b, 0, 2, 0, "40");
  assert.equal(val(b, "A3"), 0.4, "a plain number typed into a percent cell is a percent");
  b = ops.setInputs(b, 0, [{ r: 0, c: 2, text: "=SUM(A2:A2)" }, { r: 1, c: 2, text: "=A2*2" }, { r: 2, c: 2, text: "=A4-A4" }, { r: 3, c: 2, text: "=A4" }]);
  assert.deepEqual(["C1", "C2", "C3", "C4"].map((r) => styleOf(b, at(b, r)).nf), ["$#,##0.00", undefined, undefined, "m/d/yyyy"], "a total takes the format of what it totals");
  b = ops.format(b, 0, [{ r1: 0, c1: 4, r2: 1_048_575, c2: 4 }], { nf: "0.00", b: 1 });
  b = ops.setInput(b, 0, 900, 4, "3");
  assert.deepEqual([styleOf(b, at(b, "E901")), styleOf(b, at(b, "E1"))], [{ nf: "0.00", b: 1 }, { nf: "0.00", b: 1 }], "formatting a whole column reaches cells typed there later");
  b = ops.setInput(b, 0, 14, 0, "=1+");
  assert.deepEqual([val(b, "A15"), at(b, "A15")?.f], ["=1+", undefined], "what can't be read as a formula is kept as the text it is");
  assert.deepEqual([formulaProblem("IF(A1,1,2)"), formulaProblem("NOPE(1)+SUM(A1:A3)"), formulaProblem("IF(A1,,2)")], [null, null, null]);
  assert.match(formulaProblem("1+")!, /can't be read/);
  assert.match(formulaProblem("1+IF(A1)")!, /^IF takes 2 to 3 values between its brackets; this has 1\.$/);
  assert.match(formulaProblem("TODAY(1)")!, /^TODAY takes nothing/);
  assert.match(formulaProblem("SUM()")!, /^SUM takes 1 or more values/);
  b = ops.format(b, 0, [{ r1: 12, c1: 0, r2: 12, c2: 0 }], { nf: "@" });
  b = ops.setInput(b, 0, 12, 0, "0042");
  assert.equal(val(b, "A13"), "0042");
});

// ── Operations ───────────────────────────────────────────
test("fill: relative references shift, $ ones don't; two numbers set a step; ⌘D and ⌘R copy", () => {
  let b = make([[1, 10, { f: "A1*$B$1+A$1+$A1" }], [2, 20], [null, null], [null, null], [null, null]]);
  b = ops.fill(b, 0, { r1: 0, c1: 2, r2: 0, c2: 2 }, { r1: 0, c1: 2, r2: 2, c2: 2 });
  assert.deepEqual([at(b, "C2")?.f, at(b, "C3")?.f], ["A2*$B$1+A$1+$A2", "A3*$B$1+A$1+$A3"]);
  assert.equal(val(b, "C2"), 2 * 10 + 1 + 2);
  b = ops.fill(b, 0, { r1: 0, c1: 0, r2: 1, c2: 1 }, { r1: 0, c1: 0, r2: 4, c2: 1 });
  assert.deepEqual([col(b, 0, 0, 4), col(b, 1, 0, 4)], [[1, 2, 3, 4, 5], [10, 20, 30, 40, 50]]);
  b = ops.fill(b, 0, { r1: 0, c1: 2, r2: 0, c2: 2 }, { r1: 0, c1: 2, r2: 0, c2: 4 });
  assert.equal(at(b, "E1")?.f, "C1*$B$1+C$1+$A1");
  assert.equal(shiftFormula("SUM(A1:B2)+Data!C3+'My Sheet'!$D$4+A:A", 2, 1), "SUM(B3:C4)+Data!D5+'My Sheet'!$D$4+B:B");
  assert.equal(shiftFormula("A1+B2", -1, 0), "#REF!+B1", "off the top of the sheet");

  let c = make([["Week 1", dateSerial(2026, 1, 5), 7, { f: "C1*2" }]]);
  c = ops.format(c, 0, [{ r1: 0, c1: 1, r2: 0, c2: 1 }], { nf: "m/d/yyyy" });
  c = ops.fill(c, 0, { r1: 0, c1: 0, r2: 0, c2: 3 }, { r1: 0, c1: 0, r2: 2, c2: 3 });
  assert.deepEqual([col(c, 0, 0, 2), col(c, 1, 0, 2), col(c, 2, 0, 2), col(c, 3, 0, 2)], [["Week 1", "Week 2", "Week 3"], [46027, 46028, 46029], [7, 7, 7], [14, 14, 14]]);
  assert.equal(styleOf(c, at(c, "B3")).nf, "m/d/yyyy", "the format fills too");

  let d = make([[5, 1], [null, null], [null, null]]);
  d = ops.fillDown(d, 0, { r1: 0, c1: 0, r2: 2, c2: 0 });
  assert.deepEqual(col(d, 0, 0, 2), [5, 5, 5]);
  d = ops.fillRight(d, 0, { r1: 1, c1: 0, r2: 1, c2: 2 });
  assert.deepEqual([val(d, "B2"), val(d, "C2")], [5, 5]);
});

test("insert and delete rows and columns: formulas follow, a deleted cell becomes #REF!", () => {
  let b = make([[1, { f: "A1+A3" }], [2, { f: "SUM(A1:A4)" }], [3, { f: "$A$4" }], [4, { f: "Other!A1" }]], { Other: [[{ f: "Sheet1!A3*2" }, { f: "SUM(Sheet1!A:A)" }]] });
  b = ops.insertRows(b, 0, 1, 2);
  assert.deepEqual(["B1", "B4", "B5", "B6"].map((r) => at(b, r)?.f), ["A1+A5", "SUM(A1:A6)", "$A$6", "Other!A1"]);
  assert.equal(at(b, "A1", 1)?.f, "Sheet1!A5*2", "a formula on another sheet follows too");
  assert.deepEqual(["B1", "B4", "B5"].map((r) => val(b, r)), [4, 10, 4]);
  assert.equal(val(b, "B1", 1), 10);
  b = ops.deleteRows(b, 0, 1, 2);
  assert.deepEqual(["B1", "B2", "B3"].map((r) => at(b, r)?.f), ["A1+A3", "SUM(A1:A4)", "$A$4"]);
  b = ops.deleteRows(b, 0, 2, 1);
  assert.deepEqual([at(b, "B1")?.f, val(b, "B1"), at(b, "B2")?.f, val(b, "B2")], ["A1+#REF!", "#REF!", "SUM(A1:A3)", 7]);
  assert.equal(val(b, "A1", 1), "#REF!");
  b = withSheet(b, 0, { ...b.sheets[0], dw: 64, dh: 20, colW: new Map([[1, 150]]), freeze: { rows: 1, cols: 0 } });
  b = ops.insertCols(b, 0, 0, 1);
  assert.deepEqual([at(b, "C2")?.f, val(b, "C2"), val(b, "B1")], ["SUM(B1:B3)", 7, 1]);
  assert.deepEqual([b.sheets[0].dw, b.sheets[0].dh, [...b.sheets[0].colW], b.sheets[0].freeze], [64, 20, [[2, 150]], { rows: 1, cols: 0 }], "the sheet's own sizes and panes come along");
  b = ops.deleteCols(b, 0, 0, 1);
  assert.equal(at(b, "B2")?.f, "SUM(A1:A3)");
  assert.equal(adjustFormula("SUM(A2:A9)+B5", "S", { sheet: "s", axis: "row", at: 0, n: -3 }), "SUM(A1:A6)+B2");
  assert.equal(adjustFormula("SUM(A2:A3)", "S", { sheet: "S", axis: "row", at: 1, n: -2 }), "SUM(#REF!)");
  assert.equal(adjustFormula("X!A5+A5", "S", { sheet: "X", axis: "row", at: 0, n: 1 }), "X!A6+A5", "only references to the changed sheet move");
});

test("sort: by a column, ascending and descending, header kept, empties last, formulas move with their row", () => {
  let b = make([["Name", "Qty", "Double"], ["pear", 3, { f: "B2*2" }], ["Apple", 10, { f: "B3*2" }], ["fig", null, { f: "B4*2" }], ["banana", 1, { f: "B5*2" }]]);
  const range = { r1: 0, c1: 0, r2: 4, c2: 2 };
  assert.equal(ops.hasHeader(b, b.sheets[0], range), true);
  assert.deepEqual(ops.region(b.sheets[0], 2, 1), range);
  b = ops.sortRange(b, 0, range, 1, false, true);
  assert.deepEqual([col(b, 0, 0, 4), col(b, 1, 0, 4), col(b, 2, 0, 4)], [["Name", "banana", "pear", "Apple", "fig"], ["Qty", 1, 3, 10, null], ["Double", 2, 6, 20, 0]]);
  assert.equal(at(b, "C2")?.f, "B2*2");
  b = ops.sortRange(b, 0, range, 1, true, true);
  assert.deepEqual(col(b, 1, 0, 4), ["Qty", 10, 3, 1, null]);
  b = ops.sortRange(b, 0, range, 0, false, true);
  assert.deepEqual(col(b, 0, 0, 4), ["Name", "Apple", "banana", "fig", "pear"], "text sorts without caring about case");
});

test("filter: by ticked values and by “contains”; merge and unmerge", () => {
  let b = make([["Kind", "Item"], ["metal", "Bolt"], ["other", "Glue"], ["metal", "Nut"], ["other", "Tape"]]);
  b = ops.setFilter(b, 0, { r1: 0, c1: 0, r2: 4, c2: 1 });
  assert.deepEqual(ops.filterChoices(b, 0, 0), [{ text: "metal", count: 2 }, { text: "other", count: 2 }]);
  b = ops.setFilterRule(b, 0, 0, { only: ["metal"] });
  assert.deepEqual([...filterHidden(b.sheets[0])].sort(), [2, 4]);
  b = ops.setFilterRule(b, 0, 1, ops.containsRule("NU"));
  assert.deepEqual([...filterHidden(b.sheets[0])].sort(), [1, 2, 4]);
  b = ops.setFilterRule(b, 0, 0, null);
  assert.deepEqual([...filterHidden(b.sheets[0])].sort(), [1, 2, 4]);
  b = ops.setFilter(b, 0, null);
  assert.equal(filterHidden(b.sheets[0]).size, 0);

  b = ops.merge(b, 0, { r1: 0, c1: 0, r2: 1, c2: 1 });
  assert.deepEqual(b.sheets[0].merges, [{ r1: 0, c1: 0, r2: 1, c2: 1 }]);
  assert.deepEqual([val(b, "A1"), val(b, "B1"), val(b, "A2"), val(b, "B2")], ["Kind", null, null, null], "only the top-left value is kept");
  assert.throws(() => ops.sortRange(b, 0, { r1: 0, c1: 0, r2: 4, c2: 1 }, 0), /Unmerge/);
  b = ops.unmerge(b, 0, { r1: 0, c1: 0, r2: 0, c2: 0 });
  assert.deepEqual(b.sheets[0].merges, []);
});

test("copy and paste: formulas shift inside the editor, text from outside is read like typing; undo and redo", () => {
  let b = make([[1, 2, { f: "A1+B1" }], [3, 4, null]]);
  const clip = ops.copy(b, 0, { r1: 0, c1: 2, r2: 0, c2: 2 });
  assert.equal(clip.text, "3");
  let h = ops.newHistory();
  const first = b;
  b = ops.paste(b, 0, 1, 2, clip);
  h = ops.remember(h, first, b);
  assert.deepEqual([at(b, "C2")?.f, val(b, "C2")], ["A2+B2", 7]);
  const second = b;
  b = ops.pasteText(b, 0, 3, 0, 'a\t"x\ty"\t$5.50\n007\t=SUM(A1)\t12%\n');
  h = ops.remember(h, second, b);
  assert.deepEqual([col(b, 0, 3, 4), col(b, 1, 3, 4), col(b, 2, 3, 4)], [["a", "007"], ["x\ty", 1], [5.5, 0.12]], "a pasted =… is a formula, the way Excel reads it");
  assert.equal(at(b, "B5")?.f, "SUM(A1)");
  assert.equal(ops.toTsv(b, 0, { r1: 3, c1: 0, r2: 4, c2: 2 }), 'a\t"x\ty"\t$5.50\n007\t1\t12%');
  assert.equal(val(ops.pasteText(b, 0, 6, 0, "=== not a formula"), "A7"), "=== not a formula", "what doesn't parse stays the text it is");
  let u = ops.undo(h, b)!;
  assert.equal(val(u.book, "A4"), null);
  assert.equal(val(u.book, "C2"), 7);
  u = ops.undo(u.h, u.book)!;
  assert.equal(val(u.book, "C2"), null);
  assert.equal(ops.undo(u.h, u.book), null);
  const r = ops.redo(u.h, u.book)!;
  assert.equal(val(r.book, "C2"), 7);
  const edited = ops.setInput(r.book, 0, 0, 0, "100");
  assert.equal(val(edited, "C2"), 7);
  assert.equal(val(edited, "C1"), 102, "recalculation still works after undo and redo");
  let many = ops.newHistory(), cur = first;
  for (let i = 0; i < ops.HISTORY_MAX + 20; i++) { const next = ops.setInput(cur, 0, 5, 5, String(i)); many = ops.remember(many, cur, next); cur = next; }
  assert.equal(many.past.length, ops.HISTORY_MAX, "undo is capped");

  let cut = make([[1, { f: "A1*2" }]]);
  cut = ops.paste(cut, 0, 2, 0, ops.copy(cut, 0, { r1: 0, c1: 0, r2: 0, c2: 1 }, true));
  // the formula reads the cell that moved with it, as Excel's cut does (test/office-sheet-cut.test.ts has the rest)
  assert.deepEqual([val(cut, "A1"), val(cut, "A3"), at(cut, "B3")?.f], [null, 1, "A3*2"]);
});

test("sheets: add, rename (formulas follow), move, delete (formulas become #REF!)", () => {
  let b = make([[{ f: "Data!A1+1" }]], { Data: [[41]] });
  b = ops.renameSheet(b, 1, "My Data");
  assert.deepEqual([at(b, "A1")?.f, val(b, "A1")], ["'My Data'!A1+1", 42]);
  assert.throws(() => ops.renameSheet(b, 1, "sheet1"), /already/);
  assert.throws(() => ops.renameSheet(b, 1, "a/b"), /can't have/);
  b = ops.addSheet(b);
  assert.deepEqual(b.sheets.map((s) => s.name), ["Sheet1", "My Data", "Sheet3"]);
  b = ops.moveSheet(b, 2, 0);
  assert.deepEqual(b.sheets.map((s) => s.name), ["Sheet3", "Sheet1", "My Data"]);
  b = ops.deleteSheet(b, 2);
  assert.deepEqual([at(b, "A1", 1)?.f, val(b, "A1", 1)], ["#REF!+1", "#REF!"]);
  assert.throws(() => ops.deleteSheet(ops.deleteSheet(b, 0), 0), /at least one/);
});

// ── Number formats ───────────────────────────────────────
test("number formats: currency, thousands, percent, negatives, dates and times, text, and nonsense", () => {
  assert.equal(formatText(1234.5, "$#,##0.00"), "$1,234.50");
  assert.equal(formatText(-1234.5, "$#,##0.00"), "-$1,234.50");
  assert.deepEqual(formatValue(-1234.5, "$#,##0.00;[Red]($#,##0.00)"), { text: "($1,234.50)", color: "#d93025" });
  assert.equal(formatText(1234567.891, "#,##0"), "1,234,568");
  assert.equal(formatText(1234567.891, "#,##0.00"), "1,234,567.89");
  assert.equal(formatText(0.5, "0.00"), "0.50");
  assert.equal(formatText(1.005, "0.00"), "1.01", "rounds the way people do, not the way binary does");
  assert.equal(formatText(0.256, "0%"), "26%");
  assert.equal(formatText(0.256, "0.0%"), "25.6%");
  assert.equal(formatText(5, "00000"), "00005");
  assert.equal(formatText(1234567, "#,##0,\"K\""), "1,235K");
  assert.equal(formatText(12345.678, "0.00E+00"), "1.23E+04");
  assert.equal(formatText(1500000, '0.0,,"M"'), "1.5M");
  assert.equal(formatText(5551234567, "(000) 000-0000"), "(555) 123-4567");
  assert.equal(formatText(2.25, "# ??/??"), "2  1/4 ", "lined up with spaces, as Excel shows it");
  assert.deepEqual([1234.5, -1234.5, 0].map((v) => formatText(v, '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)').trim()), ["$1,234.50", "$(1,234.50)", "$-"], "Excel's accounting format");
  assert.deepEqual([formatText(46027, "mm-dd-yy"), formatText(46027, "[$-409]mmmm d, yyyy;@"), formatText(46027, "d-mmm-yy")], ["1/5/2026", "January 5, 2026", "5-Jan-26"], "Excel's built-in short date shows the US way");
  assert.equal(formatText(0, "#,##0;-#,##0;\"-\""), "-");
  const d = dateSerial(2026, 3, 4);
  assert.equal(d, 46085);
  assert.equal(formatText(d, "m/d/yyyy"), "3/4/2026");
  assert.equal(formatText(d, "yyyy-mm-dd"), "2026-03-04");
  assert.equal(formatText(d, "dddd, mmmm d, yyyy"), "Wednesday, March 4, 2026");
  assert.equal(formatText(d + 0.75, "m/d/yy h:mm AM/PM"), "3/4/26 6:00 PM");
  assert.equal(formatText(0.5, "h:mm AM/PM"), "12:00 PM");
  assert.equal(formatText(1.5, "[h]:mm:ss"), "36:00:00");
  assert.equal(formatText(1, "m/d/yyyy"), "1/1/1900");
  assert.equal(formatText("hi", "@"), "hi");
  assert.equal(formatText(12, "@"), "12");
  assert.equal(formatText(0.1 + 0.2), "0.3");
  assert.equal(formatText(1e15), "1E+15");
  assert.equal(formatText(true), "TRUE");
  for (const junk of ["[[[", "\"unterminated", "0.0.0.0", ";;;;;;", "[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy", "\\", "_", "*"]) assert.equal(typeof formatText(1234.5, junk), "string", junk);
  assert.equal(changeDecimals("$#,##0.00", 1), "$#,##0.000");
  assert.equal(changeDecimals("$#,##0.00", -2), "$#,##0");
  assert.equal(changeDecimals("0%", 1), "0.0%");
  assert.equal(changeDecimals(undefined, 1, 2.5), "0.00");
  assert.deepEqual(parseInput("12345678901234567890"), { v: "12345678901234567890" }, "a long digit string stays text");
  assert.deepEqual(parseInput("1,234.5"), { v: 1234.5, nf: "#,##0.0" });
  assert.deepEqual(parseInput("2026-03-04"), { v: 46085, nf: "yyyy-mm-dd" });
  assert.deepEqual(parseInput("13/45/2026"), { v: "13/45/2026" });
});

// ── .xlsx ────────────────────────────────────────────────
test("xlsx round trip: values, formulas with cached results, formats, look, merges, panes, widths", async () => {
  let b = make([["Item", "Cost", "Share"], ["Rent", 1200.5, { f: "B2/B4" }], ["Stock", 799.5, { f: "B3/B4" }], ["Total", { f: "SUM(B2:B3)" }, { f: 'IFS(B4>1000,"big",TRUE,"small")' }], [dateSerial(2026, 3, 4), true, { f: "1/0" }]], { "Second sheet": [[{ f: "Sheet1!B4*2" }]] });
  b = ops.format(b, 0, [{ r1: 0, c1: 0, r2: 0, c2: 2 }], { b: 1, fill: "#FFE699", color: "#1F4E79", ah: "center" });
  b = ops.format(b, 0, [{ r1: 1, c1: 1, r2: 3, c2: 1 }], { nf: "$#,##0.00" });
  b = ops.format(b, 0, [{ r1: 1, c1: 2, r2: 2, c2: 2 }], { nf: "0.0%", i: 1, u: 1, x: 1, size: 14, wrap: 1, av: "top" });
  b = ops.format(b, 0, [{ r1: 4, c1: 0, r2: 4, c2: 0 }], { nf: "m/d/yyyy" });
  b = ops.borders(b, 0, [{ r1: 3, c1: 0, r2: 3, c2: 2 }], "top", { s: "medium", c: "#FF0000" });
  b = ops.merge(b, 0, { r1: 6, c1: 0, r2: 7, c2: 2 });
  b = ops.setFreeze(b, 0, 1, 1);
  b = ops.setColWidth(b, 0, [0], 180);
  b = ops.setRowHeight(b, 0, [0], 40);
  b = ops.setFilter(b, 0, { r1: 0, c1: 0, r2: 3, c2: 2 });
  const bytes = await writeXlsx(b);

  const zip = unzipSync(bytes), xml = strFromU8(zip["xl/worksheets/sheet1.xml"]);
  assert.match(xml, /<c r="B4"[^>]*><f>SUM\(B2:B3\)<\/f><v>2000<\/v><\/c>/, "the formula and its cached result are both in the file");
  assert.match(xml, /<c r="C4"[^>]*t="str"[^>]*><f>_xlfn\.IFS\(B4&gt;1000,&quot;big&quot;,TRUE,&quot;small&quot;\)<\/f><v>big<\/v><\/c>/, "newer functions get the prefix Excel wants");
  assert.match(xml, /<c r="C5"[^>]*t="e"[^>]*><f>1\/0<\/f><v>#DIV\/0!<\/v><\/c>/);
  assert.match(xml, /<pane xSplit="1" ySplit="1"[^>]*state="frozen"/);
  assert.match(xml, /<mergeCell ref="A7:C8"\/>/);
  assert.match(xml, /<autoFilter ref="A1:C4"\/>/);
  assert.match(strFromU8(zip["docProps/core.xml"]), new RegExp(`<cp:lastModifiedBy>${APP}</cp:lastModifiedBy>`));

  const { book: back, warnings, ours } = await readXlsx(bytes);
  assert.equal(ours, true);
  assert.deepEqual(warnings, []);
  assert.deepEqual(back.sheets.map((s) => s.name), ["Sheet1", "Second sheet"]);
  const a = b.sheets[0], z = back.sheets[0];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 3; c++) {
    const x = getCell(a, r, c), y = getCell(z, r, c), where = a1(r, c);
    assert.equal(y?.v ?? null, x?.v ?? null, `${where} value`);
    assert.equal(y?.f, x?.f, `${where} formula`);
    assert.equal(y?.e, x?.e, `${where} error flag`);
    assert.deepEqual(look(back, y), look(b, x), `${where} style`);
  }
  assert.deepEqual(look(back, at(back, "A1")), { b: 1, fill: "#FFE699", color: "#1F4E79", ah: "center" });
  assert.deepEqual(look(back, at(back, "C2")), { nf: "0.0%", i: 1, u: 1, x: 1, size: 14, wrap: 1, av: "top" });
  assert.deepEqual(look(back, at(back, "A4")), { bt: { s: "medium", c: "#FF0000" } });
  assert.deepEqual([z.merges, z.freeze, [...z.colW], [...z.rowH], z.filter?.range], [[{ r1: 6, c1: 0, r2: 7, c2: 2 }], { rows: 1, cols: 1 }, [[0, 180]], [[0, 40]], { r1: 0, c1: 0, r2: 3, c2: 2 }]);
  assert.equal(val(back, "A1", 1), 4000);
  assert.equal(at(back, "A1", 1)?.f, "Sheet1!B4*2");
  const edited = ops.setInput(back, 0, 1, 1, "2200.5");
  assert.deepEqual([val(edited, "B4"), val(edited, "A1", 1)], [3000, 6000], "the workbook read back still recalculates");
  // a loop is #CIRC! here, which Excel doesn't have: it goes out as the formula alone and comes back as #CIRC!
  const loop = make([[{ f: "B1" }, { f: "A1" }, 5]]), loopBytes = await writeXlsx(loop);
  assert.match(strFromU8(unzipSync(loopBytes)["xl/worksheets/sheet1.xml"]), /<c r="A1"><f>B1<\/f><\/c><c r="B1"><f>A1<\/f><\/c>/);
  assert.deepEqual(["A1", "B1", "C1"].map((r) => val(loop, r)), ["#CIRC!", "#CIRC!", 5]);
  const loopBack = (await readXlsx(loopBytes)).book;
  assert.deepEqual(["A1", "B1", "C1"].map((r) => val(loopBack, r)), ["#CIRC!", "#CIRC!", 5]);
  assert.deepEqual([toExcel('XLOOKUP(1,A:A,B:B)+SUM(A1)'), fromExcel("_xlfn.XLOOKUP(1,A:A,B:B)+_xlfn._xlws.SORT(A1:A3)")], ["_xlfn.XLOOKUP(1,A:A,B:B)+SUM(A1)", "XLOOKUP(1,A:A,B:B)+SORT(A1:A3)"]);
});

test("a blank workbook and the demo one open as written", async () => {
  const blank = await readXlsx(await blankXlsx());
  assert.deepEqual([blank.book.sheets.map((s) => s.name), countCells(blank.book), blank.ours], [["Sheet1"], 0, true]);
  const demo = demoBook(), { book, warnings } = await readXlsx(await writeXlsx(demo));
  assert.deepEqual(warnings, []);
  assert.deepEqual(book.sheets.map((s) => s.name), ["Budget", "Notes"]);
  assert.deepEqual([val(book, "E7"), val(book, "E16"), val(book, "B18"), val(book, "B6", 1)], [85325, 20490, "Yes", 20490]);
  assert.deepEqual([book.sheets[0].freeze, formatText(val(book, "B4"), styleOf(book, at(book, "B4")).nf), formatText(val(book, "F4"), styleOf(book, at(book, "F4")).nf), styleOf(book, at(book, "A2")).b], [{ rows: 2, cols: 0 }, "$18,400.00", "69.0%", 1]);
});

test("a workbook made elsewhere: read with its results, not ours, and what can't be kept is said", async () => {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Someone"; wb.lastModifiedBy = "Someone";
  const ws = wb.addWorksheet("Budget", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = [{ header: "Item", key: "item", width: 20 }, { header: "Cost", key: "cost", width: 12 }];
  ws.addRow({ item: "Rent", cost: 1200 });
  ws.addRow({ item: "Stock", cost: 800 });
  ws.getCell("B4").value = { formula: "SUM(B2:B3)", result: 2000 };
  ws.getCell("B5").value = { formula: "_xlfn.WEBSERVICE(B4)", result: 4000 };
  ws.getCell("B6").value = { formula: "B4*Rate", result: 200 };
  ws.getCell("A7").value = { richText: [{ text: "bold", font: { bold: true } }, { text: " and plain" }] };
  ws.getCell("A8").value = { text: "the site", hyperlink: "https://example.com" };
  ws.getCell("A9").value = new Date(Date.UTC(2026, 2, 4));
  ws.getCell("A9").numFmt = "yyyy-mm-dd";
  ws.getCell("B2").numFmt = '"$"#,##0.00';
  ws.getCell("B2").font = { bold: true, color: { theme: 4 } };
  ws.getCell("B3").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } };
  ws.getCell("A2").note = "check this";
  ws.getCell("C12").border = { bottom: { style: "thin" } };
  ws.addConditionalFormatting({ ref: "B2:B3", rules: [{ type: "cellIs", operator: "greaterThan", formulae: [1000], priority: 1, style: { font: { color: { argb: "FFFF0000" } } } }] });
  ws.getCell("A2").dataValidation = { type: "list", allowBlank: true, formulae: ['"Rent,Stock"'] };
  ws.getRow(3).hidden = true;
  await ws.protect("pw", {});
  wb.definedNames.add("Budget!$D$1", "Rate");
  const hiddenSheet = wb.addWorksheet("Lookup");
  hiddenSheet.state = "hidden";
  hiddenSheet.getCell("A1").value = 1;
  const plain = new Uint8Array(await wb.xlsx.writeBuffer() as ArrayBuffer);
  // the parts exceljs can't make: two charts, a pivot table, macros
  const zip = unzipSync(plain);
  for (const part of ["xl/charts/chart1.xml", "xl/charts/chart2.xml", "xl/pivotTables/pivotTable1.xml"]) zip[part] = strToU8("<x/>");
  zip["xl/vbaProject.bin"] = new Uint8Array([1, 2, 3]);
  const { book, warnings, ours } = await readXlsx(zipSync(zip));

  assert.equal(ours, false);
  assert.deepEqual(book.sheets.map((s) => s.name), ["Budget", "Lookup"]);
  assert.deepEqual([val(book, "A1"), val(book, "B2"), val(book, "B4"), at(book, "B4")?.f], ["Item", 1200, 2000, "SUM(B2:B3)"]);
  assert.deepEqual([val(book, "B5"), at(book, "B5")?.f], [4000, "_xlfn.WEBSERVICE(B4)"], "a formula this editor can't work out keeps Excel's result, and its prefix");
  assert.match(strFromU8(unzipSync(await writeXlsx(ops.setInput(book, 0, 0, 3, "x")))["xl/worksheets/sheet1.xml"]), /<f>_xlfn\.WEBSERVICE\(B4\)<\/f><v>4000<\/v>/, "and goes back with it, not as a bare WEBSERVICE Excel would call #NAME?");
  assert.deepEqual([val(book, "A7"), val(book, "A8"), val(book, "A9"), styleOf(book, at(book, "A9")).nf], ["bold and plain", "the site", 46085, "yyyy-mm-dd"]);
  assert.deepEqual([look(book, at(book, "B2")), styleOf(book, at(book, "B3")).fill], [{ nf: '"$"#,##0.00', b: 1, color: "#4F81BD" }, "#FFFF00"], "a theme colour is read from the file's own theme");
  assert.deepEqual(look(book, at(book, "C12")), { bb: { s: "thin" } }, "a cell with only a border is kept");
  assert.deepEqual([book.sheets[0].freeze, book.sheets[0].colW.get(0), book.sheets[0].dw], [{ rows: 1, cols: 0 }, 145, 64]);
  const all = warnings.join("\n");
  assert.ok(warnings.includes("2 other charts aren't shown here yet. Saving keeps them as they are."), all);
  assert.match(all, /A pivot table shows the results Excel last worked out/);
  assert.doesNotMatch(all, /Conditional formatting/, "colour rules are drawn here, so they aren't a notice");
  assert.deepEqual(book.sheets[0].cf?.[0].rules.map((r) => [r.type, r.op, r.f, r.look]), [["cellIs", "greaterThan", ["1000"], { color: "#FF0000" }]]);
  assert.deepEqual(book.sheets[0].dv?.map((d) => [d.type, d.f1]), [["list", '"Rent,Stock"']], "drop-down lists are read (and checked), so they aren't a notice either");
  for (const re of [/macros/, /Budget is protected/, /A hidden sheet \(Lookup\)/, /A function isn't known here \(WEBSERVICE\)/]) assert.match(all, re);
  assert.deepEqual(book.sheets[0].links?.map((l) => [l.at.r1, l.at.c1, l.url]), [[7, 0, "https://example.com"]], "links are read (and can be followed), so they aren't a notice");
  assert.ok(book.sheets[0].hideR?.has(2), "a row hidden in Excel stays hidden");
  assert.deepEqual(book.sheets[0].notes?.map((n) => [n.r, n.c, n.text]), [[1, 0, "check this"]], "notes are read (and shown), so they aren't a notice");
  assert.deepEqual(cellRuns(book.pkg, at(book, "A7")), [{ t: "bold", look: { b: 1 } }, { t: " and plain" }], "rich text is shown run by run, so it isn't a notice");
  assert.doesNotMatch(all, /mixed formatting/);
  for (const s of warnings) assert.match(s, /^[A-Z0-9].*\.$/, `a plain sentence: ${s}`);
  // and editing upstream of the unknown function turns it into #NAME?, as the warning says
  assert.equal(val(ops.setInput(book, 0, 1, 1, "1500"), "B5"), "#NAME?");
  await assert.rejects(readXlsx(strToU8("not a workbook")), /couldn't be read as an Excel workbook/);
});

test("the way Excel itself writes cells: shared formulas, its built-in date format, inline strings", async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("S");
  ws.addRow(["a", 2, 3, 0]); ws.addRow(["b", 4, 3, 0]); ws.addRow(["c", 6, 3, 0]);
  const zip = unzipSync(new Uint8Array(await wb.xlsx.writeBuffer() as ArrayBuffer));
  const xml = strFromU8(zip["xl/worksheets/sheet1.xml"])
    .replace(/<c r="D1"[^>]*>.*?<\/c>/, '<c r="D1"><f t="shared" ref="D1:D3" si="0">B1*$C$1+SUM(B$1:B1)</f><v>8</v></c><c r="E1" s="1"><v>46027</v></c><c r="F1" t="inlineStr"><is><t>inline</t></is></c>')
    .replace(/<c r="D2"[^>]*>.*?<\/c>/, '<c r="D2"><f t="shared" si="0"/><v>18</v></c>').replace(/<c r="D3"[^>]*>.*?<\/c>/, '<c r="D3"><f t="shared" si="0"/><v>30</v></c>');
  zip["xl/worksheets/sheet1.xml"] = strToU8(xml);
  zip["xl/styles.xml"] = strToU8(strFromU8(zip["xl/styles.xml"]).replace(/<cellXfs count="1">(.*?)<\/cellXfs>/, '<cellXfs count="2">$1<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>'));
  zip["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(zip["xl/worksheets/sheet1.xml"]).replace("<sheetData>", '<cols><col min="2" max="2" width="12" style="1" customWidth="1"/></cols><sheetData>'));
  const { book } = await readXlsx(zipSync(zip));
  const typed = ops.setInput(book, 0, 8, 1, "46027");
  assert.deepEqual([styleOf(typed, at(typed, "B9")).nf, [...(await readXlsx(await writeXlsx(typed))).book.sheets[0].colS ?? []].length], ["mm-dd-yy", 1], "a format set on a whole column is what a new cell there takes, and it's kept");
  assert.deepEqual(["D1", "D2", "D3"].map((r) => [at(book, r)?.f, val(book, r)]), [["B1*$C$1+SUM(B$1:B1)", 8], ["B2*$C$1+SUM(B$1:B2)", 18], ["B3*$C$1+SUM(B$1:B3)", 30]], "a filled-down formula comes out as one formula per cell");
  assert.deepEqual([val(book, "E1"), styleOf(book, at(book, "E1")).nf, formatText(val(book, "E1"), styleOf(book, at(book, "E1")).nf), val(book, "F1")], [46027, "mm-dd-yy", "1/5/2026", "inline"]);
  assert.equal(val(ops.setInput(book, 0, 0, 2, "10"), "D3"), 72, "and they recalculate");
});

// ── CSV ──────────────────────────────────────────────────
test("csv: quotes, line breaks, leading zeros, delimiters, a BOM; and the round trip", () => {
  const text = 'name,zip,amount,when,note\r\n"Smith, J",02134,"1,234.50",2026-03-04,"said ""hi"""\r\n"two\nlines",007,12%,3/4/2026,=SUM(A1)\r\n,,$4.50,,12345678901234567890\r\n';
  const b = readCsv(text);
  const rows = [0, 1, 2, 3].map((r) => [0, 1, 2, 3, 4].map((c) => getCell(b.sheets[0], r, c)?.v ?? null));
  assert.deepEqual(rows, [["name", "zip", "amount", "when", "note"], ["Smith, J", "02134", 1234.5, 46085, 'said "hi"'], ["two\nlines", "007", 0.12, 46085, "=SUM(A1)"], [null, null, 4.5, null, "12345678901234567890"]]);
  assert.equal(at(b, "E3")?.f, undefined, "nothing in a CSV becomes a formula");
  assert.deepEqual(b.csv, { delimiter: ",", bom: false, crlf: true });
  assert.equal(writeCsv(b), text, "written back byte for byte");
  assert.deepEqual(csvLoses(b), []);

  const semi = readCsv("﻿a;b\n1,5;x\n\"p;q\";2\n");
  assert.deepEqual([semi.csv, val(semi, "A2"), val(semi, "A3"), val(semi, "B3")], [{ delimiter: ";", bom: true, crlf: false }, "1,5", "p;q", 2]);
  assert.equal(writeCsv(semi), "﻿a;b\n1,5;x\n\"p;q\";2\n");
  const tabs = readCsv("a\tb\tc\n1\t2\t3\n");
  assert.deepEqual([tabs.csv?.delimiter, val(tabs, "C2")], ["\t", 3]);
  assert.deepEqual([val(readCsv("only one line, no newline"), "B1"), bounds(readCsv("").sheets[0]).count, writeCsv(readCsv(""))], [" no newline", 0, ""]);

  let edited = ops.setInput(b, 0, 4, 2, "=SUM(C2:C4)");
  assert.equal(val(edited, "C5"), 1239.12);
  assert.deepEqual(csvLoses(edited), ["formulas"]);
  assert.match(writeCsv(edited), /\r\n,,"1,239\.12",,\r\n$/, "a CSV gets the value (written like the numbers above it), not the formula");
  edited = ops.addSheet(ops.format(edited, 0, [{ r1: 0, c1: 0, r2: 0, c2: 4 }], { b: 1 }));
  assert.deepEqual(csvLoses(edited), ["formulas", "formatting", "other sheets"]);
  const demo = demoBook();
  assert.match(writeCsv(demo, 1), /^Date,Note,Owner\r\n1\/12\/2026,Workshop prices go up in March,Ada\r\n/);
});

// ── Caps ─────────────────────────────────────────────────
test("too many cells is refused with the numbers", async () => {
  const wide = 250, tall = Math.ceil((SHEET_MAX_CELLS + 1) / wide);
  const line = Array.from({ length: wide }, (_, i) => i).join(",");
  assert.throws(() => readCsv(Array.from({ length: tall }, () => line).join("\n")), new RegExp(`${(wide * tall).toLocaleString("en-US")} cells.*up to ${SHEET_MAX_CELLS.toLocaleString("en-US")}`));
  let big = newBook();
  const ed = editor(big.sheets[0]);
  for (let i = 0; i <= SHEET_MAX_CELLS; i++) ed.set(Math.floor(i / 100), i % 100, { v: i });
  big = withSheet(big, 0, ed.done());
  assert.throws(() => checkSize(big), /200,001 filled cells.*up to 200,000/);
  assert.equal(checkSize(demoBook()).sheets.length, 2);
  // the same through a real file: a sheet one row over the cap
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("Big");
  for (let r = 0; r < SHEET_MAX_CELLS / 100 + 1; r++) ws.addRow(Array.from({ length: 100 }, (_, c) => r * 100 + c));
  await assert.rejects(readXlsx(new Uint8Array(await wb.xlsx.writeBuffer() as ArrayBuffer)), /200,100 filled cells\. The spreadsheet editor opens up to 200,000\./);
  assert.equal(styleId(big, {}), 0);
  assert.ok(parse("SUM(A1)").ast);
});
