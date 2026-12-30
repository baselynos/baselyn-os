// Saving keeps what the file had (src/office/sheet/xlsx-read.ts, xlsx-write.ts). The two fixtures were made by Excel
// for Mac (test/fixtures/office/sheet/, names and paths taken out): excel-parts.xlsx has two charts, a picture, a pivot
// table, an Excel table, a threaded comment with its legacy note, a sparkline, defined names and print titles;
// excel-rules.xlsx has conditional formats of six kinds (one an x14 data bar), a list validation, a note, a link, a
// merge, a hidden row and a hidden column. Each was opened in Excel after these same edits (scripts/office-check.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { getCell, parseA1, styleOf, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { DEFAULT_INSTANCE } from "../src/lib/instance-defs.ts";
// the OS's own name, which the editors write as the author: this test runs without a page, so the plain default
const OS_NAME = DEFAULT_INSTANCE.product;

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const parts = (bytes: Uint8Array) => unzipSync(bytes);
const xml = (z: Record<string, Uint8Array>, p: string) => strFromU8(z[p]);
const cell = (b: Book, ref: string, si = 0) => { const p = parseA1(ref)!; return getCell(b.sheets[si], p.r, p.c); };
const save = async (b: Book) => parts(await writeXlsx(b));

test("a workbook saved without changes keeps every part, and untouched sheets byte for byte", async () => {
  const src = fixture("excel-parts.xlsx"), before = parts(src);
  const { book } = await readXlsx(src);
  const after = await save(book);
  const gone = Object.keys(before).filter((p) => !(p in after));
  assert.deepEqual(gone, ["xl/calcChain.xml"], "only the calculation chain goes (Excel builds it again)");
  for (const p of ["xl/charts/chart1.xml", "xl/charts/chart2.xml", "xl/media/image1.png", "xl/pivotTables/pivotTable1.xml", "xl/pivotCache/pivotCacheDefinition1.xml", "xl/pivotCache/pivotCacheRecords1.xml", "xl/tables/table1.xml", "xl/threadedComments/threadedComment1.xml", "xl/persons/person.xml", "xl/comments1.xml", "xl/drawings/vmlDrawing1.vml", "xl/theme/theme1.xml"])
    assert.deepEqual(after[p], before[p], `${p} is carried through as it was`);
  for (const p of ["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml", "xl/worksheets/sheet3.xml"]) assert.equal(xml(after, p), xml(before, p), `${p} wasn't touched`);
  assert.match(xml(after, "xl/workbook.xml"), /<pivotCaches><pivotCache cacheId="\d+" r:id="rId\d+"\/><\/pivotCaches>/);
  assert.match(xml(after, "xl/workbook.xml"), /<calcPr [^>]*fullCalcOnLoad="1"/);
  assert.doesNotMatch(xml(after, "[Content_Types].xml"), /calcChain/);
  assert.match(xml(after, "docProps/core.xml"), new RegExp(`<cp:lastModifiedBy>${OS_NAME}</cp:lastModifiedBy>`));
});

test("an edit rewrites only its own sheet; the cell formats it doesn't change stay the file's own", async () => {
  const src = fixture("excel-rules.xlsx"), before = parts(src);
  let { book } = await readXlsx(src);
  const a1 = cell(book, "A1"), link = styleOf(book, a1);
  assert.ok(link.xf, "the link cell's format is remembered");
  book = ops.setInput(book, 0, 1, 1, "15");
  book = ops.format(book, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { b: 1 });
  const after = await save(book), sheet = xml(after, "xl/worksheets/sheet1.xml"), styles = xml(after, "xl/styles.xml");
  assert.match(sheet, /<c r="B2"><v>15<\/v><\/c>/);
  assert.match(sheet, /<c r="F2"><f>SUM\(B2:B7\)<\/f><v>102<\/v><\/c>/, "the total is worked out again");
  for (const keep of [/<conditionalFormatting sqref="B2:B7">/, /<dataValidation type="list"[^>]*sqref="E2:E7"/, /<hyperlink ref="A1" r:id="rId1"/, /<legacyDrawing r:id="rId3"\/>/, /<x14:dataBar minLength="0"/, /<mergeCell ref="H1:I2"\/>/, /<col min="7" max="7" width="0" hidden="1" customWidth="1"\/>/, /<row r="9"[^>]*hidden="1"/, /<col min="1" max="1" width="18.83203125" customWidth="1"\/>/])
    assert.match(sheet, keep);
  // the bold link: a new format cloned from the link's own, so it keeps the theme's link colour and its underline
  const xfs = /<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/.exec(styles)!, list = xfs[2].match(/<xf [\s\S]*?(?:\/>|<\/xf>)/g)!;
  const newXf = list[list.length - 1], fontId = Number(/fontId="(\d+)"/.exec(newXf)![1]), fonts = /<fonts[^>]*>([\s\S]*?)<\/fonts>/.exec(styles)![1].match(/<font>[\s\S]*?<\/font>/g)!;
  assert.match(fonts[fontId], /<b\/>.*<u\/>.*<color theme="10"\/>/, fonts[fontId]);
  assert.equal(Number(xfs[1]), list.length);
  const was = /<cellXfs count="(\d+)">/.exec(xml(before, "xl/styles.xml"))![1];
  assert.equal(list.length, Number(was) + 1, "the file's own formats are all still there, in their places");
  const back = (await readXlsx(await writeXlsx(book))).book;
  assert.deepEqual([styleOf(back, cell(back, "A1")).b, styleOf(back, cell(back, "A1")).u], [1, 1]);
});

test("inserting rows and renaming a sheet moves everything that was carried through", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  book = ops.insertRows(book, 0, 1, 2);
  book = ops.renameSheet(book, 0, "Stock");
  const z = await save(book), wb = xml(z, "xl/workbook.xml");
  assert.deepEqual(xml(z, "xl/charts/chart1.xml").match(/<c:f>[^<]*<\/c:f>/g), ["<c:f>Stock!$B$1</c:f>", "<c:f>Stock!$A$4:$A$11</c:f>", "<c:f>Stock!$B$4:$B$11</c:f>"]);
  assert.match(xml(z, "xl/pivotCache/pivotCacheDefinition1.xml"), /<worksheetSource ref="A1:D11" sheet="Stock"/);
  assert.match(wb, /<definedName name="_xlnm.Print_Area" localSheetId="0">Stock!\$A\$1:\$D\$11<\/definedName>/);
  assert.match(wb, /<definedName name="Qtys">Stock!\$B\$4:\$B\$11<\/definedName>/);
  assert.match(xml(z, "xl/worksheets/sheet1.xml"), /<xm:f>Stock!B4:C4<\/xm:f><xm:sqref>E4<\/xm:sqref>/);
  assert.deepEqual(xml(z, "xl/threadedComments/threadedComment1.xml").match(/ref="\w+"/g), ['ref="A4"', 'ref="A4"']);
  assert.match(xml(z, "xl/comments1.xml"), /<comment ref="A4"/);
  assert.match(xml(z, "xl/drawings/vmlDrawing1.vml"), /<x:Row>3<\/x:Row>/);
  assert.deepEqual(xml(z, "xl/drawings/drawing1.xml").match(/<xdr:from><xdr:col>\d+<\/xdr:col><xdr:colOff>\d+<\/xdr:colOff><xdr:row>(\d+)/g)!.map((m) => Number(/(\d+)$/.exec(m)![1])), [3, 18, 15], "charts and the picture move down two rows");
  assert.equal(xml(z, "xl/tables/table1.xml"), xml(parts(fixture("excel-parts.xlsx")), "xl/tables/table1.xml"), "the table on another sheet stays where it was");
  assert.doesNotMatch(wb + xml(z, "xl/charts/chart1.xml"), /\bData!/, "nothing points at the old name");
});

test("deleting a sheet takes its parts with it; deleting a column drops the rules that were only on it", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  book = ops.deleteSheet(book, 2);
  const z = await save(book);
  assert.ok(!z["xl/tables/table1.xml"] && !z["xl/worksheets/sheet3.xml"], "the Table sheet and its table are gone");
  assert.doesNotMatch(xml(z, "[Content_Types].xml"), /table1\.xml|sheet3\.xml/);
  assert.ok(z["xl/pivotTables/pivotTable1.xml"] && z["xl/charts/chart2.xml"], "the other sheets' parts stay");

  let rules = (await readXlsx(fixture("excel-rules.xlsx"))).book;
  rules = ops.insertRows(rules, 0, 0, 1);
  rules = ops.deleteCols(rules, 0, 3, 2); // D (dates) and E (the list validation)
  const s = xml(await save(rules), "xl/worksheets/sheet1.xml");
  assert.match(s, /<conditionalFormatting sqref="B3:B8">/);
  assert.match(s, /<formula>\$B3&gt;20<\/formula>/);
  assert.doesNotMatch(s, /<dataValidations/, "the validation was only on the deleted column");
  assert.match(s, /<hyperlink ref="A2"/);
  assert.match(s, /<mergeCell ref="F2:G3"\/>/);
  assert.match(s, /<col min="5" max="5" width="0" hidden="1"/);
  assert.match(s, /<row r="10"[^>]*hidden="1"/);
});

test("a new workbook gets a package of its own: styles, strings, sheets, the filter's name", async () => {
  const { demoBook } = await import("../src/office/sheet/demo.ts");
  let book = ops.setFilter(demoBook(), 1, { r1: 0, c1: 0, r2: 3, c2: 2 });
  book = ops.setFilterRule(book, 1, 2, { only: ["Ada"] });
  book = ops.setHidden(book, 0, "col", [6], true);
  const z = await save(book);
  assert.deepEqual(Object.keys(z).sort(), ["[Content_Types].xml", "_rels/.rels", "docProps/app.xml", "docProps/core.xml", "xl/_rels/workbook.xml.rels", "xl/sharedStrings.xml", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]);
  assert.match(xml(z, "xl/workbook.xml"), /<definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">Notes!\$A\$1:\$C\$4<\/definedName>/);
  assert.match(xml(z, "xl/worksheets/sheet2.xml"), /<autoFilter ref="A1:C4"><filterColumn colId="2"><filters><filter val="Ada"\/><\/filters><\/filterColumn><\/autoFilter>/);
  assert.match(xml(z, "xl/worksheets/sheet2.xml"), /<row r="3" hidden="1">/, "the row the filter hides is hidden in Excel too");
  assert.match(xml(z, "xl/worksheets/sheet1.xml"), /<sheetFormatPr defaultColWidth="13" defaultRowHeight="18" customHeight="1"\/>/);
  const back = await readXlsx(await writeXlsx(book));
  assert.deepEqual([back.ours, [...back.book.sheets[0].hideC ?? []], back.book.sheets[1].filter?.cols[2]], [true, [6], { only: ["Ada"] }]);
});

test("hidden sheets, rich text and cell metadata come back as they were", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  book = { ...book, sheets: book.sheets.map((s, i) => (i === 2 ? { ...s, state: "hidden" as const } : s)) };
  const z = await save(book);
  assert.match(xml(z, "xl/workbook.xml"), /<sheet name="Table" sheetId="3" r:id="rId\d+" state="hidden"\/>/);
  const back = await readXlsx(await writeXlsx(book));
  assert.equal(back.book.sheets[2].state, "hidden");
  assert.match(back.warnings.join(" "), /A hidden sheet \(Table\) is shown here, dimmed/);
});
