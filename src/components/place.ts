// Where a pop-up goes beside what opened it (a Menu's list, a Popover). Plain numbers in, numbers out, so it's tested
// without a browser (test/ui-parts.test.ts). No React and no DOM.

export type Box = { left: number; top: number; right: number; bottom: number };
export type Size = { width: number; height: number };
/** The window's size; `floor` is where the room ends at the bottom when something sits there (the status bar). */
export type View = { width: number; height: number; floor?: number };
export type Placed = { left: number; top: number; maxHeight: number; up: boolean };

/** Where a pop-up would rather go: under the opener (`below`, the default), above it (`above`: a composer's menu at the
 *  bottom of the window), or beside it at its end side (`beside`: a menu from a side rail, which would cover the rail
 *  under or over it). Each still flips when its side has no room and the other has more. */
export type Prefer = "below" | "above" | "beside";

/** Under the opener, lined up with its start (or its end), flipped above it when it doesn't fit below and there's more
 *  room above. It never leaves the window: kept `margin` from every edge, and given the room it has as `maxHeight` (the
 *  list scrolls inside when even the bigger side is too short). `prefer`: above first, or beside (Prefer). */
export function placeNear(opener: Box, size: Size, view: View, align: "start" | "end" = "start", gap = 4, margin = 6, prefer: Prefer = "below"): Placed {
  const floor = Math.min(view.height, view.floor ?? view.height);
  const width = Math.min(size.width, view.width - margin * 2);
  if (prefer === "beside") {
    // at the opener's end side (its start side when there's no room there), top edges in line, pushed up to fit
    const right = view.width - margin - opener.right - gap, left = opener.left - gap - margin;
    const x = width <= right || right >= left ? opener.right + gap : opener.left - gap - width;
    const maxHeight = Math.max(0, floor - margin * 2);
    const h = Math.min(size.height, maxHeight);
    const top = Math.max(margin, Math.min(opener.top, floor - margin - h));
    return { left: Math.max(margin, Math.min(x, view.width - width - margin)), top, maxHeight, up: false };
  }
  const below = floor - opener.bottom - gap - margin;
  const above = opener.top - gap - margin;
  const up = prefer === "above" ? !(size.height > above && below > above) : size.height > below && above > below;
  const maxHeight = Math.max(0, up ? above : below);
  const h = Math.min(size.height, maxHeight);
  const top = up ? opener.top - gap - h : opener.bottom + gap;
  const x = align === "end" ? opener.right - width : opener.left;
  const left = Math.max(margin, Math.min(x, view.width - width - margin));
  return { left, top: Math.max(margin, top), maxHeight, up };
}

/** A point (a right-click, a caret) as an opener with no size, or one line tall (`h`). */
export const pointBox = (x: number, y: number, h = 0): Box => ({ left: x, top: y, right: x, bottom: y + h });

/** The next item a key moves to in a list of `count` (arrows wrap; Home and End go to the ends); null for other keys. */
export function stepKey(key: string, at: number, count: number): number | null {
  if (!count) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return at < 0 ? 0 : (at + 1) % count;
  if (key === "ArrowUp") return at < 0 ? count - 1 : (at - 1 + count) % count;
  return null;
}
