// Pen input for the PDF editor: what a pointer event means (draw, erase, scroll, nothing) and the shape of a stroke.
// No DOM: it takes plain { pointerType, pointerId, pressure, x, y, buttons } events, so it is tested with made-up ones.
// Rules it keeps:
//  - Palm rejection. The first time a pen touches, fingers stop drawing: a touch scrolls (and two pinch), the pen draws.
//    "Draw with finger" turns finger drawing back on. While the pen is down a touch does nothing at all.
//  - A pen's pressure (and tilt, where the device reports it) sets the stroke width. A mouse or finger has no pressure,
//    so width follows speed instead.
//  - The pen's eraser end or barrel button erases; so does the eraser tool. The eraser removes whole strokes.
//  - A stroke is stored as its input points with pressure. Its outline (perfect-freehand) is what is filled, on screen
//    and in the saved PDF, so both look the same.
import { getStroke } from "perfect-freehand";
import { uid, type Doc, type Ink, type Pt } from "./model.ts";

export type PenTool = "pen" | "highlighter" | "eraser";
export type PenEvent = {
  type: "down" | "move" | "up" | "cancel";
  pointerType: string; pointerId: number; pressure: number;
  x: number; y: number;          // where on the page (the unit strokes are kept in)
  cx?: number; cy?: number;      // where on the screen (for scrolling); x / y when left out
  buttons: number; button?: number; tiltX?: number; tiltY?: number;
};
type Active = { id: number; type: string; mode: "draw" | "erase" | "pan"; points: Pt[]; cx: number; cy: number };
export type PenState = { penSeen: boolean; fingerDraw: boolean; active: Active | null; touches: number[] };
export type PenAction =
  | { kind: "none" }
  | { kind: "draw"; points: Pt[]; real: boolean; done: boolean } // a stroke so far (done = finished: keep it)
  | { kind: "abort" }                                            // drop the stroke in progress
  | { kind: "erase"; x: number; y: number; done: boolean }
  | { kind: "pan"; dx: number; dy: number; done: boolean };      // scroll by this many screen pixels
export type PenStep = { state: PenState; action: PenAction; penFirstSeen: boolean };

export const penStart = (fingerDraw = true): PenState => ({ penSeen: false, fingerDraw, active: null, touches: [] });
export const setFingerDraw = (s: PenState, on: boolean): PenState => ({ ...s, fingerDraw: on });

const ERASER_BUTTON = 32, BARREL_BUTTON = 2;
/** The pen's eraser end or its barrel button (both reported through `buttons`; the eraser end is also button 5). */
export const isEraserEnd = (e: PenEvent) => e.pointerType === "pen" && ((e.buttons & ERASER_BUTTON) !== 0 || e.button === 5 || (e.buttons & BARREL_BUTTON) !== 0 || e.button === 2);

/** Pressure 0…1 for a point. A flat pen (tilted over) paints a little wider, like the side of a pencil. */
function pressureOf(e: PenEvent): number {
  if (e.pointerType !== "pen") return 0.5;
  const tilt = Math.max(Math.abs(e.tiltX ?? 0), Math.abs(e.tiltY ?? 0));
  const p = (e.pressure > 0 ? e.pressure : 0.5) * (1 + 0.4 * Math.min(1, tilt / 90));
  return Math.max(0.02, Math.min(1, p));
}
/** Whether a stroke's pressures are real readings (they vary) rather than the constant a mouse or a plain stylus reports. */
export const realPressure = (type: string, points: Pt[]) => type === "pen" && points.some((p) => Math.abs(p[2] - points[0][2]) > 0.01);

const none = (state: PenState, penFirstSeen = false): PenStep => ({ state, action: { kind: "none" }, penFirstSeen });

/** One pointer event in, the new state and what to do out. */
export function penInput(s: PenState, e: PenEvent, tool: PenTool): PenStep {
  const cx = e.cx ?? e.x, cy = e.cy ?? e.y;
  const isPen = e.pointerType === "pen", isTouch = e.pointerType === "touch";
  let penFirstSeen = false;
  if (isPen && !s.penSeen) { s = { ...s, penSeen: true, fingerDraw: false }; penFirstSeen = true; }

  if (e.type === "down") {
    if (isTouch) {
      const touches = [...s.touches.filter((id) => id !== e.pointerId), e.pointerId];
      s = { ...s, touches };
      if (s.active?.type === "pen") return none(s, penFirstSeen);                    // a palm while writing
      if (touches.length > 1) {                                                       // a second finger: that's a pinch, not a line
        const was = s.active;
        return { state: { ...s, active: null }, action: was?.mode === "draw" ? { kind: "abort" } : { kind: "none" }, penFirstSeen };
      }
      if (!s.fingerDraw) return { state: { ...s, active: { id: e.pointerId, type: "touch", mode: "pan", points: [], cx, cy } }, action: { kind: "pan", dx: 0, dy: 0, done: false }, penFirstSeen };
    } else if (!isPen && e.pointerType === "mouse" && e.button !== undefined && e.button !== 0) return none(s, penFirstSeen); // right / middle click
    const erase = tool === "eraser" || isEraserEnd(e);
    // (a stroke another pointer had in progress is simply replaced: the pen takes over from a finger)
    const active: Active = { id: e.pointerId, type: e.pointerType, mode: erase ? "erase" : "draw", points: erase ? [] : [[e.x, e.y, pressureOf(e)]], cx, cy };
    const state = { ...s, active };
    if (erase) return { state, action: { kind: "erase", x: e.x, y: e.y, done: false }, penFirstSeen };
    return { state, action: { kind: "draw", points: active.points, real: false, done: false }, penFirstSeen };
  }

  const a = s.active;
  if (e.type === "up" || e.type === "cancel") {
    if (isTouch) s = { ...s, touches: s.touches.filter((id) => id !== e.pointerId) };
    if (!a || a.id !== e.pointerId) return none(s, penFirstSeen);
    const state = { ...s, active: null };
    if (a.mode === "pan") return { state, action: { kind: "pan", dx: 0, dy: 0, done: true }, penFirstSeen };
    if (a.mode === "erase") return { state, action: { kind: "erase", x: e.x, y: e.y, done: true }, penFirstSeen };
    if (e.type === "cancel") return { state, action: { kind: "abort" }, penFirstSeen };
    return { state, action: { kind: "draw", points: a.points, real: realPressure(a.type, a.points), done: true }, penFirstSeen };
  }

  // move
  if (!a || a.id !== e.pointerId) return none(s, penFirstSeen);
  if (a.mode === "pan") return { state: { ...s, active: { ...a, cx, cy } }, action: { kind: "pan", dx: cx - a.cx, dy: cy - a.cy, done: false }, penFirstSeen };
  if (a.mode === "erase") return { state: s, action: { kind: "erase", x: e.x, y: e.y, done: false }, penFirstSeen };
  if (a.type !== "touch" && a.type !== "pen" && !(e.buttons & 1)) return none(s, penFirstSeen); // a mouse that let go outside
  const last = a.points[a.points.length - 1];
  if (last && Math.hypot(e.x - last[0], e.y - last[1]) < 0.05) return none(s, penFirstSeen);
  const points = [...a.points, [e.x, e.y, pressureOf(e)] as Pt];
  return { state: { ...s, active: { ...a, points } }, action: { kind: "draw", points, real: realPressure(a.type, points), done: false }, penFirstSeen };
}

// ── The shape of a stroke ────────────────────────────────
export type StrokeStyle = Pick<Ink, "tool" | "size" | "real">;
/** The outline polygon of a stroke: wider where the pressure was higher (pen), an even band (highlighter). */
export function strokeOutline(points: Pt[], st: StrokeStyle, done = true): [number, number][] {
  const hl = st.tool === "highlighter";
  return getStroke(points, {
    size: st.size, thinning: hl ? 0 : 0.6, smoothing: 0.5, streamline: hl ? 0.45 : 0.35,
    simulatePressure: !hl && !st.real, last: done,
    start: { cap: true, taper: 0 }, end: { cap: true, taper: 0 },
  }) as [number, number][];
}
const n2 = (n: number) => (Math.round(n * 100) / 100).toString();
/** The outline as one closed path of smooth curves (cubics: the one curve SVG and PDF draw identically). `flipY` writes y
 *  upside down, because pdf-lib draws SVG paths y-down. */
export function outlinePath(pts: [number, number][], flipY = false): string {
  if (pts.length < 3) return "";
  const k = flipY ? -1 : 1, mid = (a: [number, number], b: [number, number]): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let from = mid(pts[pts.length - 1], pts[0]), d = `M ${n2(from[0])} ${n2(k * from[1])}`;
  for (let i = 0; i < pts.length; i++) { // a quadratic through each point to the next midpoint, written as its exact cubic
    const c = pts[i], to = mid(c, pts[(i + 1) % pts.length]);
    d += ` C ${n2(from[0] + (2 / 3) * (c[0] - from[0]))} ${n2(k * (from[1] + (2 / 3) * (c[1] - from[1])))} ${n2(to[0] + (2 / 3) * (c[0] - to[0]))} ${n2(k * (to[1] + (2 / 3) * (c[1] - to[1])))} ${n2(to[0])} ${n2(k * to[1])}`;
    from = to;
  }
  return d + " Z";
}
export const inkPath = (o: Pick<Ink, "points" | "tool" | "size" | "real">, flipY = false, done = true) => outlinePath(strokeOutline(o.points, o, done), flipY);

/** Whether a point (the eraser, radius r) touches a stroke. */
export function strokeHit(o: Pick<Ink, "points" | "size">, x: number, y: number, r: number): boolean {
  const reach = r + o.size * 0.8, p = o.points;
  if (p.length === 1) return Math.hypot(p[0][0] - x, p[0][1] - y) <= reach;
  for (let i = 1; i < p.length; i++) {
    const ax = p[i - 1][0], ay = p[i - 1][1], dx = p[i][0] - ax, dy = p[i][1] - ay, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
    if (Math.hypot(ax + t * dx - x, ay + t * dy - y) <= reach) return true;
  }
  return false;
}

/** A finished stroke as an object on a page. */
export const inkFrom = (page: string, points: Pt[], real: boolean, st: Pick<Ink, "tool" | "color" | "size">): Ink => ({ id: uid(), page, type: "ink", tool: st.tool, color: st.color, size: st.size, points, real });
/** The eraser at a point: every stroke it touches on that page is removed whole. */
export function eraseAt(d: Doc, page: string, x: number, y: number, r: number): Doc {
  const hit = d.objects.filter((o) => o.type === "ink" && o.page === page && strokeHit(o, x, y, r));
  return hit.length ? { ...d, objects: d.objects.filter((o) => !hit.includes(o)) } : d;
}
