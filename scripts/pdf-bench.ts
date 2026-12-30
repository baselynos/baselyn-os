#!/usr/bin/env -S node --experimental-strip-types
// Big PDFs, measured (synthetic files only: nothing of anyone's is read). Writes three files into a folder and times
// what Office does with each, in Node (the same code the editor's worker runs) and, with --browser, in the editor
// itself: the built UI served by a real OS server on a throwaway config and data folder, driven over the DevTools
// protocol (test/cdp.ts), measuring how long the tab is busy at a stretch (long tasks) as well as how long things take.
//
//   node --expose-gc --experimental-strip-types scripts/pdf-bench.ts <folder> [--browser] [--only=pages|images|annots]
//     [--images-mb=<n>] (the pictures file's size: 44 by default, the file just under the editor's 50 MB)
//
// The files:
//   pages-500.pdf    500 Letter pages of text and rules, a text field on the first and the last page
//   images-48mb.pdf  just under 50 MB (the most the editor edits, PDF_EDIT_MAX): pages each holding one large
//                    photograph-like JPEG (no two alike)
//   annots-5000.pdf  50 pages of 100 comments each (boxes with appearances, highlights and free text without,
//                    notes with pop-ups), a text field on the first page
// Each is opened (inspect), filled and saved (applyEdits), combined with a one-page file, split in two, has one box
// redacted on its first page, and (the pictures one) is made smaller. Times are wall-clock; memory is the process's
// resident set at its highest while a step ran (sampled every 20 ms), and in the browser the page's JS heap.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

const args = process.argv.slice(2), dir = args.find((a) => !a.startsWith("--")), browser = args.includes("--browser"), only = args.find((a) => a.startsWith("--only="))?.slice(7);
const imagesMB = Number(args.find((a) => a.startsWith("--images-mb="))?.slice(12) ?? 44); // (the pictures' total; the file comes out a few MB more)
if (!dir) { console.error("usage: node --experimental-strip-types scripts/pdf-bench.ts <folder> [--browser] [--only=pages|images|annots]"); process.exit(2); }
const out = resolve(dir);
mkdirSync(out, { recursive: true });
const { PDFDocument, PDFName, PDFString, StandardFonts, rgb } = await import("@cantoo/pdf-lib");
const sharp = (await import("sharp")).default;
const N = (s: string) => PDFName.of(s);

// ── the files ────────────────────────────────────────────
const WORDS = "the of and to in is that for it as with was on be by at this from or have an are not but which all were when we there can more if no out so said what up its about into than them only other new some could time these two may then do first any my now such like our over man me even most made after also did many before must through back years where much your way well down should because each just those people how too little state good very make world still own see men work long get here between both life being under never day same another know while last might us great old year off come since against go came right used take three".split(" ");
const sentence = (k: number) => Array.from({ length: 14 }, (_, i) => WORDS[(k * 31 + i * 7) % WORDS.length]).join(" ");

async function pages500(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), form = doc.getForm();
  for (let p = 0; p < 500; p++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Synthetic report, page ${p + 1} of 500`, { x: 54, y: 740, size: 14, font });
    for (let l = 0; l < 44; l++) page.drawText(`${l + 1}. ${sentence(p * 44 + l)}`, { x: 54, y: 712 - l * 15, size: 9.5, font, color: rgb(0.1, 0.1, 0.1) });
    page.drawRectangle({ x: 54, y: 50, width: 504, height: 0.8, color: rgb(0.4, 0.4, 0.4) });
    if (p === 0 || p === 499) form.createTextField(p ? "Signed off by" : "Prepared by").addToPage(page, { x: 380, y: 60, width: 170, height: 18, font });
  }
  return doc.save();
}
/** A photograph-like picture: smooth colour fields with grain over them, so a JPEG of it is big and none is alike. */
async function photo(w: number, h: number, seed: number): Promise<Uint8Array> {
  const px = Buffer.alloc(w * h * 3), grain = randomBytes(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = y * w + x, g = grain[k] - 128;
    px[k * 3] = Math.max(0, Math.min(255, 128 + 100 * Math.sin((x + seed * 37) / 97) + g * 0.6));
    px[k * 3 + 1] = Math.max(0, Math.min(255, 128 + 100 * Math.sin((y + seed * 53) / 131) + g * 0.6));
    px[k * 3 + 2] = Math.max(0, Math.min(255, 128 + 90 * Math.cos((x + y + seed * 11) / 173) + g * 0.6));
  }
  return new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer());
}
async function images48(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), form = doc.getForm();
  let total = 0, n = 0;
  while (total < imagesMB * 1024 * 1024) { // (44 by default: the file just under the 50 MB the editor edits a PDF up to, PDF_EDIT_MAX in src/lib/office.ts)
    const jpg = await photo(3000, 2250, n), img = await doc.embedJpg(jpg), page = doc.addPage([792, 612]);
    page.drawImage(img, { x: 36, y: 60, width: 720, height: 540 });
    page.drawText(`Site photograph ${n + 1} (synthetic)`, { x: 36, y: 30, size: 11, font });
    if (n === 0) form.createTextField("Inspector").addToPage(page, { x: 560, y: 24, width: 196, height: 20, font });
    total += jpg.length; n++;
  }
  return doc.save();
}
async function annots5000(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), ctx = doc.context;
  for (let p = 0; p < 50; p++) {
    const page = doc.addPage([612, 792]);
    for (let l = 0; l < 40; l++) page.drawText(sentence(p * 40 + l), { x: 54, y: 740 - l * 17, size: 10, font });
    const list = [];
    for (let k = 0; k < 100; k++) {
      const x = 40 + (k % 10) * 54, y = 60 + Math.floor(k / 10) * 68, kind = k % 4;
      if (kind === 0) { // a box with its own appearance
        const ap = ctx.register(ctx.flateStream(`1 0 0 RG 1 w 0.5 0.5 39 19 re S`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 40, 20] } as never));
        list.push(ctx.register(ctx.obj({ Type: "Annot", Subtype: "Square", Rect: [x, y, x + 40, y + 20], C: [1, 0, 0], T: PDFString.of("Reviewer"), Contents: PDFString.of(`Box ${p}-${k}`), AP: ctx.obj({ N: ap }) } as never)));
      } else if (kind === 1) { // a highlight with no appearance (drawn from its entries)
        list.push(ctx.register(ctx.obj({ Type: "Annot", Subtype: "Highlight", Rect: [x, y, x + 46, y + 12], C: [1, 1, 0], QuadPoints: [x, y + 12, x + 46, y + 12, x, y, x + 46, y], T: PDFString.of("Reviewer") } as never)));
      } else if (kind === 2) { // a note and its pop-up
        const note = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [x, y, x + 18, y + 18], C: [1, 0.8, 0], T: PDFString.of("Reviewer"), Contents: PDFString.of(`Note ${p}-${k}: ${sentence(k)}`), Name: N("Comment") } as never));
        const pop = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Popup", Rect: [x + 20, y, x + 200, y + 80], Parent: note } as never));
        (ctx.lookup(note) as never as { set(k: unknown, v: unknown): void }).set(N("Popup"), pop);
        list.push(note, pop);
      } else { // free text with no appearance
        list.push(ctx.register(ctx.obj({ Type: "Annot", Subtype: "FreeText", Rect: [x, y, x + 50, y + 22], DA: PDFString.of("/Helv 8 Tf 0 0 1 rg"), Contents: PDFString.of(`Text ${k}`), T: PDFString.of("Reviewer") } as never)));
      }
    }
    page.node.set(N("Annots"), ctx.obj(list));
  }
  doc.getForm().createTextField("Reviewed by").addToPage(doc.getPage(0), { x: 380, y: 20, width: 170, height: 18, font });
  return doc.save();
}

// ── measuring ────────────────────────────────────────────
type Row = { file: string; step: string; ms: number; peakMB: number; note?: string };
const rows: Row[] = [];
async function step<T>(file: string, name: string, f: () => Promise<T>, note?: (v: T) => string): Promise<T | null> {
  globalThis.gc?.();
  const base = process.memoryUsage().rss;
  let peak = base;
  const t = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
  const t0 = performance.now();
  try {
    const v = await f();
    peak = Math.max(peak, process.memoryUsage().rss);
    rows.push({ file, step: name, ms: Math.round(performance.now() - t0), peakMB: Math.round(peak / 1048576), ...(note ? { note: note(v) } : {}) });
    return v;
  } catch (e: any) {
    rows.push({ file, step: name, ms: Math.round(performance.now() - t0), peakMB: Math.round(peak / 1048576), note: `failed: ${String(e?.message ?? e).slice(0, 160)}` });
    return null;
  } finally { clearInterval(t); }
}
const mb = (b: Uint8Array) => `${(b.length / 1048576).toFixed(1)} MB`;

const files: { name: string; make: () => Promise<Uint8Array>; field: string; key: string }[] = [
  { name: "pages-500.pdf", make: pages500, field: "Prepared by", key: "pages" },
  { name: imagesMB === 44 ? "images-48mb.pdf" : `images-${imagesMB + 4}mb.pdf`, make: images48, field: "Inspector", key: "images" },
  { name: "annots-5000.pdf", make: annots5000, field: "Reviewed by", key: "annots" },
].filter((f) => !only || f.key === only);

const { inspect, applyEdits } = await import("../src/office/pdf/ops.ts");
const { combine, split } = await import("../src/office/pdf/combine.ts");
const { redact } = await import("../src/office/pdf/redact.ts");
const { optimise } = await import("../src/office/pdf/optimise.ts");
const small = await (async () => { const d = await PDFDocument.create(); d.addPage([612, 792]).drawText("One more page", { x: 72, y: 700, size: 14, font: await d.embedFont(StandardFonts.Helvetica) }); return d.save(); })();
const made: { name: string; bytes: Uint8Array; field: string }[] = [];
for (const f of files) {
  const bytes = await step(f.name, "make", f.make, (b) => mb(b));
  if (!bytes) continue;
  writeFileSync(join(out, f.name), bytes);
  made.push({ name: f.name, bytes, field: f.field });
  const info = await step(f.name, "open (inspect)", () => inspect(bytes), (i) => `${i.pages.length} pages, ${i.fields.length} fields`);
  if (!info) continue;
  await step(f.name, "fill and save", () => applyEdits(bytes, { pages: null, objects: [], form: { [f.field]: "Pat Sample" } }), mb);
  await step(f.name, "combine with a page", () => combine([{ kind: "pdf", name: f.name, bytes }, { kind: "pdf", name: "one.pdf", bytes: small }]), mb);
  const n = info.pages.length, half = Math.ceil(n / 2);
  await step(f.name, "split in two", () => split(bytes, [Array.from({ length: half }, (_, i) => i), Array.from({ length: n - half }, (_, i) => half + i)]), (r) => r.map(mb).join(" + "));
  await step(f.name, "redact one box on page 1", () => redact(bytes, [{ page: 0, rects: [[50, 700, 220, 22]] }]), (r) => `${mb(r.bytes)}${r.report.pictures.length ? `, ${r.report.pictures.length} page(s) as pictures` : ""}`);
  if (f.key === "images") await step(f.name, "reduce file size (150 dpi)", () => optimise(bytes, { dpi: 150 }), (r) => mb(r.bytes));
}

// ── in the editor ────────────────────────────────────────
if (browser) {
  const { browserBench } = await import("./pdf-bench-browser.ts");
  for (const r of await browserBench(made)) rows.push(r);
}

writeFileSync(join(out, "bench.json"), JSON.stringify(rows, null, 2));
const w = (s: string, n: number) => s.padEnd(n);
console.log(`${w("file", 18)} ${w("step", 34)} ${"ms".padStart(8)} ${"peak MB".padStart(8)}  note`);
for (const r of rows) console.log(`${w(r.file, 18)} ${w(r.step, 34)} ${String(r.ms).padStart(8)} ${String(r.peakMB).padStart(8)}  ${r.note ?? ""}`);
process.exit(0);
