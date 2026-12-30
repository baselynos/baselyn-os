// Charts on a slide, changed: their data (the grid PowerPoint's Edit Data shows: categories, series and values, from the
// chart part's cached values and its embedded workbook), their type, title, axis titles, legend and data labels, and a
// new chart put in from a small table. Built from ECMA-376 Part 1 §21.2 (DrawingML charts: CT_ChartSpace, CT_Chart,
// CT_PlotArea, the chart groups and their series, CT_StrRef / CT_NumRef / CT_StrLit / CT_NumLit and their caches,
// CT_Title, CT_Legend, CT_DLbls, CT_CatAx / CT_ValAx) and Part 2 (the embedded workbook, a package relationship of the
// chart part), and from what PowerPoint does with the file (office-check: its re-save of a deck edited here keeps the
// values). The workbook is patched through the Spreadsheets package code (xlsx-read.ts, xlsx-write.ts: what an edit
// doesn't change goes back as it came, and its own save checks run), and every c:f reference points at the cells
// written; the caches are then read from those cells, as PowerPoint writes them. The chart part is patched in place:
// what an edit doesn't change (colours, fonts, layout, extensions) stays as the file had it. Loaded by the editor only
// when a chart is changed or put in (it carries the spreadsheet engine). Pure.
import { unzipSync, zipSync, type Zippable } from "fflate";
import { OS_AUTHOR } from "../../../lib/office.ts";
import { readPackage } from "../../sheet/xlsx-read.ts";
import { writePackage } from "../../sheet/xlsx-write.ts";
import { spillAt } from "../../sheet/engine.ts";
import { shown, syncTables, wholeArrays } from "../../sheet/ops.ts";
import { colIndex, colName, eachCell, editor, fromRows, getCell, newBook, parseRect, sheetIndex, withSheet, type Book, type Cell, type Rect, type Scalar, type Sheet } from "../../sheet/model.ts";
import { nextColId, type Table } from "../../sheet/table.ts";
import { addRel, bytesOf, ensureDefault, freeName, has, relById, setOverride, withParts, xmlOf, type Pkg } from "./pkg.ts";
import { clone, deep, el, elsOf, every, first, isX, put, textIn, trimS, type X } from "./xml.ts";
import { EMU, find, formsOf, idMaker, insertShapes, treeOf } from "./edit.ts";
import { parasFromEdit, readParas, writeParas } from "./text.ts";
import { legendByPoint, legendSeries, pointLabels, titleShown } from "./chart.ts";
import { chartProblems, newProblems, workbookFaults } from "./check.ts";
import { catsAreNumbers, numIn, type ChartChange } from "./chart-grid.ts";
import { AXES, AX_ORDER, CHART_ORDER, DLBLS_FLAGS, DLBLS_ORDER, DLBL_ORDER, FAMILY, GROUP_ORDER, LEGEND_ORDER, MARKER_ORDER, SER_ORDER, TITLE_ORDER } from "./chart-schema.ts";

export const CT_CHART = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";
export const CT_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
export const RT_CHART = REL + "chart", RT_PACKAGE = REL + "package";
export const CHART_URI = "http://schemas.openxmlformats.org/drawingml/2006/chart";

export type ChartKind = "col" | "bar" | "line" | "area" | "pie" | "doughnut" | "scatter";
export type Stack = "" | "stacked" | "percent";
export type LegendPos = "r" | "l" | "t" | "b" | "tr";
/** The data a chart shows, as the grid shows it: a row per category (for a scatter chart, its X values), a column per
 *  series. `from`: the series of the chart it is (its place among them as read); none for a series added. `rows`: the
 *  row each is (as read; null for one added, after the others); without it, the rows read, in order, then new ones. */
export type ChartData = { cats: string[]; rows?: (number | null)[]; series: { name: string; values: (number | null)[]; from?: number }[]; typed?: Typed };
/** What the owner typed in the grid, by place in the grid as sent: a category (its row), a series' name (its place
 *  among the series), a value ([series, row]). An edit writes only these, and every cell of a row or series added;
 *  nothing else is ever taken for typed, however its value reads now (a RAND() worked out again reads otherwise).
 *  The panel keeps it from its own input events (chart-grid.ts); an edit without it is refused. */
export type Typed = { cats: number[]; names: number[]; values: [number, number][] };
/** What can't be done to a chart here, and why (null: it can). */
export type Can = { data: string | null; grow: string | null; cats: string | null; kind: string | null };
export type ChartInfo = {
  part: string; kind: ChartKind | null; stack: Stack; data: ChartData; numericCats: boolean;
  /** The chart has no categories of its own (they're 1, 2, 3…): the grid's first column isn't edited. */
  autoCats: boolean;
  title: string | null; axes: { cat: string | null; val: string | null } | null; legend: LegendPos | null; labels: boolean;
  workbook: "embedded" | "linked" | "none"; can: Can;
  /** What's wrong with the embedded workbook as it came, in a sentence (kept as it is: the panel says so), or null. */
  workbookNote: string | null;
};

// ── Finding a chart ──────────────────────────────────────
/** The chart part a frame on a slide shows (its c:chart's relationship), or null. */
export function chartPartOf(pkg: Pkg, slidePart: string, key: string): string | null {
  const x = xmlOf(pkg, slidePart), f = x ? find(x, key) : null;
  if (!f) return null;
  const c = formsOf(f.el).map((one) => deep(one, "c:chart")[0]).find(Boolean);
  const rel = relById(pkg, slidePart, c?.attrs["r:id"]);
  return rel && !rel.external && has(pkg, rel.part) ? rel.part : null;
}
const need = (pkg: Pkg, slidePart: string, key: string): string => {
  const part = chartPartOf(pkg, slidePart, key);
  if (!part) throw new Error("That chart isn't there any more, so nothing was changed.");
  return part;
};

const GROUP_OF: Record<ChartKind, string> = { col: "c:barChart", bar: "c:barChart", line: "c:lineChart", area: "c:areaChart", pie: "c:pieChart", doughnut: "c:doughnutChart", scatter: "c:scatterChart" };
const familyOf = (k: ChartKind): keyof typeof SER_ORDER => (k === "col" ? "bar" : k === "doughnut" ? "pie" : k);
const v = (tag: string, val: string | number) => el(tag, { val });
const on = (e: X | undefined) => !!e && e.attrs.val !== "0" && e.attrs.val !== "false"; // CT_Boolean: no val is true

// ── Reading ──────────────────────────────────────────────
const groupsOf = (plot: X | undefined) => elsOf(plot).filter((k) => FAMILY[k.tag]);
const seriesOf = (plot: X | undefined) => groupsOf(plot).flatMap((g) => every(g, "c:ser"));
/** A data source's points (a cache, or a literal): text by index, as long as its ptCount. */
function points(src: X | undefined): string[] {
  if (!src) return [];
  const body = first(src, "c:strRef") ?? first(src, "c:numRef") ?? first(src, "c:multiLvlStrRef") ?? src;
  let c = first(body, "c:strCache") ?? first(body, "c:numCache") ?? first(body, "c:multiLvlStrCache") ?? first(src, "c:strLit") ?? first(src, "c:numLit");
  if (!c) return [];
  if (c.tag === "c:multiLvlStrCache") c = first(c, "c:lvl") ?? c;
  const n = Number(first(c, "c:ptCount")?.attrs.val ?? 0), out: string[] = Array(Math.max(0, Math.min(n, 100_000))).fill("");
  for (const p of every(c, "c:pt")) { const i = Number(p.attrs.idx ?? 0); if (i >= 0 && i < out.length) out[i] = textIn(first(p, "c:v")); }
  if (c.tag === "c:multiLvlStrCache" || first(c, "c:ptCount") === undefined) for (const p of every(c, "c:pt")) { const i = Number(p.attrs.idx ?? 0); if (i >= out.length) out[i] = textIn(first(p, "c:v")); }
  return out;
}
// (a number typed or cached, read as the panel reads it: chart-grid.ts numIn, the one reading both share)
const numOf = (s: string) => numIn(s) ?? null;
const formulaOf = (src: X | undefined) => { const r = first(src, "c:strRef") ?? first(src, "c:numRef") ?? first(src, "c:multiLvlStrRef"); return r ? textIn(first(r, "c:f")) : null; };
const catsOf = (ser: X) => first(ser, "c:cat") ?? first(ser, "c:xVal");
/** Categories of more than one level (a multi-level reference whose cache has two or more c:lvl): kept as they are.
 *  One level is plain categories (PowerPoint writes such a one back as a c:strRef). */
const multiLevel = (ser: X) => every(deep(catsOf(ser), "c:multiLvlStrCache")[0], "c:lvl").length > 1 || !!first(catsOf(ser), "c:multiLvlStrLit");
const valsOf = (ser: X) => first(ser, "c:val") ?? first(ser, "c:yVal");
const nameOf = (ser: X) => { const tx = first(ser, "c:tx"); return tx ? points(tx)[0] ?? textIn(first(tx, "c:v")) : ""; };
/** The kind of chart it is, as the seven offered here read it (null: a kind not offered here). */
function kindOf(plot: X | undefined): { kind: ChartKind | null; stack: Stack } {
  const g = groupsOf(plot)[0];
  if (!g) return { kind: null, stack: "" };
  const grouping = first(g, "c:grouping")?.attrs.val ?? "";
  const stack: Stack = grouping === "percentStacked" ? "percent" : grouping === "stacked" ? "stacked" : "";
  const t = g.tag;
  const kind: ChartKind | null = t === "c:barChart" || t === "c:bar3DChart" ? (first(g, "c:barDir")?.attrs.val === "bar" ? "bar" : "col")
    : t === "c:lineChart" || t === "c:line3DChart" ? "line" : t === "c:areaChart" || t === "c:area3DChart" ? "area" : t === "c:pieChart" || t === "c:pie3DChart" || t === "c:ofPieChart" ? "pie"
    : t === "c:doughnutChart" ? "doughnut" : t === "c:scatterChart" ? "scatter" : null;
  return { kind, stack: kind === "pie" || kind === "doughnut" || kind === "scatter" ? "" : stack };
}
/** A title's words (each paragraph a line), or what an automatic title shows, or null for none. */
function titleText(t: X | undefined): string | null {
  if (!t) return null;
  const rich = first(first(t, "c:tx"), "c:rich");
  if (rich) return every(rich, "a:p").map((p) => deep(p, "a:t").map(textIn).join("")).join("\n");
  const ref = points(first(t, "c:tx"));
  return ref.length ? ref.join("") : "";
}
/** The category (X) axis and the value (Y) axis of the chart's first group: by its axIds, the category one first. */
function axisPair(plot: X | undefined): [X | undefined, X | undefined] {
  const g = groupsOf(plot)[0], ids = every(g, "c:axId").map((a) => a.attrs.val), axes = elsOf(plot).filter((k) => AXES.includes(k.tag));
  const byId = (id: string | undefined) => axes.find((a) => first(a, "c:axId")?.attrs.val === id);
  const a = byId(ids[0]), b = byId(ids[1]);
  if (!a || !b) return [undefined, undefined];
  // (a scatter chart's two are value axes: its X axis is the one along the bottom or top)
  if (a.tag === "c:valAx" && b.tag !== "c:valAx") return [b, a];
  if (a.tag === "c:valAx" && b.tag === "c:valAx") { const flat = (x: X) => ["b", "t"].includes(first(x, "c:axPos")?.attrs.val ?? ""); return flat(b) && !flat(a) ? [b, a] : [a, b]; }
  return [a, b];
}
// (on when any point shows a label, as PowerPoint decides each point's: chart.ts pointLabels)
const labelsOn = (plot: X | undefined) => groupsOf(plot).some((g) => every(g, "c:ser").some((s) => pointLabels(g, s, Math.max(1, points(valsOf(s)).length)).some((l) => !!l)));
const LEGENDS = new Set(["r", "l", "t", "b", "tr"]);

/** A chart's facts, as the chart panel shows them. */
export function chartInfo(pkg: Pkg, slidePart: string, key: string): ChartInfo {
  const part = need(pkg, slidePart, key), x = xmlOf(pkg, part)!;
  const chart = first(x, "c:chart"), plot = first(chart, "c:plotArea"), { kind, stack } = kindOf(plot);
  const m = mapOf(pkg, part), sers = m.sers, data = gridOf(m);
  const [ca, va] = axisPair(plot);
  const lp = first(chart, "c:legend") ? first(first(chart, "c:legend"), "c:legendPos")?.attrs.val ?? "r" : null;
  const cats0 = sers[0] ? points(catsOf(sers[0])) : [];
  const scatterXs = kind === "scatter" && sers.length > 1 && sers.some((s) => JSON.stringify(points(catsOf(s))) !== JSON.stringify(cats0));
  const can: Can = {
    data: !kind ? "This kind of chart can't be edited here; it's kept as it is." : !sers.length ? "This chart has no series to edit." : scatterXs ? "Each series of this scatter chart has X values of its own, so its data is edited in PowerPoint." : m.why,
    grow: m.grow, cats: m.catsWhy,
    kind: !kind ? "This kind of chart can't be changed to another here." : null,
  };
  return {
    // (categories as numbers where the chart holds them so: a scatter chart's X values usually, never words it has)
    part, kind, stack, data, autoCats: !sers.some((s) => catsOf(s)), numericCats: !!(sers[0] && (first(catsOf(sers[0]), "c:numRef") || first(catsOf(sers[0]), "c:numLit"))),
    // (an automatic title shows the series' name, or PowerPoint's "Chart Title" for more than one: chart.ts titleShown)
    title: titleShown(chart, sers.map(nameOf), first(first(chart, "c:title"), "c:tx") ? titleText(first(chart, "c:title")) ?? "" : ""),
    axes: ca && va ? { cat: first(ca, "c:title") ? titleText(first(ca, "c:title")) : null, val: first(va, "c:title") ? titleText(first(va, "c:title")) : null } : null,
    legend: lp && LEGENDS.has(lp) ? (lp as LegendPos) : lp ? "r" : null, labels: labelsOn(plot), workbook: m.wb.kind, can,
    workbookNote: noteOf(m.wb.kind === "embedded" ? workbookFaults(bytesOf(pkg, m.wb.part!)!) : []),
  };
}

/** A workbook's faults as the panel says them: what it has, that it's kept, and what Excel may do about it. */
const noteOf = (faults: string[]) => (faults.length ? `This chart's workbook has ${faults.join("; and ")}. It's kept as it came; Excel may repair it if the data is edited there.` : null);

// ── Where every cell of the grid is ──────────────────────
// The grid is an exact map of addresses: each series' values, its name and the categories are read from the cells
// their own references name (each on its own sheet), and an edit writes exactly the cells whose values it changes.
// Rows and series added go only into empty cells next to the chart's own (anything there refuses it, with a sentence);
// one taken away moves the cells of its own reference only (formulas among them refuse it), and a series taken away
// leaves its cells as they are.
type Ref = { pre: string; sheet: string; r1: number; c1: number; r2: number; c2: number };
/** A c:f that's one rectangle of one sheet (Sheet1!$B$2:$B$5, 'My data'!$A$1): its sheet as written and its cells. */
export function parseRef(f: string | null): Ref | null {
  if (!f) return null;
  const m = /^(?:'((?:[^']|'')+)'|([^'!:()[\],]+))!\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$/.exec(trimS(f));
  if (!m) return null;
  const sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2], pre = m[1] !== undefined ? `'${m[1]}'` : m[2];
  const c1 = colIndex(m[3]), r1 = Number(m[4]) - 1, c2 = m[5] ? colIndex(m[5]) : c1, r2 = m[6] ? Number(m[6]) - 1 : r1;
  if (r1 < 0 || r2 < 0) return null;
  return { pre, sheet, r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
}
const refText = (pre: string, q: Rect) => `${pre}!$${colName(q.c1)}$${q.r1 + 1}${q.r1 === q.r2 && q.c1 === q.c2 ? "" : `:$${colName(q.c2)}$${q.r2 + 1}`}`;
/** A run of cells one wide (down a column) or one tall (along a row) on one sheet: a series' values, its name, the
 *  categories. `line`: its column (row); `first`: where it starts along it; `len`: how many cells. */
type Vec = { si: number; pre: string; dir: "col" | "row"; line: number; first: number; len: number };
const vecOf = (q: Ref, si: number, prefer: "col" | "row" = "col"): Vec | null =>
  q.c1 === q.c2 && (q.r1 !== q.r2 || prefer === "col") ? { si, pre: q.pre, dir: "col", line: q.c1, first: q.r1, len: q.r2 - q.r1 + 1 }
    : q.r1 === q.r2 ? { si, pre: q.pre, dir: "row", line: q.r1, first: q.c1, len: q.c2 - q.c1 + 1 } : null;
const cellAt = (v: Vec, k: number) => (v.dir === "col" ? { r: v.first + k, c: v.line } : { r: v.line, c: v.first + k });
const vecText = (v: Vec) => { const a = cellAt(v, 0), b = cellAt(v, Math.max(0, v.len - 1)); return refText(v.pre, { r1: a.r, c1: a.c, r2: b.r, c2: b.c }); };
const vecRect = (v: Vec): Rect => { const a = cellAt(v, 0), b = cellAt(v, Math.max(0, v.len - 1)); return { r1: a.r, c1: a.c, r2: b.r, c2: b.c }; };
/** A data source of the chart: its reference as written (null: none, or values of its own), whether it's values of its
 *  own (a literal, or a series name typed in), and where its cells are when they're followed. */
type Src = { f: string | null; lit: boolean; vec: Vec | null; sig: string };
/** What a data source is, to tell whether two series share one: a reference by its kind and its text, values of the
 *  chart's own by their kind, their count and every point (two literals are one source only when they hold the same),
 *  none; anything else is a source of its own (never shared). */
function sourceSig(e: X | undefined, i: number): string {
  if (!e) return "none";
  const ref = first(e, "c:strRef") ?? first(e, "c:numRef") ?? first(e, "c:multiLvlStrRef");
  if (ref) return `ref:${ref.tag}:${textIn(first(ref, "c:f"))}`;
  const lit = first(e, "c:strLit") ?? first(e, "c:numLit");
  if (lit) return `lit:${lit.tag}:${first(lit, "c:ptCount")?.attrs.val ?? ""}:${every(lit, "c:pt").map((pt) => `${pt.attrs.idx}=${JSON.stringify(textIn(first(pt, "c:v")))}`).join(",")}`;
  if (e.tag === "c:tx" && first(e, "c:v")) return `v:${JSON.stringify(textIn(first(e, "c:v")))}`;
  return `own:${e.tag}:${i}`;
}
type DataMap = {
  sers: X[]; wb: { kind: ChartInfo["workbook"]; part?: string }; book: Book | null;
  /** "book": every value at its cell in the embedded workbook; "cache": only the chart's own copies (a linked
   *  workbook, or none); "lit": the chart's own values (no references at all). */
  mode: "book" | "cache" | "lit"; names: Src[]; vals: Src[]; cat: Src; multi: boolean;
  /** Which way the data runs: series down columns ("col") or along rows. `cats`: each series' own categories. */
  dir: "col" | "row"; cats: Src[];
  /** Whether anything in the chart said which way its data runs (else `dir` is a guess, and nothing structural is done). */
  sure: boolean;
  why: string | null; grow: string | null; catsWhy: string | null;
};
function mapOf(pkg: Pkg, part: string): DataMap {
  const x = xmlOf(pkg, part)!, sers = seriesOf(at2(x, "c:chart", "c:plotArea")), wb = workbookRel(pkg, part);
  const srcOf = (e: X | undefined, i = 0): Src => { const f = formulaOf(e); return { f, lit: !!e && f === null, vec: null, sig: sourceSig(e, i) }; };
  const names = sers.map((s, i) => srcOf(first(s, "c:tx"), i)), vals = sers.map((s, i) => srcOf(valsOf(s), i)), cats = sers.map((s, i) => srcOf(catsOf(s), i));
  const cat = cats[0] ?? { f: null, lit: false, vec: null, sig: "none" }, multi = sers.some(multiLevel);
  const shared = cats.every((c) => c.sig === cat.sig);
  const anyRef = [...names, ...vals, ...cats].some((s) => s.f !== null), allVals = vals.every((s) => s.f !== null);
  let book: Book | null = null, mode: DataMap["mode"] = !anyRef ? "lit" : wb.kind === "embedded" && allVals ? "book" : "cache", why: string | null = null, dir: "col" | "row" = "col", sure = true;
  if (mode === "book") {
    try { book = openBook(bytesOf(pkg, wb.part!)!); } catch { why = "This chart's workbook couldn't be read, so its data is edited in PowerPoint."; }
    if (book) {
      const follow = (s: Src, prefer: "col" | "row" = "col", rect = false): boolean => {
        if (s.f === null) return true;
        const q = parseRef(s.f), si = q ? sheetIndex(book!, q.sheet) : -1;
        if (!q || si < 0) return false;
        if (rect) return true; // (a multi-level category's rectangle: never written here, so only its sheet matters)
        s.vec = vecOf(q, si, prefer);
        return !!s.vec;
      };
      // which way the data runs: the first series' values when they're more than one cell, else where its name sits
      // beside its one value (to its left: series along rows), else the categories (a run of them, one beside the one
      // value, or several levels by their own cache's shape); when nothing says, down a column, unsure (`sure`), and
      // nothing structural is done
      const rectOf = (src: Src | undefined) => { const q = parseRef(src?.f ?? null); return q && sheetIndex(book!, q.sheet) >= 0 ? q : null; };
      const line = (q: Ref | null) => !!q && (q.r1 !== q.r2) !== (q.c1 !== q.c2), cell1 = (q: Ref | null) => !!q && q.r1 === q.r2 && q.c1 === q.c2;
      const v0 = rectOf(vals[0]), n0 = rectOf(names[0]), c0 = multi ? null : rectOf(cat);
      // (one cell beside another: a name or a category in the same row as the one value is along rows for a name, down
      // columns for a category; in the same column, the other way)
      const beside = (q: Ref | null, nameLike: boolean): "col" | "row" | null => (!v0 || !cell1(v0) || !cell1(q) ? null : q!.r1 === v0.r1 && q!.c1 !== v0.c1 ? (nameLike ? "row" : "col") : q!.c1 === v0.c1 && q!.r1 !== v0.r1 ? (nameLike ? "col" : "row") : null);
      const found = line(v0) ? (v0!.c1 === v0!.c2 ? "col" : "row") : beside(n0, true) ?? (line(c0) ? (c0!.c1 === c0!.c2 ? "col" : "row") : beside(c0, false) ?? (multi ? multiShape(catsOf(sers[0]), rectOf(cat)) : null));
      dir = found ?? "col"; sure = !!found;
      const ok = [follow(cat, dir, multi), ...cats.slice(1).map((c) => (c.f === cat.f ? ((c.vec = cat.vec), true) : follow(c, dir, multi))), ...names.map((s) => follow(s, dir)), ...vals.map((s) => follow(s, dir))].every(Boolean);
      if (!ok) { why = "This chart's data is named in a way that can't be followed to its workbook's cells (a name, another file, several ranges), so it's edited in PowerPoint."; book = null; }
    }
  } else if (mode === "cache" && wb.kind === "embedded") why = "This chart's series are partly its own values and partly its workbook's, so its data is edited in PowerPoint.";
  const grow = mode === "cache" ? (wb.kind === "linked" ? "This chart's data lives in another file, so rows and series can't be added or taken away here; its values can be changed." : "This chart has no workbook of its own, so rows and series can't be added or taken away here; its values can be changed.")
    : multi ? "This chart's categories have more than one level, so rows and series can't be added or taken away here; its values can be changed."
      : !shared ? "This chart's series each have categories of their own, so rows and series can't be added or taken away here; its values can be changed."
        : !sure ? "Nothing in this chart's workbook says which way its data runs (one value, with nothing beside it), so rows and series can't be added or taken away here; its values can be changed." : null;
  const catsWhy = multi ? "This chart's categories have more than one level; they're changed in PowerPoint." : !shared ? "This chart's series each have categories of their own; they're changed in PowerPoint." : null;
  return { sers, wb, book, mode, dir, sure, names, vals, cat, cats, multi, why, grow, catsWhy };
}
/** The grid: from the cells where they're followed, else from the chart's own copies. A cell holding an error (#N/A)
 *  or words where a number goes reads as blank, and stays as it is unless a value is typed there. */
function gridOf(m: DataMap): ChartData {
  const { sers, book } = m, live = !!book && !m.why;
  const at = (s: Src, k: number) => (s.vec && k < s.vec.len ? getCell(book!.sheets[s.vec.si], cellAt(s.vec, k).r, cellAt(s.vec, k).c) : undefined);
  const vals = sers.map((s, j) => (live ? Array.from({ length: m.vals[j].vec!.len }, (_, k) => cellNum(at(m.vals[j], k))) : points(valsOf(s)).map(numOf)));
  const num = !!(sers[0] && (first(catsOf(sers[0]), "c:numRef") || first(catsOf(sers[0]), "c:numLit")));
  const cats0 = !sers[0] ? [] : m.multi ? levelsOf(catsOf(sers[0])) : live && m.cat.vec ? Array.from({ length: m.cat.vec.len }, (_, k) => { const c = at(m.cat, k); return num && cellNum(c) !== null ? fmt(cellNum(c)!) : cellText(book!, c); }) : points(catsOf(sers[0]));
  const n = Math.max(cats0.length, ...vals.map((a) => a.length), 0);
  const cats = Array.from({ length: n }, (_, i) => cats0[i] ?? (catsOf(sers[0] ?? el("x")) ? "" : String(i + 1)));
  const name = (s: X, j: number) => (live && m.names[j].vec ? cellText(book!, at(m.names[j], 0)) : nameOf(s));
  return { cats, rows: cats.map((_, i) => i), series: sers.map((s, j) => ({ name: name(s, j), values: Array.from({ length: n }, (_, k) => vals[j][k] ?? null), from: j })) };
}
/** Categories of several levels as one label a row: each level's words (an outer one's go on until its next), outer
 *  first. The innermost level is the cache's first (checked in review round 3 against the PowerPoint-made specimens
 *  python-pptx's documentation shows). */
function levelsOf(src: X | undefined): string[] {
  const c = first(first(src, "c:multiLvlStrRef"), "c:multiLvlStrCache") ?? first(src, "c:multiLvlStrLit");
  const n = Number(first(c, "c:ptCount")?.attrs.val ?? 0), lv = every(c, "c:lvl").map((l) => { const a: string[] = Array(n).fill(""); for (const p of every(l, "c:pt")) { const i = Number(p.attrs.idx ?? -1); if (i >= 0 && i < n) a[i] = textIn(first(p, "c:v")); } return a; });
  const held = lv.map((a, d) => (d === 0 ? a : a.reduce<string[]>((o, t, i) => (o.push(t || (i ? o[i - 1] : "")), o), [])));
  return Array.from({ length: n }, (_, i) => held.map((a) => a[i]).reverse().filter(Boolean).join(" · "));
}

// ── The embedded workbook ────────────────────────────────
function workbookRel(pkg: Pkg, chartPart: string): { kind: ChartInfo["workbook"]; part?: string } {
  const ed = first(xmlOf(pkg, chartPart), "c:externalData"), rel = relById(pkg, chartPart, ed?.attrs["r:id"]);
  if (!rel) return { kind: "none" };
  if (rel.external) return { kind: "linked" };
  return rel.type.endsWith("/package") && /\.xlsx$/i.test(rel.part) && has(pkg, rel.part) ? { kind: "embedded", part: rel.part } : { kind: "none" };
}
/** The workbook as the file has it (xlsx-read.ts): every cell, result and array as written, nothing worked out and no
 *  filter applied again, so that whatever an edit doesn't change is written back as it came. Nothing is ever worked
 *  out here: an edit writes cells only in a workbook with no formulas (`formulaAt`). */
function openBook(bytes: Uint8Array): Book {
  const { book } = readPackage(bytes);
  if (book.pkg) { book.pkg.loaded = new Map(book.sheets.map((s) => [s.id, s])); book.pkg.defined = book.names ?? []; }
  return book;
}
/** The first cell of a workbook holding a formula ("Sheet1!C2": by sheet, row and column), or null when it holds none.
 *  Every formula counts: a cell's, an array's, each cell of a shared formula (read as its own), a What-If data table's,
 *  whatever names it uses. Only a workbook with none takes a data edit that writes a cell (gate review 6: no
 *  recalculation runs on an edit, so nothing a formula shows can go stale; PowerPoint's own charts, pptxgenjs' and
 *  python-pptx's have no formulas). */
function formulaAt(book: Book): string | null {
  for (const sh of book.sheets) {
    let at: [number, number] | null = null;
    eachCell(sh, (r, c, cell) => { if ((cell.f !== undefined || cell.fx !== undefined) && (!at || r < at[0] || (r === at[0] && c < at[1]))) at = [r, c]; });
    if (at) return `${sh.name}!${colName(at[1])}${at[0] + 1}`;
  }
  return null;
}
const hasFormulas = (at: string) => `This chart's data has formulas (e.g. ${at}); change the data in PowerPoint's Edit Data.`;
// every entry dated as PowerPoint dates the parts of an embedded package (the zip's dates; when the workbook was saved
// is in its own properties, as the Spreadsheets writer stamps it)
const STAMP = new Date(1980, 0, 1, 0, 0, 0);
function steady(bytes: Uint8Array): Uint8Array {
  const files = unzipSync(bytes), out: Zippable = {};
  for (const [n, b] of Object.entries(files)) out[n] = [b, { mtime: STAMP }];
  return zipSync(out, { level: 6 });
}
/** The text a cell shows (what a str cache holds), and its number (a num cache's), or null. */
const cellText = (book: Book, c: Cell | undefined) => (!c || c.v === null || c.v === "" ? "" : c.e ? String(c.v) : shown(book, c));
const cellNum = (c: Cell | undefined) => (c && typeof c.v === "number" && !c.e ? c.v : null);
/** A cell nothing is in (no value, no formula, no array's or spill's part): where a row or series may go. */
const free = (c: Cell | undefined) => !c || ((c.v === null || c.v === "") && c.f === undefined && !c.g && c.a === undefined && c.fx === undefined && !c.dyn);
const formulaIn = (c: Cell | undefined) => !!c && (c.f !== undefined || !!c.g || c.a !== undefined || c.fx !== undefined || !!c.dyn);

// ── Caches ───────────────────────────────────────────────
const fmt = (n: number) => String(n);
/** A point of a cache or literal as it's written: words, none, or a point the chart had, kept exactly as it was (its
 *  words, an #N/A, its own number format) at its new place. */
type Pt = string | null | X;
function cacheEl(tag: "c:strCache" | "c:numCache" | "c:strLit" | "c:numLit", pts: Pt[], formatCode?: string): X {
  const kids: X[] = [];
  if (tag === "c:numCache" || tag === "c:numLit") kids.push(el("c:formatCode", {}, [formatCode ?? "General"]));
  kids.push(v("c:ptCount", pts.length));
  pts.forEach((p, i) => { if (p !== null && typeof p === "object") { const c = clone(p); c.attrs = { ...c.attrs, idx: String(i) }; kids.push(c); } else if (p !== null && p !== "") kids.push(el("c:pt", { idx: i }, [el("c:v", {}, [p])])); });
  return el(tag, {}, kids);
}
/** A source's points as the chart part has them (its cache, or its literal), by index. */
function ptEls(src: X | undefined): Map<number, X> {
  const body = first(src, "c:strRef") ?? first(src, "c:numRef") ?? src, c = first(body, "c:strCache") ?? first(body, "c:numCache") ?? first(src, "c:strLit") ?? first(src, "c:numLit");
  return new Map(every(c, "c:pt").map((p) => [Number(p.attrs.idx ?? -1), p]));
}
const formatCodeOf = (src: X | undefined) => textIn(deep(src, "c:formatCode")[0]) || "General";
/** A data source element (c:cat, c:val, c:tx…) pointing at `ref` with these points, as a reference (and its cache)
 *  when there's a ref, else as literal values; `num`: numbers (numRef / numLit). */
function sourceEl(tag: string, ref: string | null, pts: Pt[], num: boolean, formatCode?: string): X {
  if (tag === "c:tx") return ref !== null ? el("c:tx", {}, [el("c:strRef", {}, [el("c:f", {}, [ref]), cacheEl("c:strCache", pts)])]) : el("c:tx", {}, [el("c:v", {}, [typeof pts[0] === "string" ? pts[0] : ""])]);
  if (ref !== null) return el(tag, {}, [el(num ? "c:numRef" : "c:strRef", {}, [el("c:f", {}, [ref]), cacheEl(num ? "c:numCache" : "c:strCache", pts, formatCode)])]);
  return el(tag, {}, [cacheEl(num ? "c:numLit" : "c:strLit", pts, formatCode)]);
}
/** Which way categories of several levels run, from their own cache against their reference's rectangle: down a column
 *  ("col": a row a point, a column a level) when the rectangle is as many rows as points and as many columns as levels,
 *  along a row the other way round; null when both fit (or neither). */
function multiShape(src: X | undefined, q: Ref | null): "col" | "row" | null {
  const c = first(first(src, "c:multiLvlStrRef"), "c:multiLvlStrCache");
  if (!c || !q) return null;
  const P = Number(first(c, "c:ptCount")?.attrs.val ?? -1), L = every(c, "c:lvl").length, R = q.r2 - q.r1 + 1, C = q.c2 - q.c1 + 1;
  const down = R === P && C === L, along = C === P && R === L;
  return down && !along ? "col" : along && !down ? "row" : null;
}
/** Every cache in a chart part read again from its workbook (strRef, numRef, multiLvlStrRef): each reference to one
 *  rectangle of a sheet there gets its cells' points, as PowerPoint writes them after Edit Data (a number cache its
 *  numbers, #N/A where a cell is that error, so the chart shows a gap; a text cache the words each cell shows), series
 *  and titles and labels alike. Categories of several levels: a level a line of the rectangle across the way the data
 *  runs (`dir`), the innermost (the last line, nearest the axis) first, a point where a cell has words. */
function refreshCaches(x: X, book: Book, chartDir: "col" | "row", sure: boolean) {
  for (const ref of deep(x, "c:multiLvlStrRef")) {
    const q = parseRef(textIn(first(ref, "c:f"))), si = q ? sheetIndex(book, q.sheet) : -1;
    if (!q || si < 0) continue;
    // (which way: its own cache's shape against its rectangle, else the chart's when that's known, else kept as it is)
    const own = multiShape({ tag: "c:cat", attrs: {}, kids: [ref] } as X, q), dir = own ?? (sure ? chartDir : null);
    if (!dir) continue;
    const sh = book.sheets[si], old = first(ref, "c:multiLvlStrCache"), n = dir === "col" ? q.r2 - q.r1 + 1 : q.c2 - q.c1 + 1, depth = dir === "col" ? q.c2 - q.c1 + 1 : q.r2 - q.r1 + 1;
    const was = every(old, "c:lvl");
    const lvls = Array.from({ length: depth }, (_, d) => el("c:lvl", {}, [...Array.from({ length: n }, (_, i) => {
      const c = dir === "col" ? getCell(sh, q.r1 + i, q.c2 - d) : getCell(sh, q.r2 - d, q.c1 + i), t = cellText(book, c);
      return t === "" ? null : el("c:pt", { idx: i }, [el("c:v", {}, [t])]);
    }), ...(first(was[d], "c:extLst") ? [clone(first(was[d], "c:extLst")!)] : [])]));
    const fresh = el("c:multiLvlStrCache", {}, [v("c:ptCount", n), ...lvls]);
    if (old) { const ext = first(old, "c:extLst"); if (ext) fresh.kids.push(clone(ext)); ref.kids[ref.kids.indexOf(old)] = fresh; }
    else put(ref, fresh, ["c:f", "c:multiLvlStrCache", "c:extLst"]);
  }
  // (a data label's field naming a cell, Office 2013's c15:dlblFTEntry: its cache, c15:dlblFieldTableCache, read again
  // as a text cache's is, [MS-ODRAWXML])
  for (const fe of deep(x, "c15:dlblFTEntry")) {
    const q = parseRef(textIn(first(fe, "c15:f"))), si = q ? sheetIndex(book, q.sheet) : -1;
    if (!q || si < 0) continue;
    const sh = book.sheets[si], pts: string[] = [];
    for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) pts.push(cellText(book, getCell(sh, r, c)));
    const old = first(fe, "c15:dlblFieldTableCache"), fresh = el("c15:dlblFieldTableCache", {}, [v("c:ptCount", pts.length), ...pts.flatMap((t, i) => (t === "" ? [] : [el("c:pt", { idx: i }, [el("c:v", {}, [t])])]))]);
    if (old) fe.kids[fe.kids.indexOf(old)] = fresh; else fe.kids.push(fresh);
  }
  // (data labels taken from cells, Office 2013's c15:datalabelsRange: its cache read again as a text cache's is)
  for (const dr of deep(x, "c15:datalabelsRange")) {
    const q = parseRef(textIn(first(dr, "c15:f"))), si = q ? sheetIndex(book, q.sheet) : -1;
    if (!q || si < 0) continue;
    const sh = book.sheets[si], pts: string[] = [];
    for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) pts.push(cellText(book, getCell(sh, r, c)));
    const old = first(dr, "c15:dlblRangeCache"), fresh = el("c15:dlblRangeCache", {}, [v("c:ptCount", pts.length), ...pts.flatMap((t, i) => (t === "" ? [] : [el("c:pt", { idx: i }, [el("c:v", {}, [t])])]))]);
    if (old) dr.kids[dr.kids.indexOf(old)] = fresh; else dr.kids.push(fresh);
  }
  for (const ref of [...deep(x, "c:strRef"), ...deep(x, "c:numRef")]) {
    const q = parseRef(textIn(first(ref, "c:f"))), si = q ? sheetIndex(book, q.sheet) : -1;
    if (!q || si < 0) continue;
    const sh = book.sheets[si], cells: (Cell | undefined)[] = [];
    for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) cells.push(getCell(sh, r, c));
    const num = ref.tag === "c:numRef", old = first(ref, num ? "c:numCache" : "c:strCache");
    const pts = cells.map((c) => (num ? (cellNum(c) !== null ? fmt(cellNum(c)!) : c?.e && c.v === "#N/A" ? "#N/A" : null) : cellText(book, c)));
    const fresh = cacheEl(num ? "c:numCache" : "c:strCache", pts, num ? formatCodeOf(old) : undefined);
    if (old) { const ext = first(old, "c:extLst"); if (ext) fresh.kids.push(clone(ext)); ref.kids[ref.kids.indexOf(old)] = fresh; }
    else put(ref, fresh, ["c:f", num ? "c:numCache" : "c:strCache", "c:extLst"]);
  }
}

// ── Changing the data ────────────────────────────────────
/** Put this data in the chart. Rows are kept by `rows` (the row each was; null: a new one, only after the others),
 *  series by `from` (none: a new one, after the others); the ones left out go. In a chart whose data is its
 *  workbook's, exactly the cells whose values change are written (a name, a category, a value), rows and series added
 *  go into empty cells next to the chart's own (a value typed below a short series' last one too), and a row taken
 *  away moves only its own references' cells up; then every reference is written to its cells and every cache read
 *  from them. Throws, with a plain sentence, for what can't be done to this chart (nothing is changed). */
export function setChartData(pkg: Pkg, slidePart: string, key: string, data: ChartData): Pkg {
  const part = need(pkg, slidePart, key), info = chartInfo(pkg, slidePart, key);
  if (info.can.data) throw new Error(info.can.data);
  const m = mapOf(pkg, part), old = info.data, n0 = old.cats.length, n = data.cats.length;
  if (!n) throw new Error("A chart needs at least one category (a row of the table).");
  if (!data.series.length) throw new Error("A chart needs at least one series (a column of the table).");
  if (data.series.some((s) => s.values.length !== n)) throw new Error("Every series needs a value (or a blank) for each category.");
  if (n > 4000 || data.series.length > 255) throw new Error("That's more than a chart here holds (4,000 categories and 255 series).");
  if (!data.typed) throw new Error("The edit doesn't say which cells were typed, so nothing was changed.");
  // which row each is (by default, the ones it had in order, then new ones), and which series
  const rows = data.rows ?? data.cats.map((_, k) => (k < n0 ? k : null));
  // what the owner typed: only these cells are written (and every cell of a row or series added); a value is checked
  // only where it was typed (an untouched #N/A among a scatter chart's X values stays as it is)
  const tc = new Set(data.typed.cats), tn = new Set(data.typed.names), tv = new Set(data.typed.values.map(([j, k]) => `${j},${k}`));
  const typedIn: TypedIn = {
    cat: (k) => rows[k] === null || tc.has(k),
    name: (j) => data.series[j]?.from === undefined || tn.has(j),
    val: (j, k) => data.series[j]?.from === undefined || rows[k] === null || tv.has(`${j},${k}`),
  };
  if (info.numericCats && data.cats.some((c, k) => typedIn.cat(k) && trimS(c) !== "" && numOf(c) === null)) throw new Error(catsAreNumbers(info.kind));
  const kept = rows.filter((r): r is number => r !== null);
  if (rows.length !== n || kept.some((r, i) => r < 0 || r >= n0 || (i && r <= kept[i - 1])) || rows.findIndex((r) => r === null) >= 0 && rows.slice(rows.findIndex((r) => r === null)).some((r) => r !== null)) throw new Error("The table's rows don't match the chart's any more (new rows go after the others), so nothing was changed.");
  const froms = data.series.map((s) => s.from).filter((f): f is number => f !== undefined);
  if (froms.some((f) => f < 0 || f >= m.sers.length) || new Set(froms).size !== froms.length) throw new Error("The table's series don't match the chart's any more, so nothing was changed.");
  const gone = Array.from({ length: n0 }, (_, i) => i).filter((i) => !kept.includes(i)), added = data.series.filter((s) => s.from === undefined).length;
  const sameShape = !gone.length && n === n0 && !added && froms.length === m.sers.length;
  if (!sameShape && m.grow) throw new Error(m.grow);
  const catsChanged = data.cats.some((c, k) => (rows[k] === null ? c !== "" : typedIn.cat(k)));
  if (catsChanged && m.catsWhy && !info.autoCats) throw new Error(m.catsWhy);
  const rowAt = new Map(kept.map((r, k) => [r, k])); // old row → new row
  // what goes point by point beside each series' values (custom error bars, labels from cells, bubble sizes) follows
  // its rows too: in the workbook where it names cells there, else in the chart's own copies
  const structural = !!gone.length || n !== n0;
  if (structural && m.mode !== "book" && m.sers.some((ser) => perPoint(ser).some((pp) => pp.f !== null))) throw new Error("This chart's error bars or labels name cells its data doesn't, so rows can't be added or taken away here; its values can be changed.");
  const out = m.mode === "book" ? bookEdit(pkg, m, info, data, rows, gone, typedIn) : ownEdit(pkg, m, info, data, rows, typedIn);
  return editChart(out.pkg, part, (x) => {
    const plot = at2(x, "c:chart", "c:plotArea")!, sers = seriesOf(plot), groups = groupsOf(plot), wasKeys = legendKeys(plot, n0);
    const keep = new Set(froms);
    sers.forEach((s, i) => { if (!keep.has(i)) for (const g of groups) g.kids = g.kids.filter((k) => k !== s); });
    const template = sers[[...froms].pop() ?? sers.length - 1] ?? sers[sers.length - 1], home = groups.find((g) => g.kids.includes(template)) ?? groups.find((g) => every(g, "c:ser").length) ?? groups[0];
    let nextIdx = Math.max(-1, ...sers.map((s) => Number(first(s, "c:idx")?.attrs.val ?? -1))) + 1, nextOrder = Math.max(-1, ...sers.map((s) => Number(first(s, "c:order")?.attrs.val ?? -1))) + 1;
    // first what's there follows its rows: each kept series' points' own looks and labels by idx (one whose row went
    // goes), its own values point by point, and then every reference in the part, one walk (series, error bars,
    // labels and their fields, titles: `followRefs`), so none is missed by its kind
    for (const s of data.series) {
      if (s.from === undefined) continue;
      const ser = sers[s.from];
      remapPoints(ser, rowAt, n0);
      if (structural) for (const pp of perPoint(ser)) if (pp.f === null) remapLit(pp.el, rowAt, n);
    }
    if (out.follow) followRefs(x, out.follow);
    data.series.forEach((s, j) => {
      let ser = s.from !== undefined ? sers[s.from] : null;
      const src = out.series[j];
      // (each series in its own group's terms: a scatter series' X and Y, a column's categories and values, each in its
      // kind's order, whatever the other groups of a combination are)
      const g = ser ? groups.find((gg) => gg.kids.includes(ser!)) ?? home : home, fam = FAMILY[g.tag], order = SER_ORDER[fam];
      const catTag = fam === "scatter" ? "c:xVal" : "c:cat", valTag = fam === "scatter" ? "c:yVal" : "c:val";
      if (!ser) { ser = newSeries(template, FAMILY[home.tag], nextIdx++, nextOrder++); moveAfterSeries(home, ser); }
      const oldVal = valsOf(ser), oldCat = catsOf(ser) ?? catsOf(template ?? el("x"));
      if (src.name) put(ser, src.name, order);
      if (src.cat) { ser.kids = ser.kids.filter((k) => !isX(k) || (k.tag !== "c:cat" && k.tag !== "c:xVal")); put(ser, src.cat(catTag, formatCodeOf(oldCat)), order); }
      if (src.val) { ser.kids = ser.kids.filter((k) => !isX(k) || (k.tag !== "c:val" && k.tag !== "c:yVal")); put(ser, src.val(valTag, formatCodeOf(oldVal)), order); }
    });
    // the groups the edit left empty go (a chart keeps one), with axes nobody uses any more
    const left = groupsOf(plot).filter((g) => every(g, "c:ser").length);
    if (left.length) for (const g of groupsOf(plot)) if (!left.includes(g)) plot.kids = plot.kids.filter((k) => k !== g);
    dropUnusedAxes(plot);
    // a legend entry follows what it's the entry of, to its new place among them; one whose series or row went goes
    moveLegend(x, wasKeys, legendKeys(plot, n), (k) => (k.startsWith("p:") ? (rowAt.has(Number(k.slice(2))) ? `p:${rowAt.get(Number(k.slice(2)))}` : null) : k));
    if (out.book) refreshCaches(x, out.book, m.dir, m.sure);
  });
}
/** Which cells of the grid the owner typed (setChartData's `typed`, by place in the grid as sent). */
type TypedIn = { cat: (k: number) => boolean; name: (j: number) => boolean; val: (j: number, k: number) => boolean };
/** A series' sources that go point by point beside its values: custom error bars' plus and minus (c:errBars), a
 *  bubble chart's sizes (c:bubbleSize), and data labels taken from cells (Office 2013's c15:datalabelsRange, its
 *  c15:f). `f`: the cells it names (null: values of its own, or none). */
function perPoint(ser: X): { el: X; f: string | null }[] {
  const out: { el: X; f: string | null }[] = [];
  for (const eb of every(ser, "c:errBars")) for (const t of ["c:plus", "c:minus"]) { const e = first(eb, t); if (e) out.push({ el: e, f: formulaOf(e) }); }
  const bs = first(ser, "c:bubbleSize");
  if (bs) out.push({ el: bs, f: formulaOf(bs) });
  for (const dr of deep(first(ser, "c:extLst"), "c15:datalabelsRange")) out.push({ el: dr, f: first(dr, "c15:f") ? textIn(first(dr, "c15:f")) : null });
  return out;
}
// The sources whose reference is a run of cells, one a point (a series' categories, values and name, its error bars, a
// bubble chart's sizes, labels taken from cells); any other reference (a label's own cell, a field's, a title's) is a
// cell or block of its own.
const RUNS = new Set(["c:cat", "c:val", "c:xVal", "c:yVal", "c:plus", "c:minus", "c:bubbleSize", "c15:datalabelsRange"]), OWN = new Set(["c:dLbl", "c:title", "c15:dlblFTEntry", "c:trendlineLbl", "c:dispUnitsLbl"]);
/** Every reference in a chart part (each c:f and Office 2013's c15:f, wherever it is) written as `follow` says it
 *  names its cells now, a run's as a run (a series' or a per-point source's), any other cell by cell. */
function followRefs(x: X, follow: (f: string, run: boolean) => string) {
  const walk = (e: X, run: boolean) => {
    for (const k of e.kids) {
      if (!isX(k)) continue;
      if (k.tag === "c:f" || k.tag === "c15:f") { const f = textIn(k), g = follow(f, run); if (g !== f) k.kids = [g]; continue; }
      walk(k, OWN.has(k.tag) ? false : RUNS.has(k.tag) ? true : run);
    }
  };
  walk(x, false);
}
/** Values of a source's own, point by point (a literal, or a cache that names no cells it can follow), following
 *  their rows: kept where their row went, gone with a row taken away, as many as the rows now. */
function remapLit(e: X, rowAt: Map<number, number>, n: number) {
  for (const c of [...deep(e, "c:numLit"), ...deep(e, "c:strLit"), ...deep(e, "c:numCache"), ...deep(e, "c:strCache"), ...deep(e, "c15:dlblRangeCache")]) {
    c.kids = c.kids.filter((k) => {
      if (!isX(k) || k.tag !== "c:pt") return true;
      const to = rowAt.get(Number(k.attrs.idx ?? -1));
      if (to === undefined) return false;
      k.attrs.idx = String(to);
      return true;
    });
    const pc = first(c, "c:ptCount");
    if (pc) pc.attrs.val = String(n);
  }
}
/** The legend's entries, in order (legendEntry, §21.2.2.94: its idx, §21.2.2.84, is its place among them, as
 *  PowerPoint showed: idx 0 of a bar chart listing South first took South away): first what the legend lists, its
 *  points ("p:<row>") where it lists them (chart.ts legendByPoint, the rule the drawing reads too), else each series
 *  as the legend lists them (chart.ts legendSeries: group by group in the file's order, a clustered horizontal bar
 *  chart's last first; "s:<series idx>"; c:order moves only a series a filter hid); then, either way, each
 *  trendline's, series by series in the file's order ("t:<series idx>:<n>"). */
function legendKeys(plot: X, points: number): string[] {
  const groups = groupsOf(plot), sers = groups.flatMap((g) => every(g, "c:ser")), id = (s: X) => first(s, "c:idx")?.attrs.val ?? "";
  const base = legendByPoint(groups[0], sers.length) ? Array.from({ length: points }, (_, i) => `p:${i}`) : legendSeries(groups).map((s) => `s:${id(s)}`);
  return [...base, ...sers.flatMap((s) => every(s, "c:trendline").map((_, k) => `t:${id(s)}:${k}`))];
}
/** Each legend entry moved to the place what it's the entry of has now (`to`: what that is after the edit, or null
 *  when it went); one that names nothing the legend had is kept as it was. */
function moveLegend(x: X, was: string[], now: string[], to: (key: string) => string | null) {
  const lg = first(at2(x, "c:chart"), "c:legend");
  if (!lg) return;
  lg.kids = lg.kids.filter((k) => {
    if (!isX(k) || k.tag !== "c:legendEntry") return true;
    const ix = first(k, "c:idx"), key = was[Number(ix?.attrs.val ?? -1)];
    if (key === undefined) return true;
    const t = to(key), j = t === null ? -1 : now.indexOf(t);
    if (j < 0) return false;
    ix!.attrs.val = String(j);
    return true;
  });
}
/** Each point's own look (c:dPt) and label (c:dLbl) follow their row: keyed by idx, moved where their row went, gone
 *  with a row taken away. */
function remapPoints(ser: X, rowAt: Map<number, number>, n0: number) {
  const move = (list: X, tag: string) => {
    list.kids = list.kids.filter((k) => {
      if (!isX(k) || k.tag !== tag) return true;
      const ix = first(k, "c:idx"), i = Number(ix?.attrs.val ?? -1), to = rowAt.get(i);
      if (to === undefined) return i >= n0; // (one past the points the series had is kept as it was)
      ix!.attrs.val = String(to);
      return true;
    });
  };
  move(ser, "c:dPt");
  const dl = first(ser, "c:dLbls");
  if (dl) move(dl, "c:dLbl");
}
/** What a series' sources become: its name, categories and values as elements (a reference with its cache, or values
 *  of its own), or null where nothing about it changes. */
type SerOut = { name: X | null; cat: ((tag: string, fc: string) => X) | null; val: ((tag: string, fc: string) => X) | null };
/** `follow`: where a reference in the chart part names cells now (null: nothing moved); a source's run of cells (`run`)
 *  as the edit followed it, anything else cell by cell as a row taken away moved them. */
type EditOut = { pkg: Pkg; book: Book | null; series: SerOut[]; follow: ((f: string, run: boolean) => string) | null };
/** Typed words as a cell takes them: a number written as one (when it reads back the same), else the words. */
const typedVal = (t: string): Scalar | null => (t === "" ? null : numOf(t) !== null && fmt(numOf(t)!) === trimS(t) ? numOf(t)! : t);
/** A chart whose values are its own (literals) or only its copies of another file's (caches): its sources written
 *  again from the grid, each keeping its reference. Categories of several levels aren't touched. */
function ownEdit(pkg: Pkg, m: DataMap, info: ChartInfo, data: ChartData, rows: (number | null)[], typed: TypedIn): EditOut {
  // (what wasn't typed is the point the chart has, row by row, kept exactly as it was: an #N/A among the X values, a
  // number written its own way, whatever the grid sent says)
  const num = info.numericCats, catWas = ptEls(m.sers[0] ? catsOf(m.sers[0]) : undefined);
  const catPts: Pt[] = data.cats.map((c, k) => (typed.cat(k) ? (num ? (numOf(c) === null ? null : fmt(numOf(c)!)) : c) : catWas.get(rows[k]!) ?? null));
  const series = data.series.map((s, j): SerOut => {
    const f = s.from ?? null, ser = f !== null ? m.sers[f] : null;
    const catF = ser ? formulaOf(catsOf(ser)) : m.cat.f, valF = f !== null ? m.vals[f].f : null;
    const valWas = ptEls(ser ? valsOf(ser) : undefined), vals: Pt[] = s.values.map((x, k) => (f === null || typed.val(j, k) ? (x === null ? null : fmt(x)) : valWas.get(rows[k]!) ?? null));
    return {
      name: typed.name(j) ? sourceEl("c:tx", f !== null ? m.names[f].f : null, [s.name], false) : null,
      cat: info.autoCats || m.multi || (f !== null && m.cats[f].sig !== m.cat.sig) ? null : (tag, fc) => sourceEl(tag, catF, catPts, num, fc),
      val: (tag, fc) => sourceEl(tag, valF, vals, true, fc),
    };
  });
  return { pkg, book: null, series, follow: null };
}
/** A chart whose data is its embedded workbook's: exactly the cells whose values change are written (each where its
 *  own reference puts it, on its own sheet; a cell holding an error or a formula nobody typed over is never written),
 *  rows and series added go into empty cells only, a row taken away moves its own references' cells up (refused where
 *  that would move a formula), the workbook is saved, and each series' references name its cells as they now are. */
function bookEdit(pkg: Pkg, m: DataMap, info: ChartInfo, data: ChartData, rows: (number | null)[], gone: number[], typed: TypedIn): EditOut {
  // (a workbook with a formula takes no edit that writes a cell: whatever the edit would write, or why it couldn't, the
  // answer is that sentence; one that writes nothing goes in, as do titles, labels, the legend and the type)
  const held = formulaAt(m.book!);
  if (!held) return writeBook(pkg, m, info, data, rows, gone, typed, null);
  try { return writeBook(pkg, m, info, data, rows, gone, typed, held); } catch { throw new Error(hasFormulas(held)); }
}
/** bookEdit's work; `held` (a cell holding a formula) stops it before the first cell is written. */
function writeBook(pkg: Pkg, m: DataMap, info: ChartInfo, data: ChartData, rows: (number | null)[], gone: number[], typed: TypedIn, held: string | null): EditOut {
  const book0 = m.book!, old = info.data, n = data.cats.length, keptN = rows.filter((r) => r !== null).length, num = info.numericCats;
  const eds = new Map<number, ReturnType<typeof editor>>(), ed = (si: number) => { let e = eds.get(si); if (!e) eds.set(si, (e = editor(book0.sheets[si]))); return e; };
  const now = (si: number, r: number, c: number) => (eds.get(si) ?? { get: (rr: number, cc: number) => getCell(book0.sheets[si], rr, cc) }).get(r, c);
  const was = (si: number, r: number, c: number) => getCell(book0.sheets[si], r, c);
  const named = (si: number, a: { r: number; c: number }) => `${book0.sheets[si].name}!${colName(a.c)}${a.r + 1}`;
  // every cell the edit writes, as it plans it: two writes never land in one cell (a new series' name and its first
  // value, a run grown into a cell another run is taking)
  // (a value typed into a row that a row taken away moved up goes over what moved there: the one write that may)
  // (`movedTo`: the cells a row taken away wrote; `moved`: where each cell it moved went, null for one gone with its row)
  const planned = new Set<string>(), movedTo = new Set<string>(), moved = new Map<string, { r: number; c: number } | null>(), plan = (si: number, a: { r: number; c: number }, what: string, move = false) => {
    const k = `${si},${a.r},${a.c}`;
    if (planned.has(k) && !(movedTo.has(k) && !move)) throw new Error(`Two of this chart's cells would land in one place in its workbook (${named(si, a)}, ${what}), so nothing was changed.`);
    planned.add(k);
    if (move) movedTo.add(k); else movedTo.delete(k);
  };
  /** A cell the edit may write: never part of an array (an older one's block, Excel's "part of an array", or a
   *  dynamic one's anchor and spill: the Spreadsheets code's own wholeArrays and spillAt), and never one holding a
   *  formula unless the owner typed over that very cell (`typedHere`). */
  const guard = (si: number, a: { r: number; c: number }, typedHere: boolean, what: string) => {
    const sh = book0.sheets[si], c = was(si, a.r, a.c);
    try { wholeArrays(sh, [{ r1: a.r, c1: a.c, r2: a.r, c2: a.c }]); } catch { throw new Error(`${named(si, a)} is part of an array formula in this chart's workbook, and part of an array can't be changed (${what}), so nothing was changed.`); }
    const sp = spillAt(sh, a.r, a.c);
    if (sp) throw new Error(`${named(si, a)} is part of a dynamic array in this chart's workbook (the formula in ${named(si, sp)}), which would change with it (${what}), so nothing was changed; change it in PowerPoint's Edit Data.`);
    if (!typedHere && formulaIn(c)) throw new Error(`${named(si, a)} holds a formula in this chart's workbook, which ${what} would write over, so nothing was changed; change it in PowerPoint's Edit Data.`);
  };
  /** A value typed into a cell (`typedHere`: the owner typed it there), its look kept (null: the cell emptied, its
   *  look kept). */
  const setVal = (si: number, a: { r: number; c: number }, val: Scalar | null, typedHere = true, what = "a value typed") => {
    guard(si, a, typedHere, what);
    plan(si, a, what);
    write(si, a, val);
  };
  /** The write itself (a cell planned for it already). */
  const write = (si: number, a: { r: number; c: number }, val: Scalar | null) => {
    const c = now(si, a.r, a.c);
    if (val === null) { if (c && !free(c)) ed(si).set(a.r, a.c, c.s !== undefined ? { v: null, s: c.s } : undefined); return; }
    ed(si).set(a.r, a.c, { v: val, ...(c?.s !== undefined ? { s: c.s } : {}) });
  };
  /** A cell moved here from another, as the Spreadsheets code's cut and paste moves one (ops.ts paste: the cell itself,
   *  never its shown text): its value, an error as one, its rich text (the shared string it was, `si`, or its own runs,
   *  `rx`), its look, its ISO date and metadata (gate review 4: a rich-text category moved up came out as plain words in
   *  the new place's look). Nothing there to move (`from` undefined: the cell had nothing at all), it's empty here. A
   *  formula or part of an array never moves (refused before: `reshape`). */
  const moveCell = (si: number, a: { r: number; c: number }, from: Cell | undefined) => {
    plan(si, a, "a row taken away", true);
    ed(si).set(a.r, a.c, from && { ...from });
  };
  /** A cell a run shrank past (nothing moves into it): emptied, its look kept. */
  const vacate = (si: number, a: { r: number; c: number }) => {
    plan(si, a, "a row taken away", true);
    const c = now(si, a.r, a.c);
    if (c && !free(c)) ed(si).set(a.r, a.c, c.s !== undefined ? { v: null, s: c.s } : undefined);
  };
  /** An empty cell a run grows into or a new series takes, planned for it (refused when anything's there, the edit's
   *  own writes included, or it's part of an array). */
  const roomFor = (si: number, a: { r: number; c: number }, what: string) => {
    // (a cell this edit emptied, moving a run up past a row taken away, is free for it: a row added after one went)
    const k = `${si},${a.r},${a.c}`;
    if (!free(now(si, a.r, a.c)) || (planned.has(k) && !movedTo.has(k))) throw new Error(`There's something in the workbook where ${what} would go (${named(si, a)}), so nothing was changed.`);
    guard(si, a, false, what);
    plan(si, a, what);
  };
  /** A run of cells after the rows that went, the values that changed and the rows added: `want[k]` the value row k
   *  holds now (undefined: as it was), `full` whether it reached every row (then it still does). Its new length. */
  const reshape = (v: Vec, want: (Scalar | null | undefined)[], full: boolean, what: string): number => {
    const L = v.len, cut = gone.filter((g) => g < L);
    if (cut.length) {
      // what's below the rows taken away moves up, and the cells it leaves are emptied (each cell's new place kept,
      // for every other reference that names it)
      const stay = Array.from({ length: L }, (_, k) => k).filter((k) => !cut.includes(k));
      for (let o = cut[0]; o < L; o++) { const a = cellAt(v, o), k = stay.indexOf(o); moved.set(`${v.si},${a.r},${a.c}`, k < 0 ? null : cellAt(v, k)); }
      for (let k = cut[0]; k < L; k++) { const a = cellAt(v, k); if (formulaIn(was(v.si, a.r, a.c))) throw new Error(`Taking that row away would move a formula in this chart's workbook (${named(v.si, a)}), so nothing was changed; take it away in PowerPoint's Edit Data instead.`); guard(v.si, a, false, "a row taken away"); }
      for (let k = cut[0]; k < L; k++) { const s = stay[k]; if (s === undefined) vacate(v.si, cellAt(v, k)); else moveCell(v.si, cellAt(v, k), was(v.si, cellAt(v, s).r, cellAt(v, s).c)); }
    }
    let len = L - cut.length;
    const reach = full && n > keptN ? n : len;
    for (let k = 0; k < n; k++) {
      const w = want[k];
      if (k < len) { if (w !== undefined) setVal(v.si, cellAt(v, k), w, true, `a value typed for ${what}`); continue; }
      if (w === undefined || (w === null && k >= reach)) continue;
      // (it grows to here, into empty cells only, and only the way the data is known to run)
      if (!m.sure) throw new Error(`Nothing in this chart's workbook says which way its data runs, so a value can't go past the last of ${what}'s cells here; its other values can be changed.`);
      for (let q = len; q < k; q++) roomFor(v.si, cellAt(v, q), what);
      if (!free(now(v.si, cellAt(v, k).r, cellAt(v, k).c))) roomFor(v.si, cellAt(v, k), what); // (the cell typed in too: refused)
      if (w !== null) setVal(v.si, cellAt(v, k), w, true, `a value typed for ${what}`); else roomFor(v.si, cellAt(v, k), what);
      len = k + 1;
    }
    for (let q = len; q < reach; q++) roomFor(v.si, cellAt(v, q), what);
    return Math.max(len, reach);
  };
  const rects = new Map<number, { was: Rect[]; now: Rect[] }>(), mark = (si: number, w: Rect | null, nw: Rect | null) => { let b = rects.get(si); if (!b) rects.set(si, (b = { was: [], now: [] })); if (w) b.was.push(w); if (nw) b.now.push(nw); };
  // (each run of cells the edit follows, by where it was, and its reference after: a run two sources name, plus and
  // minus the same cells or a series' own values, is followed once)
  const followed = new Map<string, string>(), runKey = (v: Vec) => { const q = vecRect(v); return `${v.si}:${q.r1},${q.c1},${q.r2},${q.c2}`; };
  // the categories: one reference every series shares, or words of the chart's own
  const catPts = data.cats.map((c) => (num ? (numOf(c) === null ? null : fmt(numOf(c)!)) : c));
  let catOut: SerOut["cat"] = null;
  if (m.cat.vec && !m.multi) {
    const cv = { ...m.cat.vec }, want = data.cats.map((t, k) => (!typed.cat(k) ? undefined : num ? (numOf(t) ?? (t === "" ? null : t)) : typedVal(t)));
    cv.len = reshape(cv, want, m.cat.vec.len >= old.cats.length, "the categories");
    followed.set(runKey(m.cat.vec), vecText(cv));
    mark(cv.si, vecRect(m.cat.vec), vecRect(cv));
    catOut = (tag, fc) => sourceEl(tag, vecText(cv), [], num, fc);
  } else if (m.cat.lit && !m.multi) catOut = (tag, fc) => sourceEl(tag, null, catPts, num, fc);
  const sharesCats = (f: number) => m.cats[f].sig === m.cat.sig;
  // (a name typed is written after every move the edit makes, where its cell is then: `names`)
  const series: SerOut[] = [], vecs: (Vec | null)[] = [], names: [number, { r: number; c: number }, Scalar | null, string][] = [];
  m.sers.forEach((_, f) => { if (!data.series.some((s) => s.from === f)) { mark(m.vals[f].vec!.si, vecRect(m.vals[f].vec!), vecRect(m.vals[f].vec!)); if (m.names[f].vec) mark(m.names[f].vec!.si, vecRect(m.names[f].vec!), vecRect(m.names[f].vec!)); } }); // (a series taken away leaves its cells)
  data.series.forEach((s, j) => {
    if (s.from === undefined) { series.push({ name: null, cat: catOut, val: null }); vecs.push(null); return; }
    const f = s.from, v0 = m.vals[f].vec!, vv = { ...v0 };
    const want = s.values.map((x, k) => (typed.val(j, k) ? x : undefined));
    vv.len = reshape(vv, want, v0.len >= old.cats.length, `series "${s.name || old.series[f].name}"`);
    mark(vv.si, vecRect(v0), vecRect(vv));
    vecs.push(vv);
    let nameEl: X | null = null;
    const nv = m.names[f].vec;
    if (nv) mark(nv.si, vecRect(nv), vecRect(nv));
    if (typed.name(j)) { if (nv) names.push([nv.si, cellAt(nv, 0), typedVal(s.name), old.series[f].name]); else nameEl = sourceEl("c:tx", null, [s.name], false); }
    followed.set(runKey(v0), vecText(vv));
    // (a series keeps its own categories, a secondary axis' say, unless it shares the ones the grid shows)
    series.push({ name: nameEl, cat: sharesCats(f) ? catOut : null, val: (tag, fc) => sourceEl(tag, vecText(vv), [], true, fc) });
  });
  // each series' error bars, labels from cells and bubble sizes, where they name cells: moved up past a row taken away
  // and grown into empty cells for a row added, as its values are; never written otherwise
  if (gone.length || n !== old.cats.length) data.series.forEach((s) => {
    if (s.from === undefined) return;
    const f = s.from;
    perPoint(m.sers[f]).forEach((pp) => {
      if (pp.f === null) return;
      const q = parseRef(pp.f), si = q ? sheetIndex(book0, q.sheet) : -1, pv = q && si >= 0 ? vecOf(q, si, m.dir) : null;
      if (!pv) throw new Error(`Series "${old.series[f].name}" has error bars or labels that name cells that can't be followed, so rows can't be added or taken away here; its values can be changed.`);
      if (followed.has(runKey(pv))) return;
      const nv2 = { ...pv };
      nv2.len = reshape(nv2, Array(n).fill(undefined), pv.len >= old.cats.length, `the error bars or labels of series "${old.series[f].name}"`);
      mark(pv.si, vecRect(pv), vecRect(nv2));
      followed.set(runKey(pv), vecText(nv2));
    });
  });
  // every move made, each name typed goes where its cell is now (a name in a cell a row taken away moved, say one of
  // the categories', is written where it went, never over what moved into its old place); one whose cell went with its
  // row refuses the edit
  const now2 = (si: number, a: { r: number; c: number }) => { const to = moved.get(`${si},${a.r},${a.c}`); return to === undefined ? a : to; };
  for (const [si, a, val, who] of names) {
    const to = now2(si, a);
    if (!to) throw new Error(`Series "${who}" has its name in ${named(si, a)}, a cell of the row taken away, so nothing was changed; change it in PowerPoint's Edit Data.`);
    setVal(si, to, val, true, `the name of series "${who}"`);
  }
  // a series added goes beside the last one on its sheet, lying the way it does (its name where that one's is now), in
  // empty cells only
  const tj = data.series.map((s, j) => (s.from !== undefined ? j : -1)).filter((j) => j >= 0).pop();
  if (data.series.some((s) => s.from === undefined)) {
    const t = tj === undefined ? null : vecs[tj];
    if (!t) throw new Error("This chart has no series to put a new one beside, so nothing was changed.");
    const tName = m.names[data.series[tj!].from!].vec, tAt = tName ? now2(tName.si, cellAt(tName, 0)) : null;
    // (past every line of the chart's data there, a series taken away included: its cells stay as they are)
    const across = (x: Vec | null) => (!x || x.si !== t.si ? [] : [t.dir === "col" ? vecRect(x).c2 : vecRect(x).r2]); // (the last column, or row, a run reaches)
    let line = Math.max(...[...vecs, ...m.vals.map((x) => x.vec), ...m.names.map((x) => x.vec), m.cat.vec].flatMap(across));
    data.series.forEach((s, j) => {
      if (s.from !== undefined) return;
      line++;
      const nv: Vec = { ...t, line, len: n };
      const nameAt = tName && tAt && tName.si === t.si ? (t.dir === "col" ? { r: tAt.r, c: line } : { r: line, c: tAt.c }) : null;
      for (const a of [...Array.from({ length: n }, (_, k) => cellAt(nv, k)), ...(nameAt ? [nameAt] : [])]) roomFor(t.si, a, "the new series");
      s.values.forEach((x, k) => { if (x !== null) write(t.si, cellAt(nv, k), x); });
      if (nameAt) write(t.si, nameAt, typedVal(s.name));
      mark(t.si, null, vecRect(nv));
      if (nameAt) mark(t.si, null, { r1: nameAt.r, c1: nameAt.c, r2: nameAt.r, c2: nameAt.c });
      series[j] = { name: nameAt ? sourceEl("c:tx", refText(t.pre, { r1: nameAt.r, c1: nameAt.c, r2: nameAt.r, c2: nameAt.c }), [], false) : sourceEl("c:tx", null, [s.name], false), cat: catOut, val: (tag, fc) => sourceEl(tag, vecText(nv), [], true, fc) };
    });
  }
  // every other reference in the chart part (a label's cell, a field's, a title's) follows its cells: where a row taken
  // away moved them; one naming a cell that went with its row refuses the edit
  const follow = (f: string, run: boolean): string => {
    const q = parseRef(f), si = q ? sheetIndex(book0, q.sheet) : -1;
    if (!q || si < 0) return f;
    const t = run ? followed.get(`${si}:${q.r1},${q.c1},${q.r2},${q.c2}`) : undefined;
    if (t !== undefined) return t;
    const a = moved.get(`${si},${q.r1},${q.c1}`), b = moved.get(`${si},${q.r2},${q.c2}`);
    if (a === undefined && b === undefined) return f;
    if (a === null || b === null) throw new Error(`Something in this chart (a label, a title or a field) names ${named(si, a === null ? { r: q.r1, c: q.c1 } : { r: q.r2, c: q.c2 })}, a cell of the row taken away, so nothing was changed; take the row away in PowerPoint's Edit Data instead.`);
    const A = a ?? { r: q.r1, c: q.c1 }, B = b ?? { r: q.r2, c: q.c2 };
    return refText(q.pre, { r1: A.r, c1: A.c, r2: B.r, c2: B.c });
  };
  if (!eds.size) return { pkg, book: book0, series, follow };
  if (held) throw new Error(hasFormulas(held));
  // the workbook: each sheet written, an Excel table that was exactly the chart's block on it following the block,
  // saved (nothing worked out: it holds no formulas)
  const bound = (rs: Rect[]) => (rs.length ? rs.reduce((a, q) => ({ r1: Math.min(a.r1, q.r1), c1: Math.min(a.c1, q.c1), r2: Math.max(a.r2, q.r2), c2: Math.max(a.c2, q.c2) })) : null);
  let next = book0;
  for (const [si, e] of eds) { const b = rects.get(si); next = withSheet(next, si, fitTables(e.done(), bound(b?.was ?? []), bound(b?.now ?? []))); }
  next = syncTables(next, book0);
  let bytes: Uint8Array;
  try { bytes = steady(writePackage(next, OS_AUTHOR)); } catch (e) { throw new Error(`This chart's workbook couldn't be written (${(e as Error)?.message ?? e}), so nothing was changed.`); }
  // (held to the save check's workbook rules against the workbook it was: a fault it came with stays, none is added)
  const added = newProblems(workbookFaults(bytes), workbookFaults(bytesOf(pkg, m.wb.part!)!));
  if (added.length) throw new Error(`That would leave the chart's workbook with ${added[0]}, so nothing was changed.`);
  return { pkg: withParts(pkg, { [m.wb.part!]: bytes }), book: next, series, follow };
}
const at2 = (x: X | undefined, ...tags: string[]) => tags.reduce<X | undefined>((e, t) => first(e, t), x);
/** A chart part changed by `fn` on its own copy, held to the save check's chart rules against the part it was given:
 *  what the change would add (a series' element out of the schema's order, an axis named and not there…) refuses it
 *  here, with nothing changed, wherever the chart came from (the save check holds the opened file's own charts; a
 *  copy or a new one is held here, as it's made). */
function editChart(pkg: Pkg, part: string, fn: (x: X) => void): Pkg {
  const x = clone(xmlOf(pkg, part)!);
  fn(x);
  const out = withParts(pkg, { [part]: x }), added = newProblems(chartProblems(out, part), chartProblems(pkg, part));
  if (added.length) throw new Error(`That would leave the chart with something PowerPoint may repair (${added[0]}), so nothing was changed.`);
  return out;
}
/** A series added: the look of the one before it where it's the kind's own (its marker shape, its labels' settings,
 *  no line or no fill where it has none: a scatter chart of markers only), never its colours (the chart's style gives
 *  the new one its own) or its points. */
function newSeries(template: X | undefined, fam: keyof typeof SER_ORDER, idx: number, order: number): X {
  const out = el("c:ser", {}, [v("c:idx", idx), v("c:order", order)]);
  if (!template) return out;
  const ord = SER_ORDER[fam];
  for (const k of elsOf(template)) {
    if (!ord.includes(k.tag)) continue; // (what the kind's series can't hold, a file may have anyway: not copied)
    if (k.tag === "c:invertIfNegative" || k.tag === "c:smooth" || k.tag === "c:shape" || k.tag === "c:explosion") out.kids.push(clone(k));
    else if (k.tag === "c:marker") out.kids.push(el("c:marker", {}, elsOf(k).filter((e) => e.tag === "c:symbol" || e.tag === "c:size").map(clone)));
    else if (k.tag === "c:dLbls") { const d = clone(k); d.kids = d.kids.filter((e) => !isX(e) || e.tag !== "c:dLbl"); out.kids.push(d); }
    else if (k.tag === "c:spPr") {
      const none = [first(k, "a:noFill") ? el("a:noFill") : null, first(first(k, "a:ln"), "a:noFill") ? el("a:ln", {}, [el("a:noFill")]) : null].filter((e): e is X => !!e);
      if (none.length) out.kids.push(el("c:spPr", {}, none));
    }
  }
  out.kids.sort((a, b) => ord.indexOf((a as X).tag) - ord.indexOf((b as X).tag));
  return out;
}
// (put() puts a new c:ser after the last child of an earlier kind; it belongs after the other series)
function moveAfterSeries(g: X, ser: X) {
  g.kids = g.kids.filter((k) => k !== ser);
  const last = g.kids.reduce((at, k, i) => (isX(k) && k.tag === "c:ser" ? i : at), -1);
  const ord = GROUP_ORDER[g.tag] ?? [];
  const i = last >= 0 ? last + 1 : g.kids.findIndex((k) => isX(k) && ord.indexOf(k.tag) > ord.indexOf("c:ser"));
  g.kids.splice(i < 0 ? g.kids.length : i, 0, ser);
}
/** A table that was exactly the chart's old block becomes exactly its new one (PowerPoint's data table follows its
 *  data): its columns kept by place, new ones added (their names from the header cells, by syncTables), the last
 *  ones dropped. */
function fitTables(sh: Sheet, was: Rect | null, now: Rect | null): Sheet {
  if (!was || !now || !sh.tables?.length) return sh;
  const eq = (a: Rect, b: Rect) => a.r1 === b.r1 && a.c1 === b.c1 && a.r2 === b.r2 && a.c2 === b.c2;
  let changed = false;
  const tables = sh.tables.map((t: Table) => {
    if (!eq(t.at, was) || t.totals || eq(was, now)) return t;
    changed = true;
    const width = now.c2 - now.c1 + 1;
    const cols = t.cols.slice(0, width);
    for (let i = cols.length; i < width; i++) { const id = nextColId({ cols, top: t.top }); cols.push({ id, name: `Column${i + 1}` }); t = { ...t, top: id }; }
    return { ...t, at: now, cols };
  });
  return changed ? { ...sh, tables } : sh;
}
function dropUnusedAxes(plot: X) {
  const used = new Set(groupsOf(plot).flatMap((g) => every(g, "c:axId").map((a) => a.attrs.val ?? "")));
  plot.kids = plot.kids.filter((k) => !isX(k) || !AXES.includes(k.tag) || used.has(first(k, "c:axId")?.attrs.val ?? ""));
  if (!elsOf(plot).some((k) => AXES.includes(k.tag))) plot.kids = plot.kids.filter((k) => !isX(k) || k.tag !== "c:dTable");
}

// ── Changing the type ────────────────────────────────────
const FILLS = ["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"];
const SPPR_ORDER = ["a:xfrm", "a:custGeom", "a:prstGeom", ...FILLS, "a:ln", "a:effectLst", "a:effectDag", "a:scene3d", "a:sp3d", "a:extLst"];
const LN_ORDER = ["a:noFill", "a:solidFill", "a:gradFill", "a:pattFill", "a:prstDash", "a:custDash", "a:round", "a:bevel", "a:miter", "a:headEnd", "a:tailEnd", "a:extLst"];
const colorEl = (fill: X | undefined) => elsOf(fill)[0];
/** A series' colour, as each kind shows it: its fill, its line's colour, or its markers' fill. */
function seriesColour(ser: X): X | undefined {
  const sp = first(ser, "c:spPr");
  return colorEl(first(sp, "a:solidFill")) ?? colorEl(first(first(sp, "a:ln"), "a:solidFill")) ?? colorEl(first(at2(ser, "c:marker", "c:spPr"), "a:solidFill"));
}
/** A series as another kind's: what both kinds have kept, in the new kind's order; its colour carried to where the new
 *  kind shows a series' colour (a line's colour becomes the bars' fill, a bar's fill the line's colour or a scatter
 *  chart's markers); what only the old kind has left behind. */
/** Where each kind of chart can put a data label (c:dLblPos, ST_DLblPos), as Office offers them for it: a place the
 *  new kind can't hold goes when a chart becomes that kind, and every other is kept. (Doughnut and area charts have no
 *  places of their own.) */
const CLUSTERED_PLACES = ["ctr", "inEnd", "inBase", "outEnd"], STACKED_PLACES = ["ctr", "inEnd", "inBase"];
const PLACES: Record<Exclude<ChartKind, "col" | "bar">, readonly string[]> = { line: ["ctr", "l", "r", "t", "b"], scatter: ["ctr", "l", "r", "t", "b"], area: [], pie: ["bestFit", "ctr", "inEnd", "outEnd"], doughnut: [] };
const placesOf = (kind: ChartKind, st: Stack): readonly string[] => (kind === "col" || kind === "bar" ? (st ? STACKED_PLACES : CLUSTERED_PLACES) : PLACES[kind]);
/** A label setting (c:dLbls and each c:dLbl in it) with only the places `places` holds. */
const placed = (d: X, places: readonly string[]) => { for (const e of [d, ...every(d, "c:dLbl")]) e.kids = e.kids.filter((k) => !isX(k) || k.tag !== "c:dLblPos" || places.includes(k.attrs.val ?? "")); return d; };
function convertSeries(ser: X, from: keyof typeof SER_ORDER, to: ChartKind, places: readonly string[]): X {
  const fam = familyOf(to), order = SER_ORDER[fam], out = el("c:ser"), colour = seriesColour(ser);
  const lineFam = (f: string) => f === "line" || f === "scatter";
  for (const k0 of elsOf(ser)) {
    let k = clone(k0);
    if (k.tag === "c:cat" && fam === "scatter") k = { ...k, tag: "c:xVal" };
    else if (k.tag === "c:xVal" && fam !== "scatter") k = { ...k, tag: "c:cat" };
    else if (k.tag === "c:val" && fam === "scatter") k = { ...k, tag: "c:yVal" };
    else if (k.tag === "c:yVal" && fam !== "scatter") k = { ...k, tag: "c:val" };
    if (!order.includes(k.tag)) continue;
    // (a point's own look keeps all it has: CT_DPt is the same for every kind; a label keeps the places the kind takes)
    if (k.tag === "c:dLbls") placed(k, places);
    out.kids.push(k);
  }
  // the colour, where the new kind shows it
  const sp = first(out, "c:spPr");
  if (lineFam(fam) && !lineFam(from)) {
    const s = sp ?? put(out, el("c:spPr"), order);
    s.kids = s.kids.filter((e) => !isX(e) || !FILLS.includes(e.tag));
    const ln = first(s, "a:ln") ?? put(s, el("a:ln", { w: 28575, cap: "rnd" }), SPPR_ORDER);
    ln.kids = ln.kids.filter((e) => !isX(e) || !["a:noFill", "a:solidFill", "a:gradFill", "a:pattFill"].includes(e.tag));
    if (fam === "scatter") put(ln, el("a:noFill"), LN_ORDER); // (a scatter chart's points as markers, as PowerPoint's own is)
    else if (colour) put(ln, el("a:solidFill", {}, [clone(colour)]), LN_ORDER);
    if (fam === "line" && !first(ln, "a:round")) put(ln, el("a:round"), LN_ORDER);
  } else if (!lineFam(fam) && lineFam(from)) {
    if (sp) sp.kids = sp.kids.filter((e) => !isX(e) || (e.tag !== "a:ln" && !FILLS.includes(e.tag)));
    if (colour && fam !== "pie") put(sp ?? put(out, el("c:spPr"), order), el("a:solidFill", {}, [clone(colour)]), SPPR_ORDER);
  } else if (fam === "line" && from === "scatter" && sp) {
    // a markers-only scatter series' line had no fill: as a line, it shows in its colour
    const ln = first(sp, "a:ln");
    if (ln && first(ln, "a:noFill")) { ln.kids = ln.kids.filter((e) => !isX(e) || e.tag !== "a:noFill"); if (colour) put(ln, el("a:solidFill", {}, [clone(colour)]), LN_ORDER); }
  }
  // a pie's slices vary by point (varyColors): one fill for the whole series would paint every slice alike
  if (fam === "pie" && from !== "pie") { const s = first(out, "c:spPr"); if (s) s.kids = s.kids.filter((e) => !isX(e) || !FILLS.includes(e.tag)); }
  if (sp && !elsOf(sp).length) out.kids = out.kids.filter((k) => k !== sp);
  // what the new kind's series always say
  if (fam === "bar" && !first(out, "c:invertIfNegative")) put(out, v("c:invertIfNegative", 0), order);
  if (fam === "line" && !first(out, "c:marker")) put(out, el("c:marker", {}, [v("c:symbol", "none")]), order);
  if (fam === "scatter") {
    const mk = first(out, "c:marker") ?? put(out, el("c:marker"), order);
    if (!first(mk, "c:symbol") || first(mk, "c:symbol")?.attrs.val === "none") { put(mk, v("c:symbol", "circle"), MARKER_ORDER); put(mk, v("c:size", 5), MARKER_ORDER); }
    if (colour && !first(mk, "c:spPr")) put(mk, el("c:spPr", {}, [el("a:solidFill", {}, [clone(colour)])]), MARKER_ORDER);
  }
  if ((fam === "line" || fam === "scatter") && !first(out, "c:smooth")) put(out, v("c:smooth", 0), order);
  return out;
}
/** An axis id no axis of the chart has, and the one after it free too (PowerPoint's are large random numbers). */
function freeAxId(plot: X): number {
  const taken = new Set(deep(plot, "c:axId").map((a) => a.attrs.val));
  for (;;) { const id = 500000000 + Math.floor(Math.random() * 400000000); if (!taken.has(String(id)) && !taken.has(String(id + 1))) return id; }
}
const catAxEl = (id: number, cross: number, pos: string) => el("c:catAx", {}, [v("c:axId", id), el("c:scaling", {}, [v("c:orientation", "minMax")]), v("c:delete", 0), v("c:axPos", pos), el("c:numFmt", { formatCode: "General", sourceLinked: 1 }), v("c:majorTickMark", "none"), v("c:minorTickMark", "none"), v("c:tickLblPos", "nextTo"), v("c:crossAx", cross), v("c:crosses", "autoZero"), v("c:auto", 1), v("c:lblAlgn", "ctr"), v("c:lblOffset", 100), v("c:noMultiLvlLbl", 0)]);
const valAxEl = (id: number, cross: number, pos: string, between: string, grid: boolean) => el("c:valAx", {}, [v("c:axId", id), el("c:scaling", {}, [v("c:orientation", "minMax")]), v("c:delete", 0), v("c:axPos", pos), grid ? el("c:majorGridlines") : null, el("c:numFmt", { formatCode: "General", sourceLinked: 1 }), v("c:majorTickMark", "none"), v("c:minorTickMark", "none"), v("c:tickLblPos", "nextTo"), v("c:crossAx", cross), v("c:crosses", "autoZero"), v("c:crossBetween", between)]);
/** An axis as the other kind (a category axis as a value axis, for a scatter chart's X; and back): what both have,
 *  in the new kind's order, and what the new kind needs. */
function retypeAxis(ax: X, tag: "c:catAx" | "c:valAx", between: string): X {
  if (ax.tag === tag) return ax;
  const order = AX_ORDER[tag], out = el(tag, {}, elsOf(ax).filter((k) => order.includes(k.tag) && k.tag !== "c:extLst").map(clone));
  if (tag === "c:valAx") put(out, v("c:crossBetween", between), order);
  else { put(out, v("c:auto", 1), order); put(out, v("c:lblAlgn", "ctr"), order); put(out, v("c:lblOffset", 100), order); put(out, v("c:noMultiLvlLbl", 0), order); }
  return out;
}
const FLIP: Record<string, string> = { b: "l", l: "b", t: "r", r: "t" };
/** Change a chart to another kind (and its stacking), every series moved into one group of that kind with what both
 *  kinds have (convertSeries), the axes the new kind needs (kept, retyped or made), and the ones it doesn't gone. */
export function setChartKind(pkg: Pkg, slidePart: string, key: string, kind: ChartKind, stack: Stack = ""): Pkg {
  const part = need(pkg, slidePart, key), info = chartInfo(pkg, slidePart, key);
  if (info.can.kind) throw new Error(info.can.kind);
  if (info.kind === kind && (info.stack === stack || kind === "pie" || kind === "doughnut" || kind === "scatter")) return pkg;
  return editChart(pkg, part, (x) => {
    const chart = first(x, "c:chart")!, plot = first(chart, "c:plotArea")!, groups = groupsOf(plot), old = groups[0], oldFam = FAMILY[old.tag], wasKeys = legendKeys(plot, info.data.cats.length);
    const [ca, va] = axisPair(plot);
    const tag = GROUP_OF[kind], fam = familyOf(kind), ord = GROUP_ORDER[tag];
    const g = el(tag);
    const st = kind === "pie" || kind === "doughnut" || kind === "scatter" ? "" : stack;
    const grouping = st === "percent" ? "percentStacked" : st === "stacked" ? "stacked" : fam === "bar" ? "clustered" : "standard";
    if (tag === "c:barChart") { g.kids.push(v("c:barDir", kind === "bar" ? "bar" : "col"), v("c:grouping", grouping)); }
    else if (tag === "c:lineChart" || tag === "c:areaChart") g.kids.push(v("c:grouping", grouping));
    else if (tag === "c:scatterChart") g.kids.push(v("c:scatterStyle", "lineMarker"));
    // whether points vary in colour stays as it was (every kind holds it), but a pie from another kind varies: a pie
    // whose slices are one colour can't be read (PowerPoint's own pie varies them)
    const vary = first(old, "c:varyColors");
    g.kids.push(fam === "pie" && oldFam !== "pie" ? v("c:varyColors", 1) : vary ? clone(vary) : v("c:varyColors", fam === "pie" ? 1 : 0));
    const places = placesOf(kind, st);
    for (const og of groups) for (const s of every(og, "c:ser")) g.kids.push(convertSeries(s, FAMILY[og.tag], kind, places));
    const dl = first(old, "c:dLbls");
    if (dl) g.kids.push(placed(clone(dl), places));
    // what else the old group has that the new one holds (drop lines, high-low lines, up-down bars, series lines…)
    const MADE = new Set(["c:barDir", "c:grouping", "c:scatterStyle", "c:varyColors", "c:ser", "c:dLbls", "c:gapWidth", "c:overlap", "c:marker", "c:firstSliceAng", "c:holeSize", "c:axId", "c:extLst"]);
    for (const k of elsOf(old)) if (!MADE.has(k.tag) && ord.includes(k.tag)) g.kids.push(clone(k));
    if (tag === "c:barChart") {
      const gw = first(old, "c:gapWidth"), ov = first(old, "c:overlap");
      g.kids.push(old.tag === "c:barChart" && gw ? clone(gw) : v("c:gapWidth", st ? 150 : 219));
      g.kids.push(st ? v("c:overlap", 100) : old.tag === "c:barChart" && ov && !first(old, "c:grouping")?.attrs.val?.includes("tacked") ? clone(ov) : v("c:overlap", -27));
    }
    if (tag === "c:lineChart") g.kids.push(clone((old.tag === "c:lineChart" && first(old, "c:marker")) || v("c:marker", 1)));
    if (tag === "c:pieChart" || tag === "c:doughnutChart") g.kids.push(clone(first(old, "c:firstSliceAng") ?? v("c:firstSliceAng", 0)));
    if (tag === "c:doughnutChart") g.kids.push(clone(first(old, "c:holeSize") ?? v("c:holeSize", 50)));
    // the axes: a category and a value axis, two value axes for a scatter chart, none for a pie
    let axes: X[] = [];
    if (fam !== "pie") {
      const between = kind === "area" ? "midCat" : fam === "scatter" ? "midCat" : "between";
      let a = ca, b = va;
      if (!a || !b) { const ia = freeAxId(plot), ib = ia + 1; a = fam === "scatter" ? valAxEl(ia, ib, "b", "midCat", false) : catAxEl(ia, ib, "b"); b = valAxEl(ib, ia, "l", between, true); }
      // (a date axis stays one for the kinds that have categories)
      a = clone(fam === "scatter" ? retypeAxis(a, "c:valAx", between) : a.tag === "c:dateAx" ? a : retypeAxis(a, "c:catAx", between));
      b = clone(retypeAxis(b, "c:valAx", between));
      for (const ax of [a, b]) if (ax.tag === "c:valAx") put(ax, v("c:crossBetween", between), AX_ORDER["c:valAx"]);
      // a bar chart's categories run down the side: its axes swap places with a column chart's
      const wasBar = info.kind === "bar", isBar = kind === "bar";
      if (wasBar !== isBar) for (const ax of [a, b]) { const p = first(ax, "c:axPos"); if (p) p.attrs.val = FLIP[p.attrs.val] ?? p.attrs.val; }
      // a 100% chart's value axis reads in percent (PowerPoint draws 0 to 1 under a General format); General again when
      // it stops being one
      if (b.tag === "c:valAx" && fam !== "scatter") {
        if (st === "percent") put(b, el("c:numFmt", { formatCode: "0%", sourceLinked: 0 }), AX_ORDER["c:valAx"]);
        else if (info.stack === "percent" && first(b, "c:numFmt")?.attrs.formatCode === "0%") put(b, el("c:numFmt", { formatCode: "General", sourceLinked: 1 }), AX_ORDER["c:valAx"]);
      }
      const ida = first(a, "c:axId")!.attrs.val, idb = first(b, "c:axId")!.attrs.val;
      put(a, v("c:crossAx", idb), AX_ORDER[a.tag]); put(b, v("c:crossAx", ida), AX_ORDER[b.tag]);
      g.kids.push(v("c:axId", ida), v("c:axId", idb));
      axes = [a, b];
    }
    if (old.tag === tag) { const ext = first(old, "c:extLst"); if (ext) g.kids.push(clone(ext)); }
    g.kids.sort((p, q) => ord.indexOf((p as X).tag) - ord.indexOf((q as X).tag));
    // the plot area: the new group where the old ones were, then its axes, then what followed them
    const layout = first(plot, "c:layout"), rest = elsOf(plot).filter((k) => !FAMILY[k.tag] && !AXES.includes(k.tag) && k.tag !== "c:layout" && !(fam === "pie" && k.tag === "c:dTable"));
    plot.kids = [...(layout ? [layout] : []), g, ...axes, ...rest];
    // a flat chart: no 3D view, floor or walls
    chart.kids = chart.kids.filter((k) => !isX(k) || !["c:view3D", "c:floor", "c:sideWall", "c:backWall"].includes(k.tag));
    // the legend's entries follow what they're the entries of (a pie's of one series are its points instead)
    moveLegend(x, wasKeys, legendKeys(plot, info.data.cats.length), (k) => k);
  });
}

// ── Titles, legend, data labels ──────────────────────────
const richOf = (text: string, vertical = false) => el("c:rich", {}, [el("a:bodyPr", vertical ? { rot: -5400000, vert: "horz" } : {}), el("a:lstStyle"), ...text.split("\n").map((line) => el("a:p", {}, [el("a:pPr", {}, [el("a:defRPr")]), ...(line ? [el("a:r", {}, [el("a:rPr", { lang: "en-US" }), el("a:t", {}, [line])])] : []), el("a:endParaRPr", { lang: "en-US" })]))]);
/** A title (the chart's or an axis'): its words changed where it has rich text of its own (every word kept keeps its
 *  look: text.ts), else words of its own in place of a linked or automatic one; its look (txPr) kept. */
function titled(t: X | undefined, text: string, vertical: boolean): X {
  const out = t ? clone(t) : el("c:title", {}, [v("c:overlay", 0)]);
  const tx = first(out, "c:tx"), rich = first(tx, "c:rich");
  if (rich) { writeParas(rich, parasFromEdit(readParas(rich), text)); return out; }
  out.kids = out.kids.filter((k) => !isX(k) || k.tag !== "c:tx");
  put(out, el("c:tx", {}, [richOf(text, vertical)]), TITLE_ORDER);
  if (!first(out, "c:overlay")) put(out, v("c:overlay", 0), TITLE_ORDER);
  return out;
}
/** The chart's title: its words (lines with "\n"), or null for none (and none shown automatically either). */
export function setChartTitle(pkg: Pkg, slidePart: string, key: string, text: string | null): Pkg {
  const part = need(pkg, slidePart, key);
  return editChart(pkg, part, (x) => {
    const chart = first(x, "c:chart")!, t = first(chart, "c:title");
    chart.kids = chart.kids.filter((k) => !isX(k) || (k.tag !== "c:title" && k.tag !== "c:autoTitleDeleted"));
    if (text === null) { put(chart, v("c:autoTitleDeleted", 1), CHART_ORDER); return; }
    put(chart, titled(t, text, false), CHART_ORDER);
    put(chart, v("c:autoTitleDeleted", 0), CHART_ORDER);
  });
}
/** What the chart panel changed (chart-grid.ts: only what the owner changed there), put in as one edit: the data, then
 *  the type (made from the series the data left), then the titles, the legend and the labels, each only when sent. */
export function applyChartChange(pkg: Pkg, slidePart: string, key: string, ch: ChartChange): Pkg {
  let p = pkg;
  if (ch.data) p = setChartData(p, slidePart, key, ch.data);
  if (ch.kind) p = setChartKind(p, slidePart, key, ch.kind.kind, ch.kind.stack);
  if (ch.title !== undefined) p = setChartTitle(p, slidePart, key, ch.title);
  if (ch.axes?.cat !== undefined) p = setAxisTitle(p, slidePart, key, "cat", ch.axes.cat);
  if (ch.axes?.val !== undefined) p = setAxisTitle(p, slidePart, key, "val", ch.axes.val);
  if (ch.legend !== undefined) p = setLegend(p, slidePart, key, ch.legend);
  if (ch.labels !== undefined) p = setDataLabels(p, slidePart, key, ch.labels);
  return p;
}
/** An axis' title: "cat", the category (or a scatter chart's X) axis; "val", the value axis. null takes it away. */
export function setAxisTitle(pkg: Pkg, slidePart: string, key: string, which: "cat" | "val", text: string | null): Pkg {
  const part = need(pkg, slidePart, key), [ca, va] = axisPair(at2(xmlOf(pkg, part), "c:chart", "c:plotArea"));
  if (!ca || !va) throw new Error("This chart has no axes to give a title.");
  const target = which === "cat" ? ca : va;
  return editChart(pkg, part, (x) => {
    const plot = at2(x, "c:chart", "c:plotArea")!, id = first(target, "c:axId")?.attrs.val, ax = elsOf(plot).find((k) => AXES.includes(k.tag) && first(k, "c:axId")?.attrs.val === id)!;
    const t = first(ax, "c:title");
    ax.kids = ax.kids.filter((k) => !isX(k) || k.tag !== "c:title");
    if (text === null) return;
    const pos = first(ax, "c:axPos")?.attrs.val;
    put(ax, titled(t, text, pos === "l" || pos === "r"), AX_ORDER[ax.tag]);
  });
}
/** Where the legend is (r, l, t, b, tr), or null for none. A position chosen takes away a legend's own placing. */
export function setLegend(pkg: Pkg, slidePart: string, key: string, pos: LegendPos | null): Pkg {
  const part = need(pkg, slidePart, key);
  return editChart(pkg, part, (x) => {
    const chart = first(x, "c:chart")!;
    if (pos === null) { chart.kids = chart.kids.filter((k) => !isX(k) || k.tag !== "c:legend"); return; }
    const lg = first(chart, "c:legend") ?? put(chart, el("c:legend", {}, [v("c:overlay", 0)]), CHART_ORDER);
    lg.kids = lg.kids.filter((k) => !isX(k) || (k.tag !== "c:legendPos" && k.tag !== "c:layout"));
    put(lg, v("c:legendPos", pos), LEGEND_ORDER);
  });
}
const flags = (d: X, show: boolean) => {
  d.kids = d.kids.filter((k) => !isX(k) || (k.tag !== "c:delete" && !DLBLS_FLAGS.includes(k.tag)));
  for (const f of DLBLS_FLAGS) put(d, v(f, show && f === "c:showVal" ? 1 : 0), d.tag === "c:dLbl" ? DLBL_ORDER : DLBLS_ORDER);
};
/** Data labels on (each point's value) or off, for every series. */
export function setDataLabels(pkg: Pkg, slidePart: string, key: string, show: boolean): Pkg {
  const part = need(pkg, slidePart, key);
  return editChart(pkg, part, (x) => {
    const plot = at2(x, "c:chart", "c:plotArea")!;
    for (const g of groupsOf(plot)) {
      if (!GROUP_ORDER[g.tag]?.includes("c:dLbls")) continue; // (a surface chart has no labels)
      const gd = first(g, "c:dLbls") ?? put(g, el("c:dLbls"), GROUP_ORDER[g.tag]);
      flags(gd, show);
      for (const s of every(g, "c:ser")) {
        const sd = first(s, "c:dLbls");
        if (!sd) continue;
        // a point's own label that says it's deleted shows when labels go on; the others say what the series does
        sd.kids = sd.kids.filter((k) => !isX(k) || k.tag !== "c:dLbl" || !(show && on(first(k, "c:delete"))));
        for (const d of every(sd, "c:dLbl")) if (!on(first(d, "c:delete"))) flags(d, show);
        flags(sd, show);
      }
    }
  });
}

// ── A new chart ──────────────────────────────────────────
/** PowerPoint's table for a new chart of each kind (its own sample data). */
export function sampleData(kind: ChartKind): ChartData {
  if (kind === "pie" || kind === "doughnut") return { cats: ["1st Qtr", "2nd Qtr", "3rd Qtr", "4th Qtr"], series: [{ name: "Sales", values: [8.2, 3.2, 1.4, 1.2] }] };
  if (kind === "scatter") return { cats: ["0.7", "1.8", "2.6"], series: [{ name: "Y-Values", values: [2.7, 3.2, 0.8] }] };
  return { cats: ["Category 1", "Category 2", "Category 3", "Category 4"], series: [{ name: "Series 1", values: [4.3, 2.5, 3.5, 4.5] }, { name: "Series 2", values: [2.4, 4.4, 1.8, 2.8] }, { name: "Series 3", values: [2, 2, 3, 5] }] };
}
/** Put a chart on a slide, as PowerPoint writes one: the chart part (its data in its embedded workbook, Sheet1 from A1:
 *  categories down column A, a series a column with its name on top), the workbook as a package of the chart, the
 *  relationships and content types, and a graphic frame showing it. Returns the frame's key. */
export function insertChart(pkg: Pkg, slidePart: string, kind: ChartKind, box: { x: number; y: number; w: number; h: number }, stack: Stack = "", data: ChartData = sampleData(kind)): [Pkg, string] {
  const n = data.cats.length, numCats = kind === "scatter";
  // the workbook
  let book = newBook(["Sheet1"]);
  book = fromRows(book, 0, [["", ...data.series.map((s) => s.name)], ...data.cats.map((c, i) => [numCats && numOf(c) !== null ? numOf(c)! : c, ...data.series.map((s) => s.values[i] ?? undefined)])]);
  const wbBytes = steady(writePackage(book, OS_AUTHOR));
  const sh = book.sheets[0], last = n; // (the data in rows 2…n+1)
  const ref = (c: number, r1: number, r2: number) => refText("Sheet1", { r1, c1: c, r2, c2: c });
  // the chart part: a column chart of the table, then made the kind asked for (setChartKind's own conversion)
  const sers = data.series.map((s, j) => el("c:ser", {}, [v("c:idx", j), v("c:order", j),
    sourceEl("c:tx", ref(j + 1, 0, 0), [cellText(book, getCell(sh, 0, j + 1))], false), v("c:invertIfNegative", 0),
    sourceEl("c:cat", ref(0, 1, last), data.cats.map((c) => (numCats ? (numOf(c) === null ? null : fmt(numOf(c)!)) : c)), numCats),
    sourceEl("c:val", ref(j + 1, 1, last), s.values.map((x) => (x === null ? null : fmt(x))), true)]));
  const chart = el("c:chartSpace", {}, [
    v("c:date1904", 0), v("c:lang", "en-US"), v("c:roundedCorners", 0),
    el("c:chart", {}, [
      // (a pie's title is the automatic one, its series' name, as PowerPoint's own new pie has it)
      el("c:title", {}, [kind === "pie" || kind === "doughnut" ? null : el("c:tx", {}, [richOf("Chart Title")]), v("c:overlay", 0)]),
      v("c:autoTitleDeleted", 0),
      el("c:plotArea", {}, [el("c:layout"),
        el("c:barChart", {}, [v("c:barDir", "col"), v("c:grouping", "clustered"), v("c:varyColors", 0), ...sers, v("c:gapWidth", 219), v("c:overlap", -27), v("c:axId", 500000001), v("c:axId", 500000002)]),
        catAxEl(500000001, 500000002, "b"), valAxEl(500000002, 500000001, "l", "between", true)]),
      el("c:legend", {}, [v("c:legendPos", "b"), v("c:overlay", 0)]),
      v("c:plotVisOnly", 1), v("c:dispBlanksAs", "gap"),
    ]),
    el("c:txPr", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p", {}, [el("a:pPr", {}, [el("a:defRPr", { sz: 1800 })]), el("a:endParaRPr", { lang: "en-US" })])]),
    el("c:externalData", { "r:id": "rId1" }, [v("c:autoUpdate", 0)]),
  ]);
  const chartPart = freeName(pkg, "ppt/charts", "chart", "xml"), wbPart = freeEmbedding(pkg);
  let p = withParts(pkg, { [chartPart]: chart, [wbPart]: wbBytes });
  p = setOverride(p, chartPart, CT_CHART);
  p = ensureDefault(p, "xlsx", CT_XLSX);
  let rid: string, wid: string;
  [p, wid] = addRel(p, chartPart, RT_PACKAGE, wbPart);
  if (wid !== "rId1") p = editChart(p, chartPart, (x) => { first(x, "c:externalData")!.attrs["r:id"] = wid; });
  [p, rid] = addRel(p, slidePart, RT_CHART, chartPart);
  let key = "";
  const emu = (pt: number) => Math.round(pt * EMU);
  const slide0 = xmlOf(p, slidePart)!, slide = clone(slide0), id = idMaker(p, slidePart, slide)(), tree = treeOf(slide);
  const frame = el("p:graphicFrame", {}, [
    el("p:nvGraphicFramePr", {}, [el("p:cNvPr", { id, name: `Chart ${id - 1}` }), el("p:cNvGraphicFramePr"), el("p:nvPr")]),
    el("p:xfrm", {}, [el("a:off", { x: emu(box.x), y: emu(box.y) }), el("a:ext", { cx: emu(box.w), cy: emu(box.h) })]),
    el("a:graphic", {}, [el("a:graphicData", { uri: CHART_URI }, [el("c:chart", { "r:id": rid })])]),
  ]);
  insertShapes(tree, [frame]);
  key = String(elsOf(tree).indexOf(frame));
  p = withParts(p, { [slidePart]: slide });
  if (kind !== "col" || stack) p = setChartKind(p, slidePart, key, kind, stack);
  // a new chart holds nothing the save check would refuse in an opened one
  const bad = [...chartProblems(p, chartPart), ...workbookFaults(bytesOf(p, wbPart)!)];
  if (bad.length) throw new Error(`The new chart came out with something PowerPoint may repair (${bad[0]}), so it wasn't put in.`);
  return [p, key];
}
/** The first free name PowerPoint's way: Microsoft_Excel_Worksheet.xlsx, then …1, …2. */
function freeEmbedding(p: Pkg): string {
  const base = "ppt/embeddings/Microsoft_Excel_Worksheet";
  return has(p, `${base}.xlsx`) ? freeName(p, "ppt/embeddings", "Microsoft_Excel_Worksheet", "xlsx") : `${base}.xlsx`;
}
