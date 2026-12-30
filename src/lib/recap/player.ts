// The recap on a screen: one scene after another with the bars on top. Tap the right side for the next and the left for
// the one before, hold to stop it, arrow keys and space do the same. It draws into one canvas, so everything it says is
// also in words for a screen reader, and for someone who asked for less motion it stands still and waits for a tap.
// Plain DOM on purpose: the OS's page and the phone's web view use the very same player.
import { ground, H, SCREEN, W, type Room } from "./pen.ts";
import { drawScene, STILL, type Area } from "./film.ts";
import type { Scene } from "./scenes.ts";

export type Player = { go: (i: number) => void; replay: () => void; hold: (on: boolean) => void; at: () => number; /** `free` or the room round it changed */ fit: () => void; end: () => void };
type Opts = {
  onScene?: (i: number) => void; still?: boolean;
  /** Fill the whole of `root`, whatever its shape, and keep this many pixels at its top and bottom free (a phone's clock
   *  and buttons). Without it a scene keeps its own 9 by 16. */
  free?: { top: number; bottom: number };
};
export function play(root: HTMLElement, scenes: Scene[], o: Opts = {}): Player {
  const still = o.still ?? matchMedia("(prefers-reduced-motion: reduce)").matches;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, name: string) => { const e = document.createElement(tag); e.className = name; return e; };
  const canvas = el("canvas", "recap-canvas"), bars = el("div", "recap-bars"), words = el("p", "recap-words"), back = el("button", "recap-tap back"), next = el("button", "recap-tap next");
  canvas.setAttribute("aria-hidden", "true"); bars.setAttribute("aria-hidden", "true"); words.setAttribute("aria-live", "polite");
  back.type = next.type = "button"; back.setAttribute("aria-label", "Back"); next.setAttribute("aria-label", "Next");
  const fills = scenes.map(() => { const b = el("i", ""), f = el("b", ""); b.append(f); bars.append(b); return f; });
  root.replaceChildren(canvas, bars, words, back, next);
  const c = canvas.getContext("2d", { alpha: false })!;

  let i = 0, t = 0, was = 0, from: { scene: Scene; t: number } | null = null, held = false, over = false, frame = 0;
  let scale = 1, room: Room = SCREEN, area: Area = { x: 0, y: 0, w: W, h: H };
  const size = () => {
    const wide = root.clientWidth || W, tall = o.free ? root.clientHeight || H : (wide * H) / W, k = Math.min(3, window.devicePixelRatio || 1), w = Math.round(wide * k), h = Math.round(tall * k);
    if (o.free) {
      const { top, bottom } = o.free, one = Math.min(wide / W, Math.max(120, tall - top - bottom) / (SCREEN.bottom - SCREEN.top));
      area = { x: (W - wide / one) / 2, y: 0, w: wide / one, h: tall / one }; room = { top: top / one, bottom: (tall - bottom) / one }; scale = one * k;
    } else scale = w / W;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    draw();
  };
  function draw() {
    c.setTransform(scale, 0, 0, scale, -area.x * scale, 0);
    drawScene(c, scenes[i], still ? STILL : t, room, still ? null : from, area);
    fills.forEach((f, n) => { f.style.transform = `scaleX(${n < i || (n === i && (still || i === scenes.length - 1)) ? 1 : n > i ? 0 : Math.min(1, t / scenes[i].secs)})`; });
  }
  function tick(now: number) {
    frame = 0;
    if (over) return;
    const step = was ? Math.min(0.1, (now - was) / 1000) : 0;
    was = now;
    if (!held && !document.hidden) t += step;
    if (t >= scenes[i].secs && i < scenes.length - 1) return go(i + 1);
    draw();
    frame = requestAnimationFrame(tick);
  }
  const run = () => { if (!still && !frame && !over) { was = 0; frame = requestAnimationFrame(tick); } };
  function go(n: number) {
    const to = Math.max(0, Math.min(scenes.length - 1, n));
    from = to > i ? { scene: scenes[i], t: Math.max(t, 0.01) } : null; // (forward: the next one covers it; back: a plain cut)
    i = to; t = 0;
    words.textContent = scenes[i].words;
    root.style.color = ground(scenes[i].ground).fg; // (the bars on top, and what shows a key press where it lands)
    o.onScene?.(i); draw(); run();
  }
  // a short press moves on, a long one only stops it for as long as it lasts
  let down = 0, timer = 0;
  const press = () => { down = performance.now(); clearTimeout(timer); timer = window.setTimeout(() => { held = true; }, 220); };
  const lift = () => { clearTimeout(timer); held = false; };
  const click = (by: number) => (e: MouseEvent) => { const long = e.detail > 0 && down && performance.now() - down > 350; down = 0; lift(); if (!long) go(i + by); };
  for (const b of [back, next]) { b.addEventListener("pointerdown", press); for (const x of ["pointerup", "pointercancel", "pointerleave"] as const) b.addEventListener(x, lift); b.addEventListener("contextmenu", (e) => e.preventDefault()); }
  back.addEventListener("click", click(-1)); next.addEventListener("click", click(1));
  const key = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); go(i + (e.key === "ArrowRight" ? 1 : -1)); }
  };
  root.addEventListener("keydown", key);
  const watch = new ResizeObserver(size); watch.observe(root);
  size(); go(0);
  return { go, replay: () => { from = null; i = 0; go(0); }, hold: (on) => { held = on; }, at: () => i, fit: size, end() { over = true; cancelAnimationFrame(frame); clearTimeout(timer); watch.disconnect(); root.removeEventListener("keydown", key); root.replaceChildren(); } };
}
