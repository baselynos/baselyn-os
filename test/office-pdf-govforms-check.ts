// What a filled government-style form (test/office-pdf-govforms.ts) should show, read back by pdf.js (and, with
// BWOS_PDFKIT=1, by PDFKit, Preview's engine): every value where it should be, check boxes and radio buttons on, comb
// boxes holding one character each in the middle of its box. Shared by the Node tests and the editor's browser test.
import assert from "node:assert/strict";
import { AnnotationMode, OPS, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { inspect } from "../src/office/pdf/ops.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import type { GovForm } from "./office-pdf-govforms.ts";
import { PDFKIT_ON, pdfkit, pdfkitPixels } from "./office-pdf-readers.ts";

const STD = "node_modules/pdfjs-dist/standard_fonts/";
export type Seen = { values: Map<string, unknown>; on: Set<string>; drawn: string[] };
/** What pdf.js reads: each field's value (a button's export value when it's on) and the text each page's appearances draw. */
export async function pdfjsSees(bytes: Uint8Array): Promise<Seen> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, standardFontDataUrl: STD }), pdf = await task.promise, out: Seen = { values: new Map(), on: new Set(), drawn: [] };
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      for (const a of (await page.getAnnotations()) as any[]) {
        if (a.subtype !== "Widget" || !a.fieldName) continue;
        if (a.checkBox) { if (a.fieldValue && a.fieldValue === a.exportValue) out.on.add(a.fieldName); }
        else if (a.radioButton) { if (a.fieldValue && a.fieldValue === a.buttonValue) out.values.set(a.fieldName, a.buttonValue); }
        else out.values.set(a.fieldName, a.fieldValue);
      }
      const ops = await page.getOperatorList({ annotationMode: AnnotationMode.ENABLE });
      let drawn = "";
      ops.fnArray.forEach((f: number, k: number) => { if (f === OPS.showText) drawn += (ops.argsArray[k][0] as any[]).map((g) => (g && typeof g === "object" ? g.unicode ?? "" : "")).join(""); });
      out.drawn.push(drawn);
    }
    return out;
  } finally { await task.destroy(); }
}
type Px = { w: number; h: number; rgba: ArrayLike<number> };
/** Comb boxes as drawn: for each box of the field's first widget, whether it holds ink and where its ink's middle is,
 *  as a share of the box's width (0.5 = the middle). The widget's own border is left out. */
export function combBoxes(img: Px, scale: number, top: number, rect: number[], boxes: number): { ink: number; at: number }[] {
  const [x, y, w, h] = rect, cell = w / boxes, out: { ink: number; at: number }[] = [];
  for (let b = 0; b < boxes; b++) {
    let ink = 0, sx = 0;
    const x0 = Math.ceil((x + b * cell + cell * 0.08) * scale), x1 = Math.floor((x + (b + 1) * cell - cell * 0.08) * scale);
    const y0 = Math.ceil((top - (y + h) + 2.5) * scale), y1 = Math.floor((top - y - 2.5) * scale);
    for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) { const k = (py * img.w + px) * 4; if (img.rgba[k] < 128 && img.rgba[k + 1] < 128 && img.rgba[k + 2] < 128) { ink++; sx += px; } }
    out.push({ ink, at: ink ? (sx / ink / scale - (x + b * cell)) / cell : NaN });
  }
  return out;
}
export async function drawnPage(bytes: Uint8Array, page: number): Promise<{ img: Px; scale: number; top: number }> {
  const d = await pdfjsReader.open(bytes);
  try { const img = await d.render(page, { scale: 3, annotations: true, allLayers: false }); return { img, scale: img.scale, top: img.view[3] }; } finally { await d.close(); }
}

/** Everything a filled form should show, in pdf.js (and PDFKit when it's on). */
export async function holds(g: GovForm, src: Uint8Array, out: Uint8Array, how: string) {
  const seen = await pdfjsSees(out);
  for (const [k, v] of Object.entries(g.expect.text)) assert.equal(String(seen.values.get(k) ?? ""), v, `${g.name} (${how}): ${k} reads ${v} in pdf.js`);
  for (const k of g.expect.on) assert.ok(seen.on.has(k), `${g.name} (${how}): ${k} is on in pdf.js`);
  for (const k of g.expect.off) assert.ok(!seen.on.has(k), `${g.name} (${how}): ${k} is off in pdf.js`);
  for (const [k, v] of Object.entries(g.expect.radio)) assert.equal(seen.values.get(k), v, `${g.name} (${how}): ${k} picks ${v} in pdf.js`);
  // every comb field: one character in each box, in its middle
  const info = await inspect(src);
  for (const c of g.comb) {
    const f = info.fields.find((x) => x.name === c.field)!, w = f.widgets[0], { img, scale, top } = await drawnPage(out, w.page);
    const boxes = combBoxes(img, scale, top, w.rect, c.boxes);
    boxes.forEach((b, i) => { assert.ok(b.ink > 0, `${g.name} (${how}): ${c.field} box ${i + 1} holds a character (pdf.js)`); assert.ok(b.at > 0.3 && b.at < 0.7, `${g.name} (${how}): ${c.field} box ${i + 1}'s character is in its middle (${b.at.toFixed(2)}, pdf.js)`); });
    if (PDFKIT_ON) {
      const kit = pdfkit(out, { png: true, scale: 3 }), page = kit.pages![w.page], px = await pdfkitPixels(page);
      const kb = combBoxes(px!, 3, page.crop[1] + page.crop[3], w.rect, c.boxes);
      kb.forEach((b, i) => { assert.ok(b.ink > 0 && b.at > 0.3 && b.at < 0.7, `${g.name} (${how}): ${c.field} box ${i + 1} in PDFKit (${b.at.toFixed(2)})`); });
    }
  }
  if (PDFKIT_ON) {
    const kit = pdfkit(out), annots = kit.pages!.flatMap((p) => p.annotations).filter((a) => a.field);
    // (PDFKit gives a choice field's value as the words the choice shows: Nevada for NV)
    const shows = (k: string, v: string) => { const f = info.fields.find((x) => x.name === k), i = f?.options?.indexOf(v) ?? -1; return f && i >= 0 && f.labels ? f.labels[i] : v; };
    for (const [k, v] of Object.entries(g.expect.text)) assert.ok(annots.some((a) => a.field === k && (a.value === v || a.value === shows(k, v))), `${g.name} (${how}): ${k} reads ${v} in PDFKit (${JSON.stringify(annots.filter((a) => a.field === k).map((a) => a.value))})`);
    for (const k of g.expect.on) assert.ok(annots.some((a) => a.field === k && a.state === "on"), `${g.name} (${how}): ${k} is on in PDFKit`);
    for (const [k, v] of Object.entries(g.expect.radio)) assert.ok(annots.some((a) => a.field === k && a.state === "on" && a.onState === v), `${g.name} (${how}): ${k} picks ${v} in PDFKit`);
  }
}

