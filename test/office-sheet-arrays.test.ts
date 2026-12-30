// Dynamic arrays (Excel 365's): a formula whose answer is a block spills it into the cells below and right, #SPILL!
// when something's in the way, D2# names the block; legacy array formulas fill their own block. Read from what Excel
// for Mac wrote (excel-dynamic.xlsx), worked out the way Excel worked them out, and written the way Excel writes them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync, zipSync, strToU8 } from "fflate";
import { editor, fromRows, getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { evaluate, recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { fromExcel, toExcel } from "../src/office/sheet/formula.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const files = async (b: Book) => { const z = unzipSync(await writeXlsx(b)); return (p: string) => (z[p] ? strFromU8(z[p]) : undefined); };
const at = (b: Book, a: string, si = 0) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const v = (b: Book, a: string) => at(b, a)?.v;
const data = () => recalc(fromRows(newBook(["Data"]), 0, [["Item", "Qty"], ["Bolts", 12], ["Nuts", 30], ["Bolts", 8], ["Tape", 50]]));

test("Excel's dynamic arrays are read with what they spilled, and worked out here as Excel did", async () => {
  const { book } = await readXlsx(fixture("excel-dynamic.xlsx"));
  assert.deepEqual([at(book, "D2")?.dyn, at(book, "D2")?.a, at(book, "E2")?.g, at(book, "N2")?.dyn, at(book, "N2")?.a, at(book, "N3")?.g], [1, "D2:E5", 1, undefined, "N2:N5", 1], "SORT spills (dynamic); N2:N5 is a legacy array");
  assert.equal(at(book, "D8")?.f, "SUM(G2#)", "_xlfn.ANCHORARRAY(G2) reads as G2#");
  const cleared = { ...book, sheets: book.sheets.map((sh) => { const ed = editor(sh); for (const [k, ch] of sh.chunks) for (const [i, cell] of ch) if (cell.f !== undefined) ed.set((k << 6) + (i >> 14), i & 16383, { ...cell, v: null }); return ed.done(); }) };
  const b = recalc(cleared);
  const want: Record<string, unknown> = { D2: "Tape", E2: 50, D5: "Bolts", E5: 8, G2: 1, H4: 6, J2: "Bolts", J4: "Tape", L2: "Bolts", M4: 50, N2: 24, N5: 100, P2: "Bolts", P5: "Tape", D8: 21, E8: 3, D10: "#VALUE!" };
  for (const [a, x] of Object.entries(want)) assert.equal(v(b, a), x, `${a}: Excel says ${x}`);
});

test("written back the way Excel writes them: the block, the dynamic-array metadata, plain spilled values", async () => {
  const { book } = await readXlsx(fixture("excel-dynamic.xlsx"));
  const x = await files(ops.setInput(book, 0, 1, 1, "40"));
  const sheet = x("xl/worksheets/sheet1.xml")!;
  assert.match(sheet, /<c r="D2" t="str" cm="1"><f t="array" ref="D2:E5">_xlfn\._xlws\.SORT\(A2:B5,2,-1\)<\/f><v>Tape<\/v><\/c><c r="E2"><v>50<\/v><\/c>/);
  assert.match(sheet, /<c r="N2"><f t="array" ref="N2:N5">B2:B5\*2<\/f><v>80<\/v><\/c>/, "a legacy array stays one, with no cm");
  assert.match(sheet, /<c r="D8"><f>SUM\(_xlfn\.ANCHORARRAY\(G2\)\)<\/f>/);
  // a new workbook gets the metadata part, its relationship and content type
  let b = ops.setInputs(data(), 0, [{ r: 1, c: 3, text: "=SEQUENCE(3,2)" }, { r: 1, c: 6, text: "=SUM(1,2)" }, { r: 2, c: 6, text: "=SUM(IF(B2:B5>10,1,0))" }]);
  const y = await files(b);
  assert.match(y("xl/worksheets/sheet1.xml")!, /<c r="D2" cm="1"><f t="array" ref="D2:E4">_xlfn\.SEQUENCE\(3,2\)<\/f><v>1<\/v><\/c><c r="E2"><v>2<\/v><\/c><c r="G2"><f>SUM\(1,2\)<\/f>/, "a formula with one answer and nothing block-like is written plainly");
  assert.match(y("xl/worksheets/sheet1.xml")!, /<c r="G3" cm="1"><f t="array" ref="G3">SUM\(IF\(B2:B5&gt;10,1,0\)\)<\/f><v>3<\/v>/, "one that reads a block is a dynamic one over its own cell, so Excel works it out as typed (3, not the 1 an older formula gets)");
  assert.match(y("xl/metadata.xml")!, /<metadataType name="XLDAPR"[^>]*\/><\/metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="\{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3\}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"\/><\/ext><\/extLst><\/bk><\/futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"\/><\/bk><\/cellMetadata>/);
  assert.match(y("xl/_rels/workbook.xml.rels")!, /relationships\/sheetMetadata" Target="metadata\.xml"/);
  assert.match(y("[Content_Types].xml")!, /PartName="\/xl\/metadata\.xml" ContentType="application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheetMetadata\+xml"/);
  // blocked: Excel keeps #SPILL! as a rich value, so the file says #VALUE! (Excel works it out again on open)
  b = ops.setInput(b, 0, 2, 4, "in the way");
  assert.equal(v(b, "D2"), "#SPILL!");
  assert.match((await files(b))("xl/worksheets/sheet1.xml")!, /<c r="D2" t="e" cm="1"><f t="array" ref="D2">_xlfn\.SEQUENCE\(3,2\)<\/f><v>#VALUE!<\/v><\/c>/);
  // the read-back round trip keeps it dynamic
  const back = (await readXlsx(await writeXlsx(ops.setInput(b, 0, 2, 4, "")))).book;
  assert.deepEqual([at(back, "D2")?.dyn, at(back, "D2")?.a, at(back, "E4")?.g, v(back, "E4")], [1, "D2:E4", 1, 6]);
});

test("spilling: grows and shrinks, #SPILL! when something's in the way and back when it's gone, D2# follows it", () => {
  let b = ops.setInput(data(), 0, 1, 6, "=SEQUENCE(3,2)");
  b = ops.setInputs(b, 0, [{ r: 7, c: 3, text: "=SUM(G2#)" }, { r: 7, c: 4, text: "=H3*10" }]);
  assert.deepEqual([at(b, "G2")?.a, v(b, "H4"), v(b, "D8"), v(b, "E8")], ["G2:H4", 6, 21, 40]);
  b = ops.setInput(b, 0, 1, 6, "=SEQUENCE(4,2)");
  assert.deepEqual([at(b, "G2")?.a, v(b, "H5"), v(b, "D8")], ["G2:H5", 8, 36]);
  b = ops.setInput(b, 0, 3, 7, "x");
  assert.deepEqual([v(b, "G2"), v(b, "G3"), v(b, "D8"), v(b, "E8")], ["#SPILL!", undefined, "#SPILL!", 0], "blocked: the block empties and #SPILL! carries on through G2#");
  b = ops.setInput(b, 0, 3, 7, "");
  assert.deepEqual([v(b, "G2"), v(b, "H4"), v(b, "D8")], [1, 6, 36]);
  b = ops.clear(b, 0, [{ r: 2, c: 6, r2: 2, c2: 6 } as never]);
  assert.equal(v(b, "G3"), 3, "a spilled value can't be cleared on its own (as in Excel)");
  b = ops.setInput(b, 0, 1, 6, "=5");
  assert.deepEqual([v(b, "G2"), v(b, "G3"), v(b, "H3"), v(b, "D8"), v(b, "E8")], [5, undefined, undefined, 5, 0], "one answer: what it spilled goes");
  b = ops.setInputs(b, 0, [{ r: 1, c: 9, text: "=UNIQUE(A2:A5)" }]);
  b = ops.insertRows(b, 0, 0, 1);
  assert.deepEqual([at(b, "J3")?.a, v(b, "J5")], ["J3:J5", "Tape"], "rows put in above: the block moves with its cells");
  b = ops.setInput(b, 0, 2, 0, "Washers");
  assert.deepEqual([at(b, "J3")?.a, v(b, "J3"), v(b, "J6")], ["J3:J6", "Washers", "Tape"]);
  b = ops.setInput(b, 0, 2, 9, "");
  assert.deepEqual([v(b, "J4"), v(b, "J6")], [undefined, undefined], "the formula deleted: its spilled values go");
});

test("the array functions work out as Excel's do", () => {
  const b = data(), e = (f: string) => evaluate(b, 0, f);
  assert.equal(e("ROWS(FILTER(A2:B5,B2:B5>10))"), 3);
  assert.equal(e("FILTER(A2:A5,B2:B5>100,\"none\")"), "none");
  assert.equal(e("FILTER(A2:A5,B2:B5>100)"), "#CALC!");
  assert.equal(e("SUM(SEQUENCE(4))"), 10);
  assert.equal(e("INDEX(SEQUENCE(2,3,10,10),2,3)"), 60);
  assert.equal(e("INDEX(SORT(A2:B5,2,-1),1,1)"), "Tape");
  assert.equal(e("INDEX(SORTBY(A2:A5,B2:B5,1),1)"), "Bolts");
  assert.equal(e("ROWS(UNIQUE(A2:A5))"), 3);
  assert.equal(e("ROWS(UNIQUE(A2:A5,,TRUE))"), 2, "exactly once: Nuts and Tape");
  assert.equal(e("COLUMNS(TOROW(A2:B3))"), 4);
  assert.equal(e("ROWS(RANDARRAY(3,2))"), 3);
  assert.equal(e("HYPERLINK(\"https://example.com\",\"the site\")"), "the site");
  assert.deepEqual([fromExcel("SUM(_xlfn.ANCHORARRAY(Data!G2))"), toExcel("SUM(Data!G2#)+UNIQUE(A1:A3)+SORT(A1:A3)")], ["SUM(Data!G2#)", "SUM(_xlfn.ANCHORARRAY(Data!G2))+_xlfn.UNIQUE(A1:A3)+_xlfn._xlws.SORT(A1:A3)"]);
});

test("a workbook whose metadata has no dynamic arrays yet gets them added beside what it had", async () => {
  // a workbook with value metadata only (pictures in cells): our own small one, then a dynamic array typed into it
  const z = unzipSync(await writeXlsx(data()));
  z["xl/metadata.xml"] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xlrd="http://schemas.microsoft.com/office/spreadsheetml/2017/richdata"><metadataTypes count="1"><metadataType name="XLRICHVALUE" minSupportedVersion="120000"/></metadataTypes><futureMetadata name="XLRICHVALUE" count="1"><bk><extLst><ext uri="{3e2802c4-a4d2-4d8b-9148-e3be6c30e623}"><xlrd:rvb i="0"/></ext></extLst></bk></futureMetadata><valueMetadata count="1"><bk><rc t="1" v="0"/></bk></valueMetadata></metadata>');
  z["xl/_rels/workbook.xml.rels"] = strToU8(strFromU8(z["xl/_rels/workbook.xml.rels"]).replace("</Relationships>", '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata" Target="metadata.xml"/></Relationships>'));
  const { book } = await readXlsx(zipSync(z));
  const meta = (await files(ops.setInput(book, 0, 1, 3, "=SEQUENCE(2)")))("xl/metadata.xml")!;
  assert.match(meta, /<metadataTypes count="2"><metadataType name="XLRICHVALUE"[^>]*\/><metadataType name="XLDAPR"/);
  assert.match(meta, /<futureMetadata name="XLRICHVALUE"[\s\S]*<\/futureMetadata><futureMetadata(?: xmlns:xda="[^"]*")? name="XLDAPR" count="1">[\s\S]*<cellMetadata count="1"><bk><rc t="2" v="0"\/><\/bk><\/cellMetadata><valueMetadata/);
});

test("a newer function this editor doesn't know keeps Excel's prefix, so the file never gets a bare name Excel calls #NAME?", () => {
  for (const f of ['_xlfn.IMAGE("https://example.invalid/x.png")', "_xlfn.WEBSERVICE(A1)", "_xlfn.SORT(A1:A3)"]) {
    assert.equal(fromExcel(f), f);
    assert.equal(toExcel(fromExcel(f)), f);
  }
  // the ones it knows come off on the way in and go back on the way out, Excel's way
  assert.equal(fromExcel("_xlfn.XLOOKUP(1,A1:A3,B1:B3)+_xlfn._xlws.FILTER(A1:A3,B1:B3>1)"), "XLOOKUP(1,A1:A3,B1:B3)+FILTER(A1:A3,B1:B3>1)");
  assert.equal(toExcel("xlookup(1,A1:A3,B1:B3)+filter(A1:A3,B1:B3>1)"), "_xlfn.XLOOKUP(1,A1:A3,B1:B3)+_xlfn._xlws.FILTER(A1:A3,B1:B3>1)");
});
