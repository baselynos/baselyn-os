// Editing a line of text that's already on the page. No DOM. Built from ISO 32000-1 §9.4 (text objects and the text
// rendering matrix), §9.6–9.8 (fonts, embedded font programs, §9.9 the standard 14), §9.10 (ToUnicode), and content.ts.
// How a line is changed:
//  - the line under the click is found from the glyphs themselves (same baseline, same size, close together), with its
//    font, size and colour;
//  - on save its glyphs are taken out of the content stream (true removal, the way redaction does it: nothing of the
//    old words stays behind under the new ones), and the new words are written where the line started;
//  - in the line's own font when the file has that font (embedded, or one of the standard 14 every reader has) and it
//    can write every character typed (for a subset font: only the characters it already uses); otherwise in the
//    closest standard font (Times for a serif, Courier for a monospace, Helvetica else, bold / italic kept) at the same
//    size and colour. The editor says which happened.
import { PDFDict, PDFName, type PDFDocument, type PDFPage } from "@cantoo/pdf-lib";
import { fmt, formContent, latin1, pageContent, parseContent, readFont, resourcesOf, walk, type Font, type Glyph, type Op, type Res } from "./content.ts";
import type { FontName, Mat, Rect } from "./model.ts";
import { openDoc } from "./ops.ts";

const N = (s: string) => PDFName.of(s);
export type TextLine = {
  text: string; rect: Rect; trm: Mat; size: number; color: string;
  fontRes: string; base: string; embedded: boolean; standard: boolean; inForm: boolean;
  font: FontName; bold: boolean; italic: boolean;
};
type G = { g: Glyph; font: Font; fontRes: string; size: number; fill: string; inForm: boolean };
const STD14 = /^(Times-(Roman|Bold|Italic|BoldItalic)|Helvetica(-Bold|-Oblique|-BoldOblique)?|Courier(-Bold|-Oblique|-BoldOblique)?|Symbol|ZapfDingbats)$/;

function glyphsOf(doc: PDFDocument, page: PDFPage): G[] {
  const ctx = doc.context, out: G[] = [];
  const run = (ops: Op[], res: Res, ctm: Mat, inForm: boolean, depth: number) => walk(ctx, ops, res, ctm, {
    text: (_i, gs, ts) => { if (ts.font && ts.mode !== 3 && ts.mode !== 7) for (const g of gs) out.push({ g, font: ts.font, fontRes: ts.fontRes, size: ts.size, fill: ts.fill, inForm }); },
    form: (_i, _n, m, x) => { if (depth > 8) return; const fc = formContent(ctx, x, res); if (fc) run(fc.ops, fc.res, m, true, depth + 1); },
  });
  const src = pageContent(ctx, page.node.get(N("Contents")));
  if (src) run(parseContent(src), resourcesOf(ctx, page.node.get(N("Resources")) ?? page.node.getInheritableAttribute(N("Resources"))), [1, 0, 0, 1, 0, 0], false, 0);
  return out;
}
const sizeOf = (m: Mat) => Math.hypot(m[2], m[3]);
const angleOf = (m: Mat) => Math.atan2(m[1], m[0]);
/** The glyphs in lines: a glyph joins the line before it when it sits on the same baseline, in the same size and
 *  direction, and not far after it. */
function lines(gs: G[]): G[][] {
  const out: G[][] = [];
  let cur: G[] = [];
  for (const x of gs) {
    const prev = cur[cur.length - 1];
    if (prev) {
      const s = sizeOf(x.g.trm) || 1, a = angleOf(x.g.trm), c = Math.cos(a), sn = Math.sin(a);
      const dx = x.g.trm[4] - prev.g.trm[4], dy = x.g.trm[5] - prev.g.trm[5], along = dx * c + dy * sn, across = -dx * sn + dy * c;
      const prevEnd = prev.g.w * (sizeOf(prev.g.trm) || 1);
      const same = Math.abs(sizeOf(prev.g.trm) - s) < s * 0.15 && Math.abs(angleOf(prev.g.trm) - a) < 0.02 && Math.abs(across) < s * 0.3 && along > -s * 0.2 && along - prevEnd < s * 2.5;
      if (!same) { out.push(cur); cur = []; }
    }
    cur.push(x);
  }
  if (cur.length) out.push(cur);
  return out;
}
const union = (rs: Rect[]): Rect => { const x0 = Math.min(...rs.map((r) => r[0])), y0 = Math.min(...rs.map((r) => r[1])), x1 = Math.max(...rs.map((r) => r[0] + r[2])), y1 = Math.max(...rs.map((r) => r[1] + r[3])); return [x0, y0, x1 - x0, y1 - y0]; };
/** The closest of the standard fonts to a font's name. */
export function closest(base: string): { font: FontName; bold: boolean; italic: boolean } {
  const n = base.replace(/^[A-Z]{6}\+/, "");
  const font: FontName = /courier|mono|consol|menlo|typewriter/i.test(n) ? "Courier" : /times|roman|serif|georgia|garamond|cambria|book|minion|palatino|baskerville|caslon/i.test(n) && !/sans/i.test(n) ? "Times" : "Helvetica";
  return { font, bold: /bold|black|heavy|semibold|demi/i.test(n), italic: /italic|oblique/i.test(n) };
}
function describe(line: G[]): TextLine {
  const first = line[0], words = line.map((x, k) => { const p = line[k - 1]; const gap = p ? (x.g.trm[4] - p.g.trm[4]) * Math.cos(angleOf(x.g.trm)) + (x.g.trm[5] - p.g.trm[5]) * Math.sin(angleOf(x.g.trm)) - p.g.w * sizeOf(p.g.trm) : 0; return (p && gap > sizeOf(x.g.trm) * 0.2 && !/\s$/.test(p.g.u) && !/^\s/.test(x.g.u) ? " " : "") + (x.g.u || "?"); }).join("");
  const base = first.font.base;
  return {
    text: words.replace(/\s+$/, ""), rect: union(line.map((x) => x.g.box)), trm: first.g.trm, size: sizeOf(first.g.trm), color: first.fill,
    fontRes: first.fontRes, base, embedded: first.font.embedded, standard: !first.font.embedded && STD14.test(base), inForm: line.some((x) => x.inForm),
    ...closest(base),
  };
}
/** The line of text under a point on page `index` (user space), or null when there's none. */
export async function lineAt(bytes: Uint8Array, index: number, x: number, y: number, password?: string): Promise<TextLine | null> {
  const doc = await openDoc(bytes, password), page = doc.getPages()[index];
  if (!page) return null;
  const all = lines(glyphsOf(doc, page)).filter((l) => l.some((g) => g.g.u.trim()));
  const hit = all.find((l) => { const r = union(l.map((g) => g.g.box)); return x >= r[0] - 1 && x <= r[0] + r[2] + 1 && y >= r[1] - 1 && y <= r[1] + r[3] + 1; });
  return hit ? describe(hit) : null;
}
/** Whether the line's own font can write `text` here (see the top of this file). */
export function reusable(doc: PDFDocument, page: PDFPage, line: Pick<TextLine, "fontRes" | "embedded" | "standard" | "inForm">, text: string): Font | null {
  if (line.inForm || !(line.embedded || line.standard)) return null;
  const res = page.node.get(N("Resources")) ?? page.node.getInheritableAttribute(N("Resources")), d = res instanceof PDFDict ? res : res ? doc.context.lookup(res) : undefined;
  const fd = d instanceof PDFDict ? d.lookupMaybe(N("Font"), PDFDict)?.lookup(N(line.fontRes)) : undefined;
  if (!(fd instanceof PDFDict)) return null;
  const f = readFont(doc.context, fd);
  if (f.type === "type3" || !f.measured) return null;
  return Array.from(text).every((ch) => f.encode(ch) !== null) ? f : null;
}
export async function canReuse(bytes: Uint8Array, index: number, line: TextLine, text: string, password?: string): Promise<boolean> {
  const doc = await openDoc(bytes, password), page = doc.getPages()[index];
  return !!page && !!reusable(doc, page, line, text);
}
/** The new words in the line's own font: one text object at the line's start, the old matrix with a size of 1. */
export function inOwnFont(f: Font, line: Pick<TextLine, "fontRes" | "trm" | "color">, text: string): string {
  const bytes = Array.from(text).flatMap((ch) => { const c = f.encode(ch)!; return f.type === "type0" ? [(c >> 8) & 255, c & 255] : [c]; });
  const [r, g, b] = [1, 3, 5].map((k) => parseInt(line.color.slice(k, k + 2), 16) / 255);
  return `q BT /${line.fontRes} 1 Tf ${fmt(r)} ${fmt(g)} ${fmt(b)} rg ${line.trm.map(fmt).join(" ")} Tm <${bytes.map((x) => x.toString(16).padStart(2, "0")).join("")}> Tj ET Q`;
}
export { latin1 };
