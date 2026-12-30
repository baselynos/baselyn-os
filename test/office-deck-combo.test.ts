// Combination charts drawn group by group, each on its own axes (chart.ts readChart, ChartView.tsx chartSvg), held to
// PowerPoint's PDF of chart-combo-ppt.pptx (make-combo.ts: pptxgenjs's column and line on a secondary axis, column and
// line on one axis, bar and line, area and line, stacked column and line, re-saved by PowerPoint on this Mac): every
// axis' numbers as PowerPoint printed them, each line's points on its own axis at its categories, an area chart's
// categories on the ticks, the line over the columns whichever group the file has first, and the legend listing every
// group's series with its own key, a clustered bar chart's last first (and a legend entry taken away by its place as
// listed, for the drawing and for the edits alike). The value axis' steps, held to every PowerPoint PDF at hand.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { edit, openPkg, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel, type Shape } from "../src/office/deck/pptx/model.ts";
import { legendItems, valueAxis, type Chart } from "../src/office/deck/pptx/chart.ts";
import * as C from "../src/office/deck/pptx/chart-edit.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import { el, every, first, put } from "../src/office/deck/pptx/xml.ts";
import { LEGEND_ORDER } from "../src/office/deck/pptx/chart-schema.ts";
import { cachesHold, typedAgainst } from "./office-deck-fuzz.ts";

const deck = () => openPkg(readFileSync(new URL("./fixtures/office/deck/chart-combo-ppt.pptx", import.meta.url)));
const frameOf = (p: Pkg, i: number) => slideModel(p, i, true).shapes.find((s) => s.kind === "frame" && "chart" in s && !!s.chart) as Extract<Shape, { kind: "frame" }> & { chart: Chart };
const chartOf = (p: Pkg, i: number): Chart => frameOf(p, i).chart;
const partOf = (p: Pkg, i: number) => C.chartInfo(p, deckInfo(p).slides[i].part, frameOf(p, i).key).part;

/** chartSvg rendered on the server (through vite, as the app builds it), as its text, circles, rects and lines. */
async function drawing() {
  const { createServer } = await import("vite");
  const vite = await createServer({ configFile: false, root: process.cwd(), logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", oxc: { jsx: { runtime: "automatic" } }, optimizeDeps: { noDiscovery: true, include: [] } });
  const { chartSvg } = await vite.ssrLoadModule("/src/office/deck/pptx/ChartView.tsx");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const num = (s: string | undefined) => Number(s ?? NaN);
  const draw = (c: Chart, w: number, h: number) => {
    const svg: string = renderToStaticMarkup(chartSvg(c, w, h)), attrs = (t: string) => Object.fromEntries([...t.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    const marks = [...svg.matchAll(/<(text|circle|rect|polyline|polygon|line)\b([^>]*)>(?:([^<]*)<\/text>)?/g)].map((m, at) => ({ at, tag: m[1], a: attrs(m[2]), words: m[3] ?? "" }));
    return {
      svg, marks,
      texts: marks.filter((m) => m.tag === "text").map((m) => ({ words: m.words, x: num(m.a.x), y: num(m.a.y), anchor: m.a["text-anchor"] })),
      circles: marks.filter((m) => m.tag === "circle").map((m) => ({ at: m.at, x: num(m.a.cx), y: num(m.a.cy), fill: m.a.fill })),
    };
  };
  return { draw, close: () => vite.close() };
}
const numbers = (texts: { words: string }[]) => texts.map((t) => t.words).filter((w) => /^-?[0-9][0-9.,%]*$/.test(w)).sort();
const steps = (from: number, to: number, by: number) => Array.from({ length: Math.round((to - from) / by) + 1 }, (_, k) => String(from + k * by));

test("reading: every group of a combination with its own axes, the legend listing all of them (PowerPoint's re-save)", () => {
  const p = deck(), shape = (c: Chart) => ({ groups: c.groups.map((g) => `${g.type}${g.stacked ? `/${g.stacked}` : ""} ${g.series.join(",")} on ${g.x},${g.y}`), axes: c.axes.map((a) => `${a.kind} ${a.pos}${a.deleted ? " deleted" : ""}${a.title ? ` "${a.title}"` : ""}${a.kind === "cat" ? (a.bands ? " bands" : " ticks") : ""}`), legend: legendItems(c).map((it) => `${it.name}:${it.key}${it.marker ? `:${it.marker}` : ""}`) });
  const sec = ["cat b bands", 'val l "Units"', "cat b deleted bands", 'val r "Margin"'];
  assert.deepEqual(shape(chartOf(p, 0)), { groups: ["col 0,1 on 0,1", "line 2 on 2,3"], axes: sec, legend: ["North:box", "South:box", "Margin:line:#9bbb59"] }, "column and line, the line on the right-hand axis");
  assert.deepEqual(shape(chartOf(p, 1)), { groups: ["col 0,1 on 0,1", "line 2 on 0,1"], axes: ["cat b bands", "val l"], legend: ["North:box", "South:box", "Target:line:#9bbb59"] }, "column and line on one pair of axes");
  assert.deepEqual(shape(chartOf(p, 2)), { groups: ["bar 0,1 on 0,1", "line 2 on 2,3"], axes: ["cat l bands", 'val b "Units"', "cat b deleted bands", 'val r "Margin"'], legend: ["South:box", "North:box", "Margin:line:#9bbb59"] }, "bar and line: the bars' series listed last first, as PowerPoint lists them");
  assert.deepEqual(shape(chartOf(p, 3)), { groups: ["area 0 on 0,1", "line 1 on 2,3"], axes: ["cat b ticks", 'val l "Units"', "cat b deleted ticks", 'val r "Margin"'], legend: ["North:box", "Margin:line:#9bbb59"] }, "area and line: categories on the ticks (crossBetween midCat)");
  assert.deepEqual(shape(chartOf(p, 4)), { groups: ["col/stacked 0,1 on 0,1", "line 2 on 2,3"], axes: sec, legend: ["North:box", "South:box", "Margin:line:#9bbb59"] }, "stacked column and line");
  // the fields beside the groups are the first group's
  const c = chartOf(p, 0);
  assert.deepEqual([c.type, c.stacked, c.axisTitles, !!c.lines.grid, !!c.lines.catAx, !!c.lines.valAx], ["col", "", { cat: null, val: "Units" }, true, true, true]);
  for (const i of [0, 1, 2, 3, 4]) assert.equal(C.chartInfo(p, deckInfo(p).slides[i].part, frameOf(p, i).key).can.data, null, `slide ${i + 1}: its data can be edited`);
});

test("drawing: each axis' numbers as PowerPoint printed them, each line on its own axis at its categories, areas edge to edge, lines over columns", async () => {
  const p = deck(), { draw, close } = await drawing();
  try {
    const want = [
      [...steps(0, 250, 50), ...steps(0, 25, 5)], steps(0, 250, 50), [...steps(0, 250, 50), ...steps(0, 25, 5)], [...steps(0, 250, 50), ...steps(0, 25, 5)], [...steps(0, 400, 50), ...steps(0, 25, 5)],
    ];
    const d = [0, 1, 2, 3, 4].map((i) => { const f = frameOf(p, i); return draw(f.chart, f.xfrm.w, f.xfrm.h); });
    d.forEach((dr, i) => assert.deepEqual(numbers(dr.texts), [...want[i]].sort(), `slide ${i + 1}: the axes' numbers, PowerPoint's PDF's`));
    // slides 1 and 5: the Margin line's points on the right-hand axis (12, 18, 9, 21), each at its category's label
    // (a value's label sits 0.35 of the axis' text size below it)
    const at = (dr: (typeof d)[number], words: string, anchor?: string) => dr.texts.find((t) => t.words === words && (!anchor || t.anchor === anchor))!;
    // (the line's markers on the plot, not its legend key's, drawn last: its line, its dot, its name)
    const markers = (dr: (typeof d)[number]) => { const key = dr.marks.filter((m) => m.tag === "text" && (m.words === "Margin" || m.words === "Target")).pop()?.at ?? Infinity; return dr.circles.filter((c) => c.fill === "#9bbb59" && c.at < key - 1); };
    for (const i of [0, 4]) {
      const dr = d[i], as = chartOf(p, i).sizes.axis, ten = at(dr, "10", "start").y - 0.35 * as, five = (at(dr, "15", "start").y - at(dr, "10", "start").y) / 5;
      const m = markers(dr), cats = ["Q1", "Q2", "Q3", "Q4"].map((q) => at(dr, q));
      assert.equal(m.length, 4, `slide ${i + 1}: four markers`);
      [12, 18, 9, 21].forEach((v, k) => {
        assert.ok(Math.abs(m[k].x - cats[k].x) < 1e-6, `slide ${i + 1}: point ${k + 1} at ${cats[k].words}`);
        assert.ok(Math.abs(m[k].y - (ten + five * (v - 10))) < 1e-6, `slide ${i + 1}: point ${k + 1} at ${v} on the right-hand axis`);
      });
    }
    // slide 4: the area from the first category's tick to the last's, the line's points on the ticks too
    {
      const dr = d[3], q1 = at(dr, "Q1"), q4 = at(dr, "Q4"), poly = dr.marks.find((m) => m.tag === "polygon")!, xs = poly.a.points.trim().split(/\s+/).map((pt) => Number(pt.split(",")[0]));
      assert.deepEqual([Math.min(...xs), Math.max(...xs)].map((x) => Math.round(x * 1000) / 1000), [q1.x, q4.x].map((x) => Math.round(x * 1000) / 1000), "the area runs from Q1's tick to Q4's");
      assert.deepEqual(markers(dr).map((c) => Math.round(c.x * 1000)), ["Q1", "Q2", "Q3", "Q4"].map((q) => Math.round(at(dr, q).x * 1000)));
      assert.ok(Math.abs(at(dr, "Q2").x - q1.x - (q4.x - q1.x) / 3) < 1e-6, "four categories, three equal steps between the ticks");
      // (the ticks at the plot's edges, where its gridlines start and end: PowerPoint printed Q1 under the left-hand axis)
      const grid = dr.marks.find((m) => m.tag === "line" && m.a.y1 === m.a.y2)!;
      assert.deepEqual([q1.x, q4.x].map((x) => Math.round(x * 1000)), [Number(grid.a.x1), Number(grid.a.x2)].map((x) => Math.round(x * 1000)), "Q1 and Q4 at the plot's edges");
    }
    // slide 3: the bars across, the line up the right-hand axis, its points spread across the plot; the legend South,
    // North, Margin
    {
      const dr = d[2], m = markers(dr), words = dr.texts.map((t) => t.words);
      assert.ok(m.every((c, k) => k === 0 || c.x > m[k - 1].x), "the line runs across the chart");
      assert.ok(words.indexOf("South") < words.indexOf("North") && words.indexOf("North") < words.lastIndexOf("Margin"), "South, North, Margin (the right-hand axis is called Margin too, before them)");
    }
    // the line over the columns whichever group comes first in the file (PowerPoint drew Target over the Q4 column)
    {
      const q = edit(p, partOf(p, 1), (x) => { const pl = first(first(x, "c:chart"), "c:plotArea")!, bar = first(pl, "c:barChart")!, line = first(pl, "c:lineChart")!; pl.kids = pl.kids.filter((k) => k !== line); pl.kids.splice(pl.kids.indexOf(bar), 0, line); });
      assert.equal(saveProblem(q), null);
      const f = frameOf(q, 1), dr = draw(f.chart, f.xfrm.w, f.xfrm.h), legendAt = dr.marks.find((m) => m.tag === "text" && m.words === "Target")!.at;
      const bars = dr.marks.filter((m) => m.tag === "rect" && m.at < legendAt && (m.a.fill === "#c0504d" || m.a.fill === "#4f81bd")), line = dr.marks.find((m) => m.tag === "polyline")!;
      assert.ok(bars.length === 8 && bars.every((b) => b.at < line.at), "the eight columns drawn, then the line over them");
      assert.deepEqual(legendItems(f.chart).map((it) => it.name), ["Target", "North", "South"], "the legend in the file's order of groups, as PowerPoint listed it");
    }
  } finally { await close(); }
});

test("a legend entry taken away is its place as listed: a bar chart's idx 0 is the series listed first, the last in the file, for the drawing and the edits", () => {
  const p0 = deck(), i = 2, part = deckInfo(p0).slides[i].part, key = frameOf(p0, i).key, cp = partOf(p0, i);
  const p = edit(p0, cp, (x) => put(first(first(x, "c:chart"), "c:legend")!, el("c:legendEntry", {}, [el("c:idx", { val: 0 }), el("c:delete", { val: 1 })]), LEGEND_ORDER));
  assert.equal(saveProblem(p), null);
  assert.deepEqual(legendItems(chartOf(p, i)).map((it) => it.name), ["North", "Margin"], "PowerPoint took South away for idx 0 (its PDF)");
  const entries = (q: Pkg) => every(first(first(xmlOf(q, cp)!, "c:chart"), "c:legend"), "c:legendEntry").map((e) => first(e, "c:idx")?.attrs.val);
  const info = C.chartInfo(p, part, key), drop = (from: number) => C.setChartData(p, part, key, typedAgainst(info.data, { ...info.data, series: info.data.series.filter((s) => s.from !== from) }));
  // North taken away: South is still listed first, and still taken away
  const noNorth = drop(0);
  assert.deepEqual([entries(noNorth), legendItems(chartOf(noNorth, i)).map((it) => it.name)], [["0"], ["Margin"]]);
  // South taken away: its entry goes with it
  const noSouth = drop(1);
  assert.deepEqual([entries(noSouth), legendItems(chartOf(noSouth, i)).map((it) => it.name)], [[], ["North", "Margin"]]);
  for (const q of [noNorth, noSouth]) { cachesHold(q, cp, "a series taken away from the bar and line chart"); assert.equal(saveProblem(q), null); }
  // made a 100% stacked bar chart, the legend lists the file's order: the entry follows South to its new place
  const pct = C.setChartKind(p, part, key, "bar", "percent");
  assert.deepEqual(legendItems(chartOf(pct, i)).map((it) => it.name), ["North", "Margin"], "South still the one taken away");
  assert.deepEqual(entries(pct), ["1"]);
});

test("the value axis' steps: PowerPoint's own, up the side and across (its PDFs on this Mac)", () => {
  const none = { min: null, max: null, unit: null }, up = (hi: number) => valueAxis(0, hi, none, { len: 200, across: false }), across = (hi: number, len: number) => valueAxis(0, hi, none, { len, across: true });
  const cases: [string, ReturnType<typeof valueAxis>, [number, number, number]][] = [
    ["27 up the side (gen's columns)", up(27), [0, 30, 5]], ["190 (gen's line)", up(190), [0, 200, 20]], ["220 (a combination's columns)", up(220), [0, 250, 50]],
    ["21 (its line, on the right)", up(21), [0, 25, 5]], ["380 (stacked)", up(380), [0, 400, 50]], ["8.2 (a pie made a column chart)", up(8.2), [0, 9, 1]],
    ["27 across 270 points (gen's bars)", across(27, 270), [0, 30, 10]], ["220 across 550 points (bar and line)", across(220, 550), [0, 250, 50]],
    ["8.2 across 581 points", across(8.2, 581), [0, 9, 1]], ["a scatter chart's X of 4 across 622 points", across(4, 622), [0, 4.5, 0.5]],
  ];
  for (const [what, got, [min, max, unit]] of cases) assert.deepEqual([got.min, got.max, got.unit], [min, max, unit], what);
  assert.deepEqual(valueAxis(0, 1, { min: 0, max: 1, unit: null }, { len: 270, across: true }), { min: 0, max: 1, unit: 0.2 }, "a 100% bar chart across 270 points: by 20%");
  assert.deepEqual(valueAxis(0, 12, { min: null, max: 20, unit: 4 }), { min: 0, max: 20, unit: 4 }, "the chart's own bounds win");
});

// ── Gate review 3: chart-combo-shapes-ppt.pptx (make-combo-shapes.ts), PowerPoint's re-save, held to its PDF ──────
const shapes = () => openPkg(readFileSync(new URL("./fixtures/office/deck/chart-combo-shapes-ppt.pptx", import.meta.url)));

test("combinations of other shapes, as PowerPoint printed them: a line on a category axis of its own, a line on a bar chart's own axes, stacks below nought (gate review 3)", async () => {
  const p = shapes(), { draw, close } = await drawing();
  try {
    const d = [0, 2, 3, 4].map((i) => { const f = frameOf(p, i); return draw(f.chart, f.xfrm.w, f.xfrm.h); });
    // every axis' numbers PowerPoint printed: its second value axis 0 to 16 by 2 for three points of 15 at most; a
    // stacked area whose running totals reach -70, -100 to 250 by 50; stacked columns of -140, -200 to 400 by 100
    assert.deepEqual(numbers(d[0].texts), [...steps(0, 250, 50), ...steps(0, 16, 2)].sort(), "slide 1");
    assert.deepEqual(numbers(d[1].texts), steps(0, 250, 50).sort(), "slide 3");
    assert.deepEqual(numbers(d[2].texts), [...steps(-100, 250, 50), ...steps(0, 25, 5)].sort(), "slide 4");
    assert.deepEqual(numbers(d[3].texts), [...steps(-200, 400, 100), ...steps(0, 16, 2)].sort(), "slide 5");
    const at = (dr: (typeof d)[number], words: string) => dr.texts.find((t) => t.words === words)!;
    const markers = (dr: (typeof d)[number]) => { const key = dr.marks.filter((m) => m.tag === "text" && m.words === "Margin").pop()?.at ?? Infinity; return dr.circles.filter((c) => c.fill === "#9bbb59" && c.at < key - 1); };
    // slides 1 and 5: the line's own categories, Jan, Feb, Mar, three bands across the plot under the columns' four
    // (its labels low, under theirs, as PowerPoint printed them), its points at them
    for (const dr of [d[0], d[3]]) {
      const q = ["Q1", "Q2", "Q3", "Q4"].map((w) => at(dr, w)), j = ["Jan", "Feb", "Mar"].map((w) => at(dr, w)), band = (q[1].x - q[0].x) * 4 / 3;
      assert.ok(j.every((t) => t.y > q[0].y), "under the columns' categories");
      assert.ok(Math.abs(j[1].x - j[0].x - band) < 1e-6 && Math.abs(j[2].x - j[1].x - band) < 1e-6, "three bands across the plot");
      assert.deepEqual(markers(dr).map((c) => Math.round(c.x * 1000)), j.map((t) => Math.round(t.x * 1000)), "the line's points at its own categories");
    }
    assert.deepEqual(chartOf(p, 0).groups.map((g) => g.cats), [["Q1", "Q2", "Q3", "Q4"], ["Jan", "Feb", "Mar"]]);
    // slide 5: its own category axis crossing at the values' max, its line along the plot's top
    {
      const dr = d[3], top = Math.min(...dr.marks.filter((m) => m.tag === "line" && m.a.y1 === m.a.y2 && m.a.stroke === "#000000").map((m) => Number(m.a.y1)));
      assert.ok(top < at(dr, "400").y, "an axis line at the top");
      const zero = at(dr, "0").y, south = dr.marks.filter((m) => m.tag === "rect" && m.a.fill === "#4f81bd" && m.at < dr.marks.filter((x) => x.words === "North").pop()!.at);
      // (the left-hand axis' nought sits 0.35 of its text size below its label's line: a bar below nought ends past it)
      assert.ok(south.some((r) => Number(r.a.y) + Number(r.a.height) > zero + 20), "South's -140 stacked down from nought");
    }
    // slide 3: the line on the bar chart's own axes drawn as PowerPoint drew it: its categories across the plot in
    // four bands, its values up by the value axis' 0 to 250
    {
      const dr = d[1], x0 = at(dr, "0").x, w = at(dr, "250").x - x0, m = markers(dr), band = (at(dr, "Q1").y - at(dr, "Q2").y), y1 = at(dr, "Q1").y - 0.35 * chartOf(p, 2).sizes.axis + band / 2, h = band * 4;
      [12, 18, 9, 21].forEach((v, k) => {
        assert.ok(Math.abs(m[k].x - (x0 + (k + 0.5) * w / 4)) < 1e-6, `point ${k + 1} across, at its category's band`);
        assert.ok(Math.abs(m[k].y - (y1 - (v / 250) * h)) < 1e-6, `point ${k + 1} up, at ${v} of 250`);
      });
    }
  } finally { await close(); }
});
