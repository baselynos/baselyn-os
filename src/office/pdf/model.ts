// The PDF editor's edit model. No DOM, no pdf-lib: the screen, the worker that writes the file and the tests share it.
// Rules it keeps:
//  - Everything the user adds is an object on a page, in PDF points, origin bottom-left, in the page's own (unrotated)
//    user space, so it stays glued to the page content when the page is turned. `rot` turns a box so it reads upright
//    in the view it was placed in.
//  - Pages are a list of references (the opened file's page N, a page of another PDF, a blank). Nothing is copied or
//    rewritten until the file is saved (ops.ts does that, in place, so a fillable form keeps working).
//  - A Doc is never changed in place: every action makes a new one, which is what undo / redo step through.

import { OS_AUTHOR, PDF_EDIT_MAX, isOsAuthor, mb } from "../../lib/office.ts";
import type { Edits } from "./ops.ts";

/** Written into every PDF the OS saves; a file that carries it was last written here, so it isn't "imported" any more.
 *  It is this OS's name, which the worker can't read off the page: run.ts sends it along with each call. */
export let PRODUCER = OS_AUTHOR;
export const setProducer = (name: unknown) => { if (typeof name === "string" && name) PRODUCER = name; };
export const isOurs = (producer: string) => producer === PRODUCER || isOsAuthor(producer);
/** Over PDF_EDIT_MAX a PDF opens to read, not to edit (every save rewrites the whole file in memory). */
export function editDecision(size: number): { edit: boolean; why: string | null } {
  return size > PDF_EDIT_MAX ? { edit: false, why: `This PDF is ${mb(size)}. PDFs over ${mb(PDF_EDIT_MAX)} open to read here, not to edit.` } : { edit: true, why: null };
}

// ── Geometry ─────────────────────────────────────────────
export type Mat = [number, number, number, number, number, number]; // x' = a·x + c·y + e, y' = b·x + d·y + f
export type Box = [number, number, number, number];                 // a page's visible box in user space: x0, y0, x1, y1
export type Rect = [number, number, number, number];                // x, y, w, h (bottom-left corner)
export const mul = (m: Mat, n: Mat): Mat => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
export const inv = (m: Mat): Mat => { const k = m[0] * m[3] - m[1] * m[2]; return [m[3] / k, -m[1] / k, -m[2] / k, m[0] / k, (m[2] * m[5] - m[3] * m[4]) / k, (m[1] * m[4] - m[0] * m[5]) / k]; };
export const at = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export const norm = (deg: number) => (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
const ROT: Record<number, [number, number]> = { 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] }; // cos, sin
export const rotMat = (deg: number, x = 0, y = 0): Mat => { const [c, s] = ROT[norm(deg)]; return [c, s, -s, c, x, y]; };

/** User space → CSS pixels for a page shown turned `rot` degrees clockwise at `scale` (the same maths as pdf.js's viewport). */
export function viewMatrix(box: Box, rot: number, scale: number): Mat {
  const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2, r = norm(rot);
  const [a, b, c, d] = r === 90 ? [0, 1, 1, 0] : r === 180 ? [-1, 0, 0, 1] : r === 270 ? [0, -1, -1, 0] : [1, 0, 0, -1];
  const ox = (a === 0 ? Math.abs(cy - box[1]) : Math.abs(cx - box[0])) * scale, oy = (a === 0 ? Math.abs(cx - box[0]) : Math.abs(cy - box[1])) * scale;
  return [a * scale, b * scale, c * scale, d * scale, ox - a * scale * cx - c * scale * cy, oy - b * scale * cx - d * scale * cy];
}
export const viewSize = (box: Box, rot: number, scale: number): [number, number] => { const w = (box[2] - box[0]) * scale, h = (box[3] - box[1]) * scale; return norm(rot) % 180 ? [h, w] : [w, h]; };

// ── Pages ────────────────────────────────────────────────
// src: "base" = the opened file; "blank"; anything else = a key of the other PDFs brought in this session.
export type PageRef = { id: string; src: string; index: number; rot: number; box: Box; rotate: number };
export const pageTurn = (p: PageRef) => norm(p.rotate + p.rot); // how the saved page is turned

/** Page references for an untouched file (ids "b0", "b1"…): the starting point of every page operation. */
export const baseRefs = (pages: { box: Box; rotate: number }[]): PageRef[] => pages.map((p, i) => ({ id: `b${i}`, src: "base", index: i, rot: 0, box: p.box, rotate: p.rotate }));

// ── Objects ──────────────────────────────────────────────
export type Pt = [number, number, number]; // x, y, pressure 0…1
export type FontName = "Helvetica" | "Times" | "Courier";
export type MarkKind = "highlight" | "underline" | "strike";
export type StampKind = "check" | "cross" | "dot" | "line";
type Base = { id: string; page: string };
export type Ink = Base & { type: "ink"; tool: "pen" | "highlighter"; color: string; size: number; points: Pt[]; real: boolean };
export type Mark = Base & { type: "mark"; kind: MarkKind; color: string; rects: Rect[]; text?: Rect[]; author?: string; date?: string }; // text: the words' boxes (the annotation's /QuadPoints); rects: what's drawn
export type TextObj = Base & { type: "text"; x: number; y: number; rot: number; text: string; size: number; color: string; font: FontName; comb?: number; w?: number };
export type Stamp = Base & { type: "stamp"; kind: StampKind; x: number; y: number; w: number; h: number; rot: number; color: string };
export type ImageObj = Base & { type: "image"; image: string; x: number; y: number; w: number; h: number; rot: number; sig?: boolean };
/** A sticky note (a Text annotation, comments.ts), or a reply to a comment (`replyTo`: an existing comment's key, or a note's id). */
export type NoteObj = Base & { type: "note"; x: number; y: number; w: number; h: number; rot: number; text: string; author: string; date: string; color: string; replyTo?: string };
/** A line of the page's own text, changed (textedit.ts): its old glyphs come out on save and `text` is written in their
 *  place, in the line's own font when `reuse` (and it can), else the closest standard font. */
export type TextEditObj = Base & { type: "textedit"; rect: Rect; trm: Mat; old: string; text: string; size: number; color: string; font: FontName; bold: boolean; italic: boolean; reuse: boolean; fontRes: string; embedded: boolean; standard: boolean; inForm: boolean; base: string };
export type Obj = Ink | Mark | TextObj | Stamp | ImageObj | NoteObj | TextEditObj;
export type BoxObj = TextObj | Stamp | ImageObj | NoteObj;
export type FieldValue = string | boolean | string[];
/** A field name looked up in a plain object (round 22): only the object's own entries, so a field called
 *  "constructor", "toString" or "__proto__" is a name like any other (never a property every object inherits). */
export const own = <T,>(o: Readonly<Record<string, T>> | null | undefined, k: string): T | undefined => (o != null && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
/** Whether a plain object has an entry of its own for a field name (never an inherited property). */
export const hasOwn = (o: object | null | undefined, k: string): boolean => o != null && Object.prototype.hasOwnProperty.call(o, k);
/** An entry keyed by a field name, defined (never assigned: `o["__proto__"] = v` would set the object's prototype). */
export function put<T>(o: Record<string, T>, k: string, v: T): Record<string, T> { Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true }); return o; }

export type Doc = { pages: PageRef[]; objects: Obj[]; form: Record<string, FieldValue>; flattenForm: boolean; dropAnnots: string[]; stamps: PageStamp[]; outline: Bookmark[] | null; labels: LabelRange[] | null }; // dropAnnots: comments in the file to take out; outline / labels: null = as the file has them
/** What a save writes: the whole edit model (every part of a Doc that changes the file), plus what the screen adds
 *  (pictures, other PDFs' bytes, the author and the file's name). The one place the editor builds a save from, so a
 *  part of the model can't be left out of it. */
export function editsFrom(d: Doc, o: { objects?: Obj[]; images?: Edits["images"]; sources?: Edits["sources"]; author?: string; fileName?: string } = {}): Edits {
  return { pages: d.pages, objects: o.objects ?? d.objects, form: d.form, flattenForm: d.flattenForm, dropAnnots: d.dropAnnots, stamps: d.stamps, outline: d.outline, labels: d.labels, images: o.images ?? {}, sources: o.sources ?? {}, author: o.author, fileName: o.fileName };
}
/** A search hit's box as a redaction mark: a little wider than its glyphs, never taller (in tightly set text a taller
 *  mark would touch the lines above and below, and the any-overlap rule would take their words too). */
export const searchMark = (r: Rect): Rect => [r[0] - 0.4, r[1], r[2] + 0.8, r[3]];
export const emptyDoc = (pages: PageRef[]): Doc => ({ pages, objects: [], form: {}, flattenForm: false, dropAnnots: [], stamps: [], outline: null, labels: null });

// ── Bookmarks (§12.3.3) and page labels (§12.4.2) ──
/** A bookmark: a jump to a page (its id in the page list) and how far up it, or to a web address. */
export type Bookmark = { id: string; title: string; page: string | null; top: number | null; open: boolean; uri?: string; other?: boolean; kids: Bookmark[] }; // other: a kind of jump this keeps only while the outline isn't edited
/** A range of page labels: from page `start` (zero-based, in the document's order) on, numbered `style` from `first`, after `prefix`. */
export type LabelRange = { start: number; style: "D" | "R" | "r" | "A" | "a" | ""; prefix: string; first: number };
const roman = (n: number) => { let out = ""; for (const [v, s] of [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]] as [number, string][]) while (n >= v) { out += s; n -= v; } return out; };
const letters = (n: number) => { const k = Math.floor((n - 1) / 26) + 1, ch = String.fromCharCode(97 + ((n - 1) % 26)); return ch.repeat(k); }; // a…z, aa…zz (§12.4.2)
/** Page i's label (zero-based), or "" when the document has none for it. */
export function pageLabel(ranges: LabelRange[] | null | undefined, i: number): string {
  const r = [...(ranges ?? [])].sort((a, b) => a.start - b.start).filter((x) => x.start <= i).pop();
  if (!r) return "";
  const n = r.first + (i - r.start);
  const num = r.style === "D" ? String(n) : r.style === "R" ? roman(n).toUpperCase() : r.style === "r" ? roman(n) : r.style === "A" ? letters(n).toUpperCase() : r.style === "a" ? letters(n) : "";
  return r.prefix + num;
}

// ── Page stamps: page numbers, headers and footers, Bates numbers, watermarks (drawn on every chosen page on save) ──
export type StampPos = "tl" | "tc" | "tr" | "bl" | "bc" | "br" | "center";
export type PageStamp = {
  id: string; kind: "text" | "number" | "bates" | "watermark" | "picture";
  text: string;            // text, number and watermark: may hold {page} {pages} {date} {file}; Bates: the prefix
  suffix?: string; digits?: number; start: number; // Bates: prefix + number (zero-padded to digits) + suffix; numbers count from start
  pos: StampPos; size: number; color: string; opacity: number; font: FontName; bold?: boolean; margin: number;
  angle: number;           // a watermark's slope, degrees (45 = rising)
  pages: string;           // "" = every page, else ranges like "2-"
  image?: string; scale?: number; // a picture watermark: its key, and its width as a share of the page's
};
/** Which pages (zero-based, in the document's order) a stamp goes on. */
export const stampPages = (s: PageStamp, count: number): number[] => (s.pages.trim() ? [...new Set(parseRange(s.pages, count) ?? [])].sort((a, b) => a - b) : Array.from({ length: count }, (_, i) => i));
/** A stamp's words on the k-th page it's on (page n of total in the document). */
export function stampText(s: PageStamp, n: number, total: number, k: number, file: string, today = new Date()): string {
  if (s.kind === "bates") return `${s.text}${String(s.start + k).padStart(Math.max(1, s.digits ?? 6), "0")}${s.suffix ?? ""}`;
  const page = s.kind === "number" ? s.start + n - 1 : n;
  return s.text.replace(/\{page\}/g, String(page)).replace(/\{pages\}/g, String(s.kind === "number" ? total + s.start - 1 : total)).replace(/\{date\}/g, formatDate(today, "mm/dd/yyyy")).replace(/\{file\}/g, file.replace(/\.pdf$/i, ""));
}
/** Where a stamp's text starts (its baseline origin, in the page's user space) and how it's turned, so it reads upright
 *  in the page's saved orientation. `w` = its width at `size`, in points. */
export function stampPlace(s: PageStamp, box: Box, turn: number, w: number, h = s.size): { x: number; y: number; rot: number } {
  const [W, H] = viewSize(box, turn, 1), m = s.margin, a = s.kind === "watermark" || s.kind === "picture" ? s.angle : 0;
  let vx: number, vy: number; // the baseline origin in the view (y down)
  if (s.pos === "center" || s.kind === "watermark" || s.kind === "picture") {
    const r = (a * Math.PI) / 180, dir = [Math.cos(r), -Math.sin(r)], up = [-Math.sin(r), -Math.cos(r)], c = [W / 2, H / 2], lift = s.kind === "picture" ? h / 2 : h * 0.35;
    vx = c[0] - (dir[0] * w) / 2 - up[0] * lift; vy = c[1] - (dir[1] * w) / 2 - up[1] * lift;
  } else {
    vx = s.pos[1] === "l" ? m : s.pos[1] === "c" ? (W - w) / 2 : W - m - w;
    vy = s.pos[0] === "t" ? m + h * 0.8 : H - m - h * 0.2;
  }
  const [x, y] = at(inv(viewMatrix(box, turn, 1)), vx, vy);
  return { x, y, rot: norm(turn) + a };
}

let seq = 0;
export const uid = (p = "o") => `${p}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// ── Text boxes ───────────────────────────────────────────
export const LINE = 1.2;   // line height, in font sizes
export const ASCENT = 0.9; // baseline below the top of its line, in font sizes
export const textLines = (o: TextObj) => (o.comb ? [o.text.replace(/\n/g, " ")] : o.text.split("\n"));
export const textHeight = (o: TextObj) => textLines(o).length * o.size * LINE;
/** A box's local frame (origin = its bottom-left corner, turned by `rot`) → user space. */
export const objMatrix = (o: { x: number; y: number; rot: number }): Mat => rotMat(o.rot, o.x, o.y);
/** Where line `i` starts (its baseline), in the box's local frame. */
export const baseline = (o: TextObj, i: number): [number, number] => [0, textHeight(o) - (i * LINE + ASCENT) * o.size];
/** A text box whose first line is centred on the point that was clicked, reading upright in a view turned `rot`. */
export function textAt(page: string, x: number, y: number, rot: number, o: Partial<TextObj> = {}): TextObj {
  const t: TextObj = { id: uid(), page, type: "text", x: 0, y: 0, rot: norm(rot), text: "", size: 12, color: "#111111", font: "Helvetica", ...o };
  const [ax, ay] = at(rotMat(t.rot, x, y), 0, (t.size * LINE) / 2 - textHeight(t)); // the anchor sits a box-height under the first line's top
  return { ...t, x: ax, y: ay };
}
/** New text for a box, keeping its top-left corner where it was (a box grows downward). */
export function withText(o: TextObj, patch: Partial<TextObj>): TextObj {
  const n = { ...o, ...patch }, dh = textHeight(n) - textHeight(o);
  const [x, y] = at(objMatrix(o), 0, -dh);
  return { ...n, x, y };
}
/** The corner (bottom-left, in its own frame) of a w × h box centred on a point and turned `rot`. */
export const centred = (x: number, y: number, w: number, h: number, rot: number): { x: number; y: number; rot: number } => { const [ax, ay] = at(rotMat(rot, x, y), -w / 2, -h / 2); return { x: ax, y: ay, rot: norm(rot) }; };
export const combCells = (o: TextObj): string[] => Array.from(textLines(o)[0]).slice(0, o.comb ?? 0);

export const boxSize = (o: BoxObj, measure?: (o: TextObj) => number): [number, number] => (o.type === "text" ? [o.comb ? o.w ?? 120 : measure ? measure(o) : 0, textHeight(o)] : [o.w, o.h]);
/** An object's bounds in user space (its box, or what it covers). */
export function bounds(o: Obj, measure?: (o: TextObj) => number): Rect {
  let pts: [number, number][];
  if (o.type === "ink") pts = o.points.map((p) => [p[0], p[1]]);
  else if (o.type === "mark") pts = o.rects.flatMap((r) => [[r[0], r[1]], [r[0] + r[2], r[1] + r[3]]] as [number, number][]);
  else if (o.type === "textedit") pts = [[o.rect[0], o.rect[1]], [o.rect[0] + o.rect[2], o.rect[1] + o.rect[3]]];
  else { const [w, h] = boxSize(o, measure), m = objMatrix(o); pts = [at(m, 0, 0), at(m, w, 0), at(m, w, h), at(m, 0, h)]; }
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), pad = o.type === "ink" ? o.size / 2 : 0;
  const x0 = Math.min(...xs) - pad, y0 = Math.min(...ys) - pad;
  return [x0, y0, Math.max(...xs) + pad - x0, Math.max(...ys) + pad - y0];
}
export function moved<T extends Obj>(o: T, dx: number, dy: number): T {
  if (o.type === "ink") return { ...o, points: o.points.map((p) => [p[0] + dx, p[1] + dy, p[2]] as Pt) };
  if (o.type === "mark") return { ...o, rects: o.rects.map((r) => [r[0] + dx, r[1] + dy, r[2], r[3]] as Rect) };
  if (o.type === "textedit") return o; // a changed line stays where the line is
  return { ...o, x: o.x + dx, y: o.y + dy };
}
/** Rows of a selection's rectangles joined where they touch, so a highlight is one fill per line and never doubles up. */
export function mergeRects(rects: Rect[]): Rect[] {
  const out: Rect[] = [];
  for (const r of rects.filter((r) => r[2] > 0.2 && r[3] > 0.2).sort((a, b) => a[0] - b[0])) {
    const hit = out.find((o) => Math.abs(o[1] - r[1]) < Math.min(o[3], r[3]) * 0.5 && Math.abs(o[3] - r[3]) < Math.max(o[3], r[3]) * 0.6 && r[0] <= o[0] + o[2] + r[3] * 0.35 && r[0] + r[2] >= o[0] - r[3] * 0.35);
    if (!hit) { out.push([...r] as Rect); continue; }
    const x0 = Math.min(hit[0], r[0]), y0 = Math.min(hit[1], r[1]);
    hit[2] = Math.max(hit[0] + hit[2], r[0] + r[2]) - x0; hit[3] = Math.max(hit[1] + hit[3], r[1] + r[3]) - y0; hit[0] = x0; hit[1] = y0;
  }
  return out.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
}

const WINANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
/** Whether the standard PDF fonts can write this text (Western European only). */
export const canEncode = (s: string) => Array.from(s).every((ch) => { const c = ch.codePointAt(0)!; return c === 10 || c === 9 || (c >= 32 && c <= 126) || (c >= 160 && c <= 255) || WINANSI_EXTRA.includes(ch); });

// ── Actions (each returns a new Doc) ─────────────────────
export const addObj = (d: Doc, ...o: Obj[]): Doc => ({ ...d, objects: [...d.objects, ...o] });
export const setObj = (d: Doc, o: Obj): Doc => ({ ...d, objects: d.objects.map((x) => (x.id === o.id ? o : x)) });
export const dropObj = (d: Doc, ids: string[]): Doc => ({ ...d, objects: d.objects.filter((o) => !ids.includes(o.id)) });
export const setField = (d: Doc, name: string, v: FieldValue): Doc => ({ ...d, form: { ...d.form, [name]: v } });

const clampAt = (n: number, len: number) => Math.max(0, Math.min(len, Math.round(n)));
export function movePage(d: Doc, from: number, to: number): Doc {
  if (from === to || from < 0 || from >= d.pages.length) return d;
  const pages = [...d.pages], [p] = pages.splice(from, 1);
  pages.splice(Math.max(0, Math.min(pages.length, to)), 0, p);
  return { ...d, pages };
}
/** Turn pages clockwise by `by` degrees (ids = which; null = all). */
export const turnPages = (d: Doc, ids: string[] | null, by: number): Doc => ({ ...d, pages: d.pages.map((p) => (!ids || ids.includes(p.id) ? { ...p, rot: norm(p.rot + by) } : p)) });
/** Delete pages (never the last one left) and whatever was drawn on them. */
export function deletePages(d: Doc, ids: string[]): Doc {
  const pages = d.pages.filter((p) => !ids.includes(p.id));
  if (!pages.length || pages.length === d.pages.length) return d;
  return { ...d, pages, objects: d.objects.filter((o) => !ids.includes(o.page)) };
}
export const blankPage = (w = 612, h = 792): PageRef => ({ id: uid("p"), src: "blank", index: -1, rot: 0, box: [0, 0, w, h], rotate: 0 });
export function insertPages(d: Doc, index: number, pages: PageRef[]): Doc {
  const next = [...d.pages];
  next.splice(clampAt(index, next.length), 0, ...pages);
  return { ...d, pages: next };
}
/** Keep only these pages, in this order (extract). */
export const keepPages = (d: Doc, ids: string[]): Doc => { const pages = ids.map((id) => d.pages.find((p) => p.id === id)).filter((p): p is PageRef => !!p); return pages.length ? { ...d, pages, objects: d.objects.filter((o) => ids.includes(o.page)) } : d; };

/** "1-3, 5, 8-" → zero-based page numbers within 1…count, in the order written; null when it can't be read. */
export function parseRange(text: string, count: number): number[] | null {
  const out: number[] = [];
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)?(?:\s*[-–]\s*(\d+)?)?$/);
    if (!m || (m[1] === undefined && m[2] === undefined)) return null;
    const a = m[1] ? +m[1] : 1, b = part.match(/[-–]/) ? (m[2] ? +m[2] : count) : a;
    if (a < 1 || b < 1 || a > count || b > count) return null;
    for (let i = a; a <= b ? i <= b : i >= b; i += a <= b ? 1 : -1) out.push(i - 1);
  }
  return out.length ? out : null;
}
/** Split by ranges: "1-3, 4-6, 7-" → one group per comma (or semicolon), each a range or a page; null = can't be read. */
export function parseSplit(text: string, count: number): number[][] | null {
  const parts = text.split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out: number[][] = [];
  for (const p of parts) { const g = parseRange(p.replace(/\s+/g, ""), count); if (!g) return null; out.push(g); }
  return out;
}
/** Split every n pages: 10 pages every 3 → [0,1,2] [3,4,5] [6,7,8] [9]. */
export const splitEvery = (count: number, n: number): number[][] => { const k = Math.max(1, Math.floor(n)), out: number[][] = []; for (let i = 0; i < count; i += k) out.push(Array.from({ length: Math.min(k, count - i) }, (_, j) => i + j)); return out; };
/** "pages 1-3", "page 4", "pages 1, 3, 5": how a group of pages (zero-based) is named in a file name. */
export function pagesLabel(g: number[]): string {
  const n = g.map((i) => i + 1);
  if (n.length === 1) return `page ${n[0]}`;
  if (n.every((x, i) => !i || x === n[i - 1] + 1)) return `pages ${n[0]}-${n[n.length - 1]}`;
  return n.length <= 4 ? `pages ${n.join(", ")}` : `${n.length} pages`;
}

// ── Undo / redo ──────────────────────────────────────────
export type History = { now: Doc; past: Doc[]; future: Doc[]; tag: string | null };
const LIMIT = 200;
export const startHistory = (now: Doc): History => ({ now, past: [], future: [], tag: null });
/** One step. Steps with the same `tag` in a row (typing in one field) fold into one. */
export function commit(h: History, next: Doc, tag: string | null = null): History {
  if (next === h.now) return h;
  if (tag && tag === h.tag && h.past.length) return { ...h, now: next, future: [] };
  return { now: next, past: [...h.past, h.now].slice(-LIMIT), future: [], tag };
}
export const undo = (h: History): History => (h.past.length ? { now: h.past[h.past.length - 1], past: h.past.slice(0, -1), future: [h.now, ...h.future], tag: null } : h);
export const redo = (h: History): History => (h.future.length ? { now: h.future[0], past: [...h.past, h.now], future: h.future.slice(1), tag: null } : h);
export const changed = (h: History, first: Doc) => h.now !== first;

// ── Dates (stamps and date fields) ───────────────────────
export const DATE_FORMATS = ["mm/dd/yyyy", "m/d/yyyy", "dd/mm/yyyy", "yyyy-mm-dd", "mmm d, yyyy", "mmmm d, yyyy", "d mmm yyyy"] as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** A date or time pattern as the Acrobat form helpers write it (AFDate_FormatEx, AFTime_FormatEx; case matters: m is
 *  the month, M the minute): its parts in order, each a field (yyyy, yy, mmmm, mmm, mm, m, dddd, ddd, dd, d, HH, H,
 *  hh, h, MM, M, ss, s, tt, t) or a character written as it is (\x writes x). */
type DatePart = { k: string } | { lit: string };
function dateParts(fmt: string): DatePart[] {
  const out: DatePart[] = [];
  for (let i = 0; i < fmt.length;) {
    if (fmt[i] === "\\" && i + 1 < fmt.length) { out.push({ lit: fmt[i + 1] }); i += 2; continue; }
    const m = fmt.slice(i).match(/^(yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|HH|H|hh|h|MM|M|ss|s|tt|t)/);
    if (m) { out.push({ k: m[1] }); i += m[1].length; } else { out.push({ lit: fmt[i] }); i++; }
  }
  return out;
}
/** Whether a pattern is a whole calendar date and nothing else (a year, a month and a day; no time). */
export const wholeDate = (fmt: string) => { const k = dateParts(fmt).flatMap((p) => ("k" in p ? [p.k] : [])); return k.some((x) => x[0] === "y") && k.some((x) => x[0] === "m") && k.some((x) => x === "d" || x === "dd") && !k.some((x) => /^[HhMst]/.test(x)); };
/** A calendar date and a time of day, as written (round 19: no Date, no time zone, no daylight saving: 02:30 on the
 *  night the clocks go forward is 02:30). Months 1–12. */
export type Cal = { y: number; mo: number; d: number; H: number; M: number; S: number };
const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
/** How many days a month has (a year's own February). */
export const daysIn = (y: number, mo: number) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1] ?? 0;
/** The day of the week (0 Sunday), worked out from the date alone (the Gregorian calendar). */
const weekday = (y: number, mo: number, d: number) => { const t = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4]; const yy = mo < 3 ? y - 1 : y; return (((yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) + t[mo - 1] + d) % 7) + 7) % 7; };
/** A clock's local date and time as a calendar date (today's date for a stamp; nothing is worked out with it). */
export const calOf = (d: Date): Cal => ({ y: d.getFullYear(), mo: d.getMonth() + 1, d: d.getDate(), H: d.getHours(), M: d.getMinutes(), S: d.getSeconds() });
/** Format a date (and time) the way the form helpers write it ("mm/dd/yyyy", "d-mmm-yy", "m/d/yy h:MM tt"…). */
export function formatDate(at: Date | Cal, fmt: string): string {
  const c = at instanceof Date ? calOf(at) : at, h12 = ((c.H + 11) % 12) + 1;
  return dateParts(fmt).map((p) => {
    if ("lit" in p) return p.lit;
    switch (p.k) {
      case "yyyy": return pad(c.y, 4);
      case "yy": return pad(((c.y % 100) + 100) % 100);
      case "mmmm": return MONTHS[c.mo - 1];
      case "mmm": return MONTHS[c.mo - 1].slice(0, 3);
      case "mm": return pad(c.mo);
      case "m": return String(c.mo);
      case "dddd": return DAYS[weekday(c.y, c.mo, c.d)];
      case "ddd": return DAYS[weekday(c.y, c.mo, c.d)].slice(0, 3);
      case "dd": return pad(c.d);
      case "d": return String(c.d);
      case "HH": return pad(c.H);
      case "H": return String(c.H);
      case "hh": return pad(h12);
      case "h": return String(h12);
      case "MM": return pad(c.M);
      case "M": return String(c.M);
      case "ss": return pad(c.S);
      case "s": return String(c.S);
      case "tt": return c.H < 12 ? "am" : "pm";
      default: return c.H < 12 ? "a" : "p"; // t
    }
  }).join("");
}
const SEP = /[\s/\-.,:]/;
/** Read a date (and time) typed for a pattern, part by part as the pattern goes (round 19: its own fields, literals and
 *  widths): a number where it has a number (as many digits as the field takes: yyyy four, the rest one or two;
 *  exactly the field's width where the next field follows with nothing between, so yyyymmdd reads 20261012), a month
 *  by name (three letters or more) or number where it has mmm or mmmm, a weekday name passed over, a literal for
 *  itself, and one separator (space / - . , :) for another. A year left off is this year (a pattern without a year
 *  takes any day a year has, 29 February too); a time left off is midnight, a day left out of a pattern without one is
 *  the 1st; a two-digit year is 2000–2049 below 50, 1950–1999 from it; am or pm turns 1–12 o'clock round, and a
 *  24-hour time is taken in a 12-hour pattern. Anything else (a part missing, one too many, a 13th month, 31 February,
 *  24:00, a letter where a number goes, a literal that isn't there) is no date: null. */
export function parseDate(text: string, fmt: string, now: Cal = calOf(new Date())): Cal | null {
  const s = text.trim(), parts = dateParts(fmt), keys = parts.flatMap((p) => ("k" in p ? [p.k] : []));
  if (!s || !keys.length) return null;
  let i = 0, y: number | undefined, mo: number | undefined, d: number | undefined, H: number | undefined, M: number | undefined, S: number | undefined, pm: boolean | undefined;
  const digitsAt = () => { let j = i; while (j < s.length && /\d/.test(s[j])) j++; return j - i; };
  const word = () => { let j = i; while (j < s.length && /[A-Za-z]/.test(s[j])) j++; return s.slice(i, j).toLowerCase(); };
  const numeric = (k: string) => /^(yyyy|yy|mm|m|dd|d|HH|H|hh|h|MM|M|ss|s)$/.test(k);
  const take = (n: number) => { const v = +s.slice(i, i + n); i += n; return v; };
  const ampm = () => { const w = word().replace(/\./g, ""); if (/^(a|am|p|pm)$/.test(w)) { i += w.length; if (s[i] === ".") i++; pm = w[0] === "p"; return true; } return false; };
  for (let pi = 0; pi < parts.length; pi++) {
    const p = parts[pi];
    if (i >= s.length) { if ("k" in p && /^(m|mm|mmm|mmmm|d|dd)$/.test(p.k)) return null; continue; } // (what's left of the pattern: a year, a time, literals)
    if ("lit" in p) {
      if (s[i].toLowerCase() === p.lit.toLowerCase()) { i++; continue; }
      if (SEP.test(p.lit) && SEP.test(s[i])) { while (i < s.length && SEP.test(s[i])) i++; continue; }
      if (/\s/.test(p.lit)) continue; // (a space the typing left out)
      return null;
    }
    const k = p.k, next = parts[pi + 1], prev = parts[pi - 1], tight = (!!next && "k" in next && numeric(next.k)) || (!!prev && "k" in prev && numeric(prev.k)); // (packed: a field next to another with nothing between takes its whole width, the last of the run too)
    if (numeric(k)) {
      const n = digitsAt(), max = k === "yyyy" ? 4 : k === "yy" ? 4 : 2, want = tight ? (k === "yyyy" ? 4 : 2) : 0;
      if (!n) { if (/^[yHhMs]/.test(k) && !(k[0] === "y" && keys.some((x) => /^[md]/.test(x)) && keys.indexOf(k) < keys.findIndex((x) => /^[md]/.test(x)))) { if (k[0] === "y") continue; if (/^[Hh]/.test(k) || H !== undefined) continue; } return null; }
      if (want ? n < want : n > max) return null;
      const v = take(want || n);
      if (k[0] === "y") y = (want || n) <= 2 ? (v < 50 ? 2000 + v : 1900 + v) : v;
      else if (k[0] === "m") mo = v; else if (k[0] === "d") d = v; else if (/^[Hh]/.test(k)) H = v; else if (k[0] === "M") M = v; else S = v;
    } else if (k === "mmmm" || k === "mmm") {
      const w = word();
      if (w.length >= 3) { const at = MONTHS.findIndex((x) => x.toLowerCase().startsWith(w)); if (at < 0) return null; mo = at + 1; i += w.length; }
      else { const n = digitsAt(); if (!n || n > 2) return null; mo = take(n); }
    } else if (k === "dddd" || k === "ddd") { const w = word(); if (w.length >= 3 && DAYS.some((x) => x.toLowerCase().startsWith(w))) i += w.length; else if (w) return null; }
    else if (k === "tt" || k === "t") { if (H !== undefined) ampm(); }
  }
  while (i < s.length && /\s/.test(s[i])) i++;
  if (i < s.length && H !== undefined && pm === undefined) { ampm(); while (i < s.length && /\s/.test(s[i])) i++; } // (a 12-hour time typed into a 24-hour pattern)
  if (i < s.length) return null;
  const has = (re: RegExp) => keys.some((x) => re.test(x));
  if ((has(/^(d|dd)$/) && d === undefined) || (has(/^m/) && mo === undefined)) return null;
  if (has(/^[Hh]/) && H === undefined && !has(/^(d|dd|m|mm|mmm|mmmm)$/)) return null; // (a time pattern with no time)
  if (H !== undefined && has(/^M/) && M === undefined) return null;
  if (pm !== undefined) { if (H === undefined || H < 1 || H > 12) return null; H = (H % 12) + (pm ? 12 : 0); }
  const Y = y ?? now.y, MO = mo ?? (has(/^m/) ? 1 : now.mo), D = d ?? (has(/^(d|dd)$/) ? 1 : has(/^m/) ? 1 : now.d);
  if (MO < 1 || MO > 12 || D < 1 || D > daysIn(has(/^y/) ? Y : y ?? 2000, MO) || (H ?? 0) > 23 || (M ?? 0) > 59 || (S ?? 0) > 59) return null; // (a pattern without a year: any day a year has)
  return { y: Y, mo: MO, d: D, H: H ?? 0, M: M ?? 0, S: S ?? 0 };
}
/** A date (and time) the way Acrobat's own date and time formats read a field's value (round 20, worked out from what
 *  Acrobat 26 answered for 924 values in the AF oracle, `test/fixtures/office/pdf/af-oracle.json.gz`; black box, no
 *  code of Acrobat's read): what a recipient's Acrobat shows. Its rules, in order:
 *  - a run of digits exactly as long as the pattern: each field read at its own place (yyyymmdd reads 20261012, and
 *    m/d/yyyy reads 20261012 as 2/2/1012);
 *  - else a time (h:mm, h:mm:ss, am or pm after it, pm adding 12 only to 1–11) is taken out wherever it stands; a time
 *    pattern wants nothing else; a date pattern reads what's left:
 *  - a month by name (three letters or more of one) wherever it stands, a weekday's name passed over;
 *  - the numbers in order fill the pattern's day, month and year in the order the pattern has them (a weekday counts
 *    as the day's place), then those it doesn't have (month, day, year); more numbers than that: no date;
 *  - a year left out is this year, a day left out the 1st; yyyy takes a four-digit year only; a year of one or two
 *    digits is 2000–2049 below 50, else 1950–1999;
 *  - a date that doesn't exist (31 February, a 13th month) is no date, except when a time was found and the pattern
 *    has no yyyy: then it's today at that time.
 *  Null: Acrobat shows nothing. Unlike Acrobat's, the date and time are calendar ones, never a clock's (a time in the
 *  hour the clocks skip stays: Acrobat's own answer there depends on the time zone it runs in). */
export function acrobatDate(text: string, fmt: string, now: Cal = calOf(new Date())): Cal | null {
  const s = text.trim(), parts = dateParts(fmt), keys = parts.flatMap((p) => ("k" in p ? [p.k] : []));
  if (!s || !keys.length) return null;
  const valid = (c: Cal) => c.mo >= 1 && c.mo <= 12 && c.d >= 1 && c.d <= daysIn(c.y, c.mo) && c.H <= 23 && c.M <= 59 && c.S <= 59;
  const two = (y: number) => (y < 50 ? 2000 + y : 1900 + y);
  if (/^\d+$/.test(s) && s.length === fmt.length) { // (the pattern's own places)
    const c: Cal = { y: now.y, mo: 1, d: 1, H: 0, M: 0, S: 0 };
    let at = 0;
    for (const p of parts) {
      if ("lit" in p) { at += 1; continue; }
      const v = +s.slice(at, at + p.k.length); at += p.k.length;
      if (p.k[0] === "y") c.y = p.k === "yy" ? two(v) : v; else if (p.k[0] === "m") c.mo = v; else if (p.k === "d" || p.k === "dd") c.d = v;
      else if (/^[Hh]/.test(p.k)) c.H = v; else if (p.k[0] === "M") c.M = v; else if (p.k[0] === "s") c.S = v;
    }
    return valid(c) ? c : null;
  }
  const tm = s.match(/(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?\s*(am|pm)?/i);
  let time: { H: number; M: number; S: number } | null = null, rest = s;
  if (tm) {
    let H = +tm[1]; const M = +tm[2], S = tm[3] ? +tm[3] : 0, ap = tm[4]?.toLowerCase();
    if (ap === "pm" && H < 12) H += 12; else if (ap === "am" && H === 12) H = 0;
    if (H > 23 || M > 59 || S > 59) return null;
    time = { H, M, S }; rest = `${s.slice(0, tm.index)} ${s.slice(tm.index! + tm[0].length)}`;
  }
  if (!keys.some((k) => /^[ymd]/.test(k))) return time && !rest.trim() ? { y: now.y, mo: now.mo, d: now.d, ...time } : null; // (a time pattern)
  const yyyy = keys.includes("yyyy");
  const date = (): Cal | null => {
    let mo: number | undefined;
    for (const w of rest.match(/[a-z]+/gi) ?? []) { const lw = w.toLowerCase(), i = lw.length >= 3 ? MONTHS.findIndex((x) => x.toLowerCase().startsWith(lw)) : -1; if (i >= 0) { mo = i + 1; break; } }
    const nums = rest.match(/\d+/g) ?? [], order: string[] = [];
    for (const k of keys) { const f = k[0] === "y" || k[0] === "m" || k[0] === "d" ? k[0] : ""; if (f && !order.includes(f)) order.push(f); }
    for (const f of ["m", "d", "y"]) if (!order.includes(f)) order.push(f);
    const fields = order.filter((f) => !(f === "m" && mo !== undefined));
    if (nums.length > fields.length) return null;
    let y: number | undefined, d: number | undefined;
    for (const [i, f] of fields.entries()) {
      const n = nums[i];
      if (n === undefined) break;
      if (f === "y") { if (yyyy && n.length !== 4) return null; y = n.length <= 2 ? two(+n) : +n; } else if (f === "m") mo = +n; else d = +n;
    }
    if (mo === undefined) return null;
    const c: Cal = { y: y ?? now.y, mo, d: d ?? 1, H: time?.H ?? 0, M: time?.M ?? 0, S: time?.S ?? 0 };
    return valid(c) ? c : null;
  };
  return date() ?? (time && !yyyy ? { y: now.y, mo: now.mo, d: now.d, ...time } : null);
}
export const isoDate = (c: Cal | Date) => { const x = c instanceof Date ? calOf(c) : c; return `${pad(x.y, 4)}-${pad(x.mo)}-${pad(x.d)}`; };

// ── Pictures ─────────────────────────────────────────────
/** The pictures inside a JPEG are stored sideways when the camera was: EXIF tag 0x0112 says how to turn them (1 = as
 *  stored). PDF readers ignore EXIF, so such a picture is redrawn upright before it goes in. 0 = not a JPEG / unknown. */
export function jpegOrientation(b: Uint8Array): number {
  if (b[0] !== 0xff || b[1] !== 0xd8) return 0;
  for (let i = 2; i + 4 < b.length;) {
    if (b[i] !== 0xff) return 0;
    const marker = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) { // "Exif"
      const t = i + 10, le = b[t] === 0x49, u16 = (o: number) => (le ? b[t + o] | (b[t + o + 1] << 8) : (b[t + o] << 8) | b[t + o + 1]);
      const u32 = (o: number) => (le ? (b[t + o] | (b[t + o + 1] << 8) | (b[t + o + 2] << 16)) + b[t + o + 3] * 0x1000000 : b[t + o] * 0x1000000 + ((b[t + o + 1] << 16) | (b[t + o + 2] << 8) | b[t + o + 3]));
      const ifd = u32(4), n = u16(ifd);
      for (let k = 0; k < n && t + ifd + 2 + k * 12 + 10 < b.length; k++) { const e = ifd + 2 + k * 12; if (u16(e) === 0x0112) return u16(e + 8); }
      return 1;
    }
    if (marker === 0xda) return 1; // image data starts: no EXIF before it
    i += 2 + len;
  }
  return 1;
}

// ── Comments (comments.ts reads and writes them; the panel shows them) ──
export const KIND_WORDS: Record<string, string> = { Text: "Note", Highlight: "Highlight", Underline: "Underline", StrikeOut: "Strike-through", Squiggly: "Squiggly underline", Ink: "Drawing", FreeText: "Text box", Stamp: "Stamp", Square: "Rectangle", Circle: "Oval", Line: "Line", Polygon: "Polygon", PolyLine: "Lines", Caret: "Insert text", FileAttachment: "Attached file", Sound: "Sound", Redact: "Redaction mark" };
/** A comment (annotation) in the file. */
export type Comment = {
  key: string;            // the annotation's object reference ("12 0 R"), or p<page>:<index> for one stored inside the page
  page: number; kind: string; rect: Rect;
  author: string; date: string | null; text: string; subject: string; color: string | null;
  replyTo: string | null; state: string | null; // a reply's parent; a review state (Accepted, Rejected…) when the reply is one
};

// ── Passwords (gap list #6) ──
/** A password with a letter written as one character that also has a spelt-out form (ä, é, ö…): PDFKit, Preview's
 *  engine, doesn't open an AES-256 copy whose password has one (seen on macOS 27; other scripts open), so the dialog
 *  refuses one unless it's asked to go ahead (protectui.tsx). */
export const composedLetters = (pw: string) => { const p = pw.normalize("NFKC"); return p !== p.normalize("NFD"); };
/** A password as the Standard security handler takes it (ISO 32000-2 §7.6.4.3.3: SASLprep, RFC 4013, then UTF-8, at
 *  most 127 bytes): spaces of other kinds made spaces, the characters mapped to nothing taken out, NFKC; a control
 *  character, a private-use one or a non-character refused, and so is one past 127 bytes, rather than cut short. */
const PROHIBITED = /[\p{Cc}\p{Co}\p{Cs}\p{Cn}\u0340\u0341\u06dd\u070f\u180e\u200e\u200f\u2028-\u202e\u2061-\u2063\u206a-\u206f\u2ff0-\u2ffb\ufff9-\ufffd\u{1d173}-\u{1d17a}\u{e0001}\u{e0020}-\u{e007f}]/u; // RFC 4013 §2.3 (C.2 to C.9) and A.1
export function preparePassword(pw: string, what: string): string {
  const mapped = pw.replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, " ").replace(/[\u00ad\u034f\u1806\u180b-\u180d\u200b-\u200d\u2060\ufe00-\ufe0f\ufeff]/g, "").normalize("NFKC");
  if (PROHIBITED.test(mapped)) throw Object.assign(new Error(`The ${what} has a character a PDF password can't hold (a control or formatting character, one for private use, or one with no meaning yet). Nothing was saved.`), { code: 400 });
  // the bidirectional rule (RFC 3454 §6): letters written right to left only on their own, first and last
  const rtl = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
  if (rtl.test(mapped) && (/[\p{L}]/u.test(mapped.replace(new RegExp(rtl.source, "gu"), "")) || !rtl.test(mapped.slice(0, 2)) || !rtl.test(mapped.slice(-2)))) throw Object.assign(new Error(`The ${what} mixes letters written right to left with others, or doesn't start and end with one, which a PDF password can't (the rule for passwords in both directions). Nothing was saved.`), { code: 400 });
  if (new TextEncoder().encode(mapped).length > 127) throw Object.assign(new Error(`The ${what} is too long: a PDF password holds at most 127 bytes (about 127 letters, fewer in other alphabets). Nothing was saved.`), { code: 400 });
  if (pw && !mapped) throw Object.assign(new Error(`The ${what} is made only of characters a PDF password leaves out (soft hyphens, joiners and the like), so it would be no password at all. Nothing was saved.`), { code: 400 });
  return mapped;
}
/** (Codex's review of #6) What preparation changed in a password: readers that hash the bytes as typed (Chrome's
 *  PDFium, Apple's PDFKit) don't open a copy whose password preparation changed (wide letters made narrow, other
 *  spaces made spaces, joiners taken out), nor, in PDFKit's case, one with an accented letter written as one character;
 *  the dialog refuses either unless asked. Null when the password can't be prepared at all (preparePassword says why). */
export function passwordChanged(pw: string): boolean | null {
  try { return preparePassword(pw, "password") !== pw || composedLetters(pw); } catch { return null; }
}
