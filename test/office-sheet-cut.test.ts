// Cut and paste moves references the way Excel does: each case recorded from Excel for Mac (its own `cut range …
// destination of cut …`, formulas read back: test/fixtures/office/sheet/excel-cutpaste.json) and replayed here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { fromRows, getCell, newBook, parseA1, parseRect, rectA1, type Book } from "../src/office/sheet/model.ts";
import { addCf, painter } from "../src/office/sheet/cf.ts";
import { addSparks, newLook } from "../src/office/sheet/spark.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { setName } from "../src/office/sheet/names.ts";
import { setDv } from "../src/office/sheet/dv.ts";
import { setLink } from "../src/office/sheet/links.ts";
import { setNote } from "../src/office/sheet/notes.ts";
import { makeTable } from "../src/office/sheet/table-ops.ts";

type Case = { setup: Record<string, string>; cut: { from: string; to: string }; after: Record<string, string> };
const excel = JSON.parse(readFileSync(new URL("./fixtures/office/sheet/excel-cutpaste.json", import.meta.url), "utf8")) as { cases: Record<string, Case>; cross: Case & { name: string } };
const at = (b: Book, a: string, si = 0) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const shown = (b: Book, a: string, si = 0) => ops.inputText(b, at(b, a, si));
const cutPaste = (b: Book, si: number, from: string, toSi: number, to: string) => { const q = parseRect(from)!, d = parseA1(to)!; return ops.paste(b, toSi, d.r, d.c, ops.copy(b, si, q, true)); };
const typed = (b: Book, si: number, cells: Record<string, string>) => ops.setInputs(b, si, Object.entries(cells).map(([a, text]) => { const p = parseA1(a)!; return { r: p.r, c: p.c, text }; }));
/** Saved and opened again, so the cut is made on a workbook read from a file and the save runs every check. */
const opened = async (b: Book) => (await readXlsx(await writeXlsx(b))).book;

for (const [id, c] of Object.entries(excel.cases)) {
  test(`cut and paste as Excel does it: ${id} (${c.cut.from} → ${c.cut.to})`, async () => {
    let b = await opened(typed(recalc(newBook([id])), 0, c.setup));
    b = cutPaste(b, 0, c.cut.from, 0, c.cut.to);
    for (const [a, want] of Object.entries(c.after)) assert.equal(shown(b, a), want, `${a}`);
    const back = await opened(b);
    for (const [a, want] of Object.entries(c.after)) assert.equal(shown(back, a), want, `${a} once saved`);
  });
}

test("cut and paste to another sheet, as Excel does it, a defined name too", async () => {
  const x = excel.cross;
  let b = recalc(newBook(["Src", "Dst", "Other"]));
  for (const [k, f] of Object.entries(x.setup)) { const [s, a] = k.split("!"); b = typed(b, b.sheets.findIndex((sh) => sh.name === s), { [a]: f }); }
  b = await opened(setName(b, null, { name: "Two", ref: "Src!$A$1:$A$2" }));
  b = cutPaste(b, 0, "A1:A2", 1, "B2");
  for (const [k, want] of Object.entries(x.after)) { const [s, a] = k.split("!"); assert.equal(shown(b, a, b.sheets.findIndex((sh) => sh.name === s)), want, k); }
  assert.equal(`=${b.names!.find((n) => n.name === "Two")!.ref}`, x.name);
  assert.equal(at(b, "B3", 1)?.v, 4, "the moved formula still reads its own sheet's C1");
  const back = await opened(b);
  for (const [k, want] of Object.entries(x.after)) { const [s, a] = k.split("!"); assert.equal(shown(back, a, back.sheets.findIndex((sh) => sh.name === s)), want, `${k} once saved`); }
});

test("everything that refers to the block follows it: rules, validation, links, notes, tables, charts, the print area", async () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [["n", "v"], [1, 10], [2, 20], [3, 30]]));
  b = addCf(b, 0, [{ r1: 1, c1: 1, r2: 3, c2: 1 }], { type: "expression", f: ["B2>15"], look: { b: 1 } } as never);
  b = setDv(b, 0, [{ r1: 1, c1: 0, r2: 1, c2: 0 }, { r1: 1, c1: 2, r2: 1, c2: 2 }], { type: "list", f1: "$B$2:$B$4" } as never);
  b = setLink(b, 0, 1, 1, { url: "https://example.com/" });
  b = setLink(b, 0, 6, 0, { loc: "S!B3" }, "to B3");
  b = setNote(b, 0, 2, 1, "about 20");
  b = setName(b, null, { name: "_xlnm.Print_Area", ref: "S!$A$1:$B$4", sid: b.sheets[0].id });
  b = await opened(typed(b, 0, { A8: "=SUM(B2:B4)" }));
  b = cutPaste(b, 0, "A1:B4", 0, "E10");
  const sh = b.sheets[0];
  assert.equal(shown(b, "A8"), "=SUM(F11:F13)");
  assert.deepEqual(sh.cf?.[0].ranges, [{ r1: 10, c1: 5, r2: 12, c2: 5 }]);
  assert.deepEqual(sh.cf?.[0].rules[0].f, ["F11>15"]);
  // a validation over cells inside and outside the block: the part cut goes, the rest stays (one rule still: every
  // cell reads the same list)
  assert.deepEqual(sh.dv?.map((d) => [d.ranges, d.f1]), [[[{ r1: 10, c1: 4, r2: 10, c2: 4 }, { r1: 1, c1: 2, r2: 1, c2: 2 }], "$F$11:$F$13"]]);
  assert.deepEqual(sh.links?.map((l) => [l.at.r1, l.at.c1, l.url ?? l.loc]).sort(), [[10, 5, "https://example.com/"], [6, 0, "S!F12"]].sort());
  assert.deepEqual(sh.notes?.map((n) => [n.r, n.c, n.text]), [[11, 5, "about 20"]]);
  assert.equal(b.names!.find((n) => /Print_Area/.test(n.name))!.ref, "S!$E$10:$F$13");
  assert.equal(at(b, "A8")?.v, 60);
  const back = await opened(b);
  assert.deepEqual([shown(back, "A8"), shown(back, "F12")], ["=SUM(F11:F13)", "20"]);
  // a table cut whole, on its own sheet, moves with its formulas
  let t = recalc(fromRows(newBook(["S"]), 0, [["a", "b"], [1, 2], [3, 4]]));
  t = makeTable(t, 0, { r1: 0, c1: 0, r2: 2, c2: 1 }, true);
  t = await opened(typed(t, 0, { A6: "=SUM(A2:A3)" }));
  t = cutPaste(t, 0, "A1:B3", 0, "D1");
  assert.deepEqual([t.sheets[0].tables![0].at, shown(t, "A6")], [{ r1: 0, c1: 3, r2: 2, c2: 4 }, "=SUM(D2:D3)"]);
  assert.equal(shown(await opened(t), "A6"), "=SUM(D2:D3)");
});

test("what's kept as the file wrote it follows a cut too (a newer-Excel rule's formula), and the checks accept the move", async () => {
  const id = "{11111111-2222-3333-4444-555555555555}";
  const z = unzipSync(await writeXlsx(recalc(fromRows(newBook(["S"]), 0, [[1], [2], [3]]))));
  z["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet1.xml"]).replace("</worksheet>", `<extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"><x14:cfRule type="expression" priority="1" id="${id}"><xm:f>$A$2&gt;1</xm:f><x14:dxf><font><b/></font></x14:dxf></x14:cfRule><xm:sqref>A1:A3</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst></worksheet>`));
  const { book } = await readXlsx(zipSync(z));
  const moved = cutPaste(book, 0, "A1:A3", 0, "C5");
  const xml = strFromU8(unzipSync(await writeXlsx(moved))["xl/worksheets/sheet1.xml"]);
  assert.match(xml, /<xm:f>\$C\$6&gt;1<\/xm:f>/);
  assert.match(xml, /<xm:sqref>C5:C7<\/xm:sqref>/);
  assert.deepEqual(["C5", "C6", "C7"].map((a) => at(moved, a)?.v), [1, 2, 3]);
});

test("a rule over cells inside and outside the block splits, and every cell still reads what it read", async () => {
  let b = recalc(fromRows(newBook(["S", "T"]), 0, [[1, 5], [2, 0], [3, 7], [4, 0]]));
  b = addCf(b, 0, [{ r1: 0, c1: 0, r2: 3, c2: 0 }], { type: "expression", f: ["B1>0"], look: { b: 1 } } as never);
  const lit = (x: Book, si: number, cells: string[]) => cells.map((a) => { const p = parseA1(a)!; return !!painter(x, si)?.(p.r, p.c); });
  assert.deepEqual(lit(b, 0, ["A1", "A2", "A3", "A4"]), [true, false, true, false]);
  b = await opened(b);
  const same = cutPaste(b, 0, "A3:A4", 0, "D10");
  assert.deepEqual(same.sheets[0].cf?.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f![0]]), [["A1:A2", "B1>0"], ["D10:D11", "B3>0"]]);
  assert.deepEqual(lit(same, 0, ["A1", "A2", "D10", "D11"]), [true, false, true, false]);
  const back = await opened(same);
  assert.deepEqual(back.sheets[0].cf?.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f![0]]), [["A1:A2", "B1>0"], ["D10:D11", "B3>0"]]);
  // to another sheet: the part cut becomes a rule there whose formula moved along with it, as Excel writes it
  const there = cutPaste(b, 0, "A3:A4", 1, "C1");
  assert.deepEqual(there.sheets[0].cf?.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f![0]]), [["A1:A2", "B1>0"]]);
  assert.deepEqual(there.sheets[1].cf?.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f![0]]), [["C1:C2", "D1>0"]]);
  assert.ok((await opened(there)).sheets[1].cf?.length);
  // pasted over: the rule's cells there go, and A1, whose B1 went to A2, reads A2 on its own (as Excel splits it)
  const over = cutPaste(b, 0, "B1", 0, "A2");
  assert.deepEqual(over.sheets[0].cf?.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f![0]]), [["A1", "A2>0"], ["A3:A4", "B3>0"]]);
});

test("sparklines drawn in the block go with it; one on the pasted-over cells goes", async () => {
  let b = recalc(fromRows(newBook(["S", "T"]), 0, [[1, 2, 3], [4, 5, 6]]));
  b = addSparks(b, 0, { r1: 0, c1: 0, r2: 1, c2: 2 }, { r1: 0, c1: 4, r2: 1, c2: 4 }, newLook([], "line"), (q) => `S!${rectA1(q)}`);
  b = await opened(b);
  const moved = cutPaste(b, 0, "E1", 0, "G5");
  assert.deepEqual(moved.sheets[0].spark?.flatMap((g) => g.items.map((x) => [rectA1({ r1: x.r, c1: x.c, r2: x.r, c2: x.c }), x.f])).sort(), [["E2", "S!A2:C2"], ["G5", "S!A1:C1"]]);
  assert.equal((await opened(moved)).sheets[0].spark?.flatMap((g) => g.items).length, 2);
  const away = cutPaste(b, 0, "E1", 1, "A1");
  assert.deepEqual([away.sheets[0].spark?.flatMap((g) => g.items).length, away.sheets[1].spark?.flatMap((g) => g.items.map((x) => x.f))], [1, ["S!A1:C1"]]);
  const back = await opened(away);
  assert.deepEqual([back.sheets[0].spark?.flatMap((g) => g.items).length, back.sheets[1].spark?.flatMap((g) => g.items.map((x) => x.f))], [1, ["S!A1:C1"]]);
  const over = cutPaste(b, 0, "A1", 0, "E2");
  assert.deepEqual(over.sheets[0].spark?.flatMap((g) => g.items.map((x) => [x.r, x.c])), [[0, 4]]);
});

test("Excel's own workbook after those cuts reads as its answers say (the file it saved, scrubbed)", async () => {
  const { book } = await readXlsx(new Uint8Array(readFileSync(new URL("./fixtures/office/sheet/excel-cutpaste.xlsx", import.meta.url))));
  const sheet = (name: string) => book.sheets.findIndex((s) => s.name === name);
  for (const [id, c] of Object.entries(excel.cases)) for (const [a, want] of Object.entries(c.after)) assert.equal(shown(book, a, sheet(id)), want, `${id}!${a}`);
  for (const [k, want] of Object.entries(excel.cross.after)) { const [s, a] = k.split("!"); assert.equal(shown(book, a, sheet(s)), want, k); }
  assert.equal(`=${book.names!.find((n) => n.name === "Two")!.ref}`, excel.cross.name);
});

/** A sheet's rules and validation as Excel's file says them (each block's ranges and formulas, in no order), its values
 *  by address, its notes and links: what the oracle compares. */
function looks(b: Book, si: number) {
  const sh = b.sheets[si], cells: Record<string, unknown> = {};
  for (let r = 0; r < 12; r++) for (let c = 0; c < 6; c++) { const v = getCell(sh, r, c)?.v; if (v !== null && v !== undefined) cells[rectA1({ r1: r, c1: c, r2: r, c2: c })] = v; }
  return {
    cells,
    cf: (sh.cf ?? []).map((x) => `${x.ranges.map(rectA1).join(" ")}: ${x.rules.map((r) => r.f?.join(";")).join("|")}`).sort(),
    dv: (sh.dv ?? []).map((x) => `${x.ranges.map(rectA1).join(" ")}: ${x.f1}`).sort(),
    notes: (sh.notes ?? []).map((n) => `${rectA1({ r1: n.r, c1: n.c, r2: n.r, c2: n.c })}: ${n.text.trim()}`).sort(),
    links: (sh.links ?? []).map((l) => `${rectA1(l.at)}: ${l.url}`).sort(),
  };
}
const fixtureBook = async (name: string) => (await readXlsx(new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url))))).book;

test("rules and validation through cut, paste and sort match Excel's own file (its oracle: the same workbook, the same moves)", async () => {
  let b = await fixtureBook("excel-cf-oracle-in.xlsx");
  const si = (n: string) => b.sheets.findIndex((s) => s.name === n);
  b = cutPaste(b, si("cfcut"), "A3:A4", si("cfcut"), "D10");
  b = cutPaste(b, si("cfover"), "B1", si("cfover"), "A2");
  b = cutPaste(b, si("cfsrc"), "A3:A4", si("cfdst"), "C1");
  b = ops.sortBy(b, si("sort1"), { r1: 0, c1: 0, r2: 1, c2: 1 }, [{ col: 0 }]);
  b = ops.sortBy(b, si("sortmulti"), { r1: 0, c1: 0, r2: 2, c2: 1 }, [{ col: 0 }]);
  const excelMade = await fixtureBook("excel-cf-oracle.xlsx"), ours = await opened(b);
  for (const name of ["cfcut", "cfover", "cfsrc", "cfdst", "sort1", "sortmulti"]) {
    const k = excelMade.sheets.findIndex((s) => s.name === name);
    assert.deepEqual(looks(b, si(name)), looks(excelMade, k), name);
    assert.deepEqual(looks(ours, si(name)), looks(excelMade, k), `${name} once saved`);
  }
});

test("a sort takes notes and links along with their rows, as Excel's does", async () => {
  let b = await fixtureBook("excel-cf-oracle2-in.xlsx");
  const k = b.sheets.findIndex((s) => s.name === "sortnotes");
  b = ops.sortBy(b, k, { r1: 0, c1: 0, r2: 1, c2: 1 }, [{ col: 0 }]);
  const excelMade = await fixtureBook("excel-cf-oracle2.xlsx");
  assert.deepEqual(looks(b, k), looks(excelMade, excelMade.sheets.findIndex((s) => s.name === "sortnotes")));
  assert.deepEqual(looks(await opened(b), k), looks(excelMade, excelMade.sheets.findIndex((s) => s.name === "sortnotes")));
});
