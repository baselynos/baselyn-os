// A Type 1 font program (FontFile, §9.9) read whole and written again by this code (round 14: nothing of a redacted
// copy's fonts is copied as it came). Read: the cleartext's FontType, PaintType, FontMatrix, FontBBox, StrokeWidth and
// Encoding; the private part decrypted (eexec), its numeric hinting keys, its Subrs and its CharStrings, each
// charstring decrypted and read operator by operator (a number or an operator this doesn't know, or bytes after the
// last operator, and it doesn't read; numbers and operators are kept apart, so every 32-bit number is a number:
// round 15). Written: a cleartext naming only the font's new name, the private part with
// only the keys a renderer draws with, every charstring encoded again from what was read (numbers in their shortest
// encoding, nothing after its last operator), glyph names that aren't exactly standard renamed g1, g2… (and the
// encoding with them), encrypted again with fixed leading bytes. Anything it can't read means null: the caller treats
// the font as one that can't stay. No DOM. Built from Adobe's Type 1 font format (chapters 2–7: the cleartext and
// private dictionaries, eexec and charstring encryption, the charstring commands) and ISO 32000-1 §9.6.2, §9.9.
import { aglExact, fromLatin1, latin1 } from "./content.ts";

/** One charstring command: the numbers before it and the operator ([op], or [12, op] for the two-byte ones). Numbers
 *  and operators are kept apart, so any number the format can hold (the full 32-bit range) is a number. */
export type CsOp = { args: number[]; op: number[] };
/** A Type 1 font as read: numbers kept as they were written. */
export type T1 = { matrix: string[]; bbox: string[]; paint: string; stroke?: string; encoding: "standard" | Map<number, string>; priv: [string, string][]; subrs: CsOp[][]; chars: Map<string, CsOp[]> };
const NUM = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const PRIVATE = new Set(["BlueValues", "OtherBlues", "FamilyBlues", "FamilyOtherBlues", "BlueScale", "BlueShift", "BlueFuzz", "StdHW", "StdVW", "StemSnapH", "StemSnapV", "ForceBold", "LanguageGroup", "ExpansionFactor", "RndStemUp"]);
// the charstring commands (Type 1 font format §6): one-byte, and after 12
const OPS = new Set([1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 21, 22, 30, 31]), ESC = new Set([0, 1, 2, 6, 7, 12, 16, 17, 33]);

const decrypt = (b: Uint8Array, r0: number, skip: number) => { let r = r0; const out = new Uint8Array(b.length); for (let k = 0; k < b.length; k++) { out[k] = b[k] ^ (r >> 8); r = ((b[k] + r) * 52845 + 22719) & 0xffff; } return out.subarray(Math.max(0, skip)); };
const encrypt = (plain: Uint8Array, r0: number) => { let r = r0; const out = new Uint8Array(plain.length); for (let k = 0; k < plain.length; k++) { out[k] = plain[k] ^ (r >> 8); r = ((out[k] + r) * 52845 + 22719) & 0xffff; } return out; };

/** A charstring read into its operations (each: its numbers, then its operator as [op] or [12, op]); null when it
 *  doesn't read as one. Anything after its last endchar, seac or return is left out. */
function readCharstring(b: Uint8Array): CsOp[] | null {
  const out: CsOp[] = [];
  let args: number[] = [];
  for (let i = 0; i < b.length;) {
    const v = b[i];
    if (v >= 32) {
      if (v <= 246) { args.push(v - 139); i++; }
      else if (v <= 250) { if (i + 1 >= b.length) return null; args.push((v - 247) * 256 + b[i + 1] + 108); i += 2; }
      else if (v <= 254) { if (i + 1 >= b.length) return null; args.push(-(v - 251) * 256 - b[i + 1] - 108); i += 2; }
      else { if (i + 4 >= b.length) return null; args.push(((b[i + 1] << 24) | (b[i + 2] << 16) | (b[i + 3] << 8) | b[i + 4]) | 0); i += 5; }
      if (args.length > 64) return null;
      continue;
    }
    let op: number[];
    if (v === 12) { if (i + 1 >= b.length || !ESC.has(b[i + 1])) return null; op = [12, b[i + 1]]; i += 2; }
    else { if (!OPS.has(v)) return null; op = [v]; i++; }
    out.push({ args, op });
    args = [];
    if (v === 14 || v === 11 || (op[0] === 12 && op[1] === 6)) return out; // (endchar, return, seac: nothing after runs)
  }
  return args.length ? null : out;
}
/** A charstring written from its operations: numbers in their shortest encoding, then each operator. */
function writeCharstring(ops: CsOp[]): Uint8Array {
  const out: number[] = [];
  for (const o of ops) {
    for (const x of o.args) {
      if (x >= -107 && x <= 107) out.push(x + 139);
      else if (x >= 108 && x <= 1131) { const y = x - 108; out.push(247 + (y >> 8), y & 255); }
      else if (x >= -1131 && x <= -108) { const y = -x - 108; out.push(251 + (y >> 8), y & 255); }
      else out.push(255, (x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255);
    }
    out.push(...o.op);
  }
  return Uint8Array.from(out);
}

type Tok = { k: "name" | "num" | "word" | "str" | "bin" | "punct"; v: string; bin?: Uint8Array };
/** PostScript tokens of `s` (latin1); a number then RD or -| is followed by that many bytes of binary data. */
function tokens(b: Uint8Array): Tok[] {
  const s = fromLatin1(b), out: Tok[] = [];
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "%") { while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++; continue; }
    if ("[]{}".includes(c)) { out.push({ k: "punct", v: c }); i++; continue; }
    if (c === "(") { let d = 0, j = i; for (; j < s.length; j++) { if (s[j] === "\\") { j++; continue; } if (s[j] === "(") d++; else if (s[j] === ")" && --d === 0) break; } out.push({ k: "str", v: s.slice(i + 1, j) }); i = j + 1; continue; }
    if (c === "<") { const e = s.indexOf(">", i); out.push({ k: "str", v: "" }); i = e < 0 ? s.length : e + 1; continue; }
    const m = /^\/?[^\s/[\]{}()<>%]*/.exec(s.slice(i, i + 512))![0] || c;
    i += m.length;
    if (m.startsWith("/")) { out.push({ k: "name", v: m.slice(1) }); continue; }
    if ((m === "RD" || m === "-|") && out.length && out[out.length - 1].k === "num") {
      const n = Number(out[out.length - 1].v), start = i + 1;
      if (!Number.isInteger(n) || n < 0 || start + n > s.length) return out;
      out.pop();
      out.push({ k: "bin", v: "", bin: b.subarray(start, start + n) });
      i = start + n;
      continue;
    }
    out.push({ k: NUM.test(m) ? "num" : "word", v: m });
  }
  return out;
}
/** The numbers between the brackets at `i` ([…] or {…}), as written; null when anything else is there. */
function numbers(t: Tok[], i: number): { v: string[]; end: number } | null {
  if (t[i]?.k !== "punct" || !"[{".includes(t[i].v)) return null;
  const close = t[i].v === "[" ? "]" : "}", v: string[] = [];
  for (let k = i + 1; k < t.length; k++) { if (t[k].k === "punct" && t[k].v === close) return { v, end: k }; if (t[k].k !== "num") return null; v.push(t[k].v); }
  return null;
}

/** A Type 1 program read (see the top); `len1`: its cleartext's length, when the PDF says. Null when it doesn't read. */
export function readType1(b: Uint8Array, len1?: number): T1 | null {
  const head = fromLatin1(b.subarray(0, Math.min(b.length, 65536))), at = /currentfile\s+eexec(\r\n|\r|\n|[ \t])/.exec(head);
  const split = at ? at.index + at[0].length : len1 ?? 0;
  if (!split || split > b.length) return null;
  const clear = tokens(b.subarray(0, split)), val = (key: string) => { const i = clear.findIndex((x) => x.k === "name" && x.v === key); return i < 0 ? null : i; };
  const ft = val("FontType");
  if (ft === null || clear[ft + 1]?.v !== "1") return null;
  const fm = val("FontMatrix"), bb = val("FontBBox"), matrix = fm === null ? null : numbers(clear, fm + 1), bbox = bb === null ? null : numbers(clear, bb + 1);
  if (!matrix || matrix.v.length !== 6) return null;
  const pt = val("PaintType"), sw = val("StrokeWidth");
  let encoding: T1["encoding"] = "standard";
  const en = val("Encoding");
  if (en !== null && clear[en + 1]?.v !== "StandardEncoding") {
    const map = new Map<number, string>();
    for (let k = en + 1; k + 3 < clear.length; k++) {
      if (clear[k].k === "word" && clear[k].v === "def") break;
      if (clear[k].v === "dup" && clear[k + 1].k === "num" && clear[k + 2].k === "name" && clear[k + 3].v === "put") { map.set(Number(clear[k + 1].v), clear[k + 2].v); k += 3; }
    }
    encoding = map;
  }
  // the private part: binary eexec, or hexadecimal (its first four characters hex digits)
  let enc = b.subarray(split);
  while (enc.length && (enc[0] === 13 || enc[0] === 10)) enc = enc.subarray(1);
  if (enc.length >= 4 && [0, 1, 2, 3].every((k) => /[0-9A-Fa-f]/.test(String.fromCharCode(enc[k])))) {
    const h = fromLatin1(enc.subarray(0, Math.min(enc.length, 4 * 1024 * 1024))).replace(/[^0-9A-Fa-f]/g, "");
    enc = Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
  }
  const priv = tokens(decrypt(enc, 55665, 4));
  let lenIV = 4;
  const keep: [string, string][] = [], subrs: CsOp[][] = [], chars = new Map<string, CsOp[]>();
  const li = priv.findIndex((x) => x.k === "name" && x.v === "lenIV"); if (li >= 0 && priv[li + 1]?.k === "num") lenIV = Number(priv[li + 1].v);
  const cs = (bin: Uint8Array | undefined) => (bin ? readCharstring(lenIV < 0 ? bin : decrypt(bin, 4330, lenIV)) : null);
  for (let i = 0; i < priv.length; i++) {
    const t = priv[i];
    if (t.k === "name" && PRIVATE.has(t.v)) {
      const n = numbers(priv, i + 1);
      if (n) keep.push([t.v, `[${n.v.join(" ")}]`]);
      else if (priv[i + 1]?.k === "num" || priv[i + 1]?.v === "true" || priv[i + 1]?.v === "false") keep.push([t.v, priv[i + 1].v]);
      continue;
    }
    if (t.k === "name" && t.v === "Subrs" && priv[i + 1]?.k === "num") {
      for (let k = i + 2; k + 3 < priv.length; k++) {
        if (priv[k].v === "dup" && priv[k + 1].k === "num" && priv[k + 2].k === "bin") { const c = cs(priv[k + 2].bin); if (!c) return null; subrs[Number(priv[k + 1].v)] = c; k += 2; continue; }
        if (priv[k].k === "name" && priv[k].v === "CharStrings") { i = k - 1; break; }
      }
      continue;
    }
    if (t.k === "name" && t.v === "CharStrings") {
      for (let k = i + 1; k + 1 < priv.length; k++) {
        if (priv[k].k === "word" && priv[k].v === "end") { i = k; break; }
        if (priv[k].k === "name" && priv[k + 1].k === "bin") { const c = cs(priv[k + 1].bin); if (!c) return null; chars.set(priv[k].v, c); k++; }
      }
    }
  }
  if (!chars.size || !chars.has(".notdef")) return null;
  for (let k = 0; k < subrs.length; k++) if (!subrs[k]) subrs[k] = [{ args: [], op: [11] }]; // (a gap in the list: a subroutine that only returns)
  return { matrix: matrix.v, bbox: bbox?.v ?? ["0", "0", "0", "0"], paint: pt !== null && clear[pt + 1]?.k === "num" ? clear[pt + 1].v : "0", ...(sw !== null && clear[sw + 1]?.k === "num" ? { stroke: clear[sw + 1].v } : {}), encoding, priv: keep, subrs, chars };
}

/** Glyph names that aren't exactly standard renamed g1, g2… (never a name already there). */
export function canonicalNames(names: Iterable<string>): Map<string, string> {
  const all = new Set(names), out = new Map<string, string>();
  let n = 0;
  for (const nm of all) if (!aglExact(nm)) { let to: string; do to = `g${++n}`; while (all.has(to)); out.set(nm, to); }
  return out;
}

/** A Type 1 program written by this code (see the top), called `name`, its glyphs renamed by `rename`. */
export function writeType1(t: T1, name: string, rename: Map<string, string>): { bytes: Uint8Array; len1: number; len2: number; len3: number } {
  const nm = (g: string) => rename.get(g) ?? g;
  const enc = t.encoding === "standard" ? "/Encoding StandardEncoding def" : `/Encoding 256 array\n0 1 255 {1 index exch /.notdef put} for\n${[...t.encoding].sort((a, b) => a[0] - b[0]).map(([c, g]) => `dup ${c} /${nm(g)} put`).join("\n")}\nreadonly def`;
  const clear = latin1([`%!PS-AdobeFont-1.0: ${name} 001.000`, "11 dict begin", `/FontName /${name} def`, enc, `/PaintType ${t.paint} def`, ...(t.stroke ? [`/StrokeWidth ${t.stroke} def`] : []), "/FontType 1 def",
    `/FontMatrix [${t.matrix.join(" ")}] readonly def`, `/FontBBox {${t.bbox.join(" ")}} readonly def`, "currentdict end", "currentfile eexec", ""].join("\n"));
  const parts: Uint8Array[] = [], text = (s: string) => parts.push(latin1(s));
  const bin = (ops: CsOp[]) => encrypt(Uint8Array.from([0, 0, 0, 0, ...writeCharstring(ops)]), 4330); // (lenIV 4, its four leading bytes fixed)
  text("dup /Private 8 dict dup begin\n/RD{string currentfile exch readstring pop}executeonly def\n/ND{noaccess def}executeonly def\n/NP{noaccess put}executeonly def\n/MinFeature{16 16}def\n/password 5839 def\n/lenIV 4 def\n");
  for (const [k, v] of t.priv) text(`/${k} ${v} def\n`);
  text(`/Subrs ${t.subrs.length} array\n`);
  t.subrs.forEach((s, i) => { const b = bin(s); text(`dup ${i} ${b.length} RD `); parts.push(b); text(" NP\n"); });
  text(`ND\n2 index /CharStrings ${t.chars.size} dict dup begin\n`);
  for (const [g, ops] of t.chars) { const b = bin(ops); text(`/${nm(g)} ${b.length} RD `); parts.push(b); text(" ND\n"); }
  text("end\nend\nreadonly put\nnoaccess put\ndup /FontName get exch definefont pop\nmark currentfile closefile\n");
  const plainLen = parts.reduce((n, p) => n + p.length, 0), plain = new Uint8Array(4 + plainLen);
  let o = 4; for (const p of parts) { plain.set(p, o); o += p.length; }
  // leading bytes that encrypt to something other than four hex digits (else a reader takes the part for hexadecimal)
  let cipher = encrypt(plain, 55665);
  for (let lead = 1; lead < 256 && [0, 1, 2, 3].every((k) => /[0-9A-Fa-f]/.test(String.fromCharCode(cipher[k]))); lead++) { plain.fill(lead, 0, 4); cipher = encrypt(plain, 55665); }
  const trailer = latin1(`\n${Array.from({ length: 8 }, () => "0".repeat(64)).join("\n")}\ncleartomark\n`);
  const bytes = new Uint8Array(clear.length + cipher.length + trailer.length);
  bytes.set(clear, 0); bytes.set(cipher, clear.length); bytes.set(trailer, clear.length + cipher.length);
  return { bytes, len1: clear.length, len2: cipher.length, len3: trailer.length };
}
