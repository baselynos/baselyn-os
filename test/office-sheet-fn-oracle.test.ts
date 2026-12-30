// Excel as the formula referee (Codex round 4, class E; round 5, class G): every function × every shape of argument from
// test/office-sheet-fn-oracle.ts, worked out by the engine, against what Excel for Mac computed for the same workbook
// (test/fixtures/office/sheet/excel-fn-oracle.json.gz, read from Excel's own re-save). A case Excel and the engine still
// answer differently is listed in KNOWN with why; any other difference fails, and a KNOWN case that now agrees fails
// too, so the list only shrinks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { getCell } from "../src/office/sheet/model.ts";
import { ANSWERS_1904, ANSWERS_R8, ANSWERS_R9, ANSWERS_R10, ANSWERS_R11, ANSWERS_R13, ANSWERS_R17, agrees, cases, cases1904, cases8, cases9, cases10, cases11, cases13, cases17, oracleBook, ours, readAnswers, show } from "./office-sheet-fn-oracle.ts";
const excel = { answers: readAnswers() };

/** Cases where the engine still answers differently from Excel, by id, each with how (written once from the oracle
 *  after the round-4 fixes: the library's own numbers and errors for the less common functions, mostly). */
const KNOWN = (JSON.parse(readFileSync(new URL("./fixtures/office/sheet/excel-fn-oracle-known.json", import.meta.url), "utf8")) as { known: Record<string, string> }).known;

test("E. every function × every shape of argument gives what Excel gives (the oracle workbook)", () => {
  const all = cases(), b = oracleBook(all);
  assert.equal(excel.answers.length, all.length, "the fixture is for these cases");
  const known = (id: string) => KNOWN[id];
  const wrong: string[] = [], fixed: string[] = [];
  let agree = 0;
  all.forEach((k, i) => {
    const ok = agrees(ours(b, k), excel.answers[i], k.fn, k.digits);
    if (ok) agree++;
    if (ok && known(k.id)) fixed.push(k.id);
    if (!ok && !known(k.id)) wrong.push(`${k.id}: =${k.f} → here ${show(ours(b, k))}, Excel ${show(excel.answers[i])}`);
  });
  assert.deepEqual(wrong, [], `${wrong.length} cases differ from Excel`);
  assert.deepEqual(fixed, [], "these KNOWN cases now agree: take them off the list");
  assert.ok(agree >= 6654, `${agree} of ${all.length} agree (6,654 of 6,813 after round 16's oracle: ROWS and COLUMNS of an error are that error, LINEST of a blank or TRUE #VALUE!; 6,650 after review round 8: the database functions written here, which take a field by its number; two distributions where Excel's own 15th digit is off, listed; 6,628 after review round 7: the t density at huge degrees of freedom and its 28 cases, a value on a 15-digit rounding edge either way; 6,601 of 6,785 with the Analysis ToolPak's money functions written here and their 571 cases; 5,536 of 5,729 with the distributions and their 283 cases held to 15 significant digits; 5,059 of 5,446 with round 6's huge ranges; 5,027 of 5,414 after round 5 gave every argument place a block, blanks to the LAMBDA helpers and the older array formulas; 3,400 of 3,876 before; 3,066 of 3,703 after round 4, 2,314 before that)`);
});

test("review round 7: the money functions in a 1904 workbook give what Excel gives there (its own oracle workbook)", () => {
  const all = cases1904(), b = oracleBook(all, true), answers = readAnswers(ANSWERS_1904);
  assert.equal(answers.length, all.length, "the fixture is for these cases");
  const wrong: string[] = [], fixed: string[] = [];
  let agree = 0;
  all.forEach((k, i) => {
    const ok = agrees(ours(b, k), answers[i], k.fn, k.digits);
    if (ok) agree++;
    if (ok && KNOWN[k.id]) fixed.push(k.id);
    if (!ok && !KNOWN[k.id]) wrong.push(`${k.id}: =${k.f} → here ${show(ours(b, k))}, Excel ${show(answers[i])}`);
  });
  assert.deepEqual(wrong, [], `${wrong.length} cases differ from Excel`);
  assert.deepEqual(fixed, [], "these KNOWN cases now agree: take them off the list");
  // (coupon schedules reaching back before 1 January 1904 are dates like any other: the early-date rules are about
  // Excel's day 0 on the true calendar)
  assert.ok(agree >= 105, `${agree} of ${all.length} agree`);
});

test("review round 8: whole columns past their data, lookups on blanks, the database functions and INDIRECT give what Excel gives (their own oracle workbook)", () => {
  // sheet E holds something in rows 1 to 4 only: COUNTIF(E!A:A,"") is the million blanks below, a sum range on sheet D
  // is read at the same places as the criteria on E, and INDIRECT reads names and R1C1 references
  const all = cases8(), b = oracleBook(all, false, true), answers = readAnswers(ANSWERS_R8);
  assert.equal(answers.length, all.length, "the fixture is for these cases");
  const wrong: string[] = [];
  all.forEach((k, i) => { if (!agrees(ours(b, k), answers[i], k.fn, k.digits)) wrong.push(`${k.id}: =${k.f} → here ${show(ours(b, k))}, Excel ${show(answers[i])}`); });
  assert.deepEqual(wrong, [], `${wrong.length} cases differ from Excel`);
});

test("review rounds 9 to 13: computed criteria, blanks inside blocks, pairs left out, AGGREGATE and SUBTOTAL over hidden rows, errors in criteria give what Excel gives (fn-oracle-r16)", () => {
  // one workbook: sheet E with rounds 9 and 10's data, sheet H with round 11's hidden rows and filter and round 13's
  // errors, sheet F the cases (Excel for Mac's re-save of fn-oracle-r16, 2026-10-13)
  const groups = [[cases9(), ANSWERS_R9], [cases10(), ANSWERS_R10], [cases11(), ANSWERS_R11], [cases13(), ANSWERS_R13]] as const;
  const all = groups.flatMap(([c]) => c), b = oracleBook(all, false, true, true, true);
  const wrong: string[] = [], fixed: string[] = [];
  let agree = 0;
  for (const [list, file] of groups) {
    const answers = readAnswers(file);
    assert.equal(answers.length, list.length, `the fixture ${file.pathname.split("/").pop()} is for these cases`);
    list.forEach((k, i) => {
      const ok = agrees(ours(b, k), answers[i], k.fn, k.digits);
      if (ok) agree++;
      if (ok && KNOWN[k.id]) fixed.push(k.id);
      if (!ok && !KNOWN[k.id]) wrong.push(`${k.id}: =${k.f} → here ${show(ours(b, k))}, Excel ${show(answers[i])}`);
    });
  }
  assert.deepEqual(wrong, [], `${wrong.length} cases differ from Excel`);
  assert.deepEqual(fixed, [], "these KNOWN cases now agree: take them off the list");
  assert.ok(agree >= 280, `${agree} of ${all.length} agree (279 before round 17's lookup oracle settled the unsorted HLOOKUP; 242 before the round-16 oracle's fixes)`);
});

test("round 17: Excel's approximate searches over blocks that aren't sorted, the last-value idioms and which places a search looks at", { skip: existsSync(ANSWERS_R17) ? false : "Excel's answers for round 17 aren't in yet (excel16/batch17.sh)" }, () => {
  const all = cases17(), b = oracleBook(all, false, true, true, true, true), answers = readAnswers(ANSWERS_R17);
  assert.equal(answers.length, all.length, "the fixture is for these cases");
  const wrong: string[] = [], fixed: string[] = [];
  all.forEach((k, i) => {
    const ok = agrees(ours(b, k), answers[i], k.fn, k.digits);
    if (ok && KNOWN[k.id]) fixed.push(k.id);
    if (!ok && !KNOWN[k.id]) wrong.push(`${k.id}: =${k.f} → here ${show(ours(b, k))}, Excel ${show(answers[i])}`);
  });
  assert.deepEqual(wrong, [], `${wrong.length} cases differ from Excel`);
  assert.deepEqual(fixed, [], "these KNOWN cases now agree: take them off the list");
  assert.equal(all.length - wrong.length - Object.keys(KNOWN).filter((id) => id.startsWith("round 17: ")).length, 194, "all 194 (140 before lookup-search.ts)");
});
test("round 17's lookup cases: each its own, on sheet L, every one a formula Excel can read", () => {
  const all = cases17();
  assert.equal(new Set(all.map((k) => k.id)).size, all.length, "no case twice");
  assert.ok(all.length >= 190, `${all.length} cases`);
  const b = oracleBook(all, false, true, true, true, true);
  assert.deepEqual(b.sheets.map((s) => s.name), ["D", "F", "E", "H", "L"]);
  assert.deepEqual(all.filter((k) => getCell(b.sheets[1], k.r, k.c)?.f === undefined).map((k) => k.id), [], "each a formula on sheet F");
});
