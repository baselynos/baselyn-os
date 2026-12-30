// What you can do to a workbook, as plain functions: each takes a Book and returns a new, recalculated one (the old one
// is untouched, which is what undo keeps). No DOM. When something can't be done the function throws an Error whose
// message is written for the person at the keyboard; the editor shows it as a toast.
import {
  COL_W, MAX_COLS, MAX_ROWS, ROW_H, baseFont, bounds, carryHid, colWidth, eachCell, eachIn, editor, emptySheet, filterHidden, filtersOf, getCell, growToMerges, logged, mergeAt, norm, overlaps, sheetIndex, styleId, styleOf, withSheet,
  type Attrs, type Book, type Cell, type Cond, type Filter, type Hid, type Name, type Rect, type Rule, type Scalar, type Sheet, type Side, type Style,
} from "./model.ts";
import { adjustFormula, cutFormula, formulaProblem, parse, renameInFormula, sheetPrefix, shiftFormula, tidyFormula, tokens, transposeFormula, type CutMove, type Shift } from "./formula.ts";
import { exportText, formatKind, formatText, formatValue, isDateFormat, parseInput } from "./format.ts";
import { gridPx, linesPx, textPt, wrapLines } from "./textlayout.ts";
import { recalc } from "./engine.ts";
import { applied, foldText, shown } from "./filter.ts";
import { addBlocks, clearCf, mapCfFormulas, subtract } from "./cf.ts";
import { cutRanged, placeRanged, rebaseRanged } from "./ranged.ts";
import { mapDvFormulas } from "./dv.ts";
import { shiftNotes } from "./notes.ts";
import { mapDrawingFormulas, resizedDrawing, shiftDrawing } from "./drawing.ts";
import { mapChart } from "./chart.ts";
import { a1 as a1Of, d1904, inRect, moveSpan, parseRect as parseRectA1, rectA1, sameRect, type Cf, type Dv } from "./model.ts";
import { local as localName, parse as parseXml, retag, tag as xmlTag, xbool, type El as XmlEl } from "./xml.ts";
import { renameLinks, shiftLinks } from "./links.ts";
import { restyleRuns, touchesFont } from "./rich.ts";
import { mapSparks, shiftSparks, type SparkGroup } from "./spark.ts";
import { autoGrow, dataRows, filterRange, friendly, headersFixed, qualify, renameColsInSrefs, renameInSrefs, shiftTables, uniqueNames, type Table } from "./table.ts";

const done = (next: Book, prev: Book) => (next === prev ? prev : recalc(syncTables(next, prev), prev));
/** A cell copied somewhere else: a spilled value is just a value there, and an array formula spills afresh from there. */
// (a data table's own formula, fx, belongs to its place in the table: a copy or a sort takes its value only)
// The newer errors (#SPILL!, #CALC!, and this editor's #CIRC!) are a formula's to show: a cell holding one as a value of
// its own (a spilled one copied, pasted as a value) holds #VALUE!, the error a file says them as without a rich value
const NEWER_ERRORS = new Set(["#SPILL!", "#CALC!", "#CIRC!"]);
const valueOnly = (cell: Cell): Cell => (cell.e && cell.f === undefined && NEWER_ERRORS.has(String(cell.v)) && !cell.m?.includes("vm=") ? { ...cell, v: "#VALUE!" } : cell);
const plain = (cell: Cell): Cell => { if (!cell.g && !cell.a && !cell.sp && !cell.fx) return valueOnly(cell); const { g: _g, a: _a, sp: _sp, fx: _fx, ...rest } = cell; return valueOnly(rest); };
/** A sheet without values spilled by an array that's no longer there (its formula's row went, or its block was cut
 *  through and is worked out again): a spilled value is only ever its array's. */
function dropOrphans(sh: Sheet): Sheet {
  const blocks: Rect[] = [];
  let spilled = false;
  eachCell(sh, (_r, _c, cell) => { if (cell.g) spilled = true; else if (cell.a && cell.f !== undefined) { const q = parseRectA1(cell.a); if (q) blocks.push(q); } });
  if (!spilled) return sh;
  const ed = editor(sh);
  eachCell(sh, (r, c, cell) => { if (cell.g && !blocks.some((q) => inRect(q, r, c))) ed.set(r, c, cell.s ? { v: null, s: cell.s } : undefined); });
  return ed.done();
}
// ── Older arrays are whole ───────────────────────────────
// An older (Ctrl+Shift+Enter) array formula over more than one cell is one thing: an edit takes all of it or none of it
// (Excel: "You can't change part of an array"). Every write into cells checks: typing, paste and the cut's destination,
// fill, clearing contents, sort, Remove duplicates, merge, and rows or columns going in or out through one. (A dynamic
// array's spilled values aren't their cells' own: typing over one blocks the spill, as in Excel.)
const arrayCache = new WeakMap<object, Rect[]>();
/** The blocks of a sheet's older array formulas over more than one cell. */
export function arrayBlocks(sh: Sheet): Rect[] {
  let out = arrayCache.get(sh.chunks);
  if (!out) {
    out = [];
    eachCell(sh, (_r, _c, cell) => { if (cell.a && !cell.dyn && cell.f !== undefined) { const q = parseRectA1(cell.a); if (q && (q.r1 !== q.r2 || q.c1 !== q.c2)) out!.push(q); } });
    arrayCache.set(sh.chunks, out);
  }
  return out;
}
export const PART_OF_ARRAY = "You can't change part of an array.";
const within = (q: Rect, box: Rect) => q.r1 >= box.r1 && q.r2 <= box.r2 && q.c1 >= box.c1 && q.c2 <= box.c2;
/** Refuse an edit over these blocks that takes in part of an older array (one wholly inside one of them is fine; `except`: arrays that move away with it). */
export function wholeArrays(sh: Sheet, rects: readonly Rect[], except?: Rect): void {
  for (const a of arrayBlocks(sh)) if (!(except && within(a, except)) && rects.some((q) => overlaps(a, q)) && !rects.some((q) => within(a, q))) throw new Error(PART_OF_ARRAY);
}
/** A kept formula element (a data table's) after rows or columns moved: its ref and input cells (r1, r2) follow, through
 *  the formula mover; one whose cells were deleted is let go (its value stays). */
function shiftKept(fx: string, home: string, op: Shift): string | undefined {
  const el = parseXml(fx), set: Record<string, string> = {};
  for (const k of ["ref", "r1", "r2"]) {
    if (el.a[k] === undefined) continue;
    const f = adjustFormula(el.a[k], home, op);
    if (/#REF!/.test(f)) return undefined;
    set[k] = f;
  }
  return retag(fx, el, set);
}
/** A filter's own XML (see Filter.x) moved with the rows or columns: its range, and with columns each filterColumn's
 *  place in it (one whose column was deleted goes); a sort record whose range moved out of the sheet goes too. */
function shiftFilterXml(x: string, was: Rect, now: Rect, axis: "row" | "col", at: number, n: number): string {
  const root = parseXml(x), edits: [number, number, string][] = [[root.s, root.i, startTag(root, { ref: rectA1(now) })]];
  for (const k of root.k) {
    const ln = localName(k.n);
    if (ln === "filterColumn" && axis === "col") {
      const c = was.c1 + Number(k.a.colId ?? 0), m = moveSpan(c, c, at, n, MAX_COLS);
      edits.push([k.s, m ? k.i : k.e, m ? startTag(k, { colId: String(m[0] - now.c1) }) : ""]);
    } else if (ln === "sortState") {
      const refs = [k, ...k.k].map((e) => [e, e.a.ref ? parseRectA1(e.a.ref.replace(/\$/g, "")) : null] as const);
      const moved = refs.map(([e, q]) => [e, q ? moveRect(q, axis, at, n) : null] as const);
      if (refs.some(([, q], i) => q && !moved[i][1])) { edits.push([k.s, k.e, ""]); continue; }
      for (const [e, q] of moved) if (q) edits.push([e.s, e.i, startTag(e, { ref: rectA1(q) })]);
    }
  }
  let out = x;
  for (const [s, e, t] of edits.sort((p, q) => q[0] - p[0])) out = out.slice(0, s) + t + out.slice(e);
  return out;
}
/** An element's start tag with attributes changed in place (self-closing kept as such). */
function startTag(el: XmlEl, set: Record<string, string>): string {
  const head = xmlTag(el.n, { ...el.a, ...set });
  return el.i === el.e ? head : head.slice(0, -2) + ">";
}
const keepStyle = (cell: Cell | undefined): Cell | undefined => (cell?.s ? { v: null, s: cell.s } : undefined);

// ── Typing into a cell ───────────────────────────────────
const DATE_FN: Record<string, string> = { TODAY: "m/d/yyyy", DATE: "m/d/yyyy", EDATE: "m/d/yyyy", EOMONTH: "m/d/yyyy", DATEVALUE: "m/d/yyyy", WORKDAY: "m/d/yyyy", NOW: "m/d/yyyy h:mm", TIME: "h:mm AM/PM", TIMEVALUE: "h:mm AM/PM" };
const LIKE_ITS_CELLS = new Set(["SUM", "AVERAGE", "MIN", "MAX", "MEDIAN", "SUMIF", "SUMIFS", "AVERAGEIF", "AVERAGEIFS", "MAXIFS", "MINIFS", "SUBTOTAL", "ROUND", "ROUNDUP", "ROUNDDOWN", "ABS"]);
/** The format a new formula's cell takes when it has none: a date for =TODAY(), and for a total, the format of what it totals. */
function formulaFormat(book: Book, f: string, look?: (r: number, c: number) => Cell | undefined): string | undefined {
  const p = parse(f), ast = p.ast;
  if (!ast) return undefined;
  if (ast.t === "fn" && DATE_FN[ast.name]) return DATE_FN[ast.name];
  const sum = ast.t === "bin" && (ast.op === "+" || ast.op === "-");
  if (!look || !(ast.t === "ref" || sum || (ast.t === "fn" && LIKE_ITS_CELLS.has(ast.name)))) return undefined;
  for (const ref of p.refs) {
    const nf = ref.sheet === undefined ? styleOf(book, look(ref.r1, ref.c1)).nf : undefined;
    if (nf && nf !== "@") return sum && isDateFormat(nf) ? undefined : nf; // a date minus a date is a number of days
  }
  return undefined;
}
/** The cell that typing `text` makes: "=…" a formula, "'…" text as typed, otherwise a number / date / percent when it reads as one. */
export function cellFromInput(book: Book, old: Cell | undefined, text: string, look?: (r: number, c: number) => Cell | undefined): Cell | undefined {
  const style = styleOf(book, old), s = old?.s ? { s: old.s } : {};
  if (text === "") return keepStyle(old);
  if (style.nf === "@") return { v: text, ...s };
  if (text.startsWith("=") && text.length > 1) {
    const f = tidyFormula(text.slice(1)), nf = style.nf ? undefined : formulaFormat(book, f, look);
    // not a formula Excel can read (it won't parse, a function has too few or too many values, too long, too deep):
    // kept as the text it is, so the file stays sound (Excel calls a file holding one damaged)
    if (formulaProblem(f)) return { v: text, ...s };
    return { v: null, f, dyn: 1, ...(nf ? { s: styleId(book, { ...style, nf }) } : s) }; // typed here: Excel 365's dynamic arrays (a block spills)
  }
  if (text.startsWith("'")) return { v: text.slice(1), ...s };
  const p = parseInput(text, d1904(book));
  if (typeof p.v === "number" && !p.nf && formatKind(style.nf) === "percent") return { v: p.v / 100, ...s }; // 5 in a percent cell is 5%
  return { v: p.v, ...(p.nf && !style.nf ? { s: styleId(book, { ...style, nf: p.nf }) } : s) };
}
/** What the formula bar shows for a cell, and what editing it starts from. */
export function inputText(book: Book, cell: Cell | undefined, at?: { sh: Sheet; r: number; c: number }): string {
  if (!cell) return "";
  if (cell.f !== undefined) return `=${at ? friendly(at.sh, at.r, at.c, cell.f) : cell.f}`; // in a table: [@Qty], as Excel shows it
  if (cell.v === null) return "";
  if (typeof cell.v === "string") return /^=/.test(cell.v) || (styleOf(book, cell).nf !== "@" && parseInput(cell.v, d1904(book)).v !== cell.v) ? `'${cell.v}` : cell.v;
  const nf = styleOf(book, cell).nf;
  if (typeof cell.v === "number" && formatKind(nf) === "percent") return `${Number((cell.v * 100).toPrecision(15))}%`;
  return typeof cell.v === "number" && isDateFormat(nf) ? exportText(cell.v, nf, d1904(book)) : exportText(cell.v, undefined);
}
export type Entry = { r: number; c: number; text: string };
export function setInputs(book: Book, si: number, entries: Entry[]): Book {
  const sh = book.sheets[si], ed = editor(sh);
  if (arrayBlocks(sh).length) wholeArrays(sh, entries.length > 1 ? [entries.reduce((q, e) => ({ r1: Math.min(q.r1, e.r), c1: Math.min(q.c1, e.c), r2: Math.max(q.r2, e.r), c2: Math.max(q.c2, e.c) }), { r1: entries[0].r, c1: entries[0].c, r2: entries[0].r, c2: entries[0].c })] : entries.map((e) => ({ r1: e.r, c1: e.c, r2: e.r, c2: e.c })));
  const colS = sh.colS;
  for (const e of entries) {
    let cell = cellFromInput(book, ed.get(e.r, e.c) ?? (colS?.has(e.c) ? { v: null, s: colS.get(e.c) } : undefined), e.text, ed.get);
    if (cell?.f?.includes("[")) cell = { ...cell, f: qualify(book, sh, e.r, e.c, cell.f) }; // table references written in full
    ed.set(e.r, e.c, cell);
  }
  return done(withSheet(book, si, autoGrow(ed.done(), sh, entries)), book);
}
export const setInput = (book: Book, si: number, r: number, c: number, text: string) => setInputs(book, si, [{ r, c, text }]);
export function setValue(book: Book, si: number, r: number, c: number, v: Scalar): Book {
  wholeArrays(book.sheets[si], [{ r1: r, c1: c, r2: r, c2: c }]);
  const ed = editor(book.sheets[si]), old = ed.get(r, c);
  ed.set(r, c, { v, ...(old?.s ? { s: old.s } : {}) });
  return done(withSheet(book, si, ed.done()), book);
}
/** Empty cells: "values" keeps their formatting, "format" keeps their values, "all" leaves nothing. */
export function clear(book: Book, si: number, rects: Rect[], what: "values" | "format" | "all" = "values"): Book {
  const sh = book.sheets[si], ed = editor(sh);
  if (what !== "format") wholeArrays(sh, rects.map((q) => reach(sh, q))); // (formats may go on part of one, as in Excel)
  for (const q of rects) eachIn(sh, q, (r, c, cell) => {
    if (cell.g && what !== "format") return; // a value an array spilled is the array's: clearing it does nothing, as in Excel
    if (what === "all") ed.set(r, c, undefined);
    else if (what === "values") ed.set(r, c, keepStyle(cell));
    else if (cell.s) { const { s: _s, ...rest } = cell; ed.set(r, c, rest); } // rich text keeps its runs' own fonts: Excel's Clear Formats does too
  });
  return done(withSheet(book, si, ed.done()), book);
}

// ── Formatting ───────────────────────────────────────────
/** A selection that runs to the end of the sheet (a whole row or column) is formatted as far as the sheet's cells go. */
export function reach(sh: Sheet, q: Rect): Rect {
  const b = bounds(sh);
  return { r1: q.r1, c1: q.c1, r2: q.r2 >= MAX_ROWS - 1 ? Math.max(b.rows, 200, q.r1 + 1) - 1 : q.r2, c2: q.c2 >= MAX_COLS - 1 ? Math.max(b.cols, 26, q.c1 + 1) - 1 : q.c2 };
}
function restyle(book: Book, si: number, rects: Rect[], change: (s: Style, r: number, c: number, q: Rect) => Style, columns = false, runs?: Partial<Style>): Book {
  const sh = book.sheets[si], ed = editor(sh);
  let colS = sh.colS;
  for (const raw of rects) {
    const q = reach(sh, raw);
    if (columns && raw.r1 === 0 && raw.r2 >= MAX_ROWS - 1 && raw.c2 - raw.c1 < 1000) { // a whole column: cells typed there later take it too
      const next = new Map(colS);
      for (let c = raw.c1; c <= raw.c2; c++) { const id = styleId(book, change(book.styles.list[next.get(c) ?? 0] ?? {}, 0, c, q)); if (id) next.set(c, id); else next.delete(c); }
      colS = next;
    }
    for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) {
      const cell = ed.get(r, c), s = styleId(book, change(styleOf(book, cell), r, c, q));
      // a font change on rich text goes onto each run too (what made the runs differ stays), as in Excel
      const rx = runs && cell && (cell.si !== undefined || cell.rx) ? restyleRuns(book, cell, runs) : undefined;
      if (s === (cell?.s ?? 0) && rx === undefined) continue;
      const { s: _s, ...rest0 } = cell ?? { v: null }, rest = rx !== undefined ? { ...rest0, rx } : rest0;
      ed.set(r, c, s ? { ...rest, s } : rest);
    }
  }
  const out = ed.done();
  return done(withSheet(book, si, colS === sh.colS ? out : { ...out, colS }), book);
}
/** Set (or, with undefined, remove) style properties on every cell of the rectangles. A family or size that's the
 *  workbook's own (its font 0, BaseFont) is the same as none, so a style says only what differs from it. */
export const format = (book: Book, si: number, rects: Rect[], patch: Partial<Style>) => { const p = ownFont(book, patch); return restyle(book, si, rects, (s) => ({ ...s, ...p }), true, touchesFont(p) ? p : undefined); };
function ownFont(book: Book, patch: Partial<Style>): Partial<Style> {
  const base = baseFont(book);
  let p = patch;
  if (p.font !== undefined && p.font.toLowerCase() === base.name.toLowerCase()) p = { ...p, font: undefined };
  if (p.size !== undefined && p.size === base.size) p = { ...p, size: undefined };
  return p;
}
/** How tall a row is for its biggest font, as Excel fits one (about 1.3 times the size in points, to a whole pixel:
 *  15 points for 11, 26.25 for 20). */
export const fitPx = (size: number) => linesPx(1, size);
/** How wide a cell's words are in the grid's pixels: `measure` from the editor (the grid's own font), else an estimate
 *  from Calibri's widths at the grid's size. */
export type Measure = (text: string, st: Style) => number;
const estimate = (book: Book): Measure => { const base = baseFont(book); return (t, st) => textPt(t, st.font ?? base.name, !!st.b, gridPx(st.size ?? base.size)); };
/** Rows fitted to what's in them (Excel's autofit): a row whose height wasn't set by hand is as tall as its biggest
 *  font needs, and its wrapped text's lines (textlayout.ts, the same lines the grid and the PDF draw), and back to the
 *  sheet's own height when nothing in it needs more. A row whose height was set by hand (customHeight, or set here)
 *  stays as it is. */
export function fitRows(book: Book, si: number, rows: Iterable<number>, measure: Measure = estimate(book)): Book {
  const sh = book.sheets[si], base = baseFont(book), dh = sh.dh ?? ROW_H, seen = new Set<number>(), dates = d1904(book);
  // a cell nothing is in yet takes its column's format (Excel's "format the column"): a whole column made 24 points
  // fits every row picked, cells or not (gate review: only the rows with cells were fitted)
  const colSizes = [...(sh.colS ?? [])].map(([c, id]) => [c, book.styles.list[id]?.size ?? base.size] as const).filter(([, z]) => z > base.size);
  let rowH: Map<number, number> | null = null, rowA: Map<number, Attrs> | null = null;
  for (const r of rows) {
    if (seen.has(r) || seen.size >= 20_000) continue;
    seen.add(r);
    const a = sh.rowA?.get(r);
    if (a ? xbool(a.customHeight) : sh.rowH.has(r)) continue; // set by hand
    let px = linesPx(1, base.size);
    for (const [c, z] of colSizes) if (!getCell(sh, r, c)) px = Math.max(px, linesPx(1, z));
    eachIn(sh, { r1: r, c1: 0, r2: r, c2: MAX_COLS - 1 }, (_r, c, cell) => {
      const st = styleOf(book, cell), size = st.size ?? base.size, m = sh.merges.length ? mergeAt(sh, r, c) : undefined;
      let lines = 1;
      if (st.wrap && cell.v !== null && !(m && m.r2 > m.r1)) {
        const width = (m ? Array.from({ length: m.c2 - m.c1 + 1 }, (_, i) => colWidth(sh, m.c1 + i)).reduce((x, y) => x + y, 0) : colWidth(sh, c)) - 10 - (st.ind ?? 0) * 9;
        lines = wrapLines(formatValue(cell.v, st.nf, dates).text, Math.max(1, width), true, (t) => measure(t, st)).length;
      }
      px = Math.max(px, linesPx(lines, size));
    });
    const now = sh.rowH.get(r), need = px > dh ? px : undefined;
    if (need === now) continue;
    rowH ??= new Map(sh.rowH);
    if (need === undefined) rowH.delete(r); else rowH.set(r, need);
    if (!a) (rowA ??= new Map(sh.rowA ?? [])).set(r, {}); // (its height follows what's in it: no customHeight)
  }
  if (!rowH) return book;
  return withSheet(book, si, sized(sh, { ...sh, rowH, ...(rowA ? { rowA } : {}) }));
}

/** Format Painter, as Excel's: the formats of block `from` (on sheet `fsi`) onto `to` (on sheet `si`). Every cell
 *  takes the format of the cell in the same place of `from`, the block repeated across `to`; a single cell, or a block
 *  smaller than `from` either way, grows to `from`'s size from its top-left. The merges and conditional formats inside
 *  `from` come along (what `to` had of either goes), each rule's formulas read from their cells as a copy's do; whole
 *  columns bring their widths and column formats, whole rows their heights. Values, formulas, validation, notes and
 *  links stay where they are. Returns the book and the block painted. */
export function paintFormats(book: Book, fsi: number, from: Rect, si: number, to: Rect): { book: Book; at: Rect } {
  const S = book.sheets[fsi], T = book.sheets[si], bS = bounds(S), bT = bounds(T);
  const cols = from.r1 === 0 && from.r2 >= MAX_ROWS - 1, rows = from.c1 === 0 && from.c2 >= MAX_COLS - 1;
  const toCols = to.r1 === 0 && to.r2 >= MAX_ROWS - 1, toRows = to.c1 === 0 && to.c2 >= MAX_COLS - 1;
  // whole columns (rows) as far down (across) as either sheet holds anything
  const Q: Rect = { r1: from.r1, c1: from.c1, r2: cols ? Math.max(bS.rows, bT.rows, 1) - 1 : from.r2, c2: rows ? Math.max(bS.cols, bT.cols, 1) - 1 : from.c2 };
  const H = Q.r2 - Q.r1 + 1, W = Q.c2 - Q.c1 + 1;
  const r1 = cols ? Q.r1 : to.r1, c1 = rows ? Q.c1 : to.c1;
  const h = cols ? H : Math.max(H, toCols ? Math.max(bT.rows, 1) - r1 : to.r2 - to.r1 + 1), w = rows ? W : Math.max(W, toRows ? Math.max(bT.cols, 1) - c1 : to.c2 - to.c1 + 1);
  const D: Rect = { r1, c1, r2: r1 + h - 1, c2: c1 + w - 1 };
  if (D.r2 >= MAX_ROWS || D.c2 >= MAX_COLS) throw new Error("That doesn't fit: it would run past the edge of the sheet.");
  if (h * w > 4_000_000) throw new Error("That's too many cells to paint at once. Pick a smaller block.");
  if (fsi === si && D.r1 === Q.r1 && D.c1 === Q.c1 && D.r2 === Q.r2 && D.c2 === Q.c2) return { book, at: D };
  // the merges inside the block, repeated where they fit (what was merged there goes). Painting is formats only: the
  // values under a painted merge stay in their cells, hidden under it, as Excel keeps them (gate review: B2's value
  // was cleared)
  const inQ = (m: Rect) => m.r1 >= Q.r1 && m.r2 <= Q.r2 && m.c1 >= Q.c1 && m.c2 <= Q.c2;
  const own = S.merges.filter(inQ), added: Rect[] = [];
  for (let ti = 0; ti * H < h; ti++) for (let tj = 0; tj * W < w; tj++) for (const m of own) {
    const dr = D.r1 - Q.r1 + ti * H, dc = D.c1 - Q.c1 + tj * W, q = { r1: m.r1 + dr, c1: m.c1 + dc, r2: m.r2 + dr, c2: m.c2 + dc };
    if (q.r2 <= D.r2 && q.c2 <= D.c2) added.push(q);
  }
  if (added.some((q) => T.tables?.some((t) => overlaps(t.at, q)))) throw new Error("Cells in a table can't be merged (Excel doesn't allow it either).");
  wholeArrays(T, added);
  // every cell's format: the cell's own, or its column's when the source has no cell there
  const ed = editor(T), styleAt = (r: number, c: number) => { const cell = getCell(S, r, c); return cell ? cell.s ?? 0 : S.colS?.get(c) ?? 0; };
  for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) {
    const s = styleAt(Q.r1 + (i % H), Q.c1 + (j % W)), rr = D.r1 + i, cc = D.c1 + j, cell = ed.get(rr, cc);
    if ((cell?.s ?? 0) === s) continue;
    const { s: _s, ...rest } = cell ?? { v: null };
    ed.set(rr, cc, s ? { ...rest, s } : rest);
  }
  let next: Sheet = { ...ed.done(), merges: [...T.merges.filter((m) => !overlaps(m, D)), ...added] };
  if (cols) { // whole columns: their widths and column formats
    const cw = new Map(T.colW), cs = new Map(T.colS ?? []);
    for (let j = 0; j < w; j++) {
      // (a column at its sheet's default width brings that width to a sheet whose default is another: review round 17)
      const from1 = Q.c1 + (j % W), at = D.c1 + j, sw = S.dw ?? COL_W, wv = S.colW.get(from1) ?? (sw !== (T.dw ?? COL_W) ? sw : undefined), sv = S.colS?.get(from1);
      if (wv === undefined) cw.delete(at); else cw.set(at, wv);
      if (sv) cs.set(at, sv); else cs.delete(at);
    }
    next = { ...next, colW: cw, colS: cs.size ? cs : undefined, ...defaultWidths(next, Array.from({ length: w }, (_, j) => D.c1 + j).filter((c) => !cw.has(c))) };
  }
  if (rows) { // whole rows: their heights
    const rh = new Map(T.rowH);
    const sh0 = S.dh ?? ROW_H;
    for (let i = 0; i < h; i++) { const hv = S.rowH.get(Q.r1 + (i % H)) ?? (sh0 !== (T.dh ?? ROW_H) ? sh0 : undefined); if (hv === undefined) rh.delete(D.r1 + i); else rh.set(D.r1 + i, hv); }
    next = { ...next, rowH: rh };
  }
  // conditional formats: each rule's part inside the block, repeated tile by tile (a part as tall or as wide as the block
  // is one range down or across all of `to`), its formulas written for its first cell as a copy's are; whole columns
  // (rows) are whole for the rules, however far the cells go (review round 17)
  const whole = (q: Rect): Rect => ({ ...q, ...(cols ? { r1: 0, r2: MAX_ROWS - 1 } : {}), ...(rows ? { c1: 0, c2: MAX_COLS - 1 } : {}) });
  const QC = whole(Q), DC = whole(D), HC = QC.r2 - QC.r1 + 1, WC = QC.c2 - QC.c1 + 1, hC = DC.r2 - DC.r1 + 1, wC = DC.c2 - DC.c1 + 1;
  let out = clearCf(withSheet(book, si, sized(T, next)), si, [DC]);
  const copies: Cf[] = [];
  let pieces = 0;
  for (const b of S.cf ?? []) {
    if (b.pivot) continue;
    const place = (q0: Rect) => {
      const part = { r1: Math.max(q0.r1, QC.r1), c1: Math.max(q0.c1, QC.c1), r2: Math.min(q0.r2, QC.r2), c2: Math.min(q0.c2, QC.c2) };
      if (part.r1 > part.r2 || part.c1 > part.c2) return [];
      const spans = (lo: number, hi: number, n: number, N: number, start: number, end: number): [number, number][] => {
        if (lo === 0 && hi === n - 1) return [[start, end]];
        const out: [number, number][] = [];
        for (let k = 0; start + k * n + lo <= end; k++) out.push([start + k * n + lo, Math.min(start + k * n + hi, end)]);
        return out;
      };
      const rs = spans(part.r1 - QC.r1, part.r2 - QC.r1, HC, hC, DC.r1, DC.r2), cs = spans(part.c1 - QC.c1, part.c2 - QC.c1, WC, wC, DC.c1, DC.c2);
      pieces += rs.length * cs.length;
      if (pieces > 10_000) throw new Error("That would make too many copies of the conditional formats. Paint a smaller block.");
      return rs.flatMap(([a, z]) => cs.map(([x, y]) => ({ q: { r1: a, c1: x, r2: z, c2: y }, e: [0, 0] as const })));
    };
    // (to another sheet the copies are checked first, in their own order, as Excel's new rules are)
    // (a rule placed just where it was is its own copy on another sheet: review round 17)
    for (const c of placeRanged(b, place, (x, fn) => mapCfFormulas([x], fn)![0])) if ((c !== b || fsi !== si) && c.ranges.length) copies.push(fsi === si ? c : { ...c, rules: c.rules.map((r) => ({ ...r, pri: r.pri - 1e6 })) });
  }
  out = addBlocks(out, si, copies);
  return { book: done(out, book), at: D };
}
export type BorderMode = "all" | "outer" | "bottom" | "top" | "none";
export function borders(book: Book, si: number, rects: Rect[], mode: BorderMode, side: Side = { s: "thin" }): Book {
  let out = restyle(book, si, rects, (s, r, c, q) => {
    if (mode === "none") { const { bt: _1, br: _2, bb: _3, bl: _4, ...rest } = s; return rest; }
    if (mode === "all") return { ...s, bt: side, br: side, bb: side, bl: side };
    const edge: Partial<Style> = {};
    if ((mode === "outer" || mode === "top") && r === q.r1) edge.bt = side;
    if ((mode === "outer" || mode === "bottom") && r === q.r2) edge.bb = side;
    if (mode === "outer" && c === q.c1) edge.bl = side;
    if (mode === "outer" && c === q.c2) edge.br = side;
    return { ...s, ...edge };
  });
  if (mode === "none") { // a neighbour's border on the shared edge is the same line on screen
    const sh = out.sheets[si], ed = editor(sh);
    const drop = (r: number, c: number, key: "bt" | "br" | "bb" | "bl") => {
      const cell = r >= 0 && c >= 0 ? ed.get(r, c) : undefined, st = styleOf(out, cell);
      if (!cell || !st[key]) return;
      const { [key]: _k, ...rest } = st, s = styleId(out, rest), { s: _s, ...bare } = cell;
      ed.set(r, c, s ? { ...bare, s } : bare);
    };
    for (const raw of rects) {
      const q = reach(sh, raw);
      for (let c = q.c1; c <= q.c2; c++) { drop(q.r1 - 1, c, "bb"); drop(q.r2 + 1, c, "bt"); }
      for (let r = q.r1; r <= q.r2; r++) { drop(r, q.c1 - 1, "br"); drop(r, q.c2 + 1, "bl"); }
    }
    out = withSheet(out, si, ed.done());
  }
  return out;
}

// ── Fill ─────────────────────────────────────────────────
type Gen = (k: number) => Cell | undefined; // k = 0, 1, 2… past the end of the source; -1, -2… before its start
function series(book: Book, src: (Cell | undefined)[], copyOnly: boolean, shift: (cell: Cell, from: number, k: number) => Cell): Gen {
  const n = src.length, pos = (k: number) => (k >= 0 ? k % n : ((k % n) + n) % n), from = (k: number) => (k >= 0 ? n + k : k);
  const copy: Gen = (k) => { const cell = src[pos(k)]; return cell ? shift(cell, pos(k), from(k)) : undefined; };
  if (copyOnly || src.some((c) => c?.f !== undefined)) return copy;
  const step = (xs: number[]) => { if (xs.length < 2) return null; const d = (xs[xs.length - 1] - xs[0]) / (xs.length - 1); return xs.every((x, i) => Math.abs(x - (xs[0] + i * d)) < 1e-9 * Math.max(1, Math.abs(x))) ? d : null; };
  const at = (k: number, first: number, last: number, d: number) => Number((k >= 0 ? last + d * (k + 1) : first + d * k).toPrecision(15));
  if (src.every((c) => typeof c?.v === "number")) {
    const xs = src.map((c) => c!.v as number), d = n === 1 ? (isDateFormat(styleOf(book, src[0]).nf) ? 1 : null) : step(xs);
    if (d === null) return copy;
    return (k) => ({ ...src[pos(k)]!, v: at(k, xs[0], xs[n - 1], d) });
  }
  const parts = src.map((c) => (typeof c?.v === "string" ? /^(.*?)(\d+)$/.exec(c.v) : null));
  if (parts.every((p) => p && p[1] === parts[0]![1])) { // "Week 1", "Week 2" → "Week 3"
    const xs = parts.map((p) => Number(p![2])), d = n === 1 ? 1 : step(xs), width = parts[n - 1]![2].startsWith("0") ? parts[n - 1]![2].length : 0;
    if (d === null || !Number.isInteger(d)) return copy;
    return (k) => { const v = at(k, xs[0], xs[n - 1], d); return v < 0 ? copy(k) : { ...src[pos(k)]!, v: parts[0]![1] + String(v).padStart(width, "0") }; };
  }
  return copy;
}
/** Extend `src` to fill `dest` (which contains it and reaches past it in one direction). Two numbers set a step; formulas shift. */
export function fill(book: Book, si: number, src: Rect, dest: Rect, copyOnly = false): Book {
  const sh = book.sheets[si], ed = editor(sh);
  wholeArrays(sh, [dest]);
  const vertical = dest.r1 < src.r1 || dest.r2 > src.r2;
  if (!vertical && !(dest.c1 < src.c1 || dest.c2 > src.c2)) return book;
  const lines = vertical ? src.c2 - src.c1 + 1 : src.r2 - src.r1 + 1, len = vertical ? src.r2 - src.r1 + 1 : src.c2 - src.c1 + 1;
  for (let i = 0; i < lines; i++) {
    const cells = Array.from({ length: len }, (_, j) => (vertical ? getCell(sh, src.r1 + j, src.c1 + i) : getCell(sh, src.r1 + i, src.c1 + j)));
    const gen = series(book, cells, copyOnly, (cell, from, to) => (cell.f === undefined ? cell : { ...cell, v: null, f: vertical ? shiftFormula(cell.f, to - from, 0) : shiftFormula(cell.f, 0, to - from) }));
    const put = (k: number) => { const cell = gen(k); if (vertical) ed.set(k >= 0 ? src.r2 + 1 + k : src.r1 + k, src.c1 + i, cell && plain({ ...cell })); else ed.set(src.r1 + i, k >= 0 ? src.c2 + 1 + k : src.c1 + k, cell && plain({ ...cell })); };
    const after = vertical ? dest.r2 - src.r2 : dest.c2 - src.c2, before = vertical ? src.r1 - dest.r1 : src.c1 - dest.c1;
    for (let k = 0; k < after; k++) put(k);
    for (let k = 1; k <= before; k++) put(-k);
  }
  return done(withSheet(book, si, ed.done()), book);
}
/** ⌘D: copy the top row of the selection down through it (one row selected: from the row above). */
export function fillDown(book: Book, si: number, q: Rect): Book {
  if (q.r1 === q.r2) return q.r1 === 0 ? book : fill(book, si, { ...q, r1: q.r1 - 1, r2: q.r1 - 1 }, { ...q, r1: q.r1 - 1 }, true);
  return fill(book, si, { ...q, r2: q.r1 }, q, true);
}
/** ⌘R: copy the left column of the selection right through it (one column selected: from the column to its left). */
export function fillRight(book: Book, si: number, q: Rect): Book {
  if (q.c1 === q.c2) return q.c1 === 0 ? book : fill(book, si, { ...q, c1: q.c1 - 1, c2: q.c1 - 1 }, { ...q, c1: q.c1 - 1 }, true);
  return fill(book, si, { ...q, c2: q.c1 }, q, true);
}

/** Where a double-click on the fill handle fills the block picked to (Excel's): down as far as the data beside it
 *  goes, the column to its left (else the one to its right) read from the row under the block until its first empty
 *  cell, stopping before a cell of the filled columns that holds something already. Null: nothing beside it to follow. */
export function fillEnd(sh: Sheet, q: Rect): Rect | null {
  const filled = (r: number, c: number) => { const x = getCell(sh, r, c); return !!x && (x.v !== null || x.f !== undefined); };
  const side = q.c1 > 0 && filled(q.r2 + 1, q.c1 - 1) ? q.c1 - 1 : q.c2 < MAX_COLS - 1 && filled(q.r2 + 1, q.c2 + 1) ? q.c2 + 1 : -1;
  if (side < 0 || q.r2 >= MAX_ROWS - 1) return null;
  let r = q.r2;
  while (r + 1 < MAX_ROWS && filled(r + 1, side) && !Array.from({ length: q.c2 - q.c1 + 1 }, (_, k) => q.c1 + k).some((c) => filled(r + 1, c))) r++;
  return r > q.r2 ? { ...q, r2: r } : null;
}
/** Ctrl+Enter (⌘↩ on a Mac): what's typed goes into every cell picked, as Excel's does: a value as it is, a formula
 *  with its relative references moved for each cell from the cell it was typed in (`at`), but in a cell formatted as
 *  Text, which takes what's typed as it is; a merged block's cells but its first are left alone. */
export function fillWith(book: Book, si: number, rect: Rect, at: { r: number; c: number }, text: string): Book {
  const sh = book.sheets[si], q = reach(sh, rect), n = (q.r2 - q.r1 + 1) * (q.c2 - q.c1 + 1);
  if (n > 100_000) throw new Error("That's more cells than Ctrl+Enter fills at once (100,000). Pick a smaller block.");
  const entries: Entry[] = [], formula = text.startsWith("=") && text.length > 1;
  for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) {
    const m = mergeAt(sh, r, c);
    if (m && (m.r1 !== r || m.c1 !== c)) continue;
    const asText = formula && styleOf(book, getCell(sh, r, c) ?? (sh.colS?.has(c) ? { v: null, s: sh.colS.get(c) } : undefined)).nf === "@";
    entries.push({ r, c, text: formula && !asText && (r !== at.r || c !== at.c) ? `=${shiftFormula(text.slice(1), r - at.r, c - at.c)}` : text });
  }
  return setInputs(book, si, entries);
}
/** F4 while a formula is typed: the reference at the cursor, or just before it, takes the next of Excel's four kinds,
 *  A1 → $A$1 → A$1 → $A1 → A1 (every cell of a range alike; a whole column or row between A:A and $A:$A). The new
 *  text and where the cursor goes (the reference's end); null when there's no reference there. */
export function cycleRef(text: string, caret: number): { text: string; caret: number } | null {
  if (!text.startsWith("=")) return null;
  let pos = 1, hit: { s: number; e: number; t: string } | null = null;
  for (const t of tokens(text.slice(1))) {
    const s = pos, e = pos + t.s.length;
    pos = e;
    if (t.k === "ref" && s < caret && caret <= e) hit = { s, e, t: t.s };
    else if (t.k === "ref" && s === caret && !hit) hit = { s, e, t: t.s };
  }
  if (!hit) return null;
  const bang = hit.t.lastIndexOf("!"), pre = hit.t.slice(0, bang + 1), ref = hit.t.slice(bang + 1);
  const CELL = /(\$?)([A-Za-z]{1,3})(\$?)(\d+)/g, first = /(\$?)[A-Za-z]{1,3}(\$?)\d+/.exec(ref);
  let out: string;
  if (first) {
    const now = first[1] && first[2] ? 1 : !first[1] && first[2] ? 2 : first[1] && !first[2] ? 3 : 0, next = (now + 1) % 4;
    const col = next === 1 || next === 3, row = next === 1 || next === 2;
    out = ref.replace(CELL, (_m, _a, c: string, _b, r: string) => `${col ? "$" : ""}${c}${row ? "$" : ""}${r}`);
  } else { // a whole column (A:A) or row (1:1)
    const abs = ref.startsWith("$");
    out = ref.split(":").map((x) => (abs ? x.replace(/^\$/, "") : `$${x}`)).join(":");
  }
  const t2 = `${text.slice(0, hit.s)}${pre}${out}${text.slice(hit.e)}`;
  return { text: t2, caret: hit.s + pre.length + out.length };
}

// ── Rows and columns ─────────────────────────────────────
function moveKeys<T>(m: ReadonlyMap<number, T>, at: number, n: number): Map<number, T> {
  const out = new Map<number, T>();
  for (const [k, v] of m) { if (k < at) out.set(k, v); else if (n > 0) out.set(k + n, v); else if (k >= at - n) out.set(k + n, v); }
  return out;
}
function moveRect(q: Rect, axis: "row" | "col", at: number, n: number): Rect | null {
  const s = moveSpan(axis === "row" ? q.r1 : q.c1, axis === "row" ? q.r2 : q.c2, at, n, axis === "row" ? MAX_ROWS : MAX_COLS);
  if (!s) return null;
  return axis === "row" ? { ...q, r1: s[0], r2: s[1] } : { ...q, c1: s[0], c2: s[1] };
}
/** Insert (n > 0) or delete (n < 0) rows or columns at `at`. Formulas everywhere follow; what pointed at a deleted cell becomes #REF!. */
export function shiftCells(book: Book, si: number, axis: "row" | "col", at: number, n: number): Book {
  if (!n) return book;
  const at0 = at;
  const sh = book.sheets[si], op: Shift = { sheet: sh.name, axis, at, n }, max = axis === "row" ? MAX_ROWS : MAX_COLS;
  if (axis === "row" && n < 0) for (const t of sh.tables ?? []) { // as in Excel: a table keeps its header row and one row of data
    const end = at - n, whole = at <= t.at.r1 && end > t.at.r2, d = dataRows(t);
    if (whole) continue;
    if (t.header && t.at.r1 >= at && t.at.r1 < end) throw new Error(`That would delete the header row of the table ${t.name}. Delete the whole table, or convert it to a range first.`);
    if (d.r1 >= at && d.r2 < end) throw new Error(`The table ${t.name} needs at least one row of data. Delete the whole table instead.`);
  }
  // rows or columns going in through an older array, or out of part of one, would break it
  for (const q of arrayBlocks(sh)) {
    const lo = axis === "row" ? q.r1 : q.c1, hi = axis === "row" ? q.r2 : q.c2;
    if (n > 0 ? at > lo && at <= hi : at <= hi && at - n - 1 >= lo && !(at <= lo && at - n - 1 >= hi)) throw new Error(PART_OF_ARRAY);
  }
  const b = bounds(sh);
  if (n > 0 && (axis === "row" ? b.rows : b.cols) + n > max) throw new Error(`There's no room: a sheet holds ${max.toLocaleString("en-US")} ${axis === "row" ? "rows" : "columns"}.`);
  const fix = (cell: Cell, home: string, mine = false): Cell => {
    if (cell.fx && mine) { const fx = shiftKept(cell.fx, home, op); if (fx === cell.fx) return cell; const { fx: _x, ...rest } = cell; return fx ? { ...rest, fx } : rest; }
    if (cell.f === undefined) return cell;
    const f = adjustFormula(cell.f, home, op);
    // an array's block (and a blocked one's) moves with the cells; one cut through is worked out again
    let a = cell.a, sp = cell.sp;
    if (mine && a) { const q = parseRectA1(a); const m = q && moveRect(q, axis, at0, n); a = m ? `${a1Of(m.r1, m.c1)}:${a1Of(m.r2, m.c2)}` : undefined; }
    if (mine && sp) { const q = parseRectA1(sp); const m = q && moveRect(q, axis, at0, n); sp = m ? `${a1Of(m.r1, m.c1)}:${a1Of(m.r2, m.c2)}` : undefined; }
    return f === cell.f && a === cell.a && sp === cell.sp ? cell : { ...cell, f, v: f === cell.f ? cell.v : null, ...(a ? { a } : { a: undefined }), ...(sp ? { sp } : { sp: undefined }) };
  };
  const ed = editor(emptySheet(sh.id, sh.name));
  eachCell(sh, (r, c, cell) => {
    const p = axis === "row" ? r : c;
    if (n < 0 && p >= at && p < at - n) return;
    const q = p >= at ? p + n : p;
    ed.set(axis === "row" ? q : r, axis === "row" ? c : q, fix(cell, sh.name, true));
  });
  if (n > 0 && at > 0) { // new rows and columns take the look of the one before them
    const line: Rect = axis === "row" ? { r1: at - 1, r2: at - 1, c1: 0, c2: MAX_COLS - 1 } : { r1: 0, r2: MAX_ROWS - 1, c1: at - 1, c2: at - 1 };
    eachIn(sh, line, (r, c, cell) => { if (cell.s) for (let i = 0; i < n; i++) ed.set(axis === "row" ? at + i : r, axis === "row" ? c : at + i, { v: null, s: cell.s }); });
  }
  const merges = sh.merges.map((m) => moveRect(m, axis, at, n)).filter((m): m is Rect => !!m && (m.r1 !== m.r2 || m.c1 !== m.c2));
  const fr = { ...sh.freeze }, fk = axis === "row" ? "rows" : "cols";
  if (n > 0 && at < fr[fk]) fr[fk] += n; else if (n < 0 && at < fr[fk]) fr[fk] = Math.max(at, fr[fk] + n);
  let filter: Filter | null = sh.filter;
  if (filter) {
    const range = moveRect(filter.range, axis, at, n);
    if (!range || (axis === "row" && n < 0 && filter.range.r1 >= at && filter.range.r1 < at - n)) filter = null;
    else {
      const cols = axis === "col" ? Object.fromEntries([...moveKeys(new Map(Object.entries(filter.cols).map(([k, v]) => [Number(k), v])), at, n)]) : filter.cols;
      // (what it hides goes where its rows go: its own, review round 12)
      filter = carryHid({ ...filter, range, cols, ...(filter.x ? { x: shiftFilterXml(filter.x, filter.range, range, axis, at, n) } : {}) }, filter.range.r1, range, (r) => (axis === "col" || r < at ? r : n < 0 && r < at - n ? null : r + n));
    }
  }
  const lines = (set: ReadonlySet<number> | undefined) => (set ? new Set(moveKeys(new Map([...set].map((k) => [k, 1])), at, n).keys()) : set);
  const row = axis === "row";
  // inserted rows take the height of the row above, inserted columns the width of the column to their left (as Excel does)
  const sizes = (m: ReadonlyMap<number, number>) => { const out = moveKeys(m, at, n); if (n > 0 && at > 0 && m.has(at - 1)) { const next = new Map(out); for (let i = 0; i < n; i++) next.set(at + i, m.get(at - 1)!); return next; } return out; };
  let target: Sheet = {
    ...sh, chunks: dropOrphans(ed.done()).chunks, colS: !row && sh.colS ? moveKeys(sh.colS, at, n) : sh.colS, colW: !row ? sizes(sh.colW) : sh.colW, rowH: row ? sizes(sh.rowH) : sh.rowH, merges, freeze: fr, filter,
    hideR: row ? lines(sh.hideR) : sh.hideR, hideC: !row ? lines(sh.hideC) : sh.hideC, rowA: row && sh.rowA ? moveKeys(sh.rowA, at, n) : sh.rowA, colA: !row && sh.colA ? moveKeys(sh.colA, at, n) : sh.colA,
  };
  // page breaks put in by hand follow their rows and columns (one whose row went goes with it)
  const bk = row ? "rowBreaks" : "colBreaks", brks = sh.print?.[bk];
  if (brks?.length) { const moved = [...new Set(brks.flatMap((x) => (x < at ? [x] : n < 0 && x < at - n ? [] : [x + n])).filter((x) => x > 0 && x < max))]; target = { ...target, print: { ...sh.print!, [bk]: moved.length ? moved : undefined } }; }
  if (sh.cf) target = { ...target, cf: shiftCf(sh, op) };
  if (sh.dv) target = { ...target, dv: shiftDv(sh, op) };
  if (sh.notes) target = { ...target, notes: shiftNotes(sh.notes, axis, at, n) };
  if (sh.threads) target = { ...target, threads: shiftNotes(sh.threads, axis, at, n) };
  if (sh.pivots) target = { ...target, pivots: sh.pivots.map((pv) => { const at = moveRect(pv.at, axis, at0, n); return at ? { ...pv, at } : pv; }) };
  if (sh.links) target = { ...target, links: shiftLinks(sh.links, (q) => moveRect(q, axis, at0, n)) };
  if (sh.spark) target = { ...target, spark: shiftSparks(sh.spark, sh.name, op, true) };
  if (sh.drawing) target = { ...target, drawing: mapDrawingFormulas(shiftDrawing(sh, axis, at, n, target), (ch) => mapChart(ch, (f) => adjustFormula(f, sh.name, op))) };
  const moved = sh.tables ? shiftTables(sh, axis, at, n) : null;
  if (moved) {
    target = { ...target, tables: moved.tables?.map((t) => mapTableFormulas(t, (f) => adjustFormula(f, sh.name, op))) };
    // rows inserted inside a table get its calculated columns, filled down from the row above
    const ed2 = editor(target);
    for (const g of moved.grown) {
      const t = target.tables!.find((x) => x.id === g.t.id)!;
      t.cols.forEach((col, i) => {
        if (col.calc === undefined) return;
        const c = t.at.c1 + i, above = g.from > dataRows(t).r1 ? ed2.get(g.from - 1, c) : undefined;
        for (let k = 0; k < g.n; k++) { const old = ed2.get(g.from + k, c); ed2.set(g.from + k, c, { v: null, f: above?.f !== undefined ? shiftFormula(above.f, k + 1, 0) : col.calc, ...(old?.s ? { s: old.s } : {}) }); }
      });
    }
    target = headersFixed(ed2.done());
  }
  const sheets = book.sheets.map((other, i) => {
    if (i === si) return target;
    const oe = editor(other);
    eachCell(other, (r, c, cell) => { const next = fix(cell, other.name); if (next !== cell) oe.set(r, c, next); });
    const done = oe.done(), cf = mapCfFormulas(other.cf, (f) => adjustFormula(f, other.name, op)), dv = mapDvFormulas(other.dv, (f) => adjustFormula(f, other.name, op));
    const drawing = mapDrawingFormulas(other.drawing, (ch) => mapChart(ch, (f) => adjustFormula(f, other.name, op)));
    const spark = other.spark ? shiftSparks(other.spark, other.name, op, false) : other.spark;
    return cf === other.cf && dv === other.dv && drawing === other.drawing && spark === other.spark ? done : { ...done, cf, dv, drawing, spark };
  }).map((s2) => (s2.pivots?.some((pv) => pv.src?.sheet.toLowerCase() === sh.name.toLowerCase()) ? { ...s2, pivots: s2.pivots.map((pv) => {
    // a pivot reading the shifted sheet reads the moved cells
    if (pv.src?.sheet.toLowerCase() !== sh.name.toLowerCase()) return pv;
    const q = parseRectA1(pv.src.ref), m = q && moveRect(q, axis, at0, n);
    return m ? { ...pv, src: { ...pv.src, ref: `${a1Of(m.r1, m.c1)}:${a1Of(m.r2, m.c2)}` } } : pv;
  }) } : s2));
  const names = renames(book, (nm) => adjustFormula(nm.ref, nm.sid !== undefined ? book.sheets.find((x) => x.id === nm.sid)?.name ?? sh.name : sh.name, op));
  let next: Book = { ...book, sheets: sheets.map((s2, i) => {
    if (i === si || !s2.tables) return s2;
    const tables = s2.tables.map((t) => mapTableFormulas(t, (f) => adjustFormula(f, s2.name, op)));
    return tables.every((t, k) => t === s2.tables![k]) ? s2 : { ...s2, tables };
  }), ...(names ? { names } : {}) };
  // a deleted table column, or a whole table, leaves #REF! where formulas named it (as in Excel)
  if (moved && (moved.dropped.length || moved.gone.length)) next = rewrite(next, (f) => {
    let out = f;
    for (const d of moved.dropped) out = renameInSrefs(out, d.table, { col: d.col }, null);
    for (const g of moved.gone) out = renameInSrefs(out, g, { table: g }, null);
    return out;
  }, true);
  return recalc(logged(next, { k: "shift", sid: sh.id, axis, at, n }), book);
}
/** A table's own formulas (calculated columns, custom totals) rewritten. */
export function mapTableFormulas(t: Table, fn: (f: string) => string): Table {
  let changed = false;
  const cols = t.cols.map((c) => {
    const calc = c.calc !== undefined ? fn(c.calc) : undefined, totalF = c.totalF !== undefined ? fn(c.totalF) : undefined;
    if (calc === c.calc && totalF === c.totalF) return c;
    changed = true;
    return { ...c, ...(calc !== undefined ? { calc } : {}), ...(totalF !== undefined ? { totalF } : {}) };
  });
  return changed ? { ...t, cols } : t;
}
/** Ranges after rows or columns were inserted or deleted, and how to rewrite a formula written for their first cell:
 *  it moves with that cell, the way Excel keeps it (when that cell was deleted, it's written for the first one left). */
function moveRanged(ranges: readonly Rect[], name: string, op: Shift): { ranges: Rect[]; fix: (f: string) => string } {
  const out = ranges.map((q) => moveRect(q, op.axis, op.at, op.n)).filter((q): q is Rect => !!q);
  const a = ranges[0], gone = !!a && op.n < 0 && (op.axis === "row" ? a.r1 >= op.at && a.r1 < op.at - op.n : a.c1 >= op.at && a.c1 < op.at - op.n);
  const dr = gone && op.axis === "row" ? op.at - op.n - a.r1 : 0, dc = gone && op.axis === "col" ? op.at - op.n - a.c1 : 0;
  return { ranges: out, fix: (f) => adjustFormula(dr || dc ? shiftFormula(f, dr, dc) : f, name, op) };
}
/** Rules or validation on a sheet after rows or columns were deleted from it: the cells left keep reading what they
 *  read (each as its own formula would after the deletion), the deleted ones go, and a block whose cells no longer
 *  read alike is split, each part's formulas written for its own first cell (rebaseRanged, as for a cut). */
function deleteRanged<B extends { ranges: readonly Rect[] }>(b: B, home: string, op: Shift, map: (b: B, fn: (f: string) => string) => B): B[] {
  const rows = op.axis === "row", lo = op.at, hi = op.at - op.n - 1; // the band deleted
  // a range reaching the sheet's last row (column) stays there: such a block is moved as a whole, as before
  if (b.ranges.some((q) => (rows ? q.r2 : q.c2) >= (rows ? MAX_ROWS : MAX_COLS) - 1)) { const m = moveRanged(b.ranges, home, op); return m.ranges.length ? [{ ...map(b, m.fix), ranges: m.ranges }] : []; }
  const place = (q: Rect) => {
    const a = rows ? q.r1 : q.c1, z = rows ? q.r2 : q.c2, out: { q: Rect; dr: number; dc: number }[] = [];
    const span = (x: number, y: number): Rect => (rows ? { ...q, r1: x, r2: y } : { ...q, c1: x, c2: y });
    if (a < lo) out.push({ q: span(a, Math.min(z, lo - 1)), dr: 0, dc: 0 });
    if (z > hi) out.push({ q: span(Math.max(a, hi + 1), z), dr: rows ? op.n : 0, dc: rows ? 0 : op.n });
    return out;
  };
  const edges = () => [lo, hi + 1];
  return rebaseRanged(b, map, place, (f) => adjustFormula(f, home, op), rows ? edges : () => [], rows ? () => [] : edges).filter((x) => x.ranges.length);
}
/** A sheet's conditional formats after rows or columns were inserted or deleted on it. */
function shiftCf(sh: Sheet, op: Shift): Sheet["cf"] {
  const map = (x: Cf, fn: (f: string) => string) => mapCfFormulas([x], fn)![0];
  const out = (sh.cf ?? []).flatMap((b) => {
    if (op.n < 0) return deleteRanged(b, sh.name, op, map);
    const m = moveRanged(b.ranges, sh.name, op);
    return m.ranges.length ? [{ ...b, ranges: m.ranges, rules: map(b, m.fix).rules }] : [];
  });
  return out.length ? out : undefined;
}
/** A sheet's validation after rows or columns were inserted or deleted on it. */
function shiftDv(sh: Sheet, op: Shift): Sheet["dv"] {
  const map = (x: Dv, fn: (f: string) => string) => mapDvFormulas([x], fn)![0];
  const out = (sh.dv ?? []).flatMap((d) => {
    if (op.n < 0) return deleteRanged(d, sh.name, op, map);
    const m = moveRanged(d.ranges, sh.name, op);
    return m.ranges.length ? [{ ...map(d, m.fix), ranges: m.ranges }] : [];
  });
  return out.length ? out : undefined;
}
/** The defined names with their formulas rewritten (undefined when there are none, or none changed). */
function renames(book: Book, fn: (n: Name) => string | null, keep: (n: Name) => boolean = () => true): readonly Name[] | undefined {
  if (!book.names?.length) return undefined;
  let changed = false;
  const out: Name[] = [];
  for (const nm of book.names) {
    if (!keep(nm)) { changed = true; continue; }
    const ref = fn(nm);
    if (ref === null || ref === nm.ref) out.push(nm); else { out.push({ ...nm, ref }); changed = true; }
  }
  return changed ? out : undefined;
}
export const insertRows = (book: Book, si: number, at: number, n = 1) => shiftCells(book, si, "row", at, n);
export const deleteRows = (book: Book, si: number, at: number, n = 1) => shiftCells(book, si, "row", at, -n);
export const insertCols = (book: Book, si: number, at: number, n = 1) => shiftCells(book, si, "col", at, n);
export const deleteCols = (book: Book, si: number, at: number, n = 1) => shiftCells(book, si, "col", at, -n);

// ── Sort ─────────────────────────────────────────────────
const kind = (cell: Cell | undefined) => (!cell || cell.v === null ? 9 : cell.e ? 3 : typeof cell.v === "number" ? 0 : typeof cell.v === "string" ? 1 : 2);
/** The block of filled cells around a cell (what Sort and Filter work on when one cell is selected). */
export function region(sh: Sheet, r: number, c: number): Rect {
  let q: Rect = { r1: r, c1: c, r2: r, c2: c };
  const b = bounds(sh), any = (x: Rect) => {
    const y = { r1: Math.max(0, x.r1), c1: Math.max(0, x.c1), r2: Math.min(x.r2, b.rows - 1), c2: Math.min(x.c2, b.cols - 1) };
    let hit = false;
    if (y.r2 >= y.r1 && y.c2 >= y.c1) eachIn(sh, y, (_r, _c, cell) => { if (cell.v !== null || cell.f !== undefined) hit = true; });
    return hit;
  };
  for (let again = true; again;) {
    again = false;
    if (any({ r1: q.r1 - 1, r2: q.r1 - 1, c1: q.c1 - 1, c2: q.c2 + 1 })) { q = { ...q, r1: q.r1 - 1 }; again = true; }
    if (any({ r1: q.r2 + 1, r2: q.r2 + 1, c1: q.c1 - 1, c2: q.c2 + 1 })) { q = { ...q, r2: q.r2 + 1 }; again = true; }
    if (any({ c1: q.c1 - 1, c2: q.c1 - 1, r1: q.r1 - 1, r2: q.r2 + 1 })) { q = { ...q, c1: q.c1 - 1 }; again = true; }
    if (any({ c1: q.c2 + 1, c2: q.c2 + 1, r1: q.r1 - 1, r2: q.r2 + 1 })) { q = { ...q, c2: q.c2 + 1 }; again = true; }
  }
  return q;
}
/** Does the first row of a block read like a header (all text, over at least one column that isn't text, or styled apart)? */
export function hasHeader(book: Book, sh: Sheet, q: Rect): boolean {
  if (q.r2 <= q.r1) return false;
  let text = 0, below = false, styled = false;
  for (let c = q.c1; c <= q.c2; c++) {
    const top = getCell(sh, q.r1, c), next = getCell(sh, q.r1 + 1, c);
    if (top && top.v !== null) { if (typeof top.v !== "string" || top.e) return false; text++; }
    if (next && next.v !== null && (typeof next.v !== "string" || next.f !== undefined)) below = true;
    if (!!styleOf(book, top).b !== !!styleOf(book, next).b || styleOf(book, top).fill !== styleOf(book, next).fill) styled = true;
  }
  return text > 0 && (below || styled);
}
/** A block without the rows at its foot that total the rows above (a SUM over them): those stay put when the block is sorted. */
export function withoutTotals(sh: Sheet, q: Rect): Rect {
  let r2 = q.r2;
  for (let i = 0; i < 3 && r2 > q.r1 + 1; i++) {
    let total = false;
    for (let c = q.c1; c <= q.c2 && !total; c++) { const f = getCell(sh, r2, c)?.f; if (f !== undefined) total = parse(f).refs.some((ref) => ref.sheet === undefined && ref.r2 > ref.r1 && ref.r2 < r2 && ref.r1 >= q.r1); }
    if (!total) break;
    r2--;
  }
  return { ...q, r2 };
}
/** Sort the rows of a block by one of its columns. Empty cells go last either way; formulas move with their row. */
export function sortRange(book: Book, si: number, range: Rect, col: number, desc = false, header = false): Book {
  return sortBy(book, si, range, [{ col, desc }], header);
}
/** A sort level: a column (the sheet's column number) and its order. */
export type SortKey = { col: number; desc?: boolean };
/** Sort the rows of a block by one column, then the next for ties (Excel's Sort box, its levels): numbers before text
 *  before TRUE / FALSE before errors, empty cells always last, ties keeping their order. */
export function sortBy(book: Book, si: number, range: Rect, keys: readonly SortKey[], header = false): Book {
  const sh = book.sheets[si], q = { ...reach(sh, range), r2: Math.min(reach(sh, range).r2, Math.max(bounds(sh).rows - 1, range.r1)) };
  if (sh.merges.some((m) => overlaps(m, q))) throw new Error("Unmerge the cells in this range before sorting it.");
  if (!keys.length) return book;
  const first = q.r1 + (header ? 1 : 0), rows = Array.from({ length: Math.max(0, q.r2 - first + 1) }, (_, i) => first + i);
  const by = (a: number, b: number, col: number, desc?: boolean) => {
    const x = getCell(sh, a, col), y = getCell(sh, b, col), kx = kind(x), ky = kind(y);
    if (kx === 9 || ky === 9) return kx === ky ? 0 : kx - ky;
    let d = kx - ky;
    if (!d && kx === 0) d = (x!.v as number) - (y!.v as number);
    else if (!d && kx === 1) d = (x!.v as string).localeCompare(y!.v as string, undefined, { sensitivity: "base", numeric: true });
    else if (!d) d = Number(x!.v) - Number(y!.v);
    return desc ? -d : d;
  };
  const order = rows.slice().sort((a, b) => { for (const k of keys) { const d = by(a, b, k.col, k.desc); if (d) return d; } return a - b; });
  return permuteRows(book, si, { ...q, r1: first }, order, true);
}
/** The one row reordering Sort and Remove duplicates share: within columns c1..c2 of `span`, row from[i] goes to the
 *  span's i-th row and every row of the span left over at the bottom is emptied (its look kept). First everything
 *  attached to a row that goes (it isn't in `from`) goes with it: links on that row, notes, comment threads. Then
 *  what's attached to the rows that stay moves along: values, formulas (relatively, as Excel's sort moves them),
 *  formats, links, notes and threads. Rules and validation stay on their cells, as Excel's sort leaves them
 *  (test/fixtures/office/sheet/excel-cf-oracle.xlsx: a one-cell rule on B1 reading A1 is still there after a sort).
 *  Logged once. */
function permuteRows(book: Book, si: number, span: Rect, from: readonly number[], heights: boolean): Book {
  const sh = book.sheets[si], { c1, c2 } = span, to = new Map(from.map((f, i) => [f, span.r1 + i] as const));
  // a table's header and total rows stay where they are (its own sort moves the rows between), and an older array
  // formula's block moves whole or not at all
  const edge = (t: Table) => [...(t.header ? [t.at.r1] : []), ...(t.totals ? [t.at.r2] : [])].some((r) => r >= span.r1 && r <= span.r2) && t.at.c1 <= c2 && t.at.c2 >= c1;
  if (sh.tables?.some(edge)) throw new Error("That would move a table's header or total row. Pick the rows under its header (or sort the table by its column's arrow).");
  if (arrayBlocks(sh).some((q) => overlaps(q, span))) throw new Error(PART_OF_ARRAY);
  const drop = new Set<number>();
  for (let r = span.r1; r <= span.r2; r++) if (!to.has(r)) drop.add(r);
  const ed = editor(sh);
  from.forEach((f, i) => {
    const t = span.r1 + i;
    if (f === t) return;
    for (let c = c1; c <= c2; c++) { const cell = getCell(sh, f, c); ed.set(t, c, cell?.f !== undefined ? plain({ ...cell, v: null, f: shiftFormula(cell.f, t - f, 0) }) : cell && plain(cell)); }
  });
  for (let r = span.r1 + from.length; r <= span.r2; r++) for (let c = c1; c <= c2; c++) ed.set(r, c, keepStyle(getCell(sh, r, c)));
  let next: Sheet = ed.done();
  if (heights) {
    const rowH = new Map(sh.rowH);
    from.forEach((f, i) => { const h = sh.rowH.get(f); if (h === undefined) rowH.delete(span.r1 + i); else rowH.set(span.r1 + i, h); });
    next = { ...next, rowH };
  }
  const inCols = (c: number) => c >= c1 && c <= c2;
  const goes = (r: number, c: number) => inCols(c) && drop.has(r);
  const moveRow = (r: number, c: number) => (inCols(c) ? to.get(r) ?? r : r);
  const oneRow = (x: Rect) => x.r1 === x.r2 && inCols(x.c1) && inCols(x.c2);
  const links = sh.links?.flatMap((l) => (oneRow(l.at) && drop.has(l.at.r1) ? [] : oneRow(l.at) && to.has(l.at.r1) && to.get(l.at.r1) !== l.at.r1 ? [{ ...l, at: { ...l.at, r1: to.get(l.at.r1)!, r2: to.get(l.at.r1)! } }] : [l]));
  const notes = sh.notes?.flatMap((n) => (goes(n.r, n.c) ? [] : moveRow(n.r, n.c) === n.r ? [n] : [{ ...n, r: moveRow(n.r, n.c) }]));
  const threads = sh.threads?.flatMap((t) => (goes(t.r, t.c) ? [] : moveRow(t.r, t.c) === t.r ? [t] : [{ ...t, r: moveRow(t.r, t.c) }])); // its box follows from where it was drawn (at)
  const keep = <T>(xs: T[] | undefined) => (xs?.length ? xs : undefined);
  next = { ...next, links: keep(links), notes: keep(notes), threads: keep(threads) };
  // what a filter hides goes with its rows when they move whole (the filter's every column is among those sorted); a
  // filter only part of whose columns are sorted keeps its rows where they are (they didn't move), and so does every
  // filter elsewhere; none is applied again (Excel's sort doesn't), review round 12
  const rowTo = (r: number) => (r < span.r1 || r > span.r2 ? r : drop.has(r) ? null : to.get(r) ?? r);
  const whole = (q: Rect) => q.c1 >= c1 && q.c2 <= c2 && q.r2 >= span.r1 && q.r1 <= span.r2;
  if (sh.filter && whole(sh.filter.range)) next = { ...next, filter: carryHid(sh.filter, sh.filter.range.r1, sh.filter.range, rowTo) };
  if (next.tables?.some((t) => t.filter && whole(filterRange(t)))) next = { ...next, tables: next.tables.map((t) => (t.filter && whole(filterRange(t)) ? carryHid(t, t.at.r1, filterRange(t), rowTo) : t)) };
  if (!sh.links) delete next.links; if (!sh.notes) delete next.notes; if (!sh.threads) delete next.threads;
  return done(logged(withSheet(book, si, next), { k: "sort", sid: sh.id, c1, c2, rows: from.map((_, i) => span.r1 + i), from: [...from], ...(drop.size ? { drop: [...drop] } : {}) }), book);
}
/** Excel's Remove Duplicates: rows whose values in the chosen columns match an earlier row's (text without regard to
 *  case) go, the rest move up in order, and what's left at the bottom of the block is emptied (its look kept). */
export function removeDuplicates(book: Book, si: number, range: Rect, cols: readonly number[], header = false): { book: Book; removed: number; left: number } {
  const sh = book.sheets[si], q = { ...reach(sh, range), r2: Math.min(reach(sh, range).r2, Math.max(bounds(sh).rows - 1, range.r1)) };
  if (sh.merges.some((m) => overlaps(m, q))) throw new Error("Unmerge the cells in this range first.");
  const first = q.r1 + (header ? 1 : 0), seen = new Set<string>(), keep: number[] = [];
  for (let r = first; r <= q.r2; r++) {
    const key = cols.map((c) => { const cell = getCell(sh, r, c); return cell?.v === null || cell?.v === undefined ? "" : `${typeof cell.v}:${typeof cell.v === "string" ? cell.v.toLowerCase() : String(cell.v)}`; }).join("\u0000");
    if (seen.has(key)) continue;
    seen.add(key);
    keep.push(r);
  }
  const removed = q.r2 - first + 1 - keep.length;
  if (!removed) return { book, removed: 0, left: keep.length };
  return { book: permuteRows(book, si, { ...q, r1: first }, keep, false), removed, left: keep.length };
}

// ── Filter ───────────────────────────────────────────────
export { containsOf, containsRule, passes } from "./filter.ts";
export { shown };
/** The filter whose buttons sit over a column at a row (the sheet's, or a table's). */
export const filterAt = (sh: Sheet, r: number, c: number) => filtersOf(sh).find((f) => c >= f.range.c1 && c <= f.range.c2 && r >= f.range.r1 && r <= f.range.r2);
const sameSet = (a: ReadonlySet<number> | undefined, b: ReadonlySet<number> | undefined) => (a?.size ?? 0) === (b?.size ?? 0) && [...(b ?? [])].every((x) => a!.has(x));
const withHid = <T extends Hid>(f: T, h: Hid): T => { if (sameSet(f.hid, h.hid) && sameSet(f.kept, h.kept)) return f; const { hid: _h, kept: _k, ...rest } = f; return { ...rest, ...h } as T; };
/** One filter of a sheet applied again: the sheet's own ("sheet") or a table's (its id); no other filter's state changes
 *  (review round 12). */
export function refilter(book: Book, sh: Sheet, which: "sheet" | number): Sheet {
  if (which === "sheet") { if (!sh.filter) return sh; const f = withHid(sh.filter, applied(book, sh, sh.filter)); return f === sh.filter ? sh : { ...sh, filter: f }; }
  const t = sh.tables?.find((x) => x.id === which);
  if (!t) return sh;
  const nt = withHid(t, t.filter && t.header ? applied(book, sh, { range: filterRange(t), cols: t.filter, ...(t.kept ? { kept: t.kept } : {}) }) : {});
  return nt === t ? sh : { ...sh, tables: sh.tables!.map((x) => (x.id === which ? nt : x)) };
}
/** Turn the filter on over a block (its first row is the header) or, with null, off (what it hid shows again). */
export function setFilter(book: Book, si: number, range: Rect | null): Book {
  const sh = book.sheets[si];
  if (range && range.r2 <= range.r1) throw new Error("A filter needs a header row and at least one row under it.");
  if (range && sh.tables?.some((t) => overlaps(t.at, range))) throw new Error("A table has its own filter buttons: click a cell inside it and use those.");
  return recalc(withSheet(book, si, { ...sh, filter: range ? { range: norm(range), cols: {} } : null }), book);
}
/** Set (or, with null, clear) a column's rule: on the sheet's filter, or on the table with that id; that filter is
 *  applied again, and only that one. */
export function setFilterRule(book: Book, si: number, col: number, rule: Rule | null, table?: number): Book {
  if (rule?.only && rule.custom) throw new Error("A column holds one kind of filter: ticked values, or a condition such as “contains”, not both (Excel's files hold one).");
  const sh = book.sheets[si], keep = !!rule && !!(rule.only || rule.custom?.conds.length || rule.kept);
  if (table !== undefined) {
    if (!sh.tables?.some((t) => t.id === table && t.filter)) return book;
    const tables = sh.tables.map((t) => { if (t.id !== table || !t.filter) return t; const cols = { ...t.filter }; if (keep) cols[col] = rule!; else delete cols[col]; return { ...t, filter: cols }; });
    return recalc(withSheet(book, si, refilter(book, { ...sh, tables }, table)), book); // SUBTOTALs leave the hidden rows out
  }
  if (!sh.filter) return book;
  const cols = { ...sh.filter.cols };
  if (keep) cols[col] = rule!; else delete cols[col];
  return recalc(withSheet(book, si, refilter(book, { ...sh, filter: { ...sh.filter, cols } }, "sheet")), book);
}
/** The different values in a filtered column (as shown), most rows first capped at `max`. */
export function filterChoices(book: Book, si: number, col: number, max = 1000, table?: number): { text: string; count: number }[] {
  const sh = book.sheets[si], f = table !== undefined ? filtersOf(sh).find((x) => x.table === table) : sh.filter, seen = new Map<string, { text: string; count: number }>();
  if (!f) return [];
  // (East and EAST are one choice, shown as the first seen, as Excel's list has it: review round 15)
  const add = (t: string, n: number) => { const k = foldText(t), x = seen.get(k); if (x) x.count += n; else seen.set(k, { text: t, count: n }); };
  const last = Math.min(f.range.r2, bounds(sh).rows - 1);
  for (let r = f.range.r1 + 1; r <= last; r++) add(shown(book, getCell(sh, r, col)), 1);
  // (the rows of the range under the sheet's data are blanks too: (Blanks) is a choice for them, review round 13)
  if (f.range.r2 > Math.max(last, f.range.r1)) add("", f.range.r2 - Math.max(last, f.range.r1));
  return [...seen.values()].sort((a, b) => a.text.localeCompare(b.text, undefined, { numeric: true, sensitivity: "base" })).slice(0, max);
}

// ── Merge ────────────────────────────────────────────────
/** Merge a block into one cell. Only the top-left value is kept, as in Excel. */
export function merge(book: Book, si: number, range: Rect): Book {
  const sh = book.sheets[si], q = growToMerges(sh, norm(range));
  if (q.r1 === q.r2 && q.c1 === q.c2) return book;
  if (q.r2 >= MAX_ROWS - 1 || q.c2 >= MAX_COLS - 1) throw new Error("Pick a block of cells to merge, not a whole row or column.");
  if (sh.tables?.some((t) => overlaps(t.at, q))) throw new Error("Cells in a table can't be merged (Excel doesn't allow it either).");
  wholeArrays(sh, [q]);
  const ed = editor(sh);
  eachIn(sh, q, (r, c, cell) => { if (r !== q.r1 || c !== q.c1) ed.set(r, c, keepStyle(cell)); });
  return done(withSheet(book, si, { ...ed.done(), merges: [...sh.merges.filter((m) => !overlaps(m, q)), q] }), book);
}
export function unmerge(book: Book, si: number, range: Rect): Book {
  const sh = book.sheets[si], merges = sh.merges.filter((m) => !overlaps(m, range));
  return merges.length === sh.merges.length ? book : done(withSheet(book, si, { ...sh, merges }), book); // (an array the merge blocked spills now)
}

// ── Copy and paste ───────────────────────────────────────
export type Clip = { rows: number; cols: number; cells: (Cell | undefined)[][]; sid: number; at: Rect; text: string; cut?: boolean };
const quote = (s: string) => (/[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
/** A block as tab-separated text, the way Excel, Numbers and Sheets put cells on the clipboard. */
export function toTsv(book: Book, si: number, range: Rect): string {
  const sh = book.sheets[si], q = reach(sh, range), b = bounds(sh), r2 = Math.min(q.r2, Math.max(b.rows - 1, q.r1)), c2 = Math.min(q.c2, Math.max(b.cols - 1, q.c1)), rows: string[] = [];
  for (let r = q.r1; r <= r2; r++) {
    if (filterHidden(sh).has(r)) continue;
    const row: string[] = [];
    for (let c = q.c1; c <= c2; c++) { const cell = getCell(sh, r, c); row.push(cell ? quote(cell.e ? String(cell.v) : exportText(cell.v, styleOf(book, cell).nf, d1904(book))) : ""); }
    rows.push(row.join("\t"));
  }
  return rows.join("\n");
}
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let cur = "", i = 0;
  const t = text.replace(/\r\n?/g, "\n");
  while (i < t.length) {
    if (t[i] === '"' && cur === "") { // a quoted cell: tabs and line breaks inside it belong to it
      let j = i + 1, s = "";
      for (; j < t.length; j++) { if (t[j] === '"') { if (t[j + 1] === '"') { s += '"'; j++; } else break; } else s += t[j]; }
      if (j < t.length && (t[j + 1] === undefined || t[j + 1] === "\t" || t[j + 1] === "\n")) { cur = s; i = j + 1; if (i >= t.length) break; }
      else { cur += t[i++]; continue; }
    }
    const ch = t[i];
    if (ch === "\t") { rows[rows.length - 1].push(cur); cur = ""; }
    else if (ch === "\n") { rows[rows.length - 1].push(cur); cur = ""; rows.push([]); }
    else if (ch !== undefined) cur += ch;
    i++;
  }
  rows[rows.length - 1].push(cur);
  if (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") rows.pop();
  return rows;
}
export function copy(book: Book, si: number, range: Rect, cut = false): Clip {
  const sh = book.sheets[si], raw = reach(sh, range), b = bounds(sh);
  const q = { ...raw, r2: Math.min(raw.r2, Math.max(b.rows - 1, raw.r1)), c2: Math.min(raw.c2, Math.max(b.cols - 1, raw.c1)) };
  const cells: (Cell | undefined)[][] = [];
  for (let r = q.r1; r <= q.r2; r++) { const row: (Cell | undefined)[] = []; for (let c = q.c1; c <= q.c2; c++) row.push(getCell(sh, r, c)); cells.push(row); }
  // a cut is the block picked, to its last row and column (references to its empty part move with it, as in Excel)
  return { rows: cells.length, cols: cells[0]?.length ?? 0, cells, sid: sh.id, at: cut ? raw : q, text: toTsv(book, si, q), cut };
}
/** Paste cells copied inside the editor: formats come along and formulas shift by how far they moved. A bigger target is tiled. */
export function paste(book: Book, si: number, r: number, c: number, clip: Clip, target?: Rect): Book {
  if (!clip.rows || !clip.cols) return book;
  if (clip.cut) return cutPaste(book, si, r, c, clip);
  const h = target ? target.r2 - target.r1 + 1 : 1, w = target ? target.c2 - target.c1 + 1 : 1;
  const rows = h % clip.rows === 0 && h > clip.rows && !clip.cut ? h : clip.rows, cols = w % clip.cols === 0 && w > clip.cols && !clip.cut ? w : clip.cols;
  if (r + rows > MAX_ROWS || c + cols > MAX_COLS) throw new Error("That doesn't fit: it would run past the edge of the sheet.");
  wholeArrays(book.sheets[si], [{ r1: r, c1: c, r2: r + rows - 1, c2: c + cols - 1 }]);
  let next = book;
  if (clip.cut) { const from = book.sheets.findIndex((s) => s.id === clip.sid); if (from >= 0) { const ed0 = editor(book.sheets[from]); eachIn(book.sheets[from], clip.at, (rr, cc) => ed0.set(rr, cc, undefined)); next = withSheet(next, from, ed0.done()); } }
  const ed = editor(next.sheets[si]);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const cell = clip.cells[i % clip.rows][j % clip.cols];
    const dr = r + i - (clip.at.r1 + (i % clip.rows)), dc = c + j - (clip.at.c1 + (j % clip.cols));
    ed.set(r + i, c + j, cell?.f !== undefined ? plain({ ...cell, v: null, f: clip.cut ? cell.f : shiftFormula(cell.f, dr, dc) }) : cell && plain({ ...cell }));
  }
  return done(withSheet(next, si, ed.done()), book);
}
/** Paste Special, as Excel's: only the values (what the formulas give, in the cells' own look), only the formulas (and
 *  the typed values, in the cells' own look), only the formats, or everything turned rows-for-columns (Transpose: each
 *  formula's relative references move with its cell, as Excel moves them). One change; a cut is pasted in full. */
export type PasteHow = "values" | "formulas" | "formats" | "transpose";
/** Cut and paste: the block moves to (r, c) on sheet si with everything that's its own (values, formulas, formats,
 *  links, notes, comments, merges, the rule and validation ranges that are wholly inside it, a table wholly inside it,
 *  to another sheet too), and every reference to it moves with it, wherever it is: formulas on every sheet, defined names (the
 *  print area too), rule and validation formulas, charts, sparklines, tables' column and total formulas, links to a
 *  place, pivot sources (cutFormula: Excel's rules). The block's own formulas keep their references, as a cut does (a
 *  copy shifts them). What it's pasted over goes, and references to those cells become #REF!. Logged, so what's kept
 *  as the file wrote it (the newer-Excel rules, charts not modelled) follows when it's written. */
function cutPaste(book: Book, si: number, r: number, c: number, clip: Clip): Book {
  const fi = book.sheets.findIndex((s) => s.id === clip.sid);
  if (fi < 0) return book;
  const src = book.sheets[fi], dst = book.sheets[si], at = clip.at, dr = r - at.r1, dc = c - at.c1;
  const dest: Rect = { r1: r, c1: c, r2: r + at.r2 - at.r1, c2: c + at.c2 - at.c1 };
  if (dest.r2 >= MAX_ROWS || dest.c2 >= MAX_COLS) throw new Error("That doesn't fit: it would run past the edge of the sheet.");
  if (fi === si && !dr && !dc) return book;
  const inside = (q: Rect, box: Rect) => q.r1 >= box.r1 && q.r2 <= box.r2 && q.c1 >= box.c1 && q.c2 <= box.c2;
  if (src.tables?.some((t) => overlaps(t.at, at) && !inside(t.at, at))) throw new Error("A table moves whole: cut the whole table, or convert it to a range first.");
  if (dst.tables?.some((t) => overlaps(t.at, dest) && !(fi === si && inside(t.at, at)))) throw new Error("A table is in the way there: paste somewhere else, or convert it to a range first.");
  const m: CutMove = { from: src.name, at, to: dst.name, dr, dc };
  const inCut = (sh: Sheet | undefined, rr?: number, cc?: number) => !!sh && sh.id === src.id && rr !== undefined && cc !== undefined && rr >= at.r1 && rr <= at.r2 && cc >= at.c1 && cc <= at.c2;
  // every reference, everywhere, through the tokenizer
  let next = rewrite(book, (f, sh, rr, cc) => cutFormula(f, sh?.name ?? "", m, inCut(sh, rr, cc) ? dst.name : sh?.name ?? ""), (f, sh) => cutFormula(f, sh?.name ?? "", m));
  const moveLoc = (loc: string, home: string) => cutFormula(loc, home, m);
  next = { ...next, sheets: next.sheets.map((sh) => {
    const links = sh.links?.some((l) => l.loc) ? sh.links.map((l) => { if (!l.loc) return l; const loc = moveLoc(l.loc, sh.name); return loc === l.loc ? l : { ...l, loc }; }) : sh.links;
    const pivots = sh.pivots?.some((p) => p.src) ? sh.pivots.map((p) => {
      if (!p.src) return p;
      const f = `${sheetPrefix(p.src.sheet)}${p.src.ref}`, g = cutFormula(f, sh.name, m);
      if (g === f) return p;
      const q = parse(g).refs[0];
      return q?.sheet ? { ...p, src: { sheet: q.sheet, ref: rectA1(q) } } : p;
    }) : sh.pivots;
    return links === sh.links && pivots === sh.pivots ? sh : { ...sh, links, pivots };
  }) };
  // the cells and what's attached to them: out of the block, onto the destination (what was there goes; a spill's
  // values come back when it's worked out again)
  const S0 = next.sheets[fi], D0 = next.sheets[si], block: [number, number, Cell][] = [];
  const shift = (q: Rect): Rect => ({ r1: q.r1 + dr, c1: q.c1 + dc, r2: q.r2 + dr, c2: q.c2 + dc });
  // an older (Ctrl+Shift+Enter) array formula moves whole with its block, its range along; part of one can't be cut,
  // as in Excel ("You can't change part of an array"); a dynamic array's spill is worked out again where it lands
  const legacy: Rect[] = [];
  eachCell(S0, (rr, cc, cell) => { if (cell.a && !cell.dyn && cell.f !== undefined) { const q = parseRectA1(cell.a); if (q) legacy.push(q); } });
  if (legacy.some((q) => overlaps(q, at) && !inside(q, at))) throw new Error(PART_OF_ARRAY);
  // nor can it land on part of one (an array the block takes along isn't in the way)
  wholeArrays(book.sheets[si], [dest], fi === si ? at : undefined);
  const moveA = (cell: Cell): Cell => { if (!cell.a || cell.dyn || cell.f === undefined) return plain(cell); const q = parseRectA1(cell.a)!; const { g: _g, sp: _sp, fx: _fx, ...rest } = cell; return { ...rest, a: rectA1(shift(q)) }; };
  eachIn(S0, at, (rr, cc, cell) => {
    if (cell.g && !legacy.some((q) => inRect(q, rr, cc))) return; // a dynamic array's spilled value
    block.push([rr - at.r1, cc - at.c1, cell.g ? cell : moveA(cell)]);
  });
  const one = (x: { r: number; c: number }): Rect => ({ r1: x.r, c1: x.c, r2: x.r, c2: x.c });
  /** A list of attached things moved: the block's own go along (moved), what's wholly on the pasted-over cells goes. */
  const carry = <T>(fromList: readonly T[] | undefined, toList: readonly T[] | undefined, rect: (x: T) => Rect, move: (x: T) => T, gone: (q: Rect) => boolean = (q) => inside(q, dest)): [T[] | undefined, T[] | undefined] => {
    const own = (fromList ?? []).filter((x) => inside(rect(x), at)).map(move);
    const stayFrom = (fromList ?? []).filter((x) => !inside(rect(x), at));
    if (fi === si) { const out = [...stayFrom.filter((x) => !gone(rect(x))), ...own]; return [out.length ? out : undefined, out.length ? out : undefined]; }
    const outTo = [...(toList ?? []).filter((x) => !gone(rect(x))), ...own];
    return [stayFrom.length ? stayFrom : undefined, outTo.length ? outTo : undefined];
  };
  const [linksS, linksD] = carry(S0.links, D0.links, (l) => l.at, (l) => ({ ...l, at: shift(l.at) }));
  const [notesS, notesD] = carry(S0.notes, D0.notes, one, (n) => ({ ...n, r: n.r + dr, c: n.c + dc }));
  const [threadsS, threadsD] = carry(S0.threads, D0.threads, one, (t) => ({ ...t, r: t.r + dr, c: t.c + dc })); // a box follows from where it was drawn (at)
  const [mergesS, mergesD] = carry(S0.merges, D0.merges, (q) => q, shift, (q) => overlaps(q, dest));
  // rules and validation are the cells' own, as Excel moves them: each cell reads as its own formula would (cutRanged),
  // the part of a range inside the block goes with it, the part on the pasted-over cells goes; to another sheet the
  // part cut becomes a block there whose formulas moved along with it, as a copy's do (what Excel writes)
  const sub = (qs: readonly Rect[], box: Rect) => qs.flatMap((q) => subtract(q, box));
  const part = (q: Rect, box: Rect): Rect | null => (overlaps(q, box) ? { r1: Math.max(q.r1, box.r1), c1: Math.max(q.c1, box.c1), r2: Math.min(q.r2, box.r2), c2: Math.min(q.c2, box.c2) } : null);
  const cfMap = (b: Cf, fn: (f: string) => string) => mapCfFormulas([b], fn)![0], dvMap = (d: Dv, fn: (f: string) => string) => mapDvFormulas([d], fn)![0];
  const stays = (q: Rect) => [q].map((x) => ({ q: x, moved: false }));
  const rules = <B extends { ranges: readonly Rect[] }>(of: (sh: Sheet) => readonly B[] | undefined, map: (b: B, fn: (f: string) => string) => B) => book.sheets.map((sh, k) => {
    const list = of(sh) ?? [];
    if (!list.length && (k !== si || fi === si)) return of(sh) as B[] | undefined;
    const place = k === fi && k === si ? (q: Rect) => [...sub(sub([q], at), dest).map((x) => ({ q: x, moved: false })), ...(part(q, at) ? [{ q: part(q, at)!, moved: true }] : [])]
      : k === fi ? (q: Rect) => sub([q], at).map((x) => ({ q: x, moved: false }))
      : k === si ? (q: Rect) => sub([q], dest).map((x) => ({ q: x, moved: false })) : stays;
    const out = list.flatMap((b) => cutRanged(b, sh.name, m, place, map));
    if (k !== si && out.length === list.length && out.every((b, i) => b === list[i])) return of(sh) as B[] | undefined;
    if (k === si && fi !== si) for (const b of book.sheets[fi] && of(book.sheets[fi]) || []) out.push(...placeRanged(b, (q) => { const x = part(q, at); return x ? [{ q: shift(x), e: [0, 0] as const }] : []; }, map).filter((x) => x.ranges.length));
    return out.length ? out : undefined;
  });
  const cfAll = rules((sh) => sh.cf, cfMap), dvAll = rules((sh) => sh.dv, dvMap);
  next = { ...next, sheets: next.sheets.map((sh, k) => (k === fi || k === si || cfAll[k] !== book.sheets[k].cf || dvAll[k] !== book.sheets[k].dv ? { ...sh, cf: cfAll[k], dv: dvAll[k] } : sh)) };
  const cfS = cfAll[fi], cfD = cfAll[si], dvS = dvAll[fi], dvD = dvAll[si];
  // sparklines drawn in the block go with it (to the other sheet as a group of their own, the same look); one drawn on
  // the pasted-over cells goes
  const inAt = (x: { r: number; c: number }) => inRect(at, x.r, x.c), inDest = (x: { r: number; c: number }) => inRect(dest, x.r, x.c);
  const sparkGroups = (gs: SparkGroup[]) => (gs.length ? gs : undefined);
  const sparkS = S0.spark && sparkGroups(S0.spark.map((g) => ({ ...g, items: g.items.filter((x) => !inAt(x) && !(fi === si && inDest(x))).concat(fi === si ? g.items.filter(inAt).map((x) => ({ ...x, r: x.r + dr, c: x.c + dc })) : []) })).filter((g) => g.items.length));
  const sparkD = fi === si ? sparkS : sparkGroups([
    ...(D0.spark ?? []).map((g) => ({ ...g, items: g.items.filter((x) => !inDest(x)) })).filter((g) => g.items.length),
    // (a group of the file's own moved there keeps its own element, every setting it had)
    ...(S0.spark ?? []).map((g) => ({ look: g.look, made: 1 as const, ...(g.x ? { x: g.x } : {}), ...(g.date !== undefined ? { date: g.date } : {}), items: g.items.filter(inAt).map((x) => ({ ...x, r: x.r + dr, c: x.c + dc })) })).filter((g) => g.items.length),
  ]);
  // a table wholly in the block goes with it, to another sheet too, as Excel's cut takes it (its part moves to that
  // sheet; its name is the workbook's, so Sales[Qty] still reads it, and [@Qty] is its own row wherever it is); its
  // column and total formulas read from their new sheet, references to cells left behind qualified with their sheet
  const moveTable = (t: Table): Table => ({ ...t, at: shift(t.at), ...(t.filter ? { filter: Object.fromEntries(Object.entries(t.filter).map(([k, v]) => [Number(k) + dc, v])) } : {}) });
  const tables = fi === si ? S0.tables?.map((t) => (inside(t.at, at) ? moveTable(t) : t)) : S0.tables?.filter((t) => !inside(t.at, at));
  const tablesD = fi === si ? undefined : [...(D0.tables ?? []), ...(book.sheets[fi].tables ?? []).filter((t) => inside(t.at, at)).map((t) => moveTable(mapTableFormulas(t, (f) => cutFormula(f, src.name, m, dst.name))))];
  const edS = editor(S0);
  eachIn(S0, at, (rr, cc) => edS.set(rr, cc, undefined));
  next = withSheet(next, fi, { ...edS.done(), merges: mergesS ?? [], links: linksS, notes: notesS, threads: threadsS, cf: cfS, dv: dvS, spark: sparkS, ...(S0.tables ? { tables: tables?.length ? tables : undefined } : {}) });
  const edD = editor(next.sheets[si]);
  eachIn(next.sheets[si], dest, (rr, cc) => edD.set(rr, cc, undefined));
  for (const [i, j, cell] of block) edD.set(r + i, c + j, cell);
  next = withSheet(next, si, { ...edD.done(), merges: mergesD ?? [], links: linksD, notes: notesD, threads: threadsD, cf: cfD, dv: dvD, spark: sparkD, ...(tablesD?.length ? { tables: tablesD } : {}) });
  return done(logged(next, { k: "move", sid: src.id, from: at, to: dst.id, r, c }), book);
}
export function pasteSpecial(book: Book, si: number, r: number, c: number, clip: Clip, how: PasteHow, target?: Rect): Book {
  if (!clip.rows || !clip.cols) return book;
  if (clip.cut) return paste(book, si, r, c, clip, target);
  const T = how === "transpose", rowsN = T ? clip.cols : clip.rows, colsN = T ? clip.rows : clip.cols;
  const h = target && !T ? target.r2 - target.r1 + 1 : 1, w = target && !T ? target.c2 - target.c1 + 1 : 1;
  const rows = h % rowsN === 0 && h > rowsN ? h : rowsN, cols = w % colsN === 0 && w > colsN ? w : colsN;
  if (r + rows > MAX_ROWS || c + cols > MAX_COLS) throw new Error("That doesn't fit: it would run past the edge of the sheet.");
  if (how !== "formats") wholeArrays(book.sheets[si], [{ r1: r, c1: c, r2: r + rows - 1, c2: c + cols - 1 }]);
  const ed = editor(book.sheets[si]);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const si2 = T ? j % clip.rows : i % clip.rows, sj = T ? i % clip.cols : j % clip.cols, from = clip.cells[si2][sj];
    const rr = r + i, cc = c + j, own = ed.get(rr, cc), s = own?.s;
    if (how === "formats") { if (from?.s) ed.set(rr, cc, { ...(own ? plain(own) : { v: null }), s: from.s }); else if (own?.s) { const { s: _s, ...rest } = own; ed.set(rr, cc, rest.v === null && rest.f === undefined ? undefined : rest); } continue; }
    if (how === "values") { if (!from || (from.v === null && from.f === undefined)) { ed.set(rr, cc, s ? { v: null, s } : undefined); continue; } ed.set(rr, cc, valueOnly({ v: from.v, ...(from.e ? { e: 1 as const } : {}), ...(s ? { s } : {}) })); continue; }
    const dr = rr - (clip.at.r1 + si2), dc = cc - (clip.at.c1 + sj);
    const f2 = from?.f === undefined ? undefined : T ? transposeFormula(from.f, { r: clip.at.r1, c: clip.at.c1 }, { r, c }) : shiftFormula(from.f, dr, dc);
    const moved = from?.f !== undefined ? plain({ ...from, v: null, f: f2 }) : from && plain({ ...from });
    if (how === "formulas") { if (!moved) { ed.set(rr, cc, s ? { v: null, s } : undefined); continue; } const { s: _s, si: _si, rx: _rx, ...rest } = moved; ed.set(rr, cc, s ? { ...rest, s } : rest); continue; }
    ed.set(rr, cc, moved); // transpose: everything
  }
  return done(withSheet(book, si, ed.done()), book);
}
/** AutoSum (Σ): where a total of the cell's column (or row) of numbers goes, as Excel picks it: the run of numbers
 *  straight above the cell, else straight to its left (a blank right next to it is stepped over). Null: none there. */
export function autoRange(sh: Sheet, r: number, c: number): Rect | null {
  const num = (rr: number, cc: number) => { const v = getCell(sh, rr, cc); return !!v && typeof v.v === "number" && !v.e; };
  const blank = (rr: number, cc: number) => { const v = getCell(sh, rr, cc); return !v || v.v === null || v.v === ""; };
  const run = (dr: number, dc: number): Rect | null => {
    let rr = r + dr, cc = c + dc;
    if (rr >= 0 && cc >= 0 && blank(rr, cc) && rr + dr >= 0 && cc + dc >= 0 && num(rr + dr, cc + dc)) { rr += dr; cc += dc; }
    if (rr < 0 || cc < 0 || !num(rr, cc)) return null;
    let r1 = rr, c1 = cc;
    while (r1 + dr >= 0 && c1 + dc >= 0 && (num(r1 + dr, c1 + dc) || (blank(r1 + dr, c1 + dc) && r1 + 2 * dr >= 0 && c1 + 2 * dc >= 0 && num(r1 + 2 * dr, c1 + 2 * dc)))) { r1 += dr; c1 += dc; }
    return dr ? { r1, c1: c, r2: rr, c2: c } : { r1: r, c1, r2: r, c2: cc };
  };
  return run(-1, 0) ?? run(0, -1);
}
/** AutoSum over a block that's picked: a total under each column of numbers (in the block's last row when it's empty,
 *  else the row below), as Excel does. Returns the book and where the totals went. */
export function autoSum(book: Book, si: number, q: Rect, fn = "SUM"): { book: Book; at: Rect | null } {
  const sh = book.sheets[si];
  const lastEmpty = Array.from({ length: q.c2 - q.c1 + 1 }, (_, k) => q.c1 + k).every((c) => { const v = getCell(sh, q.r2, c); return !v || (v.v === null && v.f === undefined); });
  const row = lastEmpty && q.r2 > q.r1 ? q.r2 : q.r2 + 1, top = q.r1, bottom = row - 1;
  if (row >= MAX_ROWS || bottom < top) return { book, at: null };
  const entries: Entry[] = [];
  for (let c = q.c1; c <= q.c2; c++) {
    let any = false;
    for (let r = top; r <= bottom; r++) { const v = getCell(sh, r, c); if (v && typeof v.v === "number") { any = true; break; } }
    if (any) entries.push({ r: row, c, text: `=${fn}(${a1Of(top, c)}:${a1Of(bottom, c)})` });
  }
  if (!entries.length) return { book, at: null };
  return { book: setInputs(book, si, entries), at: { r1: row, c1: entries[0].c, r2: row, c2: entries[entries.length - 1].c } };
}
/** Paste text from outside (another app): tab-separated cells, each read the way typing it would be. */
export function pasteText(book: Book, si: number, r: number, c: number, text: string): Book {
  const rows = parseTsv(text), entries: Entry[] = [];
  rows.forEach((row, i) => row.forEach((t, j) => { if (r + i < MAX_ROWS && c + j < MAX_COLS) entries.push({ r: r + i, c: c + j, text: t }); })); // read like typing, as Excel does: "=SUM(A1:A3)" is a formula, "=== note" stays text
  return setInputs(book, si, entries);
}

// ── Sheets ───────────────────────────────────────────────
export function sheetNameProblem(book: Book, name: string, except = -1): string | null {
  const n = name.trim();
  if (!n) return "A sheet needs a name.";
  if (n.length > 31) return "A sheet name can be up to 31 characters.";
  if (/[\\/?*[\]:]/.test(n)) return "A sheet name can't have these in it: \\ / ? * [ ] :";
  if (/^'|'$/.test(n)) return "A sheet name can't start or end with an apostrophe.";
  const at = sheetIndex(book, n);
  return at >= 0 && at !== except ? `There's already a sheet called “${book.sheets[at].name}”.` : null;
}
export function freeSheetName(book: Book, base = "Sheet"): string {
  for (let i = book.sheets.length + 1; ; i++) if (sheetIndex(book, `${base}${i}`) < 0) return `${base}${i}`;
}
export function addSheet(book: Book, name = freeSheetName(book), at = book.sheets.length): Book {
  const bad = sheetNameProblem(book, name);
  if (bad) throw new Error(bad);
  const sheets = book.sheets.slice();
  sheets.splice(at, 0, emptySheet(book.nextId, name.trim()));
  return recalc({ ...book, sheets, nextId: book.nextId + 1 }, book);
}
/** Every formula in the workbook rewritten: cells, and with `everywhere` the rules, validation, charts, tables' own
 *  formulas and defined names too (a function of the sheet a formula sits on: `fn(f, sheet, r, c)`). */
export function rewrite(book: Book, fn: (f: string, sh?: Sheet, r?: number, c?: number) => string, everywhere?: boolean | ((f: string, sh?: Sheet) => string)): Book {
  const all = typeof everywhere === "function" ? everywhere : everywhere ? (f: string) => fn(f) : undefined;
  const out: Book = { ...book, sheets: book.sheets.map((sh) => {
    const ed = editor(sh);
    eachCell(sh, (r, c, cell) => { if (cell.f === undefined) return; const f = fn(cell.f, sh, r, c); if (f !== cell.f) ed.set(r, c, { ...cell, f, v: null }); });
    const other = all && ((f: string) => all(f, sh)); // every other formula on this sheet: rules, charts, tables, sparklines
    const done = ed.done(), cf = other ? mapCfFormulas(sh.cf, other) : sh.cf, dv = other ? mapDvFormulas(sh.dv, other) : sh.dv;
    const drawing = other ? mapDrawingFormulas(sh.drawing, (ch) => mapChart(ch, other)) : sh.drawing;
    const tables = other && sh.tables ? sh.tables.map((t) => mapTableFormulas(t, other)) : sh.tables, spark = other ? mapSparks(sh.spark, other) : sh.spark;
    return cf === sh.cf && dv === sh.dv && drawing === sh.drawing && spark === sh.spark && (tables === sh.tables || tables!.every((t, i) => t === sh.tables![i])) ? done : { ...done, cf, dv, drawing, spark, ...(tables ? { tables } : {}) };
  }) };
  const names = all ? renames(out, (nm) => all(nm.ref, nm.sid !== undefined ? out.sheets.find((s) => s.id === nm.sid) : undefined)) : undefined;
  return names ? { ...out, names } : out;
}
export function renameSheet(book: Book, si: number, name: string): Book {
  const bad = sheetNameProblem(book, name, si), old = book.sheets[si].name, n = name.trim();
  if (bad) throw new Error(bad);
  if (n === old) return book;
  const next0 = rewrite(book, (f) => renameInFormula(f, old, n), (f) => renameInFormula(f, old, n)), names = renames(book, (nm) => renameInFormula(nm.ref, old, n));
  const next = { ...next0, sheets: next0.sheets.map((s2) => (s2.pivots?.some((pv) => pv.src?.sheet.toLowerCase() === old.toLowerCase()) ? { ...s2, pivots: s2.pivots.map((pv) => (pv.src?.sheet.toLowerCase() === old.toLowerCase() ? { ...pv, src: { ...pv.src, sheet: n } } : pv)) } : s2)) };
  const linked = { ...next, sheets: next.sheets.map((s2) => { const links = renameLinks(s2.links, old, n); return links === s2.links ? s2 : { ...s2, links }; }) };
  return recalc(logged(withSheet({ ...linked, ...(names ? { names } : {}) }, si, { ...linked.sheets[si], name: n }), { k: "rename", sid: book.sheets[si].id, from: old, to: n }), book);
}
export function deleteSheet(book: Book, si: number): Book {
  if (book.sheets.length < 2) throw new Error("A workbook needs at least one sheet.");
  const gone = book.sheets[si], lost = (gone.tables ?? []).map((t) => t.name);
  // references to its cells and to its tables become #REF!, as in Excel
  const cut = (f: string) => lost.reduce((x, t) => renameInSrefs(x, t, { table: t }, null), renameInFormula(f, gone.name, null));
  const cutBook = rewrite(book, cut, cut), next = { ...cutBook, sheets: cutBook.sheets.map((s2) => { const links = renameLinks(s2.links, gone.name, null); return links === s2.links ? s2 : { ...s2, links }; }) };
  // a name only that sheet could see goes with it; one that pointed at it now says #REF!, as in Excel
  const names = renames(next, (nm) => nm.ref, (nm) => nm.sid !== gone.id);
  return recalc(logged({ ...next, ...(names ? { names } : {}), sheets: next.sheets.filter((_, i) => i !== si) }, { k: "drop", sid: gone.id, name: gone.name }), book);
}
export function moveSheet(book: Book, from: number, to: number): Book {
  if (from === to || to < 0 || to >= book.sheets.length) return book;
  const sheets = book.sheets.slice(), [sh] = sheets.splice(from, 1);
  sheets.splice(to, 0, sh);
  return { ...book, sheets };
}

// ── Sizes and panes (nothing to recalculate) ─────────────
export function setColWidth(book: Book, si: number, cols: number[], px: number | null): Book {
  const sh = book.sheets[si], colW = new Map(sh.colW);
  for (const c of cols) { if (px === null) colW.delete(c); else colW.set(c, Math.max(8, Math.min(1200, Math.round(px)))); }
  return withSheet(book, si, sized(sh, { ...sh, colW, ...defaultWidths(sh, px === null ? cols : []) }));
}
/** A column back to the sheet's own width says so in the file too: the customWidth it was read with goes (else the
 *  width written for it would read back as one set by hand). */
function defaultWidths(sh: Sheet, cols: Iterable<number>): { colA?: Sheet["colA"] } {
  let colA = sh.colA;
  for (const c of cols) { const a = colA?.get(c); if (a && "customWidth" in a) { const m = new Map(colA); const { customWidth: _c, ...rest } = a; m.set(c, rest); colA = m; } }
  return colA === sh.colA ? {} : { colA };
}
export function setRowHeight(book: Book, si: number, rows: number[], px: number | null): Book {
  const sh = book.sheets[si], rowH = new Map(sh.rowH);
  let rowA = sh.rowA;
  for (const r of rows) {
    if (px === null) rowH.delete(r); else rowH.set(r, Math.max(8, Math.min(600, Math.round(px))));
    // a height set by hand stays put in Excel (customHeight); back to the default, the row fits its text again
    const a = rowA?.get(r);
    if (a && (px === null) === xbool(a.customHeight)) { const m = new Map(rowA); const { customHeight: _c, ...rest } = a; m.set(r, px === null ? rest : { ...a, customHeight: "1" }); rowA = m; }
  }
  return withSheet(book, si, sized(sh, { ...sh, rowH, ...(rowA !== sh.rowA ? { rowA } : {}) }));
}
/** A sheet whose rows or columns changed size: its absolute and oneCell anchors kept where (and as big as) they were. */
const sized = (before: Sheet, after: Sheet): Sheet => { const drawing = resizedDrawing(before, after); return drawing === after.drawing ? after : { ...after, drawing }; };
/** Whether a row (hidden by hand or by a filter) or a column is hidden. */
export const isHiddenLine = (sh: Sheet, axis: "row" | "col", i: number) => (axis === "row" ? !!sh.hideR?.has(i) || filterHidden(sh).has(i) : !!sh.hideC?.has(i));
/** Whether any line from..to is hidden (by hand or by a filter): one pass over what's hidden, however many lines that
 *  is (the whole sheet picked too). */
export function anyHidden(sh: Sheet, axis: "row" | "col", from: number, to: number): boolean {
  for (const set of axis === "row" ? [sh.hideR, filterHidden(sh)] : [sh.hideC]) for (const i of set ?? []) if (i >= from && i <= to) return true;
  return false;
}
/** The hidden lines Unhide also shows for lines from..to picked: the run of hidden ones right before them, and the one
 *  right after. Walks only those, never every hidden line (a sheet with 20,000 hidden rows costs what one with a few
 *  does: review round 11). */
export function hiddenNear(sh: Sheet, axis: "row" | "col", from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from - 1; i >= 0 && isHiddenLine(sh, axis, i); i--) out.push(i);
  if (isHiddenLine(sh, axis, to + 1)) out.push(to + 1);
  return out;
}
/** What Unhide shows for lines from..to picked: every line between, and the hidden ones right next to them
 *  (hiddenNear), as one span; worked out with a loop, however many there are (review round 13). */
export function unhideSpan(sh: Sheet, axis: "row" | "col", from: number, to: number): { from: number; to: number } {
  let lo = from, hi = to;
  for (const i of hiddenNear(sh, axis, from, to)) { if (i < lo) lo = i; if (i > hi) hi = i; }
  return { from: lo, to: hi };
}
/** Hide or show rows or columns (Excel's Hide / Unhide): the lines picked, or every line from..to. Unhide is one pass
 *  over what's hidden, however many lines are picked (the whole sheet too), and shows a row a filter hid as Excel's
 *  does, taken out of that filter's own state (a criterion the editor can't work out included; review round 12). */
export function setHidden(book: Book, si: number, axis: "row" | "col", lines: number[] | { from: number; to: number }, hide: boolean): Book {
  const sh = book.sheets[si], key = axis === "row" ? "hideR" : "hideC";
  const span = Array.isArray(lines) ? null : lines, picked = Array.isArray(lines) ? new Set(lines) : null;
  const isPicked = (i: number) => (span ? i >= span.from && i <= span.to : picked!.has(i));
  let next: Sheet;
  if (hide) {
    const set = new Set(sh[key] ?? []);
    if (span) for (let i = span.from; i <= span.to; i++) set.add(i); else for (const i of picked!) set.add(i);
    next = { ...sh, [key]: set.size ? set : undefined };
  } else {
    const set = new Set([...(sh[key] ?? [])].filter((i) => !isPicked(i)));
    next = { ...sh, [key]: set.size ? set : undefined };
    if (axis === "row") {
      const show = (r: number) => (isPicked(r) ? null : r);
      if (sh.filter?.hid) next = { ...next, filter: carryHid(sh.filter, sh.filter.range.r1, sh.filter.range, show) };
      if (sh.tables?.some((t) => t.hid)) next = { ...next, tables: sh.tables.map((t) => (t.hid ? carryHid(t, t.at.r1, filterRange(t), show) : t)) };
    }
  }
  return recalc(withSheet(book, si, sized(sh, next)), book); // SUBTOTAL(101…) leaves hidden rows out
}
export const setFreeze = (book: Book, si: number, rows: number, cols: number): Book => withSheet(book, si, { ...book.sheets[si], freeze: { rows: Math.max(0, Math.min(rows, 100)), cols: Math.max(0, Math.min(cols, 50)) } });

// ── Tables kept in step with their cells ─────────────────
const SUBTOTALS: Record<string, string> = { 101: "average", 102: "countNums", 103: "count", 104: "max", 105: "min", 107: "stdDev", 109: "sum", 110: "var" };
/** After cells changed: a table's header cells are its column names (a header typed over renames the column and the
 *  formulas that use it, as in Excel; an empty one is Column1…, a repeated one gets a number), and what its total row
 *  shows is what its columns say they total. */
export function syncTables(next: Book, prev: Book): Book {
  let book = next;
  next.sheets.forEach((sh0, si) => {
    if (!sh0.tables?.length) return;
    const was = prev.sheets.find((s) => s.id === sh0.id);
    if (was && was.chunks === sh0.chunks && was.tables === sh0.tables) return;
    let sh = book.sheets[si], changed = false;
    const renamed: { table: string; from: string; to: string }[] = [];
    const tables = sh.tables!.map((t) => {
      let cols = t.cols;
      if (t.header) {
        const typed = t.cols.map((col, i) => { const cell = getCell(sh, t.at.r1, t.at.c1 + i); return !cell || cell.v === null ? "" : cell.e ? String(cell.v) : shown(book, cell); });
        if (typed.some((x, i) => x !== t.cols[i].name)) {
          // the columns that didn't change keep their names; the changed ones are made unique around them
          const keep = typed.map((x, i) => x === t.cols[i].name), order = [...typed.keys()].sort((a, b) => Number(keep[b]) - Number(keep[a]));
          const fixed = uniqueNames(order.map((i) => typed[i] || `Column${i + 1}`)), names: string[] = [];
          order.forEach((i, k) => { names[i] = fixed[k]; });
          cols = t.cols.map((col, i) => { if (names[i] === col.name) return col; renamed.push({ table: t.name, from: col.name, to: names[i] }); return { ...col, name: names[i] }; });
        }
      }
      if (t.totals) { const next = cols.map((col, i) => {
        const cell = getCell(sh, t.at.r2, t.at.c1 + i);
        let fn: string | undefined, label: string | undefined, totalF: string | undefined;
        if (cell?.f !== undefined) {
          const m = /^SUBTOTAL\(\s*(\d+)\s*,\s*([^[\]]+)\[([^\]]*)\]\s*\)$/i.exec(cell.f);
          if (m && SUBTOTALS[m[1]] && m[2].toLowerCase() === t.name.toLowerCase() && m[3].replace(/'(.)/g, "$1").toLowerCase() === col.name.toLowerCase()) fn = SUBTOTALS[m[1]];
          else { fn = "custom"; totalF = cell.f; }
        } else if (cell && cell.v !== null && cell.v !== "") label = shown(book, cell);
        if (fn === col.fn && label === col.label && totalF === col.totalF) return col;
        const { fn: _f, label: _l, totalF: _t, ...rest } = col;
        return { ...rest, ...(fn ? { fn } : {}), ...(label !== undefined ? { label } : {}), ...(totalF !== undefined ? { totalF } : {}) };
      }); if (next.some((x, i) => x !== cols[i])) cols = next; }
      if (cols === t.cols) return t;
      changed = true;
      return { ...t, cols };
    });
    // (a header cell is the column's name as text: a number, a formula or a date typed or filled there becomes that)
    if (!changed) { const fixed = headersFixed(sh); if (fixed !== sh) book = withSheet(book, si, fixed); return; }
    sh = headersFixed({ ...sh, tables });
    book = withSheet(book, si, sh);
    // (all of one edit's renames at once, each table's columns as one mapping: headers swapped swap their references)
    if (renamed.length) {
      const byTable = new Map<string, Map<string, string>>();
      for (const r of renamed) { let m = byTable.get(r.table); if (!m) byTable.set(r.table, (m = new Map())); m.set(r.from.toLowerCase(), r.to); }
      book = rewrite(book, (f) => [...byTable].reduce((x, [table, m]) => renameColsInSrefs(x, table, m), f), true);
    }
  });
  return book;
}

// ── Undo ─────────────────────────────────────────────────
// Earlier Books share their untouched chunks with the current one, so a step usually costs one chunk. A step that
// moved everything (a sort, an inserted row) costs the whole sheet, so the list is capped by weight as well as length.
export type History = { past: { book: Book; w: number }[]; future: { book: Book; w: number }[] };
export const HISTORY_MAX = 100, HISTORY_WEIGHT = 1_500_000;
export const newHistory = (): History => ({ past: [], future: [] });
function weight(a: Book, b: Book): number {
  const other = new Map(b.sheets.map((s) => [s.id, s]));
  let w = 0;
  for (const sh of a.sheets) { const o = other.get(sh.id); for (const [k, ch] of sh.chunks) if (o?.chunks.get(k) !== ch) w += ch.size; }
  return w;
}
function trim(list: { book: Book; w: number }[]) {
  let total = list.reduce((n, e) => n + e.w, 0);
  while (list.length > HISTORY_MAX || (total > HISTORY_WEIGHT && list.length > 1)) total -= list.shift()!.w;
  return list;
}
/** Record the workbook as it was before a change. Undo and redo give back that very workbook, its results as they were
 *  (working it out again would turn a value Excel kept, such as one a circular reference held, into something else). */
export const remember = (h: History, before: Book, after: Book): History => (before === after ? h : { past: trim([...h.past, { book: before, w: weight(before, after) }]), future: [] });
export function undo(h: History, current: Book): { h: History; book: Book } | null {
  const last = h.past[h.past.length - 1];
  if (!last) return null;
  return { h: { past: h.past.slice(0, -1), future: [...h.future, { book: current, w: last.w }] }, book: last.book };
}
export function redo(h: History, current: Book): { h: History; book: Book } | null {
  const last = h.future[h.future.length - 1];
  if (!last) return null;
  return { h: { past: trim([...h.past, { book: current, w: last.w }]), future: h.future.slice(0, -1) }, book: last.book };
}
