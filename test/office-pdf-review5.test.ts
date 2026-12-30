// Office → PDF: the fifth review of redaction. Fonts are found by walking the copy (a font written straight into a
// resource dictionary too); what a shared ToUnicode, encoding, Type 3 procedure set, CIDToGIDMap or program keeps is
// worked out across every font using it before anything changes; a simple TrueType font's glyphs are found the way
// §9.6.6.4 says (a Mac Roman cmap by glyph name); an embedded CMap's usecmap is followed; a font that can't be cleaned
// leaves the file with every page that uses it; seac accents keep their parts; words under a box of two letters or more
// leave descriptive text, as whole words, never from an address's scheme; the check reads glyph names as names. And the
// guard: a font scrub that would change other text is caught, and that font's pages become pictures instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString, decodePDFRawStream } from "@cantoo/pdf-lib";
import { describe, findText, redact, type RedactOptions } from "../src/office/pdf/redact.ts";
import { verifyRedaction, withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { readCff, readSfnt, scrubFonts, writeSfnt } from "../src/office/pdf/fontscrub.ts";
import { holds, matcher } from "../src/office/pdf/terms.ts";
import { cff, simpleTrueType, trueType, type0, type1c, type3 } from "./office-pdf-fonts.ts";
import { pdfjsPages, rawText, reopen, redactKeeping } from "./office-pdf-helpers.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
const decode = (s: unknown) => decodePDFRawStream(s as PDFRawStream).decode();
const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b);
const hex4 = (codes: number[]) => codes.map((c) => c.toString(16).padStart(4, "0")).join("");
type Res = Record<string, unknown>;
async function pages(list: [string, (doc: PDFDocument) => Res][], more?: (doc: PDFDocument) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [content, res] of list) { const p = doc.addPage([612, 792]); p.node.set(N("Resources"), doc.context.obj(res(doc) as never)); p.node.set(N("Contents"), doc.context.register(doc.context.flateStream(content))); }
  more?.(doc);
  return doc.save();
}
const helv = (doc: PDFDocument) => doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
const fontOn = (doc: PDFDocument, page: number, name: string) => doc.getPage(page).node.Resources()!.lookup(N("Font"), PDFDict).lookup(N(name), PDFDict);
const descOf = (f: PDFDict) => f.lookupMaybe(N("DescendantFonts"), PDFArray)?.lookup(0, PDFDict) ?? f;
const ff2 = (f: PDFDict) => descOf(f).lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile2")) as PDFRawStream;
const glyphLengths = (prog: Uint8Array) => { const sf = readSfnt(prog)!, loca = sf.tables.get("loca")!, dv = new DataView(loca.buffer, loca.byteOffset, loca.length); return Array.from({ length: loca.length / 4 - 1 }, (_, g) => dv.getUint32(4 * g + 4) - dv.getUint32(4 * g)); };
/** The same font program with glyph `g`'s outline emptied (a stand-in for a scrub that takes too much). */
function emptied(prog: Uint8Array, g: number): Uint8Array {
  const sf = readSfnt(prog)!, loca = sf.tables.get("loca")!, glyf = sf.tables.get("glyf")!, dv = new DataView(loca.buffer, loca.byteOffset, loca.length);
  const n = loca.length / 4 - 1, at = (k: number) => dv.getUint32(4 * k), parts: Uint8Array[] = [], nl = new Uint8Array(loca.length), nv = new DataView(nl.buffer);
  let o = 0;
  for (let k = 0; k < n; k++) { nv.setUint32(4 * k, o); if (k !== g) { const p = glyf.slice(at(k), at(k + 1)); parts.push(p); o += p.length; } }
  nv.setUint32(4 * n, o);
  const ng = new Uint8Array(o); let q = 0; for (const p of parts) { ng.set(p, q); q += p.length; }
  sf.tables.set("glyf", ng); sf.tables.set("loca", nl);
  return writeSfnt(sf);
}
/** How many pixels of a page differ (beyond anti-aliasing) between two files, `skip` areas left out. */
async function diffPages(a: Uint8Array, b: Uint8Array, page: number, skip: Rect[] = []): Promise<number> {
  const da = await pdfjsReader.open(a), db = await pdfjsReader.open(await withoutBoxes(b));
  try {
    const ia = await da.render(page, { scale: 2, annotations: true, allLayers: false }), ib = await db.render(page, { scale: 2, annotations: true, allLayers: false });
    assert.equal(ia.w, ib.w); assert.equal(ia.h, ib.h);
    const s = ia.scale, top = ia.view[3], out = (k: number) => { const x = (k / 4) % ia.w / s + ia.view[0], y = top - Math.floor(k / 4 / ia.w) / s; return !skip.some((r) => x >= r[0] - 2 && x <= r[0] + r[2] + 2 && y >= r[1] - 2 && y <= r[1] + r[3] + 2); };
    let n = 0; for (let k = 0; k < ia.rgba.length; k += 4) if (out(k) && Math.max(Math.abs(ia.rgba[k] - ib.rgba[k]), Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]), Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2])) > 24) n++;
    return n;
  } finally { await da.close(); await db.close(); }
}
/** Dark pixels on a page (pdf.js at 72 dpi). */
async function dark(bytes: Uint8Array, page: number): Promise<number> {
  const d = await pdfjsReader.open(await withoutBoxes(bytes));
  try { const im = await d.render(page, { scale: 1, annotations: true, allLayers: false }); let n = 0; for (let k = 0; k < im.rgba.length; k += 4) if (im.rgba[k] < 128) n++; return n; } finally { await d.close(); }
}

// ── 1: a font written straight into the resources ────────
test("R5-1 a Type0 font written directly in /Resources /Font is scrubbed: only K's ToUnicode entry and outline stay", async () => {
  const chars = [..."SENSITIVEK"];
  const src = await pages([[`BT /F0 20 Tf 50 700 Td <${hex4([1, 2, 3, 4, 5, 6, 7, 8, 9])}> Tj ET BT /F0 20 Tf 50 500 Td <000A> Tj ET`, (doc) => ({ Font: doc.context.obj({ F0: doc.context.lookup(type0(doc, chars)) as PDFDict }) })]]);
  assert.ok((await reopen(src)).getPage(0).node.Resources()!.lookup(N("Font"), PDFDict).get(N("F0")) instanceof PDFDict, "(the font is direct in the source)");
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 230, 30]] }]);
  const out = await reopen(bytes), f = fontOn(out, 0, "F0"), tu = text(decode(f.lookup(N("ToUnicode")))).toUpperCase();
  assert.match(tu, /<000A> <004B>/); for (let c = 1; c <= 9; c++) assert.ok(!tu.includes(`<000${c}>`), `no ToUnicode entry for code ${c}`);
  const len = glyphLengths(decode(ff2(f)));
  for (let g = 1; g <= 9; g++) assert.equal(len[g], 0, `glyph ${g} is empty`); assert.ok(len[10] > 0, "K keeps its outline");
  assert.equal(report.fonts, 1); assert.deepEqual(report.pictures, []);
  assert.equal((await pdfjsPages(bytes))[0].text.trim(), "K");
});

// ── 2: a font that can't be cleaned, shared with a page nobody marked ──
test("R5-2a a Type 1 font that can't be cleaned, also used on an unmarked page: both pages become pictures (each says why) and the font leaves the file", async () => {
  let t1: PDFRef | null = null;
  const fake = (doc: PDFDocument) => {
    const ctx = doc.context, file = ctx.register(ctx.stream("%!PS-AdobeFont-1.0: FakeSENSITIVE 001.000\n", { Length1: 40, Length2: 0, Length3: 0 } as never));
    const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N("ABCDEF+Fake"), Flags: 32, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile: file }));
    return ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: N("ABCDEF+Fake"), FirstChar: 32, LastChar: 126, Widths: new Array(95).fill(600), FontDescriptor: fd, Encoding: "WinAnsiEncoding" }));
  };
  const src = await pages([
    ["BT /F1 20 Tf 50 700 Td (SECRET) Tj ET", (doc) => { t1 = fake(doc); return { Font: doc.context.obj({ F1: t1 }) }; }],
    ["BT /F1 20 Tf 50 700 Td (Kept words) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: t1! }) })],
  ]);
  const { bytes, report } = await redact(src, [{ page: 0, rects: [[45, 690, 200, 30]] }], { dpi: 72 });
  assert.deepEqual(report.pictures.map((p) => p.page), [0, 1]);
  assert.ok(report.pictures[1].why.includes("a font that can't be cleaned"), "the unmarked page says why");
  assert.ok(!(await rawText(bytes)).includes("FakeSENSITIVE"), "the font's program is gone from the file");
  assert.ok(report.checked.some((c) => /no font that couldn't be cleaned is left/.test(c)));
  assert.equal((await pdfjsPages(bytes))[1].images, 1, "the unmarked page is drawn as a picture of itself");
});

test("R5-2c a font that can't be cleaned in a comment's appearance and the form's resources: the comment is drawn into its page's picture, the form forgets the font", async () => {
  let t1: PDFRef | null = null;
  const src = await pages([
    ["BT /F1 20 Tf 50 700 Td (SECRET) Tj ET", (doc) => {
      const ctx = doc.context, file = ctx.register(ctx.stream("%!PS-AdobeFont-1.0: FakeSENSITIVE 001.000\n", { Length1: 40, Length2: 0, Length3: 0 } as never));
      const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N("ABCDEF+Fake"), Flags: 32, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile: file }));
      t1 = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: N("ABCDEF+Fake"), FirstChar: 32, LastChar: 126, Widths: new Array(95).fill(600), FontDescriptor: fd, Encoding: "WinAnsiEncoding" }));
      return { Font: ctx.obj({ F1: t1 }) };
    }],
    ["0 0 1 rg 300 300 50 50 re f", () => ({})],
  ], (doc) => {
    const ctx = doc.context, ap = ctx.register(ctx.flateStream("0.9 g 0 0 150 30 re f BT /F1 12 Tf 4 10 Td (A note) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 150, 30], Resources: ctx.obj({ Font: ctx.obj({ F1: t1! }) }) } as never));
    doc.getPage(1).node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "FreeText", Rect: [50, 600, 200, 630], Contents: PDFString.of("A note"), DA: PDFString.of("/F1 12 Tf 0 g"), AP: ctx.obj({ N: ap }), F: 4 }))]));
    const f = doc.getForm().createTextField("Name"); f.addToPage(doc.getPage(1), { x: 50, y: 100, width: 150, height: 20 }); f.acroField.dict.set(N("DA"), PDFString.of("/F1 12 Tf 0 g")); // (so the copy's form resources hold F1)
    doc.getForm().acroForm.dict.set(N("DR"), ctx.obj({ Font: ctx.obj({ F1: t1!, Helv: ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" })) }) }));
  });
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 200, 30]] }], { dpi: 72 });
  assert.ok(report.pictures.find((p) => p.page === 1)?.why.includes("a font that can't be cleaned"), "the page with the comment becomes a picture");
  const out = await reopen(bytes), annots = out.getPage(1).node.Annots()?.asArray().map((r) => out.context.lookup(r, PDFDict).get(N("Subtype"))) ?? [];
  assert.ok(!annots.includes(N("FreeText")), "the comment went into the picture");
  assert.ok(annots.includes(N("Widget")), "the field, drawn without that font, stays a field");
  assert.deepEqual(out.catalog.lookup(N("AcroForm"), PDFDict).lookup(N("DR"), PDFDict).lookup(N("Font"), PDFDict).keys().map(String), ["/Helv"]);
  assert.ok(!(await rawText(bytes)).includes("FakeSENSITIVE"), "the font's program is gone from the file");
});

test("R5-2b a Type1C subset whose kept É is a seac accent: É keeps its base E and its acute, the rest go, nothing becomes a picture", async () => {
  const names = ["S", "E", "N", "I", "T", "V", "acute", "Eacute"], prog = cff(names, 600, { Eacute: ["E", "acute"] });
  const src = await pages([[`BT /F1 20 Tf 50 700 Td <010203010405040602> Tj ET`, (doc) => ({ Font: doc.context.obj({ F1: type1c(doc, names, "SEAC", prog) }) })], ["BT /F1 20 Tf 50 700 Td <08> Tj ET", (doc) => ({ Font: doc.context.obj({ F1: (doc.getPage(0).node.Resources()!.lookup(N("Font"), PDFDict).get(N("F1")) as PDFRef) }) })]]);
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 200, 30]] }]);
  assert.deepEqual(report.pictures, [], "the font is cleaned, not given up on");
  const c = readCff(decode(fontOn(await reopen(bytes), 1, "F1").lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile3"))))!;
  for (const g of [1, 3, 4, 5, 6]) assert.deepEqual(Array.from(c.cs[g]), [14], `glyph ${g} (${names[g - 1]}) is a bare endchar`);
  assert.ok(c.cs[2].length > 1 && c.cs[7].length > 1 && c.cs[8].length > 1, "E and acute stay, as the parts of É");
  assert.equal(await diffPages(src, bytes, 1), 0, "É draws as before");
  assert.equal(report.fonts, 1);
});

// ── 3: a descendant and its CIDToGIDMap shared by two Type 0 fonts ──
/** Two Type 0 fonts (A and B, each with its own ToUnicode) over ONE descendant with a CIDToGIDMap stream. */
function sharedDescendant(doc: PDFDocument, chars: string[], prog = trueType(chars)): { a: PDFRef; b: PDFRef } {
  const ctx = doc.context, file = ctx.register(ctx.flateStream(prog, { Length1: prog.length } as never));
  const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N("CCCCCC+SHARED"), Flags: 4, FontBBox: [0, -200, 1000, 1000], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile2: file }));
  const map = new Uint8Array(2 * (chars.length + 1)); for (let c = 1; c <= chars.length; c++) { map[2 * c] = 0; map[2 * c + 1] = c; }
  const desc = ctx.register(ctx.obj({ Type: "Font", Subtype: "CIDFontType2", BaseFont: N("CCCCCC+SHARED"), CIDSystemInfo: ctx.obj({ Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 }), FontDescriptor: fd, DW: 600, CIDToGIDMap: ctx.register(ctx.flateStream(map)) }));
  const tu = (pairs: [number, string][]) => ctx.register(ctx.flateStream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def /CMapType 2 def\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n${pairs.length} beginbfchar\n${pairs.map(([c, u]) => `<${c.toString(16).padStart(4, "0")}> <${u.codePointAt(0)!.toString(16).padStart(4, "0")}>`).join("\n")}\nendbfchar\nendcmap CMapName currentdict /CMap defineresource pop end end`));
  const wrap = (pairs: [number, string][]) => ctx.register(ctx.obj({ Type: "Font", Subtype: "Type0", BaseFont: N("CCCCCC+SHARED"), Encoding: "Identity-H", DescendantFonts: [desc], ToUnicode: tu(pairs) }));
  return { a: wrap(chars.map((ch, k) => [k + 1, ch])), b: wrap(chars.slice(0, 3).map((ch, k) => [k + 1, ch])) };
}
const shared3 = async () => {
  let f: { a: PDFRef; b: PDFRef } | null = null;
  return pages([[`BT /A 20 Tf 50 700 Td <${hex4([1, 2, 3, 4, 5, 6, 7, 8, 9])}> Tj ET`, (doc) => { f = sharedDescendant(doc, [..."SENSITIVE"]); return { Font: doc.context.obj({ A: f.a }) }; }], [`BT /B 20 Tf 50 700 Td <${hex4([1, 2, 3])}> Tj ET`, () => ({ Font: { B: f!.b } })]]);
};
test("R5-3 a descendant (and its CIDToGIDMap) shared by two Type 0 fonts: what the other font's page draws is kept", async () => {
  const src = await shared3();
  assert.ok(await dark(src, 1) > 0, "(page 2 draws its words in the source)");
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 230, 30]] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 1), 0, "page 2 draws exactly as it did");
  const out = await reopen(bytes), b = fontOn(out, 1, "B"), map = decode(descOf(b).lookup(N("CIDToGIDMap")));
  assert.deepEqual([1, 2, 3].map((c) => map[2 * c + 1]), [1, 2, 3], "the CIDs B draws still map to their glyphs");
  assert.deepEqual([4, 5, 6, 7, 8, 9].map((c) => map[2 * c + 1]), [0, 0, 0, 0, 0, 0], "the CIDs only removed text used map to nothing");
  const len = glyphLengths(decode(ff2(b)));
  for (const g of [1, 2, 3]) assert.ok(len[g] > 0, `glyph ${g} stays`); for (const g of [4, 5, 6, 7, 8, 9]) assert.equal(len[g], 0, `glyph ${g} is empty`);
});

// ── 4: a simple TrueType font with only a Mac Roman cmap ──
/** S E N T é È, the cmap a (1, 0) Mac Roman one: é is Mac 0x8E, È Mac 0xE9 (which is é's WinAnsi code). */
const macFont = () => trueType([..."SENTéÈ"], 600, [{ platform: 1, encoding: 0, map: new Map([[0x53, 1], [0x45, 2], [0x4e, 3], [0x54, 4], [0x8e, 5], [0xe9, 6]]) }]);
const mac4 = (prog = macFont()) => { let f: PDFRef | null = null; return pages([["BT /F0 20 Tf 50 700 Td (SENT) Tj ET", (doc) => { f = simpleTrueType(doc, [..."SENTéÈ"], "MACROMAN", prog); return { Font: doc.context.obj({ F0: f }) }; }], ["BT /F0 20 Tf 50 700 Td <E9> Tj ET", () => ({ Font: { F0: f! } })]]); };
test("R5-4 WinAnsi through a Mac Roman cmap (§9.6.6.4): é (WinAnsi E9) is Mac 8E; its glyph stays, È's (Mac E9) goes", async () => {
  const src = await mac4();
  assert.ok(await dark(src, 1) > 0, "(page 2 draws é in the source)");
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 200, 30]] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 1), 0, "é draws as before");
  const len = glyphLengths(decode(ff2(fontOn(await reopen(bytes), 1, "F0"))));
  assert.ok(len[5] > 0, "é keeps its outline"); for (const g of [1, 2, 3, 4, 6]) assert.equal(len[g], 0, `glyph ${g} is empty`);
});

// ── 5: an embedded CMap built on Identity-H ──
const useCMap = (doc: PDFDocument, base: string) => doc.context.register(doc.context.flateStream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> def /CMapName /Custom def /CMapType 1 def\n/${base} usecmap\n1 begincidchar <0063> 3 endcidchar\nendcmap CMapName currentdict /CMap defineresource pop end end`, { Type: "CMap", CMapName: N("Custom"), CIDSystemInfo: doc.context.obj({ Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 }) } as never));
const cmap5 = (base = "Identity-H", prog?: Uint8Array) => { let f: PDFRef | null = null; return pages([[`BT /F0 20 Tf 50 700 Td <${hex4([1, 2, 3, 4, 5, 6, 7, 8, 9])}> Tj ET`, (doc) => { f = type0(doc, [..."SENSITIVE"], "USECMAP", prog); (doc.context.lookup(f) as PDFDict).set(N("Encoding"), useCMap(doc, base)); return { Font: doc.context.obj({ F0: f }) }; }], [`BT /F0 20 Tf 50 700 Td <0003> Tj ET`, () => ({ Font: { F0: f! } })]]); };
test("R5-5 an embedded CMap with /Identity-H usecmap: an inherited code keeps its glyph; a usecmap this can't follow makes the font unclean", async () => {
  const src = await cmap5();
  assert.ok(await dark(src, 1) > 0, "(page 2 draws N in the source)");
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 230, 30]] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 1), 0, "N draws as before");
  const len = glyphLengths(decode(ff2(fontOn(await reopen(bytes), 1, "F0"))));
  assert.ok(len[3] > 0, "N (CID 3, by usecmap) keeps its outline"); for (const g of [1, 2, 4, 5, 6, 7, 8, 9]) assert.equal(len[g], 0, `glyph ${g} is empty`);
  // a predefined CMap this doesn't carry: never a guess
  const odd = await cmap5("UniJIS-UCS2-H");
  const r2 = await redactKeeping(odd, [{ page: 0, rects: [[45, 690, 230, 30]] }], { dpi: 72 });
  assert.ok(r2.report.pictures.find((p) => p.page === 1)?.why.includes("a font that can't be cleaned"), "the page that still draws with it becomes a picture");
});

// ── the guard ────────────────────────────────────────────
const HARMED = "a font that couldn't be cleaned without changing other text";
/** A font scrub that does the real one and then what the code before this round did wrong. */
const faulty = (harm: (doc: PDFDocument) => void): RedactOptions["testScrub"] => (doc, removed) => { const sc = scrubFonts(doc, removed); harm(doc); return sc; };
async function guarded(src: Uint8Array, harm: (doc: PDFDocument) => void, harmedPage = 1) {
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 230, 30]] }], { dpi: 150, testScrub: faulty(harm) });
  const pic = report.pictures.find((p) => p.page === harmedPage);
  assert.ok(pic?.why.includes(HARMED), `page ${harmedPage + 1} became a picture because the scrub changed it`);
  assert.ok(await dark(bytes, harmedPage) > 0.6 * await dark(src, harmedPage), "and it shows what it showed before (drawn from the copy before its fonts were touched)");
  return { bytes, report };
}
test("the guard: with this round's 3, 4 and 5 done the old way, the page each harms becomes a picture, never a file with text missing", async () => {
  // 3: the shared CIDToGIDMap zeroed for what one font removed, though the other draws it
  await guarded(await shared3(), (doc) => { const b = fontOn(doc, 1, "B"), d = descOf(b), ref = d.get(N("CIDToGIDMap")) as PDFRef, m = decode(doc.context.lookup(ref)).slice(); for (const c of [1, 2, 3]) { m[2 * c] = 0; m[2 * c + 1] = 0; } doc.context.assign(ref, doc.context.flateStream(m)); });
  // 4: é's glyph emptied (the raw WinAnsi code looked up in the Mac cmap)
  await guarded(await mac4(), (doc) => { const s = ff2(fontOn(doc, 1, "F0")), ref = descOf(fontOn(doc, 1, "F0")).lookup(N("FontDescriptor"), PDFDict).get(N("FontFile2")) as PDFRef; doc.context.assign(ref, doc.context.flateStream(emptied(decode(s), 5), { Length1: 0 } as never)); });
  // 5: the inherited code's glyph emptied (usecmap not followed: CID 0)
  const r5 = await guarded(await cmap5(), (doc) => { const f = fontOn(doc, 1, "F0"), ref = descOf(f).lookup(N("FontDescriptor"), PDFDict).get(N("FontFile2")) as PDFRef; doc.context.assign(ref, doc.context.flateStream(emptied(decode(doc.context.lookup(ref)), 3), { Length1: 0 } as never)); });
  assert.ok(r5.report.checked.some((c) => /no font that couldn't be cleaned is left/.test(c)), "the harmed font isn't in the file");
  assert.ok(describe(r5.report).pictures!.includes(HARMED));
});

// ── 6, 7: words under a box, two letters up, whole words ──
test("R5-6 a box over a short name alone: \"Ada\" leaves the bookmark, the link and the label", async () => {
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Patient Ada) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, p = doc.getPage(0);
    p.node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 100, 200, 120], A: ctx.obj({ S: "URI", URI: PDFString.of("https://example.com/people/Ada") }) }))]));
    const item = ctx.register(ctx.obj({ Title: PDFHexString.fromText("Patient Ada"), Dest: [p.ref, N("Fit")] })), root = ctx.register(ctx.obj({ Type: "Outlines", First: item, Last: item, Count: 1 }));
    (ctx.lookup(item) as PDFDict).set(N("Parent"), root); doc.catalog.set(N("Outlines"), root);
    doc.catalog.set(N("PageLabels"), ctx.obj({ Nums: [0, ctx.obj({ S: "D", P: PDFHexString.fromText("Ada-") })] }));
  });
  const hits = await findText(src, ["Ada"]);
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: hits[0].rects }]); // a box, no search
  assert.ok(report.implicit >= 1);
  const out = await reopen(bytes);
  assert.equal(out.catalog.lookup(N("Outlines"), PDFDict).lookup(N("First"), PDFDict).lookup(N("Title"), PDFHexString).decodeText(), "[redacted]");
  assert.equal(out.getPage(0).node.Annots(), undefined, "the link to /people/Ada lost its action, and so its clickable area");
  const labels = out.catalog.lookup(N("PageLabels"), PDFDict).lookup(N("Nums"), PDFArray).lookup(1, PDFDict);
  assert.equal(labels.lookup(N("P")), undefined, "the label's prefix is emptied");
});

test("R5-7 words match as whole words: filename and Johnson stay, an address keeps its scheme and host; a typed search does the same unless asked", async () => {
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Name John https) Tj ET BT /F1 14 Tf 50 400 Td (John Johnson) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, p = doc.getPage(0);
    p.node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 100, 200, 120], A: ctx.obj({ S: "URI", URI: PDFString.of("https://example.com/Johnson/report?who=John#Name") }) }))]));
    const a = ctx.register(ctx.obj({ Title: PDFHexString.fromText("filename Johnson notes"), Dest: [p.ref, N("Fit")] })), b = ctx.register(ctx.obj({ Title: PDFHexString.fromText("John"), Dest: [p.ref, N("Fit")] }));
    const root = ctx.register(ctx.obj({ Type: "Outlines", First: a, Last: b, Count: 2 }));
    (ctx.lookup(a) as PDFDict).set(N("Parent"), root); (ctx.lookup(a) as PDFDict).set(N("Next"), b); (ctx.lookup(b) as PDFDict).set(N("Parent"), root); (ctx.lookup(b) as PDFDict).set(N("Prev"), a); doc.catalog.set(N("Outlines"), root);
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[45, 695, 200, 20]] }]); // the line "Name John https", by a box
  const out = await reopen(bytes), first = out.catalog.lookup(N("Outlines"), PDFDict).lookup(N("First"), PDFDict);
  assert.equal(first.lookup(N("Title"), PDFHexString).decodeText(), "filename Johnson notes");
  assert.equal(first.lookup(N("Next"), PDFDict).lookup(N("Title"), PDFHexString).decodeText(), "[redacted]");
  assert.equal(out.getPage(0).node.Annots(), undefined, "the link (John in its query) went whole");
  // a typed search: whole words by default, inside words when asked
  assert.equal((await findText(src, ["John"])).length, 2, "John twice, never inside Johnson");
  assert.equal((await findText(src, ["John"], undefined, true)).length, 3);
  const hits = await findText(src, ["John"]), r = await redactKeeping(src, hits.map((h) => ({ page: h.page, rects: h.rects })), { terms: ["John"] });
  assert.match((await pdfjsPages(r.bytes))[0].text, /Johnson/, "Johnson is still there, and the check let it be");
  // an address's host goes only when a term is the whole host; its scheme never
  assert.equal(holds(matcher(["example.com"]), "https://example.com/x", true), true, "a whole host");
  assert.equal(holds(matcher(["example"]), "https://example.com/x", true), false, "not part of a host");
  assert.equal(holds(matcher(["https"]), "https://a.org/x", true), false, "never the scheme");
  assert.equal(holds(matcher(["Ada Quill"]), "https://a.org/?n=Ada%20Quill", true), true, "escapes decoded");
});

// ── 8: the check reads glyph names as names ──────────────
test("R5-8 Type 3 glyphs named /Metadata, /AA and /Names: the check doesn't take them for what those keys mean", async () => {
  const src = await pages([["BT /F1 12 Tf 50 700 Td (Mark me) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })], ["BT /T 20 Tf 50 700 Td <010203> Tj ET", (doc) => ({ Font: doc.context.obj({ T: type3(doc, ["Metadata", "AA", "Names"]) }) })]]);
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[45, 695, 80, 20]] }]);
  assert.deepEqual(fontOn(await reopen(bytes), 1, "T").lookup(N("CharProcs"), PDFDict).keys().map((k) => k.decodeText()).sort(), ["g1", "g2", "g3"], "(round 14: a Type 3 font's glyphs are renamed g1, g2…)");
  assert.equal(await diffPages(src, bytes, 1), 0);
  // the check reads such names as glyph names, not as what those keys mean
  const v = await verifyRedaction(src, { marks: new Map(), terms: [], reader: pdfjsReader });
  assert.ok(!v.file.some((m) => /a name tree|metadata|additional actions/i.test(m)), v.file.join(" | "));
  // and a file that really has them is still refused
  const bad = await pages([["", () => ({})]], (doc) => doc.catalog.set(N("Names"), doc.context.obj({})));
  assert.ok((await verifyRedaction(bad, { marks: new Map(), terms: [], reader: pdfjsReader })).file.some((m) => /a name tree/.test(m)));
});
