// Flat forms for Find fields (src/office/pdf/findfields.ts): pages that ask to be filled in but have no form fields,
// drawn the way form makers draw them (pdf-lib's own rectangles, lines and text), each with its truth list: every place
// a person would write, its kind, where, and the label they'd read. And a scanned copy of each: the page drawn by pdf.js
// at 216 dpi, in grey, as the one picture on a page of its own (no text layer, so no labels). Round 20: a form already
// marked (an X in a box, a filled circle, a tick, a slash, a box and a blank struck through: the truth for each is no
// suggestion) and a form on a page turned 90° (drawn to read upright; a box 20 by 150 in the page's own space).
import { PDFDocument, PDFName, StandardFonts, concatTransformationMatrix, degrees, rgb, type PDFFont, type PDFPage } from "@cantoo/pdf-lib";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import type { FoundKind } from "../src/office/pdf/findfields.ts";

export type Truth = { kind: FoundKind; rect: [number, number, number, number]; label?: string; cells?: number; multiline?: boolean; scanOnly?: boolean };
export type FlatForm = { name: string; build(): Promise<Uint8Array>; truth: Truth[]; turned?: number };

const BLACK = rgb(0, 0, 0);
const box = (p: PDFPage, x: number, y: number, w: number, h: number, bw = 0.75) => p.drawRectangle({ x, y, width: w, height: h, borderWidth: bw, borderColor: BLACK });
const line = (p: PDFPage, x0: number, y0: number, x1: number, y1: number, t = 0.75) => p.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: t, color: BLACK });
const text = (p: PDFPage, f: PDFFont, s: string, x: number, y: number, size: number) => p.drawText(s, { x, y, size, font: f, color: BLACK });

/** A W-9-like page: labelled boxes (the label small in the top corner), check squares with their words to the right,
 *  underscores, two combs (SSN 3 + 2 + 4, EIN 2 + 7), signature and date rules, a paragraph of instructions, a heavy
 *  separator, and one box that already holds a real form field. */
async function w9(withField: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([612, 792]), f = await doc.embedFont(StandardFonts.Helvetica), b = await doc.embedFont(StandardFonts.HelveticaBold);
  box(p, 36, 730, 540, 50); text(p, b, "Request for Taxpayer Identification", 46, 752, 16); text(p, f, "Give form to the requester. Do not send to the IRS.", 46, 738, 8);
  box(p, 36, 690, 540, 24); text(p, f, "1 Name (as shown on your income tax return)", 39, 706, 7);
  box(p, 36, 666, 540, 24); text(p, f, "2 Business name/disregarded entity name, if different from above", 39, 682, 7);
  box(p, 36, 586, 540, 80); text(p, f, "3 Check appropriate box for federal tax classification of the person whose name is entered on line 1", 39, 657, 7);
  const kinds = ["Individual/sole proprietor", "C Corporation", "S Corporation", "Partnership", "Trust/estate", "Limited liability company", "Other"];
  kinds.forEach((k, i) => { const x = 46 + (i % 4) * 130, y = 630 - Math.floor(i / 4) * 24; box(p, x, y, 9, 9, 0.6); text(p, f, k, x + 13, y + 1.5, 7); });
  text(p, f, "4 Exemptions: Exempt payee code (if any) ______________", 39, 572, 8);
  box(p, 36, 530, 364, 24); text(p, f, "5 Address (number, street, and apt. or suite no.)", 39, 546, 7);
  box(p, 400, 506, 176, 48); text(p, f, "Requester's name and address (optional)", 403, 546, 7);
  box(p, 36, 506, 364, 24); text(p, f, "6 City, state, and ZIP code", 39, 522, 7);
  box(p, 36, 482, 540, 24); text(p, f, "7 List account number(s) here (optional)", 39, 498, 7);
  text(p, b, "Part I   Taxpayer Identification Number (TIN)", 36, 462, 10); line(p, 36, 458, 576, 458, 0.5);
  ["Enter your TIN in the appropriate box. The TIN provided must match the name", "given on line 1 to avoid backup withholding. For individuals, this is", "generally your social security number (SSN). For other entities, it is", "your employer identification number (EIN)."].forEach((l, i) => text(p, f, l, 36, 440 - i * 10, 7));
  text(p, f, "Social security number", 400, 444, 8);
  const comb = (x0: number, y: number, n: number) => { for (let i = 0; i < n; i++) box(p, x0 + i * 14, y, 14, 18, 0.6); return x0 + n * 14; };
  let x = comb(400, 420, 3); text(p, f, "-", x + 3, 426, 9); x = comb(x + 9, 420, 2); text(p, f, "-", x + 3, 426, 9); comb(x + 9, 420, 4);
  text(p, f, "or", 400, 404, 8);
  text(p, f, "Employer identification number", 400, 392, 8);
  x = comb(400, 368, 2); text(p, f, "-", x + 3, 374, 9); comb(x + 9, 368, 7);
  text(p, b, "Part II   Certification", 36, 340, 10);
  ["Under penalties of perjury, I certify that: 1. The number shown on this form is my correct taxpayer", "identification number; and 2. I am not subject to backup withholding; and 3. I am a U.S. citizen."].forEach((l, i) => text(p, f, l, 36, 324 - i * 10, 7));
  line(p, 36, 290, 576, 290, 2.5);
  text(p, b, "Sign Here", 36, 262, 9); text(p, f, "Signature of U.S. person", 92, 262, 8); line(p, 190, 260, 400, 260);
  text(p, f, "Date", 420, 262, 8); line(p, 445, 260, 576, 260);
  box(p, 36, 200, 264, 24); text(p, f, "8 Reference (filled in by the office)", 39, 216, 7);
  if (withField) { const t = doc.getForm().createTextField("Reference"); t.addToPage(p, { x: 37, y: 201, width: 262, height: 13, borderWidth: 0 } as never); }
  return doc.save();
}
const W9_TRUTH: Truth[] = [
  { kind: "text", rect: [36, 690, 540, 14], label: "Name" },
  { kind: "text", rect: [36, 666, 540, 14], label: "Business name" },
  ...["Individual/sole proprietor", "C Corporation", "S Corporation", "Partnership", "Trust/estate", "Limited liability company", "Other"].map((k, i): Truth => ({ kind: "check", rect: [46 + (i % 4) * 130, 630 - Math.floor(i / 4) * 24, 9, 9], label: k })),
  { kind: "text", rect: [191, 571, 62, 14], label: "Exempt payee code" },
  { kind: "text", rect: [36, 530, 364, 14], label: "Address" },
  { kind: "text", rect: [400, 506, 176, 38], label: "Requester" },
  { kind: "text", rect: [36, 506, 364, 14], label: "City" },
  { kind: "text", rect: [36, 482, 540, 14], label: "account number" },
  { kind: "comb", rect: [400, 420, 42, 18], cells: 3, label: "Social security number" },
  { kind: "comb", rect: [451, 420, 28, 18], cells: 2 },
  { kind: "comb", rect: [488, 420, 56, 18], cells: 4 },
  { kind: "comb", rect: [400, 368, 28, 18], cells: 2, label: "Employer identification number" },
  { kind: "comb", rect: [437, 368, 98, 18], cells: 7 },
  { kind: "text", rect: [190, 260, 210, 16], label: "Signature" },
  { kind: "text", rect: [445, 260, 131, 16], label: "Date" },
  { kind: "text", rect: [36, 200, 264, 14], label: "Reference", scanOnly: true },
];

/** A purchase order: a ruled table (a heading row, five empty rows, a total row whose label spans three columns), a
 *  notes box with its label above, a "Prepared by" rule and an "Approved" check square. */
async function table(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([612, 792]), f = await doc.embedFont(StandardFonts.Helvetica), b = await doc.embedFont(StandardFonts.HelveticaBold);
  text(p, b, "Purchase order", 36, 750, 18);
  const xs = [36, 96, 336, 416, 576], ys = [720, 700, 680, 660, 640, 620, 600, 580];
  for (const y of ys) line(p, 36, y, 576, y, 0.6);
  for (const xx of [36, 576]) line(p, xx, 580, xx, 720, 0.6);
  for (const xx of [96, 336]) line(p, xx, 600, xx, 720, 0.6);
  line(p, 416, 580, 416, 720, 0.6);
  ["Item", "Description", "Qty", "Price"].forEach((h, i) => text(p, b, h, xs[i] + 4, 706, 9));
  text(p, b, "Total", 40, 586, 9);
  text(p, f, "Notes", 36, 486, 9); box(p, 36, 380, 540, 100);
  text(p, f, "Prepared by:", 36, 540, 9); line(p, 100, 538, 300, 538);
  box(p, 36, 510, 10, 10, 0.6); text(p, f, "Approved", 50, 511.5, 9);
  return doc.save();
}
const TABLE_TRUTH: Truth[] = [
  ...[0, 1, 2, 3, 4].flatMap((r) => [0, 1, 2, 3].map((c): Truth => ({ kind: "text", rect: [[36, 96, 336, 416][c], 680 - r * 20, [60, 240, 80, 160][c], 20], label: ["Item", "Description", "Qty", "Price"][c] }))),
  { kind: "text", rect: [416, 580, 160, 20], label: "Total Price" },
  { kind: "text", rect: [36, 380, 540, 100], label: "Notes", multiline: true },
  { kind: "text", rect: [100, 538, 200, 16], label: "Prepared by" },
  { kind: "check", rect: [36, 510, 10, 10], label: "Approved" },
];

/** A contact form already partly marked, as printed: check squares with an X, a filled circle, a tick and a slash in
 *  them, a labelled box with an X across it and one struck through, a blank crossed out; beside them the same kinds
 *  left empty. Only the empty ones are places to fill in. */
async function premarked(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([612, 792]), f = await doc.embedFont(StandardFonts.Helvetica), b = await doc.embedFont(StandardFonts.HelveticaBold);
  text(p, b, "Contact preferences", 36, 750, 16);
  box(p, 36, 690, 540, 24); text(p, f, "Full name", 39, 706, 7);
  box(p, 36, 650, 540, 24); text(p, f, "Old address", 39, 666, 7); line(p, 40, 652, 570, 662, 0.8); line(p, 40, 662, 570, 652, 0.8); // (an X across it)
  box(p, 36, 610, 540, 24); text(p, f, "Previous employer", 39, 626, 7); line(p, 40, 612, 572, 621, 0.8); // (struck through)
  const sq = (x: number, y: number, label: string) => { box(p, x, y, 10, 10, 0.6); text(p, f, label, x + 14, y + 2, 8); };
  sq(46, 570, "Email me");
  sq(176, 570, "Text me"); line(p, 177.5, 571.5, 184.5, 578.5, 0.8); line(p, 177.5, 578.5, 184.5, 571.5, 0.8); // an X
  sq(306, 570, "Call me"); p.drawCircle({ x: 311, y: 575, size: 2.8, color: BLACK }); // a filled circle
  sq(436, 570, "Mail me"); p.drawSvgPath("M 0 0 L 2.5 3 L 7 -4", { x: 437.5, y: 576, borderColor: BLACK, borderWidth: 0.9 }); // a tick
  sq(46, 546, "Weekdays");
  sq(176, 546, "Weekends"); line(p, 177, 547, 185, 555, 0.8); // a slash
  text(p, f, "Signature", 36, 502, 8); line(p, 110, 500, 330, 500);
  text(p, f, "Middle name", 360, 502, 8); line(p, 430, 500, 576, 500); line(p, 434, 502, 572, 514, 0.8); // (a blank crossed out)
  return doc.save();
}
const PREMARKED_TRUTH: Truth[] = [
  { kind: "text", rect: [36, 690, 540, 14], label: "Full name" },
  { kind: "check", rect: [46, 570, 10, 10], label: "Email me" },
  { kind: "check", rect: [46, 546, 10, 10], label: "Weekdays" },
  { kind: "text", rect: [110, 500, 220, 16], label: "Signature" },
];

/** A shipping label on a page turned 90° (/Rotate 90), drawn to read upright: a name box 150 by 20 as it's shown (20 by
 *  150 in the page's own space), an address box, a check square, a date rule and a ZIP comb. The truth is in the page's
 *  own space. */
async function turned(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([612, 792]), f = await doc.embedFont(StandardFonts.Helvetica), b = await doc.embedFont(StandardFonts.HelveticaBold);
  p.setRotation(degrees(90));
  p.pushOperators(concatTransformationMatrix(0, 1, -1, 0, 612, 0)); // (the view's x along the page's y: it reads upright when turned)
  text(p, b, "Shipping label", 36, 570, 16);
  text(p, f, "Name", 36, 526, 9); box(p, 80, 520, 150, 20);
  text(p, f, "Address", 36, 476, 9); box(p, 80, 440, 300, 50);
  box(p, 36, 410, 10, 10, 0.6); text(p, f, "Fragile", 50, 411.5, 9);
  text(p, f, "Date", 36, 372, 9); line(p, 70, 370, 250, 370);
  text(p, f, "ZIP code", 400, 544, 8); for (let i = 0; i < 5; i++) box(p, 400 + i * 14, 520, 14, 18, 0.6);
  return doc.save();
}
/** A rectangle drawn in the turned page's view, in the page's own space. */
const fromView90 = (vx: number, vy: number, w: number, h: number): [number, number, number, number] => [612 - vy - h, vx, h, w];
const TURNED_TRUTH: Truth[] = [
  { kind: "text", rect: fromView90(80, 520, 150, 20), label: "Name" },
  { kind: "text", rect: fromView90(80, 440, 300, 50), label: "Address", multiline: true },
  { kind: "check", rect: fromView90(36, 410, 10, 10), label: "Fragile" },
  { kind: "text", rect: fromView90(70, 370, 180, 16), label: "Date" },
  { kind: "comb", rect: fromView90(400, 520, 70, 18), cells: 5, label: "ZIP code" },
];

export const FLAT_FORMS: FlatForm[] = [
  { name: "w9", build: () => w9(true), truth: W9_TRUTH.filter((t) => !t.scanOnly) },
  { name: "table", build: table, truth: TABLE_TRUTH },
  { name: "premarked", build: premarked, truth: PREMARKED_TRUTH },
  { name: "turned", build: turned, truth: TURNED_TRUTH, turned: 90 },
];

/** A scanned copy: each page drawn by pdf.js at `scale` pixels a point, in grey, the one picture on its page (turned
 *  as the page was, so it reads the same). */
export async function scanned(src: Uint8Array, scale = 3): Promise<Uint8Array> {
  const r = await pdfjsReader.open(src), out = await PDFDocument.create(), turns = (await PDFDocument.load(src)).getPages().map((p) => p.getRotation().angle);
  try {
    for (let i = 0; i < r.count; i++) {
      const img = await r.render(i, { scale, annotations: false, allLayers: false }), grey = new Uint8Array(img.w * img.h);
      for (let k = 0; k < grey.length; k++) grey[k] = Math.round(0.299 * img.rgba[k * 4] + 0.587 * img.rgba[k * 4 + 1] + 0.114 * img.rgba[k * 4 + 2]);
      const W = img.view[2] - img.view[0], H = img.view[3] - img.view[1], p = out.addPage([W, H]);
      if (turns[i]) p.setRotation(degrees(turns[i])); // (a turned page is scanned as it's shown: the picture upright on the screen)
      const pic = out.context.register(out.context.flateStream(grey, { Type: "XObject", Subtype: "Image", Width: img.w, Height: img.h, ColorSpace: "DeviceGray", BitsPerComponent: 8 } as never));
      p.node.set(PDFName.of("Resources"), out.context.obj({ XObject: { Scan: pic } }));
      p.node.set(PDFName.of("Contents"), out.context.register(out.context.flateStream(new TextEncoder().encode(`q ${W} 0 0 ${H} 0 0 cm /Scan Do Q`))));
    }
  } finally { await r.close(); }
  return out.save();
}
const bare = (l: Truth[]) => l.map(({ label: _l, ...t }) => t);
export const SCAN_TRUTH: Record<string, Truth[]> = { w9: bare(W9_TRUTH), table: bare(TABLE_TRUTH), premarked: bare(PREMARKED_TRUTH), turned: bare(TURNED_TRUTH) };

/** How well what was found matches the truth: a found place matches a true one of its kind (a comb with as many boxes)
 *  when their spans across overlap by 70% of the wider and their feet are within 4 points, with half the lower's height
 *  shared. */
export function score(found: { kind: FoundKind; rect: number[]; cells?: number; label: string }[], truth: Truth[]) {
  const match = (a: { kind: FoundKind; rect: number[]; cells?: number }, t: Truth) => {
    if (a.kind !== t.kind || (t.cells && a.cells !== t.cells)) return false;
    const ov = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
    const [x, y, w, h] = a.rect, [tx, ty, tw, th] = t.rect;
    return ov(x, x + w, tx, tx + tw) >= 0.7 * Math.max(w, tw) && Math.abs(y - ty) <= 4 && ov(y, y + h, ty, ty + th) >= 0.5 * Math.min(h, th);
  };
  const hit = truth.map((t) => found.findIndex((f) => match(f, t)));
  const used = new Set(hit.filter((i) => i >= 0));
  const labelled = truth.map((t, i) => (t.label && hit[i] >= 0 ? found[hit[i]].label.toLowerCase().includes(t.label.toLowerCase()) : null));
  return {
    recall: hit.filter((i) => i >= 0).length / truth.length, precision: found.length ? used.size / found.length : 1,
    missed: truth.filter((_, i) => hit[i] < 0), extra: found.filter((_, i) => !used.has(i)),
    labels: labelled.filter((x) => x !== null).length ? labelled.filter((x) => x === true).length / labelled.filter((x) => x !== null).length : 1,
    wrongLabels: truth.map((t, i) => (labelled[i] === false ? `${t.label} ≠ "${found[hit[i]].label}"` : null)).filter(Boolean),
  };
}
