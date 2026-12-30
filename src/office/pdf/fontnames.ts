// Font names in a redacted copy: a font's name, and the names its own program carries, can be anything its maker typed
// (a document title, a person's name). In the copy every embedded font is called by a neutral tag (its subset prefix
// kept: ABCDEF+F1) on the font, its descendant and its descriptor, and its program's own names go: a TrueType or
// OpenType font's 'name' table becomes a few neutral records (and it keeps only the tables a reader draws with, its
// maker's OS/2 tag blank), a CFF font's Name INDEX holds the tag and its top DICT loses version, Notice, Copyright,
// FullName, FamilyName, Weight, PostScript and BaseFontName (and an FD's FontName), every CFF string nothing refers to
// is emptied, and a Type 1 font is read whole and written again by type1.ts (round 14). Glyph names (round 14): only
// exactly standard ones stay (content.ts aglExact); any other in a CFF charset, a 'post' table or a Type 1 font is
// renamed g1, g2…, and every /Differences naming them with it (a ToUnicode made from the old names when the font has
// none, so its text reads the same); a Type 3 font's glyphs are all renamed g1, g2…, procedures and /Differences
// together. A font's ToUnicode CMap, and a Type0 font's embedded encoding CMap, are written again from what they map,
// and a CID font's /CIDSystemInfo from the table of Adobe's collections (round 15). Each program is done once, found by
// the reference the file had for it, so fonts that share one rename its glyphs the same way.
// A font this can't do that for (a CFF2 or unreadable program, a CMap it can't follow), or one not embedded (whose
// name is how a reader picks a stand-in) whose name holds the words, can't stay: redact.ts draws its pages as
// pictures. No DOM. Built from ISO 32000-1 §9.6–9.10 (font dictionaries, descriptors, embedded programs, CMaps), the
// OpenType 'name' and 'post' tables (ISO/IEC 14496-22), Adobe Technical Note #5176 (CFF: Name INDEX, top DICT
// operators, String INDEX, charsets), the Type 1 font format and the Adobe Glyph List's naming rules.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFContext, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { aglExact, fromLatin1, glyphUnicode, latin1, parseCMap, streamBytes, toUnicodeOf } from "./content.ts";
import { canonicalNames, readType1, writeType1 } from "./type1.ts";
import { COLLECTIONS } from "./allow.ts";
import { fontCensus, readCff, readSfnt, toUnicodeFor, writeCff, writeSfnt, type Cff } from "./fontscrub.ts";

const N = (s: string) => PDFName.of(s);
/** A neutral font name: a subset prefix (kept from the font's own name when it has one) and F1, F2… */
export const NEUTRAL_FONT = /^([A-Z]{6}\+)?F\d+$/;
/** The sfnt tables a reader draws a PDF's glyphs with (§9.9: a PDF positions every glyph itself, so no layout, variation
 *  or colour-glyph-as-SVG table is drawn with); the rest (GSUB, GPOS, GDEF, BASE, JSTF, MATH, the variation and AAT
 *  tables, 'meta', 'SVG ', 'DSIG', 'PCLT', a font editor's own…) is left out of the copy, along with any text in it. */
const SFNT_KEEP = new Set(["cmap", "glyf", "loca", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "prep", "gasp", "vhea", "vmtx", "CFF ", "VORG", "hdmx", "EBLC", "EBDT", "EBSC", "CBLC", "CBDT", "sbix", "COLR", "CPAL"]);
/** The top DICT operators that hold a name or a notice (string ids), and an FD's FontName. */
const NAME_OPS = new Set([0, 1, 2, 3, 4, 1200, 1221, 1222, 1238]);

/** A 'name' table holding only `label` (family, full, unique and PostScript name) and "Regular", Windows Unicode. */
function nameTable(label: string): Uint8Array {
  const recs: [number, string][] = [[1, label], [2, "Regular"], [3, label], [4, label], [6, label]];
  const strs = recs.map(([, s]) => { const b = new Uint8Array(s.length * 2); for (let k = 0; k < s.length; k++) { b[2 * k] = s.charCodeAt(k) >> 8; b[2 * k + 1] = s.charCodeAt(k) & 255; } return b; });
  const head = 6 + 12 * recs.length, out = new Uint8Array(head + strs.reduce((t, b) => t + b.length, 0)), dv = new DataView(out.buffer);
  dv.setUint16(0, 0); dv.setUint16(2, recs.length); dv.setUint16(4, head);
  let off = 0;
  recs.forEach(([id], k) => { const o = 6 + 12 * k; dv.setUint16(o, 3); dv.setUint16(o + 2, 1); dv.setUint16(o + 4, 0x409); dv.setUint16(o + 6, id); dv.setUint16(o + 8, strs[k].length); dv.setUint16(o + 10, off); out.set(strs[k], head + off); off += strs[k].length; });
  return out;
}
/** A CFF with its names gone (see the top) and every glyph name that isn't exactly standard renamed g1, g2…, with
 *  what was renamed; null when it can't be read. Every string nothing refers to is emptied (kept in place, so every
 *  other string id stays what it was). */
function cffNamed(b: Uint8Array, label: string): { bytes: Uint8Array; rename: Map<string, string> } | null {
  const c: Cff | null = readCff(b);
  if (!c) return null;
  c.names = c.names.map(() => latin1(label));
  const used = new Set<number>(); // the strings still referred to: glyph names (a name-keyed CFF's charset) and ROS
  if (!c.cid && Array.isArray(c.charset)) for (const sid of c.charset) used.add(sid);
  const ros = c.top.find((e) => e.op === 1230); if (ros) { used.add(ros.args[0]); used.add(ros.args[1]); }
  const drop = (entries: { op: number; args: number[] }[]) => entries.filter((e) => !NAME_OPS.has(e.op));
  c.top = drop(c.top) as Cff["top"];
  if (c.fds) for (const fd of c.fds) fd.dict = drop(fd.dict) as Cff["top"];
  for (let k = 0; k < c.strings.length; k++) if (!used.has(391 + k)) c.strings[k] = new Uint8Array(0);
  const names = !c.cid && Array.isArray(c.charset) ? (c.charset as number[]).filter((sid) => sid >= 391).map((sid) => fromLatin1(c.strings[sid - 391] ?? new Uint8Array(0))) : [];
  const rename = canonicalNames(names);
  if (!c.cid && Array.isArray(c.charset)) for (const sid of c.charset as number[]) if (sid >= 391) { const to = rename.get(fromLatin1(c.strings[sid - 391] ?? new Uint8Array(0))); if (to) c.strings[sid - 391] = latin1(to); }
  try { const out = writeCff(c); return readCff(out) ? { bytes: out, rename } : null; } catch { return null; }
}
/** A 'post' table whose glyph names that aren't exactly standard are renamed g1, g2… (format 2; any other format has
 *  none of its own), with what was renamed; null when it doesn't read. */
function postNamed(t: Uint8Array): { table: Uint8Array; rename: Map<string, string> } | null {
  if (t.length < 32) return null;
  const dv = new DataView(t.buffer, t.byteOffset, t.length);
  if (dv.getUint32(0) !== 0x00020000) return { table: t, rename: new Map() };
  if (t.length < 34) return null;
  const ng = dv.getUint16(32), idx: number[] = [], names: string[] = [];
  if (34 + 2 * ng > t.length) return null;
  for (let g = 0; g < ng; g++) idx.push(dv.getUint16(34 + 2 * g));
  for (let p = 34 + 2 * ng; p < t.length;) { const l = t[p]; if (p + 1 + l > t.length) return null; names.push(fromLatin1(t.subarray(p + 1, p + 1 + l))); p += 1 + l; }
  const used = [...new Set(idx.filter((i) => i >= 258).map((i) => i - 258))].sort((a, b) => a - b);
  if (used.some((i) => i >= names.length)) return null;
  const rename = canonicalNames(used.map((i) => names[i])), kept = used.map((i) => rename.get(names[i]) ?? names[i]), at = new Map(used.map((i, k) => [i, k]));
  const out = new Uint8Array(34 + 2 * ng + kept.reduce((n, s) => n + 1 + s.length, 0)), ov = new DataView(out.buffer);
  out.set(t.subarray(0, 32)); ov.setUint16(32, ng);
  idx.forEach((i, g) => ov.setUint16(34 + 2 * g, i < 258 ? i : 258 + at.get(i - 258)!));
  let p = 34 + 2 * ng; for (const s of kept) { out[p] = s.length; out.set(latin1(s), p + 1); p += 1 + s.length; } // (only the names glyphs use: nothing else is kept)
  return { table: out, rename };
}
/** Every font in the copy (a redaction's rebuilt file) called by a neutral name, its program's own names gone (see the
 *  top). Returns the fonts that can't stay (their program couldn't be read for it, or, not embedded, their name holds
 *  `words`), each with why. */
export function neutralFonts(doc: PDFDocument, words: (s: string) => boolean): Map<PDFDict, string> {
  const ctx = doc.context, deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o), out = new Map<PDFDict, string>();
  // each program once: what it's called now (null: it couldn't be done), and its glyphs that were renamed (g1, g2…).
  // Keyed by the program's own reference as the file had it (round 15): a program written again is assigned to that
  // same reference, so a second font that shares it finds it done, never a "new" program to rename again
  const done = new Map<PDFObject | string, string | null>(), renamed = new Map<PDFObject | string, Map<string, string>>();
  const keyOf = (ref: PDFObject | undefined, o: PDFObject) => (ref instanceof PDFRef ? ref.toString() : o);
  let n = 0;
  // a ToUnicode CMap written again from what it maps (fontscrub.ts's writer): no comments, no names or strings of its
  // own, an embedded CMap it builds on written into it. One that builds on a predefined CMap, or says nothing readable,
  // stays as it is (the sweep reads it).
  const cmaps = new Set<PDFObject | string>(); // (by reference too: one written again is assigned to it)
  const neutralToUnicode = (font: PDFDict) => {
    const ref = font.get(N("ToUnicode")), s = deref(ref);
    if (!(s instanceof PDFStream) || cmaps.has(keyOf(ref, s))) return;
    cmaps.add(keyOf(ref, s));
    const p = toUnicodeOf(ctx, s); // (an embedded base it builds on read in, as the scrub reads it)
    if (!p || !p.complete || !p.spaces.length || !p.map.size) return;
    const z = ctx.flateStream(toUnicodeFor(p.map, p.spaces, new Set(p.map.keys())));
    if (ref instanceof PDFRef) ctx.assign(ref, z); else font.set(N("ToUnicode"), ctx.register(z));
  };
  for (const font of fontCensus(doc).keys()) {
    const t0 = font.get(N("Subtype")) === N("Type0"), desc = t0 ? deref(font.lookupMaybe(N("DescendantFonts"), PDFArray)?.get(0)) : font;
    const fd = desc instanceof PDFDict ? deref(desc.get(N("FontDescriptor"))) : undefined;
    const key = fd instanceof PDFDict ? ["FontFile", "FontFile2", "FontFile3"].find((k) => fd.has(N(k))) : undefined;
    const name = (d: PDFObject | undefined, k: string) => { const v = d instanceof PDFDict ? deref(d.get(N(k))) : undefined; return v instanceof PDFName ? v.decodeText() : ""; };
    neutralToUnicode(font);
    if (t0 && !encodingCMap(ctx, font)) { out.set(font, "a font whose encoding CMap couldn't be written again"); continue; }
    if (t0 && desc instanceof PDFDict) { const why = collection(ctx, font, desc, !!key); if (why) { out.set(font, why); continue; } }
    if (!key || !(fd instanceof PDFDict)) { // not embedded (or a Type 3 font): its name picks the reader's stand-in, so it stays, unless it holds the words
      if (font.get(N("Subtype")) === N("Type3")) { if (fd instanceof PDFDict) { fd.delete(N("FontFamily")); if (fd.has(N("FontName"))) fd.set(N("FontName"), N(`F${++n}`)); } type3Named(ctx, font); continue; }
      if ([name(font, "BaseFont"), name(desc, "BaseFont"), name(fd, "FontName")].some((x) => x && words(x.replace(/^[A-Z]{6}\+/, "")))) out.set(font, "a font whose name holds the words");
      continue;
    }
    const stream = deref(fd.get(N(key))), prefix = /^([A-Z]{6}\+)/.exec(name(font, "BaseFont") || name(desc, "BaseFont"))?.[1] ?? "";
    const pk = stream ? keyOf(fd.get(N(key)), stream) : undefined;
    let label = pk !== undefined ? done.get(pk) : undefined;
    if (label === undefined && stream instanceof PDFStream) {
      label = `F${++n}`;
      const b = streamBytes(stream), sub = stream.dict.get(N("Subtype"));
      let bytes: Uint8Array | null = null, len1: number | undefined, lens: [number, number] | null = null;
      if (b && (key === "FontFile2" || sub === N("OpenType"))) {
        const sf = readSfnt(b);
        if (sf) {
          for (const t of [...sf.tables.keys()]) if (!SFNT_KEEP.has(t)) sf.tables.delete(t);
          sf.tables.set("name", nameTable(label));
          const os2 = sf.tables.get("OS/2"); if (os2 && os2.length >= 62) { const o = os2.slice(); o.set([32, 32, 32, 32], 58); sf.tables.set("OS/2", o); } // (achVendID: the maker's tag, four spaces)
          const cff = sf.tables.get("CFF "), post = sf.tables.get("post"); let ok = true;
          const rename = new Map<string, string>();
          if (cff) { const nc = cffNamed(cff, label); if (nc) { sf.tables.set("CFF ", nc.bytes); for (const [k, v] of nc.rename) rename.set(k, v); } else ok = false; }
          if (post) { const np = postNamed(post); if (np) { sf.tables.set("post", np.table); for (const [k, v] of np.rename) rename.set(k, v); } else ok = false; }
          if (sf.tables.has("CFF2") || (sf.flavor === 0x4f54544f && !cff)) ok = false; // (CFF2 isn't rebuilt here: the font can't stay)
          if (ok) { bytes = writeSfnt(sf); if (key === "FontFile2") len1 = bytes.length; renamed.set(pk!, rename); }
        }
      } else if (b && key === "FontFile3" && (sub === N("Type1C") || sub === N("CIDFontType0C"))) { const nc = cffNamed(b, label); if (nc) { bytes = nc.bytes; renamed.set(pk!, nc.rename); } }
      else if (b && key === "FontFile") { // a Type 1 font: read whole and written again (type1.ts), or it can't stay
        const l1 = stream.dict.lookup(N("Length1")), t1 = readType1(b, l1 instanceof PDFNumber ? l1.asNumber() : undefined);
        if (t1) {
          const rename = canonicalNames([...t1.chars.keys(), ...(t1.encoding === "standard" ? [] : t1.encoding.values())]), w = writeType1(t1, label, rename);
          bytes = w.bytes; len1 = w.len1; lens = [w.len2, w.len3]; renamed.set(pk!, rename);
        }
      }
      if (bytes) {
        const z = ctx.flateStream(bytes), d = ctx.obj({}) as PDFDict;
        for (const [k, v] of stream.dict.entries()) if (!["Length", "Filter", "DecodeParms", "Length1", "Length2", "Length3"].includes(k.decodeText())) d.set(k, v);
        for (const [k, v] of z.dict.entries()) if (k.decodeText() !== "Length") d.set(k, v);
        if (len1 !== undefined) d.set(N("Length1"), PDFNumber.of(len1)); else { const l = stream.dict.get(N("Length1")); if (l) d.set(N("Length1"), l); }
        if (lens) { d.set(N("Length2"), PDFNumber.of(lens[0])); d.set(N("Length3"), PDFNumber.of(lens[1])); }
        const ref = fd.get(N(key));
        if (ref instanceof PDFRef) ctx.assign(ref, PDFRawStream.of(d, z.contents)); else fd.set(N(key), ctx.register(PDFRawStream.of(d, z.contents)));
        done.set(pk!, label);
      } else { done.set(pk!, null); label = null; }
    }
    if (label === null || label === undefined) { out.set(font, "a font whose own name couldn't be taken out of it"); continue; }
    const tag = N(`${prefix}${label}`);
    font.set(N("BaseFont"), tag);
    if (desc instanceof PDFDict && desc !== font) desc.set(N("BaseFont"), tag);
    fd.set(N("FontName"), tag);
    fd.delete(N("FontFamily")); // (only a stand-in is picked by it, and this font is embedded)
    // its /Differences name the program's glyphs: renamed with them; any other name that isn't exactly standard is
    // renamed too (it names no glyph the program has, so it draws what it drew: nothing)
    if (!t0 && !differencesNamed(ctx, font, (pk !== undefined ? renamed.get(pk) : undefined) ?? new Map())) out.set(font, "a font whose glyph names couldn't be made standard");
  }
  return out;
}
/** A CID font's /CIDSystemInfo written again from the table of Adobe's public character collections (allow.ts
 *  COLLECTIONS), never copied (round 15: its strings can be anything its maker typed). An embedded font draws by its
 *  CIDs alone, so it gets Adobe-Identity-0, unless a reader would find its text through its collection (it has no
 *  ToUnicode, or its encoding is a predefined CMap of that collection) and the collection is a known one: then that
 *  one, from the table. A font that isn't embedded keeps a known collection (a reader picks its stand-in by it) and
 *  can't stay with any other: why, or null when it's written. */
function collection(ctx: PDFContext, font: PDFDict, cid: PDFDict, embedded: boolean): string | null {
  const c = cid.lookup(N("CIDSystemInfo")), str = (k: string) => { const v = c instanceof PDFDict ? c.lookup(N(k)) : undefined; return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : null; };
  const sup = c instanceof PDFDict ? c.lookup(N("Supplement")) : undefined, n = sup instanceof PDFNumber && Number.isFinite(sup.asNumber()) ? Math.max(0, Math.min(99, Math.round(sup.asNumber()))) : 0;
  const ord = str("Ordering"), known = str("Registry") === "Adobe" && ord !== null && COLLECTIONS.has(ord);
  const write = (o: string, s: number) => cid.set(N("CIDSystemInfo"), ctx.obj({ Registry: PDFString.of("Adobe"), Ordering: PDFString.of(o), Supplement: s }));
  if (embedded) {
    const enc = font.lookup(N("Encoding")), predefined = enc instanceof PDFName && !/^Identity-[HV]$/.test(enc.decodeText());
    if (known && ord !== "Identity" && (!font.has(N("ToUnicode")) || predefined)) write(ord!, n); else write("Identity", 0);
    return null;
  }
  if (!known) return "a font that isn't embedded and names a character collection that isn't one of Adobe's";
  write(ord!, n);
  return null;
}
/** The font's /Differences with glyph names renamed (`rename`, else g-names for any that aren't exactly standard), in
 *  an encoding dictionary of its own; a ToUnicode made from the old names when the font has none, so its text reads
 *  the same. False when it can't. */
function differencesNamed(ctx: PDFContext, font: PDFDict, rename: Map<string, string>): boolean {
  const enc = font.lookup(N("Encoding")), d = enc instanceof PDFDict ? enc : null, diff = d?.lookupMaybe(N("Differences"), PDFArray);
  if (!d || !diff) return true;
  const items = diff.asArray().map((x) => (x instanceof PDFRef ? ctx.lookup(x) : x)), names = items.filter((x): x is PDFName => x instanceof PDFName).map((x) => x.decodeText());
  const extra = canonicalNames(names.filter((nm) => !rename.has(nm) && !aglExact(nm)).map((nm) => `${nm}`)), taken = new Set([...rename.values()]);
  for (const [k, v] of extra) { let to = v, n = taken.size; while (taken.has(to)) to = `g${1000000 + ++n}`; taken.add(to); extra.set(k, to); }
  const to = (nm: string) => rename.get(nm) ?? extra.get(nm) ?? nm;
  if (!names.some((nm) => to(nm) !== nm)) return true;
  // the text the old names gave, kept in a ToUnicode of its own when the font has none
  if (!font.has(N("ToUnicode"))) {
    const map = new Map<number, string>();
    let code = 0;
    for (const x of items) { if (x instanceof PDFNumber) code = x.asNumber(); else if (x instanceof PDFName) { const u = glyphUnicode(x.decodeText()); if (u && to(x.decodeText()) !== x.decodeText()) map.set(code, u); code++; } }
    if (map.size) font.set(N("ToUnicode"), ctx.register(ctx.flateStream(toUnicodeFor(map, [{ len: 1, lo: 0, hi: 255 }], new Set(map.keys())))));
  }
  const nd = ctx.obj({}) as PDFDict;
  for (const [k, v] of d.entries()) if (k.decodeText() !== "Differences") nd.set(k, v);
  nd.set(N("Differences"), ctx.obj(items.map((x) => (x instanceof PDFName ? N(to(x.decodeText())) : x)) as never));
  font.set(N("Encoding"), ctx.register(nd));
  return true;
}
/** A Type0 font's embedded encoding CMap written again from what it maps (§9.7.5.4: its code space, CID ranges and
 *  writing mode, and a predefined CMap it builds on, by name): no comments, no name or strings of its own. A
 *  predefined one (a name) stays. False when it can't be (it builds on another embedded one, or doesn't read). */
function encodingCMap(ctx: PDFContext, font: PDFDict): boolean {
  const ref = font.get(N("Encoding")), s = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
  if (!(s instanceof PDFStream)) return true;
  const b = streamBytes(s), p = b ? parseCMap(b) : null;
  if (!p || (!p.spaces.length && !p.use) || s.dict.has(N("UseCMap")) || (p.use !== undefined && !/^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/.test(p.use))) return false;
  const hex = (v: number, len: number) => `<${v.toString(16).padStart(2 * len, "0")}>`, lenOf = (c: number) => p.spaces.find((x) => c >= x.lo && c <= x.hi)?.len ?? p.spaces[0]?.len ?? 2; // (no code space of its own: the predefined CMap it builds on has one, of two-byte codes)
  const lines = ["/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap", "/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> def", "/CMapName /F-Encoding def", "/CMapType 1 def", ...(p.vertical ? ["/WMode 1 def"] : []), ...(p.use ? [`/${p.use} usecmap`] : []),
    ...(p.spaces.length ? [`${p.spaces.length} begincodespacerange`, ...p.spaces.map((x) => `${hex(x.lo, x.len)} ${hex(x.hi, x.len)}`), "endcodespacerange"] : [])];
  for (let k = 0; k < p.cids.length; k += 100) { const chunk = p.cids.slice(k, k + 100); lines.push(`${chunk.length} begincidrange`, ...chunk.map((r) => `${hex(r.lo, lenOf(r.lo))} ${hex(r.hi, lenOf(r.lo))} ${r.cid}`), "endcidrange"); }
  lines.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end");
  const z = ctx.flateStream(latin1(lines.join("\n")), { Type: "CMap", CMapName: "F-Encoding", CIDSystemInfo: ctx.obj({ Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 }), ...(p.vertical ? { WMode: 1 } : {}) } as never);
  if (ref instanceof PDFRef) ctx.assign(ref, z); else font.set(N("Encoding"), ctx.register(z));
  return true;
}
/** A Type 3 font's glyphs renamed g1, g2… in its glyph procedures and its /Differences together (each name its maker
 *  gave can be a word), in dictionaries of its own; a ToUnicode from the old names when it has none. */
function type3Named(ctx: PDFContext, font: PDFDict) {
  const procs = font.lookupMaybe(N("CharProcs"), PDFDict), enc = font.lookupMaybe(N("Encoding"), PDFDict), diff = enc?.lookupMaybe(N("Differences"), PDFArray);
  if (!procs) return;
  const all = new Set<string>([...procs.keys().map((k) => k.decodeText()), ...(diff?.asArray().filter((x): x is PDFName => x instanceof PDFName).map((x) => x.decodeText()) ?? [])]);
  const rename = new Map<string, string>(); let n = 0;
  for (const nm of all) rename.set(nm, `g${++n}`);
  const np = ctx.obj({}) as PDFDict;
  for (const [k, v] of procs.entries()) np.set(N(rename.get(k.decodeText())!), v);
  font.set(N("CharProcs"), np);
  if (diff && enc) {
    if (!font.has(N("ToUnicode"))) {
      const map = new Map<number, string>(); let code = 0;
      for (const x of diff.asArray()) { if (x instanceof PDFNumber) code = x.asNumber(); else if (x instanceof PDFName) { const u = glyphUnicode(x.decodeText()); if (u) map.set(code, u); code++; } }
      if (map.size) font.set(N("ToUnicode"), ctx.register(ctx.flateStream(toUnicodeFor(map, [{ len: 1, lo: 0, hi: 255 }], new Set(map.keys())))));
    }
    const nd = ctx.obj({}) as PDFDict;
    for (const [k, v] of enc.entries()) if (k.decodeText() !== "Differences") nd.set(k, v);
    nd.set(N("Differences"), ctx.obj(diff.asArray().map((x) => (x instanceof PDFName ? N(rename.get(x.decodeText())!) : x)) as never));
    font.set(N("Encoding"), ctx.register(nd));
  }
}
