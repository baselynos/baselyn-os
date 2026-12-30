// Sparklines: the little line, column and win/loss charts Excel draws inside a cell from a row or column of numbers.
// Read from the sheet's x14:sparklineGroups, moved with inserted and deleted rows and columns and renamed sheets (the
// file's own XML is patched to match by the writer's replay), and laid out here as plain geometry the grid draws as
// SVG. No DOM. Built from [MS-XLSX] (the sparklineGroups extension: sparklineGroup's type, lineWeight, markers, high,
// low, first, last, negative, displayXAxis, displayEmptyCellsAs, displayHidden, minAxisType, maxAxisType, manualMin,
// manualMax, rightToLeft, its colours, and each sparkline's f and sqref), Microsoft's help article on sparklines, and
// what Excel for Mac drew in its PDFs of them.
import { colorOf } from "./styles.ts";
import { adjustFormula, parse, type Shift } from "./formula.ts";
import { xmlTrim, all, declareUsed, edit, kid, kids, local, parseOne, standalone, tag, xbool, type El } from "./xml.ts";
const textTrim = (el: El | undefined) => (el ? xmlTrim(el.t) : undefined);
import { MAX_COLS, MAX_ROWS, filterHidden, getCell, maxOf, minOf, type Book, type Sheet } from "./model.ts";

export type SparkLook = {
  type: "line" | "column" | "stacked"; weight: number; empty: "gap" | "zero" | "span";
  markers?: 1; high?: 1; low?: 1; first?: 1; last?: 1; negative?: 1; axis?: 1; hidden?: 1; rtl?: 1;
  minType: "individual" | "group" | "custom"; maxType: "individual" | "group" | "custom"; min?: number; max?: number;
  series: string; negColor: string; axisColor: string; markerColor: string; firstColor: string; lastColor: string; highColor: string; lowColor: string;
};
/** One sparkline: the cell it's drawn in and the cells it reads (Sheet!B2:F2). */
export type Spark = { r: number; c: number; f: string };
// made: written as a new group (added here, or moved to another sheet; the file's own stay as written); x: the group's
// own element as the file wrote it, so one moved to another sheet keeps every setting it had (its axis, its colours)
// date: the cells its dates are read from (the group's own xm:f, a date axis), moved and renamed with everything else
export type SparkGroup = { look: SparkLook; items: Spark[]; made?: 1; x?: string; date?: string };

const A1 = /^\$?([A-Za-z]{1,3})\$?(\d+)$/;
const cellOf = (s: string) => { const m = A1.exec(xmlTrim(s)); if (!m) return null; let c = 0; for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64; return { r: Number(m[2]) - 1, c: c - 1 }; };
/** A sheet's sparkline groups, as Excel wrote them (undefined: none). */
export function readSparks(root: El, theme: string[], indexed?: string[], src?: string): SparkGroup[] | undefined {
  const out: SparkGroup[] = [];
  for (const g of all(root, "x14:sparklineGroup")) {
    const a = g.a, col = (n: string, d: string) => { const el = kid(g, n); return (el && colorOf(el.a, theme, indexed)) || d; };
    const num = (v: string | undefined) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : undefined);
    const look: SparkLook = {
      type: a.type === "column" ? "column" : a.type === "stacked" ? "stacked" : "line", weight: num(a.lineWeight) ?? 0.75,
      empty: a.displayEmptyCellsAs === "gap" ? "gap" : a.displayEmptyCellsAs === "span" ? "span" : "zero", // (zero when it isn't said: the schema's default, and Excel leaves it out)
      ...(xbool(a.markers) ? { markers: 1 } : {}), ...(xbool(a.high) ? { high: 1 } : {}), ...(xbool(a.low) ? { low: 1 } : {}), ...(xbool(a.first) ? { first: 1 } : {}), ...(xbool(a.last) ? { last: 1 } : {}),
      ...(xbool(a.negative) ? { negative: 1 } : {}), ...(xbool(a.displayXAxis) ? { axis: 1 } : {}), ...(xbool(a.displayHidden) ? { hidden: 1 } : {}), ...(xbool(a.rightToLeft) ? { rtl: 1 } : {}),
      minType: a.minAxisType === "group" ? "group" : a.minAxisType === "custom" ? "custom" : "individual", maxType: a.maxAxisType === "group" ? "group" : a.maxAxisType === "custom" ? "custom" : "individual",
      ...(num(a.manualMin) !== undefined ? { min: num(a.manualMin) } : {}), ...(num(a.manualMax) !== undefined ? { max: num(a.manualMax) } : {}),
      series: col("colorSeries", "#376092"), negColor: col("colorNegative", "#D00000"), axisColor: col("colorAxis", "#000000"), markerColor: col("colorMarkers", "#D00000"),
      firstColor: col("colorFirst", "#D00000"), lastColor: col("colorLast", "#D00000"), highColor: col("colorHigh", "#D00000"), lowColor: col("colorLow", "#D00000"),
    };
    const items: Spark[] = [];
    for (const s of kids(kid(g, "sparklines"), "sparkline")) {
      const f = textTrim(kid(s, "xm:f")), at = cellOf(kid(s, "xm:sqref")?.t ?? "");
      if (f && at) items.push({ ...at, f });
    }
    const date = textTrim(kid(g, "xm:f"));
    if (items.length) out.push({ look, items, ...(src ? { x: standalone(src, g) } : {}), ...(date ? { date } : {}) });
  }
  return out.length ? out : undefined;
}
export const SPARK_EXT = "{05C60535-1F16-4fd2-B633-F4F36F0B64E0}";
const X14 = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main", XM = "http://schemas.microsoft.com/office/excel/2006/main";
/** The look Excel gives new sparklines: accent 1 darkened a half, accent 2 for the ones below zero, markers in the
 *  series' colour, first and last lighter, high and low in accent 1 (theme colours, as Excel writes them). */
export function newLook(theme: string[], type: SparkLook["type"], opts: Partial<Pick<SparkLook, "markers" | "high" | "low" | "first" | "last" | "negative">> = {}): SparkLook {
  const c = (a: Record<string, string>) => colorOf(a, theme) ?? "#000000";
  return {
    type, weight: 0.75, empty: "gap", ...opts, minType: "individual", maxType: "individual",
    series: c({ theme: "4", tint: "-0.499984740745262" }), negColor: c({ theme: "5" }), axisColor: "#000000", markerColor: c({ theme: "4", tint: "-0.499984740745262" }),
    firstColor: c({ theme: "4", tint: "0.39997558519241921" }), lastColor: c({ theme: "4", tint: "0.39997558519241921" }), highColor: c({ theme: "4" }), lowColor: c({ theme: "4" }),
  };
}
const THEME_OF: Record<string, string> = { series: '<x14:colorSeries theme="4" tint="-0.499984740745262"/>', negColor: '<x14:colorNegative theme="5"/>', axisColor: '<x14:colorAxis rgb="FF000000"/>', markerColor: '<x14:colorMarkers theme="4" tint="-0.499984740745262"/>', firstColor: '<x14:colorFirst theme="4" tint="0.39997558519241921"/>', lastColor: '<x14:colorLast theme="4" tint="0.39997558519241921"/>', highColor: '<x14:colorHigh theme="4"/>', lowColor: '<x14:colorLow theme="4"/>' };
/** The sparkline groups made here, as x14:sparklineGroup elements (the prefixes x14 and xm), or "" for none. */
export function madeGroupsXml(groups: readonly SparkGroup[] | undefined, toFile: (f: string) => string, a1: (r: number, c: number) => string): string {
  return (groups ?? []).filter((g) => g.made && g.items.length).map((g) => {
    const items = g.items.map((s) => `<x14:sparkline><xm:f>${toFile(s.f).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</xm:f><xm:sqref>${a1(s.r, s.c)}</xm:sqref></x14:sparkline>`).join("");
    if (g.x) {
      // the file's own group, every setting as it was, its sparklines now these (found by namespace, through the scanner)
      const root = parseOne(g.x), list = kid(root, "x14:sparklines"), dateF = kid(root, "xm:f");
      const mine = declareUsed(items, list?.m ?? root.m, { x14: X14, xm: XM });
      // (its revision id stays with the group it was copied from: ids are one per group)
      const uid = Object.keys(root.a).find((k) => /:uid$/.test(k) && /revision/.test(root.m.get(k.slice(0, k.indexOf(":"))) ?? ""));
      // (its date axis reads where the editor says now: renamed, moved)
      return edit(g.x, root, (el) => (el === root ? { ...(uid ? { set: { [uid]: undefined } } : {}), ...(list ? {} : { append: `<x14:sparklines xmlns:x14="${X14}">${mine}</x14:sparklines>` }) } : el === list ? { whole: `${tag(list.n, list.a).slice(0, -2)}>${mine}</${list.n}>` } : el === dateF && g.date !== undefined ? { text: toFile(g.date).replace(/&/g, "&amp;").replace(/</g, "&lt;") } : undefined));
    }
    const l = g.look, flag = (k: keyof SparkLook, n: string) => (l[k] ? ` ${n}="1"` : "");
    const axis = `${l.minType !== "individual" ? ` minAxisType="${l.minType}"` : ""}${l.maxType !== "individual" ? ` maxAxisType="${l.maxType}"` : ""}${l.min !== undefined ? ` manualMin="${l.min}"` : ""}${l.max !== undefined ? ` manualMax="${l.max}"` : ""}`;
    const attrs = `${l.type !== "line" ? ` type="${l.type}"` : ""}${l.weight !== 0.75 ? ` lineWeight="${l.weight}"` : ""} displayEmptyCellsAs="${l.empty}"${flag("markers", "markers")}${flag("high", "high")}${flag("low", "low")}${flag("first", "first")}${flag("last", "last")}${flag("negative", "negative")}${flag("axis", "displayXAxis")}${flag("hidden", "displayHidden")}${flag("rtl", "rightToLeft")}${axis}`;
    const date = g.date !== undefined ? `<xm:f>${toFile(g.date).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</xm:f>` : "";
    return `<x14:sparklineGroup${attrs}${date ? ' dateAxis="1"' : ""}>${Object.values(THEME_OF).join("")}${date}<x14:sparklines>${items}</x14:sparklines></x14:sparklineGroup>`;
  }).join("");
}
/** A whole sparkline extension holding the groups made here (for a sheet that had none). */
export const sparkExt = (inner: string) => `<ext uri="${SPARK_EXT}" xmlns:x14="${X14}"><x14:sparklineGroups xmlns:xm="${XM}">${inner}</x14:sparklineGroups></ext>`;
/** Add sparklines: one per row (or column) of the data, in the cells of `where` (a column beside rows of numbers, or a
 *  row under columns of them), as Excel's Insert Sparklines does. Refused when a cell there already has one. */
export function addSparks(book: Book, si: number, data: { r1: number; c1: number; r2: number; c2: number }, where: { r1: number; c1: number; r2: number; c2: number }, look: SparkLook, sheetRef: (q: { r1: number; c1: number; r2: number; c2: number }) => string): Book {
  const sh = book.sheets[si];
  if (where.r1 !== where.r2 && where.c1 !== where.c2) throw new Error("Pick one column (or one row) of cells for the sparklines.");
  // a column of cells: a sparkline per row of numbers; a row of cells: one per column
  const byRow = where.c1 === where.c2 && (where.r1 !== where.r2 || data.r1 === data.r2), rowsN = data.r2 - data.r1 + 1, colsN = data.c2 - data.c1 + 1;
  const cells = byRow ? where.r2 - where.r1 + 1 : where.c2 - where.c1 + 1;
  if (cells !== (byRow ? rowsN : colsN)) throw new Error(byRow ? `Pick ${rowsN} cells for the sparklines, one for each row of numbers.` : `Pick ${colsN} cells for the sparklines, one for each column of numbers.`);
  const items: Spark[] = [];
  for (let k = 0; k < cells; k++) {
    const r = where.r1 === where.r2 ? where.r1 : where.r1 + k, c = where.r1 === where.r2 ? where.c1 + k : where.c1;
    if (sh.spark?.some((g) => g.items.some((s) => s.r === r && s.c === c))) throw new Error("A cell there already has a sparkline.");
    items.push({ r, c, f: sheetRef(byRow ? { r1: data.r1 + k, c1: data.c1, r2: data.r1 + k, c2: data.c2 } : { r1: data.r1, c1: data.c1 + k, r2: data.r2, c2: data.c1 + k }) });
  }
  const next: Sheet = { ...sh, spark: [...(sh.spark ?? []), { look, items, made: 1 }] };
  return { ...book, sheets: book.sheets.map((x, i) => (i === si ? next : x)) };
}
/** Sparklines after rows or columns were inserted or deleted: what they read follows (any sheet), and on the sheet the
 *  change was made on (`own`), where they're drawn moves too; one whose cell was deleted goes, as in Excel. */
export function shiftSparks(groups: readonly SparkGroup[] | undefined, home: string, op: Shift, own: boolean): SparkGroup[] | undefined {
  if (!groups) return undefined;
  const move = (p: number) => (op.n > 0 ? (p >= op.at ? p + op.n : p) : p >= op.at - op.n ? p + op.n : p >= op.at ? null : p);
  const out = groups.map((g) => ({ ...g, ...(g.date !== undefined ? { date: adjustFormula(g.date, home, op) } : {}), items: g.items.map((s) => {
    const f = adjustFormula(s.f, home, op);
    if (!own) return f === s.f ? s : { ...s, f };
    const p = move(op.axis === "row" ? s.r : s.c);
    return p === null || p >= (op.axis === "row" ? MAX_ROWS : MAX_COLS) ? null : { r: op.axis === "row" ? p : s.r, c: op.axis === "row" ? s.c : p, f };
  }).filter((s): s is Spark => !!s) })).filter((g) => g.items.length);
  return out.length ? out : undefined;
}
/** Every sparkline's source rewritten (a renamed or deleted sheet). */
export function mapSparks(groups: readonly SparkGroup[] | undefined, fn: (f: string) => string): SparkGroup[] | undefined {
  if (!groups) return undefined;
  let changed = false;
  const out = groups.map((g) => {
    const items = g.items.map((s) => { const f = fn(s.f); if (f === s.f) return s; changed = true; return { ...s, f }; }), date = g.date !== undefined ? fn(g.date) : undefined;
    if (date !== g.date) changed = true;
    return items.some((s, i) => s !== g.items[i]) || date !== g.date ? { ...g, items, ...(date !== undefined ? { date } : {}) } : g;
  });
  return changed ? out : (groups as SparkGroup[]);
}

/** The numbers a sparkline reads, in order (null: an empty or non-number cell; hidden rows and columns left out unless
 *  the group shows them). */
export function sparkValues(book: Book, sh: Sheet, s: Spark, look: SparkLook): (number | null)[] {
  const ref = parse(s.f).refs[0];
  if (!ref) return [];
  const src = ref.sheet === undefined ? sh : book.sheets.find((x) => x.name.toLowerCase() === ref.sheet!.toLowerCase());
  if (!src) return [];
  const out: (number | null)[] = [], byRow = ref.r1 === ref.r2;
  const hiddenRow = (r: number) => filterHidden(src).has(r) || !!src.hideR?.has(r), hiddenCol = (c: number) => !!src.hideC?.has(c);
  for (let r = ref.r1; r <= Math.min(ref.r2, ref.r1 + 4000); r++) for (let c = ref.c1; c <= Math.min(ref.c2, ref.c1 + 4000); c++) {
    if (!look.hidden && (byRow ? hiddenCol(c) : hiddenRow(r))) continue;
    const cell = getCell(src, r, c);
    out.push(cell && !cell.e && typeof cell.v === "number" ? cell.v : null);
  }
  return look.rtl ? out.reverse() : out;
}
/** The range of numbers a group's sparklines share (for the "same for all sparklines" axis). */
export function groupRange(book: Book, sh: Sheet, g: SparkGroup): { min: number; max: number } | null {
  let min = Infinity, max = -Infinity;
  for (const s of g.items) for (const v of sparkValues(book, sh, s, g.look)) if (v !== null) { if (v < min) min = v; if (v > max) max = v; }
  return min <= max ? { min, max } : null;
}

/** A sheet's sparklines for the grid: the cells they're in, and each one's picture at a size (the group's shared axis
 *  worked out once). */
export function sparkDrawer(book: Book, sh: Sheet): { at: [number, number][]; pic: (r: number, c: number, w: number, h: number) => SparkPic | null } | null {
  if (!sh.spark) return null;
  const at: [number, number][] = [], by = new Map<number, { g: SparkGroup; s: Spark }>(), ranges = new Map<SparkGroup, { min: number; max: number } | null>();
  for (const g of sh.spark) for (const s of g.items) { at.push([s.r, s.c]); by.set(s.r * 16384 + s.c, { g, s }); }
  return {
    at,
    pic: (r, c, w, h) => {
      const hit = by.get(r * 16384 + c);
      if (!hit) return null;
      const { g, s } = hit, shared = g.look.minType === "group" || g.look.maxType === "group";
      if (shared && !ranges.has(g)) ranges.set(g, groupRange(book, sh, g));
      return sparkPic(g.look, sparkValues(book, sh, s, g.look), w, h, shared ? ranges.get(g) : null);
    },
  };
}
/** What to draw in a cell w × h: lines (with colour and width), bars and markers. */
export type SparkPic = { lines: { pts: [number, number][]; color: string; w: number }[]; bars: { x: number; y: number; w: number; h: number; color: string }[]; dots: { x: number; y: number; r: number; color: string }[] };
export function sparkPic(look: SparkLook, raw: (number | null)[], w: number, h: number, group?: { min: number; max: number } | null): SparkPic {
  const pic: SparkPic = { lines: [], bars: [], dots: [] };
  const vals = raw.map((v) => (v === null && look.empty === "zero" ? 0 : v));
  const nums = vals.filter((v): v is number => v !== null);
  if (!nums.length || w < 6 || h < 6) return pic;
  const padX = 3, padY = Math.min(4, Math.max(2, h * 0.12)), iw = w - padX * 2, ih = h - padY * 2;
  const n = vals.length;
  // the axis: each sparkline's own numbers, the group's, or the set figures
  const own = { min: minOf(nums), max: maxOf(nums) };
  let lo = look.minType === "custom" && look.min !== undefined ? look.min : look.minType === "group" && group ? group.min : own.min;
  let hi = look.maxType === "custom" && look.max !== undefined ? look.max : look.maxType === "group" && group ? group.max : own.max;
  const hiV = own.max, loV = own.min, firstI = vals.findIndex((v) => v !== null), lastI = n - 1 - [...vals].reverse().findIndex((v) => v !== null);
  // which colour a point takes: last, first, high, low, negative (in that order), else the plain one
  const accent = (v: number, i: number): string | null =>
    look.last && i === lastI ? look.lastColor : look.first && i === firstI ? look.firstColor : look.high && v === hiV ? look.highColor : look.low && v === loV ? look.lowColor : look.negative && v < 0 ? look.negColor : null;
  if (look.type === "stacked") { // win/loss: up for a win, down for a loss, nothing for a tie
    const slot = iw / n, bw = Math.max(1, slot * 0.72), half = ih * 0.42, mid = padY + ih / 2;
    vals.forEach((v, i) => {
      if (v === null || v === 0) return;
      const color = accent(v, i) ?? (v < 0 && look.negative ? look.negColor : look.series);
      pic.bars.push({ x: padX + slot * i + (slot - bw) / 2, y: v > 0 ? mid - half : mid, w: bw, h: half, color });
    });
    if (look.axis) pic.lines.push({ pts: [[padX, mid], [w - padX, mid]], color: look.axisColor, w: 1.5 });
    return pic;
  }
  if (look.type === "column") { // bars rise from zero when it's in reach; else from the bottom (or the top, all below zero), the
    // smallest one a hairline, since the automatic axis runs from the smallest value to the largest (Excel's PDF)
    if (hi === lo) { if (hi > 0) lo = 0; else if (hi < 0) hi = 0; else hi = 1; }
    const y = (v: number) => padY + ((hi - Math.min(hi, Math.max(lo, v))) / (hi - lo)) * ih;
    const base = lo <= 0 && hi >= 0 ? y(0) : lo > 0 ? padY + ih : padY;
    const slot = iw / n, bw = Math.max(1, slot * 0.72);
    vals.forEach((v, i) => {
      if (v === null) return;
      const top = y(v), color = accent(v, i) ?? look.series;
      const a = Math.min(top, base), b = Math.max(top, base);
      pic.bars.push({ x: padX + slot * i + (slot - bw) / 2, y: a, w: bw, h: Math.max(1, b - a), color });
    });
    if (look.axis && lo < 0 && hi > 0) pic.lines.push({ pts: [[padX, y(0)], [w - padX, y(0)]], color: look.axisColor, w: 1.5 });
    return pic;
  }
  // a line through the points, broken at empty cells (or joined over them: "connect data points with a line")
  if (hi === lo) { hi += 1; lo -= 1; }
  const x = (i: number) => (n === 1 ? w / 2 : padX + (iw * i) / (n - 1)), y = (v: number) => padY + ((hi - v) / (hi - lo)) * ih;
  const lw = Math.max(0.5, look.weight * (4 / 3));
  if (look.axis && lo < 0 && hi > 0) pic.lines.push({ pts: [[padX, y(0)], [w - padX, y(0)]], color: look.axisColor, w: 1 });
  let run: [number, number][] = [];
  vals.forEach((v, i) => {
    if (v === null) { if (look.empty === "gap" && run.length) { pic.lines.push({ pts: run, color: look.series, w: lw }); run = []; } return; }
    run.push([x(i), y(v)]);
  });
  if (run.length) pic.lines.push({ pts: run, color: look.series, w: lw });
  const r = Math.max(2.2, lw * 1.6); // a diamond, bigger with a heavier line
  vals.forEach((v, i) => {
    if (v === null) return;
    const color = accent(v, i) ?? (look.markers ? look.markerColor : null);
    if (color) pic.dots.push({ x: x(i), y: y(v), r, color });
  });
  return pic;
}
