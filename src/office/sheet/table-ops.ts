// What a person does to an Excel table: Format as table, rename it, pick a style and what it shows (header row, total
// row, banded rows and columns, first and last column, filter buttons), sort it, convert it back to a plain range; and
// how a table looks on the grid. Each takes a Book and returns a new, recalculated one; what can't be done throws an
// Error written for the person at the keyboard (as ops.ts does). No DOM.
// Built from ECMA-376 Part 1, 18.5 (tables) and Microsoft's help articles on Excel tables (create a table, the total
// row, resize, convert to a range, structured references), checked against what Excel for Mac does with a file.
import { MAX_COLS, MAX_ROWS, bounds, eachCell, editor, filterHidden, getCell, inRect, norm, overlaps, parseRect, styleId, styleOf, withSheet, type Book, type Rect, type Sheet, type Style } from "./model.ts";
import { recalc } from "./engine.ts";
import { renamePivotSources } from "./pivot.ts";
import { arrayBlocks, refilter, rewrite, shiftCells, shown, sortRange } from "./ops.ts";
import { DEFAULT_STYLE, dataRows, freeTableName, headersFixed, nextTableId, renameInSrefs, srefsToA1, tableNameProblem, uniqueNames, type Table, type TStyle } from "./table.ts";
import { BUILTIN, customStyles, tableCell, tsStyle, type TsDef, type TsOpts } from "./table-style.ts";
import { OFFICE_THEME } from "./styles.ts";

const find = (book: Book, si: number, id: number) => { const t = book.sheets[si].tables?.find((x) => x.id === id); if (!t) throw new Error("That table isn't there any more."); return t; };
const put = (sh: Sheet, t: Table): Sheet => ({ ...sh, tables: (sh.tables ?? []).map((x) => (x.id === t.id ? t : x)) });
const rowEmpty = (sh: Sheet, r: number, c1: number, c2: number) => { for (let c = c1; c <= c2; c++) { const x = getCell(sh, r, c); if (x && (x.v !== null || x.f !== undefined)) return false; } return true; };
const free = (sh: Sheet, q: Rect, except?: number) => !sh.tables?.some((t) => t.id !== except && overlaps(t.at, q)) && !sh.merges.some((m) => overlaps(m, q)) && !sh.pivots?.some((p) => overlaps(p.at, q));

// ── Looks ────────────────────────────────────────────────
const customCache = new WeakMap<object, Record<string, TsDef>>();
/** A table style by name: the workbook's own first, then Excel's built-in ones. */
export function styleDef(book: Book, name: string | undefined): TsDef | undefined {
  if (!name) return undefined;
  const doc = book.pkg?.styles;
  let custom: Record<string, TsDef> = {};
  if (doc) { custom = customCache.get(doc) ?? customStyles(doc.root, doc.dxfs, book.pkg!.theme, doc.indexed); customCache.set(doc, custom); }
  return custom[name] ?? BUILTIN[name];
}
export const optsOf = (t: Table): TsOpts => ({ header: !!t.header, totals: !!t.totals, rows: !!t.style?.rows, cols: !!t.style?.cols, first: !!t.style?.first, last: !!t.style?.last });
/** How the sheet's tables look, cell by cell (the cell's own format goes on top); null when it has none. */
/** Where each row (or column) of a table sits once the hidden ones are left out: Excel bands what shows, so a filtered
 *  table still alternates. Returns the count that show and the place of each (a hidden one takes the next one's). */
function shownPlaces(from: number, to: number, hidden: (i: number) => boolean): { n: number; at: (i: number) => number } {
  const off: number[] = [];
  for (let i = from; i <= to; i++) if (hidden(i)) off.push(i);
  if (!off.length) return { n: to - from + 1, at: (i) => i - from };
  return { n: to - from + 1 - off.length, at: (i) => { let k = 0; while (k < off.length && off[k] < i) k++; return i - from - k; } };
}
/** How the sheet's tables look, cell by cell (the cell's own format goes on top); null when it has none. */
export function tableLook(book: Book, sh: Sheet): ((r: number, c: number) => Style | null) | null {
  if (!sh.tables?.length) return null;
  const theme = book.pkg?.theme ?? OFFICE_THEME;
  const hiddenRows = filterHidden(sh), rowOff = (r: number) => hiddenRows.has(r) || !!sh.hideR?.has(r), colOff = (c: number) => !!sh.hideC?.has(c);
  const parts = sh.tables.map((t) => ({ t, def: styleDef(book, t.style?.name), o: optsOf(t), rows: shownPlaces(t.at.r1, t.at.r2, rowOff), cols: shownPlaces(t.at.c1, t.at.c2, colOff), memo: new Map<number, Style>() })).filter((x) => x.def);
  if (!parts.length) return null;
  return (r, c) => {
    for (const p of parts) {
      if (!inRect(p.t.at, r, c)) continue;
      const rr = Math.min(p.rows.at(r), p.rows.n - 1), cc = Math.min(p.cols.at(c), p.cols.n - 1), k = rr * MAX_COLS + cc;
      let st = p.memo.get(k);
      if (!st) { st = tsStyle(tableCell(p.def!, p.rows.n, p.cols.n, p.o, rr, cc), theme); p.memo.set(k, st); }
      return st;
    }
    return null;
  };
}

// ── Making one ───────────────────────────────────────────
/** Format a block as a table (Excel's Insert > Table). With `header` its first row holds the column names; without,
 *  the row above becomes the header row (or a row is inserted for it) with Column1, Column2… */
export function makeTable(book: Book, si: number, range: Rect, header: boolean, style = DEFAULT_STYLE): Book {
  let sh = book.sheets[si], q = norm(range);
  const b = bounds(sh);
  if (q.r2 >= MAX_ROWS - 1) q = { ...q, r2: Math.max(q.r1 + 1, b.rows - 1) }; // a whole column: as far as it has data
  if (q.c2 >= MAX_COLS - 1) q = { ...q, c2: Math.max(q.c1, b.cols - 1) };
  const why = (x: Rect) => {
    const t = sh.tables?.find((y) => overlaps(y.at, x));
    if (t) return `Tables can't overlap: this runs into the table ${t.name}.`;
    if (sh.merges.some((m) => overlaps(m, x))) return "A table can't hold merged cells. Unmerge them first.";
    if (sh.pivots?.some((p) => overlaps(p.at, x))) return "A table can't sit on a pivot table.";
    if (arrayBlocks(sh).some((a) => overlaps(a, x))) return "Multi-cell array formulas aren't allowed in tables.";
    return null;
  };
  const bad = why(q);
  if (bad) throw new Error(bad);
  let next = book;
  if (!header) { // the header row goes above the data: the empty row there, or a new one
    const up = { ...q, r1: q.r1 - 1, r2: q.r1 - 1 };
    if (q.r1 > 0 && rowEmpty(sh, q.r1 - 1, q.c1, q.c2) && !why(up)) q = { ...q, r1: q.r1 - 1 };
    else { next = shiftCells(next, si, "row", q.r1, 1); q = { ...q, r2: q.r2 + 1 }; sh = next.sheets[si]; }
  }
  if (q.r2 === q.r1) { // a header row alone gets an empty row of data under it
    if (q.r1 + 1 >= MAX_ROWS || why({ ...q, r1: q.r1 + 1, r2: q.r1 + 1 })) throw new Error("A table needs a row for its data under the header row.");
    q = { ...q, r2: q.r1 + 1 };
  }
  // (a value an array spilled there isn't the cell's: that column is ColumnN, and the header blocks the spill)
  const texts = Array.from({ length: q.c2 - q.c1 + 1 }, (_, i) => { const cell = getCell(sh, q.r1, q.c1 + i); return header && cell && cell.v !== null && !cell.g ? (cell.e ? String(cell.v) : shown(next, cell)) : ""; });
  const t: Table = {
    id: nextTableId(next), name: freeTableName(next), at: q, header: 1, totals: 0, cols: uniqueNames(texts).map((name, i) => ({ id: i + 1, name })),
    style: { name: style, rows: 1, cols: 0, first: 0, last: 0 }, filter: {},
  };
  // a table brings its own filter buttons: the sheet's filter over the same cells goes, as in Excel
  const filter = sh.filter && overlaps(sh.filter.range, q) ? null : sh.filter;
  const out = headersFixed({ ...sh, filter, tables: [...(sh.tables ?? []), t] });
  return recalc(withSheet(next, si, out), book);
}

// ── Changing one ─────────────────────────────────────────
export type TablePatch = { name?: string; style?: Partial<TStyle>; totals?: boolean; header?: boolean; filter?: boolean };
const SUBTOTAL: Record<string, number> = { average: 101, countNums: 102, count: 103, max: 104, min: 105, stdDev: 107, sum: 109, var: 110 };
const escCol = (c: string) => c.replace(/[[\]#']/g, "'$&");
/** The total row's formula for a column's function (Excel's SUBTOTAL, which leaves out rows a filter hides). */
export const totalFormula = (t: Table, col: string, fn: string) => `SUBTOTAL(${SUBTOTAL[fn] ?? 109},${t.name}[${escCol(col)}])`;
export const TOTAL_FNS: [string, string][] = [["none", "None"], ["sum", "Sum"], ["average", "Average"], ["count", "Count"], ["countNums", "Count numbers"], ["max", "Max"], ["min", "Min"], ["stdDev", "Std dev"], ["var", "Var"]];
export function setTable(book: Book, si: number, id: number, p: TablePatch): Book {
  let next = book, t = find(book, si, id);
  if (p.name !== undefined && p.name.trim() !== t.name) {
    const bad = tableNameProblem(book, p.name, { si, id });
    if (bad) throw new Error(bad);
    const from = t.name, to = p.name.trim();
    t = { ...t, name: to };
    next = withSheet(next, si, put(next.sheets[si], t));
    next = rewrite(next, (f) => renameInSrefs(f, from, { table: from }, to), true); // every formula that names it follows
    // and so do a link to it (Sales[Qty] as a place) and a pivot table that reads it by name
    next = { ...next, sheets: next.sheets.map((s2) => (s2.links?.some((l) => l.loc) ? { ...s2, links: s2.links.map((l) => { if (!l.loc) return l; const loc = renameInSrefs(l.loc, from, { table: from }, to); return loc === l.loc ? l : { ...l, loc }; }) } : s2)) };
    next = renamePivotSources(next, from, to);
    t = find(next, si, id);
  }
  if (p.style) { t = { ...t, style: { rows: 1, cols: 0, first: 0, last: 0, ...(t.style ?? {}), ...p.style } }; next = withSheet(next, si, put(next.sheets[si], t)); }
  if (p.filter !== undefined && !!t.filter !== p.filter) { t = { ...t, filter: p.filter ? {} : null }; next = withSheet(next, si, put(next.sheets[si], t)); }
  if (p.totals !== undefined && !!t.totals !== p.totals) next = p.totals ? totalsOn(next, si, id) : totalsOff(next, si, id);
  if (p.header !== undefined && !!find(next, si, id).header !== p.header) next = p.header ? headerOn(next, si, id) : headerOff(next, si, id);
  // (its buttons gone, what its filter hid shows again; only its own filter, review round 12)
  if ((p.filter !== undefined && !p.filter) || (p.header !== undefined && !p.header)) next = withSheet(next, si, refilter(next, next.sheets[si], id));
  return recalc(next, book);
}
/** The total row: the row under the table (a new one when that row isn't empty), "Total" in the first column and a
 *  sum in the last, or what the columns said when the row was last shown. */
function totalsOn(book: Book, si: number, id: number): Book {
  let t = find(book, si, id), next = book;
  const below = t.at.r2 + 1;
  if (below >= MAX_ROWS) throw new Error("There's no room under the table for a total row.");
  const room = { r1: below, c1: t.at.c1, r2: below, c2: t.at.c2 };
  if (!rowEmpty(book.sheets[si], below, t.at.c1, t.at.c2) || !free(book.sheets[si], room)) { next = shiftCells(next, si, "row", below, 1); t = find(next, si, id); }
  const remembered = t.cols.some((c) => c.fn || c.label !== undefined);
  const cols = t.cols.map((c, i) => (remembered ? c : i === 0 && t.cols.length > 1 ? { ...c, label: "Total" } : i === t.cols.length - 1 ? { ...c, fn: "sum" } : c));
  t = { ...t, totals: 1, at: { ...t.at, r2: t.at.r2 + 1 }, cols };
  const ed = editor(next.sheets[si]);
  cols.forEach((c, i) => {
    const col = t.at.c1 + i, old = ed.get(t.at.r2, col), s = old?.s ? { s: old.s } : {};
    if (c.fn === "custom" && c.totalF) ed.set(t.at.r2, col, { v: null, f: c.totalF, ...s });
    else if (c.fn) ed.set(t.at.r2, col, { v: null, f: totalFormula(t, c.name, c.fn), ...s });
    else if (c.label !== undefined) ed.set(t.at.r2, col, { v: c.label, ...s });
  });
  return withSheet(next, si, put(ed.done(), t));
}
function totalsOff(book: Book, si: number, id: number): Book {
  const t = find(book, si, id), ed = editor(book.sheets[si]);
  for (let c = t.at.c1; c <= t.at.c2; c++) { const old = ed.get(t.at.r2, c); ed.set(t.at.r2, c, old?.s ? { v: null, s: old.s } : undefined); }
  return withSheet(book, si, put(ed.done(), { ...t, totals: 0, at: { ...t.at, r2: t.at.r2 - 1 } }));
}
/** Without a header row the names stay with the columns (formulas still use them); the row's cells are emptied. */
function headerOff(book: Book, si: number, id: number): Book {
  const t = find(book, si, id), ed = editor(book.sheets[si]);
  if (t.at.r2 - t.totals <= t.at.r1) throw new Error("A table needs a row of data besides its header row.");
  for (let c = t.at.c1; c <= t.at.c2; c++) { const old = ed.get(t.at.r1, c); ed.set(t.at.r1, c, old?.s ? { v: null, s: old.s } : undefined); }
  return withSheet(book, si, put(ed.done(), { ...t, header: 0, at: { ...t.at, r1: t.at.r1 + 1 } }));
}
function headerOn(book: Book, si: number, id: number): Book {
  let t = find(book, si, id), next = book;
  const up = { r1: t.at.r1 - 1, c1: t.at.c1, r2: t.at.r1 - 1, c2: t.at.c2 };
  if (t.at.r1 === 0 || !rowEmpty(book.sheets[si], up.r1, up.c1, up.c2) || !free(book.sheets[si], up, id)) { next = shiftCells(next, si, "row", t.at.r1, 1); t = find(next, si, id); }
  t = { ...t, header: 1, at: { ...t.at, r1: t.at.r1 - 1 } };
  return withSheet(next, si, headersFixed(put(next.sheets[si], t)));
}

// ── Sorting, converting ──────────────────────────────────
/** Sort a table's rows of data by one of its columns (the header and total rows stay where they are). */
export function sortTable(book: Book, si: number, id: number, col: number, desc: boolean): Book {
  const t = find(book, si, id), d = dataRows(t);
  return d.r2 > d.r1 ? sortRange(book, si, { r1: d.r1, c1: t.at.c1, r2: d.r2, c2: t.at.c2 }, col, desc, false) : book;
}
/** Excel's Convert to Range: the cells stay, with the table's look kept as their own format; formulas that named the
 *  table name its cells instead ($A$2:$A$9); the filter buttons go. */
export function convertToRange(book: Book, si: number, id: number): Book {
  const t = find(book, si, id), sh = book.sheets[si], def = styleDef(book, t.style?.name), theme = book.pkg?.theme ?? OFFICE_THEME;
  const ed = editor(sh), n = t.at.r2 - t.at.r1 + 1, m = t.at.c2 - t.at.c1 + 1, o = optsOf(t);
  if (def) for (let r = t.at.r1; r <= t.at.r2; r++) for (let c = t.at.c1; c <= t.at.c2; c++) {
    const look = tsStyle(tableCell(def, n, m, o, r - t.at.r1, c - t.at.c1), theme);
    if (!Object.keys(look).length) continue;
    const cell = ed.get(r, c), own = styleOf(book, cell), merged: Style = { ...look };
    for (const [k, v] of Object.entries(own)) if (v !== undefined) (merged as Record<string, unknown>)[k] = v; // the cell's own format wins
    const s = styleId(book, merged);
    if (s !== (cell?.s ?? 0)) ed.set(r, c, { ...(cell ?? { v: null }), s });
  }
  let next = withSheet(book, si, { ...ed.done(), tables: sh.tables!.filter((x) => x.id !== id) });
  next = rewrite(next, (f, s2, r, c) => srefsToA1(f, book, t.name, s2?.id ?? sh.id, { r: r ?? 0, c: c ?? 0 }), (f) => srefsToA1(f, book, t.name, sh.id, { r: 0, c: 0 }));
  const after = next.sheets[si];
  next = withSheet(next, si, after.tables?.length ? after : { ...after, tables: undefined }); // (what its filter hid shows: that went with the table)
  return recalc(next, book);
}
/** The table's name as the Name Box shows it, and the block it covers. */
export const tablesIn = (book: Book) => book.sheets.flatMap((sh, si) => (sh.tables ?? []).map((t) => ({ si, t })));
export const isTableStyle = (book: Book, name: string) => !!styleDef(book, name);
export const customStyleNames = (book: Book) => { const doc = book.pkg?.styles; return doc ? Object.keys(customCache.get(doc) ?? customStyles(doc.root, doc.dxfs, book.pkg!.theme, doc.indexed)) : []; };
