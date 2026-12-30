// Spreadsheets review round 12 (Codex): AGGREGATE's array form in an older formula, and its runs counted, never laid
// out; what a filter hides is its own (a sort of some of its columns, a cut of its table, Unhide of the whole sheet);
// a column's filter one kind at a time, and Excel's custom filters worked out as Excel does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { MAX_ROWS, editor, filterHidden, getCell, newBook, type Book, type Rule } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { evaluate, recalc } from "../src/office/sheet/engine.ts";
import { aggKnobs } from "../src/office/sheet/functions.ts";
import { makeTable } from "../src/office/sheet/table-ops.ts";

const valueAt = (b: Book, si: number, r: number, c: number) => { const cell = getCell(b.sheets[si], r, c); return cell?.e ? String(cell.v) : cell?.v; };
const hidden = (b: Book, si: number) => [...filterHidden(b.sheets[si])].sort((x, y) => x - y);
const typed = (rows: (string | number)[][], at = { r: 0, c: 0 }) => rows.flatMap((row, r) => row.map((v, c) => ({ r: at.r + r, c: at.c + c, text: typeof v === "number" ? String(v) : `'${v}` })));

// finding 1
test("an older formula's AGGREGATE takes an array in its array form, as Excel's does without Ctrl+Shift+Enter", async () => {
  let b = ops.setInputs(newBook(["S"]), 0, typed([[10], [20], [30]]));
  const ed = editor(b.sheets[0]);
  ed.set(0, 2, { v: null, f: "AGGREGATE(14,6,A1:A3/(A1:A3>0),1)" });
  ed.set(0, 3, { v: null, f: "AGGREGATE(15,6,A1:A3*2,3)" });
  ed.set(0, 4, { v: null, f: "AGGREGATE(9,6,A1:A3*2)" }); // (functions 1 to 13 take references only: #VALUE!, round 16's oracle)
  b = recalc({ ...b, sheets: [ed.done()] });
  assert.deepEqual([valueAt(b, 0, 0, 2), valueAt(b, 0, 0, 3), valueAt(b, 0, 0, 4)], [30, 60, "#VALUE!"], "not cut to A1 (10 and 20)");
  const again = (await readXlsx(await writeXlsx(b))).book;
  assert.deepEqual([valueAt(again, 0, 0, 2), valueAt(again, 0, 0, 3), valueAt(again, 0, 0, 4)], [30, 60, "#VALUE!"], "and opened from a file as an older formula");
});

// finding 4
test("AGGREGATE over a whole column's computed array counts its runs: the same answers, and never a million cells laid out", () => {
  let b = ops.setInputs(newBook(["S"]), 0, typed([[10], [20], ["x"], [30], [-5], [20]]));
  // (A:A>0)*A:A is the data and a run of a million 0s past it; A:A/(A:A>0) a run of #DIV/0!
  const K: Record<number, string> = { 14: ",2", 15: ",2", 16: ",0.3", 17: ",1", 18: ",0.5", 19: ",1" };
  const fs = Array.from({ length: 19 }, (_, i) => `AGGREGATE(${i + 1},6,(A:A>0)*A:A${K[i + 1] ?? ""})`).concat(["AGGREGATE(14,6,A:A/(A:A>0),1)", "AGGREGATE(13,6,A:A+1)", "AGGREGATE(4,6,A:A/(A:A>0))", "AGGREGATE(2,6,A:A/(A:A>0))", "AGGREGATE(3,6,A:A/(A:A>0))"]);
  const counted = fs.map((f) => evaluate(b, 0, f));
  aggKnobs.spread = Infinity;
  const laid = fs.map((f) => evaluate(b, 0, f));
  aggKnobs.spread = 4096;
  counted.forEach((v, i) => {
    if (typeof v === "number" && typeof laid[i] === "number") assert.ok(Math.abs(v - (laid[i] as number)) <= 1e-12 * Math.max(1, Math.abs(v)), `${fs[i]}: ${v} counted, ${laid[i]} laid out`);
    else assert.deepEqual(v, laid[i], fs[i]);
  });
  // (functions 1 to 13 over an array are #VALUE!, Excel's answer in round 16's oracle: only 14 to 19 count runs)
  assert.deepEqual(counted.slice(19, 22), [30, "#VALUE!", "#VALUE!"]);
  assert.deepEqual(counted.slice(0, 13), Array(13).fill("#VALUE!"));
  // twenty of them, worked out again on every change (they're volatile): an edit elsewhere stays quick
  b = ops.setInputs(b, 0, Array.from({ length: 20 }, (_, i) => ({ r: i, c: 3, text: "=AGGREGATE(14,6,A:A/(A:A>0),1)" })));
  const t0 = performance.now();
  b = ops.setInputs(b, 0, [{ r: 40, c: 6, text: "1" }]);
  assert.ok(performance.now() - t0 < 400, `an unrelated edit took ${(performance.now() - t0).toFixed(0)} ms`);
  assert.equal(valueAt(b, 0, 19, 3), 30);
});

/** A table T (A1:C7) whose Qty column has a Top 10 the editor can't work out, rows 3 and 5 (5 and 15) hidden by it as
 *  the file has them, a SUBTOTAL of its Qty under it, and the sheet's own filter over E20:F26 hiding the b rows. */
async function filtered(): Promise<Book> {
  let b = ops.setInputs(newBook(["S", "O"]), 0, [...typed([["Item", "Qty", "Note"], ["a", 10, "p"], ["b", 5, "q"], ["c", 20, "r"], ["d", 15, "s"], ["e", 30, "t"], ["f", 25, "u"]]), ...typed([["K", "V"], ["a", 1], ["b", 2], ["a", 3], ["b", 4], ["a", 5], ["b", 6]], { r: 19, c: 4 })]);
  b = makeTable(b, 0, { r1: 0, c1: 0, r2: 6, c2: 2 }, true);
  b = ops.setInputs(b, 0, [{ r: 9, c: 0, text: "=SUBTOTAL(9,Table1[Qty])" }]);
  const z = unzipSync(await writeXlsx(b)), tp = Object.keys(z).find((k) => /tables\/table\d+\.xml$/.test(k))!, sp = "xl/worksheets/sheet1.xml";
  z[tp] = strToU8(strFromU8(z[tp]).replace('<autoFilter ref="A1:C7"/>', '<autoFilter ref="A1:C7"><filterColumn colId="1"><top10 val="4" filterVal="10"/></filterColumn></autoFilter>'));
  z[sp] = strToU8(strFromU8(z[sp]).replace('<row r="3"', '<row r="3" hidden="1"').replace('<row r="5"', '<row r="5" hidden="1"'));
  let book = (await readXlsx(zipSync(z))).book;
  book = ops.setFilter(book, 0, { r1: 19, c1: 4, r2: 25, c2: 5 });
  return ops.setFilterRule(book, 0, 4, { only: ["a"] });
}

// findings 2, 3 and 5: what a filter hides is its own
test("a filter's hidden rows are its own: a sort of some of its columns leaves them, a sort of all carries them, the other filter's stay put", async () => {
  let b = await filtered();
  assert.equal(valueAt(b, 0, 9, 0), 85, "the Top 10's rows (5 and 15) left out");
  assert.deepEqual(hidden(b, 0), [2, 4, 21, 23, 25], "rows 3 and 5 are the table's, the b rows under E20 the sheet's filter's");
  assert.deepEqual(b.sheets[0].tables![0].kept && [...b.sheets[0].tables![0].kept].sort(), [2, 4]);
  assert.deepEqual([...b.sheets[0].filter!.hid!].sort(), [2, 4, 6]);
  // only the Note column sorted (C2:C7): no row moved, so nothing the filters hide does
  const notes = ops.sortBy(b, 0, { r1: 1, c1: 2, r2: 6, c2: 2 }, [{ col: 2, desc: true }]);
  assert.deepEqual([[...notes.sheets[0].tables![0].hid!].sort(), [...notes.sheets[0].filter!.hid!].sort()], [[2, 4], [2, 4, 6]]);
  // the table sorted by Qty, every column: its hidden rows go with their rows (5 and 15 are rows 2 and 3 now); the
  // sheet's filter, beside it, keeps its own
  const sorted = ops.sortBy(b, 0, { r1: 1, c1: 0, r2: 6, c2: 2 }, [{ col: 1 }]);
  const t = sorted.sheets[0].tables![0];
  assert.deepEqual([...t.hid!].map((o) => valueAt(sorted, 0, t.at.r1 + o, 1)).sort(), [15, 5].sort());
  assert.deepEqual([...sorted.sheets[0].filter!.hid!].sort(), [2, 4, 6]);
  assert.equal(valueAt(sorted, 0, 9, 0), 85);
});

test("a filtered table cut elsewhere, or to another sheet, takes what its filter hides along", async () => {
  const b = await filtered();
  const moved = ops.paste(b, 0, 40, 8, ops.copy(b, 0, { r1: 0, c1: 0, r2: 6, c2: 2 }, true));
  const t = moved.sheets[0].tables![0];
  assert.deepEqual([t.at.r1, hidden(moved, 0)], [40, [21, 23, 25, 42, 44]]);
  assert.equal(valueAt(moved, 0, 9, 0), 85, "SUBTOTAL still leaves its rows out (not 105)");
  const across = ops.paste(b, 1, 3, 1, ops.copy(b, 0, { r1: 0, c1: 0, r2: 6, c2: 2 }, true));
  assert.deepEqual([hidden(across, 1), hidden(across, 0)], [[5, 7], [21, 23, 25]], "on O its rows 6 and 8; on S the sheet's filter's own");
  assert.equal(valueAt(across, 0, 9, 0), 85);
  // saved and opened again, the same
  const again = (await readXlsx(await writeXlsx(across))).book;
  assert.deepEqual([hidden(again, 1), valueAt(again, 0, 9, 0)], [[5, 7], 85]);
});

test("Unhide over the whole sheet shows every hidden row, by hand or by a filter, in one pass", async () => {
  let b = await filtered();
  b = ops.setHidden(b, 0, "row", Array.from({ length: 2000 }, (_, i) => 100 + i), true);
  b = ops.setHidden(b, 0, "row", Array.from({ length: 2000 }, (_, i) => 3000 + i), true);
  b = ops.setHidden(b, 0, "row", Array.from({ length: 2000 }, (_, i) => 9000 + i), true);
  assert.ok(ops.anyHidden(b.sheets[0], "row", 0, MAX_ROWS - 1) && !ops.anyHidden(b.sheets[0], "row", 30, 99));
  const t0 = performance.now(), all = ops.setHidden(b, 0, "row", { from: 0, to: MAX_ROWS - 1 }, false);
  assert.ok(performance.now() - t0 < 300);
  assert.deepEqual([hidden(all, 0), all.sheets[0].hideR?.size ?? 0, ops.anyHidden(all.sheets[0], "row", 0, MAX_ROWS - 1)], [[], 0, false]);
  assert.equal(valueAt(all, 0, 9, 0), 105, "the table's rows count again");
  // a part: the rows picked only
  const part = ops.setHidden(b, 0, "row", { from: 0, to: 3 }, false);
  assert.deepEqual([hidden(part, 0), part.sheets[0].hideR!.size], [[4, 21, 23, 25], 6000]);
});

// findings 6 and 7
test("a column's filter is one kind, and Excel's custom filters are worked out: operators, wildcards with ~, and / or, blanks", async () => {
  const words = ["seat", "season", "undersea", "sea?", "SEAL", "", "sea", "10", "a*b", "ab"];
  let b = ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: 0, text: "W" }, { r: 0, c: 1, text: "N" }, ...words.map((w, i) => ({ r: i + 1, c: 0, text: w ? `'${w}` : "" })), ...[5, 15, 25, 35, 45, 55, 0, -5, 50, 10].map((n, i) => ({ r: i + 1, c: 1, text: String(n) }))]);
  b = ops.setFilter(b, 0, { r1: 0, c1: 0, r2: 10, c2: 1 });
  const shownW = (rule: Rule) => { const x = ops.setFilterRule(b, 0, 0, rule); const off = filterHidden(x.sheets[0]); return words.filter((_, i) => !off.has(i + 1)); };
  const cond = (op: string, val: string) => ({ op: op as "equal", val });
  // wildcards: ? one character, * any run, ~ the character itself
  assert.deepEqual(shownW({ custom: { conds: [cond("equal", "*sea?*")] } }), ["seat", "season", "sea?", "SEAL"]);
  assert.deepEqual(shownW({ custom: { conds: [cond("equal", "sea~?")] } }), ["sea?"]);
  assert.deepEqual(shownW(ops.containsRule("a*")), ["a*b"]);
  assert.deepEqual(shownW(ops.containsRule("sea")), ["seat", "season", "undersea", "sea?", "SEAL", "sea"]);
  assert.deepEqual(shownW({ custom: { conds: [cond("notEqual", "sea*")] } }), ["undersea", "", "10", "a*b", "ab"]);
  // nothing but spaces is an empty cell: Excel's "non blanks"
  assert.deepEqual(shownW({ custom: { conds: [cond("notEqual", " ")] } }), words.filter((w) => w !== ""));
  // either of two, or both; text compared as text
  assert.deepEqual(shownW({ custom: { conds: [cond("equal", "ab"), cond("equal", "sea")] } }), ["sea", "ab"]);
  assert.deepEqual(shownW({ custom: { and: 1, conds: [cond("greaterThan", "s"), cond("lessThan", "seas")] } }), ["sea?", "SEAL", "sea"]);
  // numbers as numbers: 10 < N <= 50, and text never passes a number's test
  const nums = (rule: Rule) => { const x = ops.setFilterRule(b, 0, 1, rule); const off = filterHidden(x.sheets[0]); return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((r) => !off.has(r)).map((r) => valueAt(x, 0, r, 1)); };
  assert.deepEqual(nums({ custom: { and: 1, conds: [cond("greaterThan", "10"), cond("lessThanOrEqual", "50")] } }), [15, 25, 35, 45, 50]);
  assert.deepEqual(nums({ custom: { conds: [cond("lessThan", "0"), cond("greaterThanOrEqual", "55")] } }), [55, -5]);
  // one kind per column: ticks and a condition together are refused (a file can't hold both)
  assert.throws(() => ops.setFilterRule(b, 0, 0, { only: ["sea"], custom: { conds: [cond("equal", "*a*")] } }), /one kind of filter/);
  assert.equal(ops.containsOf(ops.containsRule("sea?*~")), "sea?*~");
  assert.equal(ops.containsOf({ custom: { conds: [cond("greaterThan", "1")] } }), null);
  // written as Excel writes them, and read back the same; one from a file is worked out (no longer kept) and goes back as written
  const r = { custom: { and: 1 as const, conds: [cond("greaterThan", "10"), cond("lessThanOrEqual", "50")] } };
  const set = ops.setFilterRule(b, 0, 1, r), z = unzipSync(await writeXlsx(set)), sp = Object.keys(z).find((k) => /worksheets\/sheet1\.xml$/.test(k))!;
  assert.match(strFromU8(z[sp]), /<filterColumn colId="1"><customFilters and="1"><customFilter operator="greaterThan" val="10"\/><customFilter operator="lessThanOrEqual" val="50"\/><\/customFilters><\/filterColumn>/);
  const back = (await readXlsx(zipSync(z))).book;
  assert.deepEqual([back.sheets[0].filter!.cols[1], hidden(back, 0)], [r, hidden(set, 0)]);
  const plain = unzipSync(await writeXlsx(b)), px = strFromU8(plain[sp]).replace(/<autoFilter ref="A1:B11"\/>/, '<autoFilter ref="A1:B11"><filterColumn colId="1"><customFilters><customFilter operator="lessThan" val="10"/></customFilters></filterColumn></autoFilter>');
  let f = (await readXlsx(zipSync({ ...plain, [sp]: strToU8(px) }))).book;
  assert.deepEqual(f.sheets[0].filter!.cols[1], { custom: { conds: [cond("lessThan", "10")] } });
  f = ops.setFilterRule(f, 0, 0, ops.containsRule("e"));
  // (rows with N under 10 and an e in W: seat 5 and sea 0)
  assert.deepEqual(hidden(f, 0), [2, 3, 4, 5, 6, 8, 9, 10]);
  assert.match(strFromU8(unzipSync(await writeXlsx(f))[sp]), /<filterColumn colId="1"><customFilters><customFilter operator="lessThan" val="10"\/><\/customFilters><\/filterColumn>/);
});
