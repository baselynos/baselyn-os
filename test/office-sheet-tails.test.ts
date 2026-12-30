// Review round 9, class B: one representation for a block with an implicit tail (src/office/sheet/tail.ts). A whole
// column is read only as far as its sheet holds anything; what lies past is runs (blanks, or what an operator made of
// them), counted at once. The proof is differential: on a sheet of 2,000 rows by 50 columns, where whole columns are
// cheap to lay out, random formulas over whole and partial columns of different lengths, on two sheets, are worked out
// twice: every block clipped to its sheet's data (the runs doing the work), and every block read whole. The answers must
// be the same, block for block.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newBook, sheetSizeForTests, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { engineKnobs, evaluateWhole } from "../src/office/sheet/engine.ts";
import { BLANKS_FOR_LIBRARY, ROWS_FOR_LIBRARY, asRows, libFunction } from "../src/office/sheet/functions.ts";

const ROWS = 2000, COLS = 50, CASES = Number(process.env.SHEET_TAILS ?? 5000);
/** A small seeded generator (mulberry32). */
function rng(seed: number) { return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function book(): Book {
  // S: A holds 12 rows (numbers, text, a blank, TRUE), B 8, C 20, D 3, E 25 numbers, F rows 3–11; T: A 30 rows, B rows 5–9, C 12
  // numbers, D 12 numbers and #DIV/0! in row 28 (T ends further down than S)
  const s = [
    ...[1, 2, "x", 0, null, 5, "y", 3, "", 7, true, 4].map((v, r) => ({ r, c: 0, v })),
    ...[3, null, 1, "x", 2, 2, 0, 9].map((v, r) => ({ r, c: 1, v })),
    ...Array.from({ length: 20 }, (_, r) => ({ r, c: 2, v: r % 3 === 0 ? "x" : r })),
    ...[1, 1, 1].map((v, r) => ({ r, c: 3, v })),
    ...Array.from({ length: 25 }, (_, r) => ({ r, c: 4, v: (r * 3) % 11 })), ...[4, 9, 1, 7, 7, 2, 8, 3, 5].map((v, r) => ({ r: r + 2, c: 5, v })), // E, F: numbers only
  ];
  const t = [...Array.from({ length: 30 }, (_, r) => ({ r, c: 0, v: (r * 7) % 5 })), ...[4, "x", 6, 7, 8].map((v, i) => ({ r: 4 + i, c: 1, v })), ...Array.from({ length: 12 }, (_, r) => ({ r, c: 2, v: r * r - 3 })),
    ...Array.from({ length: 12 }, (_, r) => ({ r, c: 3, v: (r * 5) % 7 })), { r: 27, c: 3, v: "=1/0" }]; // D: numbers, and an error past where S ends
  const text = (v: unknown) => (v === null ? "" : v === true ? "TRUE" : typeof v === "string" ? (v === "" ? "=\"\"" : v.startsWith("=") ? v : `'${v}`) : String(v));
  let b = ops.setInputs(newBook(["S", "T"]), 0, s.map((x) => ({ r: x.r, c: x.c, text: text(x.v) })));
  b = ops.setInputs(b, 1, t.map((x) => ({ r: x.r, c: x.c, text: text(x.v) })));
  return b;
}

/** Functions of lists of values (the library's, and our own). */
const LISTS = ["MEDIAN", "MODE", "MODE.SNGL", "GEOMEAN", "HARMEAN", "KURT", "SKEW", "SKEW.P", "DEVSQ", "AVEDEV", "STDEV", "STDEV.S", "STDEV.P", "STDEVA", "STDEVPA", "VAR",
  "VAR.P", "VARA", "VARPA", "MINA", "MAXA", "AVERAGEA", "PRODUCT", "GCD", "LCM", "MULTINOMIAL", "CONCAT", "IMSUM", "IMPRODUCT", "SUMSQ", "COUNTA", "NPV", "IRR", "XOR"];
/** A random formula: blocks through operators, IF, IFERROR, IFNA, CHOOSE, lifted functions, TAKE, DROP, INDEX, summed or
 *  counted or looked up by the functions that walk a block (the …IFS, SUMPRODUCT, COUNT, the lookups…). */
function formula(rand: () => number): string {
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const col = () => pick(["A:A", "B:B", "C:C", "D:D", "T!A:A", "T!B:B", "A1:A30", "B1:B2000", "C5:C1999", "A1:A1500", "T!A1:A1999", "B2:B2000", "A1:A12", "D1:D2000",
    "E:E", "F:F", "E1:E40", "F2:F2000", "T!C:C", "T!C1:C1999", "E:E", "F:F", "T!C:C"]);
  const num = () => pick(["E:E", "F:F", "E1:E40", "F2:F2000", "T!C:C", "T!C1:C1999", "T!A:A", "D:D", "E2:E2000", "F:F*2", "(E:E-1)", "IF(F:F>3,F:F)", "T!D:D", "T!D1:D2000", "A:A", "C:C"]);
  const scalar = () => pick(["0", "1", "2", "5", "\"x\"", "\"\"", "TRUE", "-1"]);
  const crit = () => pick(["\"\"", "\"=\"", "\"<>\"", "\"*\"", "1", "\">0\"", "\"x\"", "\"<>x\"", "\"<3\"", "TRUE"]);
  const arr = (d: number): string => {
    if (d <= 0) return col();
    const a = () => arr(d - 1), v = () => (rand() < 0.6 ? arr(d - 1) : scalar());
    switch (Math.floor(rand() * 13)) {
      case 0: case 1: return `(${a()}${pick(["+", "-", "*", "&", "=", "<>", ">"])}${v()})`;
      case 2: return `IF(${a()}${pick(["=", "<>", ">"])}${scalar()},${v()},${v()})`;
      case 3: return `IFERROR(${a()},${scalar()})`;
      case 4: return `IFNA(${a()},${scalar()})`;
      case 5: return `CHOOSE(IF(${a()}="",2,1),${v()},${v()})`;
      case 6: return `-${a()}`;
      case 7: return `ISBLANK(${col()})`;
      case 8: return `LEN(${a()})`;
      case 9: return `TAKE(${a()},${pick(["1", "5", "-3", "40", "1999", "-1500", "2000"])})`;
      case 10: return `DROP(${a()},${pick(["1", "5", "-3", "40", "1990", "-1500"])})`;
      case 11: return `INDEX(${a()},0,1)`;
      default: return col();
    }
  };
  const A = () => arr(Math.floor(rand() * 3));
  switch (Math.floor(rand() * 42)) {
    case 0: return `SUM(${A()})`;
    case 1: return `SUMPRODUCT(${A()})`;
    case 2: return `SUMPRODUCT(${A()},${A()})`;
    case 3: return `COUNT(${A()})`;
    case 4: return `COUNTA(${A()})`;
    case 5: return `MAX(${A()})`;
    case 6: return `MIN(${A()})`;
    case 7: return `AVERAGE(${A()})`;
    case 8: return `AND(${A()})`;
    case 9: return `OR(${A()})`;
    case 10: return `SUMSQ(${A()})`;
    case 11: return `ROWS(${A()})`;
    case 12: return `COUNTIF(${pick([col(), "A:C", "A1:C40", "T!A:B"])},${crit()})`;
    case 13: return `COUNTIFS(${col()},${crit()},${col()},${crit()})`;
    case 14: return `SUMIF(${col()},${crit()},${col()})`;
    case 15: return `SUMIFS(${col()},${col()},${crit()},${col()},${crit()})`;
    case 16: return `AVERAGEIF(${col()},${crit()},${col()})`;
    case 17: return `${pick(["MAXIFS", "MINIFS", "AVERAGEIFS"])}(${col()},${col()},${crit()})`;
    case 18: return `COUNTBLANK(${pick([col(), "A:C", "T!A:B"])})`;
    case 19: return `XMATCH(${scalar()},${A()}${pick(["", ",0,-1", ",-1", ",1"])})`;
    case 20: return `XLOOKUP(${scalar()},${A()},${A()},"nf"${pick(["", ",0,-1", ",-1", ",1"])})`;
    case 21: return `INDEX(${A()},${pick(["1", "2", "13", "40", "1999", "2000", "2001"])})`;
    case 22: return `TAKE(${A()},${pick(["3", "-4", "25"])})`;
    case 23: return `XMATCH(Z1,${A()}${pick(["", ",0,-1"])})`; // (an empty cell: the first blank, or the last)
    case 24: return `MATCH(${scalar()},${A()}${pick(["", ",0", ",1", ",-1"])})`;
    case 25: return `LOOKUP(${scalar()},${A()}${pick(["", `,${A()}`])})`;
    case 26: return `${pick(["VLOOKUP", "HLOOKUP"])}(${scalar()},${pick(["A:B", "A1:C40", "T!A:B", "A:D", "1:3"])},2,${pick(["0", "1"])})`;
    case 27: { const N = () => (rand() < 0.5 ? num() : A()); return `${pick(LISTS)}(${N()}${pick(["", `,${N()}`, ",2"])})`; }
    case 28: return `${pick(["LARGE", "SMALL", "PERCENTILE", "QUARTILE.INC", "PERCENTRANK", "TRIMMEAN"])}(${rand() < 0.5 ? num() : A()},${pick(["1", "2", "0.5", "0.25"])})`;
    case 29: return `${pick(["RANK", "RANK.AVG", "RANK.EQ"])}(${pick(["1", "2", "0"])},${A()}${pick(["", ",1"])})`;
    case 30: { const N = () => (rand() < 0.7 ? num() : A()); return `${pick(["CORREL", "PEARSON", "RSQ", "SLOPE", "INTERCEPT", "STEYX", "COVAR", "COVARIANCE.S", "COVARIANCE.P", "SUMX2MY2", "SUMX2PY2", "SUMXMY2", "F.TEST", "CHISQ.TEST"])}(${N()},${N()})`; }
    case 31: { const N = () => (rand() < 0.7 ? num() : A()); return `${pick(["NPV(0.1,", "FORECAST(1,", "Z.TEST(", "PROB(", "T.TEST(", "AGGREGATE(12,6,", "AGGREGATE(14,6,", "AGGREGATE(1,6,"])}${N()},${N()}${pick(["", ",1", ",2,1", ",2,2"])})`; }
    case 32: return `TEXTJOIN(${pick(['","', '""'])},${pick(["TRUE", "FALSE"])},${A()}${pick(["", `,${A()}`])})`;
    case 33: return `${pick(["SORT", "UNIQUE", "TOCOL", "TRANSPOSE", "FREQUENCY", "VSTACK", "HSTACK", "CHOOSEROWS", "EXPAND", "TOROW", "MODE.MULT"])}(${A()}${pick(["", ",1", ",2", `,${A()}`])})`;
    case 34: return `FILTER(${A()},${A()}${pick(["", ",\"none\""])})`;
    case 35: return `MMULT(TRANSPOSE(${A()}),${A()})`;
    case 36: return `${pick(["SUBTOTAL(9,", "SUBTOTAL(2,", "SUBTOTAL(3,", "AGGREGATE(9,6,", "AGGREGATE(14,6,"])}${col()}${pick(["", ",2"])})`;
    case 37: return `${pick(["SUMPRODUCT", "SUM", "COUNT"])}(${pick(["LARGE", "SMALL"])}(${A()},{1,2,3}))`;
    // one place taken out of a block, which may lie in its runs (review round 10)
    case 38: return `${pick(["TAKE", "DROP", "INDEX"])}(${rand() < 0.75 ? arr(1 + Math.floor(rand() * 2)) : A()},${pick(["-1", "1", "1999", "2000", "1500", "-1999", "-1", "2000"])})${pick(["", "", "", "+0", "&\"\"", "*2"])}`;
    case 39: return `${pick(["N", "ISBLANK", "ISNUMBER", "LEN", "IFERROR"])}(TAKE(${A()},${pick(["-1", "1"])})${rand() < 0.3 ? ",9" : ""})`;
    default: return A();
  }
}
/** Two answers the same: numbers to 12 significant digits (the order a sum is added in differs), everything else exactly. */
function same(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b || Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  return a === b;
}

test("B: whole and partial columns of different lengths give the same answers clipped to their data (runs) as read whole", () => {
  const was = engineKnobs.clipOver;
  sheetSizeForTests(ROWS, COLS);
  try {
    const b = book(), rand = rng(9090), bad: string[] = [];
    for (let i = 0; i < CASES && bad.length < 10; i++) {
      const f = formula(rand);
      engineKnobs.clipOver = 0; // every block read only as far as its sheet holds anything: what's past is runs
      const tailed = evaluateWhole(b, 0, f, 30, 10);
      engineKnobs.clipOver = Infinity; // every block read whole
      const whole = evaluateWhole(b, 0, f, 30, 10);
      if (!same(tailed, whole)) bad.push(`=${f}: clipped ${JSON.stringify(tailed).slice(0, 160)}, whole ${JSON.stringify(whole).slice(0, 160)}`);
    }
    assert.deepEqual(bad, []);
  } finally {
    sheetSizeForTests(1_048_576, 16_384);
    engineKnobs.clipOver = was;
  }
});

// The library reads a long column a row at a time (its time grows with the square of the length: a whole column takes
// minutes), so the functions that read every array as a list in reading order get each as one row (functions.ts
// ROW_LIST, ROW_VECTOR). Black-box: every one of them, given random blocks of every shape, answers the same both ways.
test("B: the library's list functions answer the same given a block as one row in reading order", () => {
  const rand = rng(4242), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const val = () => pick([1, 2, 3, 0, -1, 2.5, 7, 10, "x", "3", true, false, null, "", 4, 5, 6, 0.25, 12]);
  const blockOf = (h: number, w: number) => Array.from({ length: h }, () => Array.from({ length: w }, () => val()));
  const nums = (h: number, w: number) => Array.from({ length: h }, () => Array.from({ length: w }, () => pick([1, 2, 3, 0, -1, 2.5, 7, 10, 4, 5, 6, 0.25, 12])));
  const shape = () => pick([[1, 1], [2, 1], [3, 1], [5, 1], [8, 1], [2, 2], [3, 2], [4, 3], [6, 2], [1, 4]] as const);
  const show = (v: unknown) => { try { return JSON.stringify(v, (_, x) => (x instanceof Error ? `!${x.message}` : typeof x === "number" && !Number.isFinite(x) ? String(x) : x)); } catch { return "?"; } };
  const run = (fn: (...a: any[]) => any, args: unknown[]) => { try { return show(fn(...structuredClone(args))); } catch (e) { return `THROW ${String(e)}`; } };
  // each list function's arguments: A and B blocks (B as many values as A, in its own shape), the rest single values
  const templates: Record<string, string[]> = {
    pair: ["A,B"], forecast: ["3,A,B", "0,A,B"], prob: ["A,P", "A,P,2", "A,P,1,5"], ttest: ["A,B,2,1", "A,B,1,2", "A,B,2,3"], ztest: ["A,4", "A,2,1.5"],
    npv: ["0.1,A", "0.05,A,B", "-0.2,A"], one: ["A", "A,B", "A,7"], rank: ["4,A", "2,A,1", "10,A,0"], fvs: ["1,A", "100,A"], join: [",,TRUE,A,B", "-,FALSE,A"],
  };
  const tmpl = (n: string) => (/^(CORREL|PEARSON|RSQ|SLOPE|INTERCEPT|STEYX|COVAR|COVARIANCE\.[PS]|SUMX2MY2|SUMX2PY2|SUMXMY2|F\.TEST|FTEST)$/.test(n) ? templates.pair
    : /^FORECAST/.test(n) ? templates.forecast : n === "PROB" ? templates.prob : /^T\.?TEST$/.test(n) ? templates.ttest : /^Z\.?TEST$/.test(n) ? templates.ztest
    : n === "NPV" ? templates.npv : /^RANK/.test(n) ? templates.rank : n === "FVSCHEDULE" ? templates.fvs : n === "TEXTJOIN" ? templates.join : templates.one);
  const { list, vector } = ROWS_FOR_LIBRARY, bad: string[] = [];
  for (const name of list) {
    const fn = libFunction(name);
    if (!fn) continue; // (worked out natively: never reaches the library)
    for (let i = 0; i < 60; i++) for (const t of tmpl(name)) {
      const [h, w] = shape(), numeric = /^(CORREL|PEARSON|RSQ|SLOPE|INTERCEPT|STEYX|COVAR|COVARIANCE|FORECAST|SUMX|F\.?TEST|T\.?TEST|PROB)/.test(name) && rand() < 0.7;
      const A = numeric ? nums(h, w) : blockOf(h, w), n = h * w, [bh, bw] = pick([[h, w], [n, 1], [1, n]] as const), B = numeric ? nums(bh, bw) : blockOf(bh, bw);
      const P = Array.from({ length: bh }, () => Array.from({ length: bw }, () => 1 / n));
      const args = t.split(/,(?=[^,]|$)/).map((x) => (x === "A" ? A : x === "B" ? B : x === "P" ? P : x === "TRUE" ? true : x === "FALSE" ? false : x === "," ? "," : x === "-" ? "-" : Number(x)));
      const was = run(fn, args), now = run(fn, asRows(name, args));
      if (was !== now && !bad.some((x) => x.startsWith(`${name}(`))) bad.push(`${name}(${t}) on ${show(A)} / ${show(B)}: ${was} as given, ${now} as rows`);
    }
  }
  for (const [name, at] of Object.entries(vector)) {
    const fn = libFunction(name)!;
    for (let i = 0; i < 300; i++) {
      const n = 1 + Math.floor(rand() * 8), col = Array.from({ length: n }, () => [val()]), other = Array.from({ length: n }, () => [val()]);
      const args = name === "MATCH" ? [val(), col, pick([0, 1, -1])] : rand() < 0.5 ? [val(), col] : [val(), col, other];
      const was = run(fn, args), now = run(fn, asRows(name, args));
      if (was !== now && !bad.some((x) => x.startsWith(`${name} at`))) bad.push(`${name} at ${at} on ${show(args)}: ${was} as given, ${now} as rows`);
    }
  }
  assert.deepEqual(bad, []);
});

// A block of cells reaches the library only as far as its sheet holds anything for the functions in LIB_HELD (and
// TEXTJOIN ignoring empty values): black-box, the library answers the same for each with blank rows or columns after a
// block's values (every other function gets the block laid out in full, or Excel's own reading of blanks first).
test("B: the library answers the same with blank rows or columns after a block for the functions given the part held", () => {
  const rand = rng(777), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const val = () => pick([1, 2, 3, 0, -1, 2.5, 7, 10, "x", "3", true, false, null, "", 4, 5, 6, 0.25, 12, "a"]);
  const num = () => pick([1, 2, 3, 0, 2.5, 7, 10, 4, 5, 6, 12]);
  const blk = (h: number, w: number, f: () => unknown) => Array.from({ length: h }, () => Array.from({ length: w }, f));
  const show = (v: unknown) => { try { return JSON.stringify(v, (_, x) => (x instanceof Error ? `!${x.message}` : typeof x === "number" && !Number.isFinite(x) ? String(x) : x)); } catch { return "?"; } };
  const run = (fn: (...a: any[]) => any, args: unknown[]) => { try { return show(fn(...structuredClone(args))); } catch (e) { return `THROW ${String(e)}`; } };
  const templates: Record<string, string[]> = { AGGREGATE: ["9,6,A", "14,6,A,2", "4,0,A", "1,5,A", "12,6,A"], TEXTJOIN: [",,1,A", ",,1,A,B", "-,1,A"] };
  const bad: string[] = [];
  for (const name of [...BLANKS_FOR_LIBRARY.held, "TEXTJOIN"]) {
    const fn = libFunction(name);
    assert.ok(fn, `${name} is the library's`);
    for (let i = 0; i < 300; i++) for (const t of templates[name] ?? ["A", "A,B"]) {
      const h = 1 + Math.floor(rand() * 5), w = 1 + Math.floor(rand() * 3), f = rand() < 0.5 ? num : val, A = blk(h, w, f), B = blk(1 + Math.floor(rand() * 3), 1, f);
      const down = rand() < 0.5, k = 1 + Math.floor(rand() * 4);
      const pad = (m: unknown[][]) => (down ? [...m, ...Array.from({ length: k }, () => m[0].map(() => null))] : m.map((r) => [...r, ...Array.from({ length: k }, () => null)]));
      const args = (padded: boolean) => t.split(/,(?=[^,]|$)/).map((x) => (x === "A" ? (padded ? pad(A) : A) : x === "B" ? (padded ? pad(B) : B) : x === "," || x === "-" ? x : Number(x)));
      const was = run(fn!, args(false)), now = run(fn!, args(true));
      if (was !== now && !bad.some((x) => x.startsWith(`${name}(`))) bad.push(`${name}(${t}) on ${show(A)} / ${show(B)}, ${k} blank ${down ? "rows" : "columns"} after: ${was}, then ${now}`);
    }
  }
  assert.deepEqual(bad, []);
});
