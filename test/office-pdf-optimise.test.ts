// Office → PDF "Reduce file size" (src/office/pdf/optimise.ts): pictures drawn far above the chosen resolution are
// brought down to it, uncompressed streams compressed, unused objects dropped; what's on the page stays the same.
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts } from "@cantoo/pdf-lib";
import { optimise, resample } from "../src/office/pdf/optimise.ts";
import { setCodec } from "../src/office/pdf/redact.ts";
import { checkFile, reopen } from "./office-pdf-helpers.ts";

const N = (s: string) => PDFName.of(s);
async function heavy(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), p = doc.addPage([612, 792]);
  // a 2400×1600 photo drawn 4 inches wide (600 dpi), and a raw (unfiltered) 1200×1200 grey picture drawn 2 inches (600 dpi)
  const photo = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: { r: 30, g: 120, b: 200 } } }).composite([{ input: Buffer.from('<svg width="2400" height="1600"><circle cx="1200" cy="800" r="600" fill="#f5c542"/></svg>') }]).jpeg({ quality: 95 }).toBuffer();
  p.drawImage(await doc.embedJpg(photo), { x: 72, y: 400, width: 288, height: 192 });
  const grey = new Uint8Array(1200 * 1200); for (let i = 0; i < grey.length; i++) grey[i] = (i * 7) % 251;
  const raw = doc.context.register(doc.context.stream(grey, { Type: "XObject", Subtype: "Image", Width: 1200, Height: 1200, ColorSpace: "DeviceGray", BitsPerComponent: 8 }));
  p.node.Resources()!.lookup(N("XObject"), PDFDict).set(N("G1"), raw); // (drawImage made the XObject dictionary)
  p.drawText("Words stay words", { x: 72, y: 700, size: 18, font });
  const more = doc.context.register(doc.context.stream("q 144 0 0 144 400 400 cm /G1 Do Q"));
  p.node.addContentStream(more);
  return doc.save({ useObjectStreams: false });
}

test("pictures far above the resolution come down to it; the page looks and reads the same; the size drops", async () => {
  setCodec({
    decodeJpeg: async (b) => { const { data, info } = await sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { w: info.width, h: info.height, rgba: new Uint8Array(data) }; },
    encodeJpeg: async (rgba, w, h) => new Uint8Array(await sharp(Buffer.from(rgba), { raw: { width: w, height: h, channels: 4 } }).jpeg({ quality: 80 }).toBuffer()),
  });
  try {
    const src = await heavy(), { bytes, report } = await optimise(src, { dpi: 150 });
    assert.equal(report.before, src.length); assert.equal(report.after, bytes.length);
    assert.ok(report.after < report.before / 4, `${report.before} → ${report.after}`);
    assert.equal(report.pictures, 2);
    const { seen } = await checkFile(bytes, 1);
    assert.match(seen[0].text, /Words stay words/); assert.equal(seen[0].images, 2);
    const doc = await reopen(bytes), xo = doc.getPage(0).node.Resources()!.lookup(N("XObject"), PDFDict);
    const dims = xo.keys().map((k) => xo.lookup(k) as PDFRawStream).map((s) => [(s.dict.get(N("Width")) as any).asNumber(), (s.dict.get(N("Height")) as any).asNumber()]).sort((a, b) => b[0] - a[0]);
    assert.deepEqual(dims, [[600, 400], [300, 300]], "4 in × 150 dpi = 600 px; 2 in × 150 dpi = 300 px");
    const again = await optimise(bytes, { dpi: 150 });
    assert.equal(again.report.pictures, 0, "already at the resolution: left alone");
  } finally { setCodec({}); }
});

test("resampling averages the pixels each new pixel covers", () => {
  assert.deepEqual(Array.from(resample(Uint8Array.from([0, 100, 200, 100]), 2, 2, 1, 1, 1)), [100]);
  assert.deepEqual(Array.from(resample(Uint8Array.from([10, 20, 30, 50, 60, 70]), 2, 1, 3, 1, 1)), [30, 40, 50]);
});
