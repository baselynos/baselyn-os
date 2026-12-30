// Office → PDF: the tenth review of redaction. What a removed annotation draws is removed text for the fonts too; text
// is joined by where its glyphs are (one joiner for the page, forms and appearances); a /DA is written from its tokens
// alone, so a comment can't carry words through; and a whole address or a host with a port is matched by origin and
// host:port, read by the WHATWG URL parser on both sides.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString, decodePDFRawStream } from "@cantoo/pdf-lib";
import { findText, redact } from "../src/office/pdf/redact.ts";
import { verifyRedaction, withoutBoxes } from "../src/office/pdf/verify.ts";
import { holds, matcher } from "../src/office/pdf/terms.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { Joiner, daNormal, gapBetween, type Placed } from "../src/office/pdf/content.ts";
import { readSfnt } from "../src/office/pdf/fontscrub.ts";
import { type0 } from "./office-pdf-fonts.ts";
import { pdfjsPages, rawText, reopen, redactKeeping, resourceOf } from "./office-pdf-helpers.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
const decode = (s: unknown) => decodePDFRawStream(s as PDFRawStream).decode();
type Res = Record<string, unknown>;
async function pages(list: [string, (doc: PDFDocument) => Res][], more?: (doc: PDFDocument) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [content, res] of list) { const p = doc.addPage([612, 792]); p.node.set(N("Resources"), doc.context.obj(res(doc) as never)); p.node.set(N("Contents"), doc.context.register(doc.context.flateStream(content))); }
  more?.(doc);
  return doc.save();
}
const helv = (doc: PDFDocument) => doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
const addAnnots = (doc: PDFDocument, annots: Record<string, unknown>[]) => { const p = doc.getPage(0).node, had = p.Annots()?.asArray() ?? []; p.set(N("Annots"), doc.context.obj([...had, ...annots.map((a) => doc.context.register(doc.context.obj(a as never)))])); };
const links = (uris: string[]) => uris.map((u, k) => ({ Type: "Annot", Subtype: "Link", Rect: [50, 100 + 30 * k, 200, 120 + 30 * k], A: { S: "URI", URI: PDFString.of(u) } }));
const linksLeft = (doc: PDFDocument) => (doc.getPage(0).node.Annots()?.asArray() ?? []).map((r) => doc.context.lookup(r, PDFDict)).filter((a) => a.get(N("Subtype")) === N("Link")).map((a) => (a.lookup(N("A"), PDFDict).lookup(N("URI")) as PDFString).decodeText());
const glyphLengths = (prog: Uint8Array) => { const sf = readSfnt(prog)!, loca = sf.tables.get("loca")!, dv = new DataView(loca.buffer, loca.byteOffset, loca.length); return Array.from({ length: loca.length / 4 - 1 }, (_, g) => dv.getUint32(4 * g + 4) - dv.getUint32(4 * g)); };
async function diffPages(a: Uint8Array, b: Uint8Array, page: number, skip: Rect[] = []): Promise<number> {
  const da = await pdfjsReader.open(a), db = await pdfjsReader.open(await withoutBoxes(b));
  try {
    const ia = await da.render(page, { scale: 2, annotations: true, allLayers: false }), ib = await db.render(page, { scale: 2, annotations: true, allLayers: false });
    const s = ia.scale, top = ia.view[3], out = (k: number) => { const x = (k / 4) % ia.w / s + ia.view[0], y = top - Math.floor(k / 4 / ia.w) / s; return !skip.some((r) => x >= r[0] - 2 && x <= r[0] + r[2] + 2 && y >= r[1] - 2 && y <= r[1] + r[3] + 2); };
    let n = 0; for (let k = 0; k < ia.rgba.length; k += 4) if (out(k) && Math.max(Math.abs(ia.rgba[k] - ib.rgba[k]), Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]), Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2])) > 24) n++;
    return n;
  } finally { await da.close(); await db.close(); }
}

// ── 1: what a removed annotation draws leaves the fonts ──
test("R10-1 a comment drawing SENSITIVE in a font the page's K also uses: the comment goes, and so do its glyphs from the font", async () => {
  let f: PDFRef | null = null;
  const mark: Rect = [295, 495, 260, 40];
  const src = await pages([["BT /F0 20 Tf 50 300 Td <000A> Tj ET", (doc) => { f = type0(doc, [..."SENSITIVEK"]); return { Font: doc.context.obj({ F0: f }) }; }]], (doc) => {
    const ctx = doc.context;
    const ap = ctx.register(ctx.flateStream("q /X Do Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 250, 30], Resources: ctx.obj({ XObject: ctx.obj({ X: ctx.register(ctx.flateStream(`BT /F0 20 Tf 4 6 Td <${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => c.toString(16).padStart(4, "0")).join("")}> Tj ET`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 250, 30], Resources: ctx.obj({ Font: ctx.obj({ F0: f! }) }) } as never)) }) }) } as never));
    addAnnots(doc, [{ Type: "Annot", Subtype: "FreeText", Rect: [300, 500, 550, 530], Contents: PDFString.of("note"), DA: PDFString.of("/F0 20 Tf 0 g"), F: 4, AP: { N: ap } }]);
  });
  const { bytes, report } = await redact(src, [{ page: 0, rects: [mark] }]);
  assert.deepEqual(report.pictures, []);
  const out = await reopen(bytes), font = resourceOf(out, 0, "Font", "F0") as PDFDict;
  assert.equal(out.getPage(0).node.Annots(), undefined, "the comment went");
  const tu = new TextDecoder("latin1").decode(decode(font.lookup(N("ToUnicode")))).toUpperCase();
  for (let c = 1; c <= 9; c++) assert.ok(!tu.includes(`<000${c}>`), `no ToUnicode entry for code ${c}`);
  const len = glyphLengths(decode(font.lookup(N("DescendantFonts"), PDFArray).lookup(0, PDFDict).lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile2"))));
  for (let g = 1; g <= 9; g++) assert.equal(len[g], 0, `glyph ${g} is empty`); assert.ok(len[10] > 0, "K stays");
  assert.ok(report.fonts >= 1);
  assert.equal(await diffPages(src, bytes, 0, [mark]), 0, "the page's K draws as before");
});

test("R10-1b a comment drawing in a font that can't be cleaned, which another page's text also uses: that page becomes a picture and the font leaves the file", async () => {
  let t1: PDFRef | null = null;
  const fake = (doc: PDFDocument) => {
    const ctx = doc.context, file = ctx.register(ctx.stream("%!PS-AdobeFont-1.0: FakeSENSITIVE 001.000\n", { Length1: 40, Length2: 0, Length3: 0 } as never));
    const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N("ABCDEF+Fake"), Flags: 32, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile: file }));
    return ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: N("ABCDEF+Fake"), FirstChar: 32, LastChar: 126, Widths: new Array(95).fill(600), FontDescriptor: fd, Encoding: "WinAnsiEncoding" }));
  };
  const src = await pages([
    ["BT /F2 12 Tf 50 700 Td (Cover page) Tj ET", (doc) => { t1 = fake(doc); return { Font: doc.context.obj({ F2: helv(doc) }) }; }],
    ["BT /F1 20 Tf 50 700 Td (Kept words) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: t1! }) })],
  ], (doc) => {
    const ctx = doc.context, ap = ctx.register(ctx.flateStream("BT /F1 20 Tf 4 6 Td (SECRET) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 250, 30], Resources: ctx.obj({ Font: ctx.obj({ F1: t1! }) }) } as never));
    addAnnots(doc, [{ Type: "Annot", Subtype: "FreeText", Rect: [300, 500, 550, 530], DA: PDFString.of("/Helv 12 Tf 0 g"), F: 4, AP: { N: ap } }]);
  });
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[295, 495, 260, 40]] }], { dpi: 72 });
  assert.deepEqual(report.pictures.map((p) => p.page), [1], "the page that shares the font, not the cover");
  assert.ok(report.pictures[0].why.includes("a font that can't be cleaned"));
  assert.ok(!(await rawText(bytes)).includes("FakeSENSITIVE"), "the font's program is gone from the file");
  assert.equal((await pdfjsPages(bytes))[1].images, 1);
});

// ── 2: text joined by where it is ────────────────────────
test("R10-2 an appearance drawing (Ad) Tj (a) Tj reads as \"Ada\", as it looks: the title and the /Ada link go", async () => {
  const src = await pages([["BT /F1 12 Tf 50 650 Td (Page text) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, h = helv(doc);
    const ap = ctx.register(ctx.flateStream("BT /F1 12 Tf 4 6 Td (Ad) Tj (a) Tj ET BT /F1 12 Tf 4 20 Td (Qu) Tj 13.344 0 Td (ill) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 150, 30], Resources: ctx.obj({ Font: ctx.obj({ F1: h }) }) } as never));
    addAnnots(doc, [{ Type: "Annot", Subtype: "FreeText", Rect: [300, 500, 450, 530], DA: PDFString.of("/Helv 12 Tf 0 g"), F: 4, AP: { N: ap } }, ...links(["https://example.com/Ada", "https://example.com/Quill", "https://example.com/other"])]);
    doc.setTitle("Ada");
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[295, 495, 160, 40]] }], { keepTitle: true });
  const out = await reopen(bytes);
  assert.equal(out.getTitle(), "[redacted]");
  assert.deepEqual(linksLeft(out), ["https://example.com/other"], "\"Ada\" and \"Quill\" (drawn in two pieces, moved by Td) read whole");
});

test("R10-2b the joiner works in user space against the font's space width, and reads an unsure gap both ways for the words a box takes out", async () => {
  const at = (x: number, w = 6, y = 0): Placed => ({ o: [x, y], e: [x + w, y], d: [1, 0], em: 12, sp: 3.3, box: [x, y, w, 10] });
  assert.equal(gapBetween(at(0), at(6)), 0, "touching"); assert.equal(gapBetween(at(0), at(6.3)), 0, "kerned");
  assert.equal(gapBetween(at(0), at(7.5)), 1, "tracking: either"); assert.equal(gapBetween(at(0), at(9)), 2, "a word space");
  assert.equal(gapBetween(at(0), at(0, 6, 20)), 2, "another line");
  const j = new Joiner(); j.push("A", at(0)); j.push("d", at(8)); j.push("a", at(16));
  assert.deepEqual(j.readings().sort(), ["A d a", "Ada"], "an unsure gap gives both readings");
  // on the page: a size-1 font scaled by Tm, a CTM scaled down (the word space is a TJ gap, no space glyph), letter-spacing
  const src = await pages([[[
    "BT /F1 1 Tf 12 0 0 12 50 650 Tm (Qu) Tj (ill) Tj ET",
    "q 0.5 0 0 0.5 0 0 cm BT /F1 24 Tf 100 1100 Td [(Ada) -333 (Lin)] TJ ET Q",
    "BT /F1 12 Tf 2 Tc 50 500 Td (Pat) Tj ET",
  ].join("\n"), (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) =>
    addAnnots(doc, links(["https://example.com/Quill", "https://example.com/Ada", "https://example.com/Lin", "https://example.com/AdaLin", "https://example.com/Pat", "https://example.com/other"])));
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[45, 490, 200, 180]] }]);
  assert.deepEqual(linksLeft(await reopen(bytes)), ["https://example.com/AdaLin", "https://example.com/other"], "Quill whole, Ada and Lin apart, Pat letter-spaced: all go");
});

// ── 3: a /DA written from its tokens ─────────────────────
test("R10-3 a /DA with a comment holding the words is written again from its tokens; a /DS holding them goes", async () => {
  assert.equal(daNormal("/F1 12 Tf % Ada\n0 g"), "/F1 12 Tf 0 g");
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Ada) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, h = helv(doc), p = doc.getPage(0);
    const field = ctx.register(ctx.obj({ FT: "Tx", T: PDFString.of("Room"), V: PDFString.of("Kept"), DA: PDFString.of("/Helv 12 Tf % Ada\n0 g"), DS: PDFString.of("/* Ada */ font: 12pt Helvetica") }));
    const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", Rect: [300, 400, 500, 430], Parent: field, P: p.ref, DA: PDFString.of("/Helv 12 Tf %Ada\r0 g"), F: 4 }));
    const free = ctx.register(ctx.obj({ Type: "Annot", Subtype: "FreeText", Rect: [300, 300, 500, 330], Contents: PDFString.of("kept note"), DA: PDFString.of("/Helv 12 Tf 0 g"), DS: PDFString.of("font-family: Ada; font-size: 12pt"), F: 4 }));
    (ctx.lookup(field) as PDFDict).set(N("Kids"), ctx.obj([w])); p.node.set(N("Annots"), ctx.obj([w, free]));
    doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: [field], DA: PDFString.of("/Helv 0 Tf % Ada\n0 g"), DR: ctx.obj({ Font: ctx.obj({ Helv: h }) }) }));
  });
  const { bytes } = await redactKeeping(src, (await findText(src, ["Ada"])).map((h) => ({ page: h.page, rects: h.rects })));
  const out = await reopen(bytes), form = out.catalog.lookup(N("AcroForm"), PDFDict), f = form.lookup(N("Fields"), PDFArray).lookup(0, PDFDict), annots = out.getPage(0).node.Annots()!.asArray().map((r) => out.context.lookup(r, PDFDict));
  const daOf = (d: PDFDict) => (d.lookup(N("DA")) as PDFString | PDFHexString).decodeText();
  assert.equal(daOf(form), "/Helv 0 Tf 0 g"); assert.equal(daOf(f), "/Helv 12 Tf 0 g"); assert.equal(daOf(annots[0]), "/Helv 12 Tf 0 g");
  assert.equal((f.lookup(N("DS")) as PDFString | PDFHexString).decodeText(), "font: 12pt Helvetica", "a style keeps its rules, not its comment");
  assert.equal(annots[1].get(N("DS")), undefined, "a style naming the words goes");
});
test("R10-3b the check lets a /DA through only as plain operators: one carrying a comment with the words is flagged", async () => {
  const bad = await pages([["", () => ({})]], (doc) => doc.catalog.set(N("AcroForm"), doc.context.obj({ Fields: [], DA: PDFString.of("/Helv 0 Tf % Ada\n0 g") })));
  assert.ok((await verifyRedaction(bad, { marks: new Map(), terms: [], strings: ["Ada"], reader: pdfjsReader })).file.some((m) => /words/.test(m)));
  const good = await pages([["", () => ({})]], (doc) => doc.catalog.set(N("AcroForm"), doc.context.obj({ Fields: [], DA: PDFString.of("/Helv 0 Tf 0 g") })));
  assert.deepEqual((await verifyRedaction(good, { marks: new Map(), terms: [], strings: ["Helv"], reader: pdfjsReader })).file.filter((m) => /words/.test(m)), [], "plain operators are never words");
});

// ── 4: whole addresses and hosts with ports ──────────────
test("R10-4 boxing \"https://example.com\" takes the links to that origin; \"example.com:8080\" the ones to that host and port", async () => {
  const src = await pages([["BT /F1 12 Tf 50 700 Td (https://example.com) Tj ET BT /F1 12 Tf 50 650 Td (example.com:8080) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) =>
    addAnnots(doc, links(["https://example.com", "https://example.com/page", "https://example.com:8080/help", "https://other.example/", "http://example.com/"])));
  const marks = [...(await findText(src, ["https://example.com"], undefined, true)), ...(await findText(src, ["example.com:8080"], undefined, true))].map((h) => ({ page: h.page, rects: h.rects }));
  assert.equal(marks.length, 2);
  const { bytes } = await redactKeeping(src, marks);
  assert.deepEqual(linksLeft(await reopen(bytes)), ["https://other.example/"], "another site stays (http://example.com/ is the same site since round 11)");
  // both sides read by the URL parser: case, a default port written or not, a trailing slash, a path term as a prefix
  const m = (t: string) => matcher([t]);
  assert.ok(holds(m("HTTPS://Example.COM:443"), "https://example.com/a?b", true));
  assert.ok(holds(m("example.com:8080"), "http://EXAMPLE.com:8080", true));
  assert.ok(!holds(m("example.com:8080"), "https://example.com:8081/help", true));
  assert.ok(holds(m("example.com:443"), "https://Example.com/x", true), "the scheme's own port, unwritten");
  assert.ok(holds(m("example.com:80"), "http://example.com:80/x", true) && !holds(m("example.com:80"), "https://example.com/x", true));
  assert.ok(holds(m("[::1]:8080"), "http://[::1]:8080/", true));
  assert.ok(holds(m("https://example.com/Ada"), "https://example.com/Ada/x", true));
  assert.ok(!holds(m("https://example.com/Ada"), "https://example.com/other", true));
});
