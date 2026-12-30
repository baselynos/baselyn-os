// Appearances for markup annotations that came without one (flatten.ts draws them into the page). A reader draws such
// an annotation from its own entries; a flattened copy has to draw it the same way, or a visible comment would vanish.
// No DOM. Built from ISO 32000-1 §12.5.6 (annotation types and the entries each one's look comes from: §12.5.6.4 Text,
// .6 FreeText, .7 Line, .8 Square and Circle, .9 Polygon and PolyLine, .10 text markup, .13 Ink), Table 166–168
// (Border, BS, C, CA, IC, RD), §8.4 (line width, caps, joins, dashes), §11.3.5 (Multiply) and, for what each looks
// like where the specification leaves it to the reader, what pdf.js draws for the same entries (watched, not read).
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { daFont, fmt, latin1, stdWidth } from "./content.ts";
import { canEncode, type Rect } from "./model.ts";

const N = (s: string) => PDFName.of(s);
const num = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : undefined);
/** The annotation types a generated appearance is made for. */
export const DRAWN_TYPES = new Set(["Square", "Circle", "Line", "Polygon", "PolyLine", "Ink", "Highlight", "Underline", "StrikeOut", "Squiggly", "FreeText", "Text"]);
const WIN_EXTRA: Record<string, number> = { "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f };
/** Draws words with the system's fonts (the browser's canvas, or one the tests give): `text` in `size` points, wrapped
 *  into a box `w` × `h` points, aligned as /Q says, at `scale` pixels a point; null when it can't. Its alpha is the ink. */
/** Draws words as a picture (`scale` pixels a point): lines broken to `w` unless `nowrap`. Says how wide its widest
 *  line is (`textW`, points) and how many lines it made (`lines`), so a caller can tell whether everything fits (round
 *  18: a field's picture of its words is measured, never cut off unseen). */
export type TextPainter = (o: { text: string; size: number; color: [number, number, number]; w: number; h: number; align: number; scale: number; nowrap?: boolean }) => { w: number; h: number; rgba: Uint8Array; textW?: number; lines?: number } | null;
type Canvas2D = { getContext(k: "2d"): { font: string; fillStyle: string; textBaseline: string; measureText(s: string): { width: number }; fillText(s: string, x: number, y: number): void; getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } | null };
/** A TextPainter on a 2D canvas (`make` gives one of a size): lines broken at spaces, or between letters where a word
 *  doesn't fit (as Chinese or Japanese text breaks), a line every 1.16 em from the top. */
export function textPainter(make: (w: number, h: number) => Canvas2D, family = "sans-serif"): TextPainter {
  return (o) => {
    try {
      const W = Math.max(1, Math.ceil(o.w * o.scale)), H = Math.max(1, Math.ceil(o.h * o.scale)), g = make(W, H).getContext("2d");
      if (!g) return null;
      const px = o.size * o.scale, lines: string[] = [];
      g.font = `${px}px ${family}`; g.fillStyle = "#000"; g.textBaseline = "alphabetic";
      const wide = (t: string) => g.measureText(t).width > W;
      for (const para of o.text.split(/\r\n|\r|\n/)) {
        if (o.nowrap) { lines.push(para); continue; }
        let line = "";
        for (const ch of Array.from(para)) { if (line && wide(line + ch)) { const cut = /\s/.test(ch) ? -1 : line.search(/\s\S*$/); if (cut > 0) { lines.push(line.slice(0, cut)); line = line.slice(cut + 1) + ch; } else { lines.push(line); line = /\s/.test(ch) ? "" : ch; } } else line += ch; }
        lines.push(line);
      }
      let widest = 0;
      lines.forEach((l, k) => { const w = g.measureText(l).width, x = o.align === 1 ? (W - w) / 2 : o.align === 2 ? W - w : 0; widest = Math.max(widest, w); g.fillText(l, x, px * (0.8 + 1.16 * k)); });
      const d = g.getImageData(0, 0, W, H).data;
      return { w: W, h: H, rgba: new Uint8Array(d.buffer, d.byteOffset, d.byteLength), textW: widest / o.scale, lines: lines.length };
    } catch { return null; }
  };
}
/** A /DA colour (its operands and operator) as RGB. */
function colourOf(nums: string, op: string): number[] {
  const v = nums.split(/\s+/).map(Number);
  if (op === "g") return [v[0], v[0], v[0]];
  if (op === "k") return [(1 - v[0]) * (1 - v[3]), (1 - v[1]) * (1 - v[3]), (1 - v[2]) * (1 - v[3])];
  return [v[0], v[1], v[2]];
}
/** A character's WinAnsi code, or "?" for one the standard fonts don't have. */
const winAnsi = (ch: string) => { const c = ch.codePointAt(0)!; return (c >= 32 && c <= 126) || (c >= 160 && c <= 255) ? c : WIN_EXTRA[ch] ?? 63; };

/** An annotation's colour entry as a fill and a stroke operator, or null for none (an empty array is no colour). */
function colour(o: PDFObject | undefined): { fill: string; stroke: string } | null {
  if (!(o instanceof PDFArray)) return null;
  const v = o.asArray().map((x) => num(x) ?? 0).map(fmt);
  if (v.length === 1) return { fill: `${v[0]} g`, stroke: `${v[0]} G` };
  if (v.length === 3) return { fill: `${v.join(" ")} rg`, stroke: `${v.join(" ")} RG` };
  if (v.length === 4) return { fill: `${v.join(" ")} k`, stroke: `${v.join(" ")} K` };
  return null;
}
/** Its border: the width (BS /W, else /Border's third number; 1 when neither says) and dashes. */
function border(doc: PDFDocument, a: PDFDict): { w: number; dash: string } {
  const deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? doc.context.lookup(o) : o);
  const bs = deref(a.get(N("BS"))), b = deref(a.get(N("Border")));
  if (bs instanceof PDFDict) {
    const w = num(deref(bs.get(N("W")))) ?? 1, d = deref(bs.get(N("D")));
    const dash = deref(bs.get(N("S"))) === N("D") ? `[${(d instanceof PDFArray ? d.asArray().map((x) => num(x) ?? 3) : [3]).map(fmt).join(" ")}] 0 d` : "";
    return { w: Math.max(0, w), dash };
  }
  if (b instanceof PDFArray && b.size() >= 3) {
    const d = deref(b.get(3));
    return { w: Math.max(0, num(deref(b.get(2))) ?? 1), dash: d instanceof PDFArray ? `[${d.asArray().map((x) => fmt(num(x) ?? 3)).join(" ")}] 0 d` : "" };
  }
  return { w: 1, dash: "" };
}
const numbers = (o: PDFObject | undefined, doc: PDFDocument): number[] => { const v = o instanceof PDFRef ? doc.context.lookup(o) : o; return v instanceof PDFArray ? v.asArray().map((x) => num(x instanceof PDFRef ? doc.context.lookup(x) : x) ?? 0) : []; };
const pts = (v: number[]) => { const out: [number, number][] = []; for (let k = 0; k + 1 < v.length; k += 2) out.push([v[k], v[k + 1]]); return out; };
/** The quadrilaterals of a text markup annotation, each as its four corners in the order Acrobat writes them
 *  (top-left, top-right, bottom-left, bottom-right), with its baseline and its top edge. */
function quads(v: number[]) {
  const out: { poly: [number, number][]; bottom: [[number, number], [number, number]]; top: [[number, number], [number, number]]; h: number }[] = [];
  for (let k = 0; k + 7 < v.length; k += 8) {
    const [p1, p2, p3, p4] = pts(v.slice(k, k + 8));
    // Acrobat writes top-left, top-right, bottom-left, bottom-right (its two long edges run the same way); the
    // specification's text says counter-clockwise from the baseline's start (they run opposite ways). Either way the
    // quadrilateral is drawn as it is, its corners in order round it, never its bounding box.
    const z = (p2[0] - p1[0]) * (p4[0] - p3[0]) + (p2[1] - p1[1]) * (p4[1] - p3[1]) >= 0;
    const top: [[number, number], [number, number]] = z ? [p1, p2] : [p4, p3], bottom: [[number, number], [number, number]] = z ? [p3, p4] : [p1, p2];
    out.push({ poly: [top[0], top[1], bottom[1], bottom[0]], bottom, top, h: Math.hypot(top[0][0] - bottom[0][0], top[0][1] - bottom[0][1]) });
  }
  return out;
}
const path = (p: [number, number][], close: boolean) => p.map(([x, y], k) => `${fmt(x)} ${fmt(y)} ${k ? "l" : "m"}`).join(" ") + (close ? " h" : "");
/** An ellipse in a box, as four Bézier quarters. */
function ellipse(x0: number, y0: number, x1: number, y1: number): string {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2, k = 0.5523, f = fmt;
  return `${f(cx + rx)} ${f(cy)} m ${f(cx + rx)} ${f(cy + ry * k)} ${f(cx + rx * k)} ${f(cy + ry)} ${f(cx)} ${f(cy + ry)} c ${f(cx - rx * k)} ${f(cy + ry)} ${f(cx - rx)} ${f(cy + ry * k)} ${f(cx - rx)} ${f(cy)} c ${f(cx - rx)} ${f(cy - ry * k)} ${f(cx - rx * k)} ${f(cy - ry)} ${f(cx)} ${f(cy - ry)} c ${f(cx + rx * k)} ${f(cy - ry)} ${f(cx + rx)} ${f(cy - ry * k)} ${f(cx + rx)} ${f(cy)} c h`;
}

/** An appearance for an annotation of one of DRAWN_TYPES that has none: a form XObject drawn in the page's own
 *  coordinates (placed as it is, not fitted to the rectangle; its box reaches a little past it), or null when its
 *  entries say nothing is drawn. */
export function makeAppearance(doc: PDFDocument, a: PDFDict, rect: Rect, paint?: TextPainter): PDFRef | null {
  const ctx = doc.context, sub = a.get(N("Subtype")), kind = sub instanceof PDFName ? sub.decodeText() : "";
  const deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const cv = deref(a.get(N("C"))), c = cv === undefined ? { fill: "0 g", stroke: "0 G" } : colour(cv), ic = colour(deref(a.get(N("IC")))), ca = num(deref(a.get(N("CA")))), bd = border(doc, a); // (no /C: black, as a reader draws it; an empty one: no colour)
  const gs: Record<string, unknown> = {}, fonts: Record<string, unknown> = {}, res: Record<string, unknown> = {};
  let body = "";
  const stroke = (p: string, fill: boolean) => { // fill with IC, stroke with C, as the entries ask
    const doFill = fill && !!ic, doStroke = !!c && bd.w > 0;
    if (!doFill && !doStroke) return "";
    return `${doFill ? ic!.fill : ""} ${doStroke ? `${c!.stroke} ${fmt(bd.w)} w ${bd.dash}` : ""} ${p} ${doFill && doStroke ? "B" : doFill ? "f" : "S"}`;
  };
  const inner = (inset: number): [number, number, number, number] => [rect[0] + inset, rect[1] + inset, rect[0] + rect[2] - inset, rect[1] + rect[3] - inset]; // (the whole rectangle: /RD isn't used, as readers draw it)
  switch (kind) {
    case "Square": { const [x0, y0, x1, y1] = inner(bd.w / 2); if (x1 > x0 && y1 > y0) body = stroke(`${fmt(x0)} ${fmt(y0)} ${fmt(x1 - x0)} ${fmt(y1 - y0)} re`, true); break; }
    case "Circle": { const [x0, y0, x1, y1] = inner(bd.w / 2); if (x1 > x0 && y1 > y0) body = stroke(ellipse(x0, y0, x1, y1), true); break; }
    case "Line": { const l = numbers(a.get(N("L")), doc); if (l.length >= 4 && c && bd.w > 0) body = `${c.stroke} ${fmt(bd.w)} w ${bd.dash} ${path(pts(l.slice(0, 4)), false)} S`; break; }
    case "Polygon": case "PolyLine": { const v = pts(numbers(a.get(N("Vertices")), doc)); if (v.length >= 2) body = stroke(path(v, false), kind === "Polygon"); break; } // (a polygon's outline isn't closed; its fill is)
    case "Ink": {
      const list = deref(a.get(N("InkList")));
      if (list instanceof PDFArray && c && bd.w > 0) body = `${c.stroke} ${fmt(bd.w)} w ${bd.dash} ${list.asArray().map((s) => pts(numbers(s, doc))).filter((p) => p.length).map((p) => (p.length === 1 ? path([p[0], p[0]], false) : path(p, false))).join(" ")} S`;
      break;
    }
    case "Highlight": case "Underline": case "StrikeOut": case "Squiggly": {
      const q = quads(numbers(a.get(N("QuadPoints")), doc));
      if (!q.length || !c) break;
      if (kind === "Highlight") { gs.H = ctx.obj({ Type: "ExtGState", BM: "Multiply" }); body = `/H gs ${c.fill} ${q.map((x) => path(x.poly, true)).join(" ")} f`; break; }
      const line = (from: [number, number], to: [number, number], off: number, h: number) => { // a line along the edge, moved up by `off` of the quad's height
        const dx = to[0] - from[0], dy = to[1] - from[1], len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len, o = off * h;
        return [[from[0] + nx * o, from[1] + ny * o], [to[0] + nx * o, to[1] + ny * o]] as [number, number][];
      };
      // an underline 0.6 thick, 1.3 above the baseline; a strike-out 1 thick through the middle; a squiggle 1 thick, a
      // zigzag a sixth of the line's height high and 4 units long, cut off where the line ends
      if (kind === "Underline") body = `${c.stroke} 0.6 w ${q.map((x) => path(line(x.bottom[0], x.bottom[1], 1.3 / (x.h || 1), x.h), false)).join(" ")} S`;
      else if (kind === "StrikeOut") body = `${c.stroke} 1 w ${q.map((x) => path(line(x.bottom[0], x.bottom[1], 0.5, x.h), false)).join(" ")} S`;
      else body = q.map((x) => {
        const [b0, b1] = x.bottom, len = Math.hypot(b1[0] - b0[0], b1[1] - b0[1]) || 1, ux = (b1[0] - b0[0]) / len, uy = (b1[1] - b0[1]) / len, amp = x.h / 6, wave: [number, number][] = [];
        for (let t = 0, k = 0; t <= len + 1e-6; t += 2, k++) { const up = k % 2 ? 0 : amp; wave.push([b0[0] + ux * t - uy * up, b0[1] + uy * t + ux * up]); }
        const at = (t: number, up: number): [number, number] => [b0[0] + ux * t - uy * up, b0[1] + uy * t + ux * up];
        return `q ${path([at(0, -2), at(len, -2), at(len, x.h + 2), at(0, x.h + 2)], true)} W n ${c.stroke} 1 w ${path(wave, false)} S Q`;
      }).join(" ");
      break;
    }
    case "FreeText": {
      const contents = deref(a.get(N("Contents"))), text = contents instanceof PDFString || contents instanceof PDFHexString ? contents.decodeText() : "";
      const da = deref(a.get(N("DA"))), daText = da instanceof PDFString || da instanceof PDFHexString ? da.decodeText() : "", f = daFont(daText);
      const size = f?.size || 12, col = /((?:[-+\d.]+\s+){1,4})(rg|g|k)\b/.exec(daText);
      const q = num(deref(a.get(N("Q")))) ?? 0, [fx0, fy0, fx1, fy1] = inner(Math.max(bd.w, 0) + 2);
      if (a.has(N("BS")) && c && bd.w > 0) { const [bx0, by0, bx1, by1] = inner(bd.w / 2); body += `${c.stroke} ${fmt(bd.w)} w ${bd.dash} ${fmt(bx0)} ${fmt(by0)} ${fmt(bx1 - bx0)} ${fmt(by1 - by0)} re S `; }
      // /Rotate (a free-text comment turned 90, 180 or 270 degrees counter-clockwise in its rectangle, as Acrobat makes
      // one): the words are laid out in the turned frame and drawn through its turn
      const turn = (((Math.round((num(deref(a.get(N("Rotate")))) ?? 0) / 90) * 90) % 360) + 360) % 360, side = turn % 180 !== 0;
      const fw = fx1 - fx0, fh = fy1 - fy0, x0 = 0, y0 = 0, x1 = side ? fh : fw, y1 = side ? fw : fh;
      const frame = turn === 90 ? [0, 1, -1, 0, fx1, fy0] : turn === 180 ? [-1, 0, 0, -1, fx1, fy1] : turn === 270 ? [0, -1, 1, 0, fx0, fy1] : [1, 0, 0, 1, fx0, fy0];
      const before = body;
      body += `q ${frame.map(fmt).join(" ")} cm `;
      if (text.trim() && x1 > x0 && !canEncode(text)) { // letters the standard fonts don't have (你好): drawn as a picture by the system's own fonts, never a "?"
        const rgb = col ? colourOf(col[1].trim(), col[2]) : [0, 0, 0], drawn = paint?.({ text, size, color: rgb as [number, number, number], w: x1 - x0, h: y1 - y0, align: q, scale: 4 });
        if (!drawn) return null; // (nothing here can draw it: the caller says so)
        const n = drawn.w * drawn.h, solid = new Uint8Array(n * 3), alpha = new Uint8Array(n);
        for (let k = 0; k < n; k++) { solid[k * 3] = Math.round(rgb[0] * 255); solid[k * 3 + 1] = Math.round(rgb[1] * 255); solid[k * 3 + 2] = Math.round(rgb[2] * 255); alpha[k] = drawn.rgba[k * 4 + 3]; }
        const mask = ctx.register(ctx.flateStream(alpha, { Type: "XObject", Subtype: "Image", Width: drawn.w, Height: drawn.h, ColorSpace: "DeviceGray", BitsPerComponent: 8 } as never));
        res.XObject = ctx.obj({ T: ctx.register(ctx.flateStream(solid, { Type: "XObject", Subtype: "Image", Width: drawn.w, Height: drawn.h, ColorSpace: "DeviceRGB", BitsPerComponent: 8, SMask: mask } as never)) });
        body += `q ${fmt(x1 - x0)} 0 0 ${fmt(y1 - y0)} ${fmt(x0)} ${fmt(y0)} cm /T Do Q`;
      } else if (text.trim() && x1 > x0) {
        fonts.F = ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" });
        const width = (s: string) => Array.from(s).reduce((t, ch) => t + (stdWidth("Helvetica", ch) ?? 556), 0) * size / 1000, max = x1 - x0, lines: string[] = [];
        for (const para of text.split(/\r\n|\r|\n/)) { let line = ""; for (const word of para.split(/(?<=\s)/)) { if (line && width(line + word) > max) { lines.push(line.trimEnd()); line = word.trimStart(); } else line += word; } lines.push(line.trimEnd()); }
        const hex = (s: string) => `<${Array.from(s, (ch) => winAnsi(ch).toString(16).padStart(2, "0")).join("")}>`;
        body += `BT /F ${fmt(size)} Tf ${col ? `${col[1].trim()} ${col[2]}` : "0 g"} ${lines.map((l, k) => { const x = q === 1 ? x0 + (max - width(l)) / 2 : q === 2 ? x1 - width(l) : x0, y = y1 - size * (0.8 + 1.16 * k); return y < y0 - size ? "" : `1 0 0 1 ${fmt(x)} ${fmt(y)} Tm ${hex(l)} Tj`; }).join(" ")} ET`;
      }
      body = body.endsWith(" cm ") ? before : `${body} Q`; // (no words: nothing in the frame)
      break;
    }
    case "Text": { // the closed note: a folded sheet in its colour (yellow unless it says), lines for writing, top-left in its rectangle
      const s = Math.min(20, rect[2], rect[3]), x = rect[0], y = rect[1] + rect[3] - s, fill = (cv === undefined ? null : c) ?? { fill: "1 0.82 0 rg", stroke: "" };
      if (s > 2) body = `${fill.fill} 0 G 0.6 w ${fmt(x + 0.5)} ${fmt(y + 0.5)} ${fmt(s - 1)} ${fmt(s - 1)} re B ${[0.3, 0.5, 0.7].map((t) => `${fmt(x + s * 0.2)} ${fmt(y + s * t)} m ${fmt(x + s * 0.8)} ${fmt(y + s * t)} l`).join(" ")} S`;
      break;
    }
  }
  if (!body.trim()) return null;
  if (ca !== undefined && ca >= 0 && ca < 1) { gs.A = ctx.obj({ Type: "ExtGState", CA: ca, ca }); body = `/A gs ${body}`; } // (a generated appearance carries the annotation's opacity itself, §12.5.6.2)
  if (Object.keys(gs).length) res.ExtGState = ctx.obj(gs as never);
  if (Object.keys(fonts).length) res.Font = ctx.obj(fonts as never);
  const m = 2 * bd.w + 10; // (drawn in the page's own coordinates, placed as it is: its box reaches past the rectangle, as a reader's own drawing does)
  return ctx.register(ctx.flateStream(latin1(`q ${body} Q`), { Type: "XObject", Subtype: "Form", BBox: [rect[0] - m, rect[1] - m, rect[0] + rect[2] + m, rect[1] + rect[3] + m], Resources: ctx.obj(res as never) } as never));
}
