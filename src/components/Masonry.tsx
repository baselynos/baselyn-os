// A newest-first gallery that reads newest at the top: each tile, in order, goes into whichever column is shortest so
// far, so the first ones run across the top row and older ones settle lower, whatever their shapes. (CSS columns fill
// the first column top to bottom, then the next, so a new image pushed everything down the left side.) Tiles are
// placed from their known shape (`ratio` = height ÷ width) before any image loads, so nothing jumps as they arrive.
// As many columns as `cols` asks for, fewer where one would be narrower than `min` px (a phone), like `.masonry`.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type MasonryItem = { key: string; ratio: number; node: ReactNode };

const GAP = 10;

export function Masonry({ cols, items, min = 220 }: { cols: number; items: MasonryItem[]; min?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const n = Math.max(1, Math.min(cols, width ? Math.floor((width + GAP) / (min + GAP)) : cols));
  const colW = width ? (width - GAP * (n - 1)) / n : min;
  const columns: MasonryItem[][] = Array.from({ length: n }, () => []);
  const heights = new Array(n).fill(0);
  for (const it of items) {
    const c = heights.indexOf(Math.min(...heights)); // the shortest column; the leftmost of equals
    columns[c].push(it);
    heights[c] += colW * (Number.isFinite(it.ratio) && it.ratio > 0 ? it.ratio : 1) + GAP;
  }
  return (
    <div ref={ref} className="masonry-cols" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
      {columns.map((col, c) => <div key={c}>{col.map((it) => <div key={it.key}>{it.node}</div>)}</div>)}
    </div>
  );
}

/** "9:16" → 16/9 (height ÷ width); anything else → 1. */
export const ratioOf = (aspect: string | null | undefined) => {
  const [w, h] = String(aspect ?? "").split(":").map(Number);
  return w > 0 && h > 0 ? h / w : 1;
};
