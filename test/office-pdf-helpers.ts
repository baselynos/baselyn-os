// Shared by the PDF tests (test/office-pdf-*.test.ts): building small PDFs, and the checks every written file has to
// pass: pdf-lib reads it back, pdf.js renders it and finds its text, and the raw bytes (every stream inflated with
// fflate, object streams included) hold nothing that was supposed to be gone.
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { unzlibSync } from "fflate";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import { OPS, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { redact, type RedactMark, type RedactOptions } from "../src/office/pdf/redact.ts";

export const reopen = (bytes: Uint8Array) => PDFDocument.load(bytes, { updateMetadata: false });
/** A page's resource by the name the source gave it, or, in a flattened copy (whose resources are renamed R1, R2…),
 *  the only one of its kind. */
export function resourceOf(doc: PDFDocument, page: number, kind: string, name: string): PDFObject | undefined {
  const d = doc.getPage(page).node.Resources()?.lookupMaybe(PDFName.of(kind), PDFDict);
  if (!d) return undefined;
  const v = d.lookup(PDFName.of(name));
  if (v !== undefined) return v;
  const keys = d.keys();
  return keys.length === 1 ? d.lookup(keys[0]) : undefined;
}
/** A redaction that keeps links, bookmarks, labels, layers, comments and form fields (the "less safe" mode, where the
 *  words under the boxes are taken out of them by matching: what rounds 1–10 of the review tested). */
export const redactKeeping = (bytes: Uint8Array, marks: RedactMark[], o: RedactOptions = {}) => redact(bytes, marks, { keepInteractive: true, ...o });
const PDFJS = { verbosity: 0, standardFontDataUrl: "node_modules/pdfjs-dist/standard_fonts/", cMapUrl: "node_modules/pdfjs-dist/cmaps/", cMapPacked: true };

/** Every stream in the file, inflated (FlateDecode by fflate; anything else as stored), as latin1 text, plus the file. */
export async function rawText(bytes: Uint8Array): Promise<string> {
  const doc = await reopen(bytes), out: string[] = [new TextDecoder("latin1").decode(bytes)];
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream)) continue;
    const f = o.dict.get(PDFName.of("Filter"));
    let data = o.contents;
    if (f === PDFName.of("FlateDecode")) { try { data = unzlibSync(o.contents); } catch { /* not zlib-wrapped */ } }
    out.push(new TextDecoder("latin1").decode(data));
  }
  return out.join("\n");
}
/** A word may be written as a literal string or as hex (pdf-lib writes standard-font text as hex): look for both. */
export const holds = (raw: string, word: string) => raw.includes(word) || raw.toUpperCase().includes(Buffer.from(word, "latin1").toString("hex").toUpperCase());

/** The text pdf.js finds on each page, and that it renders every page without failing. */
export async function pdfjsPages(bytes: Uint8Array, password?: string): Promise<{ text: string; images: number; items: { str: string; x: number; y: number; w: number; h: number }[] }[]> {
  const task = getDocument({ data: new Uint8Array(bytes), ...(password ? { password } : {}), ...PDFJS }), pdf = await task.promise, out = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const ops = await page.getOperatorList(); // the whole page is interpreted: a broken content stream fails here
      const images = ops.fnArray.filter((f: number) => f === OPS.paintImageXObject || f === OPS.paintInlineImageXObject || f === OPS.paintImageMaskXObject).length;
      const items = ((await page.getTextContent()).items as { str: string; transform: number[]; width: number; height: number }[]).filter((t) => t.str !== undefined);
      out.push({ text: items.map((t) => t.str).join(" "), images, items: items.map((t) => ({ str: t.str, x: t.transform[4], y: t.transform[5], w: t.width, h: t.height || Math.hypot(t.transform[2], t.transform[3]) })) });
    }
  } finally { await task.destroy(); }
  return out;
}

/** The standard checks on a file the editor wrote. */
export async function checkFile(bytes: Uint8Array, pages?: number) {
  const doc = await reopen(bytes);
  if (pages !== undefined) assert.equal(doc.getPageCount(), pages);
  const seen = await pdfjsPages(bytes);
  assert.equal(seen.length, doc.getPageCount());
  return { doc, seen };
}

export const SIZES: [number, number][] = [[300, 400], [310, 400], [320, 400], [330, 400], [340, 400], [350, 400]];
/** Pages of different widths (so their order shows), each saying "Page N" and a secret word of its own. */
export async function numbered(n: number, opts: { producer?: string } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < n; i++) { const p = doc.addPage(SIZES[i % SIZES.length]); p.drawText(`Page ${i + 1}`, { x: 30, y: 350, size: 18, font }); p.drawText(`SECRET${i + 1}X`, { x: 30, y: 300, size: 12, font }); }
  doc.setProducer(opts.producer ?? "Some Other App");
  return doc.save({ useObjectStreams: true });
}
export const widths = async (bytes: Uint8Array) => (await reopen(bytes)).getPages().map((p: PDFPage) => Math.round(p.getWidth()));

/** A small PNG made by hand (w×h, one colour, opaque). */
export function png(w = 4, h = 2, rgb: [number, number, number] = [200, 30, 30]): Uint8Array {
  const crc = (b: Uint8Array) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (type: string, data: Uint8Array) => { const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer); dv.setUint32(0, data.length); out.set([...type].map((c) => c.charCodeAt(0)), 4); out.set(data, 8); dv.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length))); return out; };
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer); dv.setUint32(0, w); dv.setUint32(4, h); ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = new Uint8Array(h * (1 + w * 3)); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (1 + w * 3) + 1 + x * 3);
  return Buffer.concat([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array(0))]);
}
