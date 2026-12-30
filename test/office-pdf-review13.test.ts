// Office → PDF: the thirteenth review of redaction. A: the last check sweeps every word searched for and every word
// taken out from under a box out of the whole file, in every form (sweep.ts): strings, names, keys, content read
// through its tokens, calculator functions, CMaps, XMP, fonts' own names, colour profiles' text and binary payloads
// byte for byte. B: a copy keeps less to sweep: calculator functions written from their tokens, every font called by
// a neutral name with its program's own names and undrawn tables gone, ToUnicode CMaps written from what they map,
// colour profiles' text emptied, inline pictures' dictionaries through an allow-list. 4–10: a hidden layer's content
// still sets what it sets; patterns, forms and Type 3 glyphs lose what a hidden layer paints; text that clips stays a
// clip; default colour spaces stay; a free-text comment in letters no standard font has is drawn by the system's
// fonts, never as "?"; slanted text markup is drawn on its own quadrilateral; a Text note stays upright on a turned
// page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCanvas } from "@napi-rs/canvas";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream, type PDFObject } from "@cantoo/pdf-lib";
import { getCodec, redact, setCodec, type RedactReport } from "../src/office/pdf/redact.ts";
import { verifyRedaction, withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader, type ReadImage } from "../src/office/pdf/pdfread.ts";
import { textPainter } from "../src/office/pdf/markup.ts";
import { readCff, readSfnt, writeCff, writeSfnt } from "../src/office/pdf/fontscrub.ts";
import { cff, trueType, type0, type1c, type1Program } from "./office-pdf-fonts.ts";
import { pdfjsPages, rawText, reopen } from "./office-pdf-helpers.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
const WORD = "Lovelace";
const UNRELATED: Rect = [5, 5, 20, 20]; // (a box over nothing)
const bytes = (s: string) => Array.from(s, (c) => c.charCodeAt(0) & 255);
const latin = (s: string) => Uint8Array.from(bytes(s));
const be32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const dec = (s: PDFObject | undefined) => decodePDFRawStream(s as PDFRawStream).decode();
const text = (b: Uint8Array) => String.fromCharCode(...b);
type Res = Record<string, unknown>;
async function pages(list: [string | Uint8Array, (doc: PDFDocument) => Res, number?][], more?: (doc: PDFDocument) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [content, res, rotate] of list) {
    const p = doc.addPage([612, 792]);
    p.node.set(N("Resources"), doc.context.obj(res(doc) as never));
    p.node.set(N("Contents"), doc.context.register(doc.context.flateStream(typeof content === "string" ? latin(content) : content)));
    if (rotate) p.node.set(N("Rotate"), PDFNumber.of(rotate));
  }
  more?.(doc);
  return doc.save();
}
const helv = (doc: PDFDocument) => doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
async function render(b: Uint8Array, page: number, o: { boxesOut?: boolean; turned?: boolean } = {}): Promise<ReadImage> {
  const r = await pdfjsReader.open(o.boxesOut ? await withoutBoxes(b) : b);
  try { return await r.render(page, { scale: 2, annotations: true, allLayers: false, turned: o.turned }); } finally { await r.close(); }
}
/** Pixels that differ by more than 24 in a channel, outside `skip` (the copy drawn without its boxes). */
async function diffPages(a: Uint8Array, b: Uint8Array, page: number, skip: Rect[] = [], turned = false): Promise<number> {
  const ia = await render(a, page, { turned }), ib = await render(b, page, { boxesOut: true, turned });
  if (ia.w !== ib.w || ia.h !== ib.h) return Infinity;
  const s = ia.scale, top = ia.view[3], out = (k: number) => { const x = (k / 4) % ia.w / s + ia.view[0], y = top - Math.floor(k / 4 / ia.w) / s; return !skip.some((r) => x >= r[0] - 2 && x <= r[0] + r[2] + 2 && y >= r[1] - 2 && y <= r[1] + r[3] + 2); };
  let n = 0; for (let k = 0; k < ia.rgba.length; k += 4) if (out(k) && Math.max(Math.abs(ia.rgba[k] - ib.rgba[k]), Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]), Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2])) > 24) n++;
  return n;
}
/** The colour at a point in user space of an unturned render. */
const at = (img: ReadImage, x: number, y: number) => { const px = Math.round((x - img.view[0]) * img.scale), py = Math.round((img.view[3] - y) * img.scale), k = (py * img.w + px) * 4; return [img.rgba[k], img.rgba[k + 1], img.rgba[k + 2]]; };
/** Whether a word is anywhere in the file, in any way it could be written: as itself, upper or lower case, as UTF-16
 *  either way round, in hex (every stream inflated). */
async function anywhere(b: Uint8Array, w: string): Promise<string[]> {
  const raw = await rawText(b), up = raw.toUpperCase(), out: string[] = [];
  for (const v of new Set([w, w.toUpperCase(), w.toLowerCase()])) {
    const be = Array.from(v, (c) => `\0${c}`).join(""), le = Array.from(v, (c) => `${c}\0`).join(""), hex = (s: string) => Array.from(s, (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("").toUpperCase();
    if (raw.includes(v)) out.push(`${v} as text`);
    if (raw.includes(be) || raw.includes(le)) out.push(`${v} as UTF-16`);
    if (up.includes(hex(v)) || up.includes(hex(be))) out.push(`${v} in hex`);
  }
  return out;
}
/** Everything the check said: about the file and about each page. */
const said = (v: { file: string[]; pages: Map<number, string[]> }) => [...v.file, ...[...v.pages.values()].flat()].join(" | ");
const check = (b: Uint8Array, strings = [WORD]) => verifyRedaction(b, { marks: new Map(), terms: [], strings, reader: pdfjsReader });

// ── what carries words: the fixtures ─────────────────────
/** A small version 2 RGB display profile: its description and copyright as given, a D50 white point, primaries and
 *  1.8 gamma curves. */
function icc(desc: string, cprt: string): Uint8Array {
  const s15 = (x: number) => be32(Math.round(x * 65536) >>> 0), xyz = (x: number, y: number, z: number) => [...bytes("XYZ "), 0, 0, 0, 0, ...s15(x), ...s15(y), ...s15(z)];
  const curv = [...bytes("curv"), 0, 0, 0, 0, ...be32(1), 0x01, 0xcd, 0, 0];
  const els: [string, number[]][] = [
    ["desc", [...bytes("desc"), 0, 0, 0, 0, ...be32(desc.length + 1), ...bytes(desc), 0, ...be32(0), ...be32(0), 0, 0, 0, ...new Array(67).fill(0)]],
    ["cprt", [...bytes("text"), 0, 0, 0, 0, ...bytes(cprt), 0]],
    ["wtpt", xyz(0.9642, 1, 0.8249)], ["rXYZ", xyz(0.4361, 0.2225, 0.0139)], ["gXYZ", xyz(0.3851, 0.7169, 0.0971)], ["bXYZ", xyz(0.1431, 0.0606, 0.7141)],
    ["rTRC", curv], ["gTRC", curv], ["bTRC", curv],
  ];
  let pos = 132 + 12 * els.length;
  const table: number[] = [], data: number[] = [];
  for (const [sig, el] of els) { while (pos % 4) { data.push(0); pos++; } table.push(...bytes(sig), ...be32(pos), ...be32(el.length)); data.push(...el); pos += el.length; }
  const head = new Array(128).fill(0);
  head.splice(8, 4, 2, 0x10, 0, 0); head.splice(12, 4, ...bytes("mntr")); head.splice(16, 4, ...bytes("RGB ")); head.splice(20, 4, ...bytes("XYZ ")); head.splice(36, 4, ...bytes("acsp")); head.splice(68, 12, ...s15(0.9642), ...s15(1), ...s15(0.8249));
  const out = Uint8Array.from([...head, ...be32(els.length), ...table, ...data]);
  out.set(be32(out.length), 0);
  return out;
}
/** An OpenType 'name' table: [platform, encoding, language, name id, text]. */
function nameTable(recs: [number, number, number, number, string][]): Uint8Array {
  const strs = recs.map(([p, , , , s]) => (p === 3 || p === 0 ? Array.from(s).flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255]) : bytes(s)));
  const head = 6 + 12 * recs.length, out: number[] = [0, 0, recs.length >> 8, recs.length & 255, head >> 8, head & 255];
  let off = 0;
  recs.forEach(([p, e, l, id], k) => { out.push(p >> 8, p & 255, e >> 8, e & 255, l >> 8, l & 255, id >> 8, id & 255, strs[k].length >> 8, strs[k].length & 255, off >> 8, off & 255); off += strs[k].length; });
  return Uint8Array.from([...out, ...strs.flat()]);
}
/** A TrueType font (glyph rectangles, fonts.ts) whose own names, a layout table and its maker's tag say the word. */
function wordyTrueType(chars: string[]): Uint8Array {
  const sf = readSfnt(trueType(chars))!;
  sf.tables.set("name", nameTable([[3, 1, 0x409, 1, `${WORD} Sans`], [3, 1, 0x409, 4, `${WORD} Sans Regular`], [1, 0, 0, 1, `${WORD} Sans`], [3, 1, 0x409, 0, `Copyright ${WORD} Foundry`]]));
  sf.tables.set("GSUB", Uint8Array.from([0, 1, 0, 0, ...bytes(`${WORD} layout`)])); // (a table no reader draws a PDF's glyphs with)
  const os2 = new Uint8Array(78); os2.set(bytes("LOVE"), 58); sf.tables.set("OS/2", os2);
  return writeSfnt(sf);
}
/** A CFF (fonts.ts) whose Name INDEX and a Notice in its top DICT say the word. */
function wordyCff(names: string[]): Uint8Array {
  const c = readCff(cff(names))!;
  c.names = [latin(`${WORD}-CFF`)];
  c.strings.push(latin(`Copyright ${WORD} Foundry`));
  const sid = 391 + c.strings.length - 1;
  c.top.push({ op: 1, args: [sid], raw: Uint8Array.of(29, ...be32(sid), 1) });
  return writeCff(c);
}
/** A Type 1 program (fonts.ts) naming the word in its cleartext (comments, FontInfo, FontName) and, with `glyph`, a
 *  glyph of that name in its private part; `priv`: more tokens in its private dictionary. */
const type1 = (glyph = "B", o: { name?: string; clean?: boolean; priv?: string } = {}) => type1Program(["A", glyph], o.clean
  ? { fontName: o.name ?? "Fxxxxxxx-Regular", priv: o.priv }
  : { fontName: `${WORD}-Regular`, comments: [`%Title: ${WORD} Regular`, `Copyright: ${WORD} Foundry`], info: [`/Notice (Copyright ${WORD}) readonly def`, `/FullName (${WORD} Regular) readonly def`, `/FamilyName (${WORD}) readonly def`, `/Weight (${WORD}) readonly def`], priv: o.priv });
const type1Font = (doc: PDFDocument, prog = type1(), name = WORD) => {
  const ctx = doc.context, file = ctx.register(ctx.flateStream(prog.bytes, { Length1: prog.len1, Length2: prog.len2, Length3: prog.len3 } as never));
  return ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: N(`${name}-Regular`), FirstChar: 65, LastChar: 65, Widths: [600], Encoding: "WinAnsiEncoding", FontDescriptor: ctx.obj({ Type: "FontDescriptor", FontName: N(`${name}-Regular`), FontFamily: PDFString.of(name), Flags: 32, FontBBox: [0, 0, 1000, 1000], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile: file }) }));
};
/** A ToUnicode CMap for codes 1… of `chars`, with comments and a name of its own that say the word. */
const wordyToUnicode = (doc: PDFDocument, chars: string[]) => doc.context.register(doc.context.flateStream([
  "%!PS-Adobe-3.0 Resource-CMap", `%%Title: (${WORD}-UCS)`, `% made for ${WORD}`, "/CIDInit /ProcSet findresource begin 12 dict begin begincmap", `/CMapName /${WORD}-UCS def /CMapType 2 def`,
  "1 begincodespacerange <0000> <FFFF> endcodespacerange", `${chars.length} beginbfchar`, ...chars.map((c, k) => `<${(k + 1).toString(16).padStart(4, "0")}> <${c.charCodeAt(0).toString(16).padStart(4, "0")}>`), "endbfchar",
  "endcmap CMapName currentdict /CMap defineresource pop end end"].join("\n"), { CMapName: N(`${WORD}-UCS`) } as never));
/** A shading whose colours come from a PostScript calculator function with a comment that says the word. */
const calcShading = (doc: PDFDocument) => {
  const ctx = doc.context, fn = ctx.register(ctx.flateStream(`{ % ${WORD} wrote this\n dup 0.5 mul exch 1 exch sub 0 }`, { FunctionType: 4, Domain: [0, 1], Range: [0, 1, 0, 1, 0, 1] } as never));
  return ctx.obj({ ShadingType: 2, ColorSpace: "DeviceRGB", Coords: [100, 0, 300, 0], Function: fn, Extend: [true, true] });
};
const INLINE = `q 20 0 0 20 400 100 cm BI /W 2 /H 1 /BPC 8 /CS /G /${WORD} (${WORD}) /DP << /Predictor 1 /${WORD} 2 >> ID \x80\x40 EI Q`;

// ── A + B: one page with the word in everything that can carry it ──
async function wordy(): Promise<Uint8Array> {
  return pages([[
    `BT /F1 24 Tf 50 700 Td (${WORD}) Tj ET BT /F0 20 Tf 50 600 Td <00010002> Tj ET BT /F2 20 Tf 300 600 Td <0102> Tj ET BT /F3 20 Tf 50 550 Td (A) Tj ET q 100 450 200 60 re W n /Sh0 sh Q ${INLINE} 0.2 0.4 0.8 rg 400 400 50 50 re f`,
    (doc) => {
      const ctx = doc.context, t0 = type0(doc, [..."SK"], `${WORD}-Sans`, wordyTrueType([..."SK"]));
      (ctx.lookup(t0) as PDFDict).set(N("ToUnicode"), wordyToUnicode(doc, [..."SK"]));
      const profile = ctx.register(ctx.flateStream(icc(`${WORD} display`, `Copyright ${WORD}`), { N: 3, Alternate: "DeviceRGB" } as never));
      return { Font: ctx.obj({ F1: helv(doc), F0: t0, F2: type1c(doc, ["S", "K"], `${WORD}-CFF`, wordyCff(["S", "K"])), F3: type1Font(doc) }), Shading: ctx.obj({ Sh0: calcShading(doc) }), ColorSpace: ctx.obj({ DefaultRGB: ctx.obj([N("ICCBased"), profile]) }) };
    },
  ]]);
}
const BOX: Rect = [45, 690, 120, 34];
let made: Promise<{ src: Uint8Array; bytes: Uint8Array; report: RedactReport }> | null = null;
const wordyRedacted = () => (made ??= (async () => { const src = await wordy(); const r = await redact(src, [{ page: 0, rects: [BOX] }]); return { src, ...r }; })());

test("R13-A the word taken out from under a box is nowhere else in the copy, in any form; nothing had to become a picture for it, and the page draws as before", async () => {
  const { src, bytes, report } = await wordyRedacted();
  assert.deepEqual(report.pictures, [], "every place that carried it was cleaned, so no page needed to be a picture");
  assert.deepEqual(await anywhere(bytes, WORD), [], "not as text, UTF-16 or hex, in any stream or the file");
  assert.equal(said(await check(bytes)), "", "and the sweep finds nothing");
  assert.equal(await diffPages(src, bytes, 0, [BOX]), 0, "every font, the shading, the picture and the profile draw as they did");
});

test("R13-A the sweep finds the word wherever it is: names (#xx too), keys, strings, a calculator's comment, a CMap, a font's own names (sfnt, CFF, Type 1 cleartext and its encrypted part), an inline picture, XMP, a colour profile, binary payloads, a comment in content", async () => {
  const one = async (what: string, more: (doc: PDFDocument) => Res, content = "0 g 10 10 5 5 re f", extra?: (doc: PDFDocument) => void) => said(await check(await pages([[content, more]], extra)));
  // names and keys, a #xx escape decoded; a string in hex
  const named = await pages([["", () => ({})]], (doc) => { doc.getPage(0).node.set(N("Tabs"), N(`${WORD}XX`)); doc.setSubject(`Notes on Ada ${WORD}`); (doc.getInfoDict()).set(N(`${WORD}Key`), PDFString.of("x")); });
  const escaped = new Uint8Array(named); const at0 = text(escaped).indexOf(`/${WORD}XX`); escaped.set(latin("/Love#6Cace"), at0); // (the same length: the cross-reference still holds)
  const v1 = said(await check(escaped, [WORD, `${WORD}Key`]));
  assert.match(v1, /the name \/Lovelace/, "a name, its #6C read as l");
  assert.match(v1, /the key \/LovelaceKey/);
  assert.match(v1, /a string under \/Subject/);
  assert.match(await one("calculator", (doc) => ({ Shading: doc.context.obj({ Sh0: calcShading(doc) }) }), "q 0 0 10 10 re W n /Sh0 sh Q"), /a function's program/);
  assert.match(await one("cmap", (doc) => { const f = type0(doc, [..."SK"]); (doc.context.lookup(f) as PDFDict).set(N("ToUnicode"), wordyToUnicode(doc, [..."SK"])); return { Font: doc.context.obj({ F0: f }) }; }, "BT /F0 20 Tf 50 600 Td <0001> Tj ET"), /a CMap/);
  assert.match(await one("sfnt", (doc) => ({ Font: doc.context.obj({ F0: type0(doc, [..."SK"], "TTX", wordyTrueType([..."SK"])) }) }), "BT /F0 20 Tf 50 600 Td <0001> Tj ET"), /a font program's own names/);
  assert.match(await one("cff", (doc) => ({ Font: doc.context.obj({ F0: type1c(doc, ["S", "K"], "CFFX", wordyCff(["S", "K"])) }) }), "BT /F0 20 Tf 50 600 Td <01> Tj ET"), /a font program's own names/);
  assert.match(await one("type1", (doc) => ({ Font: doc.context.obj({ F0: type1Font(doc) }) }), "BT /F0 20 Tf 50 600 Td (A) Tj ET"), /a font program's own names/);
  // a Type 1 font whose cleartext names nothing, but one of whose glyphs (in the encrypted part) is named with it; and
  // one whose private part holds it in a hex string and in a literal string with an octal escape (round 14, #4)
  const priv = await one("type1 private", (doc) => ({ Font: doc.context.obj({ F0: type1Font(doc, type1(`A.${WORD}`, { clean: true }), "Fxxxxxxx") }) }), "BT /F0 20 Tf 50 600 Td (A) Tj ET");
  assert.match(priv, /a font program's own names/, "its private part decrypted and read: a glyph called A.Lovelace is no standard name (#5)");
  for (const tok of [`/Notice <${Buffer.from(WORD).toString("hex")}> def`, `/Notice (\\114ovelace) def`]) assert.match(await one("type1 strings", (doc) => ({ Font: doc.context.obj({ F0: type1Font(doc, type1("B", { clean: true, priv: tok }), "Fxxxxxxx") }) }), "BT /F0 20 Tf 50 600 Td (A) Tj ET"), /a font program's own names/, tok);
  assert.match(await one("inline", () => ({}), INLINE), /an inline picture's dictionary/);
  assert.match(await one("comment", () => ({}), `0 g 10 10 5 5 re f % ${WORD}\n`), /a comment in content/);
  assert.match(await one("xmp", () => ({}), undefined, (doc) => doc.catalog.set(N("Metadata"), doc.context.register(doc.context.stream(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description><dc:creator>Ada ${WORD}</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>`, { Type: "Metadata", Subtype: "XML" } as never)))), /XMP/);
  assert.match(await one("icc", (doc) => ({ ColorSpace: doc.context.obj({ CS0: doc.context.obj([N("ICCBased"), doc.context.register(doc.context.flateStream(icc(`${WORD} display`, "Copyright nobody"), { N: 3 } as never))]) }) }), "/CS0 cs 0.5 0.5 0.5 sc 0 0 10 10 re f"), /a colour profile's text/);
  // binary payloads, byte for byte: UTF-16LE in an attached file, upper case in a font's glyph data, a JPEG's comment
  const le = Uint8Array.from(Array.from(`notes by ${WORD}`).flatMap((c) => [c.charCodeAt(0), 0]));
  assert.match(await one("file", () => ({}), undefined, (doc) => doc.catalog.set(N("Stuff"), doc.context.register(doc.context.flateStream(le, { Type: "EmbeddedFile" } as never)))), /a stream/);
  const glyfWord = (() => { const sf = readSfnt(trueType([..."SK"]))!, g = sf.tables.get("glyf")!; sf.tables.set("glyf", Uint8Array.from([...g, ...bytes(WORD.toUpperCase())])); return writeSfnt(sf); })();
  assert.match(await one("glyf", (doc) => ({ Font: doc.context.obj({ F0: type0(doc, [..."SK"], "TTY", glyfWord) }) }), "BT /F0 20 Tf 50 600 Td <0001> Tj ET"), /a font program's bytes/);
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xfe, 0, 2 + WORD.length, ...bytes(WORD), 0xff, 0xd9]);
  assert.match(await one("jpeg", (doc) => ({ XObject: doc.context.obj({ Im0: doc.context.register(doc.context.stream(jpeg, { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8, Filter: "DCTDecode" } as never)) }) }), "q 10 0 0 10 0 0 cm /Im0 Do Q"), /a picture's bytes/);
  // where it's only something a page draws with, that page fails (and is drawn as a picture); anywhere else, the file
  const v2 = await check(await pages([["BT /F0 20 Tf 50 600 Td <0001> Tj ET", (doc) => ({ Font: doc.context.obj({ F0: type0(doc, [..."SK"], "TTX", wordyTrueType([..."SK"])) }) })]]));
  assert.match((v2.pages.get(0) ?? []).join(" "), /something it's drawn with still holds the words/);
});

test("R13-A no false finds: the formats' own words (table tags, profile signatures and types, PostScript, CMap and XMP vocabulary) are never the document's; pixels are colours only in a picture this code wrote (round 14)", async () => {
  const vocabulary = ["glyf", "head", "hhea", "hmtx", "loca", "maxp", "cmap", "post", "name", "desc", "text", "curv", "mntr", "acsp", "begin", "known", "dict", "readonly", "currentfile", "eexec", "Private", "begincmap", "defineresource", "Description", "xmpmeta"];
  const pixels = Uint8Array.from([...bytes(WORD), ...bytes(WORD), 0, 0, 0, 0, 0, 0, 0, 0]); // (a 4 × 2 RGB picture whose samples spell it)
  const clean = await pages([["BT /F0 20 Tf 50 600 Td <0001> Tj ET BT /F3 20 Tf 50 550 Td (A) Tj ET /CS0 cs 0.5 0.5 0.5 sc 0 0 10 10 re f q 40 0 0 20 300 300 cm /Im0 Do Q", (doc) => {
    const ctx = doc.context;
    return {
      Font: ctx.obj({ F0: type0(doc, [..."SK"]), F3: type1Font(doc, type1("B", { clean: true }), "Fxxxxxxx") }),
      ColorSpace: ctx.obj({ CS0: ctx.obj([N("ICCBased"), ctx.register(ctx.flateStream(icc("sRGB", "none"), { N: 3 } as never))]) }),
      XObject: ctx.obj({ Im0: ctx.register(ctx.flateStream(pixels, { Type: "XObject", Subtype: "Image", Width: 4, Height: 2, ColorSpace: "DeviceRGB", BitsPerComponent: 8 } as never)) }),
    };
  }]], (doc) => doc.catalog.set(N("Metadata"), doc.context.register(doc.context.stream(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description><dc:format>application/pdf</dc:format></rdf:Description></rdf:RDF></x:xmpmeta>`, { Type: "Metadata", Subtype: "XML" } as never))));
  const v = said(await check(clean, vocabulary));
  assert.doesNotMatch(v, /still holds the words|still in the file/, v);
  // round 14: a picture this code didn't write is searched like anything else, its samples too; one it wrote isn't
  assert.match(said(await check(clean, [WORD])), /a picture's bytes/);
  const boxed = await pages([[`BT /F1 20 Tf 50 700 Td (${WORD}) Tj ET q 40 0 0 20 300 300 cm /Im0 Do Q`, (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }), XObject: doc.context.obj({ Im0: doc.context.register(doc.context.flateStream(pixels, { Type: "XObject", Subtype: "Image", Width: 4, Height: 2, ColorSpace: "DeviceRGB", BitsPerComponent: 8 } as never)) }) })]]);
  const r = await redact(boxed, [{ page: 0, rects: [[45, 690, 110, 34]] }]);
  assert.deepEqual(r.report.pictures, [], "the copy's picture is one this code wrote from its samples: the sweep knows it by its fingerprint");
  assert.match(said(await check(r.bytes)), /a picture's bytes/, "and only by that: the same samples, checked without knowing who wrote them, are found");
});

// ── B: what a copy keeps ─────────────────────────────────
test("R13-B a calculator function is written from its tokens; every font is called F1, F2… (its subset prefix kept) on the font, its descendant and descriptor; the programs' own names go (TrueType 'name' records, CFF Name INDEX and Notice, Type 1 cleartext), with the tables no reader draws with and the maker's tag", async () => {
  const { bytes } = await wordyRedacted(), doc = await reopen(bytes), ctx = doc.context, deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const res = doc.getPage(0).node.Resources()!;
  // the calculator
  const sh = deref(res.lookup(N("Shading"), PDFDict).entries()[0][1]) as PDFDict, fn = deref(sh.get(N("Function")));
  assert.equal(text(dec(fn)), "{ dup 0.5 mul exch 1 exch sub 0 }");
  // the fonts
  const fonts = res.lookup(N("Font"), PDFDict).entries().map(([, v]) => deref(v) as PDFDict);
  assert.equal(fonts.length, 4);
  const programs: Record<string, Uint8Array> = {};
  for (const f of fonts) {
    const base = (f.get(N("BaseFont")) as PDFName).decodeText();
    if (base === "Helvetica") continue; // (a standard font not embedded keeps its name: a reader picks its stand-in by it)
    assert.match(base, /^([A-Z]{6}\+)?F\d+$/, `font ${base}`);
    const desc = f.get(N("Subtype")) === N("Type0") ? deref(f.lookup(N("DescendantFonts"), PDFArray).get(0)) as PDFDict : f;
    assert.equal((desc.get(N("BaseFont")) as PDFName).decodeText(), base, "the descendant too");
    const fd = desc.lookup(N("FontDescriptor"), PDFDict);
    assert.equal((fd.get(N("FontName")) as PDFName).decodeText(), base, "and the descriptor");
    assert.ok(!fd.has(N("FontFamily")));
    for (const k of ["FontFile", "FontFile2", "FontFile3"]) if (fd.has(N(k))) { programs[k] = dec(fd.get(N(k)) ? deref(fd.get(N(k))) : undefined); if (k === "FontFile") programs.len1 = Uint8Array.of(...be32((deref(fd.get(N(k))) as PDFStream).dict.lookup(N("Length1"), PDFNumber).asNumber())); }
    if (base.startsWith("AAAAAA+") || base.startsWith("BBBBBB+")) assert.ok(/^[A-Z]{6}\+/.test(base), "the subset prefix stays");
  }
  const sf = readSfnt(programs.FontFile2)!;
  assert.deepEqual([...sf.tables.keys()].filter((t) => !["cmap", "glyf", "loca", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post"].includes(t)), [], "GSUB left out");
  const name = sf.tables.get("name")!, strs: string[] = [];
  for (let k = 0, n = (name[2] << 8) | name[3], st = (name[4] << 8) | name[5]; k < n; k++) { const o = 6 + 12 * k, len = (name[o + 8] << 8) | name[o + 9], off = (name[o + 10] << 8) | name[o + 11]; const s = name.subarray(st + off, st + off + len); let t = ""; for (let i = 0; i < s.length; i += 2) t += String.fromCharCode((s[i] << 8) | s[i + 1]); strs.push(t); }
  assert.ok(strs.every((s) => /^F\d+$/.test(s) || s === "Regular"), strs.join(", "));
  assert.equal(text(sf.tables.get("OS/2")!.subarray(58, 62)), "    ", "the maker's tag is blank");
  const c = readCff(programs.FontFile3)!;
  assert.match(text(c.names[0]), /^F\d+$/);
  assert.ok(!c.top.some((e) => e.op === 1), "no Notice");
  const len1 = ((programs.len1[0] << 24) | (programs.len1[1] << 16) | (programs.len1[2] << 8) | programs.len1[3]) >>> 0, clear = text(programs.FontFile.subarray(0, len1));
  assert.match(clear, /^%!PS-AdobeFont-1\.0: F\d+ 001\.000\n/);
  assert.match(clear, /\/FontName \/F\d+ def/);
  assert.ok(!clear.includes("FontInfo") && !clear.includes(WORD) && !/\n\s*%/.test(clear), "written again by this code (round 14): no FontInfo, no word, no comment");
  assert.ok(clear.endsWith("currentfile eexec\n"), "Length1 ends the cleartext");
});

test("R13-B a ToUnicode CMap is written from what it maps; a colour profile keeps its colours and loses its text; an inline picture is written again from its samples (round 14: W, H, BPC, CS and its samples in hex)", async () => {
  const { bytes } = await wordyRedacted(), doc = await reopen(bytes), ctx = doc.context, deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const res = doc.getPage(0).node.Resources()!, fonts = res.lookup(N("Font"), PDFDict).entries().map(([, v]) => deref(v) as PDFDict);
  const t0 = fonts.find((f) => f.get(N("Subtype")) === N("Type0"))!, tu = text(dec(deref(t0.get(N("ToUnicode")))));
  assert.ok(!tu.includes("%") && !tu.includes(WORD), "no comment and no name of its own");
  assert.match(tu, /<0001> <0053>/, "what it maps stays");
  // the profile, still the page's default RGB
  const cs = res.lookup(N("ColorSpace"), PDFDict).lookup(N("DefaultRGB"), PDFArray), p = dec(deref(cs.get(1)));
  assert.equal(text(p.subarray(36, 40)), "acsp");
  assert.ok(!text(p).includes(WORD), "its description and copyright are empty");
  assert.deepEqual(Array.from(p.subarray(84, 100)), new Array(16).fill(0), "its ID isn't worked out any more");
  const tags = new Map<string, string>(); for (let k = 0, n = (p[128] << 24) | (p[129] << 16) | (p[130] << 8) | p[131]; k < n; k++) { const o = 132 + 12 * k, off = (p[o + 4] << 24) | (p[o + 5] << 16) | (p[o + 6] << 8) | p[o + 7]; tags.set(text(p.subarray(o, o + 4)), text(p.subarray(off, off + 4))); }
  assert.deepEqual([...tags.keys()].sort(), ["bTRC", "bXYZ", "cprt", "desc", "gTRC", "gXYZ", "rTRC", "rXYZ", "wtpt"], "every element is still there");
  // the inline picture
  const content = text(dec(deref((doc.getPage(0).node.lookup(N("Contents"), PDFArray)).get(0)))), bi = /BI (.*?) ID /.exec(content)![1];
  assert.ok(!bi.includes(WORD));
  for (const k of bi.match(/\/[A-Za-z]+(?= )/g) ?? []) assert.ok(["/W", "/H", "/BPC", "/CS", "/DP", "/Predictor", "/G", "/R0", "/F", "/D", "/IM", "/I", "/Intent"].includes(k) || /^\/R\d+$/.test(k), `${k} in ${bi}`);
  assert.equal(bi, "/W 2 /H 1 /BPC 8 /CS /G /F /AHx", "its own drawing keys, and its samples as hex: no decode parameters, nothing of the source's");
  assert.match(content, /\/F \/AHx ID 8040>\nEI/, "exactly its two samples");
  // a filter no reader has: written again as the second reader draws it (round 14), nothing of its dictionary kept
  const odd = await pages([[`q 20 0 0 20 400 100 cm BI /W 1 /H 1 /BPC 8 /CS /G /F /${WORD}Decode ID \x80 EI Q 0 g 300 300 10 10 re f`, () => ({})]]);
  const r = await redact(odd, [{ page: 0, rects: [UNRELATED] }]), oc = text(dec((await reopen(r.bytes)).getPage(0).node.lookup(N("Contents"), PDFArray).lookup(0)));
  assert.ok(!oc.includes(WORD) && /BI \/W 1 \/H 1 \/CS \/G \/BPC 8 \/F \/AHx ID [0-9a-f]{2}>/.test(oc), oc);
});

// ── 4: a hidden layer's content still sets what it sets ──
const layer = (doc: PDFDocument) => { const ctx = doc.context, ocg = ctx.register(ctx.obj({ Type: "OCG", Name: PDFString.of("Notes") })); doc.catalog.set(N("OCProperties"), ctx.obj({ OCGs: [ocg], D: ctx.obj({ OFF: [ocg] }) })); return ocg; };
test("R13-4 content a hidden layer holds paints nothing but keeps what it sets (§8.11.3.1): its colour, its cm, its clip and how far its text moves the next run stay, so the page draws as pdf.js draws the original", async () => {
  let ocg: PDFRef | null = null;
  const src = await pages([["/OC /L1 BDC 0 0 1 rg 2 0 0 1 0 0 cm 50 300 100 200 re W n 1 0 0 rg 0 0 300 300 re f EMC 60 350 100 100 re f BT /F1 18 Tf 50 200 Td /OC /L1 BDC (Hidden words ) Tj EMC (Shown) Tj ET",
    (doc) => { ocg = layer(doc); return { Font: doc.context.obj({ F1: helv(doc) }), Properties: doc.context.obj({ L1: ocg }) }; }]]);
  const { bytes, report } = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 0, [UNRELATED]), 0, "the blue rectangle, doubled and clipped, and Shown where it was");
  assert.ok(!(await pdfjsPages(bytes))[0].text.includes("Hidden"));
  assert.deepEqual(await anywhere(bytes, "Hidden"), []);
});

// ── 5: patterns, forms and Type 3 glyphs lose what a hidden layer paints ──
test("R13-5 a hidden layer inside a tiling pattern, a form and a Type 3 glyph: what it paints goes before the content is written again, so nothing hidden shows and its words are gone", async () => {
  const src = await pages([["/Pattern cs /P0 scn 50 500 200 200 re f q 1 0 0 1 300 100 cm /Fm Do Q BT /T3 20 Tf 300 300 Td <01> Tj ET", (doc) => {
    const ctx = doc.context, ocg = layer(doc), props = ctx.obj({ L1: ocg }), h = helv(doc);
    const pat = ctx.register(ctx.flateStream(`0 0.6 0 rg 0 0 20 20 re f /OC /L1 BDC 1 0 0 rg 20 20 20 20 re f BT /F1 6 Tf 1 30 Td (${WORD}) Tj ET EMC`, { Type: "Pattern", PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 40, 40], XStep: 40, YStep: 40, Resources: ctx.obj({ Properties: props, Font: ctx.obj({ F1: h }) }) } as never));
    const fm = ctx.register(ctx.flateStream(`0 0 1 rg 0 0 50 50 re f /OC /L1 BDC 1 0 0 rg 50 0 50 50 re f BT /F1 10 Tf 0 60 Td (${WORD}) Tj ET EMC`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 100], Resources: ctx.obj({ Properties: props, Font: ctx.obj({ F1: h }) }) } as never));
    const proc = ctx.register(ctx.flateStream("1000 0 d0 0 0 300 300 re f /OC /L1 BDC 300 300 300 300 re f EMC"));
    const t3 = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type3", FontBBox: [0, 0, 1000, 1000], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], FirstChar: 1, LastChar: 1, Widths: [1000], Encoding: ctx.obj({ Type: "Encoding", Differences: [1, N("a")] }), CharProcs: ctx.obj({ a: proc }), Resources: ctx.obj({ Properties: props }) }));
    return { Pattern: ctx.obj({ P0: pat }), XObject: ctx.obj({ Fm: fm }), Font: ctx.obj({ T3: t3 }) };
  }]]);
  const { bytes, report } = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 0, [UNRELATED]), 0, "no red square in the pattern or the form, no second square in the glyph");
  assert.deepEqual(await anywhere(bytes, WORD), []);
});

// ── 6: text that clips stays a clip ──────────────────────
const CLIP = "BT /F1 60 Tf 7 Tr 50 500 Td (CLIP) Tj ET 0 0 1 rg 0 400 612 300 re f";
const blue = (img: ReadImage) => { let n = 0; for (let k = 0; k < img.rgba.length; k += 4) if (img.rgba[k + 2] > 200 && img.rgba[k] < 80) n++; return n; };
test("R13-6 text in render mode 7 is a clip, not hidden text: kept, the page draws as before; under a box, the page is a picture whose letters still clip what follows", async () => {
  const src = await pages([[CLIP, (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]]);
  const kept = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
  assert.deepEqual(kept.report.pictures, []);
  assert.equal(await diffPages(src, kept.bytes, 0, [UNRELATED]), 0, "blue letters, not a blue band");
  const box: Rect = [45, 490, 48, 70]; // (over the C)
  const cut = await redact(src, [{ page: 0, rects: [box] }]);
  assert.match(cut.report.pictures.find((p) => p.page === 0)?.why.join(" ") ?? "", /text that sets a clip/);
  const before = await render(src, 0), after = await render(cut.bytes, 0, { boxesOut: true });
  const outside = (img: ReadImage) => { const c = new Uint8Array(img.rgba); for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) { const ux = x / img.scale + img.view[0], uy = img.view[3] - y / img.scale; if (ux >= box[0] - 2 && ux <= box[0] + box[2] + 2 && uy >= box[1] - 2 && uy <= box[1] + box[3] + 2) c.fill(255, (y * img.w + x) * 4, (y * img.w + x) * 4 + 4); } return { ...img, rgba: c }; };
  const b0 = blue(outside(before)), b1 = blue(outside(after));
  assert.ok(b0 > 1000 && Math.abs(b1 - b0) < b0 * 0.05, `the letters L, I and P still clip the band (${b1} blue pixels, ${b0} before)`);
  assert.ok(!(await pdfjsPages(cut.bytes))[0].text.includes("LIP"));
});

// ── 7: default colour spaces stay ────────────────────────
test("R13-7 a page's DefaultGray and DefaultRGB stay, by their own names, when its content paints in device colours (§8.6.5.6)", async () => {
  const src = await pages([["0.5 g 50 50 100 100 re f 1 0 0 rg 200 50 100 100 re f", (doc) => ({ ColorSpace: doc.context.obj({
    DefaultGray: doc.context.obj([N("CalGray"), doc.context.obj({ WhitePoint: [0.9505, 1, 1.089], Gamma: 2.2 })]),
    DefaultRGB: doc.context.obj([N("CalRGB"), doc.context.obj({ WhitePoint: [0.9505, 1, 1.089], Gamma: [2.2, 2.2, 2.2] })]),
  }) })]]);
  const { bytes } = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
  const cs = (await reopen(bytes)).getPage(0).node.Resources()!.lookup(N("ColorSpace"), PDFDict);
  assert.equal(cs.lookup(N("DefaultGray"), PDFArray).get(0), N("CalGray"));
  assert.equal(cs.lookup(N("DefaultRGB"), PDFArray).get(0), N("CalRGB"));
});

// ── 8: a free-text comment in letters no standard font has ──
test("R13-8 a free-text comment in 你好 is drawn by the system's fonts (a picture of its words in its own colour), never as \"?\"; with nothing to draw it, it's left out and the report says so", async () => {
  const src = await pages([["0 g 10 10 5 5 re f", () => ({})]], (doc) => {
    const p = doc.getPage(0), ctx = doc.context;
    p.node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "FreeText", F: 4, Rect: [100, 500, 360, 560], Contents: PDFHexString.fromText("你好，世界"), DA: PDFString.of("/Helv 24 Tf 1 0 0 rg") }))]));
  });
  const was = getCodec();
  try {
    // the system's Chinese fonts: a Mac's, Noto's, and Ubuntu's (Mira's; this canvas doesn't fall back to another font for a
    // letter the named ones lack, so until 2026-12-05 nothing was drawn there)
    setCodec({ ...was, drawText: textPainter((w, h) => createCanvas(w, h) as never, "\"Hiragino Sans GB\", \"PingFang SC\", \"Arial Unicode MS\", \"Noto Sans CJK SC\", \"WenQuanYi Zen Hei\", sans-serif") });
    const { bytes, report } = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
    assert.equal(report.flattened?.generated, 1);
    assert.equal((await pdfjsPages(bytes))[0].text.includes("?"), false, "no question marks");
    const img = await render(bytes, 0, { boxesOut: true });
    let red = 0; for (let y = 500; y < 560; y += 0.5) for (let x = 100; x < 360; x += 0.5) { const [r, g, b] = at(img, x, y); if (r > 180 && g < 90 && b < 90) red++; }
    assert.ok(red > 200, `its words are drawn in red (${red})`);
    setCodec({ ...was, drawText: undefined });
    const none = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
    assert.equal(none.report.flattened?.unpainted, 1);
    assert.equal((await pdfjsPages(none.bytes))[0].text.includes("?"), false);
  } finally { setCodec(was); }
});

// ── 9: slanted text markup on its own quadrilateral ──────
test("R13-9 a slanted highlight or underline is drawn on its own quadrilateral, whichever order its QuadPoints are in (Acrobat's or the specification's counter-clockwise one), never its bounding box", async () => {
  const u = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)], n = [-u[1], u[0]], quad = (b: [number, number]) => { const BL = b, BR = [b[0] + 150 * u[0], b[1] + 150 * u[1]], TL = [b[0] + 20 * n[0], b[1] + 20 * n[1]], TR = [BR[0] + 20 * n[0], BR[1] + 20 * n[1]]; return { BL, BR, TL, TR }; };
  const h1 = quad([200, 400]), h2 = quad([200, 150]), u1 = quad([380, 600]);
  const src = await pages([["0 g 10 10 5 5 re f", () => ({})]], (doc) => {
    const ctx = doc.context, an = (sub: string, c: number[], qp: number[][]) => ctx.register(ctx.obj({ Type: "Annot", Subtype: sub, F: 4, Rect: [0, 0, 612, 792], C: c, QuadPoints: qp.flat() }));
    doc.getPage(0).node.set(N("Annots"), ctx.obj([an("Highlight", [1, 1, 0], [h1.BL, h1.BR, h1.TR, h1.TL]), an("Highlight", [1, 1, 0], [h2.TL, h2.TR, h2.BL, h2.BR]), an("Underline", [0, 0, 1], [u1.BL, u1.BR, u1.TR, u1.TL])]));
  });
  const { bytes } = await redact(src, [{ page: 0, rects: [UNRELATED] }]), img = await render(bytes, 0, { boxesOut: true });
  for (const [q, order] of [[h1, "counter-clockwise"], [h2, "Acrobat's"]] as const) {
    const inside = at(img, q.BL[0] + 8 * u[0] + 10 * n[0], q.BL[1] + 8 * u[1] + 10 * n[1]), outside = at(img, q.BR[0] - 10, q.BL[1] + 10);
    assert.ok(inside[0] > 200 && inside[1] > 200 && inside[2] < 100, `${order}: yellow inside the quadrilateral, by its left end (${inside})`);
    assert.deepEqual(outside, [255, 255, 255], `${order}: white inside its bounding box but outside it`);
  }
  // the underline runs along the bottom edge (the baseline), not the top
  let sum = 0, count = 0;
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) { const k = (y * img.w + x) * 4; if (img.rgba[k + 2] > img.rgba[k] + 60) { const ux = x / img.scale + img.view[0] - u1.BL[0], uy = img.view[3] - y / img.scale - u1.BL[1]; sum += ux * n[0] + uy * n[1]; count++; } }
  assert.ok(count > 50 && sum / count < 4, `the underline sits ${(sum / count).toFixed(1)} above the baseline`);
});

// ── 10: a Text note stays upright on a turned page ───────
test("R13-10 a Text note is drawn as though NoRotate and NoZoom were set (§12.5.6.4): on a turned page its icon stays upright, exactly as one with the flag", async () => {
  const make = (flags: number) => pages([["0 g 10 10 5 5 re f", () => ({}), 90]], (doc) => {
    const ctx = doc.context, ap = ctx.register(ctx.flateStream("1 0 0 rg 0 15 10 15 re f 0 0 1 rg 0 0 20 5 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 20, 30] } as never));
    doc.getPage(0).node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", F: flags, Rect: [300, 400, 320, 430], Contents: PDFString.of("a note"), AP: ctx.obj({ N: ap }) }))]));
  });
  const plain = await redact(await make(4), [{ page: 0, rects: [UNRELATED] }]), flagged = await redact(await make(4 | 16), [{ page: 0, rects: [UNRELATED] }]);
  const a = await render(plain.bytes, 0, { boxesOut: true, turned: true }), b = await render(flagged.bytes, 0, { boxesOut: true, turned: true });
  let n = 0, ink = 0; for (let k = 0; k < a.rgba.length; k += 4) { if (Math.abs(a.rgba[k] - b.rgba[k]) + Math.abs(a.rgba[k + 1] - b.rgba[k + 1]) + Math.abs(a.rgba[k + 2] - b.rgba[k + 2]) > 24) n++; if (a.rgba[k] > 200 && a.rgba[k + 1] < 80) ink++; }
  assert.ok(ink > 100, "the icon is drawn");
  assert.equal(n, 0, "the same as with NoRotate set");
});
