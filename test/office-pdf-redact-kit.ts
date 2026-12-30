// Shared by the redaction reviews from round 14 (test/office-pdf-review14.test.ts): building small pages, drawing them
// with pdf.js, comparing them, and looking for a word anywhere in a file.
import { PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream, type PDFObject } from "@cantoo/pdf-lib";
import { verifyRedaction, withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader, type ReadImage } from "../src/office/pdf/pdfread.ts";
import { rawText } from "./office-pdf-helpers.ts";
import type { Rect } from "../src/office/pdf/model.ts";

export const N = (s: string) => PDFName.of(s);
export const WORD = "Lovelace";
export const UNRELATED: Rect = [5, 5, 20, 20]; // (a box over nothing)
export const bytes = (s: string) => Array.from(s, (c) => c.charCodeAt(0) & 255);
export const latin = (s: string) => Uint8Array.from(bytes(s));
export const be32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
export const dec = (s: PDFObject | undefined) => decodePDFRawStream(s as PDFRawStream).decode();
export const text = (b: Uint8Array) => String.fromCharCode(...b);
export type Res = Record<string, unknown>;
export async function pages(list: [string | Uint8Array, (doc: PDFDocument) => Res, number?][], more?: (doc: PDFDocument) => void): Promise<Uint8Array> {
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
export const helv = (doc: PDFDocument) => doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
export async function render(b: Uint8Array, page: number, o: { boxesOut?: boolean; turned?: boolean } = {}): Promise<ReadImage> {
  const r = await pdfjsReader.open(o.boxesOut ? await withoutBoxes(b) : b);
  try { return await r.render(page, { scale: 2, annotations: true, allLayers: false, turned: o.turned }); } finally { await r.close(); }
}
/** Pixels that differ by more than 24 in a channel, outside `skip` (the copy drawn without its boxes). */
export async function diffPages(a: Uint8Array, b: Uint8Array, page: number, skip: Rect[] = [], turned = false): Promise<number> {
  const ia = await render(a, page, { turned }), ib = await render(b, page, { boxesOut: true, turned });
  if (ia.w !== ib.w || ia.h !== ib.h) return Infinity;
  const s = ia.scale, top = ia.view[3], out = (k: number) => { const x = (k / 4) % ia.w / s + ia.view[0], y = top - Math.floor(k / 4 / ia.w) / s; return !skip.some((r) => x >= r[0] - 2 && x <= r[0] + r[2] + 2 && y >= r[1] - 2 && y <= r[1] + r[3] + 2); };
  let n = 0; for (let k = 0; k < ia.rgba.length; k += 4) if (out(k) && Math.max(Math.abs(ia.rgba[k] - ib.rgba[k]), Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]), Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2])) > 24) n++;
  return n;
}
/** The colour at a point in user space of an unturned render. */
export const at = (img: ReadImage, x: number, y: number) => { const px = Math.round((x - img.view[0]) * img.scale), py = Math.round((img.view[3] - y) * img.scale), k = (py * img.w + px) * 4; return [img.rgba[k], img.rgba[k + 1], img.rgba[k + 2]]; };
/** Whether a word is anywhere in the file, in any way it could be written: as itself, upper or lower case, as UTF-16
 *  either way round, in hex (every stream inflated). */
export async function anywhere(b: Uint8Array, w: string): Promise<string[]> {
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
export const said = (v: { file: string[]; pages: Map<number, string[]> }) => [...v.file, ...[...v.pages.values()].flat()].join(" | ");
export const check = (b: Uint8Array, strings = [WORD]) => verifyRedaction(b, { marks: new Map(), terms: [], strings, reader: pdfjsReader });

