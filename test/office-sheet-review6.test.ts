// The sixth Codex review of Spreadsheets: each finding as a test that failed before its fix, and each class's own
// (A: older arrays are whole everywhere; B: every formula-bearing field through rename, cuts and delete; C: recalc to a
// fixed point; D: huge ranges keep their true size, and the oracle's cases for them; E: anchors keep their physical
// place, checked against Excel's own file with rows and columns of uneven sizes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { a1, fromRows, getCell, newBook, parseA1, type Book, type Rect } from "../src/office/sheet/model.ts";
import { evaluate, recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { setLink } from "../src/office/sheet/links.ts";
import { setTable } from "../src/office/sheet/table-ops.ts";
import { boxOf, type Anchor } from "../src/office/sheet/drawing.ts";
import { colAxis, rowAxis } from "../src/office/sheet/layout.ts";

const FIX = new URL("./fixtures/office/sheet/", import.meta.url);
const fixture = (n: string) => new Uint8Array(readFileSync(new URL(n, FIX)));
const at = (b: Book, a: string, si = 0) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const reread = async (b: Book) => (await readXlsx(await writeXlsx(b))).book;
const rect = (s: string): Rect => { const [x, y = x] = s.split(":"), p = parseA1(x)!, q = parseA1(y)!; return { r1: p.r, c1: p.c, r2: q.r, c2: q.c }; };
const typed = (b: Book, si: number, cells: Record<string, string>) => ops.setInputs(b, si, Object.entries(cells).map(([k, text]) => { const p = parseA1(k)!; return { r: p.r, c: p.c, text }; }));
const X14 = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main", XM = "http://schemas.microsoft.com/office/excel/2006/main";

/** D1:E1 = {=TRANSPOSE(A1:A2)} (an older array formula over two cells), G1 = 99. */
async function withArray(): Promise<Book> {
  const z = unzipSync(await writeXlsx(recalc(fromRows(newBook(["S"]), 0, [[10, null, null, null, null, null, 99], [20]]))));
  z["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet1.xml"]).replace(/(<c r="G1")/, '<c r="D1"><f t="array" ref="D1:E1">TRANSPOSE(A1:A2)</f><v>10</v></c><c r="E1"><v>20</v></c>$1'));
  const b = (await readXlsx(zipSync(z))).book;
  assert.equal(at(b, "D1")?.a, "D1:E1");
  return b;
}

test("1 (A). an older array formula is whole: a cut, paste, typing, fill, clear, merge or rows through part of it are refused", async () => {
  const b = await withArray();
  const cutG1toE1 = () => ops.paste(b, 0, 0, 4, ops.copy(b, 0, rect("G1"), true));
  assert.throws(cutG1toE1, /You can't change part of an array/);
  assert.equal(at(b, "G1")?.v, 99, "the cut cell is still there");
  assert.throws(() => ops.paste(b, 0, 0, 4, ops.copy(b, 0, rect("G1"))), /part of an array/, "a copy onto part of it");
  assert.throws(() => typed(b, 0, { E1: "5" }), /part of an array/, "typing into one of its cells");
  assert.throws(() => ops.fill(b, 0, rect("C1"), rect("C1:D1")), /part of an array/, "a fill over part of it");
  assert.throws(() => ops.clear(b, 0, [rect("E1")], "values"), /part of an array/, "clearing part of it");
  assert.doesNotThrow(() => ops.clear(b, 0, [rect("E1")], "format"), "its formats may change");
  assert.throws(() => ops.merge(b, 0, rect("E1:F1")), /part of an array/, "a merge over part of it");
  assert.throws(() => ops.shiftCells(b, 0, "col", 4, 1), /part of an array/, "a column put in through it");
  assert.throws(() => ops.shiftCells(b, 0, "col", 3, -1), /part of an array/, "one of its columns deleted");
  // the whole of it is fine: cleared, overwritten, its columns deleted
  assert.equal(at(ops.clear(b, 0, [rect("D1:E1")], "values"), "D1")?.f, undefined);
  assert.equal(at(ops.paste(b, 0, 0, 3, ops.copy(b, 0, rect("A1:B1"))), "D1")?.v, 10);
  assert.doesNotThrow(() => ops.shiftCells(b, 0, "col", 3, -2));
  // a cut that takes the array along may land on where it was
  const moved = ops.paste(b, 0, 0, 4, ops.copy(b, 0, rect("D1:E1"), true));
  assert.equal(at(moved, "E1")?.a, "E1:F1");
});

test("2. a cut to a sheet added after the file was opened is replayed on what's kept as the file wrote it (sparklines)", async () => {
  let b = (await readXlsx(fixture("excel-sparklines.xlsx"))).book;
  b = ops.addSheet(b, "MovedData");
  b = ops.paste(b, 1, 13, 0, ops.copy(b, 0, rect("A14:G14"), true));
  const back = await reread(b), spark = back.sheets[0].spark!.flatMap((g) => g.items).find((x) => x.r === 13 && x.c === 8)!;
  assert.equal(spark.f, "MovedData!A14:G14");
});

test("3. a sparkline group's date axis follows a renamed sheet and a cut to another sheet", async () => {
  const z = unzipSync(fixture("excel-sparklines.xlsx"));
  z["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet1.xml"]).replace(/<x14:sparklineGroup /g, '<x14:sparklineGroup dateAxis="1" ').replace(/<x14:sparklines>/g, "<xm:f>Data!$A$1:$G$1</xm:f><x14:sparklines>"));
  let b = (await readXlsx(zipSync(z))).book;
  b = ops.renameSheet(b, 0, "Renamed");
  b = ops.addSheet(b, "Other");
  b = ops.paste(b, 1, 1, 1, ops.copy(b, 0, rect("I14"), true)); // the sparkline itself to Other!B2
  const back = await reread(b), g = back.sheets[1].spark![0];
  assert.equal(g.date, "Renamed!$A$1:$G$1");
  for (const kept of back.sheets[0].spark!) assert.equal(kept.date, "Renamed!$A$1:$G$1");
  const xml = strFromU8(unzipSync(await writeXlsx(b))["xl/worksheets/sheet2.xml"]);
  assert.doesNotMatch(xml, /Data!/);
});

test("4 (E). absolute and oneCell anchors keep their place and size on rows and columns of uneven sizes, as Excel does", async () => {
  // the finding: row 1 at 60 px, the rest 21⅓; a row put in above an absolute anchor leaves it where it was
  const OPS: Record<string, ["row" | "col", number, number]> = { rowsAbove: ["row", 0, 2], rowsInside: ["row", 4, 1], rowsDelInside: ["row", 3, -1], rowsDelAbove: ["row", 0, -2], colsInside: ["col", 2, 1], colsDelInside: ["col", 2, -1], colsAbove: ["col", 0, 1] };
  let b = (await readXlsx(fixture("anchors-uneven-in.xlsx"))).book;
  const was = b.sheets[0], wasBox = boxOf(was.drawing!.items[2].anchor, colAxis(was, 16384), rowAxis(was, 1048576));
  b.sheets.forEach((sh, si) => { const [axis, i, n] = OPS[sh.name]; b = ops.shiftCells(b, si, axis, i, n); });
  const now = b.sheets[0], nowBox = boxOf(now.drawing!.items[2].anchor, colAxis(now, 16384), rowAxis(now, 1048576));
  assert.ok(Math.abs(nowBox.y - wasBox.y) < 0.01 && Math.abs(nowBox.h - wasBox.h) < 0.01, `the absolute shape stayed put (${JSON.stringify(wasBox)} → ${JSON.stringify(nowBox)})`);
  const ours = await reread(b), excel = (await readXlsx(fixture("excel-anchors-uneven.xlsx"))).book;
  const place = (a: Anchor) => ({ ...a, editAs: a.editAs === "twoCell" ? undefined : a.editAs });
  for (const sh of excel.sheets) {
    const mine = ours.sheets.find((s) => s.name === sh.name)!;
    assert.deepEqual([...mine.rowH], [...sh.rowH], `${sh.name}: row heights`);
    assert.deepEqual([...mine.colW], [...sh.colW], `${sh.name}: column widths`);
    sh.drawing!.items.forEach((it, i) => {
      const a = place(mine.drawing!.items[i].anchor), e = place(it.anchor);
      // rows are exact; a column's width in pixels is the font's, an estimate here (within 2 px of Excel's)
      if (sh.name.startsWith("rows")) assert.deepEqual(a, e, `${sh.name}, shape ${i + 1}`);
      else for (const k of ["from", "to"] as const) if (a[k] && e[k]) { assert.equal(a[k]!.r, e[k]!.r); assert.equal(a[k]!.dy, e[k]!.dy); assert.ok(Math.abs((a[k]!.c * 1e6 + a[k]!.dx) - (e[k]!.c * 1e6 + e[k]!.dx)) <= 20000 || a[k]!.c === e[k]!.c, `${sh.name}, shape ${i + 1}, ${k}: ${JSON.stringify(a[k])} / Excel ${JSON.stringify(e[k])}`); }
    });
  }
  // rows put in take the height of the row above them, columns the width of the one to their left (Excel's own file)
  let c = (await readXlsx(fixture("anchors-insert-in.xlsx"))).book;
  c = ops.shiftCells(c, 0, "row", 3, 1); c = ops.shiftCells(c, 1, "col", 6, 1); c = ops.shiftCells(c, 2, "row", 5, 2);
  const cx = await reread(c), ex = (await readXlsx(fixture("excel-anchors-insert.xlsx"))).book;
  ex.sheets.forEach((sh, i) => { assert.deepEqual([...cx.sheets[i].rowH], [...sh.rowH], `${sh.name}: heights`); assert.deepEqual([...cx.sheets[i].colW], [...sh.colW], `${sh.name}: widths`); });
});

test("5 (C). a chain of 60 arrays, each reading the next one's spill, is worked out to the end in one change", () => {
  let b = recalc(newBook(["S"]));
  b = ops.setInputs(b, 0, [...Array.from({ length: 59 }, (_, j) => ({ r: 0, c: j, text: `=${a1(1, j + 1)}*{1;1}+1` })), { r: 0, c: 59, text: "=5*{1;1}" }]);
  assert.equal(at(b, "A1")?.v, 5 + 59);
  b = ops.setInputs(b, 0, [{ r: 0, c: 59, text: "=7*{1;1}" }]);
  assert.deepEqual([at(b, "A1")?.v, at(b, "A2")?.v, at(b, "C1")?.v], [7 + 59, 7 + 59, 7 + 57]);
});

test("6 (D). a huge range keeps its true size: TAKE, DROP, ROWS, COUNTBLANK over A1:A10001 and whole columns", () => {
  const b = recalc(fromRows(newBook(["S"]), 0, [[1], [2], [7]]));
  const ev = (f: string) => evaluate(b, 0, f, 20000, 5);
  assert.equal(ev("TAKE(A1:A10001,-1)"), 0);
  assert.equal(ev("ROWS(TAKE(A1:A10001,10001))"), 10001);
  assert.equal(ev("ROWS(DROP(A:A,1))"), 1048575);
  assert.equal(ev("COUNTBLANK(A1:A10001)"), 9998);
  assert.equal(ev("COUNTBLANK(A:A)"), 1048573);
  assert.equal(ev("ROWS(A1:A10001*1)"), 10001);
  assert.equal(ev("SUM(--(SEQUENCE(10001)>A1:A10001))"), 9998);
});

test("7 (B). renaming a table reaches a pivot table that reads it by name, a link to it and every formula", async () => {
  const z = unzipSync(fixture("excel-parts.xlsx"));
  z["xl/pivotCache/pivotCacheDefinition1.xml"] = strToU8(strFromU8(z["xl/pivotCache/pivotCacheDefinition1.xml"]).replace(/<worksheetSource [^>]*\/>/, '<worksheetSource name="Scores"/>'));
  let b = (await readXlsx(zipSync(z))).book;
  b = typed(b, 2, { E1: "=SUM(Scores[Score])" });
  b = setLink(b, 2, 1, 4, { loc: "Scores[Score]" }, "go");
  const t = b.sheets[2].tables![0];
  b = setTable(b, 2, t.id, { name: "Results" });
  const out = unzipSync(await writeXlsx(b));
  assert.match(strFromU8(out["xl/pivotCache/pivotCacheDefinition1.xml"]), /<worksheetSource name="Results"\/>/);
  const back = (await readXlsx(zipSync(out))).book;
  assert.equal(back.sheets[1].pivots![0].srcName, "Results");
  assert.equal(at(back, "E1", 2)?.f, "SUM(Results[Score])");
  assert.equal(back.sheets[2].links!.find((l) => l.loc)?.loc, "Results[Score]");
});

test("B. every formula-bearing field through a rename, a cut on the sheet, to another sheet, to a new one, and a delete", async () => {
  // excel-parts (charts, a pivot table, names with the print area and titles) with a newer rule and list validation,
  // sparklines with a date axis, formulas and a link on another sheet, all reading Data!A1:D9
  const z = unzipSync(fixture("excel-parts.xlsx"));
  z["xl/worksheets/sheet3.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet3.xml"]).replace("</worksheet>", `<extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:x14="${X14}"><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="${XM}"><x14:cfRule type="expression" priority="1" id="{11111111-2222-3333-4444-555555555555}"><xm:f>Data!$B$2&gt;5</xm:f><x14:dxf><font><b/></font></x14:dxf></x14:cfRule><xm:sqref>E1:E3</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="${X14}"><x14:dataValidations count="1" xmlns:xm="${XM}"><x14:dataValidation type="list" allowBlank="1"><x14:formula1><xm:f>Data!$A$2:$A$9</xm:f></x14:formula1><xm:sqref>F1:F3</xm:sqref></x14:dataValidation></x14:dataValidations></ext><ext uri="{05C60535-1F16-4fd2-B633-F4F36F0B64E0}" xmlns:x14="${X14}"><x14:sparklineGroups xmlns:xm="${XM}"><x14:sparklineGroup displayEmptyCellsAs="gap" dateAxis="1"><x14:colorSeries rgb="FF376092"/><x14:colorNegative rgb="FFD00000"/><x14:colorAxis rgb="FF000000"/><x14:colorMarkers rgb="FFD00000"/><x14:colorFirst rgb="FFD00000"/><x14:colorLast rgb="FFD00000"/><x14:colorHigh rgb="FFD00000"/><x14:colorLow rgb="FFD00000"/><xm:f>Data!$B$1:$D$1</xm:f><x14:sparklines><x14:sparkline><xm:f>Data!B2:D2</xm:f><xm:sqref>G1</xm:sqref></x14:sparkline></x14:sparklines></x14:sparklineGroup></x14:sparklineGroups></ext></extLst></worksheet>`));
  let base = (await readXlsx(zipSync(z))).book;
  base = typed(base, 2, { H1: "=SUM(Data!B2:B9)", H2: "=Data!A2" });
  base = setLink(base, 2, 2, 7, { loc: "Data!B4" }, "go");
  const fields = (b: Book) => {
    const t = b.sheets.find((s) => s.name === "Table")!;
    return {
      cells: [getCell(t, 0, 7)?.f, getCell(t, 1, 7)?.f],
      names: (b.names ?? []).map((n) => `${n.name}=${n.ref}`),
      rule: (t.cf ?? []).flatMap((x) => x.rules.filter((r) => r.x14).map((r) => r.f?.[0])),
      validation: (t.dv ?? []).filter((d) => d.x14).map((d) => d.f1),
      charts: b.sheets.flatMap((s) => (s.drawing?.items ?? []).flatMap((i) => (i.k === "chart" ? i.chart.series.map((x) => `${x.val?.f}|${x.cat?.f}`) : []))),
      sparklines: (t.spark ?? []).flatMap((g) => g.items.map((x) => `${x.f} dates ${g.date}`)),
      pivot: b.sheets.flatMap((s) => (s.pivots ?? []).map((p) => `${p.src?.sheet}!${p.src?.ref}`)),
      link: (t.links ?? []).flatMap((l) => (l.loc ? [l.loc] : [])),
    };
  };
  const cut = (b: Book, si: number, r: number, c: number) => ops.paste(b, si, r, c, ops.copy(b, 0, rect("A1:D9"), true));
  const expect = (S: string, a: string, b2: string, b9: string, d2: string, b1: string, d1: string, b4: string, b5: string, a1d9: string, title = "Data") => ({
    cells: [`SUM(${S}!${b2}:${b9})`, `${S}!${a}`], names: [`_xlnm.Print_Area=${S}!${a1d9.replace(/([A-Z]+)(\d+)/g, "$$$1$$$2")}`, `_xlnm.Print_Titles=${title}!$1:$1`, `Qtys=${S}!$${b2.replace(/(\d+)/, "$$$1")}:$${b9.replace(/(\d+)/, "$$$1")}`],
    rule: [`${S}!$${b2.replace(/(\d+)/, "$$$1")}>5`], validation: [`${S}!$${a.replace(/(\d+)/, "$$$1")}:$${a.replace(/\d+/, String(Number(/\d+/.exec(b9)![0])))}`.replace(/\$(\d)/, "$$$1")],
    charts: [], sparklines: [`${S}!${b2}:${d2} dates ${S}!$${b1.replace(/(\d+)/, "$$$1")}:$${d1.replace(/(\d+)/, "$$$1")}`], pivot: [`${S}!${a1d9}`], link: [`${S}!${b4}`], _b5: b5,
  });
  void expect;
  const cases: [string, (b: Book) => Book, (f: ReturnType<typeof fields>) => void][] = [
    ["rename", (b) => ops.renameSheet(b, 0, "Renamed"), (f) => { for (const v of Object.values(f).flat()) assert.doesNotMatch(String(v), /Data!/); assert.equal(f.pivot[0], "Renamed!A1:D9"); assert.equal(f.sparklines[0], "Renamed!B2:D2 dates Renamed!$B$1:$D$1"); }],
    ["cut on its sheet", (b) => cut(b, 0, 10, 5), (f) => {
      assert.deepEqual(f.cells, ["SUM(Data!G12:G19)", "Data!F12"]);
      assert.deepEqual(f.names, ["_xlnm.Print_Area=Data!$F$11:$I$19", "_xlnm.Print_Titles=Data!$1:$1", "Qtys=Data!$G$12:$G$19"]);
      assert.deepEqual([f.rule, f.validation, f.sparklines, f.pivot, f.link], [["Data!$G$12>5"], ["Data!$F$12:$F$19"], ["Data!G12:I12 dates Data!$G$11:$I$11"], ["Data!F11:I19"], ["Data!G14"]]);
      assert.deepEqual(f.charts, ["Data!$G$12:$G$19|Data!$F$12:$F$19", "Data!$G$12:$G$15|Data!$F$12:$F$15"]);
    }],
    ["cut to another sheet", (b) => cut(b, 2, 10, 10), (f) => {
      assert.deepEqual(f.cells, ["SUM(Table!L12:L19)", "Table!K12"]);
      assert.deepEqual([f.rule, f.validation, f.sparklines, f.pivot, f.link], [["Table!$L$12>5"], ["Table!$K$12:$K$19"], ["Table!L12:N12 dates Table!$L$11:$N$11"], ["Table!K11:N19"], ["Table!L14"]]);
      assert.deepEqual(f.charts, ["Table!$L$12:$L$19|Table!$K$12:$K$19", "Table!$L$12:$L$15|Table!$K$12:$K$15"]);
    }],
    ["cut to a new sheet", (b) => { const n = ops.addSheet(b, "Moved"); return cut(n, n.sheets.length - 1, 1, 1); }, (f) => {
      assert.deepEqual(f.cells, ["SUM(Moved!C3:C10)", "Moved!B3"]);
      assert.deepEqual([f.rule, f.validation, f.sparklines, f.pivot, f.link], [["Moved!$C$3>5"], ["Moved!$B$3:$B$10"], ["Moved!C3:E3 dates Moved!$C$2:$E$2"], ["Moved!B2:E10"], ["Moved!C5"]]);
      assert.deepEqual(f.names, ["_xlnm.Print_Area=Moved!$B$2:$E$10", "_xlnm.Print_Titles=Data!$1:$1", "Qtys=Moved!$C$3:$C$10"]);
    }],
    ["renamed, then cut to a new sheet", (b) => { let n = ops.renameSheet(b, 0, "Renamed"); n = ops.addSheet(n, "Moved"); return cut(n, n.sheets.length - 1, 1, 1); }, (f) => {
      assert.deepEqual([f.cells, f.sparklines, f.pivot], [["SUM(Moved!C3:C10)", "Moved!B3"], ["Moved!C3:E3 dates Moved!$C$2:$E$2"], ["Moved!B2:E10"]]);
      assert.equal(f.names[1], "_xlnm.Print_Titles=Renamed!$1:$1");
    }],
    ["delete", (b) => ops.deleteSheet(b, 0), (f) => {
      assert.deepEqual([f.cells, f.names, f.rule, f.validation, f.sparklines, f.link], [["SUM(#REF!)", "#REF!"], ["Qtys=#REF!"], ["#REF!>5"], ["#REF!"], ["#REF! dates #REF!"], ["#REF!"]]);
    }],
  ];
  for (const [name, op, check] of cases) {
    const held = op(base), back = await reread(held);
    assert.deepEqual(fields(back), fields(held), `${name}: what's saved is what the editor holds`);
    check(fields(back));
  }
});
