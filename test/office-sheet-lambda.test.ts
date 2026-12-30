// LET, LAMBDA and the functions that take one (MAP, REDUCE, SCAN, BYROW, BYCOL, MAKEARRAY, ISOMITTED), named LAMBDAs
// in the Name Manager, and how a formula reads a block: Excel 365's lifting in a dynamic formula, implicit intersection
// in an older one. Checked against what Excel for Mac worked out (excel-lambda.xlsx, excel-legacy.xlsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { editor, fromRows, getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { evaluate, recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { setName } from "../src/office/sheet/names.ts";
import { fromExcel, toExcel } from "../src/office/sheet/formula.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const at = (b: Book, a: string) => { const p = parseA1(a)!; return getCell(b.sheets[0], p.r, p.c); };
const vals = (b: Book, cells: string[]) => cells.map((a) => at(b, a)?.v ?? null);
/** Every result thrown away (and every spilled value), then worked out here. */
const fresh = (book: Book) => recalc({ ...book, sheets: book.sheets.map((sh) => { const ed = editor(sh); for (const [k, ch] of sh.chunks) for (const [i, cell] of ch) { const r = (k << 6) + (i >> 14), c = i & 16383; if (cell.f !== undefined) ed.set(r, c, { ...cell, v: null, e: undefined }); else if (cell.g) ed.set(r, c, undefined); } return ed.done(); }) });
const data = () => recalc(fromRows(newBook(["S"]), 0, [["Item", "Qty"], ["Bolts", 12], ["Nuts", 30], ["Washers", 8], ["Tape", 50]]));

const LAMBDA_CELLS = ["D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9", "D10", "F1", "F2", "F3", "F4", "G1", "G4", "H1", "H4", "I1", "J1", "L2", "F7", "F10", "F13", "F14", "F15"];
const EXCEL_SAID = [42, 25, 21, 42, 24, 5, "Hi Kim", "Hello Kim", 200, 29, 120, 300, 80, 500, 12, 100, 2, 2, 50, 11, 23, "Bolts:12", "Tape:50", "#NAME?", "#VALUE!", 104];

test("Excel's LET and LAMBDA workbook: read in Excel's own words, and every result worked out here as Excel did", async () => {
  const { book, warnings } = await readXlsx(fixture("excel-lambda.xlsx"));
  assert.deepEqual(warnings, [], "nothing it can't work out");
  assert.deepEqual(book.names?.map((n) => [n.name, n.ref]), [["Double", "LAMBDA(x,x*2)"], ["Greet", 'LAMBDA(who,[how],IF(ISOMITTED(how),"Hi ",how)&who)'], ["Hyp", "LAMBDA(a,b,SQRT(a^2+b^2))"]]);
  assert.equal(at(book, "D10")?.f, "LET(f,LAMBDA(t,t*t),f(5)+f(2))");
  assert.deepEqual(vals(book, LAMBDA_CELLS), EXCEL_SAID);
  const b = fresh(book);
  assert.deepEqual(vals(b, LAMBDA_CELLS), EXCEL_SAID);
  assert.equal(at(b, "F12")?.v, "#CALC!", "a cell that ends on a LAMBDA is #CALC!, as Excel shows it");
});

test("written back exactly as Excel wrote them: _xlfn., _xlpm. for each name in reach, _xlop. for an optional one", async () => {
  const src = unzipSync(fixture("excel-lambda.xlsx")), book = (await readXlsx(fixture("excel-lambda.xlsx"))).book;
  const z = unzipSync(await writeXlsx(fresh(book)));
  const names = (x: Record<string, Uint8Array>) => strFromU8(x["xl/workbook.xml"]).replace(/&quot;/g, '"').match(/<definedName[^>]*>[^<]*<\/definedName>/g);
  const fs = (x: Record<string, Uint8Array>) => strFromU8(x["xl/worksheets/sheet1.xml"]).replace(/&quot;/g, '"').match(/<f[^>]*>[^<]*<\/f>/g)!.map((f) => f.replace(/<f[^>]*>/, ""));
  assert.deepEqual(names(z), names(src));
  assert.deepEqual(fs(z), fs(src));
  // the mapping both ways, a LET name that shadows another, a parameter called like a function
  const f = "_xlfn.LET(_xlpm.x,2,_xlfn.LET(_xlpm.x,_xlpm.x*10,_xlpm.x+1))+x+_xlfn.LET(_xlpm.f,_xlfn.LAMBDA(_xlpm.t,[@Qty]*_xlpm.t),_xlpm.f(5))";
  assert.equal(fromExcel(f), "LET(x,2,LET(x,x*10,x+1))+x+LET(f,LAMBDA(t,[@Qty]*t),f(5))");
  assert.equal(toExcel(fromExcel(f)), f, "x outside the LETs is a defined name, left bare");
});

test("LETs, LAMBDAs, named ones with optional parts, and ones that call themselves", () => {
  let b = setName(data(), null, { name: "Tax", ref: "LAMBDA(amt,[rate],amt*IF(ISOMITTED(rate),0.08,rate))" });
  b = setName(b, null, { name: "Factorial", ref: "LAMBDA(n,IF(n<2,1,n*Factorial(n-1)))" });
  b = setName(b, null, { name: "Deep", ref: "LAMBDA(n,IF(n=0,0,1+Deep(n-1)))" });
  b = ops.setInputs(b, 0, [
    { r: 0, c: 3, text: "=Tax(B2)" }, { r: 1, c: 3, text: "=Tax(B2,0.1)" }, { r: 2, c: 3, text: "=Factorial(10)" }, { r: 3, c: 3, text: "=Deep(500)" }, { r: 4, c: 3, text: "=Deep(1100)" },
    { r: 5, c: 3, text: "=LET(k,3,add,LAMBDA(v,v+k),k+add(1))" }, { r: 6, c: 3, text: "=Tax()" }, { r: 7, c: 3, text: "=Tax(1,2,3)" }, { r: 8, c: 3, text: "=SUM(Tax)" },
    { r: 0, c: 5, text: "=MAKEARRAY(2,2,LAMBDA(r,c,r*c))" }, { r: 0, c: 8, text: "=BYCOL(A2:B5,LAMBDA(c,COUNTA(c)))" }, { r: 3, c: 5, text: "=SCAN(\"\",A2:A5,LAMBDA(a,v,a&LEFT(v,1)))" },
  ]);
  assert.deepEqual(vals(b, ["D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9"]), [0.96, 1.2, 3628800, 500, "#NUM!", 7, "#VALUE!", "#VALUE!", "#CALC!"]);
  assert.deepEqual(vals(b, ["F1", "G1", "F2", "G2", "I1", "J1", "F4", "F7"]), [1, 2, 2, 4, 4, 4, "B", "BNWT"]);
  // renaming a named LAMBDA renames its calls (and leaves a LET name of the same spelling alone)
  b = ops.setInput(b, 0, 9, 3, "=LET(tax,2,tax*3)+Tax(B3)");
  assert.equal(at(b, "D10")?.v, 8.4);
  b = setName(b, b.names!.find((n) => n.name === "Tax")!, { name: "Vat", ref: b.names!.find((n) => n.name === "Tax")!.ref });
  assert.deepEqual([at(b, "D1")?.f, at(b, "D10")?.f, at(b, "D10")?.v], ["Vat(B2)", "LET(tax,2,tax*3)+Vat(B3)", 8.4]);
  assert.equal(evaluate(b, 0, "LAMBDA(x,y,x*y)(6,7)"), 42);
});

const LEGACY_CELLS = ["D3", "D7", "E3", "E4", "E5", "E6", "E7", "E8", "E9", "F4", "H1", "H2", "H3", "H4", "I1", "J1", "J2", "J4", "K1", "K3", "L1", "L2", "L3", "L4"];

test("an older formula reads its own row's cell of a block; a dynamic one works place by place (Excel's own values)", async () => {
  const { book } = await readXlsx(fixture("excel-legacy.xlsx"));
  const excel = vals(book, LEGACY_CELLS);
  assert.deepEqual(excel.slice(0, 10).map((v) => (typeof v === "number" ? Number(v.toFixed(6)) : v)), [1, "#VALUE!", 1, 16, 92, 16, "#VALUE!", "#VALUE!", "#VALUE!", -0.045455], "older: IF(B2:B5>10…) in row 3 reads B3, in row 7 nothing; SUMPRODUCT and INDEX take arrays, MATCH doesn't");
  const b = fresh(book);
  assert.deepEqual(vals(b, LEGACY_CELLS).map((v) => (typeof v === "number" ? Number(v.toFixed(9)) : v)), excel.map((v) => (typeof v === "number" ? Number(v.toFixed(9)) : v)));
  // lifting: a function of one value given a block gives a block back
  const c = ops.setInputs(data(), 0, [{ r: 0, c: 3, text: "=LEN(A2:A5)" }, { r: 0, c: 4, text: "=ROUND(B2:B5/7,1)" }, { r: 0, c: 5, text: "=VLOOKUP(A3:A4,A2:B5,2,FALSE)" }, { r: 0, c: 6, text: "=UPPER(LEFT(A2:A5,3))" }]);
  assert.deepEqual(vals(c, ["D1", "D2", "D3", "D4", "E1", "E4", "F1", "F2", "G1", "G4"]), [5, 4, 7, 4, 1.7, 7.1, 30, 8, "BOL", "TAP"]);
});

test("a typed formula with one answer is written as a dynamic one when it reads a block or calls a LAMBDA, plainly otherwise", async () => {
  let b = setName(data(), null, { name: "Twice", ref: "LAMBDA(x,x*2)" });
  b = ops.setInputs(b, 0, [{ r: 0, c: 3, text: "=SUM(IF(B2:B5>10,1,0))" }, { r: 1, c: 3, text: "=LET(x,B2,x+1)" }, { r: 2, c: 3, text: "=Twice(B2)" }, { r: 3, c: 3, text: "=B2*2" }]);
  const sheet = strFromU8(unzipSync(await writeXlsx(b))["xl/worksheets/sheet1.xml"]);
  assert.match(sheet, /<c r="D1" cm="1"><f t="array" ref="D1">SUM\(IF\(B2:B5&gt;10,1,0\)\)<\/f><v>3<\/v>/);
  assert.match(sheet, /<c r="D2"><f>_xlfn\.LET\(_xlpm\.x,B2,_xlpm\.x\+1\)<\/f><v>13<\/v>/, "as Excel writes this one");
  assert.match(sheet, /<c r="D3" cm="1"><f t="array" ref="D3">Twice\(B2\)<\/f><v>24<\/v>/, "as Excel writes a named LAMBDA's call");
  assert.match(sheet, /<c r="D4"><f>B2\*2<\/f>/);
});
