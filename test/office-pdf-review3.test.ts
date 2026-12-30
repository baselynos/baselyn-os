// Office → PDF: the third review of redaction. Eight carriers outside the cut page content that kept marked words
// (each failed on the code before), the design change behind them (the redacted file is rebuilt from scratch with only
// what's known to be wanted, rebuild.ts), and search marks that no longer reach the lines above and below.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { zipSync, strToU8 } from "fflate";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString, StandardFonts, decodePDFRawStream } from "@cantoo/pdf-lib";
import { findText, redact, setCodec } from "../src/office/pdf/redact.ts";
import { verifyRedaction } from "../src/office/pdf/verify.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { searchMark, type Rect } from "../src/office/pdf/model.ts";
import { holds, pdfjsPages, rawText, reopen, redactKeeping } from "./office-pdf-helpers.ts";

const N = (s: string) => PDFName.of(s);
const SECRET = "SENSITIVE";
/** The word nowhere in the file: not in any stream (inflated or as stored), not in its bytes. */
async function gone(bytes: Uint8Array, word = SECRET) {
  const raw = await rawText(bytes);
  assert.ok(!raw.includes(word) && !holds(raw, word), `${word} is still in the file`);
  assert.ok(!Buffer.from(bytes).includes(word), `${word} is in the file's bytes`);
}
/** A JPEG with a comment segment holding `note`. */
async function jpegWithNote(note: string, rgb: [number, number, number] = [40, 120, 200]): Promise<Uint8Array> {
  const j = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).jpeg().toBuffer();
  const com = Buffer.concat([Buffer.from([0xff, 0xfe, 0, note.length + 2]), Buffer.from(note, "latin1")]);
  return new Uint8Array(Buffer.concat([j.subarray(0, 2), com, j.subarray(2)]));
}
type Build = (doc: PDFDocument) => void | Promise<void>;
async function make(build: Build): Promise<Uint8Array> { const doc = await PDFDocument.create(); await build(doc); return doc.save(); }
const helv = (doc: PDFDocument) => doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
const form = (doc: PDFDocument, content: string, extra: Record<string, unknown> = {}) => doc.context.register(doc.context.flateStream(content, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], ...extra } as never));

test("R3-1 a page made a picture keeps nothing from its old resources; patterns, shadings and Type 3 glyphs nobody uses leave the file", async () => {
  const src = await make((doc) => {
    const ctx = doc.context, f = helv(doc);
    const pat = ctx.register(ctx.flateStream(`BT /F1 12 Tf 10 50 Td (${SECRET}) Tj ET`, { Type: "Pattern", PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 200, 100], XStep: 200, YStep: 100, Resources: ctx.obj({ Font: ctx.obj({ F1: f }) }) } as never));
    const fn = ctx.register(ctx.flateStream(`{ pop 0 } %${SECRET}`, { FunctionType: 4, Domain: [0, 1], Range: [0, 1] } as never));
    const sh = ctx.register(ctx.obj({ ShadingType: 2, ColorSpace: "DeviceGray", Coords: [0, 0, 100, 0], Function: fn }));
    const t3 = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type3", FontBBox: [0, 0, 1000, 1000], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], FirstChar: 65, LastChar: 65, Widths: [1000], Encoding: ctx.obj({ Differences: [65, N("A")] }), CharProcs: ctx.obj({ A: ctx.register(ctx.flateStream(`1000 0 d0 0 0 1000 1000 re f % ${SECRET}`)) }) }));
    doc.catalog.lookup(N("Pages"), PDFDict).set(N("Resources"), ctx.obj({ Font: ctx.obj({ F1: f, T3: t3 }), Pattern: ctx.obj({ P1: pat }), Shading: ctx.obj({ Sh1: sh }) })); // handed down the page tree to both pages
    const p1 = doc.addPage([612, 792]), p2 = doc.addPage([612, 792]);
    p1.node.delete(N("Resources")); p2.node.delete(N("Resources"));
    p1.node.set(N("Contents"), ctx.register(ctx.flateStream("/Pattern cs /P1 scn 0 0 200 100 re f q 0 0 100 100 re W n /Sh1 sh Q BT /F1 12 Tf 300 300 Td (Kept) Tj ET")));
    p2.node.set(N("Contents"), ctx.register(ctx.flateStream("BT /F1 12 Tf 50 700 Td (Page two) Tj ET")));
  });
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[0, 0, 200, 100]] }], { dpi: 72 });
  await gone(bytes);
  assert.deepEqual(report.pictures.map((p) => p.page), [0]);
  const out = await reopen(bytes), r1 = out.getPage(0).node.Resources()!;
  assert.deepEqual(r1.keys().map((k) => k.decodeText()), ["XObject"]);
  assert.deepEqual(r1.lookup(N("XObject"), PDFDict).keys().map((k) => k.decodeText()), ["R1"], "the picture page holds the picture and nothing else");
  assert.deepEqual(out.getPage(1).node.Resources()!.lookup(N("Font"), PDFDict).keys().map((k) => k.decodeText()), ["F1"], "page 2 gets only the font it uses");
  assert.match((await pdfjsPages(bytes))[1].text, /Page two/);
});

test("R3-2 pages sharing a content stream: each gets its own copy, and marks apply only to the page they're on", async () => {
  const src = await make((doc) => {
    const ctx = doc.context, res = ctx.obj({ Font: ctx.obj({ F1: helv(doc) }) }), shared = ctx.register(ctx.flateStream(`BT /F1 12 Tf 50 300 Td (${SECRET}) Tj ET`));
    const p1 = doc.addPage([612, 792]), p2 = doc.addPage([612, 792]);
    p1.node.set(N("Resources"), res); p2.node.set(N("Resources"), res);
    p1.node.set(N("Contents"), ctx.obj([shared]));
    p2.node.set(N("Contents"), ctx.obj([ctx.register(ctx.flateStream("q 1 0 0 1 0 100 cm")), shared, ctx.register(ctx.flateStream("Q"))])); // page 2 draws it 100 points higher
  });
  const { bytes, report } = await redact(src, [{ page: 0, rects: [[45, 295, 100, 20]] }]);
  assert.equal(report.glyphs, 9);
  const seen = await pdfjsPages(bytes), out = await reopen(bytes);
  assert.doesNotMatch(seen[0].text, /SENSITIVE/);
  assert.match(seen[1].text, /SENSITIVE/, "an unmarked page keeps its content");
  const c = (i: number) => out.getPage(i).node.lookup(N("Contents"), PDFArray).asArray().map((r) => r.toString());
  assert.equal(c(0).filter((r) => c(1).includes(r)).length, 0, "no content stream is shared any more");
  assert.equal(c(1).length, 1, "and page 2 has no boxes drawn on it");
});

test("R3-3 a field shown on two pages: one widget under a mark takes the whole field, its value and its other widget with it", async () => {
  const src = await make(async (doc) => {
    const p1 = doc.addPage([612, 792]), p2 = doc.addPage([612, 792]), f = doc.getForm().createTextField("Name");
    f.setText(SECRET); f.addToPage(p1, { x: 50, y: 700, width: 200, height: 20 }); f.addToPage(p2, { x: 50, y: 500, width: 200, height: 20 });
    doc.getForm().createTextField("Other").addToPage(p2, { x: 50, y: 300, width: 200, height: 20 });
  });
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 695, 210, 30]] }]);
  await gone(bytes);
  assert.equal(report.fields, 1);
  const out = await reopen(bytes), names = out.getForm().getFields().map((f) => f.getName());
  assert.deepEqual(names, ["Other"], "the other field stays");
  assert.equal(out.getPage(1).node.Annots()?.size(), 1, "page 2 keeps only the other field's widget");
});

test("R3-4 text under a soft mask: the mask's own words are cut too, and the page becomes a picture; another page drawing through the same mask keeps it as it was (round 15: a box on one use changes only that use)", async () => {
  const src = await make((doc) => {
    const ctx = doc.context, f = helv(doc);
    const mask = form(doc, `BT /F1 40 Tf 1 g 50 300 Td (${SECRET}) Tj ET`, { Group: ctx.obj({ S: "Transparency", CS: "DeviceRGB" }), Resources: ctx.obj({ Font: ctx.obj({ F1: f }) }) });
    const gs = ctx.register(ctx.obj({ Type: "ExtGState", SMask: ctx.obj({ Type: "Mask", S: "Luminosity", G: mask }) }));
    const res = ctx.obj({ Font: ctx.obj({ F1: f }), ExtGState: ctx.obj({ GS0: gs }) });
    for (const content of [`/GS0 gs BT /F1 24 Tf 50 300 Td (${SECRET}) Tj ET`, "/GS0 gs 0 g 0 0 612 792 re f"]) { const p = doc.addPage([612, 792]); p.node.set(N("Resources"), res); p.node.set(N("Contents"), ctx.register(ctx.flateStream(content))); }
  });
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 290, 280, 45]] }], { dpi: 72 });
  assert.deepEqual(report.pictures.map((p) => [p.page, p.why.includes("a soft mask under a box")]), [[0, true]]);
  const out = await reopen(bytes), g = out.getPage(1).node.Resources()!.lookup(N("ExtGState"), PDFDict).lookup(N("GS0"), PDFDict);
  const group = g.lookup(N("SMask"), PDFDict).lookup(N("G"));
  assert.ok(group instanceof PDFRawStream, "page 2 still draws through the mask");
  assert.ok(Buffer.from(decodePDFRawStream(group).decode()).includes(SECRET), "page 2's mask as it was: nothing boxed it there");
  // page 1 is a picture: neither its own text nor the cut copy of the mask is left anywhere; the word is only in the
  // mask page 2 draws with
  const where = [...out.context.enumerateIndirectObjects()].filter(([, o]) => o instanceof PDFRawStream && Buffer.from((() => { try { return decodePDFRawStream(o).decode(); } catch { return o.contents; } })()).includes(SECRET)).map(([, o]) => o);
  assert.deepEqual(where, [group]);
  const p1 = (await pdfjsPages(bytes))[0].text;
  assert.ok(!p1.includes(SECRET));
});

test("R3-5 tags: the structure tree, ancestors' alt text included, isn't kept in a redacted copy, cut page or picture page", async () => {
  const build = () => make((doc) => {
    const ctx = doc.context, p = doc.addPage([612, 792]);
    p.node.set(N("Resources"), ctx.obj({ Font: ctx.obj({ F1: helv(doc) }) }));
    p.node.set(N("Contents"), ctx.register(ctx.flateStream("/Span <</MCID 0>> BDC BT /F1 12 Tf 50 700 Td (Name here) Tj ET EMC")));
    const span = ctx.register(ctx.obj({ Type: "StructElem", S: "Span", Pg: p.ref, K: 0 })), div = ctx.register(ctx.obj({ Type: "StructElem", S: "Div", Alt: PDFString.of(SECRET), K: [span] }));
    (ctx.lookup(span) as PDFDict).set(N("P"), div);
    doc.catalog.set(N("StructTreeRoot"), ctx.register(ctx.obj({ Type: "StructTreeRoot", K: [div], ParentTree: ctx.obj({ Nums: [0, ctx.obj([span])] }) })));
    p.node.set(N("StructParents"), ctx.obj(0));
  });
  for (const pictures of [false, true]) {
    const { bytes, report } = await redact(await build(), [{ page: 0, rects: [[45, 695, 120, 20]] }], { pictures, dpi: 72 });
    await gone(bytes);
    assert.ok(!(await reopen(bytes)).catalog.has(N("StructTreeRoot")));
    assert.ok(report.left.includes("accessibility tags"));
  }
});

test("R3-6 XMP on a picture (or a font, a page, the catalog) outside the box isn't kept", async () => {
  const jpg = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 10, g: 200, b: 10 } } }).jpeg().toBuffer();
  const src = await make(async (doc) => {
    const p = doc.addPage([612, 792]), im = await doc.embedJpg(jpg), font = await doc.embedFont(StandardFonts.Helvetica);
    p.drawImage(im, { x: 400, y: 600, width: 100, height: 100 }); p.drawText("Words to mark", { x: 50, y: 300, size: 12, font });
    await doc.flush();
    const xmp = doc.context.register(doc.context.stream(`<x:xmpmeta><dc:title>${SECRET}</dc:title></x:xmpmeta>`, { Type: "Metadata", Subtype: "XML" }));
    (doc.context.lookup(im.ref) as PDFRawStream).dict.set(N("Metadata"), xmp);
    p.node.set(N("Metadata"), xmp); doc.catalog.set(N("Metadata"), xmp);
  });
  const { bytes, report } = await redact(src, [{ page: 0, rects: [[45, 295, 100, 20]] }]);
  await gone(bytes);
  assert.ok(report.metadata.some((m) => /XMP/.test(m)));
  assert.equal((await pdfjsPages(bytes))[0].images, 1, "the picture itself stays");
});

test("R3-7 attachments: a page's /AF, the document's embedded files and file-attachment annotations aren't kept", async () => {
  const src = await make((doc) => {
    const ctx = doc.context, p = doc.addPage([612, 792]);
    const ef = (name: string) => ctx.register(ctx.obj({ Type: "Filespec", F: PDFString.of(name), UF: PDFHexString.fromText(name), EF: ctx.obj({ F: ctx.register(ctx.stream(`notes: ${SECRET}`, { Type: "EmbeddedFile" })) }) }));
    p.node.set(N("AF"), ctx.obj([ef("source.txt")]));
    doc.catalog.set(N("Names"), ctx.obj({ EmbeddedFiles: ctx.obj({ Names: [PDFString.of("zip"), ctx.register(ctx.obj({ Type: "Filespec", F: PDFString.of("a.zip"), EF: ctx.obj({ F: ctx.register(ctx.stream(zipSync({ "source.txt": strToU8(SECRET) }), { Type: "EmbeddedFile" })) }) }))] }) }));
    p.node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "FileAttachment", Rect: [500, 500, 520, 520], FS: ef("clip.txt") }))]));
  });
  const { bytes, report } = await redact(src, []);
  await gone(bytes);
  assert.ok(report.left.includes("attachments"));
  for (const [, o] of (await reopen(bytes)).context.enumerateIndirectObjects()) { const d = o instanceof PDFRawStream ? o.dict : o; assert.ok(!(d instanceof PDFDict && (d.get(N("Type")) === N("Filespec") || d.get(N("Type")) === N("EmbeddedFile"))), "no attachment is written"); }
  assert.ok(!Buffer.from(bytes).includes("PK\x03\x04"), "nor the ZIP");
});

test("R3-8 the word check searches picture streams as stored (a JPEG comment), every form of the word, and the file's own bytes; a thumbnail and a kept JPEG's comment aren't kept", async () => {
  // the check, on a file nobody redacted: a JPEG's comment, and the word written in hex in a page's content
  const noted = await jpegWithNote(`by ${SECRET}`);
  const raw = await make(async (doc) => {
    const p = doc.addPage([400, 400]), im = await doc.embedJpg(noted);
    p.drawImage(im, { x: 10, y: 10, width: 50, height: 50 });
  });
  const v = await verifyRedaction(raw, { marks: new Map(), terms: [SECRET.toLowerCase()], reader: pdfjsReader });
  assert.ok(v.file.some((f) => /words searched for.* are still on page 1/.test(f)), "found in the picture's stored bytes");
  const hex = await make((doc) => { const p = doc.addPage([400, 400]); p.node.set(N("Contents"), doc.context.register(doc.context.stream(`BT /F1 12 Tf 10 10 Td <${Buffer.from(SECRET).toString("hex")}> Tj ET`))); });
  assert.ok((await verifyRedaction(hex, { marks: new Map(), terms: [SECRET], reader: pdfjsReader })).file.length > 0, "found written in hex");
  // a redaction: a thumbnail (a JPEG with the word in its comment) and a kept picture's comment don't survive
  setCodec({});
  const src = await make(async (doc) => {
    const p = doc.addPage([612, 792]), font = await doc.embedFont(StandardFonts.Helvetica), im = await doc.embedJpg(await jpegWithNote(`photo of ${SECRET}`));
    p.drawImage(im, { x: 400, y: 600, width: 100, height: 100 }); p.drawText(`Mark ${SECRET} here`, { x: 50, y: 300, size: 12, font });
    p.node.set(N("Thumb"), doc.context.register(doc.context.stream(await jpegWithNote(`thumb ${SECRET}`), { Type: "XObject", Subtype: "Image", Width: 16, Height: 16, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "DCTDecode" })));
  });
  const hits = await findText(src, [SECRET]);
  const { bytes, report } = await redact(src, hits.map((h) => ({ page: h.page, rects: h.rects.map(searchMark) })), { terms: [SECRET] });
  assert.ok(report.left.includes("page thumbnails"));
  assert.equal((await pdfjsPages(bytes))[0].images, 1, "the picture stays, without its comment");
  await gone(bytes);
});

test("the rebuild: a fresh file with only what's wanted (pages, kept comments and fields, links, bookmarks, labels), and what a page uses", async () => {
  const src = await make(async (doc) => {
    const ctx = doc.context, font = await doc.embedFont(StandardFonts.Helvetica), extra = await doc.embedFont(StandardFonts.Courier);
    const p1 = doc.addPage([612, 792]), p2 = doc.addPage([612, 792]);
    p1.drawText(`Account ${SECRET} and more`, { x: 50, y: 700, size: 12, font }); p2.drawText("Second page", { x: 50, y: 700, size: 12, font });
    p1.node.lookup(N("Resources"), PDFDict).lookup(N("Font"), PDFDict).set(N("Unused"), (extra as unknown as { ref: PDFRef }).ref); // listed, never used
    const note = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [400, 400, 420, 420], Contents: PDFString.of("keep me"), T: PDFString.of("Kira") }));
    const toP2 = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 50, 150, 70], A: ctx.obj({ S: "GoTo", D: PDFString.of("there") }) }));
    const web = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 80, 150, 100], A: ctx.obj({ S: "URI", URI: PDFString.of("https://example.com/") }) }));
    const js = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 110, 150, 130], A: ctx.obj({ S: "JavaScript", JS: PDFString.of("app.alert(1)") }) }));
    p1.node.set(N("Annots"), ctx.obj([note, toP2, web, js]));
    doc.catalog.set(N("Names"), ctx.obj({ Dests: ctx.obj({ Names: [PDFString.of("there"), ctx.obj([p2.ref, N("Fit")])] }) }));
    doc.getForm().createTextField("Keep").addToPage(p2, { x: 50, y: 500, width: 200, height: 20 });
    doc.catalog.set(N("OpenAction"), ctx.obj({ S: "JavaScript", JS: PDFString.of("x") }));
    doc.catalog.set(N("PageLabels"), ctx.obj({ Nums: [0, ctx.obj({ S: "r" })] }));
    const out1 = ctx.register(ctx.obj({ Title: PDFHexString.fromText(`About ${SECRET}`), Parent: ctx.nextRef(), Dest: [p2.ref, N("Fit")] }));
    doc.catalog.set(N("Outlines"), ctx.register(ctx.obj({ Type: "Outlines", First: out1, Last: out1, Count: 1 })));
    doc.setTitle(`Title ${SECRET}`); doc.setAuthor("An author");
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[100, 695, 80, 20]] }], { terms: [SECRET], keepTitle: true });
  const out = await reopen(bytes);
  assert.deepEqual(out.catalog.keys().map((k) => k.decodeText()).sort(), ["AcroForm", "Outlines", "PageLabels", "Pages", "Type"]);
  assert.equal(out.getTitle(), "[redacted]"); assert.equal(out.getAuthor(), undefined);
  const annots = out.getPage(0).node.Annots()!.asArray().map((r) => out.context.lookup(r) as PDFDict);
  assert.deepEqual(annots.map((a) => a.get(N("Subtype"))?.toString()), ["/Text", "/Link", "/Link"], "the note and the two links stay; the script link goes");
  const go = annots[1].lookup(N("A"), PDFDict).lookup(N("D"), PDFArray);
  assert.equal(go.get(0).toString(), out.getPage(1).ref.toString(), "the named jump is an explicit one to the new page 2");
  const fonts = out.getPage(0).node.Resources()!.lookup(N("Font"), PDFDict);
  assert.equal(fonts.keys().length, 1, "one font: the one the page uses"); assert.ok(!fonts.has(N("Unused")));
  assert.deepEqual(out.getForm().getFields().map((f) => f.getName()), ["Keep"]);
  const seen = await pdfjsPages(bytes);
  assert.match(seen[0].text, /Account/); assert.match(seen[1].text, /Second page/);
  const bm = out.catalog.lookup(N("Outlines"), PDFDict).lookup(N("First"), PDFDict);
  assert.equal((bm.lookup(N("Title")) as PDFHexString).decodeText(), "[redacted]");
  await gone(bytes);
});

test("search marks keep to their line: in an ordinary Chrome-printed layout the lines above and below keep their words", async () => {
  const src = new Uint8Array(readFileSync(new URL("./fixtures/office-pdf/chrome-record.pdf", import.meta.url)));
  const hits = await findText(src, ["123-45-6789"]);
  assert.equal(hits.length, 1);
  const before = (await pdfjsPages(src))[0].text;
  assert.match(before, /2019\. Her employee number is/);
  const run = (pad: (r: Rect) => Rect) => redact(src, hits.map((h) => ({ page: h.page, rects: h.rects.map(pad) })), { terms: ["123-45-6789"] });
  const { bytes, report } = await run(searchMark);
  const text = (await pdfjsPages(bytes))[0].text;
  assert.doesNotMatch(text, /123-45-6789|45-6789/);
  assert.match(text, /2019\. Her employee number is/, "the line above keeps its words");
  assert.match(text, /the Finance department under Grace Hopper/, "the line below keeps its words");
  assert.deepEqual(report.pictures, []);
  const padded = await run((r) => [r[0] - 0.4, r[1] - 0.6, r[2] + 0.8, r[3] + 1.2]); // the old marks: 0.6 pt taller each way
  assert.doesNotMatch((await pdfjsPages(padded.bytes))[0].text, /2019\. Her employee number is/, "(the old, taller marks took the line above's words)");
});
