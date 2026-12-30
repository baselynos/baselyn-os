// Spreadsheets review round 7: what the helper panel's new edit-sequence step turned up besides the helper itself.
// - A value typed into the empty block an array on a loop keeps (round 4's rule: the block is kept so the loop is found
//   again) was written as the array's and lost on save; now a cell of the block holding something of its own blocks the
//   array, as in Excel (#SPILL!), and nothing reads through it, so the loop it broke is gone.
// - A prefix the writer declares for what it makes (xr: on a kept validation's xr:uid) counted as declared for a whole
//   list when one item of it declared it for itself: the next item's xr:uid went out undeclared and the save refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getCell, newBook } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { makeTable } from "../src/office/sheet/table-ops.ts";
import { declareUsed } from "../src/office/sheet/xml.ts";
import { checkXml } from "../src/office/xml-check.ts";

const XR = "http://schemas.microsoft.com/office/spreadsheetml/2014/revision";

test("a value typed into a looping array's kept block blocks the array (#SPILL!) and is saved, never lost", async () => {
  // A1 reads B2, B1 reads A2: each spills two rows into the other's reach, a loop
  const loop = ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: 0, text: "=B2*{1;1}+1" }, { r: 0, c: 1, text: "=A2*{1;1}+1" }]);
  assert.equal(getCell(loop.sheets[0], 0, 0)?.v, "#CIRC!");
  assert.equal(getCell(loop.sheets[0], 0, 0)?.a, "A1:A2", "the loop keeps its block, empty");
  const typed = ops.setInput(loop, 0, 1, 0, "hello");
  assert.deepEqual([getCell(typed.sheets[0], 0, 0)?.v, getCell(typed.sheets[0], 0, 0)?.a, getCell(typed.sheets[0], 1, 0)?.v], ["#SPILL!", undefined, "hello"]);
  const back = (await readXlsx(await writeXlsx(typed))).book;
  assert.equal(getCell(back.sheets[0], 1, 0)?.v, "hello", "what was typed is in the file");
  // a whole table cut onto the block: its header is in the file too
  let t = makeTable(loop, 0, { r1: 5, c1: 4, r2: 7, c2: 4 }, true);
  t = ops.paste(t, 0, 1, 0, ops.copy(t, 0, { r1: 5, c1: 4, r2: 7, c2: 4 }, true));
  const back2 = (await readXlsx(await writeXlsx(t))).book;
  assert.equal(getCell(back2.sheets[0], 1, 0)?.v, "Column1");
});

test("a prefix declared by one item of a list doesn't count for the next: each use is declared where it's in scope", () => {
  const made = `<dataValidations count="2"><dataValidation type="custom" xr:uid="{1}" xmlns:xr="${XR}" sqref="D3"><formula1>1</formula1></dataValidation><dataValidation type="custom" xr:uid="{2}" sqref="G1"><formula1>2</formula1></dataValidation></dataValidations>`;
  const out = declareUsed(made, new Map(), { xr: XR });
  assert.match(out, /^<dataValidations xmlns:xr="[^"]+" count="2">/, "declared on the list, which covers both");
  assert.equal(checkXml(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${out}</worksheet>`), null);
  // one already in scope on every use isn't declared again
  const inner = `<dataValidations count="1"><dataValidation xmlns:xr="${XR}" xr:uid="{1}" sqref="A1"/></dataValidations>`;
  assert.equal(declareUsed(inner, new Map(), { xr: XR }), inner);
});
