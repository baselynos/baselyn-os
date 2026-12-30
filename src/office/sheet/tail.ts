// A block of values as the functions see it (review round 9, class B): what it holds at its top-left, rows of values
// (`Arr`), maybe fewer than it is, its true size, and past what it holds, runs: rectangles of one value each that
// together are exactly the rest. A whole column of a sheet holding five rows is five values and one run of blanks; an
// operator, IF, IFERROR, CHOOSE, a lifted function over it keeps what it makes of each run (A:A="" is TRUE all the way
// down), and blocks of different lengths laid over each other give runs with breaks where each one ends (#N/A past the
// shorter). Everything that reads such a block reads it through here: one place at a time (cellAt), what lies past
// what it holds counted at once (tailOf, zip), cut (slice), or laid out in full for what can't read it otherwise (full).
// No DOM; a block nothing clipped is a plain array.
import { errOf, type Arr, type Item } from "./functions.ts";

/** A run of one value over rows r1..r2 and columns c1..c2 (inclusive), past what a block holds. */
export type Run = { r1: number; r2: number; c1: number; c2: number; v: Item };
type Box = { r1: number; r2: number; c1: number; c2: number };
const META = new WeakMap<Arr, { h: number; w: number; runs?: Run[] }>();
const heldCols = (m: Arr) => (m.length ? m[0].length : 0);

/** The places of an h × w block past what `m` holds: the rows below it, then the columns to the right of its rows. */
function rest(m: Arr, h: number, w: number): Box[] {
  const R = Math.min(m.length, h), C = Math.min(heldCols(m), w), out: Box[] = [];
  if (R < h && w > 0) out.push({ r1: R, r2: h - 1, c1: 0, c2: w - 1 });
  if (C < w && R > 0) out.push({ r1: 0, r2: R - 1, c1: C, c2: w - 1 });
  return out;
}
/** `m` as an h × w block, its runs what lies past what it holds (none given: blanks, as a block of cells has). */
export function sized(m: Arr, h: number, w: number, runs?: Run[]): Arr {
  if (h === m.length && w === heldCols(m)) return m;
  META.set(m, { h, w, ...(runs && runs.some((q) => q.v !== null) ? { runs } : {}) });
  return m;
}
/** `m` as an h × w block with one value (`fill`, blank by default) everywhere past what it holds. */
export const sizedArr = (m: Arr, h: number, w: number, fill: Item = null): Arr => sized(m, h, w, fill === null ? undefined : rest(m, h, w).map((q) => ({ ...q, v: fill })));
/** An array's true size (rows, columns). */
export const sizeOf = (m: Arr): readonly [number, number] => { const x = META.get(m); return x ? [x.h, x.w] : [m.length, heldCols(m)]; };
/** What lies past what an array holds, as runs (blanks for a block of cells: one run below, one to the right). */
export function runsOf(m: Arr): Run[] {
  const x = META.get(m);
  return !x ? [] : x.runs ?? rest(m, x.h, x.w).map((q) => ({ ...q, v: null }));
}
/** Whether anything past what an array holds isn't blank (so what reads it can't take the part held for all of it). */
export const hasTail = (m: Arr) => !!META.get(m)?.runs;
/** The value at a place of an array as Excel sees it (undefined past its true size). */
export function cellAt(m: Arr, r: number, c: number): Item | undefined {
  const row = m[r];
  if (row !== undefined && c < row.length) return row[c];
  const x = META.get(m), [h, w] = sizeOf(m);
  if (r < 0 || c < 0 || r >= h || c >= w) return undefined;
  if (!x?.runs) return null;
  for (const q of x.runs) if (r >= q.r1 && r <= q.r2 && c >= q.c1 && c <= q.c2) return q.v;
  return null;
}
/** How many places of an array lie past what it holds. */
export const pastHeld = (m: Arr): number => { const [h, w] = sizeOf(m); return h * w - Math.min(m.length, h) * Math.min(heldCols(m), w); };
/** Every value past what an array holds, with how many places hold it. */
export function tailOf(m: Arr): [Item, number][] {
  const out = new Map<Item, number>();
  for (const q of runsOf(m)) out.set(q.v, (out.get(q.v) ?? 0) + (q.r2 - q.r1 + 1) * (q.c2 - q.c1 + 1));
  return [...out.entries()].filter(([, n]) => n > 0);
}

/** One place of a value laid over a block of `h` × `w` (a side of one laid along it, #N/A past its edge). */
export function at2(m: Arr, r: number, c: number): Item {
  const [h, w] = sizeOf(m), rr = h === 1 ? 0 : r, cc = w === 1 ? 0 : c;
  return rr >= h || cc >= w ? errOf("#N/A") : cellAt(m, rr, cc) ?? null;
}
/** Blocks laid over each other (each as at2 reads it): every place within what any of them holds, one at a time
 *  (`one`), and the rest in rectangles where every one of them holds a single value (`many`, with how many places).
 *  The breaks of the rectangles are where any of them changes: what it holds ends, a run starts or ends, its true size
 *  ends (#N/A past it), and every place of a side of one laid along a block it doesn't reach. */
export function zip(ms: readonly Arr[], one: (r: number, c: number, vals: Item[]) => void, many: (q: Box, vals: Item[], count: number) => void): { H: number; W: number; R: number; C: number } {
  const sz = ms.map(sizeOf), H = Math.max(0, ...sz.map((d) => d[0])), W = Math.max(0, ...sz.map((d) => d[1]));
  let R = 0, C = 0;
  ms.forEach((m, k) => { const [h, w] = sz[k]; R = Math.max(R, h === 1 ? 1 : Math.min(h, m.length)); C = Math.max(C, w === 1 ? 1 : Math.min(w, heldCols(m))); });
  R = Math.min(R, H); C = Math.min(C, W);
  const val = (k: number, r: number, c: number): Item => at2(ms[k], r, c);
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) one(r, c, ms.map((_, k) => val(k, r, c)));
  if (R * C < H * W) {
    const rows = new Set([0, R, H]), cols = new Set([0, C, W]);
    ms.forEach((m, k) => {
      const [h, w] = sz[k];
      if (h > 1 && h < H) rows.add(h);
      if (w > 1 && w < W) cols.add(w);
      for (const q of runsOf(m)) { if (h > 1) { rows.add(q.r1); rows.add(q.r2 + 1); } if (w > 1) { cols.add(q.c1); cols.add(q.c2 + 1); } }
      // a side of one laid along a block it doesn't reach: what it holds changes along it, place by place
      if (h === 1 && w > 1) for (let c = 0; c <= Math.min(heldCols(m), w); c++) cols.add(c);
      if (w === 1 && h > 1) for (let r = 0; r <= Math.min(m.length, h); r++) rows.add(r);
    });
    const rs = [...rows].filter((x) => x >= 0 && x <= H).sort((a, b) => a - b), cs = [...cols].filter((x) => x >= 0 && x <= W).sort((a, b) => a - b);
    for (let i = 0; i + 1 < rs.length; i++) for (let j = 0; j + 1 < cs.length; j++) {
      const q = { r1: rs[i], r2: rs[i + 1] - 1, c1: cs[j], c2: cs[j + 1] - 1 };
      if (q.r2 < q.r1 || q.c2 < q.c1 || (q.r2 < R && q.c2 < C)) continue;
      many(q, ms.map((_, k) => val(k, q.r1, q.c1)), (q.r2 - q.r1 + 1) * (q.c2 - q.c1 + 1));
    }
  }
  return { H, W, R, C };
}
/** Worked out place by place over blocks laid over each other (an operator, a lifted function, IF over a block): the
 *  places held one by one, the rest once per run, so the answer is a block with runs of its own. */
export function placewise(ms: readonly Arr[], fn: (vals: Item[]) => Item): Arr {
  const out: Arr = [], runs: Run[] = [];
  const { H, W } = zip(ms, (r, c, vals) => { (out[r] ??= [])[c] = fn(vals); }, (q, vals) => { runs.push({ ...q, v: fn(vals) }); });
  return sized(out, H, W, runs);
}
/** Rows r1..r2 and columns c1..c2 (inclusive, inside its true size) of an array, as a block of its own: what it held
 *  there, and its runs cut to fit. */
export function slice(m: Arr, r1: number, r2: number, c1: number, c2: number): Arr {
  const R = m.length, C = heldCols(m), hr = Math.min(r2, R - 1), hc = Math.min(c2, C - 1);
  const held = r1 <= hr && c1 <= hc ? m.slice(r1, hr + 1).map((row) => row.slice(c1, hc + 1)) : [];
  const runs: Run[] = [];
  for (const q of runsOf(m)) {
    const a = Math.max(q.r1, r1), b = Math.min(q.r2, r2), c = Math.max(q.c1, c1), d = Math.min(q.c2, c2);
    if (a <= b && c <= d) runs.push({ r1: a - r1, r2: b - r1, c1: c - c1, c2: d - c1, v: q.v });
  }
  return sized(held, r2 - r1 + 1, c2 - c1 + 1, runs);
}
/** An array laid out in full: what it held, and every place past it from its runs. Past `most` places, #NUM! (what
 *  reads it can't take the part held for all of it, and a block that big can't be laid out). */
export function full(m: Arr, most = 1 << 22): Arr | Error {
  if (!META.has(m)) return m;
  const [h, w] = sizeOf(m);
  if (h * w > most) return errOf("#NUM!");
  const out: Arr = Array.from({ length: h }, (_, r) => { const row: Item[] = new Array(w).fill(null); const held = m[r]; if (held) for (let c = 0; c < Math.min(held.length, w); c++) row[c] = held[c]; return row; });
  for (const q of META.get(m)!.runs ?? []) for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) out[r][c] = q.v;
  return out;
}
/** A one-row or one-column array as a list: what it holds, then each run as one entry at its first place (`from`) and
 *  its last (`to`), in order along it. For a lookup: a run is found as its first place forwards, its last backwards. */
export function lineOf(m: Arr): { held: Item[]; runs: { from: number; to: number; v: Item }[]; n: number } {
  const [h, w] = sizeOf(m), down = h > 1 || w === 1, n = down ? h : w;
  const held = down ? m.map((row) => row[0] ?? null) : (m[0] ?? []).slice();
  const runs = runsOf(m).filter((q) => (down ? q.c1 === 0 : q.r1 === 0)).map((q) => (down ? { from: q.r1, to: q.r2, v: q.v } : { from: q.c1, to: q.c2, v: q.v })).sort((a, b) => a.from - b.from);
  return { held: held.slice(0, n), runs, n };
}
