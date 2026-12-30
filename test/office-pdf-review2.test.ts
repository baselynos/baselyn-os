// Office → PDF: the second review of redaction. Six ways a redaction left recoverable content (each failed on the code
// before its fix), and the design change behind them: an independent check of every redacted file (verify.ts, with
// pdf.js and pdf-lib, never content.ts), and pages it can't pass made into pictures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { unzlibSync } from "fflate";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString } from "@cantoo/pdf-lib";
import { describe, leftovers, redact } from "../src/office/pdf/redact.ts";
import { pixelsOf, verifyRedaction, withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { holds, pdfjsPages, rawText, reopen, redactKeeping } from "./office-pdf-helpers.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
type Build = (doc: PDFDocument, res: PDFDict, font: PDFRef) => void;
/** One 612×792 page whose content is `content`, Helvetica as /F1 in its resources; `more` adds to them. */
async function page(content: string, more?: Build): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([612, 792]), ctx = doc.context;
  const font = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  const res = ctx.obj({ Font: ctx.obj({ F1: font }) }) as PDFDict;
  more?.(doc, res, font);
  p.node.set(N("Resources"), res);
  p.node.set(N("Contents"), ctx.register(ctx.flateStream(content)));
  return doc.save();
}
const form = (doc: PDFDocument, content: string, extra: Record<string, unknown> = {}) => doc.context.register(doc.context.flateStream(content, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 100], ...extra } as never));
/** Whether pdf.js, drawing the page with the boxes left out, finds anything but blank paper inside `r`. */
async function inkUnder(bytes: Uint8Array, r: Rect): Promise<number> {
  const d = await pdfjsReader.open(await withoutBoxes(bytes));
  try {
    const img = await d.render(0, { scale: 2, annotations: true, allLayers: true }), [x0, y0, x1, y1] = pixelsOf(img, r);
    let ink = 0;
    for (let y = Math.ceil(y0 + 1.5); y < Math.floor(y1 - 1.5); y++) for (let x = Math.ceil(x0 + 1.5); x < Math.floor(x1 - 1.5); x++) { const k = (y * img.w + x) * 4; if (Math.min(img.rgba[k], img.rgba[k + 1], img.rgba[k + 2]) < 250) ink++; }
    return ink;
  } finally { await d.close(); }
}

// ── The six findings ─────────────────────────────────────
test("R2-1 a form draws in the state it's drawn in: text that only has the page's font is still found and taken out", async () => {
  const src = await page("BT /F1 12 Tf ET /Fm Do", (doc, res) => res.set(N("XObject"), doc.context.obj({ Fm: form(doc, "BT 10 50 Td (INHERITEDSECRET) Tj ET", { Resources: doc.context.obj({}) }) })));
  const mark = { page: 0, rects: [[0, 0, 200, 100]] as Rect[] };
  assert.equal(await leftovers(src, [mark]), 15, "the interpreter sees the 15 glyphs the form draws in the page's font");
  const { bytes, report } = await redact(src, [mark]);
  assert.equal(report.glyphs, 15);
  assert.doesNotMatch((await pdfjsPages(bytes))[0].text, /INHERITED|SECRET/);
  assert.ok(!holds(await rawText(bytes), "INHERITEDSECRET"));
  assert.deepEqual(report.pictures, [], "taken out exactly: the page passes the check as it is");
});

test("R2-2 actual text around a form goes when the form's text under a mark does", async () => {
  const src = await page("/Span /Secret BDC /Fm Do EMC", (doc, res, font) => {
    res.set(N("Properties"), doc.context.obj({ Secret: doc.context.register(doc.context.obj({ ActualText: PDFString.of("ACTUALSECRET") })) }));
    res.set(N("XObject"), doc.context.obj({ Fm: form(doc, "BT /F1 12 Tf 10 50 Td (Plain words) Tj ET", { Resources: doc.context.obj({ Font: doc.context.obj({ F1: font }) }) }) }));
  });
  const { bytes, report } = await redact(src, [{ page: 0, rects: [[5, 45, 150, 20]] }]);
  assert.ok(report.glyphs > 0);
  assert.ok(!holds(await rawText(bytes), "ACTUALSECRET"), "the span's actual text is in no object of the file");
  assert.deepEqual(report.pictures, []);
});

test("R2-3 a picture also listed in another form's resources (not drawn there) is replaced there too", async () => {
  const px = new Uint8Array(100 * 100 * 3); for (let k = 0; k < 100 * 100; k++) px.set([17, 99, 201], k * 3);
  const src = await page("q 100 0 0 100 50 50 cm /Im Do Q q 1 0 0 1 300 600 cm /Fx Do Q", (doc, res) => {
    const im = doc.context.register(doc.context.flateStream(px, { Type: "XObject", Subtype: "Image", Width: 100, Height: 100, ColorSpace: "DeviceRGB", BitsPerComponent: 8 }));
    res.set(N("XObject"), doc.context.obj({ Im: im, Fx: form(doc, "0 0 1 rg 0 0 10 10 re f", { Resources: doc.context.obj({ XObject: doc.context.obj({ Im: im }) }) }) }));
  });
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[50, 50, 40, 40]] }]);
  assert.equal(report.images, 1);
  const doc = await reopen(bytes), masks = new Set<unknown>(), pics: PDFRawStream[] = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream && o.dict.lookup(N("SMask"))) masks.add(o.dict.lookup(N("SMask")));
  for (const [, o] of doc.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream && o.dict.get(N("Subtype")) === N("Image") && !masks.has(o)) pics.push(o);
  assert.equal(pics.length, 1, "one picture in the file: the cleaned copy");
  assert.equal(unzlibSync(pics[0].contents)[(80 * 100 + 10) * 3 + 1], 0, "and it's the cleaned one");
  const xo = doc.getPage(0).node.Resources()!.lookup(N("XObject"), PDFDict), fx = xo.keys().map((k) => xo.lookup(k) as PDFRawStream).find((x) => x.dict.get(N("Subtype")) === N("Form"))!; // (drawn under a name of its own since round 14)
  assert.ok(!fx.dict.lookupMaybe(N("Resources"), PDFDict)?.has(N("XObject")), "the other form's copy holds only what it draws: not the picture it never used");
  assert.deepEqual(report.pictures, []);
});

test("R2-4 a pattern painted under a mark: the page becomes a picture, and the pattern's words leave the file", async () => {
  const src = await page("/Pattern cs /P1 scn 0 0 200 100 re f", (doc, res, font) => {
    const ctx = doc.context, pat = ctx.register(ctx.flateStream("BT /F1 12 Tf 10 50 Td (PATTERNSECRET) Tj ET", { Type: "Pattern", PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 200, 100], XStep: 200, YStep: 100, Resources: ctx.obj({ Font: ctx.obj({ F1: font }) }) } as never));
    res.set(N("Pattern"), ctx.obj({ P1: pat }));
  });
  assert.ok(holds(await rawText(src), "PATTERNSECRET"));
  const { bytes, report } = await redact(src, [{ page: 0, rects: [[0, 0, 200, 100]] }], { dpi: 72 });
  assert.ok(!holds(await rawText(bytes), "PATTERNSECRET"), "the pattern isn't in the file");
  assert.deepEqual(report.pictures.map((p) => p.page), [0]);
  assert.ok(report.pictures[0].why.includes("a pattern under a box"));
  assert.equal(await inkUnder(bytes, [0, 0, 200, 100]), 0);
});

test("R2-5 a stroke counts its width: a thick line whose paint reaches a mark (its centre line doesn't) is cut where the paint would", async () => {
  const src = await page("20 w 20 50 m 180 50 l S"), mark: Rect = [40, 53, 100, 6];
  assert.ok(await inkUnder(await page("20 w 20 50 m 180 50 l S 0 0 0 0 re f"), mark) > 0, "the line's paint is under the mark");
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [mark] }]);
  assert.equal(report.shapesCut, 1);
  const raw = await rawText(bytes);
  assert.match(raw, /20 50 m 25\.8579 50 l\n154\.1421 50 m 180 50 l\nS/, "cut 10·√2 either side of the mark (half the width, and a square cap's corner)");
  assert.equal(await inkUnder(bytes, mark), 0);
  assert.deepEqual(report.pictures, []);
});

test("R2-6 a path that clips and paints: the clip stays as it was, what it paints under a mark goes (round 16: painted first, then the clip it sets, §8.5.4)", async () => {
  const mark: Rect = [40, 40, 20, 20], src = await page("0 0 1 rg 10 10 100 100 re W f");
  assert.ok(await inkUnder(src, mark) > 0);
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [mark] }]);
  assert.equal(report.shapesCut, 1);
  assert.match(await rawText(bytes), /10 10 100 30 re\n10 60 100 50 re\n10 40 30 20 re\n60 40 50 20 re\nf\n10 10 100 100 re\nW n/);
  assert.equal(await inkUnder(bytes, mark), 0);
  assert.deepEqual(report.pictures, []);
});

// ── The check ────────────────────────────────────────────
test("the check (pdf.js and pdf-lib, not the redaction's reader) finds text, ink, anything a rebuilt copy never holds, and the words", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 400]), ctx = doc.context;
  const font = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
  p.node.set(N("Resources"), ctx.obj({ Font: ctx.obj({ F1: font }) }));
  p.node.set(N("Contents"), ctx.register(ctx.flateStream("BT /F1 20 Tf 50 300 Td (Hello) Tj ET 0 g 50 50 100 100 re f")));
  const note = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [300, 300, 320, 320], Contents: PDFString.of("about LOOSEWORD"), A: ctx.obj({ S: "JavaScript", JS: PDFString.of("1") }) }));
  p.node.set(N("Annots"), ctx.obj([note]));
  p.node.set(N("Metadata"), ctx.register(ctx.stream("<x/>", { Type: "Metadata", Subtype: "XML" })));
  const loose = ctx.register(ctx.obj({ Unused: true }));
  const bytes = await doc.save({ useObjectStreams: false });
  const v = await verifyRedaction(bytes, { marks: new Map([[0, [[45, 295, 80, 25], [60, 60, 20, 20]] as Rect[]]]), terms: ["looseword"], reader: pdfjsReader });
  assert.deepEqual(v.pages.get(0), ["the check found text under a box", "the check found something drawn under a box"]);
  assert.ok(v.file.some((f) => /nothing uses/.test(f)), `an object nothing points at (${loose}) is caught`);
  const never = v.file.find((f) => /never keeps/.test(f)) ?? "";
  for (const w of ["XMP metadata", "a JavaScript action", "a page's /Metadata", "the document property Creator"]) assert.ok(never.includes(w), `${w} is caught (${never})`);
  assert.ok(v.file.some((f) => /words searched for.* are still on page 1/.test(f)));
  const ok = await verifyRedaction(bytes, { marks: new Map([[0, [[200, 200, 50, 50]] as Rect[]]]), terms: [], reader: pdfjsReader });
  assert.equal(ok.pages.size, 0, "blank paper and no text under a box in an empty corner");
});

test("a blind spot of the redaction's own reader (a font whose metrics understate it) is caught by the check, and that page becomes a picture", async () => {
  // the font says its letters rise 0.4 em; drawn, they reach 0.72 em: the redaction keeps them, the picture shows ink
  const src = await page("BT /F2 12 Tf 50 300 Td (TALL) Tj ET BT /F1 12 Tf 50 200 Td (Kept words) Tj ET", (doc, res) => {
    const ctx = doc.context, fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: "Helvetica", Flags: 32, FontBBox: [0, -200, 1000, 400], ItalicAngle: 0, Ascent: 400, Descent: -200, CapHeight: 400, StemV: 80 }));
    res.lookup(N("Font"), PDFDict).set(N("F2"), ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding", FontDescriptor: fd })));
  });
  const mark: Rect = [45, 307.5, 60, 2];
  const { bytes, report } = await redact(src, [{ page: 0, rects: [mark] }], { dpi: 100 });
  assert.equal(report.glyphs, 0, "the redaction's reader saw nothing under the mark");
  assert.deepEqual(report.pictures.map((p) => p.page), [0]);
  assert.ok(report.pictures[0].why.some((w) => w.startsWith("the check found")));
  const seen = (await pdfjsPages(bytes))[0];
  assert.equal(seen.text.trim(), "", "a picture: no text left to select");
  assert.equal(seen.images, 1);
  assert.equal(await inkUnder(bytes, mark), 0);
  assert.ok(!holds(await rawText(bytes), "TALL"), "the old content isn't in the file");
  assert.match(describe(report).pictures!, /^Page 1 is now a picture: its text can no longer be selected/);
});

test("\"Make every redacted page a picture\": size, turn, links and comments outside the marks stay; the marks are see-through blanks", async () => {
  const doc = await PDFDocument.create(), ctx = doc.context, font = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
  for (let i = 0; i < 2; i++) { const p = doc.addPage([300, 200]); p.node.set(N("Resources"), ctx.obj({ Font: ctx.obj({ F1: font }) })); p.node.set(N("Contents"), ctx.register(ctx.flateStream(`BT /F1 14 Tf 20 100 Td (Page ${i + 1} SECRET) Tj ET`))); }
  doc.getPage(0).setRotation({ type: "degrees", angle: 90 } as never);
  const link = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [200, 20, 280, 40], A: ctx.obj({ S: "URI", URI: PDFString.of("https://example.com/") }) }));
  doc.getPage(0).node.set(N("Annots"), ctx.obj([link]));
  const { bytes, report } = await redactKeeping(await doc.save(), [{ page: 0, rects: [[90, 95, 70, 20]] }], { pictures: true, dpi: 150 });
  assert.deepEqual(report.pictures, [{ page: 0, why: ["you asked for every redacted page as a picture"] }]);
  const out = await reopen(bytes), p0 = out.getPage(0);
  assert.equal(p0.getWidth(), 300); assert.equal(p0.getHeight(), 200); assert.equal(p0.getRotation().angle, 90);
  assert.equal(p0.node.Annots()?.size(), 1, "the link outside the mark is kept");
  const pic = p0.node.Resources()!.lookup(N("XObject"), PDFDict).lookup(N("R1")) as PDFRawStream;
  assert.equal((pic.dict.lookup(N("Width")) as PDFNumber).asNumber(), Math.ceil(300 * 150 / 72));
  const alpha = unzlibSync((pic.dict.lookup(N("SMask")) as PDFRawStream).contents), w = Math.ceil(300 * 150 / 72), h = Math.ceil(200 * 150 / 72);
  const at = (x: number, y: number) => alpha[Math.round((200 - y) * 150 / 72) * w + Math.round(x * 150 / 72)];
  assert.equal(at(120, 105), 0, "under the mark: see-through"); assert.equal(at(30, 30), 255, "elsewhere: the page as drawn");
  assert.equal(alpha.length, w * h);
  const seen = await pdfjsPages(bytes);
  assert.equal(seen[0].text.trim(), ""); assert.match(seen[1].text, /Page 2 SECRET/, "a page without marks is left as it was");
  assert.ok(p0.node.lookup(N("Contents"), PDFArray).size() === 2, "the picture, then the boxes in their own stream");
});
