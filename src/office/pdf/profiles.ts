// Colour profiles in a redacted copy: an ICC profile (an ICCBased colour space's stream, §8.6.5.5) carries text its
// maker typed (a description, a copyright notice, a device maker's and model's descriptions, a dictionary of anything),
// which can be a document's words. In the copy every text element of every profile (the desc, text, mluc and dict
// types) holds nothing, and the profile ID (an MD5 of the profile, which changes with them) is zero, which ICC.1 says
// means it wasn't worked out. Everything a reader converts colours with (the header's signatures, curves, matrices,
// tables) stays byte for byte. No DOM. Built from ICC.1:2010 (§7.2 header, §7.3 tag table, §10 tag types: §10.13
// 'mluc', §10.24 'text') and ICC.1:2001-04 §6.5.17 ('desc', a version 2 profile's), and ICC.1:2022's 'dict'.
import { PDFName, PDFRawStream, PDFStream, type PDFDocument } from "@cantoo/pdf-lib";
import { fromLatin1, latin1, streamBytes } from "./content.ts";

const N = (s: string) => PDFName.of(s);
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const be32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
// each text type with nothing in it
const EMPTY: Record<string, Uint8Array> = {
  desc: Uint8Array.from([...latin1("desc"), 0, 0, 0, 0, ...be32(1), 0, ...be32(0), ...be32(0), 0, 0, 0, ...new Array(67).fill(0)]), // (an ASCII count of 1: its terminating zero)
  text: Uint8Array.from([...latin1("text"), 0, 0, 0, 0, 0]),
  mluc: Uint8Array.from([...latin1("mluc"), 0, 0, 0, 0, ...be32(1), ...be32(12), ...latin1("enUS"), ...be32(0), ...be32(28)]),
  dict: Uint8Array.from([...latin1("dict"), 0, 0, 0, 0, ...be32(0), ...be32(16)]),
};

/** The profile with its text elements empty (see the top); null when `b` isn't an ICC profile or nothing in it is
 *  text. */
export function neutralProfile(b: Uint8Array): Uint8Array | null {
  if (b.length < 132 || fromLatin1(b.subarray(36, 40)) !== "acsp") return null;
  const n = u32(b, 128);
  if (n > 1000 || 132 + 12 * n > b.length) return null;
  const tags: { sig: Uint8Array; off: number; len: number }[] = [];
  for (let k = 0; k < n; k++) { const o = 132 + 12 * k; tags.push({ sig: b.subarray(o, o + 4), off: u32(b, o + 4), len: u32(b, o + 8) }); }
  if (tags.some((t) => t.off + t.len > b.length || t.len < 8)) return null;
  if (!tags.some((t) => EMPTY[fromLatin1(b.subarray(t.off, t.off + 4))])) return null;
  const parts: number[] = [...b.subarray(0, 128), ...be32(n)], table: number[] = [], data: number[] = [], placed = new Map<string, [number, number]>();
  let pos = 132 + 12 * n;
  for (const t of tags) {
    const key = `${t.off}:${t.len}`;
    let at = placed.get(key);
    if (!at) {
      while (pos % 4) { data.push(0); pos++; }
      const e = b.subarray(t.off, t.off + t.len), body = EMPTY[fromLatin1(e.subarray(0, 4))] ?? e;
      at = [pos, body.length]; placed.set(key, at);
      data.push(...body); pos += body.length;
    }
    table.push(...t.sig, ...be32(at[0]), ...be32(at[1]));
  }
  while (pos % 4) { data.push(0); pos++; }
  const out = Uint8Array.from([...parts, ...table, ...data]);
  out.set(be32(out.length), 0); // the profile's size
  out.fill(0, 84, 100); // its ID: not worked out
  return out;
}

/** Every ICC profile in the copy with its text elements empty (see the top). Returns how many were changed. */
export function neutralProfiles(doc: PDFDocument): number {
  const ctx = doc.context;
  let n = 0;
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    if (!(o instanceof PDFStream) || !o.dict.has(N("N"))) continue;
    const b = streamBytes(o), p = b ? neutralProfile(b) : null;
    if (!p) continue;
    const z = ctx.flateStream(p), d = ctx.obj({}) as typeof o.dict;
    for (const [k, v] of o.dict.entries()) if (!["Length", "Filter", "DecodeParms"].includes(k.decodeText())) d.set(k, v);
    for (const [k, v] of z.dict.entries()) if (k.decodeText() !== "Length") d.set(k, v);
    ctx.assign(ref, PDFRawStream.of(d, z.contents));
    n++;
  }
  return n;
}

// ── a profile written again by this code (a flattened redacted copy: round 14) ──
const s15 = (b: Uint8Array, o: number) => (((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) | 0) / 65536;
const w15 = (v: number) => be32(Math.round(v * 65536) >>> 0);
const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const PARAMS: Record<number, number> = { 0: 1, 1: 3, 2: 4, 3: 5, 4: 7 };
/** One element read as numbers and written again: XYZ, curv, para or sf32 (ICC.1 §10.31, §10.6, §10.18, §10.22);
 *  null for any other type. */
function element(e: Uint8Array): number[] | null {
  const type = fromLatin1(e.subarray(0, 4)), head = [...latin1(type), 0, 0, 0, 0];
  if (type === "XYZ " && e.length >= 20) return [...head, ...w15(s15(e, 8)), ...w15(s15(e, 12)), ...w15(s15(e, 16))];
  if (type === "curv" && e.length >= 12) { const n = u32(e, 8); if (n > 65536 || 12 + 2 * n > e.length) return null; const out = [...head, ...be32(n)]; for (let k = 0; k < n; k++) { const v = u16(e, 12 + 2 * k); out.push(v >> 8, v & 255); } while (out.length % 4) out.push(0); return out; }
  if (type === "para" && e.length >= 12) { const f = u16(e, 8), n = PARAMS[f]; if (n === undefined || 12 + 4 * n > e.length) return null; const out = [...head, f >> 8, f & 255, 0, 0]; for (let k = 0; k < n; k++) out.push(...w15(s15(e, 12 + 4 * k))); return out; }
  if (type === "sf32" && e.length >= 8 && (e.length - 8) % 4 === 0 && e.length <= 8 + 4 * 64) { const out = [...head]; for (let o = 8; o < e.length; o += 4) out.push(...w15(s15(e, o))); return out; }
  return null;
}
const MATRIX = ["rXYZ", "gXYZ", "bXYZ", "rTRC", "gTRC", "bTRC"], GREY = ["kTRC"], OPTIONAL = ["wtpt", "bkpt", "chad"];
/** A matrix/TRC (RGB) or grey TRC profile written again by this code from what it reads: its header's numbers, its
 *  colorant, curve, white point, black point and adaptation elements, each from its numbers, and an empty description
 *  and copyright; nothing else of the original (no maker, model, creator, date or ID, no other element). Null for
 *  any other profile (a LUT-based one: CMYK, Lab, output profiles), which the copy draws in the device space instead. */
export function rebuildProfile(b: Uint8Array): Uint8Array | null {
  if (b.length < 132 || fromLatin1(b.subarray(36, 40)) !== "acsp") return null;
  const space = fromLatin1(b.subarray(16, 20)), pcs = fromLatin1(b.subarray(20, 24)), cls = fromLatin1(b.subarray(12, 16)), n = u32(b, 128);
  if (pcs !== "XYZ " || !["mntr", "scnr", "spac"].includes(cls) || n > 200 || 132 + 12 * n > b.length) return null;
  const tags = new Map<string, Uint8Array>();
  for (let k = 0; k < n; k++) { const o = 132 + 12 * k, off = u32(b, o + 4), len = u32(b, o + 8); if (off + len <= b.length && len >= 8) tags.set(fromLatin1(b.subarray(o, o + 4)), b.subarray(off, off + len)); }
  const need = space === "RGB " ? MATRIX : space === "GRAY" ? GREY : null;
  if (!need || !need.every((t) => tags.has(t))) return null;
  const els: [string, number[]][] = [];
  const v4 = b[8] >= 4;
  els.push(["desc", [...(v4 ? EMPTY.mluc : EMPTY.desc)]], ["cprt", [...(v4 ? EMPTY.mluc : EMPTY.text)]]);
  for (const t of [...need, ...OPTIONAL]) { const e = tags.get(t); if (!e) continue; const w = element(e); if (!w) { if (need.includes(t)) return null; continue; } els.push([t, w]); }
  const head = new Array(128).fill(0);
  head.splice(8, 4, b[8], b[9], 0, 0); // version
  head.splice(12, 12, ...b.subarray(12, 24)); // class, colour space, PCS (signatures: checked above)
  head.splice(36, 4, ...latin1("acsp"));
  head.splice(64, 4, 0, 0, 0, b[67] & 3); // rendering intent
  head.splice(68, 12, ...w15(s15(b, 68)), ...w15(s15(b, 72)), ...w15(s15(b, 76))); // the PCS illuminant
  let pos = 132 + 12 * els.length;
  const table: number[] = [], data: number[] = [];
  for (const [sig, el] of els) { while (pos % 4) { data.push(0); pos++; } table.push(...latin1(sig), ...be32(pos), ...be32(el.length)); data.push(...el); pos += el.length; }
  const out = Uint8Array.from([...head, ...be32(els.length), ...table, ...data]);
  out.set(be32(out.length), 0);
  return out;
}
