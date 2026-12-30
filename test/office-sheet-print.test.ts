// Page setup (src/office/sheet/print.ts): read from a sheet, changed, and written by patching the sheet's own elements,
// with the print area and titles as Excel's built-in names. Excel's PDFs of these settings showed landscape, one page
// wide, gridlines, the repeated first row, the header and footer with page numbers, the print area at 150 % on A4.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { fromRows, newBook, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { MARGINS, hfCode, hfParts, printName, printTitles, readPrint, setPrint, setPrintArea, setPrintTitles, sheetPrXml, headerFooterXml } from "../src/office/sheet/print.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { parse } from "../src/office/sheet/xml.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const sheet1 = async (b: Book) => strFromU8(unzipSync(await writeXlsx(b))["xl/worksheets/sheet1.xml"]);

test("a sheet's page setup is read from its elements", () => {
  const root = parse(`<worksheet><sheetPr><tabColor rgb="FFFF0000"/><pageSetUpPr fitToPage="1"/></sheetPr><printOptions gridLines="1" horizontalCentered="1"/><pageMargins left="0.25" right="0.25" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup paperSize="9" scale="80" fitToHeight="0" orientation="landscape" r:id="rId1"/><headerFooter differentFirst="1"><oddHeader>&amp;CJobs</oddHeader><oddFooter>&amp;RPage &amp;P of &amp;N</oddFooter><firstHeader>&amp;CFirst</firstHeader></headerFooter></worksheet>`);
  assert.deepEqual(readPrint(root), { orient: "landscape", paper: 9, fit: { w: 1, h: 0 }, margins: MARGINS.narrow, grid: 1, hCenter: 1, header: "&CJobs", footer: "&RPage &P of &N", diffFirst: 1, firstHeader: "&CFirst" });
  // written back: the first page's header as it's held, and what the editor doesn't model (alignWithMargins) as it was
  const src = `<headerFooter differentFirst="1" alignWithMargins="0"><oddHeader>&amp;CJobs</oddHeader><firstHeader>&amp;CFirst</firstHeader></headerFooter>`, hf = parse(src);
  assert.equal(headerFooterXml({ ...readPrint(parse(`<worksheet>${src}</worksheet>`)), header: "&LNew", footer: "&C&A" }, src, hf), `<headerFooter differentFirst="1" alignWithMargins="0"><oddHeader>&amp;LNew</oddHeader><oddFooter>&amp;C&amp;A</oddFooter><firstHeader>&amp;CFirst</firstHeader></headerFooter>`);
  const pr = `<sheetPr codeName="Sheet1"><tabColor rgb="FFFF0000"/></sheetPr>`;
  assert.equal(sheetPrXml({ fit: { w: 1, h: 1 } }, pr, parse(pr)), `<sheetPr codeName="Sheet1"><tabColor rgb="FFFF0000"/><pageSetUpPr fitToPage="1"/></sheetPr>`);
});

test("header and footer codes in three parts and back", () => {
  assert.deepEqual(hfParts("&LMade by A&&B&C&\"Arial,Bold\"Title&RPage &P of &N"), ["Made by A&&B", "&\"Arial,Bold\"Title", "Page &P of &N"]);
  assert.equal(hfCode(["", "Jobs", "Page &P"]), "&CJobs&RPage &P");
  assert.deepEqual(hfParts("Plain words"), ["", "Plain words", ""], "words with no section are the centre's");
});

test("page setup set here is written, kept by an unrelated save, and read back", async () => {
  let b = recalc(fromRows(newBook(["Jobs"]), 0, [["Job", "Hours"], ["Wiring", 4], ["Panel", 6]]));
  b = setPrint(b, 0, { orient: "landscape", fit: { w: 1, h: 0 }, grid: 1, hCenter: 1, margins: MARGINS.narrow, header: "&CJob list", footer: "&LPrint test&RPage &P of &N" });
  b = setPrintTitles(b, 0, [0, 0], null);
  b = setPrintArea(b, 0, { r1: 0, c1: 0, r2: 2, c2: 1 });
  const x = await sheet1(b);
  for (const want of [/<sheetPr><pageSetUpPr fitToPage="1"\/><\/sheetPr><dimension/, /<printOptions horizontalCentered="1" gridLines="1"\/><pageMargins left="0.25" right="0.25" top="0.75" bottom="0.75" header="0.3" footer="0.3"\/><pageSetup orientation="landscape" fitToHeight="0"\/><headerFooter><oddHeader>&amp;CJob list<\/oddHeader><oddFooter>&amp;LPrint test&amp;RPage &amp;P of &amp;N<\/oddFooter><\/headerFooter><\/worksheet>/]) assert.match(x, want);
  const back = (await readXlsx(await writeXlsx(b))).book;
  assert.deepEqual(back.sheets[0].print, b.sheets[0].print);
  assert.deepEqual([printName(back, back.sheets[0].id, "area")?.ref, printTitles(back, back.sheets[0].id)], ["Jobs!$A$1:$B$3", { rows: [0, 0], cols: null }]);
  // the print area follows rows put in above it, as names do
  const moved = ops.insertRows(back, 0, 0, 2);
  assert.equal(printName(moved, moved.sheets[0].id, "area")?.ref, "Jobs!$A$3:$B$5");
  // turned off again: the defaults
  const plain = setPrint(back, 0, { orient: undefined, fit: undefined, grid: undefined, hCenter: undefined, margins: undefined, header: undefined, footer: undefined });
  assert.match(await sheet1(plain), /<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"\/><\/worksheet>$/);
});

test("Excel's own page setup is patched, not replaced", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  assert.deepEqual(book.sheets[0].print, { orient: "portrait", margins: MARGINS.normal });
  book = setPrint(book, 0, { orient: "landscape", paper: 9 });
  assert.match(await sheet1(book), /<pageSetup orientation="landscape" horizontalDpi="0" verticalDpi="0" paperSize="9"\/>/);
});
