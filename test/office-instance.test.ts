// Office on somebody else's OS (docs/INSTALL.md `instance`): the files it saves carry that OS's name, not the owner's; it
// knows its own work by that name (and by the template's, from before the install was named); and none of the owner's sample
// words, pictures or crew show up. The page hands the names over in window.__BWOS_INSTANCE__ before any script runs,
// so this file sets it before importing anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";

const NAME = "Kira & Co OS";
(globalThis as any).window = { __BWOS_INSTANCE__: { instance: { product: NAME, owner: "Kira", brand: "Kira & Co", pronoun: "she" } } };
const office = await import("../src/lib/office.ts");
const core = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)["docProps/core.xml"]);

test("the author is this OS's name, and both it and the template's name count as the OS's own work", () => {
  assert.equal(office.OS_AUTHOR, NAME);
  assert.deepEqual([NAME, "Bruce Works OS", "Microsoft Office Word", "", null].map(office.isOsAuthor), [true, true, false, false, false]);
});

test("a document, a workbook, a deck and a PDF saved here say so, and come back as the OS's own", async () => {
  const [{ exportDocx }, { importDocx }, { newModel }] = await Promise.all([import("../src/office/doc/docx-export.ts"), import("../src/office/doc/docx-import.ts"), import("../src/office/doc/model.ts")]);
  const docx = await exportDocx(newModel(), "Notes");
  assert.match(core(docx), /<cp:lastModifiedBy>Kira &amp; Co OS<\/cp:lastModifiedBy>/);
  assert.ok(!core(docx).includes("Bruce"));
  assert.equal(importDocx(docx).ours, true);

  const { readXlsx, writeXlsx, APP } = await import("../src/office/sheet/io.ts");
  const { blankXlsx } = await import("../src/office/sheet/blank.ts");
  assert.equal(APP, NAME);
  const xlsx = await blankXlsx();
  assert.match(core(xlsx), /<cp:lastModifiedBy>Kira &amp; Co OS<\/cp:lastModifiedBy>/);
  const back = await readXlsx(xlsx);
  assert.equal(back.ours, true);
  assert.equal((await readXlsx(await writeXlsx(back.book))).ours, true);

  const { exportPptx } = await import("../src/office/deck/pptx-export.ts"), { importPptx } = await import("../src/office/deck/pptx-import.ts"), { newDeck, newSlide } = await import("../src/office/deck/model.ts");
  const pptx = await exportPptx(newDeck("Plan"));
  assert.match(core(pptx), /<dc:creator>Kira &amp; Co OS<\/dc:creator>/);
  assert.equal(importPptx(pptx, "Plan").ours, true);

  // The owner's sample words and pictures stay on the owner's OS, in every theme
  for (const theme of ["field", "plain"]) for (const layout of ["title", "list"] as const) {
    const s = JSON.stringify(newSlide(layout, theme, 1));
    assert.ok(!/bruce|marine|handyman/i.test(s), `${theme} ${layout}: ${s}`);
  }

  const { applyEdits, inspect, PRODUCER } = await import("../src/office/pdf/ops.ts");
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  assert.equal(PRODUCER, NAME);
  const blank = await PDFDocument.create(); blank.addPage([612, 792]); blank.setProducer("Somebody's Scanner");
  const src = await blank.save();
  assert.equal((await inspect(src)).ours, false);
  const out = await applyEdits(src, { pages: null, objects: [], form: {} });
  assert.equal((await PDFDocument.load(out, { updateMetadata: false })).getProducer(), NAME);
  assert.equal((await inspect(out)).ours, true);
});

test("the PDF worker has no page to read the name from: it is handed it with each call", async () => {
  const model = await import("../src/office/pdf/model.ts"), ops = await import("../src/office/pdf/ops.ts");
  model.setProducer("");          // nothing sent: keeps what it has
  assert.equal(ops.PRODUCER, NAME);
  model.setProducer("Another OS"); // what run.ts sends is what gets written, and what counts as its own
  assert.equal(ops.PRODUCER, "Another OS");
  assert.deepEqual(["Another OS", "Bruce Works OS", "Acrobat"].map(model.isOurs), [true, true, false]);
  model.setProducer(NAME);
});

test("the demo samples are made up: no crew, no channel, none of Bruce's art", async () => {
  const { demoOfficeRecent, DEMO_DECK } = await import("../src/lib/demo-office.ts");
  assert.equal(DEMO_DECK, "Spring Workshop");
  assert.ok(demoOfficeRecent().every((r) => !/OP-0|bruce|mira/i.test(r.name)));
});
