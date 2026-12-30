// The spreadsheet's data: a workbook of sheets, each a sparse grid of cells, plus one shared table of styles.
// No DOM, no React: the engine, the file formats and the tests all run on this in Node.
// Rules it keeps: a Book is never changed in place. Every operation returns a new Book that shares what didn't change
// (cells live in 64-row chunks, so an edit copies one small map), which is what makes undo a list of earlier Books.
// The style table is the one shared, append-only part: a style's index never changes once handed out.

export type Scalar = string | number | boolean | null;
/** v = the value (for a formula: its last result). f = formula text without "=". s = style index. e = v is an error like "#DIV/0!".
 *  si = the rich-text string it was (written back while the text is the same), a = an array formula's range ("A1:A5":
 *  a legacy array's fixed block, or where a dynamic array spilled), m = the cell's other metadata attributes as written
 *  (pictures in cells). */
export type Cell = {
  v: Scalar; f?: string; s?: number; e?: 1; si?: number; a?: string; m?: string;
  dyn?: 1;    // a dynamic-array formula (Excel 365's): what it gives as a block spills into the cells below and right (a = where)
  g?: 1;      // a value a dynamic array spilled here: the formula's, not the cell's own (typing over it blocks the spill)
  sp?: string; // where a blocked dynamic array would spill (shown #SPILL! until the cells there are empty)
  rx?: string; // rich text made here (a font change on a rich cell, rich.ts): the <si> written while the text is the same
  fx?: string; // a formula this editor doesn't model (a what-if data table's <f t="dataTable" …/>), kept exactly as the file had it
  fe?: string; // the attributes of a formula's <f> this editor doesn't model (ca="1", aca, bx…), written back with it
  iso?: string; // the ISO date the file wrote (t="d"), written back that way while the value is the one it reads as
};
export type Rect = { r1: number; c1: number; r2: number; c2: number };
export type Line = "thin" | "medium" | "thick" | "dashed" | "dotted" | "double" | "hair";
export type Side = { s: Line; c?: string };
export type Style = {
  nf?: string;                      // Excel number format code ("0.00", "$#,##0.00", "m/d/yyyy", "@"…)
  b?: 1; i?: 1; u?: 1; x?: 1;       // bold, italic, underline, strike
  color?: string; fill?: string;    // "#RRGGBB"
  size?: number; font?: string;     // points; family: unset, the workbook's own (StyleTable.base, its font 0)
  ah?: "left" | "center" | "right"; av?: "top" | "middle" | "bottom"; wrap?: 1;
  ind?: number;                     // indent levels (Excel's alignment indent): shown; written back through the file's own xf
  bt?: Side; br?: Side; bb?: Side; bl?: Side;
  xf?: number;                      // the file's own cell format this was read as (styles.ts writes that one back while nothing changed)
};
/** A workbook's own font: its first font (Excel's Normal style), which a style without a family or size has. */
export type BaseFont = { name: string; size: number };
export const BASE_FONT: BaseFont = { name: "Calibri", size: 11 };
/** base: the workbook's own font (a file's font 0; none, Calibri 11, what a new workbook is written with). */
export type StyleTable = { list: Style[]; index: Map<string, number>; base?: BaseFont };
/** The font a style without a family or size has in this workbook. */
export const baseFont = (book: { styles: StyleTable }): BaseFont => book.styles.base ?? BASE_FONT;
/** One condition of Excel's custom filter (customFilter, ECMA-376 Part 1 §18.3.2.2): an operator and a value, the value
 *  read as Excel reads it (a number compares as a number, text as text whatever its case, * ? and ~ as wildcards for
 *  equal and notEqual, nothing but spaces for an empty cell). */
export type Cond = { op: "equal" | "notEqual" | "greaterThan" | "greaterThanOrEqual" | "lessThan" | "lessThanOrEqual"; val: string };
/** A column's filter, one kind at a time as a file holds it (filterColumn holds one): keep rows whose shown text is in
 *  `only` (filters), or that meet `custom` (customFilters: one or two conditions, both with `and`, else either; "keep
 *  rows that contain x" is equal *x*); `kept`: a criterion the editor can't work out (a Top 10, a date group, a colour,
 *  a dynamic one), kept as the file wrote it, which lets through exactly the rows the file showed (Hid.kept; review
 *  rounds 11 and 12). */
export type Rule = { only?: string[]; custom?: { and?: 1; conds: readonly Cond[] }; kept?: 1 };
/** What a filter hides, its own (review round 12): the rows of its range it hides now, counted from its header row (1
 *  is the first row under it), and of those, `kept`, the ones a criterion the editor can't work out hid, as the file had
 *  them. It moves with the filter's range and its rows, and no edit outside the filter touches it. */
export type Hid = { hid?: ReadonlySet<number>; kept?: ReadonlySet<number> };
/** A sheet's filter: its range (header row first), the rules the editor shows, what it hides, and `x`, the file's own
 *  autoFilter XML, moved along with inserted and deleted rows and columns, written back while the rules still read the
 *  same (it can hold criteria the editor can't show). */
export type Filter = { range: Rect; cols: Record<number, Rule>; x?: string } & Hid;
export type Sheet = {
  id: number; name: string;
  chunks: ReadonlyMap<number, ReadonlyMap<number, Cell>>;
  colW: ReadonlyMap<number, number>; rowH: ReadonlyMap<number, number>; // px, only the ones that differ from the default
  dw?: number; dh?: number;    // this sheet's own default column width / row height (a file from Excel brings its own)
  bcw?: number; dhAuto?: 1;    // as the file says them, for printing: its baseColWidth (when dw came from it), and a default height Excel works out (no customHeight)
  colS?: ReadonlyMap<number, number>; // a whole column's format (Excel: "format the column"): what a new cell typed there takes
  merges: readonly Rect[];
  freeze: { rows: number; cols: number };
  filter: Filter | null;      // (the rows a filter hides are its own: Filter.hid, Table.hid; filterHidden reads them all)
  hideR?: ReadonlySet<number>; hideC?: ReadonlySet<number>; // rows and columns hidden in the file (Excel's Hide)
  rowA?: ReadonlyMap<number, Attrs>; colA?: ReadonlyMap<number, Attrs>; // a row's / column's other attributes as the file had them (outline level, row format…)
  state?: "hidden" | "veryHidden"; // a sheet hidden in Excel
  cf?: readonly Cf[];          // conditional formatting (cf.ts)
  dv?: readonly Dv[];          // data validation: what a cell may hold (dv.ts)
  dvXml?: string; dvXml14?: string; // the file's own list of validations, and newer Excel's, as written: made again from themselves (patchEl)
  notes?: readonly Note[];     // notes (Excel's older "comments"), one per cell (notes.ts)
  threads?: readonly Thread[]; // threaded comments: a comment and its replies, one thread per cell (notes.ts)
  drawing?: import("./drawing.ts").Drawing; // charts, pictures and shapes over the cells (drawing.ts, chart.ts)
  pivots?: readonly import("./pivot.ts").Pivot[]; // pivot tables on this sheet: where they sit, what they read (pivot.ts)
  tables?: readonly import("./table.ts").Table[]; // Excel tables: their range, columns, style and filter (table.ts)
  print?: import("./print.ts").Print; // page setup: orientation, paper, scaling, margins, header and footer (print.ts)
  links?: readonly import("./links.ts").Link[]; // links on cells: web, email, or a place in the workbook (links.ts)
  spark?: readonly import("./spark.ts").SparkGroup[]; // sparklines, as the file has them (spark.ts; written back from the file itself)
};
/** A note on a cell. From a file: xml = its rich <text> (written back while the text is the same), shape = its box in the
 *  sheet's VML drawing and at = the cell that box was drawn for (the box moves with the note). */
export type Note = { r: number; c: number; text: string; author?: string; xml?: string; shape?: string; at?: readonly [number, number]; cx?: string /* the file's own comment as written, written again from itself (patchEl) */ };
/** One comment of a thread: the first has no parent; done = the thread was resolved. */
export type Reply = { id: string; who?: string; when?: string; text: string; parent?: string; done?: 1; xml?: string };
export type Thread = { r: number; c: number; items: readonly Reply[]; shape?: string; at?: readonly [number, number]; cx?: string /* its plain note's comment as written, as Note's */ };
/** Someone who wrote a threaded comment (the workbook's person list). */
export type Person = { id: string; name: string; user?: string; provider?: string };
/** A data validation rule (ECMA-376 18.3.1.32): which values a range takes, the message on select, the alert on a bad entry. */
export type Dv = {
  ranges: readonly Rect[];
  type: "any" | "whole" | "decimal" | "list" | "date" | "time" | "textLength" | "custom";
  op?: string;               // between (the default), notBetween, equal, notEqual, lessThan, lessThanOrEqual, greaterThan, greaterThanOrEqual
  f1?: string; f2?: string;  // formulas without "=", written for the first cell of the ranges; a typed list is "\"Yes,No\""
  blank?: 1;                 // empty is fine (allowBlank)
  noArrow?: 1;               // a list without its in-cell arrow (the file's showDropDown="1", which means hide it)
  prompt?: { title?: string; text?: string; show?: 1 };
  alert?: { style?: "stop" | "warning" | "information"; title?: string; text?: string; show?: 1 };
  xml?: string;              // the file's own dataValidation as written: written again from itself (patchEl), its other attributes (imeMode, an id) and children (x12ac:list) kept
  alt?: string;              // the list as read when it came from an mc:AlternateContent (kept as written while the list is the same)
  x14?: 1;                   // read from newer Excel's extension (a list on another sheet): written back there
};
/** A threshold of a colour scale, data bar or icon set: the lowest / highest value, a number, a percent of the way, a percentile, a formula. */
export type Cfvo = { t: "min" | "max" | "num" | "percent" | "percentile" | "formula" | "autoMin" | "autoMax"; v?: string; gt?: 1 };
/** One conditional format rule, as ECMA-376 18.3.1.10 (cfRule) and [MS-XLSX] (its x14 extension) describe it. */
export type CfRule = {
  type: string; pri: number; stop?: 1;
  op?: string;            // cellIs: lessThan… between; containsText: its operator
  f?: string[];           // formulas without "=", relative to the first cell of the rule's ranges
  text?: string; period?: string;
  rank?: number; pct?: 1; bottom?: 1;  // top10
  below?: 1; eq?: 1; std?: number;      // aboveAverage
  look?: Style; dxf?: number;           // what it paints, and the file's own dxf for it (kept while the look is the same)
  scale?: { v: Cfvo[]; c: string[] };
  bar?: { v: Cfvo[]; c: string; minL?: number; maxL?: number; hide?: 1; solid?: 1; neg?: string; axis?: string; ext?: string };
  icons?: { set: string; v: Cfvo[]; rev?: 1; hide?: 1 };
  x14?: string;           // a rule only newer Excel has (a formula on another sheet, custom icons): kept as the file wrote it
  xml?: string;           // the file's own cfRule as written: written again from itself, what the editor holds patched in (patchEl)
};
/** xml / x14xml: the file's own block as written (its conditionalFormatting, and the x14 one holding its newer rules),
 *  written again from themselves. */
export type Cf = { ranges: readonly Rect[]; rules: readonly CfRule[]; pivot?: 1; xml?: string; x14xml?: string };
export type Attrs = Readonly<Record<string, string>>;
/** A defined name. ref is its formula without "=" (usually a range: "Data!$C$2:$C$7"); sid set = only that sheet sees it. */
/** x: the definedName as the file wrote it, written back so while the name, its scope, hidden and formula are still the ones it says. */
export type Name = { name: string; ref: string; sid?: number; hidden?: 1; a?: Attrs; x?: string };
/** What happened to the workbook's shape since it was read, in order: content the editor carries through untouched
 *  (rules, links, drawings, charts…) is moved to match when it's written (xlsx-write.ts). */
export type Edit = { k: "shift"; sid: number; axis: "row" | "col"; at: number; n: number } | { k: "rename"; sid: number; from: string; to: string } | { k: "drop"; sid: number; name: string }
  // a defined name renamed: its scope (a sheet's own name, or the workbook's), and the sheets whose own name of the same
  // spelling hides a workbook one (their plain uses aren't this name)
  | { k: "name"; from: string; to: string; sid?: number; shadow: number[] }
  // rows sorted: within columns c1..c2, row rows[i] now holds what row from[i] held
  // rows reordered within columns c1..c2 (Sort, Remove duplicates): row from[i] went to rows[i], and the rows in drop
  // went (what was in them, and attached to them, is gone)
  | { k: "sort"; sid: number; c1: number; c2: number; rows: number[]; from: number[]; drop?: number[] }
  // a block cut from sheet sid and pasted on sheet `to` with its top-left at (r, c)
  | { k: "move"; sid: number; from: Rect; to: number; r: number; c: number };
export type CsvDialect = { delimiter: string; bom: boolean; crlf: boolean };
export type Book = {
  sheets: readonly Sheet[]; styles: StyleTable; nextId: number; csv?: CsvDialect;
  names?: readonly Name[];
  people?: readonly Person[];
  log?: readonly Edit[];
  pkg?: Pkg; // the file it was read from (xlsx-read.ts): everything the editor doesn't change is written back from it
};
import type { Pkg } from "./xlsx-read.ts";

export let MAX_ROWS = 1_048_576, MAX_COLS = 16_384;
/** Test only: a smaller sheet (review round 9's differential test works whole columns out in full at 2,000 rows). */
export function sheetSizeForTests(rows: number, cols: number): void { MAX_ROWS = rows; MAX_COLS = cols; }
/** Whether a workbook counts its dates from 1904 (what shows them, reads typed ones and works them out must know). */
export const d1904 = (book: Book) => !!book.pkg?.date1904;
// A sheet's lists can be a million long: never spread one into a call (push(...xs), Math.max(...xs)), which runs out of
// stack past about a hundred thousand. These loop instead.
export const pushAll = <T>(to: T[], from: readonly T[]) => { for (const x of from) to.push(x); return to; };
export const maxOf = (xs: readonly number[], d = -Infinity) => { let m = d; for (const x of xs) if (x > m) m = x; return m; };
export const minOf = (xs: readonly number[], d = Infinity) => { let m = d; for (const x of xs) if (x < m) m = x; return m; };
/** Rows (or columns) a..b after n were inserted (n > 0) or deleted (n < 0) at `at`, on an axis `max` long; null when
 *  every one of them was deleted. A span that reaches the last row stays there, as Excel keeps it: B1:B1048576 is the
 *  whole column and doesn't move, B5:B1048576 becomes B6:B1048576 (never B6:B1048577), and deleting above it keeps it
 *  reaching the end. Every kind of range uses this: rules, validation, names, merges, filters, links, formulas. */
export function moveSpan(a: number, b: number, at: number, n: number, max: number): [number, number] | null {
  const last = max - 1, toEnd = b >= last;
  if (a <= 0 && toEnd) return [a, b]; // the whole column (or row) stays whole
  if (n > 0) {
    if (a >= at) a += n;
    if (b >= at) b += n;
    if (a > last) return null;
    return [a, toEnd ? last : Math.min(b, last)];
  }
  const end = at - n;
  if (a >= at && b < end) return null;
  a = a < at ? a : a < end ? at : a + n;
  b = toEnd ? last : b < at ? b : b < end ? at - 1 : b + n;
  return [a, b];
}
export const COL_W = 96, ROW_H = 24; // default sizes in px

// ── A1 names ─────────────────────────────────────────────
export function colName(c: number): string {
  let s = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
export function colIndex(name: string): number {
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
export const a1 = (r: number, c: number) => `${colName(c)}${r + 1}`;
export function parseA1(s: string): { r: number; c: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})$/.exec(s.trim());
  if (!m) return null;
  const r = Number(m[2]) - 1, c = colIndex(m[1]);
  return r < MAX_ROWS && c < MAX_COLS ? { r, c } : null;
}
export const rectA1 = (q: Rect) => (q.r1 === q.r2 && q.c1 === q.c2 ? a1(q.r1, q.c1) : `${a1(q.r1, q.c1)}:${a1(q.r2, q.c2)}`);
export function parseRect(s: string): Rect | null {
  const [a, b] = s.split(":"), p = parseA1(a ?? ""), q = b === undefined ? p : parseA1(b);
  return p && q ? norm({ r1: p.r, c1: p.c, r2: q.r, c2: q.c }) : null;
}
export const norm = (q: Rect): Rect => ({ r1: Math.min(q.r1, q.r2), c1: Math.min(q.c1, q.c2), r2: Math.max(q.r1, q.r2), c2: Math.max(q.c1, q.c2) });
export const inRect = (q: Rect, r: number, c: number) => r >= q.r1 && r <= q.r2 && c >= q.c1 && c <= q.c2;
export const overlaps = (a: Rect, b: Rect) => a.r1 <= b.r2 && a.r2 >= b.r1 && a.c1 <= b.c2 && a.c2 >= b.c1;
export const sameRect = (a: Rect, b: Rect) => a.r1 === b.r1 && a.c1 === b.c1 && a.r2 === b.r2 && a.c2 === b.c2;

// ── Cells ────────────────────────────────────────────────
const ck = (r: number) => r >> 6;
const ik = (r: number, c: number) => ((r & 63) << 14) | c;
export const getCell = (sh: Sheet, r: number, c: number): Cell | undefined => sh.chunks.get(r >> 6)?.get(((r & 63) << 14) | c);
const isBlank = (cell: Cell | undefined) => !cell || (cell.v === null && cell.f === undefined && !cell.s);

export type Editor = { get: (r: number, c: number) => Cell | undefined; set: (r: number, c: number, cell: Cell | undefined) => void; done: () => Sheet; touched: () => boolean };
/** Change many cells of a sheet and get a new Sheet back; chunks that weren't written stay shared with the old one. */
export function editor(sh: Sheet): Editor {
  let chunks: Map<number, Map<number, Cell>> | null = null;
  const own = new Set<number>();
  return {
    get: (r, c) => (chunks ?? sh.chunks).get(r >> 6)?.get(((r & 63) << 14) | c),
    set(r, c, cell) {
      // a cell's key packs its column into 14 bits: one past XFD would be the next row's A, so nothing outside is ever written
      if (!(Number.isInteger(r) && Number.isInteger(c) && r >= 0 && c >= 0 && r < MAX_ROWS && c < MAX_COLS)) throw new RangeError("That would go outside the sheet (its last cell is XFD1048576). Nothing was changed.");
      chunks ??= new Map(sh.chunks as Map<number, Map<number, Cell>>);
      const k = ck(r);
      let ch = chunks.get(k);
      if (!own.has(k)) { ch = new Map(ch); chunks.set(k, ch); own.add(k); }
      if (isBlank(cell)) ch!.delete(ik(r, c)); else ch!.set(ik(r, c), cell!);
    },
    done() {
      if (!chunks) return sh;
      for (const k of own) if (!chunks.get(k)!.size) chunks.delete(k);
      return { ...sh, chunks };
    },
    touched: () => !!chunks,
  };
}
/** Every stored cell, in no particular order. */
export function eachCell(sh: Sheet, fn: (r: number, c: number, cell: Cell) => void) {
  for (const [k, ch] of sh.chunks) { const base = k << 6; for (const [i, cell] of ch) fn(base + (i >> 14), i & 16383, cell); }
}
/** Stored cells inside a rectangle (cheap for a small rectangle in a big sheet, and for a whole column in a small one). */
export function eachIn(sh: Sheet, q: Rect, fn: (r: number, c: number, cell: Cell) => void) {
  const area = (q.r2 - q.r1 + 1) * (q.c2 - q.c1 + 1);
  if (area <= 4096) { for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) { const cell = getCell(sh, r, c); if (cell) fn(r, c, cell); } return; }
  for (const [k, ch] of sh.chunks) {
    const base = k << 6;
    if (base > q.r2 || base + 63 < q.r1) continue;
    for (const [i, cell] of ch) { const r = base + (i >> 14), c = i & 16383; if (r >= q.r1 && r <= q.r2 && c >= q.c1 && c <= q.c2) fn(r, c, cell); }
  }
}
const boundsCache = new WeakMap<object, { rows: number; cols: number; count: number }>();
/** How far the sheet's cells reach (rows and cols are counts, so 0 = empty) and how many there are. */
export function bounds(sh: Sheet): { rows: number; cols: number; count: number } {
  let b = boundsCache.get(sh.chunks);
  if (!b) {
    let rows = 0, cols = 0, count = 0;
    eachCell(sh, (r, c) => { if (r >= rows) rows = r + 1; if (c >= cols) cols = c + 1; count++; });
    boundsCache.set(sh.chunks, (b = { rows, cols, count }));
  }
  return b;
}
export const countCells = (book: Book) => book.sheets.reduce((n, sh) => n + bounds(sh).count, 0);

// ── Styles ───────────────────────────────────────────────
const styleKey = (s: Style) => JSON.stringify(Object.keys(s).sort().map((k) => [k, (s as Record<string, unknown>)[k]]));
// (black text is a font's automatic colour: a file's FF000000 reads as that, so a black made here is the same style)
function clean(s: Style): Style {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s) as [string, unknown][]) if (v !== undefined && v !== null && v !== "" && v !== 0 && v !== false && !(k === "nf" && v === "General") && !(k === "color" && v === "#000000")) out[k] = v;
  return out as Style;
}
export const newStyles = (): StyleTable => ({ list: [{}], index: new Map([["[]", 0]]) });
/** The index of a style in the book's table (added when it's new). 0 is always "no formatting". */
export function styleId(book: { styles: StyleTable }, style: Style): number {
  const s = clean(style), key = styleKey(s), t = book.styles;
  let id = t.index.get(key);
  if (id === undefined) { id = t.list.length; t.list.push(s); t.index.set(key, id); }
  return id;
}
export const styleOf = (book: { styles: StyleTable }, cell: Cell | undefined): Style => (cell?.s ? book.styles.list[cell.s] ?? {} : book.styles.list[0]);

// ── Books and sheets ─────────────────────────────────────
export const emptySheet = (id: number, name: string): Sheet => ({ id, name, chunks: new Map(), colW: new Map(), rowH: new Map(), merges: [], freeze: { rows: 0, cols: 0 }, filter: null });
export const newBook = (names: string[] = ["Sheet1"]): Book => ({ sheets: names.map((n, i) => emptySheet(i + 1, n)), styles: newStyles(), nextId: names.length + 1 });
/** How a row is hidden: 1 by a filter, 2 by hand (Hide), 0 not. Which it is goes by where the row is, as Excel reads it
 *  and as a file opened again has it (the file only says hidden): inside a filter's range, the sheet's or a table's
 *  with its buttons, a hidden row is the filter's however it came to be hidden, so SUBTOTAL(9, …) leaves it out;
 *  outside every one (a table moved away from it too) it's hidden by hand (review round 10), unless the sheet's own
 *  filter has a criterion: a sheet in Excel's filter mode reads every hidden row as the filter's, wherever it is
 *  (round 16's oracle: a row hidden by hand above the sheet's filtered range is left out of SUBTOTAL(9, …) by Excel). */
export function rowHidden(sh: Sheet, r: number): 0 | 1 | 2 {
  if (filterHidden(sh).has(r)) return 1;
  if (!sh.hideR?.has(r)) return 0;
  if (filterMode(sh)) return 1;
  return filtersOf(sh).some((f) => r > f.range.r1 && r <= f.range.r2) ? 1 : 2;
}
/** Whether the sheet is in Excel's filter mode: its own filter (autoFilter) has a criterion on a column. (A table's
 *  filter isn't known to do the same: untested against Excel.) */
export const filterMode = (sh: Sheet): boolean => !!sh.filter && Object.keys(sh.filter.cols).length > 0;
/** A filter on a sheet: its own (Excel's autoFilter) or a table's buttons (`table`: its id), as a range (header row
 *  first), its rules and what it hides (Hid, rows counted from the header row). */
export type SheetFilter = { range: Rect; cols: Record<number, Rule>; table?: number } & Hid;
/** The filters on a sheet: its own and each table's with a header row and buttons (the range they cover is the header
 *  row and the data, not a total row). */
export function filtersOf(sh: Sheet): SheetFilter[] {
  const out: SheetFilter[] = sh.filter ? [sh.filter] : [];
  for (const t of sh.tables ?? []) if (t.filter && t.header) out.push({ range: { ...t.at, r2: t.at.r2 - t.totals }, cols: t.filter, table: t.id, ...(t.hid ? { hid: t.hid } : {}), ...(t.kept ? { kept: t.kept } : {}) });
  return out;
}
const HIDDEN = new WeakMap<Sheet, ReadonlySet<number>>();
/** The rows the sheet's filters hide, each filter's own at the rows they are now (worked out once per sheet). */
export function filterHidden(sh: Sheet): ReadonlySet<number> {
  let out = HIDDEN.get(sh);
  if (!out) {
    const s = new Set<number>();
    for (const f of filtersOf(sh)) for (const o of f.hid ?? []) if (o >= 1 && f.range.r1 + o <= f.range.r2) s.add(f.range.r1 + o);
    HIDDEN.set(sh, (out = s));
  }
  return out;
}
/** A filter's own state after its rows moved: each row it hides (or kept hidden) taken from where it was (counted from
 *  `r1`, its header row then) to where `to` says it went (null: it went), counted from `range`'s header row now; what
 *  lands outside the range under the header goes. */
export function carryHid<T extends Hid>(f: T, r1: number, range: Rect, to: (r: number) => number | null): T {
  const move = (s: ReadonlySet<number> | undefined) => {
    if (!s?.size) return undefined;
    const out = new Set<number>();
    for (const o of s) { const r = to(r1 + o); if (r !== null && r > range.r1 && r <= range.r2) out.add(r - range.r1); }
    return out.size ? out : undefined;
  };
  const { hid: _h, kept: _k, ...rest } = f, hid = move(f.hid), kept = move(f.kept);
  return { ...rest, ...(hid ? { hid } : {}), ...(kept ? { kept } : {}) } as T;
}
export const withSheet = (book: Book, si: number, sh: Sheet): Book => (book.sheets[si] === sh ? book : { ...book, sheets: book.sheets.map((s, i) => (i === si ? sh : s)) });
export const sheetIndex = (book: Book, name: string) => { const n = name.toLowerCase(); return book.sheets.findIndex((s) => s.name.toLowerCase() === n); };
/** Build a sheet from rows of plain values (tests, the demo, CSV). */
export function fromRows(book: Book, si: number, rows: (Scalar | { f: string } | undefined)[][], at = { r: 0, c: 0 }): Book {
  const ed = editor(book.sheets[si]);
  rows.forEach((row, r) => row.forEach((x, c) => {
    if (x === undefined || x === null) return;
    const old = ed.get(at.r + r, at.c + c);
    ed.set(at.r + r, at.c + c, typeof x === "object" ? { v: null, f: x.f, ...(old?.s ? { s: old.s } : {}) } : { v: x, ...(old?.s ? { s: old.s } : {}) });
  }));
  return withSheet(book, si, ed.done());
}

// ── Merges ───────────────────────────────────────────────
const mergeIndex = new WeakMap<object, Map<number, Rect>>();
/** The merged block a cell belongs to, if any. */
export function mergeAt(sh: Sheet, r: number, c: number): Rect | undefined {
  if (!sh.merges.length) return undefined;
  let ix = mergeIndex.get(sh.merges);
  if (!ix) {
    ix = new Map();
    for (const m of sh.merges) if ((m.r2 - m.r1 + 1) * (m.c2 - m.c1 + 1) <= 100_000) for (let rr = m.r1; rr <= m.r2; rr++) for (let cc = m.c1; cc <= m.c2; cc++) ix.set(rr * MAX_COLS + cc, m);
    mergeIndex.set(sh.merges, ix);
  }
  return ix.get(r * MAX_COLS + c);
}
/** Grow a rectangle until it holds every merged block it touches. */
export function growToMerges(sh: Sheet, q: Rect): Rect {
  let out = q;
  for (let again = true; again;) {
    again = false;
    for (const m of sh.merges) if (overlaps(m, out) && !(m.r1 >= out.r1 && m.r2 <= out.r2 && m.c1 >= out.c1 && m.c2 <= out.c2)) {
      out = { r1: Math.min(out.r1, m.r1), c1: Math.min(out.c1, m.c1), r2: Math.max(out.r2, m.r2), c2: Math.max(out.c2, m.c2) };
      again = true;
    }
  }
  return out;
}

// ── Sizes ────────────────────────────────────────────────
export const colWidth = (sh: Sheet, c: number) => (sh.hideC?.has(c) ? 0 : sh.colW.get(c) ?? sh.dw ?? COL_W);
export const rowHeight = (sh: Sheet, r: number) => (filterHidden(sh).has(r) || sh.hideR?.has(r) ? 0 : sh.rowH.get(r) ?? sh.dh ?? ROW_H);
/** Record a change of shape for what's carried through (see Edit). */
export const logged = (book: Book, e: Edit): Book => (book.pkg ? { ...book, log: [...(book.log ?? []), e] } : book);
