// A document → a PDF, laid out here (pdf-lib, no browser print dialog and no server): real pages at the chosen size and
// margins, the body font's Times / Helvetica / Courier look-alike (the PDF's built-in fonts, so files stay small and
// every viewer has them), the same line spacing maths as the editor and the Word export (model.ts NATURAL), paragraph
// spacing, first-line and hanging indents, alignment incl. justified, lists, tables, pictures, links, page breaks, and
// the header / footer with page numbers. Text stays real text (selectable, searchable). No DOM: runs in Node too.
// Known limits, said in the UI: characters outside Western European (WinAnsi) print as "?", and a table row never
// splits across pages.
import { markerOf } from "./xref.ts";
import { PDFDocument, PDFString, StandardFonts, popGraphicsState, pushGraphicsState, rgb, setCharacterSqueeze, type PDFFont, type PDFImage, type PDFPage, type RGB } from "@cantoo/pdf-lib";
import { CODE_FONT, HEADING, LIST_INDENT, codeSize, OS_AUTHOR, chars, isPageBreak, dataUrlBytes, lineAscent, lineFactor, ptOf, fontKind, pageSize, resolvePara, scriptSize, sectOf, widthFactor, type DocModel, type Mark, type PNode, type ParaKind, type SectProps } from "./model.ts";
import { noteNumbers, notesInOrder } from "./notes.ts";
import { accepted, gone, pieceWords } from "./accepted.ts";

export type PdfResult = { bytes: Uint8Array; pages: number; missing: number; skippedImages: number };
/** `headingPages`: filled with each heading's page number, in document order (a table of contents asks for them);
 *  `markPages`: each bookmark's page by name (a cross-reference's page number). */
type Opts = { title?: string; rasterize?: (src: string) => Promise<{ type: string; bytes: Uint8Array } | null>; headingPages?: number[]; markPages?: Record<string, number> };

type Style = { font: PDFFont; size: number; color: RGB; underline: boolean; strike: boolean; bg: RGB | null; link: string | null; rise: number; lf: number; asc: number | null; wf: number };
type Tok = { st: Style; text: string; w: number; space?: boolean; br?: boolean; tab?: boolean; img?: { image: PDFImage; w: number; h: number }; note?: string; marks?: string[] };
type Item = { h: number; draw?: (pg: PDFPage, x: number, top: number) => void; gap?: number; spacer?: boolean; brk?: boolean; keepNext?: boolean; notes?: string[]; heading?: number; headings?: number[]; marks?: string[] };

const BLACK = rgb(0, 0, 0), LINK = rgb(0.02, 0.39, 0.76), GREY = rgb(0.5, 0.5, 0.5), HEAD_FILL = rgb(0.91, 0.9, 0.9);
const color = (c: string | null | undefined): RGB | null => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c ?? "") ?? (/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(c ?? "")?.map((x, i) => (i ? x + x : x)) as RegExpExecArray | undefined);
  return m ? rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255) : null;
};
const SWAP: Record<string, string> = { "‑": "-", " ": " ", "→": "->", "←": "<-", "≤": "<=", "≥": ">=", "≠": "!=", "✓": "v", "✔": "v", "−": "-", " ": " ", "​": "", " ": " ", " ": " ", "﻿": "" };
const FAMILY = {
  serif: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  sans: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  mono: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

export async function exportPdf(asIs: DocModel, asked: Opts = {}): Promise<PdfResult> {
  // the PDF is the accepted text of the document (accepted.ts); a table of contents asks for its headings' pages by
  // the headings as they are, so each one's page is read where accepting put it
  const headingAt: number[] = [];
  const model = accepted(asIs, undefined, asked.headingPages ? headingAt : undefined);
  const opts: Opts = asked.headingPages ? { ...asked, headingPages: [] } : asked;
  const s = model.settings;
  // the page being laid out: sections may turn it (landscape); the drawing code reads the current one
  let page: { w: number; h: number } = pageSize(s.page, s.landscape);
  const page_h = () => page.h;
  const left = s.margins.left * 72, top = s.margins.top * 72;
  let bottom = page.h - s.margins.bottom * 72, width = page.w - left - s.margins.right * 72;
  const pdf = await PDFDocument.create();
  pdf.setTitle(opts.title ?? "");
  pdf.setProducer(OS_AUTHOR);
  pdf.setCreator(OS_AUTHOR);
  let missing = 0, skippedImages = 0;
  const labels = noteNumbers(model.doc, model.notePr, true);
  let small = 0; // while a note is laid out: its smaller size (Word's footnote text is 2 pt under the body)
  let headingNo = 0;

  // ── fonts and text the built-in fonts can draw ──
  const fonts = new Map<string, PDFFont>(), sets = new Map<PDFFont, Set<number>>();
  const need = new Set<string>();
  const fontKey = (family: string, bold: boolean, italic: boolean) => `${fontKind(family)}:${bold ? 1 : 0}${italic ? 1 : 0}`;
  // a face nobody asked for ahead (it can't happen through collect, but never a missing font): the same kind's plain one
  const fontOf = (family: string, bold: boolean, italic: boolean) => fonts.get(fontKey(family, bold, italic)) ?? fonts.get(fontKey(family, false, false)) ?? fonts.get(fontKey(s.font, false, false)) ?? fonts.values().next().value!;
  const safe = (text: string, font: PDFFont) => {
    let set = sets.get(font);
    if (!set) sets.set(font, (set = new Set(font.getCharacterSet())));
    let out = "";
    for (const ch of text) {
      if (set.has(ch.codePointAt(0)!)) { out += ch; continue; }
      const alt = SWAP[ch] ?? ch.normalize("NFKD").replace(/[̀-ͯ]/g, "");
      if (alt !== ch && [...alt].every((c) => set!.has(c.codePointAt(0)!))) out += alt; else { out += "?"; missing++; }
    }
    return out;
  };

  // widths are summed glyph by glyph: the built-in fonts are drawn without kerning, so a kerned measure would come up short
  const unit = new Map<PDFFont, Map<string, number>>();
  const measure = (text: string, font: PDFFont, size: number) => {
    let m = unit.get(font);
    if (!m) unit.set(font, (m = new Map()));
    let w = 0;
    for (const ch of text) { let u = m.get(ch); if (u === undefined) m.set(ch, (u = font.widthOfTextAtSize(ch, 1000) / 1000)); w += u; }
    return w * size;
  };

  // ── pictures ──
  const images = new Map<string, PDFImage | null>();
  const collect = (n: PNode, italic = false) => {
    if (n.type === "image" && typeof n.attrs?.src === "string") images.set(n.attrs.src, null);
    if (n.type === "text") {
      const ts = n.marks?.find((m) => m.type === "textStyle") as Extract<Mark, { type: "textStyle" }> | undefined;
      const fam = n.marks?.some((m) => m.type === "code") ? "Courier New" : ts?.attrs?.fontFamily ?? s.font;
      for (const b of [false, true]) for (const i of [false, true]) need.add(fontKey(fam, b, i)); // headings and quotes may bold / slant any run
    }
    for (const c of n.content ?? []) collect(c, italic);
  };
  collect(model.doc);
  for (const note of Object.values(model.notes ?? {})) for (const b of note.content ?? []) collect(b); // a font only a note uses
  for (const fam of [s.font, ...(s.headings ?? []).map((h) => h?.font).filter((f): f is string => !!f)]) for (const b of [false, true]) for (const i of [false, true]) need.add(fontKey(fam, b, i));
  for (const b of [false, true]) for (const i of [false, true]) need.add(fontKey("Courier New", b, i)); // (code, and a code-style paragraph's bold or slanted words)
  const BLF = lineFactor(s.font); // the body font's single line (Word's, model.ts)
  for (const k of need) { const [kind, bi] = k.split(":"); fonts.set(k, await pdf.embedFont(FAMILY[kind as keyof typeof FAMILY][(bi[0] === "1" ? 1 : 0) + (bi[1] === "1" ? 2 : 0)])); }
  for (const src of images.keys()) {
    let d = dataUrlBytes(src);
    if (d && d.type !== "image/png" && d.type !== "image/jpeg" && opts.rasterize) d = await opts.rasterize(src);
    try { images.set(src, !d ? null : d.type === "image/png" ? await pdf.embedPng(d.bytes) : d.type === "image/jpeg" ? await pdf.embedJpg(d.bytes) : null); } catch { images.set(src, null); }
    if (!images.get(src)) skippedImages++;
  }

  // ── inline content → tokens (words, spaces, tabs, breaks, pictures) ──
  type Base = { size: number; bold: boolean; italic: boolean; family: string; color?: RGB };
  const styleOf = (marks: Mark[] | undefined, base: Base): Style => {
    let bold = base.bold, italic = base.italic, family = base.family, size = base.size, col: RGB = base.color ?? BLACK, underline = false, strike = false, bg: RGB | null = null, link: string | null = null, rise = 0;
    for (const m of marks ?? []) {
      if (m.type === "bold") bold = true; else if (m.type === "italic") italic = true; else if (m.type === "underline") underline = true; else if (m.type === "strike") strike = true;
      else if (m.type === "code") family = "Courier New";
      else if (m.type === "link") { link = m.attrs.href; col = LINK; underline = true; }
      else if (m.type === "highlight") bg = color(m.attrs?.color) ?? rgb(1, 0.96, 0.62);
      else if (m.type === "textStyle") { col = color(m.attrs?.color) ?? col; const pt = ptOf(m.attrs?.fontSize); if (pt > 0) size = pt; if (m.attrs?.fontFamily) family = m.attrs.fontFamily; }
    }
    // raised or lowered once, however many marks say so (a note's number is superscript by its style and by being a note)
    const sup = marks?.some((m) => m.type === "superscript"), sub = !sup && marks?.some((m) => m.type === "subscript");
    const lf = lineFactor(family);
    if (sup) { rise = size * 0.33; size = scriptSize(size, family); } else if (sub) { rise = -size * 0.12; size = scriptSize(size, family); }
    return { font: fontOf(family, bold, italic), size, color: col, underline, strike, bg, link, rise, lf, asc: lineAscent(family), wf: widthFactor(family) };
  };
  const tokens = (nodes: PNode[] | undefined, base: Base, maxW: number): Tok[] => {
    const out: Tok[] = [], marks: [string, number][] = [];
    for (const n of nodes ?? []) {
      if (n.type === "islandMark") {
        // a bookmark's start rides on the next piece of text, so its line knows the page it lands on
        const m = opts.markPages && markerOf(model.source?.islands[n.attrs?.id] ?? n.attrs?.xml ?? "");
        if (m && m.start && m.name) marks.push([m.name, out.length]);
        continue;
      }
      if (n.type === "hardBreak") { out.push({ st: styleOf([], base), text: "", w: 0, br: true }); continue; }
      if (n.type === "image") {
        const image = images.get(String(n.attrs?.src ?? ""));
        if (!image) continue;
        let w = (Number(n.attrs?.width) || image.width) * 0.75, h = (Number(n.attrs?.height) || (image.height * (Number(n.attrs?.width) || image.width)) / image.width) * 0.75;
        if (w > maxW) { h = (h * maxW) / w; w = maxW; }
        const maxH = bottom - top - 4;
        if (h > maxH) { w = (w * maxH) / h; h = maxH; }
        out.push({ st: styleOf([], base), text: "", w, img: { image, w, h } });
        continue;
      }
      if (n.type === "island") {
        // (a page break is laid out as one: para; one deleted is gone, as accepted)
        if (isPageBreak(n)) continue;
        // what the editor keeps but doesn't edit prints as it shows: its text (a note's number raised), else its name
        const a = n.attrs ?? {}, words = pieceWords(n), text = a.kind === "note" ? words || "*" : words || (a.kind === "symbol" ? "?" : `[${a.label ?? "Kept from Word"}]`);
        const marks: Mark[] = a.kind === "note" ? [{ type: "superscript" }] : a.kind === "del" ? [{ type: "strike" }] : a.kind === "ins" ? [{ type: "underline" }] : [];
        out.push(...tokens([{ type: "text", text: text.replace(/\n+/g, " "), marks: [...(n.marks ?? []), ...marks] }], base, maxW));
        continue;
      }
      if (n.type === "noteRef") {
        // a note's number, raised; a footnote's text goes to the foot of the page this line lands on
        const toks = tokens([{ type: "text", text: labels.get(String(n.attrs?.nid)) ?? "*", marks: [...(n.marks ?? []), { type: "superscript" }] }], base, maxW);
        if (n.attrs?.kind !== "endnote") for (const t of toks) t.note = String(n.attrs?.nid);
        out.push(...toks);
        continue;
      }
      if (n.type !== "text" || !n.text) continue;
      if (gone(n)) continue; // a tracked deletion: printed as if accepted
      const st = styleOf(n.marks, base);
      for (const part of n.text.split(/(\t|\n|[  ]+)/)) {
        if (!part) continue;
        if (part === "\t") out.push({ st, text: "", w: 0, tab: true });
        else if (part === "\n") out.push({ st, text: "", w: 0, br: true });
        else if (/^[  ]+$/.test(part)) out.push({ st, text: " ".repeat(part.length), w: measure(" ", st.font, st.size) * st.wf * part.length, space: true });
        else { const text = safe(part, st.font); out.push({ st, text, w: measure(text, st.font, st.size) * st.wf }); }
      }
    }
    for (const [name, i] of marks) { const t = out[Math.min(i, out.length - 1)]; if (t) (t.marks ??= []).push(name); }
    return out;
  };

  // ── one paragraph → its lines ──
  const lines = (toks: Tok[], avail: number, first: number, align: string, lineHeight: number, baseSize: number, baseLf = BLF): Item[] => {
    const out: Item[] = [];
    let line: Tok[] = [], w = 0, n = 0;
    const room = () => avail - (n === 0 ? first : 0);
    const flush = (last: boolean) => {
      while (line.length && line[line.length - 1].space) w -= line.pop()!.w;
      const row = line, rowW = w, indent = n === 0 ? first : 0, isLast = last;
      const size = Math.max(baseSize, ...row.filter((t) => !t.img).map((t) => t.st.size));
      const imgH = Math.max(0, ...row.map((t) => t.img?.h ?? 0));
      // Word's line: the tallest font on it at its own single line, times the paragraph's spacing
      const h = Math.max(Math.max(baseSize * baseLf, ...row.filter((t) => !t.img && !t.st.rise).map((t) => t.st.size * t.st.lf)) * lineHeight, imgH ? imgH + 2 : 0);
      const spaces = row.filter((t) => t.space).length;
      const extra = align === "justify" && !isLast && spaces && rowW > room() * 0.6 ? (room() - rowW) / spaces : 0;
      const shift = align === "center" ? (room() - rowW) / 2 : align === "right" ? room() - rowW : 0;
      const notes = row.flatMap((t) => (t.note ? [t.note] : [])), marks = row.flatMap((t) => t.marks ?? []);
      out.push({ h, notes: notes.length ? [...new Set(notes)] : undefined, marks: marks.length ? marks : undefined, draw: (pg, x, y) => {
        const f0 = row.find((t) => !t.img)?.st ?? row[0]?.st;
        const asc = f0 ? f0.font.heightAtSize(size, { descender: false }) : size * 0.7, full = f0 ? f0.font.heightAtSize(size) : size;
        // a measured font sits where Word puts it (model.ts lineAscent); the others in the middle of their line
        const sizeAsc = Math.max(0, ...row.filter((t) => !t.img && t.st.asc && !t.st.rise).map((t) => t.st.size * t.st.asc!));
        // a picture sits on the baseline: with a measured font the line's top-down baseline, pushed down to the picture's height
        const base = page.h - (y + (sizeAsc ? Math.max(sizeAsc, imgH) : imgH ? h - Math.max(2, full - asc) : (h - full) / 2 + asc));
        let cx = x + indent + shift;
        for (const t of row) {
          const tw = t.w + (t.space ? extra : 0);
          if (t.img) pg.drawImage(t.img.image, { x: cx, y: base, width: t.img.w, height: t.img.h });
          else {
            if (t.st.bg && tw > 0) pg.drawRectangle({ x: cx, y: base - t.st.size * 0.22, width: tw, height: t.st.size * 1.08, color: t.st.bg });
            if (t.text && !t.space) {
              // a font narrower than the Helvetica standing in for it is drawn squeezed to its own width
              if (t.st.wf !== 1) pg.pushOperators(pushGraphicsState(), setCharacterSqueeze(Math.round(t.st.wf * 1000) / 10));
              pg.drawText(t.text, { x: cx, y: base + t.st.rise, size: t.st.size, font: t.st.font, color: t.st.color });
              if (t.st.wf !== 1) pg.pushOperators(popGraphicsState());
            }
            if (t.st.underline && tw > 0) pg.drawLine({ start: { x: cx, y: base - t.st.size * 0.1 }, end: { x: cx + tw, y: base - t.st.size * 0.1 }, thickness: Math.max(0.5, t.st.size / 18), color: t.st.color });
            if (t.st.strike && tw > 0) pg.drawLine({ start: { x: cx, y: base + t.st.size * 0.26 }, end: { x: cx + tw, y: base + t.st.size * 0.26 }, thickness: Math.max(0.5, t.st.size / 18), color: t.st.color });
            if (t.st.link && tw > 0) linkBox(pg, t.st.link, cx, base - t.st.size * 0.22, tw, t.st.size * 1.1);
          }
          cx += tw;
        }
      } });
      line = []; w = 0; n++;
    };
    for (let i = 0; i < toks.length; i++) {
      let t = toks[i];
      if (t.br) { flush(true); continue; }
      if (t.tab) { const at = (n === 0 ? first : 0) + w, next = (Math.floor(at / 36 + 1e-6) + 1) * 36; t = { ...t, w: Math.max(0, Math.min(next - at, room() - w)), space: false }; }
      if (t.space && !line.length && n > 0) continue; // no leading space on a wrapped line
      if (!t.space && w + t.w > room() + 0.01 && line.length) {
        // break at the last space; what followed it moves down with this word
        let cut = line.length - 1;
        while (cut >= 0 && !line[cut].space) cut--;
        if (cut >= 0) { const carry = line.splice(cut + 1); line.length = cut; w = line.reduce((a, b) => a + b.w, 0); flush(false); line = carry; w = carry.reduce((a, b) => a + b.w, 0); }
        else { flush(false); }
      }
      // one word wider than the line: cut it where it stops fitting (between characters, never inside one)
      while (!t.space && !t.img && !t.tab && t.w > room() - w + 0.01 && chars(t.text).length > 1) {
        const cs = chars(t.text), part = (a: number, b?: number) => cs.slice(a, b).join("");
        let k = cs.length - 1;
        while (k > 1 && measure(part(0, k), t.st.font, t.st.size) * t.st.wf > room() - w) k--;
        if (line.length && k <= 1) { flush(false); continue; }
        const head = part(0, k);
        line.push({ ...t, text: head, w: measure(head, t.st.font, t.st.size) * t.st.wf });
        w += line[line.length - 1].w;
        flush(false);
        t = { ...t, text: part(k), w: measure(part(k), t.st.font, t.st.size) * t.st.wf };
      }
      line.push(t);
      w += t.w;
    }
    if (line.length || !out.length) flush(true);
    return out;
  };
  const linkBox = (pg: PDFPage, url: string, x: number, y: number, w: number, h: number) => {
    const annot = pdf.context.register(pdf.context.obj({ Type: "Annot", Subtype: "Link", Rect: [x, y, x + w, y + h], Border: [0, 0, 0], A: { Type: "Action", S: "URI", URI: PDFString.of(url) } }));
    pg.node.addAnnot(annot);
  };

  // ── blocks → a flat run of lines, rows and gaps ──
  const shiftX = (items: Item[], dx: number): Item[] => items.map((it) => (it.draw ? { ...it, draw: (pg: PDFPage, x: number, y: number) => it.draw!(pg, x + dx, y) } : it));
  const para = (n: PNode, w: number, kind: ParaKind, italic = false): Item[] => {
    const level = n.type === "heading" ? Math.min(4, Math.max(1, Number(n.attrs?.level) || 1)) : 0;
    // (a paragraph in a code style: the code look, Courier New 2 pt smaller, single lines, no space round it, as the
    // writer's Code style has it, unless it says otherwise)
    const code = !level && !!n.attrs?.codeStyle;
    const r = resolvePara(n.attrs, s, level ? "heading" : code && kind === "body" ? "code" : kind);
    // a heading looks the way the file's own Heading N style says (Word's 2023 ones: larger, not bold, blue), else the OS's
    const look = level ? s.headings?.[level] : null;
    const size = level ? look?.size ?? Math.round(s.size * HEADING[level] * 2) / 2 : code ? codeSize(s.size) : small || s.size; // (code: the Code style's own size, in a note too, review round 16)
    const family = code ? CODE_FONT : look?.font ?? s.font;
    const avail = Math.max(40, w - r.indentLeft), base = { size, bold: level ? look ? look.bold : true : false, italic: italic || !!look?.italic, family, color: color(look?.color) ?? undefined };
    // (a page break in it, not deleted: what follows goes on at the top of the next page, the same paragraph, so no space
    // before it and no first-line indent there, as Word lays it out)
    const parts: PNode[][] = [[]];
    for (const c of n.content ?? []) { if (isPageBreak(c) && !gone(c)) parts.push([]); else parts[parts.length - 1].push(c); }
    const ls: Item[] = [];
    parts.forEach((part, k) => {
      if (k) ls.push({ h: 0, brk: true });
      const some = lines(tokens(part, base, avail), avail, k ? 0 : r.indentFirst, r.textAlign, r.lineHeight, size, lineFactor(family));
      if (k && !part.length) return; // (a paragraph ending in its break: nothing on the next page from it)
      ls.push(...some);
    });
    const first = ls.find((l) => !l.brk);
    if (first) { first.gap = r.spaceBefore; if (level) { for (const l of ls) if (!l.brk) l.keepNext = true; first.heading = headingNo++; } }
    const out = shiftX(ls, r.indentLeft);
    if (r.spaceAfter) out.push({ h: r.spaceAfter, spacer: true });
    // a Word paragraph that starts a page, or ends a section that the next one starts on a new page
    if (n.attrs?.breakBefore) out.unshift({ h: 0, brk: true });
    return out;
  };
  const marker = (ordered: boolean, level: number, i: number) => {
    if (!ordered) return ["•", "o", "-"][level % 3];
    const roman = (k: number) => [["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90], ["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]].reduce((acc, [r, v]) => { while (k >= (v as number)) { acc += r; k -= v as number; } return acc; }, "");
    return `${level % 3 === 0 ? i + 1 : level % 3 === 1 ? String.fromCharCode(97 + (i % 26)) : roman(i + 1)}.`;
  };
  function flow(nodes: PNode[] | undefined, w: number, kind: ParaKind, level = 0, italic = false): Item[] {
    const out: Item[] = [];
    for (const n of nodes ?? []) {
      switch (n.type) {
        case "paragraph": case "heading": out.push(...para(n, w, kind, italic)); break;
        // (a quoted paragraph with a left indent of its own starts there, over the quote's: Word's direct indent)
        case "blockquote": for (const c of n.content ?? []) out.push(...(c.attrs?.indentLeft != null ? flow([c], w, "quote", level, true) : shiftX(flow([c], w - LIST_INDENT, "quote", level, true), LIST_INDENT))); break;
        case "bulletList": case "orderedList": {
          const font = fontOf(s.font, false, false);
          (n.content ?? []).forEach((item, i) => {
            const inner = shiftX(flow(item.content, w - LIST_INDENT, "item", level + 1), LIST_INDENT);
            const firstLine = inner.find((it) => it.draw);
            if (firstLine) {
              const mark = safe(marker(n.type === "orderedList", level, i + ((Number(n.attrs?.start) || 1) - 1)), font), draw = firstLine.draw!;
              firstLine.draw = (pg, x, y) => {
                const full = font.heightAtSize(s.size), asc = font.heightAtSize(s.size, { descender: false }), wa = lineAscent(s.font);
                pg.drawText(mark, { x: x + LIST_INDENT / 2, y: page.h - (y + (wa !== null ? s.size * wa : (firstLine.h - full) / 2 + asc)), size: s.size, font, color: BLACK });
                draw(pg, x, y);
              };
            }
            out.push(...inner);
          });
          break;
        }
        case "codeBlock": {
          const text = (n.content ?? []).map((t) => t.text ?? "").join("");
          for (const l of text.split("\n")) out.push(...lines(tokens([{ type: "text", text: l || " ", marks: [{ type: "code" }] }], { size: Math.max(8, s.size - 2), bold: false, italic: false, family: "Courier New" }, w), w, 0, "left", 1, Math.max(8, s.size - 2), lineFactor("Courier New")));
          break; // the Word file's code paragraphs have nothing after them (docx-write.ts), and Word's PDF agrees
        }
        case "horizontalRule": {
          // the Word file's rule: an empty body paragraph, 6 pt before and after, its bottom border 1 pt under it
          const h = s.size * BLF * s.lineHeight;
          out.push({ h: h + 2, gap: 6, draw: (pg, x, y) => pg.drawLine({ start: { x, y: page.h - y - h - 1 }, end: { x: x + w, y: page.h - y - h - 1 }, thickness: 0.75, color: GREY }) }, { h: 6, spacer: true });
          break;
        }
        case "pageBreak": out.push({ h: 0, brk: true }); break;
        case "image": out.push(...para({ type: "paragraph", content: [n] }, w, kind)); break;
        case "table": out.push(...table(n, w)); break; // Word puts nothing after a table: the next paragraph's own space before
        case "toc": {
          // a table of contents as Word lays one out: each entry a "toc N" paragraph (the body's line, 5 pt after, 12 pt
          // further in per level), its words, then dot leaders and its page number at the right margin (none under \n)
          const font = fontOf(s.font, false, false), size = s.size, h = size * BLF * s.lineHeight;
          for (const e of (n.attrs?.entries ?? []) as { level: number; text: string; page: string }[]) {
            const indent = (Math.max(1, e.level) - 1) * 12, text = safe(e.text, font), page = safe(e.page ?? "", font);
            const tw = measure(text, font, size), pw = measure(page, font, size), dot = measure(".", font, size);
            out.push({ h, draw: (pg, x, y) => {
              const full = font.heightAtSize(size), asc = font.heightAtSize(size, { descender: false }), word = lineAscent(s.font);
              const base = page_h() - (y + (word ? size * word : (h - full) / 2 + asc));
              pg.drawText(text, { x: x + indent, y: base, size, font, color: BLACK });
              if (!page) return;
              pg.drawText(page, { x: x + w - pw, y: base, size, font, color: BLACK });
              const room = w - pw - indent - tw - 8;
              if (room > dot * 2) pg.drawText(".".repeat(Math.floor(room / dot)), { x: x + w - pw - 4 - Math.floor(room / dot) * dot, y: base, size, font, color: GREY });
            } }, { h: 5, spacer: true });
          }
          break;
        }
        case "islandBlock": for (const line of (pieceWords(n) || `[${n.attrs?.label ?? "Kept from Word"}]`).split("\n")) out.push(...para({ type: "paragraph", attrs: { indentFirst: 0 }, content: line ? [{ type: "text", text: line }] : [] }, w, kind)); break;
      }
    }
    return out;
  }
  function table(n: PNode, w: number): Item[] {
    // (the rows Accept all leaves: a deleted row is gone already, accepted.ts; one Word leaves to decide, a row a join
    // put words into, stays with them)
    const rows = n.content ?? [];
    const cols = Math.max(1, ...rows.map((r) => (r.content ?? []).reduce((k, c) => k + (Number(c.attrs?.colspan) || 1), 0)));
    const sized = rows.find((r) => (r.content ?? []).every((c) => (Number(c.attrs?.colspan) || 1) === 1 && Array.isArray(c.attrs?.colwidth) && c.attrs!.colwidth[0]));
    const px = sized ? (sized.content ?? []).map((c) => Number(c.attrs!.colwidth[0])) : [];
    const total = px.reduce((a, b) => a + b, 0);
    const widths = Array.from({ length: cols }, (_, i) => w * (total && px[i] ? px[i] / total : 1 / cols));
    const xOf = (col: number) => widths.slice(0, col).reduce((a, b) => a + b, 0);
    const PAD = 5, VPAD = 3, RULE = 0.5; // the cell margins and borders the Word file gets (docx-write.ts: 100 / 60 twips, ½ pt lines); Word's PDF rows match
    const held: number[] = Array(cols).fill(0);
    return rows.map((r) => {
      const cells: { x: number; w: number; items: Item[]; head: boolean; h: number; gap?: boolean }[] = [];
      let col = 0;
      for (const c of r.content ?? []) {
        while (col < cols && held[col] > 0) { held[col]--; col++; }
        const span = Math.min(cols - col, Number(c.attrs?.colspan) || 1);
        const cw = widths.slice(col, col + span).reduce((a, b) => a + b, 0);
        const items = flow(c.content, cw - PAD * 2, "cell");
        cells.push({ x: xOf(col), w: cw, items, head: c.type === "tableHeader", h: items.reduce((a, it) => a + it.h + (it.gap ?? 0), 0) + VPAD * 2, gap: !!c.attrs?.gap });
        if ((Number(c.attrs?.rowspan) || 1) > 1) for (let k = 0; k < span; k++) held[col + k] = Number(c.attrs!.rowspan) - 1;
        col += span;
      }
      for (; col < cols; col++) if (held[col] > 0) held[col]--;
      const h = Math.min(bottom - top, Math.max(s.size * BLF + VPAD * 2, ...cells.map((c) => c.h)) + RULE);
      // what its cells hold that the page needs to know about: footnote numbers (their notes go at this page's foot),
      // bookmarks and headings (their page numbers)
      const inner = cells.flatMap((c) => c.items), notes = [...new Set(inner.flatMap((it) => it.notes ?? []))], marks = inner.flatMap((it) => it.marks ?? []);
      const heads = inner.flatMap((it) => (it.heading !== undefined ? [it.heading] : []).concat(it.headings ?? []));
      return { h, ...(notes.length ? { notes } : {}), ...(marks.length ? { marks } : {}), ...(heads.length ? { headings: heads } : {}), draw: (pg: PDFPage, x: number, y: number) => {
        for (const c of cells) {
          if (!c.gap) pg.drawRectangle({ x: x + c.x, y: page.h - y - h, width: c.w, height: h, borderColor: GREY, borderWidth: 0.5, color: c.head ? HEAD_FILL : undefined }); // (a row's gridBefore / gridAfter: nothing drawn)
          let cy = y + RULE + VPAD;
          for (const it of c.items) { cy += it.gap ?? 0; it.draw?.(pg, x + c.x + PAD, cy); cy += it.h; }
        }
      } };
    });
  }

  // ── notes: each one's words laid out small and single spaced, its number raised in front ──
  const noted = notesInOrder(model.doc, model.notes ?? {}, true);
  const noteFlow = (nid: string): Item[] => {
    const note = model.notes?.[nid];
    if (!note) return [];
    const blocks = note.content.map((b, i) => (b.type === "paragraph" ? { ...b, attrs: { spaceBefore: 0, spaceAfter: 0, lineHeight: 1, indentFirst: 0, ...Object.fromEntries(Object.entries(b.attrs ?? {}).filter(([, v]) => v !== null && v !== undefined)) }, content: i === 0 ? [{ type: "text", text: labels.get(nid) ?? "*", marks: [{ type: "superscript" }] } as PNode, ...(/^\s/.test((b.content ?? []).find((x) => x.type === "text")?.text ?? "") ? [] : [{ type: "text", text: " " } as PNode]), ...(b.content ?? []).filter((x) => !(x.type === "islandMark"))] : b.content } : b)); // Word's own note starts with its space
    small = Math.max(8, s.size - 2);
    const out = flow(blocks, width, "body").filter((x) => !x.spacer);
    small = 0;
    return out;
  };
  const footOf = new Map<string, Item[]>();
  for (const n of noted) if (n.kind === "footnote") footOf.set(n.nid, noteFlow(n.nid));
  const ends = noted.filter((n) => n.kind === "endnote");

  // ── sections: each ends with the paragraph that carries its layout; the last one's is the document's (§17.6) ──
  type Sec = { blocks: PNode[]; props: SectProps };
  const secs: Sec[] = [];
  let cur: PNode[] = [];
  for (const n of model.doc.content ?? []) {
    cur.push(n);
    const sp = (n.type === "paragraph" || n.type === "heading") ? sectOf(n.attrs?.sect) : null;
    if (sp) { secs.push({ blocks: cur, props: sp }); cur = []; }
  }
  secs.push({ blocks: cur, props: { type: s.sectType, landscape: s.landscape, cols: s.columns, colSpace: s.colSpace, titlePage: s.titlePage } });

  // ── pour it onto pages: columns within a section, footnotes at the foot of the page their reference lands on,
  // endnotes after the text; each page remembers its section for its header and footer ──
  const SEP = 12;
  const heightOf = (xs: Item[]) => xs.reduce((a, x) => a + x.h + (x.gap ?? 0), 0);
  const pagesOf: { sec: number; first: boolean }[] = [];
  let pg: PDFPage | null = null, y = top, atTop = true, col = 0, colTop = top, cols = 1, colW = width, colGap = 0;
  let foot: Item[] = [], footH = 0;
  // the space after the paragraph just placed: Word puts the larger of it and the next paragraph's space before between
  // them, not both (measured in Word's PDFs: 8 pt after the body and 18 pt before Heading 1 leave 18)
  let held = 0;
  // Word keeps a paragraph's space before at the top of the document and after a page break (it drops it only where
  // text flowed onto a new page): measured, a 12 pt space before the first heading moves it 12 pt down
  let keep = true;
  const drawFoot = () => {
    if (!foot.length || !pg) return;
    let fy = bottom - footH;
    pg.drawLine({ start: { x: left, y: page.h - fy - 4 }, end: { x: left + 144, y: page.h - fy - 4 }, thickness: 0.5, color: BLACK });
    fy += SEP;
    for (const it of foot) { fy += it.gap ?? 0; it.draw?.(pg, left, fy); fy += it.h; }
    foot = []; footH = 0;
  };
  let secNo = 0, secFirst = true;
  const newPage = () => {
    drawFoot();
    pg = pdf.addPage([page.w, page.h]);
    pagesOf.push({ sec: secNo, first: secFirst });
    secFirst = false;
    y = top; colTop = top; col = 0; atTop = true; held = 0;
  };
  const pour = (items: Item[]) => {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.brk) { newPage(); keep = true; continue; }
      if (it.spacer) { if (!atTop) { y = Math.min(bottom - footH, y + it.h); held = Math.max(held, it.h); } continue; }
      let gap = atTop && !keep ? 0 : Math.max(0, (it.gap ?? 0) - held);
      const after = it.keepNext ? items.slice(i + 1).find((x) => !x.spacer && !x.brk) : undefined; // a heading isn't left alone at the foot of a page
      const notes = (it.notes ?? []).flatMap((nid) => footOf.get(nid) ?? []);
      const need = () => (notes.length ? heightOf(notes) + (foot.length ? 0 : SEP) : 0);
      if (!atTop && y + gap + it.h + footH + need() + (after && !after.keepNext ? after.h : 0) > bottom + 0.01) {
        // the next column, else the next page
        if (col < cols - 1) { col++; y = colTop; atTop = true; } else newPage();
        gap = 0;
      }
      y += gap;
      it.draw?.(pg!, left + col * (colW + colGap), y);
      if (it.heading !== undefined && opts.headingPages) opts.headingPages[it.heading] = pdf.getPageCount();
      if (it.headings && opts.headingPages) for (const hd of it.headings) opts.headingPages[hd] = pdf.getPageCount();
      if (it.marks && opts.markPages) for (const m of it.marks) opts.markPages[m] ??= pdf.getPageCount();
      y += it.h;
      if (notes.length) { footH += need(); foot.push(...notes); }
      atTop = false; held = 0; keep = false;
    }
  };
  secs.forEach((sec, i) => {
    secNo = i; secFirst = true;
    const size = pageSize(s.page, sec.props.landscape), turned = size.w !== page.w || size.h !== page.h;
    page = size; bottom = page.h - s.margins.bottom * 72; width = page.w - left - s.margins.right * 72;
    cols = sec.props.cols; colGap = cols > 1 ? sec.props.colSpace : 0; colW = (width - colGap * (cols - 1)) / cols;
    // how this section starts: a new page (an even / odd one, with a blank page between when it must), the same page
    // (continuous, new columns below what's there), or the next column
    const t = sec.props.type;
    if (!pg || turned || t === "nextPage" || t === "evenPage" || t === "oddPage") {
      newPage();
      const n = pdf.getPageCount();
      // an even / odd page start lands on the wrong side: that page stays blank and the section starts on the next
      if (i > 0 && ((t === "evenPage" && n % 2 === 1) || (t === "oddPage" && n % 2 === 0))) { secFirst = true; newPage(); }
    } else if (t === "nextColumn" && cols > 1) { col = Math.min(cols - 1, col + 1); y = colTop; }
    else { colTop = y; col = 0; secFirst = false; }
    pour(flow(sec.blocks, colW, "body"));
    if (i === secs.length - 1 && ends.length) {
      cols = 1; colW = width; col = 0;
      // Word's separator: a paragraph of its own (one body line, nothing after) holding a short rule, then the notes
      const sepH = s.size * BLF;
      pour([{ h: sepH, draw: (p, x, yy) => p.drawLine({ start: { x, y: page.h - yy - sepH / 2 }, end: { x: x + 144, y: page.h - yy - sepH / 2 }, thickness: 0.5, color: BLACK }) }, ...ends.flatMap((n) => noteFlow(n.nid))]);
    }
  });
  drawFoot();

  // ── header, footer, page numbers: the section's first page may have none; even pages may have their own ──
  const all = pdf.getPages(), hf = fontOf(s.font, false, false);
  all.forEach((p, i) => {
    const info = pagesOf[i] ?? { sec: secs.length - 1, first: false };
    if (secs[info.sec]?.props.titlePage && info.first) return;
    const { width: pw, height: ph } = p.getSize(), w = pw - left - s.margins.right * 72;
    const even = s.evenOdd && (i + 1) % 2 === 0;
    for (const where of ["header", "footer"] as const) {
      const spot = s.pageNumber.startsWith(where) ? s.pageNumber.split("-")[1] : null;
      const text = (even ? s[where === "header" ? "headerEven" : "footerEven"] : s[where]).trim();
      if (!spot && !text) continue;
      const slots: Record<string, string> = {};
      if (spot) slots[spot] = `${s.pageNumberPrefix}${i + 1}`;
      if (text) slots[spot === "left" ? "right" : "left"] = text;
      // Word's header line starts 0.5 in down, its footer line ends 0.5 in up (single lines, the baseline where Word puts it)
      const wa = lineAscent(s.font), lf = lineFactor(s.font);
      const base = where === "header" ? ph - 36 - (wa !== null ? s.size * wa : hf.heightAtSize(s.size, { descender: false })) : 36 + (wa !== null ? s.size * (lf - wa) : hf.heightAtSize(s.size) - hf.heightAtSize(s.size, { descender: false }));
      for (const [k, raw] of Object.entries(slots)) {
        const t = safe(raw, hf), tw = measure(t, hf, s.size);
        p.drawText(t, { x: k === "left" ? left : k === "center" ? left + (w - tw) / 2 : left + w - tw, y: base, size: s.size, font: hf, color: BLACK });
      }
    }
  });
  if (asked.headingPages) headingAt.forEach((j, i) => { if (j >= 0 && opts.headingPages![j] !== undefined) asked.headingPages![i] = opts.headingPages![j]; });
  return { bytes: await pdf.save(), pages: all.length, missing, skippedImages };
}
