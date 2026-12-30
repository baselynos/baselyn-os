// The recap as one run of frames: which scene is up at a given second, and how the next one comes in over the last. The
// player on the screen and the video that gets shared both draw through here, so they can't differ.
import { ground, H, inOut, part, Pen, SCREEN, VIDEO, W, type Room } from "./pen.ts";
import { card, scenesFor, shortCut, type Scene } from "./scenes.ts";
import type { Recap } from "./types.ts";

export type Shot = { scene: Scene; secs: number };
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const OVER = 0.34; // how long the next scene takes to cover the last
/** What the ground covers: a scene is `W` by `H`, and on a phone it runs on to the glass's edges. */
export type Area = { x: number; y: number; w: number; h: number };
const WHOLE: Area = { x: 0, y: 0, w: W, h: H };
const paint = (c: Ctx, scene: Scene, t: number, room: Room, a = WHOLE) => { c.fillStyle = ground(scene.ground).bg; c.fillRect(a.x, a.y, a.w, a.h); scene.draw(new Pen(c, t, room)); };

/** One scene, `t` seconds in. With `from`, that one's last frame is still there while this one slides up over it. */
export function drawScene(c: Ctx, scene: Scene, t: number, room: Room, from?: { scene: Scene; t: number } | null, a = WHOLE) {
  const k = from ? inOut(part(t, 0, OVER)) : 1;
  c.save(); c.beginPath(); c.rect(a.x, a.y, a.w, a.h); c.clip();
  if (k < 1) { paint(c, from!.scene, from!.t, room, a); c.translate(0, (1 - k) * a.h); }
  paint(c, scene, Math.max(0, t - (from ? OVER * 0.55 : 0)), room, a);
  c.restore();
}
export const lasts = (shots: Shot[]) => shots.reduce((sum, s) => sum + s.secs, 0);
export const markOf = (r: Recap) => `Baselyn ${r.year}`;
export function drawFilm(c: Ctx, shots: Shot[], at: number, mark: string) {
  const room: Room = { ...VIDEO, mark };
  let left = at, i = 0;
  while (i < shots.length - 1 && left >= shots[i].secs) left -= shots[i++].secs;
  drawScene(c, shots[i].scene, left, room, i ? { scene: shots[i - 1].scene, t: shots[i - 1].secs } : null);
}

export type Cut = "short" | "all";
/** The shots of a video: five quick ones, or every scene. Money stays out unless the owner says so. */
export function filmOf(r: Recap, cut: Cut, money: boolean): Shot[] {
  const all = shared(r, money);
  return cut === "short" ? shortCut(all) : all.map((scene, i) => ({ scene, secs: i === all.length - 1 ? 3.6 : 3.4 }));
}
/** The scenes that may be shared as they are. */
export const shared = (r: Recap, money: boolean) => scenesFor(r).filter((s) => money || !s.money);

// ── pictures ─────────────────────────────────────────────
export const STILL = 60; // seconds in: everything has landed, and no eye is closed
const CARD_H = 450;
/** A picture's size in points: the card on its own is 4 by 5, a scene is the whole phone-shaped screen. */
export const pictureSize = (id: string) => ({ w: W, h: id === "card" ? CARD_H : H });
export function drawPicture(c: Ctx, r: Recap, id: string) {
  if (id !== "card") { const s = scenesFor(r).find((x) => x.id === id); if (s) paint(c, s, STILL, { ...SCREEN, top: 40, mark: markOf(r) }); return; }
  const p = new Pen(c, STILL, SCREEN);
  c.fillStyle = ground("paper").bg; c.fillRect(0, 0, W, CARD_H);
  card(p, r, 16, 16, W - 32, 396);
  p.text("baselynos.app", W / 2, CARD_H - 13, { size: 14, weight: 600, color: ground("paper").sub, align: "center" });
}
