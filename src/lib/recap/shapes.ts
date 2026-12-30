// The sums behind the recap's drawings, on their own so a test can hold them to account.
/** What one dot stands for, so there are always enough of them to look like a lot and never too many to see. */
export function dotUnit(n: number): { unit: number; dots: number } {
  let unit = 1;
  for (let i = 0; n / unit > 520 && i < 60; i++) unit = [1, 2, 5][(i + 1) % 3] * 10 ** Math.floor((i + 1) / 3); // (1, 2, 5, 10, 20, …)
  return { unit, dots: Math.max(1, Math.round(n / unit)) };
}
export type Tile = { x: number; y: number; w: number; h: number };
/** Up to four blocks as big as their numbers: the first on top across the whole width, the rest under it. No block gets
 *  so thin its words don't fit. */
export function tiles(n: number[], x: number, y: number, w: number, h: number, gap: number): Tile[] {
  const [a = 1, ...rest] = n, under = rest.reduce((s, v) => s + v, 0);
  if (!rest.length) return [{ x, y, w, h }];
  const top = Math.max(0.36, Math.min(0.62, a / (a + under))) * (h - gap), out: Tile[] = [{ x, y, w, h: top }], yy = y + top + gap, hh = h - top - gap;
  if (rest.length === 1) return [...out, { x, y: yy, w, h: hh }];
  const left = Math.max(0.42, Math.min(0.62, rest[0] / under)) * (w - gap), xx = x + left + gap, ww = w - left - gap;
  out.push({ x, y: yy, w: left, h: hh });
  if (rest.length === 2) return [...out, { x: xx, y: yy, w: ww, h: hh }];
  const first = Math.max(0.42, Math.min(0.58, rest[1] / (rest[1] + rest[2]))) * (hh - gap);
  return [...out, { x: xx, y: yy, w: ww, h: first }, { x: xx, y: yy + first + gap, w: ww, h: hh - first - gap }];
}
