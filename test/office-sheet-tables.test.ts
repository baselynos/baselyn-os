// Excel tables (src/office/sheet/table.ts, table-ops.ts, table-style.ts): read from what Excel for Mac wrote, their
// structured references worked out the way Excel works them out, every built-in style drawn cell for cell the way
// Excel drew it, and the things a person does to a table (rename, header and total rows, AutoExpansion, Convert to
// Range…) written as table parts Excel opens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { filterHidden, colIndex, editor, fromRows, getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { adjustFormula, parse, srefText } from "../src/office/sheet/formula.ts";
import { friendly, readTable, tableXml } from "../src/office/sheet/table.ts";
import { convertToRange, makeTable, setTable, sortTable, tableLook } from "../src/office/sheet/table-ops.ts";
import { BUILTIN, BUILTIN_NAMES, tableCell, type TsOpts } from "../src/office/sheet/table-style.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { kid, kids, parse as xml } from "../src/office/sheet/xml.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const files = async (b: Book) => { const z = unzipSync(await writeXlsx(b)); return (p: string) => (z[p] ? strFromU8(z[p]) : undefined); };
const at = (b: Book, si: number, a: string) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const v = (b: Book, si: number, a: string) => at(b, si, a)?.v;
const f = (b: Book, si: number, a: string) => at(b, si, a)?.f;
const tables = async () => (await readXlsx(fixture("excel-tables.xlsx"))).book;

test("Excel's tables are read: range, columns, total row, calculated column, style, filter buttons", async () => {
  const b = await tables(), [parts] = b.sheets[0].tables!, [crew] = b.sheets[1].tables!;
  assert.deepEqual([parts.name, parts.at, parts.header, parts.totals, parts.cols.map((c) => c.name)], ["Parts", { r1: 0, c1: 0, r2: 5, c2: 4 }, 1, 1, ["Item", "Qty", "Unit [kg]", "Q1", "Cost"]]);
  assert.deepEqual([parts.cols[0].label, parts.cols[4].fn, parts.cols[4].calc], ["Total", "sum", "Parts[[#This Row],[Qty]]*Parts[[#This Row],[Unit '[kg']]]"]);
  assert.deepEqual([parts.style, parts.filter], [{ name: "TableStyleMedium2", rows: 1, cols: 0, first: 0, last: 0 }, {}]);
  assert.deepEqual([crew.name, crew.at, crew.style, crew.filter], ["Crew", { r1: 1, c1: 1, r2: 4, c2: 3 }, { name: "TableStyleLight9", rows: 0, cols: 1, first: 1, last: 0 }, null]);
});

test("table references are worked out the way Excel worked them out", async () => {
  const b0 = await tables();
  // every result thrown away and worked out again here
  const cleared = { ...b0, sheets: b0.sheets.map((sh) => { const ed = editor(sh); for (const [k, ch] of sh.chunks) for (const [i, cell] of ch) if (cell.f !== undefined) ed.set((k << 6) + (i >> 14), i & 16383, { ...cell, v: null }); return ed.done(); }) };
  const b = recalc(cleared);
  for (const [si, a, want] of [[0, "G1", 100], [0, "G2", 0], [0, "G3", 27], [0, "G4", 4], [0, "G5", 122.1], [0, "G6", "Q1"], [0, "G7", 21], [0, "E2", 6], [0, "E5", 15], [0, "E6", 27.8], [1, "F2", 2796], [1, "F3", 27.8]] as const)
    assert.equal(v(b, si, a), want, `${a}: Excel says ${want}`);
});

test("structured references read and write the way Excel stores them", () => {
  const p = parse("Parts[[#This Row],[Qty]]*Parts[@[Unit '[kg']]]+SUM(Parts[[Qty]:[Q1]])+COUNTA(Parts[#All])+[@Qty]");
  assert.deepEqual(p.srefs, [{ table: "Parts", items: ["#this row"], c1: "Qty" }, { table: "Parts", items: ["#this row"], c1: "Unit [kg]" }, { table: "Parts", items: [], c1: "Qty", c2: "Q1" }, { table: "Parts", items: ["#all"] }, { items: ["#this row"], c1: "Qty" }]);
  assert.deepEqual(p.srefs.slice(0, 4).map(srefText), ["Parts[[#This Row],[Qty]]", "Parts[[#This Row],[Unit '[kg']]]", "Parts[[Qty]:[Q1]]", "Parts[#All]"]);
  assert.equal(parse("[1]Sheet1!A1").srefs.length, 0, "[1] is another workbook, not a table");
  assert.equal(adjustFormula("SUM(Parts[Q1])+Q1", "Sales", { sheet: "Sales", axis: "row", at: 0, n: 2 }), "SUM(Parts[Q1])+Q3", "a column called Q1 isn't a cell");
});

test("every built-in table style draws each cell the way Excel drew it (60 styles under 9 sets of options)", () => {
  // Excel laid each style out under each option set, then Convert to Range kept its look as plain cell formats
  const z = unzipSync(fixture("excel-table-styles.xlsx")), st = xml(strFromU8(z["xl/styles.xml"])), ws = strFromU8(z["xl/worksheets/sheet1.xml"]);
  const color = (el: ReturnType<typeof kid>) => (!el ? undefined : el.a.theme !== undefined ? `t${el.a.theme}${el.a.tint ? `@${Number(el.a.tint).toFixed(2)}` : ""}` : `#${el.a.rgb!.slice(-6)}`);
  const fonts = kids(kid(st, "fonts"), "font").map((x) => ({ bold: kid(x, "b") ? 1 : undefined, color: color(kid(x, "color")) }));
  const fills = kids(kid(st, "fills"), "fill").map((x) => { const p = kid(x, "patternFill"); return p?.a.patternType === "solid" ? color(kid(p, "fgColor")) : undefined; });
  const side = (x: ReturnType<typeof kid>) => (x?.a.style ? `${x.a.style}:${color(kid(x, "color"))}` : undefined);
  const borders = kids(kid(st, "borders"), "border").map((x) => ({ T: side(kid(x, "top")), B: side(kid(x, "bottom")), L: side(kid(x, "left")), R: side(kid(x, "right")) }));
  const xfs = kids(kid(st, "cellXfs"), "xf").map((x) => ({ fill: fills[Number(x.a.fillId)], ...fonts[Number(x.a.fontId)], ...borders[Number(x.a.borderId)] }));
  const s = new Map<string, number>();
  for (const m of ws.matchAll(/<c r="([A-Z]+)(\d+)"(?: s="(\d+)")?/g)) s.set(`${Number(m[2]) - 1}:${colIndex(m[1])}`, Number(m[3] ?? 0));
  const O = (h: number, t: number, rs: number, cs: number, fc: number, lc: number): TsOpts => ({ header: !!h, totals: !!t, rows: !!rs, cols: !!cs, first: !!fc, last: !!lc });
  const probes = [O(0, 0, 0, 0, 0, 0), O(1, 0, 0, 0, 0, 0), O(1, 1, 0, 0, 0, 0), O(1, 0, 1, 0, 0, 0), O(1, 0, 0, 1, 0, 0), O(1, 1, 0, 0, 1, 0), O(1, 1, 0, 0, 0, 1), O(1, 1, 1, 1, 1, 1), O(0, 1, 1, 0, 1, 0)];
  const key = (x: Record<string, unknown>) => JSON.stringify(["fill", "bold", "color", "T", "B", "L", "R"].map((k) => (k === "color" ? x[k] ?? "t1" : x[k] ?? null)));
  let cells = 0;
  BUILTIN_NAMES.forEach((name, i) => probes.forEach((o, p) => {
    const r0 = i * 7 + (o.header ? 0 : 1), c0 = p * 6, n = (o.header ? 1 : 0) + 4 + (o.totals ? 1 : 0);
    for (let r = 0; r < n; r++) for (let c = 0; c < 5; c++) {
      const want = xfs[s.get(`${r0 + r}:${c0 + c}`) ?? 0], got = tableCell(BUILTIN[name], n, 5, o, r, c);
      assert.equal(key(got), key(want), `${name}, option set ${p + 1}, row ${r + 1}, column ${c + 1}`);
      cells++;
    }
  }));
  assert.equal(cells, 14400);
});

test("a table written back unchanged is byte for byte Excel's; an untouched workbook keeps its table parts", async () => {
  for (const name of ["excel-tables.xlsx", "excel-parts.xlsx"]) {
    const z = unzipSync(fixture(name));
    for (const p of Object.keys(z).filter((x) => /^xl\/tables\//.test(x))) { const src = strFromU8(z[p]); assert.equal(tableXml(readTable(p, src)!, src), src.slice(src.indexOf("<table")), `${name} ${p}`); }
  }
  const b = await tables(), out = await files(ops.setInput(b, 0, 9, 9, "elsewhere")), z = unzipSync(fixture("excel-tables.xlsx"));
  for (const p of ["xl/tables/table1.xml", "xl/tables/table2.xml"]) assert.equal(out(p), strFromU8(z[p]));
});

test("typing over a header renames the column and every formula that uses it; a repeated name gets a number", async () => {
  let b = await tables();
  b = ops.setInput(b, 0, 0, 1, "Count");
  assert.deepEqual([f(b, 0, "G1"), f(b, 0, "G5"), f(b, 0, "E2")], ["SUM(Parts[Count])", "SUM(Parts[[Count]:[Q1]])", "Parts[[#This Row],[Count]]*Parts[[#This Row],[Unit '[kg']]]"]);
  assert.equal(b.sheets[0].tables![0].cols[4].calc, "Parts[[#This Row],[Count]]*Parts[[#This Row],[Unit '[kg']]]", "the calculated column too");
  b = ops.setInput(b, 0, 0, 3, "Item");
  assert.deepEqual([v(b, 0, "D1"), b.sheets[0].tables![0].cols[3].name, f(b, 0, "G7")], ["Item2", "Item2", "SUM(Parts[Item2])"]);
  b = ops.setInput(b, 0, 0, 2, "");
  assert.equal(v(b, 0, "C1"), "Column3", "an emptied header is named for its place");
  const x = await files(b);
  assert.match(x("xl/tables/table1.xml")!, /name="Count"\/>.*name="Column3"\/>.*name="Item2"\/>/);
});

test("renaming a table rewrites the formulas that name it, on every sheet", async () => {
  let b = await tables();
  assert.throws(() => setTable(b, 0, 1, { name: "Crew" }), /already a table called “Crew”/);
  assert.throws(() => setTable(b, 0, 1, { name: "A1" }), /cell address/);
  b = setTable(b, 0, 1, { name: "Stock" });
  assert.deepEqual([f(b, 0, "G1"), f(b, 0, "E6"), f(b, 1, "F3"), v(b, 1, "F3")], ["SUM(Stock[Qty])", "SUBTOTAL(109,Stock[Cost])", "Stock[[#Totals],[Cost]]", 27.8]);
  const x = (await files(b))("xl/tables/table1.xml")!;
  assert.match(x, /name="Stock" displayName="Stock" ref="A1:E6"/);
});

test("rows inserted inside a table grow it and fill its calculated column; a deleted column leaves #REF!; a header row can't be deleted alone", async () => {
  let b = await tables();
  b = ops.insertRows(b, 0, 3, 1);
  const t = b.sheets[0].tables![0];
  assert.deepEqual([t.at, f(b, 0, "E4"), v(b, 0, "G5")], [{ r1: 0, c1: 0, r2: 6, c2: 4 }, "Parts[[#This Row],[Qty]]*Parts[[#This Row],[Unit '[kg']]]", 5], "ROWS(Parts[#Data]) counts the new row");
  b = ops.deleteCols(b, 0, 3, 1); // Q1
  assert.deepEqual([b.sheets[0].tables![0].cols.map((c) => c.name), f(b, 0, "F8"), f(b, 0, "F6"), f(b, 0, "F2")], [["Item", "Qty", "Unit [kg]", "Cost"], "SUM(#REF!)", "SUM(#REF!)", "Parts[[#Totals],[Qty]]"]);
  assert.throws(() => ops.deleteRows(b, 0, 0, 1), /header row of the table Parts/);
  assert.throws(() => ops.deleteRows(b, 0, 1, 5), /at least one row of data/);
  const gone = ops.deleteRows(b, 0, 0, 7);
  assert.deepEqual([gone.sheets[0].tables, f(gone, 1, "F3")], [undefined, "#REF!"], "the whole table deleted: references to it are #REF!");
});

test("typing under or beside a table makes that row or column part of it; a formula in an empty column fills it", () => {
  let b = recalc(fromRows(newBook(["Jobs"]), 0, [["Job", "Hours", "Rate"], ["Wiring", 4, 90], ["Panel", 6, 95]]));
  b = makeTable(b, 0, { r1: 0, c1: 0, r2: 2, c2: 2 }, true);
  b = ops.setInput(b, 0, 0, 3, "Pay");
  assert.deepEqual([b.sheets[0].tables![0].at, b.sheets[0].tables![0].cols.map((c) => c.name)], [{ r1: 0, c1: 0, r2: 2, c2: 3 }, ["Job", "Hours", "Rate", "Pay"]]);
  b = ops.setInput(b, 0, 1, 3, "=[@Hours]*[@Rate]");
  assert.deepEqual([f(b, 0, "D2"), f(b, 0, "D3"), v(b, 0, "D3"), b.sheets[0].tables![0].cols[3].calc], ["Table1[[#This Row],[Hours]]*Table1[[#This Row],[Rate]]", "Table1[[#This Row],[Hours]]*Table1[[#This Row],[Rate]]", 570, "Table1[[#This Row],[Hours]]*Table1[[#This Row],[Rate]]"]);
  b = ops.setInput(b, 0, 3, 0, "Meter");
  assert.deepEqual([b.sheets[0].tables![0].at.r2, f(b, 0, "D4")], [3, "Table1[[#This Row],[Hours]]*Table1[[#This Row],[Rate]]"], "the new row gets the calculated column");
  assert.throws(() => ops.setInput(b, 0, 8, 8, "=[@Hours]"), /only inside a table/);
  assert.throws(() => ops.setInput(b, 0, 8, 8, "=Table1[Minutes]"), /no column called “Minutes”/);
  assert.throws(() => ops.setInput(b, 0, 8, 8, "=Nope[Hours]"), /no table called “Nope”/);
});

test("Format as a table: names from the first row or a header row added, refuses overlaps and merges, saved as a new part", async () => {
  let b = recalc(fromRows(newBook(["Data"]), 0, [["Name", "Qty", 2024], ["Ana", 3, 1], ["Ben", 5, 2]]));
  b = makeTable(b, 0, { r1: 0, c1: 0, r2: 2, c2: 2 }, true, "TableStyleLight9");
  const t = b.sheets[0].tables![0];
  assert.deepEqual([t.name, t.id, t.cols.map((c) => c.name), v(b, 0, "C1"), t.style?.name, t.filter], ["Table1", 1, ["Name", "Qty", "2024"], "2024", "TableStyleLight9", {}]);
  assert.throws(() => makeTable(b, 0, { r1: 2, c1: 1, r2: 4, c2: 3 }, true), /overlap: this runs into the table Table1/);
  let m = ops.merge(recalc(fromRows(newBook(), 0, [["a", "b"], [1, 2]])), 0, { r1: 0, c1: 0, r2: 0, c2: 1 });
  assert.throws(() => makeTable(m, 0, { r1: 0, c1: 0, r2: 1, c2: 1 }, true), /merged cells/);
  assert.throws(() => ops.merge(b, 0, { r1: 1, c1: 0, r2: 1, c2: 1 }), /can't be merged/);
  // no header: the empty row above takes the names, or a row is put in for them
  m = makeTable(recalc(fromRows(newBook(), 0, [[1, 2], [3, 4]], { r: 1, c: 0 })), 0, { r1: 1, c1: 0, r2: 2, c2: 1 }, false);
  assert.deepEqual([m.sheets[0].tables![0].at, v(m, 0, "A1"), v(m, 0, "B1"), v(m, 0, "A2")], [{ r1: 0, c1: 0, r2: 2, c2: 1 }, "Column1", "Column2", 1]);
  m = makeTable(recalc(fromRows(newBook(), 0, [[1, 2], [3, 4]])), 0, { r1: 0, c1: 0, r2: 1, c2: 1 }, false);
  assert.deepEqual([m.sheets[0].tables![0].at, v(m, 0, "A1"), v(m, 0, "A2")], [{ r1: 0, c1: 0, r2: 2, c2: 1 }, "Column1", 1]);
  const x = await files(b);
  assert.equal(x("xl/tables/table1.xml"), `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Table1" displayName="Table1" ref="A1:C3" totalsRowShown="0"><autoFilter ref="A1:C3"/><tableColumns count="3"><tableColumn id="1" name="Name"/><tableColumn id="2" name="Qty"/><tableColumn id="3" name="2024"/></tableColumns><tableStyleInfo name="TableStyleLight9" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>`);
  assert.match(x("xl/worksheets/sheet1.xml")!, /<c r="C1" t="s"><v>\d+<\/v><\/c>.*<tableParts count="1"><tablePart r:id="rId1"\/><\/tableParts><\/worksheet>$/s);
  assert.match(x("xl/worksheets/_rels/sheet1.xml.rels")!, /Type="http:\/\/schemas.openxmlformats.org\/officeDocument\/2006\/relationships\/table" Target="\.\.\/tables\/table1\.xml"/);
  assert.match(x("[Content_Types].xml")!, /PartName="\/xl\/tables\/table1\.xml" ContentType="application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.table\+xml"/);
  const back = (await readXlsx(await writeXlsx(b))).book;
  assert.deepEqual(back.sheets[0].tables!.map((y) => [y.name, y.at, y.cols.map((c) => c.name)]), [["Table1", { r1: 0, c1: 0, r2: 2, c2: 2 }, ["Name", "Qty", "2024"]]]);
});

test("the total row: Total and a SUBTOTAL that leaves filtered rows out; header row off and on; filter rules saved", async () => {
  let b = recalc(fromRows(newBook(["Jobs"]), 0, [["Job", "Hours"], ["Wiring", 4], ["Panel", 6], ["Meter", 2], [null, null], ["below", 1]]));
  b = makeTable(b, 0, { r1: 0, c1: 0, r2: 3, c2: 1 }, true);
  b = setTable(b, 0, 1, { totals: true });
  assert.deepEqual([b.sheets[0].tables![0].at.r2, v(b, 0, "A5"), f(b, 0, "B5"), v(b, 0, "B5"), v(b, 0, "A6")], [4, "Total", "SUBTOTAL(109,Table1[Hours])", 12, "below"]);
  b = ops.setFilterRule(b, 0, 0, { only: ["Wiring", "Meter"] }, 1);
  assert.deepEqual([[...filterHidden(b.sheets[0])], v(b, 0, "B5")], [[2], 6], "Panel is hidden, and the total leaves it out");
  b = ops.setInput(b, 0, 4, 1, "=SUBTOTAL(101,Table1[Hours])");
  assert.equal(b.sheets[0].tables![0].cols[1].fn, "average", "the column says what its total does");
  const x = (await files(b))("xl/tables/table1.xml")!;
  assert.match(x, /ref="A1:B5" totalsRowCount="1"><autoFilter ref="A1:B4"><filterColumn colId="0"><filters><filter val="Wiring"\/><filter val="Meter"\/><\/filters><\/filterColumn><\/autoFilter>.*name="Job" totalsRowLabel="Total"\/><tableColumn id="2" name="Hours" totalsRowFunction="average"\/>/);
  // a total row asked for where the row under the table isn't empty: a row is put in for it
  let c = makeTable(recalc(fromRows(newBook(), 0, [["A"], [1], ["note"]])), 0, { r1: 0, c1: 0, r2: 1, c2: 0 }, true);
  c = setTable(c, 0, 1, { totals: true });
  assert.deepEqual([f(c, 0, "A3"), v(c, 0, "A3"), v(c, 0, "A4")], ["SUBTOTAL(109,Table1[A])", 1, "note"], "a one-column table: its total, and the note moved down");
  b = setTable(b, 0, 1, { totals: false, header: false });
  assert.deepEqual([b.sheets[0].tables![0].at, v(b, 0, "A1"), v(b, 0, "A5")], [{ r1: 1, c1: 0, r2: 3, c2: 1 }, undefined, undefined], "the header and total rows emptied");
  b = setTable(b, 0, 1, { header: true });
  assert.deepEqual([b.sheets[0].tables![0].at, v(b, 0, "A1")], [{ r1: 0, c1: 0, r2: 3, c2: 1 }, "Job"]);
});

test("on the grid a table is drawn in its style, banded by the rows that show (as Excel bands a filtered table)", async () => {
  let b = await tables();
  const look = (bk: Book, a: string) => { const p = parseA1(a)!; return tableLook(bk, bk.sheets[0])!(p.r, p.c); };
  assert.deepEqual([look(b, "A1")?.fill, look(b, "A1")?.b, look(b, "B2")?.fill, look(b, "B3")?.fill, look(b, "A6")?.bt], ["#156082", 1, "#C1E5F5", undefined, { s: "double", c: "#156082" }], "Medium 2 in the file's theme: header, bands, the total row's double line");
  b = ops.setFilterRule(b, 0, 0, { only: ["Bolts", "Washers", "Screws"] }, 1); // Nuts (row 3) hidden
  assert.deepEqual([look(b, "B2")?.fill, look(b, "B4")?.fill, look(b, "B5")?.fill], ["#C1E5F5", undefined, "#C1E5F5"]);
});

test("inside a table the formula bar shows [@Qty], as Excel does; the file keeps the long form", async () => {
  const b = await tables(), sh = b.sheets[0];
  assert.equal(ops.inputText(b, getCell(sh, 1, 4), { sh, r: 1, c: 4 }), "=[@Qty]*[@[Unit '[kg']]]");
  assert.equal(ops.inputText(b, getCell(sh, 1, 4)), "=Parts[[#This Row],[Qty]]*Parts[[#This Row],[Unit '[kg']]]");
  assert.equal(friendly(sh, 1, 6, "Parts[[#This Row],[Qty]]"), "Parts[[#This Row],[Qty]]", "outside the table it says which table");
  const again = ops.setInput(b, 0, 2, 4, "=[@Qty]*[@[Unit '[kg']]]");
  assert.equal(getCell(again.sheets[0], 2, 4)?.f, "Parts[[#This Row],[Qty]]*Parts[[#This Row],[Unit '[kg']]]");
});

test("sorting a table moves its rows of data, not its header or total row", () => {
  let b = makeTable(recalc(fromRows(newBook(), 0, [["Job", "Hours"], ["b", 2], ["a", 9], ["c", 1]])), 0, { r1: 0, c1: 0, r2: 3, c2: 1 }, true);
  b = setTable(b, 0, 1, { totals: true });
  b = sortTable(b, 0, 1, 1, true);
  assert.deepEqual([1, 2, 3, 4, 5].map((r) => v(b, 0, `A${r}`)), ["Job", "a", "b", "c", "Total"]);
});

test("Convert to Range keeps the look as cell formats and names the cells instead of the table", async () => {
  let b = await tables();
  b = convertToRange(b, 1, 2);
  assert.deepEqual([b.sheets[1].tables, f(b, 1, "F2")], [undefined, "SUMPRODUCT(Crew!$C$3:$C$5,Crew!$D$3:$D$5)"]);
  const head = b.styles.list[at(b, 1, "B2")!.s!], ana = b.styles.list[at(b, 1, "B3")!.s!];
  assert.deepEqual([head.fill, head.b, head.color, ana.b], ["#156082", 1, "#FFFFFF", 1], "Light 9: a filled header, a bold first column (the file's own theme)");
  b = convertToRange(b, 0, 1);
  assert.deepEqual([f(b, 0, "G1"), f(b, 0, "E2"), f(b, 0, "G2"), f(b, 0, "G3")], ["SUM(Sales!$B$2:$B$5)", "Sales!$B2*Sales!$C2", "Sales!$B$6", "COUNTA(Sales!$A$1:$E$6)"], "what Excel's own Convert to Range wrote");
  const x = await files(b);
  assert.equal(x("xl/tables/table1.xml"), undefined, "the table parts go");
  assert.doesNotMatch(x("xl/worksheets/sheet1.xml")!, /tableParts/);
  assert.doesNotMatch(x("[Content_Types].xml")!, /tables\/table/);
});

test("deleting a sheet takes its tables with it; formulas that named them show #REF!", async () => {
  let b = await tables();
  b = ops.deleteSheet(b, 0);
  assert.deepEqual([f(b, 0, "F3"), v(b, 0, "F3"), f(b, 0, "F2")], ["#REF!", "#REF!", "SUMPRODUCT(Crew[Hours],Crew[Rate])"]);
  const x = await files(b);
  assert.deepEqual([x("xl/tables/table1.xml"), !!x("xl/tables/table2.xml")], [undefined, true]);
});
