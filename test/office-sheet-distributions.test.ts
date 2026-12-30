// The statistics distributions (round 7): written here from Microsoft's definitions instead of taken from the library,
// and held to 15 significant digits. The values below are the true ones, worked out independently to 50 digits (a
// 120-digit decimal series and continued-fraction reference, and exact fractions for the binomial), so this test
// doesn't depend on Excel; test/office-sheet-fn-oracle.test.ts holds the same functions to Excel's own answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as D from "../src/office/sheet/distributions.ts";
import { getCell, newBook, parseA1, type Book } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { digits15 } from "./office-sheet-fn-oracle.ts";

/** [the call, its true value]: tails far out, the middle, large parameters, whole and fractional ones. */
const TRUE_VALUES: [string, number][] = [
  ["normCdf(-0.3)", 0.38208857781104738],
  ["normCdf(-1)", 0.15865525393145705],
  ["normCdf(-1.96)", 0.024997895148220435],
  ["normCdf(-3.3)", 0.0004834241423837775],
  ["normCdf(-8)", 6.2209605742717839e-16],
  ["normCdf(-12)", 1.776482112077679e-33],
  ["normCdf(-20)", 2.7536241186062337e-89],
  ["normCdf(-37)", 5.7255712225245771e-300],
  ["normInv(0.3)", -0.52440051270804078],
  ["normInv(0.025)", -1.9599639845400543],
  ["normInv(1e-5)", -4.2648907939228247],
  ["normInv(1e-12)", -7.0344838253011321],
  ["normInv(1e-300)", -37.047096299361201],
  ["chiRight(0.5, 1)", 0.47950012218695348],
  ["chiRight(3, 5)", 0.6999858358786275],
  ["chiRight(10, 5)", 0.075235246146512183],
  ["chiRight(50, 40)", 0.13357483408565041],
  ["chiRight(120, 100)", 0.084406681093691829],
  ["chiRight(100, 3)", 1.5541594313896049e-21],
  ["chiRight(1000, 10)", 1.8702907209159498e-208],
  ["chiCdf(0.5, 1)", 0.52049987781304652],
  ["chiCdf(3, 5)", 0.3000141641213725],
  ["chiCdf(0.1, 7)", 0.000002311418798596884],
  ["tRight(1, 3)", 0.19550110947788532],
  ["tRight(2, 5)", 0.050969739414929181],
  ["tRight(3, 30)", 0.0026949820328259731],
  ["tRight(1.5, 60)", 0.069429177159089889],
  ["tRight(10, 2)", 0.0049262285116628453],
  ["tRight(5, 10000000000)", 2.8665157671103237e-7],
  ["tRight(2.45, 100000)", 0.0071436615840072453],
  ["tCdf(1.5, 1000)", 0.93303498058895695],
  ["tCdf(1, 1000000)", 0.84134462508321095],
  ["tCdf(-2, 3)", 0.069662984279421594],
  ["fCdf(0.5, 1, 3)", 0.46952222906704305],
  ["fCdf(0.01, 4, 9)", 0.00023979488558792676],
  ["fCdf(2, 10, 20)", 0.91021728515625],
  ["fRight(3, 4, 9)", 0.078876282690762994],
  ["fRight(1.1, 1000, 10000)", 0.019167371039294188],
  ["fRight(50, 3, 7)", 0.000042810360387359317],
  ["betaI(0.3, 2, 3)", 0.3483],
  ["betaI(0.45, 30, 40)", 0.64474800855856806],
  ["betaI(0.001, 0.5, 0.5)", 0.020135041633377492],
  ["betaI(0.99994, 50000, 0.5)", 0.014304662131442426],
  ["gammaP(30, 25)", 0.18210391597745512],
  ["gammaP(0.5, 0.5)", 0.68268949213708585],
  ["gammaP(3, 25)", 0.99999999529893102],
  ["gamma(0.5)", 1.7724538509055161],
  ["gamma(9.9)", 289867.70384010964],
  ["gamma(33.3)", 7.4875775965226329e+35],
  ["gamma(171.5)", 9.483367566824799e+307],
  ["gamma(-1.5)", 2.3632718012073548],
  ["gamma(0.001)", 999.42377248459547],
  ["lnGamma(1.0001)", -0.000057713342220471268],
  ["lnGamma(2.0001)", 0.000042281658112919945],
  ["lnGamma(1000.5)", 5908.6741758486778],
  ["lnGamma(0.00001)", 11.512919692895826],
  ["lnGamma(0.5)", 0.57236494292470008],
  ["binomCdf(3, 50, 0.3)", 0.000032197662734939122],
  ["binomCdf(500, 1000, 0.5)", 0.51261250908918043],
  ["binomCdf(7, 20, 0.35)", 0.60102660460316393],
  ["binomPmf(30, 1000, 0.01)", 1.4179959906581919e-7],
  ["binomPmf(60, 200, 0.3)", 0.061461716794769292],
  ["poissonCdf(3, 10)", 0.010336050675925718],
  ["poissonCdf(50, 40)", 0.94737195089324133],
  ["negbinomCdf(10, 5, 0.3)", 0.48450894077315698],
  ["negbinomCdf(40, 10, 0.25)", 0.83631609974990839],
  ["gammaInvRight(0.05, 5, 2)", 18.307038053275146],
  ["tInvRight(0.025, 3)", 3.1824463052837095],
  ["fInv(0.95, 10, 20)", 2.3478775669983114],
  ["betaInv(0.3, 2, 3)", 0.27238394207510536],
  ["gammaInv(0.999, 5, 2)", 29.588298445074418],
  ["gammaInv(1e-8, 0.5, 1)", 7.8539816339744834e-17],
  // the t density (review round 7): to 10^10 degrees of freedom, either side of 50 (where the gamma ratio is worked out
  // another way), far out where φ alone would underflow
  ["tPdf(1, 1e10)", 0.24197072450704482],
  ["tPdf(0, 1e10)", 0.3989422803914591],
  ["tPdf(2.5, 1e10)", 0.017528300504770215],
  ["tPdf(-3, 1e08)", 0.0044318490988745195],
  ["tPdf(1, 1e06)", 0.2419706035338315],
  ["tPdf(0.5, 1000)", 0.351938830615914],
  ["tPdf(1, 50)", 0.23957106205869047],
  ["tPdf(1, 49)", 0.2395225042751398],
  ["tPdf(5, 51)", 1.2429466463684997e-05],
  ["tPdf(40, 60)", 4.1631018951096456e-45],
  ["tPdf(1, 12345.5)", 0.24196092489344626],
  ["tPdf(0.1, 3e09)", 0.39695254744327413],
  ["tPdf(8, 1e10)", 5.0522715845959e-15],
  ["tPdf(0.3, 1)", 0.2920274185172391],
  ["tPdf(9, 1)", 0.0038818278802901303],
  ["tPdf(0.3, 1.5)", 0.3167994294611396],
  ["tPdf(9, 1.5)", 0.0022749054989331333],
  ["tPdf(0.3, 2)", 0.3309638583091266],
  ["tPdf(9, 2)", 0.0013224609637312091],
  ["tPdf(0.3, 3)", 0.34645357427454176],
  ["tPdf(9, 3)", 0.0004688170879437007],
  ["tPdf(0.3, 4.5)", 0.35753646775121817],
  ["tPdf(9, 4.5)", 0.00011492074030038144],
  ["tPdf(0.3, 7)", 0.36581230078018734],
  ["tPdf(9, 7)", 1.5413900708657706e-05],
  ["tPdf(0.3, 10)", 0.3703984615527454],
  ["tPdf(9, 10)", 2.0670116801089978e-06],
  ["tPdf(0.3, 13)", 0.37289998697570337],
  ["tPdf(9, 13)", 3.7868222381389587e-07],
  ["tPdf(0.3, 20)", 0.3758454167680837],
  ["tPdf(9, 20)", 1.625264950669085e-08],
  ["tPdf(0.3, 29.5)", 0.3776203000417008],
  ["tPdf(9, 29.5)", 7.09155232776156e-10],
  ["tPdf(0.3, 33)", 0.3780179262452591],
  ["tPdf(9, 33)", 2.7859605621883047e-10],
  ["tPdf(0.3, 41)", 0.37867289135551896],
  ["tPdf(9, 41)", 4.4995257137285384e-11],
  ["tPdf(0.3, 48)", 0.37906750461283656],
  ["tPdf(9, 48)", 1.201187190731043e-11],
  ["tPdf(0.3, 49)", 0.3791147046034992],
  ["tPdf(9, 49)", 1.0116088600969107e-11],
  // round 8: every family at extreme arguments (huge x, huge degrees of freedom, tiny p) and in the bulk of large
  // parameters, where an asymptotic branch could cancel; 0 is a true value that is below the smallest double
  ["normCdf(-37.5)", 4.605353009581955e-308],
  ["normCdf(-38.4)", 6.4e-323],
  ["normCdf(1e300)", 1],
  ["tRight(1e10, 1)", 3.1830988618379065e-11],
  ["tRight(1e200, 1)", 3.1830988618379067e-201],
  ["tRight(1e200, 3)", 0],
  ["tCdf(-1e170, 2)", 0],
  ["tRight(5, 1e10)", 2.8665157671103237e-7],
  ["tRight(40, 1e10)", 0],
  ["tRight(1.5, 1e9)", 0.06680720142670764],
  ["tPdf(1000, 50)", 8.354493722920102e-111],
  ["tPdf(1e10, 50)", 0],
  ["tPdf(100, 1e10)", 0],
  ["tPdf(30, 2000)", 1.419611611447717e-162],
  // review round 9: near underflow, where φ alone goes subnormal (T.DIST(38.55,2000,FALSE) was 1.849e-242)
  ["tPdf(38.55, 2000)", 1.479258506980831e-242], ["tPdf(37, 2000)", 1.0389746569473896e-227], ["tPdf(40, 2000)", 1.587502519239806e-256],
  ["tPdf(1e100, 1)", 3.1830988618379067e-201],
  ["gammaQ(5e9, 5e9 + 2e5)", 0.0023391086102897713],
  ["gammaP(5e9, 5e9 - 2e5)", 0.002338626380631721],
  ["gammaQ(5e9, 5e9)", 0.4999981193680548],
  ["gammaP(1e10, 1e10 + 1e6)", 1],
  ["gammaQ(1.5, 1e300)", 0],
  ["gammaP(0.5, 1e-300)", 1.1283791670955126e-150],
  ["gammaP(3, 1e-100)", 1.6666666666666667e-301],
  ["gammaQ(1e-5, 10)", 4.157092171326943e-11],
  ["gammaQ(2, 700)", 6.911633257175599e-302],
  ["gammaPdf(1e9, 1e9, 1)", 0.000012615662609049494],
  ["betaI(0.5, 1e8, 1e8)", 0.5],
  ["betaI(0.4999, 1e8, 1e8)", 0.002338867309689789],
  ["betaI(1e-300, 0.5, 2)", 1.5e-150],
  ["betaI(0.999999, 2, 0.5)", 0.9985000004999784],
  ["fRight(1.0001, 1e8, 1e8)", 0.3085463403041796],
  ["fCdf(1e-100, 3, 2)", 1.8371173070873837e-150],
  ["fRight(1e100, 2, 3)", 1.8371173070873834e-150],
  ["fRight(1e100, 2, 1)", 7.071067811865475e-51],
  ["fRight(1.01, 1e6, 1e10)", 9.09167311765372e-13],
  ["binomCdf(500000, 1e9, 0.0005)", 0.5003761263046647],
  ["poissonCdf(1e9, 1e9)", 0.5000084104417389],
  ["negbinomCdf(3e7, 1e7, 0.25)", 0.5000606971347996],
  ["hypgeomPmf(10, 50, 200, 1000)", 0.14344796941100654],
  ["hypgeomCdf(10, 50, 200, 1000)", 0.5843039735718375],
  ["hypgeomPmf(500, 1000, 200000, 400000)", 0.025256608656096826],
  ["hypgeomCdf(480, 1000, 200000, 400000)", 0.1084363869691286],
  ["hypgeomPmf(3, 30, 1000000, 1000000000)", 0.000003951781730615764],
  ["hypgeomPmf(0, 5, 10, 20)", 0.016253869969040248],
  ["tRight(1e300, 1)", 3.1830988618379065e-301],
  ["tRight(1e160, 2)", 5e-321],
  ["tPdf(1e160, 1)", 3.18e-321],
  ["tPdf(2, 50)", 0.055774151649801],
  ["tPdf(7.07, 50)", 8.397426781461697e-9],
  ["tPdf(8, 50)", 2.960739103417673e-10],
  ["tPdf(1e5, 1e10)", 0],
  ["tPdf(50, 3000)", 0],
  ["tPdf(3, 7)", 0.014104682517216093],
  ["lnGamma(1e300)", 6.897755278982137e+302],
  ["lnGamma(1e-300)", 690.7755278982137],
  ["gamma(171.6)", 1.5858969096672565e+308],
  ["gamma(-170.5)", -3.3127395215386074e-308],
  ["gamma(1e-300)", 9.999999999999999e+299],
  ["gammaP(100, 87)", 0.09220201113970808],
  ["gammaQ(100, 107)", 0.23654701365195346],
  ["betaI(0.4611091270347399, 100, 100)", 0.13560208780935082],
  ["betaI(0.31009049958219026, 100, 229.99999999999997)", 0.615386636754927],
  ["gammaP(1000, 958.8903904178111)", 0.09549157859131964],
  ["gammaQ(1000, 1022.1359436211786)", 0.2402736726765446],
  ["betaI(0.4877016261237512, 1000, 1000)", 0.1356597598297546],
  ["betaI(0.30319089614086986, 1000, 2300)", 0.5099902860677779],
  ["gammaP(10000, 9870)", 0.09640018134235252],
  ["gammaQ(10000, 10070)", 0.24143166911453084],
  ["betaI(0.49611091270347396, 10000, 10000)", 0.13566543179191767],
  ["betaI(0.30100904995821903, 10000, 23000)", 0.21232048994565217],
  ["gammaP(100000, 99588.9039041781)", 0.09667523150389493],
  ["gammaQ(100000, 100221.35943621179)", 0.24179567280763964],
  ["betaI(0.4987701626123751, 100000, 100000)", 0.13566599804050286],
  ["betaI(0.300319089614087, 100000, 229999.99999999997)", 0.0003440812784980759],
  ["gammaP(1000000, 998700)", 0.09676100864002919],
  ["gammaQ(1000000, 1000700)", 0.24191055746703805],
  ["betaI(0.4996110912703474, 1000000, 1000000)", 0.1356660546559024],
  ["gammaP(10000000, 9995889.039041782)", 0.09678801442499815],
  ["gammaQ(10000000, 10002213.594362117)", 0.2419468646919856],
  ["betaI(0.49987701626123754, 10000000, 10000000)", 0.13566606031738776],
  ["gammaP(100000000, 99987000)", 0.09679654249668183],
  ["gammaQ(100000000, 100007000)", 0.24195834379025846],
  ["betaI(0.49996110912703473, 100000000, 100000000)", 0.13566606088342142],
];
/** Where the answer moves much faster than its argument, the last bits of the argument's own rounding show: the F tail
 *  of 1000 and 10,000 degrees of freedom at 1.1 moves 58 times as fast as x (Excel's no different). (The t density's
 *  exponent is carried in two parts since review round 9, so 2,000 degrees of freedom at 30 needs no allowance.) */
const LOOSER: Record<string, number> = { "fRight(1.1, 1000, 10000)": 5e-14 };

test("every distribution is its true value to 15 significant digits (tails, the middle, large and small parameters)", () => {
  const bad: string[] = [];
  for (const [call, want] of TRUE_VALUES) {
    const got = new Function(...Object.keys(D), `return ${call}`)(...Object.values(D)) as number;
    const err = want === 0 ? (got === 0 ? 0 : Infinity) : Math.abs(got - want) / Math.abs(want);
    if (!(err <= (LOOSER[call] ?? 5e-15))) bad.push(`${call} = ${got}, true ${want} (${err.toExponential(1)})`);
  }
  assert.deepEqual(bad, []);
});

test("each inverse gives back its probability (normal, t, χ², F, beta, gamma; both tails)", () => {
  const ps = [1e-200, 1e-10, 0.001, 0.05, 0.3, 0.5, 0.7, 0.95, 0.999, 1 - 1e-12];
  const fams: [string, (p: number) => number, (x: number) => number, (x: number) => number][] = [
    ["normal", D.normInv, D.normCdf, (x) => D.normCdf(-x)],
    ["t, 3", (p) => D.tInv(p, 3), (x) => D.tCdf(x, 3), (x) => D.tRight(x, 3)],
    ["t, 40", (p) => D.tInv(p, 40), (x) => D.tCdf(x, 40), (x) => D.tRight(x, 40)],
    ["χ², 1", (p) => D.gammaInv(p, 0.5, 2), (x) => D.chiCdf(x, 1), (x) => D.chiRight(x, 1)],
    ["χ², 10", (p) => D.gammaInv(p, 5, 2), (x) => D.chiCdf(x, 10), (x) => D.chiRight(x, 10)],
    ["F, 4 and 9", (p) => D.fInv(p, 4, 9), (x) => D.fCdf(x, 4, 9), (x) => D.fRight(x, 4, 9)],
    ["beta, 2 and 3", (p) => D.betaInv(p, 2, 3), (x) => D.betaI(x, 2, 3), (x) => D.betaIc(x, 2, 3)],
    ["gamma, 0.5", (p) => D.gammaInv(p, 0.5, 1), (x) => D.gammaP(0.5, x), (x) => D.gammaQ(0.5, x)],
  ];
  const bad: string[] = [];
  for (const [name, inv, cdf, right] of fams) for (const p of ps) {
    const x = inv(p), f = p <= 0.5 ? cdf : right, back = f(x), want = p <= 0.5 ? p : 1 - p;
    if (Math.abs(x) < 1e-290) continue; // (the answer is below what a double holds: χ² of 1 at 1e−200 is about 1e−400)
    // within a billionth of a millionth, or what the next double along would change (near 1, a beta's x has few left)
    const step = Math.abs(f(x + Math.abs(x) * 2.3e-16) - back);
    if (!(Math.abs(back - want) <= 1e-13 * want + 2 * step)) bad.push(`${name}: p ${p} → ${x} → ${back}`);
  }
  assert.deepEqual(bad, []);
});

const at = (b: Book, a: string) => { const p = parseA1(a)!; return getCell(b.sheets[0], p.r, p.c)?.v; };
const calc = (formulas: string[]): unknown[] => {
  const b = ops.setInputs(newBook(["S"]), 0, formulas.map((f, i) => ({ r: i, c: 0, text: "=" + f })));
  return formulas.map((_, i) => at(b, `A${i + 1}`));
};
const errText = (v: unknown) => (v instanceof Error ? v.message : v);

test("what the library got wrong, as Excel answers it (each failed before)", () => {
  // [formula, Excel's answer (its re-save of the oracle workbook)]
  const cases: [string, number | string][] = [
    ["T.DIST(2,3,TRUE)", 0.9303370157205784], // (was #NUM!)
    ["T.DIST.2T(0,3)", 1], ["TDIST(TRUE,3,2)", 0.3910022189557706], // (were #VALUE!)
    ["BETADIST(0.5,2,3)", 0.6875], ["BETADIST(0,2,3)", 0], // (were #VALUE!)
    ["CHIDIST(2,2)", 0.36787944117144233], ["FDIST(2,2,3)", 0.28056585887484736], ["LOGNORMDIST(2,0,1)", 0.7558914042144174], ["NORMSDIST(2)", 0.9772498680518208], // (were densities)
    ["F.INV(0.5,2,3)", 0.8811015779522992], ["FINV(0.5,2,3)", 0.8811015779522992], ["F.INV.RT(0.5,2,3)", 0.8811015779522992], // (were off in the 8th digit)
    ["T.INV.2T(0.5,1)", 1.0000000000000002], ["TINV(0.5,3)", 0.7648923284043451], ["CONFIDENCE.T(0.05,1,10)", 0.7153569059706648], // (TINV was 0)
    ["CHISQ.INV(0,2)", 0], ["CHIINV(1,2)", 0], ["F.INV(0,2,3)", 0], ["FINV(1,2,3)", 0], ["TINV(1,3)", 0], ["GAMMA.INV(0,2,1)", 0], // (were #NUM! or #DIV/0!)
    ["BINOM.INV(10,0.5,1)", "#NUM!"], ["BINOM.INV(10,1,0.5)", "#NUM!"], ["BINOM.INV(3,0.5,0.5)", 1], ["BINOM.INV(9,0.5,0.5)", 4], // (were 10 and 10)
    ["CONFIDENCE(1,1,10)", "#NUM!"], ["CONFIDENCE.T(0.05,1,1)", "#DIV/0!"], ["GAMMALN(0)", "#NUM!"], ["GAMMALN.PRECISE(TRUE)", 0],
    ["F.TEST({1,2;3,4},{2;5;8})", 0.2027184365739813], ["T.TEST({1,2,3},{2;5;8},2,1)", 0.12168993434632014], ["CHISQ.TEST({1,2,3},{1;4;7})", 0.19342660460039254],
    ["GAMMA(0.5)", 1.772453850905516], ["GAMMA(171.5)", 9.483367566824801e+307], ["GAMMA(-1.5)", 2.3632718012073544], // (were off in the 9th digit)
    ["T.DIST(1,0.5,FALSE)", "#DIV/0!"], ["GAMMA.DIST(0,1,2,FALSE)", "#NUM!"], ["WEIBULL.DIST(0,1,2,FALSE)", 0], ["BETA.INV(0.5,2,3,3,1)", "#NUM!"], ["CHISQ.TEST({1,2},{-1,3})", "#NUM!"],
    ["KURT(1,2,3)", "#DIV/0!"], ["SKEW(2)", "#DIV/0!"], ["SKEW.P(TRUE)", "#DIV/0!"],
  ];
  const got = calc(cases.map((c) => c[0])), bad: string[] = [];
  cases.forEach(([f, want], i) => { const v = errText(got[i]); if (typeof want === "number" ? !(typeof v === "number" && digits15(v, want)) : v !== want) bad.push(`=${f} → ${v}, Excel ${want}`); });
  assert.deepEqual(bad, []);
});
