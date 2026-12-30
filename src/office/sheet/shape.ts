// Shapes and text boxes floating over a sheet (rectangles, rounded boxes, ovals, arrows, lines, callouts and the text
// in them), read from the drawing's own XML so the grid can draw them as they look in Excel. They stay the file's:
// saving writes their XML back as it was (drawing.ts keeps it, moving it with its cells). No DOM.
// Built from ECMA-376 Part 1, 20.1 (DrawingML: spPr, xfrm with off / ext / rot / flips, prstGeom and its adjust
// values, solidFill / noFill / gradFill, ln with w / prstDash / headEnd / tailEnd, the colour models and their
// changes: lumMod, lumOff, shade, tint, alpha; txBody: bodyPr insets / anchor / wrap, p, pPr algn, r, rPr sz / b / i /
// u / strike / solidFill / latin, br, fld; style with lnRef / fillRef / fontRef), 20.1.10.56 (the preset shape names)
// and 20.5 (the spreadsheet drawing: sp, cxnSp, grpSp with chOff / chExt), and what Excel for Mac drew in its PDFs.
import { NS, conventional, kid, kids, local, parse, xbool, type El, type Scope } from "./xml.ts";

export type Fill = { color: string; alpha?: number } | null; // null: no fill
export type Line = { color: string; w: number; dash?: string; alpha?: number; head?: string; tail?: string } | null;
export type Run = { t: string; b?: 1; i?: 1; u?: 1; x?: 1; size: number; color?: string; font?: string };
export type Para = { align: "left" | "center" | "right" | "justify"; runs: Run[]; size: number };
/** One shape, placed as fractions of its anchor's box (a group's children each within it). */
export type ShapeView = {
  geom: string; adj: Record<string, number>; x: number; y: number; w: number; h: number; rot: number; flipH: boolean; flipV: boolean;
  fill: Fill; line: Line; text: Para[]; anchor: "top" | "middle" | "bottom"; inset: [number, number, number, number]; wrap: boolean; vert?: string;
};

const SCHEME = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
const ALIAS: Record<string, number> = { bg1: 0, tx1: 1, bg2: 2, tx2: 3 };
const PRESET: Record<string, string> = { black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00", gray: "808080", grey: "808080" };
const rgbOf = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const hexOf = (rgb: number[]) => rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
function toHsl([r, g, b]: number[]): number[] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function fromHsl([h, s, l]: number[]): number[] {
  if (!s) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}
/** A DrawingML colour (srgbClr, schemeClr, sysClr, prstClr; phClr the style's own) with its changes applied. */
export function dmlColor(el: El | undefined, theme: string[], ph?: { color: string; alpha?: number }): { color: string; alpha?: number } | undefined {
  if (!el) return undefined;
  const ln = local(el.n);
  let hex: string | undefined, alpha: number | undefined;
  if (ln === "srgbClr") hex = el.a.val;
  else if (ln === "sysClr") hex = el.a.lastClr ?? (el.a.val === "window" ? "FFFFFF" : "000000");
  else if (ln === "prstClr") hex = PRESET[el.a.val ?? ""] ?? "000000";
  else if (ln === "schemeClr") {
    if (el.a.val === "phClr") { if (!ph) return undefined; hex = ph.color.replace("#", ""); alpha = ph.alpha; }
    else { const k = SCHEME.indexOf(el.a.val ?? ""), i = k >= 0 ? k : ALIAS[el.a.val ?? ""] ?? 4; hex = theme[i]; }
  }
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return undefined;
  let rgb = rgbOf(hex);
  for (const m of el.k) {
    const v = Number(m.a.val ?? 0) / 100000, n = local(m.n);
    if (n === "shade") rgb = rgb.map((c) => c * v);
    else if (n === "tint") rgb = rgb.map((c) => c + (1 - c) * (1 - v));
    else if (n === "lumMod" || n === "lumOff") { const hsl = toHsl(rgb); hsl[2] = n === "lumMod" ? hsl[2] * v : hsl[2] + v; rgb = fromHsl([hsl[0], hsl[1], Math.max(0, Math.min(1, hsl[2]))]); }
    else if (n === "satMod") { const hsl = toHsl(rgb); rgb = fromHsl([hsl[0], Math.min(1, hsl[1] * v), hsl[2]]); }
    else if (n === "alpha") alpha = v;
  }
  return { color: `#${hexOf(rgb)}`, ...(alpha !== undefined && alpha < 1 ? { alpha } : {}) };
}
const colorIn = (el: El | undefined) => el?.k.find((k) => /Clr$/.test(local(k.n)));
const LINE_W = [6350, 12700, 19050]; // the Office theme's three line widths (lnStyleLst), for a style's lnRef
const EMU = 9525;

/** A fill from spPr (or a style's fillRef when spPr says nothing): solid, none, or a gradient's first colour. */
function fillOf(spPr: El | undefined, style: El | undefined, theme: string[]): Fill {
  if (kid(spPr, "a:noFill")) return null;
  const solid = kid(spPr, "a:solidFill");
  if (solid) return dmlColor(colorIn(solid), theme) ?? null;
  const grad = kid(spPr, "a:gradFill");
  if (grad) { const stops = kids(kid(grad, "gsLst"), "gs"); return dmlColor(colorIn(stops[Math.floor(stops.length / 2)] ?? stops[0]), theme) ?? null; }
  const ref = kid(style, "a:fillRef");
  if (ref && Number(ref.a.idx) > 0) return dmlColor(colorIn(ref), theme) ?? null;
  return null;
}
function lineOf(spPr: El | undefined, style: El | undefined, theme: string[]): Line {
  const ln = kid(spPr, "a:ln"), ref = kid(style, "a:lnRef"), idx = Number(ref?.a.idx ?? 0);
  if (kid(ln, "noFill")) return null;
  const own = kid(ln, "solidFill") ? dmlColor(colorIn(kid(ln, "solidFill")), theme) : undefined, fromRef = idx > 0 ? dmlColor(colorIn(ref), theme) : undefined;
  const c = own ?? fromRef;
  if (!c) return null;
  const w = Number(ln?.a.w ?? (idx > 0 ? LINE_W[idx - 1] ?? 12700 : 9525)) / EMU * 1;
  const dash = kid(ln, "prstDash")?.a.val, head = kid(ln, "headEnd")?.a.type, tail = kid(ln, "tailEnd")?.a.type;
  return { color: c.color, w: Math.max(0.5, w), ...(c.alpha !== undefined ? { alpha: c.alpha } : {}), ...(dash && dash !== "solid" ? { dash } : {}), ...(head && head !== "none" ? { head } : {}), ...(tail && tail !== "none" ? { tail } : {}) };
}
function textOf(txBody: El | undefined, style: El | undefined, theme: string[]): Para[] {
  if (!txBody) return [];
  const fontColor = dmlColor(colorIn(kid(style, "a:fontRef")), theme)?.color;
  const lvl = kid(kid(txBody, "a:lstStyle"), "lvl1pPr"), lvlR = kid(lvl, "defRPr");
  return kids(txBody, "a:p").map((p) => {
    const pPr = kid(p, "pPr"), algn = pPr?.a.algn ?? lvl?.a.algn, endSz = Number(kid(p, "endParaRPr")?.a.sz ?? 0);
    const runs: Run[] = [];
    for (const k of p.k) {
      const n = local(k.n);
      if (n !== "r" && n !== "fld" && n !== "br") continue;
      if (n === "br") { runs.push({ t: "\n", size: 11 }); continue; }
      const rPr = kid(k, "rPr"), a = { ...(lvlR?.a ?? {}), ...(rPr?.a ?? {}) }, fill = kid(rPr, "solidFill") ?? kid(lvlR, "solidFill");
      const color = (fill && dmlColor(colorIn(fill), theme)?.color) ?? fontColor;
      const font = kid(rPr, "latin")?.a.typeface;
      runs.push({
        t: kid(k, "t")?.t ?? "", size: Number(a.sz ?? 1100) / 100,
        ...(xbool(a.b) ? { b: 1 as const } : {}), ...(xbool(a.i) ? { i: 1 as const } : {}), ...(a.u && a.u !== "none" ? { u: 1 as const } : {}), ...(a.strike && a.strike !== "noStrike" ? { x: 1 as const } : {}),
        ...(color ? { color } : {}), ...(font && !/^\+/.test(font) ? { font } : {}),
      });
    }
    const size = runs.length ? Math.max(...runs.map((r) => r.size)) : endSz ? endSz / 100 : 11;
    return { align: algn === "ctr" ? "center" : algn === "r" ? "right" : algn === "just" || algn === "dist" ? "justify" : "left", runs, size };
  });
}
type Xf = { x: number; y: number; w: number; h: number; rot: number; flipH: boolean; flipV: boolean };
const xfrmOf = (el: El | undefined): Xf | null => {
  const x = kid(el, "a:xfrm");
  if (!x) return null;
  const off = kid(x, "off"), ext = kid(x, "ext");
  return { x: Number(off?.a.x ?? 0), y: Number(off?.a.y ?? 0), w: Number(ext?.a.cx ?? 0), h: Number(ext?.a.cy ?? 0), rot: Number(x.a.rot ?? 0) / 60000, flipH: xbool(x.a.flipH), flipV: xbool(x.a.flipV) };
};
function shapeOf(el: El, box: Xf, theme: string[]): ShapeView {
  const spPr = kid(el, "spPr"), style = kid(el, "style"), geom = kid(spPr, "a:prstGeom"), body = kid(el, "txBody"), bodyPr = kid(body, "a:bodyPr");
  const adj: Record<string, number> = {};
  for (const g of kids(kid(geom, "avLst"), "gd")) { const m = /^val[ \t\r\n]+(-?\d+)/.exec(g.a.fmla ?? ""); if (g.a.name && m) adj[g.a.name] = Number(m[1]); }
  const ins = (k: string, d: number) => Number(bodyPr?.a[k] ?? d) / EMU;
  const connector = local(el.n) === "cxnSp";
  return {
    geom: geom?.a.prst ?? (kid(spPr, "a:custGeom") ? "rect" : "rect"), adj, ...box,
    fill: connector ? null : fillOf(spPr, style, theme), line: lineOf(spPr, style, theme), text: textOf(body, style, theme),
    anchor: bodyPr?.a.anchor === "ctr" ? "middle" : bodyPr?.a.anchor === "b" ? "bottom" : "top", inset: [ins("lIns", 91440), ins("tIns", 45720), ins("rIns", 91440), ins("bIns", 45720)],
    wrap: bodyPr?.a.wrap !== "none", ...(bodyPr?.a.vert && bodyPr.a.vert !== "horz" ? { vert: bodyPr.a.vert } : {}),
  };
}
/** Is a kept drawing anchor a shape, text box, line or group of them (not a form control)? */
/** The namespaces a drawing anchor's XML is read in when its drawing's own aren't known: the conventional ones. */
const DRAWING_SCOPE = conventional(["xdr", "a", "r", "mc", "a14", "a16"]);
const SHAPES = ["sp", "grpSp", "cxnSp"];
/** Is this drawing anchor's XML a shape (read as XML: a shape, a group or a connector inside it)? */
export const isShapeXml = (xml: string, scope: Scope = DRAWING_SCOPE) => parse(xml, undefined, scope).k.some((k) => SHAPES.includes(local(k.n)) && NS.xdr.includes(k.u));
const caches = new WeakMap<Scope, Map<string, ShapeView[] | null>>();
/** The shapes in one drawing anchor's XML (null: nothing this draws, e.g. a form control), placed as fractions of the
 *  anchor's box. */
export function shapesIn(xml: string, theme: string[], scope: Scope = DRAWING_SCOPE): ShapeView[] | null {
  const key = theme.join("") + xml;
  let cache = caches.get(scope);
  if (!cache) caches.set(scope, (cache = new Map()));
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const root = parse(xml, undefined, scope), top = root.k.find((k) => ["sp", "cxnSp", "grpSp"].includes(local(k.n)));
  let out: ShapeView[] | null = null;
  if (top) {
    out = [];
    const whole = xfrmOf(local(top.n) === "grpSp" ? kid(top, "grpSpPr") : kid(top, "spPr"));
    const W = whole?.w || 1, H = whole?.h || 1, X0 = whole?.x ?? 0, Y0 = whole?.y ?? 0;
    // a group's children sit in its own coordinates (chOff / chExt), scaled into the group's box
    const walk = (el: El, map: (x: Xf) => Xf) => {
      const n = local(el.n);
      if (n === "grpSp") {
        const g = kid(kid(el, "grpSpPr"), "a:xfrm"), off = kid(g, "off"), ext = kid(g, "ext"), co = kid(g, "chOff"), ce = kid(g, "chExt");
        const gx = Number(off?.a.x ?? 0), gy = Number(off?.a.y ?? 0), sx = Number(ext?.a.cx ?? 1) / (Number(ce?.a.cx ?? ext?.a.cx ?? 1) || 1), sy = Number(ext?.a.cy ?? 1) / (Number(ce?.a.cy ?? ext?.a.cy ?? 1) || 1), cx0 = Number(co?.a.x ?? off?.a.x ?? 0), cy0 = Number(co?.a.y ?? off?.a.y ?? 0);
        const inner = (x: Xf): Xf => map({ ...x, x: gx + (x.x - cx0) * sx, y: gy + (x.y - cy0) * sy, w: x.w * sx, h: x.h * sy });
        for (const k of el.k) walk(k, inner);
      } else if (n === "sp" || n === "cxnSp") {
        const x = xfrmOf(kid(el, "spPr")) ?? { x: X0, y: Y0, w: W, h: H, rot: 0, flipH: false, flipV: false }, m = map(x);
        out!.push(shapeOf(el, { ...m, x: (m.x - X0) / W, y: (m.y - Y0) / H, w: m.w / W, h: m.h / H }, theme));
      }
    };
    walk(top, (x) => x);
    if (!out.length) out = null;
  }
  if (cache.size > 500) cache.clear();
  cache.set(key, out);
  return out;
}

// ── The outline of a preset shape, w × h ─────────────────
const a = (s: ShapeView, name: string, d: number) => (s.adj[name] ?? d) / 100000;
/** An SVG path for a preset shape (the common ones; anything else is drawn as its box). */
export function geomPath(s: ShapeView, w: number, h: number): string {
  const m = Math.min(w, h), P = (pts: [number, number][]) => `M${pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("L")}Z`;
  switch (s.geom) {
    case "ellipse": case "flowChartConnector": return `M0 ${h / 2}A${w / 2} ${h / 2} 0 1 0 ${w} ${h / 2}A${w / 2} ${h / 2} 0 1 0 0 ${h / 2}Z`;
    case "roundRect": case "flowChartAlternateProcess": { const r = m * a(s, "adj", 16667); return `M${r} 0H${w - r}A${r} ${r} 0 0 1 ${w} ${r}V${h - r}A${r} ${r} 0 0 1 ${w - r} ${h}H${r}A${r} ${r} 0 0 1 0 ${h - r}V${r}A${r} ${r} 0 0 1 ${r} 0Z`; }
    case "flowChartTerminator": { const r = Math.min(h / 2, w / 2); return `M${r} 0H${w - r}A${r} ${h / 2} 0 0 1 ${w - r} ${h}H${r}A${r} ${h / 2} 0 0 1 ${r} 0Z`; }
    case "triangle": { const x = w * a(s, "adj", 50000); return P([[x, 0], [w, h], [0, h]]); }
    case "rtTriangle": return P([[0, 0], [w, h], [0, h]]);
    case "diamond": case "flowChartDecision": return P([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]);
    case "parallelogram": case "flowChartInputOutput": { const x = m * a(s, "adj", 25000); return P([[x, 0], [w, 0], [w - x, h], [0, h]]); }
    case "trapezoid": { const x = m * a(s, "adj", 25000); return P([[x, 0], [w - x, 0], [w, h], [0, h]]); }
    case "homePlate": { const x = w - m * a(s, "adj", 50000); return P([[0, 0], [x, 0], [w, h / 2], [x, h], [0, h]]); }
    case "pentagon": return P([[w / 2, 0], [w, h * 0.382], [w * 0.809, h], [w * 0.191, h], [0, h * 0.382]]); // the regular one (homePlate is the arrow-ended box)
    case "chevron": { const x = m * a(s, "adj", 50000); return P([[0, 0], [w - x, 0], [w, h / 2], [w - x, h], [0, h], [x, h / 2]]); }
    case "hexagon": { const x = m * a(s, "adj", 25000); return P([[x, 0], [w - x, 0], [w, h / 2], [w - x, h], [x, h], [0, h / 2]]); }
    case "octagon": { const x = m * a(s, "adj", 29289); return P([[x, 0], [w - x, 0], [w, x], [w, h - x], [w - x, h], [x, h], [0, h - x], [0, x]]); }
    case "plus": { const x = m * a(s, "adj", 25000); return P([[x, 0], [w - x, 0], [w - x, x], [w, x], [w, h - x], [w - x, h - x], [w - x, h], [x, h], [x, h - x], [0, h - x], [0, x], [x, x]]); }
    case "rightArrow": { const t = h * a(s, "adj1", 50000) / 2, hl = m * a(s, "adj2", 50000); return P([[0, h / 2 - t], [w - hl, h / 2 - t], [w - hl, 0], [w, h / 2], [w - hl, h], [w - hl, h / 2 + t], [0, h / 2 + t]]); }
    case "leftArrow": { const t = h * a(s, "adj1", 50000) / 2, hl = m * a(s, "adj2", 50000); return P([[w, h / 2 - t], [hl, h / 2 - t], [hl, 0], [0, h / 2], [hl, h], [hl, h / 2 + t], [w, h / 2 + t]]); }
    case "upArrow": { const t = w * a(s, "adj1", 50000) / 2, hl = m * a(s, "adj2", 50000); return P([[w / 2 - t, h], [w / 2 - t, hl], [0, hl], [w / 2, 0], [w, hl], [w / 2 + t, hl], [w / 2 + t, h]]); }
    case "downArrow": { const t = w * a(s, "adj1", 50000) / 2, hl = m * a(s, "adj2", 50000); return P([[w / 2 - t, 0], [w / 2 - t, h - hl], [0, h - hl], [w / 2, h], [w, h - hl], [w / 2 + t, h - hl], [w / 2 + t, 0]]); }
    case "leftRightArrow": { const t = h * a(s, "adj1", 50000) / 2, hl = m * a(s, "adj2", 50000); return P([[0, h / 2], [hl, 0], [hl, h / 2 - t], [w - hl, h / 2 - t], [w - hl, 0], [w, h / 2], [w - hl, h], [w - hl, h / 2 + t], [hl, h / 2 + t], [hl, h]]); }
    case "star5": { const pts: [number, number][] = []; for (let i = 0; i < 10; i++) { const r = i % 2 ? 0.382 : 1, t = -Math.PI / 2 + (i * Math.PI) / 5; pts.push([w / 2 + (w / 2) * r * Math.cos(t), h / 2 + (h / 2) * r * Math.sin(t) * 1.05 + h * 0.025]); } return P(pts); }
    case "wedgeRectCallout": case "wedgeRoundRectCallout": { const tx = w / 2 + w * a(s, "adj1", -20833), ty = h / 2 + h * a(s, "adj2", 62500); return `M0 0H${w}V${h}H${w * 0.58}L${tx.toFixed(1)} ${ty.toFixed(1)}L${w * 0.42} ${h}H0Z`; }
    case "flowChartDocument": return `M0 0H${w}V${h * 0.83}C${w * 0.7} ${h * 0.7} ${w * 0.35} ${h * 1.05} 0 ${h * 0.9}Z`;
    case "can": case "flowChartMagneticDisk": { const ry = h * 0.1; return `M0 ${ry}A${w / 2} ${ry} 0 0 1 ${w} ${ry}V${h - ry}A${w / 2} ${ry} 0 0 1 0 ${h - ry}Z M0 ${ry}A${w / 2} ${ry} 0 0 0 ${w} ${ry}`; }
    case "line": case "straightConnector1": case "bentConnector3": case "curvedConnector3": return "";
    default: return `M0 0H${w}V${h}H0Z`;
  }
}
/** Is this shape just a line (drawn corner to corner, with its arrowheads)? */
export const isLine = (s: ShapeView) => s.geom === "line" || /Connector/.test(s.geom);
