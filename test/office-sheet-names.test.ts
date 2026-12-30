// Defined names (src/office/sheet/names.ts, engine.ts): formulas use them at workbook and sheet scope (and through each
// other), they recalculate when their cells change, the Name Box and Name Manager find, add, rename and delete them,
// and they're written with the right sheet index after sheets move.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { fromRows, getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { evaluate, recalc, unknownNames } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { findName, nameFor, nameProblem, nameTarget, removeName, renameIn, setName, shownName, visibleNames } from "../src/office/sheet/names.ts";
import { addCf, parseSqref } from "../src/office/sheet/cf.ts";
import { setDv } from "../src/office/sheet/dv.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const val = (b: Book, ref: string, si = 0) => { const p = parseA1(ref)!; return getCell(b.sheets[si], p.r, p.c)?.v ?? null; };
const book = () => recalc({ ...fromRows(newBook(["Data", "Other"]), 0, [[1], [2], [3], [{ f: "SUM(Qty)" }], [{ f: "Rate*10" }], [{ f: "Twice+Nope" }]]), names: [{ name: "Qty", ref: "Data!$A$1:$A$3" }, { name: "Rate", ref: "0.5" }, { name: "Twice", ref: "SUM(Qty)*2" }, { name: "Rate", ref: "9", sid: 2 }] });

test("formulas use names: ranges, values, names made of names, a sheet's own name first", () => {
  const b = book();
  assert.deepEqual([val(b, "A4"), val(b, "A5"), val(b, "A6")], [6, 5, "#NAME?"], "an unknown name is #NAME?, as in Excel");
  assert.deepEqual([evaluate(b, 0, "Rate"), evaluate(b, 1, "Rate"), evaluate(b, 1, "Twice")], [0.5, 9, 12], "Other has its own Rate");
  assert.deepEqual(unknownNames(b).names, ["Nope"]);
  const later = ops.setInput(b, 0, 0, 0, "10");
  assert.deepEqual([val(later, "A4")], [15], "a change in a named range reaches the formulas that use the name");
});

test("the Name Box: what it shows for a block, finding a name, where a name points", async () => {
  const { book: b } = await readXlsx(fixture("excel-parts.xlsx"));
  assert.deepEqual(visibleNames(b).map(shownName), ["Print_Area", "Print_Titles", "Qtys"]);
  assert.equal(nameFor(b, 0, { r1: 1, c1: 1, r2: 8, c2: 1 })?.name, "Qtys");
  assert.equal(nameFor(b, 0, { r1: 1, c1: 1, r2: 7, c2: 1 }), undefined);
  assert.deepEqual(nameTarget(b, findName(b, 0, "qtys")!), { si: 0, rect: { r1: 1, c1: 1, r2: 8, c2: 1 } });
  assert.deepEqual(nameTarget(b, findName(b, 0, "Print_Titles")!), { si: 0, rect: { r1: 0, c1: 0, r2: 0, c2: 16383 } });
  assert.equal(findName(b, 1, "Print_Area"), undefined, "the print area belongs to its own sheet");
  assert.equal(val(b, "F2"), 110, "=SUM(Qtys) works here");
});

test("names follow Excel's rules; renaming one changes every formula that uses it; deleting one leaves #NAME?", () => {
  let b = book();
  assert.deepEqual(["", "2go", "Big Total", "A1", "R1C1", "c", "TRUE", "Qty", "Total_2026", "_x"].map((n) => !!nameProblem(b, n, undefined)), [true, true, true, true, true, true, true, true, false, false]);
  assert.equal(nameProblem(b, "Rate", 1), null, "the same name may live on another sheet");
  b = addCf(b, 0, parseSqref("A1:A3"), { type: "expression", f: ["A1>Qty"], look: { b: 1 } });
  b = setDv(b, 0, parseSqref("B1"), { type: "list", f1: "Qty" });
  b = setName(b, b.names!.find((n) => n.name === "Qty")!, { name: "Units", ref: "Data!$A$1:$A$3" });
  assert.deepEqual([getCell(b.sheets[0], 3, 0)?.f, b.names!.find((n) => n.name === "Twice")?.ref, b.sheets[0].cf![0].rules[0].f, b.sheets[0].dv![0].f1], ["SUM(Units)", "SUM(Units)*2", ["A1>Units"], "Units"]);
  assert.equal(val(b, "A4"), 6);
  assert.equal(renameIn('Rate+"Rate"+RATE(1,2,3)+Data!A1', "Rate", "X"), 'X+"Rate"+RATE(1,2,3)+Data!A1', "not in text, not a function's name");
  assert.equal(renameIn("Units(1)+LET(units,2,units)", "Units", "X"), "X(1)+LET(units,2,units)", "a name called like a function is a LAMBDA, so it's renamed; a LET name isn't the defined one");
  b = removeName(b, b.names!.find((n) => n.name === "Units")!);
  assert.equal(val(b, "A4"), "#NAME?");
  b = setName(b, null, { name: "Units", ref: "Data!$A$1:$A$2" });
  assert.equal(val(b, "A4"), 3, "a name added later is picked up by formulas waiting for it");
});

test("names are written with each sheet's place, after sheets move, and come back the same", async () => {
  let b = book();
  b = ops.moveSheet(b, 1, 0); // Other first: Rate (Other's own) is now localSheetId 0
  const wb = strFromU8(unzipSync(await writeXlsx(b))["xl/workbook.xml"]);
  assert.match(wb, /<definedName name="Rate" localSheetId="0">9<\/definedName>/);
  assert.match(wb, /<definedName name="Qty">Data!\$A\$1:\$A\$3<\/definedName>/);
  const back = (await readXlsx(await writeXlsx(b))).book;
  assert.deepEqual(back.names!.map((n) => [n.name, n.ref, n.sid === undefined ? null : back.sheets.find((s) => s.id === n.sid)?.name]), [["Qty", "Data!$A$1:$A$3", null], ["Rate", "0.5", null], ["Twice", "SUM(Qty)*2", null], ["Rate", "9", "Other"]]);
  assert.equal(val(back, "A4", 1), 6);
});
