// A column-and-line chart with its line on a second value axis, on the right: read from the chart Excel for Mac made
// itself (excel-combo-axis2.xlsx), and written with the second pair of axes Excel writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { chartData, chartXml, readChart, withKind } from "../src/office/sheet/chart.ts";
import { setItem, type Item } from "../src/office/sheet/drawing.ts";
import { OFFICE_THEME } from "../src/office/sheet/styles.ts";

const read = async () => (await readXlsx(new Uint8Array(readFileSync(new URL("./fixtures/office/sheet/excel-combo-axis2.xlsx", import.meta.url))))).book;

test("Excel's own second axis is read: the line's series sits on it", async () => {
  const b = await read(), it = b.sheets[0].drawing!.items.find((x) => x.k === "chart")!;
  assert.equal(it.k, "chart");
  const ch = (it as Extract<typeof it, { k: "chart" }>).chart;
  assert.deepEqual(ch.series.map((s) => [s.kind ?? ch.kind, s.axis ?? 1]), [["col", 1], ["line", 2]]);
  assert.deepEqual(chartData(b, ch, OFFICE_THEME).series.map((s) => [s.name, s.axis ?? 1, s.vals[3]]), [["Revenue", 1, 63000], ["Margin", 2, 0.27]]);
});

test("written with its own pair of axes: a hidden category axis and a value axis on the right that crosses at the end", async () => {
  const b = await read(), it = b.sheets[0].drawing!.items.find((x) => x.k === "chart") as Extract<Item, { k: "chart" }>;
  const ch = { ...it.chart, axes: { y2: "Margin" }, dirty: 1 as const };
  const xml = chartXml(b, ch, OFFICE_THEME);
  assert.match(xml, /<c:lineChart>[\s\S]*<c:axId val="500000003"\/><c:axId val="500000004"\/><\/c:lineChart>/);
  assert.match(xml, /<c:catAx><c:axId val="500000003"\/>[\s\S]*?<c:delete val="1"\/>/);
  assert.match(xml, /<c:valAx><c:axId val="500000004"\/>[\s\S]*?<c:axPos val="r"\/>[\s\S]*?Margin[\s\S]*?<c:crosses val="max"\/>/);
  const back = readChart("xl/charts/chart1.xml", xml, OFFICE_THEME)!;
  assert.deepEqual([back.series.map((s) => s.axis ?? 1), back.axes?.y2], [[1, 2], "Margin"]);
  // switching kind keeps the line on its axis while it's still a combo; a plain chart has one axis
  assert.deepEqual(withKind(ch, "combo").series.map((s) => s.axis ?? 1), [1, 2]);
  assert.match(chartXml(b, withKind(ch, "line"), OFFICE_THEME), /^(?![\s\S]*500000004)/);
  // and saved through the workbook, Excel's part rewritten with the change
  const saved = setItem(b, 0, it.id, (x) => (x.k === "chart" ? { ...x, chart: ch } : x));
  assert.match(strFromU8(unzipSync(await writeXlsx(saved))["xl/charts/chart1.xml"]), /<c:crosses val="max"\/>/);
});
