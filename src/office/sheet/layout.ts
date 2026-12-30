// Where rows and columns sit on screen: positions from sizes that are mostly the default with a few exceptions
// (resized columns, tall rows, rows a filter hides), so a 50,000-row sheet needs no 50,000-entry table.
// Also the selection, which is two cells (where it started, where it reaches) and the rectangle between them. No DOM.
import { MAX_COLS, MAX_ROWS, bounds, colWidth, filterHidden, getCell, growToMerges, mergeAt, norm, rowHeight, type Rect, type Sheet } from "./model.ts";

export type Axis = { n: number; def: number; idx: number[]; cum: number[]; size: Map<number, number>; total: number };
export function makeAxis(n: number, def: number, custom: Iterable<[number, number]>): Axis {
  const size = new Map<number, number>();
  for (const [i, s] of custom) if (i < n && s !== def) size.set(i, s);
  const idx = [...size.keys()].sort((a, b) => a - b), cum: number[] = [0];
  for (const i of idx) cum.push(cum[cum.length - 1] + size.get(i)! - def);
  return { n, def, idx, cum, size, total: n * def + cum[cum.length - 1] };
}
/** Where index i starts (i may be n: the far edge). */
export function posOf(a: Axis, i: number): number {
  let lo = 0, hi = a.idx.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a.idx[mid] < i) lo = mid + 1; else hi = mid; }
  return i * a.def + a.cum[lo];
}
export const sizeOf = (a: Axis, i: number) => a.size.get(i) ?? a.def;
/** The index under a position (clamped to the axis). */
export function indexAt(a: Axis, px: number): number {
  let lo = 0, hi = a.n - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (posOf(a, mid) <= px) lo = mid; else hi = mid - 1; }
  return lo;
}
export function rowAxis(sh: Sheet, n: number): Axis {
  const custom: [number, number][] = [...sh.rowH];
  for (const r of filterHidden(sh)) custom.push([r, 0]);
  for (const r of sh.hideR ?? []) custom.push([r, 0]);
  return makeAxis(n, sh.dh ?? 24, custom);
}
export function colAxis(sh: Sheet, n: number): Axis {
  if (!sh.hideC?.size) return makeAxis(n, sh.dw ?? 96, sh.colW);
  const custom: [number, number][] = [...sh.colW];
  for (const c of sh.hideC) custom.push([c, 0]);
  return makeAxis(n, sh.dw ?? 96, custom);
}

// ── Selection ────────────────────────────────────────────
export type Pt = { r: number; c: number };
/** a = where the selection started (the active cell), b = where it reaches. */
export type Sel = { a: Pt; b: Pt; rect: Rect };
export function select(sh: Sheet, a: Pt, b: Pt = a): Sel {
  const whole = (a.c === 0 && b.c === MAX_COLS - 1) || (a.r === 0 && b.r === MAX_ROWS - 1);
  const raw = norm({ r1: a.r, c1: a.c, r2: b.r, c2: b.c });
  return { a, b, rect: whole ? raw : growToMerges(sh, raw) };
}
/** A block picked with the active cell left where it was (Ctrl+Space and Shift+Space keep it, as Excel does): the far
 *  corner the one across the block from it. */
export const pickKeeping = (a: Pt, rect: Rect): Sel => ({ a, b: { r: a.r === rect.r2 ? rect.r1 : rect.r2, c: a.c === rect.c2 ? rect.c1 : rect.c2 }, rect });
export const wholeRows = (q: Rect) => q.c1 === 0 && q.c2 >= MAX_COLS - 1;
export const wholeCols = (q: Rect) => q.r1 === 0 && q.r2 >= MAX_ROWS - 1;
/** The cell a merged block is shown and edited at. */
export const anchorOf = (sh: Sheet, p: Pt): Pt => { const m = mergeAt(sh, p.r, p.c); return m ? { r: m.r1, c: m.c1 } : p; };
const filled = (sh: Sheet, r: number, c: number) => { const cell = getCell(sh, r, c); return !!cell && (cell.v !== null || cell.f !== undefined); };
/** One step from a cell, over hidden rows and across merged blocks. */
export function step(sh: Sheet, p: Pt, dr: number, dc: number, rows: number, cols: number): Pt {
  const m = mergeAt(sh, p.r, p.c);
  let r = dr > 0 ? (m?.r2 ?? p.r) + 1 : dr < 0 ? (m?.r1 ?? p.r) - 1 : p.r, c = dc > 0 ? (m?.c2 ?? p.c) + 1 : dc < 0 ? (m?.c1 ?? p.c) - 1 : p.c;
  while (dr && r >= 0 && r < rows && rowHeight(sh, r) === 0) r += dr;
  while (dc && c >= 0 && c < cols && colWidth(sh, c) === 0) c += dc;
  if (r < 0 || c < 0 || r >= rows || c >= cols) return p;
  return { r, c };
}
/** ⌘-arrow: to the edge of the block of filled cells, or to the next filled cell, or to the end of the sheet's data. */
export function jump(sh: Sheet, p: Pt, dr: number, dc: number): Pt {
  const b = bounds(sh), lastR = Math.max(b.rows - 1, 0), lastC = Math.max(b.cols - 1, 0);
  const inside = (r: number, c: number) => r >= 0 && c >= 0 && r <= Math.max(lastR, p.r) && c <= Math.max(lastC, p.c);
  let r = p.r, c = p.c;
  if (!inside(r + dr, c + dc)) return p;
  if (filled(sh, r, c) && filled(sh, r + dr, c + dc)) { while (inside(r + dr, c + dc) && filled(sh, r + dr, c + dc)) { r += dr; c += dc; } return { r, c }; }
  r += dr; c += dc;
  while (inside(r + dr, c + dc) && !filled(sh, r, c)) { r += dr; c += dc; }
  if (!filled(sh, r, c)) return dr > 0 ? { r: Math.max(lastR, p.r), c } : dc > 0 ? { r, c: Math.max(lastC, p.c) } : { r: dr ? 0 : r, c: dc ? 0 : c };
  return { r, c };
}
