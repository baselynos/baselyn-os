// A document as the editor holds it: page settings (what Word keeps in the section and the Normal style) plus the
// content as ProseMirror JSON (what TipTap edits). Everything the importers produce and the exporters consume is this
// shape, so Word ⇄ model ⇄ PDF can be tested in Node without the editor. Lengths are points (72 to the inch) unless said.
export type Mark =
  | { type: "bold" | "italic" | "underline" | "strike" | "code" | "subscript" | "superscript" }
  | { type: "link"; attrs: { href: string } }
  | { type: "textStyle"; attrs: { color?: string | null; fontSize?: string | null; fontFamily?: string | null } }
  | { type: "highlight"; attrs: { color?: string | null } }
  | { type: "wrun"; attrs: { k: string; x?: string | null; xm?: Mark[] | null } } // which Word run this text came from (its unmodelled properties); x / xm: an rPr given back by a rejected format change
  | { type: "comment"; attrs: { id: string } }              // the text a comment is on (several can overlap)
  | { type: "insertion" | "deletion"; attrs: Rev & { move?: string | null } } // a tracked change (track.ts)
  | { type: "formatChange"; attrs: Rev & { xml?: string | null; before?: Mark[] } }; // tracked formatting: what it was
/** Who made a tracked change and when (Word's w:id, w:author, w:date). */
export type Rev = { id: string; author: string; date: string };
/** The marks that are formatting (what a tracked format change is about). */
export const FORMAT_MARKS = ["bold", "italic", "underline", "strike", "code", "subscript", "superscript", "textStyle", "highlight"];
/** Formatting a code block's line can't hold (its font and size are the code style's): weight, slant, lines, raising,
 *  a highlight, a colour. Words carrying any keep it in a paragraph in the code style's look instead. */
export const OWN_LOOK = (m: { type: string | { name: string }; attrs?: Record<string, any> | null }) => {
  const t = typeof m.type === "string" ? m.type : m.type.name;
  return ["bold", "italic", "underline", "strike", "subscript", "superscript", "highlight"].includes(t) || (t === "textStyle" && !!m.attrs?.color);
};
export type PNode = { type: string; attrs?: Record<string, any>; content?: PNode[]; text?: string; marks?: Mark[] };

// Paragraph attributes (paragraphs and headings). null = "whatever the document's default is".
export type ParaAttrs = {
  textAlign?: "left" | "center" | "right" | "justify" | null;
  lineHeight?: number | null;  // a multiple: 1, 1.15, 1.5, 2 (Word's "double" is 2)
  spaceBefore?: number | null; // pt
  spaceAfter?: number | null;  // pt
  indentLeft?: number | null;  // pt, every line
  indentFirst?: number | null; // pt, the first line only; negative = a hanging indent (with indentLeft the same size)
};
export const PARA_KEYS = ["textAlign", "lineHeight", "spaceBefore", "spaceAfter", "indentLeft", "indentFirst"] as const;

export type NumberSpot = "none" | "header-left" | "header-center" | "header-right" | "footer-left" | "footer-center" | "footer-right";
export type DocSettings = {
  page: "letter" | "a4";
  margins: { top: number; right: number; bottom: number; left: number }; // inches
  font: string; size: number;                                              // body text
  lineHeight: number; spaceBefore: number; spaceAfter: number; indentFirst: number; // body paragraphs' defaults
  header: string; footer: string;                                          // running text ("" = none)
  pageNumber: NumberSpot; pageNumberPrefix: string;                        // "Rivera " → "Rivera 3"
  titlePage: boolean;                                                      // page 1 has no header, footer or number
  // the last section's own layout (a document with one section: the whole document's) — §17.6
  landscape: boolean; columns: number; colSpace: number;                   // turned on its side; text columns and the gap (pt)
  sectType: SectType;                                                      // how the last section starts after the one before it
  evenOdd: boolean; headerEven: string; footerEven: string;                // different odd and even pages: the even pages' running text
  headings?: (HeadingLook | null)[];                                             // a Word file's own Heading 1–4 (by level), else the OS's look
};
/** How a Word file's Heading N style looks: size (pt), weight, slant, colour (#rrggbb), font. */
export type HeadingLook = { size: number; bold: boolean; italic: boolean; color?: string; font?: string };
/** How a section starts (§17.6.22 ST_SectionMark). */
export type SectType = "nextPage" | "continuous" | "evenPage" | "oddPage" | "nextColumn";
export const SECT_TYPES: SectType[] = ["nextPage", "continuous", "evenPage", "oddPage", "nextColumn"];
/** A section's own layout, on the paragraph that ends it (its sectPr). The last section's is in the settings. */
export type SectProps = { type: SectType; landscape: boolean; cols: number; colSpace: number; titlePage: boolean };
export const sectOf = (v: unknown): SectProps | null => {
  if (!v) return null;
  const o: any = typeof v === "string" ? { type: v } : v;
  return { type: SECT_TYPES.includes(o.type) ? o.type : "nextPage", landscape: !!o.landscape, cols: Math.max(1, Math.min(10, Number(o.cols) || 1)), colSpace: Number(o.colSpace) >= 0 ? Number(o.colSpace) : 36, titlePage: !!o.titlePage };
};
/** A page's size in points, turned when it's landscape. */
export const pageSize = (page: DocSettings["page"], landscape = false) => (landscape ? { w: PAGES[page].h, h: PAGES[page].w } : { w: PAGES[page].w, h: PAGES[page].h });
/** `source`: the Word file this came from, kept whole so saving patches it (docx-keep.ts). New documents have none. */
/** `decisions`: Accept all / Reject all as they were made, in order, for what the editor keeps whole outside the text
 *  (headers and footers: the writer applies them when it saves, stories.ts). */
export type DocModel = { settings: DocSettings; doc: PNode; source?: DocxSource; comments?: DocComment[]; track?: boolean; notes?: Record<string, DocNote>; notePr?: NotePr; decisions?: { accept: boolean; author?: string; ids?: string[] }[] };

import type { DocxSource } from "./docx-keep.ts";
import type { DocComment } from "./docx-comments.ts";
import type { DocNote, NotePr } from "./notes.ts";
import { gone, goneRow, pieceWords } from "./accepted-text.ts";
export { OS_AUTHOR } from "../../lib/office.ts"; // written into every file the OS saves, so it knows its own work on the way back in
export const PAGES = { letter: { w: 612, h: 792, label: "Letter (8.5 × 11 in)" }, a4: { w: 595.3, h: 841.9, label: "A4 (210 × 297 mm)" } } as const;
export const DEFAULTS: DocSettings = {
  page: "letter", margins: { top: 1, right: 1, bottom: 1, left: 1 }, font: "Times New Roman", size: 12,
  lineHeight: 1.15, spaceBefore: 0, spaceAfter: 8, indentFirst: 0, header: "", footer: "", pageNumber: "none", pageNumberPrefix: "", titlePage: false,
  landscape: false, columns: 1, colSpace: 36, sectType: "nextPage", evenOdd: false, headerEven: "", footerEven: "",
};
// What a student usually needs: one click sets the whole document.
export const PRESETS: { id: string; name: string; hint: string; set: Partial<DocSettings> }[] = [
  { id: "standard", name: "Standard", hint: "1.15 spacing, a gap after each paragraph", set: { font: "Times New Roman", size: 12, lineHeight: 1.15, spaceAfter: 8, spaceBefore: 0, indentFirst: 0, margins: { top: 1, right: 1, bottom: 1, left: 1 }, pageNumber: "none", pageNumberPrefix: "", titlePage: false } },
  { id: "mla", name: "Essay: MLA", hint: "Double spaced, half-inch first lines, your name and the page number top right", set: { font: "Times New Roman", size: 12, lineHeight: 2, spaceAfter: 0, spaceBefore: 0, indentFirst: 36, margins: { top: 1, right: 1, bottom: 1, left: 1 }, pageNumber: "header-right", titlePage: false } },
  { id: "apa", name: "Essay: APA", hint: "Double spaced, half-inch first lines, page number top right on every page", set: { font: "Times New Roman", size: 12, lineHeight: 2, spaceAfter: 0, spaceBefore: 0, indentFirst: 36, margins: { top: 1, right: 1, bottom: 1, left: 1 }, pageNumber: "header-right", pageNumberPrefix: "", titlePage: false } },
];
export const FONTS = ["Times New Roman", "Arial", "Calibri", "Georgia", "Courier New"];
export const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48];
export const LINE_HEIGHTS = [1, 1.15, 1.5, 2, 2.5, 3];
// A font's own line is a bit taller than its size: Word's "single" for Times New Roman 12 is about 13.8 pt, so
// "double" is 27.6 (23 lines on a Letter page). The editor, the Word file and the PDF all use this one number.
export const NATURAL = 1.15;
/** How Word lays out a font, measured in Word's own PDFs (Word 16 on the Mac) of files the OS wrote, against the
 *  built-in font the PDF draws it with: `line`, its single line as a multiple of its size (12 pt Aptos at 1.16 lines
 *  steps 17 pt; 11 pt Calibri 13.5, Cambria 12.9, Georgia 12.5, Arial and Times New Roman 1.15 of their size, Courier
 *  New 11.3 over 10); `ascent`, how far under the line's top its baseline sits (the first line under the top margin),
 *  any extra line spacing going below; `width`, its text's width next to Helvetica (sans) or Times (serif), so lines
 *  break where Word breaks them; `script`, a raised or lowered letter's size (Aptos 7 pt over 12, the rest 7 over 11
 *  and 8 over 12). A font not measured: the OS's 1.15 line, text centred in it, its own width. */
type FontLook = { line: number; ascent: number | null; width: number; script: number };
const MEASURED: Record<string, FontLook> = {
  aptos: { line: 1.2233, ascent: 0.9163, width: 0.964, script: 0.583 }, "aptos display": { line: 1.2233, ascent: 0.9163, width: 0.964, script: 0.583 },
  calibri: { line: 1.2207, ascent: 0.955, width: 0.927, script: 0.65 }, cambria: { line: 1.1727, ascent: 0.955, width: 1.056, script: 0.65 },
  georgia: { line: 1.1364, ascent: 0.909, width: 1.085, script: 0.65 }, arial: { line: 1.15, ascent: 0.955, width: 1, script: 0.65 },
  "times new roman": { line: 1.15, ascent: 0.934, width: 1, script: 0.65 }, "courier new": { line: 1.133, ascent: 0.833, width: 1, script: 0.65 },
};
const lookOf = (family: string | null | undefined): FontLook | undefined => MEASURED[(family ?? "").trim().toLowerCase()] ?? (/^aptos\b/i.test((family ?? "").trim()) ? { ...MEASURED.aptos, width: 1 } : undefined);
/** Word's single line for a font, as a multiple of its size. */
export const lineFactor = (family: string | null | undefined): number => lookOf(family)?.line ?? NATURAL;
/** Where Word puts the baseline in a line of that font, as a multiple of its size under the line's top (null: not measured). */
export const lineAscent = (family: string | null | undefined): number | null => lookOf(family)?.ascent ?? null;
/** How wide a font's text is next to the built-in font the PDF draws it with. */
export const widthFactor = (family: string | null | undefined): number => lookOf(family)?.width ?? 1;
/** A raised or lowered letter's size, to the half point, as Word makes it from the font (0.65 of the text's for a font not measured). */
export const scriptSize = (size: number, family?: string) => Math.max(1, Math.round(size * (lookOf(family)?.script ?? 0.65) * 2) / 2);
export const HEADING = [0, 1.6, 1.3, 1.1, 1] as const;            // heading N's size as a multiple of the body size
export const HEADING_SPACE = { before: 12, after: 6 };
export const LIST_INDENT = 36;                                     // pt per list level; the marker sits 18 pt before the text
/** The list level whose text an indent (pt) lines up under, if any (levels 0–8). */
export const linedLevel = (left: number | null | undefined): number | undefined => (typeof left === "number" ? [...Array(9).keys()].find((l) => Math.abs(left - LIST_INDENT * (l + 1)) < 0.5) : undefined);
export const fontKind = (name: string | null | undefined): "serif" | "sans" | "mono" =>
  /courier|mono|consolas|menlo|monaco/i.test(name ?? "") ? "mono" : /times|georgia|cambria|garamond|palatino|book|serif|minion|baskerville|charter/i.test(name ?? "") && !/sans/i.test(name ?? "") ? "serif" : "sans";
export const cssFont = (name: string) => `"${name.replace(/"/g, "")}", ${fontKind(name) === "serif" ? 'Tinos, "Liberation Serif", Times, serif' : fontKind(name) === "mono" ? '"Cousine", "Liberation Mono", Courier, monospace' : 'Arimo, "Liberation Sans", Helvetica, Arial, sans-serif'}`;

export const emptyDoc = (): PNode => ({ type: "doc", content: [{ type: "paragraph" }] });
/** A page break, where Word has one: an inline piece of its paragraph (Word's own run, written back as it is), drawn
 *  across the column (extensions.ts PageBreak). */
export const PAGE_BREAK_XML = '<w:r><w:br w:type="page"/></w:r>';
export const pageBreakIsland = (): PNode => ({ type: "island", attrs: { id: `pb:${Math.random().toString(36).slice(2, 10)}`, kind: "break", label: "Page break", xml: PAGE_BREAK_XML } });
/** Whether an inline piece is a page break (a column break is a break piece too, kept as it is). */
export const isPageBreak = (n: { type: string | { name: string }; attrs?: Record<string, any> | null }) => (typeof n.type === "string" ? n.type : n.type.name) === "island" && n.attrs?.kind === "break" && n.attrs?.label === "Page break";
/** A paragraph that's nothing but a page break (Word's Ctrl+Enter on an empty line). */
export const pageBreakParagraph = (): PNode => ({ type: "paragraph", content: [pageBreakIsland()] });
export const newModel = (set: Partial<DocSettings> = {}): DocModel => ({ settings: { ...DEFAULTS, ...set, margins: { ...DEFAULTS.margins, ...(set.margins ?? {}) } }, doc: emptyDoc() });
export const cleanSettings = (v: any): DocSettings => {
  const n = (x: unknown, d: number, lo: number, hi: number) => (typeof x === "number" && isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
  const s = (x: unknown, d: string, max = 200) => (typeof x === "string" ? x.slice(0, max) : d);
  const m = v?.margins ?? {};
  const spots: NumberSpot[] = ["none", "header-left", "header-center", "header-right", "footer-left", "footer-center", "footer-right"];
  return {
    page: v?.page === "a4" ? "a4" : "letter",
    margins: { top: n(m.top, 1, 0.25, 3), right: n(m.right, 1, 0.25, 3), bottom: n(m.bottom, 1, 0.25, 3), left: n(m.left, 1, 0.25, 3) },
    font: s(v?.font, DEFAULTS.font, 60) || DEFAULTS.font, size: n(v?.size, 12, 6, 72),
    lineHeight: n(v?.lineHeight, 1.15, 0.8, 4), spaceBefore: n(v?.spaceBefore, 0, 0, 72), spaceAfter: n(v?.spaceAfter, 8, 0, 72), indentFirst: n(v?.indentFirst, 0, 0, 144),
    header: s(v?.header, ""), footer: s(v?.footer, ""), pageNumber: spots.includes(v?.pageNumber) ? v.pageNumber : "none", pageNumberPrefix: s(v?.pageNumberPrefix, "", 60), titlePage: !!v?.titlePage,
    landscape: !!v?.landscape, columns: Math.round(n(v?.columns, 1, 1, 10)), colSpace: n(v?.colSpace, 36, 0, 144), sectType: SECT_TYPES.includes(v?.sectType) ? v.sectType : "nextPage",
    evenOdd: !!v?.evenOdd, headerEven: s(v?.headerEven, ""), footerEven: s(v?.footerEven, ""),
    ...(Array.isArray(v?.headings) && v.headings.some(Boolean) ? { headings: v.headings.slice(0, 5).map((h: any) => (h && typeof h === "object" ? { size: n(h.size, 12, 6, 96), bold: !!h.bold, italic: !!h.italic, ...(typeof h.color === "string" && /^#[0-9a-f]{6}$/i.test(h.color) ? { color: h.color } : {}), ...(typeof h.font === "string" && h.font ? { font: h.font.slice(0, 60) } : {}) } : null)) } : {}),
  };
};

/** Text split or cut by characters, never inside one: an emoji or any letter beyond U+FFFF is two UTF-16 units, and
 *  cutting between them leaves half a character the file would save as "\uFFFD". */
export const chars = (s: string) => [...s];
export const clip = (s: string, n: number) => { const a = chars(s); return a.length <= n ? s : a.slice(0, n).join(""); };

// ── reading a model ──
export const isPara = (n: PNode) => n.type === "paragraph" || n.type === "heading";
export function plainText(n: PNode): string {
  if (n.type === "text") return gone(n) ? "" : n.text ?? ""; // counted as if accepted
  if (n.type === "hardBreak") return "\n";
  if (n.type === "image" || n.type === "pageBreak" || n.type === "horizontalRule") return "";
  if (n.type === "islandMark") return "";
  if (n.type === "island" || n.type === "islandBlock") return pieceWords(n);
  if (goneRow(n)) return ""; // a deleted row: gone, as accepted
  const inner = (n.content ?? []).filter((c) => !goneRow(c)).map(plainText);
  return n.type === "doc" || n.type === "bulletList" || n.type === "orderedList" || n.type === "listItem" || n.type === "blockquote" || n.type === "table" || n.type === "tableRow" || n.type === "tableCell" || n.type === "tableHeader"
    ? inner.join("\n") : inner.join("");
}
export function stats(doc: PNode) {
  const text = plainText(doc);
  return { words: (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu) ?? []).length, chars: [...text.replace(/\n/g, "")].length, charsNoSpaces: [...text.replace(/\s/g, "")].length };
}
/** What a paragraph actually gets, once the document's defaults fill the blanks. Headings and list items don't take the first-line indent. */
/** The code look, a paragraph in a code style's (the writer's Code style: Courier New, 2 pt under the body, never under
 *  8), in every story: what its words say of themselves is read against it (docx-import.ts, extensions.ts WordCode). */
export const CODE_FONT = "Courier New";
export const codeSize = (body: number) => Math.max(8, body - 2);
/** What a paragraph is, for the spacing it has when it says none of its own: a code-style paragraph's is the code
 *  look's (the Code style the writer makes: single lines, no space before or after, no first-line indent). */
export type ParaKind = "body" | "heading" | "item" | "cell" | "quote" | "code";
export function resolvePara(attrs: ParaAttrs | undefined, s: DocSettings, kind: ParaKind = "body") {
  const a = attrs ?? {}, flow = kind === "body" || kind === "quote";
  return {
    textAlign: a.textAlign ?? "left",
    lineHeight: a.lineHeight ?? (kind === "code" ? 1 : s.lineHeight),
    spaceBefore: a.spaceBefore ?? (kind === "heading" ? HEADING_SPACE.before : flow ? s.spaceBefore : 0),
    spaceAfter: a.spaceAfter ?? (kind === "heading" ? HEADING_SPACE.after : flow ? s.spaceAfter : kind === "item" ? Math.min(s.spaceAfter, 4) : 0),
    indentLeft: a.indentLeft ?? 0,
    indentFirst: a.indentFirst ?? (kind === "body" ? s.indentFirst : 0),
  };
}
/** How close two worked-out values of a paragraph's look are to be one (docx-import.ts paraAttrs reads a value within
 *  this of the document's own as none of its own). */
const LOOK_NEAR: Record<string, number> = { lineHeight: 0.011, spaceBefore: 0.26, spaceAfter: 0.26, indentLeft: 0.26, indentFirst: 0.26 };
/** Whether two paragraphs' worked-out looks are the same (resolvePara's values, alignment exactly). */
export const sameLook = (a: ReturnType<typeof resolvePara>, b: ReturnType<typeof resolvePara>) => a.textAlign === b.textAlign && (Object.keys(LOOK_NEAR) as (keyof typeof a)[]).every((k) => Math.abs((a[k] as number) - (b[k] as number)) <= LOOK_NEAR[k]);
/** The look of a paragraph that goes on under a number at `level` (its item's later paragraph): an item's, lined up
 *  under the number's text (resolvePara "item", the list's indent). */
export const linedLook = (level: number, a: ParaAttrs | undefined, s: DocSettings) => ({ ...resolvePara({ textAlign: a?.textAlign ?? null }, s, "item"), indentLeft: LIST_INDENT * (level + 1) });
/** The attributes such a paragraph takes out of every list, so it looks as it did (its look written out where a body
 *  paragraph's would be another, as the importer reads them back: none of its own where the document's own is the same). */
export function linedAttrs(level: number, a: ParaAttrs | undefined, s: DocSettings): ParaAttrs {
  const want = linedLook(level, a, s), body = resolvePara({}, s, "body"), out: ParaAttrs = { indentLeft: want.indentLeft };
  for (const k of ["lineHeight", "spaceBefore", "spaceAfter", "indentFirst"] as const) if (Math.abs(want[k] - body[k]) > LOOK_NEAR[k]) out[k] = want[k];
  return out;
}
/** The one rule lists are numbered by: the writer's (docx-write.ts numFor) and Track changes' naming of the lists made
 *  here when a change is decided (track.ts decide), so the two never differ (review round 23). A list goes on in the
 *  numbering of the nearest list round it that has its numbering already (`has`), reached through lists standing for
 *  levels Word skips (a list whose first item holds only the list inside it) that have none yet, when that one is the
 *  same kind; the lists on the way are numbered with it. `above`: the lists round it, the outermost first; `firstIn`: a
 *  list's first item's first child. `from`: that list, or null (a numbering of its own); `between`: those on the way. */
export function listNumbering<N>(above: readonly N[], node: N, has: (n: N) => boolean, firstIn: (n: N) => unknown, kind: (n: N) => string): { from: N | null; between: N[] } {
  const between: N[] = [];
  let inner = node;
  for (let k = above.length - 1; k >= 0; k--) {
    const up = above[k];
    if (has(up)) return { from: kind(up) === kind(node) ? up : null, between };
    if (firstIn(up) !== inner) break;
    between.push(up);
    inner = up;
  }
  return { from: null, between };
}
/** A font size as the editor stores it ("14pt", or "16px" from a paste) in points. */
export const ptOf = (v: unknown) => { const n = parseFloat(String(v ?? "")); return n > 0 ? (/px\s*$/i.test(String(v)) ? n * 0.75 : n) : 0; };
export const dataUrlBytes = (url: string): { type: string; bytes: Uint8Array } | null => {
  const m = /^data:([\w/+.-]+);base64,(.*)$/s.exec(url);
  if (!m) return null;
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { type: m[1], bytes };
};
export const toDataUrl = (type: string, bytes: Uint8Array) => {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(bin)}`;
};

// One canonical shape for comparing documents (tests, "did anything change"): text runs with the same marks joined,
// marks in a fixed order, empty attributes and empty content dropped.
// What a block remembers about its Word source (wid, numId, the run it came from) is bookkeeping, not content: left out.
const MARK_ORDER = ["link", "bold", "italic", "underline", "strike", "code", "subscript", "superscript", "textStyle", "highlight"];
const BOOKKEEPING = new Set(["wid", "numId", "colwidth", "nid"]);
export function normalizeDoc(n: PNode): PNode {
  const out: PNode = { type: n.type };
  const attrs = Object.fromEntries(Object.entries(n.attrs ?? {}).sort(([a], [b]) => a.localeCompare(b)).filter(([k, v]) => v !== null && v !== undefined && !(k === "colspan" && v === 1) && !(k === "rowspan" && v === 1) && !BOOKKEEPING.has(k) && !(k === "id" && n.type.startsWith("island")) && !(k === "xml" && n.type === "island" && n.attrs?.kind === "break")));
  if (Object.keys(attrs).length) out.attrs = attrs;
  if (n.text !== undefined) out.text = n.text;
  const marks = n.marks?.filter((m) => m.type !== "wrun");
  if (marks?.length) out.marks = [...marks].sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type)).map((m) => {
    const a = "attrs" in m && m.attrs ? Object.fromEntries(Object.entries(m.attrs).filter(([, v]) => v !== null && v !== undefined)) : null;
    return (a && Object.keys(a).length ? { type: m.type, attrs: a } : { type: m.type }) as Mark;
  });
  const kids: PNode[] = [];
  for (const c of (n.content ?? []).map(normalizeDoc)) {
    const last = kids[kids.length - 1];
    if (c.type === "text" && last?.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(c.marks ?? [])) last.text = (last.text ?? "") + (c.text ?? "");
    else if (c.type !== "text" || c.text) kids.push(c);
  }
  if (kids.length) out.content = kids;
  return out;
}
