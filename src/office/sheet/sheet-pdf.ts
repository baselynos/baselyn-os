// A sheet (or several) as a PDF, the way Excel prints it: the pages print-layout.ts lays out, each cell drawn by the
// grid's own rules (its format's text, numbers shortened or #### when they don't fit, text running over the empty
// cells to its right, alignment, indent, wrapping, fills, borders, bold / italic / underline / strike, colours, merged
// blocks, a table's look under the cell's own and conditional formatting's colours and data bars over it, rich text run
// by run), pictures where they're anchored, shapes and text boxes (their outlines and words, as the grid draws them),
// charts when the caller can draw them (`art`: the editor hands over ChartView's SVG, drawn as lines and words),
// gridlines and row and column headings when they're asked for, and the header and footer with Excel's codes (&P, &N,
// &D, &T, &F, &A, a size like &12, bold and italic; the other codes, fonts and colours, left out). No DOM.
// Words are laid out with Excel for Mac's widths (whole points a character, print-layout.ts textPt) and drawn in the
// PDF's built-in Helvetica, Times or Courier squeezed or stretched a little to those widths, so they sit where Excel's
// do (held to Excel's own PDFs: test/office-sheet-print-pdf.test.ts). Known limits: characters outside Western
// European print as "?" (counted: `missing`); icon sets and chart sheets aren't drawn.
// Built from ECMA-376 Part 1 §18.3.1.46 (headerFooter and its codes), §18.8 (styles as styles.ts reads them) and
// ISO 32000-1 (pages, the standard 14 fonts, §9.3.4 horizontal scaling, §8.5.4 clipping), with @cantoo/pdf-lib.
import { LineCapStyle, PDFDocument, StandardFonts, clip, concatTransformationMatrix, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb, setCharacterSqueeze, type PDFFont, type PDFImage, type PDFPage } from "@cantoo/pdf-lib";
import { baseFont, colName, d1904, getCell, mergeAt, type Book, type Cell, type Side, type Style } from "./model.ts";
import { formatValue, general } from "./format.ts";
import { covered, painter, type Paint } from "./cf.ts";
import { tableLook } from "./table-ops.ts";
import { cellRuns, type Run } from "./rich.ts";
import { hfParts } from "./print.ts";
import { CHART_FONT, layoutPages, printSizes, ptOf, textPt, type Page, type Sizes } from "./print-layout.ts";
import { layoutRuns } from "./textlayout.ts";
import { sparkDrawer } from "./spark.ts";
import type { Item } from "./drawing.ts";
import { geomPath, isLine, shapesIn, type ShapeView } from "./shape.ts";
import { OFFICE_THEME } from "./styles.ts";

const SERIF = /times|cambria|georgia|garamond|palatino|book antiqua|serif/i, MONO = /courier|consolas|menlo|monaco|mono/i;
const FACES = {
  sans: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  serif: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  mono: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
} as const;
const SWAP: Record<string, string> = { "−": "-", " ": " ", " ": " ", " ": " ", " ": " " };
const BLACK = rgb(0, 0, 0);
type Colour = ReturnType<typeof rgb>;
const hex = (c: string | undefined, d: Colour = BLACK): Colour => {
  const m = c ? /^#?([0-9a-f]{6})$/i.exec(c) : null;
  return m ? rgb(parseInt(m[1].slice(0, 2), 16) / 255, parseInt(m[1].slice(2, 4), 16) / 255, parseInt(m[1].slice(4, 6), 16) / 255) : d;
};
const LINE_W: Record<Side["s"], number> = { hair: 0.25, thin: 0.5, dotted: 0.5, dashed: 0.5, medium: 1, thick: 1.5, double: 0.5 };
// a cell's words sit as far in from its edges as Excel for Mac prints them: 2.5 points in from either side, the
// baseline a quarter of the size up from the bottom (bottom-aligned), the first line's top a point down (top-aligned);
// an indent level is three digits
const PAD_X = 2.5, PAD_T = 1, DESC = 0.25, INDENT = 9;

export type SheetPdf = { bytes: Uint8Array; pages: number; missing: number; skipped: number };
export type PdfOptions = {
  /** The workbook's name, for &F. */
  file?: string;
  /** When the header and footer's &D and &T are. */
  now?: Date;
  /** A chart drawn `w` × `h` points by whoever can draw it (the editor): SVG markup, or a PNG; null: not drawn. */
  art?: (si: number, item: Item, w: number, h: number) => Promise<string | Uint8Array | null>;
};
type Fonts = (family: string | undefined, b: boolean, i: boolean) => Promise<PDFFont>;

/** The sheets `sheets` (indices into book.sheets) as one PDF, each on its pages, one after another. */
export async function sheetPdf(book: Book, sheets: readonly number[], opts: PdfOptions = {}): Promise<SheetPdf> {
  const doc = await PDFDocument.create(), fonts = new Map<string, PDFFont>(), sets = new Map<PDFFont, Set<number>>();
  doc.setProducer("Baselyn OS"); doc.setCreator("Baselyn OS");
  if (opts.file) doc.setTitle(opts.file.replace(/\.[^.]+$/, ""));
  const base = baseFont(book), now = opts.now ?? new Date(), file = opts.file ?? "Workbook";
  let missing = 0, skipped = 0;
  const font: Fonts = async (family, b, i) => {
    const f = family ?? base.name, kind = MONO.test(f) ? "mono" : SERIF.test(f) ? "serif" : "sans", k = `${kind}${b ? 1 : 0}${i ? 1 : 0}`;
    let x = fonts.get(k);
    if (!x) { x = await doc.embedFont(FACES[kind][(b ? 1 : 0) + (i ? 2 : 0)]); fonts.set(k, x); }
    return x;
  };
  // what the font can't write becomes its nearest plain letter (é stays é; ő is o), else "?"
  const safe = (text: string, f: PDFFont) => {
    let set = sets.get(f);
    if (!set) sets.set(f, (set = new Set(f.getCharacterSet())));
    let out = "";
    for (const ch of text) {
      if (set.has(ch.codePointAt(0)!)) { out += ch; continue; }
      if (ch === "\n") { out += ch; continue; } // (a line break typed in the cell stays one: textlayout.ts starts a line there)
      if (ch === "\r" || ch === "\t") { out += " "; continue; }
      const alt = SWAP[ch] ?? ch.normalize("NFKD").replace(/[̀-ͯ]/g, "");
      if (alt && alt !== ch && [...alt].every((c) => set!.has(c.codePointAt(0)!))) out += alt; else out += UNWRITTEN;
    }
    return out;
  };
  const all: { si: number; page: Page }[] = sheets.flatMap((si) => layoutPages(book, si).map((page) => ({ si, page })));
  const images = new Map<string, PDFImage | null>();
  const embed = async (key: string, bytes: Uint8Array, type: string): Promise<PDFImage | null> => {
    if (!images.has(key)) {
      let img: PDFImage | null = null;
      try { img = /png/i.test(type) || bytes[0] === 0x89 ? await doc.embedPng(bytes) : /jpe?g/i.test(type) || bytes[0] === 0xff ? await doc.embedJpg(bytes) : null; } catch { img = null; }
      images.set(key, img);
    }
    return images.get(key)!;
  };
  for (let n = 0; n < all.length; n++) {
    const { si, page: P } = all[n], sh = book.sheets[si], pg = doc.addPage([P.w, P.h]), s = P.scale, Y = (y: number) => P.h - y;
    const paint = painter(book, si), tlook = tableLook(book, sh), dates = d1904(book);
    // where each printed column and row is on the page (points from the page's top-left, scaled)
    const cs = [...P.titleCols, ...P.cols], rs = [...P.titleRows, ...P.rows], X = new Map<number, [number, number]>(), Yr = new Map<number, [number, number]>();
    const left = P.x0 + P.headW * s, top = P.y0 + P.headH * s;
    let x = left;
    const size = printSizes(book, si);
    for (const c of cs) { const w = size.col(c) * s; X.set(c, [x, w]); x += w; }
    let y = top;
    for (const r of rs) { const h = size.row(r) * s; Yr.set(r, [y, h]); y += h; }
    const right = x, bottom = y;
    const thin = (x1: number, y1: number, x2: number, y2: number) => pg.drawLine({ start: { x: x1, y: Y(y1) }, end: { x: x2, y: Y(y2) }, thickness: 0.25, color: BLACK });
    // gridlines first, under the cells' fills and borders
    if (sh.print?.grid && right > left && bottom > top) {
      thin(left, top, right, top); thin(left, top, left, bottom);
      for (const [x0, w] of X.values()) if (w > 0) thin(x0 + w, top, x0 + w, bottom);
      for (const [y0, h] of Yr.values()) if (h > 0) thin(left, y0 + h, right, y0 + h);
    }
    // the row numbers and column letters
    if (P.headH || P.headW) {
      const hf = await font(undefined, false, false), size = base.size * s, hh = P.headH * s, hw = P.headW * s;
      const label = (t: string, x0: number, y0: number, w: number, h: number) => {
        pg.drawRectangle({ x: x0, y: Y(y0 + h), width: w, height: h, borderWidth: 0.25, borderColor: BLACK });
        const tw = widthAs(t, base.name, false, base.size, hf) * s;
        put(pg, t, x0 + (w - tw) / 2, Y(y0 + h / 2) - size * 0.35, size, hf, BLACK, tw);
      };
      if (hh && hw) pg.drawRectangle({ x: P.x0, y: Y(P.y0 + hh), width: hw, height: hh, borderWidth: 0.25, borderColor: BLACK });
      for (const [c, [x0, w]] of X) if (w > 0) label(colName(c), x0, P.y0, w, hh);
      for (const [r, [y0, h]] of Yr) if (h > 0) label(String(r + 1), P.x0, y0, hw, h);
    }
    // the cells: fill, then words, then borders over them
    const clipTo = (x0: number, y0: number, w: number, h: number) => pg.pushOperators(pushGraphicsState(), rectangle(x0, Y(y0 + h), w, h), clip(), endPath());
    const borders: [number, number, number, number, Style][] = [];
    for (const r of rs) for (const c of cs) {
      const [x0, w0] = X.get(c)!, [y0, h0] = Yr.get(r)!;
      if (!w0 || !h0) continue;
      const m = sh.merges.length ? mergeAt(sh, r, c) : undefined;
      // a merged block is drawn from its first cell; one whose first cell is on another page shows its look here, no words
      const anchorHere = m ? X.has(m.c1) && Yr.has(m.r1) : true;
      if (m && anchorHere && (m.r1 !== r || m.c1 !== c)) continue;
      const ar = m && !anchorHere ? m.r1 : r, ac = m && !anchorHere ? m.c1 : c;
      const stored = getCell(sh, ar, ac), tl = tlook ? tlook(ar, ac) : null;
      const p: Paint | null = paint && (stored || covered(sh, ar, ac)) ? paint(ar, ac) : null;
      const cell: Cell | undefined = stored ?? (p || tl ? { v: null } : undefined);
      if (!cell && !m) continue;
      const own0: Style = cell?.s ? book.styles.list[cell.s] ?? {} : {}, own: Style = tl ? { ...tl, ...own0 } : own0;
      const st: Style = p ? { ...own, ...(p.fill ? { fill: p.fill } : {}), ...(p.color ? { color: p.color } : {}), ...(p.b ? { b: 1 } : {}), ...(p.i ? { i: 1 } : {}), ...(p.u ? { u: 1 } : {}), ...(p.x ? { x: 1 } : {}) } : own;
      let w = w0, h = h0;
      if (m && anchorHere) { w = 0; for (let k = m.c1; k <= m.c2; k++) w += X.get(k)?.[1] ?? 0; h = 0; for (let k = m.r1; k <= m.r2; k++) h += Yr.get(k)?.[1] ?? 0; }
      if (st.fill) pg.drawRectangle({ x: x0, y: Y(y0 + h), width: w, height: h, color: hex(st.fill) });
      else if (m && sh.print?.grid) pg.drawRectangle({ x: x0 + 0.2, y: Y(y0 + h) + 0.2, width: w - 0.4, height: h - 0.4, color: rgb(1, 1, 1) }); // (a merge hides the gridlines inside it)
      if (st.bt || st.br || st.bb || st.bl) borders.push([x0, y0, w, h, st]);
      if (p?.bar) {
        const b = p.bar, inset = ptOf(2) * s, room = w - 2 * inset;
        pg.drawRectangle({ x: x0 + inset + b.from * room, y: Y(y0 + h - inset), width: Math.max(0, (b.to - b.from) * room), height: Math.max(0, h - 2 * inset), color: hex(b.color), opacity: b.solid ? 1 : 0.55 });
      }
      if (!cell || cell.v === null || cell.v === "" || p?.hide || (m && !anchorHere)) continue;
      await drawWords(pg, { book, sh, cell, st, x0, y0, w, h, s, r, c, cs, X, merged: !!m, dates, base, font, safe, clipTo, Y });
    }
    for (const [x0, y0, w, h, st] of borders) {
      const side = (sd: Side | undefined, a: [number, number], b: [number, number], across: boolean) => {
        if (!sd) return;
        const t = LINE_W[sd.s] * Math.max(0.5, s), color = hex(sd.c), dash = sd.s === "dashed" ? [3, 2] : sd.s === "dotted" || sd.s === "hair" ? [1, 1] : undefined;
        const at = (dx: number, dy: number) => pg.drawLine({ start: { x: a[0] + dx, y: Y(a[1] + dy) }, end: { x: b[0] + dx, y: Y(b[1] + dy) }, thickness: t, color, ...(dash ? { dashArray: dash } : {}) });
        if (sd.s === "double") { at(across ? 0 : -0.75, across ? -0.75 : 0); at(across ? 0 : 0.75, across ? 0.75 : 0); } else at(0, 0);
      };
      side(st.bt, [x0, y0], [x0 + w, y0], true); side(st.bb, [x0, y0 + h], [x0 + w, y0 + h], true);
      side(st.bl, [x0, y0], [x0, y0 + h], false); side(st.br, [x0 + w, y0], [x0 + w, y0 + h], false);
    }
    // sparklines in their cells
    const sparks = sparkDrawer(book, sh);
    if (sparks) for (const [r, c] of sparks.at) {
      const cx = X.get(c), cy = Yr.get(r);
      if (!cx || !cy || cx[1] <= 0 || cy[1] <= 0) continue;
      const pic = sparks.pic(r, c, cx[1], cy[1]);
      if (!pic) continue;
      const at = (x: number, y: number) => ({ x: cx[0] + x, y: Y(cy[0] + y) });
      for (const b of pic.bars) pg.drawRectangle({ ...at(b.x, b.y + b.h), width: b.w, height: b.h, color: hex(b.color) });
      for (const l of pic.lines) for (let i = 1; i < l.pts.length; i++) pg.drawLine({ start: at(...l.pts[i - 1]), end: at(...l.pts[i]), thickness: l.w * 0.75, color: hex(l.color), lineCap: LineCapStyle.Round });
      for (const d of pic.dots) pg.drawCircle({ ...at(d.x, d.y), size: d.r * 0.75, color: hex(d.color) });
    }
    // pictures, shapes and charts (charts drawn by `art`), on every page they reach, cut off at its cells' edges
    const items = sh.drawing?.items ?? [];
    const regionX = left + P.titleCols.reduce((a, c) => a + X.get(c)![1], 0), regionY = top + P.titleRows.reduce((a, r) => a + Yr.get(r)![1], 0);
    if (items.length && right > regionX && bottom > regionY) {
      clipTo(regionX, regionY, right - regionX, bottom - regionY);
      const ox = size.colX(P.cols[0]), oy = size.rowY(P.rows[0]);
      for (const it of items) {
        const at = placeOf(it, size);
        if (!at) continue;
        const box = { x: regionX + (at.x - ox) * s, y: regionY + (at.y - oy) * s, w: at.w * s, h: at.h * s };
        if (box.x >= right || box.y >= bottom || box.x + box.w <= regionX || box.y + box.h <= regionY) continue;
        let img: PDFImage | null = null;
        if (it.k === "pic") {
          const bytes = it.pic.data ?? book.pkg?.files[it.pic.path];
          if (bytes) img = await embed(it.pic.path || `new${si}:${it.id}`, bytes, it.pic.type);
        } else if (it.k === "other") {
          const shapes = shapesIn(it.raw, book.pkg?.theme ?? OFFICE_THEME, it.m);
          if (shapes) { await drawShapes(pg, shapes, box, s, Y, font, safe); continue; }
        } else if (opts.art) {
          const art = await opts.art(si, it, at.w, at.h).catch(() => null);
          if (typeof art === "string") {
            const helv = await font(undefined, false, false);
            try { pg.drawSvg(art, { x: box.x, y: Y(box.y), width: box.w, height: box.h, fonts: { [CHART_FONT]: helv } }); continue; } catch { /* drawn as nothing: counted below */ }
          } else if (art) img = await embed(`art${si}:${it.id}`, art, "image/png");
        }
        if (img) pg.drawImage(img, { x: box.x, y: Y(box.y + box.h), width: box.w, height: box.h }); else skipped++;
      }
      pg.pushOperators(popGraphicsState());
    }
    // the header and the footer: the first page's own (differentFirst), an even page's own (differentOddEven), else
    // the odd ones, as Excel picks them
    const pr = sh.print, first = n === 0 || all[n - 1].si !== si, even = (n + 1) % 2 === 0;
    const hf = pr?.diffFirst && first ? [pr.firstHeader, pr.firstFooter] : pr?.diffOddEven && even ? [pr.evenHeader, pr.evenFooter] : [pr?.header, pr?.footer];
    for (const [code, at] of [[hf[0], "top"], [hf[1], "bottom"]] as const) {
      if (!code) continue;
      const parts = hfParts(code);
      for (let k = 0; k < 3; k++) {
        if (!parts[k]) continue;
        // (in the theme's body font: Aptos where the cells are Aptos Narrow; it scales with the sheet, as Excel's does)
        const look = hfLook(parts[k], base.size, /^aptos narrow$/i.test(base.name) ? "Aptos" : base.name), f = await font(look.font, look.b, look.i), hs = look.size * s;
        const lines = fields(parts[k], { page: n + 1, pages: all.length, file, sheet: sh.name, now }).split(/\r?\n/).map((l) => safe(l, f));
        lines.forEach((line, li) => {
          const tw = widthAs(line, look.font, look.b, look.size, f) * s, lh = hs * 1.22;
          const tx = k === 0 ? P.m.l * 72 : k === 1 ? (P.w - tw) / 2 : P.w - P.m.r * 72 - tw;
          // (Excel for Mac: the header's first baseline a size below its margin, the footer's last 0.45 of one above its own)
          const ty = at === "top" ? P.h - P.m.h * 72 - hs - li * lh : P.m.f * 72 + hs * 0.45 + (lines.length - 1 - li) * lh;
          put(pg, line, tx, ty, hs, f, BLACK, tw);
        });
      }
    }
  }
  if (!all.length) doc.addPage([612, 792]); // (nothing to print: one empty page, as a PDF needs one)
  missing = DRAWN_AS_Q.get(doc) ?? 0;
  return { bytes: await doc.save(), pages: all.length, missing, skipped };
}

type Ctx = {
  book: Book; sh: Book["sheets"][number]; cell: Cell; st: Style; x0: number; y0: number; w: number; h: number; s: number; r: number; c: number;
  cs: number[]; X: Map<number, [number, number]>; merged: boolean; dates: boolean; base: { name: string; size: number };
  font: Fonts; safe: (t: string, f: PDFFont) => string; clipTo: (x0: number, y0: number, w: number, h: number) => void; Y: (y: number) => number;
};
/** A cell's words, as the grid shows them and Excel prints them: one run (or the cell's rich text, run by run), on
 *  one line, or wrapped at the cell's width word by word. */
async function drawWords(pg: PDFPage, k: Ctx) {
  const { book, sh, cell, st, x0, y0, w, h, s, font, safe, Y } = k;
  const pt = st.size ?? k.base.size, size = pt * s, f = await font(st.font, !!st.b, !!st.i), fam = st.font ?? k.base.name;
  const wide = (t: string) => widthAs(t, fam, !!st.b, pt, f) * s;
  const isText = typeof cell.v === "string" && !cell.e, isNum = typeof cell.v === "number" && !cell.e;
  const align = st.ah ?? (isNum ? "right" : isText ? "left" : "center"), indent = (st.ind ?? 0) * INDENT * s;
  const room = w - 2 * PAD_X * s - indent;
  const shown = formatValue(cell.v, st.nf, k.dates);
  let text = safe(shown.text, f);
  // a number that doesn't fit loses decimals (unformatted) or is ####, as the grid and Excel show it (Excel wants it
  // narrower than the room, not as wide)
  if (isNum && !st.wrap && wide(text) >= room) {
    let t2: string | null = null;
    if (!st.nf) for (let p = 9; p >= 1; p--) { const g = general(Number((cell.v as number).toPrecision(p))); if (g.length < text.length && wide(g) < room) { t2 = g; break; } }
    text = t2 ?? "#".repeat(Math.max(1, Math.floor(room / Math.max(0.1, wide("#")))));
  }
  const color = hex(st.color ?? shown.color);
  // text that doesn't fit runs over the empty cells to its right (as far as this page goes), as the grid draws it
  let span = w;
  if (isText && !st.wrap && !k.merged && align === "left" && wide(text) > room) {
    const i = k.cs.indexOf(k.c);
    for (let j = i + 1; j < k.cs.length && j <= i + 40; j++) {
      const nx = getCell(sh, k.r, k.cs[j]);
      if ((nx && (nx.v !== null || (nx.s && book.styles.list[nx.s]?.fill))) || mergeAt(sh, k.r, k.cs[j])) break;
      span += k.X.get(k.cs[j])![1];
    }
  }
  k.clipTo(x0, y0, span, h);
  const startX = (tw: number) => (align === "right" ? x0 + w - PAD_X * s - indent - tw : align === "center" ? x0 + (w - tw) / 2 : x0 + PAD_X * s + indent);
  if (shown.fill && !st.wrap && text === safe(shown.text, f)) {
    // a "*" fill (the accounting format's $ at the left, the number at the right): the character repeats between
    const a = text.slice(0, shown.fill.at), z = text.slice(shown.fill.at), aw = wide(a), zw = wide(z);
    const ax = x0 + PAD_X * s + (align === "right" ? 0 : indent), zx = x0 + w - PAD_X * s - zw, by = Y(y0 + h - DESC * size);
    put(pg, a, ax, by, size, f, color, aw);
    const ch = safe(shown.fill.ch, f), cw = wide(ch), gap = zx - (ax + aw);
    if (ch.trim() && cw > 0 && gap > cw) { const n = Math.floor(gap / cw); put(pg, ch.repeat(n), ax + aw, by, size, f, color, n * cw); }
    put(pg, z, zx, by, size, f, color, zw);
    pg.pushOperators(popGraphicsState());
    return;
  }
  // the pieces: the cell's rich text run by run while it shows its own text, else its text in the cell's look
  type Piece = { t: string; f: PDFFont; size: number; w: number; color: Colour; u: boolean; x: boolean; dy: number; sp: number };
  const runs: Run[] = isText && text === cell.v ? cellRuns(book.pkg, cell) ?? [{ t: text }] : [{ t: text }];
  const looks: Omit<Piece, "t" | "w" | "sp">[] = [], measure: ((t: string) => number)[] = [];
  for (const run of runs) {
    const l = run.look, b = l ? !!l.b : !!st.b, rf = await font(l?.font ?? st.font, b, l ? !!l.i : !!st.i), rpt = (l?.size ?? pt) * (l?.va ? 0.7 : 1);
    looks.push({ f: rf, size: rpt * s, color: l?.color && l.color !== "auto" ? hex(l.color) : color, u: !!(l ? l.u : st.u), x: !!(l ? l.x : st.x), dy: l?.va === "sup" ? size * 0.33 : l?.va === "sub" ? -size * 0.12 : 0 });
    measure.push((t) => widthAs(t, l?.font ?? fam, b, rpt, rf) * s);
  }
  // on lines as textlayout.ts lays them out (the grid's and autofit's lines too): line breaks typed in the cell, words
  // wrapped at the cell's width, a word longer than that broken where it must be; unwrapped, one line
  const laid = layoutRuns(runs.map((run, i) => ({ text: safe(st.wrap ? run.t : run.t.replace(/\r?\n|\r/g, " "), looks[i].f), run: i })), room, !!st.wrap, (t, i) => measure[i](t));
  const lines = laid.map((l) => ({ w: l.w, pieces: l.pieces.map((q): Piece => ({ t: q.text, w: q.w, sp: 0, ...looks[q.run] })) }));
  const big = Math.max(size, ...looks.map((l) => l.size)), lh = big * 1.22;
  const lastBase = y0 + h - DESC * big, firstBase = st.av === "top" ? y0 + PAD_T * s + big * 0.97 : st.av === "middle" ? y0 + (h - lines.length * lh) / 2 + big * 0.97 : lastBase - (lines.length - 1) * lh;
  lines.forEach(({ w: tw, pieces: line }, li) => {
    let tx = startX(tw);
    const by = Y(firstBase + li * lh);
    for (const q of line) {
      put(pg, q.t, tx, by + q.dy, q.size, q.f, q.color, q.w);
      if (q.u) underline(pg, tx, by + q.dy, q.w, q.size, q.color);
      if (q.x) strike(pg, tx, by + q.dy, q.w, q.size, q.color);
      tx += q.w;
    }
  });
  pg.pushOperators(popGraphicsState());
}
/** Words drawn `w` points wide: the PDF's own font squeezed or stretched a little (within 75–115 %) to the width
 *  Excel's font gives them, so they sit where Excel's do. */
/** A character the PDF's fonts can't write, as safe() leaves it: drawn as "?", and counted only where it's drawn
 *  (`missing`: what's measured, cut short or turned to #### on the way is never counted; gate review). */
const UNWRITTEN = "\uF8FF";
const DRAWN_AS_Q = new WeakMap<object, number>();
/** Text as the PDF writes it: an unwritable character as "?". */
const asWritten = (t: string) => (t.includes(UNWRITTEN) ? t.replaceAll(UNWRITTEN, "?") : t);
function put(pg: PDFPage, t0: string, x: number, y: number, size: number, f: PDFFont, color: Colour, w: number) {
  const t1 = t0.replace(/\n/g, " ");
  if (!t1.trim()) return;
  if (t1.includes(UNWRITTEN)) { let n = 0; for (const ch of t1) if (ch === UNWRITTEN) n++; DRAWN_AS_Q.set(pg.doc, (DRAWN_AS_Q.get(pg.doc) ?? 0) + n); }
  const t = asWritten(t1);
  const own = f.widthOfTextAtSize(t, size), pct = own > 0 ? Math.min(115, Math.max(75, (100 * w) / own)) : 100;
  if (Math.abs(pct - 100) < 0.5) { pg.drawText(t, { x, y, size, font: f, color }); return; }
  pg.pushOperators(pushGraphicsState(), setCharacterSqueeze(Math.round(pct * 100) / 100));
  pg.drawText(t, { x, y, size, font: f, color });
  pg.pushOperators(popGraphicsState());
}
const EXACT = /^(arial|helvetica|times|courier)/i;
/** How wide `t` is at `size` points (at 100 %) in the family Excel prints it in, each character a whole number of points
 *  as Excel for Mac sets them: the built-in fonts' own widths for the families they stand for exactly (Arial,
 *  Helvetica, Times, Courier), Calibri's (print-layout.ts textPt) for the rest. */
export function widthAs(t0: string, family: string, bold: boolean, size: number, f: PDFFont): number {
  const t = asWritten(t0);
  if (!EXACT.test(family) && !SERIF.test(family) && !MONO.test(family)) return textPt(t, family, bold, size);
  let w = 0;
  for (const ch of t) w += Math.round(f.widthOfTextAtSize(ch, size));
  return w;
}
const underline = (pg: PDFPage, x: number, y: number, w: number, size: number, color: Colour) => pg.drawLine({ start: { x, y: y - size * 0.12 }, end: { x: x + w, y: y - size * 0.12 }, thickness: Math.max(0.3, size * 0.05), color });
const strike = (pg: PDFPage, x: number, y: number, w: number, size: number, color: Colour) => pg.drawLine({ start: { x, y: y + size * 0.3 }, end: { x: x + w, y: y + size * 0.3 }, thickness: Math.max(0.3, size * 0.05), color });

/** Shapes and text boxes in their box (points from the page's top-left), as ShapeArt draws them: each outline turned
 *  and flipped about its middle, its fill and line, its words laid out in their paragraphs inside its insets. */
async function drawShapes(pg: PDFPage, shapes: ShapeView[], box: { x: number; y: number; w: number; h: number }, s: number, Y: (y: number) => number, font: Fonts, safe: (t: string, f: PDFFont) => string) {
  const px = ptOf(1) * s; // shapes are measured in pixels on screen
  for (const sv of shapes) {
    const x = box.x + sv.x * box.w, y = box.y + sv.y * box.h, w = Math.max(px, sv.w * box.w), h = Math.max(px, sv.h * box.h);
    const cx = x + w / 2, cy = Y(y + h / 2);
    pg.pushOperators(pushGraphicsState());
    if (sv.rot) { const a = (-sv.rot * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a); pg.pushOperators(concatTransformationMatrix(co, si, -si, co, cx - co * cx + si * cy, cy - si * cx - co * cy)); }
    const line = sv.line, stroke = line ? hex(`#${line.color.replace("#", "")}`) : undefined, lw = line ? line.w * px : 0;
    const dash = line?.dash ? (line.dash.includes("Dot") || line.dash === "dot" ? [lw, lw * 2] : [lw * 4, lw * 2]) : undefined;
    if (isLine(sv)) {
      if (line) pg.drawLine({ start: { x: sv.flipH ? x + w : x, y: Y(sv.flipV ? y + h : y) }, end: { x: sv.flipH ? x : x + w, y: Y(sv.flipV ? y : y + h) }, thickness: lw, color: stroke, opacity: line.alpha, ...(dash ? { dashArray: dash } : {}) });
    } else {
      if (sv.flipH || sv.flipV) pg.pushOperators(concatTransformationMatrix(sv.flipH ? -1 : 1, 0, 0, sv.flipV ? -1 : 1, sv.flipH ? 2 * cx : 0, sv.flipV ? 2 * cy : 0));
      const path = geomPath(sv, w, h);
      if (path) pg.drawSvgPath(path, { x, y: Y(y), ...(sv.fill ? { color: hex(`#${sv.fill.color.replace("#", "")}`), opacity: sv.fill.alpha } : {}), ...(line ? { borderColor: stroke, borderWidth: lw, borderOpacity: line.alpha, ...(dash ? { borderDashArray: dash } : {}) } : {}) });
      if (sv.flipH || sv.flipV) pg.pushOperators(concatTransformationMatrix(sv.flipH ? -1 : 1, 0, 0, sv.flipV ? -1 : 1, sv.flipH ? 2 * cx : 0, sv.flipV ? 2 * cy : 0)); // (its own inverse: the words aren't flipped)
    }
    // the words: each paragraph's runs word by word, broken at the box's width when it wraps
    if (sv.text.some((p) => p.runs.length)) {
      const [il, it, ir, ib] = sv.inset.map((v) => v * px), room = Math.max(1, w - il - ir);
      type Piece = { t: string; f: PDFFont; size: number; color: Colour; u?: 1; x?: 1; w: number; sp: number };
      const lines: { pieces: Piece[]; w: number; h: number; align: string }[] = [];
      for (const p of sv.text) {
        let cur: Piece[] = [], cw = 0, ch = p.size * s;
        const flush = () => { lines.push({ pieces: cur, w: cw, h: ch * 1.2, align: p.align }); cur = []; cw = 0; ch = p.size * s; };
        for (const r of p.runs) {
          if (r.t === "\n") { flush(); continue; }
          const f = await font(r.font, !!r.b, !!r.i), size = r.size * s, color = hex(r.color ? `#${r.color.replace("#", "")}` : undefined);
          const fam = r.font ?? "Calibri", sp = widthAs(" ", fam, !!r.b, size, f);
          for (const word of safe(r.t, f).split(/(?<= )/)) {
            const ww = widthAs(word, fam, !!r.b, size, f);
            if (sv.wrap && cur.length && cw + ww - (word.endsWith(" ") ? sp : 0) > room) flush();
            cur.push({ t: word, f, size, color, ...(r.u ? { u: 1 as const } : {}), ...(r.x ? { x: 1 as const } : {}), w: ww, sp }); cw += ww; ch = Math.max(ch, size);
          }
        }
        flush();
      }
      const total = lines.reduce((a, l) => a + l.h, 0);
      let ty = sv.anchor === "middle" ? y + (h - total) / 2 : sv.anchor === "bottom" ? y + h - ib - total : y + it;
      pg.pushOperators(pushGraphicsState(), rectangle(x, Y(y + h), w, h), clip(), endPath());
      for (const l of lines) {
        const lineW = l.w - (l.pieces.at(-1)?.t.endsWith(" ") ? l.pieces.at(-1)!.sp : 0);
        let tx = l.align === "center" ? x + il + (room - lineW) / 2 : l.align === "right" ? x + w - ir - lineW : x + il;
        const by = Y(ty + l.h / 1.2 * 0.85 + l.h * 0.08);
        for (const q of l.pieces) {
          if (q.t.trim()) put(pg, q.t, tx, by, q.size, q.f, q.color, q.w);
          if (q.u) underline(pg, tx, by, q.w, q.size, q.color);
          if (q.x) strike(pg, tx, by, q.w, q.size, q.color);
          tx += q.w;
        }
        ty += l.h;
      }
      pg.pushOperators(popGraphicsState());
    }
    pg.pushOperators(popGraphicsState());
  }
}
/** Where a drawing sits on the sheet as it prints (points at 100 % from the sheet's top-left): its first corner's cell
 *  and how far into it, and its other corner's (or its own size). */
function placeOf(it: Item, size: Sizes): { x: number; y: number; w: number; h: number } | null {
  const a = it.anchor, emu = (d: number) => d / 12700;
  if (a.k === "abs") return a.at && a.ext ? { x: emu(a.at.x), y: emu(a.at.y), w: emu(a.ext.cx), h: emu(a.ext.cy) } : null;
  const x = size.colX(a.from.c) + Math.min(size.col(a.from.c), emu(a.from.dx)), y = size.rowY(a.from.r) + Math.min(size.row(a.from.r), emu(a.from.dy));
  if (a.k === "two" && a.to) {
    const x2 = size.colX(a.to.c) + Math.min(size.col(a.to.c), emu(a.to.dx)), y2 = size.rowY(a.to.r) + Math.min(size.row(a.to.r), emu(a.to.dy));
    return x2 > x && y2 > y ? { x, y, w: x2 - x, h: y2 - y } : null;
  }
  return a.ext && a.ext.cx > 0 && a.ext.cy > 0 ? { x, y, w: emu(a.ext.cx), h: emu(a.ext.cy) } : null;
}
/** A header or footer part's font: its size (&12), bold and italic (&B, &I, or &"Arial,Bold Italic"), its family. */
function hfLook(part: string, size: number, font: string): { size: number; b: boolean; i: boolean; font: string } {
  let b = false, i = false;
  for (const m of part.matchAll(/&&|&B|&I|&(\d{1,3})(?!\d)|&"([^"]*)"/g)) {
    if (m[0] === "&B") b = !b; else if (m[0] === "&I") i = !i;
    else if (m[1]) size = Number(m[1]) || size;
    else if (m[2] !== undefined) { const [fam, sty = ""] = m[2].split(","); if (fam && fam !== "-") font = fam; b = /bold/i.test(sty); i = /italic|oblique/i.test(sty); }
  }
  return { size, b, i, font };
}
/** A header or footer's words: Excel's codes for the page, the pages, the date and time, the file and the sheet put in;
 *  the codes for fonts, sizes, colours and the rest left out; && is one &. */
export function fields(part: string, at: { page: number; pages: number; file: string; sheet: string; now: Date }): string {
  const d = at.now, hr = d.getHours();
  const date = `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`, time = `${hr % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${hr < 12 ? "AM" : "PM"}`;
  return part.replace(/&&|&"[^"]*"|&K[0-9A-Fa-f]{6}|&K\d\d[+-]\d{3}|&\d{1,3}(?!\d)|&[Pp]([+-]\d+)?|&[NDTFAZGndtfazg]|&[BIUESXYOHbiuesxyoh]/g, (m, off?: string) => {
    if (m === "&&") return "&";
    const k = m[1].toUpperCase();
    if (k === "P") return String(at.page + (off ? Number(off) : 0));
    return k === "N" ? String(at.pages) : k === "D" ? date : k === "T" ? time : k === "F" ? at.file : k === "A" ? at.sheet : "";
  });
}
/** Lines of `text` no wider than `width` (as `wide` measures; at spaces, a word too long for a line broken where it must be). */
function wrap(text: string, wide: (t: string) => number, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (!line || wide(next) <= width) { line = next; continue; }
    out.push(line); line = word;
  }
  // a word wider than the line goes over as many lines as it takes
  while (line.length > 1 && wide(line) > width) {
    let k = line.length - 1;
    while (k > 1 && wide(line.slice(0, k)) > width) k--;
    out.push(line.slice(0, k)); line = line.slice(k);
  }
  out.push(line);
  return out;
}
