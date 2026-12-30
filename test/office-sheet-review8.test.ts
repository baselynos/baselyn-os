// Spreadsheets review round 8 (Codex):
// - A: one reader for every true-or-false attribute (xsd:boolean: true, false, 1 and 0), and every element the writer
//   makes again keeps what it doesn't model (<dataBar showValue="false"> was saved as <dataBar>, and
//   <dataValidations disablePrompts="1" xWindow="100" yWindow="200"> lost all three).
// - B: the cells past a sheet's stored data are real blanks to every function that walks a range (COUNTIF(A:A,"")
//   counted none of them), and a sum range on another sheet is read at the same offsets as the criteria range.
// - C: every distribution at extreme arguments (T.DIST(1E10,50,FALSE) was 0.3989… where it underflows to 0): the true
//   values are in test/office-sheet-distributions.test.ts.
// - D: INDIRECT reads defined names and R1C1 references (its a1 argument), as Excel does; the database functions are
//   the engine's own. Excel's answers for B and D: the round-8 oracle (test/office-sheet-fn-oracle.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { newBook } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { evaluate } from "../src/office/sheet/engine.ts";
import { r1c1Ref } from "../src/office/sheet/functions.ts";
import { setNote } from "../src/office/sheet/notes.ts";
import { parse, xbool, type El } from "../src/office/sheet/xml.ts";

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const X14 = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main", XM = "http://schemas.microsoft.com/office/excel/2006/main";

test("xsd:boolean: true, false, 1 and 0 (white space around them aside); anything else is the default", () => {
  assert.deepEqual(["1", "true", " true ", "0", "false", "\tfalse\n"].map((v) => xbool(v)), [true, true, true, false, false, false]);
  assert.deepEqual([undefined, "", "yes", "TRUE"].map((v) => xbool(v, true)), [true, true, true, true]);
  assert.deepEqual([undefined, "", "yes", "TRUE"].map((v) => xbool(v)), [false, false, false, false]);
});

// ── A: every element the writer makes again keeps what it doesn't model ─────────────────────────────────────────
/** A sheet with every element the writer makes again on any save, each with every attribute its schema gives set to
 *  something other than its default (and children the editor doesn't model: extension lists), the booleans written
 *  both ways. ECMA-376 Part 1, 18.3.1 (worksheet), 18.3.1.10/.11/.16/.28/.49 (conditional formats), 18.3.1.32/.33
 *  (validation), 18.2 (workbook), [MS-XLSX] 2.6 (the x14 extensions). */
const SHEET = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="${MAIN}" xmlns:r="${R}" xmlns:t="urn:test">
<dimension ref="A1:H9"/>
<sheetViews><sheetView workbookViewId="0"><selection activeCell="B2" sqref="B2"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols><col min="2" max="3" width="20.5" style="1" hidden="true" bestFit="1" customWidth="1" phonetic="true" outlineLevel="2" collapsed="1"/></cols>
<sheetData>
<row r="2" s="1" customFormat="1" ht="30" hidden="1" customHeight="true" outlineLevel="1" collapsed="1" thickTop="1" thickBot="true" ph="1"><c r="A2" s="1" ph="1"><v>3</v></c><c r="B2" t="b" ph="true"><v>true</v></c><c r="C2"><f ca="1" bx="1">A2*2</f><v>6</v></c><c r="D2"><f t="array" ref="D2" aca="1">SUM(A2:A3)</f><v>3</v></c></row>
<row r="3"><c r="A3"><v>0</v></c><c r="E3"><f t="dataTable" ref="E3:E4" dt2D="1" dtr="1" r1="A1" r2="B1" del1="1" del2="1"/><v>1</v></c></row>
</sheetData>
<autoFilter ref="A1:C4"><filterColumn colId="0" hiddenButton="1" showButton="0"><filters blank="1"><filter val="x"/></filters></filterColumn></autoFilter>
<mergeCells count="1"><mergeCell ref="G1:H2"/></mergeCells>
<conditionalFormatting pivot="1" sqref="A1:A5">
<cfRule type="cellIs" dxfId="0" priority="1" stopIfTrue="1" operator="between"><formula>1</formula><formula>5</formula></cfRule>
<cfRule type="top10" dxfId="0" priority="2" percent="true" bottom="1" rank="5"/>
<cfRule type="aboveAverage" dxfId="0" priority="3" aboveAverage="false" equalAverage="1" stdDev="2"/>
<cfRule type="containsText" dxfId="0" priority="4" operator="containsText" text="ab"><formula>NOT(ISERROR(SEARCH("ab",A1)))</formula><extLst><ext uri="{0F7C4B14-55C3-4DB2-9C0B-6F3A9A2D1E01}"><t:rule kept="1"/></ext></extLst></cfRule>
<cfRule type="timePeriod" dxfId="0" priority="5" timePeriod="lastWeek"><formula>AND(TODAY()-ROUNDDOWN(A1,0)&gt;=(WEEKDAY(TODAY())),TODAY()-ROUNDDOWN(A1,0)&lt;(WEEKDAY(TODAY())+7))</formula></cfRule>
<extLst><ext uri="{0F7C4B14-55C3-4DB2-9C0B-6F3A9A2D1E02}"><t:block kept="1"/></ext></extLst>
</conditionalFormatting>
<conditionalFormatting sqref="B1:B5"><cfRule type="colorScale" priority="6"><colorScale><cfvo type="num" val="0" gte="0"><extLst><ext uri="{0F7C4B14-55C3-4DB2-9C0B-6F3A9A2D1E03}"><t:cfvo kept="1"/></ext></extLst></cfvo><cfvo type="percentile" val="50" gte="false"/><cfvo type="max"/><color theme="4" tint="-0.249977111117893"/><color indexed="10"/><color rgb="FF00FF00"/></colorScale></cfRule></conditionalFormatting>
<conditionalFormatting sqref="C1:C5"><cfRule type="dataBar" priority="7"><dataBar minLength="5" maxLength="95" showValue="false"><cfvo type="min"/><cfvo type="max"/><color theme="5" tint="0.5"/></dataBar></cfRule></conditionalFormatting>
<conditionalFormatting sqref="D1:D5"><cfRule type="iconSet" priority="8"><iconSet iconSet="3Arrows" showValue="false" percent="0" reverse="true"><cfvo type="percent" val="0"/><cfvo type="percent" val="33" gte="false"/><cfvo type="percent" val="67"/></iconSet></cfRule></conditionalFormatting>
<dataValidations disablePrompts="1" xWindow="100" yWindow="200" count="2">
<dataValidation type="whole" errorStyle="warning" imeMode="hiragana" operator="notBetween" allowBlank="true" showDropDown="1" showInputMessage="true" showErrorMessage="1" errorTitle="Too many" error="Between 1 and 9" promptTitle="How many" prompt="A count" sqref="B5:B6"><formula1>1</formula1><formula2>9</formula2></dataValidation>
<dataValidation type="list" errorStyle="information" allowBlank="1" sqref="C5"><formula1>"a,b"</formula1></dataValidation>
</dataValidations>
<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
<extLst>
<ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:x14="${X14}"><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="${XM}" pivot="1"><x14:cfRule type="expression" priority="9" id="{00000000-0000-0000-0000-00000000000A}"><xm:f>$E1&gt;0</xm:f><x14:dxf/></x14:cfRule><xm:sqref>E1:E5</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext>
<ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="${X14}"><x14:dataValidations count="1" disablePrompts="true" xWindow="5" yWindow="6" xmlns:xm="${XM}"><x14:dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1"><x14:formula1><xm:f>Other!$A$1:$A$3</xm:f></x14:formula1><xm:sqref>F5</xm:sqref></x14:dataValidation></x14:dataValidations></ext>
</extLst>
</worksheet>`;
const WORKBOOK = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="${MAIN}" xmlns:r="${R}"><workbookPr/>
<bookViews><workbookView visibility="hidden" minimized="1" showHorizontalScroll="0" showVerticalScroll="false" showSheetTabs="0" xWindow="10" yWindow="20" windowWidth="30000" windowHeight="20000" tabRatio="300" firstSheet="1" activeTab="1" autoFilterDateGrouping="0"/></bookViews>
<sheets><sheet name="Sheet1" sheetId="1" state="hidden" r:id="rId1"/><sheet name="Other" sheetId="2" r:id="rId3"/></sheets>
<definedNames><definedName name="Kept" comment="c" customMenu="m" description="d" help="h" statusBar="s" localSheetId="1" hidden="1" function="1" vbProcedure="1" xlm="1" functionGroupId="3" shortcutKey="k" publishToServer="1" workbookParameter="1">Other!$A$1</definedName></definedNames>
<calcPr calcId="191029" calcMode="manual" fullCalcOnLoad="1" refMode="R1C1" iterate="1" iterateCount="50" iterateDelta="0.01" fullPrecision="0" calcCompleted="0" calcOnSave="0" concurrentCalc="0" concurrentManualCount="2" forceFullCalc="1"/>
</workbook>`;

/** A package from a new workbook's parts with these put in their places (Other is a plain second sheet). */
async function keepFixture(): Promise<Uint8Array> {
  const z = unzipSync(await writeXlsx(newBook(["Sheet1", "Other"])));
  const s = (p: string) => strFromU8(z[p]);
  z["xl/worksheets/sheet1.xml"] = strToU8(SHEET);
  z["xl/workbook.xml"] = strToU8(WORKBOOK);
  // one dxf for the rules to name, and a cell format (a date) for the column, row and cell
  z["xl/styles.xml"] = strToU8(s("xl/styles.xml").replace('<dxfs count="0"/>', '<dxfs count="1"><dxf><font><b/></font></dxf></dxfs>')
    .replace(/<cellXfs count="1">(<xf [^>]*\/>)<\/cellXfs>/, '<cellXfs count="2">$1<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>'));
  const rels = s("xl/_rels/workbook.xml.rels"), other = /Id="(rId\d+)"[^>]*Target="worksheets\/sheet2\.xml"/.exec(rels)?.[1] ?? /Target="worksheets\/sheet2\.xml"[^>]*Id="(rId\d+)"/.exec(rels)![1];
  z["xl/workbook.xml"] = strToU8(WORKBOOK.replace('r:id="rId3"', `r:id="${other}"`));
  return zipSync(z);
}
const wbOf = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)["xl/workbook.xml"]);

/** Every element of a part by its path (each step its name and its place among its namesakes, or what names it: a cell's
 *  r, a block's sqref, an extension's uri), with its attributes. */
function elements(xml: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  const walk = (el: El, path: string) => {
    const seen = new Map<string, number>();
    for (const k of el.k) {
      const i = seen.get(k.n) ?? 0;
      seen.set(k.n, i + 1);
      const sq = k.k.find((x) => x.n === "xm:sqref")?.t;
      const key = k.a.r ?? k.a.sqref ?? k.a.uri ?? sq ?? k.a.name ?? String(i);
      const p = `${path}/${k.n}[${key}]`;
      out.set(p, Object.fromEntries(Object.entries(k.a).filter(([a]) => a !== "xmlns" && !a.startsWith("xmlns:"))));
      walk(k, p);
    }
  };
  walk(parse(xml), "");
  return out;
}
/** What a save lost or changed: each element of `before` must be in `after` with each of its attributes the same (an
 *  xsd:boolean the same either way it's written). */
function lost(before: string, after: string, changes: Set<string>): string[] {
  const a = elements(before), b = elements(after), out: string[] = [];
  const bool = (v: string) => (/^\s*(true|false|1|0)\s*$/.test(v) ? String(xbool(v)) : v);
  for (const [p, attrs] of a) {
    const now = b.get(p);
    if (!now) { out.push(`${p}: gone`); continue; }
    for (const [k, v] of Object.entries(attrs)) if (!changes.has(`${p.replace(/\[[^\]]*\]/g, "")}@${k}`) && bool(now[k] ?? "(none)") !== bool(v)) out.push(`${p}@${k}: ${v} → ${now[k] ?? "(none)"}`);
  }
  return out;
}

test("A: saved after an unrelated edit, every element the writer makes again keeps every attribute and child it had", async () => {
  const file = await keepFixture(), { book } = await readXlsx(file);
  const edited = ops.setInput(book, 0, 20, 10, "unrelated"); // K21
  const z = unzipSync(await writeXlsx(edited)), sheet = strFromU8(z["xl/worksheets/sheet1.xml"]), wb = strFromU8(z["xl/workbook.xml"]);
  // what the save is there to change: the used range, and a row's spans (a hint of its first and last cell, which Excel
  // works out again)
  const changes = new Set(["/dimension@ref", "/sheetData/row@spans"]);
  assert.deepEqual(lost(SHEET, sheet, changes), [], "the sheet");
  assert.deepEqual(lost(wbOf(file), wb, changes), [], "the workbook");
  // and it reads back the same (the 2007 data bar now has its newer part too, which Excel also adds on a save)
  // (each element read back is the one written, carried as written: compared by what it holds)
  const back = (await readXlsx(zipSync(z))).book, plain = (cf: typeof back.sheets[0]["cf"]) => cf?.map(({ xml: _x, x14xml: _y, ...b }) => ({ ...b, rules: b.rules.map(({ xml: _z, ...r }) => (r.bar ? { ...r, bar: { ...r.bar, ext: undefined, neg: undefined, v: [] } } : r)) }));
  assert.deepEqual(plain(back.sheets[0].cf), plain(edited.sheets[0].cf));
  assert.deepEqual(back.sheets[0].dv?.map(({ xml: _x, ...d }) => d), edited.sheets[0].dv?.map(({ xml: _x, ...d }) => d));
  assert.match(back.sheets[0].dvXml ?? "", /^<dataValidations disablePrompts="1" xWindow="100" yWindow="200" count="2"/);
  assert.match(back.sheets[0].dvXml14 ?? "", /disablePrompts="true" xWindow="5" yWindow="6"/);
});

test("A: a note's comment made again (another note added) keeps its other attributes and its commentPr", async () => {
  const z = unzipSync(new Uint8Array(readFileSync(new URL("./fixtures/office/sheet/excel-rules.xlsx", import.meta.url))));
  const was = strFromU8(z["xl/comments1.xml"]).replace('shapeId="0"', 'shapeId="0" guid="{8A3C1D20-5B6E-4F70-9A81-B2C3D4E5F601}"')
    .replace("</text></comment>", '</text><commentPr locked="0" defaultSize="0" print="0" disabled="1" autoFill="0" autoLine="0" altText="Bolt note" textHAlign="center" textVAlign="bottom" lockText="0" justLastX="1" autoScale="1" rowHidden="1" colHidden="1"><anchor moveWithCells="1" sizeWithCells="1"><from><xdr:col xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing">1</xdr:col></from></anchor></commentPr></comment>');
  z["xl/comments1.xml"] = strToU8(was);
  const { book } = await readXlsx(zipSync(z));
  const after = unzipSync(await writeXlsx(setNote(book, 0, 9, 9, "Another note")));
  const now = strFromU8(after["xl/comments1.xml"]);
  assert.deepEqual(lost(was, now, new Set()), [], "A2's comment, first in both");
  assert.match(now, /<comment [^>]*ref="J10"/, "the new note is there");
});

// ── B: the places past a sheet's data are blanks, counted at once ───────────────────────────────────────────────
const book = () => {
  // S holds 1, 2, 3 in A1:A3; T holds 100 in A6 and "x" in B2
  let b = ops.setInputs(newBook(["S", "T"]), 0, [{ r: 0, c: 0, text: "1" }, { r: 1, c: 0, text: "2" }, { r: 2, c: 0, text: "3" }]);
  b = ops.setInputs(b, 1, [{ r: 5, c: 0, text: "100" }, { r: 1, c: 1, text: "x" }]);
  return b;
};
test("B: whole columns count the blanks past the data, and a range on another sheet is read at the same places", () => {
  const b = book(), at = (f: string) => evaluate(b, 0, f, 20, 5);
  const want: [string, unknown][] = [
    ['COUNTIF(A:A,"")', 1048573], ['COUNTIF(A:A,"<>2")', 1048575], ["COUNTIF(A:A,T!Z9)", 0], ['COUNTIFS(A:A,"",T!B:B,"")', 1048573],
    ['SUMIF(A:A,"",T!A:A)', 100], ['AVERAGEIF(A:A,"",T!A:A)', 100], ['SUMIFS(T!A:A,A:A,"=")', 100], ['MINIFS(T!A:A,A:A,"")', 100],
    ['SUMPRODUCT(--(A:A=""))', 1048573], ['SUMPRODUCT((A:A="")*T!A:A)', 100], ["SUMPRODUCT(A:A,T!A:A)", 0], ['SUM(IF(A:A="",1,0))', 1048573],
    ['COUNT(1/(A:A=""))', 1048573], ['COUNTA(--(A:A=""))', 1048576], ['AND(A:A<>"")', false], ['XOR(A:A="")', true], ['SUMSQ(--(A:A=""))', 1048573],
    ['XMATCH(T!Z9,A:A,0,-1)', 1048576], ['XLOOKUP(2,A:A,T!B:B)', "x"], ['VLOOKUP(T!Z9,A:B,2,FALSE)', "#N/A"],
  ];
  assert.deepEqual(want.map(([f]) => [f, at(f)]), want);
});
test("B: a whole column cut to its data isn't the block of the same cells (E!C:C read as C1:C4 kept its true size for E!C1:C4)", () => {
  const b = book(), v = evaluate(b, 0, "ROWS(A:A)+ROWS(A1:A3)", 20, 5);
  assert.equal(v, 1048579);
  // a column holding one value is still a column: its other places are blanks, not that value laid down every row
  let one = ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: 0, text: "5" }, { r: 0, c: 1, text: "1" }, { r: 1, c: 1, text: "1" }, { r: 2, c: 1, text: "1" }]);
  one = ops.setInputs(one, 0, [{ r: 0, c: 3, text: "=SUM(A1:A3*B1:B3)" }]);
  assert.equal(evaluate(one, 0, "SUMPRODUCT((A:A=5)*B:B)", 9, 9), 1);
});

test("D: the database functions: records past the data and empty ones aren't records; text criteria begin with", () => {
  let b = newBook(["S"]);
  b = ops.setInputs(b, 0, [["A1", "k"], ["B1", "v"], ["A2", "ab"], ["B2", "1"], ["A3", "b"], ["B3", "2"], ["B5", "5"], ["D1", "k"], ["D2", "'="], ["E1", "k"], ["E2", "a"], ["F1", "k"]]
    .map(([a, text]) => { const m = /^([A-Z])(\d+)$/.exec(a)!; return { r: Number(m[2]) - 1, c: m[1].charCodeAt(0) - 65, text }; }));
  const at = (f: string) => evaluate(b, 0, f, 20, 8);
  const want: [string, unknown][] = [
    ['DGET(A:B,"v",D1:D2)', 5], ['DSUM(A:B,"v",E1:E2)', 1], ["DSUM(A:B,2,F1:F2)", 8], ['DCOUNT(A:B,,F1:F2)', 3], ['DGET(A:B,"zz",D1:D2)', "#VALUE!"], ['DGET(A:B,"v",F1:F2)', "#NUM!"],
  ];
  assert.deepEqual(want.map(([f]) => [f, at(f)]), want);
});

test("D: INDIRECT reads names (a sheet's own, the workbook's through a sheet) and R1C1 references, wrapping as Excel does", () => {
  let b = book();
  b = { ...b, names: [{ name: "Amount", ref: "T!$A$6" }, { name: "Mine", ref: "S!$A$2", sid: b.sheets[0].id }, { name: "Rate", ref: "0.05" }] };
  const at = (f: string, r = 20, c = 5) => evaluate(b, 0, f, r, c);
  const want: [string, unknown][] = [
    ['INDIRECT("Amount")', 100], ['INDIRECT("S!Mine")', 2], ['INDIRECT("T!Amount")', 100], ['INDIRECT("Rate")', "#REF!"], ['INDIRECT("T!R6C1",FALSE)', 100], ['INDIRECT("R3C1",0)', 3],
    ['INDIRECT("R[-20]C[-5]",FALSE)', 1], ['INDIRECT("R[-21]C[-5]",FALSE)', 0], ['SUM(INDIRECT("C1",FALSE))', 6], ['INDIRECT("A1",FALSE)', "#REF!"], ['INDIRECT("R1C1")', "#REF!"],
    ['INDIRECT("A1","x")', "#VALUE!"], ['INDIRECT(" A1")', "#REF!"], ['INDIRECT("A1 ")', 1],
  ];
  assert.deepEqual(want.map(([f]) => [f, at(f)]), want);
  assert.deepEqual(r1c1Ref("'My sheet'!R[1]C:R[2]C", 0, 3), { sheet: "My sheet", r1: 1, r2: 2, c1: 3, c2: 3 });
});
