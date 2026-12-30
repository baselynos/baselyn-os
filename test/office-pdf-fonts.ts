// Small fonts made for the PDF tests with the font code's own writers (fontscrub.ts): a TrueType font (glyf / loca, a
// Windows Unicode cmap) and a name-keyed CFF (Type 2 charstrings, standard glyph names, one local subroutine), each
// glyph a different rectangle so a render shows which one is drawn, and the dictionaries that embed them.
import { PDFDocument, PDFHexString, PDFName, type PDFRef } from "@cantoo/pdf-lib";
import { writeCff, writeCmap, writeSfnt, type Cff, type CmapSub, type Entry } from "../src/office/pdf/fontscrub.ts";

const N = (s: string) => PDFName.of(s);
const be = (...vals: [number, number][]) => { const out: number[] = []; for (const [v, size] of vals) for (let k = size - 1; k >= 0; k--) out.push((v >>> (8 * k)) & 255); return Uint8Array.from(out); };
/** Glyph k (1-based) is a rectangle 60 % of its advance wide and 300 + 40·k units tall. */
const box = (k: number, adv: number) => ({ x0: 50, y0: 0, x1: 50 + Math.round(adv * 0.6), y1: 300 + 40 * k });

/** A TrueType font whose glyph k (1…n) draws `chars[k-1]`; glyph 0 is .notdef (empty). `cmap`: its own cmap
 *  subtables instead of a Windows Unicode one. */
export function trueType(chars: string[], adv = 600, cmap?: CmapSub[]): Uint8Array {
  const n = chars.length + 1, glyf: number[] = [], loca: number[] = [0, 0]; // glyph 0 is empty
  for (let g = 1; g < n; g++) {
    const b = box(g, adv);
    glyf.push(...be([1, 2], [b.x0, 2], [b.y0, 2], [b.x1, 2], [b.y1, 2], [3, 2], [0, 2]), 1, 1, 1, 1, ...be([b.x0, 2], [b.x1 - b.x0, 2], [0, 2], [(b.x0 - b.x1) & 0xffff, 2], [b.y0, 2], [0, 2], [b.y1 - b.y0, 2], [0, 2]));
    while (glyf.length % 4) glyf.push(0);
    loca.push(glyf.length);
  }
  const locaB = be(...(loca.map((v) => [v, 4]) as [number, number][]));
  const tables = new Map<string, Uint8Array>([
    ["head", be([0x10000, 4], [0x10000, 4], [0, 4], [0x5f0f3cf5, 4], [0x000b, 2], [1000, 2], [0, 4], [0, 4], [0, 4], [0, 4], [0, 2], [0, 2], [1000, 2], [1000, 2], [0, 2], [8, 2], [2, 2], [1, 2], [0, 2])],
    ["hhea", be([0x10000, 4], [800, 2], [0xff38, 2], [0, 2], [adv, 2], [0, 2], [0, 2], [adv, 2], [1, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 2], [n, 2])],
    ["maxp", be([0x10000, 4], [n, 2], [4, 2], [1, 2], [0, 2], [0, 2], [2, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 2])],
    ["hmtx", be(...(Array.from({ length: n }, () => [[adv, 2], [50, 2]]).flat() as [number, number][]))],
    ["loca", locaB], ["glyf", Uint8Array.from(glyf)],
    ["cmap", writeCmap(cmap ?? [{ platform: 3, encoding: 1, map: new Map(chars.map((ch, k) => [ch.codePointAt(0)!, k + 1])) }])],
    ["post", be([0x30000, 4], [0, 4], [0xff9c, 2], [50, 2], [0, 4], [0, 4], [0, 4], [0, 4], [0, 4])],
    ["name", be([0, 2], [0, 2], [6, 2])],
  ]);
  return writeSfnt({ flavor: 0x10000, tables });
}

const num = (v: number) => Uint8Array.of(28, (v >> 8) & 255, v & 255);
const cat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((k, p) => k + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const entry = (op: number, args: number[]): Entry => ({ op, args, raw: cat(...args.map((a) => cat(Uint8Array.of(29), Uint8Array.of((a >>> 24) & 255, (a >>> 16) & 255, (a >>> 8) & 255, a & 255))), op >= 1200 ? Uint8Array.of(12, op - 1200) : Uint8Array.of(op)) });
const STD_SID: Record<string, number> = { A: 34, E: 38, I: 42, K: 44, N: 47, S: 52, T: 53, V: 55, acute: 125, Eacute: 178 }; // the standard strings of these glyphs
/** StandardEncoding codes, for a seac's base and accent. */
export const STD_CODE: Record<string, number> = { E: 69, acute: 194 };
/** A name-keyed CFF with a glyph for each of `names`, glyph k a rectangle; the first glyph's outline is drawn through
 *  local subroutine 0 (so scrubbing has a subroutine to blank). `seac`: glyphs built as an accented glyph from a base
 *  and an accent (endchar with four operands, their StandardEncoding codes; `arithmetic`: the accent's code computed
 *  with `add`). */
export function cff(names: string[], adv = 600, seac: Record<string, [string, string]> = {}, arithmetic = false): Uint8Array {
  const cs = [cat(num(adv), num(0), num(0), Uint8Array.of(21), Uint8Array.of(14))]; // .notdef: a width, nothing drawn
  const draw = (i: number) => { const b = box(i + 1, adv); return cat(num(b.x1 - b.x0), Uint8Array.of(6), num(b.y1 - b.y0), Uint8Array.of(7), num(b.x0 - b.x1), Uint8Array.of(6)); };
  const subr0 = cat(draw(0), Uint8Array.of(11));
  names.forEach((nm, i) => {
    const b = box(i + 1, adv), sc = seac[nm];
    if (sc) { cs.push(arithmetic // the accent's code worked out (190 4 add), not written: only a real operand stack sees it
      ? cat(num(adv), num(0), num(0), num(STD_CODE[sc[0]]), num(STD_CODE[sc[1]] - 4), num(4), Uint8Array.of(12, 10), Uint8Array.of(14))
      : cat(num(adv), num(0), num(0), num(STD_CODE[sc[0]]), num(STD_CODE[sc[1]]), Uint8Array.of(14))); return; }
    cs.push(cat(num(adv), num(b.x0), num(b.y0), Uint8Array.of(21), i === 0 ? cat(num(-107), Uint8Array.of(10)) : draw(i), Uint8Array.of(14)));
  });
  const c: Cff = {
    hdr: Uint8Array.of(1, 0, 4, 4), names: [new TextEncoder().encode("TestCFF")], strings: [], gsubrs: [], cs,
    top: [entry(5, [0, 0, 1000, 1000]), entry(15, [0]), entry(17, [0]), entry(18, [0, 0])],
    charset: [0, ...names.map((nm) => STD_SID[nm])], enc: 0,
    priv: { dict: [entry(20, [adv]), entry(21, [0]), entry(19, [0])], subrs: [subr0] }, fds: null, fdselect: null, fdOf: null, cid: false,
  };
  return writeCff(c);
}

const toUnicode = (doc: PDFDocument, pairs: [number, string][], two: boolean) => doc.context.register(doc.context.flateStream([
  "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def /CMapType 2 def",
  `1 begincodespacerange <${two ? "0000" : "00"}> <${two ? "FFFF" : "FF"}> endcodespacerange`,
  `${pairs.length} beginbfchar`, ...pairs.map(([c, u]) => `<${c.toString(16).padStart(two ? 4 : 2, "0")}> <${Array.from({ length: u.length }, (_, k) => u.charCodeAt(k).toString(16).padStart(4, "0")).join("")}>`), "endbfchar", // (UTF-16: a character outside the BMP is a surrogate pair)
  "endcmap CMapName currentdict /CMap defineresource pop end end"].join("\n")));
/** A Type0 / CIDFontType2 font for `trueType(chars)`: code k (two bytes, Identity-H) draws glyph k, ToUnicode says chars. */
export function type0(doc: PDFDocument, chars: string[], name = "TTSUB", program = trueType(chars)): PDFRef {
  const ctx = doc.context, file = ctx.register(ctx.flateStream(program, { Length1: program.length } as never));
  const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N(`AAAAAA+${name}`), Flags: 4, FontBBox: [0, -200, 1000, 1000], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile2: file }));
  const cid = ctx.register(ctx.obj({ Type: "Font", Subtype: "CIDFontType2", BaseFont: N(`AAAAAA+${name}`), CIDSystemInfo: ctx.obj({ Registry: PDFHexString.fromText("Adobe"), Ordering: PDFHexString.fromText("Identity"), Supplement: 0 }), FontDescriptor: fd, DW: 600, CIDToGIDMap: "Identity" }));
  return ctx.register(ctx.obj({ Type: "Font", Subtype: "Type0", BaseFont: N(`AAAAAA+${name}`), Encoding: "Identity-H", DescendantFonts: [cid], ToUnicode: toUnicode(doc, chars.map((ch, k) => [k + 1, ch]), true) }));
}
/** A simple TrueType font (WinAnsi, the program's Windows Unicode cmap) for `trueType(chars)`: code = the character. */
export function simpleTrueType(doc: PDFDocument, chars: string[], name = "TTSIMPLE", prog = trueType(chars)): PDFRef {
  const ctx = doc.context, file = ctx.register(ctx.flateStream(prog, { Length1: prog.length } as never));
  const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N(`CCCCCC+${name}`), Flags: 32, FontBBox: [0, -200, 1000, 1000], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile2: file }));
  return ctx.register(ctx.obj({ Type: "Font", Subtype: "TrueType", BaseFont: N(`CCCCCC+${name}`), FirstChar: 32, LastChar: 126, Widths: new Array(95).fill(600), Encoding: "WinAnsiEncoding", FontDescriptor: fd }));
}
/** A simple Type1 font with `cff(names)` embedded as Type1C: code k (1-based) draws names[k-1] through /Differences. */
export function type1c(doc: PDFDocument, names: string[], name = "CFFSUB", program = cff(names)): PDFRef {
  const ctx = doc.context, file = ctx.register(ctx.flateStream(program, { Subtype: "Type1C" } as never));
  const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N(`BBBBBB+${name}`), Flags: 4, FontBBox: [0, -200, 1000, 1000], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile3: file }));
  return ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: N(`BBBBBB+${name}`), FirstChar: 1, LastChar: names.length, Widths: names.map(() => 600), Encoding: ctx.obj({ Type: "Encoding", Differences: [1, ...names.map((nm) => N(nm))] }), FontDescriptor: fd, ToUnicode: toUnicode(doc, names.map((nm, k) => [k + 1, nm]), false) }));
}
/** A Type 3 font whose glyphs (named `names`, codes 1…) are rectangles drawn by their procedures. */
export function type3(doc: PDFDocument, names: string[]): PDFRef {
  const ctx = doc.context, procs = ctx.obj({}) as never as { set(k: PDFName, v: PDFRef): void };
  const uniq = [...new Set(names)];
  uniq.forEach((nm, k) => procs.set(N(nm), ctx.register(ctx.flateStream(`600 0 d0 50 0 ${300 + 60 * k} ${300 + 40 * k} re f`))));
  return ctx.register(ctx.obj({ Type: "Font", Subtype: "Type3", FontBBox: [0, 0, 1000, 1000], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], FirstChar: 1, LastChar: names.length, Widths: names.map(() => 600), Encoding: ctx.obj({ Type: "Encoding", Differences: [1, ...names.map((nm) => N(nm))] }), CharProcs: procs as never, Resources: ctx.obj({}) }));
}

// ── Type 1 ───────────────────────────────────────────────
export const t1num = (v: number): number[] => (v >= -107 && v <= 107 ? [v + 139] : v >= 108 && v <= 1131 ? [247 + ((v - 108) >> 8), (v - 108) & 255] : v <= -108 && v >= -1131 ? [251 + ((-v - 108) >> 8), (-v - 108) & 255] : [255, (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
const t1crypt = (plain: number[], r0: number) => { let r = r0; return plain.map((p) => { const c = p ^ (r >> 8); r = ((c + r) * 52845 + 22719) & 0xffff; return c; }); };
/** A Type 1 program (cleartext, eexec-encrypted private part, charstrings encrypted with lenIV 4) whose glyph k (1…n),
 *  named names[k-1], is a rectangle 60 % of its advance wide and 300 + 40·k tall; .notdef is empty. `info`: FontInfo
 *  entries and `comments` for the cleartext, `priv`: more tokens in the private dictionary (each made to carry words),
 *  `glyphs`: a charstring of its own (before encryption) for a glyph. */
export function type1Program(names: string[], o: { fontName?: string; info?: string[]; comments?: string[]; priv?: string; glyphs?: Record<string, number[]> } = {}): { bytes: Uint8Array; len1: number; len2: number; len3: number } {
  const adv = 600, cs = (k: number) => { const b = box(k, adv); return [...t1num(0), ...t1num(adv), 13, ...t1num(b.x0), ...t1num(b.y0), 21, ...t1num(b.x1 - b.x0), ...t1num(0), 5, ...t1num(0), ...t1num(b.y1 - b.y0), 5, ...t1num(b.x0 - b.x1), ...t1num(0), 5, 9, 14]; };
  const enc = (plain: number[]) => t1crypt([0, 0, 0, 0, ...plain], 4330);
  const name = o.fontName ?? "TESTTYPE1", bytes = (s: string) => Array.from(s, (c) => c.charCodeAt(0) & 255);
  const clear = [`%!PS-AdobeFont-1.0: ${name} 001.000`, ...(o.comments ?? []).map((c) => `%${c}`), "11 dict begin", `/FontInfo ${(o.info?.length ?? 0) + 1} dict dup begin`, ...(o.info ?? []), "/ItalicAngle 0 def", "end readonly def",
    `/FontName /${name} def`, "/Encoding StandardEncoding def", "/PaintType 0 def", "/FontType 1 def", "/FontMatrix [0.001 0 0 0.001 0 0] readonly def", "/FontBBox {0 0 1000 1000} readonly def", "currentdict end", "currentfile eexec", ""].join("\n");
  const priv: number[] = [...bytes(`dup /Private 8 dict dup begin\n/RD{string currentfile exch readstring pop}executeonly def\n/ND{noaccess def}executeonly def\n/NP{noaccess put}executeonly def\n/BlueValues [-15 0 700 715] def\n${o.priv ?? ""}\n/MinFeature{16 16}def\n/password 5839 def\n/lenIV 4 def\n/Subrs 0 array\nND\n2 index /CharStrings ${names.length + 1} dict dup begin\n`)];
  const glyph = (nm: string, c: number[]) => { const e = enc(c); priv.push(...bytes(`/${nm} ${e.length} RD `), ...e, ...bytes(" ND\n")); };
  glyph(".notdef", [...t1num(0), ...t1num(adv), 13, 14]);
  names.forEach((nm, k) => glyph(nm, o.glyphs?.[nm] ?? cs(k + 1)));
  priv.push(...bytes("end\nend\nreadonly put\nnoaccess put\ndup /FontName get exch definefont pop\nmark currentfile closefile\n"));
  const cipher = t1crypt([1, 2, 3, 4, ...priv], 55665), trailer = `\n${Array.from({ length: 8 }, () => "0".repeat(64)).join("\n")}\ncleartomark\n`;
  return { bytes: Uint8Array.from([...bytes(clear), ...cipher, ...bytes(trailer)]), len1: clear.length, len2: cipher.length, len3: trailer.length };
}
/** A simple Type1 font with `type1Program(names)` embedded: code k (1-based) draws names[k-1] through /Differences. */
export function type1Font(doc: PDFDocument, names: string[], name = "T1SUB", prog = type1Program(names)): PDFRef {
  const ctx = doc.context, file = ctx.register(ctx.flateStream(prog.bytes, { Length1: prog.len1, Length2: prog.len2, Length3: prog.len3 } as never));
  const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N(name), Flags: 4, FontBBox: [0, -200, 1000, 1000], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile: file }));
  return ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: N(name), FirstChar: 1, LastChar: names.length, Widths: names.map(() => 600), Encoding: ctx.obj({ Type: "Encoding", Differences: [1, ...names.map((nm) => N(nm))] }), FontDescriptor: fd }));
}
