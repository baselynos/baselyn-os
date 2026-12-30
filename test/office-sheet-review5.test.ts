// The fifth Codex review of Spreadsheets: each finding as a test that failed before its fix (the classes they belong
// to have their own tests: the edit-sequence test, the function oracle).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped } from "fflate";
import { editor, fromRows, getCell, newBook, parseA1, rectA1, withSheet, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { addCf, clearCf } from "../src/office/sheet/cf.ts";
import { setDv } from "../src/office/sheet/dv.ts";
import { shiftAnchor, type Anchor } from "../src/office/sheet/drawing.ts";

const FIX = new URL("./fixtures/office/sheet/", import.meta.url);
const fixture = (n: string) => new Uint8Array(readFileSync(new URL(n, FIX)));
const at = (b: Book, a: string, si = 0) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const reread = async (b: Book) => (await readXlsx(await writeXlsx(b))).book;
const typed = (b: Book, si: number, cells: Record<string, string>) => ops.setInputs(b, si, Object.entries(cells).map(([a, text]) => { const p = parseA1(a)!; return { r: p.r, c: p.c, text }; }));
const cut = (b: Book, si: number, from: string, toSi: number, to: string) => {
  const [x, y = x] = from.split(":"), p1 = parseA1(x)!, p2 = parseA1(y)!, d = parseA1(to)!;
  return ops.paste(b, toSi, d.r, d.c, ops.copy(b, si, { r1: p1.r, c1: p1.c, r2: p2.r, c2: p2.c }, true));
};
async function made(rows: (string | number | null)[][], patch: (z: Unzipped) => void): Promise<Uint8Array> {
  const z = unzipSync(await writeXlsx(recalc(fromRows(newBook(["S"]), 0, rows))));
  patch(z);
  return zipSync(z);
}
const put = (z: Unzipped, p: string, fn: (s: string) => string) => { z[p] = strToU8(fn(strFromU8(z[p]))); };

test("1. an older array formula (Ctrl+Shift+Enter) cut and pasted moves whole, its range along; part of one can't be cut", async () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[10], [20]]));
  b = typed(b, 0, { D1: "=TRANSPOSE(A1:A2)" });
  const ed = editor(b.sheets[0]), d1 = ed.get(0, 3)!;
  ed.set(0, 3, { f: d1.f, v: null, a: "D1:E1" }); // the array formula as an older file writes it, over D1:E1
  b = recalc(withSheet(b, 0, ed.done()));
  b = await reread(b);
  assert.deepEqual([at(b, "D1")?.v, at(b, "E1")?.v, at(b, "D1")?.a], [10, 20, "D1:E1"]);
  assert.throws(() => cut(b, 0, "D1", 0, "G1"), /part of an array/);
  const moved = cut(b, 0, "D1:E1", 0, "G1");
  assert.deepEqual([at(moved, "G1")?.f, at(moved, "G1")?.a, at(moved, "G1")?.v, at(moved, "H1")?.v, at(moved, "D1")], ["TRANSPOSE(A1:A2)", "G1:H1", 10, 20, undefined]);
  const back = await reread(moved);
  assert.deepEqual([at(back, "G1")?.f, at(back, "G1")?.a, at(back, "G1")?.v, at(back, "H1")?.v], ["TRANSPOSE(A1:A2)", "G1:H1", 10, 20]);
});

test("2. a pivot table's source cut to another sheet is saved there", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  book = ops.addSheet(book, "MovedData");
  const data = book.sheets.findIndex((s) => s.name === "Data"), moved = book.sheets.findIndex((s) => s.name === "MovedData");
  book = cut(book, data, "A1:D9", moved, "A1");
  const pv = book.sheets.flatMap((s) => s.pivots ?? [])[0];
  assert.deepEqual(pv.src, { sheet: "MovedData", ref: "A1:D9" });
  const z = unzipSync(await writeXlsx(book)), cache = strFromU8(z["xl/pivotCache/pivotCacheDefinition1.xml"]);
  assert.match(cache, /<worksheetSource ref="A1:D9" sheet="MovedData"\/>|<worksheetSource sheet="MovedData" ref="A1:D9"\/>/);
  assert.deepEqual((await readXlsx(zipSync(z))).book.sheets.flatMap((s) => s.pivots ?? [])[0].src, { sheet: "MovedData", ref: "A1:D9" });
});

test("3. a rule or validation cleared from its first cell reads from where its cells are now (B2>0 on A2:A3)", async () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[1, 5], [2, 0], [3, 7]]));
  b = addCf(b, 0, [{ r1: 0, c1: 0, r2: 2, c2: 0 }], { type: "expression", f: ["B1>0"], look: { b: 1 } } as never);
  b = setDv(b, 0, [{ r1: 0, c1: 0, r2: 2, c2: 0 }], { type: "custom", f1: "B1>=0" } as never);
  const c = clearCf(b, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }]);
  assert.deepEqual(c.sheets[0].cf?.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f![0]]), [["A2:A3", "B2>0"]]);
  const d = setDv(b, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], null);
  assert.deepEqual(d.sheets[0].dv?.map((x) => [x.ranges.map(rectA1).join(" "), x.f1]), [["A2:A3", "B2>=0"]]);
  // and deleting its first row: the rest reads what it read
  const e = ops.shiftCells(b, 0, "row", 0, -1);
  assert.deepEqual(e.sheets[0].cf?.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f![0]]), [["A1:A2", "B1>0"]]);
  assert.deepEqual((await reread(c)).sheets[0].cf?.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f![0]]), [["A2:A3", "B2>0"]]);
});

test("4. a sparkline cut to another sheet keeps its group's own settings: a custom axis, its colours", async () => {
  let { book } = await readXlsx(fixture("excel-sparklines.xlsx"));
  const g = book.sheets[0].spark!.find((x) => x.look.max === 100)!, s = g.items[0];
  book = ops.addSheet(book, "Moved");
  book = ops.paste(book, 1, 0, 0, ops.copy(book, 0, { r1: s.r, c1: s.c, r2: s.r, c2: s.c }, true));
  const xml = strFromU8(unzipSync(await writeXlsx(book))["xl/worksheets/sheet2.xml"]);
  assert.match(xml, /<x14:sparklineGroup[^>]*manualMax="100"[^>]*manualMin="0"[^>]*minAxisType="custom"[^>]*maxAxisType="custom"/);
  assert.match(xml, /<x14:colorSeries rgb="FF376092"\/>/);
  const back = (await reread(book)).sheets[1].spark![0];
  assert.deepEqual([back.look.minType, back.look.max, back.items.length], ["custom", 100, 1]);
});

test("5. validation under another prefix, beside a conflicting local x14, is written under a prefix bound to its namespace", async () => {
  const X14 = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main", XM = "http://schemas.microsoft.com/office/excel/2006/main";
  const bytes = await made([[1], [2]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s.replace("</worksheet>", `<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:p="${X14}"><p:dataValidations count="1" xmlns:xm="${XM}"><p:dataValidation type="list" allowBlank="1" xmlns:x14="urn:other"><p:formula1><xm:f>$A$1:$A$2</xm:f></p:formula1><xm:sqref>C1</xm:sqref></p:dataValidation></p:dataValidations></ext></extLst></worksheet>`)));
  const { book } = await readXlsx(bytes);
  assert.deepEqual(book.sheets[0].dv?.map((d) => [d.type, d.f1]), [["list", "$A$1:$A$2"]]);
  const back = await reread(ops.setInputs(book, 0, [{ r: 5, c: 5, text: "x" }]));
  assert.deepEqual(back.sheets[0].dv?.map((d) => [d.type, d.f1, d.ranges.map(rectA1).join(" ")]), [["list", "$A$1:$A$2", "C1"]]);
});

test("6. an inline string with a phonetic reading keeps it when another cell is edited", async () => {
  const bytes = await made([["x"]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s.replace(/<c r="A1"[^>]*>[\s\S]*?<\/c>/, '<c r="A1" t="inlineStr"><is><t>東京</t><rPh sb="0" eb="2"><t>とうきょう</t></rPh><phoneticPr fontId="1"/></is></c>')));
  const { book } = await readXlsx(bytes);
  assert.equal(at(book, "A1")?.v, "東京");
  const z = unzipSync(await writeXlsx(ops.setInputs(book, 0, [{ r: 0, c: 1, text: "edited" }])));
  const all = Object.values(z).map((b) => strFromU8(b)).join("");
  assert.match(all, /<rPh sb="0" eb="2"><t>とうきょう<\/t><\/rPh>/);
  assert.equal(at((await readXlsx(zipSync(z))).book, "A1")?.v, "東京");
});

test("7. anchors follow editAs: absolute stays, oneCell moves and keeps its size, twoCell moves and stretches", () => {
  const two = (editAs?: string): Anchor => ({ k: "two", from: { r: 1, c: 1, dx: 0, dy: 0 }, to: { r: 15, c: 3, dx: 0, dy: 0 }, ...(editAs ? { editAs } : {}) });
  assert.deepEqual([shiftAnchor(two("absolute"), "row", 0, 1).from.r, shiftAnchor(two("absolute"), "row", 0, 1).to!.r], [1, 15], "absolute: nothing moves");
  assert.deepEqual([shiftAnchor(two("oneCell"), "row", 0, 1).from.r, shiftAnchor(two("oneCell"), "row", 0, 1).to!.r], [2, 16], "oneCell: moved, same size");
  assert.deepEqual([shiftAnchor(two("oneCell"), "row", 5, 2).from.r, shiftAnchor(two("oneCell"), "row", 5, 2).to!.r], [1, 15], "oneCell: rows inside don't stretch it");
  assert.deepEqual([shiftAnchor(two(), "row", 5, 2).from.r, shiftAnchor(two(), "row", 5, 2).to!.r], [1, 17], "twoCell: stretched");
  assert.deepEqual([shiftAnchor(two(), "row", 0, 1).from.r, shiftAnchor(two(), "row", 0, 1).to!.r], [2, 16]);
});

test("F. anchors as Excel moves them: every kind, rows and columns inserted and deleted above, inside and before (Excel's own file)", async () => {
  // anchors-oracle-in.xlsx: seven sheets with the same five rectangles (twoCellAnchor editAs twoCell, oneCell and
  // absolute; a oneCellAnchor; an absoluteAnchor), one insert or delete on each in Excel, saved as excel-anchors.xlsx
  const OPS: Record<string, ["row" | "col", number, number]> = { rowsAbove: ["row", 0, 2], rowsInside: ["row", 4, 1], rowsDelInside: ["row", 3, -1], rowsDelAbove: ["row", 0, -2], colsInside: ["col", 2, 1], colsDelInside: ["col", 2, -1], colsAbove: ["col", 0, 1] };
  let b = (await readXlsx(fixture("anchors-oracle-in.xlsx"))).book;
  b.sheets.forEach((sh, si) => { const [axis, at, n] = OPS[sh.name]; b = ops.shiftCells(b, si, axis, at, n); });
  const ours = await reread(b), excel = (await readXlsx(fixture("excel-anchors.xlsx"))).book;
  const place = (a: Anchor) => JSON.stringify({ ...a, editAs: a.editAs === "twoCell" ? undefined : a.editAs }); // (twoCell is the default Excel leaves unsaid)
  let n = 0;
  for (const sh of excel.sheets) {
    const mine = ours.sheets.find((s) => s.name === sh.name)!;
    sh.drawing!.items.forEach((it, i) => { assert.equal(place(mine.drawing!.items[i].anchor), place(it.anchor), `${sh.name}, shape ${i + 1}`); n++; });
  }
  assert.equal(n, 35);
});

test("8–9. CHOOSE and IFS lay every block among their arguments over the biggest (Excel: 21; a spill of 1;2)", () => {
  let b = recalc(newBook(["S"]));
  b = typed(b, 0, { A1: "=SUM(CHOOSE({1,2},{1;2;3},{4;5;6}))", C1: "=IFS(FALSE,0,{TRUE;FALSE},1,TRUE,2)", E1: "=SWITCH(2,1,\"a\",{10;20})" });
  assert.equal(at(b, "A1")?.v, 21);
  assert.deepEqual([at(b, "C1")?.v, at(b, "C2")?.v], [1, 2]);
  assert.deepEqual([at(b, "E1")?.v, at(b, "E2")?.v], [10, 20]);
});

test("10–11. a blank cell is a blank: MAP gets it (5+1, blank+1), and a spill may start with one (0;5)", () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[5], [null]]));
  b = typed(b, 0, { C1: "=MAP(A1:A2,LAMBDA(x,x+1))", E1: "=A2:A3", G1: "=A3:A4" });
  b = typed(b, 0, { A3: "5" });
  assert.deepEqual([at(b, "C1")?.v, at(b, "C2")?.v], [6, 1]);
  assert.deepEqual([at(b, "E1")?.v, at(b, "E1")?.e, at(b, "E2")?.v], [0, undefined, 5]);
  assert.deepEqual([at(b, "G1")?.v, at(b, "G2")?.v], [5, 0]);
});
