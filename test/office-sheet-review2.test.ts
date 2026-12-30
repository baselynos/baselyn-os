// The second Codex review of Spreadsheets: each finding, and the content guard, as a test that failed before the fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped } from "fflate";
import { fromRows, getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { evaluate, recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { removeName, setName } from "../src/office/sheet/names.ts";
import { convertToRange, makeTable } from "../src/office/sheet/table-ops.ts";
import { parse, toExcel } from "../src/office/sheet/formula.ts";
import { checkXml } from "../src/office/xml-check.ts";

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const at = (b: Book, a: string, si = 0) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
async function made(rows: (string | number | null)[][], patch: (z: Unzipped) => void, sheets = ["S"]): Promise<Uint8Array> {
  const z = unzipSync(await writeXlsx(recalc(fromRows(newBook(sheets), 0, rows))));
  patch(z);
  return zipSync(z);
}
const part = (z: Unzipped, p: string) => strFromU8(z[p]);
const put = (z: Unzipped, p: string, fn: (s: string) => string) => { z[p] = strToU8(fn(part(z, p))); };
const saved = async (b: Book) => unzipSync(await writeXlsx(b));
const reread = async (b: Book) => (await readXlsx(await writeXlsx(b))).book;
/** Every SpreadsheetML element written with the prefix s: and no default namespace (what another program may write). */
const prefixAll = (xml: string) => xml.replace(/<(\/?)([A-Za-z][\w.-]*)(?=[\s/>])/g, (_m, sl: string, n: string) => `<${sl}s:${n}`).replace(` xmlns="${MAIN}"`, ` xmlns:s="${MAIN}"`);
/** The namespace each element of a part is in, resolved the XML way (declarations in scope): [namespace, local name][]. */
function elementsOf(xml: string): [string, string][] {
  const out: [string, string][] = [], stack: Map<string, string>[] = [new Map()];
  for (const m of xml.matchAll(/<(\/?)([A-Za-z_][\w.:-]*)([^>]*?)(\/?)>/g)) {
    if (m[1]) { stack.pop(); continue; }
    const scope = new Map(stack[stack.length - 1]);
    for (const d of m[3].matchAll(/xmlns(?::([\w.-]+))?="([^"]*)"/g)) scope.set(d[1] ?? "", d[2]);
    const i = m[2].indexOf(":"), pre = i < 0 ? "" : m[2].slice(0, i);
    out.push([scope.get(pre) ?? "", i < 0 ? m[2] : m[2].slice(i + 1)]);
    if (!m[4]) stack.push(scope);
  }
  return out;
}
const DATE1904 = (z: Unzipped) => put(z, "xl/workbook.xml", (s) => s.replace("<workbookPr/>", '<workbookPr date1904="1"/>'));

test("1. cells, strings, styles and names written with a prefix are read, and an edit keeps them", async () => {
  const bytes = await made([["a", 2]], (z) => {
    put(z, "xl/workbook.xml", (s) => s.replace("</sheets>", '</sheets><definedNames><definedName name="Two">S!$B$1</definedName></definedNames>'));
    for (const p of ["xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/sharedStrings.xml", "xl/styles.xml"]) put(z, p, prefixAll);
  });
  const src = unzipSync(bytes);
  assert.match(part(src, "xl/worksheets/sheet1.xml"), /<s:row r="1"><s:c r="A1" t="s"><s:v>0<\/s:v><\/s:c><s:c r="B1"><s:v>2<\/s:v><\/s:c>/);
  const { book } = await readXlsx(bytes);
  assert.deepEqual([at(book, "A1")?.v, at(book, "B1")?.v], ["a", 2]);
  assert.deepEqual(book.names?.map((n) => n.name), ["Two"]);
  const edited = ops.format(ops.setInputs(book, 0, [{ r: 0, c: 2, text: "new" }, { r: 1, c: 0, text: "=Two*2" }]), 0, [{ r1: 0, c1: 2, r2: 0, c2: 2 }], { b: 1, nf: "0.000" });
  const z = await saved(edited);
  for (const p of ["xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/sharedStrings.xml", "xl/styles.xml"]) {
    assert.equal(checkXml(part(z, p)), null, p);
    // what was written there is in SpreadsheetML's namespace, whatever prefix the file used
    const foreign = elementsOf(part(z, p)).filter(([ns]) => ns !== MAIN);
    assert.deepEqual(foreign, [], `${p}: every element in the main namespace`);
  }
  const back = (await readXlsx(zipSync(z))).book;
  assert.deepEqual([at(back, "A1")?.v, at(back, "B1")?.v, at(back, "C1")?.v, at(back, "A2")?.v], ["a", 2, "new", 4]);
  assert.deepEqual([back.styles.list[at(back, "C1")!.s!]?.b, back.styles.list[at(back, "C1")!.s!]?.nf], [1, "0.000"]);
  // an element of another namespace that happens to be called c isn't a cell
  const odd = await made([[1]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s.replace("<worksheet ", '<worksheet xmlns:o="urn:other" ').replace('<c r="A1"><v>1</v></c>', '<c r="A1"><v>1</v></c><o:c r="B1"><o:v>9</o:v></o:c>')));
  assert.equal(at((await readXlsx(odd)).book, "B1"), undefined);
});

test("2. an ISO date (t=\"d\") in a 1904 workbook is read on its calendar, and goes back as ISO until edited", async () => {
  const cells = '<c r="A1" t="d"><v>2024-01-01T00:00:00</v></c><c r="B1"><f>YEAR(A1)</f></c>';
  for (const d1904 of [true, false]) {
    const bytes = await made([[1]], (z) => { if (d1904) DATE1904(z); put(z, "xl/worksheets/sheet1.xml", (s) => s.replace('<c r="A1"><v>1</v></c>', cells)); });
    const { book } = await readXlsx(bytes);
    assert.equal(at(book, "A1")?.v, d1904 ? 43830 : 45292);
    const b = ops.setInput(book, 0, 2, 0, "x");
    assert.equal(at(b, "B1")?.v, 2024);
    assert.match(part(await saved(b), "xl/worksheets/sheet1.xml"), /<c r="A1" t="d"><v>2024-01-01T00:00:00<\/v><\/c>/);
    const typed = ops.setInput(b, 0, 0, 0, "1/2/2024");
    assert.match(part(await saved(typed), "xl/worksheets/sheet1.xml"), new RegExp(`<c r="A1"( s="\\d+")?><v>${d1904 ? 43831 : 45293}</v></c>`));
  }
});

test("3. date functions from the library count on a 1904 workbook's calendar", async () => {
  const b1904 = (await readXlsx(await made([[1]], DATE1904))).book, b1900 = (await readXlsx(await made([[1]], () => {}))).book;
  // what Excel works out (checked in Excel for Mac, review2-3-workday.xlsx)
  assert.equal(evaluate(b1904, 0, "NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,5))"), 5);
  assert.equal(evaluate(b1904, 0, "WORKDAY(DATE(2024,1,1),4)"), 43834);
  assert.equal(evaluate(b1904, 0, "WORKDAY(DATE(2024,1,1),4,DATE(2024,1,3))"), 43837);
  assert.equal(evaluate(b1904, 0, "NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),11)"), 6);
  assert.equal(evaluate(b1904, 0, "WORKDAY.INTL(DATE(2024,1,1),5,11)"), 43835);
  assert.equal(evaluate(b1904, 0, "WEEKNUM(DATE(2024,1,8))"), 2);
  assert.equal(evaluate(b1904, 0, "YEARFRAC(DATE(2024,1,1),DATE(2024,7,1))"), 0.5);
  assert.equal(evaluate(b1904, 0, "DAYS360(DATE(2024,1,1),DATE(2024,3,1))"), 60);
  assert.equal(evaluate(b1904, 0, "ISOWEEKNUM(DATE(2024,1,1))"), 1);
  assert.equal(evaluate(b1900, 0, "NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,5))"), 5);
  assert.equal(evaluate(b1900, 0, "WORKDAY(DATE(2024,1,1),4)"), 45296);
});

test("4. a LET name is local only inside its own body: the same name outside reads the defined name", () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[5]]));
  b = setName(b, null, { name: "Rate", ref: "S!$A$1" });
  b = ops.setInput(b, 0, 0, 1, "=Rate+LET(Rate,1,Rate)");
  assert.equal(at(b, "B1")?.v, 6);
  assert.deepEqual(parse("Rate+LET(Rate,1,Rate)").names, ["Rate"]);
  assert.deepEqual(parse("LET(Rate,Rate+1,Rate)").names, ["Rate"], "the initializer's Rate is the outer one");
  assert.deepEqual(parse("LET(x,1,x+y)").names, ["y"]);
  assert.deepEqual(parse("LAMBDA(x,x+Rate)(2)").names, ["Rate"]);
  b = ops.setInput(b, 0, 0, 0, "10");
  assert.equal(at(b, "B1")?.v, 11, "worked out again when A1 changes");
  b = ops.setInput(b, 0, 0, 2, "=LET(Rate,Rate+1,Rate)");
  assert.equal(at(b, "C1")?.v, 11);
  b = ops.setInput(b, 0, 0, 0, "20");
  assert.equal(at(b, "C1")?.v, 21);
});

test("5. renaming a name rewrites a LET initializer's outer use, never the LET's own name", () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[5]]));
  b = setName(b, null, { name: "Rate", ref: "S!$A$1" });
  b = ops.setInput(b, 0, 0, 1, "=LET(Rate,Rate+1,Rate*2)");
  assert.equal(at(b, "B1")?.v, 12);
  assert.equal(toExcel("LET(Rate,Rate+1,Rate*2)"), "_xlfn.LET(_xlpm.Rate,Rate+1,_xlpm.Rate*2)");
  b = setName(b, b.names![0], { name: "Tax", ref: "S!$A$1" });
  assert.equal(at(b, "B1")?.f, "LET(Rate,Tax+1,Rate*2)");
  assert.equal(at(b, "B1")?.v, 12);
});

test("6. a sheet's own name, named from another sheet, works after that sheet is renamed (and saves so)", async () => {
  let b = recalc(fromRows(newBook(["One", "Two"]), 0, [[{ f: "Two!Rate" }]]));
  b = setName(b, null, { name: "Rate", ref: "2", sid: b.sheets[1].id });
  assert.equal(at(b, "A1")?.v, 2);
  b = ops.renameSheet(b, 1, "New");
  assert.deepEqual([at(b, "A1")?.f, at(b, "A1")?.v], ["New!Rate", 2]);
  b = ops.setInput(b, 0, 1, 0, "=New!Rate*3");
  assert.equal(at(b, "A2")?.v, 6);
  assert.match(part(await saved(b), "xl/worksheets/sheet1.xml"), /<c r="A1"><f>New!Rate<\/f><v>2<\/v><\/c>/);
  b = ops.addSheet(b, "First", 0);
  assert.equal(at(b, "A1", 1)?.v, 2, "and after a sheet is added before it");
});

test("7. a table's own filter criteria survive columns going in or out, each moving with its column", async () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [["a", "b", "c"], [1, 5, 9], [2, 20, 8], [3, 30, 7]]));
  b = makeTable(b, 0, { r1: 0, c1: 0, r2: 3, c2: 2 }, true);
  const bytes = await (async () => {
    const z = await saved(b);
    const tp = Object.keys(z).find((p) => /^xl\/tables\//.test(p))!;
    put(z, tp, (s) => s.replace(/<autoFilter ref="A1:C4"\/>/, '<autoFilter ref="A1:C4"><filterColumn colId="1"><customFilters><customFilter operator="greaterThan" val="10"/></customFilters></filterColumn></autoFilter>'));
    return zipSync(z);
  })();
  const { book } = await readXlsx(bytes);
  const table = (z: Unzipped) => part(z, Object.keys(z).find((p) => /^xl\/tables\//.test(p))!);
  const crit = '<customFilters><customFilter operator="greaterThan" val="10"/></customFilters>';
  // a column in before B: the criterion is on the 3rd column now
  let x = table(await saved(ops.insertCols(book, 0, 1, 1)));
  assert.match(x, new RegExp(`<autoFilter ref="A1:D4"><filterColumn colId="2">${crit}</filterColumn></autoFilter>`));
  // column C deleted: B keeps its criterion
  x = table(await saved(ops.deleteCols(book, 0, 2, 1)));
  assert.match(x, new RegExp(`<autoFilter ref="A1:B4"><filterColumn colId="1">${crit}</filterColumn></autoFilter>`));
  // column A deleted: B is the first column
  x = table(await saved(ops.deleteCols(book, 0, 0, 1)));
  assert.match(x, new RegExp(`<autoFilter ref="A1:B4"><filterColumn colId="0">${crit}</filterColumn></autoFilter>`));
  // column B itself deleted: its criterion goes, nothing else does
  x = table(await saved(ops.deleteCols(book, 0, 1, 1)));
  assert.match(x, /<autoFilter ref="A1:B4"\/>/);
  // and a rule set here on another column is added beside the file's own
  const t = book.sheets[0].tables![0];
  const ruled = ops.setFilterRule(book, 0, 0, { only: ["2"] }, t.id);
  x = table(await saved(ruled));
  assert.match(x, new RegExp(`<filterColumn colId="0"><filters><filter val="2"/></filters></filterColumn><filterColumn colId="1">${crit}</filterColumn>`));
});

test("8. a name scoped to a chart sheet goes back as written, its sheet number following the sheet", async () => {
  const bytes = (() => {
    const z = unzipSync(fixture("excel-chartsheet.xlsx"));
    put(z, "xl/workbook.xml", (s) => s.replace("</sheets>", '</sheets><definedNames><definedName name="ChartTitle" localSheetId="1">"Sales"</definedName><definedName name="Total">Sheet1!$B$2:$B$4</definedName></definedNames>'));
    return zipSync(z);
  })();
  const { book } = await readXlsx(bytes);
  let wb = part(await saved(ops.setInput(book, 0, 4, 0, "Apr")), "xl/workbook.xml");
  assert.match(wb, /<definedName name="ChartTitle" localSheetId="1">"Sales"<\/definedName>/);
  assert.match(wb, /<definedName name="Total">Sheet1!\$B\$2:\$B\$4<\/definedName>/);
  // a sheet put in front: the chart sheet is the third now
  wb = part(await saved(ops.addSheet(book, "First", 0)), "xl/workbook.xml");
  assert.match(wb, /<definedName name="ChartTitle" localSheetId="2">"Sales"<\/definedName>/);
});

test("content guard: a save that would lose cells, names, rules, tables, merges or links nobody deleted is refused", async () => {
  const { book } = await readXlsx(fixture("excel-tables.xlsx"));
  const sh = book.sheets[0];
  // the reader "missing" a cell: gone from what was loaded and from the book, but the file had it
  let first: [number, number] | null = null;
  for (const [ci, chunk] of sh.chunks) { for (const [k, cell] of chunk) if (typeof cell.v === "number" && cell.f === undefined) { first = [ci * 64 + (k >> 14), k & 16383]; break; } if (first) break; }
  const lost = ops.setInput(book, 0, first![0], first![1], "");
  const blind = { ...lost, pkg: { ...lost.pkg!, loaded: new Map([[sh.id, { ...lost.sheets[0] }]]) } };
  await assert.rejects(writeXlsx(blind), /wasn't saved: .*would lose 1 cell/);
  // the same cell cleared by hand saves
  assert.ok((await writeXlsx(lost)).length > 0);
  // a name the reader didn't keep
  const named = (await readXlsx(await made([[1]], (z) => put(z, "xl/workbook.xml", (s) => s.replace("</sheets>", '</sheets><definedNames><definedName name="Keep">S!$A$1</definedName></definedNames>'))))).book;
  const forgot = { ...named, names: [], pkg: { ...named.pkg!, defined: [] } };
  await assert.rejects(writeXlsx(forgot as Book), /wasn't saved: .*would lose 1 defined name/);
  assert.ok((await writeXlsx(removeName(named, named.names![0]))).length > 0, "deleting the name saves");
  // deleting rows, columns, a sheet, rules, tables and names by hand all save, in every Excel-made fixture
  for (const f of ["excel-rules.xlsx", "excel-parts.xlsx", "excel-cf-kinds.xlsx", "excel-sparklines.xlsx", "excel-legacy.xlsx", "excel-shapes.xlsx"]) {
    const { book: x } = await readXlsx(fixture(f));
    let b = ops.deleteRows(x, 0, 0, 3);
    b = ops.deleteCols(b, 0, 0, 2);
    b = ops.clear(b, 0, [{ r1: 0, c1: 0, r2: 20, c2: 20 }], "all");
    assert.ok((await writeXlsx(b)).length > 0, f);
    assert.ok((await writeXlsx(ops.deleteSheet(ops.addSheet(x, "More"), 0))).length > 0, f);
  }
  const t = book.sheets[0].tables![0];
  assert.ok((await writeXlsx(convertToRange(book, 0, t.id))).length > 0, "a table made a range saves");
  // it would have caught findings 1 and 8 on its own: a reader that skipped the prefixed cells, one that dropped the
  // chart sheet's name
  const pre = await made([["a", 2]], (z) => { for (const p of ["xl/worksheets/sheet1.xml", "xl/sharedStrings.xml"]) put(z, p, prefixAll); });
  const read1 = (await readXlsx(pre)).book, empty = { ...read1.sheets[0], chunks: new Map() };
  const skipped = ops.setInput({ ...read1, sheets: [empty], pkg: { ...read1.pkg!, loaded: new Map([[empty.id, { ...empty }]]) } }, 0, 0, 2, "7");
  await assert.rejects(writeXlsx(skipped), /wasn't saved: S would lose 2 cells that weren't deleted here/);
  const cs = (() => { const z = unzipSync(fixture("excel-chartsheet.xlsx")); put(z, "xl/workbook.xml", (s) => s.replace("</sheets>", '</sheets><definedNames><definedName name="ChartTitle" localSheetId="1">"Sales"</definedName></definedNames>')); return zipSync(z); })();
  const read8 = (await readXlsx(cs)).book;
  await assert.rejects(writeXlsx(ops.setInput({ ...read8, pkg: { ...read8.pkg!, keptNames: undefined } }, 0, 4, 0, "Apr")), /would lose 1 defined name/);
});
