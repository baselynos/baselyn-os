// Spreadsheets' toolbar (item #4): the font and its size against the workbook's own font (its font 0), rows fitted to
// their fonts as Excel fits them, the quick formats ($ % ,) as Excel's buttons give them, and Format Painter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { MAX_ROWS, baseFont, getCell, newBook, rectA1, styleOf, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { gridPx, linesPx, textPt, wrapLines } from "../src/office/sheet/textlayout.ts";
import { QUICK, formatText } from "../src/office/sheet/format.ts";
import { LOCALE } from "../src/office/sheet/styles.ts";
import { addCf } from "../src/office/sheet/cf.ts";
import { makeTable } from "../src/office/sheet/table-ops.ts";

const at = (b: Book, si: number, a: string) => { const m = /^([A-Z]+)(\d+)$/.exec(a)!; return getCell(b.sheets[si], Number(m[2]) - 1, m[1].charCodeAt(0) - 65); };
const look = (b: Book, si: number, a: string) => { const { xf: _x, ...rest } = styleOf(b, at(b, si, a)); return rest; };
const reopen = async (b: Book) => (await readXlsx(await writeXlsx(b))).book;
const rows = (pairs: string[][]) => pairs.flatMap((row, r) => row.map((text, c) => ({ r, c, text })));
/** A workbook whose own font (font 0) is `name` at `size`, made by this writer and its first font changed. */
async function withBase(name: string, size: number): Promise<Book> {
  const z = unzipSync(await writeXlsx(ops.setInputs(newBook(["S"]), 0, rows([["a", "1"], ["b", "2"]])))), sp = "xl/styles.xml";
  z[sp] = strToU8(strFromU8(z[sp]).replace('<sz val="11"/><name val="Calibri"/>', `<sz val="${size}"/><name val="${name}"/>`));
  return (await readXlsx(zipSync(z))).book;
}

test("the font and size are the workbook's own unless set: font 0, not Calibri 11 written in", async () => {
  const b = await withBase("Arial", 10);
  assert.deepEqual([baseFont(b), look(b, 0, "A1")], [{ name: "Arial", size: 10 }, {}], "a cell in the workbook's own font says nothing of it");
  // Calibri picked in an Arial workbook stays Calibri saved and opened again (it read as "the default" before)
  let c = ops.format(b, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { font: "Calibri", size: 11 });
  assert.deepEqual(look(c, 0, "A1"), { font: "Calibri", size: 11 });
  c = await reopen(c);
  assert.deepEqual([look(c, 0, "A1"), look(c, 0, "B1")], [{ font: "Calibri", size: 11 }, {}]);
  // the workbook's own font picked (any case) is no font of the cell's own; a style made here is written in it
  c = ops.format(c, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { font: "arial", size: 10 });
  assert.deepEqual(look(c, 0, "A1"), {});
  const z = unzipSync(await writeXlsx(ops.format(b, 0, [{ r1: 1, c1: 1, r2: 1, c2: 1 }], { b: 1 })));
  assert.match(strFromU8(z["xl/styles.xml"]), /<font><b\/><sz val="10"\/>(<color[^>]*>)?<name val="Arial"\/>/, "bold made here is bold Arial 10");
  // an Aptos Narrow workbook: Calibri is a font of its own there too
  let ap = await withBase("Aptos Narrow", 11);
  ap = await reopen(ops.format(ap, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { font: "Calibri" }));
  assert.deepEqual([baseFont(ap).name, look(ap, 0, "A1")], ["Aptos Narrow", { font: "Calibri" }]);
  // a new workbook's own font is Calibri 11, as it's written
  assert.deepEqual(look(ops.format(newBook(), 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { font: "Calibri", size: 11, i: 1 }), 0, "A1"), { i: 1 });
});

test("rows fit their biggest font unless their height was set by hand, and go back when it's smaller", async () => {
  let b = ops.setInputs(newBook(["S"]), 0, rows([["a", "b"], ["c", "d"], ["e", "f"]]));
  b = ops.setRowHeight(b, 0, [2], 40); // row 3 set by hand
  b = ops.fitRows(ops.format(b, 0, [{ r1: 0, c1: 0, r2: 2, c2: 0 }], { size: 20 }), 0, [0, 1, 2]);
  assert.deepEqual([b.sheets[0].rowH.get(0), b.sheets[0].rowH.get(1), b.sheets[0].rowH.get(2)], [ops.fitPx(20), ops.fitPx(20), 40]);
  assert.equal(ops.fitPx(11), 19); assert.equal(ops.fitPx(20), 35);
  // saved: the fitted rows say no customHeight (Excel fits them again), the one set by hand does
  const z = unzipSync(await writeXlsx(b)), x = strFromU8(z["xl/worksheets/sheet1.xml"]);
  assert.match(x, /<row r="1" ht="26\.25"(?! customHeight)/); assert.match(x, /<row r="3" ht="30" customHeight="1"/);
  // opened again and back to 11 points: the fitted rows go back to the sheet's height, the hand-set one stays
  let back = await reopen(b);
  back = ops.fitRows(ops.format(back, 0, [{ r1: 0, c1: 0, r2: 2, c2: 0 }], { size: 11 }), 0, [0, 1, 2]);
  assert.deepEqual([back.sheets[0].rowH.has(0), back.sheets[0].rowH.has(1), back.sheets[0].rowH.get(2)], [false, false, 40]);
  // wrapped text: as many lines as textlayout.ts lays it out on (the grid's and the PDF's lines), each line its font's
  // height; smaller, fewer and lower lines (review round 17: it was measured as one line)
  let w = ops.format(ops.setInputs(newBook(["S"]), 0, rows([["a long line of words"]])), 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { wrap: 1 });
  const lines = (size: number) => wrapLines("a long line of words", 96 - 10, true, (t) => textPt(t, "Calibri", false, gridPx(size))).length;
  w = ops.fitRows(ops.format(w, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { size: 30 }), 0, [0]);
  assert.ok(lines(30) >= 3);
  assert.equal(w.sheets[0].rowH.get(0), linesPx(lines(30), 30));
  w = ops.fitRows(ops.format(w, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { size: 9 }), 0, [0]);
  assert.equal(w.sheets[0].rowH.get(0), linesPx(lines(9), 9));
  assert.ok(lines(9) < lines(30));
});

test("the quick formats are Excel's buttons': Accounting with $, Percent Style, Comma Style", async () => {
  assert.deepEqual([QUICK.money, QUICK.comma, QUICK.percent], [LOCALE[44], LOCALE[43], "0%"]);
  assert.deepEqual([formatText(1234.5, QUICK.money), formatText(-1234.5, QUICK.money), formatText(0, QUICK.money), formatText(1234.5, QUICK.comma), formatText(0.125, QUICK.percent)], [" $1,234.50 ", " $(1,234.50)", " $-   ", " 1,234.50 ", "13%"]);
  let b = ops.setInputs(newBook(["S"]), 0, rows([["1234.5", "0.125", "-2"]]));
  b = ops.format(b, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { nf: QUICK.money });
  b = ops.format(b, 0, [{ r1: 0, c1: 1, r2: 0, c2: 1 }], { nf: QUICK.percent });
  b = ops.format(b, 0, [{ r1: 0, c1: 2, r2: 0, c2: 2 }], { nf: QUICK.comma });
  const z = unzipSync(await writeXlsx(b)), x = strFromU8(z["xl/styles.xml"]);
  assert.ok(x.includes('formatCode="_(&quot;$&quot;* #,##0.00_);_(&quot;$&quot;* \\(#,##0.00\\);_(&quot;$&quot;* &quot;-&quot;??_);_(@_)"'), "written out, as Excel writes 44");
  const back = (await readXlsx(zipSync(z))).book;
  assert.deepEqual([look(back, 0, "A1").nf, look(back, 0, "B1").nf, look(back, 0, "C1").nf], [QUICK.money, "0%", QUICK.comma]);
  // a file that names 44 without saying it reads Excel's own
  const id = /<numFmt numFmtId="(\d+)" formatCode="_\(&quot;\$/.exec(x)![1];
  const bare = { ...z, "xl/styles.xml": strToU8(x.replace(new RegExp(`<numFmt numFmtId="${id}" [^>]*/>`), "").replace(new RegExp(`<xf numFmtId="${id}"`), '<xf numFmtId="44"')) };
  const bb = (await readXlsx(zipSync(bare))).book;
  assert.equal(look(bb, 0, "A1").nf, QUICK.money);
});

test("Format Painter: the look tiled over the cells picked, merges and conditional formats along, values kept", async () => {
  let b = ops.setInputs(newBook(["S", "T"]), 0, rows([["1", "2"], ["3", "4"], ["5", "6"], ["x", "y"]]));
  b = ops.format(b, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { b: 1, fill: "#FFEE99" });
  b = ops.format(b, 0, [{ r1: 1, c1: 1, r2: 1, c2: 1 }], { nf: "0.00", size: 18 });
  b = ops.merge(b, 0, { r1: 2, c1: 0, r2: 2, c2: 1 });
  b = addCf(b, 0, [{ r1: 0, c1: 0, r2: 1, c2: 0 }], { type: "expression", f: ["A1>B1"], look: { i: 1 } });
  b = ops.setInputs(b, 0, [{ r: 0, c: 4, text: "a" }, { r: 1, c: 4, text: "b" }, { r: 3, c: 5, text: "c" }]);
  b = ops.format(b, 0, [{ r1: 3, c1: 5, r2: 3, c2: 5 }], { i: 1 });
  // one cell picked: it grows to the block's size (E1:F3), the block's looks, its merge and its rule (E1>F1) along
  const p = ops.paintFormats(b, 0, { r1: 0, c1: 0, r2: 2, c2: 1 }, 0, { r1: 0, c1: 4, r2: 0, c2: 4 });
  assert.equal(rectA1(p.at), "E1:F3");
  assert.deepEqual([at(p.book, 0, "E1")?.v, look(p.book, 0, "E1"), look(p.book, 0, "F2"), look(p.book, 0, "F1")], ["a", { b: 1, fill: "#FFEE99" }, { nf: "0.00", size: 18 }, {}]);
  assert.deepEqual(p.book.sheets[0].merges.map(rectA1), ["A3:B3", "E3:F3"]);
  assert.deepEqual(p.book.sheets[0].cf!.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f, x.rules[0].pri]), [["A1:A2", ["A1>B1"], 1], ["E1:E2", ["E1>F1"], 2]], "the copy checked right after its source");
  assert.deepEqual([at(p.book, 0, "F4")?.v, look(p.book, 0, "F4")], ["c", { i: 1 }], "outside the block nothing changes");
  // a single cell over a bigger block, on another sheet: every cell, and the rule over all of it as one range
  const q = ops.paintFormats(b, 0, { r1: 0, c1: 0, r2: 0, c2: 0 }, 1, { r1: 0, c1: 2, r2: 8, c2: 3 });
  assert.deepEqual([rectA1(q.at), look(q.book, 1, "D9"), q.book.sheets[1].cf!.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f])], ["C1:D9", { b: 1, fill: "#FFEE99" }, [["C1:D9", ["C1>D1"]]]]);
  // a plain cell painted over a formatted one clears it; whole columns bring their widths
  const plain = ops.paintFormats(b, 0, { r1: 3, c1: 0, r2: 3, c2: 0 }, 0, { r1: 0, c1: 0, r2: 0, c2: 0 });
  assert.deepEqual([at(plain.book, 0, "A1")?.v, look(plain.book, 0, "A1")], [1, {}]);
  const wide = ops.paintFormats(ops.setColWidth(b, 0, [0], 150), 0, { r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: 0 }, 0, { r1: 5, c1: 7, r2: 5, c2: 7 });
  assert.deepEqual([rectA1(wide.at), wide.book.sheets[0].colW.get(7), look(wide.book, 0, "H1")], ["H1:H4", 150, { b: 1, fill: "#FFEE99" }]);
  // saved and opened again as painted
  const back = await reopen(p.book);
  assert.deepEqual([look(back, 0, "F2"), back.sheets[0].merges.map(rectA1), back.sheets[0].cf!.length], [{ nf: "0.00", size: 18 }, ["A3:B3", "E3:F3"], 2]);
  // a merge can't land in a table (Excel's rule), and painting onto itself changes nothing
  const t = makeTable(ops.setInputs(b, 1, rows([["h", "k"], ["1", "2"], ["3", "4"]])), 1, { r1: 0, c1: 0, r2: 2, c2: 1 }, true);
  assert.throws(() => ops.paintFormats(t, 0, { r1: 2, c1: 0, r2: 2, c2: 1 }, 1, { r1: 1, c1: 0, r2: 1, c2: 0 }), /table/);
  assert.equal(ops.paintFormats(b, 0, { r1: 0, c1: 0, r2: 1, c2: 1 }, 0, { r1: 0, c1: 0, r2: 1, c2: 1 }).book, b);
});
