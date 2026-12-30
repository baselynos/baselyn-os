// How an Excel table looks: its style's parts (the whole table, the header row, the total row, banded rows and columns,
// the first and last column, the corner cells), each a fill, a font and lines, laid over the table in Excel's order.
// The workbook's own table styles come from its styles part (tableStyles + dxfs); the built-in ones (Light 1–21,
// Medium 1–28, Dark 1–11) are in BUILTIN below, written down from what Excel for Mac drew for each one under every
// option (each laid out in a sheet, then turned into plain cells with Convert to Range, which keeps the look as cell
// formats). Colours are theme slots with a tint ("t4@0.40" = accent 1, 40 % toward white), so a table follows its
// workbook's theme. Built from ECMA-376 Part 1, 18.8 (tableStyles, tableStyle, tableStyleElement, dxf) and 18.18
// (ST_TableStyleType). No DOM.
import type { Line, Side, Style } from "./model.ts";
import { colorOf, dxfLook, tint } from "./styles.ts";
import { kid, kids, xbool, type El } from "./xml.ts";

/** The parts of a table style, by ECMA-376's names (ST_TableStyleType). */
export const PARTS = { whole: "wholeTable", head: "headerRow", total: "totalRow", fc: "firstColumn", lc: "lastColumn", rs1: "firstRowStripe", rs2: "secondRowStripe", cs1: "firstColumnStripe", cs2: "secondColumnStripe", fhc: "firstHeaderCell", lhc: "lastHeaderCell", ftc: "firstTotalCell", ltc: "lastTotalCell" } as const;
export type TsKey = keyof typeof PARTS;
/** One part's look. A line is "style:colour" ("thin:t4@0.40"); null = no line here, whatever a part under it says.
 *  T, B, L, R are the part's outer edges; H and V the lines between its own rows and columns. */
export type TsEl = { fill?: string | null; bold?: 0 | 1; ital?: 0 | 1; color?: string; T?: string | null; B?: string | null; L?: string | null; R?: string | null; H?: string | null; V?: string | null };
export type TsDef = Partial<Record<TsKey, TsEl>> & { rowBand?: number; colBand?: number };
/** What a table shows: header row, total row, banded rows, banded columns, first and last column picked out. */
export type TsOpts = { header: boolean; totals: boolean; rows: boolean; cols: boolean; first: boolean; last: boolean };
/** A cell's look from its table, before the cell's own format (which wins). Lines inside the table are given once, on
 *  the cell below (T) or to the right (L), the way Excel hands them out when a table is turned into plain cells. */
export type TsCell = { fill?: string; bold?: 1; ital?: 1; color?: string; T?: string; B?: string; L?: string; R?: string };

// lowest first: a part later in the list wins over one before it where both say something
const ORDER: readonly TsKey[] = ["whole", "cs1", "cs2", "rs1", "rs2", "lc", "fc", "head", "total", "fhc", "lhc", "ftc", "ltc"];
const PREC = new Map(ORDER.map((k, i) => [k, i]));
type Hit = { k: TsKey; top: boolean; bottom: boolean; left: boolean; right: boolean };

/** The parts of the style that cover a cell (r, c) of an n-row, m-column table, and whether it sits on each part's edges. */
function hits(def: TsDef, n: number, m: number, o: TsOpts, r: number, c: number): Hit[] {
  const out: Hit[] = [];
  const add = (k: TsKey, r1: number, r2: number, c1: number, c2: number) => { if (def[k]) out.push({ k, top: r === r1, bottom: r === r2, left: c === c1, right: c === c2 }); };
  const b0 = o.header ? 1 : 0, b1 = n - 1 - (o.totals ? 1 : 0), body = r >= b0 && r <= b1;
  add("whole", 0, n - 1, 0, m - 1);
  if (o.cols && body) { const w = def.colBand ?? 1, k = Math.floor(c / w); add(k % 2 ? "cs2" : "cs1", b0, b1, k * w, Math.min(m - 1, k * w + w - 1)); }
  if (o.rows && body) { const h = def.rowBand ?? 1, k = Math.floor((r - b0) / h), top = b0 + k * h; add(k % 2 ? "rs2" : "rs1", top, Math.min(b1, top + h - 1), 0, m - 1); }
  if (o.last && c === m - 1) add("lc", 0, n - 1, m - 1, m - 1);
  if (o.first && c === 0) add("fc", 0, n - 1, 0, 0);
  if (o.header && r === 0) add("head", 0, 0, 0, m - 1);
  if (o.totals && r === n - 1) add("total", n - 1, n - 1, 0, m - 1);
  if (o.header && r === 0 && o.first && c === 0) add("fhc", 0, 0, 0, 0);
  if (o.header && r === 0 && o.last && c === m - 1) add("lhc", 0, 0, m - 1, m - 1);
  if (o.totals && r === n - 1 && o.first && c === 0) add("ftc", n - 1, n - 1, 0, 0);
  if (o.totals && r === n - 1 && o.last && c === m - 1) add("ltc", n - 1, n - 1, m - 1, m - 1);
  return out;
}
/** The line on one side of a cell from its own parts: the highest part that says anything there. */
function side(def: TsDef, hs: Hit[], which: "T" | "B" | "L" | "R"): { v: string | null; p: number } | null {
  for (let i = hs.length - 1; i >= 0; i--) {
    const h = hs[i], el = def[h.k]!;
    const edge = which === "T" ? h.top : which === "B" ? h.bottom : which === "L" ? h.left : h.right;
    const v = edge ? el[which] : which === "T" || which === "B" ? el.H : el.V;
    if (v !== undefined) return { v, p: PREC.get(h.k)! };
  }
  return null;
}
const better = (a: { v: string | null; p: number } | null, b: { v: string | null; p: number } | null) => (!a ? b : !b ? a : b.p > a.p ? b : a);
/** What the table style puts on cell (r, c) of an n × m table (both counted from the table's top-left). */
export function tableCell(def: TsDef, n: number, m: number, o: TsOpts, r: number, c: number): TsCell {
  const hs = hits(def, n, m, o, r, c).sort((a, b) => PREC.get(a.k)! - PREC.get(b.k)!), out: TsCell = {};
  for (const prop of ["fill", "bold", "ital", "color"] as const) {
    for (let i = hs.length - 1; i >= 0; i--) {
      const v = def[hs[i].k]![prop];
      if (v === undefined) continue;
      if (v !== null && v !== 0) (out as Record<string, unknown>)[prop] = v;
      break;
    }
  }
  const up = r > 0 ? hits(def, n, m, o, r - 1, c).sort((a, b) => PREC.get(a.k)! - PREC.get(b.k)!) : null;
  const left = c > 0 ? hits(def, n, m, o, r, c - 1).sort((a, b) => PREC.get(a.k)! - PREC.get(b.k)!) : null;
  const t = better(side(def, hs, "T"), up && side(def, up, "B")), l = better(side(def, hs, "L"), left && side(def, left, "R"));
  if (t?.v) out.T = t.v;
  if (l?.v) out.L = l.v;
  if (r === n - 1) { const b = side(def, hs, "B"); if (b?.v) out.B = b.v; }
  if (c === m - 1) { const x = side(def, hs, "R"); if (x?.v) out.R = x.v; }
  return out;
}

// ── Into the editor's own looks ──────────────────────────
const LINE_OF: Record<string, Line> = { thin: "thin", medium: "medium", thick: "thick", double: "double", dashed: "dashed", dotted: "dotted", hair: "hair" };
/** "t4@0.40" (a theme slot with a tint) or "#RRGGBB" as "#RRGGBB" in this workbook's theme. */
export function tsColor(s: string, theme: string[]): string | undefined {
  if (s.startsWith("#")) return s.toUpperCase();
  const m = /^t(\d+)(?:@(-?[\d.]+))?$/.exec(s);
  const base = m ? theme[Number(m[1])] : undefined;
  return base ? `#${tint(base, m![2] ? Number(m![2]) : 0)}` : undefined;
}
const sideOf = (s: string | undefined, theme: string[]): Side | undefined => {
  if (!s) return undefined;
  const [kind, color] = s.split(":");
  return { s: LINE_OF[kind] ?? "thin", ...(color ? { c: tsColor(color, theme) } : {}) };
};
/** A table cell's look as the editor's Style (fill, bold, italic, text colour, lines). */
export function tsStyle(x: TsCell, theme: string[]): Style {
  const s: Style = {};
  if (x.fill) { const f = tsColor(x.fill, theme); if (f) s.fill = f; }
  if (x.bold) s.b = 1;
  if (x.ital) s.i = 1;
  if (x.color) { const c = tsColor(x.color, theme); if (c) s.color = c; }
  const bt = sideOf(x.T, theme), bb = sideOf(x.B, theme), bl = sideOf(x.L, theme), br = sideOf(x.R, theme);
  if (bt) s.bt = bt; if (bb) s.bb = bb; if (bl) s.bl = bl; if (br) s.br = br;
  return s;
}

// ── Excel's built-in styles ──────────────────────────────
// Each family is a first style in black and grey, then the same pattern in accents 1–6 ("tA" is the accent): Light 1 is
// black, Light 2–7 accents 1–6, and so on. Dark 8–11 pair two colours, so they're written out.
const FAMILIES: [string, number, TsDef, TsDef][] = [
  ["Light", 1, { whole: { color: "t1", T: "thin:t1", B: "thin:t1" }, head: { bold: 1, B: "thin:t1" }, total: { bold: 1, T: "thin:t1" }, rs1: { fill: "t0@-0.15" }, cs1: { fill: "t0@-0.15" }, fc: { bold: 1 }, lc: { bold: 1 } }, { whole: { color: "tA@-0.25", T: "thin:tA", B: "thin:tA" }, head: { bold: 1, B: "thin:tA" }, total: { bold: 1, T: "thin:tA" }, rs1: { fill: "tA@0.80" }, cs1: { fill: "tA@0.80" }, fc: { bold: 1 }, lc: { bold: 1 } }],
  ["Light", 8, { whole: { color: "t1", T: "thin:t1", B: "thin:t1", L: "thin:t1", R: "thin:t1" }, head: { fill: "t1", bold: 1, color: "t0" }, total: { bold: 1, T: "double:t1" }, rs1: { T: "thin:t1" }, rs2: { T: "thin:t1" }, cs1: { L: "thin:t1" }, cs2: { L: "thin:t1" }, fc: { bold: 1 }, lc: { bold: 1 } }, { whole: { color: "t1", T: "thin:tA", B: "thin:tA", L: "thin:tA", R: "thin:tA" }, head: { fill: "tA", bold: 1, color: "t0" }, total: { bold: 1, T: "double:tA" }, rs1: { T: "thin:tA" }, rs2: { T: "thin:tA" }, cs1: { L: "thin:tA" }, cs2: { L: "thin:tA" }, fc: { bold: 1 }, lc: { bold: 1 } }],
  ["Light", 15, { whole: { color: "t1", T: "thin:t1", B: "thin:t1", L: "thin:t1", R: "thin:t1", H: "thin:t1", V: "thin:t1" }, head: { bold: 1, B: "medium:t1" }, total: { bold: 1, T: "double:t1" }, rs1: { fill: "t0@-0.15" }, cs1: { fill: "t0@-0.15" }, fc: { bold: 1 }, lc: { bold: 1 } }, { whole: { color: "t1", T: "thin:tA", B: "thin:tA", L: "thin:tA", R: "thin:tA", H: "thin:tA", V: "thin:tA" }, head: { bold: 1, B: "medium:tA" }, total: { bold: 1, T: "double:tA" }, rs1: { fill: "tA@0.80" }, cs1: { fill: "tA@0.80" }, fc: { bold: 1 }, lc: { bold: 1 } }],
  ["Medium", 1, { whole: { color: "t1", T: "thin:t1", B: "thin:t1", L: "thin:t1", R: "thin:t1", H: "thin:t1" }, head: { fill: "t1", bold: 1, color: "t0" }, total: { bold: 1, T: "double:t1" }, rs1: { fill: "t0@-0.15" }, cs1: { fill: "t0@-0.15" }, fc: { bold: 1 }, lc: { bold: 1 } }, { whole: { color: "t1", T: "thin:tA@0.40", B: "thin:tA@0.40", L: "thin:tA@0.40", R: "thin:tA@0.40", H: "thin:tA@0.40" }, head: { fill: "tA", bold: 1, color: "t0" }, total: { bold: 1, T: "double:tA" }, rs1: { fill: "tA@0.80" }, cs1: { fill: "tA@0.80" }, fc: { bold: 1 }, lc: { bold: 1 } }],
  ["Medium", 8, { whole: { fill: "t0@-0.15", color: "t1", H: "thin:t0", V: "thin:t0" }, head: { fill: "t1", bold: 1, color: "t0", B: "thick:t0" }, total: { fill: "t1", bold: 1, color: "t0", T: "thick:t0" }, rs1: { fill: "t0@-0.35" }, cs1: { fill: "t0@-0.35" }, fc: { fill: "t1", bold: 1, color: "t0" }, lc: { fill: "t1", bold: 1, color: "t0" } }, { whole: { fill: "tA@0.80", color: "t1", H: "thin:t0", V: "thin:t0" }, head: { fill: "tA", bold: 1, color: "t0", B: "thick:t0" }, total: { fill: "tA", bold: 1, color: "t0", T: "thick:t0" }, rs1: { fill: "tA@0.60" }, cs1: { fill: "tA@0.60" }, fc: { fill: "tA", bold: 1, color: "t0" }, lc: { fill: "tA", bold: 1, color: "t0" } }],
  ["Medium", 15, { whole: { color: "t1", T: "medium:t1", B: "medium:t1", L: "thin:t1", R: "thin:t1", H: "thin:t1", V: "thin:t1" }, head: { fill: "t1", bold: 1, color: "t0", B: "medium:t1" }, total: { T: "double:t1" }, rs1: { fill: "t0@-0.15" }, cs1: { fill: "t0@-0.15" }, fc: { fill: "t1", bold: 1, color: "t0" }, lc: { fill: "t1", bold: 1, color: "t0" } }, { whole: { color: "t1", T: "medium:t1", B: "medium:t1" }, head: { fill: "tA", bold: 1, color: "t0", B: "medium:t1" }, total: { T: "double:t1" }, rs1: { fill: "t0@-0.15" }, cs1: { fill: "t0@-0.15" }, fc: { fill: "tA", bold: 1, color: "t0" }, lc: { fill: "tA", bold: 1, color: "t0" } }],
  ["Medium", 22, { whole: { fill: "t0@-0.15", color: "t1", T: "thin:t1", B: "thin:t1", L: "thin:t1", R: "thin:t1", H: "thin:t1", V: "thin:t1" }, head: { bold: 1 }, total: { bold: 1, T: "medium:t1" }, rs1: { fill: "t0@-0.35" }, cs1: { fill: "t0@-0.35" }, fc: { bold: 1 }, lc: { bold: 1 } }, { whole: { fill: "tA@0.80", color: "t1", T: "thin:tA@0.40", B: "thin:tA@0.40", L: "thin:tA@0.40", R: "thin:tA@0.40", H: "thin:tA@0.40", V: "thin:tA@0.40" }, head: { bold: 1 }, total: { bold: 1, T: "medium:tA" }, rs1: { fill: "tA@0.60" }, cs1: { fill: "tA@0.60" }, fc: { bold: 1 }, lc: { bold: 1 } }],
  ["Dark", 1, { whole: { fill: "t1@0.45", color: "t0" }, head: { fill: "t1", bold: 1, B: "medium:t0" }, total: { fill: "t1@0.15", bold: 1, T: "medium:t0" }, rs1: { fill: "t1@0.25" }, cs1: { fill: "t1@0.25" }, fc: { fill: "t1@0.25", bold: 1, R: "medium:t0" }, lc: { fill: "t1@0.25", bold: 1, L: "medium:t0" } }, { whole: { fill: "tA", color: "t0" }, head: { fill: "t1", bold: 1, B: "medium:t0" }, total: { fill: "tA@-0.50", bold: 1, T: "medium:t0" }, rs1: { fill: "tA@-0.25" }, cs1: { fill: "tA@-0.25" }, fc: { fill: "tA@-0.25", bold: 1, R: "medium:t0" }, lc: { fill: "tA@-0.25", bold: 1, L: "medium:t0" } }],
];
export const BUILTIN: Record<string, TsDef> = {
  "TableStyleDark8": { whole: { fill: "t0@-0.15", color: "t1" }, head: { fill: "t1", color: "t0" }, total: { bold: 1, T: "double:t1" }, rs1: { fill: "t0@-0.35" }, cs1: { fill: "t0@-0.35" }, fc: { bold: 1 }, lc: { bold: 1 } },
  "TableStyleDark9": { whole: { fill: "t4@0.80", color: "t1" }, head: { fill: "t5", color: "t0" }, total: { bold: 1, T: "double:t1" }, rs1: { fill: "t4@0.60" }, cs1: { fill: "t4@0.60" }, fc: { bold: 1 }, lc: { bold: 1 } },
  "TableStyleDark10": { whole: { fill: "t6@0.80", color: "t1" }, head: { fill: "t7", color: "t0" }, total: { bold: 1, T: "double:t1" }, rs1: { fill: "t6@0.60" }, cs1: { fill: "t6@0.60" }, fc: { bold: 1 }, lc: { bold: 1 } },
  "TableStyleDark11": { whole: { fill: "t8@0.80", color: "t1" }, head: { fill: "t9", color: "t0" }, total: { bold: 1, T: "double:t1" }, rs1: { fill: "t8@0.60" }, cs1: { fill: "t8@0.60" }, fc: { bold: 1 }, lc: { bold: 1 } },
};
for (const [kind, from, first, pattern] of FAMILIES) {
  BUILTIN[`TableStyle${kind}${from}`] = first;
  const text = JSON.stringify(pattern);
  for (let k = 0; k < 6; k++) BUILTIN[`TableStyle${kind}${from + 1 + k}`] = JSON.parse(text.replace(/tA/g, `t${4 + k}`));
}
/** The built-in styles in the order Excel offers them. */
export const BUILTIN_NAMES = [...Array.from({ length: 21 }, (_, i) => `TableStyleLight${i + 1}`), ...Array.from({ length: 28 }, (_, i) => `TableStyleMedium${i + 1}`), ...Array.from({ length: 11 }, (_, i) => `TableStyleDark${i + 1}`)];

// ── A workbook's own styles ──────────────────────────────
const KEY_OF = new Map<string, TsKey>(Object.entries(PARTS).map(([k, v]) => [v as string, k as TsKey]));
/** The table styles a workbook defines itself (styles.xml tableStyles, each part a dxf), by name. Colours are fixed
 *  ("#RRGGBB"), already worked out in the workbook's theme. */
export function customStyles(root: El | undefined, dxfs: El[], theme: string[], indexed?: string[]): Record<string, TsDef> {
  const out: Record<string, TsDef> = {};
  const line = (el: El | undefined) => { if (!el?.a.style || el.a.style === "none") return undefined; const c = colorOf(kid(el, "color")?.a, theme, indexed) ?? "#000000"; return `${el.a.style}:${c}`; };
  for (const ts of kids(kid(root, "tableStyles"), "tableStyle")) {
    if (!ts.a.name || !xbool(ts.a.table, true)) continue; // a pivot-only style
    const def: TsDef = {};
    for (const e of kids(ts, "tableStyleElement")) {
      const k = KEY_OF.get(e.a.type ?? ""), d = dxfs[Number(e.a.dxfId ?? -1)];
      if (!k || !d) continue;
      const look = dxfLook(d, theme, indexed), b = kid(d, "border"), el: TsEl = {};
      if (look.fill) el.fill = look.fill;
      if (look.b) el.bold = 1;
      if (look.i) el.ital = 1;
      if (look.color) el.color = look.color;
      const sides: [keyof TsEl, string][] = [["T", "top"], ["B", "bottom"], ["L", "left"], ["R", "right"], ["H", "horizontal"], ["V", "vertical"]];
      for (const [key, name] of sides) { const v = line(kid(b, name)); if (v) (el as Record<string, string>)[key] = v; }
      def[k] = el;
      const size = Number(e.a.size ?? 1);
      if (k === "rs1" && size > 1) def.rowBand = size;
      if (k === "cs1" && size > 1) def.colBand = size;
    }
    out[ts.a.name] = def;
  }
  return out;
}
