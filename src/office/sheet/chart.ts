// Charts: read from a chart part (DrawingML charts), drawn live from their cells (ChartView.tsx), changed here, and
// written as real chart parts Excel opens and can edit. No DOM. Built from ECMA-376 Part 1, 21.2 (DrawingML charts:
// chartSpace, plotArea, barChart / lineChart / pieChart / doughnutChart / areaChart / scatterChart, ser, tx / cat / val /
// xVal / yVal with strRef / numRef and their caches, title, legend, dLbls, catAx / valAx) and 20.1.2.3 (colours:
// srgbClr, schemeClr with lumMod / lumOff), checked against the charts Excel for Mac writes.
import { MAX_COLS, MAX_ROWS, d1904, getCell, parseA1, type Book } from "./model.ts";
import { tokens, toExcel } from "./formula.ts";
import { formatText } from "./format.ts";
import { tint } from "./styles.ts";
import { NS as URIS, all, esc, xmlTrim, kid, kids, local, parse, xbool, type El } from "./xml.ts";

export type Kind = "col" | "bar" | "line" | "pie" | "doughnut" | "area" | "scatter";
/** A series' name, categories or values: a formula (a range, usually) and, from a file, the values it last had. */
export type Ref = { f?: string; cache?: (string | number | null)[] };
export type Series = { name?: Ref; cat?: Ref; val: Ref; color?: string; kind?: Kind; marker?: 0; noLine?: 1; axis?: 2 }; // axis 2: the second value axis, on the right
export type Chart = {
  kind: Kind; stack?: "stacked" | "percent";
  series: Series[];
  title: { text?: string; f?: string; auto?: 1 } | null; // null: no title; auto: Excel's own (the series name of a one-series chart)
  legend: "r" | "l" | "t" | "b" | "tr" | null;
  labels?: 1;            // data labels with the values
  axes?: { x?: string; y?: string; y2?: string }; // y2: the second value axis' title
  lines?: 1;             // a scatter chart drawn with lines
  hole?: number;         // a doughnut's hole, in percent
  src?: { path: string; xml: string; fs: string[] }; // the part as read, and its formulas in order (they move with the cells)
  dirty?: 1;             // changed here in a way that writes the part again
};

// ── Colours ──────────────────────────────────────────────
const lum = (hex: string, mod = 1, off = 0) => {
  if (mod === 1 && !off) return hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2, target = Math.max(0, Math.min(1, l * mod + off));
  return tint(hex, target > l ? (target - l) / (1 - l || 1) : target / (l || 1) - 1);
};
/** "#RRGGBB" from a DrawingML colour element (srgbClr, schemeClr with luminance changes, sysClr). */
export function colorFrom(el: El | undefined, theme: string[]): string | undefined {
  if (!el) return undefined;
  const mod = Number(kid(el, "lumMod")?.a.val ?? 100000) / 100000, off = Number(kid(el, "lumOff")?.a.val ?? 0) / 100000;
  const ln = local(el.n);
  let hex: string | undefined;
  if (ln === "srgbClr") hex = el.a.val;
  else if (ln === "sysClr") hex = el.a.lastClr;
  else if (ln === "schemeClr") { const k = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"].indexOf(el.a.val ?? ""); const alias = ({ bg1: 0, tx1: 1, bg2: 2, tx2: 3 } as Record<string, number>)[el.a.val ?? ""]; hex = theme[k >= 0 ? k : alias ?? 4]; }
  return hex && /^[0-9a-f]{6}$/i.test(hex) ? `#${lum(hex.toUpperCase(), mod, off).toUpperCase()}` : undefined;
}
/** The colour Excel gives the n-th series when the chart doesn't say: the six accents, then darker, then lighter. */
export function seriesColor(theme: string[], n: number): string {
  const base = theme[4 + (n % 6)] ?? "4472C4", round = Math.floor(n / 6);
  return `#${round === 0 ? base : lum(base, round % 2 ? 0.6 : 0.8, round % 2 ? 0 : 0.2)}`.toUpperCase();
}

/** The colour of a pie's n-th slice: the six accents, then darker and lighter ones (what the editor draws, and what a
 *  pie made here says for each slice, so Excel shows the same). */
export function sliceColor(theme: string[], n: number): string {
  const base = `#${theme[4 + (n % 6)] ?? "4472C4"}`.toUpperCase(), round = Math.floor(n / 6);
  if (!round) return base;
  const f = round % 2 ? 0.6 : 1.3, x = parseInt(base.slice(1), 16);
  return `#${[16, 8, 0].map((b) => Math.max(0, Math.min(255, Math.round(((x >> b) & 255) * f))).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

// ── Reading ──────────────────────────────────────────────
function refOf(el: El | undefined): Ref | undefined {
  if (!el) return undefined;
  const r = kid(el, "strRef") ?? kid(el, "numRef") ?? kid(el, "multiLvlStrRef"), lit = kid(el, "strLit") ?? kid(el, "numLit");
  const cacheEl = r ? kid(r, "strCache") ?? kid(r, "numCache") ?? kid(r, "multiLvlStrCache") : lit;
  const n = Number(kid(cacheEl, "ptCount")?.a.val ?? 0), cache: (string | number | null)[] = Array.from({ length: n }, () => null);
  for (const pt of kids(cacheEl, "pt")) { const i = Number(pt.a.idx ?? 0), v = kid(pt, "v")?.t ?? ""; if (i < 50_000) cache[i] = kid(r ?? el, "numCache") || kid(el, "numLit") ? (Number.isFinite(Number(v)) ? Number(v) : v) : v; }
  const f = kid(r, "f")?.t;
  if (!f && !cacheEl) { const v = kid(el, "v")?.t; return v !== undefined ? { cache: [v] } : undefined; }
  return { ...(f ? { f } : {}), cache };
}
const GROUPS: Record<string, Kind> = { barChart: "col", bar3DChart: "col", lineChart: "line", line3DChart: "line", pieChart: "pie", pie3DChart: "pie", doughnutChart: "doughnut", areaChart: "area", area3DChart: "area", scatterChart: "scatter" };
const textOf = (el: El | undefined): string => (!el ? "" : el.t + el.k.map(textOf).join(""));
/** A chart part read for drawing: its kind, series (with their cell ranges), title, legend and labels. Null when it
 *  holds no chart this editor draws (it's still kept, as a box saying so). */
export function readChart(path: string, xml: string, theme: string[]): Chart | null {
  let root: El;
  try { root = parse(xml); } catch { return null; }
  const chart = kid(root, "chart"), plot = kid(chart, "plotArea");
  if (!plot) return null;
  const groups = plot.k.filter((g) => GROUPS[local(g.n)]);
  if (!groups.length) return null;
  const first = groups[0], kindOf = (g: El): Kind => { const k = GROUPS[local(g.n)]; return k === "col" && kid(g, "barDir")?.a.val === "bar" ? "bar" : k; };
  const grouping = kid(first, "grouping")?.a.val, series: Series[] = [];
  // the second value axis: a group whose axes aren't the first group's (its value axis sits on the right, crossing at the
  // end of the categories), as Excel writes a combo with a secondary axis
  const firstAx = new Set(kids(first, "axId").map((x) => x.a.val)), secondary = (g: El) => g !== first && kids(g, "axId").length > 0 && !kids(g, "axId").some((x) => firstAx.has(x.a.val));
  for (const g of groups) for (const s of kids(g, "ser")) {
    const fill = kid(kid(s, "spPr"), "a:solidFill") ?? kid(kid(kid(s, "spPr"), "a:ln"), "solidFill"), color = colorFrom(fill?.k[0], theme);
    const val = refOf(kid(s, "val") ?? kid(s, "yVal")) ?? { cache: [] }, cat = refOf(kid(s, "cat") ?? kid(s, "xVal")), name = refOf(kid(s, "tx"));
    const noLine = !!kid(kid(kid(s, "spPr"), "a:ln"), "noFill");
    series.push({ val, ...(cat ? { cat } : {}), ...(name ? { name } : {}), ...(color ? { color } : {}), ...(g !== first ? { kind: kindOf(g) } : {}), ...(kid(kid(s, "marker"), "symbol")?.a.val === "none" ? { marker: 0 as const } : {}), ...(noLine ? { noLine: 1 as const } : {}), ...(secondary(g) ? { axis: 2 as const } : {}) });
  }
  // a chart's on-or-off element (CT_Boolean): there and not val="0" (its val defaults to true: <c:autoTitleDeleted/> is on)
  const set = (el: El | undefined) => !!el && xbool(el.a.val, true);
  const t = kid(chart, "title"), deleted = set(kid(chart, "autoTitleDeleted"));
  const rich = kid(kid(t, "tx"), "rich"), titleRef = kid(kid(kid(t, "tx"), "strRef"), "f")?.t;
  const title: Chart["title"] = t ? (rich ? { text: kids(rich, "a:p").map((p) => kids(p, "r").map((r) => kid(r, "t")?.t ?? "").join("")).join("\n") } : titleRef ? { f: titleRef } : { auto: 1 }) : deleted || series.length !== 1 ? null : { auto: 1 };
  const lg = kid(chart, "legend"), legendPos = kid(lg, "legendPos")?.a.val ?? "r";
  const labels = groups.some((g) => set(kid(kid(g, "dLbls"), "showVal"))) || groups.some((g) => kids(g, "ser").some((s) => set(kid(kid(s, "dLbls"), "showVal"))));
  const axisTitle = (name: string) => { for (const ax of kids(plot, name)) { const r = kid(kid(kid(ax, "title"), "tx"), "rich"); if (r) return textOf(r); } return undefined; };
  const xT = axisTitle("catAx") ?? axisTitle("dateAx"), yT = axisTitle("valAx");
  const vals = kids(plot, "valAx"), y2Ax = vals.find((ax) => kids(first, "axId").every((x) => x.a.val !== kid(ax, "axId")?.a.val)), y2r = kid(kid(kid(y2Ax, "title"), "tx"), "rich"), y2T = y2r ? textOf(y2r) : undefined;
  const fs = formulaEls(root).map((e) => e.t); // read as XML, whatever prefix the file gave the chart namespace
  return {
    kind: kindOf(first), ...(grouping === "stacked" || grouping === "percentStacked" ? { stack: grouping === "stacked" ? "stacked" as const : "percent" as const } : {}),
    series, title, legend: lg ? (["r", "l", "t", "b", "tr"].includes(legendPos) ? legendPos as Chart["legend"] : "r") : null,
    ...(labels ? { labels: 1 as const } : {}), ...(xT || yT || y2T ? { axes: { ...(xT ? { x: xT } : {}), ...(yT ? { y: yT } : {}), ...(y2T ? { y2: y2T } : {}) } } : {}),
    // a scatter chart draws lines when its style says so and its series don't switch them off (Excel's plain scatter does)
    ...(kindOf(first) === "scatter" && /line|smooth/i.test(kid(first, "scatterStyle")?.a.val ?? "") && !series.every((s) => s.noLine) ? { lines: 1 as const } : {}),
    ...(local(first.n) === "doughnutChart" ? { hole: Number(kid(first, "holeSize")?.a.val ?? 50) } : {}),
    src: { path, xml, fs },
  };
}

// ── The data, live from the cells ────────────────────────
type Cellish = { v: string | number | boolean | null; text: string };
/** The cells of a single-area reference ("Data!$B$2:$B$9", or a name for one), in order, or null when it isn't one. */
export function cellsOf(book: Book, f: string | undefined, home = 0): Cellish[] | null {
  if (!f) return null;
  let src = xmlTrim(f).replace(/^=/, "");
  if (/^[A-Za-z_\\][\w.]*$/.test(src) && !parseA1(src)) { const n = book.names?.find((x) => x.name.toLowerCase() === src.toLowerCase()); if (!n) return null; src = n.ref; }
  const t = tokens(src).filter((k) => k.k !== "ws");
  if (t.length !== 1 || t[0].k !== "ref") return null;
  const ref = t[0].ref!, si = ref.sheet === undefined ? home : book.sheets.findIndex((s) => s.name.toLowerCase() === ref.sheet!.toLowerCase());
  const sh = book.sheets[si];
  if (!sh) return null;
  const out: Cellish[] = [], tall = ref.r2 - ref.r1 >= ref.c2 - ref.c1;
  const r2 = Math.min(ref.r2, ref.r1 + 4000), c2 = Math.min(ref.c2, ref.c1 + 4000);
  const at = (r: number, c: number) => { const cell = getCell(sh, r, c), st = cell?.s ? book.styles.list[cell.s] : undefined; out.push({ v: cell?.e ? null : cell?.v ?? null, text: cell ? (cell.e ? String(cell.v) : formatText(cell.v, st?.nf, d1904(book))) : "" }); };
  if (tall) { for (let c = ref.c1; c <= c2; c++) for (let r = ref.r1; r <= r2; r++) at(r, c); }
  else for (let r = ref.r1; r <= r2; r++) for (let c = ref.c1; c <= c2; c++) at(r, c);
  return out;
}
export type Data = { cats: string[]; series: { name: string; color: string; vals: (number | null)[]; xs?: (number | null)[]; kind: Kind; axis?: 2 }[] };
/** What a chart shows right now: the categories and each series' values, read from the cells (the file's cached values
 *  when a reference can't be read here). */
export function chartData(book: Book, ch: Chart, theme: string[], home = 0): Data {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "boolean" ? Number(v) : null);
  const series = ch.series.map((s, i) => {
    const vals = (cellsOf(book, s.val.f, home)?.map((x) => num(x.v)) ?? s.val.cache?.map(num) ?? []);
    const nameCells = s.name?.f ? cellsOf(book, s.name.f, home) : null;
    const name = nameCells ? nameCells.map((x) => x.text).join(" ") : s.name?.cache?.join(" ") ?? `Series ${i + 1}`;
    const xs = (s.kind ?? ch.kind) === "scatter" && s.cat ? (cellsOf(book, s.cat.f, home)?.map((x) => num(x.v)) ?? s.cat.cache?.map(num)) : undefined;
    return { name, color: s.color ?? seriesColor(theme, i), vals, ...(xs ? { xs } : {}), kind: s.kind ?? ch.kind, ...(s.axis === 2 ? { axis: 2 as const } : {}) };
  });
  const s0 = ch.series[0], catCells = s0?.cat?.f ? cellsOf(book, s0.cat.f, home) : null;
  const n = Math.max(0, ...series.map((s) => s.vals.length));
  const cats = (catCells?.map((x) => x.text) ?? s0?.cat?.cache?.map((x) => (x === null ? "" : String(x))) ?? []).slice(0, n);
  while (cats.length < n) cats.push(String(cats.length + 1));
  return { cats, series };
}
/** The chart's title as shown: its own words, a cell's text, or (auto) the only series' name. */
export function titleText(book: Book, ch: Chart, data: Data, home = 0): string | null {
  if (!ch.title) return null;
  if (ch.title.text !== undefined) return ch.title.text;
  if (ch.title.f) return cellsOf(book, ch.title.f, home)?.map((x) => x.text).join(" ") ?? null;
  return data.series.length === 1 ? data.series[0].name : "Chart Title";
}
/** Round numbers for a value axis from lo to hi (zero included for bars and areas). */
export function niceScale(lo: number, hi: number, ticks = 5): { min: number; max: number; step: number } {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { min: 0, max: 1, step: 0.2 };
  if (lo === hi) { if (lo === 0) return { min: 0, max: 1, step: 0.2 }; lo = Math.min(0, lo); hi = Math.max(0, hi); }
  const raw = (hi - lo) / ticks, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  return { min: Math.floor(lo / step) * step, max: Math.ceil(hi / step) * step, step };
}

// ── Changing charts ──────────────────────────────────────
/** Every formula of a chart rewritten (rows inserted, a sheet renamed or deleted): its series, its title, its kept part. */
export function mapChart(ch: Chart, fn: (f: string) => string): Chart {
  const m = (r?: Ref) => (r?.f ? { ...r, f: fn(r.f) } : r);
  const series = ch.series.map((s) => ({ ...s, val: m(s.val)!, ...(s.cat ? { cat: m(s.cat) } : {}), ...(s.name ? { name: m(s.name) } : {}) }));
  const out: Chart = { ...ch, series, ...(ch.title?.f ? { title: { ...ch.title, f: fn(ch.title.f) } } : {}), ...(ch.src ? { src: { ...ch.src, fs: ch.src.fs.map(fn) } } : {}) };
  return JSON.stringify(out) === JSON.stringify(ch) ? ch : out;
}
const abs = (sheet: string, r1: number, c1: number, r2: number, c2: number) => {
  const q = (s: string) => (/^[A-Za-z_][\w.]*$/.test(s) && !/^[A-Za-z]{1,3}\d+$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`);
  const cell = (r: number, c: number) => { let s = ""; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return `$${s}$${r + 1}`; };
  return `${q(sheet)}!${cell(r1, c1)}${r1 === r2 && c1 === c2 ? "" : `:${cell(r2, c2)}`}`;
};
/** A new chart of the cells picked, as Excel makes one: a text first column is the categories, a text first row the
 *  series' names, each other column (or row, when there are more columns than rows) a series. */
export function chartFrom(book: Book, si: number, q: { r1: number; c1: number; r2: number; c2: number }, kind: Kind, stack?: Chart["stack"]): Chart {
  const sh = book.sheets[si], name = sh.name, isText = (r: number, c: number) => { const v = getCell(sh, r, c)?.v; return typeof v === "string" || v === null || v === undefined; };
  const r1 = q.r1, c1 = q.c1, r2 = Math.min(q.r2, MAX_ROWS - 1), c2 = Math.min(q.c2, MAX_COLS - 1);
  const headRow = r2 > r1 && Array.from({ length: c2 - c1 + 1 }, (_, i) => c1 + i).filter((c) => c > c1 || c2 === c1).every((c) => isText(r1, c));
  const headCol = c2 > c1 && Array.from({ length: r2 - r1 + 1 }, (_, i) => r1 + i).filter((r) => r > r1 || r2 === r1).every((r) => isText(r, c1));
  const byRow = c2 - c1 > r2 - r1 && kind !== "scatter";
  const series: Series[] = [];
  const d0r = r1 + (headRow ? 1 : 0), d0c = c1 + (headCol ? 1 : 0);
  if (!byRow) for (let c = d0c; c <= c2; c++) series.push({ val: { f: abs(name, d0r, c, r2, c) }, ...(headRow ? { name: { f: abs(name, r1, c, r1, c) } } : {}), ...(headCol ? { cat: { f: abs(name, d0r, c1, r2, c1) } } : {}) });
  else for (let r = d0r; r <= r2; r++) series.push({ val: { f: abs(name, r, d0c, r, c2) }, ...(headCol ? { name: { f: abs(name, r, c1, r, c1) } } : {}), ...(headRow ? { cat: { f: abs(name, r1, d0c, r1, c2) } } : {}) });
  if (kind === "scatter" && series.length > 1 && !headCol) { const [x, ...ys] = series; for (const s of ys) s.cat = { f: x.val.f }; series.splice(0, 1); }
  return { kind, ...(stack ? { stack } : {}), series, title: series.length === 1 ? { auto: 1 } : { text: "Chart Title" }, legend: kind === "pie" || kind === "doughnut" || series.length > 1 ? "r" : null, ...(kind === "doughnut" ? { hole: 50 } : {}), dirty: 1 };
}

// ── Writing ──────────────────────────────────────────────
const NS = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const v = (name: string, val: string | number) => `<c:${name} val="${val}"/>`;
function cache(book: Book, r: Ref, numeric: boolean, home: number): string {
  const cells = cellsOf(book, r.f, home), pts = cells ? cells.map((x) => (numeric ? (typeof x.v === "number" ? x.v : null) : x.text)) : r.cache ?? [];
  const body = `<c:ptCount val="${pts.length}"/>${pts.map((p, i) => (p === null || p === "" ? "" : `<c:pt idx="${i}"><c:v>${esc(String(p))}</c:v></c:pt>`)).join("")}`;
  return numeric ? `<c:numCache><c:formatCode>General</c:formatCode>${body}</c:numCache>` : `<c:strCache>${body}</c:strCache>`;
}
const refXml = (book: Book, tagName: string, r: Ref | undefined, numeric: boolean, home: number) => {
  if (!r) return "";
  if (!r.f) { // values typed into the chart itself (no cells behind them)
    if (tagName === "tx") return `<c:tx><c:v>${esc(String(r.cache?.[0] ?? ""))}</c:v></c:tx>`;
    const pts = `<c:ptCount val="${r.cache?.length ?? 0}"/>${(r.cache ?? []).map((p, i) => (p === null ? "" : `<c:pt idx="${i}"><c:v>${esc(String(p))}</c:v></c:pt>`)).join("")}`;
    return numeric ? `<c:${tagName}><c:numLit><c:formatCode>General</c:formatCode>${pts}</c:numLit></c:${tagName}>` : `<c:${tagName}><c:strLit>${pts}</c:strLit></c:${tagName}>`;
  }
  return `<c:${tagName}><c:${numeric ? "numRef" : "strRef"}><c:f>${esc(toExcel(r.f))}</c:f>${cache(book, r, numeric, home)}</c:${numeric ? "numRef" : "strRef"}></c:${tagName}>`;
};
const fill = (hex: string, line: boolean) => (line ? `<c:spPr><a:ln w="28575" cap="rnd"><a:solidFill><a:srgbClr val="${hex.slice(1)}"/></a:solidFill><a:round/></a:ln></c:spPr>` : `<c:spPr><a:solidFill><a:srgbClr val="${hex.slice(1)}"/></a:solidFill></c:spPr>`);
const dLbls = (on: boolean) => `<c:dLbls>${v("showLegendKey", 0)}${v("showVal", on ? 1 : 0)}${v("showCatName", 0)}${v("showSerName", 0)}${v("showPercent", 0)}${v("showBubbleSize", 0)}</c:dLbls>`;
const titleXml = (text: string, size = 1400) => `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="0"/></a:pPr><a:r><a:rPr lang="en-US" sz="${size}" b="0"/><a:t>${esc(text)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
/** A chart part, written from the editor's model (what a new chart, or one changed here, is saved as). */
export function chartXml(book: Book, ch: Chart, theme: string[], home = 0): string {
  const groups = new Map<string, { s: Series; i: number }[]>(); // kind and axis: a group per kind on each value axis
  ch.series.forEach((s, i) => { const k = `${s.kind ?? ch.kind}|${s.axis === 2 && !(ch.kind === "pie" || ch.kind === "doughnut") ? 2 : 1}`; const g = groups.get(k); if (g) g.push({ s, i }); else groups.set(k, [{ s, i }]); });
  const pie = ch.kind === "pie" || ch.kind === "doughnut", scatter = ch.kind === "scatter";
  const AX1 = 500000001, AX2 = 500000002, AX3 = 500000003, AX4 = 500000004, two = [...groups.keys()].some((k) => k.endsWith("|2"));
  const grouping = ch.stack === "percent" ? "percentStacked" : ch.stack === "stacked" ? "stacked" : null;
  const ser = (k: Kind, s: Series, i: number) => {
    const color = s.color ?? seriesColor(theme, i), line = k === "line" || (k === "scatter" && !!ch.lines);
    // a pie's slices each say their colour (dPt), so Excel shows the colours drawn here whatever its own theme
    const slices = pie ? Array.from({ length: Math.min(255, (cellsOf(book, s.val.f, home) ?? s.val.cache ?? []).length) }, (_, j) => `<c:dPt>${v("idx", j)}${v("bubble3D", 0)}<c:spPr><a:solidFill><a:srgbClr val="${sliceColor(theme, j).slice(1)}"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></c:spPr></c:dPt>`).join("") : "";
    const head = `${v("idx", i)}${v("order", i)}${refXml(book, "tx", s.name, false, home)}${pie ? slices : fill(color, line)}`;
    if (k === "col" || k === "bar") return `<c:ser>${head}${v("invertIfNegative", 0)}${refXml(book, "cat", s.cat, false, home)}${refXml(book, "val", s.val, true, home)}</c:ser>`;
    if (k === "line") return `<c:ser>${head}<c:marker><c:symbol val="${s.marker === 0 ? "none" : "circle"}"/><c:size val="5"/></c:marker>${refXml(book, "cat", s.cat, false, home)}${refXml(book, "val", s.val, true, home)}${v("smooth", 0)}</c:ser>`;
    if (k === "area") return `<c:ser>${head}${refXml(book, "cat", s.cat, false, home)}${refXml(book, "val", s.val, true, home)}</c:ser>`;
    if (k === "scatter") return `<c:ser>${v("idx", i)}${v("order", i)}${refXml(book, "tx", s.name, false, home)}${ch.lines ? fill(color, true) : '<c:spPr><a:ln w="19050" cap="rnd"><a:noFill/><a:round/></a:ln></c:spPr>'}<c:marker><c:symbol val="circle"/><c:size val="5"/>${fill(color, false)}</c:marker>${refXml(book, "xVal", s.cat, true, home)}${refXml(book, "yVal", s.val, true, home)}${v("smooth", 0)}</c:ser>`;
    return `<c:ser>${head}${refXml(book, "cat", s.cat, false, home)}${refXml(book, "val", s.val, true, home)}</c:ser>`;
  };
  const labels = dLbls(!!ch.labels);
  let plot = "";
  for (const [key, list] of groups) {
    const k = key.split("|")[0] as Kind, axIds = pie ? "" : key.endsWith("|2") ? `${v("axId", AX3)}${v("axId", AX4)}` : `${v("axId", AX1)}${v("axId", AX2)}`;
    const body = list.map(({ s, i }) => ser(k, s, i)).join("");
    if (k === "col" || k === "bar") plot += `<c:barChart>${v("barDir", k === "bar" ? "bar" : "col")}${v("grouping", grouping ?? "clustered")}${v("varyColors", 0)}${body}${labels}${v("gapWidth", grouping ? 150 : 219)}${grouping ? v("overlap", 100) : v("overlap", -27)}${axIds}</c:barChart>`;
    else if (k === "line") plot += `<c:lineChart>${v("grouping", grouping ?? "standard")}${v("varyColors", 0)}${body}${labels}${v("marker", 1)}${axIds}</c:lineChart>`;
    else if (k === "area") plot += `<c:areaChart>${v("grouping", grouping ?? "standard")}${v("varyColors", 0)}${body}${labels}${axIds}</c:areaChart>`;
    else if (k === "scatter") plot += `<c:scatterChart>${v("scatterStyle", "lineMarker")}${v("varyColors", 0)}${body}${labels}${axIds}</c:scatterChart>`;
    else if (k === "pie") plot += `<c:pieChart>${v("varyColors", 1)}${body}${labels}${v("firstSliceAng", 0)}</c:pieChart>`;
    else if (k === "doughnut") plot += `<c:doughnutChart>${v("varyColors", 1)}${body}${labels}${v("firstSliceAng", 0)}${v("holeSize", ch.hole ?? 50)}</c:doughnutChart>`;
  }
  const axTitle = (t?: string) => (t ? titleXml(t, 1000) : "");
  const bar = ch.kind === "bar";
  const catPos = bar ? "l" : "b", valPos = bar ? "b" : "l";
  const catAx = scatter
    ? `<c:valAx>${v("axId", AX1)}<c:scaling>${v("orientation", "minMax")}</c:scaling>${v("delete", 0)}${v("axPos", "b")}${axTitle(ch.axes?.x)}<c:numFmt formatCode="General" sourceLinked="1"/>${v("majorTickMark", "out")}${v("minorTickMark", "none")}${v("tickLblPos", "nextTo")}${v("crossAx", AX2)}${v("crosses", "autoZero")}${v("crossBetween", "midCat")}</c:valAx>`
    : `<c:catAx>${v("axId", AX1)}<c:scaling>${v("orientation", "minMax")}</c:scaling>${v("delete", 0)}${v("axPos", catPos)}${axTitle(ch.axes?.x)}<c:numFmt formatCode="General" sourceLinked="1"/>${v("majorTickMark", "out")}${v("minorTickMark", "none")}${v("tickLblPos", "nextTo")}${v("crossAx", AX2)}${v("crosses", "autoZero")}${v("auto", 1)}${v("lblAlgn", "ctr")}${v("lblOffset", 100)}${v("noMultiLvlLbl", 0)}</c:catAx>`;
  const valAx = `<c:valAx>${v("axId", AX2)}<c:scaling>${v("orientation", "minMax")}</c:scaling>${v("delete", 0)}${v("axPos", valPos)}<c:majorGridlines/>${axTitle(ch.axes?.y)}<c:numFmt formatCode="${ch.stack === "percent" ? "0%" : "General"}" sourceLinked="${ch.stack === "percent" ? 0 : 1}"/>${v("majorTickMark", "out")}${v("minorTickMark", "none")}${v("tickLblPos", "nextTo")}${v("crossAx", AX1)}${v("crosses", "autoZero")}${v("crossBetween", ch.kind === "area" ? "midCat" : "between")}</c:valAx>`;
  // the second value axis: on the right, crossing at the end of its own (hidden) category axis
  const axes2 = two && !pie ? `<c:catAx>${v("axId", AX3)}<c:scaling>${v("orientation", "minMax")}</c:scaling>${v("delete", 1)}${v("axPos", catPos)}<c:numFmt formatCode="General" sourceLinked="1"/>${v("majorTickMark", "out")}${v("minorTickMark", "none")}${v("tickLblPos", "nextTo")}${v("crossAx", AX4)}${v("crosses", "autoZero")}${v("auto", 1)}${v("lblAlgn", "ctr")}${v("lblOffset", 100)}${v("noMultiLvlLbl", 0)}</c:catAx>`
    + `<c:valAx>${v("axId", AX4)}<c:scaling>${v("orientation", "minMax")}</c:scaling>${v("delete", 0)}${v("axPos", bar ? "t" : "r")}${axTitle(ch.axes?.y2)}<c:numFmt formatCode="General" sourceLinked="1"/>${v("majorTickMark", "out")}${v("minorTickMark", "none")}${v("tickLblPos", "nextTo")}${v("crossAx", AX3)}${v("crosses", "max")}${v("crossBetween", "between")}</c:valAx>` : "";
  const title = ch.title ? (ch.title.text !== undefined ? titleXml(ch.title.text) : ch.title.f ? `<c:title><c:tx><c:strRef><c:f>${esc(toExcel(ch.title.f))}</c:f>${cache(book, { f: ch.title.f }, false, home)}</c:strRef></c:tx><c:overlay val="0"/></c:title>` : `<c:title><c:overlay val="0"/></c:title>`) : "";
  const legend = ch.legend ? `<c:legend>${v("legendPos", ch.legend)}<c:overlay val="0"/></c:legend>` : "";
  return `<c:chartSpace ${NS}>${v("date1904", book.pkg?.date1904 ? 1 : 0)}${v("roundedCorners", 0)}<c:chart>${title}${v("autoTitleDeleted", ch.title ? 0 : 1)}<c:plotArea><c:layout/>${plot}${pie ? "" : catAx + valAx + axes2}</c:plotArea>${legend}${v("plotVisOnly", 1)}${v("dispBlanksAs", "gap")}</c:chart></c:chartSpace>`;
}
/** A chart part kept as the file wrote it, its formulas brought up to date (they moved with the cells). */
/** A chart part's formula elements (c:f, and an extension's c15:f), in document order: what `fs` holds, by place. */
const formulaEls = (root: El) => all(root, "*:f").filter((e) => (URIS.c.includes(e.u) || URIS.c15.includes(e.u)) && !e.k.length && e.i !== e.e);
export function keptXml(ch: Chart): string {
  if (!ch.src) return "";
  const xml = ch.src.xml, els = formulaEls(parse(xml));
  let out = xml;
  for (let i = els.length - 1; i >= 0; i--) { const f = ch.src.fs[i]; if (f !== undefined) out = out.slice(0, els[i].i) + esc(f) + out.slice(els[i].j); }
  return out;
}
/** The kinds offered, as Excel's Insert Chart names them (in plain words), with what each sets. */
export const KINDS: { id: string; label: string; kind: Kind; stack?: Chart["stack"]; combo?: true }[] = [
  { id: "col", label: "Column", kind: "col" }, { id: "colS", label: "Stacked column", kind: "col", stack: "stacked" }, { id: "colP", label: "100% stacked column", kind: "col", stack: "percent" },
  { id: "bar", label: "Bar", kind: "bar" }, { id: "barS", label: "Stacked bar", kind: "bar", stack: "stacked" },
  { id: "line", label: "Line", kind: "line" }, { id: "area", label: "Area", kind: "area" }, { id: "areaS", label: "Stacked area", kind: "area", stack: "stacked" },
  { id: "pie", label: "Pie", kind: "pie" }, { id: "doughnut", label: "Doughnut", kind: "doughnut" }, { id: "scatter", label: "Scatter", kind: "scatter" },
  { id: "combo", label: "Column and line", kind: "col", combo: true },
];
export const kindId = (ch: Chart) => (ch.series.some((s) => s.kind === "line") && ch.kind === "col" ? "combo" : KINDS.find((k) => k.kind === ch.kind && k.stack === ch.stack && !k.combo)?.id ?? "col");
/** A chart switched to another kind (a combo: the first series as columns, the rest as lines). */
export function withKind(ch: Chart, id: string): Chart {
  const k = KINDS.find((x) => x.id === id) ?? KINDS[0];
  const series = ch.series.map((s, i) => { const { kind: _k, axis: _a, ...rest } = s; return k.combo && i > 0 ? { ...rest, kind: "line" as const, ...(s.axis === 2 ? { axis: 2 as const } : {}) } : rest; });
  const { stack: _s, hole: _h, ...rest } = ch;
  return { ...rest, kind: k.kind, ...(k.stack ? { stack: k.stack } : {}), ...(k.kind === "doughnut" ? { hole: ch.hole ?? 50 } : {}), series, legend: ch.legend ?? (k.kind === "pie" || k.kind === "doughnut" ? "r" : null), dirty: 1 };
}

export const KIND_LABEL: Record<string, string> = { col: "Column", bar: "Bar", line: "Line", pie: "Pie", doughnut: "Doughnut", area: "Area", scatter: "Scatter" };
