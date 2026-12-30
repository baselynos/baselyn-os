// Office → PDF page stamps (model.ts stampText / stampPlace, ops.ts drawStamps): page numbers, headers and footers, Bates
// numbers and watermarks land on the chosen pages, read upright on turned pages, and are marked as artifacts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts, degrees } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { applyEdits } from "../src/office/pdf/ops.ts";
import { parseContent } from "../src/office/pdf/content.ts";
import { stampPages, stampText, type PageStamp } from "../src/office/pdf/model.ts";
import { checkFile, png, reopen } from "./office-pdf-helpers.ts";

const base: PageStamp = { id: "s", kind: "number", text: "Page {page} of {pages}", start: 1, pos: "bc", size: 10, color: "#111111", opacity: 1, font: "Helvetica", margin: 28, angle: 45, pages: "" };
async function three(turnLast = false) { const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica); for (let i = 0; i < 3; i++) { const p = d.addPage([600, 800]); p.drawText(`Body ${i + 1}`, { x: 60, y: 600, size: 14, font: f }); if (turnLast && i === 2) p.setRotation(degrees(90)); } return d.save(); }
/** Each page's text items as the reader sees the page (its view, turned the way it's shown), with their direction. */
async function seen(bytes: Uint8Array) {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, standardFontDataUrl: "node_modules/pdfjs-dist/standard_fonts/" }), pdf = await task.promise, out = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i), vp = page.getViewport({ scale: 1 });
      const items = ((await page.getTextContent()).items as any[]).filter((t) => t.str?.trim()).map((t) => {
        const [x, y] = vp.convertToViewportPoint(t.transform[4], t.transform[5]), [x2, y2] = vp.convertToViewportPoint(t.transform[4] + t.transform[0], t.transform[5] + t.transform[1]);
        return { str: t.str, x, y, deg: Math.round((Math.atan2(-(y2 - y), x2 - x) * 180) / Math.PI) || 0, w: t.width };
      });
      out.push({ W: vp.width, H: vp.height, items });
    }
    return out;
  } finally { await task.destroy(); }
}

test("page numbers, a header, Bates numbers and a watermark land where they're asked for, on the pages asked for", async () => {
  const stamps: PageStamp[] = [
    base,
    { ...base, id: "h", kind: "text", text: "{file}: confidential", pos: "tl", size: 9 },
    { ...base, id: "b", kind: "bates", text: "ABC", digits: 6, suffix: "-X", start: 100, pos: "br", pages: "2-" },
    { ...base, id: "w", kind: "watermark", text: "DRAFT", size: 60, color: "#c7392b", opacity: 0.25, pos: "center" },
  ];
  const out = await applyEdits(await three(), { pages: null, objects: [], form: {}, stamps, fileName: "Lease.pdf" });
  await checkFile(out, 3);
  const pages = await seen(out);
  pages.forEach((p, i) => {
    const num = p.items.find((t) => t.str === `Page ${i + 1} of 3`)!;
    assert.ok(num, `page ${i + 1} has its number`);
    assert.ok(Math.abs(num.x + num.w / 2 - p.W / 2) < 2 && p.H - num.y > 28 && p.H - num.y < 36, "bottom centre, inside the margin");
    const head = p.items.find((t) => t.str === "Lease: confidential")!;
    assert.ok(head && Math.abs(head.x - 28) < 0.5 && head.y < 40, "the header top left");
    const bates = p.items.find((t) => t.str.startsWith("ABC"));
    if (i === 0) assert.equal(bates, undefined, "Bates starts on page 2");
    else assert.equal(bates!.str, `ABC${String(100 + i - 1).padStart(6, "0")}-X`);
    const wm = p.items.find((t) => t.str === "DRAFT")!;
    assert.equal(wm.deg, 45, "the watermark rises at 45°");
  });
  const doc = await reopen(out), c = parseContent(new Uint8Array(await (async () => { const { pageContent } = await import("../src/office/pdf/content.ts"); return pageContent(doc.context, doc.getPage(0).node.get((await import("@cantoo/pdf-lib")).PDFName.of("Contents")))!; })()));
  assert.equal(c.filter((o) => o.op === "BMC" && (o.args[0] as any).n === "Artifact").length, 3, "every stamp on page 1 (Bates starts on page 2) is a pagination artifact");
});

test("on a turned page the stamp reads upright where the reader shows the page's bottom", async () => {
  const out = await applyEdits(await three(true), { pages: null, objects: [], form: {}, stamps: [base] });
  const p = (await seen(out))[2], num = p.items.find((t) => t.str === "Page 3 of 3")!;
  assert.equal(p.W, 800, "the page shows on its side");
  assert.equal(num.deg, 0, "upright as shown");
  assert.ok(Math.abs(num.x + num.w / 2 - p.W / 2) < 2 && p.H - num.y > 28 && p.H - num.y < 36);
});

test("a picture watermark, page choice and the words", async () => {
  const pic: PageStamp = { ...base, id: "p", kind: "picture", image: "img", scale: 0.5, opacity: 0.3, angle: 0, pos: "center", pages: "1, 3" };
  const out = await applyEdits(await three(), { pages: null, objects: [], form: {}, stamps: [pic], images: { img: { bytes: png(40, 20, [20, 40, 200]), type: "png" } } });
  const { seen: s } = await checkFile(out, 3);
  assert.deepEqual(s.map((x) => x.images), [1, 0, 1]);
  assert.deepEqual(stampPages({ ...base, pages: "2-" }, 4), [1, 2, 3]);
  assert.equal(stampText({ ...base, start: 5 }, 1, 3, 0, ""), "Page 5 of 7");
  assert.equal(stampText({ ...base, kind: "bates", text: "", digits: 4, start: 7 }, 3, 3, 2, ""), "0009");
});
