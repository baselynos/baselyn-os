// A workbook's styles part (xl/styles.xml) in and out. The editor's own Style is small (bold, a fill, a border…); Excel's
// cell formats (xf) hold far more (theme colours, gradient fills, indents, rotation, protection, the cell style a format
// is based on). So each Style read from a file remembers the xf it came from, and on the way out a style that still
// says what that xf said is written as that same xf, untouched. A changed one becomes a new xf cloned from its old one
// with only the changed parts replaced, so nothing else about the cell is lost. Built from ECMA-376 Part 1, 18.8 (Styles).
import { BASE_FONT, type BaseFont, type Line, type Side, type Style } from "./model.ts";
import { kid, kids, local, nsWrap, parse, raw, tag, xbool, type El } from "./xml.ts";

// ── Colours ──────────────────────────────────────────────
/** The theme slots in the order cell colours number them (ECMA-376 Part 1, 18.8.3 / 20.1.6.2): light 1, dark 1, light 2,
 *  dark 2, accents 1–6, link, followed link. For a workbook with no theme of its own: Excel for Mac's own "Office Theme"
 *  today (read from a workbook it made), which is what it shows such a workbook in. */
export const OFFICE_THEME = ["FFFFFF", "000000", "E8E8E8", "0E2841", "156082", "E97132", "196B24", "0F9ED5", "A02B93", "4EA72E", "467886", "96607D"];
const INDEXED = ["000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF", "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080", "9999FF", "993366", "FFFFCC", "CCFFFF", "660066", "FF8080", "0066CC", "CCCCFF",
  "000080", "FF00FF", "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF", "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99",
  "3366FF", "33CCCC", "99CC00", "FFCC00", "FF9900", "FF6600", "666699", "969696", "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333"];
/** A tint applied the way the standard says (18.8.19 tint): the colour's luminance moved toward black (< 0) or white (> 0) in HLS. */
export function tint(hex: string, t: number): string {
  if (!t) return hex.toUpperCase();
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l0 = (max + min) / 2, d = max - min;
  let h = 0, s = 0;
  if (d) {
    s = l0 > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  const l = t < 0 ? l0 * (1 + t) : l0 * (1 - t) + t;
  const hue = (p: number, q: number, x: number) => { if (x < 0) x += 1; if (x > 1) x -= 1; return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p; };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const out = s ? [hue(p, q, h + 1 / 3), hue(p, q, h), hue(p, q, h - 1 / 3)] : [l, l, l];
  return out.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
}
/** "#RRGGBB" from a colour element's attributes (rgb, a theme slot with a tint, an old palette index); undefined = automatic. */
export function colorOf(a: Record<string, string> | undefined, theme: string[], indexed?: string[], auto?: string): string | undefined {
  if (!a || xbool(a.auto)) return undefined;
  let hex: string | undefined;
  if (a.rgb && /^[0-9a-f]{6,8}$/i.test(a.rgb)) hex = a.rgb.slice(-6).toUpperCase();
  else if (a.theme !== undefined) { const th = theme[Number(a.theme)]; hex = th ? tint(th, a.tint ? Number(a.tint) : 0) : undefined; }
  else if (a.indexed !== undefined) { const i = Number(a.indexed); hex = (indexed ?? INDEXED)[i] ?? (i < 64 ? INDEXED[i] : undefined); }
  if (hex && a.tint && a.theme === undefined) hex = tint(hex, Number(a.tint));
  return hex === undefined || hex === auto ? undefined : `#${hex}`;
}
const rgbAttr = (hex: string) => `FF${hex.replace("#", "").toUpperCase()}`;

// ── Number formats ───────────────────────────────────────
/** The built-in formats every workbook has without listing them (ECMA-376 Part 1, 18.8.30 numFmt). */
export const BUILTIN: Record<number, string> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??",
  14: "mm-dd-yy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "m/d/yy h:mm",
  37: "#,##0 ;(#,##0)", 38: "#,##0 ;[Red](#,##0)", 39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;[Red](#,##0.00)", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0", 48: "##0.0E+0", 49: "@",
};
const BUILTIN_ID = new Map(Object.entries(BUILTIN).map(([k, v]) => [v, Number(k)]));
/** Excel's accounting and comma formats, 41 to 44, as an English-language Excel has them (they follow its language, so
 *  a file says them itself and this writer always writes them out: read only for a file that names one bare). */
export const LOCALE: Record<number, string> = {
  41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)', 42: '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)', 44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
};

// ── Reading ──────────────────────────────────────────────
const LINES: Record<string, Line> = { thin: "thin", medium: "medium", thick: "thick", dashed: "dashed", dotted: "dotted", double: "double", hair: "hair", mediumDashed: "dashed", dashDot: "dashed", mediumDashDot: "dashed", dashDotDot: "dotted", mediumDashDotDot: "dotted", slantDashDot: "dashed" };
const val = (el: El | undefined) => el?.a.val;
/** A font setting's element (<b/>, <i val="0"/>…): on unless its val says false (its default is true), or none (<u>). */
const on = (el: El | undefined) => !!el && el.a.val !== "none" && xbool(el.a.val, true);
/** A font element's family and size (font 0's is the workbook's own: BaseFont). */
const fontBase = (f: El | undefined): BaseFont => { const sz = Number(val(kid(f, "sz"))); return { name: val(kid(f, "name")) ?? val(kid(f, "rFont")) ?? BASE_FONT.name, size: Number.isFinite(sz) && sz > 0 ? sz : BASE_FONT.size }; };
/** The parts of a font, fill or border the editor shows (a family and size the workbook's own are left unset). */
function fontStyle(f: El | undefined, theme: string[], indexed?: string[], base: BaseFont = BASE_FONT): Style {
  const out: Style = {};
  if (!f) return out;
  if (on(kid(f, "b"))) out.b = 1;
  if (on(kid(f, "i"))) out.i = 1;
  const u = kid(f, "u");
  if (u && u.a.val !== "none") out.u = 1;
  if (on(kid(f, "strike"))) out.x = 1;
  const sz = Number(val(kid(f, "sz")));
  if (Number.isFinite(sz) && sz > 0 && sz !== base.size) out.size = sz;
  const name = val(kid(f, "name")) ?? val(kid(f, "rFont"));
  if (name && name !== base.name) out.font = name;
  const c = colorOf(kid(f, "color")?.a, theme, indexed, "000000");
  if (c) out.color = c;
  return out;
}
function fillStyle(f: El | undefined, theme: string[], indexed?: string[], dxf = false): Style {
  const p = kid(f, "patternFill");
  if (!p) return {};
  const type = p.a.patternType ?? (dxf ? "solid" : "none");
  if (type !== "solid") return {};
  // a format's solid fill is its foreground colour; a conditional format's is its background (MS-OI29500 2.1.700)
  const c = colorOf(kid(p, dxf ? "bgColor" : "fgColor")?.a ?? kid(p, dxf ? "fgColor" : "bgColor")?.a, theme, indexed);
  return c ? { fill: c } : {};
}
function borderStyle(b: El | undefined, theme: string[], indexed?: string[]): Style {
  const out: Style = {};
  if (!b) return out;
  for (const [k, key] of [["top", "bt"], ["right", "br"], ["bottom", "bb"], ["left", "bl"]] as const) {
    const side = kid(b, k) ?? kid(b, k === "left" ? "start" : k === "right" ? "end" : k);
    const line = side?.a.style && LINES[side.a.style];
    if (line) { const c = colorOf(kid(side, "color")?.a, theme, indexed, "000000"); out[key] = c ? { s: line, c } : { s: line }; }
  }
  return out;
}
function alignStyle(al: El | undefined): Style {
  const out: Style = {};
  if (!al) return out;
  const h = al.a.horizontal;
  if (h === "left" || h === "center" || h === "right") out.ah = h;
  else if (h === "centerContinuous") out.ah = "center";
  const v = al.a.vertical;
  if (v === "top") out.av = "top"; else if (v === "center") out.av = "middle";
  if (xbool(al.a.wrapText)) out.wrap = 1;
  const ind = Number(al.a.indent ?? 0);
  if (ind > 0 && ind <= 250) out.ind = ind;
  return out;
}

export type StylesDoc = {
  src: string; root: El;
  fmts: Map<number, string>; fonts: El[]; fills: El[]; borders: El[]; xfs: El[]; dxfs: El[];
  indexed?: string[];
  /** What each xf looks like to the editor (the xf index is added by the reader). */
  look: Style[];
  /** The workbook's own font: font 0's family and size. */
  base: BaseFont;
};
export function readStyles(src: string | null, theme: string[]): StylesDoc | null {
  if (!src) return null;
  const root = parse(src);
  const fmts = new Map<number, string>();
  for (const f of kids(kid(root, "numFmts"), "numFmt")) fmts.set(Number(f.a.numFmtId), f.a.formatCode ?? "General");
  const custom = kids(kid(kid(root, "colors"), "indexedColors"), "rgbColor").map((c) => (c.a.rgb ?? "FF000000").slice(-6).toUpperCase());
  const indexed = custom.length ? custom : undefined;
  const fonts = kids(kid(root, "fonts"), "font"), fills = kids(kid(root, "fills"), "fill"), borders = kids(kid(root, "borders"), "border"), xfs = kids(kid(root, "cellXfs"), "xf"), dxfs = kids(kid(root, "dxfs"), "dxf");
  const base = fontBase(fonts[0]);
  const look = xfs.map((x) => {
    const id = Number(x.a.numFmtId ?? 0), nf = fmts.get(id) ?? BUILTIN[id] ?? LOCALE[id];
    const s: Style = { ...fontStyle(fonts[Number(x.a.fontId ?? 0)], theme, indexed, base), ...fillStyle(fills[Number(x.a.fillId ?? 0)], theme, indexed), ...borderStyle(borders[Number(x.a.borderId ?? 0)], theme, indexed), ...alignStyle(kid(x, "alignment")) };
    if (nf && nf !== "General") s.nf = nf;
    return s;
  });
  return { src, root, fmts, fonts, fills, borders, xfs, dxfs, indexed, look, base };
}
/** A conditional format's look (a dxf: only what it sets). */
export function dxfStyle(doc: StylesDoc | null, i: number, theme: string[]): Style {
  const d = doc?.dxfs[i];
  return d ? dxfLook(d, theme, doc!.indexed) : {};
}
/** The look a dxf element sets (also an x14:dxf inside a newer rule). */
export function dxfLook(d: El, theme: string[], indexed?: string[]): Style {
  const nf = kid(d, "numFmt")?.a.formatCode;
  const f = kid(d, "font");
  const out: Style = { ...fontStyle(f, theme, indexed), ...fillStyle(kid(d, "fill"), theme, indexed, true), ...borderStyle(kid(d, "border"), theme, indexed) };
  if (f && kid(f, "b") && !on(kid(f, "b"))) delete out.b; // <b val="0"/> in a dxf means "not bold": nothing to add on screen
  delete out.size; delete out.font;
  if (nf) out.nf = nf;
  return out;
}

// ── Writing ──────────────────────────────────────────────
const LOOK_KEYS = ["nf", "b", "i", "u", "x", "color", "fill", "size", "font", "ah", "av", "wrap", "bt", "br", "bb", "bl"] as const;
type K = (typeof LOOK_KEYS)[number];
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const FONT_KEYS: K[] = ["b", "i", "u", "x", "size", "font", "color"], BORDER_KEYS: K[] = ["bt", "br", "bb", "bl"], ALIGN_KEYS: K[] = ["ah", "av", "wrap"];

const TEMPLATE = '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
  + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
  + '<dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>';
const ORDER = ["numFmts", "fonts", "fills", "borders", "cellStyleXfs", "cellXfs", "cellStyles", "dxfs", "tableStyles", "colors", "extLst"];

/** Collects the formats a save needs: the file's own, plus new ones made from them. `xml()` is the styles part to write. */
export class StyleWriter {
  private doc: StylesDoc;
  private add: Record<"numFmts" | "fonts" | "fills" | "borders" | "cellXfs" | "dxfs", string[]> = { numFmts: [], fonts: [], fills: [], borders: [], cellXfs: [], dxfs: [] };
  private seen = new Map<string, number>();
  private nextFmt: number;
  private cache = new Map<Style, number>();
  private theme: string[];
  constructor(doc: StylesDoc | null, theme: string[]) {
    this.theme = theme;
    this.doc = doc ?? readStyles(TEMPLATE, theme)!;
    this.nextFmt = Math.max(163, ...this.doc.fmts.keys()) + 1;
  }
  private put(list: keyof StyleWriter["add"], base: number, xml: string): number {
    const key = `${list}|${xml}`;
    let i = this.seen.get(key);
    if (i === undefined) { i = base + this.add[list].length; this.add[list].push(xml); this.seen.set(key, i); }
    return i;
  }
  private fmtId(code: string | undefined): number {
    if (!code || code === "General") return 0;
    const b = BUILTIN_ID.get(code);
    if (b !== undefined) return b;
    for (const [id, c] of this.doc.fmts) if (c === code) return id;
    const key = `numFmts|${code}`;
    let id = this.seen.get(key);
    if (id === undefined) { id = this.nextFmt++; this.add.numFmts.push(tag("numFmt", { numFmtId: id, formatCode: code })); this.seen.set(key, id); }
    return id;
  }
  /** The cellXfs index a cell with this style is written with. */
  xf(style: Style | undefined): number {
    if (!style || !Object.keys(style).length) return 0;
    let n = this.cache.get(style);
    if (n !== undefined) return n;
    const d = this.doc, at = style.xf !== undefined && style.xf < d.xfs.length ? style.xf : 0, base = d.look[at] ?? {};
    // a style read from the file states everything; one made here only adds to the workbook's default look
    const want: Style = style.xf !== undefined ? style : { ...base, ...style };
    const diff = (keys: readonly K[]) => keys.some((k) => !same(want[k], base[k]));
    if (style.xf !== undefined && !diff(LOOK_KEYS)) { this.cache.set(style, at); return at; }
    const x = d.xfs[at], xa = { ...x.a };
    if (diff(["nf"])) { xa.numFmtId = String(this.fmtId(want.nf)); xa.applyNumberFormat = "1"; }
    if (diff(FONT_KEYS)) { xa.fontId = String(this.put("fonts", d.fonts.length, this.font(d.fonts[Number(x.a.fontId ?? 0)], want))); xa.applyFont = "1"; }
    if (diff(["fill"])) { xa.fillId = String(want.fill ? this.put("fills", d.fills.length, `<fill><patternFill patternType="solid"><fgColor rgb="${rgbAttr(want.fill)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0); xa.applyFill = "1"; }
    if (diff(BORDER_KEYS)) { xa.borderId = String(this.put("borders", d.borders.length, this.border(d.borders[Number(x.a.borderId ?? 0)], want))); xa.applyBorder = "1"; }
    let body = "";
    for (const k of x.k) {
      if (local(k.n) === "alignment") continue;
      body += raw(d.src, k);
    }
    const al = kid(x, "alignment"), aa: Record<string, string | undefined> = { ...(al?.a ?? {}) };
    if (diff(ALIGN_KEYS)) {
      if (!same(want.ah, base.ah)) aa.horizontal = want.ah;
      if (!same(want.av, base.av)) aa.vertical = want.av === "middle" ? "center" : want.av;
      if (!same(want.wrap, base.wrap)) aa.wrapText = want.wrap ? "1" : undefined;
      xa.applyAlignment = "1";
    }
    const alXml = Object.values(aa).some((v) => v !== undefined) ? tag("alignment", aa) : "";
    n = this.put("cellXfs", d.xfs.length, tag("xf", xa, alXml + body));
    this.cache.set(style, n);
    return n;
  }
  private font(f: El | undefined, s: Style): string {
    const old = f ? fontStyle(f, this.theme, this.doc.indexed, this.doc.base) : {}, renamed = s.font !== old.font;
    // a new family can't stay tied to the theme's font (scheme), or Excel would go on showing the theme's
    const keep = (f?.k ?? []).filter((k) => !["b", "i", "u", "strike", "sz", "name", "rFont", "color", ...(renamed ? ["scheme", "family", "charset"] : [])].includes(local(k.n)));
    const color = s.color === old.color && f && kid(f, "color") ? raw(this.doc.src, kid(f, "color")!) : s.color ? tag("color", { rgb: rgbAttr(s.color) }) : "";
    const name = s.font ?? (f && old.font === undefined ? val(kid(f, "name")) : undefined) ?? this.doc.base.name;
    return `<font>${s.b ? "<b/>" : ""}${s.i ? "<i/>" : ""}${s.x ? "<strike/>" : ""}${s.u ? (f && kid(f, "u") && old.u ? raw(this.doc.src, kid(f, "u")!) : "<u/>") : ""}${tag("sz", { val: s.size ?? this.doc.base.size })}${color}${tag("name", { val: name })}${keep.map((k) => raw(this.doc.src, k)).join("")}</font>`;
  }
  private border(b: El | undefined, s: Style): string {
    const old = b ? borderStyle(b, this.theme, this.doc.indexed) : {};
    const side = (k: "left" | "right" | "top" | "bottom", key: "bl" | "br" | "bt" | "bb") => {
      const was = kid(b, k), x: Side | undefined = s[key];
      if (same(x, old[key]) && was) return raw(this.doc.src, was);
      return x ? tag(k, { style: x.s }, tag("color", x.c ? { rgb: rgbAttr(x.c) } : { auto: 1 })) : `<${k}/>`;
    };
    const extra = (k: string) => { const e = kid(b, k); return e ? raw(this.doc.src, e) : ""; };
    const ba = b ? Object.fromEntries(Object.entries(b.a)) : {};
    return tag("border", ba, extra("start") + extra("end") + side("left", "bl") + side("right", "br") + side("top", "bt") + side("bottom", "bb") + (extra("diagonal") || "<diagonal/>") + extra("vertical") + extra("horizontal"));
  }
  /** A conditional format's look as a dxf (what a rule paints: font, fill, border, number format). */
  dxf(s: Style, rawXml?: string): number {
    const parts: string[] = [];
    const f = `${s.b ? "<b/>" : ""}${s.i ? "<i/>" : ""}${s.x ? "<strike/>" : ""}${s.u ? "<u/>" : ""}${s.color ? tag("color", { rgb: rgbAttr(s.color) }) : ""}`;
    if (f) parts.push(`<font>${f}</font>`);
    if (s.nf) parts.push(tag("numFmt", { numFmtId: this.fmtId(s.nf), formatCode: s.nf }));
    if (s.fill) parts.push(`<fill><patternFill><bgColor rgb="${rgbAttr(s.fill)}"/></patternFill></fill>`);
    if (s.bt || s.br || s.bb || s.bl) parts.push(`<border>${(["left", "right", "top", "bottom"] as const).map((k) => { const x = s[({ left: "bl", right: "br", top: "bt", bottom: "bb" } as const)[k]]; return x ? tag(k, { style: x.s }, tag("color", x.c ? { rgb: rgbAttr(x.c) } : { auto: 1 })) : ""; }).join("")}</border>`);
    return this.put("dxfs", this.doc.dxfs.length, rawXml ?? `<dxf>${parts.join("")}</dxf>`);
  }
  /** The original dxf at index i, carried over as it is (a rule the editor didn't change). */
  dxfCount() { return this.doc.dxfs.length + this.add.dxfs.length; }
  /** Whether the save made any format the file didn't have (if not, the file's styles part goes back as its own bytes). */
  get changed(): boolean { return Object.values(this.add).some((x) => x.length > 0); }
  xml(): string {
    const d = this.doc, root = d.root, out: string[] = [], wrap = nsWrap(root);
    const list = (name: keyof StyleWriter["add"], had: El[]) => {
      const el = kid(root, name), extra = this.add[name];
      if (!el && !extra.length) return null;
      // the list keeps the file's own element name (and prefix); what's added is written plain, in the part's namespace
      const a = { ...(el?.a ?? {}), count: had.length + extra.length };
      if (!el) return wrap(extra.length ? tag(name, a, extra.join("")) : tag(name, a));
      const body = d.src.slice(el.i, el.j) + extra.map(wrap).join("");
      return body ? tag(el.n, a, body) : tag(el.n, a);
    };
    const made: Record<string, string | null> = {
      numFmts: list("numFmts", kids(kid(root, "numFmts"), "numFmt")),
      fonts: list("fonts", d.fonts), fills: list("fills", d.fills), borders: list("borders", d.borders),
      cellXfs: list("cellXfs", d.xfs), dxfs: list("dxfs", d.dxfs),
    };
    const done = new Set<string>();
    for (const k of root.k) {
      const ln = local(k.n);
      // anything we don't own goes back as it was; an owned list we're missing goes in its place in the schema's order
      for (const name of ORDER.slice(0, ORDER.indexOf(ln) < 0 ? 0 : ORDER.indexOf(ln))) if (made[name] && !done.has(name) && !kid(root, name)) { out.push(made[name]!); done.add(name); }
      if (ln in made) { if (made[ln]) out.push(made[ln]!); done.add(ln); } else out.push(raw(d.src, k));
    }
    for (const name of ORDER) if (made[name] && !done.has(name)) out.push(made[name]!);
    return `${d.src.slice(root.s, root.i)}${out.join("")}</${root.n}>`;
  }
}
