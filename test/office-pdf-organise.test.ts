// Office → PDF: combining files into a new PDF, splitting one into several, and making sure a file made from some pages
// of another carries nothing of the pages left out (src/office/pdf/combine.ts, tidy.ts, outline.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts } from "@cantoo/pdf-lib";
import { applyEdits, extractPages, inspect, insertFrom, deletePages } from "../src/office/pdf/ops.ts";
import { combine, picturePage, split } from "../src/office/pdf/combine.ts";
import { readOutline, writeOutline } from "../src/office/pdf/outline.ts";
import { jpegOrientation, pagesLabel, parseSplit, splitEvery } from "../src/office/pdf/model.ts";
import { checkFile, holds, numbered, pdfjsPages, png, rawText, reopen, widths } from "./office-pdf-helpers.ts";

/** A form on two pages: "name" on page 1, "notes" on page 2, and one radio group with a button on each. */
async function twoPageForm(tag = "A"): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), form = doc.getForm();
  const p1 = doc.addPage([300, 400]), p2 = doc.addPage([310, 400]);
  p1.drawText(`Form ${tag} one`, { x: 20, y: 360, size: 14, font }); p2.drawText(`Form ${tag} two`, { x: 20, y: 360, size: 14, font });
  form.createTextField("name").addToPage(p1, { x: 20, y: 300, width: 150, height: 20 });
  form.createTextField("notes").addToPage(p2, { x: 20, y: 300, width: 150, height: 20 });
  const rg = form.createRadioGroup("pick"); rg.addOptionToPage("Left", p1, { x: 20, y: 250, width: 12, height: 12 }); rg.addOptionToPage("Right", p2, { x: 20, y: 250, width: 12, height: 12 });
  return doc.save();
}

test("extract: the new file holds only its pages — the left-out pages' text is in no stream, object stream or the file", async () => {
  const src = await numbered(4), raw0 = await rawText(src);
  assert.ok(holds(raw0, "SECRET2X") && holds(raw0, "SECRET4X"), "the source has every page's words");
  const out = await extractPages(src, [0, 2]);
  const { seen } = await checkFile(out, 2);
  assert.deepEqual(await widths(out), [300, 320]);
  assert.match(seen[0].text, /Page 1/); assert.match(seen[1].text, /Page 3/);
  const raw = await rawText(out);
  assert.ok(holds(raw, "SECRET1X") && holds(raw, "SECRET3X"));
  for (const gone of ["SECRET2X", "SECRET4X"]) assert.ok(!holds(raw, gone), `${gone} must not be anywhere in the file`);
  // deleting pages in place is the same cut
  const del = await deletePages(src, [1, 2, 3]), rawDel = await rawText(del);
  assert.ok(holds(rawDel, "SECRET1X") && !holds(rawDel, "SECRET2X") && !holds(rawDel, "SECRET3X") && !holds(rawDel, "SECRET4X"));
});

test("extract: bookmarks and links to pages left out go; the rest still point at the right page", async () => {
  const doc = await PDFDocument.load(await numbered(4)), pages = doc.getPages();
  writeOutline(doc, [0, 1, 2, 3].map((i) => ({ title: `Chapter ${i + 1}`, page: i, top: 380, open: false, kids: i === 1 ? [{ title: "Inside two", page: 1, top: 200, open: false, kids: [] }, { title: "Inside two, on three", page: 2, top: 100, open: false, kids: [] }] : [] })));
  const link = (to: number) => doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [20, 20 + to * 20, 120, 35 + to * 20], Border: [0, 0, 0], Dest: [pages[to].ref, PDFName.of("Fit")] }));
  pages[0].node.set(PDFName.of("Annots"), doc.context.obj([link(1), link(2), link(3)]));
  const out = await extractPages(await doc.save(), [0, 2]);
  const re = await reopen(out), items = readOutline(re);
  assert.deepEqual(items.map((o) => [o.title, o.page]), [["Chapter 1", 0], ["Inside two, on three", 1], ["Chapter 3", 1]], "a bookmark to a missing page goes; its sub-bookmark on a kept page moves up");
  const annots = re.getPage(0).node.Annots()!;
  assert.equal(annots.size(), 1, "only the link to page 3 is left");
  const dest = (annots.lookup(0) as PDFDict).lookup(PDFName.of("Dest")) as PDFArray;
  assert.equal(dest.get(0).toString(), re.getPage(1).ref.toString());
  const raw = await rawText(out);
  assert.ok(!holds(raw, "SECRET2X") && !holds(raw, "SECRET4X"));
});

test("extract: the tags of a page left out go with it (its alt text isn't left behind)", async () => {
  const doc = await PDFDocument.load(await numbered(2)), ctx = doc.context, [p1, p2] = doc.getPages();
  const fig = (pg: typeof p1, alt: string, mcid: number) => ctx.register(ctx.obj({ Type: "StructElem", S: "Figure", Pg: pg.ref, Alt: PDFString.of(alt), K: mcid }));
  const e1 = fig(p1, "ALTKEPT", 0), e2 = fig(p2, "ALTGONE", 0);
  const doc0 = ctx.register(ctx.obj({ Type: "StructElem", S: "Document", K: [e1, e2] }));
  const parentTree = ctx.obj({ Nums: [0, ctx.obj([e1]), 1, ctx.obj([e2])] });
  p1.node.set(PDFName.of("StructParents"), PDFNumber.of(0)); p2.node.set(PDFName.of("StructParents"), PDFNumber.of(1));
  doc.catalog.set(PDFName.of("StructTreeRoot"), ctx.register(ctx.obj({ Type: "StructTreeRoot", K: doc0, ParentTree: parentTree, ParentTreeNextKey: 2 })));
  doc.catalog.set(PDFName.of("MarkInfo"), ctx.obj({ Marked: true }));
  const out = await extractPages(await doc.save(), [0]), raw = await rawText(out);
  assert.ok(raw.includes("ALTKEPT"), "the kept page's tags stay");
  assert.ok(!raw.includes("ALTGONE"), "the removed page's alt text is gone");
  await checkFile(out, 1);
});

test("combine: PDFs and a picture in order, a bookmark for each file, every field fillable, a clashing name renamed", async () => {
  const a = await twoPageForm("A"), b = await twoPageForm("B"), pic = png(400, 200);
  const out = await combine([
    { kind: "pdf", name: "First form.pdf", bytes: a },
    { kind: "image", name: "Receipt.png", bytes: pic, type: "png" },
    { kind: "pdf", name: "Second form.pdf", bytes: b, pages: [1] },
  ], { paper: "letter" });
  const { doc, seen } = await checkFile(out, 4);
  assert.deepEqual(await widths(out), [300, 310, 792, 310], "a wide picture goes on a landscape Letter page");
  assert.match(seen[0].text, /Form A one/); assert.match(seen[3].text, /Form B two/);
  assert.equal(seen[2].images, 1, "the picture is drawn on its page");
  assert.deepEqual(readOutline(doc).map((o) => [o.title, o.page]), [["First form", 0], ["Receipt", 2], ["Second form", 3]]);
  const info = await inspect(out), names = info.fields.map((f) => f.name).sort();
  assert.deepEqual(names, ["name", "notes", "notes (2)", "pick", "pick (2)"], "both forms' fields, the second form's renamed where they clash; only page 2 of it came");
  const filled = await applyEdits(out, { pages: null, objects: [], form: { name: "Ada", "notes (2)": "From B", "pick (2)": "Right" } });
  const f = (await reopen(filled)).getForm();
  assert.equal(f.getTextField("name").getText(), "Ada");
  assert.equal(f.getTextField("notes (2)").getText(), "From B");
  assert.equal(f.getTextField("notes").getText() ?? "", "", "the first form's field keeps its own value");
  assert.deepEqual((await inspect(filled)).fields.find((x) => x.name === "pick (2)")?.widgets.map((w) => [w.label, w.on]), [["Right", "1"]], "the radio button that came keeps its own label (its /Opt entry), and takes Right (round 17: before, the value was dropped without a word)");
  assert.equal(f.getRadioGroup("pick (2)").acroField.dict.lookup(PDFName.of("V"))?.toString(), "/1");
  const raw = await rawText(out);
  assert.ok(!holds(raw, "Form B one"), "the page of the second form that wasn't picked isn't in the file");
});

test("combine: a picture page fits Letter, A4 or its own size; one PDF alone is refused nothing", async () => {
  assert.deepEqual(picturePage(1000, 500, "letter").page, [792, 612]);
  const p = picturePage(1000, 500, "letter").at; assert.ok(p[0] >= 36 && p[2] <= 720 && Math.abs(p[2] / p[3] - 2) < 1e-9);
  assert.deepEqual(picturePage(300, 600, "a4").page, [595.28, 841.89]);
  assert.ok(picturePage(300, 600, "a4").at[3] <= 600, "a small picture isn't blown up");
  assert.deepEqual(picturePage(400, 200, "image").page, [300, 150]);
  const out = await combine([{ kind: "pdf", name: "One.pdf", bytes: await numbered(3), pages: [2, 0] }]);
  assert.deepEqual(await widths(out), [320, 300]);
  assert.equal(readOutline(await reopen(out)).length, 0, "one file: no bookmark of its own");
  await assert.rejects(combine([]), /at least one/);
  await assert.rejects(combine([{ kind: "pdf", name: "One.pdf", bytes: await numbered(1), pages: [3] }]), /One.pdf has 1 page/);
});

test("insert pages from another PDF: its fields come along, and nothing of its other pages", async () => {
  const out = await insertFrom(await numbered(2), await twoPageForm("C"), [0], 1);
  const { seen } = await checkFile(out, 3);
  assert.match(seen[1].text, /Form C one/);
  assert.deepEqual((await inspect(out)).fields.map((f) => f.name).sort(), ["name", "pick"]);
  assert.ok(!holds(await rawText(out), "Form C two"));
});

test("split: every n pages, or by ranges; each file is cut from the source on its own", async () => {
  assert.deepEqual(splitEvery(7, 3), [[0, 1, 2], [3, 4, 5], [6]]);
  assert.deepEqual(parseSplit("1-2, 3; 4-", 5), [[0, 1], [2], [3, 4]]);
  assert.equal(parseSplit("1-2, 9", 5), null);
  assert.equal(parseSplit(" , ", 5), null);
  assert.deepEqual([pagesLabel([0, 1, 2]), pagesLabel([3]), pagesLabel([0, 2]), pagesLabel([0, 2, 4, 6, 8])], ["pages 1-3", "page 4", "pages 1, 3", "5 pages"]);
  const files = await split(await numbered(5), [[0, 1], [2], [3, 4]]);
  assert.equal(files.length, 3);
  assert.deepEqual(await Promise.all(files.map(widths)), [[300, 310], [320], [330, 340]]);
  for (const [i, f] of files.entries()) {
    const raw = await rawText(f), mine = [[1, 2], [3], [4, 5]][i];
    for (let k = 1; k <= 5; k++) assert.equal(holds(raw, `SECRET${k}X`), mine.includes(k), `file ${i + 1}, page ${k}`);
    await checkFile(f);
  }
});

test("a phone photo's EXIF turn is read, so it can be put upright", () => {
  const exif = (o: number, le = true) => { // SOI, APP1 "Exif\0\0", TIFF header, one IFD entry (0x0112)
    const tiff = le ? [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, o, 0, 0, 0, 0, 0, 0, 0] : [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0];
    const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body, 0xff, 0xda, 0, 2]);
  };
  assert.equal(jpegOrientation(exif(6)), 6);
  assert.equal(jpegOrientation(exif(8, false)), 8);
  assert.equal(jpegOrientation(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2])), 1);
  assert.equal(jpegOrientation(png()), 0);
});
