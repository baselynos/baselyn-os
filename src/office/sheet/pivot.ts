// Pivot tables: kept whole on save (their parts are Excel's), shown as the cells Excel wrote, and refreshed here from
// their source for the common layout: one row field and value fields (sum, count, average, max, min). A pivot whose
// source changed is saved with "refresh when opened", so Excel works it out again whatever its layout. No DOM.
// Built from ECMA-376 Part 1, 18.10 (pivotTableDefinition: location, pivotFields, rowFields, colFields, dataFields,
// rowHeaderCaption, grandTotalCaption; pivotCacheDefinition: cacheSource / worksheetSource, cacheFields, refreshOnLoad)
// and Microsoft's help articles on creating and refreshing a PivotTable (the default layout: items ascending, a
// "Row Labels" header, "Sum of …" captions, a "Grand Total" row).
import { d1904, editor, eachIn, getCell, maxOf, minOf, parseRect, rectA1, withSheet, type Book, type Rect, type Scalar } from "./model.ts";
import { formatText } from "./format.ts";
import { sheetPrefix } from "./formula.ts";
import { recalc } from "./engine.ts";
import { kid, kids, parse } from "./xml.ts";

export type PivotField = { fld: number; fn: string; name: string };
/** src: where it reads, a sheet and a range; srcName: a table or defined name it reads instead (worksheetSource name). */
export type Pivot = { path: string; name: string; at: Rect; rows: number[]; cols: number[]; data: PivotField[]; src?: { sheet: string; ref: string }; srcName?: string; fields: string[]; head?: string; total?: string };
/** A pivot table part (and its cache) as the editor sees it: where it sits, what it groups and sums, where it reads. */
export function readPivot(path: string, xml: string, cacheXml: string | null): Pivot | null {
  try {
    const root = parse(xml), at = parseRect((kid(root, "location")?.a.ref ?? "").replace(/\$/g, ""));
    if (!at) return null;
    const cache = cacheXml ? parse(cacheXml) : null, ws = kid(kid(cache ?? undefined, "cacheSource"), "worksheetSource");
    return {
      path, name: root.a.name ?? "PivotTable", at,
      rows: kids(kid(root, "rowFields"), "field").map((f) => Number(f.a.x)).filter((x) => x >= 0),
      cols: kids(kid(root, "colFields"), "field").map((f) => Number(f.a.x)).filter((x) => x >= 0),
      data: kids(kid(root, "dataFields"), "dataField").map((d) => ({ fld: Number(d.a.fld ?? 0), fn: d.a.subtotal ?? "sum", name: d.a.name ?? "" })),
      ...(ws?.a.ref && ws.a.sheet ? { src: { sheet: ws.a.sheet, ref: ws.a.ref } } : {}), ...(ws?.a.name ? { srcName: ws.a.name } : {}),
      fields: kids(kid(cache ?? undefined, "cacheFields"), "cacheField").map((f) => f.a.name ?? ""),
      ...(root.a.rowHeaderCaption ? { head: root.a.rowHeaderCaption } : {}), ...(root.a.grandTotalCaption ? { total: root.a.grandTotalCaption } : {}),
    };
  } catch { return null; }
}
export const pivotAt = (book: Book, si: number, r: number, c: number) => book.sheets[si]?.pivots?.find((p) => r >= p.at.r1 && r <= p.at.r2 && c >= p.at.c1 && c <= p.at.c2);
/** Why this pivot can't be worked out here (null: it can). */
export function refreshProblem(book: Book, p: Pivot): string | null {
  if (!p.src) return "This pivot table reads from outside the workbook. Excel refreshes it when the file opens.";
  if (!book.sheets.some((s) => s.name.toLowerCase() === p.src!.sheet.toLowerCase())) return `Its source sheet (${p.src.sheet}) isn't in this workbook any more.`;
  if (p.rows.length !== 1 || p.cols.length || !p.data.length) return "This pivot table's layout is refreshed by Excel when the file opens (here: one row field with value fields).";
  if (p.data.some((d) => !["sum", "count", "average", "max", "min", "countNums", "product"].includes(d.fn))) return "One of its value fields is worked out a way only Excel does. Excel refreshes it when the file opens.";
  return null;
}
const NAMES: Record<string, string> = { sum: "Sum", count: "Count", average: "Average", max: "Max", min: "Min", countNums: "Count", product: "Product" };
/** Work a pivot table out again from its source and write it into its cells (one row field, value fields). */
export function refreshPivot(book: Book, si: number, index: number): Book {
  const sh = book.sheets[si], p = sh.pivots?.[index];
  if (!p) return book;
  const bad = refreshProblem(book, p);
  if (bad) throw new Error(bad);
  const ssi = book.sheets.findIndex((s) => s.name.toLowerCase() === p.src!.sheet.toLowerCase()), src = book.sheets[ssi], q = parseRect(p.src!.ref.replace(/\$/g, ""));
  if (!q) throw new Error("Its source range can't be read.");
  const nf = (r: number, c: number) => { const cell = getCell(src, r, c); return cell?.s ? book.styles.list[cell.s]?.nf : undefined; };
  const head = (c: number) => { const v = getCell(src, q.r1, q.c1 + c)?.v; return v === null || v === undefined ? p.fields[c] ?? "" : String(v); };
  // group the source rows by the row field's shown text; each value field gathers its numbers (and its count)
  const rf = p.rows[0], groups = new Map<string, { sort: Scalar; vals: number[][]; n: number[] }>();
  for (let r = q.r1 + 1; r <= q.r2; r++) {
    let any = false;
    eachIn(src, { r1: r, c1: q.c1, r2: r, c2: q.c2 }, (_r, _c, cell) => { if (cell.v !== null && cell.v !== "") any = true; });
    if (!any) continue;
    const kc = getCell(src, r, q.c1 + rf), key = kc && kc.v !== null && kc.v !== "" ? formatText(kc.v, nf(r, q.c1 + rf), d1904(book)) : "(blank)";
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { sort: kc?.v ?? null, vals: p.data.map(() => []), n: p.data.map(() => 0) }));
    p.data.forEach((d, i) => { const v = getCell(src, r, q.c1 + d.fld)?.v; if (v !== null && v !== undefined && v !== "") g!.n[i]++; if (typeof v === "number") g!.vals[i].push(v); });
  }
  const order = [...groups.entries()].sort(([a, x], [b, y]) => (a === "(blank)" ? 1 : b === "(blank)" ? -1 : typeof x.sort === "number" && typeof y.sort === "number" ? x.sort - y.sort : a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })));
  const agg = (fn: string, vals: number[], n: number): Scalar => {
    if (fn === "count") return n;
    if (fn === "countNums") return vals.length;
    if (!vals.length) return fn === "sum" ? 0 : null;
    if (fn === "average") return vals.reduce((a, b) => a + b, 0) / vals.length;
    if (fn === "max") return maxOf(vals);
    if (fn === "min") return minOf(vals);
    if (fn === "product") return vals.reduce((a, b) => a * b, 1);
    return vals.reduce((a, b) => a + b, 0);
  };
  const all = p.data.map((_, i) => ({ vals: order.flatMap(([, g]) => g.vals[i]), n: order.reduce((k, [, g]) => k + g.n[i], 0) }));
  const rows: Scalar[][] = [[p.head ?? "Row Labels", ...p.data.map((d) => d.name || `${NAMES[d.fn] ?? "Sum"} of ${head(d.fld)}`)]];
  for (const [key, g] of order) rows.push([key, ...p.data.map((d, i) => agg(d.fn, g.vals[i], g.n[i]))]);
  rows.push([p.total ?? "Grand Total", ...p.data.map((d, i) => agg(d.fn, all[i].vals, all[i].n))]);
  // write it where the pivot sits: the old cells cleared (their look kept), new rows taking the look of the row above
  const ed = editor(sh), at = p.at, r2 = at.r1 + rows.length - 1, c2 = at.c1 + rows[0].length - 1, clearTo = Math.max(at.r2, r2);
  // a pivot table that grows never writes over anything: the cells it would take past its own must be empty (no value,
  // no formula, no table), or the refresh is refused and nothing changes, as Excel refuses it
  const grownTo: Rect = { r1: at.r1, c1: at.c1, r2, c2 };
  let taken: Rect | null = null;
  eachIn(sh, grownTo, (r, c, cell) => {
    if (r >= at.r1 && r <= at.r2 && c >= at.c1 && c <= at.c2) return;
    if (cell.v === null && cell.f === undefined && !cell.fx) return;
    taken = taken ? { r1: Math.min(taken.r1, r), c1: Math.min(taken.c1, c), r2: Math.max(taken.r2, r), c2: Math.max(taken.c2, c) } : { r1: r, c1: c, r2: r, c2: c };
  });
  const table = sh.tables?.find((t) => !(t.at.r2 < grownTo.r1 || t.at.r1 > grownTo.r2 || t.at.c2 < grownTo.c1 || t.at.c1 > grownTo.c2));
  if (taken || table) throw new Error(`There's already data in ${sheetPrefix(sh.name)}${rectA1(taken ?? table!.at)}. Move it or clear it, then refresh the pivot table again.`);
  for (let r = at.r1; r <= clearTo; r++) for (let c = at.c1; c <= Math.max(at.c2, c2); c++) { const old = ed.get(r, c); if (old) ed.set(r, c, old.s ? { v: null, s: old.s } : undefined); }
  rows.forEach((row, i) => row.forEach((v, j) => {
    const r = at.r1 + i, c = at.c1 + j, own = ed.get(r, c)?.s ?? (i > 0 ? ed.get(r - 1, c)?.s : undefined);
    ed.set(r, c, own ? { v, s: own } : { v });
  }));
  const pivots = sh.pivots!.map((x, i) => (i === index ? { ...x, at: { r1: at.r1, c1: at.c1, r2, c2 } } : x));
  return recalc(withSheet(book, si, { ...ed.done(), pivots }), book);
}
export const pivotRange = (p: Pivot) => rectA1(p.at);
/** Pivot tables that read a table or defined name by its name follow it when it's renamed (null: it went). */
export function renamePivotSources(book: Book, from: string, to: string | null): Book {
  const f = from.toLowerCase();
  if (!book.sheets.some((sh) => sh.pivots?.some((p) => p.srcName?.toLowerCase() === f))) return book;
  return { ...book, sheets: book.sheets.map((sh) => (sh.pivots?.some((p) => p.srcName?.toLowerCase() === f) ? { ...sh, pivots: sh.pivots.map((p) => (p.srcName?.toLowerCase() === f ? (to === null ? (({ srcName: _n, ...rest }) => rest)(p) : { ...p, srcName: to }) : p)) } : sh)) };
}
