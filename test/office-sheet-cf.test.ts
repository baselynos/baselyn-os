// Conditional formatting (src/office/sheet/cf.ts): rules read from files Excel for Mac made, worked out the way Excel
// draws them, written back the way Excel writes them, and moved with inserted and deleted rows and columns.
// excel-cf-kinds.xlsx holds one rule of most kinds as Excel wrote them (its own formulas for dates, blanks and errors).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { getCell, newBook, fromRows, type Book, type CfRule } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { addCf, clearCf, describe, moveCf, painter, parseSqref, removeCf, ruleFormula, setCf } from "../src/office/sheet/cf.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const sheetXml = async (b: Book, i = 1) => strFromU8(unzipSync(await writeXlsx(b))[`xl/worksheets/sheet${i}.xml`]);
const red = { fill: "#FFC7CE", color: "#9C0006" };

test("rules from Excel: what each says, and what it paints, as Excel draws it", async () => {
  const { book } = await readXlsx(fixture("excel-rules.xlsx"));
  const cf = book.sheets[0].cf!;
  assert.deepEqual(cf.flatMap((b) => b.rules.map((r) => [r.pri, describe(r)])).sort((a, b) => (a[0] as number) - (b[0] as number)),
    [[1, "Value > 20"], [2, "Data bar"], [3, "Colour scale (2 colours)"], [4, "Icons: 3 traffic lights"], [5, "Formula: =$B2>20"]]);
  const bar = cf[1].rules[0].bar!;
  assert.deepEqual([bar.minL, bar.maxL, bar.c, !!bar.ext], [0, 100, "#638EC6", true], "the newer (x14) settings of the bar are read");
  const p = painter(book, 0)!;
  assert.equal(p(1, 1)?.fill, "#ff893e", "B2 (10) is part way along the colour scale");
  assert.equal(p(2, 1)?.fill, "#FFC7CE", "B3 (25 > 20): the first rule's fill wins over the scale");
  assert.equal(p(4, 1)?.fill, "#FF7128", "B5 (3): the lowest value takes the scale's first colour");
  assert.deepEqual([p(2, 0)?.b, p(1, 0)], [1, null], "the formula rule makes A3 bold (its row is over 20), not A2");
  assert.deepEqual([p(4, 2)?.icon, p(5, 2)?.icon, p(1, 2)?.icon], [{ set: "3TrafficLights1", i: 2, n: 3 }, { set: "3TrafficLights1", i: 1, n: 3 }, { set: "3TrafficLights1", i: 0, n: 3 }]);
  assert.deepEqual([p(4, 2)?.bar?.to, p(1, 2)?.bar?.to.toFixed(3)], [1, "0.086"]);
  // values change, the picture changes
  const later = ops.setInput(book, 0, 1, 1, "30");
  assert.equal(painter(later, 0)!(1, 1)?.fill, "#FFC7CE");
});

test("Excel's own formulas for text, date, blank and error rules are the ones written here", async () => {
  const { book } = await readXlsx(fixture("excel-cf-kinds.xlsx"));
  const rules = book.sheets[0].cf!.flatMap((b) => b.rules.map((r) => ({ r, at: b.ranges[0] })));
  let checked = 0;
  for (const { r, at } of rules) {
    const mine = ruleFormula(r, `${String.fromCharCode(65 + at.c1)}${at.r1 + 1}`);
    if (!mine) continue;
    assert.equal(mine, r.f?.[0], `${describe(r)}`);
    checked++;
  }
  assert.equal(checked, 14, "ten date periods, blanks, not blanks, errors, not errors");
  assert.deepEqual(rules.filter(({ r }) => ["top10", "aboveAverage", "cellIs"].includes(r.type)).map(({ r }) => describe(r)), ["Top 10", "Above average", "Value between 5 and 20"]);
});

test("new rules of every kind are written the way Excel writes them, and come back the same", async () => {
  let book = recalc(fromRows(newBook(["Data", "Other"]), 0, [["Item", "Qty"], ["Bolt", 10], ["Nut", 25], ["Washer", -4], ["bolt", 3], [null, null]]));
  const add = (s: string, rule: Omit<CfRule, "pri">) => { book = addCf(book, 0, parseSqref(s), rule); };
  add("A2:A6", { type: "containsText", op: "containsText", text: "o", f: [ruleFormula({ type: "containsText", text: "o" }, "A2")!], look: red });
  add("A2:A6", { type: "duplicateValues", look: { b: 1 } });
  add("B2:B6", { type: "cellIs", op: "between", f: ["5", "20"], look: { i: 1 } });
  add("B2:B6", { type: "top10", rank: 50, pct: 1, bottom: 1, look: { u: 1 } });
  add("B2:B6", { type: "colorScale", scale: { v: [{ t: "min" }, { t: "percentile", v: "50" }, { t: "max" }], c: ["#F8696B", "#FFEB84", "#63BE7B"] } });
  add("B2:B6", { type: "dataBar", bar: { v: [{ t: "min" }, { t: "max" }], c: "#63C384", minL: 0, maxL: 100 } });
  add("B2:B6", { type: "iconSet", icons: { set: "3Arrows", v: [{ t: "percent", v: "0" }, { t: "percent", v: "33" }, { t: "percent", v: "67" }], rev: 1 } });
  add("A2:A6", { type: "expression", f: ["Other!$A$1>0"], look: { fill: "#C6EFCE" } });
  const xml = await sheetXml(book);
  assert.match(xml, /<cfRule type="containsText" dxfId="\d+" priority="8" operator="containsText" text="o"><formula>NOT\(ISERROR\(SEARCH\(&quot;o&quot;,A2\)\)\)<\/formula><\/cfRule>/);
  assert.match(xml, /<cfRule type="top10" dxfId="\d+" priority="5" percent="1" bottom="1" rank="50"\/>/);
  assert.match(xml, /<cfRule type="iconSet" priority="2"><iconSet iconSet="3Arrows" reverse="1">/);
  const id = /<x14:id>(\{[0-9A-F-]+\})<\/x14:id>/.exec(xml)![1];
  assert.match(xml, new RegExp(`<cfRule type="dataBar" priority="3"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF63C384"/></dataBar>`), "the base bar has no lengths: those are in the x14 part");
  assert.match(xml, new RegExp(`<x14:cfRule type="dataBar" id="\\${id.slice(0, -1)}\\}"><x14:dataBar minLength="0" maxLength="100" axisPosition="none"><x14:cfvo type="autoMin"/><x14:cfvo type="autoMax"/>`));
  assert.deepEqual([...xml.matchAll(/priority="(\d+)"/g)].map((m) => Number(m[1])).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8], "priorities are unique, 1 first");
  const back = (await readXlsx(await writeXlsx(book))).book;
  const kinds = back.sheets[0].cf!.flatMap((b) => b.rules).sort((a, b) => a.pri - b.pri).map(describe);
  assert.deepEqual(kinds, ["Formula: =Other!$A$1>0", "Icons: 3 arrows", "Data bar", "Colour scale (3 colours)", "Bottom 50%", "Value between 5 and 20", "Duplicate values", "Text contains “o”"]);
  const p = painter(back, 0)!;
  assert.deepEqual([p(1, 0)?.fill, p(1, 0)?.b, p(4, 0)?.b, p(2, 0)], ["#FFC7CE", 1, 1, null], "Bolt and bolt are duplicates (case doesn't count); Nut matches nothing");
  assert.deepEqual([p(1, 1)?.i, p(3, 1)?.u, p(3, 1)?.bar?.color, p(3, 1)?.bar?.axis !== undefined], [1, 1, "#FF0000", true], "a negative value gets a red bar left of the axis");
});

test("rules move with inserted and deleted rows and columns, and with a renamed sheet", () => {
  let book = recalc(fromRows(newBook(["Data", "Other"]), 0, [[1], [2], [3], [4], [5]]));
  book = addCf(book, 0, parseSqref("A2:A5"), { type: "expression", f: ["$A2>Other!$B$1"], look: red });
  book = ops.insertRows(book, 0, 0, 2);
  assert.deepEqual([book.sheets[0].cf![0].ranges, book.sheets[0].cf![0].rules[0].f], [[{ r1: 3, c1: 0, r2: 6, c2: 0 }], ["$A4>Other!$B$1"]]);
  book = ops.deleteRows(book, 0, 3, 1); // the rule's first row goes: the formula is written for the next one, as in Excel
  assert.deepEqual([book.sheets[0].cf![0].ranges, book.sheets[0].cf![0].rules[0].f], [[{ r1: 3, c1: 0, r2: 5, c2: 0 }], ["$A4>Other!$B$1"]]);
  book = ops.insertRows(book, 1, 0, 1); // rows on the other sheet move what the rule reads there
  assert.deepEqual(book.sheets[0].cf![0].rules[0].f, ["$A4>Other!$B$2"]);
  book = ops.renameSheet(book, 1, "Rates");
  assert.deepEqual(book.sheets[0].cf![0].rules[0].f, ["$A4>Rates!$B$2"]);
  book = ops.deleteCols(book, 0, 0, 1);
  assert.equal(book.sheets[0].cf, undefined, "a rule on a deleted column goes");
});

test("adding, changing, reordering, clearing and deleting rules", () => {
  let book = recalc(fromRows(newBook(), 0, [[1, 2, 3], [4, 5, 6]]));
  book = addCf(book, 0, parseSqref("A1:C2"), { type: "cellIs", op: "greaterThan", f: ["3"], look: red });
  book = addCf(book, 0, parseSqref("A1:C2"), { type: "cellIs", op: "lessThan", f: ["2"], look: { fill: "#C6EFCE" } });
  const cf = () => book.sheets[0].cf!, list = () => cf().flatMap((b) => b.rules).sort((a, b) => a.pri - b.pri).map(describe);
  assert.deepEqual(list(), ["Value < 2", "Value > 3"], "the newest rule is checked first");
  book = moveCf(book, 0, 1, 0, 1);
  assert.deepEqual(list(), ["Value > 3", "Value < 2"]);
  book = setCf(book, 0, 0, 0, { ...cf()[0].rules[0], f: ["4"] }, parseSqref("A1:A2"));
  assert.deepEqual([list(), cf()[0].ranges], [["Value > 4", "Value < 2"], [{ r1: 0, c1: 0, r2: 1, c2: 0 }]]);
  assert.equal(painter(book, 0)!(1, 1), null, "B2 (5) is no longer covered by > 4");
  book = clearCf(book, 0, parseSqref("B1:B2"));
  assert.deepEqual(cf()[1].ranges, [{ r1: 0, c1: 0, r2: 1, c2: 0 }, { r1: 0, c1: 2, r2: 1, c2: 2 }], "clearing the middle column leaves the rest of the rule");
  book = removeCf(book, 0, 0, 0);
  assert.deepEqual(list(), ["Value < 2"]);
  assert.equal(clearCf(book, 0, null).sheets[0].cf, undefined);
  assert.equal(getCell(book.sheets[0], 0, 0)?.v, 1);
});
