// How a pointer gesture on the slide ends (a move, a resize, a turn, a line's end, a marquee, a crop). Only a pointerup
// after it moved commits what it did; a pointercancel (the system took the pointer: a scroll, a palm, a dialog) or the
// pointer capture lost without a pointerup puts everything back and commits nothing, as if it hadn't started. Stage.tsx
// ends every gesture through this, so no other way out of one can save it. Pure.
export type End = "up" | "cancel" | "lost";
/** What a gesture leaves to commit: what it did, on a pointerup after it moved; nothing on any other ending. */
export function gestureResult<T>(end: End, moved: boolean, did: T | null): T | null {
  return end === "up" && moved && did ? did : null;
}
