// What the recap's scenes draw with: one canvas, 360 by 640, scaled to whatever it's shown on (3 times that is a
// phone-shaped video). Everything is worked out from the time alone, so the same second always looks the same: on the
// screen, in the picture and in every frame of the video.
export const W = 360, H = 640, EDGE = 24;
export const C = { blue: "#073FF0", lime: "#C8FF67", white: "#FBFCFF", paper: "#F5F8FF", navy: "#0A1C5C", soft: "#A9C0FF", mid: "#3F6BFF", amber: "#FFB31A", ink: "#3C4B7C", pale: "#DCE7FF", olive: "#27386F" } as const;
export const DISPLAY = "Recap Display", SANS = "Recap Sans";

export type Ground = "blue" | "paper" | "lime" | "navy";
const GROUND = { blue: { bg: C.blue, fg: C.white, hot: C.lime, sub: C.pale }, paper: { bg: C.paper, fg: C.navy, hot: C.blue, sub: C.ink },
  lime: { bg: C.lime, fg: C.navy, hot: C.blue, sub: C.olive }, navy: { bg: C.navy, fg: C.white, hot: C.lime, sub: C.pale } } as const;
export const ground = (g: Ground) => GROUND[g];

export const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
/** How far along something is that starts at `from` seconds and takes `long`. */
export const part = (t: number, from: number, long: number) => clamp((t - from) / long);
export const out = (k: number) => 1 - Math.pow(1 - k, 4);
export const inOut = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
/** Lands a little past where it's going, then settles. */
export const spring = (k: number) => (k <= 0 ? 0 : k >= 1 ? 1 : 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2));
export const num = (n: number) => Math.round(n).toLocaleString("en-US");
/** The same "random" numbers every time. */
export const dice = (seed: number) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

/** One piece of a headline: plain, `hot` (in the ground's bright colour), or a number that counts up. */
export type Bit = string | { hot: string } | { hot: string; count: number; before?: string; after?: string };
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Word = { text: string; hot: boolean; count?: { to: number; before: string; after: string }; space: boolean };

/** Where a scene may draw: under `top`, above `bottom`. A video keeps clear of what the apps put over it. */
export type Room = { top: number; bottom: number; /** the name over it, for something that's shared on its own */ mark?: string };
export const SCREEN: Room = { top: 58, bottom: 604 }, VIDEO: Room = { top: 62, bottom: 548 };

export class Pen {
  readonly c: Ctx; readonly t: number; readonly room: Room;
  constructor(c: Ctx, t: number, room: Room) { this.c = c; this.t = t; this.room = room; }

  font(size: number, face: "display" | "sans" = "sans", weight = face === "display" ? 600 : 500) {
    this.c.font = `${weight} ${size}px "${face === "display" ? DISPLAY : SANS}", system-ui, sans-serif`;
    if ("letterSpacing" in this.c) this.c.letterSpacing = face === "display" && size > 20 ? `${(-0.025 * size).toFixed(2)}px` : "0px";
  }
  width(text: string) { return this.c.measureText(text).width; }
  fill(color: string, alpha = 1) { this.c.fillStyle = color; this.c.globalAlpha = alpha; }
  /** Draws with its own settings, then puts them back. */
  own(fn: () => void) { this.c.save(); try { fn(); } finally { this.c.restore(); } }
  box(x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    if (w <= 0 || h <= 0) return;
    const most = Math.min(w, h) / 2, c = this.c;
    c.beginPath(); c.roundRect(x, y, w, h, Array.isArray(r) ? r.map((v) => Math.min(v, most)) : Math.min(r, most)); c.fill();
  }
  dot(x: number, y: number, r: number) { if (r <= 0) return; this.c.beginPath(); this.c.arc(x, y, r, 0, Math.PI * 2); this.c.fill(); }
  arc(x: number, y: number, r: number, from: number, to: number, wide: number, color: string, round = true) {
    if (to <= from) return;
    const c = this.c; c.beginPath(); c.arc(x, y, r, from, to); c.lineWidth = wide; c.lineCap = round ? "round" : "butt"; c.strokeStyle = color; c.stroke();
  }
  /** Scaled from the middle of something (a pop). */
  at(x: number, y: number, scale: number, fn: () => void, turn = 0) {
    if (scale <= 0) return;
    this.own(() => { this.c.translate(x, y); if (turn) this.c.rotate(turn); this.c.scale(scale, scale); fn(); });
  }
  text(text: string, x: number, y: number, { size = 16, face = "sans" as "display" | "sans", weight, color = C.white as string, align = "left" as CanvasTextAlign, alpha = 1, most }: { size?: number; face?: "display" | "sans"; weight?: number; color?: string; align?: CanvasTextAlign; alpha?: number; /** shrinks to fit this width, down to 12, and then it's cut short */ most?: number } = {}) {
    this.own(() => {
      let s = size;
      this.font(s, face, weight);
      while (most && s > 12 && this.width(text) > most) this.font(--s, face, weight);
      if (most) text = this.cut(text, most);
      this.c.textAlign = align; this.c.textBaseline = "alphabetic"; this.fill(color, alpha);
      this.c.fillText(text, x, y);
    });
  }
  /** Cut short where it's wider than there's room for. */
  private cut(text: string, most: number): string {
    if (this.width(text) <= most) return text;
    const all = [...text], short = () => `${all.join("").trimEnd()}…`;
    while (all.length > 1 && this.width(short()) > most) all.pop();
    return short();
  }
  /** Lines no wider than `wide`, as even as they come (never one word left alone when it can be helped). */
  private lines(all: Word[], wide: number): Word[][] {
    const size = (w: Word) => this.width(w.text), space = this.width(" ");
    const fit = (most: number) => {
      const rows: Word[][] = [[]]; let x = 0;
      for (const w of all) {
        const s = size(w), gap = w.space && rows.at(-1)!.length ? space : 0;
        if (rows.at(-1)!.length && w.space && x + gap + s > most) { rows.push([w]); x = s; } else { rows.at(-1)!.push(w); x += gap + s; }
      }
      return rows;
    };
    const rows = fit(wide).length;
    let lo = wide * 0.45, hi = wide;
    for (let i = 0; i < 9; i++) { const mid = (lo + hi) / 2; if (fit(mid).length > rows) lo = mid; else hi = mid; }
    return fit(hi);
  }
  private words(bits: Bit[]): Word[] {
    const out: Word[] = [];
    let space = false;
    for (const b of bits) {
      const text = typeof b === "string" ? b : b.hot, hot = typeof b !== "string";
      if (typeof b !== "string" && "count" in b) { out.push({ text, hot, space, count: { to: b.count, before: b.before ?? "", after: b.after ?? "" } }); space = false; continue; }
      const parts = text.split(/( +)/); // (a no-break space holds "1 word" together)
      for (const p of parts) { if (!p) continue; if (/^ +$/.test(p)) { space = true; continue; } out.push({ text: p, hot, space }); space = false; }
    }
    return out;
  }
  /** The scene's sentence, then its small line. Comes back with where they end. */
  say(g: Ground, bits: Bit[], sub: string, { late = 0 }: { late?: number } = {}): number {
    const k = GROUND[g], c = this.c, wide = W - EDGE * 2;
    let y = this.room.top;
    if (this.room.mark) { this.mark(EDGE, y - 4, 0.42, k.fg, k.hot, this.room.mark); y += 42; }
    let size = 36;
    this.font(size, "display");
    const words = this.words(bits);
    let rows = this.lines(words, wide);
    while (size > 24 && (rows.length > 4 || rows.some((r) => this.long(r) > wide))) { this.font(--size, "display"); rows = this.lines(words, wide); }
    // (a name with no end to it: cut, or it would run off the screen)
    if (rows.some((r) => this.long(r) > wide)) { for (const w of words) if (!w.count) w.text = this.cut(w.text, wide); rows = this.lines(words, wide); }
    const step = size * 1.08, up = out(part(this.t, 0, 0.7)), rise = out(part(this.t, 0.2 + late, 0.7));
    this.own(() => {
      this.font(size, "display"); c.textBaseline = "alphabetic"; c.globalAlpha = up; c.translate(0, (1 - up) * 18);
      const space = this.width(" ");
      rows.forEach((row, i) => {
        let x = EDGE;
        row.forEach((w, n) => {
          if (n && w.space) x += space;
          c.fillStyle = w.hot ? k.hot : k.fg;
          const now = w.count ? w.count.before + num(w.count.to * out(part(this.t, 0.1, 1.5))) + w.count.after : w.text;
          c.fillText(now, x, y + size * 0.86 + i * step);
          x += this.width(w.text);
        });
      });
    });
    y += rows.length * step;
    return sub ? this.note(sub, y + 10, k.sub, rise) : y;
  }
  private long(row: Word[]) { const space = this.width(" "); return row.reduce((sum, w, i) => sum + (i && w.space ? space : 0) + this.width(w.text), 0); }
  /** Small words over a few lines, from `y` down (or, with `up`, ending at `y`). */
  note(text: string, y: number, color: string, k = 1, { up = false, size = 16, x = EDGE, wide = W - EDGE * 2 }: { up?: boolean; size?: number; x?: number; wide?: number } = {}) {
    const step = size * 1.35;
    this.font(size);
    const rows = this.lines(this.words([text]).map((w) => ({ ...w, text: this.cut(w.text, wide) })), wide), top = up ? y - rows.length * step : y;
    this.own(() => {
      this.font(size); this.c.textBaseline = "alphabetic"; this.fill(color, k); this.c.translate(0, (1 - k) * 14);
      const space = this.width(" ");
      rows.forEach((row, i) => { let at = x; row.forEach((w, n) => { if (n && w.space) at += space; this.c.fillText(w.text, at, top + size + i * step); at += this.width(w.text); }); });
    });
    return up ? top : top + rows.length * step;
  }

  /** The name over a picture or a video: the mark and the word. */
  mark(x: number, y: number, s: number, color: string, eyes: string, label: string) {
    this.own(() => {
      this.c.translate(x, y); this.c.scale(s, s); this.c.translate(5, -20);
      this.fill(color); this.c.fill(MARK(), "evenodd");
      this.fill(eyes); for (const e of [39, 53.2]) this.box(e, 44, 7.8, 12, 1.4);
    });
    this.text(label, x + 110 * s + 9, y + 60 * s * 0.5 + 6, { size: 17, face: "display", color });
  }
  /** An agent's face: the head from the mark, with two eyes that blink now and then. `x`,`y` is its middle. */
  face(x: number, y: number, size: number, { skin = C.white as string, eyes = C.lime as string, mood = "open" as "open" | "laugh" | "shut" | "wide", look = 0, seed = 0, pop = 1, screen = C.blue as string }: { skin?: string; eyes?: string; mood?: "open" | "laugh" | "shut" | "wide"; look?: number; seed?: number; pop?: number; screen?: string } = {}) {
    this.at(x, y, (size / 62) * pop, () => {
      const c = this.c;
      this.fill(skin); this.box(-31, -30, 62, 60, 13);
      this.fill(screen); this.box(-18, -15, 36, 30, 5);
      const blink = mood === "open" ? 1 - 0.9 * Math.max(0, 1 - Math.abs(((this.t + seed * 0.37) % 3.4) - 2.6) / 0.09) : 1;
      this.fill(eyes); c.strokeStyle = eyes; c.lineWidth = 3; c.lineCap = "round";
      for (const side of [-7.1, 7.1]) {
        const ex = side + look * 3.4;
        if (mood === "laugh") { c.beginPath(); c.arc(ex, 3, 4.4, Math.PI * 1.08, Math.PI * 1.92); c.stroke(); }
        else if (mood === "shut") { c.beginPath(); c.moveTo(ex - 3.6, 1); c.lineTo(ex + 3.6, 1); c.stroke(); }
        else { const h = (mood === "wide" ? 15 : 12) * blink; this.box(ex - 3.9, -h / 2, 7.8, h, 1.4); }
      }
    });
  }
  /** The crying-laughing face, drawn: a phone's own emoji brings colours that aren't the recap's. `r` is half its width, `0,0` its middle. */
  joy(r: number, color: string, alpha = 1) {
    this.own(() => {
      const c = this.c;
      c.scale(r / 16, r / 16); this.fill(color, alpha); this.dot(0, 0, 16);
      c.strokeStyle = C.lime; c.lineWidth = 2.6; c.lineCap = "round";
      for (const side of [-6.4, 6.4]) { c.beginPath(); c.arc(side, -1, 3.6, Math.PI * 1.1, Math.PI * 1.9); c.stroke(); }
      this.fill(C.lime, alpha); c.beginPath(); c.arc(0, 3.4, 7, 0, Math.PI); c.closePath(); c.fill();
      this.fill(C.white, alpha);
      for (const side of [-1, 1]) { c.beginPath(); c.moveTo(side * 11.5, -0.5); c.quadraticCurveTo(side * 19.5, 4.5, side * 15.4, 8.2); c.quadraticCurveTo(side * 10.4, 9, side * 11.5, -0.5); c.fill(); }
    });
  }
}
let mark: Path2D | null = null;
const MARK = () => (mark ??= new Path2D("M-5 65H15Q19 65 19 61V32Q19 20 31 20H105V35H85Q81 35 81 39V68Q81 80 69 80H-5ZM33 40V60Q33 65 38 65H62Q67 65 67 60V40Q67 35 62 35H38Q33 35 33 40Z"));
