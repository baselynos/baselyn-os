// How Excel searches a row or a column when it's told the data is in order: MATCH with 1 or -1, LOOKUP, VLOOKUP and
// HLOOKUP with TRUE (`approxIndex`), and XMATCH and XLOOKUP's binary searches (`binaryIndex`). Over data that isn't in
// order the answer is whatever the search's own steps find, so these are those steps, read off Excel's own answers
// (round 17's lookup oracle: unsorted columns and rows with blanks, text, TRUE and errors among the numbers, whole
// columns, and one value among others at every place of 12 and 13, which shows which places a search looks at).
// No DOM; one search for every function that searches this way.
import type { Item } from "./functions.ts";

/** A row or a column to search: what it holds from its first place, and runs of one value past that (a whole column's
 *  blanks, or what an operator made of them), `n` places in all (tail.ts lineOf). */
export type Line = { held: readonly Item[]; runs: readonly { from: number; to: number; v: Item }[]; n: number };

/** The kind of value a search compares like with like: numbers, text, TRUE / FALSE; null for a blank or an error,
 *  which an approximate search steps past. */
const kindOf = (v: Item): 0 | 1 | 2 | null => (typeof v === "number" ? 0 : typeof v === "string" ? 1 : typeof v === "boolean" ? 2 : null);
/** Two values of one kind in Excel's order (text whatever its case). */
const order = (a: Item, b: Item): number => {
  if (typeof a === "string" && typeof b === "string") { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
  return (a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0;
};

/** The value at place `i` (0-based) of a line. */
export function valueAt(line: Line, i: number): Item {
  if (i < line.held.length) return line.held[i] ?? null;
  const rs = line.runs;
  let lo = 0, hi = rs.length - 1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (rs[m].to < i) lo = m + 1; else if (rs[m].from > i) hi = m - 1; else return rs[m].v; }
  return null;
}

/** For each kind, the places of what a line holds of that kind, in order (worked out once per line). */
const PLACES = new WeakMap<Line, number[][]>();
function placesOf(line: Line): number[][] {
  let p = PLACES.get(line);
  if (!p) {
    p = [[], [], []];
    line.held.forEach((v, i) => { const k = kindOf(v); if (k !== null) p![k].push(i); });
    PLACES.set(line, p);
  }
  return p;
}
/** The first place from `i` to `hi` holding a value of `kind`, or -1: what the line holds, then its runs. */
function nextOfKind(line: Line, i: number, hi: number, kind: 0 | 1 | 2): number {
  const ps = placesOf(line)[kind];
  let lo = 0, top = ps.length;
  while (lo < top) { const m = (lo + top) >> 1; if (ps[m] < i) lo = m + 1; else top = m; }
  if (lo < ps.length && ps[lo] <= hi) return ps[lo];
  for (const r of line.runs) {
    if (r.to < i || r.from > hi || r.from < line.held.length) continue;
    if (kindOf(r.v) === kind) return Math.max(r.from, i);
  }
  return -1;
}

/** Excel's search of data said to be in order (MATCH 1, LOOKUP, VLOOKUP and HLOOKUP TRUE; `down`: MATCH -1, falling
 *  data): the place of the last value no greater than `key` (`down`: no less), or -1. It halves the places it hasn't
 *  ruled out, looking at the middle one (rounded down); where that holds a blank, an error or a value of another kind
 *  than the key it looks on from there for the first of the key's kind before the end of what's left, and when there's
 *  none it goes on in the half before. A value equal to the key is taken with the equal values right after it (the
 *  last of a run of the same key). Excel's answers this follows: 999s with one 1 at every place of 12 and 13 found
 *  only where the halving looks (places 1, 3, 6 of 12; 1, 3, 7 of 13), the same 1 among blanks or words found at every
 *  place, MATCH(3,{1,5,3,2,8,4},1) 3, MATCH(9.99E+307,A:A) the last number of a column. (Taking the last of a run of
 *  equal keys is unverified: no oracle case has one, so the next lookup round asks.) */
export function approxIndex(line: Line, key: Item, down = false): number {
  const kind = kindOf(key);
  if (kind === null) return -1;
  let lo = 0, hi = line.n - 1, found = -1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    let j = mid;
    if (kindOf(valueAt(line, mid)) !== kind) {
      j = nextOfKind(line, mid, hi, kind);
      if (j < 0) { hi = mid - 1; continue; }
    }
    const c = order(valueAt(line, j), key);
    if (c === 0) {
      let k = j;
      while (k + 1 < line.n && kindOf(valueAt(line, k + 1)) === kind && order(valueAt(line, k + 1), key) === 0) k++;
      return k;
    }
    if (down ? c > 0 : c < 0) { found = j; lo = j + 1; }
    else hi = mid - 1;
  }
  return found;
}

/** Excel's order for a binary search over everything (XMATCH and XLOOKUP's search modes 2 and -2): numbers, then
 *  text, then TRUE and FALSE, then errors, then blanks (a blank is greater than any number: XMATCH(4,…,1,2) finds a
 *  blank cell as the next larger, Excel's answer). */
const rankOf = (v: Item): number => (v === null ? 4 : typeof v === "number" ? 0 : typeof v === "string" ? 1 : typeof v === "boolean" ? 2 : 3);
function total(a: Item, b: Item): number {
  const ra = rankOf(a), rb = rankOf(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0 || ra === 1 || ra === 2) return order(typeof a === "boolean" ? Number(a) : a, typeof b === "boolean" ? Number(b) : b);
  return 0;
}
/** XMATCH / XLOOKUP's binary search (search mode 2, or -2 for falling data): the halving alone, every place in Excel's
 *  order (`total`), the middle rounded down; `mode` 0 exact, -1 exact or the next smaller, 1 exact or the next larger.
 *  -1 when nothing fits. Excel's answers: over 1 5 3 _ 2 8 _ 4 7 6 _ 9, XMATCH(4,…,0,2) #N/A, (4,…,-1,2) 3, (4,…,1,2) 4
 *  (the blank). */
export function binaryIndex(line: Line, key: Item, mode: number, down = false): number {
  let lo = 0, hi = line.n - 1, cand = -1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2), c = total(valueAt(line, mid), key);
    if (c === 0) return mid;
    // (a value before the key in the line's order: the key is after it)
    const before = down ? c > 0 : c < 0;
    if (before) { if (mode === (down ? 1 : -1)) cand = mid; lo = mid + 1; }
    else { if (mode === (down ? -1 : 1)) cand = mid; hi = mid - 1; }
  }
  return cand;
}
