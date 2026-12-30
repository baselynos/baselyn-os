// Reading a page's content stream: where every glyph, picture and shape lands on the page, and what text the glyphs
// spell. No DOM. Redaction (redact.ts) uses it to take out exactly what's under a mark, search uses it to find words with
// their boxes, and text editing uses it to find a line and its font.
// Built from ISO 32000-1: §7.2 (lexical conventions), §7.8 (content streams, resources), §8.2–8.5 (graphics state,
// coordinate systems, path construction and painting), §8.8–8.10 (external objects, images, form XObjects, inline
// images), §9.2–9.4 (text state, text objects, text-showing operators), §9.6–9.10 (simple fonts, Type 3, composite
// fonts, CMaps, extracting text: ToUnicode), Annex D (character sets and encodings).
// Rules it keeps:
//  - It never guesses quietly: a font whose codes it can't split into glyphs is marked `measured: false`, so callers
//    can treat its text as one block (redaction then takes the whole run out rather than risk leaving some behind).
//  - Files are untrusted: operand stacks, nesting, inline images and form recursion are all bounded.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, StandardFontEmbedder, StandardFonts, decodePDFRawStream, type PDFContext, type PDFObject } from "@cantoo/pdf-lib";
import { at, inv, mul, own, put, type Mat, type Rect } from "./model.ts";
import { DA_OPS } from "./allow.ts";

// ── Tokens and operators ─────────────────────────────────
export type Name = { n: string };
export type Str = { s: Uint8Array; hex?: boolean };
export type Dict = { d: Record<string, Val> };
export type Val = number | boolean | null | Name | Str | Dict | Val[];
export type Op = { op: string; args: Val[]; start: number; end: number; image?: { dict: Dict; data: Uint8Array } };
export const isName = (v: Val | undefined): v is Name => !!v && typeof v === "object" && "n" in v;
export const isStr = (v: Val | undefined): v is Str => !!v && typeof v === "object" && "s" in v;
export const isDict = (v: Val | undefined): v is Dict => !!v && typeof v === "object" && "d" in v;
const num = (v: Val | undefined, d = 0) => (typeof v === "number" && isFinite(v) ? v : d);

const WS = new Set([0, 9, 10, 12, 13, 32]), DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);
// how each number was written where it was read (by its container, an operator's operands, an array or a dictionary,
// and its place in it), so that writing it back never changes it: "0.00000000001" stays that, never 0
const NUM_TEXT = new WeakMap<object, Record<string, string>>();
const textsOf = (o: object) => { let t = NUM_TEXT.get(o); if (!t) { t = Object.create(null) as Record<string, string>; NUM_TEXT.set(o, t); } return t; }; // (round 22: no prototype, so a key a file calls __proto__ is a key like any other)
/** How the number at `key` in `container` (operands, an array, a dictionary's entries) was written, when it was read. */
export const tokenOf = (container: object, key: string | number): string | undefined => NUM_TEXT.get(container)?.[String(key)];
/** The tokens of `from` carried over to `to` (a copy of the same container). */
export const keepTokens = (from: object, to: object) => { const t = NUM_TEXT.get(from); if (t) NUM_TEXT.set(to, { ...t }); return to; };
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
/** A number exactly, in plain decimal: no exponent, nothing rounded (the shortest text that reads back as it). */
export function exactNum(n: number): string {
  if (!isFinite(n)) return "0";
  if (Object.is(n, -0)) return "0";
  const s = String(n), m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) return s;
  const digits = m[2] + (m[3] ?? ""), e = Number(m[4]);
  return e < 0 ? `${m[1]}0.${"0".repeat(-e - 1)}${digits}` : `${m[1]}${digits}${"0".repeat(Math.max(0, e - digits.length + 1))}`;
}
/** A number written back: as it was written where it was read, when that's known and still its value; else exactly
 *  (read from a container) or as `fmt` writes a number this code worked out. */
export function numText(n: number, container?: object, key?: string | number): string {
  const t = container !== undefined && key !== undefined ? tokenOf(container, key) : undefined;
  return t !== undefined && NUMBER.test(t) && parseFloat(t) === n ? t : container !== undefined ? exactNum(n) : fmt(n);
}
const MAX_OPERANDS = 4096, MAX_NEST = 64;

/** Split a content stream into operators with their operands (and byte ranges, so unchanged ones can be copied as-is). */
export function parseContent(b: Uint8Array): Op[] {
  const ops: Op[] = [];
  let i = 0, args: Val[] = [], opStart = -1, lastNum = "";
  const skip = () => { for (;;) { while (i < b.length && WS.has(b[i])) i++; if (b[i] === 37) { while (i < b.length && b[i] !== 10 && b[i] !== 13) i++; continue; } return; } };
  const word = () => { const s = i; while (i < b.length && !WS.has(b[i]) && !DELIM.has(b[i])) i++; return String.fromCharCode(...b.subarray(s, i)); };
  const value = (depth: number): Val | { kw: string } | undefined => {
    skip();
    if (i >= b.length) return undefined;
    const c = b[i];
    if (c === 47) { // name
      i++; const s = i; while (i < b.length && !WS.has(b[i]) && !DELIM.has(b[i])) i++;
      return { n: String.fromCharCode(...b.subarray(s, i)).replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) };
    }
    if (c === 40) { // literal string
      i++; const out: number[] = []; let depthP = 1;
      while (i < b.length) {
        const x = b[i++];
        if (x === 92) {
          const e = b[i++];
          if (e === 110) out.push(10); else if (e === 114) out.push(13); else if (e === 116) out.push(9); else if (e === 98) out.push(8); else if (e === 102) out.push(12);
          else if (e >= 48 && e <= 55) { let v = e - 48; for (let k = 0; k < 2 && b[i] >= 48 && b[i] <= 55; k++) v = v * 8 + b[i++] - 48; out.push(v & 255); }
          else if (e === 13) { if (b[i] === 10) i++; } else if (e === 10) { /* line continuation */ } else if (e !== undefined) out.push(e);
        } else if (x === 40) { depthP++; out.push(x); } else if (x === 41) { if (--depthP === 0) break; out.push(x); } else out.push(x);
      }
      return { s: Uint8Array.from(out) };
    }
    if (c === 60 && b[i + 1] === 60) { // dictionary
      i += 2; const d: Record<string, Val> = {};
      for (let guard = 0; guard < 10000; guard++) {
        skip();
        if (i >= b.length) break;
        if (b[i] === 62 && b[i + 1] === 62) { i += 2; break; }
        const k = value(depth + 1);
        if (!k || !isName(k as Val)) { if (k && "kw" in (k as object)) continue; i++; continue; }
        const v = depth < MAX_NEST ? value(depth + 1) : undefined;
        if (typeof v === "number") textsOf(d)[(k as Name).n] = lastNum;
        if (v !== undefined && !(typeof v === "object" && v !== null && "kw" in v)) put(d, (k as Name).n, v as Val); // (round 22: defined, never assigned: a key called __proto__ is a key)
      }
      return { d };
    }
    if (c === 60) { // hex string
      i++; let h = ""; while (i < b.length && b[i] !== 62) { const x = b[i++]; if (!WS.has(x)) h += String.fromCharCode(x); } i++;
      if (h.length % 2) h += "0";
      const out = new Uint8Array(h.length / 2); for (let k = 0; k < out.length; k++) out[k] = parseInt(h.substr(k * 2, 2), 16) || 0;
      return { s: out, hex: true };
    }
    if (c === 91) { // array
      i++; const a: Val[] = [];
      for (let guard = 0; guard < 100000; guard++) {
        skip();
        if (i >= b.length) break;
        if (b[i] === 93) { i++; break; }
        const v = depth < MAX_NEST ? value(depth + 1) : undefined;
        if (v === undefined) { i++; continue; }
        if (typeof v === "object" && v !== null && "kw" in v) { if (v.kw === "true" || v.kw === "false" || v.kw === "null") a.push(v.kw === "null" ? null : v.kw === "true"); continue; }
        if (typeof v === "number") textsOf(a)[a.length] = lastNum;
        a.push(v);
      }
      return a;
    }
    if (c === 41 || c === 62 || c === 93 || c === 123 || c === 125) { i++; return value(depth); } // stray delimiters
    const w = word();
    if (!w) { i++; return value(depth); }
    if (/^[+-]*(\d+\.?\d*|\.\d+)$/.test(w)) { const n = parseFloat(w.replace(/^[+-]+/, (s) => (s.split("-").length % 2 ? "" : "-"))); lastNum = w; return isFinite(n) ? n : 0; }
    if (w === "true" || w === "false") return w === "true";
    if (w === "null") return null;
    return { kw: w };
  };
  while (i < b.length) {
    skip();
    if (i >= b.length) break;
    if (opStart < 0) opStart = i;
    const v = value(0);
    if (v === undefined) break;
    if (typeof v === "object" && v !== null && "kw" in v) {
      const op: Op = { op: v.kw, args, start: opStart, end: i };
      if (v.kw === "BI") { // inline image: key value pairs, ID, the data, EI (§8.9.7)
        const d: Record<string, Val> = {};
        for (let guard = 0; guard < 200; guard++) {
          const k = value(1);
          if (!k || (typeof k === "object" && k !== null && "kw" in k)) break;
          const val = value(1);
          if (typeof val === "number" && isName(k as Val)) textsOf(d)[(k as Name).n] = lastNum;
          if (isName(k as Val) && val !== undefined && !(typeof val === "object" && val !== null && "kw" in val)) put(d, (k as Name).n, val as Val);
        }
        let s = i + 1; // one white-space character after ID
        const len = num(d.L ?? d.Length, -1);
        let e = -1;
        if (len >= 0 && s + len <= b.length) { e = s + len; let k = e; while (k < b.length && WS.has(b[k])) k++; if (b[k] === 69 && b[k + 1] === 73) { e = s + len; i = k + 2; } else e = -1; }
        if (e < 0) {
          for (let k = s; k + 1 < b.length; k++) {
            if (b[k] === 69 && b[k + 1] === 73 && (k === s || WS.has(b[k - 1])) && (k + 2 >= b.length || WS.has(b[k + 2]) || DELIM.has(b[k + 2]))) {
              let ok = true; for (let j = k + 2; j < Math.min(b.length, k + 40); j++) if (b[j] > 126 || (b[j] < 32 && !WS.has(b[j]))) { ok = false; break; }
              if (ok) { e = WS.has(b[k - 1]) ? k - 1 : k; i = k + 2; break; }
            }
          }
          if (e < 0) { e = b.length; i = b.length; }
        }
        op.image = { dict: { d }, data: b.subarray(s, Math.max(s, e)) };
        op.end = i;
      }
      ops.push(op); args = []; opStart = -1;
    } else if (args.length < MAX_OPERANDS) { if (typeof v === "number") textsOf(args)[args.length] = lastNum; args.push(v as Val); }
  }
  return ops;
}

// ── Writing operators back ───────────────────────────────
export const fmt = (n: number) => { if (!isFinite(n)) return "0"; if (Number.isInteger(n)) return String(n); const s = n.toFixed(6).replace(/0+$/, "").replace(/\.$/, ""); return s === "-0" ? "0" : s; };
const NAME_OK = /^[!-~]$/;
/** A value as content-stream text. A number read from content (`container` and `key`: where it was) keeps how it was
 *  written (numText); one this code worked out is written by `fmt`. */
export function writeVal(v: Val, container?: object, key?: string | number): string {
  if (v === null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return numText(v, container, key);
  if (Array.isArray(v)) return `[${v.map((x, k) => writeVal(x, v, k)).join(" ")}]`;
  if (isName(v)) return "/" + Array.from(v.n).map((ch) => { const c = ch.charCodeAt(0); return NAME_OK.test(ch) && !DELIM.has(c) && c !== 35 ? ch : `#${(c & 255).toString(16).padStart(2, "0")}`; }).join("");
  if (isStr(v)) return `<${Array.from(v.s, (x) => x.toString(16).padStart(2, "0")).join("")}>`;
  return `<<${Object.entries(v.d).map(([k, x]) => `${writeVal({ n: k })} ${writeVal(x, v.d, k)}`).join(" ")}>>`;
}
/** The operands of a `"` operator (word and character spacing) written back as Tw and Tc, then T*. */
export const quoteMoves = (o: Op) => `${writeVal(o.args[0], o.args, 0)} Tw ${writeVal(o.args[1], o.args, 1)} Tc T*`;
/** A glyph as the joiner sees it, in user space: where its baseline starts (`o`) and where its advance ends (`e`), the
 *  way its line runs (`d`, a unit vector: the text matrix and CTM's x axis, or down the y axis for vertical writing),
 *  its font size (`em`) and its font's space width (`sp`), and its box. Rotated, mirrored or vertical text, a scaled
 *  CTM and a size-1 font scaled by Tm all read the same as plain text. */
export type Placed = { o: [number, number]; e: [number, number]; d: [number, number]; em: number; sp: number; box: Rect };
const spaceOf = new WeakMap<Font, number>();
/** The space width of a font, per unit of font size: its own space character's advance when it has one (ToUnicode or
 *  encoding), else a quarter of an em. */
function spaceWidth(f: Font | null): number {
  if (!f) return 0.25;
  let w = spaceOf.get(f);
  if (w === undefined) { const c = f.encode(" "); const a = c === null ? 0 : f.width(c); w = a > 0.05 && a < 1.2 ? a : 0.25; spaceOf.set(f, w); }
  return w;
}
const unit = (x: number, y: number): [number, number] => { const l = Math.hypot(x, y); return l > 1e-9 ? [x / l, y / l] : [1, 0]; };
export function placed(g: Glyph, f: Font | null): Placed {
  const t = g.trm, xl = Math.hypot(t[0], t[1]), yl = Math.hypot(t[2], t[3]), em = yl || g.box[3] || 1; // (Trm's y axis: the font size in user space)
  const o = at(t, 0, 0);
  if (f?.vertical) return { o, e: at(t, 0, -1), d: unit(-t[2], -t[3]), em, sp: em * 0.5, box: g.box }; // (down the line; an em per glyph)
  return { o, e: at(t, g.w, 0), d: unit(t[0], t[1]), em, sp: spaceWidth(f) * (xl || em), box: g.box };
}
/** Where `cur` sits from `prev` along `prev`'s line: `line` when it's on another line (its baseline off by half an em,
 *  or its line runs another way), else `gap`, the distance from the end of `prev`'s advance to `cur`'s start. */
function relation(prev: Placed, cur: Placed): { line: boolean; gap: number } {
  const [dx, dy] = prev.d, em = Math.max(prev.em, cur.em);
  if (prev.d[0] * cur.d[0] + prev.d[1] * cur.d[1] < 0.95) return { line: true, gap: 0 };
  const across = Math.abs((cur.o[0] - prev.o[0]) * dy - (cur.o[1] - prev.o[1]) * dx);
  if (across > em * 0.5) return { line: true, gap: 0 };
  return { line: false, gap: (cur.o[0] - prev.e[0]) * dx + (cur.o[1] - prev.e[1]) * dy };
}
/** Whether two glyphs read in order sit on one line (along its own direction). */
export const sameLine = (prev: Placed, cur: Placed) => !relation(prev, cur).line;
/** How far `cur`'s baseline is below `prev`'s, across `prev`'s line (user space; negative: above it). */
export const lineDrop = (prev: Placed, cur: Placed) => (cur.o[0] - prev.o[0]) * prev.d[1] - (cur.o[1] - prev.o[1]) * prev.d[0];
/** What comes between two glyphs read in order, by where they are along their line (as a reader joins text): 2, a
 *  space (another line, a jump back, or a gap of most of a space's width); 0, nothing (touching, kerned, or a sliver);
 *  1, a gap that could be either (tracking, a tight word space). Text drawn in pieces (`(Ad) Tj (a) Tj`) that sits
 *  together reads as one word, whichever way the line runs. The page search, the words under a box and the words an
 *  appearance draws all use it. */
export function gapBetween(prev: Placed, cur: Placed): 0 | 1 | 2 {
  const r = relation(prev, cur);
  if (r.line) return 2;
  const sp = Math.max(prev.sp, cur.sp), em = Math.max(prev.em, cur.em);
  if (r.gap < -em) return 2; // (drawn back over the line: another piece of text)
  return r.gap >= sp * 0.8 ? 2 : r.gap > sp * 0.15 ? 1 : 0;
}
/** One reading: a space where the gap is wider than half the font's space width, or at a line change. */
export function spaceBetween(prev: Placed, cur: Placed): boolean {
  const k = gapBetween(prev, cur);
  return k === 2 || (k === 1 && relation(prev, cur).gap > Math.max(prev.sp, cur.sp) * 0.5);
}
/** Text joined from glyphs by where they are (gapBetween). `text` is the one reading (spaceBetween); `readings()` adds
 *  the two that take every unsure gap one way or the other, for the words a redaction takes out (when in doubt,
 *  remove more: "Ad a" and "Ada" both). */
export class Joiner {
  text = "";
  private joined = "";
  private split = "";
  private last: Placed | null = null;
  /** Add a glyph's text; true when a space went in before it (in `text`). */
  push(u: string, p: Placed): boolean {
    const k = this.last ? gapBetween(this.last, p) : 0, one = !!this.last && spaceBetween(this.last, p), white = /^\s/.test(u);
    const add = (s: string, sp: boolean) => (sp && !white && !/\s$/.test(s) ? `${s} ${u}` : s + u);
    this.joined = add(this.joined, k === 2); this.split = add(this.split, k >= 1);
    const sp = one && !white && !/\s$/.test(this.text);
    this.text = add(this.text, one); this.last = p;
    return sp;
  }
  readings(): string[] { return [...new Set([this.text, this.joined, this.split])]; }
}
/** A /DA as its operators and operands alone, written again from its tokens: only the operators a /DA is made of
 *  (allow.ts DA_OPS), each with numbers (Tf with its font's name); no comments, no strings, no other token (a stray
 *  word reads as an operator and goes). What the rebuilt copy writes, and the only form the check lets through as
 *  operators, its font's name read for words (round 15). */
export function daNormal(da: string): string {
  return parseContent(latin1(da)).filter((o) => DA_OPS.has(o.op) && o.args.every((a, k) => typeof a === "number" || (o.op === "Tf" && k === 0 && isName(a)))).map(writeOp).join(" ");
}
/** A default appearance string (/DA) read with this tokenizer, as a content stream is (comments, signs, line breaks):
 *  the font it names with Tf and the size, or null. */
export function daFont(da: string): { name: string; size: number } | null {
  let out: { name: string; size: number } | null = null;
  for (const o of parseContent(latin1(da))) if (o.op === "Tf" && isName(o.args[0])) out = { name: o.args[0].n, size: typeof o.args[1] === "number" ? o.args[1] : 0 };
  return out;
}
/** A /DA with its Tf's font and/or size changed, written back from its own operators. */
export function daWith(da: string, f: { name?: string; size?: number }): string {
  return parseContent(latin1(da)).map((o) => (o.op === "Tf" && isName(o.args[0]) ? writeOp({ ...o, args: keepTokens(o.args, [{ n: f.name ?? o.args[0].n }, f.size ?? o.args[1]]) as Val[] }) : writeOp(o))).join(" ");
}
/** An operator as content-stream text (latin1). An inline image is written whole, its data as it was. */
export function writeOp(o: Op): string {
  const head = o.args.map((x, k) => writeVal(x, o.args, k)).join(" ");
  if (o.op === "BI" && o.image) { const d = o.image.dict.d; return `BI ${Object.entries(d).map(([k, x]) => `${writeVal({ n: k })} ${writeVal(x, d, k)}`).join(" ")} ID ${String.fromCharCode(...o.image.data)} EI`; }
  return head ? `${head} ${o.op}` : o.op;
}
const codeBytes = (code: number, len: number) => { const out = new Uint8Array(len); for (let k = len - 1; k >= 0; k--) { out[k] = code & 255; code = Math.floor(code / 256); } return out; };
/** A text-showing operator rewritten without the glyphs `gone` says (in order), the others where they were. */
export function rewriteShow(o: Op, f: Font, ts: TextState, gone: boolean[]): string {
  const items: Val[] = o.op === "TJ" ? (Array.isArray(o.args[0]) ? o.args[0] : []) : [o.args[o.op === "\"" ? 2 : 0]];
  const out: Val[] = [], src = o.op === "TJ" && Array.isArray(o.args[0]) ? o.args[0] : null, texts = textsOf(out);
  let k = 0, buf: number[] = [];
  const flush = () => { if (buf.length) { out.push({ s: Uint8Array.from(buf), hex: true }); buf = []; } };
  const push = (v: number, text?: string) => { flush(); const last = out[out.length - 1]; if (typeof last === "number") { out[out.length - 1] = last + v; delete texts[out.length - 1]; } else { if (text !== undefined) texts[out.length] = text; out.push(v); } }; // (an adjustment it adds to is worked out, so written exactly)
  for (const [at, it] of items.entries()) {
    if (typeof it === "number") { push(it, src ? tokenOf(src, at) : undefined); continue; }
    if (!isStr(it)) continue;
    for (const { code, len } of f.codes(it.s)) {
      if (!gone[k++]) { buf.push(...codeBytes(code, len)); continue; }
      if (!ts.size) continue;
      const space = code === 32 && len === 1, extra = ts.tc + (space ? ts.tw : 0);
      push(f.vertical ? ((ts.size - extra) * 1000) / ts.size : (-(f.width(code) * ts.size + extra) * 1000) / ts.size);
    }
  }
  flush();
  const tj = out.length ? `${writeVal(out)} TJ` : "";
  if (o.op === "'") return `T* ${tj}`;
  if (o.op === "\"") return `${quoteMoves(o)} ${tj}`;
  return tj;
}

/** In content a layer hides (an /OC section, or a form or picture whose /OC hides it), what it paints, as edits by
 *  operator: §8.11.3.1 has a reader draw none of it while what it sets still holds. So a path is ended without paint
 *  (a clip it sets still clips), text moves on without its glyphs, pictures, forms, inline pictures and shadings go,
 *  and the condition around it goes; q / Q, cm, gs, colours, line and text settings stay. `hidden` says whether a
 *  marked-content property list (or an XObject's /OC, `props` undefined) hides what it holds. */
export function hiddenEdits(ctx: PDFContext, ops: Op[], res: Res, hidden: (props: Val | undefined, oc: PDFDict | undefined) => boolean): Map<number, string> {
  const edits = new Map<number, string>();
  if (!ops.some((o) => o.op === "BDC" || o.op === "Do")) return edits;
  let start = -1, depth = 0;
  const off = () => start >= 0;
  walk(ctx, ops, res, [1, 0, 0, 1, 0, 0], {
    mark: (i, kind, tag, props) => {
      if (kind === "begin") { if (off()) { depth++; return; } if (tag === "OC" && hidden(props, undefined)) { start = i; depth = 1; } return; }
      if (off() && --depth === 0) { edits.set(start, ""); edits.set(i, ""); start = -1; }
    },
    text: (i, glyphs, ts) => {
      if (!off()) return;
      const o = ops[i], f = ts.font;
      edits.set(i, f && f.measured && glyphs.length ? rewriteShow(o, f, ts, glyphs.map(() => true)) : o.op === "'" ? "T*" : o.op === "\"" ? quoteMoves(o) : "");
    },
    paint: (i, _sps, _ctm, op) => { if (off() && op !== "n") edits.set(i, "n"); },
    image: (i, _n, _ctm, x) => { if (off() || hidden(undefined, x.dict.lookupMaybe(PDFName.of("OC"), PDFDict))) edits.set(i, ""); },
    form: (i, _n, _ctm, x) => { if (off() || hidden(undefined, x.dict.lookupMaybe(PDFName.of("OC"), PDFDict))) edits.set(i, ""); },
    inlineImage: (i) => { if (off()) edits.set(i, ""); },
    shading: (i) => { if (off()) edits.set(i, ""); },
  });
  return edits;
}
/** Operators with edits applied (each edit's text read as operators again). */
export function applyEdits(b: Uint8Array, ops: Op[], edits: Map<number, string>): Op[] {
  if (!edits.size) return ops;
  return parseContent(latin1(ops.map((o, i) => (edits.has(i) ? edits.get(i)! : fromLatin1(b.subarray(o.start, o.end)))).join("\n")));
}
/** The operators of a PostScript calculator function (§7.10.5, Table 42). */
const PS_OPS = new Set(["abs", "add", "atan", "ceiling", "cos", "cvi", "cvr", "div", "exp", "floor", "idiv", "ln", "log", "mod", "mul", "neg", "round", "sin", "sqrt", "sub", "truncate", "and", "bitshift", "eq", "false", "ge", "gt", "le", "lt", "ne", "not", "or", "true", "xor", "if", "ifelse", "copy", "dup", "exch", "index", "pop", "roll"]);
/** A type 4 (PostScript calculator) function's program written again from its tokens: braces, numbers and Table 42's
 *  operators, one space between; comments and anything else gone. Null when it doesn't read as one (unbalanced). */
export function canonCalculator(b: Uint8Array): Uint8Array | null {
  const text = fromLatin1(b).replace(/%[^\r\n]*/g, " "), out: string[] = [];
  let depth = 0;
  for (const t of text.match(/[{}]|[^\s{}]+/g) ?? []) {
    if (t === "{") { depth++; out.push(t); continue; }
    if (t === "}") { if (--depth < 0) return null; out.push(t); continue; }
    if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) { out.push(t); continue; } // (a number exactly as written: nothing rounded)
    if (PS_OPS.has(t)) out.push(t);
  }
  return depth === 0 && out[0] === "{" ? latin1(out.join(" ")) : null;
}
// ── Content written again from its tokens (a flattened redacted copy) ──
/** The operators that draw (§A.1, Table A.1) and the ones that set what they draw with: everything a content stream
 *  keeps when it's written again from its tokens. Marked content (BMC BDC EMC MP DP) and compatibility sections (BX EX)
 *  aren't among them: they draw nothing. */
export const DRAW_OPS = new Set(["b", "B", "b*", "B*", "BI", "BT", "c", "cm", "CS", "cs", "d", "d0", "d1", "Do", "ET", "f", "F", "f*", "G", "g", "gs", "h", "i", "j", "J", "K", "k", "l", "m", "M", "n", "q", "Q", "re", "RG", "rg", "ri", "s", "S", "SC", "sc", "SCN", "scn", "sh", "T*", "Tc", "Td", "TD", "Tf", "Tj", "TJ", "TL", "Tm", "Tr", "Ts", "Tw", "Tz", "v", "w", "W", "W*", "y", "'", "\""]);
/** A value written again from its tokens: a number exactly as it was written (numText), strings in hex. */
function canonVal(v: Val, container: object, key: string | number): string {
  if (typeof v === "number") return numText(v, container, key);
  if (Array.isArray(v)) return `[${v.map((x, k) => canonVal(x, v, k)).join(" ")}]`;
  if (isDict(v)) return `<<${Object.entries(v.d).map(([k, x]) => `${writeVal({ n: k })} ${canonVal(x, v.d, k)}`).join(" ")}>>`;
  return writeVal(v);
}
/** Which resource each operator names (§7.8.3): its kind and the operand's place (last: -1). */
const RES_OPERAND: Record<string, [string, number]> = { Tf: ["Font", 0], Do: ["XObject", 0], gs: ["ExtGState", 0], cs: ["ColorSpace", 0], CS: ["ColorSpace", 0], scn: ["Pattern", -1], SCN: ["Pattern", -1], sh: ["Shading", 0] };
const CANON_RESERVED = new Set(["DeviceGray", "DeviceRGB", "DeviceCMYK", "Pattern", "G", "RGB", "CMYK", "I", "Indexed"]);
const CANON_INTENTS = new Set(["AbsoluteColorimetric", "RelativeColorimetric", "Saturation", "Perceptual"]);
const CANON_FILTERS = new Set(["ASCIIHexDecode", "AHx", "ASCII85Decode", "A85", "LZWDecode", "LZW", "FlateDecode", "Fl", "RunLengthDecode", "RL", "CCITTFaxDecode", "CCF", "DCTDecode", "DCT"]);
const CANON_PARMS = new Set(["Predictor", "Colors", "BitsPerComponent", "Columns", "EarlyChange", "K", "EndOfLine", "EncodedByteAlign", "Rows", "EndOfBlock", "BlackIs1", "DamagedRowsBeforeError", "ColorTransform"]);
const CANON_INLINE = new Set(["BPC", "BitsPerComponent", "CS", "ColorSpace", "D", "Decode", "DP", "DecodeParms", "F", "Filter", "H", "Height", "IM", "ImageMask", "Intent", "I", "Interpolate", "W", "Width", "L", "Length"]);
/** Content written again from its tokens: one operator a line, its operands separated by one space, numbers in plain
 *  decimal, strings in hex, comments gone; only DRAW_OPS kept; every resource named through `rename(kind, name)` (null:
 *  a name its resources don't have: a Do, gs or sh of it draws nothing and goes, any other names "R0", which nothing
 *  is); a colour space a reader knows by name, and a standard rendering intent, kept as they are (any other intent
 *  goes); an inline picture keeping only the keys it's drawn with. Writing what this wrote gives the same bytes. */
export function canonContent(ops: Op[], rename: (kind: string, name: string) => string | null, inline?: (op: Op) => { dict: Record<string, Val>; data: Uint8Array } | null | "keep"): Uint8Array {
  const parts: (string | Uint8Array)[] = [];
  const res = (kind: string, n: string): string | null => (kind === "ColorSpace" && CANON_RESERVED.has(n) ? n : rename(kind, n));
  for (const o of ops) {
    if (!DRAW_OPS.has(o.op)) continue;
    let args = o.args;
    const r = RES_OPERAND[o.op];
    if (r) {
      const at = r[1] < 0 ? args.length - 1 : r[1], a = args[at];
      if (isName(a)) {
        const to = res(r[0], a.n);
        if (to === null && (o.op === "Do" || o.op === "gs" || o.op === "sh")) continue;
        args = args.map((x, k) => (k === at ? { n: to ?? "R0" } : x));
      }
    }
    if (o.op === "ri" && !(isName(args[0]) && CANON_INTENTS.has(args[0].n))) continue;
    if (o.op === "BI") {
      if (!o.image) continue;
      // `inline`: the picture written again from its samples (images.ts), null: it goes, "keep": as it was
      let image = o.image;
      if (inline) { const a = inline(o); if (a === null) continue; if (a !== "keep") image = { dict: { d: a.dict }, data: a.data }; }
      const d: Record<string, Val> = {};
      let bad = false;
      for (const [k, v] of Object.entries(image.dict.d)) {
        if (!CANON_INLINE.has(k)) continue;
        if ((k === "CS" || k === "ColorSpace") && isName(v)) { d[k] = { n: res("ColorSpace", v.n) ?? "R0" }; continue; }
        if (k === "Intent" && !(isName(v) && CANON_INTENTS.has(v.n))) continue;
        if (k === "F" || k === "Filter") { const fs = Array.isArray(v) ? v : [v]; if (!fs.every((x) => isName(x) && CANON_FILTERS.has(x.n))) bad = true; } // (a filter no reader has: the picture can't be drawn anyway)
        if (k === "DP" || k === "DecodeParms") { const keep = (x: Val): Val => (isDict(x) ? { d: keepTokens(x.d, Object.fromEntries(Object.entries(x.d).filter(([kk, xx]) => CANON_PARMS.has(kk) && (typeof xx === "number" || typeof xx === "boolean")))) as Record<string, Val> } : x === null ? null : { d: {} }); d[k] = Array.isArray(v) ? keepTokens(v, v.map(keep)) as Val[] : keep(v); continue; } // (its parameters: the spec's keys, numbers and flags only)
        d[k] = v;
      }
      if (bad) continue;
      keepTokens(image.dict.d, d);
      parts.push(`BI ${Object.entries(d).map(([k, v]) => `${writeVal({ n: k })} ${canonVal(v, d, k)}`).join(" ")} ID `, image.data, "\nEI\n");
      continue;
    }
    parts.push(`${args.length ? `${args.map((x, k) => canonVal(x, o.args, k)).join(" ")} ` : ""}${o.op}\n`);
  }
  const bytes = parts.map((p) => (typeof p === "string" ? latin1(p) : p)), out = new Uint8Array(bytes.reduce((t, b) => t + b.length, 0));
  let at = 0; for (const b of bytes) { out.set(b, at); at += b.length; }
  return out;
}
export const latin1 = (s: string) => { const out = new Uint8Array(s.length); for (let k = 0; k < s.length; k++) out[k] = s.charCodeAt(k) & 255; return out; };
export const fromLatin1 = (b: Uint8Array) => { let s = ""; for (let k = 0; k < b.length; k += 8192) s += String.fromCharCode(...b.subarray(k, k + 8192)); return s; };

// ── Streams ──────────────────────────────────────────────
/** Undo a PNG or TIFF predictor (§7.4.4.4) applied before Flate or LZW. */
export function unpredict(data: Uint8Array, parms: PDFObject | undefined): Uint8Array {
  const d = parms instanceof PDFArray ? parms.lookup(parms.size() - 1) : parms;
  if (!(d instanceof PDFDict)) return data;
  const pred = n2(d.lookup(PDFName.of("Predictor"))) ?? 1;
  if (pred < 2) return data;
  const colors = n2(d.lookup(PDFName.of("Colors"))) ?? 1, bpc = n2(d.lookup(PDFName.of("BitsPerComponent"))) ?? 8, cols = n2(d.lookup(PDFName.of("Columns"))) ?? 1;
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8)), row = Math.ceil((colors * bpc * cols) / 8);
  if (pred === 2) { // TIFF: each sample minus the one to its left (8-bit samples)
    if (bpc !== 8) return data;
    const out = data.slice();
    for (let r = 0; r + row <= out.length; r += row) for (let k = bpp; k < row; k++) out[r + k] = (out[r + k] + out[r + k - bpp]) & 255;
    return out;
  }
  const rows = Math.floor(data.length / (row + 1)), out = new Uint8Array(rows * row);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (row + 1)], src = r * (row + 1) + 1, o = r * row;
    for (let k = 0; k < row; k++) {
      const x = data[src + k], a = k >= bpp ? out[o + k - bpp] : 0, b = r ? out[o - row + k] : 0, c = r && k >= bpp ? out[o - row + k - bpp] : 0;
      let v = x;
      if (type === 1) v = x + a; else if (type === 2) v = x + b; else if (type === 3) v = x + ((a + b) >> 1);
      else if (type === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      out[o + k] = v & 255;
    }
  }
  return out;
}
/** A stream's decoded bytes (Flate, LZW, ASCII hex / 85, run length, with predictors), or null when it can't be decoded here. */
export function streamBytes(s: PDFObject | undefined): Uint8Array | null {
  if (!(s instanceof PDFRawStream)) return s instanceof PDFStream ? (s as any).getContents?.() ?? null : null;
  try { return unpredict(decodePDFRawStream(s).decode(), s.dict.lookup(PDFName.of("DecodeParms"))); } catch { return null; }
}
/** A page's content: its streams joined (a stream may end in the middle of an operator's operands, §7.8.2). */
export function pageContent(ctx: PDFContext, contents: PDFObject | undefined): Uint8Array | null {
  const c = contents instanceof PDFRef && ctx.lookup(contents) instanceof PDFArray ? ctx.lookup(contents) : contents; // (an array may be stored on its own)
  const list = c instanceof PDFArray ? c.asArray() : c ? [c] : [];
  const parts: Uint8Array[] = [];
  for (const r of list) { const s = r instanceof PDFRef ? ctx.lookup(r) : r; const b = streamBytes(s); if (!b) return null; parts.push(b, Uint8Array.of(10)); }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ── Fonts (§9.6–9.10) ────────────────────────────────────
export type Font = {
  name: string; type: "simple" | "type0" | "type3";
  measured: boolean;             // false: codes can't be split / measured here, so its text is one block
  vertical: boolean;
  ascent: number; descent: number; // per unit of font size (text space)
  /** Split a string's bytes into character codes. */
  codes: (s: Uint8Array) => { code: number; len: number }[];
  /** A code's advance in text space units (per unit of font size); a Type 3 font's goes through its FontMatrix. */
  width: (code: number) => number;
  unicode: (code: number) => string;
  /** The code that writes this character in this font, when the file shows the font has it (its ToUnicode or encoding). */
  encode: (ch: string) => number | null;
  embedded: boolean; base: string; dict: PDFDict;
  /** A simple font's own encoding, without its ToUnicode: the glyph name its /Differences give a code, and the
   *  character its base encoding gives one (for finding the glyph a code draws in an embedded program, §9.6.6.4). */
  diffName?: (code: number) => string | undefined;
  /** Whether a code's text can't be told (no mapping this can read for it). */
  unread?: (code: number) => boolean;
  encodedUnicode?: (code: number) => string;
};

const n2 = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : undefined);
const nameOf = (o: PDFObject | undefined) => (o instanceof PDFName ? o.decodeText() : "");

/** A ToUnicode CMap (§9.10.3): bfchar and bfrange, plus its codespace (how many bytes a code takes). */
export function parseCMap(text: Uint8Array): { map: Map<number, string>; spaces: { len: number; lo: number; hi: number }[]; cids: { lo: number; hi: number; cid: number }[]; vertical: boolean; use?: string } {
  const ops = parseContent(text), map = new Map<number, string>(), spaces: { len: number; lo: number; hi: number }[] = [], cids: { lo: number; hi: number; cid: number }[] = [];
  let use: string | undefined;
  const code = (s: Str) => s.s.reduce((a, x) => a * 256 + x, 0);
  const uni = (s: Str) => { let out = ""; for (let k = 0; k + 1 < s.s.length; k += 2) out += String.fromCharCode((s.s[k] << 8) | s.s[k + 1]); return s.s.length === 1 ? String.fromCharCode(s.s[0]) : out; };
  let vertical = false;
  for (let k = 0; k < ops.length; k++) {
    const o = ops[k], a = o.args;
    if (o.op === "def" && isName(a[0]) && a[0].n === "WMode") vertical = a[1] === 1;
    if (o.op === "usecmap" && isName(a[a.length - 1])) use = (a[a.length - 1] as { n: string }).n; // another CMap this one builds on (§9.7.5.3)
    if (o.op === "endcodespacerange") for (let j = 0; j + 1 < a.length; j += 2) { const lo = a[j], hi = a[j + 1]; if (isStr(lo) && isStr(hi)) spaces.push({ len: lo.s.length, lo: code(lo), hi: code(hi) }); }
    else if (o.op === "endbfchar") for (let j = 0; j + 1 < a.length; j += 2) { const c = a[j], u = a[j + 1]; if (isStr(c) && isStr(u)) map.set(code(c), uni(u)); }
    else if (o.op === "endbfrange") for (let j = 0; j + 2 < a.length; j += 3) {
      const lo = a[j], hi = a[j + 1], dst = a[j + 2];
      if (!isStr(lo) || !isStr(hi)) continue;
      const l = code(lo), h = Math.min(code(hi), l + 65535);
      if (Array.isArray(dst)) dst.forEach((d, n) => { if (isStr(d) && l + n <= h) map.set(l + n, uni(d)); });
      else if (isStr(dst)) { const base = uni(dst); for (let c = l; c <= h; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - l))); }
    } else if (o.op === "endcidrange") for (let j = 0; j + 2 < a.length; j += 3) { const lo = a[j], hi = a[j + 1]; if (isStr(lo) && isStr(hi)) cids.push({ lo: code(lo), hi: code(hi), cid: num(a[j + 2]) }); }
    else if (o.op === "endcidchar") for (let j = 0; j + 1 < a.length; j += 2) { const c = a[j]; if (isStr(c)) cids.push({ lo: code(c), hi: code(c), cid: num(a[j + 1]) }); }
  }
  return { map, spaces, cids, vertical, ...(use ? { use } : {}) };
}
/** A ToUnicode CMap's mappings and code space, with what it builds on (its /UseCMap stream, §9.7.5.3, §9.10.3)
 *  underneath its own. `complete` is false when it builds on a predefined CMap (named by usecmap or /UseCMap) this
 *  doesn't carry: then a code it doesn't map itself has text no one here can read. Shared by the cut's reader and the
 *  font scrub, so both read a font's text the same way. */
export function toUnicodeOf(ctx: PDFContext, s: PDFStream, depth = 0): { map: Map<number, string>; spaces: { len: number; lo: number; hi: number }[]; complete: boolean } | null {
  const b = streamBytes(s);
  if (!b || depth > 8) return null;
  const cm = parseCMap(b), useRaw = s.dict.get(PDFName.of("UseCMap")), use = useRaw instanceof PDFRef ? ctx.lookup(useRaw) : useRaw;
  if (cm.use !== undefined || use instanceof PDFName) return { map: cm.map, spaces: cm.spaces, complete: false };
  if (use === undefined) return { map: cm.map, spaces: cm.spaces, complete: true };
  if (!(use instanceof PDFStream)) return { map: cm.map, spaces: cm.spaces, complete: false };
  const base = toUnicodeOf(ctx, use, depth + 1);
  if (!base) return { map: cm.map, spaces: cm.spaces, complete: false };
  const map = new Map(base.map); for (const [c, u] of cm.map) map.set(c, u);
  return { map, spaces: cm.spaces.length ? cm.spaces : base.spaces, complete: base.complete };
}
export type CidMap = { spaces: { len: number; lo: number; hi: number }[]; cidOf: (c: number) => number; vertical: boolean };
/** A Type 0 font's encoding as codes → CIDs (§9.7.5): Identity-H / -V, or an embedded CMap with what it builds on
 *  (`usecmap` inside it, or its /UseCMap entry: Identity-H / -V or another embedded CMap), its own mappings first.
 *  Null when it names a predefined CMap other than Identity (this doesn't carry them) or can't be read: a guess would
 *  measure, cut or keep the wrong glyphs. */
export function cidMapOf(ctx: PDFContext, enc: PDFObject | undefined, depth = 0): CidMap | null {
  const o = enc instanceof PDFRef ? ctx.lookup(enc) : enc;
  if (depth > 8) return null;
  if (o instanceof PDFName) {
    const n = o.decodeText();
    if (n === "Identity-H" || n === "Identity-V") return { spaces: [{ len: 2, lo: 0, hi: 0xffff }], cidOf: (c) => c, vertical: n === "Identity-V" };
    return null;
  }
  if (!(o instanceof PDFStream)) return null;
  const b = streamBytes(o);
  if (!b) return null;
  const cm = parseCMap(b), useObj = o.dict.get(PDFName.of("UseCMap")) ?? (cm.use ? PDFName.of(cm.use) : undefined);
  const base = useObj !== undefined ? cidMapOf(ctx, useObj, depth + 1) : null;
  if (useObj !== undefined && !base) return null;
  if (!base && !cm.cids.length) return null;
  const own = (c: number) => { for (const r of cm.cids) if (c >= r.lo && c <= r.hi) return r.cid + (c - r.lo); return undefined; };
  const wmode = o.dict.lookup(PDFName.of("WMode"));
  return {
    spaces: cm.spaces.length ? [...cm.spaces, ...(base?.spaces ?? []).filter((s) => !cm.spaces.some((t) => t.len === s.len && t.lo === s.lo && t.hi === s.hi))] : base?.spaces ?? [],
    cidOf: (c) => own(c) ?? (base ? base.cidOf(c) : 0),
    vertical: wmode instanceof PDFNumber ? wmode.asNumber() === 1 : cm.vertical || !!base?.vertical,
  };
}

// Annex D: the codes 128–159 of WinAnsiEncoding (the rest is Latin-1), and MacRomanEncoding's upper half
const WIN_HIGH = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";
const MAC_HIGH = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";
const winAnsi = (c: number) => (c >= 128 && c < 160 ? WIN_HIGH[c - 128] : String.fromCharCode(c));
export const macRoman = (c: number) => (c >= 128 ? MAC_HIGH[c - 128] ?? "" : String.fromCharCode(c));
const standard = (c: number) => (c === 0x27 ? "’" : c === 0x60 ? "‘" : c < 128 ? String.fromCharCode(c) : winAnsi(c)); // close enough above 127 for search

// glyph names (Adobe's naming conventions): letters, digits, punctuation, accented letters from a base and an accent,
// uniXXXX and uXXXX[XX]
const PUNCT: Record<string, string> = {
  space: " ", exclam: "!", quotedbl: "\"", numbersign: "#", dollar: "$", percent: "%", ampersand: "&", quotesingle: "'", quoteright: "’", parenleft: "(", parenright: ")",
  asterisk: "*", plus: "+", comma: ",", hyphen: "-", minus: "−", period: ".", slash: "/", colon: ":", semicolon: ";", less: "<", equal: "=", greater: ">", question: "?", at: "@",
  bracketleft: "[", backslash: "\\", bracketright: "]", asciicircum: "^", underscore: "_", grave: "`", quoteleft: "‘", braceleft: "{", bar: "|", braceright: "}", asciitilde: "~",
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", endash: "–", emdash: "—", bullet: "•", ellipsis: "…",
  quotedblleft: "“", quotedblright: "”", quotesinglbase: "‚", quotedblbase: "„", guillemotleft: "«", guillemotright: "»", guilsinglleft: "‹", guilsinglright: "›",
  fi: "ﬁ", fl: "ﬂ", ff: "ﬀ", ffi: "ﬃ", ffl: "ﬄ", dagger: "†", daggerdbl: "‡", periodcentered: "·", section: "§", paragraph: "¶", copyright: "©", registered: "®", trademark: "™",
  degree: "°", plusminus: "±", multiply: "×", divide: "÷", cent: "¢", sterling: "£", yen: "¥", Euro: "€", euro: "€", currency: "¤", exclamdown: "¡", questiondown: "¿",
  germandbls: "ß", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", oslash: "ø", Oslash: "Ø", dotlessi: "ı", lslash: "ł", Lslash: "Ł", eth: "ð", Eth: "Ð", thorn: "þ", Thorn: "Þ",
  ordfeminine: "ª", ordmasculine: "º", mu: "µ", onehalf: "½", onequarter: "¼", threequarters: "¾", brokenbar: "¦", logicalnot: "¬", macron: "¯", acute: "´", cedilla: "¸",
  dieresis: "¨", nbspace: " ", sfthyphen: "­", florin: "ƒ", perthousand: "‰", fraction: "⁄", circumflex: "ˆ", tilde: "˜", caron: "ˇ", breve: "˘", dotaccent: "˙", ring: "˚",
};
const ACCENT: Record<string, string> = { acute: "́", grave: "̀", circumflex: "̂", dieresis: "̈", tilde: "̃", ring: "̊", cedilla: "̧", caron: "̌", macron: "̄", breve: "̆", ogonek: "̨", dotaccent: "̇", hungarumlaut: "̋", commaaccent: "̦" };
export function glyphUnicode(name: string): string {
  const p = own(PUNCT, name); // (round 22: a glyph called constructor is no punctuation)
  if (p !== undefined) return p;
  if (/^[A-Za-z]$/.test(name)) return name;
  const base = name.split(".")[0].split("_")[0];
  if (base !== name) return glyphUnicode(base);
  let m = name.match(/^uni([0-9A-Fa-f]{4})+$/);
  if (m) return name.slice(3).match(/.{4}/g)!.map((h) => String.fromCharCode(parseInt(h, 16))).join("");
  m = name.match(/^u([0-9A-Fa-f]{4,6})$/);
  if (m) { const c = parseInt(m[1], 16); return c <= 0x10ffff ? String.fromCodePoint(c) : ""; }
  m = name.match(/^([A-Za-z])(acute|grave|circumflex|dieresis|tilde|ring|cedilla|caron|macron|breve|ogonek|dotaccent|hungarumlaut|commaaccent)$/);
  if (m) return (m[1] + ACCENT[m[2]]).normalize("NFC");
  return "";
}
// standard glyph names glyphUnicode doesn't spell out: the rest of the Latin character set (Annex D), ligatures, and
// the Symbol font's Greek and mathematical names
const AGL_MORE = new Set([
  ..."hungarumlaut ogonek onesuperior twosuperior threesuperior ff ffi ffl".split(" "),
  ..."Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho Sigma Tau Upsilon Phi Chi Psi Omega alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma sigma1 tau upsilon phi chi psi omega theta1 phi1 omega1 Upsilon1".split(" "),
  ..."infinity partialdiff summation product integral radical approxequal notequal lessequal greaterequal lozenge apple aleph angle angleleft angleright arrowboth arrowdown arrowleft arrowright arrowup arrowdblboth arrowdbldown arrowdblleft arrowdblright arrowdblup carriagereturn circlemultiply circleplus club diamond heart spade congruent dotmath element emptyset existential gradient intersection union logicaland logicalor minute second notelement notsubset propersubset propersuperset reflexsubset reflexsuperset proportional similar suchthat therefore universal weierstrass Ifraktur Rfraktur".split(" "),
]);
/** A glyph name that's never a word: exactly a standard (Adobe Glyph List) name, with no suffix or variant part
 *  (".sc", ".alt", "A.Lovelace"), a ligature of such names joined by "_", uniXXXX or uXXXX[XX] in capitals, afii and
 *  five digits, or one this copy gave (g1, g2…, fontnames.ts). */
export const aglExact = (n: string): boolean => n === ".notdef" || AGL_MORE.has(n) || /^g\d+$/.test(n) || /^afii\d{5}$/.test(n) || /^uni(?:[0-9A-F]{4})+$/.test(n) || /^u[0-9A-F]{4,6}$/.test(n)
  || (!/[._]/.test(n) && !!glyphUnicode(n)) || (/_/.test(n) && !n.includes(".") && n.split("_").every((p) => !!p && !p.includes("_") && aglExact(p)));

// the standard 14 fonts' widths (their AFM metrics, which every reader uses when a file lists none), through pdf-lib
const STD_NAMES: [RegExp, StandardFonts][] = [
  [/Courier.*Bold.*(Oblique|Italic)|Courier.*(Oblique|Italic).*Bold/i, StandardFonts.CourierBoldOblique], [/Courier.*Bold/i, StandardFonts.CourierBold], [/Courier.*(Oblique|Italic)/i, StandardFonts.CourierOblique], [/Courier/i, StandardFonts.Courier],
  [/(Times|Roman).*Bold.*Italic/i, StandardFonts.TimesRomanBoldItalic], [/(Times|Roman).*Bold/i, StandardFonts.TimesRomanBold], [/(Times|Roman).*Italic/i, StandardFonts.TimesRomanItalic], [/Times|Roman/i, StandardFonts.TimesRoman],
  [/Symbol/i, StandardFonts.Symbol], [/Dingbats/i, StandardFonts.ZapfDingbats],
  [/(Helvetica|Arial).*Bold.*(Oblique|Italic)/i, StandardFonts.HelveticaBoldOblique], [/(Helvetica|Arial).*Bold/i, StandardFonts.HelveticaBold], [/(Helvetica|Arial).*(Oblique|Italic)/i, StandardFonts.HelveticaOblique], [/./, StandardFonts.Helvetica],
];
const embedders = new Map<StandardFonts, StandardFontEmbedder>();
/** A standard font's width for a character, per 1000 units of font size (undefined when it has no such glyph). */
export function stdWidth(base: string, ch: string): number | undefined {
  const name = STD_NAMES.find(([re]) => re.test(base))![1];
  let e = embedders.get(name);
  if (!e) { e = StandardFontEmbedder.for(name as any); embedders.set(name, e); }
  try { return e.widthOfTextAtSize(ch, 1000); } catch { return undefined; }
}
export const standardName = (base: string) => STD_NAMES.find(([re]) => re.test(base))![1];

const FONT_CACHE = new WeakMap<PDFDict, Font>();
/** Read a font dictionary. `std` gives a standard 14 font's width for a character when the file doesn't list widths. */
export function readFont(ctx: PDFContext, dict: PDFDict, std: (base: string, ch: string) => number | undefined = stdWidth): Font {
  const hit = FONT_CACHE.get(dict);
  if (hit) return hit;
  const sub = nameOf(dict.lookup(PDFName.of("Subtype"))), base = nameOf(dict.lookup(PDFName.of("BaseFont"))).replace(/^[A-Z]{6}\+/, "");
  const tu = dict.lookup(PDFName.of("ToUnicode")), toUni = tu instanceof PDFStream ? toUnicodeOf(ctx, tu) : null;
  let f: Font;
  if (sub === "Type0") {
    const desc = dict.lookup(PDFName.of("DescendantFonts")), cid = desc instanceof PDFArray ? desc.lookup(0) : undefined;
    const cd = cid instanceof PDFDict ? cid : undefined, fd = cd?.lookup(PDFName.of("FontDescriptor"));
    const enc = dict.lookup(PDFName.of("Encoding")), encName = nameOf(enc);
    let spaces: { len: number; lo: number; hi: number }[] = [], cidOf: ((c: number) => number) | null = null, vertical = false;
    const cm = cidMapOf(ctx, dict.get(PDFName.of("Encoding")));
    if (cm) { spaces = cm.spaces; cidOf = cm.cidOf; vertical = cm.vertical; }
    else if (encName === "Identity-V" || /-V$/.test(encName)) vertical = true;
    if (!spaces.length && toUni?.spaces.length) spaces = toUni.spaces; // the ToUnicode's codespace says how the codes split
    const dw = n2(cd?.lookup(PDFName.of("DW"))) ?? 1000, W = new Map<number, number>(), w = cd?.lookup(PDFName.of("W"));
    if (w instanceof PDFArray) {
      const a = w.asArray().map((x) => (x instanceof PDFRef ? ctx.lookup(x) : x));
      for (let k = 0; k < a.length && W.size < 200000;) {
        const first = n2(a[k] as PDFObject), next = a[k + 1];
        if (first === undefined) { k++; continue; }
        if (next instanceof PDFArray) { next.asArray().forEach((x, j) => { const v = n2(x instanceof PDFRef ? ctx.lookup(x) : x); if (v !== undefined) W.set(first + j, v); }); k += 2; }
        else { const last = n2(next as PDFObject), v = n2(a[k + 2] as PDFObject); if (last !== undefined && v !== undefined) for (let c = first; c <= Math.min(last, first + 65535); c++) W.set(c, v); k += 3; }
      }
    }
    const measured = spaces.length > 0 && !!cidOf;
    const asc = fd instanceof PDFDict ? descent(fd) : [0.9, -0.2];
    f = {
      name: base, type: "type0", measured, vertical, ascent: asc[0], descent: asc[1], embedded: fd instanceof PDFDict && ["FontFile", "FontFile2", "FontFile3"].some((k) => fd.has(PDFName.of(k))), base, dict,
      codes: (s) => splitCodes(s, spaces.length ? spaces : [{ len: 2, lo: 0, hi: 0xffff }]),
      width: (c) => (W.get(cidOf ? cidOf(c) : c) ?? dw) / 1000,
      unicode: (c) => toUni?.map.get(c) ?? "",
      unread: (c) => !toUni?.map.has(c), // (no ToUnicode, or one built on a CMap this doesn't carry: its text can't be told)
      encode: (ch) => { if (!toUni) return null; for (const [c, u] of toUni.map) if (u === ch) return c; return null; },
    };
  } else {
    const t3 = sub === "Type3", fm = t3 ? dict.lookup(PDFName.of("FontMatrix")) : undefined, scale = fm instanceof PDFArray ? n2(fm.lookup(0)) ?? 0.001 : 0.001;
    const first = n2(dict.lookup(PDFName.of("FirstChar"))) ?? 0, widths = dict.lookup(PDFName.of("Widths")), fd = dict.lookup(PDFName.of("FontDescriptor"));
    const missing = fd instanceof PDFDict ? n2(fd.lookup(PDFName.of("MissingWidth"))) ?? 0 : 0;
    const W = widths instanceof PDFArray ? widths.asArray().map((x) => n2(x instanceof PDFRef ? ctx.lookup(x) : x) ?? missing) : null;
    // the encoding: a base (Win / Mac / Standard) and the differences (§9.6.6)
    const enc = dict.lookup(PDFName.of("Encoding")), names = new Map<number, string>();
    let baseName = nameOf(enc instanceof PDFDict ? enc.lookup(PDFName.of("BaseEncoding")) : enc);
    if (enc instanceof PDFDict) { const diff = enc.lookup(PDFName.of("Differences")); if (diff instanceof PDFArray) { let c = 0; for (const x of diff.asArray()) { if (x instanceof PDFNumber) c = x.asNumber(); else if (x instanceof PDFName) names.set(c++, x.decodeText()); } } }
    const symbolic = /Symbol|Dingbats/i.test(base);
    if (!baseName) baseName = symbolic ? "" : /Courier|Helvetica|Times|Arial/i.test(base) && !(fd instanceof PDFDict && fd.has(PDFName.of("FontFile2"))) ? "StandardEncoding" : "WinAnsiEncoding";
    const baseUni = baseName === "MacRomanEncoding" ? macRoman : baseName === "StandardEncoding" ? standard : winAnsi;
    const uni = (c: number) => toUni?.map.get(c) ?? (names.has(c) ? glyphUnicode(names.get(c)!) : symbolic ? "" : baseUni(c));
    const asc = fd instanceof PDFDict ? descent(fd) : t3 ? t3Box(dict) : [0.9, -0.22];
    f = {
      name: base, type: t3 ? "type3" : "simple", measured: !!W || !!std, vertical: false, ascent: asc[0], descent: asc[1], embedded: fd instanceof PDFDict && ["FontFile", "FontFile2", "FontFile3"].some((k) => fd.has(PDFName.of(k))), base, dict,
      codes: (s) => Array.from(s, (code) => ({ code, len: 1 })),
      width: (c) => (W ? W[c - first] ?? missing : std?.(base, uni(c) || String.fromCharCode(c)) ?? 500) * (t3 ? scale : 0.001),
      unicode: uni,
      diffName: (c) => names.get(c),
      unread: (c) => (toUni && !toUni.complete && !toUni.map.has(c) ? true : !uni(c)), // (a code whose text neither its ToUnicode nor its encoding can tell)
      encodedUnicode: (c) => (names.has(c) ? glyphUnicode(names.get(c)!) : symbolic ? "" : baseUni(c)),
      encode: (ch) => {
        if (toUni) { for (const [c, u] of toUni.map) if (u === ch) return c; return null; }
        for (let c = 0; c < 256; c++) if (uni(c) === ch && (!W || (c >= first && c < first + W.length && W[c - first] > 0))) return c;
        return null;
      },
    };
  }
  FONT_CACHE.set(dict, f);
  return f;
}
function descent(fd: PDFDict): [number, number] {
  const a = n2(fd.lookup(PDFName.of("Ascent"))), d = n2(fd.lookup(PDFName.of("Descent"))), bb = fd.lookup(PDFName.of("FontBBox"));
  const box = bb instanceof PDFArray ? bb.asArray().map((x) => n2(x) ?? 0) : null;
  const up = a && a > 0 ? a : box ? box[3] : 900, down = d && d < 0 ? d : box ? Math.min(0, box[1]) : -220;
  return [Math.min(1.2, Math.max(0.6, up / 1000)), Math.max(-0.5, Math.min(-0.1, down / 1000))];
}
function t3Box(dict: PDFDict): [number, number] {
  const bb = dict.lookup(PDFName.of("FontBBox")), fm = dict.lookup(PDFName.of("FontMatrix"));
  const box = bb instanceof PDFArray ? bb.asArray().map((x) => n2(x) ?? 0) : null, s = fm instanceof PDFArray ? n2(fm.lookup(3)) ?? 0.001 : 0.001;
  return box ? [Math.max(0.6, box[3] * s), Math.min(-0.1, box[1] * s)] : [0.9, -0.22];
}
function splitCodes(s: Uint8Array, spaces: { len: number; lo: number; hi: number }[]) {
  const out: { code: number; len: number }[] = [], lens = [...new Set(spaces.map((x) => x.len))].sort((a, b) => a - b);
  for (let k = 0; k < s.length;) {
    let hit = 0;
    for (const len of lens) {
      if (k + len > s.length) break;
      let c = 0; for (let j = 0; j < len; j++) c = c * 256 + s[k + j];
      if (spaces.some((x) => x.len === len && c >= x.lo && c <= x.hi)) { out.push({ code: c, len }); hit = len; break; }
    }
    if (!hit) { const len = lens[0] ?? 1; let c = 0; for (let j = 0; j < len && k + j < s.length; j++) c = c * 256 + s[k + j]; out.push({ code: c, len }); hit = len; } // not in any range: the shortest length (§9.7.6.3)
    k += hit;
  }
  return out;
}

// ── The interpreter ──────────────────────────────────────
export type Glyph = { code: number; len: number; u: string; box: Rect; quad: [number, number][]; w: number; space: boolean; trm: Mat };
export type TextState = { font: Font | null; fontRes: string; size: number; tc: number; tw: number; th: number; tl: number; rise: number; mode: number; fill: string }; // fill: the colour text is painted in, as #rrggbb
export type Subpath = { box: Rect; curves: boolean; closed: boolean; ops: number[]; pts: [number, number][]; rect?: [number, number, number, number] }; // pts and rect: in the space the path was built in
/** The rest of the graphics state that decides what a paint covers (§8.4): the line's width, caps, joins and miter limit
 *  (in the space it was set in, with the CTM it was set under), whether fills or strokes paint a pattern (§8.7.3),
 *  whether a soft mask is on (§11.6.5), and the clip so far as a box in page space (null: the whole page). */
export type Pen = { lw: number; cap: number; join: number; ml: number; fillPat: boolean; strokePat: boolean; smask: boolean; clip: Rect | null; mask?: { form: PDFStream; ctm: Mat; site?: MaskSite };
  /** the dash pattern (§8.4.3.6), when it isn't solid: lengths and phase in user space */
  dash?: { arr: number[]; phase: number } }; // mask: the soft mask's group (§11.6.5.2), the CTM it was set under, and the gs that set it
/** Where a soft mask was set: the gs operator (its content stream's operators, its index) and its graphics state. */
export type MaskSite = { ops: Op[]; i: number; gs: PDFDict };
/** What a form XObject inherits from where it's drawn (§8.10.1: the graphics state at the Do, text state included). */
export type Inherited = { ts: TextState; pen: Pen };
export const NEW_PEN: Pen = { lw: 1, cap: 0, join: 0, ml: 10, fillPat: false, strokePat: false, smask: false, clip: null };
export const NEW_TEXT: TextState = { font: null, fontRes: "", size: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0, mode: 0, fill: "#000000" };
export type Visit = {
  text?: (i: number, glyphs: Glyph[], ts: TextState, ctm: Mat, tm: Mat, pen: Pen) => void;
  image?: (i: number, name: string, ctm: Mat, xobj: PDFStream, pen: Pen) => void;
  inlineImage?: (i: number, ctm: Mat, pen: Pen) => void;
  form?: (i: number, name: string, ctm: Mat, xobj: PDFStream, from: Inherited) => void;
  paint?: (i: number, subpaths: Subpath[], ctm: Mat, op: string, clip: boolean, pen: Pen, fill: string) => void; // fill: the fill colour then, as #rrggbb (findfields.ts tells a shaded box from a black bar)
  shading?: (i: number, ctm: Mat, pen: Pen) => void;
  mark?: (i: number, kind: "begin" | "end", tag: string, props: Val | undefined) => void;
};
/** How far a stroke's paint reaches from its path, in page space: half the line width through the CTM (its larger
 *  axis), at least half a unit (a 0-width line is one device pixel), and the miter's spike where corners are mitred. */
export function strokeReach(pen: Pen, ctm: Mat, corners: boolean): number {
  const a = ctm[0], b = ctm[1], c = ctm[2], d = ctm[3], p = a * a + b * b + c * c + d * d, q = Math.sqrt((a * a + b * b - c * c - d * d) ** 2 + 4 * (a * c + b * d) ** 2);
  const half = Math.max(pen.lw * Math.sqrt((p + q) / 2), 1) / 2;
  return half * Math.max(Math.SQRT2, corners && pen.join === 0 ? Math.max(1, pen.ml) : 1);
}
export const grow = (r: Rect, by: number): Rect => [r[0] - by, r[1] - by, r[2] + 2 * by, r[3] + 2 * by];
const meet = (a: Rect | null, b: Rect): Rect => { if (!a) return b; const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]), x1 = Math.min(a[0] + a[2], b[0] + b[2]), y1 = Math.min(a[1] + a[3], b[1] + b[3]); return [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)]; };
const ID: Mat = [1, 0, 0, 1, 0, 0];
/** A gray, RGB or CMYK colour (0…1 each) as #rrggbb. */
export function hexOf(c: number[]): string {
  const k = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
  if (c.length === 1) return `#${k(c[0])}${k(c[0])}${k(c[0])}`;
  if (c.length === 4) { const [C, M, Y, K] = c; return `#${k((1 - C) * (1 - K))}${k((1 - M) * (1 - K))}${k((1 - Y) * (1 - K))}`; }
  return `#${k(c[0])}${k(c[1] ?? 0)}${k(c[2] ?? 0)}`;
}
export type Res = { fonts: (name: string) => PDFDict | undefined; xobject: (name: string) => PDFStream | undefined; gsFont: (name: string) => [PDFDict, number] | undefined; gs: (name: string) => PDFDict | undefined; space: (name: string) => string };
export function resourcesOf(ctx: PDFContext, res: PDFObject | undefined): Res {
  const d = res instanceof PDFRef ? ctx.lookup(res) : res, dict = d instanceof PDFDict ? d : undefined;
  const sub = (k: string) => { const x = dict?.lookup(PDFName.of(k)); return x instanceof PDFDict ? x : undefined; };
  const fonts = sub("Font"), xo = sub("XObject"), gs = sub("ExtGState"), cs = sub("ColorSpace");
  return {
    fonts: (n) => { const f = fonts?.lookup(PDFName.of(n)); return f instanceof PDFDict ? f : undefined; },
    xobject: (n) => { const x = xo?.lookup(PDFName.of(n)); return x instanceof PDFStream ? x : undefined; },
    gsFont: (n) => { const g = gs?.lookup(PDFName.of(n)); const f = g instanceof PDFDict ? g.lookup(PDFName.of("Font")) : undefined; if (f instanceof PDFArray) { const fd = f.lookup(0), size = n2(f.lookup(1)); if (fd instanceof PDFDict && size !== undefined) return [fd, size]; } return undefined; },
    gs: (n) => { const g = gs?.lookup(PDFName.of(n)); return g instanceof PDFDict ? g : undefined; },
    space: (n) => { const x = cs?.lookup(PDFName.of(n)); return x instanceof PDFName ? x.decodeText() : x instanceof PDFArray ? nameOf(x.lookup(0)) : n; }, // a colour space's family
  };
}

/** Run a content stream's operators, reporting what is drawn where (user space of the page, through `ctm0`). A form's
 *  content starts from the state it was drawn in (`from`, §8.10.1), text state included. */
export function walk(ctx: PDFContext, ops: Op[], res: Res, ctm0: Mat, visit: Visit, std: (base: string, ch: string) => number | undefined = stdWidth, from?: Inherited) {
  type G = { ctm: Mat; ts: TextState; pen: Pen };
  let g: G = { ctm: ctm0, ts: { ...(from?.ts ?? NEW_TEXT) }, pen: { ...(from?.pen ?? NEW_PEN) } };
  const stack: G[] = [];
  let tm: Mat = ID, tlm: Mat = ID;
  let path: Subpath[] = [], cur: Subpath | null = null, cx = 0, cy = 0, sx = 0, sy = 0, clip = false;
  const pt = (i: number, x: number, y: number, curve = false) => {
    if (!cur) { cur = { box: [x, y, 0, 0], curves: false, closed: false, ops: [], pts: [] }; path.push(cur); }
    cur.pts.push([x, y]);
    const [ux, uy] = at(g.ctm, x, y), b = cur.box;
    if (!cur.ops.length) { b[0] = ux; b[1] = uy; b[2] = 0; b[3] = 0; }
    const x0 = Math.min(b[0], ux), y0 = Math.min(b[1], uy), x1 = Math.max(b[0] + b[2], ux), y1 = Math.max(b[1] + b[3], uy);
    cur.box = [x0, y0, x1 - x0, y1 - y0];
    if (!cur.ops.includes(i)) cur.ops.push(i);
    if (curve) cur.curves = true;
  };
  const show = (i: number, items: Val[]) => {
    const ts = g.ts, f = ts.font, glyphs: Glyph[] = [];
    if (!f) return;
    const size = ts.size, th = ts.th;
    for (const it of items) {
      if (typeof it === "number") { tm = mul(tm, f.vertical ? [1, 0, 0, 1, 0, -(it / 1000) * size] : [1, 0, 0, 1, -(it / 1000) * size * th, 0]); continue; }
      if (!isStr(it)) continue;
      for (const { code, len } of f.codes(it.s)) {
        const w0 = f.width(code), space = code === 32 && len === 1;
        const trm = mul(g.ctm, mul(tm, [size * th, 0, 0, size, 0, ts.rise])); // (§9.4.4: Trm = [Tfs·Th 0 0 Tfs 0 Trise] × Tm × CTM; mul(a, b) applies b first)
        const quad: [number, number][] = f.vertical
          ? [[-w0 / 2, -1], [w0 / 2, -1], [w0 / 2, 0], [-w0 / 2, 0]].map(([u, v]) => at(trm, u, v))
          : [[0, f.descent], [w0, f.descent], [w0, f.ascent], [0, f.ascent]].map(([u, v]) => at(trm, u, v));
        const xs = quad.map((p) => p[0]), ys = quad.map((p) => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys);
        glyphs.push({ code, len, u: f.unicode(code), box: [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0], quad, w: w0, space, trm });
        if (f.vertical) tm = mul(tm, [1, 0, 0, 1, 0, -size + ts.tc + (space ? ts.tw : 0)]); // DW2's default advance: 1 em down (§9.7.4.3)
        else tm = mul(tm, [1, 0, 0, 1, (w0 * size + ts.tc + (space ? ts.tw : 0)) * th, 0]);
      }
    }
    visit.text?.(i, glyphs, { ...ts }, g.ctm, tm, g.pen);
  };
  const fontAt = (name: string) => { const d = res.fonts(name); return d ? readFont(ctx, d, std) : null; };
  for (let i = 0; i < ops.length; i++) {
    const { op, args: a } = ops[i];
    switch (op) {
      case "q": if (stack.length < 256) stack.push({ ctm: g.ctm, ts: { ...g.ts }, pen: { ...g.pen } }); break;
      case "Q": if (stack.length) g = stack.pop()!; break;
      case "cm": if (a.length >= 6) g = { ...g, ctm: mul(g.ctm, a.slice(0, 6).map((x) => num(x)) as Mat) }; break;
      case "gs": {
        const n = a[0];
        if (!isName(n)) break;
        const f = res.gsFont(n.n), d = res.gs(n.n);
        if (f) g = { ...g, ts: { ...g.ts, font: readFont(ctx, f[0], std), size: f[1] } };
        if (d) {
          const pen = { ...g.pen }, lw = n2(d.lookup(PDFName.of("LW"))), lc = n2(d.lookup(PDFName.of("LC"))), lj = n2(d.lookup(PDFName.of("LJ"))), ml = n2(d.lookup(PDFName.of("ML"))), sm = d.lookup(PDFName.of("SMask"));
          if (lw !== undefined) pen.lw = lw; if (lc !== undefined) pen.cap = lc; if (lj !== undefined) pen.join = lj; if (ml !== undefined) pen.ml = ml;
          const dd = d.lookup(PDFName.of("D")); // (a dash pattern set by the graphics state: [[lengths] phase])
          if (dd instanceof PDFArray) { const la = dd.lookup(0), arr = la instanceof PDFArray ? Array.from({ length: la.size() }, (_, k) => n2(la.lookup(k)) ?? 0) : []; pen.dash = arr.some((x) => x > 0) ? { arr, phase: n2(dd.lookup(1)) ?? 0 } : undefined; }
          if (sm !== undefined) {
            pen.smask = !(sm instanceof PDFName && sm.decodeText() === "None");
            const gf = sm instanceof PDFDict ? sm.lookup(PDFName.of("G")) : undefined;
            pen.mask = gf instanceof PDFStream ? { form: gf, ctm: g.ctm, site: { ops, i, gs: d } } : undefined;
          }
          g = { ...g, pen };
        }
        break;
      }
      case "w": g = { ...g, pen: { ...g.pen, lw: Math.abs(num(a[0], 1)) } }; break;
      case "d": { const arr = Array.isArray(a[0]) ? a[0].map((x) => num(x)) : []; g = { ...g, pen: { ...g.pen, dash: arr.some((x) => x > 0) ? { arr, phase: num(a[1]) } : undefined } }; break; }
      case "J": g = { ...g, pen: { ...g.pen, cap: num(a[0]) } }; break;
      case "j": g = { ...g, pen: { ...g.pen, join: num(a[0]) } }; break;
      case "M": g = { ...g, pen: { ...g.pen, ml: num(a[0], 10) } }; break;
      case "cs": case "CS": { const pat = isName(a[0]) && res.space(a[0].n) === "Pattern"; g = { ...g, pen: { ...g.pen, ...(op === "cs" ? { fillPat: pat } : { strokePat: pat }) } }; break; }
      case "SCN": if (isName(a[a.length - 1])) g = { ...g, pen: { ...g.pen, strokePat: true } }; break;
      case "G": case "RG": case "K": case "SC": g = { ...g, pen: { ...g.pen, strokePat: false } }; break;
      case "BT": tm = tlm = ID; break;
      case "ET": break;
      case "Tf": if (isName(a[0])) g = { ...g, ts: { ...g.ts, font: fontAt(a[0].n), fontRes: a[0].n, size: num(a[1]) } }; break;
      case "g": g = { ...g, ts: { ...g.ts, fill: hexOf([num(a[0])]) }, pen: { ...g.pen, fillPat: false } }; break;
      case "rg": g = { ...g, ts: { ...g.ts, fill: hexOf([num(a[0]), num(a[1]), num(a[2])]) }, pen: { ...g.pen, fillPat: false } }; break;
      case "k": g = { ...g, ts: { ...g.ts, fill: hexOf([num(a[0]), num(a[1]), num(a[2]), num(a[3])]) }, pen: { ...g.pen, fillPat: false } }; break;
      case "sc": case "scn":
        if (op === "scn" && isName(a[a.length - 1])) { g = { ...g, pen: { ...g.pen, fillPat: true } }; break; }
        if (a.length >= 1 && a.length <= 4 && a.every((x) => typeof x === "number")) g = { ...g, ts: { ...g.ts, fill: hexOf(a.map((x) => num(x))) } };
        break;
      case "Tc": g = { ...g, ts: { ...g.ts, tc: num(a[0]) } }; break;
      case "Tw": g = { ...g, ts: { ...g.ts, tw: num(a[0]) } }; break;
      case "Tz": g = { ...g, ts: { ...g.ts, th: num(a[0], 100) / 100 } }; break;
      case "TL": g = { ...g, ts: { ...g.ts, tl: num(a[0]) } }; break;
      case "Ts": g = { ...g, ts: { ...g.ts, rise: num(a[0]) } }; break;
      case "Tr": g = { ...g, ts: { ...g.ts, mode: num(a[0]) } }; break;
      case "Td": tlm = mul(tlm, [1, 0, 0, 1, num(a[0]), num(a[1])]); tm = tlm; break;
      case "TD": g = { ...g, ts: { ...g.ts, tl: -num(a[1]) } }; tlm = mul(tlm, [1, 0, 0, 1, num(a[0]), num(a[1])]); tm = tlm; break;
      case "Tm": if (a.length >= 6) { tlm = a.slice(0, 6).map((x) => num(x)) as Mat; tm = tlm; } break;
      case "T*": tlm = mul(tlm, [1, 0, 0, 1, 0, -g.ts.tl]); tm = tlm; break;
      case "Tj": show(i, [a[0]]); break;
      case "TJ": show(i, Array.isArray(a[0]) ? a[0] : []); break;
      case "'": tlm = mul(tlm, [1, 0, 0, 1, 0, -g.ts.tl]); tm = tlm; show(i, [a[0]]); break;
      case "\"": g = { ...g, ts: { ...g.ts, tw: num(a[0]), tc: num(a[1]) } }; tlm = mul(tlm, [1, 0, 0, 1, 0, -g.ts.tl]); tm = tlm; show(i, [a[2]]); break;
      case "m": cur = null; cx = sx = num(a[0]); cy = sy = num(a[1]); pt(i, cx, cy); break;
      case "l": cx = num(a[0]); cy = num(a[1]); pt(i, cx, cy); break;
      case "c": pt(i, num(a[0]), num(a[1]), true); pt(i, num(a[2]), num(a[3]), true); cx = num(a[4]); cy = num(a[5]); pt(i, cx, cy, true); break;
      case "v": pt(i, num(a[0]), num(a[1]), true); cx = num(a[2]); cy = num(a[3]); pt(i, cx, cy, true); break;
      case "y": pt(i, num(a[0]), num(a[1]), true); cx = num(a[2]); cy = num(a[3]); pt(i, cx, cy, true); break;
      case "h": { const c = cur as Subpath | null; if (c) { c.closed = true; if (!c.ops.includes(i)) c.ops.push(i); } cx = sx; cy = sy; break; }
      case "re": {
        const [x, y, w, h] = [num(a[0]), num(a[1]), num(a[2]), num(a[3])];
        cur = null; pt(i, x, y); pt(i, x + w, y); pt(i, x + w, y + h); pt(i, x, y + h);
        const c = cur as Subpath | null; if (c) { c.closed = true; c.rect = [x, y, w, h]; } cur = null; cx = sx = x; cy = sy = y; break;
      }
      case "W": case "W*": clip = true; break;
      case "S": case "s": case "f": case "F": case "f*": case "B": case "B*": case "b": case "b*": case "n":
        visit.paint?.(i, path, g.ctm, op, clip, g.pen, g.ts.fill);
        if (clip && path.length) { const xs = path.flatMap((p) => [p.box[0], p.box[0] + p.box[2]]), ys = path.flatMap((p) => [p.box[1], p.box[1] + p.box[3]]), x0 = Math.min(...xs), y0 = Math.min(...ys); g = { ...g, pen: { ...g.pen, clip: meet(g.pen.clip, [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0]) } }; }
        path = []; cur = null; clip = false; break;
      case "Do": {
        const n = a[0];
        if (!isName(n)) break;
        const x = res.xobject(n.n), sub = x?.dict.lookup(PDFName.of("Subtype"));
        if (x && sub === PDFName.of("Image")) visit.image?.(i, n.n, g.ctm, x, g.pen);
        else if (x && sub === PDFName.of("Form")) {
          const m = x.dict.lookup(PDFName.of("Matrix")), fm = m instanceof PDFArray && m.size() === 6 ? (m.asArray().map((v) => n2(v) ?? 0) as Mat) : ID;
          visit.form?.(i, n.n, mul(g.ctm, fm), x, { ts: { ...g.ts }, pen: { ...g.pen } });
        }
        break;
      }
      case "BI": visit.inlineImage?.(i, g.ctm, g.pen); break;
      case "sh": visit.shading?.(i, g.ctm, g.pen); break;
      case "BMC": visit.mark?.(i, "begin", isName(a[0]) ? a[0].n : "", undefined); break;
      case "BDC": visit.mark?.(i, "begin", isName(a[0]) ? a[0].n : "", a[1]); break;
      case "EMC": visit.mark?.(i, "end", "", undefined); break;
    }
  }
}

/** A form XObject's content and resources (its own, else the ones it sits in, §7.8.3). */
export function formContent(ctx: PDFContext, x: PDFStream, outer: Res): { ops: Op[]; res: Res; bbox: Rect | null } | null {
  const b = streamBytes(x);
  if (!b) return null;
  const r = x.dict.get(PDFName.of("Resources")), bb = x.dict.lookup(PDFName.of("BBox"));
  const box = bb instanceof PDFArray && bb.size() === 4 ? bb.asArray().map((v) => n2(v) ?? 0) : null;
  return { ops: parseContent(b), res: r ? resourcesOf(ctx, r) : outer, bbox: box ? [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.abs(box[2] - box[0]), Math.abs(box[3] - box[1])] : null };
}
/** A rectangle through a matrix, as the axis-aligned box around it. */
export function boxThrough(m: Mat, r: Rect): Rect {
  const ps = [at(m, r[0], r[1]), at(m, r[0] + r[2], r[1]), at(m, r[0] + r[2], r[1] + r[3]), at(m, r[0], r[1] + r[3])], xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  return [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0];
}
export const overlap = (a: Rect, b: Rect): number => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
export const touches = (a: Rect, b: Rect) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
export { inv, mul, at };
export const textOfStr = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : "");
