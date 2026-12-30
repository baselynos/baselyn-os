// The third Codex review of Spreadsheets: each finding, the XML scanner (A) and the content check by position and value
// (B), as tests that failed before the fixes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped } from "fflate";
import { fromRows, getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { setName } from "../src/office/sheet/names.ts";
import { makeTable } from "../src/office/sheet/table-ops.ts";
import { setNote, addComment } from "../src/office/sheet/notes.ts";
import { setLink } from "../src/office/sheet/links.ts";
import * as xml from "../src/office/sheet/xml.ts";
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
/** The namespace each element of a part is in, resolved the XML way: [namespace, local name][] (checked independently). */
function elementsOf(xml: string): [string, string][] {
  const out: [string, string][] = [], stack: Map<string, string>[] = [new Map()];
  for (const m of xml.matchAll(/<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g)) {
    if (m[1]) { stack.pop(); continue; }
    const scope = new Map(stack[stack.length - 1]);
    for (const d of m[3].matchAll(/xmlns(?::([\w.-]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) scope.set(d[1] ?? "", d[2] ?? d[3]);
    const i = m[2].indexOf(":"), pre = i < 0 ? "" : m[2].slice(0, i);
    out.push([scope.get(pre) ?? "", i < 0 ? m[2] : m[2].slice(i + 1)]);
    if (!m[4]) stack.push(scope);
  }
  return out;
}
const prefixAll = (xml: string) => xml.replace(/<(\/?)([A-Za-z][\w.-]*)(?=[\s/>])/g, (_m, sl: string, n: string) => `<${sl}s:${n}`).replace(` xmlns="${MAIN}"`, ` xmlns:s="${MAIN}"`);

test("A. the XML scanner: quotes, references, CDATA, comments, PIs, a DOCTYPE, empty elements, namespaces at every element", () => {
  const src = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x "a>b">]><!-- a > comment --><r xmlns="urn:r" a = 'one "1"' b="t&amp;w&#x41;&#66;">
    <?pi with > inside?><k xmlns:p="urn:p" c='x>y'><p:q/><![CDATA[<not a tag> & such]]>text &lt;here&gt;</k><e xmlns=""><f/></e><g/></r>`;
  const seen: string[] = [];
  xml.scan(src, { open: (t) => { seen.push(`${t.local}@${t.ns}`); }, text: (s, e, cdata) => { if (cdata) seen.push(`cdata:${src.slice(s, e)}`); } });
  assert.deepEqual(seen, ["r@urn:r", "k@urn:r", "q@urn:p", "cdata:<not a tag> & such", "e@", "f@", "g@urn:r"]);
  const r = xml.parse(src);
  assert.deepEqual([r.a.a, r.a.b], ['one "1"', "t&wAB"]);
  const k = xml.kid(r, "k")!;
  // k holds an element (p:q): what's between its elements is element content, not its text (round 4: a CDATA section
  // there holds no value); a leaf's text is every piece of it, CDATA and references read, comments left out
  assert.deepEqual([k.a.c, k.t], ["x>y", ""]);
  assert.equal(xml.kid(xml.parse("<r><t>a<![CDATA[<b> & c]]>&lt;d&gt;<!-- x --></t></r>"), "t")?.t, "a<b> & c<d>");
  assert.equal(xml.kids(r, "g").length, 1);
  assert.equal(xml.kid(r, "e"), undefined, "an element in no namespace isn't the root's own e");
  assert.equal(xml.kid(r, "*:e")?.k.length, 1);
});

test("1. cells inside a row that declares its own prefix are read, and kept by an edit", async () => {
  const bytes = await made([[1, 2], [3]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s
    .replace('<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row>', `<row r="1" xmlns:s="${MAIN}"><s:c r="A1"><s:v>1</s:v></s:c><s:c r="B1"><s:f>A1*2</s:f><s:v>2</s:v></s:c></row>`)
    .replace('<c r="A2"><v>3</v></c>', '<c r="A2"><v>3</v></c><c xmlns="urn:other" r="B2"><v>9</v></c>')));
  const { book } = await readXlsx(bytes);
  assert.deepEqual([at(book, "A1")?.v, at(book, "B1")?.f, at(book, "B1")?.v, at(book, "A2")?.v, at(book, "B2")], [1, "A1*2", 2, 3, undefined]);
  const back = await reread(ops.setInput(book, 0, 0, 2, "7"));
  assert.deepEqual([at(back, "A1")?.v, at(back, "B1")?.f, at(back, "C1")?.v, at(back, "A2")?.v], [1, "A1*2", 7, 3]);
});

test("2. single-quoted attributes and white space around = put cells where they are", async () => {
  const bytes = await made([["a", "b"]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s
    .replace(/<row r="1"><c r="A1" t="s"><v>0<\/v><\/c><c r="B1" t="s"><v>1<\/v><\/c><\/row>/, `<row r='3' spans = '3:4'><c r='C3' t='s'><v>0</v></c><c r = "D3" t = 's' ><v>1</v></c></row>`)));
  const { book } = await readXlsx(bytes);
  assert.deepEqual([at(book, "C3")?.v, at(book, "D3")?.v, at(book, "A1")], ["a", "b", undefined]);
  const back = await reread(ops.setInput(book, 0, 0, 0, "x"));
  assert.deepEqual([at(back, "A1")?.v, at(back, "C3")?.v, at(back, "D3")?.v], ["x", "a", "b"]);
});

test("3. a pivot table that would grow over other cells isn't refreshed, and nothing changes", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  const { refreshPivot } = await import("../src/office/sheet/pivot.ts");
  book = ops.setInput(book, 0, 1, 3, "West"); // a new region: one more row in the pivot table (A3:B7 → A3:B8)
  book = ops.setInput(book, 1, 7, 0, "keep me");
  assert.throws(() => refreshPivot(book, 1, 0), /There's already data in Pivot!A8/);
  assert.equal(at(book, "A8", 1)?.v, "keep me");
  // with room it grows as before
  const cleared = ops.setInput(book, 1, 7, 0, "");
  const grown = refreshPivot(cleared, 1, 0);
  assert.equal(at(grown, "A8", 1)?.v, "Grand Total");
});

test("4. every conditional formatting block written into a prefixed sheet is in SpreadsheetML's namespace", async () => {
  const bytes = await made([[1], [2]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => prefixAll(s)));
  let { book } = await readXlsx(bytes);
  const { addCf } = await import("../src/office/sheet/cf.ts");
  book = addCf(book, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { type: "cellIs", op: "greaterThan", f: ["1"], look: { b: 1 } } as never);
  book = addCf(book, 0, [{ r1: 1, c1: 0, r2: 1, c2: 0 }], { type: "cellIs", op: "lessThan", f: ["5"], look: { i: 1 } } as never);
  const sheet = part(await saved(book), "xl/worksheets/sheet1.xml");
  assert.equal((sheet.match(/<conditionalFormatting\b/g) ?? []).length, 2);
  assert.equal(checkXml(sheet), null);
  assert.deepEqual(elementsOf(sheet).filter(([ns]) => ns !== MAIN), []);
});

test("5. a defined name is worked out in its own scope, never a caller's LET names", () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[1]]));
  b = setName(b, null, { name: "Rate", ref: "5" });
  b = setName(b, null, { name: "Tax", ref: "Rate*2" });
  b = ops.setInputs(b, 0, [{ r: 0, c: 1, text: "=LET(Rate,100,Tax)" }, { r: 0, c: 2, text: "=LET(Rate,100,Rate+Tax)" }]);
  assert.deepEqual([at(b, "B1")?.v, at(b, "C1")?.v], [10, 110]);
});

test("6. a name kept for a chart sheet has its references moved like everything else", async () => {
  const bytes = (() => {
    const z = unzipSync(fixture("excel-chartsheet.xlsx"));
    put(z, "xl/workbook.xml", (s) => s.replace("</sheets>", '</sheets><definedNames><definedName name="ChartData" localSheetId="1">Sheet1!$B$2:$B$4</definedName></definedNames>'));
    return zipSync(z);
  })();
  const { book } = await readXlsx(bytes);
  const wb = async (b: Book) => part(await saved(b), "xl/workbook.xml");
  assert.match(await wb(ops.insertRows(book, 0, 0, 1)), /<definedName name="ChartData" localSheetId="1">Sheet1!\$B\$3:\$B\$5<\/definedName>/);
  assert.match(await wb(ops.renameSheet(book, 0, "Data")), /<definedName name="ChartData" localSheetId="1">Data!\$B\$2:\$B\$4<\/definedName>/);
  assert.match(await wb(ops.deleteCols(book, 0, 1, 1)), /<definedName name="ChartData" localSheetId="1">#REF!<\/definedName>/, "its column deleted: #REF!, as the mover makes every reference to deleted cells");
  const two = ops.addSheet(book, "More");
  assert.match(await wb(ops.deleteSheet(two, 0)), /<definedName name="ChartData" localSheetId="0">#REF!\$B\$2:\$B\$4<\/definedName>|<definedName name="ChartData" localSheetId="0">#REF!<\/definedName>/);
});

test("7. renaming a name reaches every formula: tables' column and total formulas, links, kept rules", async () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [["a", "b"], [1, 2], [3, 4]]));
  b = setName(b, null, { name: "Rate", ref: "2" });
  b = makeTable(b, 0, { r1: 0, c1: 0, r2: 2, c2: 1 }, true);
  const sh = b.sheets[0], t = sh.tables![0];
  b = { ...b, sheets: [{ ...sh, tables: [{ ...t, cols: t.cols.map((c, i) => (i === 1 ? { ...c, calc: "[@a]*Rate", fn: "custom", totalF: "SUM(Table1[b])*Rate" } : c)) }] }] };
  b = setLink(b, 0, 4, 0, { loc: "Rate" }, "go");
  b = setName(b, b.names![0], { name: "Tax", ref: "2" });
  const t2 = b.sheets[0].tables![0];
  assert.deepEqual([t2.cols[1].calc, t2.cols[1].totalF, b.sheets[0].links?.[0].loc], ["[@a]*Tax", "SUM(Table1[b])*Tax", "Tax"]);
  // a rule only newer Excel has, kept as written: its formula is renamed when the file is written
  const id = "{11111111-2222-3333-4444-555555555555}";
  const bytes = await made([[1]], (z) => {
    put(z, "xl/workbook.xml", (s) => s.replace("</sheets>", '</sheets><definedNames><definedName name="Rate">S!$A$1</definedName></definedNames>'));
    put(z, "xl/worksheets/sheet1.xml", (s) => s.replace("</worksheet>", `<extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"><x14:cfRule type="expression" priority="1" id="${id}"><xm:f>Rate&gt;1</xm:f><x14:dxf><font><b/></font></x14:dxf></x14:cfRule><xm:sqref>A1:A3</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst></worksheet>`));
  });
  const { book } = await readXlsx(bytes);
  const renamed = setName(book, book.names![0], { name: "Tax", ref: "S!$A$1" });
  assert.match(part(await saved(renamed), "xl/worksheets/sheet1.xml"), /<xm:f>Tax&gt;1<\/xm:f>/);
});

test("8. a new table column never takes a deleted column's id, so a deleted filter can't come back", async () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [["a", "b", "c"], [1, 5, 9], [2, 20, 8], [3, 30, 7]]));
  b = makeTable(b, 0, { r1: 0, c1: 0, r2: 3, c2: 2 }, true);
  const z = await saved(b), tp = Object.keys(z).find((p) => /^xl\/tables\//.test(p))!;
  put(z, tp, (s) => s.replace(/<autoFilter ref="A1:C4"\/>/, '<autoFilter ref="A1:C4"><filterColumn colId="2"><customFilters><customFilter operator="greaterThan" val="10"/></customFilters></filterColumn></autoFilter>'));
  const { book } = await readXlsx(zipSync(z));
  let next = ops.deleteCols(book, 0, 2, 1); // c (id 3) goes, with its criterion
  next = ops.insertCols(next, 0, 1, 1); // a new column inside the table
  const ids = next.sheets[0].tables![0].cols.map((c) => c.id);
  assert.deepEqual(ids, [1, 4, 2], "the new column's id is above any the table ever had");
  const x = part(await saved(next), tp);
  assert.doesNotMatch(x, /greaterThan/);
  assert.match(x, /<tableColumn id="4"/);
});

test("9. sorting takes a row's links, notes and comments along with it", async () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [["n", "who"], [3, "c"], [1, "a"], [2, "b"]]));
  b = setLink(b, 0, 1, 1, { url: "https://example.com/c" });
  b = setNote(b, 0, 2, 1, "about a");
  b = addComment(b, 0, 3, 1, "about b", "Sam");
  b = ops.sortRange(b, 0, { r1: 0, c1: 0, r2: 3, c2: 1 }, 0, false, true);
  assert.deepEqual([1, 2, 3].map((r) => getCell(b.sheets[0], r, 1)?.v), ["a", "b", "c"]);
  assert.deepEqual(b.sheets[0].links?.map((l) => [l.at.r1, l.url]), [[3, "https://example.com/c"]]);
  assert.deepEqual(b.sheets[0].notes?.map((n) => [n.r, n.text]), [[1, "about a"]]);
  assert.deepEqual(b.sheets[0].threads?.map((t) => [t.r, t.items[0].text]), [[2, "about b"]]);
  assert.ok((await writeXlsx(b)).length > 0);
});

test("10. ISO dates before March 1900 count Excel's way (1 January 1900 is 1), both ways", async () => {
  const cells = ["1900-01-01T00:00:00", "1900-02-28T00:00:00", "1900-03-01T00:00:00", "2024-01-01T00:00:00"].map((d, i) => `<c r="${"ABCD"[i]}1" t="d"><v>${d}</v></c>`).join("");
  const bytes = await made([[1]], (z) => put(z, "xl/worksheets/sheet1.xml", (s) => s.replace('<c r="A1"><v>1</v></c>', cells)));
  const { book } = await readXlsx(bytes);
  assert.deepEqual(["A1", "B1", "C1", "D1"].map((a) => at(book, a)?.v), [1, 59, 61, 45292]);
  const sheet = part(await saved(ops.setInput(book, 0, 2, 0, "x")), "xl/worksheets/sheet1.xml");
  assert.match(sheet, /<c r="A1" t="d"><v>1900-01-01T00:00:00<\/v><\/c>/);
  assert.match(sheet, /<c r="B1" t="d"><v>1900-02-28T00:00:00<\/v><\/c>/);
});

test("B. the content check by position and value: an untouched cell or anchor that moves where no edit put it refuses the save", async () => {
  const { book } = await readXlsx(fixture("excel-rules.xlsx"));
  const sh = book.sheets[0];
  // a reader that put a cell in the wrong place: the file says one address, what was read says another
  let first: [number, number] | null = null;
  for (const [ci, chunk] of sh.chunks) { for (const [k, cell] of chunk) if (typeof cell.v === "number" && cell.f === undefined) { first = [ci * 64 + (k >> 14), k & 16383]; break; } if (first) break; }
  const [r, c] = first!, cell = getCell(sh, r, c)!;
  const { editor, withSheet } = await import("../src/office/sheet/model.ts");
  const ed = editor(sh); ed.set(r, c, undefined); ed.set(r + 500, c, cell);
  const misplaced = withSheet(book, 0, ed.done());
  const blind = { ...misplaced, pkg: { ...misplaced.pkg!, loaded: new Map([[sh.id, misplaced.sheets[0]]]) } };
  const typed = ops.setInput(blind, 0, 600, 20, "1"); // an edit somewhere else, so the sheet is written
  await assert.rejects(writeXlsx(typed), /wasn't saved: .*isn't where the file had it/);
  // a sort that left a link behind on its old row
  let s = recalc(fromRows(newBook(["S"]), 0, [["n"], [2], [1]]));
  s = setLink(s, 0, 1, 0, { url: "https://example.com/two" });
  const opened = (await readXlsx(await writeXlsx(s))).book;
  const sorted = ops.sortRange(opened, 0, { r1: 0, c1: 0, r2: 2, c2: 0 }, 0, false, true);
  const left = { ...sorted, sheets: [{ ...sorted.sheets[0], links: opened.sheets[0].links }] };
  await assert.rejects(writeXlsx(left), /wasn't saved: the link on S!A2 didn't move with its cell/);
  assert.ok((await writeXlsx(sorted)).length > 0, "the sort itself saves");
  // the user's own edits, moves and sorts all save
  let x = ops.insertRows(book, 0, 2, 3);
  x = ops.deleteCols(x, 0, 0, 1);
  x = ops.sortRange(x, 0, { r1: 0, c1: 0, r2: 30, c2: 3 }, 0, true);
  x = ops.setInput(x, 0, 1, 1, "changed");
  assert.ok((await writeXlsx(x)).length > 0);
});
