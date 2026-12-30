// Charts (src/office/sheet/chart.ts, drawing.ts): read from the charts Excel for Mac made, their data read live from
// the cells, new charts made from a selection, changed, moved and deleted, and written as chart parts Excel opens
// (every kind here was opened in Excel, and its own re-save kept each one's kind, grouping, series and references).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { fromRows, newBook, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { KINDS, chartData, chartFrom, chartXml, niceScale, titleText, withKind, type Chart } from "../src/office/sheet/chart.ts";
import { addItem, anchorAt, boxOf, newAnchor, removeItem, setItem, type Item } from "../src/office/sheet/drawing.ts";
import { colAxis, rowAxis } from "../src/office/sheet/layout.ts";
import { OFFICE_THEME } from "../src/office/sheet/styles.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const files = async (b: Book) => { const z = unzipSync(await writeXlsx(b)); return (p: string) => (z[p] ? strFromU8(z[p]) : undefined); };
const charts = (b: Book, si = 0) => (b.sheets[si].drawing?.items ?? []).filter((x): x is Extract<Item, { k: "chart" }> => x.k === "chart");
const sales = () => recalc(fromRows(newBook(["Sales"]), 0, [["Month", "North", "South"], ["Jan", 12, 8], ["Feb", 15, 9], ["Mar", 11, -2]]));

test("Excel's charts: read with their kind, series and cells; drawn from the cells as they are now", async () => {
  const { book } = await readXlsx(fixture("excel-parts.xlsx"));
  const [col, pie] = charts(book), items = book.sheets[0].drawing!.items;
  assert.deepEqual(items.map((x) => x.k), ["chart", "chart", "pic"]);
  assert.deepEqual([col.chart.kind, col.chart.series.map((s) => [s.name?.f, s.cat?.f, s.val.f]), col.chart.title, col.chart.legend], ["col", [["Data!$B$1", "Data!$A$2:$A$9", "Data!$B$2:$B$9"]], { auto: 1 }, "r"]);
  assert.equal(pie.chart.kind, "pie");
  const data = chartData(book, col.chart, OFFICE_THEME);
  assert.deepEqual([data.cats, data.series[0].vals, titleText(book, col.chart, data)], [["Bolt", "Nut", "Washer", "Glue", "Tape", "Bolt", "Nut", "Tape"], [10, 25, 40, 3, 12, 7, 9, 4], "Qty"]);
  const later = ops.setInput(book, 0, 1, 1, "99");
  assert.equal(chartData(later, charts(later)[0].chart, OFFICE_THEME).series[0].vals[0], 99, "a change in a cell is a change in the chart");
  const X = colAxis(book.sheets[0], 40), Y = rowAxis(book.sheets[0], 80), b = boxOf(col.anchor, X, Y);
  assert.ok(b.w > 300 && b.h > 200, `the chart's box: ${JSON.stringify(b)}`);
});

test("a chart from the cells picked, as Excel makes one; kinds and combos", () => {
  const b = sales();
  const ch = chartFrom(b, 0, { r1: 0, c1: 0, r2: 3, c2: 2 }, "col");
  assert.deepEqual(ch.series.map((s) => [s.name?.f, s.cat?.f, s.val.f]), [["Sales!$B$1", "Sales!$A$2:$A$4", "Sales!$B$2:$B$4"], ["Sales!$C$1", "Sales!$A$2:$A$4", "Sales!$C$2:$C$4"]]);
  assert.deepEqual([ch.legend, ch.title], ["r", { text: "Chart Title" }]);
  const combo = withKind(ch, "combo");
  assert.deepEqual([combo.kind, combo.series.map((s) => s.kind)], ["col", [undefined, "line"]]);
  assert.deepEqual(withKind(combo, "barS").series.map((s) => s.kind), [undefined, undefined]);
  assert.deepEqual(chartFrom(b, 0, { r1: 0, c1: 0, r2: 3, c2: 1 }, "pie").title, { auto: 1 }, "one series: Excel's own title (its name)");
  assert.deepEqual(niceScale(-2, 15), { min: -5, max: 15, step: 5 });
  assert.deepEqual(niceScale(0, 1), { min: 0, max: 1, step: 0.2 });
});

test("new charts are written as chart parts in Excel's order, with a drawing, relationships and content types", async () => {
  let b = sales();
  const X = colAxis(b.sheets[0], 30), Y = rowAxis(b.sheets[0], 60);
  for (const k of KINDS) {
    let ch = chartFrom(b, 0, { r1: 0, c1: 0, r2: 3, c2: 2 }, k.kind, k.stack);
    if (k.combo) ch = withKind(ch, "combo");
    b = addItem(b, 0, { k: "chart", anchor: newAnchor(X, Y, 6, 0, 320, 200), chart: { ...ch, labels: 1, axes: { x: "Month", y: "Units" } } }).book;
  }
  const f = await files(b);
  assert.match(f("xl/worksheets/sheet1.xml")!, /<drawing r:id="rId1"\/>/);
  assert.match(f("xl/worksheets/_rels/sheet1.xml.rels")!, /Type="http:\/\/schemas.openxmlformats.org\/officeDocument\/2006\/relationships\/drawing" Target="\.\.\/drawings\/drawing1\.xml"/);
  const drawing = f("xl/drawings/drawing1.xml")!;
  assert.equal([...drawing.matchAll(/<xdr:twoCellAnchor>/g)].length, KINDS.length);
  assert.match(drawing, /<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"\/>/);
  assert.match(f("[Content_Types].xml")!, /PartName="\/xl\/charts\/chart1\.xml" ContentType="application\/vnd\.openxmlformats-officedocument\.drawingml\.chart\+xml"/);
  const col = f("xl/charts/chart1.xml")!;
  assert.match(col, /<c:barChart><c:barDir val="col"\/><c:grouping val="clustered"\/><c:varyColors val="0"\/><c:ser><c:idx val="0"\/><c:order val="0"\/><c:tx><c:strRef><c:f>Sales!\$B\$1<\/c:f><c:strCache><c:ptCount val="1"\/><c:pt idx="0"><c:v>North<\/c:v><\/c:pt><\/c:strCache><\/c:strRef><\/c:tx><c:spPr>/);
  assert.match(col, /<c:val><c:numRef><c:f>Sales!\$B\$2:\$B\$4<\/c:f><c:numCache><c:formatCode>General<\/c:formatCode><c:ptCount val="3"\/><c:pt idx="0"><c:v>12<\/c:v><\/c:pt>/, "the values the chart showed, cached for Quick Look");
  assert.match(col, /<\/c:ser><c:dLbls>.*?<c:showVal val="1"\/>.*?<\/c:dLbls><c:gapWidth val="219"\/><c:overlap val="-27"\/><c:axId val="500000001"\/><c:axId val="500000002"\/><\/c:barChart><c:catAx>/);
  assert.match(col, /<c:catAx><c:axId val="500000001"\/><c:scaling><c:orientation val="minMax"\/><\/c:scaling><c:delete val="0"\/><c:axPos val="b"\/><c:title>.*?Month.*?<\/c:title><c:numFmt/);
  assert.match(f("xl/charts/chart12.xml")!, /<c:barChart>.*<\/c:barChart><c:lineChart><c:grouping val="standard"\/>.*<c:axId val="500000001"\/><c:axId val="500000002"\/><\/c:lineChart>/, "a combo: columns and a line on the same axes");
  assert.match(f("xl/charts/chart10.xml")!, /<c:doughnutChart><c:varyColors val="1"\/>.*<c:holeSize val="50"\/><\/c:doughnutChart><\/c:plotArea>/);
  assert.equal([...f("xl/charts/chart10.xml")!.matchAll(/<c:dPt><c:idx val="\d"\/><c:bubble3D val="0"\/><c:spPr><a:solidFill><a:srgbClr val="[0-9A-F]{6}"\/>/g)].length, 6, "each slice of both rings says its colour, so Excel shows the ones drawn here");
  const back = (await readXlsx(await writeXlsx(b))).book;
  assert.deepEqual(charts(back).map((x) => [x.chart.kind, x.chart.stack ?? "", x.chart.series.map((s) => s.kind ?? "").join(",")]), KINDS.map((k) => [k.kind, k.stack ?? "", k.combo ? ",line" : ","]));
});

test("an Excel chart kept as written: moved, its formulas following rows and a renamed sheet; changed, deleted", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  const original = strFromU8(unzipSync(fixture("excel-parts.xlsx"))["xl/charts/chart1.xml"]);
  const X = colAxis(book.sheets[0], 40), Y = rowAxis(book.sheets[0], 80), [col, pie] = charts(book);
  book = setItem(book, 0, col.id, (it) => ({ ...it, anchor: anchorAt(it.anchor, { ...boxOf(it.anchor, X, Y), x: 10, y: 400 }, X, Y) }));
  book = ops.insertRows(book, 0, 0, 1);
  book = ops.renameSheet(book, 0, "Stock");
  let f = await files(book);
  const kept = f("xl/charts/chart1.xml")!;
  const noRefs = (x: string) => x.replace(/<c:f>[^<]*<\/c:f>/g, "<c:f/>");
  assert.equal(noRefs(kept), noRefs(original), "only its references changed");
  assert.deepEqual(kept.match(/<c:f>[^<]*<\/c:f>/g), ["<c:f>Stock!$B$2</c:f>", "<c:f>Stock!$A$3:$A$10</c:f>", "<c:f>Stock!$B$3:$B$10</c:f>"]);
  assert.match(f("xl/drawings/drawing1.xml")!, /<xdr:from><xdr:col>0<\/xdr:col><xdr:colOff>\d+<\/xdr:colOff><xdr:row>\d+<\/xdr:row>/);
  book = setItem(book, 0, pie.id, (it) => (it.k === "chart" ? { ...it, chart: { ...withKind(it.chart, "doughnut"), title: { text: "Qty by item" } } } : it));
  book = removeItem(book, 0, col.id);
  f = await files(book);
  assert.equal(f("xl/charts/chart1.xml"), undefined, "a deleted chart's part goes");
  assert.match(f("xl/charts/chart2.xml")!, /<a:t>Qty by item<\/a:t>.*<c:doughnutChart>/s);
  assert.equal([...f("xl/drawings/drawing1.xml")!.matchAll(/<xdr:\w+Anchor\b/g)].length, 2, "the doughnut and the picture are left");
  assert.doesNotMatch(f("xl/drawings/_rels/drawing1.xml.rels")!, /chart1\.xml/);
});

test("a chart's own XML keeps the kinds apart", () => {
  const b = sales(), ch: Chart = { kind: "scatter", series: [{ cat: { f: "Sales!$B$2:$B$4" }, val: { f: "Sales!$C$2:$C$4" } }], title: null, legend: null };
  const xml = chartXml(b, ch, OFFICE_THEME);
  assert.match(xml, /<c:autoTitleDeleted val="1"\/>/);
  assert.match(xml, /<c:scatterChart><c:scatterStyle val="lineMarker"\/>.*<c:spPr><a:ln w="19050" cap="rnd"><a:noFill\/>.*<c:xVal><c:numRef><c:f>Sales!\$B\$2:\$B\$4<\/c:f>.*<c:yVal>/, "a plain scatter: markers, no lines");
  assert.match(xml, /<c:valAx><c:axId val="500000001"\/>.*<c:crossBetween val="midCat"\/><\/c:valAx><c:valAx><c:axId val="500000002"\/>/, "two value axes");
  assert.doesNotMatch(xml, /<c:legend>/);
});

test("pictures: Excel's shown from its own media, a new one added with its part, relationship and file type, deleted", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  const pic = book.sheets[0].drawing!.items.find((x) => x.k === "pic")!;
  assert.deepEqual(pic.k === "pic" ? [pic.pic.path, pic.pic.type, pic.pic.name] : null, ["xl/media/image1.png", "image/png", "Picture 9"]);
  const png = unzipSync(fixture("excel-parts.xlsx"))["xl/media/image1.png"];
  const X = colAxis(book.sheets[1], 30), Y = rowAxis(book.sheets[1], 60);
  book = addItem(book, 1, { k: "pic", anchor: { ...newAnchor(X, Y, 9, 1, 96, 64), editAs: "oneCell" }, pic: { path: "xl/media/image.png", type: "image/png", name: "swatch", descr: "swatch.png", data: png, cx: 96 * 9525, cy: 64 * 9525 } }).book;
  let f = await files(book);
  assert.ok(f("xl/media/image2.png") !== undefined, "the new picture's own part");
  const drawingPath = /Target="\.\.\/drawings\/(drawing\d+\.xml)"/.exec(f("xl/worksheets/_rels/sheet2.xml.rels")!)![1];
  assert.match(f(`xl/drawings/${drawingPath}`)!, /<xdr:twoCellAnchor editAs="oneCell">.*<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="swatch" descr="swatch.png"\/>.*<a:blip xmlns:r="[^"]+" r:embed="rId1"\/>.*<a:ext cx="914400" cy="609600"\/>/);
  assert.match(f(`xl/drawings/_rels/${drawingPath}.rels`)!, /relationships\/image" Target="\.\.\/media\/image2\.png"/);
  assert.match(f("[Content_Types].xml")!, /<Default Extension="png" ContentType="image\/png"\/>/);
  book = removeItem(book, 0, pic.id);
  f = await files(book);
  assert.equal(f("xl/media/image1.png"), undefined, "Excel's picture, deleted here, goes with its part");
  assert.ok(f("xl/media/image2.png"));
});

test("pivot tables: read where they sit and what they sum, refreshed here, kept in place, refreshed by Excel when their data changed", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  const pv = book.sheets[1].pivots![0];
  assert.deepEqual([pv.name, pv.at, pv.rows, pv.data, pv.src], ["Sales", { r1: 2, c1: 0, r2: 6, c2: 1 }, [3], [{ fld: 1, fn: "sum", name: "Sum of Qty" }], { sheet: "Data", ref: "A1:D9" }]);
  book = ops.setInput(book, 0, 1, 1, "100"); // Bolt North: 10 → 100
  book = ops.setInput(book, 0, 9, 0, "Rivet"); book = ops.setInput(book, 0, 9, 1, "5"); book = ops.setInput(book, 0, 9, 3, "West"); // a row past the source range: not counted
  const { refreshPivot, refreshProblem } = await import("../src/office/sheet/pivot.ts");
  assert.equal(refreshProblem(book, pv), null);
  book = refreshPivot(book, 1, 0);
  const cells = (b: Book) => Array.from({ length: 5 }, (_, i) => [0, 1].map((c) => b.sheets[1].chunks.get(0)?.get(((2 + i) << 14) | c)?.v ?? null));
  assert.deepEqual(cells(book), [["Row Labels", "Sum of Qty"], ["East", 10], ["North", 153], ["South", 37], ["Grand Total", 200]]);
  book = ops.insertRows(book, 1, 0, 2);
  assert.deepEqual(book.sheets[1].pivots![0].at, { r1: 4, c1: 0, r2: 8, c2: 1 });
  const f = await files(book);
  assert.match(f("xl/pivotTables/pivotTable1.xml")!, /<location ref="A5:B9"/);
  assert.match(f("xl/pivotCache/pivotCacheDefinition1.xml")!, /<pivotCacheDefinition refreshOnLoad="1"|refreshOnLoad="1"/);
  book = ops.renameSheet(book, 0, "Stock");
  assert.deepEqual(book.sheets[1].pivots![0].src, { sheet: "Stock", ref: "A1:D9" });
});
