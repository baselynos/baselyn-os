// Formulas Excel can't read (round 16's oracle workbook, which Excel called damaged). Excel refuses a formula as it's
// typed when a function has fewer or more values than it takes (=AGGREGATE(9,6)), when it's longer than 8,192
// characters or nests functions more than 64 deep, and offers to repair a file that holds one. The round-11 oracle
// case AGGREGATE(9,6) was written by our writer as a formula, through setInputs, which only asked whether the parser
// could read it; the typing path's arity table knew only common functions. Now every function the engine knows has its
// syntax line (fn-syntax.ts), every way a formula comes in keeps one Excel can't read as text, and the save check
// refuses a save that would write one more than the opened file had: in a cell, a defined name, a rule, a validation,
// a table column, or newer Excel's xm:f. Codex round 18: a name a LET or LAMBDA binds is its own, never the built-in
// it's spelt like, and the 8,192 characters are the formula as Excel shows it, not as the file stores it (_xlfn.,
// _xlpm.); a property holds random formulas from the engine's grammar to never being refused. Codex round 19: a count
// is checked against the function's shape, not only its fewest and most (COUNTIFS' criteria come in pairs); a LET's own
// AGGREGATE is no nested total; every file prefix comes off before the 8,192 characters are counted. Codex round 20:
// an optional LAMBDA parameter counts as Excel shows it, [x], at the 8,192 boundary.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { fromRows, getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import { evaluate, recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { formulaLimits, formulaProblem, parse, toExcel } from "../src/office/sheet/formula.ts";
import { arityOf, helpNames, takes } from "../src/office/sheet/fn-syntax.ts";
import { functionNames } from "../src/office/sheet/functions.ts";
import { saveProblem } from "../src/office/sheet/check.ts";
import { cases, cases1904, cases8, cases9, cases10, cases11, cases13, cases17, FORMULAS_R9, FORMULAS_R17, FORMULAS_R10, FORMULAS_R11, FORMULAS_R13 } from "./office-sheet-fn-oracle.ts";

type Files = Record<string, Uint8Array>;
const at = (b: Book, a: string, si = 0) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const bare = (n: string) => n.toUpperCase().replace(/^(_XLFN\.|_XLWS\.)+/, "");
/** A copy of a package with one part's text changed. */
const patched = (files: Files, part: string, edit: (xml: string) => string): Files => {
  const xml = strFromU8(files[part]), next = edit(xml);
  assert.notEqual(next, xml, `the patch changed ${part}`);
  return { ...files, [part]: strToU8(next) };
};

test("a function given fewer or more values than it takes, a formula over 8,192 characters or nested past 64 is refused as it's typed", () => {
  assert.equal(formulaProblem("AGGREGATE(9,6)"), "AGGREGATE takes 3 or more values between its brackets; this has 2.");
  assert.equal(formulaProblem("_xlfn.AGGREGATE(9,6)"), "AGGREGATE takes 3 or more values between its brackets; this has 2.");
  assert.equal(formulaProblem("AGGREGATE(9,6,A1:A3)"), null);
  assert.match(formulaProblem("IF(A1)")!, /^IF takes 2 to 3 values/);
  assert.equal(formulaProblem("IF(A1,)"), null); // an empty value is a value
  assert.match(formulaProblem("SUM()")!, /^SUM takes 1 or more values between its brackets; this has 0/);
  assert.match(formulaProblem("ROUND(1)")!, /^ROUND takes 2 values/);
  assert.match(formulaProblem("NOW(1)")!, /^NOW takes nothing between its brackets; this has 1/);
  assert.match(formulaProblem("_xlfn._xlws.SORT(A1:A3,1,1,FALSE,1)")!, /^SORT takes 1 to 4 values/);
  assert.match(formulaProblem("1+ROUND(2)*3")!, /^ROUND/); // inside an operator
  assert.match(formulaProblem("LAMBDA(x,x+ROUND(x))(1)")!, /^ROUND/); // inside a LAMBDA called where it's made
  for (const ok of ["LET(x,1,x)", "LET(x,1,y,2,x+y)", "LAMBDA(x,x+1)(41)", "MAP(A1:A3,LAMBDA(x,x*2))", "REDUCE(0,A1:A3,LAMBDA(a,b,a+b))", "SWITCH(A1,1,\"a\",\"b\")", "IFS(A1>1,1,TRUE,2)", "RANDARRAY()", "ROW()", "INDEX(A1:B2,1,2)", "FOO(1,2,3,4,5)"])
    assert.equal(formulaProblem(ok), null, ok); // (a function nobody knows, an add-in's: not this check's to judge)
  const long = "1" + "+1".repeat(4096);
  assert.equal(long.length, 8193);
  assert.match(formulaProblem(long)!, /8,192 characters/);
  assert.equal(formulaProblem(long.slice(0, 8191)), null);
  const nest = (n: number) => "ABS(".repeat(n) + "1" + ")".repeat(n);
  assert.equal(formulaProblem(nest(64)), null);
  assert.match(formulaProblem(nest(65))!, /64 deep/);
  // what the save check says of the same
  assert.match(formulaLimits("AGGREGATE(9,6)")!, /^AGGREGATE takes 3 or more/);
  assert.equal(formulaLimits("SUM(("), null); // one this parser can't read isn't the limits' to judge
});

test("every function the engine knows has its syntax line, and every syntax line is a function the engine knows", () => {
  const engine = new Set(functionNames().map(bare)), help = new Set(helpNames().map(bare));
  assert.deepEqual([...engine].filter((n) => !help.has(n)), [], "engine functions with no syntax line");
  assert.deepEqual([...help].filter((n) => !engine.has(n)), [], "syntax lines with no engine function");
  for (const n of help) { const t = arityOf(n)!; assert.ok(t && t[0] <= t[1] && t[1] <= 255, n); }
});

test("every oracle case is a formula Excel can read (a case it can't would block the whole workbook)", () => {
  const all = [...cases(), ...cases1904(), ...cases8(), ...cases9(), ...cases10(), ...cases11(), ...cases13(), ...cases17()].map((k) => [k.id, k.f]);
  for (const [k, f] of Object.entries({ ...FORMULAS_R9, ...FORMULAS_R10, ...FORMULAS_R11, ...FORMULAS_R13, ...FORMULAS_R17 })) all.push([k, f]);
  assert.ok(all.length > 7000);
  assert.deepEqual(all.filter(([, f]) => formulaProblem(f)), []);
});

test("typed, pasted, filled or put in by the helper, a formula Excel can't read is kept as the text it is", () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[1], [2], [3]]));
  assert.deepEqual(ops.cellFromInput(b, undefined, "=AGGREGATE(9,6)"), { v: "=AGGREGATE(9,6)" });
  b = ops.setInputs(b, 0, [{ r: 0, c: 1, text: "=AGGREGATE(9,6)" }, { r: 1, c: 1, text: "=AGGREGATE(9,6,A1:A3)" }, { r: 2, c: 1, text: "=SUM(" + "1,".repeat(300) + "1)" }]);
  assert.deepEqual([at(b, "B1")?.f, at(b, "B1")?.v], [undefined, "=AGGREGATE(9,6)"]);
  assert.equal(at(b, "B2")?.f, "AGGREGATE(9,6,A1:A3)");
  assert.equal(at(b, "B2")?.v, 6);
  assert.equal(at(b, "B3")?.f, undefined); // 301 values: SUM takes up to 255
});

test("a save that would write a formula Excel can't read is refused; one the opened file had is let through", async () => {
  // a writer bug, made by hand in the model: a cell's formula that never went through typing
  const bad = recalc(fromRows(newBook(["S"]), 0, [[1, { f: "AGGREGATE(9,6)" }]]));
  await assert.rejects(writeXlsx(bad), /wasn't saved: xl\/worksheets\/sheet1\.xml has a formula Excel can't read \(AGGREGATE takes 3 or more values between its brackets; this has 2\.\)/);
  // a defined name
  const named: Book = { ...recalc(fromRows(newBook(["S"]), 0, [[1]])), names: [{ name: "Bad", ref: "ROUND(1)" }] };
  await assert.rejects(writeXlsx(named), /wasn't saved: xl\/workbook\.xml has a formula Excel can't read \(ROUND takes 2 values/);

  // every place a formula sits, checked part by part against the package as it was opened
  const base = unzipSync(await writeXlsx(recalc(fromRows(newBook(["S"]), 0, [[1, 2]])))) as Files;
  assert.equal(saveProblem(base, base), null);
  const sheet = "xl/worksheets/sheet1.xml", afterData = (piece: string) => (x: string) => x.replace("</sheetData>", `</sheetData>${piece}`);
  const places: [string, Files][] = [
    ["a cell", patched(base, sheet, (x) => x.replace(/<c r="B1"([^>]*)>(?:<v>[^<]*<\/v>)?<\/c>|<c r="B1"([^>]*)\/>/, `<c r="B1"><f>SUM()</f><v>0</v></c>`))],
    ["a rule", patched(base, sheet, afterData(`<conditionalFormatting sqref="A1"><cfRule type="expression" priority="1"><formula>SUM()</formula></cfRule></conditionalFormatting>`))],
    ["a validation", patched(base, sheet, afterData(`<dataValidations count="1"><dataValidation type="custom" sqref="A1"><formula1>SUM()</formula1></dataValidation></dataValidations>`))],
    ["newer Excel's rule", patched(base, sheet, (x) => x.replace("</worksheet>", `<extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"><x14:cfRule type="expression" priority="2" id="{00000000-0000-0000-0000-000000000001}"><xm:f>SUM()</xm:f></x14:cfRule><xm:sqref>A1</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst></worksheet>`))],
    ["a name", patched(base, "xl/workbook.xml", (x) => x.replace(/<definedNames>|<\/sheets>/, (m) => (m === "</sheets>" ? `</sheets><definedNames><definedName name="Bad">SUM()</definedName></definedNames>` : `${m}<definedName name="Bad">SUM()</definedName>`)))],
  ];
  for (const [what, out] of places) {
    assert.match(saveProblem(base, out) ?? "", /has a formula Excel can't read \(SUM takes 1 or more values between its brackets; this has 0\.\)/, what);
    assert.equal(saveProblem(out, out), null, `${what}: the opened file's own is let through`);
  }
  // a table's column formula, in an Excel-made file
  const tables = unzipSync(fixture("excel-tables.xlsx")) as Files;
  const col = patched(tables, "xl/tables/table1.xml", (x) => x.replace(/<calculatedColumnFormula>[^<]*/, "<calculatedColumnFormula>ROUND(1)"));
  assert.match(saveProblem(tables, col) ?? "", /xl\/tables\/table1\.xml has a formula Excel can't read \(ROUND takes 2 values/);

  // the opened file's own, read and saved after an edit that moves it: still the file's, let through; one more isn't
  const own = patched(base, sheet, (x) => x.replace(/<c r="B1"([^>]*)>(?:<v>[^<]*<\/v>)?<\/c>|<c r="B1"([^>]*)\/>/, `<c r="B1"><f>SUM()</f><v>0</v></c>`));
  const { book } = await readXlsx(zipSync(own));
  assert.equal(at(book, "B1")?.f, "SUM()");
  const moved = ops.insertRows(book, 0, 0, 1);
  assert.ok((await writeXlsx(moved)).length > 0, "the opened file's own formula doesn't stop a save");
  const more = { ...moved, sheets: [fromRows(moved, 0, [[{ f: "ROUND(1)" }]], { r: 5, c: 0 }).sheets[0]] };
  await assert.rejects(writeXlsx(recalc(more)), /can't read \(ROUND takes 2 values/);
});

test("Codex round 18: a name a LET or LAMBDA binds is its own, never the built-in it's spelt like", () => {
  for (const ok of [
    "LET(FILTER,LAMBDA(x,x),FILTER(42))", "LET(SUM,LAMBDA(a,b,c,a+b+c),SUM(1,2,3))", "LAMBDA(IF,IF(1))(LAMBDA(x,x))",
    "LET(f,LAMBDA(x,x),f(1,2,3))", "LET(ROUND,5,ROUND)", "LAMBDA(x,[INDEX],INDEX(1,2,3,4,5))(1)", "LET(a,1,AGGREGATE,LAMBDA(x,x),AGGREGATE(a))",
  ]) {
    assert.equal(formulaProblem(ok), null, ok);
    assert.equal(formulaLimits(toExcel(ok)), null, `${ok}, as the file writes it`);
  }
  // …and only inside its scope: a LET name's own value, a LAMBDA's parameters outside its body, a built-in after the LET
  assert.match(formulaProblem("LET(FILTER,FILTER(1),FILTER)")!, /^FILTER takes 2 to 3 values/);
  assert.match(formulaProblem("LAMBDA(ROUND,1)(2)+ROUND(1)")!, /^ROUND takes 2 values/);
  assert.match(formulaProblem("LET(x,1,x)+AGGREGATE(9,6)")!, /^AGGREGATE takes 3 or more values/);
  assert.match(formulaLimits(toExcel("LET(x,1,x)+AGGREGATE(9,6)"))!, /^AGGREGATE takes 3 or more values/);
});

test("Codex round 18: the 8,192 characters are the formula as Excel shows it, not as the file stores it", async () => {
  const f = `LAMBDA(a,${Array.from({ length: 1100 }, () => "a").join("+")})(1)`;
  assert.ok(f.length > 2200 && f.length < 2300, `${f.length}`);
  const file = toExcel(f);
  assert.ok(file.length > 8192, `written ${file.length}`);
  assert.equal(formulaProblem(f), null);
  assert.equal(formulaLimits(file), null);
  const b = recalc(fromRows(newBook(["S"]), 0, [[{ f }]]));
  const back = (await readXlsx(await writeXlsx(b))).book;
  assert.equal(at(back, "A1")?.f, f);
  // one that's too long as Excel shows it still is
  const long = `LAMBDA(a,${Array.from({ length: 4100 }, () => "a").join("+")})(1)`;
  assert.match(formulaProblem(long)!, /8,192/);
  assert.match(formulaLimits(toExcel(long))!, /8,192/);
});

/** A seeded run of numbers (mulberry32), so a failing formula can be made again. */
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
test("valid formulas are never refused: random formulas from the engine's grammar, LET and LAMBDA shadowing built-ins, long LAMBDA bodies", () => {
  const N = Number(process.env.SHEET_LIMITS ?? 3000);
  const fns = helpNames().filter((n) => !["LET", "LAMBDA"].includes(n.toUpperCase()) && arityOf(n));
  const shadows = ["FILTER", "SUM", "IF", "INDEX", "ROUND", "AGGREGATE", "MAP", "NOW", "PI", "LEN", "TAKE", "CHOOSE"];
  const plain = ["x", "y", "total", "rate", "acc", "val_2", "n"];
  let refused: string[] = [], made = 0, longest = 0;
  for (let seed = 1; seed <= N; seed++) {
    const r = rng(seed), pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
    const expr = (depth: number, scope: string[]): string => {
      const roll = r();
      if (depth > 5 || roll < 0.3) {
        const leaf = r();
        if (scope.length && leaf < 0.4) return pick(scope);
        return leaf < 0.6 ? String(Math.floor(r() * 100)) : leaf < 0.75 ? `"t${Math.floor(r() * 9)}"` : leaf < 0.9 ? `${pick(["A", "B", "C", "AA"])}${1 + Math.floor(r() * 99)}` : pick(["TRUE", "FALSE"]);
      }
      if (roll < 0.45) return `${expr(depth + 1, scope)}${pick(["+", "-", "*", "/", "&", "<", ">=", "="])}${expr(depth + 1, scope)}`;
      if (roll < 0.6) {
        // a LET: names a built-in's spelling half the time, each value reading the names before it
        const k = 1 + Math.floor(r() * 3), parts: string[] = [], inner = [...scope];
        for (let i = 0; i < k; i++) {
          const nm = r() < 0.5 ? pick(shadows) : pick(plain);
          const lam = r() < 0.5;
          parts.push(nm, lam ? lambda(depth + 1, inner) : expr(depth + 1, inner));
          inner.push(nm);
        }
        // the body calls a bound name with any number of values, as a LAMBDA's caller may
        const callee = pick(inner.slice(scope.length));
        const call = `${callee}(${Array.from({ length: Math.floor(r() * 4) }, () => expr(depth + 2, inner)).join(",")})`;
        return `LET(${parts.join(",")},${r() < 0.6 ? call : expr(depth + 1, inner)})`;
      }
      if (roll < 0.7) return `${lambda(depth + 1, scope)}(${Array.from({ length: 1 + Math.floor(r() * 3) }, () => expr(depth + 1, scope)).join(",")})`;
      // a built-in with as many values as it takes
      // (a count its shape takes: COUNTIFS' criteria two at a time, LET's names and values, SWITCH's default…)
      const fn = pick(fns), [lo, hi] = arityOf(fn)!, ok = Array.from({ length: Math.min(hi, lo + 5) - lo + 1 }, (_, i) => lo + i).filter((k) => takes(fn, k)), n = pick(ok);
      return `${fn}(${Array.from({ length: n }, () => expr(depth + 1, scope)).join(",")})`;
    };
    const lambda = (depth: number, scope: string[]): string => {
      const k = 1 + Math.floor(r() * 3), params: string[] = [];
      for (let i = 0; i < k; i++) { const nm = r() < 0.5 ? pick(shadows) : pick(plain); if (!params.includes(nm)) params.push(nm); }
      const inner = [...scope, ...params], long = r() < 0.1;
      // a long body: hundreds of uses of its parameters (each _xlpm. in the file)
      const body = long ? Array.from({ length: 150 + Math.floor(r() * 700) }, () => pick(params)).join("+") : expr(depth + 1, inner);
      return `LAMBDA(${params.map((p, i) => (i > 0 && r() < 0.2 ? `[${p}]` : p)).join(",")},${body})`;
    };
    const f = expr(0, []);
    if (f.length > 8192) continue;
    made++; longest = Math.max(longest, toExcel(f).length);
    if (!parse(f).ast) { refused.push(`(seed ${seed}) not read: ${f.slice(0, 200)}`); continue; }
    const why = formulaProblem(f) ?? formulaLimits(toExcel(f));
    if (why) refused.push(`(seed ${seed}) ${why}: ${f.slice(0, 300)}`);
  }
  assert.deepEqual(refused.slice(0, 10), [], `${refused.length} of ${made} valid formulas refused`);
  assert.ok(made > N * 0.85 && longest > 8192, `${made} formulas, the longest written ${longest} characters`);
});

test("Codex round 19: a count is checked against the function's shape, every count it takes let through and no other", () => {
  assert.equal(formulaProblem('COUNTIFS(A1:A3,">0",B1:B3)'), "COUNTIFS takes 2, 4, 6 or more values between its brackets; this has 3.");
  for (const bad of ['COUNTIFS(A1:A3,">0",B1:B3)', "SUMIFS(C1:C3,A1:A3,1,B1:B3)", "AVERAGEIFS(C1:C3,A1:A3)", "MAXIFS(C1:C3,A1:A3,1,B1:B3)", "MINIFS(C1:C3,A1:A3,1,B1:B3)", "IFS(A1,1,A2)", "LET(x,1,y,2)", "SWITCH(A1,1)"])
    assert.ok(formulaProblem(bad), bad);
  for (const ok of ['COUNTIFS(A1:A3,">0",B1:B3,"<5")', "SUMIFS(C1:C3,A1:A3,1)", "SUMIFS(C1:C3,A1:A3,1,B1:B3,2)", "IFS(A1,1,A2,2)", "LET(x,1,y,2,x+y)", "SWITCH(A1,1,\"a\")", "SWITCH(A1,1,\"a\",\"z\")", "SWITCH(A1,1,\"a\",2,\"b\")", "SWITCH(A1,1,\"a\",2,\"b\",\"z\")", "SORTBY(A1:A3,B1:B3,1,C1:C3)", "XLOOKUP(1,A1:A3,B1:B3,0)", "CHOOSE(2,1,2,3)", "HSTACK(1,2,3,4,5)", "LAMBDA(a,b,c,a+b+c)(1,2,3)"])
    assert.equal(formulaProblem(ok), null, ok);
  // every function the engine knows, 0 to 14 values and 253 to 256: refused exactly when its shape doesn't take that
  // many (as typed and as written), its message naming what it takes
  const wrong: string[] = [];
  for (const fn of helpNames()) {
    if (/^(TRUE|FALSE)$/.test(fn)) continue; // (TRUE() and FALSE() read as functions only with nothing between)
    for (const n of [...Array.from({ length: 15 }, (_, i) => i), 253, 254, 255, 256]) {
      const f = `${fn}(${Array.from({ length: n }, () => "1").join(",")})`, says = formulaProblem(f), file = formulaLimits(toExcel(f));
      if (!!says !== !takes(fn, n) || !!file !== !takes(fn, n)) wrong.push(`${f.slice(0, 40)}: takes ${takes(fn, n)}, typed ${says}, written ${file}`);
    }
  }
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} wrong`);
});

test("Codex round 19: a LET's own AGGREGATE or SUBTOTAL, bound to a LAMBDA, is no nested total", () => {
  let b = ops.setInputs(newBook(["S"]), 0, [
    { r: 0, c: 0, text: "1" }, { r: 1, c: 0, text: "=LET(AGGREGATE,LAMBDA(x,x*2),AGGREGATE(5))" }, { r: 2, c: 0, text: "=LET(SUBTOTAL,LAMBDA(x,x+1),SUBTOTAL(2))" },
    { r: 3, c: 0, text: "=AGGREGATE(9,6,A1)" }, { r: 4, c: 0, text: '=LEN("SUBTOTAL(x)")' },
  ]);
  b = recalc(b);
  assert.deepEqual([1, 2, 3, 4].map((r) => getCell(b.sheets[0], r, 0)?.v), [10, 3, 1, 11]);
  // SUBTOTAL leaves out A4 (a call of the built-in) and nothing else; AGGREGATE's options 0 to 3 the same
  assert.equal(evaluate(b, 0, "SUBTOTAL(9,A1:A5)"), 1 + 10 + 3 + 11);
  assert.equal(evaluate(b, 0, "AGGREGATE(9,0,A1:A5)"), 1 + 10 + 3 + 11);
  assert.equal(evaluate(b, 0, "AGGREGATE(9,4,A1:A5)"), 1 + 10 + 3 + 1 + 11);
});

test("Codex round 19: every file prefix comes off before the 8,192 characters are counted, for functions the engine doesn't know too", () => {
  const typed = Array.from({ length: 300 }, () => 'REGEXREPLACE("a","b","c")').join("&"), file = Array.from({ length: 300 }, () => '_xlfn.REGEXREPLACE("a","b","c")').join("&");
  assert.ok(typed.length < 8192 && file.length > 8192, `${typed.length} typed, ${file.length} written`);
  assert.equal(formulaLimits(file), null);
  assert.equal(formulaLimits(`_xlfn.LET(_xlpm.a,1,${file.replace(/"a"/g, "_xlpm.a")})`), null);
  const over = Array.from({ length: 330 }, () => '_xlfn.REGEXREPLACE("a","b","c")').join("&");
  assert.match(formulaLimits(over)!, /8,192/);
});

test("Codex round 20: the 8,192 characters count an optional LAMBDA parameter as Excel shows it, [x], at the boundary", () => {
  /** A LAMBDA of 200 optional parameters (each _xlop.v_n written, [v_n] shown) exactly `n` characters long as shown. */
  const lambda = (n: number) => {
    const head = `LAMBDA(${Array.from({ length: 200 }, (_, i) => `[v_${i}]`).join(",")},`, need = n - head.length - 1;
    const body = need % 2 ? "1" + "+1".repeat((need - 1) / 2) : "11" + "+1".repeat((need - 2) / 2);
    return `${head}${body})`;
  };
  const at = lambda(8192), past = lambda(8193);
  assert.deepEqual([at.length, past.length], [8192, 8193]);
  assert.ok(toExcel(past).includes("_xlop.v_0") && toExcel(past).length > 8900, `${toExcel(past).length}`);
  assert.equal(formulaProblem(at), null);
  assert.equal(formulaLimits(toExcel(at)), null, "8,192 as shown: let through as written");
  assert.match(formulaProblem(past)!, /8,192/);
  assert.match(formulaLimits(toExcel(past))!, /8,192/, "8,193 as shown: refused as written too (it was let through, 400 characters short)");
  // the other prefixes Excel shows otherwise: implicit intersection _xlfn.SINGLE(A1) is @A1, a spill reference
  // _xlfn.ANCHORARRAY(A1) is A1#, a user function's _xludf. comes off
  for (const [one, shows] of [["_xlfn.SINGLE(A1)", "@A1"], ["_xlfn.ANCHORARRAY(A1)", "A1#"], ["_xludf.MYFN(1)", "MYFN(1)"]] as const) {
    const n = Math.floor(8192 / (shows.length + 1)), file = Array.from({ length: n }, () => one).join("+");
    assert.ok(file.length > 8192, `${one}: written ${file.length}`);
    assert.equal(formulaLimits(file), null, `${one} counted as ${shows}`);
    assert.match(formulaLimits(Array.from({ length: n + 10 }, () => one).join("+"))!, /8,192/);
  }
});
