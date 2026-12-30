// The Spreadsheets review: thirteen faults found by reproducing them in Node and reading the saved XML, each held here
// by a test that failed before its fix, and the three guards that close their kinds: (a) a save is checked part by part
// and as a package before anything is written, (b) every formula rewrite goes through the tokenizer, (c) what wasn't
// touched goes back as its own bytes and cell XML the editor can't model is kept as it was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped } from "fflate";
import { fromRows, getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { evaluate, recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { setName } from "../src/office/sheet/names.ts";
import { listItems, passes } from "../src/office/sheet/dv.ts";
import { replaceAll } from "../src/office/sheet/find.ts";
import { renameLinks } from "../src/office/sheet/links.ts";
import { fromExcel, toExcel, renameInFormula } from "../src/office/sheet/formula.ts";
import { formatText } from "../src/office/sheet/format.ts";

const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const at = (b: Book, a: string, si = 0) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
/** A package made here, then patched part by part (what another program, or Excel, might have written). */
async function made(rows: (string | number | null)[][], patch: (z: Unzipped) => void, sheets = ["S"]): Promise<Uint8Array> {
  let b = newBook(sheets);
  b = fromRows(b, 0, rows);
  const z = unzipSync(await writeXlsx(recalc(b)));
  patch(z);
  return zipSync(z);
}
const part = (z: Unzipped, p: string) => strFromU8(z[p]);
const put = (z: Unzipped, p: string, fn: (s: string) => string) => { z[p] = strToU8(fn(part(z, p))); };
const saved = async (b: Book) => unzipSync(await writeXlsx(b));

test("1. a chart sheet's relationship is written once", async () => {
  const bytes = await made([[1, 2]], (z) => {
    z["xl/chartsheets/sheet1.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheetViews><sheetView workbookViewId="0"/></sheetViews></chartsheet>`);
    put(z, "xl/_rels/workbook.xml.rels", (s) => s.replace("</Relationships>", `<Relationship Id="rId99" Type="${R}/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>`));
    put(z, "xl/workbook.xml", (s) => s.replace("</sheets>", '<sheet name="Chart1" sheetId="9" r:id="rId99"/></sheets>'));
    put(z, "[Content_Types].xml", (s) => s.replace("</Types>", '<Override PartName="/xl/chartsheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml"/></Types>'));
  });
  const { book } = await readXlsx(bytes);
  const z = await saved(ops.setInput(book, 0, 0, 0, "7"));
  assert.equal(part(z, "xl/_rels/workbook.xml.rels").match(/Id="rId99"/g)?.length, 1);
  assert.equal(part(z, "xl/workbook.xml").match(/name="Chart1"/g)?.length, 1);

  // and in a workbook Excel made with a chart sheet (Sheet1's data charted on Chart1)
  const { book: xl } = await readXlsx(fixture("excel-chartsheet.xlsx"));
  const rels = part(await saved(ops.setInput(xl, 0, 4, 0, "Apr")), "xl/_rels/workbook.xml.rels");
  const ids = [...rels.matchAll(/Id="(rId\d+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, `no id twice: ${ids}`);
  assert.equal(rels.match(/relationships\/chartsheet"/g)?.length, 1);
});

test("2. a range reaching the last row stays there when rows go in or out, for every kind of range", async () => {
  const bytes = await made([["a"], [1], [2]], (z) => {
    put(z, "xl/worksheets/sheet1.xml", (s) => s.replace("<pageMargins", '<conditionalFormatting sqref="B1:B1048576 C5:C1048576"><cfRule type="expression" dxfId="0" priority="1"><formula>B1&gt;1</formula></cfRule></conditionalFormatting><dataValidations count="1"><dataValidation type="whole" allowBlank="1" sqref="D1:D1048576"><formula1>0</formula1><formula2>9</formula2></dataValidation></dataValidations><pageMargins'));
    put(z, "xl/styles.xml", (s) => s.replace(/<dxfs[^>]*\/>|<dxfs[\s\S]*?<\/dxfs>/, "").replace(/(<\/cellStyles>)/, '$1<dxfs count="1"><dxf><font><b/></font></dxf></dxfs>'));
  });
  let { book } = await readXlsx(bytes);
  book = setName(book, null, { name: "Tail", ref: "S!$E$5:$E$1048576" });
  // merges, links and the filter that reach the last row; a note and a link in the last row itself go with it
  const last = 1048575;
  book = { ...book, sheets: [{ ...book.sheets[0], merges: [{ r1: last - 3, c1: 5, r2: last, c2: 6 }], links: [{ at: { r1: last - 1, c1: 7, r2: last, c2: 7 }, url: "https://example.com/" }, { at: { r1: last, c1: 8, r2: last, c2: 8 }, url: "https://example.com/" }], filter: { range: { r1: 2, c1: 0, r2: last, c2: 0 }, cols: {} }, notes: [{ r: last, c: 9, text: "end" } as never] }] };
  const b = ops.insertRows(book, 0, 0, 1);
  assert.deepEqual(b.sheets[0].merges, [{ r1: last - 2, c1: 5, r2: last, c2: 6 }]);
  assert.deepEqual(b.sheets[0].links?.map((l) => l.at), [{ r1: last, c1: 7, r2: last, c2: 7 }]);
  assert.deepEqual(b.sheets[0].filter?.range, { r1: 3, c1: 0, r2: last, c2: 0 });
  assert.equal(b.sheets[0].notes, undefined);
  assert.deepEqual(b.sheets[0].cf![0].ranges, [{ r1: 0, c1: 1, r2: 1048575, c2: 1 }, { r1: 5, c1: 2, r2: 1048575, c2: 2 }]);
  assert.deepEqual(b.sheets[0].dv![0].ranges, [{ r1: 0, c1: 3, r2: 1048575, c2: 3 }]);
  assert.equal(b.names!.find((n) => n.name === "Tail")!.ref, "S!$E$6:$E$1048576");
  const xml = part(await saved(b), "xl/worksheets/sheet1.xml");
  assert.match(xml, /sqref="B1:B1048576 C6:C1048576"/);
  assert.match(xml, /sqref="D1:D1048576"/);
  assert.doesNotMatch(xml, /1048577/);
  const del = ops.deleteRows(book, 0, 1, 1);
  assert.deepEqual(del.sheets[0].cf![0].ranges, [{ r1: 0, c1: 1, r2: 1048575, c2: 1 }, { r1: 3, c1: 2, r2: 1048575, c2: 2 }], "and deleting keeps them at the last row too");
});

test("3. an inline string whose <is> has attributes is read, and saved", async () => {
  const bytes = await made([[1]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s.replace('<c r="A1"><v>1</v></c>', '<c r="A1" t="inlineStr"><is xml:space="preserve"><t> Hi there</t></is></c><c r="B1" t="inlineStr"><is><r><rPr><b/></rPr><t>Bold</t></r><r><t> plain</t></r></is></c>')));
  const { book } = await readXlsx(bytes);
  assert.deepEqual([at(book, "A1")?.v, at(book, "B1")?.v], [" Hi there", "Bold plain"]);
  const back = (await readXlsx(await writeXlsx(ops.setInput(book, 0, 1, 0, "x")))).book;
  assert.deepEqual([at(back, "A1")?.v, at(back, "B1")?.v], [" Hi there", "Bold plain"]);
});

test("4. a what-if data table keeps its formula, as written, and moves with inserted rows", async () => {
  const dt = '<f t="dataTable" ref="B2:B3" dt2D="0" dtr="0" r1="A1"/>';
  const bytes = await made([[5, null], [1, null], [2, null]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s.replace('<row r="2"><c r="A2"><v>1</v></c></row>', `<row r="2"><c r="A2"><v>1</v></c><c r="B2">${dt}<v>10</v></c></row>`)));
  const { book } = await readXlsx(bytes);
  assert.equal(at(book, "B2")?.v, 10);
  let xml = part(await saved(ops.setInput(book, 0, 0, 3, "x")), "xl/worksheets/sheet1.xml");
  assert.match(xml, new RegExp(`<c r="B2">${dt.replace(/[/]/g, "\\/")}<v>10<\\/v><\\/c>`));
  xml = part(await saved(ops.insertRows(book, 0, 0, 1)), "xl/worksheets/sheet1.xml");
  assert.match(xml, /<c r="B3"><f t="dataTable" ref="B3:B4" dt2D="0" dtr="0" r1="A2"\/><v>10<\/v><\/c>/);
});

test("5. a 1904 workbook: dates shown, date functions and typed dates on its own calendar", async () => {
  const bytes = await made([[43830, null]], (z) => {
    put(z, "xl/workbook.xml", (s) => s.replace("<workbookPr/>", '<workbookPr date1904="1"/>'));
    put(z, "xl/worksheets/sheet1.xml", (s) => s.replace('<c r="A1"><v>43830</v></c>', '<c r="A1" s="1"><v>43830</v></c><c r="B1"><f>YEAR(A1)</f><v>0</v></c><c r="C1"><f>DATE(2024,1,1)</f><v>0</v></c>'));
    put(z, "xl/styles.xml", (s) => s.replace(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/, (_m, n, body) => `<cellXfs count="${Number(n) + 1}">${body}<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>`));
  });
  const { book: b0 } = await readXlsx(bytes);
  const book = ops.setInputs(b0, 0, [{ r: 0, c: 1, text: "=YEAR(A1)" }, { r: 0, c: 2, text: "=DATE(2024,1,1)" }]);
  const nf = book.styles.list[at(book, "A1")!.s!]?.nf;
  assert.equal(formatText(43830, nf, true), "1/1/2024");
  assert.equal(ops.shown(book, at(book, "A1")), "1/1/2024");
  assert.deepEqual([at(book, "B1")?.v, at(book, "C1")?.v], [2024, 43830], "YEAR and DATE count from 1904");
  const typed = ops.setInput(book, 0, 1, 0, "1/1/2024");
  assert.equal(at(typed, "A2")?.v, 43830, "a typed date is stored on the workbook's calendar");
  assert.equal(ops.inputText(typed, at(typed, "A2")), "1/1/2024");
  assert.equal(evaluate(book, 0, "TEXT(A1,\"yyyy-mm-dd\")"), "2024-01-01");
});

test("6. a formula that reads a block through a name is written so Excel works it out the same way", async () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[10], [20], [30], [5]]));
  b = setName(b, null, { name: "Qty", ref: "S!$A$1:$A$4" });
  b = ops.setInput(b, 0, 0, 2, "=SUM(IF(Qty>15,1,0))");
  assert.equal(at(b, "C1")?.v, 2);
  const xml = part(await saved(b), "xl/worksheets/sheet1.xml");
  assert.match(xml, /<c r="C1" cm="1"><f t="array" ref="C1">SUM\(IF\(Qty&gt;15,1,0\)\)<\/f><v>2<\/v><\/c>/);
  const back = (await readXlsx(await writeXlsx(b))).book;
  assert.equal(at(ops.setInput(back, 0, 3, 0, "5"), "C1")?.v, 2, "worked out again after reading it back");
  // and through a LAMBDA's body
  let l = setName(b, null, { name: "Big", ref: "LAMBDA(x,SUM(IF(Qty>x,1,0)))" });
  l = ops.setInput(l, 0, 1, 2, "=Big(15)");
  assert.match(part(await saved(l), "xl/worksheets/sheet1.xml"), /<c r="C2" cm="1"><f t="array" ref="C2">Big\(15\)<\/f><v>2<\/v>/);
});

test("7. renaming a workbook name leaves a sheet's own name of the same spelling alone", () => {
  let b = recalc(fromRows(newBook(["One", "Two"]), 0, [[{ f: "Rate" }]]));
  b = recalc(fromRows(b, 1, [[{ f: "Rate" }, { f: "One!A1" }]]));
  b = setName(b, null, { name: "Rate", ref: "1" });
  b = setName(b, null, { name: "Rate", ref: "2", sid: b.sheets[1].id });
  assert.deepEqual([at(b, "A1", 0)?.v, at(b, "A1", 1)?.v], [1, 2]);
  const r = setName(b, b.names!.find((n) => n.name === "Rate" && n.sid === undefined)!, { name: "Tax", ref: "1" });
  assert.deepEqual([at(r, "A1", 0)?.f, at(r, "A1", 1)?.f, at(r, "A1", 0)?.v, at(r, "A1", 1)?.v], ["Tax", "Rate", 1, 2]);
  // a sheet's own name, named from another sheet (Two!Rate), follows that one when it's renamed, and only that one
  let q = recalc(fromRows(r, 0, [[{ f: "Tax" }, { f: "Two!Rate" }]]));
  assert.equal(at(q, "B1", 0)?.v, 2);
  q = setName(q, q.names!.find((n) => n.name === "Rate" && n.sid !== undefined)!, { name: "Local", ref: "2", sid: q.sheets[1].id });
  assert.deepEqual([at(q, "B1", 0)?.f, at(q, "A1", 1)?.f, at(q, "A1", 0)?.f, at(q, "B1", 0)?.v], ["Two!Local", "Local", "Tax", 2]);
});

test("8. inserting a row keeps an AutoFilter's own criteria, only its range moves", async () => {
  const bytes = await made([["n"], [5], [20]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s.replace("<pageMargins", '<autoFilter ref="A1:A3"><filterColumn colId="0"><customFilters><customFilter operator="greaterThan" val="10"/></customFilters></filterColumn></autoFilter><pageMargins')));
  const { book } = await readXlsx(bytes);
  const xml = part(await saved(ops.insertRows(book, 0, 0, 1)), "xl/worksheets/sheet1.xml");
  assert.match(xml, /<autoFilter ref="A2:A4"><filterColumn colId="0"><customFilters><customFilter operator="greaterThan" val="10"\/><\/customFilters><\/filterColumn><\/autoFilter>/);
});

test("9. a list validation reads a range with no sheet name", async () => {
  const bytes = await made([["Yes"], ["No"]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s.replace("<pageMargins", '<dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="C1"><formula1>$A$1:$A$2</formula1></dataValidation></dataValidations><pageMargins')));
  const { book } = await readXlsx(bytes);
  const d = book.sheets[0].dv![0];
  assert.deepEqual(listItems(book, 0, d, 0, 2), ["Yes", "No"]);
  assert.equal(passes(book, 0, 0, 2, "Yes"), true);
  assert.equal(passes(book, 0, 0, 2, "Maybe"), false);
});

test("10. a newer data bar's thresholds in the x14 part move with inserted rows", async () => {
  const id = "{11111111-2222-3333-4444-555555555555}";
  const bytes = await made([[1], [2], [3]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s
    .replace("<pageMargins", `<conditionalFormatting sqref="A1:A3"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="num" val="$B$2"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar><extLst><ext uri="{B025F937-C7B1-47D3-B67F-A62EFF666E3E}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:id>${id}</x14:id></ext></extLst></cfRule></conditionalFormatting><pageMargins`)
    .replace("</worksheet>", `<extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"><x14:cfRule type="dataBar" id="${id}"><x14:dataBar minLength="0" maxLength="100"><x14:cfvo type="num"><xm:f>$B$2</xm:f></x14:cfvo><x14:cfvo type="autoMax"/><x14:negativeFillColor rgb="FFFF0000"/><x14:axisColor rgb="FF000000"/></x14:dataBar></x14:cfRule><xm:sqref>A1:A3</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst></worksheet>`)));
  const { book } = await readXlsx(bytes);
  const xml = part(await saved(ops.insertRows(book, 0, 0, 1)), "xl/worksheets/sheet1.xml");
  assert.match(xml, /<cfvo type="num" val="\$B\$3"\/>/);
  assert.match(xml, /<x14:cfvo type="num"><xm:f>\$B\$3<\/xm:f><\/x14:cfvo>/);
  assert.doesNotMatch(xml, /\$B\$2/);
});

test("11. a rule whose format un-bolds keeps its dxf, and the dxfs go back byte for byte", async () => {
  const dxfs = '<dxfs count="1"><dxf><font><b val="0"/></font></dxf></dxfs>';
  const bytes = await made([[1], [2]], (z) => {
    put(z, "xl/styles.xml", (s) => s.replace(/<dxfs[^>]*\/>|<dxfs[\s\S]*?<\/dxfs>/, "").replace(/(<\/cellStyles>)/, `$1${dxfs}`));
    put(z, "xl/worksheets/sheet1.xml", (s) => s.replace("<pageMargins", '<conditionalFormatting sqref="A1:A2"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>1</formula></cfRule></conditionalFormatting><pageMargins'));
  });
  assert.match(strFromU8(unzipSync(bytes)["xl/styles.xml"]), /<dxf><font><b val="0"\/><\/font><\/dxf>/);
  const { book } = await readXlsx(bytes);
  const z = await saved(ops.setInput(book, 0, 2, 0, "3"));
  assert.match(part(z, "xl/worksheets/sheet1.xml"), /<cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan">/);
  assert.ok(part(z, "xl/styles.xml").includes(dxfs));
});

test("12. Replace All on 150,000 matches", () => {
  const rows = Array.from({ length: 150_000 }, (_, i) => [`item ${i}`]);
  const b = fromRows(newBook(["S"]), 0, rows);
  const r = replaceAll(b, 0, { what: "item" }, "part");
  assert.equal(r.n, 150_000);
  assert.equal(at(r.book, "A150000")?.v, "part 149999");
});

test("13. the spill conversion leaves words in quotes alone", () => {
  assert.equal(fromExcel('"_xlfn.ANCHORARRAY(A1)"&_xlfn.ANCHORARRAY(B2)'), '"_xlfn.ANCHORARRAY(A1)"&B2#');
  assert.equal(toExcel('"A1#"&B2#&"_xlfn.SORT"'), '"A1#"&_xlfn.ANCHORARRAY(B2)&"_xlfn.SORT"');
  assert.equal(fromExcel('"_xlfn.ANCHORARRAY(A1)"'), '"_xlfn.ANCHORARRAY(A1)"');
});

// ── the guards ───────────────────────────────────────────
test("guard (a): a save that would write broken XML or a broken package is refused, and nothing is written", async () => {
  const b = recalc(fromRows(newBook(["S"]), 0, [["a"]]));
  // a rich string that can't be XML, slipped into the model
  const sh = b.sheets[0], chunks = new Map(sh.chunks);
  chunks.set(0, new Map([[0, { v: "x", rx: "<si><r><t>x</t></r><bad</si>" }]]));
  const broken = { ...b, sheets: [{ ...sh, chunks }] };
  await assert.rejects(writeXlsx(broken), /wasn't saved: .*sharedStrings\.xml came out as broken XML/);
  // a picture whose file isn't there (a relationship pointing at nothing): a fault the opened file already had is let
  // through, the same fault made by the save isn't
  const { book } = await readXlsx(fixture("excel-parts.xlsx"));
  const media = Object.keys(book.pkg!.files).find((p) => p.startsWith("xl/media/"))!;
  assert.ok(media);
  const gone = { ...book, pkg: { ...book.pkg!, files: Object.fromEntries(Object.entries(book.pkg!.files).filter(([p]) => p !== media)) } };
  assert.ok((await writeXlsx(ops.setInput(gone, 0, 0, 0, "x"))).length > 0, "the opened file's own missing picture doesn't stop a save");
  const lost = { ...b, sheets: [{ ...b.sheets[0], drawing: { items: [{ k: "pic" as const, id: 1, anchor: { k: "one" as const, from: { c: 1, dx: 0, r: 1, dy: 0 }, ext: { cx: 914400, cy: 914400 } }, pic: { path: "xl/media/gone.png", type: "image/png" } }] } }] };
  await assert.rejects(writeXlsx(lost), /wasn't saved: .*xl\/media\/gone\.png, which isn't there/);
  // a range past the last row, made by hand in the model
  const far = { ...b, sheets: [{ ...b.sheets[0], merges: [{ r1: 0, c1: 0, r2: 1048580, c2: 1 }] }] };
  await assert.rejects(writeXlsx(far), /wasn't saved: .*past the edge of the sheet/);
});

test("guard (b): sheet renames and name renames read the formula, never its words in quotes", () => {
  assert.equal(renameInFormula('"Sheet1!A1"&Sheet1!A1&\'Sheet1\'!B2', "Sheet1", "Costs"), '"Sheet1!A1"&Costs!A1&Costs!B2');
  assert.equal(renameInFormula('Sheet1!Rate+"Sheet1!Rate"', "Sheet1", "My costs"), '\'My costs\'!Rate+"Sheet1!Rate"');
  let b = recalc(fromRows(newBook(["S"]), 0, [[{ f: '"Rate"&Rate' }]]));
  b = setName(b, null, { name: "Rate", ref: "2" });
  b = setName(b, b.names![0], { name: "Tax", ref: "2" });
  assert.equal(at(b, "A1")?.f, '"Rate"&Tax');
  // moving references: words in quotes that look like one stay as they are
  let m = recalc(fromRows(newBook(["S"]), 0, [[1], [{ f: '"A1"&A1&"S!A1"' }]]));
  m = ops.insertRows(m, 0, 0, 1);
  assert.equal(at(m, "A3")?.f, '"A1"&A2&"S!A1"');
  // a link's place follows a renamed sheet the same way
  assert.equal(renameLinks([{ at: { r1: 0, c1: 0, r2: 0, c2: 0 }, loc: "Sheet1!B2" }], "Sheet1", "My costs")?.[0].loc, "'My costs'!B2");
  assert.equal(renameLinks([{ at: { r1: 0, c1: 0, r2: 0, c2: 0 }, loc: "Sheet10!B2" }], "Sheet1", "My costs")?.[0].loc, "Sheet10!B2");
});

test("guard (c): what an edit didn't touch goes back as its own bytes", async () => {
  // every Excel-made fixture: a number typed into a cell (A1 of excel-parts, an empty one far off elsewhere, clear of
  // table headers) changes that sheet, the workbook (recalc on open, calcChain
  // dropped) and who saved it, and nothing else; styles, strings, charts, drawings, tables go back byte for byte
  const files = readdirSync(new URL("./fixtures/office/sheet/", import.meta.url)).filter((f) => f.endsWith(".xlsx"));
  assert.ok(files.length >= 10);
  for (const f of files) {
    const src = unzipSync(fixture(f));
    const { book } = await readXlsx(fixture(f));
    const z = await saved(f === "excel-parts.xlsx" ? ops.setInput(book, 0, 0, 0, "12345") : ops.setInput(book, 0, 499, 29, "12345"));
    for (const p of Object.keys(src)) {
      if (["xl/worksheets/sheet1.xml", "docProps/core.xml", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "[Content_Types].xml", "xl/calcChain.xml"].includes(p)) continue;
      assert.ok(z[p] && Buffer.compare(Buffer.from(src[p]), Buffer.from(z[p])) === 0, `${f}: ${p} went back as it was`);
    }
  }
});
