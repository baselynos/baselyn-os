// The Analysis ToolPak's money functions (statistics round): the ones the library got wrong or didn't have (#NAME?),
// written here (src/office/sheet/money.ts) and held to Excel's own answers (its re-save of the function oracle's
// workbook, test/office-sheet-fn-oracle.ts, "money: …" cases). Each case failed before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";

const at = (b: Book, a: string) => { const p = parseA1(a)!; return getCell(b.sheets[0], p.r, p.c)?.v; };
const calc = (formulas: string[]): unknown[] => {
  const b = ops.setInputs(newBook(["S"]), 0, formulas.map((f, i) => ({ r: i, c: 0, text: "=" + f })));
  return formulas.map((_, i) => at(b, `A${i + 1}`));
};
const same = (v: unknown, want: number | string, tol: number) =>
  typeof want === "number" ? typeof v === "number" && Math.abs(v - want) <= tol * Math.max(1, Math.abs(want)) : (v instanceof Error ? v.message : v) === want;

function check(cases: [string, number | string][], tol = 1e-9) {
  const got = calc(cases.map((c) => c[0])), bad: string[] = [];
  cases.forEach(([f, want], i) => { if (!same(got[i], want, tol)) bad.push(`=${f} → ${got[i] instanceof Error ? (got[i] as Error).message : got[i]}, Excel ${want}`); });
  assert.deepEqual(bad, []);
}

test("accrued interest: ACCRINT on every basis and calc_method, ACCRINTM (was 0, #VALUE! or #NAME?)", () => check([
  ["ACCRINT(45000,45100,45200,0.05,1000,2)", 27.22222222222222], ["ACCRINT(45000,45100,45200,0.05,1000,2,1)", 27.472527472527474],
  ["ACCRINT(44000,45100,45200,0.05,1000,4,1)", 164.2663043478261], ["ACCRINT(44000,45100,45200,0.05,1000,4,2)", 164.30555555555554],
  ["ACCRINT(44000,45100,45200,0.05,1000,4,0,FALSE)", 26.805555555555554], ["ACCRINT(45000,45100,45306,0.05,1000,2,1,FALSE)", 42.032967032967036],
  ["ACCRINT(45000,45100,45283,0.05,1000,2,1)", 38.87362637362637], ["ACCRINT(44985,45016,45351,0.07,500,1,0)", 35], ["ACCRINT(45000,44000,45200,0.05,1000,2,1)", 27.393712844532516],
  ["ACCRINT(1,45100,45200,0.05,1000,2)", 0], ["ACCRINT(45000,45100,45000,0.05,1000,2)", "#NUM!"], ["ACCRINT(45000,45100,45200,0.05,1000,3)", "#NUM!"],
  ["ACCRINTM(45000,46000,0.05,1000,1)", 136.86131386861317], ["ACCRINTM(44985,45351,0.05,1000,4)", 50.138888888888886], ["ACCRINTM(45000,45000,0.05,1000)", 0],
]));

test("coupon dates and days: COUPPCD, COUPNCD, COUPNUM, COUPDAYBS, COUPDAYSNC, COUPDAYS (were #NAME?)", () => check([
  ["COUPPCD(45000,46022,2)", 44926], ["COUPNCD(45000,46022,2)", 45107], ["COUPPCD(45000,46000,2)", 44904], ["COUPNCD(44985,45351,4,0)", 45077], ["COUPNUM(45000,46022,2)", 6],
  ["COUPNUM(45016,46022,4)", 11], ["COUPDAYBS(45000,46022,2,0)", 75], ["COUPDAYBS(45000,46022,2,1)", 74], ["COUPDAYSNC(44985,45823,4,0)", 17], ["COUPDAYSNC(45000,46022,2,1)", 107],
  ["COUPDAYS(45000,46022,2,1)", 181], ["COUPPCD(1,46022,2)", 0], ["COUPNUM(1,46022,2)", "#NUM!"], ["COUPNUM(46022,46022,2)", "#NUM!"],
]));

test("bonds: PRICE, YIELD, DURATION, MDURATION, the odd first and last periods (were #NAME?)", () => {
  check([
    ["PRICE(45000,47118,0.05,0.06,100,2,0)", 95.1588871079417], ["PRICE(45000,47118,0.05,0.06,100,2,2)", 95.15697966528705], ["PRICE(45000,45100,0.05,0.06,100,2,3)", 99.71087668205392],
    ["DURATION(45000,47118,0.05,0.06,2,0)", 5.025459220686824], ["MDURATION(45000,47118,0.05,0.06,2,3)", 4.8845173087308345], ["PRICE(45000,47118,-0.05,0.06,100,2)", "#NUM!"],
    ["ODDFPRICE(45000,47118,44500,45291,0.05,0.06,100,2,0)", 91.85859033385168], ["ODDFPRICE(45000,47118,44900,45107,0.05,0.06,100,4)", 95.11225499639883],
    ["ODDFPRICE(45050,47118,45000,45107,0.05,0.06,100,2,1)", 95.26361375428564], ["ODDFPRICE(45000,47088,44910,45107,0.06,0.05,100,4)", "#NUM!"],
    ["ODDLPRICE(46900,47118,46752,0.05,0.06,100,2,1)", 99.37029240462746], ["ODDLPRICE(46990,47088,46934,0.05,0.06,100,2,2)", 99.72437786206373],
    ["ODDLYIELD(46900,47118,46752,0.05,99,100,2,0)", 0.0662117032089443], ["ODDLPRICE(46900,47118,46950,0.05,0.06,100,2)", "#NUM!"],
    ["PRICEMAT(45350,45699,45300,0.05,0.06,1)", 99.061086269994], ["YIELDMAT(45000,46000,44900,0.05,99,0)", 0.05345067285758637],
  ]);
  // yields are searched: Excel's own stop where its search does, to a few parts in 10^12
  check([["YIELD(45000,47118,0.05,95,100,2,0)", 0.06033884549712293], ["YIELD(45000,45100,0.05,99.5,100,2,2)", 0.06777547231626022], ["ODDFYIELD(45000,47118,44900,45107,0.05,98,100,2,0)", 0.049094009425314444]], 1e-9);
});

test("discounted and simple: DISC, PRICEDISC on actual/actual and from day 0, INTRATE, RECEIVED, YIELDDISC", () => check([
  ["DISC(45000,46000,97,100,1)", 0.010960000000000008], ["DISC(0,46000,97,100,1)", 0.00023820393374741222], ["PRICEDISC(0,46000,0.05,100)", -529.7083333333334],
  ["DISC(-1,46000,97,100)", "#NUM!"], ["INTRATE(45000,46000,1000,1050,1)", 0.018266666666666664], ["RECEIVED(45000,46000,1000,0.05,2)", 1161.2903225806451],
  ["RECEIVED(45000,46000,1000,1)", "#NUM!"], ["YIELDDISC(45000,46000,97,100,3)", 0.011288659793814434],
]));

test("depreciation and the rest: AMORDEGRC, AMORLINC, DDB's fractional periods, CUMIPMT, FVSCHEDULE, XIRR", () => {
  check([
    ["AMORDEGRC(2400,39679,39813,300,0,0.15,1)", 330], ["AMORDEGRC(2400,39679,39813,300,1,0.15,1)", 776], ["AMORDEGRC(2400,39679,39813,300,5,0.15,1)", 158],
    ["AMORDEGRC(2400,39679,39813,300,6,0.15,1)", 0], ["AMORDEGRC(2400,39679,39813,0,6,0.15,1)", 158], ["AMORDEGRC(2400,39679,39813,300,2,0.34,1)", 976],
    ["AMORDEGRC(2400,39679,39813,300,2,0.3,1)", 551], ["AMORDEGRC(2400,39679,39813,1500,1,0.15,1)", 776], ["AMORDEGRC(2400,39679,39813,300,1,0.5,1)", "#NUM!"],
    ["AMORLINC(2400,39679,39813,300,0,0.15,1)", 131.8032786885246], ["AMORLINC(2400,39679,39813,300,6,0.15,1)", 168.19672131147536], ["AMORLINC(2400,39679,39813,2300,0,0.15,1)", 100],
    ["DDB(10000,1000,5,1.5)", 3098.386676965934], ["DDB(10000,1000,5,0.5)", 4000], ["DDB(10000,1000,5,5)", 296], ["DDB(10000,1000,5,0)", "#NUM!"],
    ["CUMIPMT(0.05,10.9,1000,1.9,3.9,0)", -89.13840730601328], ["CUMPRINC(0.05,10.9,1000,1.9,3.9,1)", -146.00829523064078], ['CUMIPMT(0.05,10,1000,1,"abc",0)', "#VALUE!"],
    ["CUMIPMT(0.05,10,1000,1.2,1.8,0)", 0], ["FVSCHEDULE(1000,TRUE)", "#VALUE!"], ['FVSCHEDULE(1000,{0.1,"0.2"})', "#VALUE!"], ['FVSCHEDULE("1000",0.1)', 1100],
    ["XIRR({-100,50,60},{45000,45100,45200},-0.5)", "#NUM!"],
  ]);
  check([["XIRR({-100,50,60},{45000,45100,45200},5)", 0.2538601076230407], ["XIRR({-100,50},{45000,45100})", -0.9203399613499641], ["XIRR({-100,50},{45000,45100},-0.5)", -0.9203399643301964]], 1e-6);
});
