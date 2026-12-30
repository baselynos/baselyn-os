// Rich text (a bold word, a red word, H₂O inside one cell): read from what Excel for Mac wrote (excel-rich-text.xlsx),
// shown run by run, kept through saves, and changed the way Excel changes it when the whole cell's font changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { fromRows, getCell, newBook, parseA1, type Book, type Rect } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { cellRuns, richXml } from "../src/office/sheet/rich.ts";

const fixture = () => new Uint8Array(readFileSync(new URL("./fixtures/office/sheet/excel-rich-text.xlsx", import.meta.url)));
const at = (b: Book, a: string) => { const p = parseA1(a)!; return getCell(b.sheets[0], p.r, p.c); };
const runs = (b: Book, a: string) => cellRuns(b.pkg, at(b, a));
const q = (a: string): Rect => { const p = parseA1(a)!; return { r1: p.r, c1: p.c, r2: p.r, c2: p.c }; };
const sst = async (b: Book) => strFromU8(unzipSync(await writeXlsx(b))["xl/sharedStrings.xml"]);

test("Excel's rich text is read run by run: the first run takes the cell's font, the others carry their own", async () => {
  const { book, warnings } = await readXlsx(fixture());
  assert.ok(!warnings.some((w) => /mixed formatting/.test(w)), "nothing to warn about: it's shown");
  assert.deepEqual(runs(book, "A1"), [{ t: "Bold" }, { t: " start then plain", look: { size: 12, color: "auto" } }]);
  assert.equal(book.styles.list[at(book, "A1")!.s!]?.b, 1, "Excel keeps the first run's bold as the cell's own font");
  assert.deepEqual(runs(book, "A3")?.map((r) => [r.t, r.look?.va]), [["H", undefined], ["2O", "sub"], [" and x", undefined], ["2", "sup"]]);
  assert.deepEqual(runs(book, "A4")?.map((r) => r.look?.size), [undefined, 12, 8]);
  assert.deepEqual(runs(book, "A5")?.map((r) => [r.look?.u, r.look?.x]), [[undefined, undefined], [undefined, undefined], [1, undefined], [1, 1]]);
  assert.deepEqual(runs(book, "B1"), [{ t: "Blue" }, { t: " in a red cell", look: { size: 12, color: "#C00000" } }]);
  assert.equal(runs(book, "B2")?.[1].look?.b, 1);
  // the text changed: plain again (and saved plain)
  const typed = ops.setInput(book, 0, 0, 0, "Bold start");
  assert.equal(runs(typed, "A1"), null);
});

test("saving keeps every run; Excel's strings go back as they were", async () => {
  const { book } = await readXlsx(fixture());
  const src = strFromU8(unzipSync(fixture())["xl/sharedStrings.xml"]);
  const out = await sst(ops.setInput(book, 0, 0, 2, "1"));
  for (const si of src.match(/<si>[\s\S]*?<\/si>/g)!) assert.ok(out.includes(si), si.slice(0, 60));
});

test("a font change on the whole cell goes onto every run, and what made the runs differ stays, as in Excel", async () => {
  const { book } = await readXlsx(fixture());
  let b = ops.format(book, 0, [q("A2")], { b: 1 });
  assert.deepEqual(runs(b, "A2"), [{ t: "Red" }, { t: " word here", look: { b: 1, size: 12, color: "auto" } }], "bold everywhere, the red word still red (it's the cell's own)");
  b = ops.format(b, 0, [q("B1")], { color: "#00B050" });
  assert.deepEqual(runs(b, "B1")?.map((r) => r.look?.color), [undefined, "#00B050"]);
  b = ops.format(b, 0, [q("A4")], { size: 14 });
  assert.deepEqual(runs(b, "A4")?.map((r) => r.look?.size), [undefined, 14, 14]);
  b = ops.format(b, 0, [q("A6")], { i: 1, u: 1 });
  assert.deepEqual(runs(b, "A6")?.[1].look, { i: 1, u: 1, size: 12, color: "auto" }, "the run's font (Aptos) stays");
  // Clear Formats leaves the runs' own fonts, as Excel's does
  b = ops.clear(b, 0, [q("A5")], "format");
  assert.equal(at(b, "A5")?.s, undefined);
  assert.equal(runs(b, "A5")?.[3].look?.x, 1);
  // written as new strings beside Excel's, one each, the family and scheme kept
  const out = await sst(b);
  assert.match(out, /<si><r><t>Red<\/t><\/r><r><rPr><b\/><sz val="12"\/><color theme="1"\/><rFont val="Aptos Narrow"\/><family val="2"\/><scheme val="minor"\/><\/rPr><t xml:space="preserve"> word here<\/t><\/r><\/si>/);
  assert.match(out, /uniqueCount="14"/);
  // and read back the same
  const back = (await readXlsx(await writeXlsx(b))).book;
  assert.deepEqual(runs(back, "A2"), runs(b, "A2"));
  assert.deepEqual(runs(back, "A4"), runs(b, "A4"));
});

test("rich text another app wrote inline is kept as the cell's own, and a cell can be given runs", async () => {
  const b0 = fromRows(newBook(["S"]), 0, [["x"]]);
  const rx = richXml([{ t: "Total", look: { b: 1, size: 11 } }, { t: " (est.)", look: { i: 1, color: "#808080" } }]);
  const sh = b0.sheets[0], ed = new Map(sh.chunks);
  ed.set(0, new Map([[0, { v: "Total (est.)", rx }]]));
  const b = { ...b0, sheets: [{ ...sh, chunks: ed }] };
  assert.deepEqual(runs(b, "A1"), [{ t: "Total", look: { b: 1, size: 11, color: "auto" } }, { t: " (est.)", look: { i: 1, size: 11, color: "#808080" } }]);
  const z = unzipSync(await writeXlsx(b)), xml = strFromU8(z["xl/sharedStrings.xml"]);
  assert.match(xml, /<si><r><rPr><b\/><sz val="11"\/><color theme="1"\/><rFont val="Calibri"\/><\/rPr><t>Total<\/t><\/r>/);
  // an inline rich string (how some apps write cells) reads back as the same runs
  const sheet = strFromU8(z["xl/worksheets/sheet1.xml"]).replace(/<c r="A1"([^>]*) t="s"([^>]*)><v>\d+<\/v><\/c>/, (_m, a, c) => `<c r="A1"${a} t="inlineStr"${c}><is>${rx.slice(4, -5)}</is></c>`);
  const inline = (await readXlsx((await import("fflate")).zipSync({ ...z, "xl/worksheets/sheet1.xml": new TextEncoder().encode(sheet) }))).book;
  assert.deepEqual(runs(inline, "A1"), runs(b, "A1"));
});
