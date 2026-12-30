// The chart grid as an exact map of addresses (chart-edit.ts), held as a property over random charts: series on two
// sheets, in columns that aren't side by side with the owner's own data between them and below them, one sometimes
// shorter than the rest, categories of one level or two, cells holding errors (=NA()) and formulas among the
// chart's own, and formulas that change by themselves (RAND, NOW, TODAY, RANDBETWEEN) among the chart's and the
// owner's, and ones the editor can't follow (OFFSET, INDIRECT, FILTERXML, another workbook, 3D, SUMPRODUCT, DSUM, names
// ten deep, in a loop or unreadable: every data edit that writes a cell refused); custom error bars (a reference, the same one for plus
// and minus, or values of their own); a column chart with a line or a scatter chart in it; a scatter chart whose X
// values are numbers with an #N/A among them; titles and axis titles with empty lines and spaces; then random edits
// through setChartData, each naming what was typed (values, a value typed in a short series' padded row, names,
// categories, rows and series added and taken away, a row taken away and a blank one added), and the panel's other
// controls. After each edit either it's refused with a sentence, or:
//  - every workbook cell other than the ones the edit names (a value or name typed, a category, the cells a row taken
//    away moves, the cells a run grows into, a new series' cells) is exactly as it was: value, formula, error, look,
//    a RAND or a NOW too, the edit's workbook worked out again and all;
//  - every cache in the chart part equals its cells, and a multi-level category reference is as it was;
//  - every series keeps its references on its own sheet (a new one on the sheet of the one it's beside), and its
//    error bars stay with their rows (a row's own, gone with it; none for a row added);
//  - the grid reads back as what was put in; and the panel's other controls change only what was changed there.
// CHART_PROPERTY=<n> runs more charts (the suite runs 150), CHART_PROPERTY_SEED=<n> one, printed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bytesOf, openPkg, relsOf, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel, type Shape } from "../src/office/deck/pptx/model.ts";
import { legendItems } from "../src/office/deck/pptx/chart.ts";
import * as C from "../src/office/deck/pptx/chart-edit.ts";
import { controlChanges, controlsOf } from "../src/office/deck/pptx/chart-grid.ts";
import { AXES, SER_ORDER } from "../src/office/deck/pptx/chart-schema.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import { readPackage } from "../src/office/sheet/xlsx-read.ts";
import { writePackage } from "../src/office/sheet/xlsx-write.ts";
import { colName, eachCell, editor, getCell, newBook, withSheet, type Book, type Cell, type Name } from "../src/office/sheet/model.ts";
import { arrayBlocks } from "../src/office/sheet/ops.ts";
import { evaluate, spillAt } from "../src/office/sheet/engine.ts";
import { deep, el, elsOf, every, first, isX, put as putEl, textIn, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
import { cachesHold } from "./office-deck-fuzz.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const rand = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
type Rng = () => number;
const int = (r: Rng, a: number, b: number) => a + Math.floor(r() * (b - a + 1));
const SHEETS = ["Sheet1", "Data"];
// The chart's one group, and what its legend lists, as PowerPoint draws it (checked on this Mac): a doughnut that varies
// in colour lists its points whatever its rings; a column or line chart of one series that varies, its points; an area
// chart its series all the same; else each series in the order the file has them (Office's: c:order moves only a
// series a filter hid), "s:<c:idx>"; then, either way, each series' trendlines, "t:<c:idx>:<n>" (review rounds 4, 5).
const groupsOf = (x: X) => elsOf(first(first(x, "c:chart"), "c:plotArea")).filter((g) => /Chart$/.test(g.tag));
const groupOf = (x: X) => groupsOf(x)[0];
function legendKeysOf(x: X, points: number): string[] {
  // (a combination's series, group by group, in the order the file has them; a clustered horizontal bar chart's last
  // first, as PowerPoint lists them, and its legend entries' idx by that place: its PDFs on this Mac)
  const g = groupOf(x), ss = groupsOf(x).flatMap((gg) => { const s = every(gg, "c:ser"); return gg.tag === "c:barChart" && first(gg, "c:barDir")?.attrs.val === "bar" && !/stacked/i.test(first(gg, "c:grouping")?.attrs.val ?? "clustered") ? [...s].reverse() : s; });
  const vary = first(g, "c:varyColors")?.attrs.val === "1", byPoint = vary && (g.tag === "c:doughnutChart" || (ss.length === 1 && (g.tag === "c:barChart" || g.tag === "c:lineChart")));
  const base = byPoint ? Array.from({ length: points }, (_, i) => `p:${i}`) : ss.map((sr) => `s:${first(sr, "c:idx")?.attrs.val}`);
  // (trendlines series by series in the file's order: not checked against PowerPoint for a bar chart listed the other way)
  return [...base, ...groupsOf(x).flatMap((gg) => every(gg, "c:ser")).flatMap((sr) => every(sr, "c:trendline").map((_, k) => `t:${first(sr, "c:idx")?.attrs.val}:${k}`))];
}
/** What the slide draws for the chart's legend (chart.ts) is what the edits key it by: the entries legendKeysOf lists
 *  in its order, less a trendline's (not drawn) and those taken away, each by its point's or series' name. */
function drawnLegendHolds(q: Pkg, part: string, key: string, x: X, points: number, w: string) {
  if (!first(first(x, "c:chart"), "c:legend")) return;
  const c = (slideModel(q, deckInfo(q).slides.findIndex((sl) => sl.part === part), true).shapes.find((sh) => sh.layer === 2 && sh.key === key) as Extract<Shape, { kind: "frame" }>).chart!;
  const hidden = new Set(deep(first(first(x, "c:chart"), "c:legend"), "c:legendEntry").filter((e) => first(e, "c:delete") && first(e, "c:delete")!.attrs.val !== "0").map((e) => Number(first(e, "c:idx")?.attrs.val)));
  const want = legendKeysOf(x, points).flatMap((k, i) => (hidden.has(i) || k.startsWith("t:") ? [] : [k.startsWith("p:") ? c.names[Number(k.slice(2))] : c.series.find((sr) => `s:${sr.idx}` === k)?.name ?? `(no series ${k})`]));
  assert.deepEqual(legendItems(c).map((it) => it.name), want, `${w}: the legend drawn is the legend edited`);
}
const a1 = (sheet: string, r: number, c: number, r2 = r, c2 = c) => `${sheet}!$${colName(c)}$${r + 1}${r2 === r && c2 === c ? "" : `:$${colName(c2)}$${r2 + 1}`}`;

type Plan = { n: number; multi: boolean; rowsWay: boolean; series: { si: number; col: number; len: number }[]; arrays: string[]; litCats: "" | "shared" | "own"; doughnut: boolean; vary: "" | "col" | "line" | "area"; trends: number; shuffled: boolean; names: "ref" | "lit" | "none"; volatile: boolean; bars: "" | "ref" | "same" | "lit"; combo: "" | "line" | "scatter"; scatter: boolean; titles: boolean; deps: string[]; odd: boolean; labels: number; alias: boolean };
// formulas that change by themselves, and ones the engine works out again every time, reading a cell no edit writes
// (Sheet1!U1, 7): their results as a file holds them
const VOLATILE: Cell[] = [{ v: 0.31, f: "RAND()" }, { v: 45123, f: "TODAY()" }, { v: 45123.25, f: "NOW()" }, { v: 4, f: "RANDBETWEEN(1,9)" }, { v: 7, f: "OFFSET(Sheet1!$U$1,0,0)" }, { v: 7, f: 'INDIRECT("Sheet1!U1")' }, { v: 7.5, f: "Sheet1!$U$1+0.5" }];
/** A random workbook and a column chart of it, put on a slide of ppt-basic. Laid out as a table with categories down
 *  the first column (two columns: two levels) and a series a column under its name; a third of the time turned on
 *  its side (`rowsWay`: series along rows, their names in the first column). Arrays among and around the data: a
 *  dynamic one (SEQUENCE) spilling through a series' cells, an older one (Ctrl+Shift+Enter) over two of another's,
 *  one of each in the owner's own cells, and one right past a series' last cell. */
function make(r: Rng): { p: Pkg; part: string; key: string; cp: string; wb: string; plan: Plan } {
  // (two-level categories of one point too, either way round; categories of the chart's own words, the same for every
  // series or each its own; a doughnut of several rings; a column, line or area chart whose points vary in colour)
  const n = int(r, 1, 6), multi = r() < 0.3, rowsWay = r() < 0.3, cat0 = multi ? 1 : 0;
  const litCats: Plan["litCats"] = multi || r() < 0.8 ? "" : r() < 0.5 ? "shared" : "own", doughnut = r() < 0.2;
  const vary: Plan["vary"] = doughnut || r() < 0.7 ? "" : (["col", "line", "area"] as const)[int(r, 0, 2)];
  // (series names in cells, typed into the chart, or none: then only the categories can say which way the data runs)
  const names: Plan["names"] = r() < 0.7 ? "ref" : r() < 0.5 ? "lit" : "none";
  // (formulas that change by themselves among the data; X values that are numbers, one an #N/A now and then: a
  // scatter chart; custom error bars; a column chart with a line or scatter chart in it; titles with empty lines)
  const volatile = r() < 0.4, scatter = !multi && !doughnut && !vary && !litCats && r() < 0.15;
  const bars: Plan["bars"] = doughnut || r() < 0.65 ? "" : (["ref", "same", "lit"] as const)[int(r, 0, 2)];
  const T = (row: number, col: number) => (rowsWay ? { r: col, c: row } : { r: row, c: col });
  const ref = (sheet: string, r1: number, c1: number, r2 = r1, c2 = c1) => { const x = T(r1, c1), y = T(r2, c2); return a1(sheet, Math.min(x.r, y.r), Math.min(x.c, y.c), Math.max(x.r, y.r), Math.max(x.c, y.c)); };
  const rect = (r1: number, c1: number, r2: number, c2: number) => ref("X", r1, c1, r2, c2).slice(2).replace(/\$/g, "");
  const k = int(r, 1, 3), used = new Map<number, Set<number>>([[0, new Set([0, cat0])], [1, new Set()]]);
  const series = Array.from({ length: k }, () => {
    const si = r() < 0.7 ? 0 : 1, taken = used.get(si)!;
    let col = cat0 + 1 + int(r, 0, 1) * int(r, 1, 2);
    while (taken.has(col)) col += int(r, 1, 2);
    taken.add(col);
    return { si, col, len: n > 1 && r() < 0.2 ? n - 1 : n };
  });
  let book = newBook(SHEETS);
  const eds = SHEETS.map((_, si) => editor(book.sheets[si])), put = (si: number, row: number, col: number, cell: Cell) => { const x = T(row, col); eds[si].set(x.r, x.c, cell); };
  const arrays: string[] = [];
  // the owner's own data: in the lines between and beside the chart's, past it, and a formula
  eds[0].set(0, 20, { v: 7 });
  for (let si = 0; si < 2; si++) for (let c = 0; c < 10; c++) if (!used.get(si)!.has(c)) for (let row = 0; row <= n + 2; row++) if (r() < 0.25) put(si, row, c, r() < 0.8 ? { v: `own ${si}${c}${row}` } : volatile && r() < 0.6 ? VOLATILE[int(r, 0, VOLATILE.length - 1)] : { v: 2, f: "1+1" });
  for (const s of series) if (r() < 0.3) put(s.si, 1 + s.len + int(r, 0, 1), s.col, { v: "below" });
  // the categories
  for (let i = 0; i < n; i++) {
    if (multi) { if (i % 2 === 0) put(0, 1 + i, 0, { v: `Y${2020 + i / 2}` }); put(0, 1 + i, 1, { v: `Q${(i % 2) + 1}` }); }
    else put(0, 1 + i, 0, scatter ? (r() < 0.2 ? { v: "#N/A", e: 1, f: "NA()" } : { v: 1 + i * 1.5 }) : { v: `C${i}` });
  }
  // each series: its name on top, its values, an error or a formula among them now and then
  series.forEach((s, j) => {
    put(s.si, 0, s.col, { v: `S${j}` });
    for (let i = 0; i < s.len; i++) { const x = r(); put(s.si, 1 + i, s.col, x < 0.1 ? { v: "#N/A", e: 1, f: "NA()" } : x < 0.2 ? { v: 3, f: "1+2" } : volatile && x < 0.3 ? (r() < 0.5 ? { v: 0.5, f: "RAND()" } : { v: 45000, f: "TODAY()" }) : { v: int(r, 1, 50) }); }
  });
  // a series' custom error bars' cells: a column of their own on its sheet, a row each (a blank now and then)
  const barsOn = bars ? int(r, 0, k - 1) : -1;
  if (bars && bars !== "lit") for (let i = 0; i < n; i++) if (r() < 0.9) put(series[barsOn].si, 1 + i, 10, { v: int(r, 1, 9) });
  // arrays: a dynamic one through a series' cells, an older one over two of another's, one of each in the owner's own
  // cells (a column nothing of the chart's is in), and an older one right past a series' last cell
  const seq = (si: number, row: number, col: number, len: number, from: number) => {
    put(si, row, col, { v: from, f: rowsWay ? `SEQUENCE(1,${len},${from})` : `SEQUENCE(${len},1,${from})`, dyn: 1, a: rect(row, col, row + len - 1, col) });
    for (let i = 1; i < len; i++) put(si, row + i, col, { v: from + i, g: 1 });
    arrays.push(`${SHEETS[si]}!${rect(row, col, row + len - 1, col)} spill`);
  };
  const cse = (si: number, row: number, col: number, vals: number[]) => {
    put(si, row, col, { v: vals[0], f: `{${vals.join(rowsWay ? "," : ";")}}`, a: rect(row, col, row + vals.length - 1, col) });
    vals.slice(1).forEach((x, i) => put(si, row + 1 + i, col, { v: x }));
    arrays.push(`${SHEETS[si]}!${rect(row, col, row + vals.length - 1, col)} array`);
  };
  const long = series.filter((s) => s.len >= 3), spilled = long.length && r() < 0.5 ? long[int(r, 0, long.length - 1)] : null;
  if (spilled) seq(spilled.si, 1 + int(r, 0, spilled.len - 3), spilled.col, 3, 7);
  const two = series.filter((s) => s.len >= 2 && s !== spilled);
  if (two.length && r() < 0.4) { const s = two[int(r, 0, two.length - 1)]; cse(s.si, 1 + int(r, 0, s.len - 2), s.col, [4, 5]); }
  if (r() < 0.4) { const si = int(r, 0, 1), col = 11 + int(r, 0, 1); for (let row = 0; row < 4; row++) eds[si].set(T(row, col).r, T(row, col).c, undefined); seq(si, 1, col, 3, 20); }
  if (r() < 0.3) { const si = int(r, 0, 1), col = 13; cse(si, 1, col, [30, 31]); }
  if (r() < 0.3) { const s = series[int(r, 0, series.length - 1)]; const row = 1 + s.len; eds[s.si].set(T(row, s.col).r, T(row, s.col).c, undefined); eds[s.si].set(T(row + 1, s.col).r, T(row + 1, s.col).c, undefined); cse(s.si, row, s.col, [40, 41]); }
  eds.forEach((e, si) => { book = withSheet(book, si, e.done()); });
  // arrays that change by themselves and what reads them (an older RAND() array and its sum, a RANDARRAY whose size is
  // random, 2 in the file, and the sum of its spill), and formulas downstream of the chart's first value (twice it, that plus one, it plus RAND()*0, the two
  // arrays' sums plus it), each with the result the file's own values give
  const deps: string[] = [];
  if (volatile) {
    const e0 = editor(book.sheets[0]);
    e0.set(0, 22, { v: 0.25, f: "RAND()", a: "W1:W2" }); e0.set(1, 22, { v: 0.25 }); e0.set(0, 23, { v: 0.5, f: "SUM(W1:W2)" });
    e0.set(0, 24, { v: 0.125, f: "RANDARRAY(RANDBETWEEN(2,3),1)", dyn: 1, a: "Y1:Y2" }); e0.set(1, 24, { v: 0.375, g: 1 }); e0.set(0, 25, { v: 0.5, f: "SUM(Y1#)" });
    book = withSheet(book, 0, e0.done());
  }
  if (r() < 0.6) {
    const s0 = series[0], at = T(1, s0.col), src = `${SHEETS[s0.si]}!${colName(at.c)}${at.r + 1}`;
    for (const [c, f] of [[26, `${src}*2`], [27, "AA1+1"], [28, `${src}+RAND()*0`], ...(volatile ? [[29, `SUM(W1:W2)+SUM(Y1:Y2)+${src}`]] as const : [])]) {
      const x = evaluate(book, 0, f, 0, c), err = typeof x === "string" && /^#/.test(x);
      const e0 = editor(book.sheets[0]); e0.set(0, c, { v: x as Cell["v"], f, ...(err ? { e: 1 as const } : {}) }); book = withSheet(book, 0, e0.done());
      deps.push(`Sheet1!0,${c}`);
    }
  }
  // now and then a formula the editor can't follow (gate reviews 4 and 5), at AE1 or through defined names: a function
  // the engine doesn't know, a link to another workbook, a 3D reference (one the parser reads, one it can't), a
  // criteria function, a database function with a computed criterion, a chain of names ten deep ending in FILTERXML,
  // names that reach themselves, a name whose body the parser can't read; reading the chart's first value or the
  // owner's cells only. With one (or an OFFSET or INDIRECT the owner's cells hold), a data edit that writes a cell is
  // always refused, and an edit that goes in writes none
  if (r() < 0.3) {
    const s0 = series[0], at = T(1, s0.col), src = `${SHEETS[s0.si]}!${colName(at.c)}${at.r + 1}`, e0 = editor(book.sheets[0]);
    const steps = "ABCDEFGHIJ", odd: [Cell, Name[]][] = [
      [{ v: "x", f: `FILTERXML(${src},"//x")` }, []], [{ v: "y", f: 'FILTERXML(AZ40,"//y")' }, []], [{ v: 7, f: `'[Book2.xlsx]Sheet1'!A1+${src}` }, []],
      [{ v: 9, f: "SUM('Sheet1:Data'!$U$1)" }, []], [{ v: 9, f: "SUM(Sheet1:Data!$U$1)" }, []], [{ v: 3, f: `SUMPRODUCT((${src}>1)*1)` }, []],
      [{ v: 7, f: 'DSUM(Sheet1!$AX$1:$AX$3,1,Sheet1!$AY$1:$AY$2)' }, []],
      [{ v: 1, f: "StepA" }, Array.from({ length: 10 }, (_, i) => ({ name: `Step${steps[i]}`, ref: i < 9 ? `Step${steps[i + 1]}+1` : `FILTERXML(${src},"//x")` }))],
      [{ v: 1, f: `CycA+${src}` }, [{ name: "CycA", ref: "CycB+1" }, { name: "CycB", ref: "CycA+1" }]],
      [{ v: 9, f: `Three+${src}` }, [{ name: "Three", ref: "SUM(Sheet1:Data!$U$1)" }]],
    ];
    const [cell, nms] = odd[int(r, 0, odd.length - 1)];
    e0.set(0, 30, cell);
    if (cell.f!.startsWith("DSUM")) { e0.set(0, 49, { v: "own" }); e0.set(1, 49, { v: 1 }); e0.set(2, 49, { v: 2 }); e0.set(0, 50, { v: "" }); e0.set(1, 50, { v: true, f: "AX2>0" }); }
    book = withSheet(book, 0, e0.done());
    if (nms.length) book = { ...book, names: [...(book.names ?? []), ...nms] };
  }
  // most charts' workbooks hold no formula at all, as PowerPoint's, pptxgenjs' and python-pptx's don't: those take
  // every edit; one with any formula anywhere takes none that writes a cell (gate review 6). So most charts here are
  // made formula-free (each formula's cell its result, its names gone), the rest keep everything above
  if (r() < 0.65) {
    for (const [si, sh] of book.sheets.entries()) {
      const e = editor(sh);
      eachCell(sh, (rr, cc, cell) => { if (cell.f !== undefined || cell.fx !== undefined || cell.g || cell.a !== undefined) e.set(rr, cc, { v: cell.v, ...(cell.e ? { e: 1 as const } : {}), ...(cell.s !== undefined ? { s: cell.s } : {}) }); });
      book = withSheet(book, si, e.done());
    }
    book = { ...book, names: [] };
    arrays.length = 0; deps.length = 0;
  }
  let odd = false;
  book.sheets.forEach((sh) => eachCell(sh, (_r, _c, cell) => { if (cell.f !== undefined || cell.fx !== undefined) odd = true; }));
  const bytes = writePackage(book, "test"), read = readPackage(bytes).book;
  const cellIn = (si: number, row: number, col: number) => { const x = T(row, col); return getCell(read.sheets[si], x.r, x.c); };
  const text = (si: number, row: number, col: number) => { const x = cellIn(si, row, col); return x === undefined || x.v === null ? null : String(x.v); };
  // the chart: a column chart put in, its series made these, and now and then the legend's entries hidden or in red
  const base = openPkg(readFileSync(new URL("ppt-basic.pptx", FIX))), part = deckInfo(base).slides[0].part;
  const [p0, key] = C.insertChart(base, part, "col", { x: 20, y: 20, w: 400, h: 300 });
  const cp = C.chartInfo(p0, part, key).part, wbRel = relsOf(p0, cp).find((x) => x.type.endsWith("/package"))!;
  const cache = (tag: string, pts: (string | null)[]) => el(tag, {}, [...(tag === "c:numCache" ? [el("c:formatCode", {}, ["General"])] : []), el("c:ptCount", { val: pts.length }), ...pts.flatMap((x, i) => (x === null ? [] : [el("c:pt", { idx: i }, [el("c:v", {}, [x])])]))]);
  const catEl = (j: number) => (litCats
    ? el("c:cat", {}, [el("c:strLit", {}, [el("c:ptCount", { val: n }), ...Array.from({ length: n }, (_, i) => el("c:pt", { idx: i }, [el("c:v", {}, [litCats === "own" && j > 0 ? `L${j}.${i}` : `L${i}`])]))])])
    : multi
    ? el("c:cat", {}, [el("c:multiLvlStrRef", {}, [el("c:f", {}, [ref("Sheet1", 1, 0, n, 1)]), el("c:multiLvlStrCache", {}, [el("c:ptCount", { val: n }), ...[1, 0].map((c) => el("c:lvl", {}, Array.from({ length: n }, (_, i) => text(0, 1 + i, c)).flatMap((v, i) => (v === null ? [] : [el("c:pt", { idx: i }, [el("c:v", {}, [v])])]))))])])])
    : el("c:cat", {}, [el("c:strRef", {}, [el("c:f", {}, [ref("Sheet1", 1, 0, n, 0)]), cache("c:strCache", Array.from({ length: n }, (_, i) => text(0, 1 + i, 0)))])]));
  // (now and then the first series' name is the last category's cell, inside the categories' run: a row taken away
  // moves it, and a name typed goes where it went)
  const alias = names === "ref" && !multi && !litCats && !scatter && n > 1 && r() < 0.3;
  const sers = series.map((s, j) => el("c:ser", {}, [el("c:idx", { val: j }), el("c:order", { val: j }),
    alias && j === 0 ? el("c:tx", {}, [el("c:strRef", {}, [el("c:f", {}, [ref("Sheet1", n, 0)]), cache("c:strCache", [text(0, n, 0)])])]) : names === "ref" ? el("c:tx", {}, [el("c:strRef", {}, [el("c:f", {}, [ref(SHEETS[s.si], 0, s.col)]), cache("c:strCache", [text(s.si, 0, s.col)])])]) : names === "lit" ? el("c:tx", {}, [el("c:v", {}, [`S${j}`])]) : null,
    el("c:invertIfNegative", { val: 0 }),
    catEl(j),
    el("c:val", {}, [el("c:numRef", {}, [el("c:f", {}, [ref(SHEETS[s.si], 1, s.col, s.len, s.col)]), cache("c:numCache", Array.from({ length: s.len }, (_, i) => { const x = cellIn(s.si, 1 + i, s.col); return x?.e ? "#N/A" : x && typeof x.v === "number" ? String(x.v) : null; }))])])]));
  // (now and then the series' c:order, and their c:idx, not the file's order: Office draws and lists them in the file's)
  const shuffle = (vals: number[]) => { const a = [...vals]; for (let i = a.length - 1; i > 0; i--) { const j = int(r, 0, i); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const shuffled = sers.length > 1 && r() < 0.4;
  if (shuffled) {
    const od = shuffle(sers.map((_, j) => j)); sers.forEach((sr, j) => (first(sr, "c:order")!.attrs.val = String(od[j])));
    if (r() < 0.5) { const ix = shuffle(sers.map((_, j) => j)); sers.forEach((sr, j) => (first(sr, "c:idx")!.attrs.val = String(ix[j]))); }
  }
  const x = structuredClone(xmlOf(p0, cp)!) as X, bar = deep(x, "c:barChart")[0];
  bar.kids = bar.kids.filter((kk) => typeof kk === "string" || kk.tag !== "c:ser");
  bar.kids.splice(bar.kids.findIndex((kk) => typeof kk !== "string" && kk.tag === "c:gapWidth"), 0, ...sers);
  let p = withParts(p0, { [cp]: x, [wbRel.part]: bytes });
  if (doughnut) p = C.setChartKind(p, part, key, "doughnut");
  if (vary === "line" || vary === "area") p = C.setChartKind(p, part, key, vary);
  // the legend's entries hidden or in red: a series' (by its place among the series), or a point's where the legend
  // lists points (a doughnut's, whatever its rings; a column or line chart's of one series that varies)
  const lx = structuredClone(xmlOf(p, cp)!) as X, lg = first(first(lx, "c:chart"), "c:legend")!;
  if (vary) first(groupOf(lx), "c:varyColors")!.attrs.val = "1";
  // a combination: the last series moved into a line chart on the same axes, or a scatter chart (its X the categories'
  // cells) on two value axes of its own
  const combo: Plan["combo"] = !scatter && !doughnut && !vary && !multi && !litCats && k > 1 && r() < 0.25 ? (r() < 0.5 ? "line" : "scatter") : "";
  if (combo) {
    const plot = first(first(lx, "c:chart"), "c:plotArea")!, bar = first(plot, "c:barChart")!, sr = every(bar, "c:ser").pop()!, ids = every(bar, "c:axId").map((a) => a.attrs.val);
    bar.kids = bar.kids.filter((kk) => kk !== sr);
    const order = SER_ORDER[combo], tag = (t: string) => (combo === "scatter" && t === "c:cat" ? "c:xVal" : combo === "scatter" && t === "c:val" ? "c:yVal" : t), ser = el("c:ser");
    for (const kk of elsOf(sr)) if (order.includes(tag(kk.tag))) putEl(ser, { ...kk, tag: tag(kk.tag) }, order);
    putEl(ser, el("c:marker", {}, [el("c:symbol", { val: combo === "line" ? "none" : "circle" })]), order);
    putEl(ser, el("c:smooth", { val: 0 }), order);
    plot.kids.splice(plot.kids.indexOf(bar) + 1, 0, combo === "line"
      ? el("c:lineChart", {}, [el("c:grouping", { val: "standard" }), el("c:varyColors", { val: 0 }), ser, el("c:marker", { val: 1 }), ...ids.map((id) => el("c:axId", { val: id }))])
      : el("c:scatterChart", {}, [el("c:scatterStyle", { val: "lineMarker" }), el("c:varyColors", { val: 0 }), ser, el("c:axId", { val: 9001 }), el("c:axId", { val: 9002 })]));
    if (combo === "scatter") {
      const ax = (id: number, cross: number, pos: string) => el("c:valAx", {}, [el("c:axId", { val: id }), el("c:scaling", {}, [el("c:orientation", { val: "minMax" })]), el("c:delete", { val: 0 }), el("c:axPos", { val: pos }), el("c:crossAx", { val: cross }), el("c:crosses", { val: "max" }), el("c:crossBetween", { val: "midCat" })]);
      plot.kids.splice(plot.kids.reduce((at, kk, i) => (isX(kk) && AXES.includes(kk.tag) ? i : at), -1) + 1, 0, ax(9001, 9002, "t"), ax(9002, 9001, "r"));
    }
  }
  // a linear trendline on the first series, now and then on the last too (a doughnut's series have none)
  let trends = 0;
  const ss = deep(groupOf(lx), "c:ser"), trend = (sr: X) => { sr.kids.splice(sr.kids.findIndex((kk) => typeof kk !== "string" && (kk.tag === "c:cat" || kk.tag === "c:val")), 0, el("c:trendline", {}, [el("c:trendlineType", { val: "linear" }), el("c:dispRSqr", { val: 0 }), el("c:dispEq", { val: 0 })])); trends++; };
  if (!doughnut && r() < 0.35) { trend(ss[0]); if (ss.length > 1 && r() < 0.4) trend(ss[ss.length - 1]); }
  // the error bars: plus and minus the cells (the same reference twice), or plus the cells and minus values of its
  // own, or both values of their own
  if (bars) {
    const sr = groupsOf(lx).flatMap((g) => every(g, "c:ser"))[barsOn], g = groupsOf(lx).find((gg) => every(gg, "c:ser").includes(sr))!, s0 = series[barsOn];
    const nums = Array.from({ length: n }, (_, i) => { const x = cellIn(s0.si, 1 + i, 10); return x && typeof x.v === "number" ? String(x.v) : null; });
    const refEl = () => el("c:numRef", {}, [el("c:f", {}, [ref(SHEETS[s0.si], 1, 10, n, 10)]), cache("c:numCache", nums)]);
    const lit = () => el("c:numLit", {}, [el("c:formatCode", {}, ["General"]), el("c:ptCount", { val: n }), ...Array.from({ length: n }, (_, i) => el("c:pt", { idx: i }, [el("c:v", {}, [String(i + 0.5)])]))]);
    const [plus, minus] = bars === "same" ? [refEl(), refEl()] : bars === "ref" ? [refEl(), lit()] : [lit(), lit()];
    putEl(sr, el("c:errBars", {}, [el("c:errBarType", { val: "both" }), el("c:errValType", { val: "cust" }), el("c:noEndCap", { val: 0 }), el("c:plus", {}, [plus]), el("c:minus", {}, [minus])]), SER_ORDER[g.tag === "c:scatterChart" ? "scatter" : g.tag === "c:lineChart" ? "line" : g.tag === "c:areaChart" ? "area" : "bar"]);
  }
  const entries = new Set<number>(), pts = legendKeysOf(lx, n).length;
  for (let e = int(r, 0, 2); e > 0; e--) entries.add(int(r, 0, pts - 1));
  lg.kids.splice(lg.kids.findIndex((kk) => typeof kk !== "string" && kk.tag === "c:legendPos") + 1, 0, ...[...entries].sort().map((i) => r() < 0.5 ? el("c:legendEntry", {}, [el("c:idx", { val: i }), el("c:delete", { val: 1 })]) : el("c:legendEntry", {}, [el("c:idx", { val: i }), el("c:txPr", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p", {}, [el("a:pPr", {}, [el("a:defRPr", {}, [el("a:solidFill", {}, [el("a:srgbClr", { val: "FF0000" })])])]), el("a:endParaRPr", { lang: "en-US" })])])])));
  // data labels naming cells: a series' points labelled with their own value cells, some as a label's own cell (c:tx's
  // c:strRef), some as a field of it (Office 2013's c15:dlblFieldTable)
  let labels = 0;
  if (!doughnut && r() < 0.35) {
    const all = groupsOf(lx).flatMap((g) => every(g, "c:ser")), j = int(r, 0, all.length - 1), sr = all[j], s0 = series[j], g = groupsOf(lx).find((gg) => every(gg, "c:ser").includes(sr))!;
    const flags = () => ["c:showLegendKey", "c:showVal", "c:showCatName", "c:showSerName", "c:showPercent", "c:showBubbleSize"].map((t) => el(t, { val: t === "c:showVal" ? 1 : 0 }));
    // (only points within its run of cells: a short series' padded row has no cell of its own, and a cell past its run
    // isn't one the edits move with the row)
    const lbls = Array.from({ length: s0.len }, (_, i) => i).filter(() => r() < 0.7).map((i) => {
      const f = ref(SHEETS[s0.si], 1 + i, s0.col), x = cellIn(s0.si, 1 + i, s0.col), words = x && x.v !== null ? String(x.v) : "";
      const cache = (tag: string) => el(tag, {}, [el("c:ptCount", { val: 1 }), ...(words ? [el("c:pt", { idx: 0 }, [el("c:v", {}, [words])])] : [])]);
      labels++;
      return r() < 0.5 ? el("c:dLbl", {}, [el("c:idx", { val: i }), el("c:tx", {}, [el("c:strRef", {}, [el("c:f", {}, [f]), cache("c:strCache")])]), ...flags()])
        : el("c:dLbl", {}, [el("c:idx", { val: i }), ...flags(), el("c:extLst", {}, [el("c:ext", { uri: "{CE6537A1-D6FC-4f65-9D91-7224C49458BB}" }, [el("c15:dlblFieldTable", {}, [el("c15:dlblFTEntry", {}, [el("c15:txfldGUID", {}, [`{7E21C3A1-1F4B-4C2B-9C5E-2E7E8A5A1B${String(10 + i)}}`]), el("c15:f", {}, [f]), cache("c15:dlblFieldTableCache")])])])])]);
    });
    if (lbls.length) putEl(sr, el("c:dLbls", {}, [...lbls, ...flags().map((f) => ({ ...f, attrs: { val: "0" } }))]), SER_ORDER[g.tag === "c:scatterChart" ? "scatter" : g.tag === "c:lineChart" ? "line" : g.tag === "c:areaChart" ? "area" : "bar"]);
  }
  p = withParts(p, { [cp]: lx });
  // a scatter chart: its X values a number reference over the categories' cells (#N/A where a cell holds it)
  if (scatter) {
    p = C.setChartKind(p, part, key, "scatter");
    const sx = structuredClone(xmlOf(p, cp)!) as X, xs = Array.from({ length: n }, (_, i) => { const x = cellIn(0, 1 + i, 0); return x?.e ? "#N/A" : x && typeof x.v === "number" ? String(x.v) : null; });
    for (const xv of deep(sx, "c:xVal")) xv.kids = [el("c:numRef", {}, [el("c:f", {}, [ref("Sheet1", 1, 0, n, 0)]), cache("c:numCache", xs)])];
    p = withParts(p, { [cp]: sx });
  }
  // titles with an empty line after them, or of spaces only
  const titles = r() < 0.3;
  if (titles) {
    p = C.setChartTitle(p, part, key, ["Revenue\n", "  ", "Q\n\n", " Sales "][int(r, 0, 3)]);
    if (!doughnut) p = C.setAxisTitle(C.setAxisTitle(p, part, key, "cat", "  "), part, key, "val", "Units\n");
  }
  return { p, part, key, cp, wb: wbRel.part, plan: { n, multi, rowsWay, series, arrays, litCats, doughnut, vary, trends, shuffled, names, volatile, bars, combo, scatter, titles, deps, odd, labels, alias } };
}

/** A random edit of the chart's grid as the panel makes one: the data, with rows and series kept by where they were,
 *  naming the cells typed (the panel's own record of them: never how anything reads). */
function editOf(r: Rng, info: C.ChartInfo): { d: C.ChartData; what: string } {
  const typed: C.Typed = { cats: [], names: [], values: [] };
  const d: C.ChartData = { cats: [...info.data.cats], rows: info.data.cats.map((_, i) => i), series: info.data.series.map((s) => ({ ...s, values: [...s.values] })), typed };
  const n = d.cats.length, j = int(r, 0, d.series.length - 1), i = int(r, 0, n - 1), how = int(r, 0, 12);
  const val = () => (r() < 0.1 ? null : int(r, -20, 90) + (r() < 0.3 ? 0.5 : 0)), cat = (k: number) => (info.numericCats ? String(k / 2) : `K${k}`);
  if (how <= 2) { d.series[j].values[i] = val(); typed.values.push([j, i]); return { d, what: `value ${j},${i}` }; }
  if (how === 3) { d.series[j].name = `N${int(r, 0, 99)}`; typed.names.push(j); return { d, what: `name ${j}` }; }
  if (how === 4) { d.cats[i] = cat(int(r, 0, 99)); typed.cats.push(i); return { d, what: `category ${i}` }; }
  if (how === 5) { d.cats.push(cat(n)); d.rows!.push(null); for (const s of d.series) s.values.push(r() < 0.3 ? null : val()); return { d, what: "row added" }; }
  // (a row taken away and, in the same edit, a name typed, a value typed or a category typed: every write where its
  // cell is after the moves)
  if (how === 11 && n > 1) { d.cats.splice(i, 1); d.rows!.splice(i, 1); for (const s of d.series) s.values.splice(i, 1); const k = int(r, 0, n - 2); d.series[j].values[k] = val(); typed.values.push([j, k]); return { d, what: `row ${i} taken away, value ${j},${k}` }; }
  if (how === 12 && n > 1) { d.cats.splice(i, 1); d.rows!.splice(i, 1); for (const s of d.series) s.values.splice(i, 1); const k = int(r, 0, n - 2); d.cats[k] = cat(int(r, 0, 99)); typed.cats.push(k); return { d, what: `row ${i} taken away, category ${k}` }; }
  if ((how === 6 || how === 9 || how === 10) && n > 1) {
    d.cats.splice(i, 1); d.rows!.splice(i, 1); for (const s of d.series) s.values.splice(i, 1);
    if (how === 6) return { d, what: `row ${i} taken away` };
    if (how === 10) { d.series[j].name = `N${int(r, 0, 99)}`; typed.names.push(j); return { d, what: `row ${i} taken away, name ${j}` }; }
    // (and a blank row added in the same edit: the cells the row taken away emptied are free for it)
    d.cats.push(""); d.rows!.push(null); for (const s of d.series) s.values.push(null);
    return { d, what: `row ${i} taken away, a blank one added` };
  }
  if (how === 7) { d.series.push({ name: `New${int(r, 0, 9)}`, values: d.cats.map(() => (r() < 0.2 ? null : val())) }); return { d, what: "series added" }; }
  if (d.series.length > 1) { d.series.splice(j, 1); return { d, what: `series ${j} taken away` }; }
  d.series[j].values[i] = val(); typed.values.push([j, i]);
  return { d, what: `value ${j},${i}` };
}

const vecOf = (f: string) => { const q = C.parseRef(f)!; return { sheet: q.sheet, cells: Array.from({ length: (q.r2 - q.r1 + 1) * (q.c2 - q.c1 + 1) }, (_, k) => (q.c1 === q.c2 ? [q.r1 + k, q.c1] : [q.r1, q.c1 + k]) as [number, number]) }; };
const serRefs = (x: X) => deep(x, "c:ser").map((s) => ({ idx: first(s, "c:idx")?.attrs.val ?? "", name: textIn(deep(first(s, "c:tx"), "c:f")[0]), val: textIn(deep(first(s, "c:val") ?? first(s, "c:yVal"), "c:f")[0]), cat: textIn(deep(first(s, "c:cat") ?? first(s, "c:xVal"), "c:f")[0]) }));
/** Each series' custom error bars' references, plus and minus ("" for values of their own or none). */
const barRefs = (x: X) => deep(x, "c:ser").map((s) => ["c:plus", "c:minus"].map((t) => textIn(first(first(first(first(s, "c:errBars"), t), "c:numRef"), "c:f"))));
/** Each series' error bars as they stand, row by row (a reference's cells, or its own values), or null for none. */
const errsOf = (x: X, bk: Book) => deep(x, "c:ser").map((sr) => {
  const eb = first(sr, "c:errBars");
  return !eb ? null : ["c:plus", "c:minus"].map((t) => {
    const e = first(eb, t)!, ref = first(e, "c:numRef");
    if (ref) { const v = vecOf(textIn(first(ref, "c:f"))), sh = bk.sheets[SHEETS.indexOf(v.sheet)]; return v.cells.map(([rr, c]) => getCell(sh, rr, c)?.v ?? null); }
    const lit = first(e, "c:numLit"), at = new Map(every(lit, "c:pt").map((pt) => [Number(pt.attrs.idx), Number(textIn(first(pt, "c:v")))]));
    return Array.from({ length: Number(first(lit, "c:ptCount")?.attrs.val) }, (_, k) => at.get(k) ?? null);
  });
});
const a1Cells = (f: string | undefined) => (f ? vecOf(f).cells.map(([rr, c]) => `${C.parseRef(f)!.sheet}!${rr},${c}`) : []);
const cellKey = (c: Cell | undefined) => JSON.stringify(c ? { v: c.v, f: c.f, e: c.e, s: c.s } : null);

/** The cells an edit may change: what it names, and nothing else. */
function allowed(before: X, after: X, info: C.ChartInfo, d: C.ChartData): Set<string> {
  const out = new Set<string>(), add = (sheet: string, rr: number, c: number) => out.add(`${sheet}!${rr},${c}`);
  const rows = d.rows!, gone = info.data.cats.map((_, i) => i).filter((i) => !rows.includes(i)), b = serRefs(before), a = serRefs(after);
  const t = d.typed!, tv = new Set(t.values.map(([j, k]) => `${j},${k}`)), eb = barRefs(before), ea = barRefs(after);
  // a run of cells: from the first row taken away down, every cell it had or has; a changed row's cell; where it grew
  const run = (fOld: string, fNew: string, changed: (k: number) => boolean) => {
    const o = vecOf(fOld), nw = vecOf(fNew), cut = gone.filter((g) => g < o.cells.length);
    const from = cut.length ? cut[0] : Infinity;
    o.cells.forEach(([rr, c], k) => { if (k >= from) add(o.sheet, rr, c); });
    nw.cells.forEach(([rr, c], k) => { if (k >= from || k >= o.cells.length || changed(k)) add(nw.sheet, rr, c); });
  };
  d.series.forEach((s, j) => {
    if (s.from === undefined) { const x = a[j]; for (const [rr, c] of vecOf(x.val).cells) add(vecOf(x.val).sheet, rr, c); if (x.name) for (const [rr, c] of vecOf(x.name).cells) add(vecOf(x.name).sheet, rr, c); return; }
    const was = b[s.from], now = a[j];
    run(was.val, now.val, (k) => rows[k] === null || tv.has(`${j},${k}`));
    if (t.names.includes(j) && was.name) for (const f of [was.name, now.name]) if (f) for (const [rr, c] of vecOf(f).cells) add(vecOf(f).sheet, rr, c);
    // (its error bars' cells: moved past a row taken away and grown for a row added, as its values', never written)
    eb[s.from].forEach((f, side) => { if (f && ea[j][side]) run(f, ea[j][side], () => false); });
  });
  if (!info.can.cats && b[0]?.cat) run(b[0].cat, a[0].cat, (k) => rows[k] === null || t.cats.includes(k));
  return out;
}

function one(seed: number, log = false): { edits: number; refused: number } {
  const r = rand(seed);
  let { p, part, key, cp, wb, plan } = make(r);
  let edits = 0, refused = 0;
  for (let step = 0; step < int(r, 2, 5); step++) {
    const info = C.chartInfo(p, part, key), why = `seed ${seed} step ${step + 1} (${JSON.stringify(plan)})`;
    assert.equal(info.can.data, null, `${why}: the chart's data can be edited`);
    // now and then the type changed instead (a column, bar, line or area chart): its data, workbook and trendlines as
    // they were, each legend entry still on what it's the entry of, when the legend lists points and when it doesn't
    if (!plan.doughnut && r() < 0.2) {
      const kind = (["col", "bar", "line", "area"] as const)[int(r, 0, 3)], w = `${why} made ${kind}`;
      const q = C.setChartKind(p, part, key, kind), x0 = xmlOf(p, cp)!, x1 = xmlOf(q, cp)!, n = info.data.cats.length;
      edits++;
      if (log) console.log(`  made ${kind}`);
      const entriesOf = (x: X) => deep(first(first(x, "c:chart"), "c:legend"), "c:legendEntry").map((e) => [Number(first(e, "c:idx")?.attrs.val), first(e, "c:delete") ? "hidden" : "red"] as const);
      const k0 = legendKeysOf(x0, n), k1 = legendKeysOf(x1, n);
      const want = entriesOf(x0).flatMap(([i, how]) => { const j = k0[i] === undefined ? -1 : k1.indexOf(k0[i]); return j < 0 ? [] : [`${j}:${how}`]; }).sort();
      assert.deepEqual(entriesOf(x1).map(([i, how]) => `${i}:${how}`).sort(), want, `${w}: each legend entry on its own series, point or trendline`);
      assert.equal(deep(x1, "c:trendline").length, deep(x0, "c:trendline").length, `${w}: the trendlines kept`);
      assert.deepEqual(bytesOf(q, wb), bytesOf(p, wb), `${w}: the workbook as it was`);
      assert.deepEqual(C.chartInfo(q, part, key).data, info.data, `${w}: the data as it was`);
      cachesHold(q, cp, w);
      drawnLegendHolds(q, part, key, x1, n, w);
      assert.equal(saveProblem(q), null, `${w}: the save check`);
      p = q;
      continue;
    }
    // now and then the panel's other controls instead: the legend moved, the labels turned on or off, a title typed
    // with spaces and empty lines; only what was changed there goes in, as typed, and every title not typed in stays
    // exactly as it was
    if (r() < 0.15) {
      const c0 = controlsOf(info), c1 = { ...c0 }, w = `${why} the panel's controls`, want: string[] = [];
      if (r() < 0.6) { c1.legend = (["r", "b", "t", "l", "tr", "none"] as const)[int(r, 0, 5)]; if (c1.legend !== c0.legend) want.push("legend"); }
      if (r() < 0.4) { c1.labels = !c1.labels; want.push("labels"); }
      const typedTitle = r() < 0.3 ? ["  T \n", "\n", " "][int(r, 0, 2)] : null;
      if (typedTitle !== null) { c1.hasTitle = true; c1.title = typedTitle; if (!c0.hasTitle || c0.title !== typedTitle) want.push("title"); }
      const ch = controlChanges(info, c1);
      assert.deepEqual(Object.keys(ch).sort(), want.sort(), `${w}: only what was changed there`);
      const q = C.applyChartChange(p, part, key, ch), titles = (pk: Pkg) => deep(xmlOf(pk, cp)!, "c:title").map(writeEl), i1 = C.chartInfo(q, part, key);
      if (!want.includes("title")) assert.deepEqual(titles(q), titles(p), `${w}: every title as it was`);
      else assert.deepEqual([i1.title, i1.axes], [typedTitle, info.axes], `${w}: the title as typed, the axes' as they were`);
      assert.deepEqual(bytesOf(q, wb), bytesOf(p, wb), `${w}: the workbook as it was`);
      assert.deepEqual(i1.data, info.data, `${w}: the data as it was`);
      assert.equal(saveProblem(q), null, `${w}: the save check`);
      if (log) console.log(`  controls: ${want.join(", ") || "nothing"}`);
      edits++;
      p = q;
      continue;
    }
    const { d, what } = editOf(r, info);
    let q: Pkg;
    try { q = C.setChartData(p, part, key, d); }
    catch (e) {
      const msg = (e as Error).message;
      assert.ok((e as Error).constructor === Error && /\.$/.test(msg) && !/would leave the chart/.test(msg), `${why} ${what}: refused with a sentence (${msg})`);
      // never for what wasn't typed (an untouched #N/A among numbers: only typed numbers are typed here), never for two
      // of the chart's own sources on one run (plus and minus error bars the same cells: followed once), and a blank
      // row after a row taken away goes where the removal emptied, whenever the removal alone goes in
      assert.ok(!/ are numbers/.test(msg), `${why} ${what}: refused for what wasn't typed (${msg})`);
      assert.ok(plan.alias || !/would land in one place/.test(msg), `${why} ${what}: two of the chart's own sources on one run (${msg})`);
      // a workbook with a formula refuses every data edit that writes a cell, naming one; one without never refuses
      // for that (gate review 6)
      if (/has formulas/.test(msg)) assert.ok(plan.odd && /^This chart's data has formulas \(e\.g\. (Sheet1|Data)![A-Z]+\d+\); change the data in PowerPoint's Edit Data\.$/.test(msg), `${why} ${what}: refused for formulas it hasn't (${msg})`);
      if (/a blank one added/.test(what)) {
        const alone: C.ChartData = { ...d, cats: d.cats.slice(0, -1), rows: d.rows!.slice(0, -1), series: d.series.map((sv) => ({ ...sv, values: sv.values.slice(0, -1) })) };
        let goes = true;
        try { C.setChartData(p, part, key, alone); } catch { goes = false; }
        assert.ok(!goes, `${why} ${what}: refused (${msg}), though the row taken away alone goes in`);
      }
      if (log) console.log(`  ${what}: refused (${msg})`);
      refused++;
      continue;
    }
    edits++;
    if (log) console.log(`  ${what}`);
    const w = `${why} ${what}`, x0 = xmlOf(p, cp)!, x1 = xmlOf(q, cp)!;
    // every cell the edit doesn't name, as it was
    const ok = allowed(x0, x1, info, d), b0 = readPackage(bytesOf(p, wb)!).book, b1 = readPackage(bytesOf(q, wb)!).book;
    for (const [si, sheet] of SHEETS.entries()) {
      const seen = new Set<string>(), each = (bk: Book) => { const sh = bk.sheets[si]; for (const [ch, cells] of sh.chunks) for (const ik of cells.keys()) seen.add(`${(ch << 6) | (ik >> 14)},${ik & 16383}`); };
      each(b0); each(b1);
      for (const k of seen) { const [rr, c] = k.split(",").map(Number); if (!ok.has(`${sheet}!${rr},${c}`) && !plan.deps.includes(`${sheet}!${rr},${c}`)) assert.equal(cellKey(getCell(b1.sheets[si], rr, c)), cellKey(getCell(b0.sheets[si], rr, c)), `${w}: ${sheet}!${colName(c)}${rr + 1}, which the edit doesn't name, is as it was`); }
    }
    // an edit that went in, in a workbook with a formula, wrote no cell: the workbook as it was
    if (plan.odd) assert.deepEqual(bytesOf(q, wb), bytesOf(p, wb), `${w}: a workbook with formulas written`);
    // each data label naming a cell still shows what it showed (its point's own cell, wherever its row went), unless
    // that cell was typed in; its cache, a field's too, its cell's words
    {
      const lab = (x: X) => deep(first(x, "c:chart"), "c:ser").map((sr) => new Map(every(first(sr, "c:dLbls"), "c:dLbl").map((d) => [Number(first(d, "c:idx")?.attrs.val), textIn(deep(d, "c:f")[0] ?? deep(d, "c15:f")[0])] as const).filter(([, f]) => !!f)));
      const shows = (bk: Book, f: string) => { const v = vecOf(f), c = getCell(bk.sheets[SHEETS.indexOf(v.sheet)], v.cells[0][0], v.cells[0][1]); return JSON.stringify([c?.v ?? null, !!c?.e]); };
      const l0 = lab(x0), l1 = lab(x1), tv = new Set(d.typed!.values.map(([a, b]) => `${a},${b}`));
      d.series.forEach((sv, j) => {
        if (sv.from === undefined) return;
        for (const [o, f0] of l0[sv.from] ?? []) {
          const k = d.rows!.indexOf(o);
          if (k < 0) continue;
          const f1 = l1[j]?.get(k);
          assert.ok(f1, `${w}: series ${j}'s label of row ${o} kept, at ${k}`);
          if (!tv.has(`${j},${k}`)) assert.equal(shows(b1, f1!), shows(b0, f0), `${w}: series ${j}'s label at ${k} (${f0} → ${f1}) shows what it showed`);
        }
      });
      for (const fe of deep(x1, "c15:dlblFTEntry")) {
        const v = vecOf(textIn(first(fe, "c15:f"))), c = getCell(b1.sheets[SHEETS.indexOf(v.sheet)], v.cells[0][0], v.cells[0][1]), got = textIn(deep(first(fe, "c15:dlblFieldTableCache"), "c:v")[0]);
        assert.equal(got === "" ? null : typeof c?.v === "number" ? Number(got) : got, c?.v === undefined || c?.v === null || c?.v === "" ? null : c.v, `${w}: a label field's cache is its cell's`);
      }
    }
    // no cell of an array or a spill written, whatever the edit (the anchor, its spill, an older array's members)
    for (const [si, sheet] of SHEETS.entries()) {
      const sh = b0.sheets[si], blocks = arrayBlocks(sh);
      eachCell(sh, (rr, c, cell) => {
        if (cell.a === undefined && !cell.g && !cell.dyn && !blocks.some((q) => rr >= q.r1 && rr <= q.r2 && c >= q.c1 && c <= q.c2) && !spillAt(sh, rr, c)) return;
        assert.equal(cellKey(getCell(b1.sheets[si], rr, c)), cellKey(cell), `${w}: ${sheet}!${colName(c)}${rr + 1}, part of an array (${plan.arrays.join(", ")}), as it was`);
      });
    }
    // no two of the chart's runs share a cell (the categories, which every series shares, once)
    const seen = new Map<string, string>(), runs = serRefs(x1);
    const take = (f: string, what: string) => { if (!f) return; const v = vecOf(f); for (const [rr, c] of v.cells) { const k = `${v.sheet}!${rr},${c}`; assert.ok(!seen.has(k), `${w}: ${v.sheet}!${colName(c)}${rr + 1} is both ${seen.get(k)} and ${what}`); seen.set(k, what); } };
    if (runs[0]?.cat && !plan.multi) take(runs[0].cat, "the categories");
    const catCells = runs[0]?.cat ? new Set(vecOf(runs[0].cat).cells.map(([rr, c]) => `${rr},${c}`)) : new Set<string>();
    runs.forEach((x, j) => { take(x.val, `series ${j}'s values`); if (!(plan.alias && x.name && vecOf(x.name).cells.every(([rr, c]) => catCells.has(`${rr},${c}`)))) take(x.name, `series ${j}'s name`); });
    // each legend entry still on what it's the entry of (by its place among the entries): its own series (series in
    // order), or its own point (its row) where the legend lists points, or its own trendline after them; gone with it,
    // or when the legend changes over
    const entriesOf = (x: X) => deep(first(first(x, "c:chart"), "c:legend"), "c:legendEntry").map((e) => [Number(first(e, "c:idx")?.attrs.val), first(e, "c:delete") ? "hidden" : "red"] as const);
    {
      const k0 = legendKeysOf(x0, info.data.cats.length), k1 = legendKeysOf(x1, d.cats.length);
      const want = entriesOf(x0).flatMap(([i, how]) => { const was = k0[i]; if (was === undefined) return []; const now = was.startsWith("p:") ? `p:${d.rows!.indexOf(Number(was.slice(2)))}` : was, j = k1.indexOf(now); return j < 0 ? [] : [`${j}:${how}`]; }).sort();
      assert.deepEqual(entriesOf(x1).map(([i, how]) => `${i}:${how}`).sort(), want, `${w}: each legend entry on its own series, point or trendline`);
      drawnLegendHolds(q, part, key, x1, d.cats.length, w);
    }
    // a series with categories of its own words (not the grid's) keeps them
    const catOf = (x: X) => deep(x, "c:ser").map((sr) => writeEl(first(sr, "c:cat") ?? el("c:none")));
    d.series.forEach((sv, j) => { if (sv.from !== undefined && catOf(x0)[sv.from] !== catOf(x0)[0]) assert.equal(catOf(x1)[j], catOf(x0)[sv.from], `${w}: series ${j}'s own categories`); });
    // every cache its cells; a multi-level category reference as it was
    cachesHold(q, cp, w);
    // each series' error bars with their rows: a row kept has its own, a row added none
    const e0 = errsOf(x0, b0), e1 = errsOf(x1, b1);
    d.series.forEach((sv, j) => {
      if (sv.from === undefined || !e0[sv.from]) return;
      e0[sv.from]!.forEach((was, side) => {
        d.rows!.forEach((o, k) => assert.equal(e1[j]![side][k] ?? null, o === null ? null : was[o] ?? null, `${w}: series ${j}'s ${side ? "minus" : "plus"} error bar at row ${k} is its own row's`));
        // (one that reached every row still does, and no further)
        if (was.length === info.data.cats.length) assert.equal(e1[j]![side].length, d.rows!.length, `${w}: series ${j}'s ${side ? "minus" : "plus"} error bars reach every row`);
      });
    });
    if (plan.multi) assert.deepEqual(deep(x1, "c:multiLvlStrRef").map(writeEl).slice(0, 1), deep(x0, "c:multiLvlStrRef").map(writeEl).slice(0, 1), `${w}: the categories of two levels as they were`);
    // every series' references on its own sheet
    const b = serRefs(x0), a = serRefs(x1), sheetOf = (f: string) => (f ? C.parseRef(f)!.sheet : null);
    d.series.forEach((s, j) => {
      const was = s.from !== undefined ? b[s.from] : b[d.series.map((t) => t.from).filter((f): f is number => f !== undefined).pop()!];
      assert.equal(sheetOf(a[j].val), sheetOf(was.val), `${w}: series ${j}'s values on its own sheet`);
      if (s.from !== undefined) assert.equal(sheetOf(a[j].name), sheetOf(was.name), `${w}: series ${j}'s name on its own sheet`);
    });
    // the grid as put in
    // (a name in a category's cell is that category: typing either is typing both)
    const got = C.chartInfo(q, part, key).data, wantCats = [...d.cats], wantSer = d.series.map((s) => [s.name, s.values] as [string, (number | null)[]]);
    if (plan.alias) d.series.forEach((sv, j) => {
      const nm = a1Cells(serRefs(x1)[j]?.name), cc = serRefs(x1)[0]?.cat ? vecOf(serRefs(x1)[0].cat).cells.map(([rr, c]) => `${C.parseRef(serRefs(x1)[0].cat)!.sheet}!${rr},${c}`) : [], k = nm.length === 1 ? cc.indexOf(nm[0]) : -1;
      if (k < 0) return;
      if (d.typed!.names.includes(j)) wantCats[k] = sv.name;
      else if (d.typed!.cats.includes(k)) wantSer[j][0] = d.cats[k];
    });
    assert.deepEqual(got.series.map((s) => [s.name, s.values]), wantSer, `${w}: the series read back as put in`);
    if (!info.can.cats) assert.deepEqual(got.cats, wantCats, `${w}: the categories read back as put in`);
    assert.equal(saveProblem(q), null, `${w}: the save check`);
    p = q;
  }
  return { edits, refused };
}

test(`the chart grid is an exact map of addresses: random charts and edits (${process.env.CHART_PROPERTY_SEED ? `seed ${process.env.CHART_PROPERTY_SEED}` : `${process.env.CHART_PROPERTY ?? 150} charts`})`, () => {
  const only = process.env.CHART_PROPERTY_SEED;
  if (only) { const t = one(Number(only), true); console.log(t); return; }
  let edits = 0, refused = 0;
  for (let seed = 1; seed <= Number(process.env.CHART_PROPERTY ?? 150); seed++) { const t = one(seed); edits += t.edits; refused += t.refused; }
  assert.ok(edits > refused, `edits made (${edits}) outnumber refusals (${refused})`);
  if (process.env.CHART_PROPERTY) console.log(`${edits} edits made, ${refused} refused`);
});
