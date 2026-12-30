// Office → PDF: the fourth review of redaction. /UserUnit honoured everywhere a page is drawn; fonts that drew removed
// text keep no glyph, mapping or name of it (fontscrub.ts); words under a box leave the file's descriptive text even
// with no search; a JPEG keeps nothing but what decoding needs; name-keyed maps are copied whole; destinations keep their
// fit and zoom. Each failed on the code before its fix. And: redacting one area harms nothing that wasn't marked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { unzlibSync } from "fflate";
import sharp from "sharp";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream } from "@cantoo/pdf-lib";
import { describe, redact } from "../src/office/pdf/redact.ts";
import { pixelsOf, verifyRedaction, withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { jpegWithoutNotes } from "../src/office/pdf/rebuild.ts";
import { readCff, readSfnt, writeSfnt, type FontCheck } from "../src/office/pdf/fontscrub.ts";
import { simpleTrueType, trueType, type0, type1c, type3 } from "./office-pdf-fonts.ts";
import { holds, pdfjsPages, rawText, reopen, redactKeeping } from "./office-pdf-helpers.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
const SECRET = "SENSITIVE";
const decode = (s: unknown) => decodePDFRawStream(s as PDFRawStream).decode();
const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b);
async function gone(bytes: Uint8Array, word = SECRET) { const raw = await rawText(bytes); assert.ok(!raw.includes(word) && !holds(raw, word), `${word} is still in the file`); }
type Res = Record<string, unknown>;
/** A document of pages, each `[content, resources]`, `build` adding to it first. */
async function pages(list: [string, (doc: PDFDocument) => Res][], size: [number, number] = [612, 792], more?: (doc: PDFDocument) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [content, res] of list) { const p = doc.addPage(size); p.node.set(N("Resources"), doc.context.obj(res(doc) as never)); p.node.set(N("Contents"), doc.context.register(doc.context.flateStream(content))); }
  more?.(doc);
  return doc.save();
}
/** Every string in the file (literal or hex, PDFDocEncoding or UTF-16), decoded, plus every name. */
async function allStrings(bytes: Uint8Array): Promise<string> {
  const doc = await reopen(bytes), out: string[] = [], seen = new Set<unknown>();
  const walk = (o: unknown): void => {
    if (!o || seen.has(o)) return; seen.add(o);
    if (o instanceof PDFString || o instanceof PDFHexString) out.push(o.decodeText());
    else if (o instanceof PDFName) out.push(o.decodeText());
    else if (o instanceof PDFArray) o.asArray().forEach(walk);
    else if (o instanceof PDFDict) for (const [k, v] of o.entries()) { walk(k); walk(v); }
    else if (o instanceof PDFStream) walk(o.dict);
  };
  for (const [, o] of doc.context.enumerateIndirectObjects()) walk(o);
  walk(doc.context.trailerInfo.Info);
  return out.join("\n");
}
/** The check the verifier makes of a font in `bytes`: none of `codes` mapped, none of `names` drawn, none of `gids` outlined. */
async function fontCheck(bytes: Uint8Array, page: number, name: string, codes: number[], names: string[], gids: number[] = []): Promise<FontCheck> {
  const doc = await reopen(bytes), ref = doc.getPage(page).node.Resources()!.lookup(N("Font"), PDFDict).get(N(name)) as PDFRef, f = doc.context.lookup(ref, PDFDict);
  const fd = (f.lookupMaybe(N("DescendantFonts"), PDFArray)?.lookup(0, PDFDict) ?? f).lookupMaybe(N("FontDescriptor"), PDFDict);
  const prog = fd && (["FontFile2", "FontFile3"] as const).map((k) => [k, fd.get(N(k))] as const).find(([, r]) => r instanceof PDFRef);
  return { at: [ref.toString()], tu: codes, diff: codes, names, ...(prog && gids.length ? { program: { ref: prog[1]!.toString(), kind: prog[0] === "FontFile2" ? "sfnt" as const : "cff" as const, gids } } : {}) };
}
const holdsFont = async (bytes: Uint8Array, c: FontCheck) => (await verifyRedaction(bytes, { marks: new Map(), terms: [], fonts: [c], reader: pdfjsReader })).file.some((m) => /font.*still hold/.test(m));
const fontOf = (doc: PDFDocument, page: number, name: string) => doc.getPage(page).node.Resources()!.lookup(N("Font"), PDFDict).lookup(N(name), PDFDict);

// ── 1: /UserUnit ─────────────────────────────────────────
test("R4-1 a page with /UserUnit 2: the cut, the picture page and the check all use the real marked area", async () => {
  const shade = (doc: PDFDocument) => ({ Shading: doc.context.obj({ Sh1: doc.context.obj({ ShadingType: 2, ColorSpace: "DeviceRGB", Coords: [0, 0, 400, 400], Function: doc.context.obj({ FunctionType: 2, Domain: [0, 1], C0: [0.62, 0, 0.38], C1: [0.62, 0, 0.38], N: 1 }) }) }) });
  const src = await pages([["/Sh1 sh", shade]], [400, 400], (doc) => doc.getPage(0).node.set(N("UserUnit"), PDFNumber.of(2)));
  const mark: Rect = [100, 200, 100, 50];
  const { bytes, report } = await redact(src, [{ page: 0, rects: [mark] }], { dpi: 72 });
  assert.deepEqual(report.pictures.map((p) => p.page), [0]);
  const pic = (await reopen(bytes)).getPage(0).node.Resources()!.lookup(N("XObject"), PDFDict).lookup(N("R1")) as PDFRawStream;
  assert.equal((pic.dict.lookup(N("Width")) as PDFNumber).asNumber(), 800, "drawn at 72 dpi of real size: 800 pixels");
  const alpha = unzlibSync((pic.dict.lookup(N("SMask")) as PDFRawStream).contents), at = (x: number, y: number) => alpha[y * 800 + x];
  assert.equal(at(300, 350), 0, "the middle of the real marked area (user 150, 225 → pixel 300, 350) is see-through");
  assert.equal(at(150, 175), 255, "where 72-dpi-per-unit arithmetic would have put the mark, the shading stays");
  // the check reads a /UserUnit page right too: ink under a box is found where it really is
  const ink = await pages([["0 0 1 rg 100 200 100 50 re f", () => ({})]], [400, 400], (doc) => doc.getPage(0).node.set(N("UserUnit"), PDFNumber.of(2)));
  const v = await verifyRedaction(ink, { marks: new Map([[0, [mark]]]), terms: [], reader: pdfjsReader }), clear = await verifyRedaction(ink, { marks: new Map([[0, [[250, 250, 50, 50] as Rect]]]), terms: [], reader: pdfjsReader });
  assert.deepEqual(v.pages.get(0), ["the check found something drawn under a box"]); assert.equal(clear.pages.size, 0);
});

// ── 2: fonts ─────────────────────────────────────────────
test("R4-2a a Type0 TrueType subset numbered in order of first use: removed glyphs' outlines and ToUnicode entries go, the kept K stays", async () => {
  const chars = [..."SENSITIVEK"];
  const src = await pages([[`BT /F0 20 Tf 50 700 Td <${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => c.toString(16).padStart(4, "0")).join("")}> Tj ET BT /F0 20 Tf 50 500 Td <000A> Tj ET`, (doc) => ({ Font: doc.context.obj({ F0: type0(doc, chars) }) })]]);
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 230, 30]] }]);
  const out = await reopen(bytes), f = fontOf(out, 0, "F0"), tu = text(decode(f.lookup(N("ToUnicode")))).toUpperCase();
  assert.match(tu, /<000A> <004B>/); for (let c = 1; c <= 9; c++) assert.ok(!tu.includes(`<${c.toString(16).padStart(4, "0").toUpperCase()}>`), `no ToUnicode entry for code ${c}`);
  const ff2 = f.lookup(N("DescendantFonts"), PDFArray).lookup(0, PDFDict).lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile2")) as PDFRawStream;
  const sf = readSfnt(decode(ff2))!, loca = sf.tables.get("loca")!, off = (g: number) => new DataView(loca.buffer, loca.byteOffset).getUint32(4 * g);
  for (let g = 1; g <= 9; g++) assert.equal(off(g + 1) - off(g), 0, `glyph ${g} has no outline`);
  assert.ok(off(11) - off(10) > 0, "K (glyph 10) keeps its outline");
  assert.equal((await pdfjsPages(bytes))[0].text.trim(), "K");
  await gone(bytes);
  // the check: the original font still maps and outlines the removed codes; the scrubbed one doesn't
  const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  assert.equal(await holdsFont(src, await fontCheck(src, 0, "F0", nine, [], nine)), true);
  assert.equal(await holdsFont(bytes, await fontCheck(bytes, 0, "F0", nine, [], nine)), false);
  assert.equal(report.fonts, 1); assert.deepEqual(report.pictures, []);
});

const glyphLengths = (prog: Uint8Array) => { const sf = readSfnt(prog)!, loca = sf.tables.get("loca")!, dv = new DataView(loca.buffer, loca.byteOffset, loca.length); return Array.from({ length: loca.length / 4 - 1 }, (_, g) => dv.getUint32(4 * g + 4) - dv.getUint32(4 * g)); };
const fontFile2 = (f: PDFDict) => decode((f.lookupMaybe(N("DescendantFonts"), PDFArray)?.lookup(0, PDFDict) ?? f).lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile2")));

test("R4-2d a kept composite glyph keeps the removed glyph it is built from (and still draws); the rest go", async () => {
  // glyph 7 (K) is made a composite of glyph 1 (S): S is removed text, but K still needs its outline
  const chars = [..."SENITVK"], sf = readSfnt(trueType(chars))!, loca = sf.tables.get("loca")!, glyf = sf.tables.get("glyf")!, dv = new DataView(loca.buffer, loca.byteOffset, loca.length);
  const at = (g: number) => dv.getUint32(4 * g), s1 = glyf.slice(at(1), at(2)), comp = new Uint8Array(20), cv = new DataView(comp.buffer);
  cv.setInt16(0, -1); comp.set(s1.subarray(2, 10), 2); cv.setUint16(10, 0x0003); cv.setUint16(12, 1); cv.setInt16(14, 0); cv.setInt16(16, 0);
  const parts = [glyf.slice(0, at(7)), comp], nglyf = new Uint8Array(at(7) + 20); nglyf.set(parts[0]); nglyf.set(comp, at(7));
  const nloca = loca.slice(); new DataView(nloca.buffer).setUint32(4 * 8, at(7) + 20);
  sf.tables.set("glyf", nglyf); sf.tables.set("loca", nloca);
  const prog = writeSfnt(sf);
  const src = await pages([["BT /F0 20 Tf 50 700 Td <000100020003000400050006> Tj ET BT /F0 20 Tf 50 500 Td <0007> Tj ET", (doc) => ({ Font: doc.context.obj({ F0: type0(doc, chars, "COMP", prog) }) })]]);
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 200, 30]] }]);
  const len = glyphLengths(fontFile2(fontOf(await reopen(bytes), 0, "F0")));
  assert.ok(len[1] > 0, "S stays: K is built from it"); for (let g = 2; g <= 6; g++) assert.equal(len[g], 0, `glyph ${g} is empty`); assert.equal(len[7], 20, "K is untouched");
  assert.equal(await diffPages(src, bytes, 0, [[45, 690, 200, 30]]), 0, "K draws as before");
  assert.equal(report.fonts, 1); assert.deepEqual(report.pictures, [], "the check passed: S's outline is a part of K, not a leftover");
});

test("R4-2e a simple TrueType font (WinAnsi through the Windows Unicode cmap): removed letters' outlines go, kept ones stay", async () => {
  const chars = [..."SENITVK"];
  const src = await pages([[`BT /F0 20 Tf 50 700 Td (${SECRET}) Tj ET BT /F0 20 Tf 50 500 Td (K) Tj ET`, (doc) => ({ Font: doc.context.obj({ F0: simpleTrueType(doc, chars) }) })]]);
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 220, 30]] }]);
  const len = glyphLengths(fontFile2(fontOf(await reopen(bytes), 0, "F0")));
  for (let g = 1; g <= 6; g++) assert.equal(len[g], 0, `glyph ${g} (${chars[g - 1]}) is empty`); assert.ok(len[7] > 0, "K keeps its outline");
  assert.equal(await diffPages(src, bytes, 0, [[45, 690, 220, 30]]), 0);
  await gone(bytes);
  assert.equal(report.fonts, 1); assert.deepEqual(report.pictures, []);
});

test("R4-2b a Type 3 subset shared by two pages: the kept page's K keeps its procedure; S, E, N, I, T, V leave CharProcs and /Differences", async () => {
  const names = [..."SENSITIVEK"];
  let shared: PDFRef | null = null;
  const src = await pages([["BT /T 20 Tf 50 700 Td <010203040506070809> Tj ET", (doc) => { shared = type3(doc, names); return { Font: doc.context.obj({ T: shared }) }; }], ["BT /T 20 Tf 50 700 Td <0A> Tj ET", (doc) => ({ Font: doc.context.obj({ T: shared! }) })]]);
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 200, 30]] }], { dpi: 72 });
  const f = fontOf(await reopen(bytes), 1, "T");
  const procs = f.lookup(N("CharProcs"), PDFDict).keys().map((k) => k.decodeText()); // (round 14: a Type 3 font's glyphs are renamed g1, g2…, procedures and /Differences together)
  assert.equal(procs.length, 1); assert.match(procs[0], /^g\d+$/);
  assert.deepEqual(f.lookup(N("Encoding"), PDFDict).lookup(N("Differences"), PDFArray).asArray().map(String), ["10", `/${procs[0]}`]);
  const seen = await pdfjsPages(bytes);
  assert.equal(seen[1].text.trim(), "K");
  const gone6 = ["S", "E", "N", "I", "T", "V"], codes = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  assert.equal(await holdsFont(src, await fontCheck(src, 1, "T", codes, gone6)), true);
  assert.equal(await holdsFont(bytes, await fontCheck(bytes, 1, "T", codes, gone6)), false);
});

test("R4-2c a CFF (Type1C) subset: removed glyphs' charstrings become endchar, a subroutine only they called is blanked, their names leave the charset", async () => {
  const names = ["S", "E", "N", "I", "T", "V", "K"];
  const src = await pages([["BT /F1 20 Tf 50 700 Td <010203040506> Tj ET BT /F1 20 Tf 50 500 Td <07> Tj ET", (doc) => ({ Font: doc.context.obj({ F1: type1c(doc, names) }) })]]);
  const before = readCff(decode(fontOf(await reopen(src), 0, "F1").lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile3"))))!;
  assert.equal(before.priv!.subrs[0].length > 1, true);
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 200, 30]] }]);
  const f = fontOf(await reopen(bytes), 0, "F1"), c = readCff(decode(f.lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile3"))))!;
  for (let g = 1; g <= 6; g++) assert.deepEqual(Array.from(c.cs[g]), [14], `glyph ${g} is a bare endchar`);
  assert.ok(c.cs[7].length > 1, "K keeps its charstring");
  assert.deepEqual(Array.from(c.priv!.subrs[0]), [11], "the subroutine only S used is blanked");
  assert.deepEqual((c.charset as number[]).slice(1), [0, 0, 0, 0, 0, 0, 44], "only K keeps its name");
  assert.deepEqual(f.lookup(N("Encoding"), PDFDict).lookup(N("Differences"), PDFArray).asArray().map(String), ["7", "/K"]);
  assert.equal((await pdfjsPages(bytes))[0].text.trim(), "K");
  const six = [1, 2, 3, 4, 5, 6];
  assert.equal(await holdsFont(src, await fontCheck(src, 0, "F1", six, [], six)), true);
  assert.equal(await holdsFont(bytes, await fontCheck(bytes, 0, "F1", six, [], six)), false);
  assert.equal(report.fonts, 1); assert.deepEqual(report.pictures, []);
});

test("R4-2f a font this can't clean (Type 1): the pages that drew removed text with it become pictures", async () => {
  const src = await pages([[`BT /F1 20 Tf 50 700 Td (${SECRET}) Tj ET BT /F2 12 Tf 50 500 Td (Kept) Tj ET`, (doc) => {
    const ctx = doc.context, file = ctx.register(ctx.stream("%!PS-AdobeFont-1.0: Fake 001.000\n", { Length1: 34, Length2: 0, Length3: 0 } as never));
    const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N("ABCDEF+Fake"), Flags: 32, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile: file }));
    return { Font: ctx.obj({ F1: ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: N("ABCDEF+Fake"), FirstChar: 32, LastChar: 126, Widths: new Array(95).fill(600), FontDescriptor: fd, Encoding: "WinAnsiEncoding" })), F2: ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" })) }) };
  }]]);
  const { report } = await redact(src, [{ page: 0, rects: [[45, 690, 200, 30]] }], { dpi: 72 });
  assert.deepEqual(report.pictures.map((p) => [p.page, p.why.includes("a font that can't be cleaned")]), [[0, true]]);
});

// ── 3: words under a box, with no search ─────────────────
test("R4-3 box-only: the words taken out under a box also leave links, bookmarks, layer names, field defaults and choices, and page labels", async () => {
  const src = await pages([[`/OC /L1 BDC BT /F1 14 Tf 50 700 Td (${SECRET} ACCOUNT) Tj ET EMC BT /F1 12 Tf 50 300 Td (Other words) Tj ET`, (doc) => {
    const ctx = doc.context, ocg = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText(`${SECRET} layer`) }));
    doc.catalog.set(N("OCProperties"), ctx.obj({ OCGs: [ocg], D: ctx.obj({ ON: [ocg] }) }));
    return { Font: ctx.obj({ F1: ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" })) }), Properties: ctx.obj({ L1: ocg }) };
  }]], [612, 792], (doc) => {
    const ctx = doc.context, p = doc.getPage(0), form = doc.getForm();
    p.node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 100, 200, 120], A: ctx.obj({ S: "URI", URI: PDFString.of(`https://example.com/${SECRET}`) }) }))]));
    const item = ctx.register(ctx.obj({ Title: PDFHexString.fromText(`About ${SECRET}`), Dest: [p.ref, N("Fit")] }));
    doc.catalog.set(N("Outlines"), ctx.register(ctx.obj({ Type: "Outlines", First: item, Last: item, Count: 1 }))); (ctx.lookup(item) as PDFDict).set(N("Parent"), doc.catalog.get(N("Outlines"))!);
    doc.catalog.set(N("PageLabels"), ctx.obj({ Nums: [0, ctx.obj({ S: "D", P: PDFHexString.fromText(`${SECRET}-`) })] }));
    const t = form.createTextField("Note"); t.addToPage(p, { x: 300, y: 400, width: 150, height: 20 }); t.acroField.dict.set(N("DV"), PDFHexString.fromText(`${SECRET} default`));
    const d = form.createDropdown("Pick"); d.addOptions([SECRET, "Other"]); d.addToPage(p, { x: 300, y: 350, width: 150, height: 20 });
  });
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 220, 30]] }]);
  await gone(bytes);
  const strings = await allStrings(bytes);
  for (const w of [SECRET, "ACCOUNT"]) assert.ok(!strings.includes(w), `${w} is in a string or name of the file`);
  // the things themselves stay, only the words go
  const out = await reopen(bytes);
  assert.equal(out.catalog.lookup(N("Outlines"), PDFDict).lookup(N("First"), PDFDict).lookup(N("Title"), PDFHexString).decodeText(), "[redacted]", "the bookmark stays, its title replaced whole");
  assert.ok(!(out.getPage(0).node.Annots()?.asArray() ?? []).some((a) => out.context.lookup(a, PDFDict).get(N("Subtype")) === N("Link")), "the link lost its action, so its clickable area went");
  assert.ok(strings.includes("Other"), "the other choice stays");
  // and the check looks for them: a bookmark still holding a word from under a box is caught
  const left = await pages([["", () => ({})]], [612, 792], (doc) => { const ctx = doc.context, item = ctx.register(ctx.obj({ Title: PDFHexString.fromText(`About ${SECRET}`), Dest: [doc.getPage(0).ref, N("Fit")] })), root = ctx.register(ctx.obj({ Type: "Outlines", First: item, Last: item, Count: 1 })); (ctx.lookup(item) as PDFDict).set(N("Parent"), root); doc.catalog.set(N("Outlines"), root); });
  const words = (v: { file: string[] }) => v.file.filter((m) => /words/.test(m));
  assert.ok(words(await verifyRedaction(left, { marks: new Map(), terms: [], strings: [SECRET], reader: pdfjsReader })).length >= 1, "(the string check, and since round 13 the sweep too)");
  assert.equal(words(await verifyRedaction(left, { marks: new Map(), terms: [], strings: [], reader: pdfjsReader })).length, 0);
  assert.match(describe(report).removed.join(" "), /also taken out of links, bookmarks, labels/);
  assert.ok(report.implicit >= 3, "the phrase and its long words");
});

// ── 4: JPEG markers ──────────────────────────────────────
test("R4-4 a JPEG's whole marker structure is read: comments between progressive scans, before EOI and after it all go; the picture decodes the same", async () => {
  const prog = new Uint8Array(await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 200, g: 40, b: 90 } } }).jpeg({ progressive: true }).toBuffer());
  const com = (s: string) => Uint8Array.from([0xff, 0xfe, 0, s.length + 2, ...Buffer.from(s, "latin1")]);
  const at: number[] = []; for (let i = 2; i + 1 < prog.length; i++) if (prog[i] === 0xff && prog[i + 1] === 0xda) at.push(i);
  assert.ok(at.length > 1, "a progressive JPEG has several scans");
  const eoi = prog.length - 2, parts = [prog.subarray(0, at[1]), com(`between ${SECRET}`), prog.subarray(at[1], eoi), com(`before-eoi ${SECRET}`), prog.subarray(eoi), Buffer.from(`after ${SECRET}`)];
  const noted = new Uint8Array(Buffer.concat(parts));
  const clean = jpegWithoutNotes(noted);
  assert.ok(!Buffer.from(clean).includes(SECRET), "no comment survives, wherever it was");
  const [a, b] = await Promise.all([sharp(prog).raw().toBuffer(), sharp(Buffer.from(clean)).raw().toBuffer()]);
  assert.ok(a.equals(b), "decodes to exactly the same pixels");
  // and in a redaction: a kept picture carrying them leaves them behind
  const src = await pages([["q 100 0 0 100 400 600 cm /Im Do Q BT /F1 12 Tf 50 300 Td (Mark me) Tj ET", (doc) => ({
    Font: doc.context.obj({ F1: doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" })) }),
    XObject: doc.context.obj({ Im: doc.context.register(doc.context.stream(noted, { Type: "XObject", Subtype: "Image", Width: 32, Height: 32, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "DCTDecode" } as never)) }),
  })]]);
  const { bytes } = await redact(src, [{ page: 0, rects: [[45, 295, 100, 20]] }]);
  assert.ok(!Buffer.from(bytes).includes(SECRET));
  assert.equal((await pdfjsPages(bytes))[0].images, 1);
});

// ── 5: name-keyed maps ───────────────────────────────────
test("R4-5 name-keyed maps are copied whole: Type 3 glyphs /A /B /C, and a check box's /A appearance state, on a page nobody marked", async () => {
  const src = await pages([["BT /F1 12 Tf 50 700 Td (Mark me) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" })) }) })],
    ["BT /T 20 Tf 50 700 Td <010203> Tj ET", (doc) => ({ Font: doc.context.obj({ T: type3(doc, ["A", "B", "C"]) }) })]], [612, 792], (doc) => {
    const ctx = doc.context, on = ctx.register(ctx.flateStream("0 g 2 2 12 12 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 16, 16] } as never)), off = ctx.register(ctx.flateStream("", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 16, 16] } as never));
    const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Btn", T: PDFString.of("Agree"), V: N("A"), AS: N("A"), Rect: [300, 500, 316, 516], AP: ctx.obj({ N: ctx.obj({ A: on, Off: off }) }), F: 4 }));
    doc.getPage(1).node.set(N("Annots"), ctx.obj([w])); doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: [w] }));
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[45, 695, 80, 20]] }]);
  const out = await reopen(bytes);
  assert.deepEqual(fontOf(out, 1, "T").lookup(N("CharProcs"), PDFDict).keys().map((k) => k.decodeText()).sort(), ["g1", "g2", "g3"], "(round 14: renamed g1, g2…, every glyph kept)");
  const w = out.getPage(1).node.Annots()!.lookup(0, PDFDict);
  assert.ok(w.lookup(N("AP"), PDFDict).lookup(N("N"), PDFDict).has(N("A")), "the on state's appearance stays");
  assert.equal(await diffPages(src, bytes, 1), 0);
});

// ── 6: destinations ──────────────────────────────────────
test("R4-6 links and bookmarks keep their whole destination: fit type, position and zoom, on the new page", async () => {
  const src = await pages([["BT /F1 12 Tf 50 700 Td (Mark me) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" })) }) })], ["", () => ({})]], [612, 792], (doc) => {
    const ctx = doc.context, p2 = doc.getPage(1).ref;
    doc.getPage(0).node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 100, 200, 120], Dest: [p2, N("XYZ"), 120, 330, 2] }))]));
    const item = ctx.register(ctx.obj({ Title: PDFHexString.fromText("Two"), Dest: [p2, N("FitH"), 500] }));
    const root = ctx.register(ctx.obj({ Type: "Outlines", First: item, Last: item, Count: 1 })); (ctx.lookup(item) as PDFDict).set(N("Parent"), root); doc.catalog.set(N("Outlines"), root);
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[45, 695, 80, 20]] }]);
  const out = await reopen(bytes), p2 = out.getPage(1).ref.toString();
  const link = out.getPage(0).node.Annots()!.lookup(0, PDFDict).lookup(N("Dest"), PDFArray);
  assert.deepEqual(link.asArray().map(String), [p2, "/XYZ", "120", "330", "2"]);
  const bm = out.catalog.lookup(N("Outlines"), PDFDict).lookup(N("First"), PDFDict).lookup(N("Dest"), PDFArray);
  assert.deepEqual(bm.asArray().map(String), [p2, "/FitH", "500"]);
});

// ── nothing unmarked was harmed ──────────────────────────
/** How many pixels of a page differ (beyond anti-aliasing) between two files, drawn by pdf.js with their annotations. */
async function diffPages(a: Uint8Array, b: Uint8Array, page: number, skip: Rect[] = []): Promise<number> {
  const da = await pdfjsReader.open(a), db = await pdfjsReader.open(await withoutBoxes(b));
  try {
    const ia = await da.render(page, { scale: 2, annotations: true, allLayers: false }), ib = await db.render(page, { scale: 2, annotations: true, allLayers: false });
    assert.equal(ia.w, ib.w); assert.equal(ia.h, ib.h);
    const s = ia.scale, top = ia.view[3], out = (k: number) => { const x = (k / 4) % ia.w / s + ia.view[0], y = top - Math.floor(k / 4 / ia.w) / s; return !skip.some((r) => x >= r[0] - 2 && x <= r[0] + r[2] + 2 && y >= r[1] - 2 && y <= r[1] + r[3] + 2); };
    let n = 0; for (let k = 0; k < ia.rgba.length; k += 4) if (out(k) && (Math.max(Math.abs(ia.rgba[k] - ib.rgba[k]), Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]), Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2])) > 24)) n++;
    return n;
  } finally { await da.close(); await db.close(); }
}
test("nothing unmarked is harmed: Type 3, TrueType and CFF subsets, check boxes in every state, layers and links render the same on every unmarked page", async () => {
  const tt = [..."SENITVKAB"], cf = ["S", "E", "N", "I", "T", "V", "K", "A"];
  const src = await PDFDocument.create(), ctx = src.context;
  const fTT = type0(src, tt), fCF = type1c(src, cf), f3 = type3(src, ["A", "B", "C"]), helv = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
  const ocg = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText("Notes layer") })), off = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText("Hidden layer") }));
  src.catalog.set(N("OCProperties"), ctx.obj({ OCGs: [ocg, off], D: ctx.obj({ ON: [ocg], OFF: [off] }) }));
  const res = () => ctx.obj({ Font: ctx.obj({ TT: fTT, CF: fCF, T3: f3, H: helv }), Properties: ctx.obj({ L1: ocg, L2: off }) });
  const hex = (codes: number[], w: number) => codes.map((c) => c.toString(16).padStart(w, "0")).join("");
  const pagesContent = [
    `BT /TT 24 Tf 50 700 Td <${hex([1, 2, 3, 1], 4)}> Tj ET BT /CF 24 Tf 50 600 Td <${hex([1, 2, 3], 2)}> Tj ET BT /H 12 Tf 50 300 Td (Page one keeps this) Tj ET`,
    `BT /TT 24 Tf 50 700 Td <${hex([7, 8, 9, 4, 5], 4)}> Tj ET BT /CF 24 Tf 50 600 Td <${hex([7, 8, 4, 5], 2)}> Tj ET BT /T3 24 Tf 50 500 Td <010203> Tj ET /OC /L1 BDC BT /H 14 Tf 50 400 Td (In a layer) Tj ET EMC /OC /L2 BDC BT /H 14 Tf 50 380 Td (Hidden) Tj ET EMC`,
    `BT /TT 24 Tf 50 700 Td <${hex([6, 4, 9], 4)}> Tj ET BT /CF 24 Tf 50 600 Td <${hex([6, 8], 2)}> Tj ET BT /T3 24 Tf 50 500 Td <0302> Tj ET`,
  ];
  for (const c of pagesContent) { const p = src.addPage([612, 792]); p.node.set(N("Resources"), res()); p.node.set(N("Contents"), ctx.register(ctx.flateStream(c))); }
  // check boxes in every state, and a named and an explicit destination
  const form = src.getForm(), states: [string, string][] = [["Yes", "Yes"], ["Off", "Yes"], ["A", "A"]];
  states.forEach(([as, on], i) => {
    const onAp = ctx.register(ctx.flateStream("0 g 3 3 10 10 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 16, 16] } as never)), offAp = ctx.register(ctx.flateStream("0.5 G 0.5 0.5 15 15 re S", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 16, 16] } as never));
    const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Btn", T: PDFString.of(`Box${i}`), V: N(as), AS: N(as), Rect: [300 + 30 * i, 300, 316 + 30 * i, 316], AP: ctx.obj({ N: ctx.obj({ [on]: onAp, Off: offAp }) }), F: 4, P: src.getPage(1).ref }));
    (src.getPage(1).node.Annots() ?? (src.getPage(1).node.set(N("Annots"), ctx.obj([])), src.getPage(1).node.Annots()!)).push(w);
    form.acroForm.dict.lookup(N("Fields"), PDFArray).push(w);
  });
  src.getPage(2).node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 100, 200, 120], Dest: PDFString.of("two"), Border: [0, 0, 1] })), ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 130, 200, 150], Dest: [src.getPage(1).ref, N("XYZ"), 0, 700, 1.5], Border: [0, 0, 1] }))]));
  src.catalog.set(N("Names"), ctx.obj({ Dests: ctx.obj({ Names: [PDFString.of("two"), ctx.obj([src.getPage(1).ref, N("Fit")])] }) }));
  const bytes0 = await src.save();
  // redact one unrelated area on page 1: the TrueType and CFF words there (their fonts are scrubbed), nothing else
  const mark: Rect = [45, 590, 160, 140];
  const { bytes, report } = await redactKeeping(bytes0, [{ page: 0, rects: [mark] }]);
  assert.deepEqual(report.pictures, []);
  for (const p of [1, 2]) assert.equal(await diffPages(bytes0, bytes, p), 0, `page ${p + 1} draws exactly as it did`);
  assert.equal(await diffPages(bytes0, bytes, 0, [mark]), 0, "and page 1 outside the box");
  assert.ok(await diffPages(bytes0, bytes, 0) > 1000, "(the comparison does see the box)");
  assert.match((await pdfjsPages(bytes))[0].text, /Page one keeps this/);
  // and what a render doesn't show: where the links go, each check box's states
  const out = await reopen(bytes), p2 = out.getPage(1).ref.toString();
  const dests = out.getPage(2).node.Annots()!.asArray().map((a) => { const d = out.context.lookup(a, PDFDict).lookup(N("Dest")); return d instanceof PDFArray ? d.asArray().map(String) : String(d); });
  assert.deepEqual(dests, [[p2, "/Fit"], [p2, "/XYZ", "0", "700", "1.5"]], "the named destination resolved whole, the explicit one kept whole");
  const boxes = out.getPage(1).node.Annots()!.asArray().map((a) => out.context.lookup(a, PDFDict)).map((w) => [String(w.get(N("AS"))), w.lookup(N("AP"), PDFDict).lookup(N("N"), PDFDict).keys().map(String).sort()]);
  assert.deepEqual(boxes, [["/Yes", ["/Off", "/Yes"]], ["/Off", ["/Off", "/Yes"]], ["/A", ["/A", "/Off"]]]);
  assert.equal(report.fonts, 3, "both subsets lost glyphs only page 1 drew (and the hidden layer's Helvetica, its words: round 13)");
});
