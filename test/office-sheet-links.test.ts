// Links in cells (src/office/sheet/links.ts): Excel's own read and written back, new ones added (a web address, an
// email, a place in the workbook) with their relationships, moved with rows and renamed sheets, and taken off again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { fromRows, getCell, newBook, parseRect, styleOf, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { linkAt, placeOf, readAddress, removeLink, safeUrl, setLink } from "../src/office/sheet/links.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const files = async (b: Book) => { const z = unzipSync(await writeXlsx(b)); return (p: string) => (z[p] ? strFromU8(z[p]) : undefined); };

test("Excel's link is read, and written back as it was", async () => {
  const { book } = await readXlsx(fixture("excel-rules.xlsx"));
  assert.deepEqual(book.sheets[0].links, [{ at: { r1: 0, c1: 0, r2: 0, c2: 0 }, url: "https://example.com/", a: { "xr:uid": "{6C2687ED-9427-144B-B051-46F2C5494D3D}" } }]);
  const x = await files(ops.setInput(book, 0, 9, 9, "x"));
  assert.match(x("xl/worksheets/sheet1.xml")!, /<hyperlinks><hyperlink ref="A1" r:id="rId1" xr:uid="\{6C2687ED-9427-144B-B051-46F2C5494D3D\}"\/><\/hyperlinks>/);
  assert.match(x("xl/worksheets/_rels/sheet1.xml.rels")!, /Id="rId1" Type="http:\/\/schemas.openxmlformats.org\/officeDocument\/2006\/relationships\/hyperlink" Target="https:\/\/example.com\/" TargetMode="External"/);
});

test("links added, moved with rows and a renamed sheet, and taken off", async () => {
  let b = recalc(fromRows(newBook(["Jobs", "Notes"]), 0, [["Site", "Contact"], ["Main office", null]]));
  b = setLink(b, 0, 1, 0, { url: "https://example.com/jobs", tip: "The job page" });
  b = setLink(b, 0, 1, 1, { url: "mailto:ops@example.com" });
  b = setLink(b, 0, 0, 0, { loc: "Notes!B2" }, "See notes");
  assert.deepEqual([getCell(b.sheets[0], 1, 0)?.v, getCell(b.sheets[0], 1, 1)?.v, getCell(b.sheets[0], 0, 0)?.v], ["Main office", "ops@example.com", "See notes"], "an empty cell shows the address; text typed for it replaces what was there");
  assert.deepEqual([styleOf(b, getCell(b.sheets[0], 1, 1)).u, styleOf(b, getCell(b.sheets[0], 1, 1)).color], [1, "#467886"], "Excel's link look");
  b = ops.insertRows(b, 0, 0, 1);
  b = ops.renameSheet(b, 1, "Site notes");
  assert.deepEqual(b.sheets[0].links!.map((l) => [l.at.r1, l.at.c1, l.url ?? l.loc]), [[2, 0, "https://example.com/jobs"], [2, 1, "mailto:ops@example.com"], [1, 0, "'Site notes'!B2"]]);
  assert.deepEqual(placeOf(b, 0, "'Site notes'!B2", parseRect), { si: 1, rect: { r1: 1, c1: 1, r2: 1, c2: 1 } });
  const x = await files(b), sheet = x("xl/worksheets/sheet1.xml")!, rels = x("xl/worksheets/_rels/sheet1.xml.rels")!;
  assert.match(sheet, /<hyperlinks><hyperlink ref="A3" r:id="rId1" tooltip="The job page"\/><hyperlink ref="B3" r:id="rId2"\/><hyperlink ref="A2" location="'Site notes'!B2"\/><\/hyperlinks>/);
  assert.match(rels, /Id="rId1"[^>]*Target="https:\/\/example.com\/jobs" TargetMode="External".*Id="rId2"[^>]*Target="mailto:ops@example.com" TargetMode="External"/);
  const back = (await readXlsx(await writeXlsx(b))).book;
  assert.deepEqual(back.sheets[0].links!.map((l) => [l.at.r1, l.url ?? l.loc, l.tip]), [[2, "https://example.com/jobs", "The job page"], [2, "mailto:ops@example.com", undefined], [1, "'Site notes'!B2", undefined]]);
  b = removeLink(back, 0, 2, 1);
  assert.equal(linkAt(b.sheets[0], 2, 1), undefined);
  assert.equal(styleOf(b, getCell(b.sheets[0], 2, 1)).u, undefined, "the link look goes with it");
  assert.doesNotMatch((await files(b))("xl/worksheets/_rels/sheet1.xml.rels")!, /mailto/, "its relationship goes too");
});

test("what a person types as an address", () => {
  assert.deepEqual([readAddress("example.com/a"), readAddress("www.example.com"), readAddress("ops@example.com"), readAddress("Sheet2!A1"), readAddress("Totals")], [{ url: "https://example.com/a" }, { url: "https://www.example.com" }, { url: "mailto:ops@example.com" }, { loc: "Sheet2!A1" }, { loc: "Totals" }]);
  assert.deepEqual(["https://a.b", "mailto:x@y.z", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x"].map(safeUrl), [true, true, false, false, false]);
});
