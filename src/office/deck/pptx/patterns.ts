// The preset pattern fills (a:pattFill, ECMA-376 Part 1 §20.1.10, ST_PresetPatternVal): each an 8 × 8 tile of
// foreground and background, drawn here from what its name says (5% of the tile, light horizontal lines, small
// checks…), written for this code: the percentages by ordered dithering (a Bayer matrix, built below), the rest as
// lines, grids and shapes a cell at a time. Pure; Render.tsx paints them in the fill's two colours.

/** The side of one cell of a pattern's tile, in slide points: a screen pixel at 96 to the inch, as an 8 × 8 pattern
 *  shows on screen at 100% (PowerPoint's own scale not measured: no deck these edits write has a pattern fill). */
export const PATTERN_CELL = 0.75;

const m = (a: number, n: number) => ((a % n) + n) % n;
// an 8 × 8 Bayer matrix (each step: the matrix four times over, 4M, 4M + 2, 4M + 3, 4M + 1): its cells take the values
// 0–63 spread evenly, so the cells under k are k / 64 of the tile, as evenly scattered as eight rows allow
const BAYER = (() => {
  let b = [[0]];
  for (let n = 1; n < 8; n *= 2) b = [...b.map((r) => [...r.map((v) => 4 * v), ...r.map((v) => 4 * v + 2)]), ...b.map((r) => [...r.map((v) => 4 * v + 3), ...r.map((v) => 4 * v + 1)])];
  return b;
})();
const pct = (p: number) => (x: number, y: number) => BAYER[y][x] < Math.round((p / 100) * 64);
const W = [2, 1, 0, 0, 1, 2, 3, 3], ZZ = [0, 1, 2, 3, 3, 2, 1, 0], SH = [7, 7, 6, 5, 4, 3, 1, 0];
const dmnd = (x: number, y: number) => Math.abs(x - 3.5) + Math.abs(y - 3.5);
const at = (cells: [number, number][]) => (x: number, y: number) => cells.some(([cx, cy]) => cx === x && cy === y);

/** Each preset's cells: true where the foreground goes (x across, y down, 0 to 7). */
export const PATTERNS: Record<string, (x: number, y: number) => boolean> = {
  pct5: pct(5), pct10: pct(10), pct20: pct(20), pct25: pct(25), pct30: pct(30), pct40: pct(40), pct50: pct(50), pct60: pct(60), pct70: pct(70), pct75: pct(75), pct80: pct(80), pct90: pct(90),
  // lines: a plain one every 8 cells, light every 4, narrow every 2, dark 2 cells thick every 4, dashed half-length
  horz: (_x, y) => y === 0, ltHorz: (_x, y) => m(y, 4) === 0, narHorz: (_x, y) => m(y, 2) === 0, dkHorz: (_x, y) => m(y, 4) < 2, dashHorz: (x, y) => (y === 0 && x < 4) || (y === 4 && x >= 4),
  vert: (x) => x === 0, ltVert: (x) => m(x, 4) === 0, narVert: (x) => m(x, 2) === 0, dkVert: (x) => m(x, 4) < 2, dashVert: (x, y) => (x === 0 && y < 4) || (x === 4 && y >= 4),
  // diagonals: down (top left to bottom right) and up, plain, light, dark, wide, dashed
  dnDiag: (x, y) => m(x - y, 8) === 0, upDiag: (x, y) => m(x + y, 8) === 7,
  ltDnDiag: (x, y) => m(x - y, 4) === 0, ltUpDiag: (x, y) => m(x + y, 4) === 3,
  dkDnDiag: (x, y) => m(x - y, 4) < 2, dkUpDiag: (x, y) => m(x + y, 4) >= 2,
  wdDnDiag: (x, y) => m(x - y, 8) < 3, wdUpDiag: (x, y) => m(x + y, 8) >= 5,
  dashDnDiag: (x, y) => m(x - y, 4) === 0 && m(x + y, 8) < 4, dashUpDiag: (x, y) => m(x + y, 4) === 3 && m(x - y, 8) < 4,
  // grids and checks
  cross: (x, y) => x === 0 || y === 0, lgGrid: (x, y) => x === 0 || y === 0, smGrid: (x, y) => m(x, 4) === 0 || m(y, 4) === 0,
  diagCross: (x, y) => m(x - y, 8) === 0 || m(x + y, 8) === 7, dotGrid: (x, y) => (y === 0 && m(x, 2) === 0) || (x === 0 && m(y, 2) === 0),
  smCheck: (x, y) => m((x >> 1) + (y >> 1), 2) === 0, lgCheck: (x, y) => m((x >> 2) + (y >> 2), 2) === 0,
  trellis: (x, y) => m(x + y, 4) === 0 || m(x - y, 4) === 0,
  // scattered bits: confetti small (single cells) and large (2 × 2)
  smConfetti: at([[0, 0], [5, 1], [2, 3], [7, 4], [4, 6], [1, 7]]),
  lgConfetti: (x, y) => [[0, 0], [5, 2], [2, 5], [6, 6]].some(([cx, cy]) => m(x - cx, 8) < 2 && m(y - cy, 8) < 2),
  // bricks, laid flat (each row of bricks shifted half a brick) and on the diagonal
  horzBrick: (x, y) => m(y, 4) === 0 || (x === 0 && y < 4) || (x === 4 && y >= 4),
  diagBrick: (x, y) => m(x + y, 8) === 7 || (m(x - y, 8) === 4 && m(x + y, 8) < 4),
  // diamonds: solid, open (their outlines meeting tile to tile), dotted
  solidDmnd: (x, y) => dmnd(x, y) <= 3, openDmnd: (x, y) => dmnd(x, y) === 4, dotDmnd: (x, y) => dmnd(x, y) === 4 && m(x, 2) === 0,
  // a plaid: two half-shaded bands crossing
  plaid: (x, y) => (y < 4 || x < 4) && m(x + y, 2) === 0,
  // a sphere: a round ball lit from the top left (its highlight left out)
  sphere: (x, y) => (x - 4) ** 2 + (y - 4) ** 2 <= 12 && (x - 3) ** 2 + (y - 3) ** 2 > 2,
  // woven strands, divots, shingles, waves and zigzags
  weave: (x, y) => (x < 4 ? m(x + y, 8) < 2 : m(x - y, 8) < 2),
  divot: at([[2, 1], [3, 1], [6, 5], [7, 5]]),
  shingle: (x, y) => y === SH[x] || (x === 0 && y < 7),
  wave: (x, y) => y === W[x] || y === W[x] + 4,
  zigZag: (x, y) => y === ZZ[x] || y === ZZ[x] + 4,
};

/** A preset's foreground as an SVG path of `cell`-sized squares over its 8 × 8 tile (an unknown name: 50%). */
export function patternPath(prst: string, cell = PATTERN_CELL): string {
  const f = PATTERNS[prst] ?? PATTERNS.pct50;
  let d = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (f(x, y)) d += `M${x * cell} ${y * cell}h${cell}v${cell}h${-cell}Z`;
  return d;
}
