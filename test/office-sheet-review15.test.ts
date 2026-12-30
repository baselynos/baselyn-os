// Spreadsheets review round 15 (Codex): a filter's ticked values match whatever their case, as Excel's do (the box's
// choices, the filter applied, and a file opened again); Apply keeps a rule unless every choice there is now is picked;
// headers typed over in one edit rename their columns at once, so swapped headers swap their references.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { filterHidden, getCell, newBook, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { makeTable } from "../src/office/sheet/table-ops.ts";
import { pickedRule } from "../src/office/sheet/filter.ts";

const typed = (rows: (string | number)[][], at = { r: 0, c: 0 }) => rows.flatMap((row, r) => row.map((v, c) => ({ r: at.r + r, c: at.c + c, text: typeof v === "number" ? String(v) : v })));
const rowsOf = (s?: ReadonlySet<number>) => [...(s ?? [])].sort((x, y) => x - y);
const valueAt = (b: Book, r: number, c: number) => getCell(b.sheets[0], r, c)?.v;

// finding 1
test("ticked values match whatever their case: East keeps EAST, one choice shown as first seen, and a reopened file's rows go by it", async () => {
  let b = ops.setInputs(newBook(["S"]), 0, typed([["Region"], ["East"], ["EAST"], ["west"], ["east"], ["West"]]));
  b = ops.setFilter(b, 0, { r1: 0, c1: 0, r2: 5, c2: 0 });
  assert.deepEqual(ops.filterChoices(b, 0, 0), [{ text: "East", count: 3 }, { text: "west", count: 2 }]);
  b = ops.setFilterRule(b, 0, 0, { only: ["East"] });
  assert.deepEqual(rowsOf(filterHidden(b.sheets[0])), [3, 5], "EAST and east kept with East");
  // two tables on the same rows: T1 lets EAST through by its ticked "east", so the row T2 hides is T2's alone
  let t = ops.setInputs(newBook(["S"]), 0, typed([["k", "", "", "v"], ["EAST", "", "", "x"], ["x", "", "", "y"]]));
  t = makeTable(makeTable(t, 0, { r1: 0, c1: 0, r2: 2, c2: 0 }, true), 0, { r1: 0, c1: 3, r2: 2, c2: 3 }, true);
  const [t1, t2] = t.sheets[0].tables!.map((x) => x.id);
  t = ops.setFilterRule(ops.setFilterRule(t, 0, 0, { only: ["east", "x"] }, t1), 0, 3, { only: ["y"] }, t2);
  assert.deepEqual(rowsOf(filterHidden(t.sheets[0])), [1]);
  const again = (await readXlsx(await writeXlsx(t))).book, tab = (id: number) => again.sheets[0].tables!.find((x) => x.id === id)!;
  assert.deepEqual([rowsOf(tab(t1).hid), rowsOf(tab(t2).hid)], [[], [1]], "T2's alone: T1's east lets EAST through");
});

// finding 2
test("Apply keeps a rule unless every choice there is now is picked: membership, never how many", () => {
  const picked = (xs: string[]) => (t: string) => xs.includes(t);
  assert.deepEqual(pickedRule(["A", "C"], picked(["A", "B"]), ""), { only: ["A"] }, "A and B picked of A and C: A only, not cleared");
  assert.equal(pickedRule(["A", "C"], picked(["A", "C", "B"]), ""), null, "every choice picked: no rule");
  assert.equal(pickedRule(["A"], picked(["A"]), "", { kept: 1 }), undefined, "a rule the box can't show stays");
  assert.deepEqual(pickedRule(["A"], picked([]), "sea"), ops.containsRule("sea"));
});

// finding 3
test("headers typed over in one edit rename their columns at once: swapped headers swap their references, a rotation too", () => {
  let b = ops.setInputs(newBook(["S"]), 0, typed([["A", "B", "C"], [1, 10, 100], [2, 20, 200]]));
  b = makeTable(b, 0, { r1: 0, c1: 0, r2: 2, c2: 2 }, true);
  const T = b.sheets[0].tables![0].name;
  b = ops.setInputs(b, 0, [{ r: 5, c: 0, text: `=SUM(${T}[A])` }, { r: 5, c: 1, text: `=SUM(${T}[B])` }, { r: 5, c: 2, text: `=SUM(${T}[C])` }, { r: 6, c: 0, text: `=SUM(${T}[[A]:[B]])` }]);
  const sums = (x: Book) => [valueAt(x, 5, 0), valueAt(x, 5, 1), valueAt(x, 5, 2), valueAt(x, 6, 0)];
  assert.deepEqual(sums(b), [3, 30, 300, 33]);
  const swapped = ops.pasteText(b, 0, 0, 0, "B\tA");
  assert.deepEqual([getCell(swapped.sheets[0], 5, 0)?.f, getCell(swapped.sheets[0], 5, 1)?.f, getCell(swapped.sheets[0], 6, 0)?.f], [`SUM(${T}[B])`, `SUM(${T}[A])`, `SUM(${T}[[B]:[A]])`]);
  assert.deepEqual(sums(swapped), [3, 30, 300, 33], "each formula still reads its own column");
  const rotated = ops.pasteText(b, 0, 0, 0, "B\tC\tA");
  assert.deepEqual([getCell(rotated.sheets[0], 5, 0)?.f, getCell(rotated.sheets[0], 5, 1)?.f, getCell(rotated.sheets[0], 5, 2)?.f, sums(rotated)], [`SUM(${T}[B])`, `SUM(${T}[C])`, `SUM(${T}[A])`, [3, 30, 300, 33]]);
});
