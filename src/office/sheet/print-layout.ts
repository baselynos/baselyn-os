// A sheet laid out on paper the way Excel prints it (and makes its PDF): the print area (the sheet's _xlnm.Print_Area,
// each of its areas on pages of its own, else the cells in use and as far as the drawings over them reach), cut into
// pages across and down where the columns and rows no longer fit between the margins at the scale (a percent, or the
// largest whole percent that fits the pages wide and tall asked for, never above 100), a page break put in by hand
// starting a new page (not in a direction fitted to a number of pages), the rows and columns repeated on every page after the one they're
// on (_xlnm.Print_Titles), the pages in the order asked (down then over, or over then down; blank pages at the very end
// left out, as Excel leaves them out), and centred when asked. No DOM.
// Sizes on paper are Excel for Mac's, as its PDFs measure them (it prints at 72 to the inch): a column is its width in
// characters of the workbook font's digit width, the digit width a whole number of points, by ECMA-376's own formula
// (Part 1 §18.3.1.13, col @width); a row set by hand is its height in points; a row Excel sizes itself prints as tall as
// its tallest font's line (its wrapped lines too), not the height the file gives it for the screen.
// Built from ECMA-376 Part 1 §18.3.1.62–63 (pageMargins, pageSetup: paperSize, orientation, scale, fitToWidth /
// fitToHeight), §18.3.1.70 (printOptions), §18.3.1.73 / 18.3.1.14 (rowBreaks, colBreaks), §18.3.1.81 (sheetFormatPr),
// §18.2.5 (the built-in names), Microsoft's help on scaling a sheet to fit, print titles and page breaks, and Excel for
// Mac's PDFs of test workbooks (column and row sizes, where the words sit, which blank pages it leaves out).
import { COL_W, ROW_H, baseFont, bounds, eachCell, filterHidden, type Book, type Rect, type Sheet, type Style } from "./model.ts";
import { parse } from "./formula.ts";
import { formatValue } from "./format.ts";
import { MARGINS, printName, printTitles, type Margins, type Print } from "./print.ts";
import type { Anchor } from "./drawing.ts";
import { textPt, wrapLines } from "./textlayout.ts";
export { textPt };

/** Paper sizes in points (width, height, portrait), by Excel's paperSize: Letter, Tabloid, Legal, A3, A4, A5. */
export const PAPER_PT: Record<number, [number, number]> = { 1: [612, 792], 3: [792, 1224], 5: [612, 1008], 8: [841.89, 1190.55], 9: [595.28, 841.89], 11: [419.53, 595.28] };
export type Page = {
  /** The page's own rows and columns, and the ones repeated on it (print titles) before them. */
  rows: number[]; cols: number[]; titleRows: number[]; titleCols: number[];
  /** Paper size and margins (points), the scale, and where the cells start (the top-left of what's printed, the row and
   *  column headings first when they're printed). */
  w: number; h: number; m: Margins; scale: number; x0: number; y0: number;
  /** Row and column headings' sizes (points, before scaling; 0 when they aren't printed). */
  headW: number; headH: number;
};
export const ptOf = (px: number) => px * 0.75;
/** The family a chart's SVG names for its words when it goes into a PDF (ChartView's chartSvg maps its own to it). */
export const CHART_FONT = "Helvetica";

// ── Sizes on paper ───────────────────────────────────────
const SERIF = /times|cambria|georgia|garamond|palatino|book antiqua|serif/i, MONO = /courier|consolas|menlo|monaco|mono/i, ARIAL = /arial|helvetica|verdana|tahoma|segoe/i;
/** A font's line on paper (points): its size times its line spacing, rounded up, as Excel for Mac sizes a row to it. */
export const linePt = (family: string, size: number) => Math.ceil(size * (MONO.test(family) ? 1.14 : ARIAL.test(family) || SERIF.test(family) ? 1.15 : 1.22) - 1e-9);
/** The workbook font's digit width on paper: a whole number of points (Excel for Mac's pixels at 72 to the inch). */
export function digitPt(book: Book): number {
  const b = baseFont(book), em = /aptos narrow/i.test(b.name) ? 0.5 : /aptos/i.test(b.name) ? 0.55 : MONO.test(b.name) ? 0.6 : ARIAL.test(b.name) ? 0.556 : SERIF.test(b.name) ? 0.5 : 0.507;
  return Math.max(1, Math.round(b.size * em));
}
/** Each column's width and row's height on paper (points at 100 %; 0 when hidden), and where each starts (the widths
 *  of the ones before it added up). */
export type Sizes = { col: (c: number) => number; row: (r: number) => number; colX: (c: number) => number; rowY: (r: number) => number };
const sizeCache = new WeakMap<Sheet, { styles: unknown; sizes: Sizes }>();
/** A row of the sheet's default height on paper (points). */
const row0 = (book: Book, si: number) => { const sh = book.sheets[si]; return Math.round(ptOf(sh.dh ?? ROW_H) * (sh.dhAuto ? 0.93 : /aptos/i.test(baseFont(book).name) ? 0.95 : 0.9)); };
/** A sheet's sizes on paper (cached while the sheet and the styles are the same). */
export function printSizes(book: Book, si: number): Sizes {
  const sh = book.sheets[si], hit = sizeCache.get(sh);
  if (hit && hit.styles === book.styles) return hit.sizes;
  const M = digitPt(book), base = baseFont(book), hidden = filterHidden(sh);
  const cols = new Map<number, number>();
  const col = (c: number) => {
    if (sh.hideC?.has(c)) return 0;
    let w = cols.get(c);
    if (w === undefined) {
      const px = sh.colW.get(c);
      // the width in characters as the file has it (the editor keeps pixels at 7 to a character, 5 more for the padding)
      const chars = px === undefined && sh.bcw !== undefined ? sh.bcw + 5 / M : ((px ?? sh.dw ?? COL_W) - 5) / 7;
      w = Math.max(0, Math.floor(((256 * chars + Math.floor(128 / M)) / 256) * M));
      cols.set(c, w);
    }
    return w;
  };
  // a row Excel sizes itself: as tall as the tallest line in it (wrapped words as many lines as they take)
  const tall = new Map<number, number>();
  eachCell(sh, (r, c, cell) => {
    const st: Style = cell.s ? book.styles.list[cell.s] ?? {} : {};
    if (cell.v === null && !st.size) return;
    const fam = st.font ?? base.name, size = st.size ?? base.size;
    let lines = 1;
    if (st.wrap && cell.v !== null && !sh.merges.some((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2)) {
      // (the lines the PDF prints: textlayout.ts)
      lines = wrapLines(formatValue(cell.v, st.nf).text, Math.max(1, col(c) - 5), true, (t) => textPt(t, fam, !!st.b, size)).length;
    }
    const h = Math.ceil(lines * size * (linePt(fam, size) / size) - 1e-9);
    if (h > (tall.get(r) ?? 0)) tall.set(r, h);
  });
  // Excel for Mac prints a row at 93 % of its height, in whole points (15 pt prints 14, 16 prints 15, 27 prints 25), and
  // the rows of a sheet's own default height set by hand at 90 % in Calibri, 95 % in Aptos Narrow (18 prints 16 and 17:
  // measured in its PDFs); a row of the default height grows to a taller line in it (a bigger font, wrapped words)
  const row = (r: number) => {
    if (hidden.has(r) || sh.hideR?.has(r)) return 0;
    const px = sh.rowH.get(r);
    if (px !== undefined) return Math.round(ptOf(px) * 0.93);
    return Math.max(row0(book, si), tall.get(r) ?? 0);
  };
  // where each starts: the sizes before it added up, kept as far as asked for
  const sum = (size: (i: number) => number) => { const at = [0]; return (i: number) => { while (at.length <= i) at.push(at[at.length - 1] + size(at.length - 1)); return at[i]; }; };
  const sizes = { col, row, colX: sum(col), rowY: sum(row) };
  sizeCache.set(sh, { styles: book.styles, sizes });
  return sizes;
}

// ── What prints ──────────────────────────────────────────
/** The blocks a sheet prints: its print area's ranges, else the cells in use, the merged blocks they start and the
 *  drawings and sparklines over them (none for an empty sheet). */
export function printAreas(book: Book, si: number): Rect[] {
  const sh = book.sheets[si], name = printName(book, sh.id, "area"), used = usedRange(sh);
  if (name) {
    // a print area prints as it's set (charts and pictures in it too, cells or none); one of whole columns or rows as
    // far as the sheet is used (review round 17)
    const refs = parse(name.ref).refs.filter((r) => !r.sheet || r.sheet.toLowerCase() === sh.name.toLowerCase());
    if (refs.length) return refs.map((r) => ({ r1: r.r1, c1: r.c1, r2: r.kind === "cols" ? Math.max(r.r1, used.rows - 1) : r.r2, c2: r.kind === "rows" ? Math.max(r.c1, used.cols - 1) : r.c2 }));
  }
  return used.rows && used.cols ? [{ r1: 0, c1: 0, r2: used.rows - 1, c2: used.cols - 1 }] : [];
}
/** How far a sheet is used: the cells in use, and as far as the charts, pictures, shapes and sparklines over them reach
 *  and the merged blocks they start (Excel prints those too). */
function usedRange(sh: Sheet): { rows: number; cols: number } {
  const b = bounds(sh);
  let rows = b.rows, cols = b.cols;
  for (const it of sh.drawing?.items ?? []) {
    const far = farCorner(sh, it.anchor);
    if (far) { rows = Math.max(rows, far.r + 1); cols = Math.max(cols, far.c + 1); }
  }
  for (const g of sh.spark ?? []) for (const x of g.items) { rows = Math.max(rows, x.r + 1); cols = Math.max(cols, x.c + 1); }
  for (const m of sh.merges) if (m.r1 < rows && m.c1 < cols) { rows = Math.max(rows, m.r2 + 1); cols = Math.max(cols, m.c2 + 1); } // (a merged block whole)
  return { rows, cols };
}
/** The cell a drawing's bottom-right corner is in (its second corner, or its size walked over the columns and rows as
 *  the grid sizes them). */
function farCorner(sh: Sheet, a: Anchor): { r: number; c: number } | null {
  if (a.k === "two" && a.to) return { r: a.to.r, c: a.to.c }; // (its second corner's cell, even when the drawing ends at its edge: Excel prints it)
  if (!a.ext) return null;
  const cw = (c: number) => (sh.hideC?.has(c) ? 0 : sh.colW.get(c) ?? sh.dw ?? COL_W) || 1e-9, rh = (r: number) => (sh.hideR?.has(r) ? 0 : sh.rowH.get(r) ?? sh.dh ?? ROW_H) || 1e-9;
  const walk = (from: number, d: number, size: (i: number) => number, max: number) => { let i = from, left = d; while (i < max && left > size(i)) { left -= size(i); i++; } return i; };
  if (a.k === "abs") return { c: walk(0, ((a.at?.x ?? 0) + a.ext.cx) / 9525, cw, 16384), r: walk(0, ((a.at?.y ?? 0) + a.ext.cy) / 9525, rh, 1048576) };
  return { c: walk(a.from.c, (a.from.dx + a.ext.cx) / 9525, cw, 16384), r: walk(a.from.r, (a.from.dy + a.ext.cy) / 9525, rh, 1048576) };
}
/** Lines (rows or columns) cut into pages: a new page when the next one wouldn't fit in the room a page starting at
 *  its first line has (`room`: less the titles repeated there), or where a break was put in by hand; a line wider than
 *  the room gets a page of its own. Hidden lines (size 0) go along unprinted. */
function split(lines: number[], size: (i: number) => number, room: (first: number) => number, breaks: ReadonlySet<number>): number[][] {
  const out: number[][] = [];
  let cur: number[] = [], used = 0, has = 0;
  for (const i of lines) {
    const s = size(i);
    if (cur.length && (breaks.has(i) || (s > 0 && used + s > has + 1e-6))) { out.push(cur); cur = []; used = 0; }
    if (!cur.length) has = room(i);
    cur.push(i); used += s;
  }
  if (cur.length) out.push(cur);
  return out;
}
const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
/** Every page of a sheet, in the order they print. */
export function layoutPages(book: Book, si: number): Page[] {
  const sh = book.sheets[si], p: Print = sh.print ?? {}, m = p.margins ?? MARGINS.normal, { col, row } = printSizes(book, si);
  const [pw, ph] = PAPER_PT[p.paper ?? 1] ?? PAPER_PT[1], land = p.orient === "landscape", w = land ? ph : pw, h = land ? pw : ph;
  const printW = w - (m.l + m.r) * 72, printH = h - (m.t + m.b) * 72;
  const t = printTitles(book, sh.id), tRows = t.rows ? range(t.rows[0], t.rows[1]) : [], tCols = t.cols ? range(t.cols[0], t.cols[1]) : [];
  // row and column headings: a row of letters as tall as a row of the sheet's default height, a column of row numbers
  // as wide as the last one's digits, three at least (Excel for Mac's PDFs)
  const headH = p.headings ? row0(book, si) : 0, M = digitPt(book);
  // page breaks put in by hand: fitting to pages lets go of them only in a direction given a number of pages; one left
  // to take as many as it needs (0) keeps them. Excel's PDF of a sheet fitted 1 page wide, any number tall, with a row
  // break and a column break put in by hand: the row break kept (3 pages), the column break let go (the next Excel
  // batch, r17p-fit-breaks; Codex's "Fit To lets go of every break" was right only for the direction it fits)
  const rb = new Set(p.fit?.h ? [] : p.rowBreaks ?? []), cb = new Set(p.fit?.w ? [] : p.colBreaks ?? []);
  const shown = drawnAt(book, sh);
  const out: Page[] = [];
  for (const q of printAreas(book, si)) {
    const headW = p.headings ? M * Math.max(3, String(q.r2 + 1).length) + 5 : 0;
    const rows = range(q.r1, q.r2), cols = range(q.c1, q.c2);
    const sumC = (cs: number[]) => cs.reduce((x, c) => x + col(c), 0), sumR = (rs: number[]) => rs.reduce((x, r) => x + row(r), 0);
    // (a page's room is what's between the margins, less the headings and the titles repeated on a page starting there)
    const cut = (scale: number) => ({
      across: split(cols, col, (first) => printW / scale - headW - sumC(tCols.filter((c) => c < first)), cb),
      down: split(rows, row, (first) => printH / scale - headH - sumR(tRows.filter((r) => r < first)), rb),
    });
    // the scale: as asked, or (fit to) the largest whole percent at which the pages are no more than asked, from 100 down
    let scale = Math.min(4, Math.max(0.1, (p.scale ?? 100) / 100)), pages = cut(scale);
    if (p.fit) {
      const ok = (x: ReturnType<typeof cut>) => (!p.fit!.w || x.across.length <= p.fit!.w) && (!p.fit!.h || x.down.length <= p.fit!.h);
      for (let pct = 100; pct >= 10; pct--) { scale = pct / 100; pages = cut(scale); if (ok(pages)) break; }
    }
    // the title rows (columns) repeat on every page that starts after them; on the pages they're on, they're themselves
    const area: Page[] = [];
    // down, then over (Excel's default), or over, then down (pageOrder)
    const order = p.order === "over" ? pages.down.flatMap((rs) => pages.across.map((cs) => [cs, rs] as const)) : pages.across.flatMap((cs) => pages.down.map((rs) => [cs, rs] as const));
    for (const [cs, rs] of order) {
      const tr = tRows.filter((r) => r < rs[0]), tc = tCols.filter((c) => c < cs[0]);
      const cw = (headW + sumC(tc) + sumC(cs)) * scale, chh = (headH + sumR(tr) + sumR(rs)) * scale;
      area.push({
        rows: rs, cols: cs, titleRows: tr, titleCols: tc, w, h, m, scale, headW, headH,
        x0: m.l * 72 + (p.hCenter ? Math.max(0, (printW - cw) / 2) : 0), y0: m.t * 72 + (p.vCenter ? Math.max(0, (printH - chh) / 2) : 0),
      });
    }
    // a page of hidden rows or hidden columns only prints nothing, and Excel leaves it out wherever it falls (gate
    // review: a page break or a print area over hidden rows made a blank page)
    for (let k = area.length - 1; k >= 0; k--) if (area[k].rows.every((r) => row(r) === 0) || area[k].cols.every((c) => col(c) === 0)) area.splice(k, 1);
    // blank pages at the end print nothing, and Excel leaves them out (a sheet with nothing to show prints no page)
    const blank = (pg: Page) => !shown.some((x) => x.r2 >= pg.rows[0] && x.r1 <= pg.rows[pg.rows.length - 1] && x.c2 >= pg.cols[0] && x.c1 <= pg.cols[pg.cols.length - 1]);
    while (area.length && blank(area[area.length - 1])) area.pop();
    out.push(...area);
  }
  return out;
}
/** What a page can show: the cells holding something or with a look of their own (a fill or a border), merged blocks
 *  and the drawings' cells. */
function drawnAt(book: Book, sh: Sheet): Rect[] {
  const out: Rect[] = [];
  eachCell(sh, (r, c, cell) => {
    const st: Style | undefined = cell.s ? book.styles.list[cell.s] : undefined;
    if ((cell.v !== null && cell.v !== "") || st?.fill || st?.bt || st?.br || st?.bb || st?.bl) out.push({ r1: r, c1: c, r2: r, c2: c });
  });
  out.push(...sh.merges);
  for (const g of sh.spark ?? []) for (const x of g.items) out.push({ r1: x.r, c1: x.c, r2: x.r, c2: x.c });
  for (const it of sh.drawing?.items ?? []) {
    const far = farCorner(sh, it.anchor);
    if (far && it.anchor.k !== "abs") out.push({ r1: it.anchor.from.r, c1: it.anchor.from.c, r2: far.r, c2: far.c });
  }
  return out;
}
