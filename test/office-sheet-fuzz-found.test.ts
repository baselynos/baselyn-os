// What the edit-sequence test (office-sheet-fuzz.test.ts) found, each as a test that failed before its fix: the
// smallest edit that showed it, from the sequence that did.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getCell, fromRows, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { setLink } from "../src/office/sheet/links.ts";
import { convertToRange, makeTable } from "../src/office/sheet/table-ops.ts";
import { setName } from "../src/office/sheet/names.ts";

const FIX = new URL("./fixtures/office/sheet/", import.meta.url);
const fixture = (n: string) => new Uint8Array(readFileSync(new URL(n, FIX)));
const at = (b: Book, a: string, si = 0) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const reread = async (b: Book) => (await readXlsx(await writeXlsx(b))).book;
const typed = (b: Book, si: number, cells: Record<string, string>) => ops.setInputs(b, si, Object.entries(cells).map(([a, text]) => { const p = parseA1(a)!; return { r: p.r, c: p.c, text }; }));
const rect = (s: string) => { const [x, y = x] = s.split(":"), p = parseA1(x)!, q = parseA1(y)!; return { r1: p.r, c1: p.c, r2: q.r, c2: q.c }; };
const book = (rows: (string | number | null)[][]) => recalc(fromRows(newBook(["S"]), 0, rows));
/** A workbook with an older (Ctrl+Shift+Enter) array formula over D2:D3 reading A2:A3. */
async function withArray(): Promise<Book> {
  const z = unzipSync(await writeXlsx(book([["k"], [1], [2]])));
  z["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet1.xml"]).replace(/<row r="2"([^>]*)>(.*?)<\/row><row r="3"([^>]*)>(.*?)<\/row>/, '<row r="2"$1>$2<c r="D2"><f t="array" ref="D2:D3">A2:A3*2</f><v>2</v></c></row><row r="3"$3>$4<c r="D3"><v>4</v></c></row>'));
  const b = (await readXlsx(zipSync(z))).book;
  assert.equal(at(b, "D2")?.a, "D2:D3");
  return b;
}

test("undo gives back the very workbook it was, its results as they were (a value Excel kept on a circular reference stays)", async () => {
  const b = (await readXlsx(fixture("excel-cutpaste.xlsx"))).book, si = b.sheets.findIndex((s) => s.name === "edgeCol");
  const was = at(b, "D1", si)?.v, next = ops.deleteSheet(b, b.sheets.findIndex((s) => s.name === "bottomCorner"));
  const u = ops.undo(ops.remember(ops.newHistory(), b, next), next)!;
  assert.equal(u.book, b);
  assert.equal(at(u.book, "D1", si)?.v, was);
});

test("a formula naming something nothing defines is written as Excel writes it: a dynamic one (=LET(x,1,y))", async () => {
  const b = await reread(typed(book([[1]]), 0, { B1: "=LET(x,1,y)" }));
  assert.equal(at(b, "B1")?.dyn, 1);
});

test("a table made over a spilled value, a number or an older array: the header is text, the spill is blocked, the array refused", async () => {
  let b = typed(book([["k"], [1], [2]]), 0, { C1: "=A2:A3" }); // spills C1:C2
  b = makeTable(b, 0, rect("D2:E3"), true);
  b = makeTable(b, 0, rect("B2:C3"), true); // C2 held a spilled value: the header there is the column's own name
  assert.equal(at(b, "C2")?.v, "Column2");
  assert.equal(at(b, "C1")?.v, "#SPILL!");
  const back = await reread(b);
  assert.equal(at(back, "C2")?.v, "Column2");
  // a number filled into a header row reads as its text there
  let n = makeTable(book([["a", "b"], [1, 2], [3, 4]]), 0, rect("A1:B3"), true);
  n = ops.fill(n, 0, rect("A2"), rect("A1:A2"));
  assert.equal(typeof at(n, "A1")?.v, "string");
  const z = await withArray();
  assert.throws(() => makeTable(z, 0, rect("C1:D3"), true), /Multi-cell array formulas aren't allowed in tables/);
});

test("black text is the automatic colour: a table turned into a range reads the same once saved", async () => {
  let b = makeTable(book([["a", "b"], [1, 2], [3, 4]]), 0, rect("A1:B3"), true);
  b = convertToRange(b, 0, b.sheets[0].tables![0].id);
  const back = await reread(b);
  for (const a of ["A2", "B3"]) assert.equal(b.styles.list[at(b, a)!.s!].color, back.styles.list[at(back, a)!.s!].color, a);
});

test("an array works itself out again when a merge or another array stops blocking it", () => {
  // unmerging the cells in its way
  let b = typed(book([[1], [2], [3]]), 0, { C1: "=A1:A3" });
  b = ops.merge(b, 0, rect("C2:D3"));
  assert.equal(at(b, "C1")?.v, "#SPILL!");
  b = ops.unmerge(b, 0, rect("C2:D3"));
  assert.deepEqual([at(b, "C1")?.v, at(b, "C3")?.v], [1, 3]);
  // the merge moved away by rows inserted inside where it spills (what it reads, above, stays as it is)
  let m = typed(book([[1], [2], [3]]), 0, { C5: "=A1:A3" });
  m = ops.merge(m, 0, rect("C7:D8"));
  assert.equal(at(m, "C5")?.v, "#SPILL!");
  m = ops.shiftCells(m, 0, "row", 6, 2);
  assert.deepEqual([at(m, "C5")?.v, at(m, "C7")?.v], [1, 3]);
  // two arrays over the same cells: the one blocked by the other's formula gives way, the other spills
  let t = typed(book([[1], [2], [3], [4]]), 0, { C1: "=A1:A3" });
  t = ops.fillDown(t, 0, rect("C2")); // C2: =A2:A4, where C1 spilled
  assert.equal(at(t, "C1")?.v, "#SPILL!");
  assert.deepEqual([at(t, "C2")?.v, at(t, "C4")?.v], [2, 4]);
});

test("a link's text is the cell's value: a formula counting the cells sees it", () => {
  let b = typed(book([["a"], [null]]), 0, { C1: "=COUNTA(A1:A3)" });
  b = setLink(b, 0, 1, 0, { url: "https://example.com/" });
  assert.equal(at(b, "C1")?.v, 2);
});

test("a spilled #SPILL! or #CALC! copied as a value of its own is #VALUE!, the error a file says it as", async () => {
  let b = typed(book([[1], [2]]), 0, { B1: "=A1:A2", C1: "=LAMBDA(x,x)" });
  b = typed(b, 0, { D1: "=B1:C1" }); // D1:E1 spill 1 and #CALC!
  assert.equal(at(b, "E1")?.v, "#CALC!");
  b = ops.paste(b, 0, 4, 0, ops.copy(b, 0, rect("E1")));
  assert.equal(at(b, "A5")?.v, "#VALUE!");
  assert.equal(at(await reread(b), "A5")?.v, "#VALUE!");
});

test("a sort or Remove duplicates can't move a table's header or total row, or part of an older array", async () => {
  const b = makeTable(book([["a"], [2], [1], [2]]), 0, rect("A1:A4"), true);
  assert.throws(() => ops.sortBy(b, 0, rect("A1:A4"), [{ col: 0 }]), /header or total row/);
  assert.throws(() => ops.removeDuplicates(b, 0, rect("A1:A4"), [0]), /header or total row/);
  assert.equal(at(ops.sortBy(b, 0, rect("A2:A4"), [{ col: 0 }]), "A2")?.v, 1);
  const z = await withArray();
  assert.throws(() => ops.sortBy(z, 0, rect("D1:D3"), [{ col: 3 }]), /part of an array/);
});

test("a formula between two loops isn't on one: it reads the first and is read by the second (Tarjan's groups, not leftovers)", async () => {
  // C1 reads itself; A4 reads C1 (and isn't on a loop); C4 reads A4 and itself
  let b = typed(book([[1, 2]]), 0, { C1: "=SUM(A1:C1)", A4: "=A1+1", C4: "=SUM(A4:C4)" });
  b = typed(b, 0, { A4: "=IFERROR(C1,0)+1" });
  const back = (await readXlsx(await writeXlsx(b))).book;
  for (const x of [b, back]) { assert.equal(at(x, "C1")?.v, "#CIRC!"); assert.equal(at(x, "A4")?.v, 1); assert.equal(at(x, "C4")?.v, "#CIRC!"); }
});

test("values an array spilled go when its formula is overwritten, also when the edit moves a name (worked out from scratch)", () => {
  let b = typed(book([[1], [2], [3], [4]]), 0, { F4: "=A1:A4" }); // spills F4:F7
  b = setName(b, null, { name: "Blk", ref: "S!$D$1:$E$1" });
  b = ops.paste(b, 0, 3, 4, ops.copy(b, 0, rect("D1:E1"), true)); // empty cells cut over E4:F4 (the name follows them)
  assert.equal(b.names![0].ref, "S!$E$4:$F$4");
  assert.deepEqual(["F4", "F5", "F6", "F7"].map((a) => at(b, a)), [undefined, undefined, undefined, undefined]);
});
