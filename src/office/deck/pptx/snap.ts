// Smart guides while shapes are dragged, as PowerPoint shows them: when the dragged box's left, centre or right (top,
// middle or bottom) comes within a few points of the slide's edges or middle, or of another shape's, it snaps there and
// a guide line is drawn through it. Pure; units are slide points.
export type Box = { x: number; y: number; w: number; h: number };
export type Snap = { dx: number; dy: number; gx: number[]; gy: number[] };

/** How far to move `box` to meet the nearest line (within `tol`), on each axis, and the lines it then sits on. */
export function snapBox(box: Box, others: Box[], slide: { w: number; h: number }, tol: number, axes = { x: true, y: true }): Snap {
  const xs = [0, slide.w / 2, slide.w, ...others.flatMap((o) => [o.x, o.x + o.w / 2, o.x + o.w])];
  const ys = [0, slide.h / 2, slide.h, ...others.flatMap((o) => [o.y, o.y + o.h / 2, o.y + o.h])];
  const pick = (mine: number[], lines: number[]) => {
    let best: number | null = null;
    for (const m of mine) for (const l of lines) { const d = l - m; if (Math.abs(d) <= tol && (best === null || Math.abs(d) < Math.abs(best))) best = d; }
    return best;
  };
  const dx = axes.x ? pick([box.x, box.x + box.w / 2, box.x + box.w], xs) : null;
  const dy = axes.y ? pick([box.y, box.y + box.h / 2, box.y + box.h], ys) : null;
  const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
  // every line the snapped box now touches gets a guide (an edge and the middle can both line up)
  const on = (mine: number[], lines: number[]) => [...new Set(lines.filter((l) => mine.some((m) => near(m, l))).map((l) => Math.round(l * 100) / 100))];
  const bx = box.x + (dx ?? 0), by = box.y + (dy ?? 0);
  return {
    dx: dx ?? 0, dy: dy ?? 0,
    gx: dx === null ? [] : on([bx, bx + box.w / 2, bx + box.w], xs),
    gy: dy === null ? [] : on([by, by + box.h / 2, by + box.h], ys),
  };
}
/** The box around several boxes. */
export const around = (bs: Box[]): Box => {
  const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
};
