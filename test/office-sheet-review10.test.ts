// Spreadsheets review round 10 (Codex): a row a file hides inside its filter's range is the filter's, whatever the
// criteria; a single value taken out of a block reads its runs (TAKE(A:A+1,-1) is 1); the pair functions pair over the
// whole size and leave out every pair that isn't two numbers, as Excel does; a computed criterion's cells are read again
// on every change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { rowHidden, filterHidden, getCell, newBook, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { evaluate } from "../src/office/sheet/engine.ts";
import { esc, kid, parse, tag, xbool, xmlTrim } from "../src/office/sheet/xml.ts";
import { parseSqref } from "../src/office/sheet/cf.ts";
import { setName } from "../src/office/sheet/names.ts";

const valueAt = (b: Book, si: number, r: number, c: number) => { const cell = getCell(b.sheets[si], r, c); return cell?.e ? `#${String(cell.v).replace(/^#/, "")}` : cell?.v; };

// finding 1: a Top 1 filter, or a date group the reader can't make out, still hid its rows as the filter's
test("a row the file hides inside its filter's range is the filter's whatever the criteria: SUBTOTAL(9) leaves it out", async () => {
  const rows = [["Item", "Qty", "Day"], ["a", 10, 45000], ["b", 20, 45001], ["c", 30, 45002], ["d", 40, 45003]];
  let b = ops.setInputs(newBook(["S"]), 0, rows.flatMap((row, r) => row.map((v, c) => ({ r, c, text: typeof v === "number" ? String(v) : `'${v}` }))));
  b = ops.setInputs(b, 0, [{ r: 7, c: 1, text: "=SUBTOTAL(9,B2:B5)" }, { r: 8, c: 1, text: "=SUBTOTAL(109,B2:B5)" }, { r: 9, c: 1, text: "=SUM(B2:B5)" }]);
  const z = unzipSync(await writeXlsx(b)), sp = Object.keys(z).find((p) => /worksheets\/sheet1\.xml$/.test(p))!;
  const filters: Record<string, string> = {
    top: '<filterColumn colId="1"><top10 val="1" filterVal="40"/></filterColumn>',
    dates: '<filterColumn colId="2"><filters><dateGroupItem year="2023" month="3" dateTimeGrouping="month"/></filters></filterColumn>',
    none: "",
  };
  for (const [kind, fc] of Object.entries(filters)) {
    // rows 2 and 3 (10 and 20) hidden as the file has them under the filter: 30 is left, as Excel's SUBTOTAL(9) says
    let x = strFromU8(z[sp]).replace(/<row r="2"/, '<row r="2" hidden="1"').replace(/<row r="3"/, '<row r="3" hidden="1"');
    x = x.replace("</sheetData>", `</sheetData><autoFilter ref="A1:C5">${fc}</autoFilter>`);
    const file = { ...z, [sp]: strToU8(x) };
    const { book } = await readXlsx(zipSync(file));
    // (with no criteria at all they're still the filter's: a row inside a filter's range is never hidden by hand when
    // it's read, review round 14)
    assert.deepEqual([...filterHidden(book.sheets[0])].sort(), [1, 2], `${kind}: the filter's rows`);
    assert.equal(book.sheets[0].hideR?.size ?? 0, 0, `${kind}: none hidden by hand`);
    assert.deepEqual([rowHidden(book.sheets[0], 1), rowHidden(book.sheets[0], 2)], [1, 1], kind);
    assert.deepEqual([evaluate(book, 0, "SUBTOTAL(9,B2:B5)"), evaluate(book, 0, "SUBTOTAL(109,B2:B5)"), evaluate(book, 0, "SUM(B2:B5)")], [70, 70, 100], kind);
  }
  // a row hidden here inside the filter's range is the filter's at once, as Excel reads it and as the file opened again
  // has it (the file only says hidden); Unhide shows a row the filter hid
  {
    const x = strFromU8(z[sp]).replace("</sheetData>", `</sheetData><autoFilter ref="A1:C5"/>`);
    let { book } = await readXlsx(zipSync({ ...z, [sp]: strToU8(x) }));
    book = ops.setHidden(book, 0, "row", [3], true);
    assert.deepEqual([valueAt(book, 0, 7, 1), valueAt(book, 0, 8, 1)], [70, 70]);
    const again = (await readXlsx(await writeXlsx(book))).book;
    assert.deepEqual([valueAt(again, 0, 7, 1), evaluate(again, 0, "SUBTOTAL(9,B2:B5)")], [70, 70]);
    const shown = ops.setHidden(again, 0, "row", [3], false);
    assert.deepEqual([valueAt(shown, 0, 7, 1), filterHidden(shown.sheets[0]).size], [100, 0]);
  }
  // a row hidden by hand outside the filter's range stays hidden by hand: SUBTOTAL(9) counts it, 109 doesn't
  const x = strFromU8(z[sp]).replace(/<row r="5"/, '<row r="5" hidden="1"').replace("</sheetData>", `</sheetData><autoFilter ref="A1:C4"/>`);
  const { book } = await readXlsx(zipSync({ ...z, [sp]: strToU8(x) }));
  assert.deepEqual([evaluate(book, 0, "SUBTOTAL(9,B2:B5)"), evaluate(book, 0, "SUBTOTAL(109,B2:B5)")], [100, 60]);
});

// finding 2: a single value that lies only in a block's runs
test("a single value taken out of a block reads its runs: TAKE(A:A+1,-1) is 1, stored in a cell and worked out alike", () => {
  const fs = ["TAKE(A:A+1,-1)", "DROP(A:A+1,1048575)", "INDEX(A:A+1,1048576)", "MAP(TAKE(A:A+1,-1),LAMBDA(x,x*2))", "ROUND(TAKE(A:A+1,-1),0)", "N(DROP(A:A=\"\",1048575))"];
  const b = ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: 0, text: "5" }, ...fs.map((f, i) => ({ r: i, c: 3, text: `=${f}` }))]);
  assert.deepEqual(fs.map((_, i) => valueAt(b, 0, i, 3)), [1, 1, 1, 2, 1, 1]);
  assert.deepEqual(fs.map((f) => evaluate(b, 0, f)), [1, 1, 1, 2, 1, 1]);
});

// findings 3 and 5: pairs over the whole size, every pair that isn't two numbers left out (an error is the answer)
test("the pair functions pair over the whole size and leave out pairs with text, TRUE or FALSE, or a blank", () => {
  let b = ops.setInputs(newBook(["First", "Second"]), 0, [
    { r: 0, c: 0, text: "1" }, { r: 1, c: 0, text: "2" }, { r: 2, c: 0, text: "=1/0" },
    ...["1", "'a", "3", "TRUE", "5", "6"].map((text, r) => ({ r, c: 2, text })), ...["2", "4", "'b", "8", "7", "FALSE"].map((text, r) => ({ r, c: 3, text })),
  ]);
  b = ops.setInputs(b, 1, [{ r: 0, c: 0, text: "3" }, { r: 1, c: 0, text: "5" }]);
  // First!A3's #DIV/0! lies past where Second ends: it's still met
  assert.equal(evaluate(b, 0, "CORREL(First!A:A,Second!A:A)"), "#DIV/0!");
  assert.equal(evaluate(b, 0, "SLOPE(First!A:A,Second!A:A)"), "#DIV/0!");
  // the pairs left: (1, 2) and (5, 7)
  const two = { CORREL: 1, PEARSON: 1, RSQ: 1, SLOPE: 0.8, INTERCEPT: -0.6, COVAR: 5, "COVARIANCE.P": 5, "COVARIANCE.S": 10, SUMXMY2: 5, SUMX2MY2: -27, SUMX2PY2: 79 };
  for (const [fn, want] of Object.entries(two)) assert.equal(evaluate(b, 0, `${fn}(C1:C6,D1:D6)`), want, fn);
  assert.equal(evaluate(b, 0, "FORECAST(2,C1:C6,D1:D6)"), 1);
  assert.equal(evaluate(b, 0, "STEYX(C1:C6,D1:D6)"), "#DIV/0!"); // (two points leave no spread to measure)
  assert.equal(evaluate(b, 0, 'CORREL({1,"a",3,5},{2,4,TRUE,7})'), 1); // arrays alike
  assert.equal(evaluate(b, 0, "CORREL(C1:C5,D1:D6)"), "#N/A"); // as many of each, or #N/A
});

// finding 4: what a computed criterion reads for each record is read again when it changes
test("a computed criterion's cells, read a record at a time, make the database function work out again", () => {
  // the database A1:B5, the criterion =C2>10 under a heading that is no field: C is beside the database, not in it
  const cells: [number, number, string][] = [[0, 0, "Name"], [0, 1, "Amount"], ...["a", "b", "c", "d"].flatMap((n, i): [number, number, string][] => [[i + 1, 0, n], [i + 1, 1, String((i + 1) * 10)]]),
    ...[["1"], ["20"], ["3"], ["40"]].map(([v], i): [number, number, string] => [i + 1, 2, v]), [0, 4, "Check"], [1, 4, "=C2>10"], [7, 0, '=DSUM(A1:B5,"Amount",E1:E2)']];
  let b = ops.setInputs(newBook(["S"]), 0, cells.map(([r, c, text]) => ({ r, c, text })));
  assert.equal(valueAt(b, 0, 7, 0), 60); // 20 and 40: C3 and C5 over 10
  b = ops.setInputs(b, 0, [{ r: 2, c: 2, text: "2" }]); // C3 down to 2: E2 itself (C2 > 10) reads the same
  assert.equal(valueAt(b, 0, 7, 0), 40);
  b = ops.setInputs(b, 0, [{ r: 3, c: 2, text: "30" }]);
  assert.equal(valueAt(b, 0, 7, 0), 70);
});

// XML's white space is exactly space, tab, carriage return and line feed (XML 1.0 §2.3), never JavaScript's \s or trim():
// values are read as XML reads them (§2.11 line ends, §3.3.3 attribute values) and written so they read back the same.
test("XML white space: line ends and attribute values read as XML 1.0 reads them, and written to read back the same", async () => {
  // an attribute's literal tab, line feed and CR LF are each one space; its character references stay what they are
  const el = parse('<a v="x\ty\r\nz\rw" r="p&#9;q&#10;r&#13;s" n="&#160;1&#160;"><b>one\r\ntwo\rthree&#13;</b><c><![CDATA[x\r\ny]]></c></a>');
  assert.deepEqual([el.a.v, el.a.r, kid(el, "b")!.t, kid(el, "c")!.t], ["x y z w", "p\tq\nr\rs", "one\ntwo\nthree\r", "x\ny"]);
  // a no-break space isn't XML's white space: not trimmed off a true-or-false value, not a gap between ranges
  assert.deepEqual([xbool("\ttrue\n"), xbool(" 1 "), xbool("true "), xbool(" false", true)], [true, true, false, true]);
  assert.deepEqual([parseSqref("A1 B2\tC3").length, parseSqref("A1 B2").length], [3, 0]);
  assert.deepEqual([xmlTrim(" x "), xmlTrim(" \t\r\nx\n")], [" x ", "x"]);
  // written: a tab, a line feed or a carriage return in an attribute goes as a reference, a carriage return in text too
  assert.equal(tag("x", { v: "a\tb\nc\rd" }), '<x v="a&#9;b&#10;c&#13;d"/>');
  const back = parse(`<r>${tag("x", { v: "a\tb\nc\rd" }, esc("e\rf\ng"))}</r>`);
  assert.deepEqual([kid(back, "x")!.a.v, kid(back, "x")!.t], ["a\tb\nc\rd", "e\rf\ng"]);
  // through a workbook: a defined name changed here keeps its comment's line break; a string's carriage return stays
  const z = unzipSync(await writeXlsx(ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: 0, text: "1" }])));
  z["xl/workbook.xml"] = strToU8(strFromU8(z["xl/workbook.xml"]).replace("</sheets>", '</sheets><definedNames><definedName name="Rate" comment="line one&#10;line two">S!$A$1</definedName></definedNames>'));
  let { book } = await readXlsx(zipSync(z));
  const rate = book.names!.find((n) => n.name === "Rate")!;
  book = setName(book, rate, { ...rate, ref: "S!$A$2" });
  book = ops.setInputs(book, 0, [{ r: 1, c: 0, text: "'a\rb" }]);
  const out = unzipSync(await writeXlsx(book)), again = (await readXlsx(zipSync(out))).book;
  assert.match(strFromU8(out["xl/workbook.xml"]), /comment="line one&#10;line two"/);
  assert.equal(getCell(again.sheets[0], 1, 0)?.v, "a\rb");
});
