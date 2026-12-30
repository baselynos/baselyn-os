// A PowerPoint slide, worked out for drawing (ECMA-376 Part 1, PresentationML §19 and DrawingML §20). Everything a slide
// inherits is resolved here: the master and layout behind it, placeholders (position, text styles, bullets) matched by
// index and type, the theme's colours and fonts through the master's colour map, style references (p:style), and the
// text style chain from the shape's own list style down to the presentation's defaults. The result is plain data in
// points (1 pt = 12 700 EMU) that the renderer draws as it is. Pure, and tested in Node against files PowerPoint wrote.
import { RT, bytesOf, has, mainPart, relById, relOfType, relsOf, slideRefs, xmlOf, type Pkg } from "./pkg.ts";
import { COLOR_TAGS, DEFAULT_MAP, colorIn, colorOf, css, type ClrMap, type ColorCtx, type RGBA, type Scheme } from "./color.ts";
import { geometry, type Geometry } from "./geom.ts";
import { readChart, type Chart } from "./chart.ts";
import { at, deep, elsOf, every, first, textIn, trimS, type X } from "./xml.ts";

export const EMU = 12700;
const pt = (v: string | number | undefined, d = 0) => (v === undefined || v === "" ? d : Number(v) / EMU);

// ── What the renderer gets ───────────────────────────────
export type Xfrm = { x: number; y: number; w: number; h: number; rot: number; flipH: boolean; flipV: boolean };
export type Stop = { pos: number; color: string };
export type Paint =
  | { kind: "none" }
  | { kind: "solid"; color: string }
  // a path gradient (radial) runs from a focus point, given as fractions of the shape's box, out to a circle around the
  // box ("circle") or to the box's edges ("rect"; "shape" is drawn as "rect")
  | { kind: "grad"; stops: Stop[]; angle: number; radial: boolean; path?: "circle" | "rect"; focus?: [number, number] }
  // alpha: how much of the picture shows (a:alphaModFix: 1 all of it); tiling: laid in tiles (a:tile) rather than stretched
  | { kind: "img"; part: string; tile: boolean; crop: Crop; duo: Duo; alpha?: number; tiling?: Tiling }
  // a preset pattern (a:pattFill): its name's two-colour pattern; `color`, the two mixed, for what can only take one
  | { kind: "patt"; prst: string; fg: string; bg: string; color: string };
/** A picture laid in tiles (a:tile, ECMA-376 Part 1 §20.1.8): one tile's size in points (the picture's own size at its own
 *  resolution, times sx / sy), where the first one sits (algn: a corner, a side's middle or the centre of the box, then
 *  moved by tx / ty) and which way every other one is mirrored (flip). */
export type Tiling = { w: number; h: number; tx: number; ty: number; flip: "none" | "x" | "y" | "xy"; algn: string };
/** A picture recoloured in two tones (a:duotone): its dark parts in the first colour, its light parts in the second. */
export type Duo = [string, string] | null;
export type Crop = { l: number; t: number; r: number; b: number }; // fractions cut off each side
export type End = { type: string; w: string; len: string };
// paint: a gradient line's own gradient (color is its first stop, for what can only take one colour)
export type Line = { color: string; width: number; dash: number[] | null; cap: "butt" | "round" | "square"; join: "miter" | "round" | "bevel"; head: End | null; tail: End | null; paint?: Paint };
// fld: a field (slide number, date…): the editor keeps it whole, as PowerPoint does
export type Run = { text: string; br?: boolean; raw?: boolean; fld?: boolean; src: number; size: number; bold: boolean; italic: boolean; underline: boolean; strike: boolean; color: string; font: string; baseline: number; caps: "" | "all" | "small"; spacing: number; highlight: string | null; link: string | null };
export type Bullet = { text: string; font: string | null; color: string | null; size: number };
export type Spacing = { pct?: number; pts?: number };
export type Para = { align: "l" | "ctr" | "r" | "just" | "dist"; marL: number; indent: number; lvl: number; line: Spacing; before: Spacing; after: Spacing; bullet: Bullet | null; bulletEmpty?: Bullet | null; runs: Run[]; endSize: number; end: Run; rtl: boolean; tab: number };
export type Body = {
  insets: [number, number, number, number]; anchor: "t" | "ctr" | "b"; anchorCtr: boolean; wrap: boolean; vert: string; rot: number;
  autofit: "none" | "norm" | "shape"; fontScale: number; lnReduce: number; cols: number; colGap: number; paras: Para[]; empty: boolean; prompt: string | null;
};
type Base = { id: string; name: string; key: string; layer: 0 | 1 | 2; xfrm: Xfrm; locked?: boolean; alt?: boolean; shadow?: { x: number; y: number; blur: number; color: string } | null; fade?: boolean };
export type SpShape = Base & { kind: "sp"; geom: Geometry; geomSrc?: X; prst: string; fill: Paint; line: Line | null; body: Body | null; ph: string | null; textBox: boolean; connector: boolean };
// media: "video" / "audio" / "media" when the picture stands for one; clip: that video or sound's part, when it's inside the file
export type PicShape = Base & { kind: "pic"; part: string | null; crop: Crop; geom: Geometry; geomSrc?: X; line: Line | null; note: string | null; media: string | null; clip: string | null; look: PicLook };
/** What the picture's own adjustments do to it: see-through, greyscale, brighter / more contrast (a:alphaModFix, a:grayscl, a:lum). */
export type PicLook = { opacity: number; gray: boolean; bright: number; contrast: number; duo: Duo };
export type GrpShape = Base & { kind: "grp"; ch: { x: number; y: number; w: number; h: number }; kids: Shape[] };
export type Cell = { col: number; row: number; colSpan: number; rowSpan: number; fill: Paint; borders: { l: Line | null; t: Line | null; r: Line | null; b: Line | null }; body: Body };
export type TableShape = Base & { kind: "table"; cols: number[]; rows: number[]; cells: Cell[] };
export type FrameShape = Base & { kind: "frame"; what: "chart" | "diagram" | "object" | "media" | "other"; label: string; picture: string | null; kids: Shape[]; chart: Chart | null };
export type Shape = SpShape | PicShape | GrpShape | TableShape | FrameShape;
export type SlideModel = { w: number; h: number; bg: Paint; shapes: Shape[]; hidden: boolean; number: number; scheme?: Scheme; map?: ClrMap; fonts?: { major: string; minor: string } };

// ── Theme, master, layout ────────────────────────────────
type Theme = { part: string; scheme: Scheme; major: string; minor: string; fills: X[]; lines: X[]; effects: X[]; bgFills: X[] }; // part: a picture in its fills is found from it
type Master = { part: string; x: X; theme: Theme; map: ClrMap; title?: X; body?: X; other?: X };
type Layout = { part: string; x: X; master: Master; map: ClrMap };
type Ctx = { pkg: Pkg; part: string; theme: Theme; map: ClrMap; master: Master; layout: Layout | null; pres: X | undefined; num: number; editing: boolean };

const themeCache = new WeakMap<X, Theme>();
/** A colour scheme (a:clrScheme) over the one it stands in for: each colour it names, as hex. */
function schemeFrom(clr: X | undefined, base: Scheme): Scheme {
  const scheme: Scheme = { ...base };
  for (const c of elsOf(clr)) { const v = colorOf(elsOf(c).find((k) => COLOR_TAGS.has(k.tag)), { scheme: {}, map: {} }); if (v) scheme[c.tag.replace(/^a:/, "")] = [v.r, v.g, v.b].map((n) => n.toString(16).padStart(2, "0")).join("").toUpperCase(); }
  return scheme;
}
/** The colours a chart means its theme colours in: its own theme override (a:themeOverride, the theme a chart pasted
 *  with its source formatting brings along, through the chart part's themeOverride relationship) and its own colour
 *  mapping (c:clrMapOvr), else the slide's. The edits never turn a theme colour into another (they move the chart's
 *  own colour elements as they are), so what they write still means the chart's theme. */
function chartColors(pkg: Pkg, part: string, cc: ColorCtx): ColorCtx {
  const r = relsOf(pkg, part).find((q) => q.type.endsWith("/themeOverride")), clr = r ? first(xmlOf(pkg, r.part), "a:clrScheme") : undefined;
  const mo = first(xmlOf(pkg, part), "c:clrMapOvr");
  return clr || mo ? { ...cc, scheme: clr ? schemeFrom(clr, cc.scheme) : cc.scheme, map: mo ? mapOf(mo, cc.map) : cc.map } : cc;
}
function readTheme(x: X | undefined, part = ""): Theme {
  const empty: Theme = { part, scheme: { dk1: "000000", lt1: "FFFFFF", dk2: "44546A", lt2: "E7E6E6", accent1: "4472C4", accent2: "ED7D31", accent3: "A5A5A5", accent4: "FFC000", accent5: "5B9BD5", accent6: "70AD47", hlink: "0563C1", folHlink: "954F72" }, major: "Calibri Light", minor: "Calibri", fills: [], lines: [], effects: [], bgFills: [] };
  if (!x) return empty;
  const hit = themeCache.get(x);
  if (hit) return hit;
  const el = at(x, "a:themeElements");
  const scheme = schemeFrom(first(el, "a:clrScheme"), empty.scheme);
  const fs = first(el, "a:fontScheme"), fmt = first(el, "a:fmtScheme");
  const t: Theme = {
    part, scheme,
    major: at(fs, "a:majorFont", "a:latin")?.attrs.typeface || empty.major,
    minor: at(fs, "a:minorFont", "a:latin")?.attrs.typeface || empty.minor,
    fills: elsOf(first(fmt, "a:fillStyleLst")), lines: elsOf(first(fmt, "a:lnStyleLst")), effects: elsOf(first(fmt, "a:effectStyleLst")), bgFills: elsOf(first(fmt, "a:bgFillStyleLst")),
  };
  themeCache.set(x, t);
  return t;
}
const mapOf = (clrMap: X | undefined, base: ClrMap = DEFAULT_MAP): ClrMap => (clrMap ? { ...base, ...clrMap.attrs } : base);
function readMaster(pkg: Pkg, part: string): Master {
  const x = xmlOf(pkg, part)!;
  const themeRel = relOfType(pkg, part, RT.theme);
  const tx = first(x, "p:txStyles");
  return { part, x, theme: readTheme(themeRel ? xmlOf(pkg, themeRel.part) : undefined, themeRel?.part), map: mapOf(first(x, "p:clrMap")), title: first(tx, "p:titleStyle"), body: first(tx, "p:bodyStyle"), other: first(tx, "p:otherStyle") };
}
function readLayout(pkg: Pkg, part: string): Layout | null {
  const x = xmlOf(pkg, part);
  const m = relOfType(pkg, part, RT.master);
  if (!x || !m || !has(pkg, m.part)) return null;
  const master = readMaster(pkg, m.part);
  return { part, x, master, map: overrideMap(x, master.map) };
}
const overrideMap = (x: X, base: ClrMap) => { const o = at(x, "p:clrMapOvr", "a:overrideClrMapping"); return o ? mapOf(o) : base; };

// ── Placeholders ─────────────────────────────────────────
type Ph = { type: string; idx: string | null };
const phOf = (sp: X): Ph | null => {
  const ph = at(nvOf(sp), "p:nvPr", "p:ph");
  return ph ? { type: ph.attrs.type ?? "obj", idx: ph.attrs.idx ?? null } : null;
};
const nvOf = (sp: X) => elsOf(sp).find((k) => /^p:nv/.test(k.tag));
const TITLE = new Set(["title", "ctrTitle"]);
const kindOf = (t: string) => (TITLE.has(t) ? "title" : t === "dt" || t === "ftr" || t === "sldNum" || t === "hdr" ? t : "body");
/** The placeholder a slide's (or layout's) placeholder inherits from: by index first, then by type. */
function findPh(tree: X | undefined, ph: Ph, master = false): X | undefined {
  const sps = deep(at(tree, "p:cSld", "p:spTree"), "p:sp").map((s) => ({ s, p: phOf(s) })).filter((e) => e.p) as { s: X; p: Ph }[];
  if (master) return sps.find((e) => kindOf(e.p.type) === kindOf(ph.type) && (kindOf(ph.type) !== "body" || e.p.type === "body"))?.s ?? sps.find((e) => kindOf(e.p.type) === kindOf(ph.type))?.s;
  if (ph.idx !== null && ph.idx !== "0") { const byIdx = sps.find((e) => e.p.idx === ph.idx); if (byIdx) return byIdx.s; }
  return sps.find((e) => e.p.type === ph.type)?.s ?? sps.find((e) => kindOf(e.p.type) === kindOf(ph.type) && kindOf(ph.type) !== "body")?.s ?? (ph.type === "obj" || ph.type === "body" ? sps.find((e) => (e.p.type === "body" || e.p.type === "obj") && ph.idx === null)?.s : undefined);
}
/** The chain of shapes a shape inherits from: itself, then its layout placeholder, then the master's. */
function inherit(ctx: Ctx, sp: X, layer: 0 | 1 | 2): X[] {
  const ph = phOf(sp);
  if (!ph || layer === 0) return [sp];
  const m0 = layer === 1 ? findPh(ctx.master.x, ph, true) : undefined;
  if (layer === 1) { if (m0) OWNER.set(m0, ctx.master.part); return m0 ? [sp, m0] : [sp]; }
  const l = ctx.layout ? findPh(ctx.layout.x, ph) : undefined;
  const lp = l ? phOf(l) : null;
  const m = findPh(ctx.master.x, lp ?? ph, true);
  if (l) OWNER.set(l, ctx.layout!.part);
  if (m) OWNER.set(m, ctx.master.part);
  return [sp, l, m].filter((x): x is X => !!x);
}
/** The part each link of a shape's chain sits in: an r:embed in a layout's placeholder is the layout's rId, never the
 *  slide's (the same id can name a link on the slide). */
const OWNER = new WeakMap<X, string>();
const ownerIn = (ctx: Ctx, chain: X[], i: number) => (i === 0 ? ctx.part : OWNER.get(chain[i]) ?? ctx.part);

// ── Fills, lines, effects ────────────────────────────────
const FILLS = new Set(["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"]);
const fillEl = (spPr: X | undefined) => elsOf(spPr).find((k) => FILLS.has(k.tag));
function paintOf(f: X | undefined, cc: ColorCtx, ctx: Ctx, part: string, grp: Paint | null = null): Paint | null {
  if (!f) return null;
  switch (f.tag) {
    case "a:noFill": return { kind: "none" };
    case "a:solidFill": { const c = colorIn(f, cc); return c ? { kind: "solid", color: css(c) } : { kind: "none" }; }
    case "a:gradFill": return gradOf(f, cc);
    case "a:blipFill": {
      const blip = first(f, "a:blip"), rel = relById(ctx.pkg, part, blip?.attrs["r:embed"]);
      if (!rel) return { kind: "none" };
      const amt = first(blip, "a:alphaModFix")?.attrs.amt, tile = first(f, "a:tile"), tiling = tile ? tilingOf(tile, ctx.pkg, rel.part) : null;
      return { kind: "img", part: rel.part, tile: !!tile, crop: cropOf(first(f, "a:srcRect")), duo: duoOf(blip, cc), ...(amt !== undefined ? { alpha: Math.max(0, Math.min(1, Number(amt) / 100000)) } : {}), ...(tiling ? { tiling } : {}) };
    }
    case "a:pattFill": {
      // (with no colours given, black on white, the pattern's own)
      const c = colorIn(first(f, "a:fgClr"), cc) ?? { r: 0, g: 0, b: 0, a: 1 }, b = colorIn(first(f, "a:bgClr"), cc) ?? { r: 255, g: 255, b: 255, a: 1 };
      return { kind: "patt", prst: f.attrs.prst ?? "pct5", fg: css(c), bg: css(b), color: css(mix(c, b)) };
    }
    case "a:grpFill": return grp ?? { kind: "none" };
  }
  return null;
}
/** A gradient (a:gradFill): its stops in order, straight at its angle or out from its focus. */
function gradOf(f: X, cc: ColorCtx): Paint {
  const stops = every(first(f, "a:gsLst"), "a:gs").map((g) => ({ pos: Number(g.attrs.pos ?? 0) / 100000, color: css(colorIn(g, cc)) })).sort((a, b) => a.pos - b.pos);
  const lin = first(f, "a:lin"), path = first(f, "a:path");
  if (!stops.length) return { kind: "none" };
  return { kind: "grad", stops, angle: lin ? Number(lin.attrs.ang ?? 0) / 60000 : 90, radial: !!path, ...(path ? { path: path.attrs.path === "circle" ? "circle" as const : "rect" as const, focus: focusOf(first(path, "a:fillToRect")) } : {}) };
}
/** How a picture is laid in tiles: its own size (picSize) times a:tile's sx / sy, its place and mirroring; null when its
 *  size can't be read (it's stretched then). */
function tilingOf(tile: X, pkg: Pkg, part: string): Tiling | null {
  const b = bytesOf(pkg, part), size = b ? picSize(b) : null;
  if (!size) return null;
  const sx = Number(tile.attrs.sx ?? 100000) / 100000, sy = Number(tile.attrs.sy ?? 100000) / 100000, flip = tile.attrs.flip;
  return { w: size.w * Math.abs(sx || 1), h: size.h * Math.abs(sy || 1), tx: pt(tile.attrs.tx), ty: pt(tile.attrs.ty), flip: flip === "x" || flip === "y" || flip === "xy" ? flip : "none", algn: tile.attrs.algn ?? "tl" };
}
/** A picture's own size in points: its pixels at the resolution it records (PNG's pHYs, JPEG's JFIF density, BMP's),
 *  96 to the inch when it records none, as Office takes a picture without one. Null for a kind not read here. */
export function picSize(b: Uint8Array): { w: number; h: number } | null {
  const u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0, u16 = (i: number) => (b[i] << 8) | b[i + 1];
  const le32 = (i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
  const at = (px: number, dpi: number) => (px * 72) / (dpi > 0 ? dpi : 96);
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const w = u32(16), h = u32(20);
    let dx = 96, dy = 96;
    for (let i = 8; i + 12 <= b.length;) {
      const len = u32(i), type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
      if (type === "pHYs" && b[i + 16] === 1) { dx = u32(i + 8) * 0.0254; dy = u32(i + 12) * 0.0254; }
      if (type === "IDAT" || type === "IEND") break;
      i += 12 + len;
    }
    return { w: at(w, dx), h: at(h, dy) };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let dx = 96, dy = 96;
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1], len = u16(i + 2);
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01 || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
      if (m === 0xe0 && String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]) === "JFIF") { const units = b[i + 11], x = u16(i + 12), y = u16(i + 14); if (units === 1) { dx = x; dy = y; } else if (units === 2) { dx = x * 2.54; dy = y * 2.54; } }
      if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: at(u16(i + 7), dx), h: at(u16(i + 5), dy) };
      i += 2 + len;
    }
    return null;
  }
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { w: at(b[6] | (b[7] << 8), 96), h: at(b[8] | (b[9] << 8), 96) };
  if (b.length > 46 && b[0] === 0x42 && b[1] === 0x4d) { const ppm = (i: number) => le32(i) * 0.0254; return { w: at(le32(18), ppm(38) || 96), h: at(Math.abs(le32(22) | 0), ppm(42) || 96) }; }
  return null;
}
// the focus of a path gradient: the middle of a:fillToRect (insets from each side; checked in PowerPoint's PDFs: a rect
// whose insets overlap, l + r past 100%, comes down to its left / top edge, as in designs like Ion and Wisp)
function focusOf(r: X | undefined): [number, number] {
  const v = (k: string) => Number(r?.attrs[k] ?? 0) / 100000;
  const mid = (a: number, b: number) => (a + Math.max(a, 1 - b)) / 2;
  return [mid(v("l"), v("r")), mid(v("t"), v("b"))];
}
const mix = (a: RGBA, b: RGBA): RGBA => ({ r: (a.r + b.r) / 2, g: (a.g + b.g) / 2, b: (a.b + b.b) / 2, a: 1 });
const cropOf = (r: X | undefined): Crop => ({ l: Number(r?.attrs.l ?? 0) / 100000, t: Number(r?.attrs.t ?? 0) / 100000, r: Number(r?.attrs.r ?? 0) / 100000, b: Number(r?.attrs.b ?? 0) / 100000 });
const DASH: Record<string, number[]> = { dash: [4, 3], sysDash: [3, 1], dot: [1, 1], sysDot: [1, 1], lgDash: [8, 3], dashDot: [4, 3, 1, 3], sysDashDot: [3, 1, 1, 1], lgDashDot: [8, 3, 1, 3], lgDashDotDot: [8, 3, 1, 3, 1, 3], sysDashDotDot: [3, 1, 1, 1, 1, 1] };
function lineOf(ln: X | undefined, styleLn: X | undefined, cc: ColorCtx, styleCc: ColorCtx): Line | null {
  if (!ln && !styleLn) return null;
  const pick = (tag: string) => first(ln, tag) ?? first(styleLn, tag);
  const fill = elsOf(ln).find((k) => FILLS.has(k.tag)) ?? elsOf(styleLn).find((k) => FILLS.has(k.tag));
  const fromStyle = !elsOf(ln).some((k) => FILLS.has(k.tag));
  if (!fill || fill.tag === "a:noFill") return null;
  const c = fill.tag === "a:solidFill" ? colorIn(fill, fromStyle ? styleCc : cc) : fill.tag === "a:gradFill" ? colorIn(first(first(fill, "a:gsLst"), "a:gs"), fromStyle ? styleCc : cc) : null;
  if (!c) return null;
  // (a gradient line: its gradient drawn along it; its first stop where only one colour can go)
  const grad = fill.tag === "a:gradFill" ? gradOf(fill, fromStyle ? styleCc : cc) : null;
  const w = Number(ln?.attrs.w ?? styleLn?.attrs.w ?? 9525) / EMU;
  const dash = pick("a:prstDash")?.attrs.val;
  const end = (tag: string): End | null => { const e = pick(tag); return e && e.attrs.type && e.attrs.type !== "none" ? { type: e.attrs.type, w: e.attrs.w ?? "med", len: e.attrs.len ?? "med" } : null; };
  const capA = ln?.attrs.cap ?? styleLn?.attrs.cap;
  return {
    color: css(c), width: Math.max(w, 0.1), dash: dash && dash !== "solid" ? DASH[dash] ?? null : null,
    cap: capA === "rnd" ? "round" : capA === "sq" ? "square" : "butt",
    join: pick("a:round") ? "round" : pick("a:bevel") ? "bevel" : "miter", head: end("a:headEnd"), tail: end("a:tailEnd"),
    ...(grad && grad.kind === "grad" ? { paint: grad } : {}),
  };
}
function shadowOf(spPr: X | undefined, styleEffect: X | undefined, cc: ColorCtx, styleCc: ColorCtx): Base["shadow"] {
  const own = first(spPr, "a:effectLst");
  const lst = own ?? first(styleEffect, "a:effectLst");
  const s = first(lst, "a:outerShdw");
  if (!s) return null;
  const c = colorIn(s, own ? cc : styleCc);
  if (!c) return null;
  const dist = pt(s.attrs.dist), dir = Number(s.attrs.dir ?? 0) / 60000 * Math.PI / 180;
  return { x: dist * Math.cos(dir), y: dist * Math.sin(dir), blur: pt(s.attrs.blurRad), color: css(c) };
}

// ── Text ─────────────────────────────────────────────────
const lvlOf = (style: X | undefined, lvl: number) => first(style, `a:lvl${lvl + 1}pPr`);
type FontRef = { font: string | null; color: RGBA | null } | null; // font null: idx="none", the theme gives none
function fontName(face: string | undefined, theme: Theme): string | null {
  if (!face) return null;
  if (face.startsWith("+mj")) return theme.major;
  if (face.startsWith("+mn")) return theme.minor;
  return face;
}
const AUTONUM: Record<string, (n: number) => string> = {};
const roman = (n: number) => { let s = ""; for (const [v, r] of [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]] as [number, string][]) while (n >= v) { s += r; n -= v; } return s; };
const alpha = (n: number) => { let s = ""; while (n > 0) { n--; s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26); } return s; };
function autonum(type: string, n: number) {
  const base = type.startsWith("arabic") ? String(n) : type.startsWith("alphaLc") ? alpha(n) : type.startsWith("alphaUc") ? alpha(n).toUpperCase() : type.startsWith("romanLc") ? roman(n) : type.startsWith("romanUc") ? roman(n).toUpperCase() : type.startsWith("circleNumDb") ? String(n) : String(n);
  if (/ParenBoth$/.test(type)) return `(${base})`;
  if (/ParenR$/.test(type)) return `${base})`;
  if (/Period$/.test(type)) return `${base}.`;
  if (/Minus$/.test(type)) return `- ${base} -`;
  return base;
}
void AUTONUM;

/** A text body worked out: `styles` are list styles, most specific first; `bodies` are bodyPr, most specific first. */
/** `styles`: the list styles a body inherits, nearest first; its first `nChain` are its placeholder parents' own (the
 *  layout's and master's placeholder), which come before a p:style fontRef, as PowerPoint draws it; the master's text
 *  styles and the presentation's defaults after it. */
function bodyOf(txBody: X | undefined, styles: (X | undefined)[], bodies: (X | undefined)[], ctx: Ctx, cc: ColorCtx, fontRef: FontRef, prompt: string | null, nChain = 0): Body | null {
  if (!txBody) return null;
  const bp = bodies.filter((b): b is X => !!b);
  const battr = (k: string) => bp.find((b) => b.attrs[k] !== undefined)?.attrs[k];
  const fit = bp.map((b) => elsOf(b).find((k) => k.tag === "a:normAutofit" || k.tag === "a:spAutoFit" || k.tag === "a:noAutofit")).find(Boolean);
  const own = first(txBody, "a:lstStyle");
  const chain = [own, ...styles].filter((s): s is X => !!s), parents = new Set(styles.slice(0, nChain).filter((s): s is X => !!s));
  const fontScale = fit?.tag === "a:normAutofit" ? Number(fit.attrs.fontScale ?? 100000) / 100000 : 1;
  const lnReduce = fit?.tag === "a:normAutofit" ? Number(fit.attrs.lnSpcReduction ?? 0) / 100000 : 0;
  const counters: number[] = [];
  let empty = true;
  const paras: Para[] = every(txBody, "a:p").map((p) => {
    const pPr = first(p, "a:pPr");
    const lvl = Math.max(0, Math.min(8, Number(pPr?.attrs.lvl ?? 0)));
    const lv = [pPr, ...chain.map((s) => lvlOf(s, lvl)), ...chain.map((s) => first(s, "a:defPPr"))].filter((x): x is X => !!x);
    const pa = (k: string) => lv.find((e) => e.attrs[k] !== undefined)?.attrs[k];
    const pk = (...tags: string[]) => { for (const e of lv) { const k = elsOf(e).find((c) => tags.includes(c.tag)); if (k) return k; } return undefined; };
    // run properties: the run, then the shape's own list style, then the shape style's font (p:style fontRef), then the
    // inherited list styles: a default shape's white text beats the presentation's black
    const defOf = (e: X | undefined) => first(e, "a:defRPr");
    const ownDefs = [defOf(pPr), own ? defOf(lvlOf(own, lvl)) : undefined, own ? defOf(first(own, "a:defPPr")) : undefined].filter((x): x is X => !!x);
    const inhLv = lv.filter((e) => e !== pPr && (!own || (e !== lvlOf(own, lvl) && e !== first(own, "a:defPPr"))));
    const inhDefs = inhLv.map(defOf).filter((x): x is X => !!x);
    // with a fontRef: the placeholder parents' own list styles, then the fontRef, then the rest (PowerPoint's order)
    const fromParent = (e: X) => [...parents].some((s) => lvlOf(s, lvl) === e || first(s, "a:defPPr") === e);
    const parentDefs = inhLv.filter(fromParent).map(defOf).filter((x): x is X => !!x), restDefs = inhLv.filter((e) => !fromParent(e)).map(defOf).filter((x): x is X => !!x);
    const runProps = (rPr: X | undefined) => {
      const mine = [rPr, ...ownDefs].filter((x): x is X => !!x), all = [...mine, ...inhDefs];
      const ra = (k: string) => all.find((e) => e.attrs[k] !== undefined)?.attrs[k];
      const fillOf = (list: X[]) => list.map((e) => elsOf(e).find((c) => FILLS.has(c.tag))).find(Boolean);
      const paint = (fillE: X | undefined) => (fillE ? (fillE.tag === "a:solidFill" ? colorIn(fillE, cc) : fillE.tag === "a:gradFill" ? colorIn(first(first(fillE, "a:gsLst"), "a:gs"), cc) : fillE.tag === "a:noFill" ? { r: 0, g: 0, b: 0, a: 0 } : null) : null);
      const color = paint(fillOf(mine)) ?? (fontRef ? paint(fillOf(parentDefs)) ?? fontRef.color ?? paint(fillOf(restDefs)) : paint(fillOf(inhDefs)));
      const faceOf = (list: X[]) => list.map((e) => first(e, "a:latin")?.attrs.typeface).find((t) => t !== undefined && t !== "");
      const face = fontName(faceOf(mine), ctx.theme) ?? (fontRef ? fontName(faceOf(parentDefs), ctx.theme) ?? fontRef.font ?? fontName(faceOf(restDefs), ctx.theme) : fontName(faceOf(inhDefs), ctx.theme));
      const hl = all.map((e) => first(e, "a:highlight")).find(Boolean);
      const size = Number(ra("sz") ?? 1800) / 100;
      const u = ra("u");
      return {
        // a shrunk size is a whole point, as PowerPoint reports it (28 pt at 62.5% is 18, at 92.5% 26)
        size: fontScale < 1 ? Math.max(1, Math.round(size * fontScale)) : size, bold: on(ra("b")), italic: on(ra("i")), underline: !!u && u !== "none", strike: !!ra("strike") && ra("strike") !== "noStrike",
        color: css(color ?? colorOf({ tag: "a:schemeClr", attrs: { val: "tx1" }, kids: [] }, cc) ?? { r: 0, g: 0, b: 0, a: 1 }),
        font: face ?? ctx.theme.minor, baseline: Number(ra("baseline") ?? 0) / 1000,
        caps: (ra("cap") === "all" ? "all" : ra("cap") === "small" ? "small" : "") as Run["caps"], spacing: Number(ra("spc") ?? 0) / 100,
        highlight: hl ? css(colorIn(hl, cc)) : null,
        ...linkLook(rPr),
      };
    };
    // a hyperlink is drawn underlined in the theme's link colour, whatever colour its run has, unless it asks to keep the
    // text's colour (PowerPoint's hlinkClr "tx" extension); as PowerPoint's PDFs show
    const linkLook = (rPr: X | undefined): { underline?: boolean; color?: string } => {
      const h = first(rPr, "a:hlinkClick");
      if (!h || (!h.attrs["r:id"] && !h.attrs.action)) return {};
      const keep = elsOf(first(h, "a:extLst")).some((e) => elsOf(e).some((k) => /:hlinkClr$/.test(k.tag) && k.attrs.val === "tx"));
      return keep ? { underline: true } : { underline: true, color: css(colorOf({ tag: "a:schemeClr", attrs: { val: "hlink" }, kids: [] }, cc)) };
    };
    const runs: Run[] = [];
    let src = -1; // which a:r / a:br / a:fld of the paragraph a run came from (text.ts reads them in the same order)
    for (const k of elsOf(p)) {
      if (k.tag !== "a:pPr" && k.tag !== "a:endParaRPr") src++; // text.ts counts every other child the same way
      if (k.tag !== "a:r" && k.tag !== "a:fld" && k.tag !== "a:br" && k.tag !== "a:pPr" && k.tag !== "a:endParaRPr") {
        // an equation or newer markup: what an older reader would show (its fallback's words), kept as one piece
        const shown = deep(first(k, "mc:Fallback") ?? k, "a:t").map(textIn).join("");
        runs.push({ ...runProps(undefined), text: shown || "\u25a1", raw: true, link: null, src });
        continue;
      }
      if (k.tag === "a:r" || k.tag === "a:fld") {
        let text = textIn(first(k, "a:t"));
        if (k.tag === "a:fld" && k.attrs.type === "slidenum") text = String(ctx.num);
        const link = first(first(k, "a:rPr"), "a:hlinkClick")?.attrs["r:id"];
        const rel = link ? relsOf(ctx.pkg, ctx.part).find((r) => r.id === link) : undefined;
        for (const [i, piece] of text.split("\u000b").entries()) {
          if (i) runs.push({ ...runProps(first(k, "a:rPr")), text: "", br: true, link: null, src });
          // a field with nothing cached (a date PowerPoint fills in when it opens the file) is still a run, so the
          // editor has it to keep
          if (piece || (k.tag === "a:fld" && !text)) runs.push({ ...runProps(first(k, "a:rPr")), text: piece, link: rel?.external ? rel.target : null, src, ...(k.tag === "a:fld" ? { fld: true } : {}) });
        }
        if (text.trim()) empty = false;
      } else if (k.tag === "a:br") runs.push({ ...runProps(first(k, "a:rPr")), text: "", br: true, link: null, src });
    }
    const endProps = runProps(first(p, "a:endParaRPr"));
    // bullets: the first level that says anything about them decides
    const bu = pk("a:buNone", "a:buChar", "a:buAutoNum", "a:buBlip");
    let bullet: Bullet | null = null;
    while (counters.length > lvl + 1) counters.pop();
    // an empty paragraph shows no bullet on the slide; the editor still shows the one it would get (bulletEmpty)
    const hasText = runs.some((r) => r.text);
    let bulletEmpty: Bullet | null = null;
    if (bu && bu.tag !== "a:buNone") {
      const first0 = runs.find((r) => r.text) ?? { ...endProps, text: "", src: -1 };
      const sz = pk("a:buSzPct", "a:buSzPts", "a:buSzTx");
      const size = sz?.tag === "a:buSzPct" ? first0.size * Number(sz.attrs.val ?? 100000) / 100000 : sz?.tag === "a:buSzPts" ? Number(sz.attrs.val ?? 0) / 100 * fontScale : first0.size;
      const clr = pk("a:buClr", "a:buClrTx");
      const color = clr?.tag === "a:buClr" ? css(colorIn(clr, cc)) : first0.color;
      const fnt = pk("a:buFont", "a:buFontTx");
      const font = fnt?.tag === "a:buFont" ? fontName(fnt.attrs.typeface, ctx.theme) : first0.font;
      let text = "•";
      if (bu.tag === "a:buChar") text = bu.attrs.char ?? "•";
      else if (bu.tag === "a:buAutoNum") { const n = (counters[lvl] ?? Number(bu.attrs.startAt ?? 1) - 1) + 1; if (hasText) counters[lvl] = n; text = autonum(bu.attrs.type ?? "arabicPeriod", n); }
      if (hasText) bullet = { text, font, color, size }; else bulletEmpty = { text, font, color, size };
    } else if (hasText) counters.length = lvl; // a paragraph without numbering restarts the count at its level
    const sp = (tag: string): Spacing => { const e = pk(tag); const pct = first(e, "a:spcPct"), pts = first(e, "a:spcPts"); return pct ? { pct: Number(pct.attrs.val ?? 0) / 100000 } : pts ? { pts: Number(pts.attrs.val ?? 0) / 100 } : {}; };
    const line = sp("a:lnSpc");
    if (line.pct !== undefined && lnReduce) line.pct = Math.max(0.1, line.pct - lnReduce);
    const algn = pa("algn");
    return {
      // ST_TextAlignType: justLow and thaiDist are justified (PowerPoint draws thaiDist's last line as justify does)
      align: (algn === "ctr" || algn === "r" || algn === "just" || algn === "dist" ? algn : algn === "justLow" || algn === "thaiDist" ? "just" : "l") as Para["align"],
      marL: pt(pa("marL")), indent: pt(pa("indent")), lvl, line, before: sp("a:spcBef"), after: sp("a:spcAft"), bullet, bulletEmpty, runs,
      endSize: endProps.size, end: { ...endProps, text: "", link: null, src: -1 }, rtl: on(pa("rtl")), tab: pt(pa("defTabSz"), 72),
    };
  });
  const ins = (k: string, d: number) => pt(battr(k), d / EMU);
  const anchor = battr("anchor");
  return {
    insets: [ins("lIns", 91440), ins("tIns", 45720), ins("rIns", 91440), ins("bIns", 45720)],
    // ST_TextAnchoringType: just and dist sit at the bottom, as PowerPoint draws horizontal text with them
    anchor: anchor === "ctr" || anchor === "b" ? anchor : anchor === "just" || anchor === "dist" ? "b" : "t", anchorCtr: on(battr("anchorCtr")), wrap: battr("wrap") !== "none", vert: battr("vert") ?? "horz",
    rot: Number(battr("rot") ?? 0) / 60000, autofit: fit?.tag === "a:normAutofit" ? "norm" : fit?.tag === "a:spAutoFit" ? "shape" : "none", fontScale, lnReduce,
    cols: Number(battr("numCol") ?? 1), colGap: pt(battr("spcCol")), paras, empty, prompt: empty && ctx.editing ? prompt : null,
  };
}
const on = (v: string | undefined) => v === "1" || v === "true" || v === "on";
/** An xsd:boolean that's false ("0" or "false"; absent is the caller's default). */
export const off = (v: string | undefined) => v === "0" || v === "false";

// ── Shapes ───────────────────────────────────────────────
function xfrmOf(x: X | undefined): Xfrm | null {
  if (!x) return null;
  const off = first(x, "a:off"), ext = first(x, "a:ext");
  if (!off || !ext) return null;
  return { x: pt(off.attrs.x), y: pt(off.attrs.y), w: pt(ext.attrs.cx), h: pt(ext.attrs.cy), rot: Number(x.attrs.rot ?? 0) / 60000, flipH: on(x.attrs.flipH), flipV: on(x.attrs.flipV) };
}
/** Where a shape is, from its own xfrm and the ones it inherits (most specific first): the first xfrm there is decides
 *  all of it, as PowerPoint reads it. An xfrm missing a:off or a:ext isn't topped up from the layout: PowerPoint takes
 *  the missing part as 0 (it draws a title whose xfrm holds only a turn nowhere, and saves it back with a:off 0,0 and
 *  a:ext 0,0), and keeps its turn and flips. */
function placeOf(xfs: (X | undefined)[]): Xfrm | null {
  const own = xfs.find(Boolean);
  if (!own) return null;
  const off = first(own, "a:off"), ext = first(own, "a:ext");
  return { x: pt(off?.attrs.x), y: pt(off?.attrs.y), w: pt(ext?.attrs.cx), h: pt(ext?.attrs.cy), rot: Number(own.attrs.rot ?? 0) / 60000, flipH: on(own.attrs.flipH), flipV: on(own.attrs.flipV) };
}
const ZERO: Xfrm = { x: 0, y: 0, w: 0, h: 0, rot: 0, flipH: false, flipV: false };
const PROMPT: Record<string, string> = { title: "Click to add title", ctrTitle: "Click to add title", subTitle: "Click to add subtitle", body: "Click to add text", obj: "Click to add text", pic: "Click icon to add picture", tbl: "Click icon to add table", chart: "Click icon to add chart" };

function styleCtx(style: X | undefined, tag: string, cc: ColorCtx): ColorCtx {
  const ref = first(style, tag);
  const c = ref ? colorIn(ref, cc) : null;
  return c ? { ...cc, ph: c } : cc;
}

function textStyles(ctx: Ctx, chain: X[], layer: 0 | 1 | 2, ph: Ph | null): (X | undefined)[] {
  const out: (X | undefined)[] = chain.slice(1).map((s) => at(s, "p:txBody", "a:lstStyle"));
  if (ph) { const k = kindOf(ph.type); out.push(k === "title" ? ctx.master.title : k === "body" ? ctx.master.body : ctx.master.other); }
  else { if (layer < 2) out.push(ctx.master.other); out.push(at(ctx.pres, "p:defaultTextStyle")); }
  return out;
}

function readSp(ctx: Ctx, sp: X, key: string, layer: 0 | 1 | 2, cc: ColorCtx, grpFill: Paint | null): SpShape | null {
  const chain = inherit(ctx, sp, layer);
  const ph = phOf(sp);
  const spPrs = chain.map((s) => first(s, "p:spPr"));
  const xfrm = placeOf(spPrs.map((s) => first(s, "a:xfrm")));
  if (!xfrm) return null;
  const style = first(sp, "p:style");
  const fillCc = styleCtx(style, "a:fillRef", cc), lnCc = styleCtx(style, "a:lnRef", cc), efCc = styleCtx(style, "a:effectRef", cc);
  const geomEl = spPrs.map((s) => first(s, "a:prstGeom") ?? first(s, "a:custGeom")).find(Boolean);
  const geom = geometry(geomEl, xfrm.w * EMU, xfrm.h * EMU);
  // SmartArt's saved drawing gives each shape's text its own box (dsp:txXfrm), in the same space as the shape
  const tx = xfrmOf(first(sp, "p:txXfrm"));
  if (tx) geom.text = { l: tx.x - xfrm.x, t: tx.y - xfrm.y, r: tx.x - xfrm.x + tx.w, b: tx.y - xfrm.y + tx.h };
  // fill: the shape's own, then its placeholder parents', then the style matrix
  let fill: Paint | null = null;
  for (const [i, s] of spPrs.entries()) { fill = paintOf(fillEl(s), cc, ctx, ownerIn(ctx, chain, i), grpFill); if (fill) break; }
  if (!fill && style) { const ref = first(style, "a:fillRef"), idx = Number(ref?.attrs.idx ?? 0); const f = idx >= 1001 ? ctx.theme.bgFills[idx - 1001] : idx > 0 ? ctx.theme.fills[idx - 1] : undefined; fill = paintOf(f, fillCc, ctx, ctx.theme.part); }
  const ownLn = spPrs.map((s) => first(s, "a:ln")).find(Boolean);
  const lnIdx = Number(first(style, "a:lnRef")?.attrs.idx ?? 0);
  const line = lineOf(ownLn, lnIdx > 0 ? ctx.theme.lines[lnIdx - 1] : undefined, cc, lnCc);
  const efIdx = Number(first(style, "a:effectRef")?.attrs.idx ?? 0);
  const fr = first(style, "a:fontRef");
  // ST_FontCollectionIndex: major, minor, or none (no font from the theme: the words keep what they inherit)
  const fontRef: FontRef = fr ? { font: fr.attrs.idx === "major" ? ctx.theme.major : fr.attrs.idx === "minor" ? ctx.theme.minor : null, color: colorIn(fr, cc) } : null;
  const txBody = first(sp, "p:txBody") ?? (ph ? undefined : undefined);
  const bodies = chain.map((s) => at(s, "p:txBody", "a:bodyPr"));
  const lp = chain[1] ? at(chain[1], "p:nvSpPr", "p:nvPr", "p:ph") : undefined;
  const prompt = ph ? (on(lp?.attrs.hasCustomPrompt) ? textIn(at(chain[1], "p:txBody")).trim() || PROMPT[ph.type] || null : PROMPT[ph.type] ?? "Click to add text") : null;
  const body = bodyOf(txBody ?? (ph && ctx.editing ? { tag: "p:txBody", attrs: {}, kids: [{ tag: "a:p", attrs: {}, kids: [] }] } : undefined), textStyles(ctx, chain, layer, ph), bodies, ctx, cc, fontRef, prompt, chain.length - 1);
  const nv = nvOf(sp), c = first(nv, "p:cNvPr");
  return {
    kind: "sp", id: c?.attrs.id ?? "", name: c?.attrs.name ?? "", key, layer, xfrm, geom, geomSrc: geomEl, prst: geomEl?.tag === "a:custGeom" ? "custom" : geomEl?.attrs.prst ?? "rect",
    fill: fill ?? { kind: "none" }, line, body, ph: ph?.type ?? null, textBox: on(first(nv, "p:cNvSpPr")?.attrs.txBox), connector: sp.tag === "p:cxnSp",
    // effects, like the fill and line, come from the placeholder's layout and master when it has none of its own
    shadow: shadowOf(spPrs.find((s) => first(s, "a:effectLst")) ?? spPrs[0], efIdx > 0 ? ctx.theme.effects[efIdx - 1] : undefined, cc, efCc),
  };
}

const SHOWABLE = /\.(png|jpe?g|gif|bmp|webp|svg)$/i;
const duoOf = (blip: X | undefined, cc: ColorCtx): Duo => {
  const cs = elsOf(first(blip, "a:duotone")).filter((k) => COLOR_TAGS.has(k.tag)).map((k) => colorOf(k, cc));
  return cs.length === 2 && cs[0] && cs[1] ? [css(cs[0]), css(cs[1])] : null;
};
function lookOf(blip: X | undefined, cc: ColorCtx): PicLook {
  const amt = first(blip, "a:alphaModFix")?.attrs.amt, lum = first(blip, "a:lum");
  return { opacity: amt !== undefined ? Number(amt) / 100000 : 1, gray: !!first(blip, "a:grayscl"), bright: Number(lum?.attrs.bright ?? 0) / 100000, contrast: Number(lum?.attrs.contrast ?? 0) / 100000, duo: duoOf(blip, cc) };
}
function readPic(ctx: Ctx, pic: X, key: string, layer: 0 | 1 | 2, cc: ColorCtx): PicShape | null {
  const chain = inherit(ctx, pic, layer), spPrs = chain.map((s) => first(s, "p:spPr"));
  const xfrm = placeOf(spPrs.map((s) => first(s, "a:xfrm")));
  if (!xfrm) return null;
  const bf = first(pic, "p:blipFill"), blip = first(bf, "a:blip");
  const rel = relById(ctx.pkg, ctx.part, blip?.attrs["r:embed"]);
  const style = first(pic, "p:style");
  const lnIdx = Number(first(style, "a:lnRef")?.attrs.idx ?? 0);
  const nvPr = at(pic, "p:nvPicPr", "p:nvPr");
  const media = first(nvPr, "a:videoFile") ? "video" : first(nvPr, "a:audioFile") ? "audio" : deep(nvPr, "p14:media").length ? "media" : null;
  // the clip itself: PowerPoint's embedded copy ([MS-PPTX] p14:media r:embed), else the video / audio link when it points inside the file
  const clipRel = relById(ctx.pkg, ctx.part, deep(nvPr, "p14:media")[0]?.attrs["r:embed"]) ?? relById(ctx.pkg, ctx.part, (first(nvPr, "a:videoFile") ?? first(nvPr, "a:audioFile"))?.attrs["r:link"]);
  const clip = media && clipRel && !clipRel.external && has(ctx.pkg, clipRel.part) ? clipRel.part : null;
  const part = rel && !rel.external && has(ctx.pkg, rel.part) ? rel.part : null;
  const note = !blip?.attrs["r:embed"] && blip?.attrs["r:link"] ? "A linked picture (not inside the file)" : !part ? "A picture that isn't in the file" : !SHOWABLE.test(part) ? `${/^[AEFHILMNORSX]/.test(part.split(".").pop()!.toUpperCase()) ? "An" : "A"} ${part.split(".").pop()!.toUpperCase()} picture, which browsers can't show` : null;
  const c = at(pic, "p:nvPicPr", "p:cNvPr");
  // its outline, line and effects: its own, else its placeholder's on the layout and master (a filled picture placeholder)
  const geomEl = spPrs.map((s) => first(s, "a:prstGeom") ?? first(s, "a:custGeom")).find(Boolean);
  return {
    kind: "pic", id: c?.attrs.id ?? "", name: c?.attrs.name ?? "", key, layer, xfrm, part: note ? null : part, crop: cropOf(first(bf, "a:srcRect")), look: lookOf(blip, cc),
    geom: geometry(geomEl, xfrm.w * EMU, xfrm.h * EMU), geomSrc: geomEl, line: lineOf(spPrs.map((s) => first(s, "a:ln")).find(Boolean), lnIdx > 0 ? ctx.theme.lines[lnIdx - 1] : undefined, cc, styleCtx(style, "a:lnRef", cc)),
    note, media, clip, shadow: shadowOf(spPrs.find((s) => first(s, "a:effectLst")) ?? spPrs[0], undefined, cc, cc),
  };
}

// tables: grid, merged cells, the table style (ppt/tableStyles.xml) under each cell's own formatting
type TStyle = Record<string, X | undefined>;
function tableStyle(ctx: Ctx, id: string | undefined): TStyle {
  const rel = relOfType(ctx.pkg, mainPart(ctx.pkg), RT.tableStyles);
  const lst = rel ? xmlOf(ctx.pkg, rel.part) : undefined;
  const st = every(lst, "a:tblStyle").find((s) => s.attrs.styleId === (id ?? lst?.attrs.def));
  return st ? Object.fromEntries(elsOf(st).map((k) => [k.tag.replace(/^a:/, ""), k])) : {};
}
function readTable(ctx: Ctx, gf: X, tbl: X, base: Base, cc: ColorCtx): TableShape {
  const tp = first(tbl, "a:tblPr"), ts = tableStyle(ctx, trimS(textIn(first(tp, "a:tableStyleId"))) || undefined);
  const cols = every(first(tbl, "a:tblGrid"), "a:gridCol").map((g) => pt(g.attrs.w));
  const trs = every(tbl, "a:tr"), rows = trs.map((r) => pt(r.attrs.h));
  const flag = (k: string) => on(tp?.attrs[k]);
  const cells: Cell[] = [];
  trs.forEach((tr, ri) => {
    every(tr, "a:tc").forEach((tc, ci) => {
      if (on(tc.attrs.hMerge) || on(tc.attrs.vMerge)) return;
      // which parts of the table style apply to this cell, weakest first
      const parts: string[] = ["wholeTbl"];
      if (flag("bandRow") && !(flag("firstRow") && ri === 0)) parts.push((ri - (flag("firstRow") ? 1 : 0)) % 2 === 0 ? "band1H" : "band2H");
      if (flag("bandCol")) parts.push((ci - (flag("firstCol") ? 1 : 0)) % 2 === 0 ? "band1V" : "band2V");
      if (flag("lastCol") && ci === every(tr, "a:tc").length - 1) parts.push("lastCol");
      if (flag("firstCol") && ci === 0) parts.push("firstCol");
      if (flag("lastRow") && ri === trs.length - 1) parts.push("lastRow");
      if (flag("firstRow") && ri === 0) parts.push("firstRow");
      const styled = parts.map((p) => ts[p]).filter((x): x is X => !!x).reverse(); // strongest first
      const tcPr = first(tc, "a:tcPr");
      let fill = paintOf(fillEl(tcPr), cc, ctx, ctx.part);
      if (!fill) for (const s of styled) { const f = at(s, "a:tcStyle", "a:fill"); const pf = paintOf(fillEl(f), cc, ctx, ctx.part); if (pf) { fill = pf; break; } }
      const border = (own: string, ...style: string[]): Line | null => {
        const o = first(tcPr, own);
        if (o) return lineOf(o, undefined, cc, cc);
        for (const s of styled) for (const k of style) { const b = at(s, "a:tcStyle", "a:tcBdr", k); if (b) { const ln = first(b, "a:ln"); return ln ? lineOf(ln, undefined, cc, cc) : null; } }
        return null;
      };
      const colSpan = Number(tc.attrs.gridSpan ?? 1), rowSpan = Number(tc.attrs.rowSpan ?? 1);
      const lastC = ci + colSpan >= cols.length, lastR = ri + rowSpan >= trs.length;
      const borders = {
        l: border("a:lnL", ci === 0 ? "a:left" : "a:insideV"), r: border("a:lnR", lastC ? "a:right" : "a:insideV"),
        t: border("a:lnT", ri === 0 ? "a:top" : "a:insideH"), b: border("a:lnB", lastR ? "a:bottom" : "a:insideH"),
      };
      // text: the style's bold / colour / font act as a list style under the cell's own
      const tx = styled.map((s) => first(s, "a:tcTxStyle")).find(Boolean);
      const txColor = tx ? colorOf(elsOf(tx).find((k) => COLOR_TAGS.has(k.tag)), cc) : null;
      const virt: X = { tag: "a:lstStyle", attrs: {}, kids: [] };
      if (tx) { const d: X = { tag: "a:defRPr", attrs: { ...(tx.attrs.b === "on" ? { b: "1" } : {}), ...(tx.attrs.i === "on" ? { i: "1" } : {}) }, kids: txColor ? [{ tag: "a:solidFill", attrs: {}, kids: [{ tag: "a:srgbClr", attrs: { val: css(txColor).slice(1) }, kids: [] }] }] : [] }; for (let l = 1; l <= 9; l++) virt.kids.push({ tag: `a:lvl${l}pPr`, attrs: {}, kids: [d] }); }
      const ins = (k: string, d: number) => String(tcPr?.attrs[k] ?? d);
      const bodyPr: X = { tag: "a:bodyPr", attrs: { lIns: ins("marL", 91440), rIns: ins("marR", 91440), tIns: ins("marT", 45720), bIns: ins("marB", 45720), anchor: tcPr?.attrs.anchor ?? "t", ...(tcPr?.attrs.vert ? { vert: tcPr.attrs.vert } : {}) }, kids: [] };
      const body = bodyOf(first(tc, "a:txBody") ?? { tag: "a:txBody", attrs: {}, kids: [] }, [virt, at(ctx.pres, "p:defaultTextStyle")], [bodyPr], ctx, cc, null, null)!;
      cells.push({ col: ci, row: ri, colSpan, rowSpan, fill: fill ?? { kind: "none" }, borders, body });
    });
  });
  void gf;
  // a row is at least as tall as its words (PowerPoint grows a row to fit; a file may even say 0): estimated here from
  // the lines and spacing so the frame, the selection and typing line up; the renderer lets a row grow further
  for (const c of cells) if (c.rowSpan === 1) rows[c.row] = Math.max(rows[c.row] ?? 0, textHeight(c.body));
  const total = rows.reduce((a, b) => a + b, 0);
  return { ...base, xfrm: { ...base.xfrm, h: Math.max(base.xfrm.h, total) }, kind: "table", cols, rows, cells };
}
/** About how tall a text body is (one line per paragraph and line break), insets included. */
export function textHeight(b: Body): number {
  let h = b.insets[1] + b.insets[3];
  b.paras.forEach((p, i) => {
    const size = Math.max(...p.runs.map((r) => r.size), p.endSize), lines = 1 + p.runs.filter((r) => r.br).length;
    const line = p.line.pts !== undefined ? p.line.pts : (p.line.pct ?? 1) * 1.2 * size;
    const sp = (s: Spacing) => (s.pts !== undefined ? s.pts : (s.pct ?? 0) * 1.2 * size);
    h += line * lines + (i ? sp(p.before) : 0) + sp(p.after);
  });
  return h;
}

function readFrame(ctx: Ctx, gf: X, key: string, layer: 0 | 1 | 2, cc: ColorCtx): Shape | null {
  const chain = inherit(ctx, gf, layer);
  const xfrm = placeOf(chain.map((s) => first(s, "p:xfrm")));
  if (!xfrm) return null;
  const c = at(gf, "p:nvGraphicFramePr", "p:cNvPr");
  const base: Base = { id: c?.attrs.id ?? "", name: c?.attrs.name ?? "", key, layer, xfrm };
  const data = at(gf, "a:graphic", "a:graphicData");
  const tbl = first(data, "a:tbl");
  if (tbl) return readTable(ctx, gf, tbl, base, cc);
  const uri = data?.attrs.uri ?? "";
  // a chart: drawn from its cached values by the renderer (chart.ts); SmartArt: the drawing PowerPoint saved with it
  const chartRid = deep(data, "c:chart")[0]?.attrs["r:id"] ?? deep(data, "cx:chart")[0]?.attrs["r:id"];
  if (chartRid) {
    const rel = relById(ctx.pkg, ctx.part, chartRid);
    // (the chart area's and plot area's own fill and outline, read as a shape's are: no fill, or a fill of none, none)
    const ok = !!rel && has(ctx.pkg, rel.part), ccc = ok ? chartColors(ctx.pkg, rel!.part, cc) : cc;
    const look = (spPr: X | undefined) => { const f = paintOf(fillEl(spPr), ccc, ctx, rel!.part); return { fill: f && f.kind !== "none" ? f : null, line: lineOf(first(spPr, "a:ln"), undefined, ccc, ccc) }; };
    return { ...base, kind: "frame", what: "chart", label: "Chart", picture: null, kids: [], chart: ok ? readChart(ctx.pkg, rel!.part, ccc, look) : null };
  }
  if (/diagram/.test(uri)) {
    const dm = first(data, "dgm:relIds")?.attrs["r:dm"];
    const dataPart = relById(ctx.pkg, ctx.part, dm)?.part;
    const drawingRel = dataPart ? deep(xmlOf(ctx.pkg, dataPart), "dsp:dataModelExt")[0]?.attrs.relId : undefined;
    const drawing = drawingRel ? relById(ctx.pkg, ctx.part, drawingRel) : relsOf(ctx.pkg, ctx.part).find((r) => /diagramDrawing$/.test(r.type));
    const kids: Shape[] = [];
    if (drawing && has(ctx.pkg, drawing.part)) {
      const tree = at(xmlOf(ctx.pkg, drawing.part), "dsp:spTree");
      const dctx: Ctx = { ...ctx, part: drawing.part };
      elsOf(tree).forEach((k, i) => { const s = readAny(dctx, renameDsp(k), `${key}:${i}`, layer, cc, null); if (s) kids.push({ ...s, locked: true }); });
    }
    return { ...base, kind: "frame", what: "diagram", label: "SmartArt diagram", picture: null, kids, chart: null };
  }
  // an embedded object: the picture PowerPoint keeps for it
  const pic = deep(data, "p:pic")[0];
  if (pic) {
    const p = readPic(ctx, pic, key, layer, cc);
    return { ...base, kind: "frame", what: /ole/.test(uri) ? "object" : "other", label: /ole/.test(uri) ? "Embedded object" : "Object", picture: p?.part ?? null, kids: [], chart: null };
  }
  return { ...base, kind: "frame", what: "other", label: /ole/.test(uri) ? "Embedded object" : "Object", picture: null, kids: [], chart: null };
}
// SmartArt drawings use their own namespace (dsp:) for the same shape elements
function renameDsp(x: X): X { return { tag: x.tag.replace(/^dsp:/, "p:"), attrs: x.attrs, kids: x.kids.map((k) => (typeof k === "string" ? k : renameDsp(k))) }; }

function readGroup(ctx: Ctx, g: X, key: string, layer: 0 | 1 | 2, cc: ColorCtx): GrpShape | null {
  const gx = at(g, "p:grpSpPr", "a:xfrm");
  const xfrm = xfrmOf(gx);
  if (!xfrm) return null;
  const chOff = first(gx, "a:chOff"), chExt = first(gx, "a:chExt");
  const ch = { x: pt(chOff?.attrs.x), y: pt(chOff?.attrs.y), w: pt(chExt?.attrs.cx) || xfrm.w, h: pt(chExt?.attrs.cy) || xfrm.h };
  const grpFill = paintOf(fillEl(first(g, "p:grpSpPr")), cc, ctx, ctx.part);
  const kids: Shape[] = [];
  // children are placed in the group's own frame: from child coordinates (chOff / chExt) to the group's size
  const sx = ch.w ? xfrm.w / ch.w : 1, sy = ch.h ? xfrm.h / ch.h : 1;
  elsOf(g).forEach((k, i) => { const s = readAny(ctx, k, `${key}/${i}`, layer, cc, grpFill); if (s) kids.push(scaleShape(s, sx, sy, -ch.x * sx, -ch.y * sy)); });
  const c = at(g, "p:nvGrpSpPr", "p:cNvPr");
  return { kind: "grp", id: c?.attrs.id ?? "", name: c?.attrs.name ?? "", key, layer, xfrm, ch, kids };
}

/** A shape moved and stretched (a group's child into the group's frame): its outline is worked out again for the new
 *  size; its text and line widths stay as they are, as in PowerPoint. */
function scaleShape(s: Shape, sx: number, sy: number, dx: number, dy: number): Shape {
  const x = s.xfrm, xfrm = { ...x, x: x.x * sx + dx, y: x.y * sy + dy, w: x.w * sx, h: x.h * sy };
  if (sx === 1 && sy === 1) return { ...s, xfrm } as Shape;
  switch (s.kind) {
    case "sp": case "pic": return { ...s, xfrm, geom: geometry(s.geomSrc, xfrm.w * EMU, xfrm.h * EMU) } as Shape;
    case "table": return { ...s, xfrm, cols: s.cols.map((c) => c * sx), rows: s.rows.map((r) => r * sy) };
    case "grp": return { ...s, xfrm, kids: s.kids.map((k) => scaleShape(k, sx, sy, 0, 0)) };
    default: return { ...s, xfrm } as Shape;
  }
}
function readAny(ctx: Ctx, k: X, key: string, layer: 0 | 1 | 2, cc: ColorCtx, grpFill: Paint | null): Shape | null {
  const nv = nvOf(k), hidden = on(first(nv, "p:cNvPr")?.attrs.hidden);
  if (hidden) return null;
  switch (k.tag) {
    case "p:sp": case "p:cxnSp": return readSp(ctx, k, key, layer, cc, grpFill);
    case "p:pic": return readPic(ctx, k, key, layer, cc);
    case "p:grpSp": return readGroup(ctx, k, key, layer, cc);
    case "p:graphicFrame": return readFrame(ctx, k, key, layer, cc);
    case "mc:AlternateContent": {
      // the fallback is what every reader understands; the choice is newer markup (ink, 3D models, zoom…)
      const fb = first(k, "mc:Fallback"), choice = first(k, "mc:Choice");
      const inner = elsOf(fb)[0] ?? elsOf(choice)[0];
      if (!inner) return null;
      // it can be moved, sized and removed (every form at once, edit.ts); its words aren't edited here
      const s = readAny(ctx, inner, key, layer, cc, grpFill);
      return s ? { ...s, alt: true } : null;
    }
    case "p:contentPart": return null;
  }
  return null;
}

function background(ctx: Ctx, trees: (X | undefined)[]): Paint {
  for (const t of trees) {
    const bg = at(t, "p:cSld", "p:bg");
    if (!bg) continue;
    const pr = first(bg, "p:bgPr"), ref = first(bg, "p:bgRef");
    if (pr) return paintOf(fillEl(pr), { scheme: ctx.theme.scheme, map: ctx.map }, ctx, t === trees[0] ? ctx.part : t === trees[1] ? ctx.layout?.part ?? ctx.part : ctx.master.part) ?? { kind: "none" };
    if (ref) {
      const idx = Number(ref.attrs.idx ?? 0), c = colorIn(ref, { scheme: ctx.theme.scheme, map: ctx.map });
      const f = idx >= 1001 ? ctx.theme.bgFills[idx - 1001] : idx > 0 ? ctx.theme.fills[idx - 1] : undefined;
      return paintOf(f, { scheme: ctx.theme.scheme, map: ctx.map, ph: c ?? undefined }, ctx, ctx.theme.part) ?? (c ? { kind: "solid", color: css(c) } : { kind: "none" });
    }
  }
  return { kind: "solid", color: "#ffffff" };
}

// ── The deck ─────────────────────────────────────────────
export type SlideInfo = { part: string; id: string; rid: string; hidden: boolean; layout: string | null; notes: string | null };
export type LayoutInfo = { part: string; name: string; master: string; type: string };
export type DeckInfo = { w: number; h: number; slides: SlideInfo[]; layouts: LayoutInfo[]; title: string; sections: Map<number, string> };

const infoCache = new WeakMap<Pkg, DeckInfo>();
/** The deck's size, slides (in order, hidden or not, their layout and notes) and layouts. A package is never changed in
 *  place, so this is worked out once per state. */
export function deckInfo(pkg: Pkg): DeckInfo {
  let hit = infoCache.get(pkg);
  if (!hit) infoCache.set(pkg, (hit = readInfo(pkg)));
  return hit;
}
function readInfo(pkg: Pkg): DeckInfo {
  const main = mainPart(pkg), pres = xmlOf(pkg, main);
  const sz = first(pres, "p:sldSz");
  const slides = slideRefs(pkg).map((s) => {
    const x = xmlOf(pkg, s.part);
    return { ...s, hidden: off(x?.attrs.show), layout: relOfType(pkg, s.part, RT.layout)?.part ?? null, notes: relOfType(pkg, s.part, RT.notes)?.part ?? null };
  });
  const layouts: LayoutInfo[] = [];
  for (const mid of every(first(pres, "p:sldMasterIdLst"), "p:sldMasterId")) {
    const m = relById(pkg, main, mid.attrs["r:id"]);
    if (!m) continue;
    for (const lid of every(first(xmlOf(pkg, m.part), "p:sldLayoutIdLst"), "p:sldLayoutId")) {
      const l = relById(pkg, m.part, lid.attrs["r:id"]);
      if (l && has(pkg, l.part)) { const lx = xmlOf(pkg, l.part); layouts.push({ part: l.part, name: first(lx, "p:cSld")?.attrs.name ?? "Layout", master: m.part, type: lx?.attrs.type ?? "cust" }); }
    }
  }
  const core = xmlOf(pkg, "docProps/core.xml");
  // PowerPoint's slide sections ([MS-PPTX] p14:sectionLst): the slide each one starts at → its name
  const sections = new Map<number, string>();
  for (const sec of deep(pres, "p14:section")) {
    const firstId = deep(sec, "p14:sldId")[0]?.attrs.id, at = slides.findIndex((s) => s.id === firstId);
    if (at >= 0 && !sections.has(at)) sections.set(at, sec.attrs.name ?? "");
  }
  return { w: pt(sz?.attrs.cx, 960), h: pt(sz?.attrs.cy, 540), slides, layouts, title: textIn(first(core, "dc:title")).trim(), sections };
}

// one cache for drawing and one for editing (empty placeholders' prompts), so a thumbnail and the slide being edited
// don't keep pushing each other out
const caches = [new WeakMap<X, { key: unknown[]; model: SlideModel }>(), new WeakMap<X, { key: unknown[]; model: SlideModel }>()];
/** Slide `index` (0-based) of the deck, ready to draw. `editing` adds the empty placeholders' prompts. */
export function slideModel(pkg: Pkg, index: number, editing = false): SlideModel {
  const info = deckInfo(pkg), s = info.slides[index];
  const x = s ? xmlOf(pkg, s.part) : undefined;
  if (!s || !x) return { w: info.w, h: info.h, bg: { kind: "solid", color: "#ffffff" }, shapes: [], hidden: false, number: index + 1 };
  const layout = s.layout ? readLayout(pkg, s.layout) : null;
  const master = layout?.master ?? (() => { const m = every(first(xmlOf(pkg, mainPart(pkg)), "p:sldMasterIdLst"), "p:sldMasterId")[0]; const r = relById(pkg, mainPart(pkg), m?.attrs["r:id"]); return r ? readMaster(pkg, r.part) : null; })();
  // the same trees as last time → the same model (thumbnails don't redraw what didn't change)
  // (the table styles too: a table put in anywhere can add the style another slide's table names)
  const ts = relOfType(pkg, mainPart(pkg), RT.tableStyles);
  // (and the charts it shows, whose parts an edit changes without touching the slide)
  const deps = [layout?.x, master?.x, xmlOf(pkg, mainPart(pkg)), ts ? xmlOf(pkg, ts.part) : null, index, editing, info.w, info.h, ...relsOf(pkg, s.part).map((r) => r.part), ...relsOf(pkg, s.part).filter((r) => r.type.endsWith("/chart") && !r.external).map((r) => xmlOf(pkg, r.part))];
  const cache = caches[editing ? 1 : 0], hit = cache.get(x);
  if (hit && hit.key.length === deps.length && hit.key.every((v, i) => v === deps[i])) return hit.model;
  if (!master) return { w: info.w, h: info.h, bg: { kind: "solid", color: "#ffffff" }, shapes: [], hidden: s.hidden, number: index + 1 };
  const map = overrideMap(x, layout?.map ?? master.map);
  const ctx: Ctx = { pkg, part: s.part, theme: master.theme, map, master, layout, pres: xmlOf(pkg, mainPart(pkg)), num: index + 1, editing };
  const cc: ColorCtx = { scheme: master.theme.scheme, map };
  const shapes: Shape[] = [];
  const showMaster = !off(x.attrs.showMasterSp), layoutShowsMaster = !off(layout?.x.attrs.showMasterSp);
  const draw = (tree: X | undefined, layer: 0 | 1 | 2, part: string) => {
    const c2: Ctx = { ...ctx, part, map: layer === 0 ? master.map : layer === 1 ? layout?.map ?? master.map : map };
    elsOf(at(tree, "p:cSld", "p:spTree")).forEach((k, i) => {
      if (layer < 2 && (k.tag === "p:sp" && phOf(k))) return; // a master's or layout's placeholders are templates, not drawings
      const sh = readAny(c2, k, String(i), layer, layer === 2 ? cc : { scheme: master.theme.scheme, map: c2.map }, null);
      if (sh) shapes.push(sh);
    });
  };
  if (showMaster && layoutShowsMaster) draw(master.x, 0, master.part);
  if (showMaster && layout) draw(layout.x, 1, layout.part);
  draw(x, 2, s.part);
  const model: SlideModel = { w: info.w, h: info.h, bg: background(ctx, [x, layout?.x, master.x]), shapes, hidden: s.hidden, number: index + 1, scheme: master.theme.scheme, map, fonts: { major: master.theme.major, minor: master.theme.minor } };
  cache.set(x, { key: deps, model });
  return model;
}

/** What a placeholder on slide `part` inherits from: its layout's placeholder and the master's (most specific first),
 *  and the master's text style for its kind, the same chain slideModel draws it with. For writing all of it into the
 *  shape when it stops being a placeholder (edit.ts), so it looks as it did. Null for a shape that isn't one. */
export function placeholderParents(pkg: Pkg, part: string, sp: X): { chain: X[]; parts: string[]; style: X | undefined; stylePart: string } | null {
  const ph = phOf(sp), lr = relOfType(pkg, part, RT.layout), layout = ph && lr && has(pkg, lr.part) ? readLayout(pkg, lr.part) : null;
  if (!ph || !layout) return null;
  const k = kindOf(ph.type), m = layout.master, chain = inherit({ layout, master: m } as Ctx, sp, 2).slice(1);
  // which part each one is in: what it names by relationship id is that part's (a layout's picture fill, a master's
  // bullet picture)
  const parts = chain.map((x) => OWNER.get(x) ?? m.part);
  return { chain, parts, style: k === "title" ? m.title : k === "body" ? m.body : m.other, stylePart: m.part };
}

/** The speaker notes of a slide, as plain text (paragraphs on their own lines). */
export function notesText(pkg: Pkg, slidePart: string): string {
  const rel = relOfType(pkg, slidePart, RT.notes);
  const x = rel ? xmlOf(pkg, rel.part) : undefined;
  const body = deep(at(x, "p:cSld", "p:spTree"), "p:sp").find((sp) => phOf(sp)?.type === "body");
  return every(first(body, "p:txBody"), "a:p").map((p) => elsOf(p).map((k) => (k.tag === "a:r" || k.tag === "a:fld" ? textIn(first(k, "a:t")) : k.tag === "a:br" ? "\n" : "")).join("")).join("\n").replace(/\u000b/g, "\n");
}
export { ZERO };
