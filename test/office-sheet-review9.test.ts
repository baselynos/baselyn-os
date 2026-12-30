// Spreadsheets review round 9: round 8's keep-what-you-don't-model, held on Excel's own files. Every Excel-made
// fixture is read, edited somewhere unrelated on every sheet, saved, and diffed element by element and attribute by
// attribute: the save keeps what Excel wrote (it renumbered rule priorities, gave a data bar's link to its newer part a
// new id on every save, and lost a chart sheet's place as the active tab); edits that make the comments again keep a
// thread's plain note's own attributes; a filter's rows stay as the file hid them (opening a file applied its filter
// again, so a date filter hid every row). The same files went to Excel itself (office-check).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { filterHidden, getCell, newBook } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { addComment, resolveThread, setNote } from "../src/office/sheet/notes.ts";
import { setName } from "../src/office/sheet/names.ts";
import { setPrint } from "../src/office/sheet/print.ts";
import { parse, xbool, type El } from "../src/office/sheet/xml.ts";

const DIR = new URL("./fixtures/office/sheet/", import.meta.url);
/** The fixtures Excel itself wrote (the "-in" ones are this code's inputs to Excel, not Excel's). */
const EXCEL = readdirSync(DIR).filter((f) => /^excel-.*\.xlsx$/.test(f) && !/-in\.xlsx$/.test(f));

/** Every element of a part by its path (each step its name and what names it, or its place among its namesakes). */
function elements(xml: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  const walk = (el: El, path: string) => {
    const seen = new Map<string, number>();
    for (const k of el.k) {
      const i = seen.get(k.n) ?? 0;
      seen.set(k.n, i + 1);
      const sq = k.k.find((x) => x.n === "xm:sqref")?.t;
      const p = `${path}/${k.n}[${k.a.r ?? k.a.sqref ?? k.a.uri ?? sq ?? k.a.name ?? (k.n === "dimension" ? "" : k.a.ref) ?? i}]`;
      out.set(p, Object.fromEntries(Object.entries(k.a).filter(([a]) => a !== "xmlns" && !a.startsWith("xmlns:"))));
      walk(k, p);
    }
  };
  walk(parse(xml), "");
  return out;
}
/** What each part of `after` lost of `before`'s elements and attributes (an xsd:boolean the same either way it's written). */
function lostIn(before: Record<string, Uint8Array>, after: Record<string, Uint8Array>, changed: (path: string, attr: string) => boolean): string[] {
  const out: string[] = [], bool = (v: string) => (/^\s*(true|false|1|0)\s*$/.test(v) ? String(xbool(v)) : v);
  for (const part of Object.keys(before).filter((p) => /\.(xml|vml)$/.test(p) && !/^docProps|calcChain|\[Content_Types\]/.test(p))) {
    if (!after[part]) { out.push(`${part}: gone`); continue; }
    const a = elements(strFromU8(before[part])), b = elements(strFromU8(after[part]));
    for (const [p, attrs] of a) {
      const now = b.get(p);
      if (!now) { out.push(`${part} ${p}: gone`); continue; }
      for (const [k, v] of Object.entries(attrs)) if (!changed(p, k) && bool(now[k] ?? "(none)") !== bool(v)) out.push(`${part} ${p}@${k}: ${v} → ${now[k] ?? "(none)"}`);
    }
  }
  return out;
}
// what a save is there to change: the used range, a row's spans (a hint Excel works out again), Excel working it all
// out again on open
const SAVED = (p: string, a: string) => (/\/dimension\[/.test(p) && a === "ref") || a === "spans" || (/\/calcPr\[/.test(p) && a === "fullCalcOnLoad");

test("A: every file Excel made keeps every element and attribute through an edit elsewhere on each of its sheets", async () => {
  assert.ok(EXCEL.length >= 20, `${EXCEL.length} of Excel's own files`);
  const bad: string[] = [];
  for (const f of EXCEL) {
    const src = new Uint8Array(readFileSync(new URL(f, DIR)));
    let { book } = await readXlsx(src);
    book.sheets.forEach((_, i) => { book = ops.setInput(book, i, 400, 40, "unrelated"); }); // AO401 on every sheet
    for (const x of lostIn(unzipSync(src), unzipSync(await writeXlsx(book)), SAVED)) bad.push(`${f}: ${x}`);
  }
  assert.deepEqual(bad, []);
});

test("A: a note and a thread added and one resolved make the comments again, keeping what Excel wrote on the others", async () => {
  const bad: string[] = [];
  for (const [f, edit] of [
    ["excel-rules.xlsx", (b: Awaited<ReturnType<typeof readXlsx>>["book"]) => setNote(b, 0, 19, 9, "A note added here", "Bruce Works OS")],
    ["excel-parts.xlsx", (b: Awaited<ReturnType<typeof readXlsx>>["book"]) => { b = addComment(b, 0, 19, 9, "A thread added here", "Bruce Works OS"); const th = b.sheets[0].threads![0]; return setNote(resolveThread(b, 0, th.r, th.c, true), 0, 21, 9, "and a note"); }],
  ] as const) {
    const src = new Uint8Array(readFileSync(new URL(f, DIR))), { book } = await readXlsx(src);
    // (resolving a thread is its done attribute changing, nothing else)
    for (const x of lostIn(unzipSync(src), unzipSync(await writeXlsx(edit(book))), (p, a) => SAVED(p, a) || (/threadedComment\[/.test(p) && a === "done"))) bad.push(`${f}: ${x}`);
  }
  assert.deepEqual(bad, [], "the thread's plain note kept its xr:uid (it was written without it)");
});

test("A: a chart sheet that was the active tab stays it; rule priorities and a data bar's id stay the file's own", async () => {
  const src = new Uint8Array(readFileSync(new URL("excel-chartsheet.xlsx", DIR))), { book } = await readXlsx(src);
  const wb = (z: Record<string, Uint8Array>) => /activeTab="(\d+)"/.exec(strFromU8(z["xl/workbook.xml"]))?.[1];
  const after = unzipSync(await writeXlsx(ops.setInput(book, 0, 9, 9, "x")));
  assert.equal(wb(after), wb(unzipSync(src)));
  assert.doesNotMatch(strFromU8(after["xl/worksheets/sheet1.xml"]), /tabSelected="1"/, "no worksheet selected beside it");
  // two saves in a row write the same rule ids and priorities
  const rules = new Uint8Array(readFileSync(new URL("excel-rules.xlsx", DIR))), b = (await readXlsx(rules)).book;
  const once = strFromU8(unzipSync(await writeXlsx(ops.setInput(b, 0, 30, 9, "x")))["xl/worksheets/sheet1.xml"]);
  const twice = strFromU8(unzipSync(await writeXlsx(ops.setInput(b, 0, 30, 9, "x")))["xl/worksheets/sheet1.xml"]);
  assert.equal(once, twice);
  assert.match(once, /<x14:id>\{E09FB595-88F6-914C-B618-FEE6854C6D8C\}<\/x14:id>/);
});

test("a filter's rows stay as the file hid them: a date filter and a criterion the editor can't read aren't applied again on open", async () => {
  const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const z = unzipSync(await writeXlsx(newBook(["S"])));
  // A: names (a values filter the editor reads), B: amounts (greater than 10, which it doesn't), C: dates by month
  const rows = [["Name", "Amount", "Date"], ["a", 5, 46300], ["a", 20, 46301], ["b", 30, 46302], ["a", 40, 46350]];
  const hidden = new Set([2, 4, 5]); // Excel hid: row 2 (B 5 ≤ 10), row 4 (A is b), row 5 (C not in October)
  const cell = (r: number, c: number, v: string | number) => `<c r="${"ABC"[c]}${r}"${typeof v === "string" ? ' t="inlineStr"><is><t>' + v + "</t></is></c>" : "><v>" + v + "</v></c>"}`;
  z["xl/worksheets/sheet1.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${MAIN}"><sheetData>${rows.map((row, i) => `<row r="${i + 1}"${hidden.has(i + 1) ? ' hidden="1"' : ""}>${row.map((v, c) => cell(i + 1, c, v)).join("")}</row>`).join("")}</sheetData>`
    + `<autoFilter ref="A1:C5"><filterColumn colId="0"><filters><filter val="a"/></filters></filterColumn><filterColumn colId="1"><customFilters><customFilter operator="greaterThan" val="10"/></customFilters></filterColumn>`
    + `<filterColumn colId="2"><filters><dateGroupItem year="2026" month="10" dateTimeGrouping="month"/></filters></filterColumn></autoFilter></worksheet>`);
  const { book } = await readXlsx(zipSync(z));
  assert.deepEqual([...filterHidden(book.sheets[0])].sort(), [1, 3, 4], "rows 2, 4 and 5 (0-based 1, 3, 4) hidden as the file has them");
  const out = strFromU8(unzipSync(await writeXlsx(ops.setInput(book, 0, 9, 9, "x")))["xl/worksheets/sheet1.xml"]);
  assert.deepEqual([...out.matchAll(/<row r="(\d+)"[^>]*hidden="1"/g)].map((m) => Number(m[1])), [2, 4, 5]);
  // a row put in inside the filter: the hidden rows move with theirs, and the filter isn't applied again (as in Excel)
  const moved = ops.insertRows(book, 0, 2, 1);
  assert.deepEqual([...filterHidden(moved.sheets[0])].sort(), [1, 4, 5]);
});

// ── A again: a rebuilt element is the original patched ────────────────────────────────────────────────────────────
const X14 = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main", XM = "http://schemas.microsoft.com/office/excel/2006/main";
const X12AC = "http://schemas.microsoft.com/office/spreadsheetml/2011/1/ac", MC = "http://schemas.openxmlformats.org/markup-compatibility/2006";
async function sheetWith(parts: { before?: string; after?: string }): Promise<Uint8Array> {
  const z = unzipSync(await writeXlsx(ops.setInputs(newBook(["S"]), 0, [1, 2, 3, 4].map((v, r) => ({ r, c: 0, text: String(v) })))));
  let xml = strFromU8(z["xl/worksheets/sheet1.xml"]);
  if (parts.before) xml = xml.replace("<pageMargins", `${parts.before}<pageMargins`);
  if (parts.after) xml = xml.replace("</worksheet>", `${parts.after}</worksheet>`);
  z["xl/worksheets/sheet1.xml"] = strToU8(xml);
  return zipSync(z);
}
const saveEdited = async (bytes: Uint8Array) => strFromU8(unzipSync(await writeXlsx(ops.setInput((await readXlsx(bytes)).book, 0, 30, 5, "x")))["xl/worksheets/sheet1.xml"]);

test("A: a data bar whose extLst has another extension before its link stays one bar (its x14 rule linked)", async () => {
  const id = "{11111111-2222-3333-4444-555555555555}";
  const bytes = await sheetWith({
    before: `<conditionalFormatting sqref="A1:A4"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar><extLst><ext uri="{00000000-AAAA-BBBB-CCCC-000000000001}" xmlns:t="urn:test"><t:other/></ext><ext uri="{B025F937-C7B1-47D3-B67F-A62EFF666E3E}" xmlns:x14="${X14}"><x14:id>${id}</x14:id></ext></extLst></cfRule></conditionalFormatting>`,
    after: `<extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:x14="${X14}"><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="${XM}" pivot="1"><x14:cfRule type="dataBar" id="${id}"><x14:dataBar minLength="0" maxLength="100" gradient="0"><x14:cfvo type="autoMin"/><x14:cfvo type="autoMax"/></x14:dataBar></x14:cfRule><xm:sqref>A1:A4</xm:sqref><x14:extLst><ext uri="{00000000-AAAA-BBBB-CCCC-000000000002}" xmlns:t="urn:test"><t:block/></ext></x14:extLst></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst>`,
  });
  const { book } = await readXlsx(bytes);
  assert.equal(book.sheets[0].cf?.length, 1, "one block");
  assert.ok(book.sheets[0].cf![0].rules[0].bar?.ext, "the bar is linked to its newer part");
  const out = await saveEdited(bytes);
  assert.equal((out.match(/<x14:cfRule /g) ?? []).length, 1, "one x14 rule: one bar, not two");
  assert.match(out, /<t:other\/>/, "the other extension kept");
  // the linked x14 block keeps its pivot and its x14:extLst (review round 9, finding 7)
  assert.match(out, /<x14:conditionalFormatting [^>]*pivot="1"[^>]*>[\s\S]*<xm:sqref>A1:A4<\/xm:sqref><x14:extLst><ext [^>]*><t:block\/><\/ext><\/x14:extLst><\/x14:conditionalFormatting>/);
  assert.match(out, new RegExp(`<x14:id>${id.replace(/[{}]/g, "\\$&")}</x14:id>`), "its link keeps its id");
});

test("A: a list's x12ac:list (choices holding commas) is kept, and goes when the list is changed", async () => {
  const alt = `<mc:AlternateContent xmlns:mc="${MC}" xmlns:x12ac="${X12AC}"><mc:Choice Requires="x12ac"><x12ac:list>"red,blue",green</x12ac:list></mc:Choice><mc:Fallback><formula1>"red,blue,green"</formula1></mc:Fallback></mc:AlternateContent>`;
  for (const inside of [alt, `<x12ac:list xmlns:x12ac="${X12AC}">"red,blue","green"</x12ac:list><formula1>"red,blue,green"</formula1>`]) {
    const bytes = await sheetWith({ before: `<dataValidations count="1"><dataValidation type="list" allowBlank="1" sqref="B1:B4">${inside}</dataValidation></dataValidations>` });
    const { book } = await readXlsx(bytes);
    assert.equal(book.sheets[0].dv?.[0].f1, '"red,blue,green"', "the list read from its plain form");
    const out = await saveEdited(bytes);
    assert.match(out, /<x12ac:list[^>]*>"red,blue",("green"|green)<\/x12ac:list>/, "kept on a save that didn't touch it");
    assert.equal((out.match(/<formula1>/g) ?? []).length, 1, "and its plain form not written twice");
    // the list changed here: its other form, which said the old list, goes
    const changed = { ...book.sheets[0].dv![0], f1: '"red,green"' };
    const b2 = { ...book, sheets: [{ ...book.sheets[0], dv: [changed] }] };
    const out2 = strFromU8(unzipSync(await writeXlsx(b2))["xl/worksheets/sheet1.xml"]);
    assert.doesNotMatch(out2, /x12ac:list/);
    assert.match(out2, /<formula1>"red,green"<\/formula1>|<formula1>&quot;red,green&quot;<\/formula1>/);
  }
});

// Review round 9, class D (finding 5): a computed criterion. Under a heading that names no field of the database (or
// none), a formula is worked out for each record, its relative references to the first record moved down to that
// record (Microsoft's help on criteria ranges: "use a relative reference to refer to the corresponding cell in the
// first row of data. All other references used in the formula must be absolute").
test("D: the database functions work a computed criterion out for each record", () => {
  const cells: [number, number, string][] = [
    [0, 0, "Name"], [0, 1, "Amount"], [1, 0, "a"], [1, 1, "5"], [2, 0, "b"], [2, 1, "15"], [3, 0, "c"], [3, 1, "8"], [4, 0, "b"], [4, 1, "2"],
    [0, 3, "Check"], [1, 3, "=B2>10"], // Codex's case: a heading that is no field, a formula under it
    [0, 4, ""], [1, 4, "=B2>$H$1"], [0, 7, "4"], // a blank heading, an absolute reference to a threshold
    [0, 5, "Name"], [0, 6, "Big"], [1, 5, "b"], [1, 6, "=B2>10"], // with a field's criterion in the same row: both must hold
    [3, 3, "Check"], [4, 3, "=B2<3"], [5, 3, "=A2=\"c\""], // two rows: either holds
    [0, 8, "Amount"], [1, 8, "=\">\"&$H$1"], // a field's heading with a formula: its value is the criterion (">4")
  ];
  const fs = ['DSUM(A1:B5,"Amount",D1:D2)', 'DCOUNT(A1:B5,"Amount",E1:E2)', 'DSUM(A1:B5,"Amount",F1:G2)', 'DSUM(A1:B5,"Amount",D4:D6)', 'DSUM(A1:B5,"Amount",I1:I2)'];
  let b = ops.setInputs(newBook(["S"]), 0, [...cells.map(([r, c, text]) => ({ r, c, text })), ...fs.map((f, i) => ({ r: 10 + i, c: 0, text: `=${f}` }))]);
  const answers = () => fs.map((_, i) => getCell(b.sheets[0], 10 + i, 0)?.v);
  // Codex's case (15); over the threshold 4 (5, 15, 8); a "b" over 10 (15, not 2); under 3 or named c (2 + 8); over 4 by a field's heading
  assert.deepEqual(answers(), [15, 3, 15, 10, 28]);
  // the threshold changes and the answers follow (the criterion's cell depends on it, the function on the criterion)
  b = ops.setInputs(b, 0, [{ r: 0, c: 7, text: "9" }]);
  assert.deepEqual(answers(), [15, 1, 15, 10, 15]);
});

// Review round 9, class A: every element the file had is written again by patching it (patchEl): a defined name
// changed here keeps what the editor doesn't model (its comment, its function flags), the page setup keeps its printer
// settings' link, and calcPr keeps Excel's own attributes.
test("A: a changed defined name, the page setup and calcPr are the file's own elements patched", async () => {
  const z = unzipSync(await writeXlsx(newBook(["Sheet1"])));
  const wb = strFromU8(z["xl/workbook.xml"]).replace(/<calcPr[^>]*\/>/, '<calcPr calcId="191029" iterate="1" iterateCount="50"/>')
    .replace("</sheets>", '</sheets><definedNames><definedName name="Rate" comment="kept" function="0" vbProcedure="0">Sheet1!$A$1</definedName></definedNames>');
  z["xl/workbook.xml"] = strToU8(wb);
  const sp = Object.keys(z).find((p) => /worksheets\/sheet1\.xml$/.test(p))!;
  z[sp] = strToU8(strFromU8(z[sp]).replace(/<pageMargins[^>]*\/>/, '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="portrait" useFirstPageNumber="1" firstPageNumber="3"/>'));
  let { book } = await readXlsx(zipSync(z));
  const rate = book.names!.find((n) => n.name === "Rate")!;
  book = setName(book, rate, { ...rate, ref: "Sheet1!$B$2" });
  book = ops.setInputs(book, 0, [{ r: 0, c: 0, text: "1" }]);
  book = setPrint(book, 0, { ...(book.sheets[0].print ?? {}), orient: "landscape" });
  const out = unzipSync(await writeXlsx(book)), w = strFromU8(out["xl/workbook.xml"]), s1 = strFromU8(out[sp]);
  assert.match(w, /<definedName name="Rate" comment="kept" function="0" vbProcedure="0">Sheet1!\$B\$2<\/definedName>/);
  assert.match(w, /<calcPr calcId="191029" iterate="1" iterateCount="50" fullCalcOnLoad="1"\/>/);
  assert.match(s1, /<pageSetup paperSize="9" orientation="landscape" useFirstPageNumber="1" firstPageNumber="3"\/>/);
});
