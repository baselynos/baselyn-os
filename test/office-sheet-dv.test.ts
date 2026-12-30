// Data validation (src/office/sheet/dv.ts): rules read from a file Excel made, values checked the way Excel checks
// them, list choices, rules put on and taken off a selection, written the way Excel writes them, moved with the sheet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { fromRows, newBook, type Book, type Dv } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import { dateSerial } from "../src/office/sheet/format.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { alertOf, dvAt, listItems, passes, ruleWords, setDv } from "../src/office/sheet/dv.ts";
import { parseSqref } from "../src/office/sheet/cf.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const sheetXml = async (b: Book) => strFromU8(unzipSync(await writeXlsx(b))["xl/worksheets/sheet1.xml"]);
const on = (b: Book, s: string, dv: Omit<Dv, "ranges">) => setDv(b, 0, parseSqref(s), dv);

test("a list rule from Excel: its choices, what passes, and the alert", async () => {
  const { book } = await readXlsx(fixture("excel-rules.xlsx"));
  const d = dvAt(book, 0, 1, 4)!;
  assert.deepEqual({ ...d, xml: undefined }, { ranges: [{ r1: 1, c1: 4, r2: 6, c2: 4 }], type: "list", f1: '"Yes,No,Maybe"', blank: 1, prompt: { show: 1 }, alert: { show: 1 }, xml: undefined });
  assert.match(d.xml!, /^<dataValidation [^>]*xr:uid="\{BC6F1B5F-401D-CD49-BB88-69B1C1899B4F\}"/, "the element as Excel wrote it goes along, to be written again from itself");
  assert.deepEqual(listItems(book, 0, d, 1, 4), ["Yes", "No", "Maybe"]);
  assert.deepEqual(["no", "Maybe", "Perhaps", null].map((v) => passes(book, 0, 1, 4, v)), [true, true, false, true], "case doesn't count; emptying a cell isn't checked");
  assert.deepEqual(alertOf(d, ["Yes", "No", "Maybe"]), { style: "stop", title: "Not allowed here", text: "This cell takes one of the choices: Yes, No, Maybe." });
  assert.equal(dvAt(book, 0, 1, 3), undefined);
});

test("each kind of rule checks a value the way Excel does", () => {
  let b = recalc(fromRows(newBook(["Data", "Lists"]), 1, [["Red"], ["Green"], [null], ["Blue"]]));
  b = recalc(fromRows(b, 0, [[10, 3]]));
  b = on(b, "A2:A9", { type: "whole", f1: "1", f2: "$A$1" });
  b = on(b, "B2:B9", { type: "decimal", op: "greaterThan", f1: "B1" });
  b = on(b, "C2:C9", { type: "list", f1: "Lists!$A$1:$A$4" });
  b = on(b, "D2:D9", { type: "date", f1: String(dateSerial(2026, 1, 1)), f2: String(dateSerial(2026, 12, 31)) });
  b = on(b, "E2:E9", { type: "time", op: "lessThan", f1: "0.5" });
  b = on(b, "F2:F9", { type: "textLength", op: "lessThanOrEqual", f1: "5" });
  b = on(b, "G2:G9", { type: "custom", f1: "G2>A2" });
  const ok = (r: number, c: number, v: string | number | boolean) => passes(b, 0, r, c, v);
  assert.deepEqual([ok(1, 0, 5), ok(1, 0, 10), ok(1, 0, 11), ok(1, 0, 2.5), ok(1, 0, "x")], [true, true, false, false, false], "whole numbers from 1 to A1 (10)");
  assert.deepEqual([ok(1, 1, 3.5), ok(1, 1, 3), ok(2, 1, 2.9), ok(2, 1, -1)], [true, false, true, false], "more than B1 (3) for B2; the B1 moves with the row, so B3 compares with B2 (empty: 0)");
  assert.deepEqual([ok(1, 2, "green"), ok(1, 2, "Pink")], [true, false]);
  assert.deepEqual(listItems(b, 0, dvAt(b, 0, 1, 2)!, 1, 2), ["Red", "Green", "Blue"], "a range's blanks aren't choices");
  assert.deepEqual([ok(1, 3, dateSerial(2026, 6, 1)), ok(1, 3, dateSerial(2027, 1, 1))], [true, false]);
  assert.deepEqual([ok(1, 4, 0.25), ok(1, 4, 0.75)], [true, false], "a time before noon");
  assert.deepEqual([ok(1, 5, "Bolt"), ok(1, 5, "Washer"), ok(1, 5, 12345)], [true, false, true], "five characters at most (a number by its digits)");
  b = ops.setInput(b, 0, 1, 0, "4");
  assert.deepEqual([passes(b, 0, 1, 6, 5), passes(b, 0, 1, 6, 4)], [true, false], "a formula rule, worked out for the cell");
  assert.equal(ruleWords(dvAt(b, 0, 1, 0)!), "between 1 and $A$1");
});

test("putting a rule on a selection takes those cells from other rules; taking it off leaves the rest", () => {
  let b = recalc(newBook());
  b = on(b, "A1:A10", { type: "whole", f1: "0", f2: "9" });
  b = on(b, "A4:A5", { type: "list", f1: '"a,b"' });
  assert.deepEqual(b.sheets[0].dv!.map((d) => [d.type, d.ranges]), [["whole", [{ r1: 0, c1: 0, r2: 2, c2: 0 }, { r1: 5, c1: 0, r2: 9, c2: 0 }]], ["list", [{ r1: 3, c1: 0, r2: 4, c2: 0 }]]]);
  b = setDv(b, 0, parseSqref("A1:A10"), null);
  assert.equal(b.sheets[0].dv, undefined);
  b = on(b, "B2", { type: "any", prompt: { title: "Tip", text: "Anything goes", show: 1 } });
  assert.equal(b.sheets[0].dv?.length, 1, "any value with an input message is kept for the message");
});

test("rules are written the way Excel writes them, come back the same, and keep newer Excel's own", async () => {
  let b = recalc(fromRows(newBook(["Data", "Lists"]), 1, [["Red"], ["Green"]]));
  b = on(b, "A2:A5", { type: "list", f1: '"Yes,No"', blank: 1, prompt: { title: "Pick one", text: "Yes or no", show: 1 }, alert: { show: 1 } });
  b = on(b, "B2:B5", { type: "decimal", op: "greaterThanOrEqual", f1: "0", alert: { style: "warning", title: "Check", text: "Positive, please", show: 1 } });
  b = on(b, "C2", { type: "list", f1: "Lists!$A$1:$A$2", noArrow: 1 });
  const xml = await sheetXml(b);
  assert.match(xml, /<dataValidations count="3"><dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" promptTitle="Pick one" prompt="Yes or no" sqref="A2:A5"><formula1>&quot;Yes,No&quot;<\/formula1><\/dataValidation>/);
  assert.match(xml, /<dataValidation type="decimal" errorStyle="warning" operator="greaterThanOrEqual" showErrorMessage="1" errorTitle="Check" error="Positive, please" sqref="B2:B5"><formula1>0<\/formula1><\/dataValidation>/);
  assert.match(xml, /<dataValidation type="list" showDropDown="1" sqref="C2"><formula1>Lists!\$A\$1:\$A\$2<\/formula1><\/dataValidation><\/dataValidations>/);
  assert.ok(xml.indexOf("<dataValidations") > xml.indexOf("</sheetData>") && xml.indexOf("<dataValidations") < xml.indexOf("<pageMargins"), "in its place among the sheet's parts");
  const back = (await readXlsx(await writeXlsx(b))).book;
  assert.deepEqual(back.sheets[0].dv?.map(({ xml: _x, ...d }) => d), b.sheets[0].dv?.map(({ xml: _x, ...d }) => d)); // (read back, each is the element as written)
  // a list on another sheet as Excel 2010 kept it, in its x14 extension: read, checked and written back there
  const z = unzipSync(await writeXlsx(recalc(fromRows(newBook(["Data", "Lists"]), 1, [["Red"], ["Green"]]))));
  z["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet1.xml"]).replace("</worksheet>", '<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:dataValidations count="1" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"><x14:dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1"><x14:formula1><xm:f>Lists!$A$1:$A$2</xm:f></x14:formula1><xm:sqref>D2:D4</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst></worksheet>'));
  let old = (await readXlsx(zipSync(z))).book;
  assert.deepEqual([dvAt(old, 0, 1, 3)?.x14, passes(old, 0, 1, 3, "red"), passes(old, 0, 1, 3, "pink")], [1, true, false]);
  old = ops.renameSheet(old, 1, "Colours");
  assert.match(await sheetXml(old), /<x14:dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1"><x14:formula1><xm:f>Colours!\$A\$1:\$A\$2<\/xm:f><\/x14:formula1><xm:sqref>D2:D4<\/xm:sqref><\/x14:dataValidation>/);
});

test("rules move with inserted and deleted rows and columns", () => {
  let b = recalc(newBook());
  b = on(b, "B2:B5", { type: "custom", f1: "B2<>$A$1" });
  b = ops.insertRows(b, 0, 0, 1);
  assert.deepEqual([b.sheets[0].dv![0].ranges, b.sheets[0].dv![0].f1], [[{ r1: 2, c1: 1, r2: 5, c2: 1 }], "B3<>$A$2"]);
  b = ops.deleteRows(b, 0, 2, 1);
  assert.deepEqual([b.sheets[0].dv![0].ranges, b.sheets[0].dv![0].f1], [[{ r1: 2, c1: 1, r2: 4, c2: 1 }], "B3<>$A$2"], "the first row went: the formula is written for the next one");
  b = ops.deleteCols(b, 0, 1, 1);
  assert.equal(b.sheets[0].dv, undefined);
});
