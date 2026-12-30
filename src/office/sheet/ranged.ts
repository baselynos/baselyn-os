// Rules and validation (anything kept over ranges with formulas written for its first cell) when their cells move,
// shrink or split: every cell keeps reading what it read (or, moving along, what's as far from it as before), and a
// block is split wherever its cells no longer read alike, each part's formulas written for its own first cell. Shared
// by cut and paste, sort, clearing part of a rule, and the rest (ops.ts, cf.ts, dv.ts). Excel's own rules fragment
// the same way (test/fixtures/office/sheet/excel-cf-oracle.xlsx).
import { sameRect, type Rect } from "./model.ts";
import { cutFormula, parse, shiftFormula, tokens, type CutMove } from "./formula.ts";

/** Where a part of a rule's or validation's range goes when cells move: its new place, and `e`, how far it moved while
 *  the cells its formulas read stayed where they were (cut and paste); [0, 0] when they move along with it (a sort). */
export type Placed = { q: Rect; e: readonly [number, number] };
/** A rule or validation block whose cells moved: its ranges as `place` puts them (a range may split or go), split in
 *  one block per way its references went, each block's formulas written for its own first cell (they're relative to
 *  it), so every cell reads what it read, or what's as far from it as before when they moved along. Excel's own rules
 *  fragment the same way. The block itself when nothing about it changed. */
export function placeRanged<B extends { ranges: readonly Rect[] }>(b: B, place: (q: Rect) => readonly Placed[], map: (b: B, fn: (f: string) => string) => B): B[] {
  const a0 = b.ranges[0];
  if (!a0) return [b];
  const groups = new Map<string, { e: readonly [number, number]; ranges: Rect[] }>();
  let same = true;
  b.ranges.forEach((q) => {
    const to = place(q);
    if (to.length !== 1 || to[0].e[0] || to[0].e[1] || to[0].q.r1 !== q.r1 || to[0].q.c1 !== q.c1 || to[0].q.r2 !== q.r2 || to[0].q.c2 !== q.c2) same = false;
    for (const p of to) { const k = `${p.e[0]},${p.e[1]}`; let g = groups.get(k); if (!g) groups.set(k, (g = { e: p.e, ranges: [] })); g.ranges.push(p.q); }
  });
  if (same) return [b];
  return [...groups.values()].map(({ e, ranges }) => {
    const dr = ranges[0].r1 - a0.r1 - e[0], dc = ranges[0].c1 - a0.c1 - e[1], moved = { ...b, ranges };
    return dr || dc ? map(moved, (f) => shiftFormula(f, dr, dc)) : moved;
  });
}
/** A rule or validation block where cells were cut and pasted, as Excel moves one (Excel's own answers:
 *  test/fixtures/office/sheet/excel-cf-oracle.xlsx): each cell's formulas are read as that cell's own formula would be
 *  (a reference into the block follows it, one to the pasted-over cells is #REF!), `place` says where each part of a
 *  range goes (`moved`: it went along with the block), and the block is split wherever its cells no longer read alike
 *  (A1 reading B1, cut from B1 to A2, reads A2 on its own, apart from the cells below it that still read column B).
 *  Worked out over pieces cut at every row and column where a reference can start or stop meeting the block, so a
 *  rule on whole columns costs a handful of pieces, not a million cells. */
export function cutRanged<B extends { ranges: readonly Rect[] }>(b: B, home: string, m: CutMove, place: (q: Rect) => readonly { q: Rect; moved: boolean }[], map: (b: B, fn: (f: string) => string) => B): B[] {
  const dest = { r1: m.at.r1 + m.dr, c1: m.at.c1 + m.dc, r2: m.at.r2 + m.dr, c2: m.at.c2 + m.dc };
  return rebaseRanged(b, map,
    (q) => place(q).map((p) => ({ q: p.q, dr: p.moved ? m.dr : 0, dc: p.moved ? m.dc : 0 })),
    (f) => cutFormula(f, home, m),
    (ref) => [m.at.r1, m.at.r2, dest.r1, dest.r2, ref.r1, ref.r2, ref.r1 + m.dr, ref.r2 + m.dr],
    (ref) => [m.at.c1, m.at.c2, dest.c1, dest.c2, ref.c1, ref.c2, ref.c1 + m.dc, ref.c2 + m.dc]);
}
/** The engine of cutRanged, for any change: `place` says where each part of a range goes (dr, dc: how far it moved),
 *  `change` rewrites one cell's own formula (written for that cell) as the change does, and `rowsAt` / `colsAt` name
 *  the rows (columns) where what a reference reads can change, so the ranges are cut into pieces there and each piece
 *  is read once. Pieces that read alike are one block again, its formulas written for its first cell. */
export function rebaseRanged<B extends { ranges: readonly Rect[] }>(b: B, map: (b: B, fn: (f: string) => string) => B,
  place: (q: Rect) => readonly { q: Rect; dr: number; dc: number }[], change: (f: string) => string,
  rowsAt: (ref: import("./formula.ts").Ref) => number[], colsAt: (ref: import("./formula.ts").Ref) => number[]): B[] {
  const a0 = b.ranges[0];
  if (!a0) return [b];
  const fs: string[] = [];
  map(b, (f) => { fs.push(f); return f; });
  // where a piece starts: every row (column) at which some reference's relative end meets one of the places named
  const rowCuts = new Set<number>(), colCuts = new Set<number>();
  for (const f of fs) for (const ref of parse(f).refs) {
    const rows = rowsAt(ref), cols = colsAt(ref);
    if (ref.kind !== "cols") for (const [e, abs] of [[ref.r1, ref.a & 1], [ref.r2, ref.a & 4]] as const) if (!abs) for (const v of rows) { rowCuts.add(a0.r1 + v - e); rowCuts.add(a0.r1 + v - e + 1); }
    if (ref.kind !== "rows") for (const [e, abs] of [[ref.c1, ref.a & 2], [ref.c2, ref.a & 8]] as const) if (!abs) for (const v of cols) { colCuts.add(a0.c1 + v - e); colCuts.add(a0.c1 + v - e + 1); }
  }
  const spans = (lo: number, hi: number, cuts: Set<number>): [number, number][] => {
    const at = [...cuts].filter((x) => x > lo && x <= hi).sort((x, y) => x - y), out: [number, number][] = [];
    let start = lo;
    for (const x of at) { out.push([start, x - 1]); start = x; }
    out.push([start, hi]);
    return out;
  };
  /** A formula's shape as read from its own cell: its references relative to that cell where they're relative. */
  const shape = (f: string, r: number, c: number) => tokens(f).map((t) => {
    if (t.k !== "ref" || !t.ref) return t.s;
    const x = t.ref, rel = (v: number, abs: number, o: number) => (abs ? `$${v}` : `${v - o}`);
    return `[${x.sheet?.toLowerCase() ?? ""}|${x.kind}|${rel(x.r1, x.a & 1, r)},${rel(x.c1, x.a & 2, c)}:${rel(x.r2, x.a & 4, r)},${rel(x.c2, x.a & 8, c)}]`;
  }).join("");
  const groups = new Map<string, { ranges: Rect[]; fs: string[] }>();
  let pieces = 0;
  const parts = b.ranges.flatMap((q) => place(q));
  for (const p of parts) pieces += spans(p.q.r1, p.q.r2, rowCuts).length * spans(p.q.c1, p.q.c2, colCuts).length;
  const whole = pieces > 4000; // more than that: each part read at its first cell
  for (const p of parts) {
    const rs = whole ? [[p.q.r1, p.q.r2] as [number, number]] : spans(p.q.r1, p.q.r2, rowCuts), cs = whole ? [[p.q.c1, p.q.c2] as [number, number]] : spans(p.q.c1, p.q.c2, colCuts);
    for (const [r1, r2] of rs) for (const [c1, c2] of cs) {
      const out = fs.map((f) => change(shiftFormula(f, r1 - a0.r1, c1 - a0.c1)));
      const key = out.map((f) => shape(f, r1 + p.dr, c1 + p.dc)).join("\u0000");
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { ranges: [], fs: out }));
      g.ranges.push({ r1: r1 + p.dr, c1: c1 + p.dc, r2: r2 + p.dr, c2: c2 + p.dc });
    }
  }
  const tidy = (rs: Rect[]) => { // pieces joined back where they meet edge to edge (the first one stays first: it's what the formulas are written for)
    const out = rs.map((q) => ({ ...q }));
    for (let again = true; again;) {
      again = false;
      for (let i = 0; i < out.length && !again; i++) for (let j = i + 1; j < out.length && !again; j++) {
        const x = out[i], y = out[j];
        if (x.c1 === y.c1 && x.c2 === y.c2 && y.r1 === x.r2 + 1) { x.r2 = y.r2; out.splice(j, 1); again = true; }
        else if (x.r1 === y.r1 && x.r2 === y.r2 && y.c1 === x.c2 + 1) { x.c2 = y.c2; out.splice(j, 1); again = true; }
      }
    }
    return out;
  };
  const list = [...groups.values()].map((g) => ({ ranges: tidy(g.ranges), fs: g.fs }));
  if (list.length === 1 && list[0].ranges.length === b.ranges.length && list[0].ranges.every((q, i) => sameRect(q, b.ranges[i])) && list[0].fs.every((f, i) => f === fs[i])) return [b];
  return list.map((g) => { let i = 0; return map({ ...b, ranges: g.ranges }, () => g.fs[i++]); });
}
/** A block with part of its ranges taken away (`cut`): what's left keeps reading what it read, its formulas written for
 *  its new first cell (a rule on A1:A3 reading B1, cleared from A1, reads B2 from A2). */
export function shrinkRanged<B extends { ranges: readonly Rect[] }>(b: B, rest: (q: Rect) => readonly Rect[], map: (b: B, fn: (f: string) => string) => B): B[] {
  return placeRanged(b, (q) => rest(q).map((x) => ({ q: x, e: [0, 0] as const })), map).filter((x) => x.ranges.length);
}
