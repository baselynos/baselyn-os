// Charts in PowerPoint decks, edited (chart-edit.ts): their data (the grid's categories, series and values, in the chart
// part's caches and its embedded workbook, the references following), their kind, title, axis titles, legend and data
// labels, and a new chart put in as PowerPoint writes one; the save check's chart part (check.ts (f)); and what the
// slide draws from them (chart.ts). The decks: gen.pptx (pptxgenjs: four charts with their workbooks), rich.pptx (a
// chart with references and no workbook) and ppt-basic.pptx (PowerPoint's own, for new charts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { addRel, bytesOf, contentType, edit, names, openPkg, relsName, relsOf, setOverride, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel, type Shape } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import * as C from "../src/office/deck/pptx/chart-edit.ts";
import { legendBox, legendItems, pointColor, pointLabels, sectorPath, seriesColor, type Chart } from "../src/office/deck/pptx/chart.ts";
import { chartProblems, checkedSave, saveProblem, workbookFaults } from "../src/office/deck/pptx/check.ts";
import { readPackage } from "../src/office/sheet/xlsx-read.ts";
import { writePackage } from "../src/office/sheet/xlsx-write.ts";
import { editor, fromRows, getCell, withSheet, type Cell, type Name } from "../src/office/sheet/model.ts";
import type { Table } from "../src/office/sheet/table.ts";
import { deep, el, elsOf, every, first, isX, parse, put, textIn, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
import { AXES, SER_ORDER } from "../src/office/deck/pptx/chart-schema.ts";
import { cachesHold, typedAgainst } from "./office-deck-fuzz.ts";
import { controlChanges, controlsOf, gridChanged, gridData, gridOf, numIn, typeCat, typeCell, typeName } from "../src/office/deck/pptx/chart-grid.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const open = (f: string) => openPkg(readFileSync(new URL(f, FIX)));
const chartKeys = (p: Pkg, i: number) => slideModel(p, i, true).shapes.filter((s) => s.layer === 2 && s.kind === "frame" && s.what === "chart").map((s) => s.key);
/** gen.pptx's slide with the column and the line chart (or `i`), its part and its charts' keys. */
const gen = (i = 0) => { const p = open("gen.pptx"); return { p, part: deckInfo(p).slides[i].part, keys: chartKeys(p, i) }; };
const wbOf = (p: Pkg, chartPart: string) => { const id = first(xmlOf(p, chartPart)!, "c:externalData")?.attrs["r:id"]; return relsOf(p, chartPart).find((r) => r.id === id)!.part; };
/** A cell of the chart's workbook (Sheet1!B3 …), as a reader opens the workbook. */
const cell = (p: Pkg, chartPart: string, a1: string) => { const b = readPackage(bytesOf(p, wbOf(p, chartPart))!).book, q = C.parseRef(`Sheet1!${a1}`)!; return getCell(b.sheets[0], q.r1, q.c1)?.v ?? null; };
const refs = (p: Pkg, chartPart: string) => deep(xmlOf(p, chartPart)!, "c:f").map(textIn);
const sers = (p: Pkg, chartPart: string) => deep(first(xmlOf(p, chartPart)!, "c:chart"), "c:ser");
const fillOf = (ser: X) => first(first(first(ser, "c:spPr"), "a:solidFill"), "a:srgbClr")?.attrs.val;
const lineOf = (ser: X) => first(first(first(first(ser, "c:spPr"), "a:ln"), "a:solidFill"), "a:srgbClr")?.attrs.val;
const groupOf = (p: Pkg, chartPart: string) => elsOf(first(first(xmlOf(p, chartPart)!, "c:chart"), "c:plotArea")).find((k) => /Chart$/.test(k.tag))!;
const axesOf = (p: Pkg, chartPart: string) => elsOf(first(first(xmlOf(p, chartPart)!, "c:chart"), "c:plotArea")).filter((k) => /Ax$/.test(k.tag));
const ok = (p: Pkg, why: string) => assert.equal(saveProblem(p), null, `${why}: the save check lets it through`);
/** No problem the chart part didn't have before (gen's own oddities stay as the file had them). */
const noNew = (before: Pkg, p: Pkg, chartPart: string, why: string) => { const had = chartProblems(before, chartPart); assert.deepEqual(chartProblems(p, chartPart).filter((x) => !had.includes(x)), [], `${why}: no new chart problems`); };
const dataOf = (d: C.ChartData) => ({ cats: d.cats, series: d.series.map((s) => [s.name, s.values]) });
const sha = (b: Uint8Array | undefined) => (b ? createHash("sha1").update(b).digest("hex") : "-");
const entries = (b: Uint8Array) => Object.fromEntries(Object.entries(unzipSync(b)).map(([k, v]) => [k, sha(v)]));
/** An edit as a caller with a grid of its own makes it: what it typed is what differs from the grid it was shown (the
 *  chart as it reads before the edit), unless the data says itself. */
const setData = (p: Pkg, part: string, key: string, d: C.ChartData) => C.setChartData(p, part, key, d.typed ? d : typedAgainst(C.chartInfo(p, part, key).data, d));

test("reading: each chart's kind, data, title, legend, labels and workbook, as PowerPoint shows them", () => {
  const { p, part, keys } = gen();
  const col = C.chartInfo(p, part, keys[0]), line = C.chartInfo(p, part, keys[1]);
  assert.deepEqual([col.part, col.kind, col.stack, col.title, col.legend, col.labels, col.workbook], ["ppt/charts/chart1.xml", "col", "", "Sales", "b", false, "embedded"]);
  assert.deepEqual(dataOf(col.data), { cats: ["Q1", "Q2", "Q3", "Q4"], series: [["2025", [12, 18, 15, 22]], ["2026", [14, 21, 19, 27]]] });
  assert.deepEqual(col.can, { data: null, grow: null, cats: null, kind: null });
  // pptxgenjs wrote its workbooks' table with a range that isn't one (ref="A1:C5'"): the panel says so, plainly
  assert.equal(col.workbookNote, `This chart's workbook has a table (Table1) whose range "A1:C5'" isn't a range. It's kept as it came; Excel may repair it if the data is edited there.`);
  assert.deepEqual(col.axes, { cat: null, val: null });
  assert.deepEqual([line.kind, line.title, line.legend, dataOf(line.data).series], ["line", "Visits", null, [["Visits", [120, 150, 135, 190]]]]);
  const g2 = gen(1), pie = C.chartInfo(g2.p, g2.part, g2.keys[0]), ring = C.chartInfo(g2.p, g2.part, g2.keys[1]);
  // (the pie's series says show the percent, and each point's own label says show nothing: PowerPoint shows none)
  assert.deepEqual([pie.kind, pie.title, pie.legend, pie.labels, pie.axes], ["pie", null, "r", false, null]);
  assert.deepEqual(dataOf(pie.data), { cats: ["North", "South", "East", "West"], series: [["Share", [35, 25, 22, 18]]] });
  assert.deepEqual([ring.kind, ring.legend, dataOf(ring.data).series], ["doughnut", "b", [["Mix", [64, 36]]]]);
  // the automatic title: a chart of one series with no title of its own shows its series' name unless that's been
  // taken away (gen's pie says it has: c:autoTitleDeleted 1), as PowerPoint shows and re-saves it
  const auto = edit(g2.p, pie.part, (x) => { first(first(x, "c:chart"), "c:autoTitleDeleted")!.attrs.val = "0"; });
  assert.equal(C.chartInfo(auto, g2.part, g2.keys[0]).title, "Share");
  assert.equal((slideModel(auto, 1, true).shapes.find((s) => s.layer === 2 && s.key === g2.keys[0]) as Extract<Shape, { kind: "frame" }>).chart?.title, "Share");
  // a chart with references and no workbook: its own values, its table's shape all the same
  const r = open("rich.pptx"), ri = deckInfo(r).slides.findIndex((s) => chartKeys(r, deckInfo(r).slides.indexOf(s)).length), rk = chartKeys(r, ri)[0];
  const rc = C.chartInfo(r, deckInfo(r).slides[ri].part, rk);
  assert.deepEqual([rc.kind, rc.title, rc.workbook], ["col", "Hours a week", "none"]);
  assert.match(rc.can.grow ?? "", /no workbook of its own/, "its references go nowhere: its values change, rows and series don't come or go");
  assert.deepEqual(dataOf(rc.data), { cats: ["Email", "Invoices", "Calls"], series: [["Before", [12, 6, 4]], ["After", [3, 1, 2]]] });
});

test("data: a value changed goes in its cell and its cache, the references as they were, the rest of the workbook as it came", () => {
  const { p, part, keys } = gen(), info = C.chartInfo(p, part, keys[0]), wb = wbOf(p, info.part);
  const d = structuredClone(info.data);
  d.series[0].values[1] = 30.5;
  const q = setData(p, part, keys[0], d);
  assert.deepEqual(dataOf(C.chartInfo(q, part, keys[0]).data), dataOf(d));
  assert.equal(cell(q, info.part, "B3"), 30.5);
  assert.deepEqual(refs(q, info.part), refs(p, info.part), "the references are the ones it had");
  cachesHold(q, info.part, "a value changed");
  // patched, not rebuilt: its styles, strings, theme, table and properties of the application as they came
  const a = entries(bytesOf(p, wb)!), b = entries(bytesOf(q, wb)!);
  for (const n of ["xl/styles.xml", "xl/sharedStrings.xml", "xl/theme/theme1.xml", "xl/tables/table1.xml", "docProps/app.xml", "xl/worksheets/_rels/sheet1.xml.rels"]) assert.equal(b[n], a[n], `${n} is as it came`);
  assert.notEqual(b["xl/worksheets/sheet1.xml"], a["xl/worksheets/sheet1.xml"]);
  // the other chart and its workbook untouched
  const other = C.chartInfo(p, part, keys[1]).part;
  assert.equal(q.over[other], p.over[other]);
  assert.equal(q.over[wbOf(p, other)], p.over[wbOf(p, other)]);
  ok(q, "a value changed");
  // the same value again: nothing in the workbook changes (a cell whose value stays keeps what it is)
  const same = setData(q, part, keys[0], d);
  assert.equal(readPackage(bytesOf(same, wb)!).book.sheets[0].chunks.size, readPackage(bytesOf(q, wb)!).book.sheets[0].chunks.size);
  assert.equal(cell(same, info.part, "B3"), 30.5);
});

test("data: a row and a series added, then a row and a series taken away: each cell written where its own reference puts it, nothing else", () => {
  const { p, part, keys } = gen(), info = C.chartInfo(p, part, keys[0]), cp = info.part, wb = wbOf(p, cp);
  const look = sers(p, cp).map(fillOf);
  const d: C.ChartData = { cats: [...info.data.cats, "Q5"], series: [...info.data.series.map((s, i) => ({ ...s, values: [...s.values, 25 + i * 4] })), { name: "2027", values: [5, 6, 7, 8, 9] }] };
  const q = setData(p, part, keys[0], d);
  assert.deepEqual(dataOf(C.chartInfo(q, part, keys[0]).data), dataOf(d));
  assert.deepEqual(refs(q, cp), ["Sheet1!$B$1", "Sheet1!$A$2:$A$6", "Sheet1!$B$2:$B$6", "Sheet1!$C$1", "Sheet1!$A$2:$A$6", "Sheet1!$C$2:$C$6", "Sheet1!$D$1", "Sheet1!$A$2:$A$6", "Sheet1!$D$2:$D$6"]);
  assert.deepEqual(["A6", "B6", "D1", "D2", "D6"].map((a) => cell(q, cp, a)), ["Q5", 25, 2027, 5, 9], "a typed name that's a number is written as one, as Excel takes it");
  const s3 = sers(q, cp)[2];
  assert.deepEqual([first(s3, "c:idx")?.attrs.val, first(s3, "c:order")?.attrs.val], ["2", "2"], "the new series has an idx and an order of its own");
  assert.deepEqual(sers(q, cp).slice(0, 2).map(fillOf), look, "the series it had keep their colours");
  cachesHold(q, cp, "a row and a series added");
  ok(q, "a row and a series added");
  // the first row taken away moves each kept run's cells up and empties the one it leaves; the first series taken
  // away leaves its cells as they are (no series moves over to fill its place)
  const i2 = C.chartInfo(q, part, keys[0]);
  const d2: C.ChartData = { cats: i2.data.cats.slice(1), rows: [1, 2, 3, 4], series: i2.data.series.slice(1).map((s) => ({ ...s, values: s.values.slice(1) })) };
  const r = setData(q, part, keys[0], d2);
  assert.deepEqual(dataOf(C.chartInfo(r, part, keys[0]).data), { cats: ["Q2", "Q3", "Q4", "Q5"], series: [["2026", [21, 19, 27, 29]], ["2027", [6, 7, 8, 9]]] });
  assert.deepEqual(refs(r, cp), ["Sheet1!$C$1", "Sheet1!$A$2:$A$5", "Sheet1!$C$2:$C$5", "Sheet1!$D$1", "Sheet1!$A$2:$A$5", "Sheet1!$D$2:$D$5"]);
  assert.deepEqual(["A2", "A6", "C1", "C2", "C6", "D1", "D2", "D5", "D6"].map((a) => cell(r, cp, a)), ["Q2", null, "2026", 21, null, 2027, 6, 9, null]);
  assert.deepEqual(["B1", "B2", "B3", "B6"].map((a) => cell(r, cp, a)), ["2025", 12, 18, 25], "the series taken away left its cells");
  assert.equal(fillOf(sers(r, cp)[0]), look[1], "2026 keeps its own colour");
  cachesHold(r, cp, "a row and a series taken away");
  ok(r, "a row and a series taken away");
  // the workbook's other parts as they came, and every cell nobody changed (the series taken away's) the same
  const a0 = entries(bytesOf(p, wb)!), a1 = entries(bytesOf(r, wb)!);
  for (const n of ["xl/styles.xml", "xl/theme/theme1.xml", "xl/tables/table1.xml"]) assert.equal(a1[n], a0[n], `${n} as it came`);
});

test("data: a cell holding an error is never written unless a value is typed there; a row taken away moves it as it is", () => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part, wb = wbOf(p0, cp);
  // B3 an #N/A (Excel's gap), as a value
  const b0 = readPackage(bytesOf(p0, wb)!).book, ed0 = editor(b0.sheets[0]);
  ed0.set(2, 1, { v: "#N/A", e: 1 });
  const p = withParts(p0, { [wb]: writePackage(withSheet(b0, 0, ed0.done()), "test") });
  const info = C.chartInfo(p, part, keys[0]);
  assert.deepEqual(info.data.series.map((s) => s.values), [[12, null, 15, 22], [14, 21, 19, 27]], "the error reads as a gap");
  const d = structuredClone(info.data);
  d.series[1].values[0] = 40;
  const q = setData(p, part, keys[0], d);
  const raw = (pk: Pkg, r: number, c: number) => getCell(readPackage(bytesOf(pk, wb)!).book.sheets[0], r, c);
  assert.deepEqual([raw(q, 2, 1)?.v, raw(q, 2, 1)?.e, cell(q, cp, "C2")], ["#N/A", 1, 40], "the error kept, the typed value written");
  const gap = deep(first(sers(q, cp)[0], "c:val"), "c:pt").find((pt) => pt.attrs.idx === "1");
  assert.equal(gap && textIn(first(gap, "c:v")), "#N/A", "the cache says #N/A there, as PowerPoint writes a gap");
  cachesHold(q, cp, "an error kept");
  ok(q, "an error kept");
  // the first row taken away: the error moves up with its row, still an error
  const r = setData(q, part, keys[0], { cats: info.data.cats.slice(1), rows: [1, 2, 3], series: C.chartInfo(q, part, keys[0]).data.series.map((s) => ({ ...s, values: s.values.slice(1) })) });
  assert.deepEqual([raw(r, 1, 1)?.v, raw(r, 1, 1)?.e], ["#N/A", 1]);
  cachesHold(r, cp, "an error moved up");
  // a value typed into the error's cell replaces it
  const d3 = structuredClone(C.chartInfo(q, part, keys[0]).data);
  d3.series[0].values[1] = 17;
  assert.equal(cell(setData(q, part, keys[0], d3), cp, "B3"), 17);
});
test("data: an Excel table that was exactly the chart's data grows with it; a row taken away shrinks it", () => {
  const base = open("ppt-basic.pptx"), part = deckInfo(base).slides[0].part;
  let [p, key] = C.insertChart(base, part, "col", { x: 40, y: 40, w: 400, h: 300 });
  const cp = C.chartInfo(p, part, key).part, wb = wbOf(p, cp);
  // the workbook as PowerPoint's has it: a table over the data (a word over the categories)
  const b0 = readPackage(bytesOf(p, wb)!).book, ed = editor(b0.sheets[0]);
  ed.set(0, 0, { v: "Item" });
  const t: Table = { id: 1, name: "Table1", at: { r1: 0, c1: 0, r2: 4, c2: 3 }, header: 1, totals: 0, cols: ["Item", "Series 1", "Series 2", "Series 3"].map((name, i) => ({ id: i + 1, name })), style: { name: "TableStyleMedium2", rows: 1, cols: 0, first: 0, last: 0 }, filter: null };
  p = withParts(p, { [wb]: writePackage(withSheet(b0, 0, { ...ed.done(), tables: [t] }), "test") });
  const tableOf = (q: Pkg) => { const x = readPackage(bytesOf(q, wb)!).book.sheets[0].tables![0]; return [x.at, x.cols.map((c) => c.name)]; };
  const info = C.chartInfo(p, part, key);
  const grown = setData(p, part, key, { cats: [...info.data.cats, "Category 5"], series: [...info.data.series.map((s) => ({ ...s, values: [...s.values, 1] })), { name: "Series 4", values: [1, 2, 3, 4, 5] }] });
  assert.deepEqual(tableOf(grown), [{ r1: 0, c1: 0, r2: 5, c2: 4 }, ["Item", "Series 1", "Series 2", "Series 3", "Series 4"]]);
  const g = C.chartInfo(grown, part, key);
  const shrunk = setData(grown, part, key, { cats: g.data.cats.slice(0, 4), rows: [0, 1, 2, 3], series: g.data.series.map((s) => ({ ...s, values: s.values.slice(0, 4) })) });
  assert.deepEqual(tableOf(shrunk), [{ r1: 0, c1: 0, r2: 4, c2: 4 }, ["Item", "Series 1", "Series 2", "Series 3", "Series 4"]]);
  cachesHold(shrunk, cp, "the table shrunk");
  ok(shrunk, "the table shrunk");
});

test("data: each run of cells is followed on its own: a series elsewhere on the sheet, or on another sheet, is written there; a padded cell grows its run into an empty cell only", () => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part, wb = wbOf(p0, cp);
  // the first series' values lower down (B7:B10), the second's on a sheet of their own (Data!C2:C4, one short), and
  // something of the owner's in Data!C6
  const b0 = readPackage(bytesOf(p0, wb)!).book;
  let b1 = { ...b0, sheets: [...b0.sheets, { ...b0.sheets[0], id: 99, name: "Data", chunks: new Map(), tables: undefined }] } as typeof b0;
  b1 = fromRows(b1, 1, [[undefined, undefined, 14], [undefined, undefined, 21], [undefined, undefined, 19], [undefined, undefined, undefined], [undefined, undefined, "keep me"]], { r: 1, c: 0 });
  const p = edit(withParts(p0, { [wb]: writePackage(b1, "test") }), cp, (x) => {
    const [s0, s1] = deep(x, "c:ser");
    deep(first(s0, "c:val"), "c:f")[0].kids = ["Sheet1!$B$7:$B$10"];
    deep(first(s1, "c:val"), "c:f")[0].kids = ["Data!$C$2:$C$4"];
  });
  const info = C.chartInfo(p, part, keys[0]);
  assert.deepEqual([info.can.grow, info.data.series.map((s) => s.values)], [null, [[null, null, null, null], [14, 21, 19, null]]], "read from their own cells");
  const d = structuredClone(info.data);
  d.series[0].values = [1, 2, 3, 4];
  d.series[1].values[1] = 22;
  const q = setData(p, part, keys[0], d);
  const at = (pk: Pkg, sheet: number, r: number, c: number) => getCell(readPackage(bytesOf(pk, wb)!).book.sheets[sheet], r, c)?.v ?? null;
  assert.deepEqual([at(q, 0, 6, 1), at(q, 0, 9, 1), at(q, 0, 2, 1), at(q, 1, 2, 2), at(q, 0, 2, 2)], [1, 4, 18, 22, 21], "each value on its own sheet, the cells it doesn't name as they were");
  cachesHold(q, cp, "two sheets");
  // a value typed in the short series' padded row grows it by one (Data!C5 is empty)
  const d2 = structuredClone(C.chartInfo(q, part, keys[0]).data);
  d2.series[1].values[3] = 30;
  const r = setData(q, part, keys[0], d2);
  assert.deepEqual([refs(r, cp).filter((f) => f.startsWith("Data")), at(r, 1, 4, 2)], [["Data!$C$2:$C$5"], 30]);
  // a row added would grow it into Data!C6, which isn't empty: refused, nothing changed
  const i3 = C.chartInfo(r, part, keys[0]);
  assert.throws(() => setData(r, part, keys[0], { cats: [...i3.data.cats, "Q5"], series: i3.data.series.map((s) => ({ ...s, values: [...s.values, 1] })) }), /where series "2026" would go \(Data!C6\)/);
  ok(r, "two sheets");
});

test("data: each point's own look and label, and each legend entry, follow their row or series by idx; a title linked to a cell is read again", () => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part;
  // the 2026 series: Q3's bar its own colour, Q4's label its own; the legend's entry for 2026 taken away; the title
  // the 2025 series' name cell
  const p = edit(p0, cp, (x) => {
    const s1 = deep(x, "c:ser")[1], order = ["c:idx", "c:order", "c:tx", "c:spPr", "c:invertIfNegative", "c:pictureOptions", "c:dPt", "c:dLbls", "c:trendline", "c:errBars", "c:cat", "c:val", "c:shape", "c:extLst"];
    put(s1, parse(`<c:dPt xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:idx val="2"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/><c:spPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></c:spPr></c:dPt>`), order);
    const dl = first(s1, "c:dLbls")!;
    dl.kids.unshift(parse(`<c:dLbl xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:idx val="3"/><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbl>`));
    const lg = first(first(x, "c:chart"), "c:legend")!;
    lg.kids.splice(1, 0, parse(`<c:legendEntry xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:idx val="1"/><c:delete val="1"/></c:legendEntry>`));
    const t = first(first(x, "c:chart"), "c:title")!;
    t.kids = [parse(`<c:tx xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>2025</c:v></c:pt></c:strCache></c:strRef></c:tx>`), ...t.kids.filter((k) => !isX(k) || k.tag !== "c:tx")];
  });
  ok(p, "the chart as set up");
  const idxs = (q: Pkg, tag: string) => deep(sers(q, cp).at(-1), tag).map((e) => first(e, "c:idx")?.attrs.val); // (2026's: the last series)
  const legend = (q: Pkg) => deep(first(first(xmlOf(q, cp)!, "c:chart"), "c:legend"), "c:legendEntry").map((e) => first(e, "c:idx")?.attrs.val);
  const info = C.chartInfo(p, part, keys[0]);
  // Q1 taken away: Q3's look is now point 1's, Q4's label point 2's; the legend entry is still 2026's (the second)
  const a = setData(p, part, keys[0], { cats: info.data.cats.slice(1), rows: [1, 2, 3], series: info.data.series.map((s) => ({ ...s, name: s.from === 0 ? "Sales 2025" : s.name, values: s.values.slice(1) })) });
  assert.deepEqual([idxs(a, "c:dPt"), idxs(a, "c:dLbl"), legend(a)], [["1"], ["2"], ["1"]]);
  assert.equal(C.chartInfo(a, part, keys[0]).title, "Sales 2025", "the title linked to the name cell reads its new words");
  cachesHold(a, cp, "a title linked to a cell");
  ok(a, "a row taken away");
  // 2025 taken away and the row Q3's look was on: that look goes, the label stays its point's, and the legend entry
  // stays 2026's, now the first (legendEntry, §21.2.2.94: its idx is its place among the entries)
  const i2 = C.chartInfo(a, part, keys[0]);
  const b = setData(a, part, keys[0], { cats: [i2.data.cats[0], i2.data.cats[2]], rows: [0, 2], series: [{ ...i2.data.series[1], values: [i2.data.series[1].values[0], i2.data.series[1].values[2]] }] });
  assert.deepEqual([idxs(b, "c:dPt"), idxs(b, "c:dLbl"), legend(b)], [[], ["1"], ["0"]]);
  ok(b, "a series and a row taken away");
  // a pie's legend lists its points: an entry follows its point's row
  const g2 = gen(1), pp = C.chartInfo(g2.p, g2.part, g2.keys[0]).part;
  const pie = edit(g2.p, pp, (x) => { const lg = first(first(x, "c:chart"), "c:legend")!; lg.kids.splice(1, 0, parse(`<c:legendEntry xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:idx val="3"/><c:delete val="1"/></c:legendEntry>`)); });
  const pi = C.chartInfo(pie, g2.part, g2.keys[0]);
  const pc = setData(pie, g2.part, g2.keys[0], { cats: pi.data.cats.slice(1), rows: [1, 2, 3], series: pi.data.series.map((s) => ({ ...s, values: s.values.slice(1) })) });
  assert.deepEqual(deep(first(first(xmlOf(pc, pp)!, "c:chart"), "c:legend"), "c:legendEntry").map((e) => first(e, "c:idx")?.attrs.val), ["2"], "West's entry follows West");
});

test("legend entries are kept by their place among the legend's entries: hidden and formatted ones stay on their series through series taken away, added and a type change", () => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part;
  const C_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart", A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
  // three series (2025, 2026, a third), a trendline on 2026; the legend: 2026 hidden, the third in red, the trendline's hidden
  const info0 = C.chartInfo(p0, part, keys[0]);
  let p = setData(p0, part, keys[0], { ...info0.data, series: [...info0.data.series, { name: "2027", values: [1, 2, 3, 4] }] });
  p = edit(p, cp, (x) => {
    const s1 = deep(x, "c:ser")[1];
    put(s1, parse(`<c:trendline xmlns:c="${C_NS}"><c:trendlineType val="linear"/><c:dispRSqr val="0"/><c:dispEq val="0"/></c:trendline>`), ["c:idx", "c:order", "c:tx", "c:spPr", "c:invertIfNegative", "c:pictureOptions", "c:dPt", "c:dLbls", "c:trendline", "c:errBars", "c:cat", "c:val", "c:shape", "c:extLst"]);
    const lg = first(first(x, "c:chart"), "c:legend")!;
    lg.kids.splice(1, 0, parse(`<c:legendEntry xmlns:c="${C_NS}"><c:idx val="1"/><c:delete val="1"/></c:legendEntry>`), parse(`<c:legendEntry xmlns:c="${C_NS}" xmlns:a="${A_NS}"><c:idx val="2"/><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr></c:legendEntry>`), parse(`<c:legendEntry xmlns:c="${C_NS}"><c:idx val="3"/><c:delete val="1"/></c:legendEntry>`));
  });
  ok(p, "three series, a trendline, three legend entries");
  // each entry by what it's the entry of: the series' name (the trendline's as "trend of <name>")
  const owners = (q: Pkg) => {
    const x = xmlOf(q, cp)!, ss = deep(x, "c:ser"); // (in the file's order: Office's)
    const nm = (s: X) => textIn(deep(first(s, "c:tx"), "c:v")[0]), list = [...ss.map(nm), ...ss.flatMap((s) => every(s, "c:trendline").map(() => `trend of ${nm(s)}`))];
    return deep(first(first(x, "c:chart"), "c:legend"), "c:legendEntry").map((e) => `${list[Number(first(e, "c:idx")?.attrs.val)]}: ${first(e, "c:delete") ? "hidden" : "red"}`).sort();
  };
  assert.deepEqual(owners(p), ["2026: hidden", "2027: red", "trend of 2026: hidden"]);
  const i1 = C.chartInfo(p, part, keys[0]);
  const gone = setData(p, part, keys[0], { ...i1.data, series: i1.data.series.slice(1) });
  assert.deepEqual(owners(gone), ["2026: hidden", "2027: red", "trend of 2026: hidden"], "2025 taken away: each entry still its own");
  const i2 = C.chartInfo(gone, part, keys[0]);
  const more = setData(gone, part, keys[0], { ...i2.data, series: [...i2.data.series, { name: "2028", values: [4, 3, 2, 1] }] });
  assert.deepEqual(owners(more), ["2026: hidden", "2027: red", "trend of 2026: hidden"], "a series added: each entry still its own");
  const less = setData(more, part, keys[0], { ...C.chartInfo(more, part, keys[0]).data, series: C.chartInfo(more, part, keys[0]).data.series.filter((s) => s.name !== "2026") });
  assert.deepEqual(owners(less), ["2027: red"], "2026 taken away: its entry and its trendline's go");
  assert.deepEqual(owners(C.setChartKind(more, part, keys[0], "line")), ["2026: hidden", "2027: red", "trend of 2026: hidden"], "a type change: each entry still its own");
  for (const q of [gone, more, less]) ok(q, "legend entries moved");
});

test("data: a series with categories of its own (a second axis') keeps them; categories of two levels are read again from their cells", () => {
  // gen's column chart, its 2026 series on categories of its own in E2:E5
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part, wb = wbOf(p0, cp);
  const b0 = readPackage(bytesOf(p0, wb)!).book, ed0 = editor(b0.sheets[0]);
  ["W1", "W2", "W3", "W4"].forEach((t, i) => ed0.set(1 + i, 4, { v: t }));
  let p = withParts(p0, { [wb]: writePackage(withSheet(b0, 0, ed0.done()), "test") });
  p = edit(p, cp, (x) => { const c = deep(first(deep(x, "c:ser")[1], "c:cat"), "c:f")[0]; c.kids = ["Sheet1!$E$2:$E$5"]; });
  const info = C.chartInfo(p, part, keys[0]);
  assert.match(info.can.cats ?? "", /categories of their own/);
  const d = structuredClone(info.data);
  d.series[0].values[0] = 99;
  const q = setData(p, part, keys[0], d);
  assert.deepEqual(sers(q, cp).map((s) => textIn(deep(first(s, "c:cat"), "c:f")[0])), ["Sheet1!$A$2:$A$5", "Sheet1!$E$2:$E$5"], "each series' categories its own");
  assert.deepEqual(deep(first(sers(q, cp)[1], "c:cat"), "c:v").map(textIn), ["W1", "W2", "W3", "W4"]);
  cachesHold(q, cp, "a second axis' categories");
  ok(q, "a second axis' categories");
  // two levels: a value typed, and both levels' caches read again from their cells
  const base = open("ppt-basic.pptx"), bp = deckInfo(base).slides[0].part, [pm0, mk] = C.insertChart(base, bp, "col", { x: 0, y: 0, w: 300, h: 200 });
  const mcp = C.chartInfo(pm0, bp, mk).part, mwb = wbOf(pm0, mcp);
  let mb = readPackage(bytesOf(pm0, mwb)!).book;
  const med = editor(mb.sheets[0]);
  for (let r = 0; r < 6; r++) for (let c = 0; c < 5; c++) med.set(r, c, undefined);
  med.set(0, 2, { v: "Units" }); med.set(1, 0, { v: "2025" }); med.set(3, 0, { v: "2026" });
  [3, 4, 5, 6].forEach((x, i) => { med.set(1 + i, 2, { v: x }); med.set(1 + i, 1, { v: `Q${x}` }); });
  mb = withSheet(mb, 0, med.done());
  let pm = withParts(pm0, { [mwb]: writePackage(mb, "test") });
  pm = edit(pm, mcp, (x) => {
    const sers0 = deep(x, "c:ser");
    for (const s of sers0.slice(1)) for (const g of deep(x, "c:barChart")) g.kids = g.kids.filter((k) => k !== s);
    const s = sers0[0];
    deep(first(s, "c:tx"), "c:f")[0].kids = ["Sheet1!$C$1"];
    deep(first(s, "c:val"), "c:f")[0].kids = ["Sheet1!$C$2:$C$5"];
    const cat = first(s, "c:cat")!;
    cat.kids = [parse(`<c:multiLvlStrRef xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:f>Sheet1!$A$2:$B$5</c:f><c:multiLvlStrCache><c:ptCount val="4"/><c:lvl><c:pt idx="0"><c:v>Q3</c:v></c:pt><c:pt idx="1"><c:v>Q4</c:v></c:pt><c:pt idx="2"><c:v>Q5</c:v></c:pt><c:pt idx="3"><c:v>Q6</c:v></c:pt></c:lvl><c:lvl><c:pt idx="0"><c:v>2025</c:v></c:pt><c:pt idx="2"><c:v>2026</c:v></c:pt></c:lvl></c:multiLvlStrCache></c:multiLvlStrRef>`)];
  });
  const mi = C.chartInfo(pm, bp, mk);
  assert.deepEqual([mi.data.cats, mi.can.cats !== null], [["2025 · Q3", "2025 · Q4", "2026 · Q5", "2026 · Q6"], true]);
  const md = structuredClone(mi.data);
  md.series[0].values[1] = 9;
  const mq = setData(pm, bp, mk, md);
  const lvls = every(deep(xmlOf(mq, mcp)!, "c:multiLvlStrCache")[0], "c:lvl").map((l) => every(l, "c:pt").map((pt) => `${pt.attrs.idx}:${textIn(first(pt, "c:v"))}`));
  assert.deepEqual(lvls, [["0:Q3", "1:Q4", "2:Q5", "3:Q6"], ["0:2025", "2:2026"]], "the inner level innermost first; the outer where its words are");
  assert.deepEqual([C.chartInfo(mq, bp, mk).data.cats, C.chartInfo(mq, bp, mk).data.series[0].values[1]], [["2025 · Q3", "2025 · Q4", "2026 · Q5", "2026 · Q6"], 9]);
  ok(mq, "two levels read again");
});

test("data: a workbook with arrays among the chart's cells holds formulas: every edit that writes a cell is refused", () => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part, wb = wbOf(p0, cp);
  // 2025's values: B2 =SEQUENCE(3,1,10) spilling B2:B4; 2026's C3:C4 an older array {20;21}
  const b0 = readPackage(bytesOf(p0, wb)!).book, ed0 = editor(b0.sheets[0]);
  ed0.set(1, 1, { v: 10, f: "SEQUENCE(3,1,10)", dyn: 1, a: "B2:B4" }); ed0.set(2, 1, { v: 11, g: 1 }); ed0.set(3, 1, { v: 12, g: 1 });
  ed0.set(2, 2, { v: 20, f: "{20;21}", a: "C3:C4" }); ed0.set(3, 2, { v: 21 });
  const p = withParts(p0, { [wb]: writePackage(withSheet(b0, 0, ed0.done()), "test") });
  const info = C.chartInfo(p, part, keys[0]);
  assert.deepEqual(info.data.series.map((s) => s.values), [[10, 11, 12, 22], [14, 20, 21, 27]]);
  const tryEdit = (j: number, k: number, x: number) => { const d = structuredClone(info.data); d.series[j].values[k] = x; return () => setData(p, part, keys[0], d); };
  const sentence = /^This chart's data has formulas \(e\.g\. Sheet1!B2\); change the data in PowerPoint's Edit Data\.$/;
  for (const [j, k] of [[0, 1], [0, 0], [1, 2], [1, 1], [0, 3]]) assert.throws(tryEdit(j, k, 50), (e: Error) => sentence.test(e.message), `series ${j} row ${k}`);
  assert.throws(() => setData(p, part, keys[0], { cats: info.data.cats.slice(1), rows: [1, 2, 3], series: info.data.series.map((s) => ({ ...s, values: s.values.slice(1) })) }), (e: Error) => sentence.test(e.message), "a row taken away");
});
test("data: a chart laid out along rows (series in rows, names to their left) puts a new series in the row after, its name beside it, never on a value", () => {
  // one category: the case where a series' one value and its name could be taken for a column (Codex round 2's C2)
  const base = open("ppt-basic.pptx"), bp = deckInfo(base).slides[0].part, [p0, key] = C.insertChart(base, bp, "col", { x: 0, y: 0, w: 300, h: 200 });
  const cp = C.chartInfo(p0, bp, key).part, wb = wbOf(p0, cp);
  let b = readPackage(bytesOf(p0, wb)!).book;
  const ed = editor(b.sheets[0]);
  for (let r = 0; r < 6; r++) for (let c = 0; c < 5; c++) ed.set(r, c, undefined);
  ed.set(0, 1, { v: "Total" }); ed.set(1, 0, { v: "North" }); ed.set(1, 1, { v: 5 });
  b = withSheet(b, 0, ed.done());
  let p = withParts(p0, { [wb]: writePackage(b, "test") });
  p = edit(p, cp, (x) => {
    const ss = deep(x, "c:ser");
    for (const s of ss.slice(1)) for (const g of deep(x, "c:barChart")) g.kids = g.kids.filter((k) => k !== s);
    deep(first(ss[0], "c:tx"), "c:f")[0].kids = ["Sheet1!$A$2"];
    deep(first(ss[0], "c:cat"), "c:f")[0].kids = ["Sheet1!$B$1"];
    deep(first(ss[0], "c:val"), "c:f")[0].kids = ["Sheet1!$B$2"];
  });
  const info = C.chartInfo(p, bp, key);
  const q = setData(p, bp, key, { ...info.data, series: [...info.data.series, { name: "South", values: [7] }] });
  assert.deepEqual(refs(q, cp).slice(3), ["Sheet1!$A$3", "Sheet1!$B$1", "Sheet1!$B$3"], "the new series: its name in A3, its value in B3");
  assert.deepEqual([cell(q, cp, "A3"), cell(q, cp, "B3"), cell(q, cp, "C2")], ["South", 7, null]);
  cachesHold(q, cp, "along rows");
  ok(q, "along rows");
});

test("the panel sends only what the owner changed: an untouched \" Q1 \" (words with spaces round them) stays as it was, never trimmed into an edit", () => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part, wb = wbOf(p0, cp);
  const b0 = readPackage(bytesOf(p0, wb)!).book, ed0 = editor(b0.sheets[0]);
  ed0.set(1, 0, { v: " Q1 " }); ed0.set(0, 1, { v: " 2025 " });
  const p = withParts(p0, { [wb]: writePackage(withSheet(b0, 0, ed0.done()), "test") });
  const info = C.chartInfo(p, part, keys[0]);
  assert.deepEqual([info.data.cats[0], info.data.series[0].name], [" Q1 ", " 2025 "]);
  // the grid as the panel holds it, one value typed; then the owner's own words typed with spaces round them
  let grid = gridOf(info);
  assert.equal(gridChanged(info, grid), false, "nothing typed: nothing to put in");
  grid = typeCell(info, grid, 1, 2, "40");
  const d = gridData(info, grid) as C.ChartData;
  assert.deepEqual(d.typed, { cats: [], names: [], values: [[1, 2]] }, "only the cell typed in is named");
  assert.deepEqual([d.cats[0], d.series[0].name, d.series[1].values[2]], [" Q1 ", " 2025 ", 40]);
  const q = C.setChartData(p, part, keys[0], d);
  const raw = (pk: Pkg, r: number, c: number) => getCell(readPackage(bytesOf(pk, wb)!).book.sheets[0], r, c);
  assert.deepEqual([raw(q, 1, 0)?.v, raw(q, 0, 1)?.v, cell(q, cp, "C4")], [" Q1 ", " 2025 ", 40], "the words kept, the typed value written");
  grid = typeName(info, typeCat(info, grid, 1, "  Q2b "), 0, " Sales ");
  const d2 = gridData(info, grid) as C.ChartData;
  assert.deepEqual([d2.cats[0], d2.cats[1], d2.series[0].name], [" Q1 ", "Q2b", "Sales"], "what the owner typed is trimmed; what they left, not");
  // a cell typed back to what it started with is no longer changed (its mark is the panel's own: what it showed)
  assert.deepEqual((gridData(info, typeCell(info, grid, 1, 2, "19")) as C.ChartData).typed!.values, []);
  assert.equal(gridData(info, typeCell(info, grid, 0, 0, "x")), "“x” in Sales, Q1, isn't a number.");
  // a data edit without its typed cells is refused: nothing is taken for typed by how it reads
  assert.throws(() => C.setChartData(p, part, keys[0], { ...d, typed: undefined }), /doesn't say which cells were typed/);
});

test("data: series with categories of their own words: two literals are one source only when they hold the same; a pie's or doughnut's legend lists its points whatever its rings, an area chart's its series", () => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part;
  // every source the chart's own values; 2026's categories other words than 2025's
  const lit = edit(p0, cp, (x) => {
    deep(x, "c:ser").forEach((s, j) => {
      const tx = first(s, "c:tx")!; tx.kids = [el("c:v", {}, [textIn(deep(tx, "c:v")[0])])];
      for (const [tag, to] of [["c:cat", "c:strLit"], ["c:val", "c:numLit"]] as const) {
        const src = first(s, tag)!, pts = deep(src, "c:pt").map((pt) => textIn(first(pt, "c:v")));
        const words = tag === "c:cat" && j === 1 ? pts.map((t) => `${t} (b)`) : pts;
        src.kids = [el(to, {}, [...(to === "c:numLit" ? [el("c:formatCode", {}, ["General"])] : []), el("c:ptCount", { val: words.length }), ...words.map((t, i) => el("c:pt", { idx: i }, [el("c:v", {}, [t])]))])];
      }
    });
    x.kids = x.kids.filter((k) => !isX(k) || k.tag !== "c:externalData");
  });
  const info = C.chartInfo(lit, part, keys[0]);
  assert.match(info.can.cats ?? "", /categories of their own/, "two different literals: not shared");
  const d = structuredClone(info.data);
  d.series[0].values[0] = 77;
  const q = setData(lit, part, keys[0], d);
  assert.deepEqual(deep(first(sers(q, cp)[1], "c:cat"), "c:v").map(textIn), ["Q1 (b)", "Q2 (b)", "Q3 (b)", "Q4 (b)"], "2026 keeps its own words");
  // the same words twice: one source, edited together
  const same = edit(lit, cp, (x) => { const [a, b] = deep(x, "c:ser"); const c = first(b, "c:cat")!; c.kids = [structuredClone(first(first(a, "c:cat"), "c:strLit")!)]; });
  const si = C.chartInfo(same, part, keys[0]);
  assert.equal(si.can.cats, null);
  const r = setData(same, part, keys[0], { ...si.data, cats: ["A", "B", "C", "D"] });
  assert.deepEqual(sers(r, cp).map((s) => deep(first(s, "c:cat"), "c:v").map(textIn).join(",")), ["A,B,C,D", "A,B,C,D"]);
  // a doughnut of two rings, its legend listing its points (Store hidden): a ring taken away leaves Store hidden
  const g2 = gen(1), rk = g2.keys[1], rp = C.chartInfo(g2.p, g2.part, rk).part, ri = C.chartInfo(g2.p, g2.part, rk);
  let ring = setData(g2.p, g2.part, rk, { ...ri.data, series: [...ri.data.series, { name: "Mix 2", values: [40, 60] }] });
  ring = edit(ring, rp, (x) => { const lg = first(first(x, "c:chart"), "c:legend")!; lg.kids.splice(lg.kids.findIndex((k) => isX(k) && k.tag === "c:legendPos") + 1, 0, parse(`<c:legendEntry xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:idx val="1"/><c:delete val="1"/></c:legendEntry>`)); });
  const r2 = C.chartInfo(ring, g2.part, rk);
  const one = setData(ring, g2.part, rk, { ...r2.data, series: [r2.data.series[1]] });
  const entries = (q: Pkg) => deep(first(first(xmlOf(q, rp)!, "c:chart"), "c:legend"), "c:legendEntry").map((e) => first(e, "c:idx")?.attrs.val);
  assert.deepEqual(entries(one), ["1"], "Store's entry kept: a doughnut's legend is its points");
  ok(one, "a ring taken away");
  // that ring as a column chart (one series that varies in colour: its legend its points, Store still hidden), then as
  // an area chart (its legend its series: PowerPoint draws it in one colour under the series' name), Store's entry gone
  const col = C.setChartKind(one, g2.part, rk, "col");
  assert.deepEqual(entries(col), ["1"], "a column chart of one series that varies lists its points");
  const area = C.setChartKind(col, g2.part, rk, "area");
  assert.deepEqual(entries(area), [], "an area chart lists its series, even one that varies");
  ok(area, "the ring as an area chart");
});

test("data: a chart of its own values (no references) and one whose workbook is another file: their values change in the chart", () => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part, wb = wbOf(p0, cp);
  // literal values: each reference's cache as the literal (21.2.2.199 strLit, 21.2.2.122 numLit), no workbook
  const lit = edit(p0, cp, (x) => {
    for (const s of deep(x, "c:ser")) {
      const tx = first(s, "c:tx")!; tx.kids = [el("c:v", {}, [textIn(deep(tx, "c:v")[0])])];
      for (const [tag, to] of [["c:cat", "c:strLit"], ["c:val", "c:numLit"]] as const) {
        const src = first(s, tag)!, pts = deep(src, "c:pt");
        src.kids = [el(to, {}, [...(to === "c:numLit" ? [el("c:formatCode", {}, ["General"])] : []), el("c:ptCount", { val: pts.length }), ...pts.map((pt, i) => el("c:pt", { idx: i }, [el("c:v", {}, [textIn(first(pt, "c:v"))])]))])];
      }
    }
    x.kids = x.kids.filter((k) => !isX(k) || k.tag !== "c:externalData");
  });
  const li = C.chartInfo(lit, part, keys[0]);
  assert.equal(li.workbook, "none");
  const d: C.ChartData = { cats: [...li.data.cats, "Q5"], series: [...li.data.series.map((s) => ({ ...s, values: [...s.values, 7] })), { name: "2027", values: [1, 2, 3, 4, null] }] };
  const q = setData(lit, part, keys[0], d);
  assert.deepEqual(dataOf(C.chartInfo(q, part, keys[0]).data), dataOf(d));
  assert.equal(deep(xmlOf(q, cp)!, "c:f").length, 0, "still no references");
  assert.equal(deep(sers(q, cp)[2], "c:numLit").length, 1, "the new series' values are its own");
  assert.equal(q.over[wb], lit.over[wb], "no workbook written");
  noNew(lit, q, cp, "literal values");
  // its error bars of its own values follow their rows too (a row taken away takes its own; one added has none), and
  // ones naming cells that aren't there refuse rows coming or going (values still change)
  const withBars = edit(lit, cp, (x) => put(deep(x, "c:ser")[0], errBars(numLit([1, 2, 3, 4]), numLit([5, 6, 7, 8])), SER_ORDER.bar));
  const wi = C.chartInfo(withBars, part, keys[0]);
  const cut = setData(withBars, part, keys[0], { cats: wi.data.cats.slice(1), rows: [1, 2, 3], series: wi.data.series.map((s) => ({ ...s, values: s.values.slice(1) })) });
  assert.deepEqual(barsOf(cut, cp)[0], [{ f: null, n: 3, pts: ["0:2", "1:3", "2:4"] }, { f: null, n: 3, pts: ["0:6", "1:7", "2:8"] }]);
  const grown = setData(cut, part, keys[0], { ...C.chartInfo(cut, part, keys[0]).data, cats: ["Q2", "Q3", "Q4", "Q5"], rows: [0, 1, 2, null], series: C.chartInfo(cut, part, keys[0]).data.series.map((s) => ({ ...s, values: [...s.values, 1] })) });
  assert.deepEqual(barsOf(grown, cp)[0], [{ f: null, n: 4, pts: ["0:2", "1:3", "2:4"] }, { f: null, n: 4, pts: ["0:6", "1:7", "2:8"] }]);
  noNew(lit, grown, cp, "literal error bars");
  const named = edit(lit, cp, (x) => put(deep(x, "c:ser")[0], errBars(numRef("Sheet1!$E$2:$E$5", [1, 2, 3, 4]), numLit([5, 6, 7, 8])), SER_ORDER.bar));
  assert.throws(() => setData(named, part, keys[0], { cats: wi.data.cats.slice(1), rows: [1, 2, 3], series: wi.data.series.map((s) => ({ ...s, values: s.values.slice(1) })) }), /error bars or labels name cells its data doesn't/);
  assert.doesNotThrow(() => setData(named, part, keys[0], { ...wi.data, series: wi.data.series.map((s, j) => ({ ...s, values: s.values.map((v, i) => (i === 0 && j === 0 ? 50 : v)) })) }));
  // a workbook in another file (a link): it isn't touched; the chart shows what's put in
  const rels = relsName(cp), id = first(xmlOf(p0, cp)!, "c:externalData")!.attrs["r:id"];
  const linked = withParts(p0, { [rels]: parse(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="file:///Users/someone/Sales.xlsx" TargetMode="External"/></Relationships>`), [wb]: null });
  const ki = C.chartInfo(linked, part, keys[0]);
  assert.equal(ki.workbook, "linked");
  const kd = structuredClone(ki.data);
  kd.series[1].values[0] = 99;
  const k = setData(linked, part, keys[0], kd);
  assert.equal(C.chartInfo(k, part, keys[0]).data.series[1].values[0], 99);
  assert.deepEqual(refs(k, cp), refs(linked, cp));
  assert.equal(k.over[rels], linked.over[rels]);
});

test("data: what can't be done is said in a plain sentence, and nothing changes", () => {
  const { p, part, keys } = gen(), info = C.chartInfo(p, part, keys[0]);
  const no = (d: C.ChartData, re: RegExp) => assert.throws(() => setData(p, part, keys[0], d), (e: Error) => e.constructor === Error && re.test(e.message) && /\.$/.test(e.message));
  no({ cats: [], series: info.data.series.map((s) => ({ ...s, values: [] })) }, /at least one category/);
  no({ cats: info.data.cats, series: [] }, /at least one series/);
  no({ cats: info.data.cats, series: [{ name: "x", values: [1] }] }, /a value \(or a blank\) for each category/);
  no({ cats: info.data.cats, series: [{ ...info.data.series[0], from: 7 }] }, /don't match the chart's/);
  // a kind not offered here (a radar chart): kept as it is, its data and kind too
  const radar = edit(p, info.part, (x) => { const g = deep(x, "c:barChart")[0]; g.tag = "c:radarChart"; g.kids = [el("c:radarStyle", { val: "marker" }), ...g.kids.filter((k) => !isX(k) || ["c:varyColors", "c:ser", "c:axId"].includes(k.tag))]; for (const s of deep(g, "c:ser")) s.kids = s.kids.filter((k) => !isX(k) || k.tag !== "c:invertIfNegative" && k.tag !== "c:spPr"); });
  const ri = C.chartInfo(radar, part, keys[0]);
  assert.deepEqual([ri.kind, !!ri.can.data, !!ri.can.kind], [null, true, true]);
  assert.throws(() => setData(radar, part, keys[0], ri.data), (e: Error) => e.message === ri.can.data);
  assert.throws(() => C.setChartKind(radar, part, keys[0], "col"), (e: Error) => e.message === ri.can.kind);
  // a scatter chart's X values are numbers
  const [s, sk] = C.insertChart(open("ppt-basic.pptx"), deckInfo(open("ppt-basic.pptx")).slides[0].part, "scatter", { x: 0, y: 0, w: 300, h: 200 });
  const sp = deckInfo(s).slides[0].part, si = C.chartInfo(s, sp, sk);
  assert.equal(si.numericCats, true);
  assert.throws(() => setData(s, sp, sk, { ...si.data, cats: ["one", "two", "three"] }), /X values are numbers\.$/);
  assert.throws(() => C.chartInfo(p, part, "99"), /isn't there any more/);
});

test("type: a column chart made every other kind and back keeps its data, its series' colours where the kind shows them, and the axes each kind has", () => {
  const { p, part, keys } = gen(), key = keys[0], cp = C.chartInfo(p, part, key).part, colours = sers(p, cp).map(fillOf), data = dataOf(C.chartInfo(p, part, key).data);
  const to = (q: Pkg, kind: C.ChartKind, stack: C.Stack = "") => {
    const r = C.setChartKind(q, part, key, kind, stack), why = `${kind} ${stack}`;
    const info = C.chartInfo(r, part, key);
    assert.deepEqual([info.kind, info.stack], [kind, kind === "pie" || kind === "doughnut" || kind === "scatter" ? "" : stack], why);
    assert.deepEqual(dataOf(info.data), data, `${why}: the data is as it was`);
    assert.deepEqual(sers(r, cp).map((s) => [first(s, "c:idx")?.attrs.val, first(s, "c:order")?.attrs.val]), [["0", "0"], ["1", "1"]], `${why}: each series its idx and order`);
    assert.deepEqual(chartProblems(r, cp), [], `${why}: the chart part holds together`);
    ok(r, why);
    return r;
  };
  const line = to(p, "line");
  assert.equal(groupOf(line, cp).tag, "c:lineChart");
  assert.deepEqual(sers(line, cp).map(lineOf), colours, "a bar's fill is the line's colour");
  assert.deepEqual(sers(line, cp).map(fillOf), [undefined, undefined], "a line has no fill of its own");
  assert.deepEqual(sers(line, cp).map((s) => first(first(s, "c:marker"), "c:symbol")?.attrs.val), ["none", "none"]);
  assert.deepEqual(axesOf(line, cp).map((a) => a.tag), ["c:catAx", "c:valAx"]);
  const back = to(line, "col");
  assert.deepEqual(sers(back, cp).map(fillOf), colours, "and back: the line's colour is the bars' fill");
  assert.equal(first(groupOf(back, cp), "c:grouping")?.attrs.val, "clustered");
  const area = to(back, "area");
  assert.deepEqual(sers(area, cp).map(fillOf), colours);
  assert.equal(first(axesOf(area, cp)[1], "c:crossBetween")?.attrs.val, "midCat");
  const pie = to(area, "pie");
  assert.deepEqual([groupOf(pie, cp).tag, first(groupOf(pie, cp), "c:varyColors")?.attrs.val, axesOf(pie, cp).length], ["c:pieChart", "1", 0], "a pie: its slices vary, no axes");
  assert.deepEqual(sers(pie, cp).map(fillOf), [undefined, undefined], "a series' one fill would paint every slice alike");
  assert.equal(C.chartInfo(pie, part, key).axes, null);
  const ring = to(pie, "doughnut");
  assert.equal(first(groupOf(ring, cp), "c:holeSize")?.attrs.val, "50");
  const sc = to(back, "scatter");
  assert.deepEqual(sers(sc, cp).map((s) => [!!first(s, "c:xVal"), !!first(s, "c:yVal"), !!first(s, "c:cat")]), [[true, true, false], [true, true, false]]);
  assert.deepEqual(axesOf(sc, cp).map((a) => [a.tag, first(a, "c:axPos")?.attrs.val]), [["c:valAx", "b"], ["c:valAx", "l"]], "a scatter chart's X axis is a value axis");
  assert.deepEqual(sers(sc, cp).map((s) => first(first(first(first(s, "c:marker"), "c:spPr"), "a:solidFill"), "a:srgbClr")?.attrs.val), colours, "its markers in the series' colours");
  const bar = to(sc, "bar");
  assert.deepEqual(axesOf(bar, cp).map((a) => [a.tag, first(a, "c:axPos")?.attrs.val]), [["c:catAx", "l"], ["c:valAx", "b"]], "a bar chart's categories run down the side");
  assert.equal(first(groupOf(bar, cp), "c:barDir")?.attrs.val, "bar");
  const stacked = to(back, "col", "stacked");
  assert.deepEqual([first(groupOf(stacked, cp), "c:grouping")?.attrs.val, first(groupOf(stacked, cp), "c:overlap")?.attrs.val], ["stacked", "100"]);
  const pct = to(stacked, "bar", "percent");
  assert.equal(first(groupOf(pct, cp), "c:grouping")?.attrs.val, "percentStacked");
  const fmt = (q: Pkg) => first(axesOf(q, cp)[1], "c:numFmt")?.attrs.formatCode;
  assert.deepEqual([fmt(stacked), fmt(pct), fmt(to(pct, "col"))], ["General", "0%", "General"], "a 100% chart's value axis in percent, and back");
  assert.equal(C.setChartKind(pct, part, key, "bar", "percent"), pct, "the kind it is already: nothing changes");
  // label places: a column chart's inEnd stays a stacked one's and a pie's, goes on a line chart (which has no inEnd);
  // vary colours stays as it was, and a pie made from it varies
  const placed = edit(p, cp, (x) => { const d = first(deep(x, "c:ser")[0], "c:dLbls")!; put(d, el("c:dLblPos", { val: "inEnd" }), ["c:delete", "c:dLbl", "c:numFmt", "c:spPr", "c:txPr", "c:dLblPos", "c:showLegendKey"]); first(deep(x, "c:barChart")[0], "c:varyColors")!.attrs.val = "1"; });
  const pos = (q: Pkg) => deep(first(sers(q, cp)[0], "c:dLbls"), "c:dLblPos").map((e) => e.attrs.val);
  const vary = (q: Pkg) => first(groupOf(q, cp), "c:varyColors")?.attrs.val;
  assert.deepEqual([pos(placed), vary(placed)], [["inEnd"], "1"]);
  const st2 = C.setChartKind(placed, part, key, "col", "stacked"), ln2 = C.setChartKind(placed, part, key, "line"), pie2 = C.setChartKind(placed, part, key, "pie");
  assert.deepEqual([pos(st2), vary(st2), pos(ln2), vary(ln2), pos(pie2), vary(pie2)], [["inEnd"], "1", [], "1", ["inEnd"], "1"]);
  assert.equal(vary(C.setChartKind(p, part, key, "pie")), "1", "a pie made from a chart of one colour per series varies");
  assert.equal(vary(C.setChartKind(C.setChartKind(p, part, key, "pie"), part, key, "col")), "1", "and keeps varying when it becomes columns again, as it was");
  // the axes' ids: the ones it had, kept through every change that has axes
  const ids = (q: Pkg) => axesOf(q, cp).map((a) => first(a, "c:axId")?.attrs.val);
  assert.deepEqual(ids(bar), ids(p));
});

test("titles, axis titles, legend and data labels", () => {
  const { p, part, keys } = gen(), line = keys[1], lp = C.chartInfo(p, part, line).part;
  // the title's words changed, its look kept (the file's Arial on every run)
  const t = C.setChartTitle(p, part, line, "Visitors\nper quarter");
  assert.equal(C.chartInfo(t, part, line).title, "Visitors\nper quarter");
  const runs = deep(first(first(xmlOf(t, lp)!, "c:chart"), "c:title"), "a:r");
  assert.equal(runs.length, 2);
  assert.ok(runs.every((r) => first(first(r, "a:rPr"), "a:latin")?.attrs.typeface === "Arial"), "each line keeps the title's look");
  const none = C.setChartTitle(t, part, line, null);
  assert.deepEqual([C.chartInfo(none, part, line).title, first(first(xmlOf(none, lp)!, "c:chart"), "c:autoTitleDeleted")?.attrs.val], [null, "1"]);
  const again = C.setChartTitle(none, part, line, "Back");
  assert.deepEqual([C.chartInfo(again, part, line).title, first(first(xmlOf(again, lp)!, "c:chart"), "c:autoTitleDeleted")?.attrs.val], ["Back", "0"]);
  noNew(p, again, lp, "titles");
  // axis titles: the category axis' across, the value axis' turned up the side
  const ax = C.setAxisTitle(C.setAxisTitle(p, part, line, "cat", "Quarter"), part, line, "val", "Visits");
  assert.deepEqual(C.chartInfo(ax, part, line).axes, { cat: "Quarter", val: "Visits" });
  const [ca, va] = axesOf(ax, lp);
  assert.deepEqual([deep(first(ca, "c:title"), "a:bodyPr")[0].attrs.rot, deep(first(va, "c:title"), "a:bodyPr")[0].attrs.rot], [undefined, "-5400000"]);
  assert.deepEqual(C.chartInfo(C.setAxisTitle(ax, part, line, "val", null), part, line).axes, { cat: "Quarter", val: null });
  noNew(p, ax, lp, "axis titles");
  // the legend, each place and none
  for (const pos of ["r", "l", "t", "b", "tr"] as const) assert.equal(C.chartInfo(C.setLegend(p, part, line, pos), part, line).legend, pos);
  const nol = C.setLegend(C.setLegend(p, part, line, "r"), part, line, null);
  assert.deepEqual([C.chartInfo(nol, part, line).legend, deep(xmlOf(nol, lp)!, "c:legend").length], [null, 0]);
  // data labels: the pie's per-point labels (each saying none) go on with the series, and off again
  const g2 = gen(1), pie = g2.keys[0], pp = C.chartInfo(g2.p, g2.part, pie).part;
  const labelsOf = (q: Pkg) => { const g = groupOf(q, pp); return pointLabels(g, every(g, "c:ser")[0], 4); };
  assert.deepEqual(labelsOf(g2.p), [null, null, null, null], "as PowerPoint draws it: none");
  const on = C.setDataLabels(g2.p, g2.part, pie, true);
  assert.equal(C.chartInfo(on, g2.part, pie).labels, true);
  assert.deepEqual(labelsOf(on), Array(4).fill({ val: true, pct: false, cat: false, fmt: "General" }), "each value in the labels' own format (the file's General)");
  const off = C.setDataLabels(on, g2.part, pie, false);
  assert.deepEqual([C.chartInfo(off, g2.part, pie).labels, labelsOf(off)], [false, [null, null, null, null]]);
  noNew(g2.p, on, pp, "labels on"); noNew(g2.p, off, pp, "labels off");
  // the slide draws what the chart says (chart.ts): each slice's label, the titles
  const drawn = (q: Pkg, i: number, key: string) => (slideModel(q, i, true).shapes.find((s) => s.layer === 2 && s.key === key) as Extract<Shape, { kind: "frame" }>).chart!;
  assert.deepEqual([drawn(on, 1, pie).labels, drawn(off, 1, pie).labels], [true, false]);
  assert.deepEqual([drawn(ax, 0, line).axisTitles, drawn(t, 0, line).title], [{ cat: "Quarter", val: "Visits" }, "Visitors\nper quarter"]);
  // a point's own label with c:delete val="0" isn't deleted (CT_Boolean): it says what it shows
  const ser = el("c:ser", {}, [el("c:dLbls", {}, [el("c:dLbl", {}, [el("c:idx", { val: 1 }), el("c:delete", { val: 0 }), el("c:showVal", { val: 1 })]), el("c:showVal", { val: 0 })])]);
  assert.deepEqual(pointLabels(undefined, ser, 3), [null, { val: true, pct: false, cat: false }, null]);
  // a label's own number format (not linked to the data's) goes with it: the point's, else its series'
  const fmtd = el("c:ser", {}, [el("c:dLbls", {}, [el("c:dLbl", {}, [el("c:idx", { val: 0 }), el("c:numFmt", { formatCode: "0.0", sourceLinked: 0 }), el("c:showVal", { val: 1 })]), el("c:numFmt", { formatCode: "#,##0", sourceLinked: 0 }), el("c:showVal", { val: 1 })])]);
  assert.deepEqual(pointLabels(undefined, fmtd, 2).map((l) => l?.fmt), ["0.0", "#,##0"]);
  const linked = el("c:ser", {}, [el("c:dLbls", {}, [el("c:numFmt", { formatCode: "0%", sourceLinked: 1 }), el("c:showVal", { val: 1 })])]);
  assert.equal(pointLabels(undefined, linked, 1)[0]?.fmt, undefined, "linked to the data: the data's format");
});

test("insert: a chart of every kind, written as PowerPoint writes one: its part, its workbook, their relationships and content types", () => {
  const base = open("ppt-basic.pptx"), part = deckInfo(base).slides[0].part;
  let p = base, n = 0;
  for (const [kind, stack] of [["col", ""], ["col", "stacked"], ["bar", "percent"], ["line", ""], ["area", "stacked"], ["pie", ""], ["doughnut", ""], ["scatter", ""]] as const) {
    let key: string;
    [p, key] = C.insertChart(p, part, kind, { x: 20 + n * 5, y: 20, w: 400, h: 300 }, stack);
    const why = `${kind} ${stack}`, info = C.chartInfo(p, part, key), cp = info.part, wb = wbOf(p, cp);
    assert.deepEqual([cp, wb], [`ppt/charts/chart${n + 1}.xml`, `ppt/embeddings/Microsoft_Excel_Worksheet${n ? n : ""}.xlsx`], `${why}: named as PowerPoint names them`);
    assert.deepEqual([contentType(p, cp), contentType(p, wb)], [C.CT_CHART, C.CT_XLSX], `${why}: content types`);
    const slideRel = relsOf(p, part).find((r) => r.part === cp)!, wbRel = relsOf(p, cp).find((r) => r.part === wb)!;
    assert.deepEqual([slideRel.type, wbRel.type], [C.RT_CHART, C.RT_PACKAGE], `${why}: relationships`);
    assert.equal(first(xmlOf(p, cp)!, "c:externalData")?.attrs["r:id"], wbRel.id);
    const frame = E.find(xmlOf(p, part)!, key)!.el;
    assert.deepEqual([frame.tag, deep(frame, "c:chart")[0].attrs["r:id"], deep(frame, "a:graphicData")[0].attrs.uri], ["p:graphicFrame", slideRel.id, C.CHART_URI]);
    assert.deepEqual([info.kind, info.stack, dataOf(info.data), info.title, info.legend, info.workbook], [kind, stack, dataOf(C.sampleData(kind)), kind === "pie" || kind === "doughnut" ? "Sales" : "Chart Title", "b", "embedded"], why);
    assert.deepEqual(chartProblems(p, cp), [], `${why}: the chart part holds together`);
    assert.deepEqual([workbookFaults(bytesOf(p, wb)!), info.workbookNote], [[], null], `${why}: its workbook as a reader opens it`);
    cachesHold(p, cp, why);
    n++;
  }
  assert.deepEqual([cell(p, "ppt/charts/chart1.xml", "A2"), cell(p, "ppt/charts/chart1.xml", "B1"), cell(p, "ppt/charts/chart1.xml", "D5")], ["Category 1", "Series 1", 5]);
  // a series added to the scatter chart (markers only) has no line either, and no colour of its own
  const sk = chartKeys(p, 0)[7], si = C.chartInfo(p, part, sk), more = setData(p, part, sk, { ...si.data, series: [...si.data.series, { name: "More", values: [1, 2, 3] }] });
  const added = sers(more, si.part)[1];
  assert.deepEqual([elsOf(first(first(added, "c:spPr"), "a:ln")).map((e) => e.tag), fillOf(added), first(first(added, "c:marker"), "c:symbol")?.attrs.val], [["a:noFill"], undefined, "circle"]);
  ok(p, "eight charts put in");
  // saved and opened again: the same charts
  const q = openPkg(checkedSave(p)), keys = chartKeys(q, 0);
  assert.equal(keys.length, 8);
  assert.deepEqual(keys.map((k) => dataOf(C.chartInfo(q, part, k).data)), chartKeys(p, 0).map((k) => dataOf(C.chartInfo(p, part, k).data)));
  // what the slide draws
  assert.deepEqual(slideModel(q, 0, true).shapes.filter((s) => s.kind === "frame" && s.what === "chart").map((s) => (s as Extract<Shape, { kind: "frame" }>).chart?.type), ["col", "col", "bar", "line", "area", "pie", "doughnut", "scatter"]);
});

test("the save check refuses a broken chart part or workbook, and lets an opened file's own oddities (and copies of them) through", () => {
  const { p, part, keys } = gen(), cp = C.chartInfo(p, part, keys[0]).part, wb = wbOf(p, cp);
  ok(p, "gen as it opened");
  const no = (q: Pkg, re: RegExp, why: string) => { const r = saveProblem(q); assert.ok(r && re.test(r), `${why}: refused (${r})`); };
  const chart = (fn: (x: X) => void) => edit(p, cp, fn);
  no(chart((x) => { const c = first(x, "c:chart")!, lg = first(c, "c:legend")!; c.kids = [lg, ...c.kids.filter((k) => k !== lg)]; }), /out of the schema's order/, "the legend first");
  no(chart((x) => { first(deep(x, "c:ser")[1], "c:idx")!.attrs.val = "0"; }), /two series .* the idx 0/, "two series one idx");
  no(chart((x) => { deep(deep(x, "c:numCache")[0], "c:pt")[0].attrs.idx = "9"; }), /outside its 4 points/, "a point past the count");
  no(chart((x) => { deep(deep(x, "c:numCache")[0], "c:v")[0].kids = ["lots"]; }), /a number in .* is "lots"/, "words in a number cache");
  no(chart((x) => { every(deep(x, "c:barChart")[0], "c:axId")[0].attrs.val = "999"; }), /names the axis 999/, "an axis that isn't there");
  no(chart((x) => { deep(x, "c:f")[1].kids = ["Sheet1!$A$2:"]; }), /isn't one range of a sheet/, "a reference cut short");
  no(chart((x) => { deep(x, "c:legendPos")[0].attrs.val = "middle"; }), /legend position/, "a legend place that isn't one");
  no(withParts(p, { [wb]: new Uint8Array([80, 75, 1, 2]) }), /has nothing a reader can open as a zip/, "a workbook that isn't one");
  // a workbook's table: its range one, its columns filling it; the opened file's own fault isn't held against it
  // (gen's tables say ref="A1:C5'"), one more is
  const retable = (q: Pkg, part: string, fn: (xml: string) => string) => { const z = unzipSync(bytesOf(q, part)!); z["xl/tables/table1.xml"] = strToU8(fn(strFromU8(z["xl/tables/table1.xml"]))); return withParts(q, { [part]: zipSync(z) }); };
  ok(retable(p, wb, (x) => x), "gen's workbook with its own broken table range, zipped again");
  no(retable(p, wb, (x) => x.replace(`ref="A1:C5'"`, `ref="A1:Z9"`)), /has a table \(Table1\) with 3 columns over a range 26 wide/, "a table's columns not filling its range");
  // the check finds them in any workbook: a range that isn't one, columns that don't fill it
  const base = open("ppt-basic.pptx"), bp = deckInfo(base).slides[0].part, [withChart, ck0] = C.insertChart(base, bp, "col", { x: 0, y: 0, w: 300, h: 200 });
  const nwb = wbOf(withChart, C.chartInfo(withChart, bp, ck0).part), b0 = readPackage(bytesOf(withChart, nwb)!).book, ed0 = editor(b0.sheets[0]);
  ed0.set(0, 0, { v: "Item" });
  const tabled = withParts(withChart, { [nwb]: writePackage(withSheet(b0, 0, { ...ed0.done(), tables: [{ id: 1, name: "Table1", at: { r1: 0, c1: 0, r2: 4, c2: 3 }, header: 1, totals: 0, cols: ["Item", "Series 1", "Series 2", "Series 3"].map((name, i) => ({ id: i + 1, name })), style: null, filter: null }] }), "test") });
  const faults = (q: Pkg) => workbookFaults(bytesOf(q, nwb)!);
  assert.deepEqual(faults(tabled), []);
  assert.deepEqual(faults(retable(tabled, nwb, (x) => x.replace(/ref="A1:D5"/, `ref="A1:D5'"`))), [`a table (Table1) whose range "A1:D5'" isn't a range`]);
  assert.deepEqual(faults(retable(tabled, nwb, (x) => x.replace(/ref="A1:D5"/, `ref="A1:E5"`))), ["a table (Table1) with 4 columns over a range 5 wide"]);
  // gen's line chart has what pptxgenjs writes (c:invertIfNegative in a line's series, its marker after its labels):
  // the opened file's, so its own; a slide duplicated carries a copy, which passes too; an edit there passes
  assert.ok(chartProblems(p, "ppt/charts/chart2.xml").length);
  const dup = E.duplicateSlide(p, 0);
  ok(dup, "a slide with gen's charts duplicated");
  const copy = deckInfo(dup).slides[1].part, ck = chartKeys(dup, 1)[1], ci = C.chartInfo(dup, copy, ck);
  assert.notEqual(ci.part, "ppt/charts/chart2.xml");
  ok(setData(dup, copy, ck, { ...ci.data, series: [...ci.data.series, { name: "More", values: [1, 2, 3, 4] }] }), "a series added to the copy");
  // pasted into another deck (PowerPoint's own, which has no chart of pptxgenjs's): it carries what it had, which
  // PowerPoint opened, so it saves; edited there, it saves too (the edits hold it to what it came with)
  const clip = E.copyShapes(p, deckInfo(p).slides[0].part, [keys[1]])!;
  let other = open("ppt-basic.pptx"), pk: string[];
  const op = deckInfo(other).slides[3].part;
  [other, pk] = E.pasteShapes(other, op, clip);
  ok(other, "gen's line chart and its workbook pasted into another deck");
  const oi = C.chartInfo(other, op, pk[0]);
  assert.ok(chartProblems(other, oi.part).length && oi.workbookNote, "with what it came with");
  const edited = C.setChartTitle(setData(other, op, pk[0], { ...oi.data, series: [...oi.data.series, { name: "More", values: [1, 2, 3, 4] }] }), op, pk[0], "Pasted");
  ok(edited, "and edited there");
  assert.deepEqual(chartProblems(edited, oi.part).filter((x) => !chartProblems(other, oi.part).includes(x)), [], "the edits added nothing to it");
});

test("every chart PowerPoint and Excel wrote in the fixtures passes the chart check, every workbook the workbook check; gen's (pptxgenjs) have only what's known", () => {
  const dirs = [new URL("./fixtures/office/deck/", import.meta.url), new URL("./fixtures/office/sheet/", import.meta.url)];
  let n = 0;
  for (const d of dirs) for (const f of readdirSync(d).filter((x) => /\.(pptx|xlsx)$/.test(x))) {
    const files = unzipSync(readFileSync(new URL(f, d))), pkg: Pkg = { base: files, over: {} };
    for (const part of Object.keys(files).filter((x) => /charts\/chart\d*\.xml$/.test(x))) {
      n++;
      const want = f === "gen.pptx" && part === "ppt/charts/chart2.xml" ? [`c:ser in ${part} holds c:invertIfNegative, which it can't`, `c:ser in ${part} has c:marker after c:dLbls, out of the schema's order`] : [];
      assert.deepEqual(chartProblems(pkg, part), want, `${f} ${part}`);
    }
    // the workbooks: Excel's own (the sheet fixtures, tables among them), the ones these edits write, and gen's (each
    // with pptxgenjs's table range ending in a quote, kept through the edits and PowerPoint's re-save)
    const books = f.endsWith(".xlsx") ? [[f, readFileSync(new URL(f, d))] as const] : Object.keys(files).filter((x) => x.endsWith(".xlsx")).map((x) => [`${f} ${x}`, files[x]] as const);
    for (const [what, b] of books) assert.deepEqual(workbookFaults(b).map((x) => x.replace(/"A1:[BCD][35]'"/, "<range>")), f === "gen.pptx" || f === "chart-edits-ppt.pptx" || f.startsWith("chart-combo") ? [`a table (Table1) whose range <range> isn't a range`] : [], what);
  }
  assert.ok(n >= 10, `${n} charts looked at`);
});

test("undo is exact: no chart edit changes the deck it was given", () => {
  const { p, part, keys } = gen();
  const freeze = (x: X) => { Object.freeze(x.attrs); for (const k of x.kids) if (isX(k)) freeze(k); Object.freeze(x.kids); Object.freeze(x); };
  for (const n of names(p)) if (/\.(xml|rels)$/.test(n)) { const x = xmlOf(p, n); if (x) freeze(x); }
  Object.freeze(p.over);
  const snap = () => names(p).sort().map((n) => `${n}=${sha(bytesOf(p, n))}`).join("\n"), before = snap();
  const info = C.chartInfo(p, part, keys[0]);
  setData(p, part, keys[0], { cats: [...info.data.cats, "Q5"], series: [{ ...info.data.series[1], values: [...info.data.series[1].values, 1] }, { name: "New", values: [1, 2, 3, 4, 5] }] });
  for (const [k, s] of [["line", ""], ["pie", ""], ["scatter", ""], ["bar", "percent"]] as const) C.setChartKind(p, part, keys[0], k, s);
  C.setChartTitle(p, part, keys[0], "Other"); C.setChartTitle(p, part, keys[0], null);
  C.setAxisTitle(p, part, keys[0], "val", "Units"); C.setLegend(p, part, keys[0], "t"); C.setLegend(p, part, keys[0], null);
  C.setDataLabels(p, part, keys[0], true);
  C.insertChart(p, part, "doughnut", { x: 0, y: 0, w: 100, h: 100 });
  assert.equal(snap(), before);
});

// ── PowerPoint's re-saves (office-check) of decks these edits made: what PowerPoint kept ──
// chart-edits-ppt.pptx: gen.pptx with each chart edited (rows and a series added, a value changed, stacked, axis
// titles, legend, labels; the line chart as an area chart with a two-line title and a row taken away; the pie's labels,
// legend and title; the doughnut's data) and re-saved by PowerPoint. chart-new-ppt.pptx: ppt-basic.pptx with a new chart
// of every kind on slides of its own, some then edited, re-saved by PowerPoint. (Who last saved them: Test Author.)
const editedGen = () => {
  let p = E.uniqueIds(open("gen.pptx"));
  const s0 = deckInfo(p).slides[0].part, s1 = deckInfo(p).slides[1].part, [col, line] = chartKeys(p, 0), [pie, ring] = chartKeys(p, 1);
  let i = C.chartInfo(p, s0, col);
  p = setData(p, s0, col, { cats: [...i.data.cats, "Q5"], series: [...i.data.series.map((s, j) => ({ ...s, values: [...s.values.slice(0, 1), 30.25, ...s.values.slice(2), 24 + j] })), { name: "2027", values: [5, 6, null, 8, 9] }] });
  p = C.setChartKind(p, s0, col, "col", "stacked");
  p = C.setAxisTitle(p, s0, col, "cat", "Quarter"); p = C.setAxisTitle(p, s0, col, "val", "Units sold");
  p = C.setLegend(p, s0, col, "r"); p = C.setDataLabels(p, s0, col, true);
  p = C.setChartKind(p, s0, line, "area"); p = C.setChartTitle(p, s0, line, "Visits\nby quarter");
  i = C.chartInfo(p, s0, line); p = setData(p, s0, line, { cats: i.data.cats.slice(1), rows: [1, 2, 3], series: [{ ...i.data.series[0], values: i.data.series[0].values.slice(1) }] });
  p = C.setDataLabels(p, s1, pie, true); p = C.setLegend(p, s1, pie, "b"); p = C.setChartTitle(p, s1, pie, "Share by region");
  i = C.chartInfo(p, s1, ring); p = setData(p, s1, ring, { cats: [...i.data.cats, "Phone"], series: [{ ...i.data.series[0], name: "Channel mix", values: [50, 30, 20] }] });
  return p;
};
const newCharts = () => {
  let p = E.uniqueIds(open("ppt-basic.pptx"));
  const layout = deckInfo(p).slides[0].layout!, at = deckInfo(p).slides.length;
  ([["col", ""], ["col", "stacked"], ["bar", ""], ["line", ""], ["area", ""], ["pie", ""], ["doughnut", ""], ["scatter", ""]] as const).forEach(([k, st], n) => {
    p = E.addSlide(p, layout, at + n);
    const s = deckInfo(p).slides[at + n].part, { w, h } = deckInfo(p);
    let key: string;
    [p, key] = C.insertChart(p, s, k, { x: w * 0.1, y: h * 0.2, w: w * 0.8, h: h * 0.7 }, st);
    if (n === 1) { const i = C.chartInfo(p, s, key); p = setData(p, s, key, { cats: [...i.data.cats, "Category 5"], series: [...i.data.series.slice(0, 2).map((x) => ({ ...x, values: [...x.values, 6] })), { name: "Series 4", values: [1, 1, 1, 1, 1] }] }); p = C.setDataLabels(p, s, key, true); }
    if (n === 3) { p = C.setChartKind(p, s, key, "scatter"); p = C.setAxisTitle(p, s, key, "cat", "X"); p = C.setAxisTitle(p, s, key, "val", "Y"); }
    if (n === 7) { const i = C.chartInfo(p, s, key); p = setData(p, s, key, { cats: ["1", "2.5", "4", "8"], series: [{ ...i.data.series[0], values: [3, 1.5, 4, 2] }, { name: "Second", values: [1, 2, 3, 4] }] }); }
  });
  return p;
};
/** Every chart of a deck, slide by slide: its kind, words and data, as the chart panel reads them. */
const allCharts = (p: Pkg) => deckInfo(p).slides.flatMap((s, i) => chartKeys(p, i).map((k) => { const c = C.chartInfo(p, s.part, k); return { slide: i, kind: c.kind, stack: c.stack, title: c.title, axes: c.axes, legend: c.legend, labels: c.labels, data: dataOf(c.data) }; }));

// PowerPoint's own PDFs of decks these edits made (office-check, review round 3): a pie made a column, bar, line, area,
// scatter and stacked column chart (one series, varying colours), a two-ring doughnut, columns made rings and rings
// made columns. Each mark's colour and each legend entry here is what PowerPoint painted there: the theme's accents,
// one a point (#156082, #E97132, #196B24, #0F9ED5), except the area chart (one colour, "Sales") and the two-series
// column chart (one a series).
test("drawing: points vary in colour and the legend lists them wherever PowerPoint draws it so, by the edits' own rule (chart.ts legendByPoint); a hidden entry isn't drawn", () => {
  const ACCENTS = ["#156082", "#E97132", "#196B24", "#0F9ED5"], Q = ["1st Qtr", "2nd Qtr", "3rd Qtr", "4th Qtr"];
  let p = open("ppt-basic.pptx");
  const layout = deckInfo(p).slides[0].layout, at = deckInfo(p).slides.length, box = { x: 40, y: 40, w: 600, h: 300 };
  const made: { i: number; key: string }[] = [];
  const slide = (k: number) => { p = E.addSlide(p, layout, at + k); return deckInfo(p).slides[at + k].part; };
  const kinds: [C.ChartKind, C.Stack][] = [["col", ""], ["bar", ""], ["line", ""], ["area", ""], ["scatter", ""], ["col", "stacked"]];
  kinds.forEach(([k, st], n) => { const s = slide(n); let key: string; [p, key] = C.insertChart(p, s, "pie", box); p = C.setChartKind(p, s, key, k, st); made.push({ i: at + n, key }); });
  { const s = slide(6); let key: string; [p, key] = C.insertChart(p, s, "doughnut", box); const d = C.chartInfo(p, s, key).data; p = setData(p, s, key, { ...d, series: [d.series[0], { name: "Last year", values: d.series[0].values.map((v) => (v ?? 0) + 1) }] }); made.push({ i: at + 6, key }); }
  { const s = slide(7); let key: string; [p, key] = C.insertChart(p, s, "doughnut", box); const d = C.chartInfo(p, s, key).data; p = setData(p, s, key, { ...d, series: [d.series[0], { name: "Ring 2", values: d.series[0].values }] }); p = C.setChartKind(p, s, key, "col"); made.push({ i: at + 7, key }); }
  { const s = slide(8); let key: string; [p, key] = C.insertChart(p, s, "pie", box); made.push({ i: at + 8, key }); }
  const drawn = (q: Pkg, m: { i: number; key: string }) => (slideModel(q, m.i, true).shapes.find((x) => x.layer === 2 && x.key === m.key) as Extract<Shape, { kind: "frame" }>).chart!;
  const marks = (c: Chart) => (c.type === "area" ? c.series.map((_, j) => seriesColor(c, j)) : c.series.flatMap((s, j) => s.values.map((_, i) => pointColor(c, j, i))));
  const looks = made.map((m) => { const c = drawn(p, m); return { type: c.type, byPoint: c.byPoint, legend: legendItems(c).map((it) => `${it.name} ${it.color}`), marks: [...new Set(marks(c))] }; });
  const byPoint = (type: string, names = Q) => ({ type, byPoint: true, legend: names.map((nm, i) => `${nm} ${ACCENTS[i]}`), marks: ACCENTS });
  assert.deepEqual(looks, [
    byPoint("col"), byPoint("bar"), byPoint("line"),
    { type: "area", byPoint: false, legend: ["Sales #156082"], marks: ["#156082"] },
    byPoint("scatter"), // (its X values are the words "1st Qtr"…: PowerPoint names its points by them)
    byPoint("col"), byPoint("doughnut"),
    { type: "col", byPoint: false, legend: ["Sales #156082", "Ring 2 #E97132"], marks: ["#156082", "#E97132"] },
    byPoint("pie"),
  ]);
  // the drawing's rule is the edits': a point's legend entry hidden on the column chart stays its point's, and isn't drawn
  const col = made[0], cs = deckInfo(p).slides[col.i].part, cp = C.chartInfo(p, cs, col.key).part;
  const C_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart";
  const hid = edit(p, cp, (x) => { const lg = first(first(x, "c:chart"), "c:legend")!; lg.kids.splice(lg.kids.findIndex((k) => isX(k) && k.tag === "c:legendPos") + 1, 0, parse(`<c:legendEntry xmlns:c="${C_NS}"><c:idx val="1"/><c:delete val="1"/></c:legendEntry>`)); });
  assert.deepEqual(legendItems(drawn(hid, col)).map((it) => it.name), ["1st Qtr", "3rd Qtr", "4th Qtr"], "2nd Qtr's entry hidden");
  const d = C.chartInfo(hid, cs, col.key).data, cut = setData(hid, cs, col.key, { cats: d.cats.slice(1), rows: [1, 2, 3], series: d.series.map((x) => ({ ...x, values: x.values.slice(1) })) });
  assert.deepEqual(legendItems(drawn(cut, col)).map((it) => it.name), ["3rd Qtr", "4th Qtr"], "the first row taken away: 2nd Qtr still hidden");
  // a pie whose points don't vary (c:varyColors 0) is one colour under its series' name, as ECMA-376 §21.2.2's
  // varyColors reads (no deck this editor writes has one: PowerPoint hasn't been asked)
  const pie = made[8], flat = edit(p, C.chartInfo(p, deckInfo(p).slides[pie.i].part, pie.key).part, (x) => { deep(x, "c:varyColors")[0].attrs.val = "0"; });
  assert.deepEqual([drawn(flat, pie).byPoint, legendItems(drawn(flat, pie)).map((it) => it.name)], [false, ["Sales"]]);
});

test("drawing and editing read the series in the file's order and colour them by c:idx; a legend with every entry taken away takes no room; a doughnut's slice is painted only within its ring (review round 5)", () => {
  const drawnAt = (q: Pkg, i: number) => (slideModel(q, i, true).shapes.find((x) => x.kind === "frame" && x.what === "chart") as Extract<Shape, { kind: "frame" }>).chart!;
  // PowerPoint's own re-save of a deck these edits made (chart-new-ppt.pptx, slide 7): series idx 0, 1, 3 with no fill
  // of their own, which its PDF painted accent 1, 2 and 4: by c:idx, not by place (accent 3) nor by c:order (0, 1, 2)
  const pp = open("chart-new-ppt.pptx"), stacked = drawnAt(pp, 6);
  assert.deepEqual([stacked.series.map((x) => x.idx), stacked.series.map((_, j) => seriesColor(stacked, j))], [[0, 1, 3], ["#156082", "#E97132", "#0F9ED5"]]);
  // a column chart whose first series in the file comes second by c:order: Office draws, stacks and lists them in the
  // file's order (c:order moves only a series a filter hid), so legend entry 0 is the file's first, for the drawing
  // and the edits alike
  let p = open("ppt-basic.pptx");
  const s = deckInfo(p).slides[0].part;
  let key: string; [p, key] = C.insertChart(p, s, "col", { x: 40, y: 40, w: 600, h: 300 });
  const cp = C.chartInfo(p, s, key).part, C_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart";
  p = edit(p, cp, (x) => {
    const [a, b] = deep(x, "c:ser");
    first(a, "c:order")!.attrs.val = "1"; first(b, "c:order")!.attrs.val = "0";
    for (const sr of deep(x, "c:ser")) sr.kids = sr.kids.filter((k) => !isX(k) || k.tag !== "c:spPr"); // (no fill of their own)
    const lg = first(first(x, "c:chart"), "c:legend")!; lg.kids.splice(lg.kids.findIndex((k) => isX(k) && k.tag === "c:legendPos") + 1, 0, parse(`<c:legendEntry xmlns:c="${C_NS}"><c:idx val="0"/><c:delete val="1"/></c:legendEntry>`));
  });
  ok(p, "series out of c:order");
  const c0 = drawnAt(p, 0);
  assert.deepEqual(c0.series.map((x) => x.name), ["Series 1", "Series 2", "Series 3"], "drawn in the file's order");
  assert.deepEqual(legendItems(c0).map((it) => `${it.name} ${it.color}`), ["Series 2 #E97132", "Series 3 #196B24"], "entry 0, the file's first, hidden; each by its idx's accent");
  const entries = (q: Pkg) => deep(first(first(xmlOf(q, cp)!, "c:chart"), "c:legend"), "c:legendEntry").map((e) => `${first(e, "c:idx")?.attrs.val}:${first(e, "c:delete") ? "hidden" : "shown"}`);
  const d = C.chartInfo(p, s, key).data;
  // the file's second series taken away: Series 1's entry stays the first; Series 1 taken away: its entry goes
  const noB = setData(p, s, key, { ...d, series: [d.series[0], d.series[2]] });
  assert.deepEqual([entries(noB), legendItems(drawnAt(noB, 0)).map((it) => it.name)], [["0:hidden"], ["Series 3"]]);
  const noA = setData(p, s, key, { ...d, series: [d.series[1], d.series[2]] });
  assert.deepEqual([entries(noA), legendItems(drawnAt(noA, 0)).map((it) => it.name)], [[], ["Series 2", "Series 3"]]);
  // every entry taken away: no legend, no room taken (it took -Infinity and the chart drew nothing)
  const none = edit(p, cp, (x) => { const lg = first(first(x, "c:chart"), "c:legend")!; for (const i of [1, 2]) lg.kids.splice(1, 0, parse(`<c:legendEntry xmlns:c="${C_NS}"><c:idx val="${i}"/><c:delete val="1"/></c:legendEntry>`)); });
  assert.deepEqual(legendBox(drawnAt(none, 0), 600, 10), { items: [], pos: null, side: false, w: 0, h: 0 });
  const box = legendBox(c0, 600, 10);
  assert.ok(box.pos === "b" && box.w === 0 && Number.isFinite(box.h) && box.h > 0, "a legend with entries takes its room");
  // a doughnut ring's slice: its outer arc, then its inner arc back (never a disc over the ring inside it); a whole
  // ring, two circles filled even-odd; a pie's slice from the centre
  const ring = sectorPath(100, 100, 20, 40, -Math.PI / 2, 0);
  assert.match(ring.d, /^M[^MLZ]+A40 40 0 0 1 [^MLZ]+L[^MLZ]+A20 20 0 0 0 [^MLZ]+Z$/);
  assert.equal(ring.evenOdd, false);
  const whole = sectorPath(100, 100, 20, 40, -Math.PI / 2, 1.5 * Math.PI);
  assert.deepEqual([whole.evenOdd, (whole.d.match(/M/g) ?? []).length, /A40 40/.test(whole.d) && /A20 20/.test(whole.d)], [true, 2, true]);
  assert.match(sectorPath(100, 100, 0, 40, 0, 1).d, /^M100 100L/);
});

test("the chart area and the plot area are drawn from their own c:spPr: solid, gradient and theme colours as a shape's are; none, or no c:spPr, see-through, as PowerPoint draws them (review round 6)", () => {
  const drawnAll = (q: Pkg) => deckInfo(q).slides.flatMap((_, i) => slideModel(q, i, true).shapes.filter((x) => x.kind === "frame" && x.what === "chart").map((x) => (x as Extract<Shape, { kind: "frame" }>).chart!));
  // PowerPoint's own re-saves: chart-new-ppt's charts have no c:spPr on the chart or its plot area, chart-edits-ppt's a
  // fill of none; PowerPoint's PDFs of both paint neither (the chart's frame is only a clip there, never filled or
  // stroked), so the slide shows through a doughnut's hole
  for (const f of ["chart-new-ppt.pptx", "chart-edits-ppt.pptx"]) for (const c of drawnAll(open(f))) assert.deepEqual([c.area, c.plotArea], [{ fill: null, line: null }, { fill: null, line: null }], `${f}: see-through`);
  // Excel's own chart area (white from the theme, a light grey outline) and a gradient behind the plot
  let p = open("ppt-basic.pptx");
  const s = deckInfo(p).slides[0].part;
  let key: string; [p, key] = C.insertChart(p, s, "col", { x: 40, y: 40, w: 600, h: 300 });
  const cp = C.chartInfo(p, s, key).part, NS = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`;
  p = edit(p, cp, (x) => {
    put(x, parse(`<c:spPr ${NS}><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="15000"/><a:lumOff val="85000"/></a:schemeClr></a:solidFill><a:round/></a:ln><a:effectLst/></c:spPr>`), ["c:date1904", "c:lang", "c:roundedCorners", "c:AlternateContent", "c:style", "c:clrMapOvr", "c:pivotSource", "c:protection", "c:chart", "c:spPr", "c:txPr", "c:externalData", "c:printSettings", "c:userShapes", "c:extLst"]);
    const plot = first(first(x, "c:chart"), "c:plotArea")!;
    put(plot, parse(`<c:spPr ${NS}><a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="accent1"/></a:gs><a:gs pos="100000"><a:schemeClr val="accent2"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill></c:spPr>`), ["c:layout", "c:barChart", "c:catAx", "c:valAx", "c:dTable", "c:spPr", "c:extLst"]);
  });
  ok(p, "a chart area and a plot area of their own");
  const c = drawnAll(p)[0];
  assert.deepEqual([c.area.fill, c.area.line?.color, c.area.line?.width], [{ kind: "solid", color: "#ffffff" }, "#d9d9d9", 0.75]);
  assert.deepEqual(c.plotArea, { fill: { kind: "grad", stops: [{ pos: 0, color: "#156082" }, { pos: 1, color: "#e97132" }], angle: 90, radial: false }, line: null });
  // a fill of none, an outline of none: nothing
  const none = edit(p, cp, (x) => { for (const sp of [first(x, "c:spPr")!, first(first(first(x, "c:chart"), "c:plotArea"), "c:spPr")!]) sp.kids = [parse(`<a:noFill xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/>`), parse(`<a:ln xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:noFill/></a:ln>`)]; });
  assert.deepEqual([drawnAll(none)[0].area, drawnAll(none)[0].plotArea], [{ fill: null, line: null }, { fill: null, line: null }]);
});

test("text, gridlines and axis lines in the chart's own colours, else its style part's, else the black PowerPoint draws a chart of no style in", () => {
  const drawnAll = (q: Pkg) => deckInfo(q).slides.flatMap((_, i) => slideModel(q, i, true).shapes.filter((x) => x.kind === "frame" && x.what === "chart").map((x) => (x as Extract<Shape, { kind: "frame" }>).chart!));
  const black = { color: "#000000", width: 1 };
  // the charts these edits put in have no c:style and no colours of their own, and PowerPoint's PDF of them (office-check)
  // strokes their gridlines and both axes black, 1 pt, and writes their words black; its re-save (chart-new-ppt) gives
  // them c:style 2, the same
  for (const c of drawnAll(open("chart-new-ppt.pptx"))) {
    const axes = c.type !== "pie" && c.type !== "doughnut";
    assert.deepEqual([c.lines, c.colors], [axes ? { grid: black, catAx: black, valAx: black } : { grid: null, catAx: null, valAx: null }, { title: "#000000", axis: "#000000", legend: "#000000" }], `${c.type}: as PowerPoint draws it`);
  }
  // pptxgenjs's own: #888888 gridlines and axes, a point wide, black words (PowerPoint's PDF of chart-edits draws them so)
  const ge = drawnAll(open("chart-edits-ppt.pptx"))[0], grey = { color: "#888888", width: 1 };
  assert.deepEqual([ge.lines, ge.colors.axis], [{ grid: grey, catAx: grey, valAx: grey }, "#000000"]);
  // a chart with a style part (cs:chartStyle, as Office 2013 and later write one): its entries are the defaults: light
  // grey gridlines and category axis, no value axis line, dark grey words
  let p = open("ppt-basic.pptx");
  const s = deckInfo(p).slides[0].part;
  let key: string; [p, key] = C.insertChart(p, s, "col", { x: 40, y: 40, w: 600, h: 300 });
  const cp = C.chartInfo(p, s, key).part, CS = "http://schemas.microsoft.com/office/drawing/2012/chartStyle", A = "http://schemas.openxmlformats.org/drawingml/2006/main";
  const grey85 = `<a:schemeClr val="tx1"><a:lumMod val="15000"/><a:lumOff val="85000"/></a:schemeClr>`, grey65 = `<a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr>`;
  const entry = (tag: string, line: string) => `<cs:${tag}><cs:lnRef idx="0"/><cs:fillRef idx="0"/><cs:effectRef idx="0"/><cs:fontRef idx="minor">${grey65}</cs:fontRef>${line ? `<cs:spPr>${line}</cs:spPr>` : ""}</cs:${tag}>`;
  const style = parse(`<cs:chartStyle xmlns:cs="${CS}" xmlns:a="${A}" id="201">${entry("categoryAxis", `<a:ln w="9525"><a:solidFill>${grey85}</a:solidFill></a:ln>`)}${entry("gridlineMajor", `<a:ln w="9525"><a:solidFill>${grey85}</a:solidFill></a:ln>`)}${entry("legend", "")}${entry("title", "")}${entry("valueAxis", `<a:ln><a:noFill/></a:ln>`)}</cs:chartStyle>`);
  p = withParts(p, { "ppt/charts/style1.xml": style });
  [p] = addRel(p, cp, "http://schemas.microsoft.com/office/2011/relationships/chartStyle", "ppt/charts/style1.xml");
  p = setOverride(p, "ppt/charts/style1.xml", "application/vnd.ms-office.chartstyle+xml");
  const lt = { color: "#d9d9d9", width: 0.75 };
  assert.deepEqual([drawnAll(p)[0].lines, drawnAll(p)[0].colors], [{ grid: lt, catAx: lt, valAx: null }, { title: "#595959", axis: "#595959", legend: "#595959" }], "the style part's defaults");
  // the chart's own words and lines win over its style's: a red text property for the chart, gridlines of none
  const own = edit(p, cp, (x) => {
    put(x, parse(`<c:txPr xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="${A}"><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`), ["c:date1904", "c:lang", "c:roundedCorners", "c:AlternateContent", "c:style", "c:clrMapOvr", "c:pivotSource", "c:protection", "c:chart", "c:spPr", "c:txPr", "c:externalData", "c:printSettings", "c:userShapes", "c:extLst"]);
    const g = first(deep(x, "c:valAx")[0], "c:majorGridlines")!; g.kids = [parse(`<c:spPr xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="${A}"><a:ln><a:noFill/></a:ln></c:spPr>`)];
  });
  assert.deepEqual([drawnAll(own)[0].lines.grid, drawnAll(own)[0].colors], [null, { title: "#ff0000", axis: "#ff0000", legend: "#ff0000" }]);
  ok(own, "a chart with a style part and colours of its own");
});

test("a chart's own theme and colour map, a picture fill's transparency, rounded corners (review round 7)", () => {
  const drawnAll = (q: Pkg) => deckInfo(q).slides.flatMap((_, i) => slideModel(q, i, true).shapes.filter((x) => x.kind === "frame" && x.what === "chart").map((x) => (x as Extract<Shape, { kind: "frame" }>).chart!));
  const A = "http://schemas.openxmlformats.org/drawingml/2006/main", NS = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="${A}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
  const SPACE = ["c:date1904", "c:lang", "c:roundedCorners", "c:AlternateContent", "c:style", "c:clrMapOvr", "c:pivotSource", "c:protection", "c:chart", "c:spPr", "c:txPr", "c:externalData", "c:printSettings", "c:userShapes", "c:extLst"];
  // rounded corners as the file says: PowerPoint's re-saves keep 0 (chart-new-ppt) and 1 (chart-edits-ppt, from
  // pptxgenjs) as they came; with no c:roundedCorners, rounded (ECMA-376's default)
  assert.deepEqual([drawnAll(open("chart-new-ppt.pptx"))[0].rounded, drawnAll(open("chart-edits-ppt.pptx"))[0].rounded], [false, true]);
  let p = open("ppt-basic.pptx");
  const s = deckInfo(p).slides[0].part;
  let key: string; [p, key] = C.insertChart(p, s, "col", { x: 40, y: 40, w: 600, h: 300 });
  const cp = C.chartInfo(p, s, key).part;
  assert.equal(drawnAll(edit(p, cp, (x) => { x.kids = x.kids.filter((k) => !isX(k) || k.tag !== "c:roundedCorners"); }))[0].rounded, true, "none: rounded");
  // a theme override (a chart pasted with its source formatting): its colours, not the slide's, for theme colours and
  // the series with none of their own; its colour map too (bg1 as dk1)
  const scheme = ["dk1:111111", "lt1:EEEEEE", "dk2:222222", "lt2:DDDDDD", "accent1:FF0000", "accent2:00AA00", "accent3:0000FF", "accent4:AAAA00", "accent5:00AAAA", "accent6:AA00AA", "hlink:0000EE", "folHlink:551A8B"].map((kv) => { const [k, v] = kv.split(":"); return `<a:${k}><a:srgbClr val="${v}"/></a:${k}>`; }).join("");
  p = withParts(p, { "ppt/theme/themeOverride1.xml": parse(`<a:themeOverride xmlns:a="${A}"><a:clrScheme name="Pasted">${scheme}</a:clrScheme></a:themeOverride>`) });
  [p] = addRel(p, cp, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/themeOverride", "ppt/theme/themeOverride1.xml");
  p = setOverride(p, "ppt/theme/themeOverride1.xml", "application/vnd.openxmlformats-officedocument.themeOverride+xml");
  p = edit(p, cp, (x) => {
    for (const sr of deep(x, "c:ser")) sr.kids = sr.kids.filter((k) => !isX(k) || k.tag !== "c:spPr");
    put(x, parse(`<c:clrMapOvr ${NS} bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`), SPACE);
    put(x, parse(`<c:spPr ${NS}><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></c:spPr>`), SPACE);
  });
  ok(p, "a chart with a theme override and a colour map of its own");
  const c = drawnAll(p)[0];
  assert.deepEqual([c.series.map((_, j) => seriesColor(c, j)), c.area.fill], [["#FF0000", "#00AA00", "#0000FF"], { kind: "solid", color: "#111111" }], "the override's accents; bg1 its dk1");
  // the edits keep the chart's own colour elements as they are, so a theme colour still means the chart's theme
  const own = edit(p, cp, (x) => { put(deep(x, "c:ser")[0], parse(`<c:spPr ${NS}><a:solidFill><a:schemeClr val="accent3"/></a:solidFill></c:spPr>`), ["c:idx", "c:order", "c:tx", "c:spPr", "c:invertIfNegative"]); });
  const line = drawnAll(C.setChartKind(own, s, key, "line"))[0];
  assert.equal(line.series[0].line ?? line.series[0].color, "#0000ff", "accent3 of the chart's theme, through a type change");
  // a picture filling the chart area, 40% of it showing (a:alphaModFix)
  let q = own, rid: string;
  [q, rid] = addRel(q, cp, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", "ppt/media/image1.png");
  q = edit(q, cp, (x) => { put(x, parse(`<c:spPr ${NS}><a:blipFill><a:blip r:embed="${rid}"><a:alphaModFix amt="40000"/></a:blip><a:stretch><a:fillRect/></a:stretch></a:blipFill></c:spPr>`), SPACE); });
  ok(q, "a picture behind the chart");
  assert.deepEqual(drawnAll(q)[0].area.fill, { kind: "img", part: "ppt/media/image1.png", tile: false, crop: { l: 0, t: 0, r: 0, b: 0 }, duo: null, alpha: 0.4 });
});

test("a trendline's legend entry is kept after the points' entries too: a one-series area chart that varies, its trendline's entry hidden, made a column chart and given a series, keeps it hidden (review round 4)", () => {
  let p = open("ppt-basic.pptx");
  const s = deckInfo(p).slides[0].part;
  let key: string; [p, key] = C.insertChart(p, s, "pie", { x: 40, y: 40, w: 600, h: 300 });
  p = C.setChartKind(p, s, key, "area");
  const cp = C.chartInfo(p, s, key).part, C_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart";
  // (an area chart lists its series even when it varies: the series is entry 0, its trendline entry 1)
  p = edit(p, cp, (x) => {
    put(deep(x, "c:ser")[0], parse(`<c:trendline xmlns:c="${C_NS}"><c:trendlineType val="linear"/><c:dispRSqr val="0"/><c:dispEq val="0"/></c:trendline>`), ["c:idx", "c:order", "c:tx", "c:spPr", "c:pictureOptions", "c:dPt", "c:dLbls", "c:trendline", "c:errBars", "c:cat", "c:val", "c:extLst"]);
    const lg = first(first(x, "c:chart"), "c:legend")!; lg.kids.splice(lg.kids.findIndex((k) => isX(k) && k.tag === "c:legendPos") + 1, 0, parse(`<c:legendEntry xmlns:c="${C_NS}"><c:idx val="1"/><c:delete val="1"/></c:legendEntry>`));
  });
  ok(p, "the area chart with its trendline");
  const entries = (q: Pkg) => deep(first(first(xmlOf(q, cp)!, "c:chart"), "c:legend"), "c:legendEntry").map((e) => `${first(e, "c:idx")?.attrs.val}:${first(e, "c:delete") ? "hidden" : "shown"}`);
  // a column chart of one series that varies lists its four points, then the trendline: entry 4
  const col = C.setChartKind(p, s, key, "col");
  assert.equal(deep(xmlOf(col, cp)!, "c:trendline").length, 1, "the trendline kept");
  assert.deepEqual(entries(col), ["4:hidden"], "the trendline's entry, after the four points'");
  ok(col, "made a column chart");
  // a second series: the legend lists the series, then the trendline: entry 2
  const d = C.chartInfo(col, s, key).data, two = setData(col, s, key, { ...d, series: [...d.series, { name: "More", values: [1, 2, 3, 4] }] });
  assert.deepEqual(entries(two), ["2:hidden"], "after the two series' entries");
  // and back: one series again, the points first
  const back = setData(two, s, key, { ...C.chartInfo(two, s, key).data, series: [C.chartInfo(two, s, key).data.series[0]] });
  assert.deepEqual(entries(back), ["4:hidden"]);
  ok(back, "back to one series");
});

test("PowerPoint opens what the chart edits write and keeps it: its re-save reads as the edits wrote, chart for chart", () => {
  for (const [made, fixture] of [[editedGen(), "chart-edits-ppt.pptx"], [newCharts(), "chart-new-ppt.pptx"]] as const) {
    ok(made, fixture);
    const ppt = open(fixture), want = allCharts(made), got = allCharts(ppt);
    assert.ok(want.length >= 4, `${fixture}: ${want.length} charts`);
    assert.deepEqual(got, want, `${fixture}: PowerPoint's re-save holds what was written`);
    // its workbooks too: PowerPoint keeps them as they were written (their cells what the caches say)
    for (const [i, s] of deckInfo(ppt).slides.entries()) for (const k of chartKeys(ppt, i)) cachesHold(ppt, C.chartInfo(ppt, s.part, k).part, fixture);
  }
});

// ── The data-only gate review: what an edit writes is what was typed ──────────────────────
/** gen's column chart with its workbook's first sheet changed by `fn` (cells set by A1 address). */
const genWith = (cells: [string, Cell | undefined][], names: Name[] = []) => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part, wb = wbOf(p0, cp);
  const b0 = readPackage(bytesOf(p0, wb)!).book, e = editor(b0.sheets[0]);
  for (const [a, c] of cells) { const q = C.parseRef(`Sheet1!${a}`)!; e.set(q.r1, q.c1, c); }
  const book = withSheet(b0, 0, e.done());
  return { p: withParts(p0, { [wb]: writePackage(names.length ? { ...book, names: [...(book.names ?? []), ...names] } : book, "test") }), part, key: keys[0], cp, wb };
};
/** A cell as the workbook's sheet part writes it, byte for byte. */
const cellXml = (p: Pkg, wb: string, a1: string) => { const s = strFromU8(unzipSync(bytesOf(p, wb)!)["xl/worksheets/sheet1.xml"]); return new RegExp(`<c r="${a1}"(?:\\s[^>]*?)?(?:/>|>[\\s\\S]*?</c>)`).exec(s)?.[0] ?? null; };
const rawCell = (p: Pkg, wb: string, a1: string) => { const q = C.parseRef(`Sheet1!${a1}`)!; return getCell(readPackage(bytesOf(p, wb)!).book.sheets[0], q.r1, q.c1); };

/** Custom error bars (c:errBars of errValType cust) on a series: plus and minus, each a reference or values of its own. */
const errBars = (plus: X, minus: X) => el("c:errBars", {}, [el("c:errBarType", { val: "both" }), el("c:errValType", { val: "cust" }), el("c:noEndCap", { val: 0 }), el("c:plus", {}, [plus]), el("c:minus", {}, [minus])]);
const numPts = (vals: (number | null)[]) => [el("c:formatCode", {}, ["General"]), el("c:ptCount", { val: vals.length }), ...vals.flatMap((x, i) => (x === null ? [] : [el("c:pt", { idx: i }, [el("c:v", {}, [String(x)])])]))];
const numLit = (vals: (number | null)[]) => el("c:numLit", {}, numPts(vals));
const numRef = (f: string, vals: (number | null)[]) => el("c:numRef", {}, [el("c:f", {}, [f]), el("c:numCache", {}, numPts(vals))]);
/** Each series' error bars as the chart part has them: plus and minus, a reference (or null) and their points. */
const barsOf = (p: Pkg, cp: string) => deep(first(xmlOf(p, cp)!, "c:chart"), "c:ser").map((s) => ["c:plus", "c:minus"].map((t) => {
  const e = first(first(s, "c:errBars"), t)!, ref = first(e, "c:numRef"), src = ref ? first(ref, "c:numCache") : first(e, "c:numLit");
  return { f: ref ? textIn(first(ref, "c:f")) : null, n: Number(first(src, "c:ptCount")?.attrs.val), pts: every(src, "c:pt").map((pt) => `${pt.attrs.idx}:${textIn(first(pt, "c:v"))}`) };
}));

test("data: custom error bars follow their rows as values do: a row taken away takes its own, a row added has none (data review, 2 and 5)", () => {
  // 2025's plus and minus both Sheet1!E2:E5; 2026's plus values of its own, its minus Sheet1!F2:F5
  const g = genWith([1, 2, 3, 4].flatMap((x, i): [string, Cell][] => [[`E${i + 2}`, { v: x }], [`F${i + 2}`, { v: x * 10 }]]));
  const p = edit(g.p, g.cp, (x) => {
    const [s0, s1] = deep(first(x, "c:chart"), "c:ser");
    put(s0, errBars(numRef("Sheet1!$E$2:$E$5", [1, 2, 3, 4]), numRef("Sheet1!$E$2:$E$5", [1, 2, 3, 4])), SER_ORDER.bar);
    put(s1, errBars(numLit([0.5, 0.6, 0.7, 0.8]), numRef("Sheet1!$F$2:$F$5", [10, 20, 30, 40])), SER_ORDER.bar);
  });
  noNew(g.p, p, g.cp, "error bars put in");
  const { part, key, cp, wb } = g, info = C.chartInfo(p, part, key);
  // Q1 taken away: Q2's error bars are Q2's (never Q1's), the cells under them moved up with the values'
  const q = setData(p, part, key, { cats: info.data.cats.slice(1), rows: [1, 2, 3], series: info.data.series.map((s) => ({ ...s, values: s.values.slice(1) })) });
  assert.deepEqual(barsOf(q, cp), [
    [{ f: "Sheet1!$E$2:$E$4", n: 3, pts: ["0:2", "1:3", "2:4"] }, { f: "Sheet1!$E$2:$E$4", n: 3, pts: ["0:2", "1:3", "2:4"] }],
    [{ f: null, n: 3, pts: ["0:0.6", "1:0.7", "2:0.8"] }, { f: "Sheet1!$F$2:$F$4", n: 3, pts: ["0:20", "1:30", "2:40"] }],
  ]);
  assert.deepEqual(["E5", "F5"].map((a) => rawCell(q, wb, a)?.v ?? null), [null, null], "the cells a row taken away left emptied");
  cachesHold(q, cp, "a row taken away"); noNew(g.p, q, cp, "a row taken away"); ok(q, "a row taken away");
  // a row added: the references grow into the empty cells, the new row with no error bar of its own
  const i2 = C.chartInfo(q, part, key);
  const r = setData(q, part, key, { cats: [...i2.data.cats, "Q5"], series: i2.data.series.map((s, j) => ({ ...s, values: [...s.values, 5 + j] })) });
  assert.deepEqual(barsOf(r, cp), [
    [{ f: "Sheet1!$E$2:$E$5", n: 4, pts: ["0:2", "1:3", "2:4"] }, { f: "Sheet1!$E$2:$E$5", n: 4, pts: ["0:2", "1:3", "2:4"] }],
    [{ f: null, n: 4, pts: ["0:0.6", "1:0.7", "2:0.8"] }, { f: "Sheet1!$F$2:$F$5", n: 4, pts: ["0:20", "1:30", "2:40"] }],
  ]);
  cachesHold(r, cp, "a row added"); ok(r, "a row added");
  // in one edit: Q1 taken away and a blank row added (the cells the row taken away emptied are free for it: review 5)
  const s = setData(p, part, key, { cats: [...info.data.cats.slice(1), ""], rows: [1, 2, 3, null], series: info.data.series.map((x) => ({ ...x, values: [...x.values.slice(1), null] })) });
  assert.deepEqual(barsOf(s, cp)[0][0], { f: "Sheet1!$E$2:$E$5", n: 4, pts: ["0:2", "1:3", "2:4"] });
  assert.deepEqual(C.chartInfo(s, part, key).data.cats, ["Q2", "Q3", "Q4", ""]);
  assert.deepEqual(["A5", "B5", "C5", "E5"].map((a) => rawCell(s, wb, a)?.v ?? null), [null, null, null, null], "the blank row's cells empty");
  cachesHold(s, cp, "a row taken away and a blank one added"); ok(s, "a row taken away and a blank one added");
  // a series taken away keeps its cells; one whose error bars name cells another source of its can't follow refuses rows
  const t = setData(p, part, key, { ...info.data, series: [info.data.series[1]] });
  assert.deepEqual(["E2", "E5"].map((a) => rawCell(t, wb, a)?.v), [1, 4]);
});

test("data: a remove then a blank row added, without error bars: the row's cells the removal emptied take the new row (data review, 5)", () => {
  const { p, part, keys } = gen(), info = C.chartInfo(p, part, keys[0]), cp = info.part, wb = wbOf(p, cp);
  const q = setData(p, part, keys[0], { cats: [...info.data.cats.filter((_, i) => i !== 1), ""], rows: [0, 2, 3, null], series: info.data.series.map((s) => ({ ...s, values: [...s.values.filter((_, i) => i !== 1), null] })) });
  assert.deepEqual(dataOf(C.chartInfo(q, part, keys[0]).data), { cats: ["Q1", "Q3", "Q4", ""], series: [["2025", [12, 15, 22, null]], ["2026", [14, 19, 27, null]]] });
  assert.ok(refs(q, cp).filter((f) => !/\$1$/.test(f)).every((f) => /\$5$/.test(f)), "the categories and both series still reach row 5");
  assert.equal(rawCell(q, wb, "B5")?.v ?? null, null);
  cachesHold(q, cp, "removed then added"); ok(q, "removed then added");
});

/** gen's column chart with its second series moved into a group of its own: a line chart on the same axes, or a scatter
 *  chart (X and Y, the X the categories' cells) on two value axes of its own, as a column-and-scatter combination is. */
function combo(kind: "line" | "scatter") {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part;
  const p = edit(p0, cp, (x) => {
    const plot = first(first(x, "c:chart"), "c:plotArea")!, bar = first(plot, "c:barChart")!, s = every(bar, "c:ser")[1], ids = every(bar, "c:axId").map((a) => a.attrs.val);
    bar.kids = bar.kids.filter((k) => k !== s);
    const order = SER_ORDER[kind], tag = (t: string) => (kind === "scatter" && t === "c:cat" ? "c:xVal" : kind === "scatter" && t === "c:val" ? "c:yVal" : t);
    const ser = el("c:ser", {}, []);
    for (const k of elsOf(s)) if (order.includes(tag(k.tag))) put(ser, { ...k, tag: tag(k.tag) }, order);
    put(ser, el("c:marker", {}, [el("c:symbol", { val: kind === "line" ? "none" : "circle" })]), order);
    put(ser, el("c:smooth", { val: 0 }), order);
    const g = kind === "line"
      ? el("c:lineChart", {}, [el("c:grouping", { val: "standard" }), el("c:varyColors", { val: 0 }), ser, el("c:marker", { val: 1 }), ...ids.map((id) => el("c:axId", { val: id }))])
      : el("c:scatterChart", {}, [el("c:scatterStyle", { val: "lineMarker" }), el("c:varyColors", { val: 0 }), ser, el("c:axId", { val: 9001 }), el("c:axId", { val: 9002 })]);
    plot.kids.splice(plot.kids.indexOf(bar) + 1, 0, g);
    if (kind === "scatter") {
      const ax = (id: number, cross: number, pos: string) => el("c:valAx", {}, [el("c:axId", { val: id }), el("c:scaling", {}, [el("c:orientation", { val: "minMax" })]), el("c:delete", { val: 0 }), el("c:axPos", { val: pos }), el("c:crossAx", { val: cross }), el("c:crosses", { val: "max" }), el("c:crossBetween", { val: "midCat" })]);
      const last = plot.kids.reduce((at, k, i) => (isX(k) && AXES.includes(k.tag) ? i : at), -1);
      plot.kids.splice(last + 1, 0, ax(9001, 9002, "t"), ax(9002, 9001, "r"));
    }
  });
  return { p0, p, part, key: keys[0], cp };
}
/** Each series' group and the tags it holds its categories (X) and values (Y) under. */
const tagsOf = (p: Pkg, cp: string) => elsOf(first(first(xmlOf(p, cp)!, "c:chart"), "c:plotArea")).filter((g) => /Chart$/.test(g.tag)).flatMap((g) => every(g, "c:ser").map((s) => `${g.tag}: ${elsOf(s).filter((k) => /^c:(cat|val|xVal|yVal)$/.test(k.tag)).map((k) => k.tag).join(" ")}`));

test("data: in a combination each series keeps its own group's terms: a column series its categories and values, a line's the same, a scatter series its X and Y (data review, 3)", () => {
  for (const kind of ["line", "scatter"] as const) {
    const { p0, p, part, key, cp } = combo(kind), other = kind === "line" ? "c:lineChart: c:cat c:val" : "c:scatterChart: c:xVal c:yVal";
    noNew(p0, p, cp, `${kind}: the combination made`);
    assert.deepEqual(tagsOf(p, cp), ["c:barChart: c:cat c:val", other]);
    const info = C.chartInfo(p, part, key);
    assert.deepEqual(dataOf(info.data), dataOf(C.chartInfo(p0, part, key).data), `${kind}: read as the column chart was`);
    // a value in each; a row taken away; a row added; a series added (beside the last: in its group, in its terms)
    const steps: [string, (d: C.ChartData) => C.ChartData][] = [
      ["values", (d) => ({ ...d, series: d.series.map((s, j) => ({ ...s, values: s.values.map((x, i) => (i === 1 ? 50 + j : x)) })) })],
      ["a row taken away", (d) => ({ cats: d.cats.slice(1), rows: d.cats.slice(1).map((_, i) => i + 1), series: d.series.map((s) => ({ ...s, values: s.values.slice(1) })) })],
      ["a row added", (d) => ({ cats: [...d.cats, "Q5"], series: d.series.map((s) => ({ ...s, values: [...s.values, 9] })) })],
      ["a series added", (d) => ({ ...d, series: [...d.series, { name: "2027", values: d.cats.map((_, i) => i + 1) }] })],
    ];
    let q = p;
    for (const [what, f] of steps) {
      const d = f(C.chartInfo(q, part, key).data), w = `${kind}, ${what}`;
      q = setData(q, part, key, d);
      assert.deepEqual(dataOf(C.chartInfo(q, part, key).data), dataOf(d), `${w}: read back as put in`);
      noNew(p0, q, cp, w); cachesHold(q, cp, w); ok(q, w);
    }
    assert.deepEqual(tagsOf(q, cp), ["c:barChart: c:cat c:val", other, other], `${kind}: each series in its own group's terms`);
  }
});

test("data: an untouched #N/A among a scatter chart's X values never stops another edit; only what's typed is checked (data review, 4)", () => {
  const g = genWith([["A2", { v: 1 }], ["A3", { v: 2.5 }], ["A4", { v: "#N/A", e: 1 }], ["A5", { v: 4 }]]);
  let p = C.setChartKind(g.p, g.part, g.key, "scatter");
  // its X values a number reference (a scatter chart's X are numbers)
  p = edit(p, g.cp, (x) => { for (const xv of deep(x, "c:xVal")) { const f = textIn(deep(xv, "c:f")[0]); xv.kids = [el("c:numRef", {}, [el("c:f", {}, [f]), el("c:numCache", {}, numPts([1, 2.5, null, 4]))])]; } });
  p = edit(p, g.cp, (x) => { for (const c of deep(x, "c:numCache").filter((c) => every(c, "c:pt").length === 3 && first(c, "c:ptCount")?.attrs.val === "4")) c.kids.splice(c.kids.findIndex((k) => isX(k) && k.tag === "c:pt" && k.attrs.idx === "3"), 0, el("c:pt", { idx: 2 }, [el("c:v", {}, ["#N/A"])])); });
  const info = C.chartInfo(p, g.part, g.key);
  assert.equal(info.numericCats, true);
  const q = C.setChartData(p, g.part, g.key, gridData(info, typeCell(info, gridOf(info), 0, 1, "33")) as C.ChartData);
  assert.deepEqual([rawCell(q, g.wb, "B3")?.v, rawCell(q, g.wb, "A4")?.v, rawCell(q, g.wb, "A4")?.e], [33, "#N/A", 1], "the value typed, the #N/A as it was");
  ok(q, "a value typed beside an #N/A X");
  // a row added: its X is typed, and checked
  const added = gridData(info, typeCat(info, { ...gridOf(info), cats: [...info.data.cats, "x"], catDirty: [false, false, false, false, false], rowFrom: [0, 1, 2, 3, null], series: gridOf(info).series.map((s) => ({ ...s, values: [...s.values, "1"], dirty: [...s.dirty, false] })) }, 4, "x"));
  assert.equal(added, "“x” isn't a number. This scatter chart's X values are numbers.");
  assert.throws(() => C.setChartData(p, g.part, g.key, { ...info.data, cats: [info.data.cats[0], "words", ...info.data.cats.slice(2)], typed: { cats: [1], names: [], values: [] } }), /X values are numbers\.$/);
  // a number typed over the #N/A goes in its cell
  const r = C.setChartData(p, g.part, g.key, gridData(info, typeCat(info, gridOf(info), 2, "3")) as C.ChartData);
  assert.deepEqual([rawCell(r, g.wb, "A4")?.v, rawCell(r, g.wb, "A4")?.f], [3, undefined]);
  ok(r, "a number typed over the #N/A");
});

test("the panel's other controls send only what the owner changed, as typed: moving the legend leaves a title of \"Revenue\" and an empty line, and an axis title of spaces, as they were (data review, 6)", () => {
  const { p: p0, part, keys } = gen(), k = keys[0];
  const p = C.setAxisTitle(C.setAxisTitle(C.setChartTitle(p0, part, k, "Revenue\n"), part, k, "cat", "  "), part, k, "val", "Units\n\n");
  const info = C.chartInfo(p, part, k), cp = info.part;
  assert.deepEqual([info.title, info.axes], ["Revenue\n", { cat: "  ", val: "Units\n\n" }], "each read with its own line ends and spaces");
  const c0 = controlsOf(info), titles = (q: Pkg) => deep(xmlOf(q, cp)!, "c:title").map(writeEl);
  assert.deepEqual(controlChanges(info, c0), {}, "nothing changed: nothing sent");
  const ch = controlChanges(info, { ...c0, legend: "t" });
  assert.deepEqual(ch, { legend: "t" });
  const q = C.applyChartChange(p, part, k, ch);
  assert.deepEqual(titles(q), titles(p), "every title as it was, byte for byte");
  // what's typed goes as typed: spaces and line ends kept, an axis title emptied none
  const ch2 = controlChanges(info, { ...c0, title: "  Sales  \n", cat: "" });
  assert.deepEqual(ch2, { title: "  Sales  \n", axes: { cat: null } });
  const i2 = C.chartInfo(C.applyChartChange(p, part, k, ch2), part, k);
  assert.deepEqual([i2.title, i2.axes], ["  Sales  \n", { cat: null, val: "Units\n\n" }]);
  // the tick and the words as they opened: no change; the tick off: the title taken away
  assert.deepEqual(controlChanges(info, { ...c0, title: "Revenue\n", hasTitle: true }), {});
  assert.deepEqual(controlChanges(info, { ...c0, hasTitle: false }), { title: null });
  // a chart with no title: its tick on with the words the panel offers is a title of those words
  const none = C.chartInfo(C.setChartTitle(p0, part, k, null), part, k), n0 = controlsOf(none);
  assert.deepEqual(controlChanges(none, { ...n0, hasTitle: true }), { title: "Chart Title" });
  assert.deepEqual(controlChanges(none, { ...n0, title: "typed while off" }), {}, "words typed with the tick off: no title");
});

// ── Gate review 2 ──────────────────────────────────────────────────────────────────────────────────────────────
test("data: a chart of its own values keeps every point nobody typed exactly as it was: an #N/A among the X values, a number written its own way (data review 2, 2)", () => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part;
  const pt = (i: number, t: string, fc?: string) => el("c:pt", fc ? { idx: i, formatCode: fc } : { idx: i }, [el("c:v", {}, [t])]);
  const lit = (pts: X[]) => el("c:numLit", {}, [el("c:formatCode", {}, ["General"]), el("c:ptCount", { val: 4 }), ...pts]);
  let p = C.setChartKind(p0, part, keys[0], "scatter");
  p = edit(p, cp, (x) => {
    for (const s of deep(x, "c:ser")) {
      first(s, "c:xVal")!.kids = [lit([pt(0, "1"), pt(1, "2.50"), pt(2, "#N/A"), pt(3, "4", "0.0")])];
      first(s, "c:yVal")!.kids = [lit([pt(0, "12"), pt(1, "#N/A"), pt(2, "15.0"), pt(3, "22")])];
      const tx = first(s, "c:tx")!; tx.kids = [el("c:v", {}, [textIn(deep(tx, "c:v")[0])])];
    }
    x.kids = x.kids.filter((k) => !isX(k) || k.tag !== "c:externalData");
  });
  const info = C.chartInfo(p, part, keys[0]), pts = (q: Pkg, j: number, tag: string) => every(first(deep(first(xmlOf(q, cp)!, "c:chart"), "c:ser")[j], tag), "c:numLit").flatMap((l) => every(l, "c:pt").map(writeEl));
  assert.equal(info.numericCats, true);
  // a Y value typed: every X point and every other Y point exactly as they were
  const q = C.setChartData(p, part, keys[0], gridData(info, typeCell(info, gridOf(info), 0, 3, "30")) as C.ChartData);
  assert.deepEqual(pts(q, 0, "c:xVal"), pts(p, 0, "c:xVal"), "the X values, #N/A and 2.50 and the 0.0 point too");
  assert.deepEqual(pts(q, 0, "c:yVal").slice(0, 3), pts(p, 0, "c:yVal").slice(0, 3), "the Y values nobody typed");
  assert.match(pts(q, 0, "c:yVal")[3], /<c:v>30<\/c:v>/);
  assert.deepEqual(pts(q, 1, "c:yVal"), pts(p, 1, "c:yVal"), "the other series as it was");
  // the first row taken away: each kept point as it was, at its new place
  const r = setData(p, part, keys[0], { cats: info.data.cats.slice(1), rows: [1, 2, 3], series: info.data.series.map((s) => ({ ...s, values: s.values.slice(1) })) });
  const at = (xs: string[], i: number) => xs.map((t) => t.replace(/idx="\d+"/, `idx="${i}"`));
  assert.deepEqual(pts(r, 0, "c:xVal"), [...at([pts(p, 0, "c:xVal")[1]], 0), ...at([pts(p, 0, "c:xVal")[2]], 1), ...at([pts(p, 0, "c:xVal")[3]], 2)]);
  noNew(p, r, cp, "a row taken away from a chart of its own values");
  // random edits of random values of its own: every point nobody typed exactly as it was, wherever its row went
  const rnd = (s0: number) => () => { s0 = (s0 * 1103515245 + 12345) % 2147483648; return s0 / 2147483648; };
  for (let seed = 1; seed <= 60; seed++) {
    const r1 = rnd(seed), d = structuredClone(info.data), typed: C.Typed = { cats: [], names: [], values: [] };
    const drop = r1() < 0.4 ? Math.floor(r1() * 4) : -1, j = Math.floor(r1() * 2), k = Math.floor(r1() * 4);
    if (drop < 0 || drop !== k) { d.series[j].values[k] = Math.round(r1() * 100); typed.values.push([j, k]); }
    if (drop >= 0) { d.cats.splice(drop, 1); d.rows = [0, 1, 2, 3].filter((i) => i !== drop); for (const s of d.series) s.values.splice(drop, 1); if (typed.values.length && k > drop) typed.values[0] = [j, k - 1]; }
    const t = C.setChartData(p, part, keys[0], { ...d, typed }), rows = d.rows ?? [0, 1, 2, 3];
    for (const [jj, tag] of [[0, "c:xVal"], [1, "c:xVal"], [0, "c:yVal"], [1, "c:yVal"]] as const) {
      const was = pts(p, jj, tag), now = pts(t, jj, tag);
      rows.forEach((o, kk) => {
        if (tag === "c:yVal" && typed.values.some(([a, b]) => a === jj && b === kk)) return;
        const w = was.find((x) => x.includes(`idx="${o}"`)), n = now.find((x) => x.includes(`idx="${kk}"`));
        assert.equal(n, w?.replace(/idx="\d+"/, `idx="${kk}"`), `seed ${seed}: series ${jj} ${tag} point ${kk} (was ${o}) as it was`);
      });
    }
  }
});

/** A data label naming a cell (c:tx's c:strRef) and one whose field names a cell (Office 2013's c15:dlblFieldTable). */
const C15 = "http://schemas.microsoft.com/office/drawing/2012/chart";
const flagsOn = () => ["c:showLegendKey", "c:showVal", "c:showCatName", "c:showSerName", "c:showPercent", "c:showBubbleSize"].map((t) => el(t, { val: t === "c:showVal" ? 1 : 0 }));
const cellLabel = (idx: number, f: string, text: string) => el("c:dLbl", {}, [el("c:idx", { val: idx }), el("c:tx", {}, [el("c:strRef", {}, [el("c:f", {}, [f]), el("c:strCache", {}, [el("c:ptCount", { val: 1 }), el("c:pt", { idx: 0 }, [el("c:v", {}, [text])])])])]), ...flagsOn()]);
const fieldLabel = (idx: number, f: string, text: string) => el("c:dLbl", {}, [el("c:idx", { val: idx }), ...flagsOn(), el("c:extLst", {}, [el("c:ext", { uri: "{CE6537A1-D6FC-4f65-9D91-7224C49458BB}" }, [el("c15:dlblFieldTable", {}, [el("c15:dlblFTEntry", {}, [el("c15:txfldGUID", {}, ["{7E21C3A1-1F4B-4C2B-9C5E-2E7E8A5A1B01}"]), el("c15:f", {}, [f]), el("c15:dlblFieldTableCache", {}, [el("c:ptCount", { val: 1 }), el("c:pt", { idx: 0 }, [el("c:v", {}, [text])])])])])])])]);
const labelRefs = (q: Pkg, cp: string) => deep(first(xmlOf(q, cp)!, "c:chart"), "c:dLbl").map((d) => `${first(d, "c:idx")?.attrs.val}:${textIn(deep(d, "c:f")[0] ?? deep(d, "c15:f")[0])}=${textIn(deep(first(d, "c:strCache") ?? deep(d, "c:strCache")[0] ?? deep(d, "c15:dlblFieldTableCache")[0], "c:v")[0])}`);

test("data: a label's cell and a label field's cell follow their row as the values do, one walk over every reference in the chart; one naming a cell that goes with its row refuses the edit (data review 2, 3)", () => {
  const { p: p0, part, keys } = gen(), cp = C.chartInfo(p0, part, keys[0]).part;
  // 2025's Q1 label names B2 (its own cell), Q2's B3, Q3's field B4; Q4's label a cell nothing moves (E5)
  const p = edit(p0, cp, (x) => {
    const s = deep(first(x, "c:chart"), "c:ser")[0];
    put(s, el("c:dLbls", {}, [cellLabel(0, "Sheet1!$B$2", "12"), cellLabel(1, "Sheet1!$B$3", "18"), fieldLabel(2, "Sheet1!$B$4", "15"), cellLabel(3, "Sheet1!$E$5", ""), ...flagsOn().map((f) => ({ ...f, attrs: { val: "0" } }))]), SER_ORDER.bar);
  });
  assert.equal(saveProblem(p), null, "the labels pass the chart check");
  const info = C.chartInfo(p, part, keys[0]);
  // Q1 taken away: Q1's label goes with its point, Q2's and Q3's follow their cells up, Q4's stays on E5
  const q = setData(p, part, keys[0], { cats: info.data.cats.slice(1), rows: [1, 2, 3], series: info.data.series.map((s) => ({ ...s, values: s.values.slice(1) })) });
  assert.deepEqual(labelRefs(q, cp), ["0:Sheet1!$B$2=18", "1:Sheet1!$B$3=15", "2:Sheet1!$E$5="]);
  cachesHold(q, cp, "labels after a row taken away"); ok(q, "labels after a row taken away");
  // a row added: the labels as they were
  const i2 = C.chartInfo(q, part, keys[0]), r = setData(q, part, keys[0], { cats: [...i2.data.cats, "Q5"], series: i2.data.series.map((s) => ({ ...s, values: [...s.values, 9] })) });
  assert.deepEqual(labelRefs(r, cp), labelRefs(q, cp));
  // a title naming Q1's cell: taking Q1 away is refused, with a sentence
  const titled = edit(p, cp, (x) => { const c = first(x, "c:chart")!; c.kids = c.kids.filter((k) => !isX(k) || k.tag !== "c:title"); put(c, el("c:title", {}, [el("c:tx", {}, [el("c:strRef", {}, [el("c:f", {}, ["Sheet1!$B$2"]), el("c:strCache", {}, [el("c:ptCount", { val: 1 }), el("c:pt", { idx: 0 }, [el("c:v", {}, ["12"])])])])]), el("c:overlay", { val: 0 })]), ["c:title", "c:autoTitleDeleted", "c:pivotFmts", "c:view3D", "c:floor", "c:sideWall", "c:backWall", "c:plotArea", "c:legend", "c:plotVisOnly", "c:dispBlanksAs", "c:showDLblsOverMax", "c:extLst"]); });
  assert.throws(() => setData(titled, part, keys[0], { cats: info.data.cats.slice(1), rows: [1, 2, 3], series: info.data.series.map((s) => ({ ...s, values: s.values.slice(1) })) }), /names Sheet1!B2, a cell of the row taken away/);
  // a value typed in a labelled cell: the label reads it
  const t = C.setChartData(p, part, keys[0], gridData(info, typeCell(info, gridOf(info), 0, 1, "44")) as C.ChartData);
  assert.deepEqual(labelRefs(t, cp)[1], "1:Sheet1!$B$3=44");
  assert.equal(new RegExp(`xmlns:c15="${C15}"`).test(strFromU8(bytesOf(t, cp)!)), true, "the field's prefix declared");
});

// ── Gate review 3 ──────────────────────────────────────────────────────────────────────────────────────────────
test("data: every write of an edit lands where its cell is after the edit's moves: a name in a cell a row taken away moves is written where it went (data review 3, 2)", () => {
  // 2026's name is the Q4 category's cell, A5
  const g = genWith([]), p = edit(g.p, g.cp, (x) => { const tx = first(deep(first(x, "c:chart"), "c:ser")[1], "c:tx")!; tx.kids = [el("c:strRef", {}, [el("c:f", {}, ["Sheet1!$A$5"]), el("c:strCache", {}, [el("c:ptCount", { val: 1 }), el("c:pt", { idx: 0 }, [el("c:v", {}, ["Q4"])])])])]; });
  const { part, key, cp, wb } = g, info = C.chartInfo(p, part, key);
  assert.equal(info.data.series[1].name, "Q4");
  // Q1 taken away and 2026 renamed in one edit: A5's words moved to A4, and the name typed goes there, over nothing else
  const d = { cats: info.data.cats.slice(1), rows: [1, 2, 3], series: info.data.series.map((s, j) => ({ ...s, name: j === 1 ? "Plan" : s.name, values: s.values.slice(1) })), typed: { cats: [], names: [1], values: [] } };
  const q = C.setChartData(p, part, key, d), got = C.chartInfo(q, part, key);
  assert.deepEqual([got.data.series[1].name, got.data.cats, rawCell(q, wb, "A4")?.v, rawCell(q, wb, "A5")?.v ?? null], ["Plan", ["Q2", "Q3", "Plan"], "Plan", null]);
  assert.deepEqual(["B2", "B3", "B4", "C2", "C3", "C4"].map((a) => rawCell(q, wb, a)?.v), [18, 15, 22, 21, 19, 27], "every value where its row went, none written over");
  assert.equal(textIn(deep(first(deep(first(xmlOf(q, cp)!, "c:chart"), "c:ser")[1], "c:tx"), "c:f")[0]), "Sheet1!$A$4", "its reference where its cell went");
  cachesHold(q, cp, "a name moved and typed"); ok(q, "a name moved and typed");
  // Q4 taken away (and so the name's cell): refused, renamed or not
  const noQ4 = (names: number[]) => ({ cats: info.data.cats.slice(0, 3), rows: [0, 1, 2], series: info.data.series.map((s, j) => ({ ...s, name: j === 1 && names.length ? "Plan" : s.name, values: s.values.slice(0, 3) })), typed: { cats: [], names, values: [] } });
  assert.throws(() => C.setChartData(p, part, key, noQ4([1])), /has its name in Sheet1!A5, a cell of the row taken away/);
  assert.throws(() => C.setChartData(p, part, key, noQ4([])), /names Sheet1!A5, a cell of the row taken away/);
});

// ── Gate review 4 ──────────────────────────────────────────────────────────────────────────
test("data: a workbook holding any formula takes no data edit that writes a cell; titles, the legend and the type still change, and a workbook with none takes every edit (gate reviews 4 to 6)", () => {
  // (each beside the table or among its cells; C2 and C4 typed, a cell nothing reads and one something might, and a
  // row taken away)
  const steps = "ABCDEFGHIJK", chain = (n: number, end: string): Name[] => Array.from({ length: n }, (_, i) => ({ name: `Step${steps[i]}`, ref: i < n - 1 ? `Step${steps[i + 1]}+1` : end }));
  const cases: [string, [string, Cell][], Name[], string][] = [
    ["a plain formula", [["E2", { v: 2, f: "1+1" }]], [], "E2"],
    ["a formula among the chart's own cells", [["C3", { v: 19, f: "18+1" }]], [], "C3"],
    ["a RAND", [["E3", { v: 0.5, f: "RAND()" }]], [], "E3"],
    ["a name chain eleven deep (round 6: past the engine's eight)", [["E2", { v: 1, f: "StepA" }]], chain(11, "Sheet1!$C$4"), "E2"],
    ["a spill that grows (round 6: SEQUENCE(B2))", [["E2", { v: 1, f: "SEQUENCE(B2)", dyn: 1, a: "E2:E2" }], ["F9", { v: 0, f: "SUM(E2:E20)" }]], [], "E2"],
    ["a LET shadowing a name (round 6)", [["E2", { v: 3, f: "LET(Rate,1,Rate)+Rate" }]], [{ name: "Rate", ref: "Sheet1!$C$4" }], "E2"],
    ["a name chain ten deep ending in FILTERXML (round 5)", [["E2", { v: 1, f: "StepA" }]], chain(10, 'FILTERXML(Sheet1!$C$4,"//x")'), "E2"],
    ["a name whose body is a 3D reference (round 5)", [["E3", { v: 18, f: "Three+C4" }]], [{ name: "Three", ref: "SUM(Sheet1:Sheet3!$B$2)" }], "E3"],
    ["DSUM with a computed criterion (round 5)", [["G1", { v: "" }], ["G2", { v: true, f: "C2>20" }], ["E4", { v: 46, f: 'DSUM(A1:C5,"2026",G1:G2)' }]], [], "G2"],
    ["a 3D reference", [["E5", { v: 9, f: "SUM('Sheet1:Sheet2'!B2)" }]], [], "E5"],
    ["a name that reaches itself", [["E6", { v: 1, f: "CycA+C4" }]], [{ name: "CycA", ref: "CycB+1" }, { name: "CycB", ref: "CycA+1" }], "E6"],
    ["SUMPRODUCT", [["E7", { v: 3, f: "SUMPRODUCT((B2:B5>1)*C2:C5)" }]], [], "E7"],
    ["FILTERXML reading the owner's cells only (round 4)", [["E2", { v: "x", f: 'FILTERXML(Z9,"//x")' }]], [], "E2"],
    ["a link to another workbook (round 4)", [["E3", { v: 7, f: "'[Book2.xlsx]Sheet1'!A1+C4" }]], [], "E3"],
    ["a link in Excel's [1] form (round 4)", [["E4", { v: 7, f: "[1]Sheet1!A1+C4" }]], [], "E4"],
    ["OFFSET", [["E5", { v: 19, f: "OFFSET($C$4,0,0)" }]], [], "E5"],
    ["an older array", [["E2", { v: 1, f: "{1;2}", a: "E2:E3" }], ["E3", { v: 2 }]], [], "E2"],
  ];
  for (const [what, cells, names, at] of cases) {
    const g = genWith(cells, names), info = C.chartInfo(g.p, g.part, g.key);
    const sentence = new RegExp(`^This chart's data has formulas \\(e\\.g\\. Sheet1!${at}\\); change the data in PowerPoint's Edit Data\\.$`);
    for (const [j, i] of [[1, 0], [1, 2]]) assert.throws(() => C.setChartData(g.p, g.part, g.key, gridData(info, typeCell(info, gridOf(info), j, i, "40")) as C.ChartData), (e: Error) => sentence.test(e.message), `${what}: a value typed refused`);
    assert.throws(() => C.setChartData(g.p, g.part, g.key, { cats: info.data.cats.slice(1), rows: [1, 2, 3], series: info.data.series.map((s) => ({ ...s, values: s.values.slice(1) })), typed: { cats: [], names: [], values: [] } }), (e: Error) => sentence.test(e.message), `${what}: a row taken away refused`);
    // what writes no cell goes in, the workbook byte for byte
    const t = C.applyChartChange(g.p, g.part, g.key, { title: "Plan", legend: "b", labels: true, kind: { kind: "line", stack: "" } });
    assert.deepEqual(bytesOf(t, g.wb), bytesOf(g.p, g.wb), `${what}: the title, legend, labels and type change, the workbook as it was`);
    assert.equal(C.chartInfo(t, g.part, g.key).title, "Plan");
    ok(t, `${what}: the title, legend, labels and type changed`);
  }
  // no formula, a defined name nothing uses: every edit, its caches what was typed
  const g = genWith([["E2", { v: "notes" }]], [{ name: "Rate", ref: "Sheet1!$C$4" }]);
  const info = C.chartInfo(g.p, g.part, g.key), q = C.setChartData(g.p, g.part, g.key, gridData(info, typeCell(info, gridOf(info), 1, 2, "40")) as C.ChartData);
  assert.deepEqual([rawCell(q, g.wb, "C4")?.v, C.chartInfo(q, g.part, g.key).data.series[1].values[2]], [40, 40]);
  cachesHold(q, g.cp, "a value typed in a workbook with no formulas"); ok(q, "a value typed in a workbook with no formulas");
});

test("data: a row taken away moves each cell itself, never its shown words: a rich-text category keeps its string and its runs, a cell its look (gate review 4, 2)", () => {
  // A3 (Q2) rich text: a bold Q, then 2; in a look of its own
  const rich = '<si><r><rPr><b/><sz val="11"/></rPr><t>Q</t></r><r><rPr><sz val="11"/></rPr><t>2</t></r></si>';
  const g = genWith([["A3", { v: "Q2", rx: rich }]]), wasA3 = cellXml(g.p, g.wb, "A3")!, sst = (p: Pkg) => strFromU8(unzipSync(bytesOf(p, g.wb)!)["xl/sharedStrings.xml"]);
  const siAt = (p: Pkg, a1: string) => { const i = Number(/<v>(\d+)<\/v>/.exec(cellXml(p, g.wb, a1)!)![1]); return sst(p).match(/<si>[\s\S]*?<\/si>|<si\/>/g)![i]; };
  assert.match(wasA3, / t="s"/); assert.match(siAt(g.p, "A3"), /<b\/>.*<t>Q<\/t>.*<t>2<\/t>/);
  const info = C.chartInfo(g.p, g.part, g.key);
  assert.deepEqual(info.data.cats, ["Q1", "Q2", "Q3", "Q4"]);
  // Q1 taken away: Q2's cell moves up to A2 whole
  const q = C.setChartData(g.p, g.part, g.key, { cats: info.data.cats.slice(1), rows: [1, 2, 3], series: info.data.series.map((s) => ({ ...s, values: s.values.slice(1) })), typed: { cats: [], names: [], values: [] } });
  assert.equal(siAt(q, "A2"), siAt(g.p, "A3"), "its shared string, runs and all");
  assert.equal(cellXml(q, g.wb, "A2")!.replace(/<v>\d+<\/v>/, ""), wasA3.replace('r="A3"', 'r="A2"').replace(/<v>\d+<\/v>/, ""), "the cell itself: its type and look");
  assert.deepEqual(C.chartInfo(q, g.part, g.key).data.cats, ["Q2", "Q3", "Q4"]);
  cachesHold(q, g.cp, "a rich-text category moved"); ok(q, "a rich-text category moved");
});

test("the panel reads a number once, as the writer does, and sends the number; what the writer would refuse is refused in the panel with its sentence (gate review 4, 3)", () => {
  assert.deepEqual(["12", " 12 ", "-1.5e3", ".5", "", "  ", "1,000", "0x10", "\u00a0", "Infinity", "1e999", "12abc"].map(numIn), [12, 12, -1500, 0.5, null, null, undefined, undefined, undefined, undefined, undefined, undefined]);
  // a value: "1,000" refused in the panel, nothing reaches Put it in
  const g = genWith([]), info = C.chartInfo(g.p, g.part, g.key);
  assert.equal(gridData(info, typeCell(info, gridOf(info), 0, 1, "1,000")), "“1,000” in 2025, Q2, isn't a number.");
  const d = gridData(info, typeCell(info, gridOf(info), 0, 1, " 1e3 ")) as C.ChartData;
  assert.equal(d.series[0].values[1], 1000);
  assert.equal(rawCell(C.setChartData(g.p, g.part, g.key, d), g.wb, "B3")?.v, 1000);
  // a scatter chart's X typed: "1,000" refused with the writer's own sentence; "1e3" sent as the number it is
  const s = genWith([["A2", { v: 1 }], ["A3", { v: 2.5 }], ["A4", { v: 3 }], ["A5", { v: 4 }]]);
  const p = edit(C.setChartKind(s.p, s.part, s.key, "scatter"), s.cp, (x) => { for (const xv of deep(x, "c:xVal")) { const f = textIn(deep(xv, "c:f")[0]); xv.kids = [el("c:numRef", {}, [el("c:f", {}, [f]), el("c:numCache", {}, numPts([1, 2.5, 3, 4]))])]; } }), si = C.chartInfo(p, s.part, s.key);
  assert.equal(si.numericCats, true);
  assert.equal(gridData(si, typeCat(si, gridOf(si), 1, "1,000")), "“1,000” isn't a number. This scatter chart's X values are numbers.");
  assert.throws(() => C.setChartData(p, s.part, s.key, { ...si.data, cats: [si.data.cats[0], "1,000", ...si.data.cats.slice(2)], typed: { cats: [1], names: [], values: [] } }), /This scatter chart's X values are numbers\.$/);
  const sd = gridData(si, typeCat(si, gridOf(si), 1, "1e3")) as C.ChartData;
  assert.equal(sd.cats[1], "1000");
  const r = C.setChartData(p, s.part, s.key, sd);
  assert.equal(rawCell(r, s.wb, "A3")?.v, 1000);
  ok(r, "an X typed as 1e3");
});
