// Glyph scrubbing for redaction: a font that drew text a redaction took out keeps no trace of that text in the copy.
// Subset fonts often number their glyphs in the order the text first used them, so a glyph program, a ToUnicode entry
// or a /Differences name left behind for a removed letter spells the removed words back. For every font that drew a
// removed glyph, in the rebuilt copy:
//  - its ToUnicode keeps only the codes kept content uses; a simple font's /Differences and a Type 3 font's /CharProcs
//    likewise; /CharSet and /CIDSet go, and a CIDToGIDMap forgets the removed-only CIDs;
//  - an embedded TrueType program (glyf/loca, ISO/IEC 14496-22 and Apple's TrueType reference) has the outline of every
//    glyph no kept code draws emptied (glyph 0 and the parts of kept composite glyphs stay), loca and the checksums
//    rewritten, the cmap holding only kept glyphs, the post table's names only kept glyphs', and only the tables a PDF
//    reader draws with kept;
//  - an embedded CFF program (Adobe Technical Note #5176, Type 2 charstrings #5177; Type1C, CIDFontType0C, or an
//    OpenType font's CFF table) has those glyphs' charstrings replaced by a bare endchar, the subroutines only they
//    called blanked, their charset entries and the names only they used cleared;
//  - widths may stay (they say nothing a reader can spell).
// A program this can't take apart safely (Type 1, CFF2, a predefined CMap it can't follow, an accent glyph built from
// others) is reported, and the pages that drew removed glyphs with it become pictures.
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, type PDFContext, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { cidMapOf, toUnicodeOf, formContent, glyphUnicode, latin1, macRoman, pageContent, parseCMap, parseContent, readFont, resourcesOf, stdWidth, streamBytes, walk, type Font, type Glyph, type Inherited, type Op, type Res } from "./content.ts";

const N = (s: string) => PDFName.of(s);
// ── bytes ────────────────────────────────────────────────
const u16 = (b: Uint8Array, o: number) => ((b[o] << 8) | b[o + 1]) >>> 0;
const i16 = (b: Uint8Array, o: number) => { const v = u16(b, o); return v & 0x8000 ? v - 0x10000 : v; };
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
class Bytes {
  private b = new Uint8Array(1024); n = 0;
  private room(k: number) { if (this.n + k > this.b.length) { const nb = new Uint8Array(Math.max(this.b.length * 2, this.n + k)); nb.set(this.b.subarray(0, this.n)); this.b = nb; } }
  u8(v: number) { this.room(1); this.b[this.n++] = v & 255; return this; }
  u16(v: number) { return this.u8(v >> 8).u8(v); }
  u32(v: number) { return this.u16((v >>> 16) & 0xffff).u16(v & 0xffff); }
  put(a: Uint8Array) { this.room(a.length); this.b.set(a, this.n); this.n += a.length; return this; }
  pad(k: number) { while (this.n % k) this.u8(0); return this; }
  done() { return this.b.slice(0, this.n); }
}

// ── sfnt: the TrueType / OpenType container ──────────────
export type Sfnt = { flavor: number; tables: Map<string, Uint8Array> };
const tagAt = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
export function readSfnt(b: Uint8Array): Sfnt | null {
  if (b.length < 12) return null;
  const flavor = u32(b, 0);
  if (flavor !== 0x00010000 && flavor !== 0x74727565 && flavor !== 0x4f54544f) return null; // (a collection isn't one font)
  const n = u16(b, 4), tables = new Map<string, Uint8Array>();
  if (12 + 16 * n > b.length) return null;
  for (let i = 0; i < n; i++) { const o = 12 + 16 * i, off = u32(b, o + 8), len = u32(b, o + 12); if (off + len > b.length) return null; tables.set(tagAt(b, o), b.slice(off, off + len)); }
  return { flavor, tables };
}
const sum32 = (b: Uint8Array) => { let s = 0; for (let i = 0; i < b.length; i += 4) s = (s + (((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0))) >>> 0; return s; };
export function writeSfnt(f: Sfnt): Uint8Array {
  const tags = [...f.tables.keys()].sort(), n = tags.length;
  const head = f.tables.get("head"); if (head && head.length >= 12) { const h = head.slice(); h.fill(0, 8, 12); f.tables.set("head", h); } // checkSumAdjustment: worked out over the whole file below
  let es = 0; while (1 << (es + 1) <= n) es++;
  const out = new Bytes().u32(f.flavor).u16(n).u16((1 << es) * 16).u16(es).u16(n * 16 - (1 << es) * 16);
  let off = 12 + 16 * n; const at = new Map<string, number>();
  for (const t of tags) { const d = f.tables.get(t)!; out.put(latin1(t)).u32(sum32(d)).u32(off).u32(d.length); at.set(t, off); off += (d.length + 3) & ~3; }
  for (const t of tags) out.put(f.tables.get(t)!).pad(4);
  const all = out.done();
  if (at.has("head") && f.tables.get("head")!.length >= 12) { const adj = (0xb1b0afba - sum32(all)) >>> 0, o = at.get("head")! + 8; all[o] = adj >>> 24; all[o + 1] = (adj >>> 16) & 255; all[o + 2] = (adj >>> 8) & 255; all[o + 3] = adj & 255; }
  return all;
}
const numGlyphs = (f: Sfnt) => { const m = f.tables.get("maxp"); return m && m.length >= 6 ? u16(m, 4) : 0; };

// ── glyf / loca ──────────────────────────────────────────
function locaOf(f: Sfnt): number[] | null {
  const head = f.tables.get("head"), loca = f.tables.get("loca"), glyf = f.tables.get("glyf"), n = numGlyphs(f);
  if (!head || !loca || !glyf || head.length < 54 || !n) return null;
  const long = i16(head, 50) === 1, off: number[] = [];
  for (let i = 0; i <= n; i++) {
    const v = long ? (i * 4 + 4 <= loca.length ? u32(loca, i * 4) : NaN) : i * 2 + 2 <= loca.length ? u16(loca, i * 2) * 2 : NaN;
    if (!(v >= 0) || v > glyf.length || (i && v < off[i - 1])) return null;
    off.push(v);
  }
  return off;
}
/** The glyphs a composite glyph is built from. */
function parts(g: Uint8Array): number[] {
  if (g.length < 10 || i16(g, 0) >= 0) return [];
  const out: number[] = [];
  for (let o = 10, k = 0; k < 1000 && o + 4 <= g.length; k++) {
    const flags = u16(g, o); out.push(u16(g, o + 2)); o += 4;
    o += flags & 1 ? 4 : 2;                                  // the arguments: words or bytes
    o += flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0; // a scale, an x and y scale, or a 2×2
    if (!(flags & 0x20)) break;                              // no more components
  }
  return out;
}
/** Empty every glyph's outline but `keep`'s (with glyph 0 and what kept composites are built from). The glyphs kept. */
function emptyGlyf(f: Sfnt, keep: Set<number>): Set<number> | null {
  const off = locaOf(f), glyf = f.tables.get("glyf"), n = numGlyphs(f);
  if (!off || !glyf) return null;
  const all = new Set([0, ...[...keep].filter((g) => g < n)]), stack = [...all];
  while (stack.length) { const g = stack.pop()!; for (const c of parts(glyf.subarray(off[g], off[g + 1]))) if (c < n && !all.has(c)) { all.add(c); stack.push(c); } }
  const out = new Bytes(), loca = new Bytes();
  for (let g = 0; g < n; g++) { loca.u32(out.n); if (all.has(g)) out.put(glyf.subarray(off[g], off[g + 1])).pad(4); }
  loca.u32(out.n);
  f.tables.set("glyf", out.done()); f.tables.set("loca", loca.done());
  const head = f.tables.get("head")!.slice(); head[50] = 0; head[51] = 1; f.tables.set("head", head); // long offsets from here on
  return all;
}

// ── cmap ─────────────────────────────────────────────────
export type CmapSub = { platform: number; encoding: number; map: Map<number, number> };
export function readCmap(t: Uint8Array): CmapSub[] | null {
  if (t.length < 4) return null;
  const subs: CmapSub[] = [];
  for (let i = 0, n = u16(t, 2); i < n; i++) {
    const r = 4 + 8 * i; if (r + 8 > t.length) return null;
    const platform = u16(t, r), encoding = u16(t, r + 2), o = u32(t, r + 4); if (o + 4 > t.length) return null;
    const fmt = u16(t, o), map = new Map<number, number>();
    if (fmt === 0) { for (let c = 0; c < 256 && o + 6 + c < t.length; c++) if (t[o + 6 + c]) map.set(c, t[o + 6 + c]); }
    else if (fmt === 4) {
      const segX2 = u16(t, o + 6), seg = segX2 >> 1, ends = o + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
      if (ranges + segX2 > t.length) return null;
      for (let s = 0; s < seg; s++) {
        const end = u16(t, ends + 2 * s), start = u16(t, starts + 2 * s), delta = u16(t, deltas + 2 * s), ro = u16(t, ranges + 2 * s);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g: number;
          if (!ro) g = (c + delta) & 0xffff;
          else { const a = ranges + 2 * s + ro + 2 * (c - start); if (a + 2 > t.length) continue; g = u16(t, a); if (g) g = (g + delta) & 0xffff; }
          if (g) map.set(c, g);
        }
      }
    } else if (fmt === 6) { const first = u16(t, o + 6), cnt = u16(t, o + 8); for (let k = 0; k < cnt && o + 12 + 2 * k <= t.length; k++) { const g = u16(t, o + 10 + 2 * k); if (g) map.set(first + k, g); } }
    else if (fmt === 12) { const groups = u32(t, o + 12); for (let k = 0; k < groups && o + 28 + 12 * k <= t.length; k++) { const a = o + 16 + 12 * k, s0 = u32(t, a), e0 = u32(t, a + 4), g0 = u32(t, a + 8); for (let c = s0; c <= e0 && c - s0 < 0x20000; c++) map.set(c, g0 + (c - s0)); } }
    else continue; // a format this doesn't read (2, 8, 10, 13, 14): it isn't written back
    subs.push({ platform, encoding, map });
  }
  return subs;
}
function cmapBody(s: CmapSub): Uint8Array {
  const codes = [...s.map.keys()].sort((a, b) => a - b), b = new Bytes();
  if (codes.some((c) => c > 0xffff)) { // format 12: groups of consecutive codes and glyphs
    const groups: [number, number, number][] = [];
    for (const c of codes) { const g = s.map.get(c)!, last = groups[groups.length - 1]; if (last && c === last[1] + 1 && g === last[2] + (c - last[0])) last[1] = c; else groups.push([c, c, g]); }
    b.u16(12).u16(0).u32(16 + 12 * groups.length).u32(0).u32(groups.length); for (const [a, e, g] of groups) b.u32(a).u32(e).u32(g);
    return b.done();
  }
  if (s.platform === 1) { // format 6, a trimmed table (Mac codes)
    const first = codes[0] ?? 0, cnt = codes.length ? codes[codes.length - 1] - first + 1 : 0;
    b.u16(6).u16(10 + 2 * cnt).u16(0).u16(first).u16(cnt); for (let k = 0; k < cnt; k++) b.u16(s.map.get(first + k) ?? 0);
    return b.done();
  }
  const segs: [number, number, number][] = []; // format 4: runs of consecutive codes with a constant delta
  for (const c of codes) { const g = s.map.get(c)!, last = segs[segs.length - 1]; if (last && c === last[1] + 1 && ((g - c) & 0xffff) === last[2]) last[1] = c; else segs.push([c, c, (g - c) & 0xffff]); }
  segs.push([0xffff, 0xffff, 1]);
  const n = segs.length; let es = 0; while (1 << (es + 1) <= n) es++;
  b.u16(4).u16(16 + 8 * n).u16(0).u16(2 * n).u16(2 * (1 << es)).u16(es).u16(2 * n - 2 * (1 << es));
  for (const s0 of segs) b.u16(s0[1]); b.u16(0); for (const s0 of segs) b.u16(s0[0]); for (const s0 of segs) b.u16(s0[2]); for (let k = 0; k < n; k++) b.u16(0);
  return b.done();
}
export function writeCmap(subs: CmapSub[]): Uint8Array {
  const bodies = subs.map(cmapBody), b = new Bytes().u16(0).u16(subs.length);
  let off = 4 + 8 * subs.length;
  subs.forEach((s, i) => { b.u16(s.platform).u16(s.encoding).u32(off); off += bodies[i].length; });
  for (const x of bodies) b.put(x);
  return b.done();
}
/** The post table with only kept glyphs named (format 2); other formats carry no subset names. */
function scrubPost(t: Uint8Array, kept: Set<number>): Uint8Array {
  if (t.length < 34 || u32(t, 0) !== 0x00020000) return t;
  const num = u16(t, 32), idx: number[] = [], names: Uint8Array[] = [];
  for (let k = 0; k < num; k++) idx.push(u16(t, 34 + 2 * k));
  for (let o = 34 + 2 * num; o < t.length;) { const len = t[o]; names.push(t.slice(o + 1, o + 1 + len)); o += 1 + len; }
  const out = new Bytes().put(t.subarray(0, 32)).u16(num), keptNames: Uint8Array[] = [];
  for (let g = 0; g < num; g++) { const v = idx[g]; if (v < 258 || !kept.has(g)) out.u16(kept.has(g) ? v : 0); else { keptNames.push(names[v - 258] ?? new Uint8Array(0)); out.u16(257 + keptNames.length); } }
  for (const nm of keptNames) out.u8(nm.length).put(nm);
  return out.done();
}
const SFNT_KEEP = new Set(["head", "hhea", "maxp", "loca", "glyf", "cmap", "post", "name", "OS/2", "cvt ", "fpgm", "prep", "gasp", "hmtx", "vhea", "vmtx", "CFF "]);

// ── CFF (#5176) ──────────────────────────────────────────
export type Entry = { op: number; args: number[]; raw: Uint8Array };
type Priv = { dict: Entry[]; subrs: Uint8Array[] };
export type Cff = {
  hdr: Uint8Array; names: Uint8Array[]; top: Entry[]; strings: Uint8Array[]; gsubrs: Uint8Array[]; cs: Uint8Array[];
  charset: number[] | number; enc: number | { map: Map<number, number>; supplements: boolean } | null;
  priv: Priv | null; fds: { dict: Entry[]; priv: Priv | null }[] | null; fdselect: Uint8Array | null; fdOf: number[] | null; cid: boolean;
};
function readIndex(b: Uint8Array, o: number): { items: Uint8Array[]; end: number } | null {
  if (o + 2 > b.length) return null;
  const count = u16(b, o);
  if (!count) return { items: [], end: o + 2 };
  const size = b[o + 2], at = (k: number) => { let v = 0; for (let j = 0; j < size; j++) v = v * 256 + b[o + 3 + k * size + j]; return v; };
  if (size < 1 || size > 4) return null;
  const base = o + 3 + (count + 1) * size - 1, items: Uint8Array[] = [];
  for (let k = 0; k < count; k++) { const s = at(k), e = at(k + 1); if (e < s || base + e > b.length) return null; items.push(b.slice(base + s, base + e)); }
  return { items, end: base + at(count) };
}
function writeIndex(items: Uint8Array[]): Uint8Array {
  if (!items.length) return Uint8Array.of(0, 0);
  const total = items.reduce((n, x) => n + x.length, 0) + 1, size = total < 0x100 ? 1 : total < 0x10000 ? 2 : total < 0x1000000 ? 3 : 4, b = new Bytes().u16(items.length).u8(size);
  let off = 1;
  const put = (v: number) => { for (let j = size - 1; j >= 0; j--) b.u8(Math.floor(v / 256 ** j) & 255); };
  put(off); for (const x of items) { off += x.length; put(off); }
  for (const x of items) b.put(x);
  return b.done();
}
function readDict(b: Uint8Array): Entry[] | null {
  const out: Entry[] = []; let i = 0, start = 0, args: number[] = [];
  while (i < b.length) {
    const v = b[i];
    if (v <= 21) { let op = v; i++; if (v === 12) { op = 1200 + b[i]; i++; } out.push({ op, args, raw: b.slice(start, i) }); args = []; start = i; continue; }
    if (v === 28) { args.push(i16(b, i + 1)); i += 3; }
    else if (v === 29) { args.push(u32(b, i + 1) | 0); i += 5; }
    else if (v === 30) { i++; while (i < b.length) { const x = b[i++]; if ((x & 15) === 15 || x >> 4 === 15) break; } args.push(0); } // a real: only offsets matter here, and they're integers
    else if (v >= 32 && v <= 246) { args.push(v - 139); i++; }
    else if (v >= 247 && v <= 250) { args.push((v - 247) * 256 + b[i + 1] + 108); i += 2; }
    else if (v >= 251 && v <= 254) { args.push(-(v - 251) * 256 - b[i + 1] - 108); i += 2; }
    else return null;
  }
  return out;
}
const int5 = (v: number) => Uint8Array.of(29, (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
const opBytes = (op: number) => (op >= 1200 ? Uint8Array.of(12, op - 1200) : Uint8Array.of(op));
function writeDict(entries: Entry[], fix: Map<number, number[]>): Uint8Array {
  const b = new Bytes();
  for (const e of entries) { const f = fix.get(e.op); if (f) { for (const v of f) b.put(int5(v)); b.put(opBytes(e.op)); } else b.put(e.raw); }
  return b.done();
}
const arg = (d: Entry[], op: number) => d.find((e) => e.op === op)?.args;
function readPriv(b: Uint8Array, sizeOff: number[] | undefined): Priv | null {
  if (!sizeOff || sizeOff.length < 2) return null;
  const [size, off] = sizeOff, dict = off + size <= b.length ? readDict(b.subarray(off, off + size)) : null;
  if (!dict) return null;
  const so = arg(dict, 19)?.[0], subrs = so !== undefined ? readIndex(b, off + so)?.items ?? [] : [];
  return { dict, subrs };
}
export function readCff(b: Uint8Array): Cff | null {
  if (b.length < 4 || b[0] !== 1) return null; // (CFF2 is version 2: not this)
  const names = readIndex(b, b[2]), topI = names && readIndex(b, names.end), strings = topI && readIndex(b, topI.end), gsubrs = strings && readIndex(b, strings.end);
  if (!names || !topI || !strings || !gsubrs || topI.items.length !== 1) return null;
  const top = readDict(topI.items[0]); if (!top) return null;
  const csOff = arg(top, 17)?.[0], cs = csOff !== undefined ? readIndex(b, csOff)?.items : undefined;
  if (!cs?.length) return null;
  const n = cs.length, cid = !!arg(top, 1230);
  // the charset: each glyph's name (a string id) or, in a CID font, its CID
  let charset: number[] | number = arg(top, 15)?.[0] ?? 0;
  if (charset > 2) {
    const o = charset, fmt = b[o], sids = [0];
    if (fmt === 0) for (let g = 1; g < n; g++) sids.push(u16(b, o + 1 + 2 * (g - 1)));
    else if (fmt === 1 || fmt === 2) for (let p = o + 1; sids.length < n && p < b.length;) { const first = u16(b, p), left = fmt === 1 ? b[p + 2] : u16(b, p + 2); p += fmt === 1 ? 3 : 4; for (let k = 0; k <= left && sids.length < n; k++) sids.push(first + k); }
    else return null;
    charset = sids;
  }
  let enc: Cff["enc"] = null;
  if (!cid) {
    const eo = arg(top, 16)?.[0] ?? 0;
    if (eo <= 1) enc = eo;
    else {
      const fmt = b[eo], map = new Map<number, number>();
      if ((fmt & 0x7f) === 0) { const nc = b[eo + 1]; for (let k = 0; k < nc; k++) if (!map.has(b[eo + 2 + k])) map.set(b[eo + 2 + k], k + 1); }
      else if ((fmt & 0x7f) === 1) { let g = 1; for (let r = 0, nr = b[eo + 1]; r < nr; r++) { const first = b[eo + 2 + 2 * r], left = b[eo + 3 + 2 * r]; for (let k = 0; k <= left; k++) if (!map.has(first + k)) map.set(first + k, g++); else g++; } }
      else return null;
      enc = { map, supplements: !!(fmt & 0x80) };
    }
  }
  const priv = readPriv(b, arg(top, 18));
  let fds: Cff["fds"] = null, fdselect: Uint8Array | null = null, fdOf: number[] | null = null;
  if (cid) {
    const fa = arg(top, 1236)?.[0], fs = arg(top, 1237)?.[0];
    const items = fa !== undefined ? readIndex(b, fa)?.items : undefined;
    if (!items || fs === undefined) return null;
    fds = [];
    for (const it of items) { const d = readDict(it); if (!d) return null; fds.push({ dict: d, priv: readPriv(b, arg(d, 18)) }); }
    const fmt = b[fs];
    if (fmt === 0) { fdselect = b.slice(fs, fs + 1 + n); fdOf = Array.from(fdselect.subarray(1)); }
    else if (fmt === 3) {
      const nr = u16(b, fs + 1); fdselect = b.slice(fs, fs + 5 + 3 * nr); fdOf = new Array(n).fill(0);
      for (let r = 0; r < nr; r++) { const first = u16(b, fs + 3 + 3 * r), fd = b[fs + 5 + 3 * r], next = u16(b, fs + 6 + 3 * r); for (let g = first; g < next && g < n; g++) fdOf[g] = fd; }
    } else return null;
  }
  return { hdr: b.slice(0, b[2]), names: names.items, top, strings: strings.items, gsubrs: gsubrs.items, cs, charset, enc, priv, fds, fdselect, fdOf, cid };
}
/** Write a CFF back: header, names, top dict, strings, global subrs, then charset, encoding, charstrings, private dicts
 *  with their subrs, FDArray and FDSelect, every offset written as a five-byte integer so the layout is fixed. */
export function writeCff(c: Cff): Uint8Array {
  const n = c.cs.length;
  const charsetBytes = typeof c.charset === "number" ? null : (() => { const b = new Bytes().u8(0); for (let g = 1; g < n; g++) b.u16((c.charset as number[])[g] ?? 0); return b.done(); })();
  const encBytes = c.enc && typeof c.enc === "object" ? (() => { const byGid = new Map<number, number>(); for (const [code, g] of c.enc.map) if (!byGid.has(g)) byGid.set(g, code); const m = Math.min(n - 1, 255), b = new Bytes().u8(0).u8(m); for (let g = 1; g <= m; g++) b.u8(byGid.get(g) ?? 0); return b.done(); })() : null;
  const privBytes = (p: Priv) => { const len = writeDict(p.dict, new Map(p.subrs.length && arg(p.dict, 19) ? [[19, [0]]] : [])).length; return { dict: writeDict(p.dict, new Map(p.subrs.length && arg(p.dict, 19) ? [[19, [len]]] : [])), subrs: p.subrs.length && arg(p.dict, 19) ? writeIndex(p.subrs) : new Uint8Array(0) }; };
  const priv = c.priv ? privBytes(c.priv) : null, fdPrivs = c.fds?.map((fd) => (fd.priv ? privBytes(fd.priv) : null)) ?? [];
  const topFix = (v: { charset: number; enc: number; cs: number; priv: [number, number]; fda: number; fds: number }) => {
    const m = new Map<number, number[]>([[17, [v.cs]]]);
    if (charsetBytes) m.set(15, [v.charset]);
    if (encBytes) m.set(16, [v.enc]);
    if (priv && arg(c.top, 18)) m.set(18, v.priv);
    if (c.fds) { m.set(1236, [v.fda]); m.set(1237, [v.fds]); }
    return m;
  };
  const zero = { charset: 0, enc: 0, cs: 0, priv: [0, 0] as [number, number], fda: 0, fds: 0 };
  const nameIdx = writeIndex(c.names), strIdx = writeIndex(c.strings), gIdx = writeIndex(c.gsubrs), csIdx = writeIndex(c.cs);
  const topLen = writeIndex([writeDict(c.top, topFix(zero))]).length;
  let pos = c.hdr.length + nameIdx.length + topLen + strIdx.length + gIdx.length;
  const at = { ...zero };
  if (charsetBytes) { at.charset = pos; pos += charsetBytes.length; }
  if (encBytes) { at.enc = pos; pos += encBytes.length; }
  at.cs = pos; pos += csIdx.length;
  if (priv) { at.priv = [priv.dict.length, pos]; pos += priv.dict.length + priv.subrs.length; }
  const fdDicts = (offs: [number, number][]) => c.fds!.map((fd, k) => writeDict(fd.dict, new Map(fd.priv && arg(fd.dict, 18) ? [[18, offs[k]]] : [])));
  let fdaBytes: Uint8Array = new Uint8Array(0);
  if (c.fds) {
    at.fda = pos;
    const dummy = writeIndex(fdDicts(c.fds.map(() => [0, 0])));
    pos += dummy.length; at.fds = pos; pos += c.fdselect!.length;
    const offs: [number, number][] = fdPrivs.map((p) => { if (!p) return [0, 0]; const o: [number, number] = [p.dict.length, pos]; pos += p.dict.length + p.subrs.length; return o; });
    fdaBytes = writeIndex(fdDicts(offs));
  }
  const out = new Bytes().put(c.hdr).put(nameIdx).put(writeIndex([writeDict(c.top, topFix(at))])).put(strIdx).put(gIdx);
  if (charsetBytes) out.put(charsetBytes);
  if (encBytes) out.put(encBytes);
  out.put(csIdx);
  if (priv) out.put(priv.dict).put(priv.subrs);
  if (c.fds) { out.put(fdaBytes).put(c.fdselect!); for (const p of fdPrivs) if (p) out.put(p.dict).put(p.subrs); }
  return out.done();
}
/** What a Type 2 charstring needs (#5177), worked out by running it with a real operand stack: the subroutines it
 *  calls (through the ones they call, with the index each call computes), the two glyphs an accented glyph is built
 *  from (endchar with four operands: their StandardEncoding codes, Appendix C), and whether something can't be known
 *  (a subroutine index or accent that comes from `random`, a call out of range, a stack out of bounds). Arithmetic,
 *  the transient array, and hint masks sized by every stem declared (an implicit vstem before a mask included) are
 *  followed as a reader would. */
type Scan = { stack: number[]; trans: number[]; stems: number; ended: boolean; seac: [number, number] | null; unknown: boolean };
function scan(cs: Uint8Array, local: Uint8Array[], global: Uint8Array[], usedL: Set<number>, usedG: Set<number>, st: Scan, depth: number) {
  if (depth > 10) { st.unknown = true; return; }
  const S = st.stack, pop = () => (S.length ? S.pop()! : NaN), push = (v: number) => { if (S.length >= 96) { st.unknown = true; return; } S.push(v); };
  for (let i = 0; i < cs.length && !st.ended && !st.unknown;) {
    const v = cs[i];
    if (v === 28) { push(i16(cs, i + 1)); i += 3; continue; }
    if (v >= 32) {
      if (v <= 246) { push(v - 139); i++; } else if (v <= 250) { push((v - 247) * 256 + cs[i + 1] + 108); i += 2; } else if (v <= 254) { push(-(v - 251) * 256 - cs[i + 1] - 108); i += 2; } else { push((u32(cs, i + 1) | 0) / 65536); i += 5; }
      continue;
    }
    i++;
    switch (v) {
      case 1: case 3: case 18: case 23: st.stems += S.length >> 1; S.length = 0; break; // stem hints
      case 19: case 20: st.stems += S.length >> 1; S.length = 0; i += (st.stems + 7) >> 3; break; // hintmask / cntrmask: an implicit vstem first, then the mask bytes
      case 10: case 29: {
        const list = v === 10 ? local : global, used = v === 10 ? usedL : usedG, bias = list.length < 1240 ? 107 : list.length < 33900 ? 1131 : 32768;
        const k = pop() + bias;
        if (!Number.isInteger(k) || k < 0 || k >= list.length) { st.unknown = true; return; }
        used.add(k); scan(list[k], local, global, usedL, usedG, st, depth + 1);
        break;
      }
      case 11: return; // return
      case 14: { // endchar (with a base and an accent: seac)
        if (S.length >= 4) { const b = S[S.length - 2], a = S[S.length - 1]; if (!Number.isFinite(a) || !Number.isFinite(b)) { st.unknown = true; return; } st.seac = [b, a]; }
        st.ended = true; return;
      }
      case 12: {
        const op = cs[i++];
        switch (op) {
          case 3: { const b = pop(), a = pop(); push(a && b ? 1 : 0); break; } // and
          case 4: { const b = pop(), a = pop(); push(a || b ? 1 : 0); break; } // or
          case 5: push(pop() ? 0 : 1); break; // not
          case 9: push(Math.abs(pop())); break; // abs
          case 10: { const b = pop(), a = pop(); push(a + b); break; } // add
          case 11: { const b = pop(), a = pop(); push(a - b); break; } // sub
          case 12: { const b = pop(), a = pop(); push(a / b); break; } // div
          case 14: push(-pop()); break; // neg
          case 15: { const b = pop(), a = pop(); push(a === b ? 1 : 0); break; } // eq
          case 18: pop(); break; // drop
          case 20: { const k = pop(), val = pop(); if (Number.isInteger(k) && k >= 0 && k < 32) st.trans[k] = val; else st.unknown = true; break; } // put
          case 21: { const k = pop(); if (Number.isInteger(k) && k >= 0 && k < 32) push(st.trans[k] ?? 0); else st.unknown = true; break; } // get
          case 22: { const v2 = pop(), v1 = pop(), s2 = pop(), s1 = pop(); push(v1 <= v2 ? s1 : s2); break; } // ifelse
          case 23: push(NaN); break; // random: never known
          case 24: { const b = pop(), a = pop(); push(a * b); break; } // mul
          case 26: push(Math.sqrt(pop())); break; // sqrt
          case 27: { const a = pop(); push(a); push(a); break; } // dup
          case 28: { const b = pop(), a = pop(); push(b); push(a); break; } // exch
          case 29: { const k = pop(); const at = S.length - 1 - (k < 0 ? 0 : k); if (!Number.isInteger(k) || at < 0) { st.unknown = true; break; } push(S[at]); break; } // index
          case 30: { const j = pop(), n = pop(); if (!Number.isInteger(n) || !Number.isInteger(j) || n < 0 || n > S.length) { st.unknown = true; break; } if (n) { const part = S.splice(S.length - n, n), r = ((j % n) + n) % n; S.push(...part.slice(n - r), ...part.slice(0, n - r)); } break; } // roll
          default: S.length = 0; // flex and the rest: path operators, the stack cleared
        }
        break;
      }
      default: S.length = 0; // a path operator (or a reserved one): the stack cleared
    }
  }
}
// the standard strings (#5176 Appendix A) a charset names glyphs with; 229–378 (the expert set) aren't needed here
const STD = (".notdef space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at "
  + "A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde "
  + "exclamdown cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl endash dagger daggerdbl periodcentered paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand questiondown "
  + "grave acute circumflex tilde macron breve dotaccent dieresis ring cedilla hungarumlaut ogonek caron emdash AE ordfeminine Lslash Oslash OE ordmasculine ae dotlessi lslash oslash oe germandbls onesuperior logicalnot mu trademark Eth onehalf plusminus Thorn onequarter divide brokenbar degree thorn threequarters twosuperior registered minus eth multiply threesuperior copyright "
  + "Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute Ecircumflex Edieresis Egrave Iacute Icircumflex Idieresis Igrave Ntilde Oacute Ocircumflex Odieresis Ograve Otilde Scaron Uacute Ucircumflex Udieresis Ugrave Yacute Ydieresis Zcaron "
  + "aacute acircumflex adieresis agrave aring atilde ccedilla eacute ecircumflex edieresis egrave iacute icircumflex idieresis igrave ntilde oacute ocircumflex odieresis ograve otilde scaron uacute ucircumflex udieresis ugrave yacute ydieresis zcaron").split(" ");
/** StandardEncoding as the CFF standard strings (#5176 Appendix B): the code → string id a seac's base and accent are
 *  given by. */
const STD_ENC: Record<number, number> = (() => {
  const m: Record<number, number> = {};
  for (let c = 32; c <= 126; c++) m[c] = c - 31;
  const runs: [number, number, number][] = [[161, 175, 96], [177, 180, 111], [182, 189, 115], [191, 191, 123], [193, 200, 124], [202, 203, 132], [205, 208, 134], [225, 225, 138], [227, 227, 139], [232, 235, 140], [241, 241, 144], [245, 245, 145], [248, 251, 146]];
  for (const [a, b, sid] of runs) for (let c = a; c <= b; c++) m[c] = sid + (c - a);
  return m;
})();
const STD_TAIL = ["001.000", "001.001", "001.002", "001.003", "Black", "Bold", "Book", "Light", "Medium", "Regular", "Roman", "Semibold"]; // 379–390
const sidName = (c: Cff, sid: number): string | null => (sid < STD.length ? STD[sid] : sid >= 379 && sid <= 390 ? STD_TAIL[sid - 379] : sid >= 391 ? String.fromCharCode(...(c.strings[sid - 391] ?? [])) : null);
/** A name-keyed CFF's glyph names → glyph ids; null when a glyph is named with a standard string this doesn't know. */
function cffNames(c: Cff): Map<string, number> | null {
  const out = new Map<string, number>();
  for (let g = 0; g < c.cs.length; g++) {
    const sid = typeof c.charset === "number" ? (c.charset === 0 ? g : -1) : c.charset[g];
    if (sid < 0) return null; // the expert charsets
    const nm = sidName(c, sid);
    if (nm === null) return null;
    if (!out.has(nm)) out.set(nm, g);
  }
  return out;
}
/** A CFF with every glyph but `keep` (and 0) reduced to an empty endchar, the subrs only they called blanked, their
 *  charset entries cleared and the strings only they used emptied. Null: it can't be done safely. */
function scrubCff(b: Uint8Array, keep: Set<number>): { bytes: Uint8Array; kept: Set<number> } | null {
  const c = readCff(b);
  if (!c) return null;
  if (c.enc && typeof c.enc === "object" && c.enc.supplements) return null;
  const n = c.cs.length, kept = new Set([0, ...[...keep].filter((g) => g < n)]);
  const usedG = new Set<number>(), usedL = new Map<number, Set<number>>();
  let names: Map<string, number> | null | undefined;
  for (const work = [...kept]; work.length;) {
    const g = work.pop()!;
    const fd = c.fdOf ? c.fdOf[g] ?? 0 : -1, local = fd >= 0 ? c.fds?.[fd]?.priv?.subrs ?? [] : c.priv?.subrs ?? [];
    const st: Scan = { stack: [], trans: [], stems: 0, ended: false, seac: null, unknown: false }, ul = usedL.get(fd) ?? usedL.set(fd, new Set()).get(fd)!;
    scan(c.cs[g], local, c.gsubrs, ul, usedG, st, 0);
    if (st.unknown) return null;
    if (st.seac) { // an accented glyph built from two others: they stay with it (found by their standard names)
      if (c.cid) return null;
      if (names === undefined) names = cffNames(c);
      if (!names) return null;
      for (const code of st.seac) {
        const sid = STD_ENC[Math.round(code)], gid = sid !== undefined ? names.get(STD[sid]) : undefined;
        if (gid === undefined) return null;
        if (!kept.has(gid)) { kept.add(gid); work.push(gid); }
      }
    }
  }
  const blank = (list: Uint8Array[], used: Set<number> | undefined) => list.map((s, k) => (used?.has(k) ? s : Uint8Array.of(11)));
  c.cs = c.cs.map((s, g) => (kept.has(g) ? s : Uint8Array.of(14)));
  c.gsubrs = blank(c.gsubrs, usedG);
  if (c.priv) c.priv.subrs = blank(c.priv.subrs, usedL.get(-1));
  c.fds?.forEach((fd, k) => { if (fd.priv) fd.priv.subrs = blank(fd.priv.subrs, usedL.get(k)); });
  if (typeof c.charset !== "number") c.charset = c.charset.map((s, g) => (kept.has(g) ? s : 0));
  if (c.enc && typeof c.enc === "object") for (const [code, g] of [...c.enc.map]) if (!kept.has(g)) c.enc.map.delete(code);
  // strings no kept glyph or dictionary names any more are emptied (their numbers stay)
  const refd = new Set<number>();
  for (const d of [c.top, ...(c.fds?.map((f) => f.dict) ?? [])]) for (const e of d) { if ([0, 1, 2, 3, 4, 1200, 1221, 1222, 1238].includes(e.op)) refd.add(e.args[0]); if (e.op === 1230) { refd.add(e.args[0]); refd.add(e.args[1]); } }
  if (!c.cid && typeof c.charset !== "number") for (const s of c.charset) refd.add(s);
  c.strings = c.strings.map((s, k) => (refd.has(k + 391) ? s : new Uint8Array(0)));
  return { bytes: writeCff(c), kept };
}

/** An embedded program scrubbed to `keep` (glyph ids): TrueType, an OpenType font with glyf or CFF outlines, or bare
 *  CFF. The glyphs it kept, or null when it can't be done safely. */
export function scrubProgram(kind: "sfnt" | "cff", b: Uint8Array, keep: Set<number>): { bytes: Uint8Array; kept: Set<number>; n: number } | null {
  if (kind === "cff") { const r = scrubCff(b, keep); return r ? { ...r, n: readCff(r.bytes)?.cs.length ?? 0 } : null; }
  const f = readSfnt(b);
  if (!f) return null;
  let kept: Set<number> | null;
  if (f.tables.has("glyf")) kept = emptyGlyf(f, keep);
  else if (f.tables.has("CFF ")) { const r = scrubCff(f.tables.get("CFF ")!, keep); kept = r?.kept ?? null; if (r) f.tables.set("CFF ", r.bytes); }
  else return null; // CFF2, or bitmaps only
  if (!kept) return null;
  const cm = f.tables.get("cmap");
  if (cm) { const subs = readCmap(cm); if (!subs) return null; for (const s of subs) for (const [code, g] of [...s.map]) if (!kept.has(g)) s.map.delete(code); f.tables.set("cmap", writeCmap(subs)); }
  const post = f.tables.get("post"); if (post) f.tables.set("post", scrubPost(post, kept));
  for (const t of [...f.tables.keys()]) if (!SFNT_KEEP.has(t)) f.tables.delete(t);
  return { bytes: writeSfnt(f), kept, n: numGlyphs(f) || (readCff(f.tables.get("CFF ") ?? new Uint8Array(0))?.cs.length ?? 0) };
}

// ── Which glyph a code draws (§9.6.6.4, §9.7.4.2) ────────
let uniToName: Map<string, string> | null = null;
const nameFor = (u: string) => { if (!uniToName) { uniToName = new Map(); for (const nm of [...STD, ...STD_TAIL]) { const x = glyphUnicode(nm); if (x && !uniToName.has(x)) uniToName.set(x, nm); } } return uniToName.get(u); };
let macCode: Map<string, number> | null = null;
/** A character's code in the Mac OS standard Roman encoding (what a (1, 0) cmap is keyed by, §9.6.6.4). */
const macOf = (u: string) => { if (!macCode) { macCode = new Map(); for (let c = 0; c < 256; c++) { const x = macRoman(c); if (x && !macCode.has(x)) macCode.set(x, c); } } return macCode.get(u); };
type Program = { ref: PDFRef; kind: "sfnt" | "cff"; stream: PDFRawStream };
const deref = (ctx: PDFContext, o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
/** The program stream a font descriptor embeds (FontFile, FontFile2 or FontFile3), whatever its kind. */
function programObj(ctx: PDFContext, fd: PDFDict | undefined): PDFStream | undefined {
  for (const k of ["FontFile2", "FontFile3", "FontFile"]) { const s = deref(ctx, fd?.get(N(k))); if (s instanceof PDFStream) return s; }
  return undefined;
}
function programOf(ctx: PDFContext, fd: PDFDict | undefined): Program | "none" | "unsupported" {
  if (!fd) return "none";
  for (const k of ["FontFile2", "FontFile3", "FontFile"]) {
    const r = fd.get(N(k)), s = deref(ctx, r);
    if (!(s instanceof PDFStream)) continue;
    if (!(r instanceof PDFRef) || !(s instanceof PDFRawStream) || k === "FontFile") return "unsupported";
    const sub = s.dict.get(N("Subtype"));
    if (k === "FontFile2" || sub === N("OpenType")) return { ref: r, kind: "sfnt", stream: s };
    if (sub === N("Type1C") || sub === N("CIDFontType0C")) return { ref: r, kind: "cff", stream: s };
    return "unsupported";
  }
  return "none";
}
/** The glyph ids codes draw in a font's program; null when this can't tell (a predefined CMap it doesn't carry, a name
 *  the program has no glyph for…): then nothing is guessed, and the font can't be cleaned. */
function glyphsFor(ctx: PDFContext, font: PDFDict, f: Font, prog: Program, codes: Iterable<number>): Set<number> | null {
  const bytes = streamBytes(prog.stream);
  if (!bytes) return null;
  const out = new Set<number>(), sub = font.get(N("Subtype"));
  const sfnt = prog.kind === "sfnt" ? readSfnt(bytes) : null, cff = prog.kind === "cff" ? readCff(bytes) : sfnt?.tables.has("CFF ") ? readCff(sfnt.tables.get("CFF ")!) : null;
  if (prog.kind === "sfnt" && !sfnt) return null;
  if (sub === N("Type0")) {
    const cm = cidMapOf(ctx, font.get(N("Encoding"))), desc = deref(ctx, font.lookupMaybe(N("DescendantFonts"), PDFArray)?.get(0));
    if (!cm || !(desc instanceof PDFDict)) return null;
    if (desc.get(N("Subtype")) === N("CIDFontType2") && !cff) {
      const map = deref(ctx, desc.get(N("CIDToGIDMap"))), mb = map instanceof PDFStream ? streamBytes(map) : null;
      if (map instanceof PDFStream && !mb) return null;
      for (const c of codes) { const cid = cm.cidOf(c); out.add(mb ? (2 * cid + 1 < mb.length ? u16(mb, 2 * cid) : 0) : cid); }
    } else {
      if (!cff) return null;
      const byCid = new Map<number, number>();
      if (cff.cid && typeof cff.charset !== "number") cff.charset.forEach((cid, g) => { if (!byCid.has(cid)) byCid.set(cid, g); });
      for (const c of codes) { const cid = cm.cidOf(c); out.add(cff.cid ? byCid.get(cid) ?? 0 : cid); }
    }
    return out;
  }
  // a simple font with a CFF program: by its own encoding's names (and the program's built-in encoding)
  if (cff) {
    const names = cffNames(cff), builtIn = cff.enc && typeof cff.enc === "object" ? cff.enc.map : null;
    if (!names) return null;
    for (const c of codes) {
      const nm = f.diffName?.(c) ?? nameFor(f.encodedUnicode?.(c) ?? "");
      if (nm !== undefined && names.has(nm)) out.add(names.get(nm)!);
      else if (nm !== undefined && nm !== ".notdef" && !builtIn) return null; // a name it has no glyph for: this can't be sure what's drawn
      const g = builtIn?.get(c); if (g !== undefined) out.add(g);
    }
    return out;
  }
  // a simple TrueType font (§9.6.6.4): with an encoding and not symbolic, code → glyph name → Unicode in a (3, 1) cmap,
  // or → the Mac OS Roman code in a (1, 0) one; otherwise the code itself in a (3, 0) cmap (in one of its four byte
  // ranges) or a (1, 0) one. Only when the font's own way finds nothing is another way tried.
  const subs = sfnt?.tables.get("cmap") ? readCmap(sfnt.tables.get("cmap")!) : [];
  if (!subs) return null;
  const desc = font.lookupMaybe(N("FontDescriptor"), PDFDict), flags = (desc?.lookup(N("Flags")) as PDFNumber | undefined)?.asNumber?.() ?? 0;
  const byName = !!font.get(N("Encoding")) && (!(flags & 4) || !!(flags & 32));
  const uni = subs.find((s) => s.platform === 3 && (s.encoding === 1 || s.encoding === 10)) ?? subs.find((s) => s.platform === 0);
  const mac = subs.find((s) => s.platform === 1 && s.encoding === 0), sym = subs.find((s) => s.platform === 3 && s.encoding === 0);
  const named = (c: number) => { const u = f.encodedUnicode?.(c) ?? ""; if (uni) { const cp = u.codePointAt(0); return cp !== undefined ? uni.map.get(cp) : undefined; } if (mac) { const m = macOf(u); return m !== undefined ? mac.map.get(m) : undefined; } return undefined; };
  const coded = (c: number): number[] => { if (sym) return [0xf000, 0xf100, 0xf200, 0].map((o) => sym.map.get(o + c)).filter((g): g is number => !!g); if (mac) { const g = mac.map.get(c); return g ? [g] : []; } return []; };
  for (const c of codes) {
    if (!subs.length) { out.add(c); continue; } // no cmap: codes are glyph ids
    const first = byName ? named(c) : undefined, firstSet = byName ? (first ? [first] : []) : coded(c);
    if (firstSet.length) { for (const g of firstSet) out.add(g); continue; }
    const other = byName ? coded(c) : (() => { const g = named(c); return g ? [g] : []; })();
    for (const g of other) out.add(g);
  }
  return out;
}

// ── Where fonts are used ─────────────────────────────────
/** One font in a document: where it is (`at`: the indirect object it is, or the one holding it and the keys to it),
 *  the pages whose content draws with it, the annotations whose appearance does (by page), and whether anything else
 *  (the form's default resources) holds it. */
export type FontUse = { at: string[]; pages: Set<number>; annots: Map<number, Set<string>>; other: boolean };
/** Every font in a document, found by walking what uses fonts: each page's resources (and the forms, patterns, soft
 *  masks and Type 3 fonts in them, in the resources they draw with), each annotation's appearances, and the form's
 *  default resources. Fonts written straight into a resource dictionary are found as well as indirect ones. */
export function fontCensus(doc: PDFDocument): Map<PDFDict, FontUse> {
  const ctx = doc.context, out = new Map<PDFDict, FontUse>(), seen = new Map<PDFObject, Set<string>>();
  type Where = { page: number; annot?: string };
  const mark = (font: PDFDict, at: string[], w: Where) => {
    let u = out.get(font);
    if (!u) out.set(font, (u = { at, pages: new Set(), annots: new Map(), other: false }));
    if (w.page < 0) u.other = true;
    else if (w.annot) (u.annots.get(w.page) ?? u.annots.set(w.page, new Set()).get(w.page)!).add(w.annot);
    else u.pages.add(w.page);
  };
  const stream = (x: PDFStream, ref: PDFObject | undefined, inherit: PDFDict | undefined, inheritAt: string[], w: Where, depth: number) => {
    const rr = x.dict.get(N("Resources"));
    if (rr === undefined) { if (inherit) res(inherit, inheritAt, w, depth + 1); return; } // an old-style form draws with what it's drawn with
    res(rr, rr instanceof PDFRef ? [rr.toString()] : ref instanceof PDFRef ? [ref.toString(), "Resources"] : inheritAt, w, depth + 1);
  };
  const res = (obj: PDFObject | undefined, at: string[], w: Where, depth: number) => {
    const r = deref(ctx, obj);
    if (!(r instanceof PDFDict) || depth > 24) return;
    const k = `${w.page}|${w.annot ?? ""}`, s = seen.get(r) ?? seen.set(r, new Set()).get(r)!;
    if (s.has(k)) return;
    s.add(k);
    const map = (name: string) => { const v = r.get(N(name)), d = deref(ctx, v); return d instanceof PDFDict ? { d, at: v instanceof PDFRef ? [v.toString()] : [...at, name] } : null; };
    const fonts = map("Font");
    if (fonts) for (const [nm, v] of fonts.d.entries()) {
      const f = deref(ctx, v);
      if (!(f instanceof PDFDict)) continue;
      const fat = v instanceof PDFRef ? [v.toString()] : [...fonts.at, nm.decodeText()];
      mark(f, fat, w);
      if (f.get(N("Subtype")) === N("Type3")) { const rr = f.get(N("Resources")); if (rr === undefined) res(r, at, w, depth + 1); else res(rr, rr instanceof PDFRef ? [rr.toString()] : [...fat, "Resources"], w, depth + 1); }
    }
    const xo = map("XObject");
    if (xo) for (const [, v] of xo.d.entries()) { const x = deref(ctx, v); if (x instanceof PDFStream && x.dict.get(N("Subtype")) === N("Form")) stream(x, v, r, at, w, depth); }
    const pat = map("Pattern");
    if (pat) for (const [, v] of pat.d.entries()) { const x = deref(ctx, v); if (x instanceof PDFStream) stream(x, v, r, at, w, depth); }
    const gs = map("ExtGState");
    if (gs) for (const [, v] of gs.d.entries()) {
      const g = deref(ctx, v), sm = g instanceof PDFDict ? deref(ctx, g.get(N("SMask"))) : undefined, gv = sm instanceof PDFDict ? sm.get(N("G")) : undefined, x = deref(ctx, gv);
      if (x instanceof PDFStream) stream(x, gv, r, at, w, depth);
      // a graphics state can choose the font too (/Font [font size], §8.4.5)
      const fa = g instanceof PDFDict ? deref(ctx, g.get(N("Font"))) : undefined, fv = fa instanceof PDFArray ? fa.get(0) : undefined, f = deref(ctx, fv);
      if (f instanceof PDFDict) {
        const fat = fv instanceof PDFRef ? [fv.toString()] : [];
        mark(f, fat, w);
        if (f.get(N("Subtype")) === N("Type3")) { const rr = f.get(N("Resources")); if (rr === undefined) res(r, at, w, depth + 1); else res(rr, rr instanceof PDFRef ? [rr.toString()] : [...fat, "Resources"], w, depth + 1); }
      }
    }
  };
  const acro = doc.catalog.get(N("AcroForm")), form = deref(ctx, acro), dr = form instanceof PDFDict ? form.get(N("DR")) : undefined;
  const acroAt = acro instanceof PDFRef ? [acro.toString()] : [String(ctx.trailerInfo.Root), "AcroForm"], drAt = dr instanceof PDFRef ? [dr.toString()] : [...acroAt, "DR"], drDict = deref(ctx, dr);
  doc.getPages().forEach((p, i) => {
    const rv = p.node.get(N("Resources")) ?? p.node.getInheritableAttribute(N("Resources"));
    res(rv, rv instanceof PDFRef ? [rv.toString()] : [p.ref.toString(), "Resources"], { page: i }, 0);
    const annots = p.node.Annots();
    for (let k = 0; annots && k < annots.size(); k++) {
      const ar = annots.get(k), a = deref(ctx, ar);
      if (!(a instanceof PDFDict)) continue;
      const w: Where = { page: i, annot: ar instanceof PDFRef ? ar.toString() : `${p.ref.toString()}#${k}` }, ap = deref(ctx, a.get(N("AP")));
      if (!(ap instanceof PDFDict)) continue;
      for (const key of ["N", "R", "D"]) {
        const v = ap.get(N(key)), x = deref(ctx, v);
        if (x instanceof PDFStream) stream(x, v, drDict instanceof PDFDict ? drDict : undefined, drAt, w, 0);
        else if (x instanceof PDFDict) for (const [, sv] of x.entries()) { const y = deref(ctx, sv); if (y instanceof PDFStream) stream(y, sv, drDict instanceof PDFDict ? drDict : undefined, drAt, w, 0); }
      }
    }
  });
  if (dr !== undefined) res(dr, drAt, { page: -1 }, 0);
  return out;
}

// ── What kept content draws ──────────────────────────────
/** Every code each font draws in a document's content: its pages (and the forms on them, in the state they're drawn
 *  in), and every form, tiling pattern, appearance stream and Type 3 glyph in it on its own. */
export function codesDrawn(doc: PDFDocument, census = fontCensus(doc)): Map<PDFDict, Set<number>> {
  const ctx = doc.context, out = new Map<PDFDict, Set<number>>();
  const add = (f: Font, gl: Glyph[]) => { let s = out.get(f.dict); if (!s) out.set(f.dict, (s = new Set())); for (const g of gl) s.add(g.code); };
  const run = (ops: Op[], res: Res, depth: number, from?: Inherited) => walk(ctx, ops, res, [1, 0, 0, 1, 0, 0], {
    text: (_i, gl, ts) => { if (ts.font) add(ts.font, gl); },
    form: (_i, _n, _m, x, st) => { if (depth > 12) return; const fc = formContent(ctx, x, res); if (fc) run(fc.ops, fc.res, depth + 1, st); },
  }, stdWidth, from);
  for (const p of doc.getPages()) { const b = pageContent(ctx, p.node.get(N("Contents"))); if (b) run(parseContent(b), resourcesOf(ctx, p.node.get(N("Resources")) ?? p.node.getInheritableAttribute(N("Resources"))), 0); }
  for (const [, o] of ctx.enumerateIndirectObjects()) {
    if (o instanceof PDFStream && (o.dict.get(N("Subtype")) === N("Form") || o.dict.has(N("PatternType")))) { const b = streamBytes(o); if (b) run(parseContent(b), resourcesOf(ctx, o.dict.get(N("Resources"))), 0); }
  }
  for (const font of census.keys()) {
    if (font.get(N("Subtype")) !== N("Type3")) continue;
    const procs = font.lookupMaybe(N("CharProcs"), PDFDict);
    if (procs) for (const [, v] of procs.entries()) { const s = deref(ctx, v); const b = s instanceof PDFStream ? streamBytes(s) : null; if (b) run(parseContent(b), resourcesOf(ctx, font.get(N("Resources"))), 0); }
  }
  return out;
}

// ── Scrubbing the copy's fonts ───────────────────────────
/** What the check looks for in a scrubbed font (`at`: where it is, see FontUse): codes with no ToUnicode entry (`tu`)
 *  and no /Differences entry (`diff`), glyph names with no Type 3 procedure (`names`), glyphs with no outline
 *  (`program`). `mustGo`: a font that couldn't be cleaned, which must not be in the file at all (nor its program, by
 *  its fingerprint `hash`, when nothing clean shares it). */
export type FontCheck = { at: string[]; tu: number[]; diff: number[]; names: string[]; program?: { ref: string; kind: "sfnt" | "cff"; gids: number[] }; mustGo?: boolean; hash?: string };
/** A stream's bytes, fingerprinted (length and FNV-1a). */
export const fingerprint = (b: Uint8Array) => { let h = 0x811c9dc5; for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193) >>> 0; return `${b.length}:${h.toString(16)}`; };
const hex = (v: number, len: number) => v.toString(16).padStart(len * 2, "0").toUpperCase();
/** A ToUnicode CMap holding only these codes' entries. */
export function toUnicodeFor(map: Map<number, string>, spaces: { len: number; lo: number; hi: number }[], keep: Set<number>): Uint8Array {
  const sp = spaces.length ? spaces : [{ len: 2, lo: 0, hi: 0xffff }], lenOf = (c: number) => sp.find((s) => c >= s.lo && c <= s.hi)?.len ?? sp[0].len;
  const entries = [...map].filter(([c]) => keep.has(c)).sort(([a], [b]) => a - b), lines: string[] = [];
  for (let k = 0; k < entries.length; k += 100) {
    const chunk = entries.slice(k, k + 100);
    lines.push(`${chunk.length} beginbfchar`, ...chunk.map(([c, u]) => `<${hex(c, lenOf(c))}> <${Array.from(u).map((ch) => { const cp = ch.codePointAt(0)!; if (cp <= 0xffff) return hex(cp, 2); const v = cp - 0x10000; return hex(0xd800 + (v >> 10), 2) + hex(0xdc00 + (v & 0x3ff), 2); }).join("")}>`), "endbfchar");
  }
  return latin1(["/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap", "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def", "/CMapName /Adobe-Identity-UCS def", "/CMapType 2 def",
    `${sp.length} begincodespacerange`, ...sp.map((s) => `<${hex(s.lo, s.len)}> <${hex(s.hi, s.len)}>`), "endcodespacerange", ...lines, "endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end"].join("\n"));
}
/** A simple font's /Differences as code → glyph name. */
function differences(ctx: PDFContext, font: PDFDict): Map<number, string> {
  const enc = deref(ctx, font.get(N("Encoding"))), diff = enc instanceof PDFDict ? enc.lookupMaybe(N("Differences"), PDFArray) : undefined, out = new Map<number, string>();
  let c = 0;
  for (const x of diff?.asArray() ?? []) { const v = deref(ctx, x); if (v instanceof PDFNumber) c = v.asNumber(); else if (v instanceof PDFName) out.set(c++, v.decodeText()); }
  return out;
}
export type Scrubbed = {
  checks: FontCheck[];
  /** fonts that couldn't be cleaned, with why: every page that uses one becomes a picture */
  unclean: Map<PDFDict, string>;
  /** every font something shared was changed for (its pages are the ones to compare before and after) */
  touched: Set<PDFDict>;
  census: Map<PDFDict, FontUse>;
  /** the codes each font's kept content draws */
  kept: Map<PDFDict, Set<number>>;
  /** the fonts sharing each font's program (itself included) */
  sharing: (font: PDFDict) => PDFDict[];
};
const CANT = "a font that can't be cleaned";
/** Scrub every font in `doc` (the rebuilt copy) that drew a removed glyph (`removed`: each font's removed codes),
 *  working out what to keep across EVERY user of anything shared first (a ToUnicode, an encoding, a Type 3 font's
 *  procedures, a descendant's CIDToGIDMap, a program) and only then changing anything. A program that can't be
 *  scrubbed safely leaves every font using it unclean. */
export function scrubFonts(doc: PDFDocument, removed: Map<PDFDict, Set<number>>): Scrubbed {
  const ctx = doc.context, census = fontCensus(doc), kept = codesDrawn(doc, census);
  type FI = { font: PDFDict; f: Font; desc?: PDFDict; fd?: PDFDict; prog: Program | "none" | "unsupported"; K: Set<number>; gone: Set<number>; R: number[] };
  const info = new Map<PDFDict, FI>();
  for (const font of census.keys()) {
    const t0 = font.get(N("Subtype")) === N("Type0"), d = t0 ? deref(ctx, font.lookupMaybe(N("DescendantFonts"), PDFArray)?.get(0)) : font, desc = d instanceof PDFDict ? d : undefined;
    const fd = desc?.lookupMaybe(N("FontDescriptor"), PDFDict), K = kept.get(font) ?? new Set<number>(), gone = removed.get(font) ?? new Set<number>();
    info.set(font, { font, f: readFont(ctx, font), desc, fd, prog: programOf(ctx, fd), K, gone, R: [...gone].filter((c) => !K.has(c)) });
  }
  const all = [...info.values()], T = new Set(all.filter((i) => i.R.length));
  const checks = new Map<PDFDict, FontCheck>(), unclean = new Map<PDFDict, string>(), touched = new Set<PDFDict>();
  const check = (font: PDFDict) => checks.get(font) ?? checks.set(font, { at: census.get(font)?.at ?? [], tu: [], diff: [], names: [] }).get(font)!;
  for (const i of T) check(i.font);
  const group = <K>(get: (i: FI) => K | undefined) => { const m = new Map<K, FI[]>(); for (const i of all) { const k = get(i); if (k !== undefined) (m.get(k) ?? m.set(k, []).get(k)!).push(i); } return [...m].filter(([, us]) => us.some((u) => T.has(u))); };
  const union = (sets: Iterable<Iterable<number>>) => { const s = new Set<number>(); for (const x of sets) for (const v of x) s.add(v); return s; };
  const progKey = (i: FI) => programObj(ctx, i.fd);
  const sharing = (font: PDFDict) => { const i = info.get(font), k = i && progKey(i); return k ? all.filter((u) => progKey(u) === k).map((u) => u.font) : [font]; };

  // ── what to change, worked out before anything is changed ──
  const plans: (() => void)[] = [];
  // ToUnicode: only what any of its users' kept content draws (what it inherits through usecmap written out in full;
  // a predefined CMap this doesn't carry means the font can't be cleaned)
  for (const [tu, us] of group((i) => { const t = deref(ctx, i.font.get(N("ToUnicode"))); return t instanceof PDFStream ? t : undefined; })) {
    const cm = toUnicodeOf(ctx, tu);
    if (!cm || !cm.complete) { for (const u of us) unclean.set(u.font, CANT); continue; } // (built on a CMap this doesn't carry: what it inherits can't be written out)
    const keep = union(us.map((u) => u.K)), drop = [...union(us.filter((u) => T.has(u)).map((u) => u.gone))].filter((c) => !keep.has(c));
    const ref = us.map((u) => u.font.get(N("ToUnicode"))).find((r): r is PDFRef => r instanceof PDFRef);
    plans.push(() => {
      const fresh = ctx.flateStream(toUnicodeFor(cm.map, cm.spaces, keep));
      if (ref) ctx.assign(ref, fresh); else { const r = ctx.register(fresh); for (const u of us) u.font.set(N("ToUnicode"), r); }
      for (const u of us) { touched.add(u.font); if (T.has(u)) check(u.font).tu.push(...drop); }
    });
  }
  // a simple font's /Differences (and a Type 3 font's procedures): only what kept codes name
  for (const [enc, us] of group((i) => { const e = deref(ctx, i.font.get(N("Encoding"))); return e instanceof PDFDict && e.has(N("Differences")) ? e : undefined; })) {
    const keep = union(us.map((u) => u.K)), drop = new Set([...union(us.filter((u) => T.has(u)).map((u) => u.gone))].filter((c) => !keep.has(c)));
    const names = differences(ctx, us[0].font), ref = us.map((u) => u.font.get(N("Encoding"))).find((r): r is PDFRef => r instanceof PDFRef);
    plans.push(() => {
      const out: PDFObject[] = []; let last = -2;
      for (const [code, nm] of [...names].filter(([k]) => !drop.has(k)).sort(([a], [b]) => a - b)) { if (code !== last + 1) out.push(PDFNumber.of(code)); out.push(N(nm)); last = code; }
      const ne = ctx.obj({}) as PDFDict; for (const [k, v] of enc.entries()) ne.set(k, v); ne.set(N("Differences"), ctx.obj(out));
      if (ref) ctx.assign(ref, ne); else for (const u of us) u.font.set(N("Encoding"), ne);
      for (const u of us) { touched.add(u.font); if (T.has(u)) check(u.font).diff.push(...drop); }
    });
  }
  for (const [procs, us] of group((i) => (i.font.get(N("Subtype")) === N("Type3") ? i.font.lookupMaybe(N("CharProcs"), PDFDict) : undefined))) {
    const nameSet = (u: FI, codes: Iterable<number>) => { const d = differences(ctx, u.font); return [...codes].map((c) => d.get(c)).filter((x): x is string => !!x); };
    const keep = new Set(us.flatMap((u) => nameSet(u, u.K))), drop = [...new Set(us.filter((u) => T.has(u)).flatMap((u) => nameSet(u, u.gone)))].filter((nm) => !keep.has(nm));
    const ref = us.map((u) => u.font.get(N("CharProcs"))).find((r): r is PDFRef => r instanceof PDFRef);
    plans.push(() => {
      const np = ctx.obj({}) as PDFDict; for (const [k, v] of procs.entries()) if (!drop.includes(k.decodeText())) np.set(k, v);
      if (ref) ctx.assign(ref, np); else for (const u of us) u.font.set(N("CharProcs"), np);
      for (const u of us) { touched.add(u.font); if (T.has(u)) check(u.font).names.push(...drop); }
    });
  }
  // a CIDToGIDMap: the CIDs only removed text used, mapped to nothing (when every user's codes can be followed)
  for (const [map, us] of group((i) => { const m = i.desc && i.desc !== i.font ? deref(ctx, i.desc.get(N("CIDToGIDMap"))) : undefined; return m instanceof PDFStream ? m : undefined; })) {
    const mb = streamBytes(map), cms = us.map((u) => cidMapOf(ctx, u.font.get(N("Encoding"))));
    const ref = us.map((u) => u.desc!.get(N("CIDToGIDMap"))).find((r): r is PDFRef => r instanceof PDFRef);
    if (!mb || !ref || cms.some((c) => !c)) continue;
    const keep = new Set(us.flatMap((u, k) => [...u.K].map((c) => cms[k]!.cidOf(c)))), drop = new Set(us.flatMap((u, k) => (T.has(u) ? [...u.gone].map((c) => cms[k]!.cidOf(c)) : [])).filter((cid) => !keep.has(cid)));
    plans.push(() => {
      const nb = mb.slice(); for (const cid of drop) if (2 * cid + 1 < nb.length) { nb[2 * cid] = 0; nb[2 * cid + 1] = 0; }
      ctx.assign(ref, ctx.flateStream(nb));
      for (const u of us) touched.add(u.font);
    });
  }
  // the programs: every glyph no kept code of ANY font using one draws, emptied (worked out from the maps as they were)
  for (const [, us] of group(progKey)) {
    const fail = () => { for (const u of us) unclean.set(u.font, CANT); };
    const prog = us[0].prog;
    if (prog === "unsupported" || prog === "none" || us.some((u) => typeof u.prog !== "object" || u.prog.ref.toString() !== prog.ref.toString())) { fail(); continue; }
    const keep = new Set<number>(), drop = new Set<number>();
    let ok = true;
    for (const u of us) { const g = glyphsFor(ctx, u.font, u.f, prog, u.K); if (!g) { ok = false; break; } for (const x of g) keep.add(x); }
    for (const u of us) { if (!ok || !T.has(u)) continue; const g = glyphsFor(ctx, u.font, u.f, prog, u.gone); if (!g) { ok = false; break; } for (const x of g) drop.add(x); }
    const bytes = ok ? streamBytes(prog.stream) : null, r = bytes ? scrubProgram(prog.kind, bytes, keep) : null;
    if (!r) { fail(); continue; }
    plans.push(() => {
      const dict: Record<string, PDFObject> = {};
      for (const [k, v] of prog.stream.dict.entries()) if (!["Length", "Filter", "DecodeParms", "Length1", "Length2", "Length3"].includes(k.decodeText())) dict[k.decodeText()] = v;
      if (prog.kind === "sfnt" && prog.stream.dict.get(N("Subtype")) !== N("OpenType")) dict.Length1 = PDFNumber.of(r.bytes.length);
      ctx.assign(prog.ref, ctx.flateStream(r.bytes, dict as never));
      const gids = [...drop].filter((g) => g && !r.kept.has(g));
      for (const u of us) { touched.add(u.font); if (T.has(u)) check(u.font).program = { ref: prog.ref.toString(), kind: prog.kind, gids }; }
    });
  }
  // ── then the changes ──
  for (const p of plans) p();
  for (const i of T) { i.fd?.delete(N("CharSet")); i.fd?.delete(N("CIDSet")); } // (what lists a subset's glyphs or characters)
  // a font that can't be cleaned must leave the file with its program, by the pages that use it
  for (const [font] of unclean) {
    const c = check(font), i = info.get(font)!, p = progKey(i), b = p ? streamBytes(p) : null;
    c.mustGo = true;
    if (b) c.hash = fingerprint(b);
  }
  return { checks: [...checks.values()], unclean, touched, census, kept, sharing };
}

/** The fonts in the form's default resources (/AcroForm /DR /Font), each with where it is (as FontUse.at says). */
export function drFonts(doc: PDFDocument): { map: PDFDict; name: string; at: string[] }[] {
  const ctx = doc.context, acro = doc.catalog.get(N("AcroForm")), form = deref(ctx, acro), dr = form instanceof PDFDict ? form.get(N("DR")) : undefined, d = deref(ctx, dr);
  if (!(d instanceof PDFDict)) return [];
  const acroAt = acro instanceof PDFRef ? [acro.toString()] : [String(ctx.trailerInfo.Root), "AcroForm"], drAt = dr instanceof PDFRef ? [dr.toString()] : [...acroAt, "DR"];
  const fv = d.get(N("Font")), fm = deref(ctx, fv);
  if (!(fm instanceof PDFDict)) return [];
  const mapAt = fv instanceof PDFRef ? [fv.toString()] : [...drAt, "Font"];
  return fm.entries().map(([k, v]) => ({ map: fm, name: k.decodeText(), at: v instanceof PDFRef ? [v.toString()] : [...mapAt, k.decodeText()] }));
}
/** A font's embedded program, decoded (null when it has none). */
export function programBytes(doc: PDFDocument, font: PDFDict): Uint8Array | null {
  const ctx = doc.context, t0 = font.get(N("Subtype")) === N("Type0"), d = t0 ? deref(ctx, font.lookupMaybe(N("DescendantFonts"), PDFArray)?.get(0)) : font;
  const s = programObj(ctx, d instanceof PDFDict ? d.lookupMaybe(N("FontDescriptor"), PDFDict) : undefined);
  return s ? streamBytes(s) : null;
}

/** The object at `at` (FontUse.at: an indirect object, then the keys down to it). */
export function locateAt(doc: PDFDocument, at: string[]): PDFObject | undefined {
  const m = /^(\d+) (\d+) R$/.exec(at[0] ?? ""), ctx = doc.context;
  if (!m) return undefined;
  let o: PDFObject | undefined = ctx.lookup(PDFRef.of(Number(m[1]), Number(m[2])));
  for (const k of at.slice(1)) { if (o instanceof PDFRef) o = ctx.lookup(o); if (o instanceof PDFStream) o = o.dict; if (!(o instanceof PDFDict)) return undefined; o = o.get(N(k)); }
  return o instanceof PDFRef ? ctx.lookup(o) : o;
}
/** How many bytes a code takes in a font: a Type 0 font's code space says (two when it can't), a simple font one. */
export function codeLength(doc: PDFDocument, font: PDFDict, code: number): number {
  if (font.get(N("Subtype")) !== N("Type0")) return 1;
  const cm = cidMapOf(doc.context, font.get(N("Encoding")));
  return cm?.spaces.find((s) => code >= s.lo && code <= s.hi)?.len ?? (code > 0xffff ? 4 : 2);
}
