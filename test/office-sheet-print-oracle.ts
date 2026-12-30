// Excel's own PDFs of the print fixtures (test/fixtures/office/sheet/print/*.xlsx, each a workbook Excel for Mac
// saved), read down to what the print test compares: each page's size and the words on it, where they sit. The PDFs
// came from `node scripts/office-check.mjs <file>` (Excel's "Save as PDF" of the whole workbook, 2026-10-12); this
// keeps only their words, so no font of Excel's is in the repo.
//   node --experimental-strip-types test/office-sheet-print-oracle.ts <folder of <name>.pdf>
// writes test/fixtures/office/sheet/excel-print.json.gz for every fixture with a PDF of the same name there.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

export type Word = [text: string, x: number, y: number];
export type PdfPage = { w: number; h: number; words: Word[] };
export const FIXTURES = new URL("./fixtures/office/sheet/print/", import.meta.url).pathname;
export const ANSWERS = new URL("./fixtures/office/sheet/excel-print.json.gz", import.meta.url).pathname;

/** Each page of a PDF: its size and its words (pdf.js's text items), x from the left and y (the baseline) from the top. */
export async function pdfWords(bytes: Uint8Array): Promise<PdfPage[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise, out: PdfPage[] = [];
  for (let p = 1; p <= d.numPages; p++) {
    const pg = await d.getPage(p), [, , w, h] = pg.view;
    const words = ((await pg.getTextContent()).items as { str?: string; transform?: number[] }[]).filter((i) => i.str?.trim()).map((i): Word => [i.str!.trim(), Math.round(i.transform![4] * 10) / 10, Math.round((h - i.transform![5]) * 10) / 10]);
    out.push({ w: Math.round(w * 100) / 100, h: Math.round(h * 100) / 100, words });
  }
  await d.cleanup?.();
  return out;
}
export const excelAnswers = (): Record<string, PdfPage[]> => JSON.parse(gunzipSync(readFileSync(ANSWERS)).toString("utf8"));

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) throw new Error("Give the folder holding Excel's PDFs of the fixtures (<name>.pdf).");
  const out: Record<string, PdfPage[]> = {};
  for (const f of readdirSync(FIXTURES).filter((x) => x.endsWith(".xlsx")).sort()) {
    const pdf = join(dir, f.replace(/\.xlsx$/, ".pdf"));
    if (existsSync(pdf)) out[f] = await pdfWords(new Uint8Array(readFileSync(pdf)));
  }
  writeFileSync(ANSWERS, gzipSync(JSON.stringify(out)));
  console.log(`${Object.keys(out).length} workbooks, ${Object.values(out).reduce((n, p) => n + p.length, 0)} pages → ${ANSWERS}`);
}
