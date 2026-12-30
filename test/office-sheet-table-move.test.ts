// A whole Excel table cut and pasted on another sheet, as Excel's own cut moves it (Codex round 6 follow-up): its part
// goes to the destination sheet's relationships, Sales[Qty] still reads it (a table's name is the workbook's), [@Qty]
// is its own row wherever it is, the filter buttons, total row and style come along, and a column formula's reference
// to a cell left behind is qualified with that cell's sheet. table-move-oracle-in.xlsx was made here; Excel cut its
// Data!A1:E6 (the table Sales, a total row, a calculated column reading Data!$G$1) to Other!C3 and saved
// excel-table-move.xlsx.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { a1, eachCell, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";

const fixture = (n: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${n}`, import.meta.url)));
const view = (b: Book) => b.sheets.map((sh) => {
  const cells: string[] = [];
  eachCell(sh, (r, c, cell) => { if (cell.v !== null || cell.f !== undefined) cells.push(`${a1(r, c)}=${cell.f !== undefined ? `=${cell.f} (${typeof cell.v === "number" ? Number(cell.v.toPrecision(12)) : cell.v})` : JSON.stringify(cell.v)}`); });
  return { name: sh.name, cells: cells.sort(), tables: (sh.tables ?? []).map((t) => JSON.stringify({ name: t.name, at: t.at, header: t.header, totals: t.totals, style: t.style, filter: t.filter, cols: t.cols.map(({ xml: _x, ...c }) => c) })) };
});

test("a whole table cut to another sheet lands there as Excel moves it: part, ranges, column formulas, references to it", async () => {
  let b = (await readXlsx(fixture("table-move-oracle-in.xlsx"))).book;
  b = ops.paste(b, 1, 2, 2, ops.copy(b, 0, { r1: 0, c1: 0, r2: 5, c2: 4 }, true)); // Data!A1:E6 → Other!C3
  assert.equal(b.sheets[0].tables, undefined);
  assert.equal(b.sheets[1].tables?.[0].name, "Sales");
  const bytes = await writeXlsx(b), z = unzipSync(bytes);
  // the part belongs to Other now, and Data no longer points at it
  assert.match(strFromU8(z["xl/worksheets/_rels/sheet2.xml.rels"]), /tables\/table1\.xml/);
  assert.ok(!z["xl/worksheets/_rels/sheet1.xml.rels"] || !/table/.test(strFromU8(z["xl/worksheets/_rels/sheet1.xml.rels"])));
  assert.doesNotMatch(strFromU8(z["xl/worksheets/sheet1.xml"]), /tableParts/);
  // what's in every cell, and the table, the same as Excel's own file after its cut
  const ours = view((await readXlsx(bytes)).book), excel = view((await readXlsx(fixture("excel-table-move.xlsx"))).book);
  assert.deepEqual(ours, excel);
});

test("part of a table still can't be cut, and a table can't land on another", async () => {
  const b = (await readXlsx(fixture("table-move-oracle-in.xlsx"))).book;
  assert.throws(() => ops.paste(b, 1, 0, 0, ops.copy(b, 0, { r1: 0, c1: 0, r2: 3, c2: 4 }, true)), /A table moves whole/);
  const moved = ops.paste(b, 1, 2, 2, ops.copy(b, 0, { r1: 0, c1: 0, r2: 5, c2: 4 }, true));
  assert.throws(() => ops.paste(moved, 1, 4, 4, ops.copy(moved, 0, { r1: 0, c1: 6, r2: 0, c2: 6 }, true)), /A table is in the way/);
});
