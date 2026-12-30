// Office → PDF: the sixth review of redaction. Two changes of approach first:
//  A. descriptive text is read in every form a reader might show it in (decoded escapes, "+" both ways, host names
//     normalised, NFC, case-folded) and a match replaces the whole item, never a span inside it;
//  B. the glyph guard: every code a changed font's kept text uses is drawn alone, in black, before and after the scrub.
// Then the ten findings: fonts chosen by a graphics state, encoded host names, "C++", characters outside the BMP in the
// page search, a field's other widgets kept when one goes into a picture, ToUnicode usecmap, seac worked out with
// arithmetic, mixed escapes, words that were separate kept separate, and /DA never treated as words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString, decodePDFRawStream } from "@cantoo/pdf-lib";
import { findText, redact, type RedactOptions } from "../src/office/pdf/redact.ts";
import { withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { readCff, readSfnt, scrubFonts, writeSfnt } from "../src/office/pdf/fontscrub.ts";
import { formsOf, holds, matcher } from "../src/office/pdf/terms.ts";
import { cff, trueType, type0, type1c } from "./office-pdf-fonts.ts";
import { pdfjsPages, rawText, reopen, redactKeeping } from "./office-pdf-helpers.ts";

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
const glyphLengths = (prog: Uint8Array) => { const sf = readSfnt(prog)!, loca = sf.tables.get("loca")!, dv = new DataView(loca.buffer, loca.byteOffset, loca.length); return Array.from({ length: loca.length / 4 - 1 }, (_, g) => dv.getUint32(4 * g + 4) - dv.getUint32(4 * g)); };
const linkCount = (doc: PDFDocument, page = 0) => (doc.getPage(page).node.Annots()?.asArray() ?? []).filter((r) => doc.context.lookup(r, PDFDict).get(N("Subtype")) === N("Link")).length;
async function dark(bytes: Uint8Array, page: number): Promise<number> {
  const d = await pdfjsReader.open(await withoutBoxes(bytes));
  try { const im = await d.render(page, { scale: 1, annotations: true, allLayers: false }); let n = 0; for (let k = 0; k < im.rgba.length; k += 4) if (im.rgba[k] < 128) n++; return n; } finally { await d.close(); }
}
/** Pages with a Helvetica line, and links (by URI) on page 1. */
const withLinks = (line: string, uris: string[], more?: (doc: PDFDocument) => void) => pages([[`BT /F1 14 Tf 50 700 Td (${line}) Tj ET`, (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
  const ctx = doc.context;
  doc.getPage(0).node.set(N("Annots"), ctx.obj(uris.map((u, k) => ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 100 + 30 * k, 200, 120 + 30 * k], A: ctx.obj({ S: "URI", URI: PDFString.of(u) }) })))));
  more?.(doc);
});
const boxOver = async (src: Uint8Array, words: string) => { const h = await findText(src, [words], undefined, true); assert.ok(h.length, `(${words} is on the page)`); return h.map((x) => ({ page: x.page, rects: x.rects })); };

// ── A: whole items, every form ───────────────────────────
test("A: a string holding the words is replaced whole: a field's value and default cleared, a choice, a layer's name, a label's prefix, the title, a bookmark", async () => {
  const src = await pages([["/OC /L1 BDC BT /F1 14 Tf 50 700 Td (Ada Quill) Tj ET EMC", (doc) => {
    const ctx = doc.context, ocg = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText("Layer for ADA") }));
    doc.catalog.set(N("OCProperties"), ctx.obj({ OCGs: [ocg], D: ctx.obj({ ON: [ocg] }) }));
    return { Font: ctx.obj({ F1: helv(doc) }), Properties: ctx.obj({ L1: ocg }) };
  }]], (doc) => {
    const ctx = doc.context, p = doc.getPage(0), form = doc.getForm();
    const t = form.createTextField("Who"); t.setText("Patient: Ada Quill"); t.addToPage(p, { x: 300, y: 400, width: 200, height: 20 }); t.acroField.dict.set(N("DV"), PDFString.of("ada"));
    const d = form.createDropdown("Pick"); d.addOptions(["Ada%20Quill", "Other"]); d.addToPage(p, { x: 300, y: 350, width: 150, height: 20 });
    doc.catalog.set(N("PageLabels"), ctx.obj({ Nums: [0, ctx.obj({ S: "D", P: PDFHexString.fromText("Quill-") })] }));
    const item = ctx.register(ctx.obj({ Title: PDFHexString.fromText("Notes on Ádá"), Dest: [p.ref, N("Fit")] })), root = ctx.register(ctx.obj({ Type: "Outlines", First: item, Last: item, Count: 1 }));
    (ctx.lookup(item) as PDFDict).set(N("Parent"), root); doc.catalog.set(N("Outlines"), root);
    doc.setTitle("About Ada");
  });
  const onPage = (await boxOver(src, "Ada Quill")).filter((m) => m.rects.every((r) => r[1] > 600)); // (the page's words: the search also finds the field showing them, which would take the field whole)
  const { bytes } = await redactKeeping(src, onPage, { keepTitle: true });
  const out = await reopen(bytes), who = out.getForm().getTextField("Who");
  assert.equal(who.acroField.dict.get(N("V")), undefined, "the value is cleared, not edited"); assert.equal(who.acroField.dict.get(N("DV")), undefined);
  assert.deepEqual(out.getForm().getDropdown("Pick").getOptions(), ["[redacted]", "Other"], "the option escaped as Ada%20Quill is matched decoded");
  assert.equal(out.catalog.lookup(N("OCProperties"), PDFDict).lookup(N("OCGs"), PDFArray).lookup(0, PDFDict).lookup(N("Name"), PDFHexString).decodeText(), "[redacted]");
  assert.equal(out.catalog.lookup(N("PageLabels"), PDFDict).lookup(N("Nums"), PDFArray).lookup(1, PDFDict).get(N("P")), undefined, "the label's prefix is emptied");
  assert.equal(out.getTitle(), "[redacted]");
  assert.equal(out.catalog.lookup(N("Outlines"), PDFDict).lookup(N("First"), PDFDict).lookup(N("Title"), PDFHexString).decodeText(), "Notes on Ádá", "(a different word: Ádá isn't Ada)");
  const forms = formsOf("A%2BB+C");
  assert.ok(forms.includes("a+b+c") && forms.includes("a+b c"), "decoded, \"+\" both ways, folded");
});

// ── 1: a font chosen by a graphics state ─────────────────
test("R6-1 text drawn in a font a graphics state chooses (/ExtGState /G << /Font [font 20] >>, /G gs) is cut, measured, and its font scrubbed", async () => {
  let f: PDFRef | null = null;
  const gsRes = (doc: PDFDocument) => ({ ExtGState: doc.context.obj({ G: doc.context.obj({ Type: "ExtGState", Font: [f!, 20] }) }) });
  const src = await pages([[`/G gs BT 50 700 Td <${hex4([1, 2, 3, 4, 5, 6, 7, 8, 9])}> Tj ET`, (doc) => { f = type0(doc, [..."SENSITIVEK"]); return gsRes(doc); }], [`/G gs BT 50 700 Td <000A> Tj ET`, gsRes]]);
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 230, 30]] }]);
  assert.equal((await pdfjsPages(bytes))[0].text.trim(), "", "the text under the box is gone");
  assert.equal(report.fonts, 1, "the font the graphics state chose is found and scrubbed");
  const out = await reopen(bytes), font = out.getPage(1).node.Resources()!.lookup(N("ExtGState"), PDFDict).lookup(N("G"), PDFDict).lookup(N("Font"), PDFArray).lookup(0, PDFDict);
  const tu = text(decode(font.lookup(N("ToUnicode")))).toUpperCase(), len = glyphLengths(decode(descOf(font).lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile2"))));
  for (let c = 1; c <= 9; c++) { assert.ok(!tu.includes(`<000${c}>`), `no ToUnicode entry for code ${c}`); assert.equal(len[c], 0, `glyph ${c} is empty`); }
  assert.ok(len[10] > 0); assert.equal((await pdfjsPages(bytes))[1].text.trim(), "K");
});

// ── 2, 3, 8: addresses read in every form ────────────────
test("R6-2 a boxed host name takes every link to it, however the host is written: %-escaped, with a trailing dot, in punycode", async () => {
  const src = await withLinks("alice.example and more", ["https://%61lice.example/", "https://alice.example./x", "https://ALICE.EXAMPLE/", "https://xn--mnchen-3ya.example/", "https://bob.example/"]);
  const { bytes } = await redactKeeping(src, await boxOver(src, "alice.example"), { terms: ["münchen.example"] }); // (a host typed in the search: matched against punycode decoded)
  const out = await reopen(bytes);
  assert.equal(linkCount(out), 1, "only the link to bob.example stays");
});
test("R6-3 a boxed \"C++\" takes a link whose path is /C++ (a \"+\" read as itself as well as a space)", async () => {
  const src = await withLinks("Learn C++ now", ["https://example.com/C++", "https://example.com/learn"]);
  const { bytes } = await redactKeeping(src, await boxOver(src, "C++"));
  assert.equal(linkCount(await reopen(bytes)), 1);
});
test("R6-8 mixed escapes: a link to /%C3%A9%2F%41%64%61 (é/Ada) holds \"Ada\" and goes whole; nothing is left half-edited", async () => {
  const src = await withLinks("Ada", ["https://example.com/%C3%A9%2F%41%64%61"]);
  const { bytes } = await redact(src, await boxOver(src, "Ada"));
  assert.equal(linkCount(await reopen(bytes)), 0);
  assert.ok(!(await rawText(bytes)).includes("%2redacted") && !(await rawText(bytes)).includes("%41%64%61"));
});

// ── 4: characters outside the BMP ────────────────────────
test("R6-4 the page search keeps one index space: with 😀 (a surrogate pair) and combining accents before it, \"Ada\" marks exactly A, d, a", async () => {
  const chars = ["😀", " ", "R", "é", "s", "u", "m", "é", " ", "A", "d", "a", " ", "Z"];
  // three lines (so what's left of each is a text item of its own for the second reader): "😀 Résumé", "Ada", "Z"
  const src = await pages([[`BT /F0 20 Tf 50 700 Td <${hex4([1, 2, 3, 4, 5, 6, 7, 8])}> Tj ET BT /F0 20 Tf 50 650 Td <${hex4([10, 11, 12])}> Tj ET BT /F0 20 Tf 50 600 Td <${hex4([14])}> Tj ET`, (doc) => ({ Font: doc.context.obj({ F0: type0(doc, chars, "ASTRAL") }) })]]);
  const hits = await findText(src, ["Ada"]);
  assert.equal(hits.length, 1); assert.equal(hits[0].text, "Ada");
  assert.deepEqual(hits[0].rects.map((r) => r.map(Math.round)), [[50, 646, 36, 20]], "the mark is A, d and a: from x 50, three glyphs wide");
  const { bytes, report } = await redact(src, hits.map((h) => ({ page: h.page, rects: h.rects })), { terms: ["Ada"] });
  assert.deepEqual(report.pictures, []);
  const t = (await pdfjsPages(bytes))[0].text;
  assert.ok(t.includes("😀") && t.includes("Z") && t.includes("sum"), `the rest stays (${t})`);
  assert.ok(!/[Ada]/.test(t), `A, d and a are gone, and only they (${t})`);
});

// ── 5: a field's other widgets ───────────────────────────
test("R6-5 a field with a widget in a font that can't stay: that widget goes into its page's picture, the field keeps its widget elsewhere, set in Helvetica", async () => {
  let t1: PDFRef | null = null;
  const fake = (doc: PDFDocument) => {
    const ctx = doc.context, file = ctx.register(ctx.stream("%!PS-AdobeFont-1.0: FakeSENSITIVE 001.000\n", { Length1: 40, Length2: 0, Length3: 0 } as never));
    const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N("ABCDEF+Fake"), Flags: 32, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile: file }));
    return ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: N("ABCDEF+Fake"), FirstChar: 32, LastChar: 126, Widths: new Array(95).fill(600), FontDescriptor: fd, Encoding: "WinAnsiEncoding" }));
  };
  const src = await pages([["BT /F1 20 Tf 50 700 Td (SECRET) Tj ET", (doc) => { t1 = fake(doc); return { Font: doc.context.obj({ F1: t1 }) }; }], ["", () => ({})], ["", () => ({})]], (doc) => {
    const ctx = doc.context, h = helv(doc);
    const ap = (font: PDFRef, name: string) => ctx.register(ctx.flateStream(`/Tx BMC BT /${name} 12 Tf 0 g 2 6 Td (Safe value) Tj ET EMC`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 20], Resources: ctx.obj({ Font: ctx.obj({ [name]: font }) }) } as never));
    const field = ctx.register(ctx.obj({ FT: "Tx", T: PDFString.of("SAFE"), V: PDFString.of("Safe value"), DA: PDFString.of("/F1 12 Tf 0 g") }));
    const w2 = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", Rect: [50, 500, 250, 520], Parent: field, P: doc.getPage(1).ref, AP: ctx.obj({ N: ap(t1!, "F1") }), F: 4 }));
    const w3 = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", Rect: [50, 500, 250, 520], Parent: field, P: doc.getPage(2).ref, AP: ctx.obj({ N: ap(h, "Helv") }), F: 4 }));
    (ctx.lookup(field) as PDFDict).set(N("Kids"), ctx.obj([w2, w3]));
    doc.getPage(1).node.set(N("Annots"), ctx.obj([w2])); doc.getPage(2).node.set(N("Annots"), ctx.obj([w3]));
    doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: [field], DR: ctx.obj({ Font: ctx.obj({ F1: t1!, Helv: h }) }), DA: PDFString.of("/Helv 0 Tf 0 g") }));
  });
  assert.ok(await dark(src, 2) > 0, "(page 3's widget shows its value in the source)");
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 200, 30]] }], { dpi: 72 });
  assert.ok(report.pictures.find((p) => p.page === 1)?.why.includes("a font that can't be cleaned"));
  const out = await reopen(bytes), field = out.getForm().getTextField("SAFE");
  assert.equal(field.acroField.getWidgets().length, 1, "the field keeps its widget on page 3");
  assert.equal(out.getPage(2).node.Annots()?.size(), 1);
  assert.match((field.acroField.dict.lookup(N("DA")) as PDFString).decodeText(), /^\/Helv 12 Tf/, "its default appearance is Helvetica now");
  assert.ok(await dark(bytes, 2) > 0, "page 3's widget still shows the value");
  assert.ok(!(await rawText(bytes)).includes("FakeSENSITIVE"));
});

// ── 6: ToUnicode usecmap ─────────────────────────────────
const tuWith = (doc: PDFDocument, body: string, dict: Record<string, unknown> = {}) => doc.context.register(doc.context.flateStream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def /CMapType 2 def\n${body}\nendcmap CMapName currentdict /CMap defineresource pop end end`, dict as never));
test("R6-6 a ToUnicode built on another: an embedded base is written out in full (the unmarked code keeps its A); a predefined one makes the font unclean", async () => {
  const chars = [..."SENSITIVEKA"];
  const make = (tu: (doc: PDFDocument) => PDFRef) => { let f: PDFRef | null = null; return pages([[`BT /F0 20 Tf 50 700 Td <${hex4([1, 2, 3, 4, 5, 6, 7, 8, 9])}> Tj ET`, (doc) => { f = type0(doc, chars, "TUBASE"); (doc.context.lookup(f) as PDFDict).set(N("ToUnicode"), tu(doc)); return { Font: doc.context.obj({ F0: f }) }; }], [`BT /F0 20 Tf 50 700 Td <000B> Tj ET`, () => ({ Font: { F0: f! } })]]); };
  // an embedded base: code 0x000B → A is only in the base
  const base = await make((doc) => tuWith(doc, "1 begincodespacerange <0000> <FFFF> endcodespacerange\n1 beginbfchar <0001> <0053> endbfchar", { UseCMap: tuWith(doc, `1 begincodespacerange <0000> <FFFF> endcodespacerange\n11 beginbfchar ${[..."SENSITIVEKA"].map((ch, k) => `<${(k + 1).toString(16).padStart(4, "0")}> <${ch.charCodeAt(0).toString(16).padStart(4, "0")}>`).join(" ")} endbfchar`) }));
  const r1 = await redactKeeping(base, [{ page: 0, rects: [[45, 690, 230, 30]] }]);
  assert.deepEqual(r1.report.pictures, []);
  assert.equal((await pdfjsPages(r1.bytes))[1].text.trim(), "A", "the unmarked code still reads A");
  const tu = text(decode(fontOn(await reopen(r1.bytes), 1, "F0").lookup(N("ToUnicode")))).toUpperCase();
  assert.ok(tu.includes("<000B> <0041>") && !tu.includes("<0001>") && !tu.includes("USECMAP"));
  // a predefined base this doesn't carry
  const pre = await make((doc) => tuWith(doc, "/Adobe-Japan1-UCS2 usecmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n1 beginbfchar <0001> <0053> endbfchar"));
  const r2 = await redactKeeping(pre, [{ page: 0, rects: [[45, 690, 230, 30]] }], { dpi: 72 });
  assert.ok(r2.report.pictures.find((p) => p.page === 1)?.why.includes("a font that can't be cleaned"), "the page that still uses it becomes a picture");
});

// ── 7 and B: a seac worked out with arithmetic, a light glyph ──
test("R6-7 a seac whose accent is computed (190 4 add): É keeps E and acute; nothing becomes a picture", async () => {
  const names = ["S", "E", "N", "I", "T", "V", "acute", "Eacute"], prog = cff(names, 600, { Eacute: ["E", "acute"] }, true);
  let f: PDFRef | null = null;
  const src = await pages([["BT /F1 20 Tf 50 700 Td <0102030104050406> Tj ET", (doc) => { f = type1c(doc, names, "ARITH", prog); return { Font: doc.context.obj({ F1: f }) }; }], ["0.95 g BT /F1 20 Tf 50 700 Td <08> Tj ET", () => ({ Font: { F1: f! } })]]);
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 200, 30]] }]);
  assert.deepEqual(report.pictures, []);
  const c = readCff(decode(fontOn(await reopen(bytes), 1, "F1").lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile3"))))!;
  assert.ok(c.cs[2].length > 1 && c.cs[7].length > 1, "E and acute stay, as the parts of É");
  for (const g of [1, 3, 4, 5, 6]) assert.deepEqual(Array.from(c.cs[g]), [14]);
});
const HARMED = "a font that couldn't be cleaned without changing other text";
test("B: the glyph guard catches a scrub that takes a kept glyph painted almost white (0.95 g), which a page compare at 24 levels would miss", async () => {
  const chars = [..."SENTK"];
  let f: PDFRef | null = null;
  const src = await pages([[`BT /F0 20 Tf 50 700 Td <${hex4([1, 2, 3, 4])}> Tj ET`, (doc) => { f = type0(doc, chars, "LIGHT"); return { Font: doc.context.obj({ F0: f }) }; }], [`0.95 g BT /F0 20 Tf 50 700 Td <0005> Tj ET`, () => ({ Font: { F0: f! } })]]);
  const testScrub: RedactOptions["testScrub"] = (doc, removed) => {
    const sc = scrubFonts(doc, removed), font = fontOn(doc, 1, "F0"), ref = descOf(font).lookup(N("FontDescriptor"), PDFDict).get(N("FontFile2")) as PDFRef;
    const sf = readSfnt(decode(doc.context.lookup(ref)))!, loca = sf.tables.get("loca")!, dv = new DataView(loca.buffer, loca.byteOffset, loca.length), n = loca.length / 4 - 1;
    const nl = new Uint8Array(loca.length), nv = new DataView(nl.buffer); let o = 0; const parts: Uint8Array[] = [], glyf = sf.tables.get("glyf")!;
    for (let k = 0; k < n; k++) { nv.setUint32(4 * k, o); if (k !== 5) { const p = glyf.slice(dv.getUint32(4 * k), dv.getUint32(4 * k + 4)); parts.push(p); o += p.length; } } nv.setUint32(4 * n, o);
    const ng = new Uint8Array(o); let q = 0; for (const p of parts) { ng.set(p, q); q += p.length; }
    sf.tables.set("glyf", ng); sf.tables.set("loca", nl); doc.context.assign(ref, doc.context.flateStream(writeSfnt(sf), { Length1: 0 } as never));
    return sc;
  };
  const { report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 200, 30]] }], { dpi: 72, testScrub });
  assert.ok(report.pictures.find((p) => p.page === 1)?.why.includes(HARMED), "the light K's page becomes a picture: its font was harmed");
});

// ── 9: words that were separate ──────────────────────────
test("R6-9 a phrase's words stay separate: \"Al Li\" matches \"Al Li\" and \"Al-Li\", never \"Alli\"", async () => {
  const m = matcher(["Al Li"]);
  assert.equal(m.test("Alli"), false); assert.equal(m.test("Al Li"), true); assert.equal(m.test("Al-Li"), true); assert.equal(m.test("Al Li"), true);
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Al Li) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, p = doc.getPage(0), a = ctx.register(ctx.obj({ Title: PDFHexString.fromText("Alli notes"), Dest: [p.ref, N("Fit")] })), b = ctx.register(ctx.obj({ Title: PDFHexString.fromText("Al-Li"), Dest: [p.ref, N("Fit")] }));
    const root = ctx.register(ctx.obj({ Type: "Outlines", First: a, Last: b, Count: 2 }));
    for (const [x, extra] of [[a, { Next: b }], [b, { Prev: a }]] as const) { const d = ctx.lookup(x) as PDFDict; d.set(N("Parent"), root); for (const [k, v] of Object.entries(extra)) d.set(N(k), v); }
    doc.catalog.set(N("Outlines"), root);
  });
  const { bytes } = await redactKeeping(src, await boxOver(src, "Al Li"));
  const first = (await reopen(bytes)).catalog.lookup(N("Outlines"), PDFDict).lookup(N("First"), PDFDict);
  assert.equal(first.lookup(N("Title"), PDFHexString).decodeText(), "Alli notes");
  assert.equal(first.lookup(N("Next"), PDFDict).lookup(N("Title"), PDFHexString).decodeText(), "[redacted]");
});

// ── 10: /DA is never words ───────────────────────────────
test("R6-10 boxing \"24\" leaves every /DA alone: the field's, the widget's and the form's \"/Helv 24 Tf 0 g\"", async () => {
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Room 24) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, h = helv(doc), p = doc.getPage(0);
    const parent = ctx.register(ctx.obj({ FT: "Tx", T: PDFString.of("Room"), DA: PDFString.of("/Helv 24 Tf 0 g") }));
    const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", Rect: [300, 400, 500, 430], Parent: parent, P: p.ref, DA: PDFString.of("/Helv 24 Tf 0 g"), F: 4 }));
    (ctx.lookup(parent) as PDFDict).set(N("Kids"), ctx.obj([w])); p.node.set(N("Annots"), ctx.obj([w]));
    doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: [parent], DA: PDFString.of("/Helv 24 Tf 0 g"), DR: ctx.obj({ Font: ctx.obj({ Helv: h }) }) }));
  });
  const { bytes } = await redactKeeping(src, await boxOver(src, "24"));
  const out = await reopen(bytes), form = out.catalog.lookup(N("AcroForm"), PDFDict), f = form.lookup(N("Fields"), PDFArray).lookup(0, PDFDict), w = out.getPage(0).node.Annots()!.lookup(0, PDFDict);
  for (const d of [form, f, w]) assert.equal((d.lookup(N("DA")) as PDFString | PDFHexString).decodeText(), "/Helv 24 Tf 0 g");
  assert.equal(holds(matcher(["24"]), "/Helv 24 Tf 0 g"), true, "(the words would match: only the rule keeps it)");
});
