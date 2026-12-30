// The grid: column letters, row numbers, cells, the selection and the in-cell editor. Only the rows and columns in
// view are in the DOM (four panes: the frozen corner, the frozen rows, the frozen columns, the rest), so a 50,000-row
// sheet scrolls like a small one. It draws and reports what the mouse did; the editor (index.tsx) owns every change.
import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { IconButton } from "../../components/ui";
import { BASE_FONT, MAX_COLS, MAX_ROWS, colName, getCell, maxOf, mergeAt, type BaseFont, type Cell, type Rect, type Sheet, type Side, type Style, type StyleTable } from "./model.ts";
import { formatValue, general } from "./format.ts";
import { indexAt, posOf, select, sizeOf, wholeCols, wholeRows, type Axis, type Pt, type Sel } from "./layout.ts";
import { covered, type Paint } from "./cf.ts";
import { CfIcon } from "./CfIcon";
import type { Run, RunLook } from "./rich.ts";
import type { SparkPic } from "./spark.ts";
import { isShapeXml } from "./shape.ts";
import { boxOf, type Box, type Item } from "./drawing.ts";
import { gridPx, layoutRuns } from "./textlayout.ts";

export const HH = 24; // header height
export type Hit = { zone: "cell" | "col" | "row" | "corner"; r: number; c: number };
export type EditState = { r: number; c: number; text: string; at: "cell" | "bar"; typed: boolean };
export type GridHandle = { focus: () => void; reveal: (p: Pt) => void; pageRows: () => number; hasFocus: () => boolean };
type Props = {
  styles: StyleTable; sh: Sheet; X: Axis; Y: Axis; sel: Sel; readOnly: boolean; phone: boolean;
  edit: EditState | null; marks: { rect: Rect; kind: "ants" | "point" | "spill" }[];
  /** What the sheet's conditional formats paint on a cell (cf.ts), or null when it has none. */
  paint?: ((r: number, c: number) => Paint | null) | null;
  /** How the sheet's Excel tables look on a cell (table-ops.ts); the cell's own format goes on top. */
  tlook?: ((r: number, c: number) => Style | null) | null;
  /** A cell's rich text (a bold word, a red word), run by run; null: plain. */
  runs?: ((cell: Cell) => Run[] | null) | null;
  /** The workbook counts its dates from 1904 (Book.pkg.date1904): dates are shown on that calendar. */
  d1904?: boolean;
  /** The sheet's sparklines: the cells they're in, and what to draw in one w × h. */
  sparks?: { at: readonly [number, number][]; pic: (r: number, c: number, w: number, h: number) => SparkPic | null } | null;
  /** The active cell takes a value from a list: draw its arrow (onList opens the choices under it). */
  listArrow?: boolean; onList?: (at: { x: number; y: number }) => void;
  /** The active cell's input message (data validation), shown under it. */
  hint?: { title?: string; text?: string } | null;
  /** A cell's note or comment thread, in words, for the box that shows while the mouse rests on it. */
  noteOf?: (r: number, c: number) => { title: string; text: string } | null;
  /** Charts, pictures and shapes over the cells: which one is picked, and what moving, sizing or opening one does. */
  itemSel?: number | null; onItem?: (id: number | null) => void; onItemBox?: (id: number, box: Box) => void; onItemOpen?: (id: number) => void; onItemMenu?: (e: React.MouseEvent, id: number) => void;
  renderItem?: (it: Item, w: number, h: number) => ReactNode;
  onSel: (sel: Sel) => void;
  /** A selection made with the mouse is done (the button let go): Format Painter paints it. */
  onSelEnd?: () => void;
  /** A press on a cell while a formula is being typed: true = it was taken as a reference (the grid then reports the drag too). */
  onPoint: (a: Pt, b: Pt) => boolean;
  onEditText: (text: string, caret: number) => void;
  /** Where the cursor is in the cell's editor (a select event only reports it: the text is the editor's own, so one
   *  that lands after a key changed it, before it's drawn again, can't put the old text back). */
  onEditCaret?: (caret: number) => void;
  onEditAt: (at: "cell" | "bar") => void;
  onEditKey: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onCommit: () => void;
  onOpen: (h: Hit, how: "cell" | "bar") => void;
  onKey: (e: React.KeyboardEvent) => void;
  onType: (text: string) => void;
  onClip: (kind: "copy" | "cut" | "paste", e: React.ClipboardEvent) => void;
  onFill: (src: Rect, dest: Rect) => void;
  /** A double-click on the fill handle: fill down as far as the data beside the block goes (Excel's). */
  onFillEnd?: () => void;
  onResize: (axis: "col" | "row", index: number, px: number | null) => void;
  onMenu: (e: React.MouseEvent, h: Hit) => void;
  onFilter: (col: number, at: { x: number; y: number }, table?: number) => void;
  onNearEnd: (axis: "row" | "col") => void;
  /** ⌘ / Ctrl + click on a cell: true when it followed a link there (the click then doesn't select). */
  onFollow?: (r: number, c: number) => boolean;
};

// ── Colour that stays readable on either theme ───────────
const rgb = (hex: string): [number, number, number] => { const h = hex.replace("#", ""), x = h.length === 3 ? h.replace(/./g, "$&$&") : h; return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16) || 0) as [number, number, number]; };
const lum = ([r, g, b]: [number, number, number]) => { const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const contrast = (a: string, b: string) => { const x = lum(rgb(a)), y = lum(rgb(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const inkCache = new Map<string, string>();
/** A text colour someone picked on a white sheet, shifted lighter or darker when it would vanish into this theme's background. */
export function readable(color: string, bg: string): string {
  const key = `${color}|${bg}`;
  let out = inkCache.get(key);
  if (out) return out;
  out = color;
  if (contrast(color, bg) < 3) {
    const [r, g, b] = rgb(color), dark = lum(rgb(bg)) < 0.4;
    for (let t = 0.15; t <= 1 && contrast(out, bg) < 4.5; t += 0.15) out = `#${[r, g, b].map((v) => Math.round(dark ? v + (255 - v) * t : v * (1 - t)).toString(16).padStart(2, "0")).join("")}`;
  }
  if (inkCache.size > 500) inkCache.clear();
  inkCache.set(key, out);
  return out;
}
const onFill = (fill: string) => (lum(rgb(fill)) > 0.4 ? "#15181c" : "#f4f1ea");
function themeBg(): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--bg-1").trim();
  if (/^#[0-9a-f]{3,8}$/i.test(raw)) return raw.length === 4 ? raw : raw.slice(0, 7);
  const m = /(\d+)\D+(\d+)\D+(\d+)/.exec(raw);
  return m ? `#${m.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, "0")).join("")}` : "#15181c";
}
export function useThemeBg(): string {
  const [bg, setBg] = useState(themeBg);
  useEffect(() => {
    const mo = new MutationObserver(() => setBg(themeBg()));
    mo.observe(document.documentElement, { attributes: true });
    return () => mo.disconnect();
  }, []);
  return bg;
}

// ── Measuring text ───────────────────────────────────────
let ctx: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();
export function textWidth(text: string, font: string): number {
  const key = `${font}|${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    if (ctx === undefined) ctx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (ctx) { ctx.font = font; w = ctx.measureText(text).width; } else w = text.length * 7;
    if (widths.size > 5000) widths.clear();
    widths.set(key, w);
  }
  return w;
}
/** A size in points as the grid draws it (11 points is the grid's 13 px); unset, the workbook's own (BaseFont). */
export const fontPx = (s: Style, base: BaseFont = BASE_FONT) => gridPx(s.size ?? base.size);
/** The families the grid draws in the OS's own face (the defaults of Excel's last versions). */
const OS_FACE = new Set(["calibri", "aptos narrow"]);
/** A cell's font family: its own or the workbook's (Georgia, Arial, Courier New… when this computer has it), else the
 *  OS's (Calibri and Aptos Narrow are drawn in the OS's face, as every default cell is). */
export const familyOf = (s: Style, base: BaseFont = BASE_FONT) => { const f = s.font ?? base.name; return f && !OS_FACE.has(f.toLowerCase()) && /^[\p{L}\p{N} .&'()_-]{1,40}$/u.test(f) ? `"${f.replace(/"/g, "")}", ` : ""; };
export const fontOf = (s: Style, base: BaseFont = BASE_FONT) => `${s.i ? "italic " : ""}${s.b ? 700 : 400} ${fontPx(s, base)}px ${familyOf(s, base)}Barlow, system-ui, sans-serif`;
/** A rich-text run's font, to measure it by (its own look, else its cell's). */
const runFont = (l: RunLook | undefined, st: Style, base?: BaseFont) => fontOf({ b: (l ? l.b : st.b) as 1 | undefined, i: (l ? l.i : st.i) as 1 | undefined, size: (l?.size ?? st.size ?? base?.size ?? 11) * (l?.va ? 0.7 : 1), font: l?.font ?? st.font }, base);
/** A rich-text run's look over its cell's: its own font in full (a flag it doesn't set is off), size, family and colour
 *  falling back to the cell's; "auto" is the automatic colour. Super- and subscripts drawn smaller, as Excel does.
 *  A colour rule's font goes onto a run only where the run doesn't differ from the cell's own font (Excel's PDF: a
 *  rule's green and italic reached every run but one whose colour was its own). */
function runCss(l: RunLook | undefined, st: Style, own: Style, p: Paint | null, deco: string | undefined, bg: string, base?: BaseFont): CSSProperties | undefined {
  if (!l) return deco ? { textDecoration: deco } : undefined;
  const px = fontPx({ size: l.size ?? st.size }, base), fam = familyOf({ font: l.font ?? st.font }, base);
  const flag = (k: "b" | "i" | "u" | "x") => (p?.[k] && !!l[k] === !!own[k] ? 1 : l[k]);
  const own0 = l.color === "auto" ? undefined : l.color, follows = l.color !== undefined && (own0 ?? "").toUpperCase() === (own.color ?? "").toUpperCase();
  const lc = p?.color && follows ? p.color : l.color;
  const color = lc === undefined ? undefined : lc !== "auto" ? (st.fill ? lc : readable(lc, bg)) : st.fill ? onFill(st.fill) : "var(--text)";
  const u = flag("u"), x = flag("x");
  return {
    fontWeight: flag("b") ? 700 : 400, fontStyle: flag("i") ? "italic" : "normal", textDecoration: `${u ? "underline" : ""} ${x ? "line-through" : ""}`.trim() || "none",
    fontSize: l.va ? Math.round(px * 0.7) : px, ...(l.va ? { verticalAlign: l.va === "sup" ? "super" : "sub", lineHeight: 1 } : {}), fontFamily: `${fam}var(--ui)`, ...(color ? { color } : {}),
  };
}
/** What a cell shows: numbers that don't fit lose decimals (unformatted ones) or become ####, like Excel. */
export function display(cell: Cell, style: Style, width: number, d1904 = false, base?: BaseFont): { text: string; color?: string; fill?: { at: number; ch: string } } {
  const f = formatValue(cell.v, style.nf, d1904);
  if (typeof cell.v !== "number" || cell.e || style.wrap) return f;
  const font = fontOf(style, base), room = width - 10;
  if (f.text.length * 4 < room || textWidth(f.text, font) <= room) return f;
  if (!style.nf) for (let p = 9; p >= 1; p--) { const t = general(Number(cell.v.toPrecision(p))); if (t.length < f.text.length && textWidth(t, font) <= room) return { text: t }; }
  return { text: "#".repeat(Math.max(1, Math.floor(room / Math.max(1, textWidth("#", font))))) };
}

// ── One pane of cells ────────────────────────────────────
const LINE: Record<Side["s"], string> = { thin: "1px solid", medium: "2px solid", thick: "3px solid", dashed: "1px dashed", dotted: "1px dotted", double: "3px double", hair: "1px dotted" };
type PaneProps = { styles: StyleTable; sh: Sheet; X: Axis; Y: Axis; r0: number; r1: number; c0: number; c1: number; hw: number; bg: string; filter: boolean; onFilter: Props["onFilter"]; paint?: Props["paint"]; tlook?: Props["tlook"]; runs?: Props["runs"]; sparks?: Props["sparks"]; d1904?: boolean };
const Pane = memo(function Pane({ styles, sh, X, Y, r0, r1, c0, c1, hw, bg, filter, onFilter, paint, tlook, runs, sparks, d1904 }: PaneProps) {
  if (r1 < r0 || c1 < c0) return null;
  const out: ReactNode[] = [];
  const left = hw + posOf(X, c0), top = HH + posOf(Y, r0), width = posOf(X, c1 + 1) - posOf(X, c0), height = posOf(Y, r1 + 1) - posOf(Y, r0);
  for (let r = r0; r <= r1; r++) if (sizeOf(Y, r) > 0) out.push(<i key={`h${r}`} className="sh-line" style={{ left, top: HH + posOf(Y, r + 1) - 1, width, height: 1 }} />);
  for (let c = c0; c <= c1; c++) out.push(<i key={`v${c}`} className="sh-line" style={{ left: hw + posOf(X, c + 1) - 1, top, width: 1, height }} />);
  const draw = (r: number, c: number, stored: Cell | undefined, m: Rect | undefined) => {
    // a conditional format can paint a cell that holds nothing (a blank-cells rule), so a covered empty cell is drawn too
    // a table's look sits under the cell's own format, and fills the table's empty cells too
    const tl = tlook ? tlook(r, c) : null;
    const p = paint && (stored || covered(sh, r, c)) ? paint(r, c) : null, cell = stored ?? (p || tl ? { v: null } : undefined);
    if (!cell) return;
    const own0: Style = cell.s ? styles.list[cell.s] ?? {} : {}, own: Style = tl ? { ...tl, ...own0 } : own0;
    const st: Style = p ? { ...own, ...(p.fill ? { fill: p.fill } : {}), ...(p.color ? { color: p.color } : {}), ...(p.b ? { b: 1 } : {}), ...(p.i ? { i: 1 } : {}), ...(p.u ? { u: 1 } : {}), ...(p.x ? { x: 1 } : {}) } : own;
    if (cell.v === null && !st.fill && !m && !(st.bt || st.br || st.bb || st.bl)) return;
    const x = hw + posOf(X, c), y = HH + posOf(Y, r);
    const w = m ? posOf(X, Math.min(m.c2, X.n - 1) + 1) - posOf(X, c) : sizeOf(X, c), h = m ? posOf(Y, Math.min(m.r2, Y.n - 1) + 1) - posOf(Y, r) : sizeOf(Y, r);
    if (h <= 0 || w <= 0) return;
    const d = cell.v === null || p?.hide ? { text: "" } : display(cell, st, w, d1904, styles.base);
    const isText = typeof cell.v === "string" && !cell.e;
    const align = st.ah ?? (typeof cell.v === "number" ? "right" : isText ? "left" : "center");
    let over = 0; // text runs on over the empty cells to its right, until one that isn't
    if (isText && !st.wrap && !m && align === "left" && d.text.length * 5 > w - 10) {
      over = w;
      for (let cc = c + 1; cc < X.n && cc <= c + 40 && over < 1600; cc++) {
        const next = getCell(sh, r, cc);
        if ((next && (next.v !== null || (next.s && styles.list[next.s]?.fill))) || mergeAt(sh, r, cc)) break;
        over += sizeOf(X, cc);
      }
      if (over === w) over = 0;
    }
    const fg = st.fill ? st.color ?? d.color ?? onFill(st.fill) : st.color || d.color ? readable((st.color ?? d.color)!, bg) : undefined;
    const css: CSSProperties = { left: x, top: y, width: w, height: h, justifyContent: align === "right" ? "flex-end" : align === "center" ? "center" : "flex-start", alignItems: st.av === "top" ? "flex-start" : st.av === "middle" ? "center" : "flex-end" };
    if (st.fill) css.background = st.fill; else if (m) css.background = "var(--bg-1)";
    if (fg) css.color = fg;
    if (st.b) css.fontWeight = 700;
    if (st.i) css.fontStyle = "italic";
    const deco = st.u || st.x ? `${st.u ? "underline" : ""} ${st.x ? "line-through" : ""}`.trim() : undefined;
    // rich text: each run its own font; a run without one takes the cell's (an underline can't be taken off a child,
    // so with runs it goes on the runs, not the cell)
    const rr = runs && isText && d.text === cell.v && !p?.hide ? runs(cell) : null;
    if (deco && !rr) css.textDecoration = deco;
    const px = fontPx(st, styles.base), fam = familyOf(st, styles.base);
    if (px !== 13) css.fontSize = px;
    if (fam) css.fontFamily = `${fam}var(--ui)`;
    if (st.ind) { if (align === "right") css.paddingRight = 5 + st.ind * 9; else css.paddingLeft = 5 + st.ind * 9; } // an indent level is about three characters
    const bar = p?.bar;
    if (cell.v !== null || st.fill || m || bar || p?.icon) out.push(
      <div key={`c${r}:${c}`} className={`sh-cell${st.wrap ? " wrap" : ""}${over ? " over" : ""}${cell.e ? " err" : ""}`} style={css}>
        {bar && <i className="sh-cf-bar" style={{ left: `calc(2px + ${bar.from} * (100% - 4px))`, width: `calc(${bar.to - bar.from} * (100% - 4px))`, background: bar.solid ? bar.color : `linear-gradient(90deg, ${bar.color}, ${bar.color}33)` }} />}
        {bar?.axis !== undefined && bar.axisColor && <i className="sh-cf-axis" style={{ left: `calc(2px + ${bar.axis} * (100% - 4px))`, borderColor: bar.axisColor }} />}
        {p?.icon && <CfIcon set={p.icon.set} i={p.icon.i} n={p.icon.n} />}
        {d.text && (d.fill && !st.wrap ? (
          // a "*" fill (the accounting format's $ at the left, the number at the right): the character repeats between
          <span className="sh-t sh-tfill"><span>{d.text.slice(0, d.fill.at)}</span><i aria-hidden>{d.fill.ch === " " ? "" : d.fill.ch.repeat(200)}</i><span>{d.text.slice(d.fill.at)}</span></span>
        ) : st.wrap ? (
          // wrapped: the lines textlayout.ts lays out (the same lines autofit counts and the PDF prints), run by run
          <span className="sh-t" style={{ textAlign: align }}>{layoutRuns<Run | null>(rr ? rr.map((run) => ({ text: run.t, run })) : [{ text: d.text, run: null }], Math.max(1, w - 10 - (st.ind ?? 0) * 9), true,
            (t, run) => textWidth(t, run ? runFont(run.look, st, styles.base) : fontOf(st, styles.base))).map((line, i) => (
            <span key={i} className="sh-wline">{line.pieces.map((q, k) => q.run ? <span key={k} style={runCss(q.run.look, st, own, p, deco, bg, styles.base)}>{q.text}</span> : q.text)}{line.pieces.length ? null : "\u200b"}</span>
          ))}</span>
        ) : <span className="sh-t" style={over ? { maxWidth: over - 6, alignItems: css.alignItems, ...(st.fill ? { background: "none" } : {}) } : undefined}>{rr ? <span>{rr.map((run, k) => <span key={k} style={runCss(run.look, st, own, p, deco, bg, styles.base)}>{run.t}</span>)}</span> : d.text}</span>)}
      </div>,
    );
    if (st.bt || st.br || st.bb || st.bl) {
      const side = (s?: Side) => (s ? `${LINE[s.s]} ${s.c ? readable(s.c, st.fill ?? bg) : st.fill ? onFill(st.fill) : "var(--text)"}` : undefined);
      out.push(<i key={`b${r}:${c}`} className="sh-bd" style={{ left: x - 1, top: y - 1, width: w + 1, height: h + 1, borderTop: side(st.bt), borderRight: side(st.br), borderBottom: side(st.bb), borderLeft: side(st.bl) }} />);
    }
  };
  for (let r = r0; r <= r1; r++) {
    if (sizeOf(Y, r) <= 0) continue;
    for (let c = c0; c <= c1; c++) { const cell = getCell(sh, r, c), m = sh.merges.length ? mergeAt(sh, r, c) : undefined; if (!m) draw(r, c, cell, undefined); }
  }
  for (const m of sh.merges) { // a merged block is drawn once, from its first cell, wherever that is
    if (m.r2 < r0 || m.r1 > r1 || m.c2 < c0 || m.c1 > c1) continue;
    draw(m.r1, m.c1, getCell(sh, m.r1, m.c1) ?? { v: null }, m);
  }
  // sparklines, drawn over their cells (a line, columns or wins and losses)
  if (sparks) for (const [r, c] of sparks.at) {
    if (r < r0 || r > r1 || c < c0 || c > c1 || sizeOf(X, c) <= 0 || sizeOf(Y, r) <= 0) continue;
    const m = sh.merges.length ? mergeAt(sh, r, c) : undefined;
    const w = m ? posOf(X, Math.min(m.c2, X.n - 1) + 1) - posOf(X, c) : sizeOf(X, c), h = m ? posOf(Y, Math.min(m.r2, Y.n - 1) + 1) - posOf(Y, r) : sizeOf(Y, r);
    const pic = sparks.pic(r, c, w, h);
    if (!pic) continue;
    const cell = getCell(sh, r, c), fill = cell?.s ? styles.list[cell.s]?.fill : undefined, tone = (col: string) => (fill ? col : readable(col, bg));
    out.push(
      <svg key={`k${r}:${c}`} className="sh-spark" style={{ left: hw + posOf(X, c), top: HH + posOf(Y, r) }} width={w} height={h} aria-hidden>
        {pic.lines.map((l, i) => <polyline key={`l${i}`} points={l.pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")} fill="none" stroke={tone(l.color)} strokeWidth={l.w} strokeLinejoin="round" strokeLinecap="round" />)}
        {pic.bars.map((b, i) => <rect key={`b${i}`} x={b.x.toFixed(1)} y={b.y.toFixed(1)} width={b.w.toFixed(1)} height={b.h.toFixed(1)} fill={tone(b.color)} />)}
        {pic.dots.map((d, i) => <path key={`d${i}`} d={`M${d.x.toFixed(1)} ${(d.y - d.r).toFixed(1)}L${(d.x + d.r).toFixed(1)} ${d.y.toFixed(1)}L${d.x.toFixed(1)} ${(d.y + d.r).toFixed(1)}L${(d.x - d.r).toFixed(1)} ${d.y.toFixed(1)}Z`} fill={tone(d.color)} />)}
      </svg>,
    );
  }
  // a note gets a red corner, a comment thread a purple one (as in Excel)
  for (const [list, kind] of [[sh.notes, "note"], [sh.threads, "thread"]] as const) for (const n of list ?? []) {
    if (n.r < r0 || n.r > r1 || n.c < c0 || n.c > c1 || sizeOf(X, n.c) <= 0 || sizeOf(Y, n.r) <= 0) continue;
    const m = mergeAt(sh, n.r, n.c), cr = m ? Math.min(m.c2, X.n - 1) : n.c;
    out.push(<i key={`${kind}${n.r}:${n.c}`} className={`sh-mark ${kind}`} style={{ left: hw + posOf(X, cr + 1) - 7, top: HH + posOf(Y, n.r) }} />);
  }
  // filter buttons: the sheet's own, and each table's on its header row
  const fs = [...(sh.filter ? [{ range: sh.filter.range, cols: sh.filter.cols, table: undefined as number | undefined }] : []), ...(sh.tables ?? []).filter((t) => t.filter && t.header).map((t) => ({ range: t.at, cols: t.filter!, table: t.id as number | undefined }))];
  if (filter) for (const f of fs) if (f.range.r1 >= r0 && f.range.r1 <= r1 && sizeOf(Y, f.range.r1) > 0) for (let c = Math.max(c0, f.range.c1); c <= Math.min(c1, f.range.c2); c++) {
    if (sizeOf(X, c) <= 0) continue;
    const x = hw + posOf(X, c) + sizeOf(X, c) - 19, y = HH + posOf(Y, f.range.r1) + sizeOf(Y, f.range.r1) - 19;
    out.push(<button key={`f${f.table ?? ""}:${c}`} className={`sh-fbtn${f.cols[c] ? " on" : ""}`} style={{ left: x, top: y }} title={f.cols[c] ? "Filtered: change or clear" : "Filter or sort this column"} aria-label={`Filter column ${colName(c)}`}
      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }} onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); onFilter(c, { x: b.left, y: b.bottom + 2 }, f.table); }}><ChevronDown size={11} /></button>);
  }
  return <>{out}</>;
});

// The keyboard's home while no cell is being edited: a hidden field that always holds one selected space, because some
// browsers only send copy / cut when something is selected. What gets typed into it (an accent, an emoji) starts an edit.
const arm = (el: HTMLTextAreaElement) => { el.value = " "; el.select(); };

// ── The grid ─────────────────────────────────────────────
type Win = { r0: number; r1: number; c0: number; c1: number };
export const Grid = forwardRef<GridHandle, Props>(function Grid(p, ref) {
  const { styles, sh, X, Y, sel, edit, readOnly, phone } = p;
  const scroller = useRef<HTMLDivElement>(null), trap = useRef<HTMLTextAreaElement>(null), editor = useRef<HTMLTextAreaElement>(null);
  const bg = useThemeBg();
  const hw = 22 + String(Y.n).length * 8; // row header width
  const fr = Math.min(sh.freeze.rows, Y.n), fc = Math.min(sh.freeze.cols, X.n), FH = posOf(Y, fr), FW = posOf(X, fc);
  const [win, setWin] = useState<Win>({ r0: fr, r1: Math.min(Y.n - 1, fr + 40), c0: fc, c1: Math.min(X.n - 1, fc + 14) });
  const [drag, setDrag] = useState<{ fill?: Rect; guide?: { axis: "col" | "row"; at: number } } | null>(null);
  const [hover, setHover] = useState<Pt | null>(null);
  const hoverTimer = useRef(0);
  const onHover = (e: React.MouseEvent) => {
    if (e.buttons || !p.noteOf) return;
    const h = hit(e), has = h.zone === "cell" && (sh.notes?.some((n) => n.r === h.r && n.c === h.c) || sh.threads?.some((t) => t.r === h.r && t.c === h.c));
    if (has && hover?.r === h.r && hover?.c === h.c) return;
    clearTimeout(hoverTimer.current);
    if (!has) { if (hover) setHover(null); return; }
    hoverTimer.current = window.setTimeout(() => setHover({ r: h.r, c: h.c }), 280);
  };
  const live = useRef(p); live.current = p;

  const measure = () => {
    const el = scroller.current;
    if (!el) return;
    const r0 = Math.max(fr, indexAt(Y, el.scrollTop + FH) - 4), r1 = Math.min(Y.n - 1, indexAt(Y, el.scrollTop + el.clientHeight - HH) + 6);
    const c0 = Math.max(fc, indexAt(X, el.scrollLeft + FW) - 2), c1 = Math.min(X.n - 1, indexAt(X, el.scrollLeft + el.clientWidth - hw) + 3);
    setWin((w) => (w.r0 === r0 && w.r1 === r1 && w.c0 === c0 && w.c1 === c1 ? w : { r0, r1, c0, c1 }));
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4 && el.scrollTop > 0) live.current.onNearEnd("row");
    if (el.scrollLeft + el.clientWidth >= el.scrollWidth - 4 && el.scrollLeft > 0) live.current.onNearEnd("col");
  };
  useLayoutEffect(measure, [X, Y, fr, fc, hw]);
  const remeasure = useRef(measure); remeasure.current = measure;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => remeasure.current());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const reveal = (pt: Pt) => {
    const el = scroller.current;
    if (!el) return;
    const m = mergeAt(sh, pt.r, pt.c), r = Math.min(pt.r, Y.n - 1), c = Math.min(pt.c, X.n - 1);
    if (r >= fr) {
      const y0 = posOf(Y, m ? m.r1 : r), y1 = posOf(Y, Math.min(m ? m.r2 : r, Y.n - 1) + 1), lo = el.scrollTop + FH, hi = el.scrollTop + el.clientHeight - HH;
      if (y0 < lo) el.scrollTop = y0 - FH; else if (y1 > hi) el.scrollTop = Math.min(y0 - FH, y1 - (el.clientHeight - HH));
    }
    if (c >= fc) {
      const x0 = posOf(X, m ? m.c1 : c), x1 = posOf(X, Math.min(m ? m.c2 : c, X.n - 1) + 1), lo = el.scrollLeft + FW, hi = el.scrollLeft + el.clientWidth - hw;
      if (x0 < lo) el.scrollLeft = x0 - FW; else if (x1 > hi) el.scrollLeft = Math.min(x0 - FW, x1 - (el.clientWidth - hw));
    }
  };
  const focus = () => { if (!phone && !readOnly) trap.current?.focus({ preventScroll: true }); };
  useImperativeHandle(ref, () => ({
    focus, reveal,
    pageRows: () => Math.max(1, Math.floor(((scroller.current?.clientHeight ?? 400) - HH - FH) / Y.def) - 1),
    hasFocus: () => document.activeElement === trap.current,
  }));
  // keep the cell the selection reaches in view (not for whole rows / columns, whose far end is the end of the sheet)
  useLayoutEffect(() => { if (!wholeRows(sel.rect) && !wholeCols(sel.rect)) reveal(sel.b); }, [sel.b.r, sel.b.c, sh.id]);
  // the in-cell editor takes the keyboard when editing starts there
  useLayoutEffect(() => {
    if (edit?.at !== "cell") return;
    const el = editor.current;
    if (el && document.activeElement !== el) { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); }
  }, [edit?.at, edit?.r, edit?.c, !!edit]);

  const hit = (e: { clientX: number; clientY: number }): Hit => {
    const el = scroller.current!, b = el.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
    const xx = x - hw, yy = y - HH;
    const c = xx < FW ? indexAt(X, Math.max(0, xx)) : indexAt(X, xx + el.scrollLeft), r = yy < FH ? indexAt(Y, Math.max(0, yy)) : indexAt(Y, yy + el.scrollTop);
    return { zone: x < hw && y < HH ? "corner" : y < HH ? "col" : x < hw ? "row" : "cell", r, c };
  };
  // dragging: follow the mouse, and scroll when it goes past an edge
  const track = (move: (h: Hit) => void, up?: () => void) => {
    let last: MouseEvent | null = null;
    const edge = () => {
      const el = scroller.current;
      if (!el || !last) return;
      const b = el.getBoundingClientRect();
      let moved = false;
      if (last.clientY > b.top + el.clientHeight - 6) { el.scrollTop += 24; moved = true; } else if (last.clientY < b.top + HH + FH + 2 && el.scrollTop > 0) { el.scrollTop -= 24; moved = true; }
      if (last.clientX > b.left + el.clientWidth - 6) { el.scrollLeft += 40; moved = true; } else if (last.clientX < b.left + hw + FW + 2 && el.scrollLeft > 0) { el.scrollLeft -= 40; moved = true; }
      if (moved) move(hit(last));
    };
    const onMove = (e: MouseEvent) => { last = e; move(hit(e)); };
    const timer = window.setInterval(edge, 60);
    const onUp = () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); clearInterval(timer); up?.(); };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || (e.target as Element).closest(".sh-editor, .sh-fbtn, .sh-grip, .sh-handle, .sh-dv-at")) return;
    const el = scroller.current!, b = el.getBoundingClientRect();
    if (e.clientX - b.left >= el.clientWidth || e.clientY - b.top >= el.clientHeight) return; // the scrollbars
    e.preventDefault(); // focus stays where we put it
    const h = hit(e), at: Pt = { r: h.r, c: h.c };
    if (h.zone === "cell" && edit && p.onPoint(at, at)) { track((m) => live.current.onPoint(at, { r: m.r, c: m.c })); return; }
    if (h.zone === "cell" && !edit && (e.metaKey || e.ctrlKey) && p.onFollow?.(h.r, h.c)) return;
    if (edit) p.onCommit();
    focus();
    if (p.itemSel != null) p.onItem?.(null);
    const ended = () => live.current.onSelEnd?.();
    if (h.zone === "corner") { p.onSel(select(sh, { r: 0, c: 0 }, { r: MAX_ROWS - 1, c: MAX_COLS - 1 })); track(() => {}, ended); return; }
    if (h.zone === "col") {
      const a = e.shiftKey ? sel.a.c : h.c;
      p.onSel(select(sh, { r: 0, c: a }, { r: MAX_ROWS - 1, c: h.c }));
      track((m) => live.current.onSel(select(sh, { r: 0, c: a }, { r: MAX_ROWS - 1, c: m.c })), ended);
    } else if (h.zone === "row") {
      const a = e.shiftKey ? sel.a.r : h.r;
      p.onSel(select(sh, { r: a, c: 0 }, { r: h.r, c: MAX_COLS - 1 }));
      track((m) => live.current.onSel(select(sh, { r: a, c: 0 }, { r: m.r, c: MAX_COLS - 1 })), ended);
    } else {
      const a = e.shiftKey ? sel.a : at;
      p.onSel(select(sh, a, at));
      track((m) => { const cur = live.current.sel; if (cur.b.r !== m.r || cur.b.c !== m.c) live.current.onSel(select(sh, a, { r: m.r, c: m.c })); }, ended);
    }
  };
  const startFill = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    const src = sel.rect;
    let dest: Rect | null = null;
    track((m) => {
      const dr = m.r > src.r2 ? m.r - src.r2 : m.r < src.r1 ? src.r1 - m.r : 0, dc = m.c > src.c2 ? m.c - src.c2 : m.c < src.c1 ? src.c1 - m.c : 0;
      dest = !dr && !dc ? null : dr >= dc ? { ...src, r1: Math.min(src.r1, m.r), r2: Math.max(src.r2, m.r) } : { ...src, c1: Math.min(src.c1, m.c), c2: Math.max(src.c2, m.c) };
      setDrag(dest ? { fill: dest } : null);
    }, () => { setDrag(null); if (dest) live.current.onFill(src, dest); });
  };
  const startResize = (e: React.MouseEvent, axis: "col" | "row", index: number) => {
    e.preventDefault(); e.stopPropagation();
    if (edit) p.onCommit();
    const from = axis === "col" ? e.clientX : e.clientY, size = sizeOf(axis === "col" ? X : Y, index), edge = (axis === "col" ? hw + posOf(X, index) : HH + posOf(Y, index)) + size;
    let next = size;
    const onMove = (m: MouseEvent) => { next = Math.max(axis === "col" ? 16 : 12, size + (axis === "col" ? m.clientX : m.clientY) - from); setDrag({ guide: { axis, at: edge + next - size } }); };
    const onUp = () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); setDrag(null); if (next !== size) live.current.onResize(axis, index, next); };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // what sits on top of the cells in one pane: the selection, marks, the editor
  const paneOf = (r: number, c: number) => (r < fr ? (c < fc ? "corner" : "top") : c < fc ? "left" : "body");
  const clip = (q: Rect, r0: number, r1: number, c0: number, c1: number) => {
    const a = { r1: Math.max(q.r1, r0), c1: Math.max(q.c1, c0), r2: Math.min(q.r2, r1, Y.n - 1), c2: Math.min(q.c2, c1, X.n - 1) };
    if (a.r2 < a.r1 || a.c2 < a.c1) return null;
    const box = { left: hw + posOf(X, a.c1), top: HH + posOf(Y, a.r1), width: posOf(X, a.c2 + 1) - posOf(X, a.c1), height: posOf(Y, a.r2 + 1) - posOf(Y, a.r1) };
    return { box, open: `${a.r1 > q.r1 ? " nt" : ""}${a.r2 < q.r2 ? " nb" : ""}${a.c1 > q.c1 ? " nl" : ""}${a.c2 < q.c2 ? " nr" : ""}`, a };
  };
  const am = mergeAt(sh, sel.a.r, sel.a.c), active: Rect = am ?? { r1: sel.a.r, c1: sel.a.c, r2: sel.a.r, c2: sel.a.c };
  const single = sel.rect.r1 === active.r1 && sel.rect.r2 === active.r2 && sel.rect.c1 === active.c1 && sel.rect.c2 === active.c2;
  const overlay = (name: string, r0: number, r1: number, c0: number, c1: number) => {
    const out: ReactNode[] = [];
    if (!readOnly) {
      const s = single ? null : clip(sel.rect, r0, r1, c0, c1), a = clip(active, r0, r1, c0, c1);
      if (s) out.push(<i key="sel" className={`sh-sel${s.open}`} style={s.box} />);
      if (a && a.box.height > 0 && a.box.width > 0) out.push(<i key="act" className={`sh-act${a.open}`} style={a.box} />);
      const corner = clip(sel.rect, r0, r1, c0, c1);
      if (!phone && !edit && corner && corner.a.r2 === Math.min(sel.rect.r2, Y.n - 1) && corner.a.c2 === Math.min(sel.rect.c2, X.n - 1) && !wholeRows(sel.rect) && !wholeCols(sel.rect))
        out.push(<i key="handle" className="sh-handle" style={{ left: corner.box.left + corner.box.width - 5, top: corner.box.top + corner.box.height - 5 }} onMouseDown={startFill} onDoubleClick={(e) => { e.stopPropagation(); p.onFillEnd?.(); }} title="Drag to fill. Double-click to fill down as far as the data beside it goes" />);
    }
    for (const [i, mk] of p.marks.entries()) { const q = clip(mk.rect, r0, r1, c0, c1); if (q) out.push(<i key={`m${i}`} className={`sh-${mk.kind}${q.open}`} style={q.box} />); }
    if (drag?.fill) { const q = clip(drag.fill, r0, r1, c0, c1); if (q) out.push(<i key="fill" className={`sh-ants${q.open}`} style={q.box} />); }
    if (hover && !edit && paneOf(hover.r, hover.c) === name && p.noteOf) {
      const n = p.noteOf(hover.r, hover.c), m = mergeAt(sh, hover.r, hover.c), cr = m ? m.c2 : hover.c;
      if (n) out.push(<div key="note" className="sh-note-pop" style={{ left: hw + posOf(X, Math.min(cr, X.n - 1) + 1) + 6, top: HH + posOf(Y, hover.r) }} role="tooltip"><b>{n.title}</b><span>{n.text}</span></div>);
    }
    if (!readOnly && !edit && paneOf(sel.a.r, sel.a.c) === name) {
      const a = clip(active, r0, r1, c0, c1);
      if (a && p.listArrow) out.push(<IconButton key="dv" className="sh-dv-at" style={{ left: a.box.left + a.box.width, top: a.box.top, height: a.box.height }} label="Pick from the list" title="Pick from the list (Alt+Down)"
        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }} onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); p.onList?.({ x: b.right - 200, y: b.bottom + 2 }); }} icon={<ChevronDown size={12} />} />);
      if (a && p.hint && (p.hint.title || p.hint.text)) out.push(<div key="hint" className="sh-dv-hint" style={{ left: a.box.left + Math.min(24, a.box.width / 2), top: a.box.top + a.box.height + 4 }} role="note">{p.hint.title && <b>{p.hint.title}</b>}{p.hint.text && <span>{p.hint.text}</span>}</div>);
    }
    if (edit && !phone && paneOf(edit.r, edit.c) === name) {
      const m = mergeAt(sh, edit.r, edit.c), x = hw + posOf(X, edit.c), y = HH + posOf(Y, edit.r);
      const w = m ? posOf(X, m.c2 + 1) - posOf(X, m.c1) : sizeOf(X, edit.c), h = m ? posOf(Y, m.r2 + 1) - posOf(Y, m.r1) : sizeOf(Y, edit.r);
      const lines = edit.text.split("\n"), wide = maxOf(lines.map((l) => textWidth(l, "400 13px Barlow, system-ui, sans-serif"))) + 18;
      out.push(<textarea key="edit" ref={editor} className="sh-editor" style={{ left: x - 1, top: y - 1, width: Math.max(w + 1, Math.min(wide, 640)), height: Math.max(h + 1, lines.length * 17 + 7) }} value={edit.text} spellCheck={false} wrap="off" rows={1}
        aria-label="Cell contents" tabIndex={-1}
        onChange={(e) => p.onEditText(e.target.value, e.target.selectionStart ?? e.target.value.length)} onKeyDown={p.onEditKey} onSelect={(e) => p.onEditCaret?.(e.currentTarget.selectionStart ?? 0)}
        onFocus={() => p.onEditAt("cell")} />);
    }
    return out;
  };

  // charts, pictures and shapes: drawn where their anchors say; the picked one can be dragged and sized
  const [moving, setMoving] = useState<{ id: number; box: Box } | null>(null);
  const items = () => {
    const list = sh.drawing?.items;
    if (!list?.length || !p.renderItem) return null;
    const top = posOf(Y, win.r0) - 2000, bottom = posOf(Y, Math.min(win.r1 + 1, Y.n)) + 2000;
    return list.map((it) => {
      const b = moving?.id === it.id ? moving.box : boxOf(it.anchor, X, Y);
      if (b.y + b.h < top || b.y > bottom || b.w <= 0 || b.h <= 0) return null;
      const picked = p.itemSel === it.id, movable = it.k !== "other" || isShapeXml(it.raw); // a shape moves and sizes like a picture; a control stays
      return (
        <div key={it.id} className={`sh-item${picked ? " on" : ""}${it.k === "other" ? " other" : ""}`} style={{ left: hw + b.x, top: HH + b.y, width: b.w, height: b.h }}
          onMouseDown={(e) => { if (readOnly || e.button !== 0) return; e.preventDefault(); e.stopPropagation(); if (edit) p.onCommit(); focus(); p.onItem?.(it.id); if (movable) dragItem(e, it.id, b, "move"); }}
          onDoubleClick={(e) => { e.stopPropagation(); if (!readOnly) p.onItemOpen?.(it.id); }}
          onContextMenu={(e) => { e.stopPropagation(); e.preventDefault(); if (readOnly) return; p.onItem?.(it.id); p.onItemMenu?.(e, it.id); }}>
          {p.renderItem!(it, Math.round(b.w), Math.round(b.h))}
          {picked && !readOnly && movable && (["nw", "ne", "sw", "se"] as const).map((k) => <i key={k} className={`sh-item-h ${k}`} onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); dragItem(e, it.id, b, k); }} />)}
        </div>
      );
    });
  };
  const dragItem = (e: React.MouseEvent, id: number, b0: Box, how: "move" | "nw" | "ne" | "sw" | "se") => {
    const x0 = e.clientX, y0 = e.clientY;
    let last = b0;
    const onMove = (m: MouseEvent) => {
      const dx = m.clientX - x0, dy = m.clientY - y0;
      if (how === "move") last = { ...b0, x: Math.max(0, b0.x + dx), y: Math.max(0, b0.y + dy) };
      else {
        const left = how === "nw" || how === "sw", up = how === "nw" || how === "ne";
        const w = Math.max(24, b0.w + (left ? -dx : dx)), h = Math.max(24, b0.h + (up ? -dy : dy));
        last = { x: left ? b0.x + b0.w - w : b0.x, y: up ? b0.y + b0.h - h : b0.y, w, h };
      }
      setMoving({ id, box: last });
    };
    const onUp = () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); setMoving(null); if (last !== b0) live.current.onItemBox?.(id, last); };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const heads = (c0: number, c1: number) => {
    const out: ReactNode[] = [], all = wholeCols(sel.rect);
    for (let c = c0; c <= c1; c++) {
      const on = !readOnly && c >= sel.rect.c1 && c <= sel.rect.c2, w = sizeOf(X, c), gap = c > 0 && sizeOf(X, c - 1) === 0;
      if (w <= 0) continue;
      out.push(<div key={c} className={`sh-ch${on ? (all ? " all" : " on") : ""}${gap ? " gap" : ""}`} style={{ left: hw + posOf(X, c), width: w }}>
        {colName(c)}{!readOnly && !phone && <i className="sh-grip c" onMouseDown={(e) => startResize(e, "col", c)} onDoubleClick={(e) => { e.stopPropagation(); p.onResize("col", c, null); }} title="Drag to resize. Double-click to fit" />}
      </div>);
    }
    return out;
  };
  const sides = (r0: number, r1: number) => {
    const out: ReactNode[] = [], all = wholeRows(sel.rect);
    for (let r = r0; r <= r1; r++) {
      const h = sizeOf(Y, r);
      if (h <= 0) continue;
      const on = !readOnly && r >= sel.rect.r1 && r <= sel.rect.r2, gap = r > 0 && sizeOf(Y, r - 1) === 0;
      out.push(<div key={r} className={`sh-rh${on ? (all ? " all" : " on") : ""}${gap ? " gap" : ""}`} style={{ top: HH + posOf(Y, r), height: h, width: hw }}>
        {r + 1}{!readOnly && !phone && <i className="sh-grip r" onMouseDown={(e) => startResize(e, "row", r)} onDoubleClick={(e) => { e.stopPropagation(); p.onResize("row", r, null); }} />}
      </div>);
    }
    return out;
  };

  const W = hw + X.total + 60, H = HH + Y.total + 60;
  const pane = { styles, sh, X, Y, hw, bg, filter: !readOnly, onFilter: p.onFilter, paint: p.paint, tlook: p.tlook, runs: p.runs, sparks: p.sparks, d1904: p.d1904 };
  return (
    <div className={`sh-scroll${readOnly ? " ro" : ""}`} ref={scroller} onScroll={measure} onMouseDown={onMouseDown} onMouseMove={onHover} onMouseLeave={() => { clearTimeout(hoverTimer.current); setHover(null); }}
      onDoubleClick={(e) => { if (readOnly || (e.target as Element).closest(".sh-editor, .sh-grip, .sh-fbtn, .sh-handle")) return; const h = hit(e); if (h.zone === "cell") p.onOpen(h, phone ? "bar" : "cell"); }}
      onContextMenu={(e) => { if ((e.target as Element).closest(".sh-editor")) return; p.onMenu(e, hit(e)); }}>
      <div className="sh-sizer" style={{ width: W, height: H }}>
        <div className="sh-layer corner">
          <div className="sh-back" style={{ width: hw + FW, height: HH + FH }} />
          <Pane {...pane} r0={0} r1={fr - 1} c0={0} c1={fc - 1} />
          {overlay("corner", 0, fr - 1, 0, fc - 1)}
          <div className="sh-head" style={{ width: hw + FW, height: HH }} />
          {heads(0, fc - 1)}
          <div className="sh-side" style={{ width: hw, height: HH + FH }} />
          {sides(0, fr - 1)}
          <div className="sh-corner" style={{ width: hw, height: HH }} title="Select everything" />
          {fr > 0 && <i className="sh-frz h" style={{ top: HH + FH - 1, width: hw + FW }} />}
          {fc > 0 && <i className="sh-frz v" style={{ left: hw + FW - 1, height: HH + FH }} />}
        </div>
        <div className="sh-layer top">
          <div className="sh-back" style={{ width: W, height: HH + FH }} />
          <Pane {...pane} r0={0} r1={fr - 1} c0={win.c0} c1={win.c1} />
          {overlay("top", 0, fr - 1, fc, X.n - 1)}
          <div className="sh-head" style={{ width: W, height: HH }} />
          {heads(win.c0, win.c1)}
          {fr > 0 && <i className="sh-frz h" style={{ top: HH + FH - 1, width: W }} />}
        </div>
        <div className="sh-layer left">
          <div className="sh-back" style={{ width: hw + FW, height: H }} />
          <Pane {...pane} r0={win.r0} r1={win.r1} c0={0} c1={fc - 1} />
          {overlay("left", fr, Y.n - 1, 0, fc - 1)}
          <div className="sh-side" style={{ width: hw, height: H }} />
          {sides(win.r0, win.r1)}
          {fc > 0 && <i className="sh-frz v" style={{ left: hw + FW - 1, height: H }} />}
        </div>
        <div className="sh-body">
          <Pane {...pane} r0={win.r0} r1={win.r1} c0={win.c0} c1={win.c1} />
          {overlay("body", fr, Y.n - 1, fc, X.n - 1)}
          {items()}
        </div>
        {drag?.guide && <i className={`sh-guide ${drag.guide.axis}`} style={drag.guide.axis === "col" ? { left: drag.guide.at, height: H } : { top: drag.guide.at, width: W }} />}
        {!readOnly && <textarea ref={trap} className="sh-trap" aria-label="Spreadsheet grid" tabIndex={phone ? -1 : 0} autoCapitalize="off" autoCorrect="off" spellCheck={false}
          onKeyDown={p.onKey} onCopy={(e) => p.onClip("copy", e)} onCut={(e) => p.onClip("cut", e)} onPaste={(e) => p.onClip("paste", e)}
          defaultValue=" " onFocus={(e) => arm(e.currentTarget)}
          onInput={(e) => { if ((e.nativeEvent as InputEvent).isComposing) return; const v = e.currentTarget.value; arm(e.currentTarget); if (v.trim()) p.onType(v.trim()); }}
          onCompositionEnd={(e) => { const v = e.currentTarget.value; arm(e.currentTarget); if (v.trim()) p.onType(v.trim()); }} />}
      </div>
    </div>
  );
});
