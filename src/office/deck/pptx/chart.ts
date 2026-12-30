// A chart on a slide, from the values PowerPoint caches inside the chart part (ECMA-376 Part 1 §21.2, DrawingML
// charts: c:strCache / c:numCache). Enough to draw what the chart shows (bars, columns, lines, areas, pies, doughnuts,
// scatter) with its series and point colours, markers, categories, title, legend, axis titles, data labels, its own
// axis bounds when it sets them and its text sizes; a combination chart (a column chart with a line chart in it, a bar
// or area chart with one, a column chart with a scatter chart) group by group, each on its own axes, a second value
// axis at the right included. Reading never changes the part (chart-edit.ts changes it). Pure.
import { colorIn, css, type ColorCtx } from "./color.ts";
import { relsOf, xmlOf, type Pkg } from "./pkg.ts";
import { at, deep, elsOf, every, first, textIn, type X } from "./xml.ts";
import type { Line, Paint } from "./model.ts";

/** What a point's data label shows: its value, its share of the whole (a pie's percent), its category; null: none.
 *  `fmt`: the number format its value is shown in, when the label has one of its own (not linked to the data's). */
export type Label = { val: boolean; pct: boolean; cat: boolean; fmt?: string } | null;
/** A series, in the order the file has them (`idx`: its c:idx). */
export type Series = { name: string; idx: number; color: string | null; values: (number | null)[]; xs?: (number | null)[]; points: (string | null)[]; marker: boolean; line: string | null; labels: Label[];
  /** Its markers' own fill and size in points (c:marker's c:spPr and c:size), null where it sets none. */
  markerColor: string | null; markerSize: number | null };
export type Axis = { min: number | null; max: number | null; unit: number | null };
/** The chart area's or the plot area's own look (its c:spPr): a fill and an outline, null for none, see-through. With
 *  no c:spPr, none: PowerPoint's PDF of its own re-save of charts these edits put in (no c:spPr on the chart or its plot
 *  area) paints no chart area and no plot area, only what's on them. */
export type Look = { fill: Paint | null; line: Line | null };
/** How a slide reads a c:spPr into a look (model.ts: its fills, gradients and theme colours, its lines). */
export type LookOf = (spPr: X | undefined) => Look;
const NO_LOOK: LookOf = () => ({ fill: null, line: null });
/** An axis a group is drawn on (c:catAx, c:valAx, c:dateAx): a category axis ("cat") or a value axis ("val", a scatter
 *  chart's X too); the side it sits on (c:axPos); deleted (c:delete: no labels, no line, its place still the group's);
 *  its own bounds and step; its title; its major gridlines and its own line (null: none); its numbers in percent; and a
 *  category axis' categories in bands between its ticks or on them (the crossBetween of the value axis crossing it:
 *  "between", bands; "midCat", on the ticks, as PowerPoint draws an area chart from edge to edge). */
export type ChartAxis = { kind: "cat" | "val"; pos: "l" | "r" | "b" | "t"; deleted: boolean; scale: Axis; title: string | null; grid: Stroke | null; line: Stroke | null; percent: boolean; bands: boolean;
  /** Where its line crosses the axis across it (c:crosses, c:crossesAt: its own, as PowerPoint draws it: a second value
   *  axis crossing at the categories' max is at the right, a category axis crossing at the values' max at the top),
   *  and where its labels go (c:tickLblPos: beside the line, at the low or high end of the axis across it, or none:
   *  pptxgenjs writes "low", so a category axis crossing at the top keeps its labels at the bottom). */
  crosses: "autoZero" | "min" | "max" | number; labels: "nextTo" | "low" | "high" | "none" };
/** A plot group (c:barChart, c:lineChart…; a combination chart has several, in the file's order): its kind, its
 *  stacking, its bars' gap, the series it draws (their places in `series`), its axes (places in `axes`: `x` its
 *  categories' or X values', `y` its values'; -1 for a pie's or doughnut's, which have none), and its categories. */
export type Group = { type: Chart["type"]; stacked: Chart["stacked"]; gap: number; series: number[]; x: number; y: number;
  /** Its own categories (its first series'; a scatter chart's X values as written), which the category axis it's on
   *  shows and places: a line on a second category axis of its own keeps its own labels and count. */
  cats: string[] };
export type Chart = {
  type: "bar" | "col" | "line" | "area" | "pie" | "doughnut" | "scatter"; cats: string[]; series: Series[]; title: string | null; stacked: "" | "stacked" | "percent";
  /** Every plot group and the axes they're on (the fields beside these, `type`, `stacked`, `axis`, `axisTitles`,
   *  `lines`, `gap`, are the first group's); `legendOrder`: the series in the order the legend lists them
   *  (`legendSeries`). */
  groups: Group[]; axes: ChartAxis[]; legendOrder: number[];
  /** The category (X) axis' and value axis' titles; `labels`: each point's value shown beside it. */
  axisTitles: { cat: string | null; val: string | null }; labels: boolean;
  legend: string | null; palette: string[]; axis: Axis;
  /** Its points vary in colour and its legend lists them, not its series (`legendByPoint`); `names`: each point's name
   *  in the legend, its category (a scatter chart's X value as its cells read: PowerPoint lists "1st Qtr" for a point
   *  whose X is those words). */
  byPoint: boolean; names: string[];
  /** The chart area's look (c:chartSpace's c:spPr), drawn under everything, and the plot area's (c:plotArea's), under
   *  the plot. */
  area: Look; plotArea: Look;
  /** The chart area's corners rounded (c:roundedCorners; with none, rounded, as ECMA-376 has it; PowerPoint writes it, and
   *  its re-saves keep it as it came, 0 or 1). */
  rounded: boolean;
  /** The legend's entries taken away (c:legendEntry, §21.2.2.94, with c:delete: by its idx, its place among the entries). */
  hidden: number[]; sizes: { title: number; axis: number; legend: number }; hole: number; gap: number; percentFormat: boolean;
  colors: { title: string; axis: string; legend: string };
  /** The value axis' major gridlines (null: none), and each axis' own line (null: none, or the axis deleted). */
  lines: { grid: Stroke | null; catAx: Stroke | null; valAx: Stroke | null };
};
export type Stroke = { color: string; width: number };
// CT_Boolean: an element with no val is true (ECMA-376 Part 1, 21.2.3.7)
const yes = (e: X | undefined) => !!e && e.attrs.val !== "0" && e.attrs.val !== "false";
const flags = (d: X | undefined): Label | undefined => {
  if (!d) return undefined;
  if (first(d, "c:delete") && yes(first(d, "c:delete"))) return null;
  const l = { val: yes(first(d, "c:showVal")), pct: yes(first(d, "c:showPercent")), cat: yes(first(d, "c:showCatName")) };
  return l.val || l.pct || l.cat ? l : null;
};
/** What a chart's title shows: its own words; a title of no words of its own shows the series' name on a chart of one
 *  series, "Chart Title" on more (PowerPoint's automatic title); no title element, the automatic one on a chart of one
 *  series unless it's been taken away (c:autoTitleDeleted), as PowerPoint shows it and writes it back. */
export function titleShown(chart: X | undefined, names: string[], words: string): string | null {
  if (first(chart, "c:title")) return words || (names.length === 1 ? names[0] : "Chart Title");
  return !yes(first(chart, "c:autoTitleDeleted")) && names.length === 1 ? names[0] : null;
}
/** Each point's data label, as PowerPoint decides it: the point's own c:dLbl, else its series' c:dLbls, else its
 *  group's (§21.2.2, dLbl and dLbls). */
export function pointLabels(group: X | undefined, ser: X, n: number): Label[] {
  const sd = first(ser, "c:dLbls"), gd = first(group, "c:dLbls"), own = new Map(every(sd, "c:dLbl").map((d) => [Number(first(d, "c:idx")?.attrs.val ?? -1), d]));
  const base = sd ? flags(sd) ?? null : flags(gd) ?? null;
  // (a number format of the label's own: a point's, else its series', else its group's; sourceLinked, the data's)
  const nf = (d: X | undefined) => { const f = first(d, "c:numFmt"), linked = f?.attrs.sourceLinked; return f && linked !== "1" && linked !== "true" ? f.attrs.formatCode : undefined; };
  const baseFmt = nf(sd) ?? nf(gd);
  return Array.from({ length: n }, (_, i) => { const l = own.has(i) ? flags(own.get(i)) ?? null : base, f = nf(own.get(i)) ?? baseFmt; return l && f ? { ...l, fmt: f } : l; });
}
/** Whether a chart's points vary in colour and its legend lists them (categories) rather than its series: by its kind,
 *  then c:varyColors (an element with no val is on; none, off). A pie or doughnut that varies lists its points whatever
 *  its series (a doughnut's rings share them: PowerPoint draws a two-ring doughnut's legend by category); a column,
 *  bar, line or scatter chart only when it varies and has one series; an area chart never (PowerPoint draws a
 *  one-series area chart that varies in one colour under the series' name). Each checked against PowerPoint's own
 *  PDFs on this Mac. One rule for drawing (here) and for editing (chart-edit.ts: which legend entry is whose).
 *  `series`: every series in the plot area. */
export const POINT_LEGEND_KINDS: ReadonlySet<string> = new Set(["c:pieChart", "c:pie3DChart", "c:ofPieChart", "c:doughnutChart"]);
export const ONE_SERIES_POINT_KINDS: ReadonlySet<string> = new Set(["c:barChart", "c:bar3DChart", "c:lineChart", "c:line3DChart", "c:scatterChart"]);
export const legendByPoint = (group: X | undefined, series: number) => !!group && yes(first(group, "c:varyColors")) && (POINT_LEGEND_KINDS.has(group.tag) || (series === 1 && ONE_SERIES_POINT_KINDS.has(group.tag)));
/** A group whose legend entries run the other way: a clustered horizontal bar chart lists its series last first, as
 *  its bars sit from the bottom up (PowerPoint's PDFs on this Mac: one of 2025 and 2026 listed 2026, 2025; a bar chart
 *  with a line chart in it, South, North, then the line's; a 100% stacked bar chart in the file's order; and a legend
 *  entry taken away, c:legendEntry's idx, is its place as listed: idx 0 took South away). Its points, where a
 *  one-series chart lists them, in order. */
export const reversedInLegend = (g: X) => (g.tag === "c:barChart" || g.tag === "c:bar3DChart") && first(g, "c:barDir")?.attrs.val === "bar" && !/stacked/i.test(first(g, "c:grouping")?.attrs.val ?? "clustered");
/** Every series in the order the legend lists them (when it lists series): group by group in the file's order (a
 *  combination's line chart after its columns, or before them when the file has it first: PowerPoint's PDF listed
 *  Target, North, South), each group's in the file's order, a clustered horizontal bar chart's last first. One rule
 *  for drawing (`legendItems`) and for editing (chart-edit.ts: which legend entry is whose). */
export const legendSeries = (groups: X[]): X[] => groups.flatMap((g) => { const ss = every(g, "c:ser"); return reversedInLegend(g) ? [...ss].reverse() : ss; });
/** A series' colour: its own fill, else its line's, else the theme's accent its c:idx picks (not its place or its
 *  c:order: PowerPoint painted a third series of idx 3 in accent 4, its PDF of a deck these edits made). */
export const seriesColor = (c: Chart, j: number) => c.series[j]?.color ?? c.series[j]?.line ?? c.palette[(c.series[j]?.idx ?? j) % c.palette.length];
/** A point's colour: its own (c:dPt), else, where the chart's points vary, the theme's accent for its place, else its
 *  series'. */
export const pointColor = (c: Chart, j: number, i: number) => c.series[j]?.points[i] ?? (c.byPoint ? c.palette[i % c.palette.length] : seriesColor(c, j));
/** The legend's entries as the chart draws them: each category in its point's colour where the points vary, else each
 *  series in its colour; one taken away left out. (A trendline's entry, which follows these, isn't drawn: nor is the
 *  trendline.) */
export const legendItems = (c: Chart): LegendItem[] =>
  (c.byPoint ? c.names.map((name, i) => keyed(c, 0, name, pointColor(c, 0, i))) : c.legendOrder.map((j) => keyed(c, j, c.series[j].name, seriesColor(c, j)))).filter((_, i) => !c.hidden.includes(i));
/** A legend entry: its words, its colour, and its key as PowerPoint draws it: a line series' a short line (with its
 *  marker where the series shows them), a scatter series' its marker, any other a square (its PDFs: a column chart
 *  with a line chart in it lists North and South by squares, Margin by a line with a dot). */
export type LegendItem = { name: string; color: string; key: "box" | "line" | "dot"; marker: string | null };
function keyed(c: Chart, j: number, name: string, color: string): LegendItem {
  const t = c.groups.find((g) => g.series.includes(j))?.type ?? c.type, s = c.series[j];
  return { name, color, key: t === "line" ? "line" : t === "scatter" ? "dot" : "box", marker: (t === "line" || t === "scatter") && s?.marker ? s.markerColor ?? color : null };
}
/** A legend key's width: a line's longer than a square. */
export const keyWidth = (it: LegendItem, ls: number) => (it.key === "line" ? ls * 1.8 : ls * 0.7);
/** The legend's room on a chart `w` wide, its words `ls` points: where it goes (null for none, as when every entry is
 *  taken away), its entries, and the width it takes at the side or the height above or below. */
export function legendBox(c: Chart, w: number, ls: number): { items: LegendItem[]; pos: string | null; side: boolean; w: number; h: number } {
  const items = legendItems(c), pos = items.length ? c.legend : null, side = pos === "r" || pos === "l" || pos === "tr";
  return { items, pos, side, w: pos && side ? Math.min(w * 0.3, Math.max(...items.map((it) => it.name.length * ls * 0.55 + keyWidth(it, ls))) + ls * 1.5) : 0, h: pos && !side ? ls * 2.2 : 0 };
}
/** A pie's slice (r0 0) or a doughnut ring's (r0 its inner radius) from angle a to b, radians clockwise from three
 *  o'clock, as an SVG path: its outer arc, then its inner arc back, so nothing inside the ring is painted (a slice
 *  that's see-through shows what's behind the chart, never another ring); the whole ring two circles, filled even-odd. */
export function sectorPath(cx: number, cy: number, r0: number, r1: number, a: number, b: number): { d: string; evenOdd: boolean } {
  const at = (r: number, t: number) => `${cx + r * Math.cos(t)} ${cy + r * Math.sin(t)}`, circle = (r: number) => `M${cx - r} ${cy}A${r} ${r} 0 1 1 ${cx + r} ${cy}A${r} ${r} 0 1 1 ${cx - r} ${cy}Z`;
  if (b - a >= 2 * Math.PI - 1e-9) return { d: circle(r1) + (r0 > 0 ? circle(r0) : ""), evenOdd: r0 > 0 };
  const large = b - a > Math.PI ? 1 : 0;
  if (r0 <= 0) return { d: `M${cx} ${cy}L${at(r1, a)}A${r1} ${r1} 0 ${large} 1 ${at(r1, b)}Z`, evenOdd: false };
  return { d: `M${at(r1, a)}A${r1} ${r1} 0 ${large} 1 ${at(r1, b)}L${at(r0, b)}A${r0} ${r0} 0 ${large} 0 ${at(r0, a)}Z`, evenOdd: false };
}
const KINDS: Record<string, Chart["type"]> = { "c:barChart": "col", "c:bar3DChart": "col", "c:lineChart": "line", "c:line3DChart": "line", "c:areaChart": "area", "c:area3DChart": "area", "c:pieChart": "pie", "c:pie3DChart": "pie", "c:ofPieChart": "pie", "c:doughnutChart": "doughnut", "c:scatterChart": "scatter", "c:bubbleChart": "scatter", "c:radarChart": "line", "c:stockChart": "line" };

const cache = (ref: X | undefined): string[] => {
  const c = deep(ref, "c:strCache")[0] ?? deep(ref, "c:numCache")[0] ?? deep(ref, "c:multiLvlStrCache")[0];
  if (!c) { const lit = first(ref, "c:strLit") ?? first(ref, "c:numLit"); if (!lit) return []; return ptsOf(lit); }
  return ptsOf(c.tag === "c:multiLvlStrCache" ? first(c, "c:lvl") ?? c : c);
};
function ptsOf(c: X): string[] {
  const n = Number(first(c, "c:ptCount")?.attrs.val ?? 0), out: string[] = Array(n).fill("");
  for (const p of every(c, "c:pt")) out[Number(p.attrs.idx ?? 0)] = textIn(first(p, "c:v"));
  return out;
}
const num = (s: string) => (s === "" || isNaN(Number(s)) ? null : Number(s));
const fillOf = (spPr: X | undefined, cc: ColorCtx) => { const f = first(spPr, "a:solidFill") ?? first(first(spPr, "a:ln"), "a:solidFill"); return f ? css(colorIn(f, cc)) : null; };
// a text size the chart sets (c:txPr / a rich title), in points
const sizeIn = (x: X | undefined) => { const d = deep(x, "a:defRPr").find((e) => e.attrs.sz) ?? deep(x, "a:rPr").find((e) => e.attrs.sz); return d ? Number(d.attrs.sz) / 100 : null; };
// and the colour it sets for that text (PowerPoint's default chart text is a dark grey)
const colorOfText = (x: X | undefined, cc: ColorCtx) => { const f = [...deep(x, "a:rPr"), ...deep(x, "a:defRPr")].map((e) => first(e, "a:solidFill")).find(Boolean); return f ? css(colorIn(f, cc)) : null; };

/** What a chart's text and lines are when it says nothing of its own: its style part's entries (cs:chartStyle, Office
 *  2013 and later: "the defaults for a style number", Microsoft's Open Specifications support), else what PowerPoint
 *  draws a chart of c:style 2 (or none, which it saves as 2) in: black words, black lines a point wide (its PDFs of
 *  every chart these edits put in, which have no c:style; the dark styles, 41 to 48, aren't drawn here). */
function styleDefaults(pkg: Pkg, part: string, cc: ColorCtx, look: LookOf) {
  const rel = relsOf(pkg, part).find((r) => r.type.endsWith("/chartStyle")), cs = rel ? xmlOf(pkg, rel.part) : undefined;
  const text = (tag: string) => { const e = first(cs, tag), f = first(first(e, "cs:defRPr"), "a:solidFill"), c = f ? colorIn(f, cc) : colorIn(first(e, "cs:fontRef"), cc); return c ? css(c) : "#000000"; };
  const line = (tag: string): Stroke | null => {
    const e = first(cs, tag), ln = first(first(e, "cs:spPr"), "a:ln"), fill = elsOf(ln).find((k) => /^a:(noFill|solidFill|gradFill|pattFill)$/.test(k.tag));
    if (fill?.tag === "a:noFill") return null;
    const own = fill ? look(first(e, "cs:spPr")).line : null, ref = colorIn(first(e, "cs:lnRef"), cc);
    return own ? { color: own.color, width: own.width } : ref ? { color: css(ref), width: Number(ln?.attrs.w ?? 9525) / 12700 } : e ? null : { color: "#000000", width: 1 };
  };
  return { text, line };
}
/** A line the chart sets for itself (an axis', its gridlines': a:ln in their c:spPr): its colour and width; a line of
 *  none, null; none set, its style's. */
function strokeOf(spPr: X | undefined, look: LookOf, dflt: () => Stroke | null): Stroke | null {
  const ln = first(spPr, "a:ln"), fill = elsOf(ln).find((k) => /^a:(noFill|solidFill|gradFill|pattFill)$/.test(k.tag));
  if (fill?.tag === "a:noFill") return null;
  const own = fill ? look(spPr).line : null, d = dflt();
  return own ? { color: own.color, width: own.width } : d && ln?.attrs.w ? { ...d, width: Number(ln.attrs.w) / 12700 } : d;
}

export function readChart(pkg: Pkg, part: string, cc: ColorCtx, look: LookOf = NO_LOOK): Chart | null {
  const x = xmlOf(pkg, part);
  const chart = at(x, "c:chart"), plot = first(chart, "c:plotArea");
  const gs = elsOf(plot).filter((k) => KINDS[k.tag]), group = gs[0];
  if (!group) return null;
  const style = styleDefaults(pkg, part, cc, look);
  const words = (tt: X | undefined) => { const rich = at(tt, "c:tx", "c:rich"); return rich ? every(rich, "a:p").map((p) => deep(p, "a:t").map(textIn).join("")).join("\n") : cache(first(first(tt, "c:tx"), "c:strRef")).join(""); };
  const v = (e: X | undefined) => (e?.attrs.val !== undefined ? Number(e.attrs.val) : null);
  const kindOf = (g: X): Chart["type"] => (KINDS[g.tag] === "col" && first(g, "c:barDir")?.attrs.val === "bar" ? "bar" : KINDS[g.tag]);
  const stackOf = (g: X): Chart["stacked"] => { const gr = first(g, "c:grouping")?.attrs.val ?? ""; return gr === "percentStacked" ? "percent" : gr === "stacked" ? "stacked" : ""; };
  // the axes, each read once, in the order the groups name them (one a group names that isn't there: a plain one where
  // that group's would sit, with no line and no gridlines)
  const axisEls = elsOf(plot).filter((k) => /^c:(cat|val|date|ser)Ax$/.test(k.tag)), axes: ChartAxis[] = [], axisAt = new Map<X, number>();
  const axisOf = (el: X | undefined, role: "x" | "y", across: boolean, bands: boolean): number => {
    if (el && axisAt.has(el)) return axisAt.get(el)!;
    const kind = el ? (el.tag === "c:valAx" ? "val" : "cat") : role === "x" ? "cat" : "val", deleted = yes(first(el, "c:delete")), sc = first(el, "c:scaling");
    axes.push({
      kind, pos: (first(el, "c:axPos")?.attrs.val ?? (role === "x" ? (across ? "l" : "b") : across ? "b" : "l")) as ChartAxis["pos"], deleted,
      scale: { min: v(first(sc, "c:min")), max: v(first(sc, "c:max")), unit: v(first(el, "c:majorUnit")) }, title: first(el, "c:title") ? words(first(el, "c:title")) : null,
      grid: first(el, "c:majorGridlines") ? strokeOf(first(first(el, "c:majorGridlines"), "c:spPr"), look, () => style.line("cs:gridlineMajor")) : null,
      line: !el || deleted ? null : strokeOf(first(el, "c:spPr"), look, () => style.line(kind === "val" ? "cs:valueAxis" : "cs:categoryAxis")),
      percent: /%/.test(first(el, "c:numFmt")?.attrs.formatCode ?? ""), bands,
      crosses: first(el, "c:crossesAt") ? Number(first(el, "c:crossesAt")!.attrs.val) : ((first(el, "c:crosses")?.attrs.val ?? "autoZero") as "autoZero" | "min" | "max"),
      labels: (first(el, "c:tickLblPos")?.attrs.val ?? "nextTo") as ChartAxis["labels"],
    });
    if (el) axisAt.set(el, axes.length - 1);
    return axes.length - 1;
  };
  // each group: its series (in the order the file has them, the order Office draws, stacks and lists them in: c:order
  // moves only a series a filter hid, as Microsoft's Open Specifications support answered for the product group;
  // legendKeys in chart-edit.ts reads them in the same order), and its axes: the category (or a scatter chart's X)
  // axis, then the value axis
  const series: Series[] = [], groups: Group[] = [], placeOf = new Map<X, number>();
  let x0El: X | undefined, y0El: X | undefined;
  for (const g of gs) {
    const type = kindOf(g), pie = type === "pie" || type === "doughnut";
    const mv = first(g, "c:marker")?.attrs.val, groupMarker = mv !== "0" && mv !== "false";
    const ids = every(g, "c:axId").map((a) => a.attrs.val);
    let [xAx, yAx] = ids.map((id) => axisEls.find((a) => first(a, "c:axId")?.attrs.val === id));
    if (xAx?.tag === "c:valAx" && yAx && (yAx.tag !== "c:valAx" || (["b", "t"].includes(first(yAx, "c:axPos")?.attrs.val ?? "") && !["b", "t"].includes(first(xAx, "c:axPos")?.attrs.val ?? "")))) [xAx, yAx] = [yAx, xAx];
    if (g === group) [x0El, y0El] = [xAx, yAx];
    const xi = pie ? -1 : axisOf(xAx, "x", type === "bar", first(yAx, "c:crossBetween")?.attrs.val !== "midCat"), yi = pie ? -1 : axisOf(yAx, "y", type === "bar", true);
    const from = series.length;
    for (const s of every(g, "c:ser")) {
      const spPr = first(s, "c:spPr"), vals = type === "scatter" ? first(s, "c:yVal") : first(s, "c:val"), n = cache(vals).length, mk = first(s, "c:marker");
      const points: (string | null)[] = Array(n).fill(null);
      for (const d of every(s, "c:dPt")) points[Number(first(d, "c:idx")?.attrs.val ?? 0)] = fillOf(first(d, "c:spPr"), cc);
      const sym = first(mk, "c:symbol")?.attrs.val, mf = first(first(mk, "c:spPr"), "a:solidFill");
      placeOf.set(s, series.length);
      series.push({
        name: cache(first(s, "c:tx"))[0] ?? (textIn(first(s, "c:tx")) || `Series ${series.length + 1}`), idx: Number(first(s, "c:idx")?.attrs.val ?? series.length),
        color: first(spPr, "a:solidFill") ? fillOf(spPr, cc) : null, line: first(first(spPr, "a:ln"), "a:solidFill") ? css(colorIn(first(first(spPr, "a:ln"), "a:solidFill"), cc)) : null,
        values: cache(vals).map(num), points, labels: pointLabels(g, s, n), marker: type === "line" || type === "scatter" ? (sym ? sym !== "none" : groupMarker) : false,
        markerColor: mf ? css(colorIn(mf, cc)) : null, markerSize: v(first(mk, "c:size")),
        ...(type === "scatter" ? { xs: cache(first(s, "c:xVal")).map(num) } : {}),
      });
    }
    const s0 = every(g, "c:ser")[0], own = cache(type === "scatter" ? first(s0, "c:xVal") : first(s0, "c:cat"));
    groups.push({ type, stacked: stackOf(g), gap: Number(first(g, "c:gapWidth")?.attrs.val ?? 150) / 100, series: Array.from({ length: series.length - from }, (_, k) => from + k), x: xi, y: yi, cats: own.length ? own : (series[from]?.values ?? []).map((_, i) => String(i + 1)) });
  }
  const type = groups[0].type, ser0 = every(group, "c:ser")[0], cats = cache(first(ser0, "c:cat")), xNames = type === "scatter" ? cache(first(ser0, "c:xVal")) : [];
  const t = first(chart, "c:title");
  const title = titleShown(chart, series.map((s) => s.name), t ? words(t) : "");
  const accents = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].map((k) => `#${cc.scheme[k] ?? "888888"}`);
  // the first group's axes say what the fields beside `groups` say
  const xA = axes[groups[0].x], yA = axes[groups[0].y];
  const valAx = y0El?.tag === "c:valAx" ? y0El : first(plot, "c:valAx"), scaling = first(valAx, "c:scaling");
  const labels = series.some((s) => s.labels.some((l) => !!l));
  const base = sizeIn(first(x, "c:txPr")) ?? 10;
  return {
    type, cats: cats.length ? cats : (series[0]?.values ?? []).map((_, i) => String(i + 1)), series, title, groups, axes, legendOrder: legendSeries(gs).map((s) => placeOf.get(s)!),
    names: xNames.length ? xNames : cats.length ? cats : (series[0]?.values ?? []).map((_, i) => String(i + 1)),
    axisTitles: { cat: xA?.title ?? null, val: yA?.title ?? null }, labels,
    stacked: stackOf(group),
    legend: first(chart, "c:legend") ? at(chart, "c:legend", "c:legendPos")?.attrs.val ?? "r" : null, palette: accents,
    byPoint: legendByPoint(group, series.length),
    area: look(first(x, "c:spPr")), plotArea: look(first(plot, "c:spPr")), rounded: first(x, "c:roundedCorners") ? yes(first(x, "c:roundedCorners")) : true,
    hidden: every(first(chart, "c:legend"), "c:legendEntry").filter((e) => yes(first(e, "c:delete"))).map((e) => Number(first(e, "c:idx")?.attrs.val ?? -1)),
    axis: { min: v(first(scaling, "c:min")), max: v(first(scaling, "c:max")), unit: v(first(valAx, "c:majorUnit")) },
    sizes: { title: sizeIn(t) ?? base * 1.4, axis: sizeIn(first(valAx, "c:txPr")) ?? sizeIn(first(first(plot, "c:catAx"), "c:txPr")) ?? base, legend: sizeIn(first(first(chart, "c:legend"), "c:txPr")) ?? base },
    hole: Number(first(group, "c:holeSize")?.attrs.val ?? 50) / 100, gap: groups[0].gap,
    percentFormat: /%/.test(first(valAx, "c:numFmt")?.attrs.formatCode ?? ""),
    colors: {
      title: colorOfText(t, cc) ?? colorOfText(first(x, "c:txPr"), cc) ?? style.text("cs:title"),
      axis: colorOfText(first(valAx, "c:txPr"), cc) ?? colorOfText(first(first(plot, "c:catAx"), "c:txPr"), cc) ?? colorOfText(first(x, "c:txPr"), cc) ?? style.text("cs:valueAxis"),
      legend: colorOfText(first(first(chart, "c:legend"), "c:txPr"), cc) ?? colorOfText(first(x, "c:txPr"), cc) ?? style.text("cs:legend"),
    },
    lines: { grid: yA?.grid ?? null, catAx: xA?.line ?? null, valAx: yA?.line ?? null },
  };
}

/** The value axis as PowerPoint lays it out: the smallest step of 1, 2 or 5 × 10ⁿ that keeps it to ten intervals at
 *  most, the top a step past the largest value plus a little room; an axis across the chart (`room.across`, `len`
 *  points long) also keeps each interval at least 50 points wide. The chart's own min / max / step win. Fitted to
 *  PowerPoint's PDFs on this Mac, not a published rule: up the side, 27 drawn 0–30 by 5, 190 0–200 by 20, 220 0–250
 *  by 50, 21 0–25 by 5, 380 0–400 by 50, 8.2 0–9 by 1; across, 27 on 270 points 0–30 by 10 (by 5 would be 45 points
 *  an interval), 220 on 550 points 0–250 by 50, 8.2 on 581 points 0–9 by 1 (64 points), a scatter chart's X of 4 on
 *  622 points 0–4.5 by 0.5. */
export function valueAxis(lo: number, hi: number, a: Axis, room?: { len: number; across: boolean }): { min: number; max: number; unit: number } {
  const min0 = a.min ?? (lo < 0 ? lo : 0), range = Math.max(Math.max(a.max ?? hi, min0 + 1e-9) - min0, 1e-9);
  const ends = (unit: number) => ({ max: a.max ?? Math.ceil((hi + range * 0.05) / unit) * unit, min: a.min ?? (lo < 0 ? Math.floor((lo - range * 0.05) / unit) * unit : min0) });
  let unit = a.unit ?? 0;
  if (!unit) {
    const p = 10 ** Math.floor(Math.log10(range)) / 100;
    for (const f of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]) {
      unit = Number((p * f).toPrecision(12));
      const e = ends(unit), k = Math.round((e.max - e.min) / unit);
      if (k <= 10 && (!room?.across || room.len / k >= 50)) break;
    }
  }
  return { ...ends(unit), unit };
}
