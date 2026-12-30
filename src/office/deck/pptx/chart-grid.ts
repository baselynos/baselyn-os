// What the chart panel puts in (ChartPanel.tsx; chart-edit.ts does it): only what the owner changed there, known from
// the panel's own input events, never by comparing with a reading of the chart (a RAND() worked out again reads
// otherwise, and is no edit). The grid's cells carry a "changed" mark each; a cell left as it was goes back exactly as
// the chart read it, one changed goes as typed (trimmed; a number as the number it reads as, `numIn`), and every one changed is named in the data's `typed`, the
// only cells an edit writes. Titles, axis titles, the legend, labels and the type go only when changed, as typed. Pure.
import type { ChartData, ChartInfo, ChartKind, LegendPos, Stack, Typed } from "./chart-edit";
import { trimS } from "./xml.ts";

/** Everything the panel can change, as Editor.tsx puts it in. */
export type ChartChange = { kind?: { kind: ChartKind; stack: Stack }; data?: ChartData; title?: string | null; axes?: { cat?: string | null; val?: string | null }; legend?: LegendPos | null; labels?: boolean };
/** A value as its grid cell shows it (what the panel starts the cell with). */
export const shownVal = (v: number | null) => (v === null ? "" : String(v));
/** Typed words as a chart's number: null for blank, undefined for words that aren't one. The one reading the panel and
 *  the writer share (chart-edit.ts reads every typed number and every cache through it), so the panel never sends what
 *  the writer would refuse (gate review 4): decimal digits with a point and an exponent, XML's white space round them
 *  (JavaScript's Number alone takes "0x10", a no-break space as 0 and its own white space; a "1,000" is no number to
 *  either, and refused in the panel with the writer's sentence). */
export const numIn = (t: string): number | null | undefined => {
  const s = trimS(t);
  if (s === "") return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};
/** What a chart of numbered categories says of a category typed that isn't a number (the writer's sentence too). */
export const catsAreNumbers = (kind: ChartKind | null) => (kind === "scatter" ? "This scatter chart's X values are numbers." : "This chart's categories are numbers.");
/** The grid as the panel holds it: each row's category, whether the owner changed it, and where the row came from
 *  (null: added); each series' name and cells as typed, each with its changed mark, and which series it is. */
export type Grid = {
  cats: string[]; catDirty: boolean[]; rowFrom: (number | null)[];
  series: { name: string; nameDirty: boolean; from?: number; values: string[]; dirty: boolean[] }[];
};
/** The grid the panel opens with: the chart's data as it reads, nothing changed. */
export function gridOf(info: ChartInfo): Grid {
  const n = info.data.cats.length;
  return {
    cats: [...info.data.cats], catDirty: Array(n).fill(false), rowFrom: info.data.rows ?? info.data.cats.map((_, i) => i),
    series: info.data.series.map((s) => ({ name: s.name, nameDirty: false, from: s.from, values: s.values.map(shownVal), dirty: Array(n).fill(false) })),
  };
}
/** The text a cell of the grid started with (null: a row or series added, which has none). */
export function startedWith(info: ChartInfo, g: Grid, j: number | null, i: number | null): string | null {
  const o = i === null ? null : g.rowFrom[i], s = j === null ? null : g.series[j], was = s?.from !== undefined ? info.data.series[s.from] : null;
  if (j === null) return o === null || o === undefined ? null : info.data.cats[o];
  if (!was) return null;
  if (i === null) return was.name;
  return o === null || o === undefined ? null : shownVal(was.values[o]);
}
/** The panel's edits to its grid, each from its own control's input event: typing in a cell marks it changed unless
 *  it's back to what it started with (a cell of a row or series added has nothing to go back to: all of it goes in);
 *  a row or series taken away takes its marks with it, one added starts unmarked. `j` a series, `i` a row. */
export function typeCell(info: ChartInfo, g: Grid, j: number, i: number, t: string): Grid {
  const was = startedWith(info, g, j, i);
  return { ...g, series: g.series.map((s, n) => (n === j ? { ...s, values: s.values.map((v, m) => (m === i ? t : v)), dirty: s.dirty.map((d, m) => (m === i ? was !== null && t !== was : d)) } : s)) };
}
export function typeName(info: ChartInfo, g: Grid, j: number, t: string): Grid {
  const was = startedWith(info, g, j, null);
  return { ...g, series: g.series.map((s, n) => (n === j ? { ...s, name: t, nameDirty: was !== null && t !== was } : s)) };
}
export function typeCat(info: ChartInfo, g: Grid, i: number, t: string): Grid {
  const was = startedWith(info, g, null, i);
  return { ...g, cats: g.cats.map((c, m) => (m === i ? t : c)), catDirty: g.catDirty.map((d, m) => (m === i ? was !== null && t !== was : d)) };
}
export const dropRow = (g: Grid, i: number): Grid => ({ cats: g.cats.filter((_, m) => m !== i), catDirty: g.catDirty.filter((_, m) => m !== i), rowFrom: g.rowFrom.filter((_, m) => m !== i), series: g.series.map((s) => ({ ...s, values: s.values.filter((_, m) => m !== i), dirty: s.dirty.filter((_, m) => m !== i) })) });
export const addRow = (g: Grid, cat: string): Grid => ({ cats: [...g.cats, cat], catDirty: [...g.catDirty, false], rowFrom: [...g.rowFrom, null], series: g.series.map((s) => ({ ...s, values: [...s.values, ""], dirty: [...s.dirty, false] })) });
export const dropSeries = (g: Grid, j: number): Grid => ({ ...g, series: g.series.filter((_, n) => n !== j) });
export const addSeries = (g: Grid, name: string): Grid => ({ ...g, series: [...g.series, { name, nameDirty: false, from: undefined, values: g.cats.map(() => ""), dirty: g.cats.map(() => false) }] });
/** Whether the grid holds anything to put in: a cell changed, or a row or series added or taken away. */
export function gridChanged(info: ChartInfo, g: Grid): boolean {
  const n0 = info.data.cats.length;
  return g.catDirty.some(Boolean) || g.series.some((s) => s.nameDirty || s.dirty.some(Boolean) || s.from === undefined)
    || g.rowFrom.length !== n0 || g.rowFrom.some((r, i) => r !== i) || g.series.length !== info.data.series.length || g.series.some((s, j) => s.from !== j);
}
/** The data the grid stands for, with what was typed named, or a sentence saying what in it isn't right (only what was
 *  typed is checked: an untouched #N/A among a scatter chart's X values is left as it is). */
export function gridData(info: ChartInfo, g: Grid): ChartData | string {
  const typed: Typed = { cats: [], names: [], values: [] };
  const catTyped = (i: number) => g.rowFrom[i] === null || g.catDirty[i];
  // (a category typed in a chart of numbered categories goes as its number, read here once by the writer's own reading,
  // written as the number's own text, which the writer reads back as that number; one that isn't a number is refused
  // here with the writer's sentence, before Put it in)
  const cats: string[] = [];
  for (const [i, c] of g.cats.entries()) {
    const o = g.rowFrom[i];
    if (o !== null && g.catDirty[i]) typed.cats.push(i);
    if (!catTyped(i)) { cats.push(info.data.cats[o!]); continue; }
    if (!info.numericCats) { cats.push(c.trim()); continue; }
    const v = numIn(c);
    if (v === undefined) return `“${trimS(c)}” isn't a number. ${catsAreNumbers(info.kind)}`;
    cats.push(v === null ? "" : String(v));
  }
  const out: ChartData = { cats, rows: g.rowFrom, series: [], typed };
  for (const [j, s] of g.series.entries()) {
    const was = s.from !== undefined ? info.data.series[s.from] : null, values: (number | null)[] = [];
    for (const [i, t] of s.values.entries()) {
      const o = g.rowFrom[i];
      if (was && o !== null && !s.dirty[i]) { values.push(was.values[o]); continue; }
      const v = numIn(t);
      if (v === undefined) return `“${trimS(t)}” in ${trimS(s.name) || "a series"}, ${trimS(g.cats[i] ?? "") || `row ${i + 1}`}, isn't a number.`;
      values.push(v);
      if (was && o !== null) typed.values.push([j, i]);
    }
    if (was && s.nameDirty) typed.names.push(j);
    out.series.push({ name: was && !s.nameDirty ? was.name : s.name.trim(), values, ...(s.from !== undefined ? { from: s.from } : {}) });
  }
  return out;
}
/** The type as the panel's list keys it (a pie's, doughnut's or scatter chart's has no stacking). */
export const kindKey = (k: ChartKind | null, st: Stack) => `${k}|${k === "pie" || k === "doughnut" || k === "scatter" ? "" : st}`;
/** The panel's other controls as they stand: the type's key, the title's tick and words, each axis title's words (empty:
 *  none), the legend's place and the labels' tick. */
export type Controls = { kind: string; hasTitle: boolean; title: string; cat: string; val: string; legend: LegendPos | "none"; labels: boolean };
/** The controls as the panel opens them on the chart. */
export const controlsOf = (info: ChartInfo): Controls => ({ kind: kindKey(info.kind, info.stack), hasTitle: info.title !== null, title: info.title ?? "Chart Title", cat: info.axes?.cat ?? "", val: info.axes?.val ?? "", legend: info.legend ?? "none", labels: info.labels });
/** What of the controls goes in: each one the owner left other than the panel opened it, exactly as typed (a title of
 *  "Revenue" with an empty line after it, or of spaces only, goes as it is; an axis title emptied is none); a control
 *  left as it opened sends nothing, so its part of the chart isn't written. */
export function controlChanges(info: ChartInfo, c: Controls): ChartChange {
  const c0 = controlsOf(info), ch: ChartChange = {}, [k, st] = c.kind.split("|") as [ChartKind | "null", Stack];
  if (c.kind !== c0.kind && k !== "null") ch.kind = { kind: k, stack: st };
  if (c.hasTitle !== c0.hasTitle || (c.hasTitle && c.title !== c0.title)) ch.title = c.hasTitle ? c.title : null;
  // (axis titles where the type shown has axes, and the chart has them or gets them: a pie made another kind)
  const axes = k !== "pie" && k !== "doughnut" && !!(info.axes || info.kind === "pie" || info.kind === "doughnut");
  if (axes && (c.cat !== c0.cat || c.val !== c0.val)) ch.axes = { ...(c.cat !== c0.cat ? { cat: c.cat === "" ? null : c.cat } : {}), ...(c.val !== c0.val ? { val: c.val === "" ? null : c.val } : {}) };
  if (c.legend !== c0.legend) ch.legend = c.legend === "none" ? null : c.legend;
  if (c.labels !== c0.labels) ch.labels = c.labels;
  return ch;
}
