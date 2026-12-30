// Find fields: where a flat PDF (one with no form fields, or not enough of them) asks to be filled in, worked out from
// what's printed on its pages, and the fillable copy made from that. Built from first principles (clean-room): what a
// person sees as a place to write is
//  - a fill-in rule: a horizontal line with room above it, often after a label ("Name ______"), drawn as a line or
//    typed as underscores;
//  - a box big enough to write in, empty or with its label printed small in its top corner (the IRS way);
//  - a small square: a check box;
//  - a comb: a run of equal small boxes side by side, or a box divided by short ticks (an SSN, a date in boxes);
//  - an empty table cell.
// Its label is the words a person reads beside it: on its line to the left, else above (a check box's to its right;
// a table cell's its column's heading and its row's).
//
// A page drawn with vector lines is read from its content's own paths and text (content.ts walk: every stroke and thin
// fill, in the page's view, upright as a reader shows it, with the glyphs and where they sit). A scanned page (a picture
// covering it, and next to no lines of its own) is read from its pixels (pdf.js draws it; long dark runs across and
// down are its lines): no OCR, so no labels unless the scan has a text layer. Nothing is suggested where text already is
// or where a real form field is.
//
// `addFields` turns suggestions into real form fields (text, check box, comb with MaxLen), named from their labels
// ("Name", "Address"…; "Box 1"… with none), unique in the form, each with its label as its tooltip.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFString, type PDFDocument, type PDFPage, type PDFStream } from "@cantoo/pdf-lib";
import { daWith, formContent, pageContent, parseContent, resourcesOf, walk, type Inherited, type Op, type Res } from "./content.ts";
import { at, type Box, type Mat, type Rect } from "./model.ts";
import type { ReadImage, Reader } from "./pdfread.ts";
import { passOn } from "./signals.ts";

export type FoundKind = "text" | "check" | "comb";
export type FoundHow = "rule" | "underscores" | "box" | "cell" | "square" | "comb";
/** A place to fill in. `rect` is in the page's user space; `rot` the page's turn (typing reads upright in it); `base`
 *  how far above the bottom of the place (in its upright frame) a line of writing sits (on a rule: just above it). */
export type Found = { id: string; page: number; kind: FoundKind; how: FoundHow; rect: Rect; rot: number; label: string; cells?: number; multiline?: boolean; base: number; scan: boolean };
export type FindOptions = { reader?: Reader; password?: string; pages?: number[]; bytes?: Uint8Array };

const N = (s: string) => PDFName.of(s);
const num = (o: unknown) => (o && typeof (o as { asNumber?: () => number }).asNumber === "function" ? (o as { asNumber: () => number }).asNumber() : undefined);

// ── Geometry in the page's view (upright, origin bottom left) ──
type HS = { y: number; x0: number; x1: number; w: number; under?: boolean }; // under: typed as underscores
type VS = { x: number; y0: number; y1: number; w: number };
type Gl = { u: string; x0: number; x1: number; y0: number; y1: number; base: number; size: number };
type Phrase = { str: string; x0: number; x1: number; y0: number; y1: number; base: number; size: number };
type View = { W: number; H: number; to(x: number, y: number): [number, number]; from(x: number, y: number): [number, number] };
type Cell = { x: number; y: number; w: number; h: number; ticks: number[] };
type Geo = { v: View; h: HS[]; vs: VS[]; gl: Gl[]; phrases: Phrase[]; taken: Rect[]; scan: boolean; marks?: (r: Rect) => Rect | null; art?: (r: Rect) => Rect | null };
/** Something drawn (a path, in the view): its box; its straight pieces (a stroke's segments, a thin fill's middle
 *  line), or null for an area (a fill, a curve); whether it shows as ink (a white fill doesn't). */
type Art = { r: Rect; segs: [[number, number], [number, number]][] | null; ink: boolean };

/** A page's view: its visible box turned by its /Rotate, the way a reader shows it. */
export function viewOf(b: Box, rot: number): View {
  const [x0, y0, x1, y1] = b, w = x1 - x0, h = y1 - y0;
  if (rot === 90) return { W: h, H: w, to: (x, y) => [y - y0, x1 - x], from: (vx, vy) => [x1 - vy, y0 + vx] };
  if (rot === 180) return { W: w, H: h, to: (x, y) => [x1 - x, y1 - y], from: (vx, vy) => [x1 - vx, y1 - vy] };
  if (rot === 270) return { W: h, H: w, to: (x, y) => [y1 - y, x - x0], from: (vx, vy) => [x0 + vy, y1 - vx] };
  return { W: w, H: h, to: (x, y) => [x - x0, y - y0], from: (vx, vy) => [x0 + vx, y0 + vy] };
}
const boxRect = (pts: [number, number][]): Rect => { const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys); return [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0]; };
const viewRect = (v: View, r: Rect): Rect => boxRect([v.to(r[0], r[1]), v.to(r[0] + r[2], r[1] + r[3])]);
const userRect = (v: View, r: Rect): Rect => boxRect([v.from(r[0], r[1]), v.from(r[0] + r[2], r[1] + r[3])]);
const lum = (hex: string) => { const n = parseInt(hex.slice(1), 16); return Number.isFinite(n) ? (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 : 0; };
const det = (m: Mat) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
const union = (a: Rect | null, b: Rect | null): Rect | null => (!a ? b : !b ? a : boxRect([[a[0], a[1]], [a[0] + a[2], a[1] + a[3]], [b[0], b[1]], [b[0] + b[2], b[1] + b[3]]]));
const inter = (a: Rect, b: Rect) => overlap(a[0], a[0] + a[2], b[0], b[0] + b[2]) * overlap(a[1], a[1] + a[3], b[1], b[1] + b[3]);

/** The page's lines, glyphs and pictures, from its content (and the forms it draws), in its view. */
function vectorGeo(doc: PDFDocument, page: PDFPage, v: View): { h: HS[]; vs: VS[]; gl: Gl[]; under: Gl[]; art: Art[]; picture: number } {
  const ctx = doc.context, h: HS[] = [], vs: VS[] = [], gl: Gl[] = [], under: Gl[] = [], art: Art[] = [];
  let picture = 0;
  const seg = (a: [number, number], b: [number, number], w: number) => {
    const p = v.to(a[0], a[1]), q = v.to(b[0], b[1]);
    if (Math.abs(p[1] - q[1]) <= 0.4 && Math.abs(p[0] - q[0]) >= 2.5) h.push({ y: (p[1] + q[1]) / 2, x0: Math.min(p[0], q[0]), x1: Math.max(p[0], q[0]), w });
    else if (Math.abs(p[0] - q[0]) <= 0.4 && Math.abs(p[1] - q[1]) >= 2.5) vs.push({ x: (p[0] + q[0]) / 2, y0: Math.min(p[1], q[1]), y1: Math.max(p[1], q[1]), w });
  };
  const run = (ops: Op[], res: Res, ctm: Mat, depth: number, from?: Inherited) => walk(ctx, ops, res, ctm, {
    paint: (_i, sps, m, op, _clip, pen, fill) => {
      if (op === "n") return;
      const stroke = /^[SsBb]/.test(op), filled = /^[fFBb]/.test(op), lw = pen.lw * det(m);
      for (const sp of sps) {
        if (!sp.pts.length) continue;
        const pts = sp.pts.map(([x, y]) => at(m, x, y));
        // (round 20) everything drawn, so a place with something drawn in it (a printed X, a tick, a filled circle, a
        // stroke through it) isn't taken for an empty one
        {
          const vp = pts.map((p) => v.to(p[0], p[1])), r = boxRect(vp), pad = stroke ? Math.max(lw, 0.1) / 2 : 0;
          const thin = !stroke && !sp.curves && Math.min(r[2], r[3]) <= 3 && Math.max(r[2], r[3]) >= 1;
          const segs: Art["segs"] = sp.curves ? null : stroke ? vp.slice(1).map((q, k) => [vp[k], q] as [[number, number], [number, number]]).concat(sp.closed && vp.length > 2 ? [[vp[vp.length - 1], vp[0]]] : [])
            : thin ? [r[2] >= r[3] ? [[r[0], r[1] + r[3] / 2], [r[0] + r[2], r[1] + r[3] / 2]] : [[r[0] + r[2] / 2, r[1]], [r[0] + r[2] / 2, r[1] + r[3]]]] : null;
          art.push({ r: [r[0] - pad, r[1] - pad, r[2] + 2 * pad, r[3] + 2 * pad], segs, ink: stroke || lum(fill) < 0.85 });
        }
        if (sp.curves || sp.pts.length < 2) continue;
        if (stroke && lw <= 4) {
          for (let k = 0; k + 1 < pts.length; k++) seg(pts[k], pts[k + 1], Math.max(lw, 0.1));
          if (sp.closed && pts.length > 2) seg(pts[pts.length - 1], pts[0], Math.max(lw, 0.1));
        }
        if (!filled || (stroke && lw <= 4)) continue;
        // a filled rectangle: a thin one is a line; a light one a shaded box (its edges); a dark or white one nothing
        const vp = pts.map((p) => v.to(p[0], p[1])), r = boxRect(vp);
        const square = sp.rect !== undefined || (vp.length >= 4 && vp.length <= 5 && vp.every((p) => [r[0], r[0] + r[2]].some((x) => Math.abs(p[0] - x) < 0.5) && [r[1], r[1] + r[3]].some((y) => Math.abs(p[1] - y) < 0.5)));
        if (!square) continue;
        const L = lum(fill);
        if (L < 0.6) {
          if (r[3] <= 3 && r[2] >= 2.5) h.push({ y: r[1] + r[3] / 2, x0: r[0], x1: r[0] + r[2], w: r[3] });
          else if (r[2] <= 3 && r[3] >= 2.5) vs.push({ x: r[0] + r[2] / 2, y0: r[1], y1: r[1] + r[3], w: r[2] });
        } else if (L < 0.985 && r[2] >= 8 && r[3] >= 6) {
          h.push({ y: r[1], x0: r[0], x1: r[0] + r[2], w: 0.1 }, { y: r[1] + r[3], x0: r[0], x1: r[0] + r[2], w: 0.1 });
          vs.push({ x: r[0], y0: r[1], y1: r[1] + r[3], w: 0.1 }, { x: r[0] + r[2], y0: r[1], y1: r[1] + r[3], w: 0.1 });
        }
      }
    },
    text: (_i, glyphs) => {
      for (const g of glyphs) {
        if (!g.u.trim()) continue;
        const q = g.quad.map((p) => v.to(p[0], p[1])), r = boxRect(q), size = Math.hypot(g.trm[2], g.trm[3]) || r[3];
        const b = v.to(...at(g.trm, 0, 0));
        const o = { u: g.u, x0: r[0], x1: r[0] + r[2], y0: r[1], y1: r[1] + r[3], base: b[1], size };
        if (/^[_＿]$/.test(g.u)) under.push(o); else gl.push(o);
      }
    },
    image: (_i, _n, m) => { picture = Math.max(picture, det(m) ** 2); },
    inlineImage: (_i, m) => { picture = Math.max(picture, det(m) ** 2); },
    form: (_i, _n, m, x, inh) => { if (depth > 6) return; const fc = formContent(ctx, x as PDFStream, res); if (fc) run(fc.ops, fc.res, m, depth + 1, inh); },
  }, undefined, from);
  const src = pageContent(ctx, page.node.get(N("Contents")));
  if (src) { try { run(parseContent(src), resourcesOf(ctx, page.node.get(N("Resources")) ?? page.node.getInheritableAttribute(N("Resources"))), [1, 0, 0, 1, 0, 0], 0); } catch { /* a page whose content can't be read: nothing found on it */ } }
  return { h, vs, gl, under, art, picture };
}

/** What's drawn inside a place (round 20: a printed X, a tick, a filled circle, a stroke through it is content, as
 *  glyphs are): the box round it, or null. Not content: the place's own outline and any line along it, a line across
 *  or into it from an edge (a divider, a comb's tick, a line it ends at), and a fill behind it (a shaded box, the
 *  page's white, a frame round it). */
function artIn(art: Art[], r: Rect): Rect | null {
  const e = 0.8, x0 = r[0] + e, y0 = r[1] + e, x1 = r[0] + r[2] - e, y1 = r[1] + r[3] - e;
  if (x1 <= x0 || y1 <= y0) return null;
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  const add = (a: number, b: number, c: number, d: number) => { bx0 = Math.min(bx0, a, c); by0 = Math.min(by0, b, d); bx1 = Math.max(bx1, a, c); by1 = Math.max(by1, b, d); };
  for (const a of art) {
    if (!a.ink || a.r[0] > x1 || a.r[0] + a.r[2] < x0 || a.r[1] > y1 || a.r[1] + a.r[3] < y0) continue;
    if (a.segs) {
      for (const [p, q] of a.segs) {
        if (Math.abs(p[1] - q[1]) <= 0.4 || Math.abs(p[0] - q[0]) <= 0.4) { // along or across: inside only when it touches no edge
          if (Math.min(p[0], q[0]) > x0 && Math.max(p[0], q[0]) < x1 && Math.min(p[1], q[1]) > y0 && Math.max(p[1], q[1]) < y1) add(p[0], p[1], q[0], q[1]);
          continue;
        }
        // a slanted line: the part of it inside the place (Liang–Barsky)
        let t0 = 0, t1 = 1;
        const dx = q[0] - p[0], dy = q[1] - p[1];
        const ok = ([[-dx, p[0] - x0], [dx, x1 - p[0]], [-dy, p[1] - y0], [dy, y1 - p[1]]] as const).every(([pp, qq]) => {
          if (pp === 0) return qq >= 0;
          const t = qq / pp;
          if (pp < 0) { if (t > t1) return false; t0 = Math.max(t0, t); } else { if (t < t0) return false; t1 = Math.min(t1, t); }
          return true;
        });
        if (ok && (t1 - t0) * Math.hypot(dx, dy) >= 1) add(p[0] + t0 * dx, p[1] + t0 * dy, p[0] + t1 * dx, p[1] + t1 * dy);
      }
      continue;
    }
    // an area (a fill, a curve): drawn in it when it's mostly inside and not behind the whole of it
    if (a.r[2] >= 0.85 * r[2] && a.r[3] >= 0.85 * r[3]) continue;
    const ix0 = Math.max(x0, a.r[0]), iy0 = Math.max(y0, a.r[1]), ix1 = Math.min(x1, a.r[0] + a.r[2]), iy1 = Math.min(y1, a.r[1] + a.r[3]);
    if (ix1 > ix0 && iy1 > iy0 && (ix1 - ix0) * (iy1 - iy0) >= 0.6 * Math.max(a.r[2] * a.r[3], 0.01)) add(ix0, iy0, ix1, iy1);
  }
  return bx0 === Infinity ? null : [bx0, by0, bx1 - bx0, by1 - by0];
}

/** The lines on a scanned page, from its pixels: runs of dark pixels at least 5 points long, across (rows) and down
 *  (columns), followed from one row (column) to the next while they overlap, and kept when they're no thicker than a
 *  line (a filled area isn't one). `marks` is where there's writing in a rectangle of the view (the box round every
 *  patch of it 2.5 points across that's a tenth dark or more), null when there's none: an empty place from a written one. */
function rasterGeo(img: ReadImage, v: View): { h: HS[]; vs: VS[]; marks: (r: Rect) => Rect | null } {
  const { w: W, h: H, rgba, view, scale: s } = img, dark = new Uint8Array(W * H);
  for (let k = 0; k < W * H; k++) dark[k] = 0.299 * rgba[k * 4] + 0.587 * rgba[k * 4 + 1] + 0.114 * rgba[k * 4 + 2] < 150 ? 1 : 0;
  const sum = new Uint32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += dark[y * W + x]; sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + row; } }
  const user = (px: number, py: number): [number, number] => [view[0] + px / s, view[3] - py / s];
  const gap = Math.max(1, Math.round(0.5 * s)), minLen = Math.round(5 * s), maxThick = Math.max(3, Math.round(2.5 * s));
  type Run = { a: number; b: number; first: number; last: number };
  const follow = (lines: number, len: number, isDark: (line: number, i: number) => boolean): Run[] => {
    const done: Run[] = []; let active: Run[] = [];
    for (let l = 0; l < lines; l++) {
      const runs: [number, number][] = [];
      for (let i = 0; i < len; i++) {
        if (!isDark(l, i)) continue;
        let j = i, miss = 0;
        while (j + 1 < len && (isDark(l, j + 1) || (++miss <= gap && (() => { let k = j + 1; while (k < len && k <= j + gap && !isDark(l, k)) k++; return k < len && k <= j + gap + 1 && isDark(l, k); })()))) { j++; if (isDark(l, j)) miss = 0; }
        if (j - i + 1 >= minLen) runs.push([i, j]);
        i = j;
      }
      const next: Run[] = [], used = new Set<Run>();
      for (const [a, b] of runs) {
        const r = active.find((x) => !used.has(x) && x.last === l - 1 && overlap(x.a, x.b + 1, a, b + 1) >= 0.7 * Math.min(x.b - x.a + 1, b - a + 1));
        if (r) { used.add(r); r.a = Math.min(r.a, a); r.b = Math.max(r.b, b); r.last = l; next.push(r); } else next.push({ a, b, first: l, last: l });
      }
      for (const r of active) if (!used.has(r)) done.push(r);
      active = next;
    }
    // (round 20) a line keeps to its rows: the rows either side of it are light along it (but where a line crosses);
    // a slanted stroke (a printed X, a line struck through) steps along, the next step dark beside each piece
    const beside = (r: Run, l: number) => { if (l < 0 || l >= lines) return 0; let n = 0; for (let i = r.a; i <= r.b; i++) n += isDark(l, i) ? 1 : 0; return n / (r.b - r.a + 1); };
    return done.concat(active).filter((r) => r.last - r.first + 1 <= maxThick && Math.max(beside(r, r.first - 1), beside(r, r.last + 1)) <= 0.35);
  };
  const hs: HS[] = [], vs: VS[] = [];
  const put = (a: [number, number], b: [number, number], w: number) => {
    const p = v.to(a[0], a[1]), q = v.to(b[0], b[1]);
    if (Math.abs(p[1] - q[1]) < 0.5) hs.push({ y: (p[1] + q[1]) / 2, x0: Math.min(p[0], q[0]), x1: Math.max(p[0], q[0]), w });
    else vs.push({ x: (p[0] + q[0]) / 2, y0: Math.min(p[1], q[1]), y1: Math.max(p[1], q[1]), w });
  };
  for (const r of follow(H, W, (y, x) => dark[y * W + x] === 1)) { const yc = (r.first + r.last + 1) / 2; put(user(r.a, yc), user(r.b + 1, yc), (r.last - r.first + 1) / s); }
  for (const r of follow(W, H, (x, y) => dark[y * W + x] === 1)) { const xc = (r.first + r.last + 1) / 2; put(user(xc, r.a), user(xc, r.b + 1), (r.last - r.first + 1) / s); }
  const T = Math.max(3, Math.round(2.5 * s)), step = Math.max(1, Math.round(T / 2));
  const dots = (x0: number, y0: number, x1: number, y1: number) => sum[y1 * (W + 1) + x1] - sum[y0 * (W + 1) + x1] - sum[y1 * (W + 1) + x0] + sum[y0 * (W + 1) + x0];
  const marks = (vr: Rect): Rect | null => {
    if (vr[2] <= 0 || vr[3] <= 0) return null;
    const u = userRect(v, vr), x0 = Math.max(0, Math.floor((u[0] - view[0]) * s)), x1 = Math.min(W, Math.ceil((u[0] + u[2] - view[0]) * s));
    const y0 = Math.max(0, Math.floor((view[3] - u[1] - u[3]) * s)), y1 = Math.min(H, Math.ceil((view[3] - u[1]) * s));
    if (x1 <= x0 || y1 <= y0) return null;
    const tw = Math.min(T, x1 - x0), th = Math.min(T, y1 - y0);
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (let py = y0; py + th <= y1; py = py + th >= y1 ? y1 : Math.min(py + step, y1 - th)) {
      for (let px = x0; px + tw <= x1; px = px + tw >= x1 ? x1 : Math.min(px + step, x1 - tw)) {
        if (dots(px, py, px + tw, py + th) > 0.1 * tw * th) { bx0 = Math.min(bx0, px); by0 = Math.min(by0, py); bx1 = Math.max(bx1, px + tw); by1 = Math.max(by1, py + th); }
        if (px + tw >= x1) break;
      }
      if (py + th >= y1) break;
    }
    if (bx0 === Infinity) return null;
    return viewRect(v, [view[0] + bx0 / s, view[3] - by1 / s, (bx1 - bx0) / s, (by1 - by0) / s]);
  };
  return { h: hs, vs, marks };
}

/** Lines that touch or overlap along the same row (column) are one line. */
function mergeH(list: HS[]): HS[] {
  const out: HS[] = [];
  for (const s of [...list].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    let joined = false;
    for (let k = out.length - 1; k >= 0 && s.y - out[k].y <= 0.9; k--) {
      const o = out[k];
      if (Math.abs(o.y - s.y) <= 0.9 && s.x0 <= o.x1 + 1.5 && s.x1 >= o.x0 - 1.5 && !!o.under === !!s.under) { o.x0 = Math.min(o.x0, s.x0); o.x1 = Math.max(o.x1, s.x1); o.w = Math.max(o.w, s.w); joined = true; break; }
    }
    if (!joined) out.push({ ...s });
  }
  return out;
}
function mergeV(list: VS[]): VS[] {
  const out: VS[] = [];
  for (const s of [...list].sort((a, b) => a.x - b.x || a.y0 - b.y0)) {
    let joined = false;
    for (let k = out.length - 1; k >= 0 && s.x - out[k].x <= 0.9; k--) {
      const o = out[k];
      if (Math.abs(o.x - s.x) <= 0.9 && s.y0 <= o.y1 + 1.5 && s.y1 >= o.y0 - 1.5) { o.y0 = Math.min(o.y0, s.y0); o.y1 = Math.max(o.y1, s.y1); o.w = Math.max(o.w, s.w); joined = true; break; }
    }
    if (!joined) out.push({ ...s });
  }
  return out;
}

/** Glyphs in reading order, joined into phrases: on one line, with no gap wider than about a word space twice over. */
function phrasesOf(gl: Gl[]): Phrase[] {
  const sorted = [...gl].sort((a, b) => b.base - a.base || a.x0 - b.x0), lines: Gl[][] = [];
  for (const g of sorted) { const l = lines.find((x) => Math.abs(x[0].base - g.base) <= 0.35 * Math.max(x[0].size, g.size)); if (l) l.push(g); else lines.push([g]); }
  const out: Phrase[] = [];
  for (const l of lines) {
    l.sort((a, b) => a.x0 - b.x0);
    let cur: Phrase | null = null, last: Gl | null = null;
    for (const g of l) {
      const gapW = last ? g.x0 - last.x1 : 0;
      if (cur && last && gapW <= Math.max(1.1 * g.size, 5)) { cur.str += (gapW > 0.12 * g.size ? " " : "") + g.u; cur.x1 = Math.max(cur.x1, g.x1); cur.y0 = Math.min(cur.y0, g.y0); cur.y1 = Math.max(cur.y1, g.y1); }
      else { if (cur) out.push(cur); cur = { str: g.u, x0: g.x0, x1: g.x1, y0: g.y0, y1: g.y1, base: g.base, size: g.size }; }
      last = g;
    }
    if (cur) out.push(cur);
  }
  return out;
}

/** The boxes the lines make: for each line as a bottom, the lines that rise from it, two by two, and the lowest line
 *  across both that closes them at the top. Short lines rising between (that don't reach the top) are a comb's ticks. */
function cellsOf(h: HS[], vs: VS[], t: number): Cell[] {
  const out: Cell[] = [];
  const hs = h.filter((s) => !s.under);
  for (const b of hs) {
    const up = vs.filter((s) => s.x >= b.x0 - t && s.x <= b.x1 + t && s.y0 <= b.y + t && s.y1 >= b.y + 4).sort((a, c) => a.x - c.x);
    for (let k = 0; k + 1 < up.length; k++) {
      const l = up[k];
      for (let m = k + 1; m < up.length; m++) {
        const r = up[m];
        if (r.x - l.x < 3) continue;
        const reach = Math.min(l.y1, r.y1) + t;
        const top = hs.filter((s) => s !== b && s.y >= b.y + 4 && s.y <= reach && s.x0 <= l.x + t && s.x1 >= r.x - t).sort((a, c) => a.y - c.y)[0];
        if (!top) { if (r.y1 >= l.y1 - t) break; continue; } // (as tall as the left side and no top: no box from here)
        const between = up.slice(k + 1, m).filter((s) => s.x - l.x >= 3 && r.x - s.x >= 3);
        if (between.some((s) => s.y1 >= top.y - t)) break; // (a full divider between: two boxes, each found from it)
        out.push({ x: l.x, y: b.y, w: r.x - l.x, h: top.y - b.y, ticks: between.map((s) => s.x) });
        break;
      }
    }
  }
  // the same box found twice (from a long bottom shared by several)
  return out.filter((c, i) => out.findIndex((o) => Math.abs(o.x - c.x) <= t && Math.abs(o.y - c.y) <= t && Math.abs(o.w - c.w) <= t && Math.abs(o.h - c.h) <= t) === i);
}

const cleanLabel = (s: string) => s.replace(/\s+/g, " ").replace(/[\s:*_.…]+$/, "").replace(/^[\s*]+/, "").trim();

/** Where a page asks to be filled in, in its view. */
function detect(g: Geo): Omit<Found, "id" | "page" | "rot" | "scan">[] {
  const t = g.scan ? 2.5 : 1.5, out: Omit<Found, "id" | "page" | "rot" | "scan">[] = [];
  const glIn = (r: Rect, inset = 0.5) => g.gl.filter((x) => { const cx = (x.x0 + x.x1) / 2, cy = (x.y0 + x.y1) / 2; return cx > r[0] + inset && cx < r[0] + r[2] - inset && cy > r[1] + inset && cy < r[1] + r[3] - inset; });
  const free = (r: Rect) => !g.taken.some((w) => inter(w, r) > 0.3 * Math.min(r[2] * r[3], w[2] * w[3]));
  // what's written in a place: its glyphs, and on a scan its ink (in from the place's lines by a point and a half)
  type Ink = { y0: number; y1: number; x0: number; x1: number; small: boolean; lines: number };
  const writing = (r: Rect): Ink | null => {
    const gs = glIn(r);
    let m: Ink | null = gs.length ? { y0: Math.min(...gs.map((x) => x.y0)), y1: Math.max(...gs.map((x) => x.y1)), x0: Math.min(...gs.map((x) => x.x0)), x1: Math.max(...gs.map((x) => x.x1)), small: gs.every((x) => x.size <= 10.5), lines: new Set(gs.map((x) => Math.round(x.base))).size } : null;
    const k = union(g.marks?.([r[0] + 1.5, r[1] + 1.5, r[2] - 3, r[3] - 3]) ?? null, g.art?.(r) ?? null); // (a scan's ink; a vector page's drawing)
    if (k) m = { y0: Math.min(m?.y0 ?? Infinity, k[1]), y1: Math.max(m?.y1 ?? -Infinity, k[1] + k[3]), x0: Math.min(m?.x0 ?? Infinity, k[0]), x1: Math.max(m?.x1 ?? -Infinity, k[0] + k[2]), small: (m?.small ?? true) && k[3] <= 18, lines: Math.max(m?.lines ?? 0, Math.ceil(k[3] / 9.5)) };
    return m;
  };
  const blank = (r: Rect) => !writing(r) && free(r);
  // labels: a phrase on the place's line to the left, else just above, else (a rule's) just below; a check box's to its right
  const said = g.phrases.filter((p) => /[\p{L}\p{N}]/u.test(p.str)); // (a dash between comb groups is no label)
  const left = (r: Rect) => said.filter((p) => p.x1 <= r[0] + 3 && r[0] - p.x1 < 220 && p.base <= r[1] + r[3] * 0.75 + 2 && p.y1 >= r[1] - 2).sort((a, b) => b.x1 - a.x1)[0];
  const right = (r: Rect) => said.filter((p) => p.x0 >= r[0] + r[2] - 2 && p.x0 - (r[0] + r[2]) < 160 && p.y0 <= r[1] + r[3] + 2 && p.y1 >= r[1] - 2).sort((a, b) => a.x0 - b.x0)[0];
  const above = (r: Rect, reach = 16) => said.filter((p) => p.y0 >= r[1] + r[3] - 3 && p.y0 - (r[1] + r[3]) < reach && overlap(p.x0, p.x1, r[0] - 4, r[0] + r[2]) > 0).sort((a, b) => a.y0 - b.y0 || Math.abs(a.x0 - r[0]) - Math.abs(b.x0 - r[0]))[0];
  const below = (r: Rect) => said.filter((p) => p.y1 <= r[1] + 1 && r[1] - p.y1 < 12 && overlap(p.x0, p.x1, r[0], r[0] + r[2]) > 0).sort((a, b) => b.y1 - a.y1)[0];
  const words = (ps: (Phrase | undefined)[]) => cleanLabel(ps.filter(Boolean).map((p) => p!.str).join(" "));

  const cells = cellsOf(g.h, g.vs, t);
  // a box that holds another box is a frame round them, not a place
  const inner = (o: Cell, c: Cell) => o !== c && o.x >= c.x - t && o.y >= c.y - t && o.x + o.w <= c.x + c.w + t && o.y + o.h <= c.y + c.h + t && o.w * o.h < 0.9 * c.w * c.h;
  const leaves = cells.filter((c) => c.w >= 4 && c.h >= 4 && !cells.some((o) => inner(o, c)));
  const used = new Set<Cell>();
  // combs: two or more equal narrow boxes side by side, sharing their sides
  const rows = new Map<string, Cell[]>();
  for (const c of leaves) { if (c.w > 1.7 * c.h || c.w > 36 || c.h > 36 || c.ticks.length) continue; const k = `${Math.round(c.y / t)}:${Math.round(c.h / t)}`; (rows.get(k) ?? rows.set(k, []).get(k)!).push(c); }
  for (const row of rows.values()) {
    row.sort((a, b) => a.x - b.x);
    let run: Cell[] = [];
    const flush = () => {
      if (run.length >= 2 && run.every((c) => blank([c.x, c.y, c.w, c.h]))) {
        const x0 = run[0].x, x1 = run[run.length - 1].x + run[run.length - 1].w, y = Math.min(...run.map((c) => c.y)), hh = Math.max(...run.map((c) => c.h)), r: Rect = [x0, y, x1 - x0, hh];
        out.push({ kind: "comb", how: "comb", rect: r, cells: run.length, label: words([above(r, 24) ?? left(r)]), base: hh * 0.25 });
        for (const c of run) used.add(c);
      }
      run = [];
    };
    for (const c of row) {
      const prev = run[run.length - 1];
      if (prev && Math.abs(prev.x + prev.w - c.x) <= t && Math.abs(prev.w - c.w) <= Math.max(1.5, 0.2 * prev.w)) run.push(c); else { flush(); run = [c]; }
    }
    flush();
  }
  for (const c of leaves) {
    if (used.has(c)) continue;
    const r: Rect = [c.x, c.y, c.w, c.h];
    if (!free(r)) continue;
    // a box divided by short ticks at a steady step: a comb
    if (c.ticks.length) {
      const xs = [c.x, ...c.ticks, c.x + c.w], steps = xs.slice(1).map((x, i) => x - xs[i]), mean = (c.w) / steps.length;
      if (steps.every((s) => Math.abs(s - mean) <= Math.max(1, 0.2 * mean)) && mean <= 1.7 * c.h && blank(r)) { out.push({ kind: "comb", how: "comb", rect: r, cells: steps.length, label: words([above(r, 24) ?? left(r)]), base: c.h * 0.25 }); continue; }
    }
    const least = g.scan ? 6.5 : 5, sq = c.w <= 18 && c.h <= 18 && c.w >= least && c.h >= least && Math.abs(c.w - c.h) <= Math.max(1.5, 0.2 * Math.max(c.w, c.h));
    // (on a scan, a square stands on its own: a letter that reads as one has other letters right beside it)
    const alone = !g.marks || (!g.marks([c.x - 2.2, c.y + 1, 1.2, c.h - 2]) && !g.marks([c.x + c.w + 1, c.y + 1, 1.2, c.h - 2]) && !g.marks([c.x + 1, c.y + c.h + 1, c.w - 2, 1.2]) && !g.marks([c.x + 1, c.y - 2.2, c.w - 2, 1.2]));
    if (sq) { if (alone && blank(r)) out.push({ kind: "check", how: "square", rect: r, label: words([right(r) ?? left(r)]), base: 0 }); continue; }
    if (c.w < 20 || c.h < 7) continue;
    const inside = writing(r);
    const table = cells.some((o) => o !== c && !inner(c, o) && (Math.abs(o.y - c.y) <= t || Math.abs(o.x - c.x) <= t) && (Math.abs(o.x + o.w - c.x) <= t || Math.abs(c.x + c.w - o.x) <= t || Math.abs(o.y + o.h - c.y) <= t || Math.abs(c.y + c.h - o.y) <= t));
    const multiline = c.h >= 40;
    if (!inside) {
      if (!blank(r)) continue;
      // a table's cell: its column's heading and its row's first words
      const col = table ? g.phrases.filter((p) => p.y0 >= c.y + c.h - t && (p.x0 + p.x1) / 2 >= c.x && (p.x0 + p.x1) / 2 <= c.x + c.w).sort((a, b) => a.y0 - b.y0)[0] : undefined;
      const row = table ? g.phrases.filter((p) => p.x1 <= c.x + t && (p.y0 + p.y1) / 2 >= c.y && (p.y0 + p.y1) / 2 <= c.y + c.h).sort((a, b) => a.x0 - b.x0)[0] : undefined;
      const label = table ? words([row, col]) : words([left(r) ?? above(r)]);
      out.push({ kind: "text", how: table ? "cell" : "box", rect: r, label, multiline, base: multiline ? c.h - 12 : Math.max(2, (c.h - 9) / 2) });
      continue;
    }
    // words printed inside: a small label in its top part leaves the rest of the box to write in; a label at its left, the rest to the right
    // (round of Find fields) only a small label of a line or two counts: a title, a heading cell of a table or a paragraph
    // of instructions leaves no place to write
    const { y0: top, y1: bottom, x1: rightmost, small, lines } = inside;
    const insideWords = cleanLabel(g.phrases.filter((p) => (p.x0 + p.x1) / 2 > c.x && (p.x0 + p.x1) / 2 < c.x + c.w && (p.y0 + p.y1) / 2 > c.y && (p.y0 + p.y1) / 2 < c.y + c.h).sort((a, b) => b.base - a.base || a.x0 - b.x0).map((p) => p.str).join(" "));
    if (small && lines <= 2 && top - c.y >= 9 && top >= c.y + 0.35 * c.h) {
      const fr: Rect = [c.x, c.y, c.w, top - c.y - 1];
      if (blank(fr)) out.push({ kind: "text", how: "box", rect: fr, label: insideWords, multiline: fr[3] >= 40, base: fr[3] >= 40 ? fr[3] - 12 : Math.max(2, (fr[3] - 9) / 2) });
    } else if (small && lines === 1 && !table && c.x + c.w - rightmost >= 40 && Math.abs((top + bottom) / 2 - (c.y + c.h / 2)) <= c.h * 0.25) {
      const fr: Rect = [rightmost + 3, c.y, c.x + c.w - rightmost - 3, c.h];
      if (blank(fr)) out.push({ kind: "text", how: "box", rect: fr, label: insideWords, base: Math.max(2, (c.h - 9) / 2) });
    }
  }
  // combs side by side (an SSN's 3 + 2 + 4) are one number: one with no label of its own takes the one before it's
  for (const c of out) if (c.kind === "comb" && !c.label) {
    const prev = out.filter((o) => o.kind === "comb" && o !== c && o.label && Math.abs(o.rect[1] - c.rect[1]) <= t && c.rect[0] - (o.rect[0] + o.rect[2]) >= -t && c.rect[0] - (o.rect[0] + o.rect[2]) <= 24).sort((a, b) => b.rect[0] - a.rect[0])[0];
    if (prev) c.label = prev.label;
  }
  // fill-in rules: a line (or underscores) not on a box's edge, with room above it and nothing written on it
  // (a line is a box's edge when the boxes along it cover half of it or more, together)
  const edge = (s: HS) => {
    const spans = cells.filter((c) => Math.abs(c.y - s.y) <= t || Math.abs(c.y + c.h - s.y) <= t).map((c) => [Math.max(s.x0, c.x), Math.min(s.x1, c.x + c.w)] as const).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
    let covered = 0, end = -Infinity;
    for (const [a, b] of spans) { if (b <= end) continue; covered += b - Math.max(a, end); end = b; }
    return covered >= 0.5 * (s.x1 - s.x0);
  };
  for (const s of g.h) {
    const len = s.x1 - s.x0;
    if (len < (s.under ? 12 : 24) || (!s.under && edge(s))) continue;
    // the room above: up to the nearest thing over it (words, another line), 20 points at most
    const over = Math.min(
      ...g.gl.filter((x) => x.y0 >= s.y - 1.5 && overlap(x.x0, x.x1, s.x0 + 1, s.x1 - 1) > 0.3 * (x.x1 - x.x0)).map((x) => x.y0),
      ...g.h.filter((o) => o !== s && o.y > s.y + 0.5 && overlap(o.x0, o.x1, s.x0, s.x1) > 0.3 * len).map((o) => o.y),
      s.y + 21);
    const room = Math.min(20, over - s.y - 1);
    if (room < 8) continue;
    const r: Rect = [s.x0, s.y, len, room];
    const room0: Rect = [s.x0 + 1, s.y + 1.5, len - 2, Math.min(room, 12) - 1.5];
    if (!free(r) || g.marks?.(room0) || g.art?.(room0)) continue; // (round 20: a blank crossed out, drawn through, isn't one)
    const lab = left(r) ?? below([s.x0, s.y, len, 0]) ?? above(r, 14);
    if (!s.under && (s.w > 2.2 || (len > 0.6 * g.v.W && !lab))) continue; // (a heavy line, or a long one with no label: a separator)
    out.push({ kind: "text", how: s.under ? "underscores" : "rule", rect: r, label: words([lab]), base: 2 });
  }
  return out;
}

/** Every place to fill in, page by page. A scanned page is drawn (pdf.js, by `reader`) to read its lines. */
export async function findIn(doc: PDFDocument, o: FindOptions = {}): Promise<Found[]> {
  const pages = doc.getPages(), out: Found[] = [];
  let read: Awaited<ReturnType<Reader["open"]>> | null = null;
  try {
    for (const [pi, page] of pages.entries()) {
      if (o.pages && !o.pages.includes(pi)) continue;
      const box = boxOf(page), rot = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270, v = viewOf(box, rot);
      const vg = vectorGeo(doc, page, v);
      // underscores typed in a row are a rule at their foot
      const under: HS[] = [];
      for (const u of [...vg.under].sort((a, b) => b.base - a.base || a.x0 - b.x0)) {
        const last = under[under.length - 1] as (HS & { n?: number; base?: number; size?: number }) | undefined;
        if (last && Math.abs((last.base ?? 0) - u.base) <= 0.3 * u.size && u.x0 - last.x1 <= 0.3 * u.size) { last.x1 = u.x1; last.n = (last.n ?? 1) + 1; }
        else under.push(Object.assign({ y: u.base - 0.12 * u.size, x0: u.x0, x1: u.x1, w: 0.5, under: true }, { n: 1, base: u.base, size: u.size }));
      }
      let h = mergeH(vg.h), vs = mergeV(vg.vs), scan = false, marks: Geo["marks"];
      const area = (box[2] - box[0]) * (box[3] - box[1]);
      if (vg.picture >= 0.5 * area && h.length + vs.length < 8 && (o.reader || o.bytes)) {
        // a scanned page: its lines from its pixels
        try {
          read ??= await (o.reader ?? (await import("./pdfread.ts")).pdfjsReader).open(o.bytes ?? (await doc.save({ useObjectStreams: false, updateFieldAppearances: false })), o.password);
          const img = await read.render(pi, { scale: 3, annotations: false, allLayers: false });
          const rg = rasterGeo(img, v);
          h = mergeH([...vg.h, ...rg.h]); vs = mergeV([...vg.vs, ...rg.vs]); marks = rg.marks; scan = true;
        } catch (e) { passOn(e); /* it can't be drawn here: nothing found on it (round 20: but pdf.js not starting in the worker goes on up, to run it on the page's thread) */ }
      }
      h.push(...under.filter((u) => ((u as { n?: number }).n ?? 0) >= 3).map(({ y, x0, x1, w, under: un }) => ({ y, x0, x1, w, under: un })));
      const taken: Rect[] = [];
      for (const a of page.node.Annots()?.asArray() ?? []) {
        const d = doc.context.lookup(a);
        if (!(d instanceof PDFDict)) continue;
        const sub = d.lookup(N("Subtype")), rr = d.lookupMaybe(N("Rect"), PDFArray);
        if (!rr || (sub !== N("Widget") && sub !== N("FreeText"))) continue;
        const q = [0, 1, 2, 3].map((k) => num(rr.lookup(k)) ?? 0);
        taken.push(viewRect(v, [Math.min(q[0], q[2]), Math.min(q[1], q[3]), Math.abs(q[2] - q[0]), Math.abs(q[3] - q[1])]));
      }
      const found = detect({ v, h, vs, gl: vg.gl, phrases: phrasesOf(vg.gl), taken, scan, marks, art: (r) => artIn(vg.art, r) });
      // reading order: top to bottom, left to right
      found.sort((a, b) => b.rect[1] + b.rect[3] - (a.rect[1] + a.rect[3]) || a.rect[0] - b.rect[0]);
      found.forEach((f, k) => out.push({ ...f, id: `p${pi}f${k}`, page: pi, rot, rect: userRect(v, f.rect), scan }));
    }
  } finally { await read?.close(); }
  return out;
}
const boxOf = (p: PDFPage): Box => { const c = p.getCropBox(), m = p.getMediaBox(); const x0 = Math.max(c.x, m.x), y0 = Math.max(c.y, m.y), x1 = Math.min(c.x + c.width, m.x + m.width), y1 = Math.min(c.y + c.height, m.y + m.height); return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : [m.x, m.y, m.x + m.width, m.y + m.height]; };

// ── The fillable copy ─────────────────────────────────────
/** A field's name from its label: the words, without the dots a field name can't hold, at most 60 characters (cut at a
 *  word), made unique in the form ("Name", "Name 2"…); "Box 1", "Box 2"… (a check box "Check 1"…) when it has none. */
export function namesFor(list: { label: string; kind: FoundKind }[], taken: Iterable<string> = []): string[] {
  const used = new Set(taken), n = { Box: 0, Check: 0 };
  return list.map((f) => {
    // the words a person would call it: the label without its line number ("1 ", "5a ") and its asides in brackets,
    // and without the dots a field name can't hold
    let base = cleanLabel(f.label).replace(/^(?:\d{1,2}[a-z]?[.)]?|[a-z][.)])\s+(?=\S)/i, "").replace(/\s+\([^)]*\)/g, "").replace(/(\w)\.(?=\w)/g, "$1").replace(/\./g, " ").replace(/\s+/g, " ").trim();
    if (base.length > 60) base = base.slice(0, 60).replace(/\s+\S*$/, "") || base.slice(0, 60);
    if (!base) { const k = f.kind === "check" ? "Check" : "Box"; do base = `${k} ${++n[k]}`; while (used.has(base)); }
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base} ${i}`;
    used.add(name);
    return name;
  });
}
export type Made = { name: string; kind: FoundKind; page: number; rect: Rect; label: string; cells?: number };
/** Real form fields where the suggestions are: text fields (multi-line in a tall box), check boxes, combs (one
 *  character a box, MaxLen the boxes), each with its label as its tooltip and no border or fill of its own (the page
 *  already draws the place); turned with its page. Values are set by the caller (fillForm). */
export function addFields(doc: PDFDocument, list: Found[]): Made[] {
  const form = doc.getForm(), names = namesFor(list, form.getFields().map((f) => f.getName())), made: Made[] = [];
  const plain = { borderWidth: 0, backgroundColor: undefined, borderColor: undefined };
  list.forEach((f, i) => {
    const page = doc.getPage(f.page), [x, y, width, height] = f.rect, name = names[i];
    const field = f.kind === "check" ? form.createCheckBox(name) : form.createTextField(name);
    if (f.kind !== "check") {
      const tf = form.getTextField(name);
      if (f.kind === "comb" && f.cells && f.cells > 1) { tf.setMaxLength(f.cells); tf.enableCombing(); }
      else if (f.multiline) tf.enableMultiline();
      tf.addToPage(page, { x, y, width, height, ...plain } as never);
    } else form.getCheckBox(name).addToPage(page, { x, y, width, height, ...plain } as never);
    for (const w of field.acroField.getWidgets()) {
      if (f.rot) { const mk = w.dict.lookupMaybe(N("MK"), PDFDict) ?? doc.context.obj({}); mk.set(N("R"), doc.context.obj(f.rot)); w.dict.set(N("MK"), mk); }
    }
    // (round 20) a text field's size is "auto" (0 Tf): pdf-lib sizes the text to the unturned box as it adds it (a 20 by
    // 150 box on a page turned 90° came out at 133 points, cut off), and auto fits the box as it's turned, in every
    // reader and in the form's own drawing (form.ts)
    if (f.kind !== "check") for (const d of [field.acroField.dict, ...field.acroField.getWidgets().map((w) => w.dict)]) {
      const da = d.lookup(N("DA")), s = da instanceof PDFString || da instanceof PDFHexString ? da.decodeText() : "";
      if (s) d.set(N("DA"), PDFString.of(daWith(s, { size: 0 })));
    }
    if (f.label) field.acroField.dict.set(N("TU"), PDFString.of(f.label));
    made.push({ name, kind: f.kind, page: f.page, rect: f.rect, label: f.label, ...(f.cells ? { cells: f.cells } : {}) });
  });
  return made;
}
