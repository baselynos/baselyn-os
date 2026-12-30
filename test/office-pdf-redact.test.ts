// Office → PDF: true redaction (src/office/pdf/redact.ts on content.ts). Every case is checked three ways: pdf.js reads
// the new file's text (what a reader extracts), every stream is inflated with fflate (what someone digging in the file
// finds), and pdf-lib reads it back. "Gone" means gone from all three.
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { unzlibSync } from "fflate";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString, StandardFonts, rgb } from "@cantoo/pdf-lib";
import { findText, glyphCovered, leftovers, pageGlyphs, redact, setCodec, subtract } from "../src/office/pdf/redact.ts";
import { parseContent, writeOp } from "../src/office/pdf/content.ts";
import { checkFile, holds, pdfjsPages, rawText, reopen, redactKeeping } from "./office-pdf-helpers.ts";

const N = (s: string) => PDFName.of(s);
/** A page whose content is exactly `content`, with Helvetica as /F1 (no widths listed: the standard ones apply). */
async function withContent(content: string, extra?: (doc: PDFDocument, res: PDFDict) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), page = doc.addPage([612, 792]), ctx = doc.context;
  const font = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  const res = ctx.obj({ Font: ctx.obj({ F1: font }) }) as PDFDict;
  extra?.(doc, res);
  page.node.set(N("Resources"), res);
  page.node.set(N("Contents"), ctx.register(ctx.flateStream(content)));
  doc.setProducer("Some Other App");
  return doc.save();
}
async function lines(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), p = doc.addPage([612, 792]);
  p.drawText("Name: Ada Quill", { x: 50, y: 700, size: 12, font });
  p.drawText("SSN: 123-45-6789 on file", { x: 50, y: 680, size: 12, font });
  p.drawText("Keep this line", { x: 50, y: 660, size: 12, font });
  doc.setTitle("Secret title"); doc.setAuthor("A. Person");
  return doc.save();
}
const glyphX = async (bytes: Uint8Array, ch: string, nth = 0) => { const d = await reopen(bytes); return pageGlyphs(d, d.getPage(0)).filter(({ g }) => g.u === ch)[nth]?.g.box[0]; };

test("text under a mark leaves the file; the words around it stay exactly where they were", async () => {
  const src = await lines(), d0 = await reopen(src), digits = pageGlyphs(d0, d0.getPage(0)).filter(({ g }) => Math.round(g.box[1]) === 677 && /[\d-]/.test(g.u));
  const x0 = digits[0].g.box[0], x1 = digits[digits.length - 1].g.box[0] + digits[digits.length - 1].g.box[2];
  const before = await glyphX(src, "o"); // the "o" of "on file" (the only o on the page)
  const mark = { page: 0, rects: [[x0 - 0.5, 676, x1 - x0 + 1, 14]] as [number, number, number, number][] };
  const { bytes, report } = await redactKeeping(src, [mark]);
  const { seen } = await checkFile(bytes, 1);
  assert.doesNotMatch(seen[0].text, /123|45|6789/);
  assert.match(seen[0].text, /SSN:/); assert.match(seen[0].text, /on file/); assert.match(seen[0].text, /Keep this line/); assert.match(seen[0].text, /Ada Quill/);
  const raw = await rawText(bytes);
  for (const gone of ["123-45-6789", "123-45", "6789"]) assert.ok(!holds(raw, gone), `${gone} is in no stream`); // (not "123" alone: a time stamp can hold it)
  assert.equal(report.glyphs, 13, "the number, and the spaces either side (the mark's half-point margin touches them)"); assert.equal(report.boxes, 1); assert.equal(report.pages, 1);
  assert.ok(before !== undefined && Math.abs((await glyphX(bytes, "o"))! - before) < 0.01, "the text after the mark didn't move");
  assert.equal(await leftovers(bytes, [mark]), 0);
  assert.match(raw, /re\s*\nf Q/, "the box is drawn");
});

test("TJ arrays, kerning, word spacing, ' and \" and horizontal scaling are all measured right", async () => {
  // line 1: TJ with kerning; line 2: ' (next line); line 3: " (word and character spacing); line 4: 80% wide
  const content = "BT /F1 12 Tf 14 TL 50 700 Td [(AB) -200 (SECRET) 120 (CD)] TJ (XY SECRET Z) ' 3 1 (P SECRET Q) \" 80 Tz (M SECRET N) ' ET";
  const src = await withContent(content), d0 = await reopen(src), gs = pageGlyphs(d0, d0.getPage(0));
  // the marks: each SECRET's own glyph boxes, as the engine sees them in the source
  const word = (line: number) => { const ys = [...new Set(gs.map(({ g }) => Math.round(g.box[1])))].sort((a, b) => b - a); const on = gs.filter(({ g }) => Math.round(g.box[1]) === ys[line]); const t = on.map(({ g }) => g.u).join(""); const k = t.indexOf("SECRET"); const boxes = on.slice(k, k + 6).map(({ g }) => g.box); const x0 = boxes[0][0], x1 = boxes[5][0] + boxes[5][2]; return [x0 + 0.3, boxes[0][1], x1 - x0 - 0.6, boxes[0][3]] as [number, number, number, number]; };
  const marks = [{ page: 0, rects: [0, 1, 2, 3].map(word) }];
  const where = (gl: typeof gs) => gl.filter(({ g }) => g.u.trim()).map(({ g }) => `${g.u}@${g.box[0].toFixed(2)},${g.box[1].toFixed(2)}`);
  const keep = where(gs.filter(({ g }) => !glyphCovered(g.box, marks[0].rects)));
  const { bytes, report } = await redact(src, marks);
  assert.equal(report.glyphs, 25, "the four SECRETs, and the C kerned back over the first one's T (it touches the mark)");
  const d1 = await reopen(bytes), got = where(pageGlyphs(d1, d1.getPage(0)));
  assert.deepEqual(got, keep, "every other glyph is left, exactly where it was");
  assert.equal(got.map((x) => x[0]).join(""), "ABDXYZPQMN");
  const { seen } = await checkFile(bytes, 1);
  assert.doesNotMatch(seen[0].text, /SECRET/);
  assert.match(seen[0].text.replace(/\s+/g, ""), /AB.*D.*XY.*Z.*P.*Q.*M.*N/);
  assert.ok(!(await rawText(bytes)).includes("SECRET"));
});

test("a composite font (Identity-H, two-byte codes, ToUnicode) is split into glyphs and redacted glyph by glyph", async () => {
  const cmap = "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfrange <0001> <0006> <0053> <0007> <0009> <0041> endbfrange endcmap CMapName currentdict /CMap defineresource pop end end";
  const src = await withContent("BT /F2 20 Tf 100 600 Td <000100020003000400050006> Tj ( ) Tj <0007000800090007> Tj ET", (doc, res) => {
    const ctx = doc.context;
    const desc = ctx.obj({ Type: "FontDescriptor", FontName: "TestCID", Flags: 32, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 900, Descent: -200, CapHeight: 700, StemV: 80 });
    const cid = ctx.obj({ Type: "Font", Subtype: "CIDFontType2", BaseFont: "TestCID", CIDSystemInfo: ctx.obj({ Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 }), DW: 600, W: [1, [500, 500, 500, 500, 500, 500]], FontDescriptor: ctx.register(desc) });
    const f2 = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type0", BaseFont: "TestCID", Encoding: "Identity-H", DescendantFonts: [ctx.register(cid)], ToUnicode: ctx.register(ctx.flateStream(cmap)) }));
    (res.lookup(N("Font")) as PDFDict).set(N("F2"), f2);
  });
  const d0 = await reopen(src), gs = pageGlyphs(d0, d0.getPage(0));
  assert.equal(gs.filter(({ g }) => g.u !== " ").map(({ g }) => g.u).join(""), "STUVWXABCA");
  const t = gs.find(({ g }) => g.u === "U")!.g.box, v = gs.find(({ g }) => g.u === "V")!.g.box; // take out "UV" (codes 3 and 4)
  const mark = { page: 0, rects: [[t[0] + 1, t[1], v[0] + v[2] - t[0] - 2, t[3]] as [number, number, number, number]] };
  const { bytes } = await redact(src, [mark]);
  const d1 = await reopen(bytes), after = pageGlyphs(d1, d1.getPage(0));
  assert.equal(after.filter(({ g }) => g.u !== " ").map(({ g }) => g.u).join(""), "STWXABCA");
  assert.equal(after.find(({ g }) => g.u === "W")!.g.box[0].toFixed(3), gs.find(({ g }) => g.u === "W")!.g.box[0].toFixed(3));
  const raw = await rawText(bytes);
  assert.ok(!/00030004/i.test(raw.replace(/\s/g, "")), "the two codes are in no stream");
  const { seen } = await checkFile(bytes, 1);
  assert.doesNotMatch(seen[0].text, /UV/);
});

test("pictures: the pixels under a mark are blanked and made see-through in a copy; the rest of the picture is untouched", async () => {
  const w = 100, h = 100, px = new Uint8Array(w * h * 3); for (let k = 0; k < w * h; k++) px.set([17, 99, 201], k * 3);
  const src = await withContent("q 200 0 0 200 100 400 cm /Im1 Do Q", (doc, res) => {
    const img = doc.context.register(doc.context.flateStream(px, { Type: "XObject", Subtype: "Image", Width: w, Height: h, ColorSpace: "DeviceRGB", BitsPerComponent: 8 }));
    res.set(N("XObject"), doc.context.obj({ Im1: img }));
  });
  // the left half's middle: x 100–200, y 450–550 → pixels x 0–49, rows 25–74 (and a pixel of margin)
  const { bytes, report } = await redact(src, [{ page: 0, rects: [[100, 450, 100, 100]] }]);
  assert.equal(report.images, 1); assert.equal(report.imagesRemoved, 0);
  const doc = await reopen(bytes), res = doc.getPage(0).node.Resources()!, xo = res.lookup(N("XObject"), PDFDict);
  const imgs = xo.keys().map((k) => xo.lookup(k)).filter((o): o is PDFRawStream => o instanceof PDFRawStream);
  assert.equal(imgs.length, 1, "the page uses only the new picture");
  const data = unzlibSync(imgs[0].contents), at = (x: number, y: number) => Array.from(data.subarray((y * w + x) * 3, (y * w + x) * 3 + 3));
  assert.deepEqual(at(10, 50), [0, 0, 0]); assert.deepEqual(at(48, 30), [0, 0, 0]);
  assert.deepEqual(at(90, 50), [17, 99, 201]); assert.deepEqual(at(10, 5), [17, 99, 201]); assert.deepEqual(at(10, 95), [17, 99, 201]);
  const alpha = unzlibSync((imgs[0].dict.lookup(N("SMask")) as PDFRawStream).contents);
  assert.equal(alpha[50 * w + 10], 0, "under the mark it's see-through: the box covers blank paper"); assert.equal(alpha[50 * w + 90], 255);
  let pictures = 0; for (const [, o] of doc.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream && o.dict.get(N("Subtype")) === N("Image")) pictures++;
  assert.equal(pictures, 2, "the copy and its mask: the original picture isn't kept anywhere in the file");
  const { seen } = await checkFile(bytes, 1);
  assert.equal(seen[0].images, 1);
});

test("a JPEG: blanked through the codec when there is one, removed whole when there isn't", async () => {
  const jpg = await sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 230, g: 200, b: 40 } } }).jpeg({ quality: 95 }).toBuffer();
  const build = async () => { const doc = await PDFDocument.create(), p = doc.addPage([400, 400]), im = await doc.embedJpg(jpg); p.drawImage(im, { x: 0, y: 0, width: 400, height: 300 }); return doc.save(); };
  setCodec({});
  const gone = await redact(await build(), [{ page: 0, rects: [[0, 0, 100, 100]] }]);
  assert.equal(gone.report.imagesRemoved, 1);
  const stand = (await reopen(gone.bytes)).getPage(0).node.Resources()!.lookup(N("XObject"), PDFDict), left = stand.keys().map((k) => stand.lookup(k) as PDFRawStream);
  assert.ok(left.every((o) => o.dict.lookup(N("Width"))?.toString() === "1" && o.dict.lookup(N("ImageMask"))?.toString() === "true"), "a picture that can't be edited here is replaced by one that paints nothing, never left under the box");
  assert.ok(!(await rawText(gone.bytes)).includes("JFIF"), "and the JPEG itself isn't in the file");
  setCodec({
    decodeJpeg: async (b) => { const { data, info } = await sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { w: info.width, h: info.height, rgba: new Uint8Array(data) }; },
    encodeJpeg: async (rgba, w, h) => new Uint8Array(await sharp(Buffer.from(rgba), { raw: { width: w, height: h, channels: 4 } }).jpeg({ quality: 92 }).toBuffer()),
  });
  try {
    const kept = await redact(await build(), [{ page: 0, rects: [[0, 0, 100, 100]] }]); // the bottom-left quarter of the picture: pixels x 0–19, rows 40–59
    assert.equal(kept.report.images, 1);
    const doc = await reopen(kept.bytes), xo = doc.getPage(0).node.Resources()!.lookup(N("XObject"), PDFDict);
    const img = xo.keys().map((k) => xo.lookup(k)).find((o): o is PDFRawStream => o instanceof PDFRawStream)!;
    const { data } = await sharp(Buffer.from(img.contents)).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => Array.from(data.subarray((y * 80 + x) * 3, (y * 80 + x) * 3 + 3));
    assert.ok(at(5, 55).every((v) => v < 30), "under the mark: black");
    assert.ok(at(60, 10)[0] > 200, "elsewhere: as it was");
    assert.equal((await pdfjsPages(kept.bytes))[0].images, 1);
  } finally { setCodec({}); }
});

test("shapes: one under a mark goes, a filled bar and a line crossing one are cut at its edges", async () => {
  const content = "0.8 g 50 50 500 20 re f 0 0 1 RG 2 w 50 300 m 550 300 l S 0 g 100 500 m 110 520 120 520 130 500 c f";
  const { bytes, report } = await redactKeeping(await withContent(content), [{ page: 0, rects: [[80, 40, 100, 500]] }]);
  assert.equal(report.shapes, 1); assert.equal(report.shapesCut, 2);
  const doc = await reopen(bytes), c = (await rawText(bytes));
  assert.match(c, /50 50 30 20 re\n180 50 370 20 re\nf/, "the bar is two bars, either side of the mark");
  assert.match(c, /50 300 m 78\.5858 300 l\n181\.4142 300 m 550 300 l\nS/, "the line is two lines, cut where its 2-point paint (and a square cap) would reach the mark");
  assert.ok(!c.includes("110 520 120 520 130 500 c"), "the curve under the mark is gone");
  await checkFile(bytes, doc.getPageCount());
  assert.deepEqual(subtract([0, 0, 10, 10], [[2, 2, 3, 3]]).map((r) => r.join(",")).sort(), ["0,0,10,2", "0,2,2,3", "0,5,10,5", "5,2,5,3"].sort());
});

test("a form XObject drawn under a mark: the use under the mark draws a cleaned copy; a use with no mark over it keeps the form (round 14)", async () => {
  const doc = await PDFDocument.create(), ctx = doc.context;
  const font = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  const form = ctx.register(ctx.flateStream("BT /F1 14 Tf 0 0 Td (FORMSECRET) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, -5, 120, 20], Resources: ctx.obj({ Font: ctx.obj({ F1: font }) }) }));
  for (let i = 0; i < 2; i++) { const p = doc.addPage([400, 400]); p.node.set(N("Resources"), ctx.obj({ XObject: ctx.obj({ Fm1: form }) })); p.node.set(N("Contents"), ctx.register(ctx.flateStream("q 1 0 0 1 100 200 cm /Fm1 Do Q"))); }
  const { bytes, report } = await redact(await doc.save(), [{ page: 0, rects: [[95, 195, 140, 25]] }]);
  assert.equal(report.glyphs, 10);
  const seen = await pdfjsPages(bytes);
  assert.doesNotMatch(seen[0].text, /FORMSECRET/);
  assert.match(seen[1].text, /FORMSECRET/, "page 2 draws the same form with no mark over it: shared content outside a box is never cut (round 14, #6)");
});

test("annotations and form fields under a mark go; the field leaves the form", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 400]), form = doc.getForm();
  const tf = form.createTextField("account"); tf.setText("ACCT-99"); tf.addToPage(p, { x: 50, y: 300, width: 150, height: 20 });
  form.createTextField("other").addToPage(p, { x: 50, y: 100, width: 150, height: 20 });
  const note = (y: number, t: string) => doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Text", Rect: [300, y, 320, y + 20], Contents: PDFHexString.fromText(t) }));
  p.node.Annots()!.push(note(300, "NOTESECRET")); p.node.Annots()!.push(note(50, "a note to keep"));
  const { bytes, report } = await redactKeeping(await doc.save(), [{ page: 0, rects: [[40, 290, 300, 40]] }]);
  assert.equal(report.fields, 1); assert.equal(report.annotations, 1);
  const re = await reopen(bytes);
  assert.deepEqual(re.getForm().getFields().map((f) => f.getName()), ["other"]);
  const raw = await rawText(bytes);
  assert.ok(!raw.includes("ACCT-99") && !holds(raw, "NOTESECRET"));
  const left = re.getPage(0).node.Annots()!.asArray().map((r) => re.context.lookup(r) as PDFDict).filter((d) => d.get(N("Subtype")) === N("Text"));
  assert.deepEqual(left.map((d) => (d.lookup(N("Contents")) as PDFHexString).decodeText()), ["a note to keep"], "the note away from the mark stays");
});

test("search and redact: every hit is found with its box, and applying them takes the words out everywhere", async () => {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 2; i++) { const p = doc.addPage([612, 792]); p.drawText(`Page ${i + 1}: call 555-0199 today`, { x: 60, y: 600, size: 14, font }); p.drawText("No number here", { x: 60, y: 560, size: 14, font }); }
  doc.setTitle("Notes about 555-0199");
  const src = await doc.save(), hits = await findText(src, ["555-0199"]);
  assert.deepEqual(hits.map((h) => [h.page, h.rects.length]), [[0, 1], [1, 1]]);
  assert.ok(Math.abs(hits[0].rects[0][0] - (await glyphX(src, "5"))!) < 0.01, "the hit starts where the number does");
  const { bytes, report } = await redactKeeping(src, hits.map((h) => ({ page: h.page, rects: h.rects })), { terms: ["555-0199"], keepTitle: true });
  assert.equal(report.glyphs, 16); assert.equal(report.mentions, 1);
  const seen = await pdfjsPages(bytes);
  for (const s of seen) { assert.doesNotMatch(s.text, /555|0199/); assert.match(s.text, /call\s+today/); }
  const raw = await rawText(bytes);
  assert.ok(!holds(raw, "555-0199") && !raw.includes("555-0199"));
  assert.equal((await reopen(bytes)).getTitle(), "[redacted]"); // (a title holding the words is replaced whole)
  assert.equal((await findText(bytes, ["555"])).length, 0);
});

test("hidden content and metadata, gone by default: hidden layers, invisible text, what's outside the crop box, scripts and the document's properties", async () => {
  const src = await withContent("BT /F1 12 Tf 50 700 Td (Visible words) Tj ET /OC /oc1 BDC BT /F1 12 Tf 50 650 Td (HIDDENLAYER) Tj ET EMC BT 3 Tr /F1 12 Tf 50 600 Td (INVISIBLEOCR) Tj ET BT 0 Tr /F1 12 Tf 5 5 Td (OUTSIDECROP) Tj ET", (doc, res) => {
    const ctx = doc.context, ocg = ctx.register(ctx.obj({ Type: "OCG", Name: PDFString.of("Draft notes") }));
    res.set(N("Properties"), ctx.obj({ oc1: ocg }));
    doc.catalog.set(N("OCProperties"), ctx.obj({ OCGs: [ocg], D: ctx.obj({ OFF: [ocg] }) }));
    doc.catalog.set(N("Names"), ctx.obj({ JavaScript: ctx.obj({ Names: [PDFString.of("x"), ctx.obj({ S: "JavaScript", JS: PDFString.of("app.alert('SCRIPTSECRET')") })] }) }));
    doc.setTitle("TITLESECRET"); doc.setAuthor("AUTHORSECRET"); doc.setKeywords(["KEYWORDSECRET"]);
  });
  const d = await reopen(src); d.getPage(0).setCropBox(30, 30, 552, 732); const cropped = await d.save();
  const { bytes, report } = await redact(cropped, []);
  const { seen, doc } = await checkFile(bytes, 1);
  assert.match(seen[0].text, /Visible words/);
  for (const w of ["HIDDENLAYER", "INVISIBLEOCR", "OUTSIDECROP"]) assert.doesNotMatch(seen[0].text, new RegExp(w));
  const raw = await rawText(bytes);
  for (const w of ["HIDDENLAYER", "INVISIBLEOCR", "OUTSIDECROP", "SCRIPTSECRET", "TITLESECRET", "AUTHORSECRET", "KEYWORDSECRET"]) assert.ok(!raw.includes(w) && !holds(raw, w), `${w} is gone`);
  assert.ok(!doc.catalog.has(N("OCProperties")));
  assert.deepEqual([doc.getPage(0).getMediaBox().width, doc.getPage(0).getMediaBox().height], [552, 732]);
  assert.ok(report.hidden.includes("hidden layers") && report.hidden.includes("invisible text") && report.hidden.includes("content outside the page's visible area"));
  assert.ok(report.left.includes("scripts"));
  assert.ok(report.metadata.length >= 1);
  assert.equal(report.boxes, 0, "nothing marked: no boxes drawn");
});

test("the content reader: operators, strings, inline pictures and dictionaries come back as they went in", () => {
  const src = new TextEncoder().encode("q 1 0 0 1 10 20 cm BT /F1 12 Tf (a\\(b\\)c \\101) Tj [<48 65> -50 (llo)] TJ ET /P <</MCID 3 /ActualText (Hi)>> BDC EMC BI /W 2 /H 1 /CS /G /BPC 8 ID \u0001\u0002 EI Q");
  const ops = parseContent(src);
  assert.deepEqual(ops.map((o) => o.op), ["q", "cm", "BT", "Tf", "Tj", "TJ", "ET", "BDC", "EMC", "BI", "Q"]);
  assert.equal(new TextDecoder().decode((ops[4].args[0] as { s: Uint8Array }).s), "a(b)c A");
  assert.deepEqual(Array.from(ops[9].image!.data), [1, 2]);
  assert.match(writeOp(ops[7]), /^\/P <<\/MCID 3 \/ActualText <4869>>> BDC$/);
  assert.equal(writeOp(ops[5]), "[<4865> -50 <6c6c6f>] TJ");
});

test("marked content's actual text and the tags' alt text go with what they described", async () => {
  const src = await withContent("/Span <</MCID 0 /ActualText (ACTUALSECRET)>> BDC BT /F1 12 Tf 50 700 Td (Hidden name) Tj ET EMC", (doc) => {
    const ctx = doc.context, page = doc.getPage(0);
    const el = ctx.register(ctx.obj({ Type: "StructElem", S: "Span", Pg: page.ref, K: 0, Alt: PDFString.of("ALTSECRET") }));
    doc.catalog.set(N("StructTreeRoot"), ctx.register(ctx.obj({ Type: "StructTreeRoot", K: [el], ParentTree: ctx.obj({ Nums: [0, ctx.obj([el])] }) })));
    page.node.set(N("StructParents"), ctx.obj(0));
  });
  const { bytes, report } = await redact(src, [{ page: 0, rects: [[45, 695, 120, 20]] }]);
  assert.ok(report.tags >= 1); assert.ok(report.left.includes("accessibility tags"), "the tags themselves aren't kept in a redacted copy");
  assert.ok(!(await reopen(bytes)).catalog.has(N("StructTreeRoot")));
  const raw = await rawText(bytes);
  assert.ok(!raw.includes("ACTUALSECRET") && !holds(raw, "ACTUALSECRET") && !raw.includes("ALTSECRET"));
});
