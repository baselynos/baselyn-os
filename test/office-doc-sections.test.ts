// Sections and layout (model.ts SectProps, the writer's sectPr, the PDF's sections): a section's own start (next page,
// continuous, even / odd page), orientation, columns and different first page, read from Word and written back as
// Word writes them (§17.6.17, §17.6.22); different odd and even headers (settings' evenAndOddHeaders, an even
// headerReference); and the PDF laying each section out on its own page size, in its columns, with its own headers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { newModel, sectOf, type PNode } from "../src/office/doc/model.ts";

const parts = async (m: any) => Object.fromEntries(Object.entries(unzipSync(await exportDocx(m))).map(([k, v]) => [k, strFromU8(v)]));
const p = (text: string, attrs?: Record<string, unknown>): PNode => ({ type: "paragraph", ...(attrs ? { attrs } : {}), content: [{ type: "text", text }] });

test("Word's sections read: the first one's layout on the paragraph that ends it, the last one's in the settings", () => {
  const r = importDocx(new Uint8Array(readFileSync(new URL("./fixtures/office/doc/word-shapes-columns.docx", import.meta.url))));
  const end = r.model.doc.content!.find((n) => n.attrs?.sect)!;
  assert.deepEqual(sectOf(end.attrs!.sect), { type: "nextPage", landscape: false, cols: 1, colSpace: 36, titlePage: true });
  const s = r.model.settings;
  assert.deepEqual([s.sectType, s.landscape, s.columns, s.colSpace, s.titlePage, s.evenOdd], ["nextPage", false, 2, 36, false, false]);
});

test("section layouts written as Word writes them: landscape, columns, a continuous start, a new break, odd and even headers", async () => {
  const r = importDocx(new Uint8Array(readFileSync(new URL("./fixtures/office/doc/word-shapes-columns.docx", import.meta.url))));
  const c = r.model.doc.content!;
  const end = c.find((n) => n.attrs?.sect)!;
  end.attrs!.sect = { ...sectOf(end.attrs!.sect), landscape: true, cols: 3, colSpace: 18 };
  // a new break after the first paragraph: the first section ends there, the next starts on the same page
  c[0].attrs = { ...c[0].attrs, sect: { type: "nextPage", landscape: false, cols: 1, colSpace: 36, titlePage: false } };
  end.attrs!.sect = { ...end.attrs!.sect, type: "continuous" };
  Object.assign(r.model.settings, { columns: 1, sectType: "continuous", evenOdd: true, headerEven: "Even pages", pageNumber: "header-right" });
  const out = await parts(r.model), d = out["word/document.xml"];
  const sects = [...d.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)].map((m) => m[0]);
  assert.equal(sects.length, 3);
  // the new one: the last section's own (margins, headers) with its own layout
  assert.match(sects[0], /<w:pgSz w:w="12240" w:h="15840"\/>/);
  assert.doesNotMatch(sects[0], /<w:type /);
  // the turned one: Word's landscape page, three columns 0.25 in apart, still its own first page, starting on the same page
  assert.match(sects[1], /<w:type w:val="continuous"\/><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"\/>/);
  assert.match(sects[1], /<w:cols w:space="360" w:num="3"\/>/);
  assert.match(sects[1], /<w:titlePg\/>/);
  // the last: one column, a continuous start, and an even-page header beside the default one
  assert.match(sects[2], /<w:headerReference w:type="default" r:id="rId\d+"\/><w:headerReference w:type="even" r:id="rId\d+"\/>/);
  assert.match(sects[2], /<w:type w:val="continuous"\/>/);
  assert.match(sects[2], /<w:cols w:space="720"\/>/);
  assert.match(out["word/settings.xml"], /<w:evenAndOddHeaders\/>/);
  const evenPart = Object.keys(out).find((k) => /^word\/header\d+\.xml$/.test(k) && out[k].includes("Even pages"));
  assert.ok(evenPart, "the even header part");
  // and it reads back the same
  const back = importDocx(await exportDocx(r.model));
  const ends = back.model.doc.content!.filter((n) => n.attrs?.sect).map((n) => sectOf(n.attrs!.sect));
  assert.deepEqual(ends, [{ type: "nextPage", landscape: false, cols: 1, colSpace: 36, titlePage: false }, { type: "continuous", landscape: true, cols: 3, colSpace: 18, titlePage: true }]);
  assert.deepEqual([back.model.settings.columns, back.model.settings.sectType, back.model.settings.evenOdd, back.model.settings.headerEven], [1, "continuous", true, "Even pages"]);
});

test("the PDF: each section on its own page size, in its columns, with its own first page and even headers", async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const words = "Field notes run long enough to wrap onto several lines inside a narrow column of text. ";
  const m = newModel({ header: "Odd header", headerEven: "Even header", evenOdd: true, columns: 2, sectType: "nextPage" } as any);
  m.doc = { type: "doc", content: [
    p("Cover page", { sect: { type: "nextPage", landscape: false, cols: 1, colSpace: 36, titlePage: true } }),
    ...Array.from({ length: 3 }, () => p(words.repeat(3))),
    p("End of the landscape part", { sect: { type: "nextPage", landscape: true, cols: 1, colSpace: 36, titlePage: false } }),
    ...Array.from({ length: 30 }, (_, i) => p(`Column line ${i} ${words}`)),
  ] };
  const r = await exportPdf(m);
  const doc = await pdfjs.getDocument({ data: r.bytes.slice(), verbosity: 0 }).promise;
  const page = async (n: number) => { const pg = await doc.getPage(n); const [, , w, h] = pg.view; return { w, h, items: ((await pg.getTextContent()).items as any[]).filter((i) => i.str.trim()).map((i) => ({ s: i.str as string, x: i.transform[4] as number, y: i.transform[5] as number })) }; };
  const p1 = await page(1), p2 = await page(2), p3 = await page(3);
  assert.equal(p1.w, 612, "section 1: portrait");
  assert.ok(!p1.items.some((i) => /header/.test(i.s)), "section 1 has its own first page: no header on it");
  assert.deepEqual([p2.w, p2.h], [792, 612], "section 2 is landscape");
  assert.ok(p2.items.some((i) => i.s === "Even header"), "page 2 is even: the even header");
  assert.equal(p3.w, 612, "the last section is portrait again, on a new page");
  assert.ok(p3.items.some((i) => i.s === "Odd header"));
  const xs = new Set(p3.items.filter((i) => /^Column line/.test(i.s)).map((i) => Math.round(i.x)));
  assert.equal(xs.size, 2, `two columns: the lines start at two places (${[...xs].join(", ")})`);
});
