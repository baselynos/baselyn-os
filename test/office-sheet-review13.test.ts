// Spreadsheets review round 13 (Codex): a row a file hides belongs to the filters whose criteria hide it; an error's
// words in a criterion are that error (COUNTIF and custom filters alike); the filter's choices cover its whole range,
// (Blanks) under the data included; no list spread into a call, however long.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { filterHidden, getCell, newBook, rowHidden, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { evaluate } from "../src/office/sheet/engine.ts";
import { makeTable } from "../src/office/sheet/table-ops.ts";

const typed = (rows: (string | number)[][]) => rows.flatMap((row, r) => row.map((v, c) => ({ r, c, text: typeof v === "number" ? String(v) : v })));
const rowsOf = (s?: ReadonlySet<number>) => [...(s ?? [])].sort((x, y) => x - y);

// finding 1
test("a row a file hides belongs to every filter whose criteria hide it, and to none that don't: no first-come owner", async () => {
  // two tables side by side on the same rows: T1 (A1:A4) filters nothing, T2 (D1:D4) hides its z rows, rows 3 and 4
  let b = ops.setInputs(newBook(["S"]), 0, typed([["k", "", "", "v"], ["a", "", "", "y"], ["b", "", "", "z"], ["a", "", "", "z"]]));
  b = makeTable(makeTable(b, 0, { r1: 0, c1: 0, r2: 3, c2: 0 }, true), 0, { r1: 0, c1: 3, r2: 3, c2: 3 }, true);
  const [t1, t2] = b.sheets[0].tables!.map((t) => t.id);
  b = ops.setFilterRule(b, 0, 3, { only: ["y"] }, t2);
  assert.deepEqual([rowsOf(b.sheets[0].tables![1].hid), rowsOf(filterHidden(b.sheets[0]))], [[2, 3], [2, 3]]);
  const again = (await readXlsx(await writeXlsx(b))).book;
  const t = (x: Book, id: number) => x.sheets[0].tables!.find((y) => y.id === id)!;
  assert.deepEqual([rowsOf(t(again, t1).hid), rowsOf(t(again, t2).hid)], [[], [2, 3]], "T2's rows, not T1's");
  // so clearing T2's filter shows them (T1 holds none of them)
  const cleared = ops.setFilterRule(again, 0, 3, null, t2);
  assert.deepEqual(rowsOf(filterHidden(cleared.sheets[0])), []);
  // a row both filters hide is each one's; one neither hides now is each one whose range holds it (review round 14);
  // only one outside every filter is hidden by hand
  let both = ops.setFilterRule(b, 0, 0, { only: ["a"] }, t1); // T1 hides row 3 (b) too
  both = ops.setHidden(both, 0, "row", [5], true); // row 6, outside both
  const z = unzipSync(await writeXlsx(both)), sp = Object.keys(z).find((k) => /worksheets\/sheet1\.xml$/.test(k))!;
  // and row 2 (a / y), which neither filter hides, hidden in the file as Excel may leave one
  z[sp] = strToU8(strFromU8(z[sp]).replace('<row r="2"', '<row r="2" hidden="1"'));
  const read = (await readXlsx(zipSync(z))).book;
  assert.deepEqual([rowsOf(t(read, t1).hid), rowsOf(t(read, t2).hid), rowsOf(read.sheets[0].hideR)], [[1, 2], [1, 2, 3], [5]]);
  assert.deepEqual([rowHidden(read.sheets[0], 1), rowHidden(read.sheets[0], 2), rowHidden(read.sheets[0], 5)], [1, 1, 2], "row 2 the filters', row 6 by hand");
  const t2off = ops.setFilterRule(read, 0, 3, null, t2);
  assert.deepEqual(rowsOf(filterHidden(t2off.sheets[0])), [1, 2], "T2 cleared: T1 still hides row 3, and row 2 until T1 is applied again");
  assert.deepEqual(rowsOf(filterHidden(ops.setFilterRule(t2off, 0, 0, { only: ["a"] }, t1).sheets[0])), [2], "T1 applied again: row 2 (a) shows");
});

// review round 14: a filter's rows stay its own when formulas are worked out again, until it's applied again
test("a row a filter hid stays the filter's when a formula changes what it shows, saved and opened again, until the filter is applied again", async () => {
  let b = ops.setInputs(newBook(["S"]), 0, typed([["k", "", "x"], ["=C1", "", "5"], ["1", "", ""], ["2", "", ""]]));
  b = ops.setFilter(b, 0, { r1: 0, c1: 0, r2: 3, c2: 0 });
  b = ops.setFilterRule(b, 0, 0, { only: ["1"] });
  assert.deepEqual(rowsOf(filterHidden(b.sheets[0])), [1, 3], "A2 (=C1, 5) and A4 (2) hidden");
  b = ops.setInputs(b, 0, [{ r: 0, c: 2, text: "1" }]); // A2 is 1 now: Excel doesn't apply the filter again for that
  assert.deepEqual([getCell(b.sheets[0], 1, 0)?.v, rowsOf(filterHidden(b.sheets[0]))], [1, [1, 3]]);
  const again = (await readXlsx(await writeXlsx(b))).book;
  assert.deepEqual([rowsOf(again.sheets[0].filter!.hid), again.sheets[0].hideR?.size ?? 0], [[1, 3], 0], "still the filter's, never hidden by hand");
  const reapplied = ops.setFilterRule(again, 0, 0, { only: ["1"] });
  assert.deepEqual(rowsOf(filterHidden(reapplied.sheets[0])), [3], "applied again, A2 shows");
});

// finding 2
test("an error's words in a criterion are that error: COUNTIF, SUMIF, and a custom filter's notEqual “#N/A”", () => {
  let b = ops.setInputs(newBook(["S"]), 0, typed([["k", "v"], ["1", "10"], ["=NA()", "20"], ["3", "30"], ["=1/0", "40"], ["x", "50"], ["=NA()", "60"], ["'#N/A", "70"]]));
  const ev = (f: string) => evaluate(b, 0, f);
  assert.deepEqual(['COUNTIF(A2:A8,"#N/A")', 'COUNTIF(A2:A8,"<>#N/A")', 'COUNTIF(A2:A8,"#n/a")', 'COUNTIF(A2:A8,"#DIV/0!")', 'SUMIF(A2:A8,"<>#N/A",B2:B8)', 'COUNTIF(A2:A8,">#N/A")', "COUNTIF(A2:A8,A3)"].map(ev), [2, 5, 2, 1, 200, 0, 2]);
  b = ops.setFilter(b, 0, { r1: 0, c1: 0, r2: 7, c2: 1 });
  b = ops.setFilterRule(b, 0, 0, { custom: { conds: [{ op: "notEqual", val: "#N/A" }] } });
  assert.deepEqual(rowsOf(filterHidden(b.sheets[0])), [2, 6], "the #N/A rows, not the text #N/A nor #DIV/0!");
  // applied again when another column's rule is set: still out
  b = ops.setFilterRule(b, 0, 1, { custom: { conds: [{ op: "greaterThan", val: "15" }] } });
  assert.deepEqual(rowsOf(filterHidden(b.sheets[0])), [1, 2, 6]);
});

// finding 3
test("the filter's choices cover its whole range: (Blanks) for the rows under the data, and unticking it keeps the rule", () => {
  let b = ops.setInputs(newBook(["S"]), 0, typed([["k"], ["a"], ["b"]]));
  b = ops.setFilter(b, 0, { r1: 0, c1: 0, r2: 9, c2: 0 });
  assert.deepEqual(ops.filterChoices(b, 0, 0), [{ text: "", count: 7 }, { text: "a", count: 1 }, { text: "b", count: 1 }]);
  b = ops.setFilterRule(b, 0, 0, { only: ["a", "b"] }); // (Blanks) unticked, as the popup sends it
  assert.deepEqual([b.sheets[0].filter!.cols[0], rowsOf(filterHidden(b.sheets[0]))], [{ only: ["a", "b"] }, [3, 4, 5, 6, 7, 8, 9]]);
});

// finding 4
test("long lists are never spread into a call: Unhide next to a 200,000-row hidden run, MODE over 200,000 numbers", () => {
  let b = ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: 0, text: "x" }]);
  b = ops.setHidden(b, 0, "row", { from: 1, to: 200_000 }, true);
  assert.deepEqual(ops.unhideSpan(b.sheets[0], "row", 200_001, 200_001), { from: 1, to: 200_001 });
  assert.equal(evaluate(b, 0, "MODE.SNGL(SEQUENCE(200000))"), "#N/A");
  assert.equal(evaluate(b, 0, "MODE.SNGL(SEQUENCE(200000),5)"), 5);
});

// round 16's oracle: Excel reads every hidden row of a sheet in filter mode as the filter's
test("a sheet whose own filter has a criterion reads every hidden row as the filter's, wherever it is (Excel's answer in round 16's oracle)", async () => {
  let b = ops.setInputs(newBook(["S"]), 0, typed([[1], [2], [3], ["k"], ["a"], ["b"]]));
  b = ops.setHidden(b, 0, "row", [1], true); // row 2 hidden by hand, above the filter
  b = ops.setFilter(b, 0, { r1: 3, c1: 0, r2: 5, c2: 0 });
  assert.equal(rowHidden(b.sheets[0], 1), 2, "a filter with no criterion: still by hand");
  assert.equal(evaluate(b, 0, "SUBTOTAL(9,A1:A3)"), 6);
  b = ops.setFilterRule(b, 0, 0, { only: ["a"] });
  assert.equal(rowHidden(b.sheets[0], 1), 1, "filter mode: the filter's");
  assert.deepEqual([evaluate(b, 0, "SUBTOTAL(9,A1:A3)"), evaluate(b, 0, "SUBTOTAL(109,A1:A3)"), evaluate(b, 0, "AGGREGATE(9,4,A1:A3)")], [4, 4, 6]);
  const again = (await readXlsx(await writeXlsx(b))).book;
  assert.equal(rowHidden(again.sheets[0], 1), 1, "and so after a save and a reopen");
  b = ops.setFilterRule(b, 0, 0, null);
  assert.equal(rowHidden(b.sheets[0], 1), 2, "the criterion cleared: by hand again");
});
