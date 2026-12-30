// Sparklines: read from what Excel for Mac wrote (excel-sparklines.xlsx, its own save of every kind and option), laid
// out the way its PDF draws them, and moved with inserted and deleted rows and renamed sheets, in the editor and the file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { groupRange, sparkDrawer, sparkPic, sparkValues, type SparkGroup } from "../src/office/sheet/spark.ts";

const book = async () => (await readXlsx(new Uint8Array(readFileSync(new URL("./fixtures/office/sheet/excel-sparklines.xlsx", import.meta.url))))).book;
const groupAt = (b: Book, row: number) => b.sheets[0].spark!.find((g) => g.items.some((s) => s.r === row - 1))!;
const picAt = (b: Book, row: number, w = 150, h = 34) => { const g = groupAt(b, row), s = g.items.find((x) => x.r === row - 1)!; return sparkPic(g.look, sparkValues(b, b.sheets[0], s, g.look), w, h, g.look.minType === "group" ? groupRange(b, b.sheets[0], g) : null); };

test("every kind and option Excel wrote is read", async () => {
  const b = await book(), groups = b.sheets[0].spark as SparkGroup[];
  assert.equal(groups.length, 12);
  assert.equal(groups.reduce((n, g) => n + g.items.length, 0), 13);
  assert.deepEqual(groupAt(b, 2).items, [{ r: 1, c: 8, f: "Data!A2:G2" }]);
  const kinds = [2, 3, 4, 5, 6, 7, 8, 9].map((r) => { const l = groupAt(b, r).look; return [l.type, l.empty, !!l.markers, !!l.negative, !!l.axis]; });
  assert.deepEqual(kinds, [["line", "gap", true, false, false], ["column", "gap", false, true, true], ["stacked", "gap", false, true, false], ["line", "gap", true, false, false], ["line", "span", true, false, false], ["line", "zero", true, false, false], ["column", "gap", false, false, false], ["line", "gap", false, false, false]]);
  const nine = groupAt(b, 9).look;
  assert.deepEqual([nine.weight, nine.high, nine.low, nine.first, nine.last, nine.series, nine.highColor], [2.25, 1, 1, 1, 1, "#C04F15", "#156082"], "theme colours worked out (accent 2 darkened a quarter, accent 1)");
  assert.deepEqual([groupAt(b, 10).look.minType, groupAt(b, 10).items.length, groupAt(b, 12).look.min, groupAt(b, 12).look.max], ["group", 2, 0, 100]);
});

test("laid out as Excel draws them", async () => {
  const b = await book();
  // a line with a marker on every point; broken at empty cells, joined over them, or dropped to zero
  assert.deepEqual([picAt(b, 2).lines.length, picAt(b, 2).lines[0].pts.length, picAt(b, 2).dots.length], [1, 7, 7]);
  assert.deepEqual(picAt(b, 5).lines.map((l) => l.pts.length), [2, 2, 1]);
  assert.deepEqual(picAt(b, 6).lines.map((l) => l.pts.length), [5]);
  assert.deepEqual(picAt(b, 7).lines.map((l) => l.pts.length), [7]);
  // columns: from zero with the axis drawn and the negative ones red; all above zero, the smallest a hairline
  const three = picAt(b, 3);
  assert.equal(three.bars.length, 7);
  assert.deepEqual(three.bars.map((x) => x.color), ["#376092", "#D00000", "#376092", "#D00000", "#376092", "#376092", "#376092"]);
  assert.equal(three.lines.length, 1, "the axis");
  const eight = picAt(b, 8);
  assert.equal(eight.bars[0].h, 1);
  assert.ok(eight.bars[6].h > 20);
  // win/loss: up, down, nothing for a tie
  const four = picAt(b, 4);
  assert.equal(four.bars.length, 6);
  assert.ok(four.bars[0].y < four.bars[1].y && four.bars[1].color === "#D00000");
  // high, low, first and last marked; the group's two lines share one scale; custom 0–100
  assert.deepEqual(picAt(b, 9).dots.map((d) => d.color), ["#156082", "#156082", "#156082", "#156082"]);
  const ten = picAt(b, 10).lines[0].pts, eleven = picAt(b, 11).lines[0].pts;
  assert.ok(ten[6][1] > eleven[0][1] - 1, "7 sits as low as 10 does on the shared scale");
  const twelve = picAt(b, 12).lines[0].pts;
  assert.ok(twelve.every(([, y]) => y > 4 && y < 30));
  // the grid's drawer: the cells, and a picture for each
  const d = sparkDrawer(b, b.sheets[0])!;
  assert.equal(d.at.length, 13);
  assert.ok(d.pic(1, 8, 150, 34)?.lines.length);
  assert.equal(d.pic(0, 0, 150, 34), null);
});

test("they move with inserted and deleted rows, in the editor and in the file", async () => {
  const b0 = await book();
  const ins = ops.insertRows(b0, 0, 1, 2); // two rows above row 2
  assert.deepEqual(groupAt(ins, 4).items, [{ r: 3, c: 8, f: "Data!A4:G4" }]);
  let xml = strFromU8(unzipSync(await writeXlsx(ins))["xl/worksheets/sheet1.xml"]);
  assert.match(xml, /<xm:f>Data!A4:G4<\/xm:f><xm:sqref>I4<\/xm:sqref>/);
  assert.doesNotMatch(xml, /<xm:sqref>I2<\/xm:sqref>/);
  const del = ops.deleteRows(b0, 0, 1, 1); // row 2 goes, and its sparkline with it
  assert.equal(del.sheets[0].spark!.reduce((n, g) => n + g.items.length, 0), 12);
  xml = strFromU8(unzipSync(await writeXlsx(del))["xl/worksheets/sheet1.xml"]);
  assert.equal(xml.match(/<x14:sparkline>/g)?.length, 12);
  assert.match(xml, /<xm:f>Data!A2:G2<\/xm:f><xm:sqref>I2<\/xm:sqref>/, "what was row 3's");
  const renamed = ops.renameSheet(b0, 0, "Q3 jobs");
  assert.equal(groupAt(renamed, 2).items[0].f, "'Q3 jobs'!A2:G2");
  assert.match(strFromU8(unzipSync(await writeXlsx(renamed))["xl/worksheets/sheet1.xml"]), /<xm:f>'Q3 jobs'!A2:G2<\/xm:f>/);
  // a value changed: the picture follows
  const changed = ops.setInput(b0, 0, 1, 0, "20");
  assert.notDeepEqual(picAt(changed, 2).lines[0].pts[0], picAt(b0, 2).lines[0].pts[0]);
});

test("sparklines made here: one per row beside the numbers, Excel's default look, saved as Excel's own (beside the file's)", async () => {
  const { fromRows, newBook } = await import("../src/office/sheet/model.ts");
  const { recalc } = await import("../src/office/sheet/engine.ts");
  const { addSparks, newLook } = await import("../src/office/sheet/spark.ts");
  const { OFFICE_THEME } = await import("../src/office/sheet/styles.ts");
  const ref = (name: string) => (q: { r1: number; c1: number; r2: number; c2: number }) => `${name}!${String.fromCharCode(65 + q.c1)}${q.r1 + 1}:${String.fromCharCode(65 + q.c2)}${q.r2 + 1}`;
  let b = recalc(fromRows(newBook(["Jobs"]), 0, [[3, 5, 2, 8], [1, -2, 4, 0], [6, 6, 7, 9]]));
  b = addSparks(b, 0, { r1: 0, c1: 0, r2: 2, c2: 3 }, { r1: 0, c1: 4, r2: 2, c2: 4 }, newLook(OFFICE_THEME, "column", { negative: 1, high: 1 }), ref("Jobs"));
  assert.deepEqual(b.sheets[0].spark![0].items, [{ r: 0, c: 4, f: "Jobs!A1:D1" }, { r: 1, c: 4, f: "Jobs!A2:D2" }, { r: 2, c: 4, f: "Jobs!A3:D3" }]);
  assert.throws(() => addSparks(b, 0, { r1: 0, c1: 0, r2: 2, c2: 3 }, { r1: 0, c1: 4, r2: 1, c2: 4 }, newLook(OFFICE_THEME, "line"), ref("Jobs")), /Pick 3 cells/);
  assert.throws(() => addSparks(b, 0, { r1: 0, c1: 0, r2: 2, c2: 3 }, { r1: 0, c1: 4, r2: 2, c2: 4 }, newLook(OFFICE_THEME, "line"), ref("Jobs")), /already has a sparkline/);
  const xml = strFromU8(unzipSync(await writeXlsx(b))["xl/worksheets/sheet1.xml"]);
  assert.match(xml, /<extLst><ext uri="\{05C60535-1F16-4fd2-B633-F4F36F0B64E0\}" xmlns:x14="[^"]+"><x14:sparklineGroups xmlns:xm="[^"]+"><x14:sparklineGroup type="column" displayEmptyCellsAs="gap" high="1" negative="1"><x14:colorSeries theme="4" tint="-0.499984740745262"\/>/);
  assert.match(xml, /<xm:f>Jobs!A2:D2<\/xm:f><xm:sqref>E2<\/xm:sqref>/);
  const back = (await readXlsx(await writeXlsx(b))).book.sheets[0].spark!;
  assert.deepEqual([back.length, back[0].look.type, back[0].look.negative, back[0].items.length, back[0].made], [1, "column", 1, 3, undefined]);
  // added to a file that has sparklines of its own: one extension, Excel's groups kept as written
  const x = await book();
  const both = addSparks(x, 0, { r1: 1, c1: 0, r2: 2, c2: 6 }, { r1: 1, c1: 9, r2: 2, c2: 9 }, newLook(OFFICE_THEME, "line", { markers: 1 }), ref("Data"));
  const xml2 = strFromU8(unzipSync(await writeXlsx(both))["xl/worksheets/sheet1.xml"]);
  assert.equal(xml2.match(/<x14:sparklineGroups/g)?.length, 1);
  assert.equal(xml2.match(/<x14:sparkline>/g)?.length, 15);
  assert.match(xml2, /<xm:f>Data!A2:G2<\/xm:f><xm:sqref>J2<\/xm:sqref>/);
});
