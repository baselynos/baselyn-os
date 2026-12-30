// The function oracle (Codex round 4, class E; round 5, class G): every function the engine knows, called with each
// shape of argument Excel's own answers can be had for (a number, a column, a row and a 2D block of cells, an array
// constant, an empty cell, text, an error, a boolean), every other argument given a block too, blanks for the LAMBDA
// helpers and spills, and the older array formulas, laid out on one sheet. Excel works the workbook out (scripts/office-check.mjs: it
// opens it, and its re-save holds what it computed); test/office-sheet-fn-oracle.test.ts holds the engine to that.
// Functions that take a function (LAMBDA and friends), the volatile ones, and arguments Excel takes only as cells
// (COUNTIF's range…) are left out where they'd have no answer to compare.
// To ask Excel again (after adding cases): write oracleXlsx() to ~/Projects/.office-fixtures/sheet/fn-oracle.xlsx, run
// `node scripts/office-check.mjs <that file> --out <dir>` on the Mac, and writeAnswers(answersFrom(<dir>/fn-oracle.office.xlsx))
// (test/fixtures/office/sheet/excel-fn-oracle.json.gz: the answers as JSON, gzipped so the oracle can keep growing).
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync, strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { toExcel } from "../src/office/sheet/formula.ts";
import { colName, editor, getCell, newBook, parseA1, parseRect, rectA1, type Book, type Scalar } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readRels, relKind, text, walkCells } from "../src/office/sheet/xlsx-read.ts";
import { attrOf, isSheetData, kid, kids, parse, unX } from "../src/office/sheet/xml.ts";

export type Shape = "number" | "column" | "row" | "block" | "array" | "empty" | "text" | "error" | "boolean";
export const SHAPES: readonly Shape[] = ["number", "column", "row", "block", "array", "empty", "text", "error", "boolean"];
const CELLS: readonly Shape[] = ["column", "row", "block", "empty"]; // arguments Excel takes only as cells
/** What each shape is in a formula (the number is the template's own). */
const SHAPE_TEXT: Record<Exclude<Shape, "number">, string> = { column: "D!A1:A3", row: "D!A1:C1", block: "D!A1:C3", array: "{1,2;3,4}", empty: "D!E1", text: '"abc"', error: "#N/A", boolean: "TRUE" };
/** The data sheet D: a 3×3 block of 1…9, an empty E1, a lookup table, a horizontal one, a small database. */
export const DATA: Record<string, string | number> = {
  A1: 1, B1: 2, C1: 3, A2: 4, B2: 5, C2: 6, A3: 7, B3: 8, C3: 9,
  G1: 1, H1: "a", G2: 2, H2: "b", G3: 3, H3: "c", G4: 4, H4: "d",
  G6: 1, H6: 2, I6: 3, J6: 4, G7: "a", H7: "b", I7: "c", J7: "d",
  J1: "n", K1: "v", J2: 1, K2: 10, J3: 2, K3: 20, J4: 3, K4: 30, M1: "n", M2: ">1",
};
type T = { f: string; s?: string; only?: readonly Shape[] };
const t = (f: string, s = "2", only?: readonly Shape[]): T => ({ f, s, ...(only ? { only } : {}) });
/** Each function, its call with X where the shaped argument goes and the number used for X's number shape. */
export const TEMPLATES: Record<string, T> = {};
const one = (names: string, s = "2") => { for (const n of names.split(" ")) TEMPLATES[n] = t(`${n}(X)`, s); };
one("ABS DEGREES EVEN EXP FACT FACTDOUBLE GAMMA GAMMALN GAMMALN.PRECISE INT LN LOG10 ODD RADIANS SIGN SQRT SQRTPI COS COSH COT CSC CSCH SEC SECH SIN SINH TAN TANH ATAN ASINH ACOT ERF ERFC GAUSS PHI NORMSDIST ROMAN MULTINOMIAL");
one("ACOS ASIN ATANH FISHER NORM.S.INV NORMSINV", "0.5");
one("ACOSH ACOTH COTH FISHERINV", "2");
one("AVEDEV AVERAGE AVERAGEA COUNT COUNTA DEVSQ GEOMEAN HARMEAN KURT MAX MAXA MEDIAN MIN MINA MODE MODE.SNGL MODE.MULT PRODUCT SKEW SKEW.P STDEV STDEV.P STDEV.S STDEVA STDEVP STDEVPA SUM SUMSQ VAR VAR.P VAR.S VARA VARP VARPA GCD LCM AND OR XOR NOT CONCAT SUMPRODUCT");
one("CLEAN LEN LOWER UPPER PROPER TRIM T N VALUE ISBLANK ISERR ISERROR ISEVEN ISODD ISLOGICAL ISNA ISNONTEXT ISNUMBER ISTEXT TYPE ERROR.TYPE");
one("YEAR MONTH DAY WEEKDAY WEEKNUM ISOWEEKNUM", "45000");
one("HOUR MINUTE SECOND", "0.75");
one("SORT UNIQUE TRANSPOSE TOCOL TOROW ROWS COLUMNS MUNIT SEQUENCE LINEST LOGEST TREND GROWTH IRR IMSUM IMPRODUCT");
one("BIN2DEC BIN2HEX BIN2OCT", '"101"');
one("HEX2BIN HEX2DEC HEX2OCT", '"A"');
one("OCT2BIN OCT2DEC OCT2HEX", '"7"');
one("DEC2BIN DEC2HEX DEC2OCT", "5");
one("IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMCOSH IMCOT IMCSC IMCSCH IMEXP IMLN IMLOG10 IMLOG2 IMREAL IMSEC IMSECH IMSIN IMSINH IMSQRT IMTAN", '"3+4i"');
one("CODE UNICODE", '"A"');
one("CHAR UNICHAR", "66");
one("ARABIC", '"XIV"');
one("DATEVALUE", '"2024-01-15"');
one("TIMEVALUE", '"10:30"');
one("NUMBERVALUE", '"1,234.5"');
one("HYPERLINK", '"https://example.com"');
Object.assign(TEMPLATES, {
  // two or more arguments, the first shaped
  ATAN2: t("ATAN2(X,1)"), MOD: t("MOD(X,3)", "7"), POWER: t("POWER(X,2)"), ROUND: t("ROUND(X,1)", "2.345"), ROUNDUP: t("ROUNDUP(X,1)", "2.345"), ROUNDDOWN: t("ROUNDDOWN(X,1)", "2.345"),
  TRUNC: t("TRUNC(X,1)", "2.345"), QUOTIENT: t("QUOTIENT(X,2)", "7"), MROUND: t("MROUND(X,2)", "7"), CEILING: t("CEILING(X,1)", "2.5"), FLOOR: t("FLOOR(X,1)", "2.5"),
  "CEILING.MATH": t("CEILING.MATH(X)", "2.5"), "FLOOR.MATH": t("FLOOR.MATH(X)", "2.5"), "CEILING.PRECISE": t("CEILING.PRECISE(X)", "2.5"), "FLOOR.PRECISE": t("FLOOR.PRECISE(X)", "2.5"), "ISO.CEILING": t("ISO.CEILING(X)", "2.5"),
  COMBIN: t("COMBIN(X,1)", "4"), COMBINA: t("COMBINA(X,1)", "4"), PERMUT: t("PERMUT(X,1)", "4"), PERMUTATIONA: t("PERMUTATIONA(X,1)", "4"), LOG: t("LOG(X,10)", "100"),
  BITAND: t("BITAND(X,3)", "6"), BITOR: t("BITOR(X,3)", "6"), BITXOR: t("BITXOR(X,3)", "6"), BITLSHIFT: t("BITLSHIFT(X,1)", "6"), BITRSHIFT: t("BITRSHIFT(X,1)", "6"),
  BASE: t("BASE(X,2)", "6"), DECIMAL: t("DECIMAL(X,10)", '"12"'), DELTA: t("DELTA(X,2)"), GESTEP: t("GESTEP(X,2)"), SERIESSUM: t("SERIESSUM(X,0,1,{1,2,3})"),
  CONVERT: t('CONVERT(X,"m","ft")'), COMPLEX: t("COMPLEX(X,1)"), IMDIV: t('IMDIV(X,"1+i")', '"3+4i"'), IMPOWER: t("IMPOWER(X,2)", '"3+4i"'), IMSUB: t('IMSUB(X,"1+i")', '"3+4i"'),
  BESSELI: t("BESSELI(X,1)", "1.5"), BESSELJ: t("BESSELJ(X,1)", "1.5"), BESSELK: t("BESSELK(X,1)", "1.5"), BESSELY: t("BESSELY(X,1)", "1.5"),
  // text
  CONCATENATE: t('CONCATENATE(X,"!")'), DOLLAR: t("DOLLAR(X)", "1234.5"), EXACT: t('EXACT(X,"abc")'), FIND: t('FIND("b",X)', '"abc"'), SEARCH: t('SEARCH("b",X)', '"abc"'),
  FIXED: t("FIXED(X,1)", "1234.567"), LEFT: t("LEFT(X,2)", '"hello"'), RIGHT: t("RIGHT(X,2)", '"hello"'), MID: t("MID(X,2,2)", '"hello"'), REPLACE: t('REPLACE(X,1,1,"z")', '"hello"'),
  REPT: t("REPT(X,2)", '"ab"'), TEXTBEFORE: t('TEXTBEFORE(X,"b")', '"abc"'), TEXTAFTER: t('TEXTAFTER(X,"b")', '"abc"'), TEXTSPLIT: t('TEXTSPLIT(X,"b")', '"abc"'), SUBSTITUTE: t('SUBSTITUTE(X,"b","z")', '"abc"'), TEXT: t('TEXT(X,"0.00")', "2.5"), TEXTJOIN: t('TEXTJOIN("-",TRUE,X)'),
  // logic and choice
  IF: t("IF(X,1,0)", "TRUE"), IFERROR: t("IFERROR(X,0)"), IFNA: t("IFNA(X,0)"), IFS: t("IFS(X,1)", "TRUE"), SWITCH: t('SWITCH(X,1,"one","other")', "1"), CHOOSE: t('CHOOSE(X,"a","b","c")'),
  // dates
  DATE: t("DATE(X,1,1)", "2024"), TIME: t("TIME(X,30,0)", "10"), DAYS: t("DAYS(X,45000)", "45100"), DAYS360: t("DAYS360(X,45100)", "45000"), EDATE: t("EDATE(X,1)", "45000"), EOMONTH: t("EOMONTH(X,1)", "45000"),
  NETWORKDAYS: t("NETWORKDAYS(X,45100)", "45000"), "NETWORKDAYS.INTL": t("NETWORKDAYS.INTL(X,45100,1)", "45000"), WORKDAY: t("WORKDAY(X,10)", "45000"), "WORKDAY.INTL": t("WORKDAY.INTL(X,10,1)", "45000"),
  YEARFRAC: t("YEARFRAC(X,45100)", "45000"), DATEDIF: t('DATEDIF(X,45100,"d")', "45000"),
  // lookup and reference
  VLOOKUP: t("VLOOKUP(X,D!G1:H4,2,FALSE)"), HLOOKUP: t("HLOOKUP(X,D!G6:J7,2,FALSE)"), LOOKUP: t("LOOKUP(X,D!G1:G4,D!H1:H4)"), MATCH: t("MATCH(X,D!G1:G4,0)"), XMATCH: t("XMATCH(X,D!G1:G4)"),
  XLOOKUP: t("XLOOKUP(X,D!G1:G4,D!H1:H4)"), INDEX: t("INDEX(D!A1:C3,X,1)"), CHOOSECOLS: t("CHOOSECOLS(D!A1:C3,X)"), CHOOSEROWS: t("CHOOSEROWS(D!A1:C3,X)"),
  TAKE: t("TAKE(X,1)"), DROP: t("DROP(X,1)"), EXPAND: t("EXPAND(X,4,4,0)"), HSTACK: t("HSTACK(X,1)"), VSTACK: t("VSTACK(X,1)"), SORTBY: t("SORTBY(X,X)"), FILTER: t("FILTER(X,X>2,0)"),
  COLUMN: t("COLUMN(X)", "2", CELLS), ROW: t("ROW(X)", "2", CELLS), OFFSET: t("OFFSET(X,1,0)", "2", CELLS), ISFORMULA: t("ISFORMULA(X)", "2", CELLS), FORMULATEXT: t("FORMULATEXT(X)", "2", CELLS),
  // criteria: the criterion shaped, and (…_RANGE) the range
  COUNTIF: t("COUNTIF(D!A1:C3,X)"), SUMIF: t("SUMIF(D!A1:C3,X)"), AVERAGEIF: t("AVERAGEIF(D!A1:C3,X)"), COUNTIFS: t("COUNTIFS(D!A1:C3,X)"), SUMIFS: t("SUMIFS(D!A1:C3,D!A1:C3,X)"),
  AVERAGEIFS: t("AVERAGEIFS(D!A1:C3,D!A1:C3,X)"), MAXIFS: t("MAXIFS(D!A1:C3,D!A1:C3,X)"), MINIFS: t("MINIFS(D!A1:C3,D!A1:C3,X)"), COUNTBLANK: t("COUNTBLANK(X)", "2", CELLS),
  SUBTOTAL: t("SUBTOTAL(9,X)", "2", CELLS), AGGREGATE: t("AGGREGATE(9,6,X)", "2", CELLS),
  // statistics
  LARGE: t("LARGE(X,1)"), SMALL: t("SMALL(X,1)"), PERCENTILE: t("PERCENTILE(X,0.5)"), "PERCENTILE.EXC": t("PERCENTILE.EXC(X,0.5)"), "PERCENTILE.INC": t("PERCENTILE.INC(X,0.5)"),
  QUARTILE: t("QUARTILE(X,1)"), "QUARTILE.EXC": t("QUARTILE.EXC(X,1)"), "QUARTILE.INC": t("QUARTILE.INC(X,1)"), PERCENTRANK: t("PERCENTRANK(X,2)"), "PERCENTRANK.EXC": t("PERCENTRANK.EXC(X,2)"), "PERCENTRANK.INC": t("PERCENTRANK.INC(X,2)"),
  RANK: t("RANK(X,D!A1:C3)"), "RANK.EQ": t("RANK.EQ(X,D!A1:C3)"), "RANK.AVG": t("RANK.AVG(X,D!A1:C3)"), TRIMMEAN: t("TRIMMEAN(X,0.2)"), FREQUENCY: t("FREQUENCY(X,{2;5})"),
  MMULT: t("MMULT(X,{1;1;1})"), CORREL: t("CORREL(X,D!A1:A3)"), COVAR: t("COVAR(X,D!A1:A3)"), "COVARIANCE.P": t("COVARIANCE.P(X,D!A1:A3)"), "COVARIANCE.S": t("COVARIANCE.S(X,D!A1:A3)"),
  PEARSON: t("PEARSON(X,D!A1:A3)"), RSQ: t("RSQ(X,D!A1:A3)"), SLOPE: t("SLOPE(X,D!A1:A3)"), INTERCEPT: t("INTERCEPT(X,D!A1:A3)"), STEYX: t("STEYX(X,D!A1:A3)"),
  FORECAST: t("FORECAST(4,X,D!A1:A3)"), "FORECAST.LINEAR": t("FORECAST.LINEAR(4,X,D!A1:A3)"), SUMX2MY2: t("SUMX2MY2(X,D!A1:A3)"), SUMX2PY2: t("SUMX2PY2(X,D!A1:A3)"), SUMXMY2: t("SUMXMY2(X,D!A1:A3)"),
  "CHISQ.TEST": t("CHISQ.TEST(X,D!A1:A3)"), CHITEST: t("CHITEST(X,D!A1:A3)"), "F.TEST": t("F.TEST(X,D!B1:B3)"), FTEST: t("FTEST(X,D!B1:B3)"), "T.TEST": t("T.TEST(X,D!B1:B3,2,1)"), TTEST: t("TTEST(X,D!B1:B3,2,1)"),
  "Z.TEST": t("Z.TEST(D!A1:C3,X)"), ZTEST: t("ZTEST(D!A1:C3,X)"), PROB: t("PROB(D!A1:A3,{0.2;0.3;0.5},X)"), STANDARDIZE: t("STANDARDIZE(X,1,2)"),
  CONFIDENCE: t("CONFIDENCE(X,1,10)", "0.05"), "CONFIDENCE.NORM": t("CONFIDENCE.NORM(X,1,10)", "0.05"), "CONFIDENCE.T": t("CONFIDENCE.T(X,1,10)", "0.05"),
  "NORM.DIST": t("NORM.DIST(X,0,1,TRUE)"), NORMDIST: t("NORMDIST(X,0,1,TRUE)"), "NORM.INV": t("NORM.INV(X,0,1)", "0.5"), NORMINV: t("NORMINV(X,0,1)", "0.5"), "NORM.S.DIST": t("NORM.S.DIST(X,TRUE)"),
  "LOGNORM.DIST": t("LOGNORM.DIST(X,0,1,TRUE)"), LOGNORMDIST: t("LOGNORMDIST(X,0,1)"), "LOGNORM.INV": t("LOGNORM.INV(X,0,1)", "0.5"), LOGINV: t("LOGINV(X,0,1)", "0.5"),
  "EXPON.DIST": t("EXPON.DIST(X,1,TRUE)"), EXPONDIST: t("EXPONDIST(X,1,TRUE)"), "GAMMA.DIST": t("GAMMA.DIST(X,2,1,TRUE)"), GAMMADIST: t("GAMMADIST(X,2,1,TRUE)"), "GAMMA.INV": t("GAMMA.INV(X,2,1)", "0.5"), GAMMAINV: t("GAMMAINV(X,2,1)", "0.5"),
  "BETA.DIST": t("BETA.DIST(X,2,3,TRUE)", "0.5"), BETADIST: t("BETADIST(X,2,3)", "0.5"), "BETA.INV": t("BETA.INV(X,2,3)", "0.5"), BETAINV: t("BETAINV(X,2,3)", "0.5"),
  "BINOM.DIST": t("BINOM.DIST(X,10,0.5,FALSE)"), BINOMDIST: t("BINOMDIST(X,10,0.5,FALSE)"), "BINOM.INV": t("BINOM.INV(10,0.5,X)", "0.5"), CRITBINOM: t("CRITBINOM(10,0.5,X)", "0.5"), "BINOM.DIST.RANGE": t("BINOM.DIST.RANGE(10,0.5,X)"),
  "CHISQ.DIST": t("CHISQ.DIST(X,2,TRUE)"), "CHISQ.DIST.RT": t("CHISQ.DIST.RT(X,2)"), CHIDIST: t("CHIDIST(X,2)"), "CHISQ.INV": t("CHISQ.INV(X,2)", "0.5"), "CHISQ.INV.RT": t("CHISQ.INV.RT(X,2)", "0.5"), CHIINV: t("CHIINV(X,2)", "0.5"),
  "F.DIST": t("F.DIST(X,2,3,TRUE)"), "F.DIST.RT": t("F.DIST.RT(X,2,3)"), FDIST: t("FDIST(X,2,3)"), "F.INV": t("F.INV(X,2,3)", "0.5"), "F.INV.RT": t("F.INV.RT(X,2,3)", "0.5"), FINV: t("FINV(X,2,3)", "0.5"),
  "T.DIST": t("T.DIST(X,3,TRUE)"), "T.DIST.2T": t("T.DIST.2T(X,3)"), "T.DIST.RT": t("T.DIST.RT(X,3)"), TDIST: t("TDIST(X,3,2)"), "T.INV": t("T.INV(X,3)", "0.5"), "T.INV.2T": t("T.INV.2T(X,3)", "0.5"), TINV: t("TINV(X,3)", "0.5"),
  "HYPGEOM.DIST": t("HYPGEOM.DIST(X,4,5,10,FALSE)", "1"), HYPGEOMDIST: t("HYPGEOMDIST(X,4,5,10)", "1"), "NEGBINOM.DIST": t("NEGBINOM.DIST(X,3,0.5,FALSE)"), NEGBINOMDIST: t("NEGBINOMDIST(X,3,0.5)"),
  "POISSON.DIST": t("POISSON.DIST(X,2,FALSE)"), POISSON: t("POISSON(X,2,FALSE)"), "WEIBULL.DIST": t("WEIBULL.DIST(X,2,3,TRUE)"), WEIBULL: t("WEIBULL(X,2,3,TRUE)"),
  // money
  PMT: t("PMT(0.05,10,X)", "1000"), FV: t("FV(0.05,10,X)", "-100"), PV: t("PV(0.05,10,X)", "-100"), NPER: t("NPER(0.05,X,1000)", "-150"), IPMT: t("IPMT(0.05,1,10,X)", "1000"), PPMT: t("PPMT(0.05,1,10,X)", "1000"),
  RATE: t("RATE(10,X,1000)", "-150"), NPV: t("NPV(0.1,X)"), MIRR: t("MIRR(X,0.1,0.1)"), XNPV: t("XNPV(X,{-100,50,60},{45000,45100,45200})", "0.1"), XIRR: t("XIRR({-100,50,60},{45000,45100,45200},X)", "0.1"),
  CUMIPMT: t("CUMIPMT(0.05,10,1000,1,X,0)"), CUMPRINC: t("CUMPRINC(0.05,10,1000,1,X,0)"), DB: t("DB(10000,1000,5,X)", "1"), DDB: t("DDB(10000,1000,5,X)", "1"), SLN: t("SLN(X,1000,5)", "10000"),
  SYD: t("SYD(X,1000,5,1)", "10000"), EFFECT: t("EFFECT(X,4)", "0.1"), NOMINAL: t("NOMINAL(X,4)", "0.1"), DOLLARDE: t("DOLLARDE(X,16)", "1.02"), DOLLARFR: t("DOLLARFR(X,16)", "1.125"),
  FVSCHEDULE: t("FVSCHEDULE(1000,X)", "0.1"), ISPMT: t("ISPMT(0.05,1,10,X)", "1000"), PDURATION: t("PDURATION(X,1000,2000)", "0.05"), RRI: t("RRI(10,X,2000)", "1000"),
  ACCRINT: t("ACCRINT(45000,45100,45200,X,1000,2)", "0.05"), COUPDAYS: t("COUPDAYS(X,46000,2)", "45000"), DISC: t("DISC(X,46000,97,100)", "45000"), PRICEDISC: t("PRICEDISC(X,46000,0.05,100)", "45000"),
  TBILLEQ: t("TBILLEQ(X,45200,0.05)", "45000"), TBILLPRICE: t("TBILLPRICE(X,45200,0.05)", "45000"), TBILLYIELD: t("TBILLYIELD(X,45200,98)", "45000"),
  // (statistics round) the Analysis ToolPak's other money functions
  ACCRINTM: t("ACCRINTM(X,46000,0.05,1000)", "45000"), INTRATE: t("INTRATE(X,46000,1000,1050)", "45000"), RECEIVED: t("RECEIVED(X,46000,1000,0.05)", "45000"),
  YIELDDISC: t("YIELDDISC(X,46000,97,100)", "45000"), PRICEMAT: t("PRICEMAT(X,46000,44900,0.05,0.06)", "45000"), YIELDMAT: t("YIELDMAT(X,46000,44900,0.05,99)", "45000"),
  COUPDAYBS: t("COUPDAYBS(X,46022,2)", "45000"), COUPDAYSNC: t("COUPDAYSNC(X,46022,2)", "45000"), COUPNCD: t("COUPNCD(X,46022,2)", "45000"), COUPNUM: t("COUPNUM(X,46022,2)", "45000"),
  COUPPCD: t("COUPPCD(X,46022,2)", "45000"), PRICE: t("PRICE(X,47118,0.05,0.06,100,2)", "45000"), YIELD: t("YIELD(X,47118,0.05,95,100,2)", "45000"),
  DURATION: t("DURATION(X,47118,0.05,0.06,2)", "45000"), MDURATION: t("MDURATION(X,47118,0.05,0.06,2)", "45000"),
  ODDFPRICE: t("ODDFPRICE(X,47118,44900,45107,0.05,0.06,100,2)", "45000"), ODDFYIELD: t("ODDFYIELD(X,47118,44900,45107,0.05,98,100,2)", "45000"),
  ODDLPRICE: t("ODDLPRICE(X,47118,46752,0.05,0.06,100,2)", "46900"), ODDLYIELD: t("ODDLYIELD(X,47118,46752,0.05,99,100,2)", "46900"),
  AMORLINC: t("AMORLINC(X,39679,39813,300,1,0.15,1)", "2400"), AMORDEGRC: t("AMORDEGRC(X,39679,39813,300,1,0.15,1)", "2400"),
  // a database: the field shaped (a number or text names a column)
  DAVERAGE: t("DAVERAGE(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]), DCOUNT: t("DCOUNT(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]),
  DCOUNTA: t("DCOUNTA(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]), DGET: t("DGET(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]),
  DMAX: t("DMAX(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]), DMIN: t("DMIN(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]),
  DPRODUCT: t("DPRODUCT(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]), DSTDEV: t("DSTDEV(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]),
  DSTDEVP: t("DSTDEVP(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]), DSUM: t("DSUM(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]),
  DVAR: t("DVAR(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]), DVARP: t("DVARP(D!J1:K4,X,D!M1:M2)", '"v"', ["number", "text", "empty", "error", "boolean"]),
  INDIRECT: t("INDIRECT(X)", '"D!B2"', ["number", "text", "empty", "error", "boolean"]),
});
/** The findings' own cases, written as Codex gave them. */
export const EXTRA: { id: string; f: string }[] = [
  { id: "GCD of a column (finding 6)", f: "GCD(D!G1:G3)" }, { id: "LCM of a column (finding 6)", f: "LCM(D!G2:G4)" },
  { id: "GCD(A1:A2) as written", f: "GCD(D!M4:M5)" }, { id: "LCM(A1:A2) as written", f: "LCM(D!M4:M5)" },
  { id: "SORTBY a row of constants (finding 7)", f: "SORTBY({10,20,30},{3,1,2})" }, { id: "SORTBY a column", f: "SORTBY({10;20;30},{3;1;2})" },
  // the common functions written here (round 5): their other arguments and edges, each as Excel answers it
  ...[
    'YEARFRAC(45000,45100,0)', 'YEARFRAC(45000,45100,1)', 'YEARFRAC(45000,45100,2)', 'YEARFRAC(45000,45100,3)', 'YEARFRAC(45000,45100,4)',
    'YEARFRAC(44985,45351,0)', 'YEARFRAC(44985,45351,1)', 'YEARFRAC(44985,45351,4)', 'YEARFRAC(43890,44255,1)', 'YEARFRAC(36526,45000,1)', 'YEARFRAC(45291,45292,1)',
    'YEARFRAC(44620,44985,0)', 'YEARFRAC(44620,44985,1)', 'YEARFRAC(45100,45000,0)', 'YEARFRAC(45000,45100,5)', 'YEARFRAC(45657,46022,1)',
    'DAYS360(44985,45016)', 'DAYS360(44985,45016,TRUE)', 'DAYS360(45016,45046)', 'DAYS360(45046,45016)', 'DAYS360(44955,44985)', 'DAYS360(45350,45351)',
    'DATEDIF(44197,45100,"Y")', 'DATEDIF(44197,45100,"M")', 'DATEDIF(44197,45100,"D")', 'DATEDIF(44197,45100,"MD")', 'DATEDIF(44197,45100,"YM")', 'DATEDIF(44197,45100,"YD")',
    'DATEDIF(44592,45016,"MD")', 'DATEDIF(44592,45016,"M")', 'DATEDIF(45100,44197,"D")', 'DATEDIF(44197,45100,"X")',
    'WEEKNUM(45100,1)', 'WEEKNUM(45100,2)', 'WEEKNUM(45100,11)', 'WEEKNUM(45100,12)', 'WEEKNUM(45100,13)', 'WEEKNUM(45100,14)', 'WEEKNUM(45100,15)', 'WEEKNUM(45100,16)', 'WEEKNUM(45100,17)', 'WEEKNUM(45100,21)', 'WEEKNUM(44927,2)', 'WEEKNUM(45100,3)',
    'ISOWEEKNUM(44927)', 'ISOWEEKNUM(45291)', 'ISOWEEKNUM(45292)', 'ISOWEEKNUM(45657)',
    'NETWORKDAYS(45000,45100,{45050,45051})', 'NETWORKDAYS(45100,45000)', 'NETWORKDAYS.INTL(45000,45100,"0000011")', 'NETWORKDAYS.INTL(45000,45100,"1000001")',
    'NETWORKDAYS.INTL(45000,45100,11)', 'NETWORKDAYS.INTL(45000,45100,17)', 'NETWORKDAYS.INTL(45000,45100,"1111111")', 'NETWORKDAYS.INTL(45000,45100,8)',
    'WORKDAY(45000,-10)', 'WORKDAY(45000,10,{45001,45002})', 'WORKDAY.INTL(45000,10,"0000011")', 'WORKDAY.INTL(45000,10,7)', 'WORKDAY(45000,0)',
    'XNPV(0,{-100,50,60},{45000,45100,45200})', 'XNPV(-0.5,{-100,50,60},{45000,45100,45200})', 'XNPV(0.1,{-100,50},{45100,45000})', 'XNPV(0.1,{-100,50,60},{45000,45100})',
    'IRR({-100,30,40,50})', 'IRR({-100,30,40,50},0.5)', 'IRR({100,-30,-40,-50})', 'IRR({-100,110})',
    'RATE(10,-100,1000)', 'RATE(10,-120,1000,0,1)', 'RATE(360,-500,100000)', 'RATE(10,-100,1000,0,0,0.5)',
    'XIRR({-100,50,60},{45000,45100,45200},-0.5)', 'XIRR({-100,50,60},{45000,45100,45200},5)', 'XIRR({-100,-50,300},{45000,45100,45400})',
    'MIRR({-100,30,40,50},0.1,0.12)', 'NPER(0,-100,1000)', 'NPER(0.05,-100,1000,0,1)', 'NPER(0.05,-100,1000,-500)',
    'PERCENTILE.EXC({1,2,3,4},0.1)', 'PERCENTILE.EXC({1,2,3,4},0.25)', 'PERCENTILE.INC({1,2,3,4},0.3)', 'QUARTILE.EXC({1,2,3,4,5,6,7,8},1)', 'QUARTILE.INC({1,2,3,4,5,6,7,8},3)', 'QUARTILE({1,2,3},2.7)',
    'LARGE({1,2,3},1.5)', 'SMALL({1,2,3},2.5)', 'LARGE({3,1,2},0)', 'MODE({1,2,2,3,3})', 'MODE.MULT({1,2,2,3,3})', 'MODE.SNGL({3,3,1,1})',
    'RANK.AVG(5,D!A1:C3)', 'RANK(5,D!A1:C3,1)', 'RANK.EQ(10,D!A1:C3)', 'MEDIAN(1,2,3,4)', 'MEDIAN(D!G1:H4)',
    'STDEV(1,TRUE,"3")', 'STDEVA(D!G1:H4)', 'VARA(D!G1:H4)', 'AVERAGEA(D!G1:H4)', 'MAXA(D!G1:H4)', 'MINA(D!H1:H4)', 'VAR.P(1,2,3,4)',
    'SUMPRODUCT(D!A1:A3,D!B1:B3)', 'SUMPRODUCT(D!A1:A3,D!B1:C3)', 'SUMPRODUCT(D!A1:A3>2)', 'SUMPRODUCT(--(D!A1:A3>2))', 'SUMPRODUCT(D!G1:H4)',
    'NUMBERVALUE("1.234,5",",",".")', 'NUMBERVALUE("50%")', 'NUMBERVALUE("")', 'NUMBERVALUE(" 1 234 ")', 'NUMBERVALUE("1,2,3")', 'NUMBERVALUE("1.2.3")', 'NUMBERVALUE("3%%")', 'NUMBERVALUE("-1,234.5")',
    'TEXTBEFORE("a-b-c","-")', 'TEXTBEFORE("a-b-c","-",2)', 'TEXTBEFORE("a-b-c","-",-1)', 'TEXTBEFORE("a-b-c","x")', 'TEXTBEFORE("a-b-c","x",,,,"none")', 'TEXTBEFORE("aXb","x",,1)',
    'TEXTBEFORE("a-b-c","-",4)', 'TEXTBEFORE("a-b-c","-",3,,1)', 'TEXTBEFORE("a-b;c",{"-",";"},2)', 'TEXTBEFORE("a-b-c","")', 'TEXTBEFORE("a-b-c","-",0)',
    'TEXTAFTER("a-b-c","-")', 'TEXTAFTER("a-b-c","-",2)', 'TEXTAFTER("a-b-c","-",-1)', 'TEXTAFTER("a-b-c","x")', 'TEXTAFTER("aXb","x",,1)', 'TEXTAFTER("a-b-c","-",-3,,1)', 'TEXTAFTER("a-b-c","")',
    'TEXTSPLIT("a,b;c,d",",",";")', 'TEXTSPLIT("a,b,,c",",",,TRUE)', 'TEXTSPLIT("a,b;c",",",";",,,"-")', 'TEXTSPLIT("a,b;c",",",";")', 'TEXTSPLIT("aXbxc","x",,,1)', 'TEXTSPLIT("a b",{" ",","})', 'TEXTSPLIT("abc",",")',
    'SEQUENCE(0)', 'SEQUENCE(2,0)', 'TEXTJOIN(",",FALSE,D!E1,1)', 'TEXTJOIN(",",TRUE,D!E1,1)',
  ].map((f) => ({ id: `${f.replace(/\(.*$/, "")}: ${f}`, f })),
];
DATA.M4 = 6; DATA.M5 = 9; // GCD 3, LCM 18 (the review's A1:A2)
// (round 5, class G) a column with blanks in it (P2, P4) and one of text with a blank (Q3)
DATA.P1 = 1; DATA.P3 = 3; DATA.Q1 = "a"; DATA.Q2 = "b"; DATA.Q4 = "d";

/** Round 5, class G: what the first round left out. Every other argument of each template given a column, a row, a
 *  block and an array (the shaped one keeps its number); blanks inside the ranges MAP, REDUCE, SCAN, BYROW, BYCOL,
 *  MAKEARRAY and a LAMBDA get; spills that start or end with a blank; and formulas Excel reads the older ways: a
 *  Ctrl+Shift+Enter array over a block of its own size (cse: rows × columns), and a plain formula that isn't a dynamic
 *  one (legacy: a block where one value is wanted is cut to the formula's own row or column). */
export const OTHER_SHAPES: readonly Shape[] = ["column", "row", "block", "array"];
/** Arguments only a reference goes in (an array constant there isn't a formula Excel can read: its file is repaired). */
const REF_ONLY: Record<string, readonly number[]> = {
  COUNTIF: [0], SUMIF: [0, 2], AVERAGEIF: [0, 2], COUNTIFS: [0, 2, 4], SUMIFS: [0, 1, 3, 5], AVERAGEIFS: [0, 1, 3, 5], MAXIFS: [0, 1, 3, 5], MINIFS: [0, 1, 3, 5],
  RANK: [1], "RANK.EQ": [1], "RANK.AVG": [1],
};
/** The top-level arguments of a template's call ("ROUND(X,1)" → ["X", "1"]), or null. */
export function templateArgs(f: string): { name: string; args: string[] } | null {
  const open = f.indexOf("(");
  if (open < 0 || !f.endsWith(")")) return null;
  const args: string[] = [];
  let depth = 0, quoted = false, cur = "";
  for (const ch of f.slice(open + 1, -1)) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && (ch === "(" || ch === "{")) depth++;
    if (!quoted && (ch === ")" || ch === "}")) depth--;
    if (!quoted && !depth && ch === ",") { args.push(cur); cur = ""; continue; }
    cur += ch;
  }
  args.push(cur);
  return { name: f.slice(0, open), args };
}
export const BLANKS: string[] = [
  "MAP(D!P1:P4,LAMBDA(x,x+1))", "MAP(D!P1:P4,LAMBDA(x,x))", "MAP(D!P1:P4,LAMBDA(x,ISBLANK(x)))", 'MAP(D!P1:P4,LAMBDA(x,x&""))', 'MAP(D!P1:P4,LAMBDA(x,IF(x="","e",x)))',
  "MAP(D!P1:P4,LAMBDA(x,ISNUMBER(x)))", "MAP(D!P1:P4,D!Q1:Q4,LAMBDA(a,b,a&b))", "MAP(D!Q1:Q4,LAMBDA(x,LEN(x)))", "MAP(D!P1:Q4,LAMBDA(x,N(x)))",
  "REDUCE(0,D!P1:P4,LAMBDA(a,v,a+v))", 'REDUCE("",D!P1:P4,LAMBDA(a,v,a&v))', "REDUCE(0,D!P1:P4,LAMBDA(a,v,a+ISBLANK(v)))", "REDUCE(0,D!Q1:Q4,LAMBDA(a,v,a+LEN(v)))",
  "SCAN(0,D!P1:P4,LAMBDA(a,v,a+v))", 'SCAN("",D!Q1:Q4,LAMBDA(a,v,a&v))', "SCAN(0,D!P1:P4,LAMBDA(a,v,v))", "SCAN(0,D!P1:P4,LAMBDA(a,v,ISBLANK(v)))",
  "BYROW(D!P1:Q4,LAMBDA(r,SUM(r)))", "BYROW(D!P1:Q4,LAMBDA(r,COUNTA(r)))", "BYROW(D!P1:Q4,LAMBDA(r,COUNTBLANK(r)))", "BYROW(D!P1:Q4,LAMBDA(r,COLUMNS(r)))",
  "BYCOL(D!P1:Q4,LAMBDA(c,COUNT(c)))", "BYCOL(D!P1:Q4,LAMBDA(c,COUNTA(c)))", "BYCOL(D!P1:Q4,LAMBDA(c,INDEX(c,2)))", "BYCOL(D!P1:Q4,LAMBDA(c,ROWS(c)))",
  "MAKEARRAY(2,2,LAMBDA(r,c,INDEX(D!P1:Q2,r,c)))", "MAKEARRAY(4,1,LAMBDA(r,c,INDEX(D!P1:P4,r)))", "MAKEARRAY(2,2,LAMBDA(r,c,D!P2))",
  "LAMBDA(x,x)(D!P2)", "LAMBDA(x,ISBLANK(x))(D!P2)", "LAMBDA(x,x+1)(D!P2)", 'LAMBDA(x,x&"!")(D!P2)', "LAMBDA(x,ROWS(x))(D!P1:P4)", "LAMBDA(x,x)(D!P1:P4)",
  "LET(x,D!P2,x)", "LET(x,D!P2,ISBLANK(x))", "LET(x,D!P1:P4,x)", "LET(x,D!P1:P4,ROWS(x)+SUM(x))",
  // spills that start or end with a blank
  "D!P1:P4", "D!P2:P4", "D!P2", "D!P1:P4*1", 'D!P1:P4&""', 'IF(D!P1:P4="","",D!P1:P4)', "TRANSPOSE(D!P1:P4)", "SORT(D!P1:P4)", 'FILTER(D!P1:P4,D!P1:P4<>"")',
  "UNIQUE(D!P1:P4)", "TOCOL(D!P1:P4,1)", "TOCOL(D!P1:P4)", "TAKE(D!P1:P4,-1)", "VSTACK(D!P2,1)", "HSTACK(D!P4,D!P1)", "D!P1:Q4", "CHOOSECOLS(D!P1:Q4,2)",
  "SORT(D!P1:P4,1,-1)", "SORTBY(D!Q1:Q4,D!P1:P4,-1)", "SORT(D!P1:Q4,2)", "SORT(D!P1:Q4,2,-1)",
  "INDEX(D!P1:P4,0,1)", "OFFSET(D!P1,1,0,3,1)", "ISBLANK(D!P1:P4)", "N(D!P2)", "T(D!Q3)", "D!Q1:Q4", "SORTBY(D!Q1:Q4,D!P1:P4)", "XLOOKUP(3,D!P1:P4,D!Q1:Q4)", "IFERROR(D!P1:P4,9)",
  // blocks among the arguments of the choosing functions (findings 8, 9)
  "CHOOSE({1,2},{1;2;3},{4;5;6})", "SUM(CHOOSE({1,2},{1;2;3},{4;5;6}))", "IFS(FALSE,0,{TRUE;FALSE},1,TRUE,2)", 'SWITCH({1,2},1,"a",2,"b")', "IF({TRUE,FALSE},{1;2},{3;4})",
  "CHOOSE(2,D!A1:A3,D!B1:B3)", "CHOOSE({1;2},D!A1,D!B1:C1)", 'IFS(D!A1:A3>3,"big",TRUE,"small")', 'SWITCH(D!A1:A3,1,"one",4,"four","other")',
];
/** Round 6, class D: huge, mostly empty ranges keep their true size (a whole column, 10,001 rows) wherever the size
 *  matters (each answers one value, so nothing spills over the next case). */
export const HUGE: string[] = [
  "TAKE(D!A1:A10001,-1)", "ROWS(TAKE(D!A1:A10001,10001))", "ROWS(DROP(D!A1:A10001,1))", "DROP(D!A1:A10001,10000)", "INDEX(D!A1:A10001,10001)", "ROWS(D!A1:A10001*1)",
  "SUM(D!A1:A10001)", "COUNTBLANK(D!A1:A10001)", "ROWS(OFFSET(D!A1,0,0,10001))", "SUM(--(SEQUENCE(10001)>D!A1:A10001))", "ROWS(SEQUENCE(10001)+D!A1:A10001)",
  "COUNT(D!A1:A10001)", "COUNTA(D!A1:A10001)", "ROWS(SORT(D!A1:A10001))", "INDEX(SORT(D!A1:A10001),1)", "ROWS(UNIQUE(D!A1:A10001))", "ROWS(FILTER(D!A1:A10001,D!A1:A10001<>\"\"))",
  "ROWS(D!A:A)", "TAKE(D!A:A,-1)", "ROWS(DROP(D!A:A,1))", "COUNTBLANK(D!A:A)", "INDEX(D!A:A,1048576)", "SUM(D!A:A)", "COLUMNS(D!1:1)", "TAKE(D!1:1,,-1)", "COUNTBLANK(D!1:1)",
  "ROWS(TAKE(D!A:A,5))", "COLUMNS(DROP(D!1:1,,16000))", "SUM(TAKE(D!A:A,3))", "MAX(D!A:A)", "MIN(D!A:A)", "AVERAGE(D!A:A)",
];
/** Formulas Excel reads the older ways: [formula, mode, rows, columns] (a plain one's block is its own cell). */
export const OLDER: [string, "cse" | "legacy", number, number][] = [
  ["D!A1:A3*2", "cse", 4, 1], ["D!A1:A3*2", "cse", 2, 1], ["D!A1:C1", "cse", 3, 3], ["D!A1:A3", "cse", 3, 2], ["TRANSPOSE(D!A1:A3)", "cse", 1, 3],
  ["SUM(D!A1:A3*D!B1:B3)", "cse", 1, 1], ["SUM(IF(D!A1:C3>4,1,0))", "cse", 1, 1], ["D!A1:C3+{10,20,30}", "cse", 3, 3], ["ROW(D!A1:A3)", "cse", 3, 1],
  ["MMULT(D!A1:C3,{1;1;1})", "cse", 3, 1], ['IF(D!P1:P4="","blank",D!P1:P4)', "cse", 4, 1], ["D!P1:P4", "cse", 4, 1], ["SEQUENCE(2,2)", "cse", 3, 3],
  ["1/D!A1:A3", "cse", 1, 1], ['D!A1:A3&"x"', "cse", 3, 1], ["LEN(D!H1:H4)", "cse", 4, 1], ["D!A1:A3", "cse", 1, 1], ["{1,2;3,4}", "cse", 3, 3],
  ["D!1:1", "legacy", 1, 1], ["D!1:1*2", "legacy", 1, 1], ["SUM(D!1:1)", "legacy", 1, 1], ["LEN(D!1:1)", "legacy", 1, 1], ['IF(D!1:1>1,"y","n")', "legacy", 1, 1],
  ["D!A1:C1", "legacy", 1, 1], ["D!A1:A3", "legacy", 1, 1], ["INDEX(D!A1:C3,2,0)", "legacy", 1, 1], ["MATCH(5,D!A2:C2,0)", "legacy", 1, 1],
  ["SUMPRODUCT(D!A1:A3*D!B1:B3)", "legacy", 1, 1], ["SUM(D!A1:A3*2)", "legacy", 1, 1], ["{1,2;3,4}", "legacy", 1, 1], ["SEQUENCE(3)", "legacy", 1, 1], ["D!B:B", "legacy", 1, 1],
];

/** The distributions (statistics round): each family's edges as Excel draws them (degrees of freedom cut to whole
 *  numbers or not, densities at 0, the probabilities 0 and 1, parameters at their limits), the tests' own rules, the
 *  binomial's ties (where the chance adds up to alpha exactly), and points far out in the tails and in the middle,
 *  where the answer is held to Excel's to 15 significant digits (DIGITS_AT: "digits: …" cases). */
export const DIGITS: string[] = [
  // degrees of freedom and other whole-number arguments given fractions; values past their limits
  "T.DIST(1,2.5,TRUE)", "T.DIST(1,2.5,FALSE)", "T.DIST.RT(1,2.5)", "T.DIST.2T(1,2.5)", "TDIST(1,2.5,1)", "TDIST(1,2,1.5)", "T.INV(0.75,2.5)", "T.INV.2T(0.5,2.5)", "TINV(0.5,2.5)",
  "T.DIST(1,0.5,TRUE)", "T.DIST(1,0.5,FALSE)", "T.DIST.RT(1,0.9)", "T.INV(0.75,0.9)", "T.DIST(-2,3,TRUE)", "T.DIST(-2,3,FALSE)", "T.DIST.RT(-2,3)", "T.DIST.2T(-2,3)",
  "TDIST(-1,3,2)", "TDIST(1,3,3)", "T.DIST(1,10000000001,TRUE)", "T.DIST.2T(1,10000000001)",
  "CHISQ.DIST(1,2.5,TRUE)", "CHISQ.DIST(1,2.5,FALSE)", "CHISQ.DIST.RT(1,2.5)", "CHIDIST(1,2.5)", "CHISQ.INV(0.5,2.5)", "CHISQ.INV.RT(0.5,2.5)", "CHIINV(0.5,2.5)",
  "CHISQ.DIST(1,10000000000,TRUE)", "CHISQ.DIST(1,10000000001,TRUE)", "CHISQ.DIST.RT(1,10000000001)", "CHIDIST(1,0.5)",
  "CHISQ.DIST(0,1,FALSE)", "CHISQ.DIST(0,2,FALSE)", "CHISQ.DIST(0,3,FALSE)", "CHISQ.DIST(-1,2,TRUE)",
  "F.DIST(1,2.5,3.5,TRUE)", "F.DIST(1,2.5,3.5,FALSE)", "F.DIST.RT(1,2.5,3.5)", "FDIST(1,2.5,3.5)", "F.INV(0.5,2.5,3.5)", "F.INV.RT(0.5,2.5,3.5)", "FINV(0.5,2.5,3.5)",
  "F.DIST(0,1,3,FALSE)", "F.DIST(0,2,3,FALSE)", "F.DIST(0,3,3,FALSE)", "F.DIST(1,0.5,3,TRUE)", "F.DIST.RT(1,10000000000,3)", "F.DIST(1,10000000001,3,TRUE)", "F.DIST.RT(1,3,10000000001)",
  "GAMMA.DIST(0,0.5,1,FALSE)", "GAMMA.DIST(0,1,2,FALSE)", "GAMMA.DIST(0,2,1,FALSE)", "GAMMA.DIST(1,0,1,TRUE)", "GAMMA.DIST(1,1,0,TRUE)", "GAMMA.INV(0.5,0,1)", "GAMMA.INV(0.5,1,0)",
  "BETA.DIST(0,0.5,1,FALSE)", "BETA.DIST(0,1,2,FALSE)", "BETA.DIST(1,2,1,FALSE)", "BETA.DIST(1,2,0.5,FALSE)", "BETA.DIST(2,2,3,TRUE,1,3)", "BETA.DIST(2,2,3,FALSE,1,3)",
  "BETA.DIST(1,2,3,TRUE,1,1)", "BETA.DIST(2,2,3,TRUE,3,1)", "BETADIST(2,2,3,1,3)", "BETA.INV(0.5,2,3,1,3)", "BETAINV(0.5,2,3,1,3)", "BETA.INV(0.5,2,3,3,1)", "BETA.INV(0.5,2,3,1,1)",
  "WEIBULL.DIST(0,0.5,1,FALSE)", "WEIBULL.DIST(0,1,2,FALSE)", "WEIBULL.DIST(0,2,1,FALSE)", "EXPON.DIST(0,2,FALSE)", "EXPON.DIST(-1,2,TRUE)", "EXPON.DIST(1,0,TRUE)",
  "LOGNORM.DIST(2,0,1,FALSE)", "LOGNORM.DIST(2,0,0,TRUE)", "LOGNORM.INV(0.3,1,2)", "NORM.DIST(1,0,0,TRUE)", "NORM.DIST(1,2,3,FALSE)", "NORM.INV(0.3,1,0)",
  "POISSON.DIST(2.7,2,FALSE)", "POISSON.DIST(2,0,FALSE)", "POISSON.DIST(0,0,FALSE)", "POISSON.DIST(2,-1,TRUE)", "POISSON.DIST(-1,2,TRUE)",
  "BINOM.DIST(2.7,10.9,0.5,FALSE)", "BINOM.DIST(3,10,0,FALSE)", "BINOM.DIST(0,10,0,FALSE)", "BINOM.DIST(10,10,1,TRUE)", "BINOM.DIST(3,10,1,TRUE)",
  "BINOM.DIST.RANGE(10.9,0.5,2.7,5.5)", "BINOM.DIST.RANGE(10,0.5,5,3)", "BINOM.DIST.RANGE(10,0.5,5,11)", "BINOM.DIST.RANGE(0,0.5,0)",
  "BINOM.INV(10.9,0.5,0.5)", "BINOM.INV(10,0,0.5)", "BINOM.INV(0,0.5,0.5)", "BINOM.INV(-1,0.5,0.5)",
  "NEGBINOM.DIST(2.7,3.9,0.5,FALSE)", "NEGBINOM.DIST(0,1,0.5,FALSE)", "NEGBINOM.DIST(2,0,0.5,FALSE)", "NEGBINOM.DIST(2,3,1,FALSE)", "NEGBINOM.DIST(2,3,0,FALSE)", "NEGBINOMDIST(2,3,1)",
  "CONFIDENCE.T(0.05,1,10.7)", "CONFIDENCE.NORM(0.05,1,10.7)", "CONFIDENCE.NORM(0.05,1,0.5)", "CONFIDENCE.T(0.05,1,1.9)", "HYPGEOM.DIST(2.7,4.5,5.9,10.2,FALSE)",
  "GAMMALN(0.5)", "GAMMALN(1.0001)", "GAMMALN(2.0001)", "GAMMALN(1000.5)", "GAMMALN(0.00001)", "GAMMALN(171.7)", "GAMMALN(1E+300)", "GAUSS(0.1)", "GAUSS(-3)", "PHI(0.5)", "PHI(40)",
  // the tests
  "T.TEST({1,2,4,7},{3,3,5,10},2,1)", "T.TEST({1,2,4,7},{3,3,5,10},1,2)", "T.TEST({1,2,4,7},{3,3,5,10,12},2,3)", "T.TEST({1,2,4,7},{3,3,5,10,12},1,3)",
  'T.TEST({1,2,"a",7},{3,3,5,10},2,1)', "T.TEST({1,2,4,7},{3,3,5,10},2.9,2.9)", "F.TEST({1,2,4,7},{3,3,5,10,12})", "F.TEST({1,1},{2,3})",
  "CHISQ.TEST({1,2;3,4},{2,2;2,4})", "CHISQ.TEST({1,2,3},{1,0,3})", "CHISQ.TEST({1},{1})", "CHISQ.TEST({1,2},{-1,3})", 'CHISQ.TEST({1,"a",3},{1,2,4})',
  // ties: the binomial's cumulative chance exactly alpha
  ...[1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31, 33, 35, 37, 39, 41].map((n) => `BINOM.INV(${n},0.5,0.5)`),
  ...[[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [6, 13]].map(([k, n]) => `BINOM.DIST(${k},${n},0.5,TRUE)`),
  ...[1, 3, 5, 7].flatMap((n) => Array.from({ length: n + 1 }, (_, k) => `BINOM.DIST(${k},${n},0.5,FALSE)`)),
  "BINOM.INV(4,0.5,0.3125)", "BINOM.INV(4,0.5,0.6875)", "BINOM.INV(2,0.5,0.25)", "BINOM.INV(2,0.5,0.75)", "BINOM.INV(3,0.5,0.125)", "BINOM.INV(3,0.5,0.875)", "BINOM.INV(10,0.5,0.0546875)",
  "BINOM.INV(2,0.25,0.5625)", "BINOM.INV(3,0.25,0.421875)", "BINOM.INV(1,0.25,0.75)", "BINOM.INV(1,0.75,0.25)", "BINOM.INV(5,0.2,0.32768)", "BINOM.INV(5,0.5,0.03125)", "BINOM.INV(5,0.5,0.96875)",
  "BINOM.INV(6,0.5,0.015625)", "CRITBINOM(1,0.5,0.5)", "BINOM.DIST.RANGE(1,0.5,0)", "BINOM.DIST.RANGE(3,0.5,0,1)",
  // 15 significant digits: far tails, the middle, large parameters
  "NORM.S.DIST(-10,TRUE)", "NORM.S.DIST(-20,TRUE)", "NORM.S.DIST(-37,TRUE)", "NORM.S.DIST(-38.5,TRUE)", "NORM.S.DIST(0.1,TRUE)", "NORM.S.DIST(1E-10,TRUE)", "NORM.S.DIST(8,TRUE)",
  "NORM.S.DIST(-1.5,FALSE)", "NORM.S.DIST(30,FALSE)", "NORM.S.INV(1E-10)", "NORM.S.INV(1E-300)", "NORM.S.INV(0.999999)", "NORM.S.INV(0.6)", "NORM.S.INV(0.5000001)", "NORM.S.INV(0.025)",
  "NORM.DIST(130,100,15,TRUE)", "NORM.INV(0.9,100,15)", "LOGNORM.DIST(5,1,0.5,TRUE)", "LOGNORM.INV(0.9,1,0.5)",
  "CHISQ.DIST.RT(100,3)", "CHISQ.DIST.RT(1000,10)", "CHISQ.DIST(0.001,3,TRUE)", "CHISQ.DIST(1000,1000,TRUE)", "CHISQ.INV.RT(1E-10,5)", "CHISQ.INV(0.001,1)", "CHISQ.INV(0.999,100)", "CHISQ.INV.RT(0.05,1000)",
  "T.DIST.RT(10,5)", "T.DIST.2T(30,2)", "T.DIST(1.5,1000,TRUE)", "T.DIST(0.001,7,TRUE)", "T.INV.2T(1E-8,4)", "T.INV(0.999,30)", "T.INV(0.6,1)", "T.INV(0.75,2)", "T.INV.2T(0.05,120)",
  "F.DIST.RT(50,3,7)", "F.DIST(0.01,4,9,TRUE)", "F.INV.RT(0.000001,4,9)", "F.INV(0.95,10,20)", "F.DIST.RT(1.5,100,200)", "F.DIST(2,1,1,TRUE)",
  "BETA.DIST(0.001,0.5,0.5,TRUE)", "BETA.DIST(0.999,2,3,TRUE)", "BETA.DIST(0.3,200,300,TRUE)", "BETA.INV(0.000001,2,3)", "BETA.INV(0.999,0.5,5)", "BETA.DIST(0.4,2.5,3.5,FALSE)",
  "GAMMA.DIST(50,3,2,TRUE)", "GAMMA.DIST(0.001,0.5,1,TRUE)", "GAMMA.DIST(10,2.5,3,FALSE)", "GAMMA.INV(0.999,5,2)", "GAMMA.INV(1E-8,0.5,1)", "GAMMA.DIST(1000,1000,1,TRUE)",
  "EXPON.DIST(1E-10,2,TRUE)", "EXPON.DIST(30,2,TRUE)", "WEIBULL.DIST(0.00001,2,3,TRUE)", "WEIBULL.DIST(2,1.5,3,FALSE)",
  "POISSON.DIST(50,10,TRUE)", "POISSON.DIST(3,10,TRUE)", "POISSON.DIST(100,100,FALSE)", "POISSON.DIST(1000,1000,TRUE)",
  "BINOM.DIST(500,1000,0.5,TRUE)", "BINOM.DIST(30,1000,0.01,FALSE)", "BINOM.DIST(3,50,0.3,TRUE)", "BINOM.DIST(45,50,0.3,TRUE)", "BINOM.DIST(2,10,0.5,FALSE)", "BINOM.DIST(7,20,0.35,FALSE)",
  "NEGBINOM.DIST(10,5,0.3,TRUE)", "NEGBINOM.DIST(10,5,0.3,FALSE)", "NEGBINOM.DIST(100,50,0.5,TRUE)", "HYPGEOM.DIST(10,50,200,1000,TRUE)", "HYPGEOM.DIST(10,50,200,1000,FALSE)",
  "CONFIDENCE.NORM(0.01,2.5,50)", "CONFIDENCE.T(0.01,2.5,50)", "CONFIDENCE.T(0.05,1,2)", "GAMMA(0.5)", "GAMMA(171.5)", "GAMMA(-1.5)", "GAMMA(0.00001)", "FISHER(0.3)", "FISHERINV(0.3)",
];

/** The Analysis ToolPak's money functions (statistics round): every one of them on each day-count basis, with the
 *  dates that make them work hardest (month ends, February, a leap year, odd first and last periods, a bond inside its
 *  last period), their own rules for bad arguments, and the guesses XIRR starts from ("money: …" cases). */
const B5 = [0, 1, 2, 3, 4];
export const MONEY: string[] = [
  // ACCRINT(issue, first_interest, settlement, rate, par, frequency, [basis], [calc_method])
  ...B5.flatMap((b) => [`ACCRINT(45000,45100,45200,0.05,1000,2,${b})`, `ACCRINT(45000,45100,45200,0.05,1000,2,${b},FALSE)`, `ACCRINT(45000,45300,45200,0.05,1000,2,${b})`,
    `ACCRINT(44000,45100,45200,0.05,1000,4,${b})`, `ACCRINT(44000,45100,45200,0.05,1000,4,${b},FALSE)`, `ACCRINT(44957,45046,45169,0.05,1000,4,${b})`, `ACCRINT(44985,45016,45351,0.07,500,1,${b})`]),
  "ACCRINT(45000,45100,45000,0.05,1000,2)", "ACCRINT(45200,45100,45000,0.05,1000,2)", "ACCRINT(45000,45100,45200,0,1000,2)", "ACCRINT(45000,45100,45200,-0.05,1000,2)",
  "ACCRINT(45000,45100,45200,0.05,0,2)", "ACCRINT(45000,45100,45200,0.05,1000,3)", "ACCRINT(45000,45100,45200,0.05,1000,2,5)", "ACCRINT(45000,45100,45200,0.05,1000,2,-1)",
  "ACCRINT(45000.7,45100.2,45200.9,0.05,1000,2,1.9)", "ACCRINT(45000,45100,45200,0.05,1000,2,0,0)", "ACCRINT(45000,44000,45200,0.05,1000,2,1)", "ACCRINT(45000,45100,45200,0.05,1000,2.9)",
  // ACCRINTM, DISC, PRICEDISC, INTRATE, RECEIVED, YIELDDISC, PRICEMAT, YIELDMAT
  ...B5.flatMap((b) => [`ACCRINTM(45000,46000,0.05,1000,${b})`, `DISC(45000,46000,97,100,${b})`, `PRICEDISC(45000,46000,0.05,100,${b})`, `INTRATE(45000,46000,1000,1050,${b})`,
    `RECEIVED(45000,46000,1000,0.05,${b})`, `YIELDDISC(45000,46000,97,100,${b})`, `PRICEMAT(45000,46000,44900,0.05,0.06,${b})`, `YIELDMAT(45000,46000,44900,0.05,99,${b})`,
    `DISC(44900,45400,97,100,${b})`, `PRICEDISC(43000,47000,0.05,100,${b})`, `ACCRINTM(44985,45351,0.05,1000,${b})`]),
  "DISC(0,46000,97,100,1)", "PRICEDISC(0,46000,0.05,100,1)", "DISC(-1,46000,97,100)", "DISC(46000,46000,97,100)", "DISC(45000,46000,0,100)", "DISC(45000,46000,97,0)",
  "ACCRINTM(45000,45000,0.05,1000)", "ACCRINTM(0,45000,0.05,1000)", "INTRATE(45000,46000,0,1050)", "RECEIVED(45000,46000,1000,1)", "YIELDMAT(45000,46000,46100,0.05,99)",
  // the coupon dates: a month-end maturity and another, each frequency
  ...["COUPDAYBS", "COUPDAYS", "COUPDAYSNC", "COUPNCD", "COUPNUM", "COUPPCD"].flatMap((f) => [
    ...B5.map((b) => `${f}(45000,46022,2,${b})`), ...B5.map((b) => `${f}(45000,46000,2,${b})`), `${f}(45000,46022,1,1)`, `${f}(45000,46022,4,1)`, `${f}(44985,45351,4,0)`, `${f}(45016,46022,4,0)`,
    `${f}(46022,46022,2)`, `${f}(45000,46022,3)`]),
  // bonds: PRICE, YIELD, DURATION, MDURATION over whole periods, inside the last one, and the odd periods
  ...B5.flatMap((b) => [`PRICE(45000,47118,0.05,0.06,100,2,${b})`, `YIELD(45000,47118,0.05,95,100,2,${b})`, `DURATION(45000,47118,0.05,0.06,2,${b})`, `MDURATION(45000,47118,0.05,0.06,2,${b})`,
    `PRICE(45000,45200,0.05,0.06,100,2,${b})`, `YIELD(45000,45200,0.05,99.5,100,2,${b})`,
    `ODDFPRICE(45000,47118,44900,45107,0.05,0.06,100,2,${b})`, `ODDFYIELD(45000,47118,44900,45107,0.05,98,100,2,${b})`, `ODDFPRICE(45000,47118,44500,45291,0.05,0.06,100,2,${b})`,
    `ODDLPRICE(46900,47118,46752,0.05,0.06,100,2,${b})`, `ODDLYIELD(46900,47118,46752,0.05,99,100,2,${b})`]),
  "PRICE(45000,47118,0.05,0.06,100,1)", "PRICE(45000,47118,0.05,0.06,100,4)", "YIELD(45000,47118,0.05,95,100,4)", "PRICE(45000,47118,-0.05,0.06,100,2)", "PRICE(45000,47118,0.05,0.06,0,2)",
  "YIELD(45000,47118,0.05,0,100,2)", "DURATION(45000,47118,0.05,0.06,3)", "PRICE(47118,45000,0.05,0.06,100,2)", "ODDFPRICE(45000,47118,45100,45107,0.05,0.06,100,2)", "ODDLPRICE(46900,47118,46950,0.05,0.06,100,2)",
  // depreciation
  ...[0, 1, 2, 3, 4, 5, 6].flatMap((p) => [`AMORDEGRC(2400,39679,39813,300,${p},0.15,1)`, `AMORLINC(2400,39679,39813,300,${p},0.15,1)`]),
  ...B5.flatMap((b) => [`AMORDEGRC(2400,39679,39813,300,1,0.15,${b})`, `AMORLINC(2400,39679,39813,300,1,0.15,${b})`]), "AMORDEGRC(2400,39679,39813,300,1,0.5,1)", "AMORDEGRC(2400,39679,39813,300,1,0.3,1)",
  "DDB(10000,1000,5,0.5)", "DDB(10000,1000,5,1.5)", "DDB(10000,1000,5,5.5)", "DDB(10000,1000,5,6)", "DDB(10000,1000,5,0)", "DDB(10000,1000,5,-1)", "DDB(10000,1000,5,3,1.5)", "DDB(10000,1000,5,2,0)",
  // the rest
  "FVSCHEDULE(1000,TRUE)", 'FVSCHEDULE(1000,"0.1")', "FVSCHEDULE(1000,{0.1,0.2})", "FVSCHEDULE(1000,D!P1:P4)", "FVSCHEDULE(1000,D!Q1:Q4)", "FVSCHEDULE(TRUE,0.1)", "FVSCHEDULE(1000,0.1)",
  'CUMIPMT(0.05,10,1000,1,"abc",0)', 'CUMPRINC(0.05,10,1000,"1",3,0)', "CUMIPMT(0.05,10.9,1000,1.9,3.9,0)", "CUMPRINC(0.05,10,1000,2,3,1)", "CUMIPMT(0.05,10,1000,1,3,TRUE)", "CUMIPMT(0.05,10,1000,0,3,0)",
  ...[-0.99, -0.9, -0.7, -0.6, -0.51, -0.5, -0.49, -0.4, -0.3, -0.2, 0, 0.5, 1, 2, 3, 4, 5, 6, 8, 10, 20, 50, 100].map((g) => `XIRR({-100,50,60},{45000,45100,45200},${g})`),
  "XIRR({-1000,300,400,500},{45000,45200,45400,45800})", "XIRR({-1000,300,400,500},{45000,45200,45400,45800},2)", "XIRR({1000,-300,-400,-500},{45000,45200,45400,45800})", "XIRR({-100,110},{45000,45365})",
  "XIRR({-100,50},{45000,45100})", "XIRR({100,50},{45000,45100})", "XIRR({-100,50,60},{45100,45000,45200})", "XIRR({-100,50,60},{45000,45100,44900})", "XNPV(0.1,{-100,50,60},{45100,45000,45200})",
  // (the second look: what the first left open)
  ...[0, 4].flatMap((b) => [`COUPDAYSNC(44985,45823,4,${b})`, `COUPDAYBS(44985,45823,4,${b})`, `COUPDAYSNC(44957,45823,4,${b})`, `COUPDAYBS(44957,45823,4,${b})`, `COUPDAYSNC(45351,46022,2,${b})`, `COUPDAYBS(45351,46022,2,${b})`]),
  ...B5.flatMap((b) => [`PRICEMAT(45350,45699,45300,0.05,0.06,${b})`, `YIELDMAT(45350,45699,45300,0.05,99,${b})`, `ODDFPRICE(45050,47118,45000,45107,0.05,0.06,100,2,${b})`, `ODDFYIELD(45050,47118,45000,45107,0.05,98,100,2,${b})`,
    `ODDLPRICE(46990,47088,46934,0.05,0.06,100,2,${b})`, `ODDLYIELD(46990,47088,46934,0.05,99,100,2,${b})`, `ODDFPRICE(45000,47088,44910,45107,0.06,0.05,100,4,${b})`]),
  ...[45047, 45100, 45108, 45283, 45306, 45474].flatMap((d) => [`ACCRINT(45000,45100,${d},0.05,1000,2,1)`, `ACCRINT(45000,45100,${d},0.05,1000,2,1,FALSE)`, `ACCRINT(45000,45100,${d},0.05,1000,2,0,FALSE)`]),
  ...[1, 0].flatMap((b) => [`ACCRINT(44000,45100,45100,0.05,1000,4,${b},FALSE)`, `ACCRINT(44000,45100,45047,0.05,1000,4,${b},FALSE)`, `ACCRINT(45000,44571,45200,0.05,1000,2,${b},FALSE)`,
    `ACCRINT(44957,45046,45169,0.05,1000,4,${b},FALSE)`, `ACCRINT(44957,45046,45291,0.05,1000,4,${b})`, `ACCRINT(44957,45046,45291,0.05,1000,4,${b},FALSE)`, `ACCRINT(44985,45016,45351,0.07,500,1,${b},FALSE)`,
    `ACCRINT(44206,44752,44774,0.05,1000,2,${b})`, `ACCRINT(44206,44752,44774,0.05,1000,2,${b},FALSE)`, `ACCRINT(44206,44752,45382,0.05,1000,2,${b})`, `ACCRINT(44206,44752,45382,0.05,1000,2,${b},FALSE)`,
    `ACCRINT(45245,45382,45535,0.05,1000,12,${b})`, `ACCRINT(45000,45100,45200,0.05,1000,1,${b})`]),
  ...[-0.1, -0.01, -0.0001].map((g) => `XIRR({-100,50,60},{45000,45100,45200},${g})`), "XIRR({-100,50},{45000,45100},-0.5)", "XIRR({-100,50},{45000,45100},-0.9)", "XIRR({-100,50},{45000,45100},0.5)",
  "XIRR({-100,50},{45000,45100},5)", "XIRR({-100,-50,300},{45000,45100,45400},-0.5)", "XIRR({-100,30,40,50},{45000,45200,45400,45600},0.01)",
  ...[0.34, 0.33, 0.3, 0.26, 0.25, 0.22, 0.2, 0.18, 1 / 6, 0.16, 0.1].map((r) => `AMORDEGRC(2400,39679,39813,300,1,${r},1)`), "AMORDEGRC(2400,39813,39679,300,1,0.15,1)", "AMORLINC(2400,39813,39679,300,1,0.15,1)",
  "AMORDEGRC(2400,39679,39813,3000,1,0.15,1)", "AMORLINC(2400,39679,39813,300,7,0.15,1)", "AMORDEGRC(2400,39679,39813,300,7,0.15,1)", "AMORLINC(2400,39679,39813,300,1.9,0.15,1)", "AMORDEGRC(2400,39679,39813,300,1.9,0.15,1)",
  "DDB(10000,1000,5,4.5)", "DDB(10000,1000,5,5)", "DDB(10000,1000,5,0.0001)", "DDB(10000,9000,5,1.5)", "DDB(10000,1000,5.5,5.2)", "DDB(10000,1000,5,2.5,3)",
  "CUMIPMT(0.05,10,1000,1.2,1.8,0)", "CUMIPMT(0.05,10,1000,2,10.5,0)", "CUMPRINC(0.05,10.9,1000,1.9,3.9,1)", "CUMIPMT(0.05,10,1000,1,10,1)", "CUMIPMT(0.05,10,1000,3,2,0)",
  'FVSCHEDULE("1000",0.1)', 'FVSCHEDULE(1000,{0.1,"0.2"})', "FVSCHEDULE(1000,D!E1)",
  // (the third look) AMORDEGRC to the end of a short life and with salvage that stops it early; PRICE and YIELD with one
  // period left
  ...[0, 1, 2, 3].map((p) => `AMORDEGRC(2400,39679,39813,300,${p},0.34,1)`), ...[0, 1, 2, 3, 4].map((p) => `AMORDEGRC(2400,39679,39813,300,${p},0.3,1)`),
  ...[3, 4, 5, 6, 7, 8].map((p) => `AMORDEGRC(2400,39679,39813,0,${p},0.15,1)`), ...[1, 2, 3].map((p) => `AMORDEGRC(2400,39679,39813,1500,${p},0.15,1)`),
  ...[1, 2].map((p) => `AMORDEGRC(2400,39679,39813,300,${p},0.4,1)`), ...[0, 1, 2].map((p) => `AMORLINC(2400,39679,39813,2300,${p},0.15,1)`),
  ...B5.flatMap((b) => [`PRICE(45000,45100,0.05,0.06,100,2,${b})`, `YIELD(45000,45100,0.05,99.5,100,2,${b})`, `DURATION(45000,45100,0.05,0.06,2,${b})`]),
];

/** Review round 7: the t density at huge degrees of freedom (to 10^10, where two log-gammas of 10^11 used to be
 *  subtracted), either side of 50 (where the engine changes how it works the gamma ratio out), and other densities with
 *  huge parameters, held to 15 significant digits ("round 7: …" cases). */
export const ROUND7: string[] = [
  ...[[1, 1e10], [0, 1e10], [2.5, 1e10], [8, 1e10], [-3, 1e8], [1, 1e6], [0.5, 1000], [1, 49], [1, 50], [1, 51], [5, 51], [40, 60], [0.1, 3e9], [1, 12345], [1, 2], [0.3, 7], [9, 13], [1, 1]]
    .map(([t, n]) => `T.DIST(${t},${String(n).toUpperCase().replace("E+", "E")},FALSE)`),
  "T.DIST(1,1E10,TRUE)", "T.DIST(2.5,1E10,TRUE)", "T.DIST(-3,1E8,TRUE)", "TDIST(2,1E9,2)", "T.INV(0.975,1E10)",
  "F.DIST(1,1E8,1E8,FALSE)", "F.DIST(0.9,1E6,2E6,FALSE)", "CHISQ.DIST(1E8,1E8,FALSE)", "BETA.DIST(0.5,1E8,1E8,FALSE)", "GAMMA.DIST(1E9,1E9,1,FALSE)",
];
/** Review round 7: the money functions in a 1904 workbook (old Mac Excel's calendar, its day 0 being 1 January 1904),
 *  which has an oracle workbook of its own ("1904: …" cases, excel-fn-oracle-1904.json.gz): coupon schedules reaching
 *  back before 1 January 1904 (still well after Excel's day 0 on the true calendar), and the same calendar dates as some
 *  of the 1900 cases (each serial 1,462 less), which must give the same answers. */
export const MONEY_1904: string[] = [
  ...["COUPNUM", "COUPPCD", "COUPNCD", "COUPDAYBS", "COUPDAYS", "COUPDAYSNC"].flatMap((f) => [`${f}(31,1000,2,1)`, `${f}(0,1000,2,0)`, `${f}(100,2000,4,1)`, `${f}(-5,1000,2)`, `${f}(200,1000,2,0)`]),
  ...[0, 1].flatMap((b) => [`PRICE(31,1000,0.05,0.06,100,2,${b})`, `YIELD(31,1000,0.05,99,100,2,${b})`, `DURATION(31,1000,0.05,0.06,2,${b})`, `MDURATION(31,1000,0.05,0.06,2,${b})`, `PRICE(0,1000,0.05,0.06,100,2,${b})`, `PRICE(200,1000,0.05,0.06,100,2,${b})`]),
  "ODDFPRICE(40,1500,10,200,0.05,0.06,100,2,1)", "ODDFYIELD(40,1500,10,200,0.05,98,100,2,0)", "ODDLPRICE(300,500,100,0.05,0.06,100,2,1)", "ODDLPRICE(60,200,20,0.05,0.06,100,2,0)", "ODDLYIELD(60,200,20,0.05,99,100,2,0)",
  ...[0, 1, 2].flatMap((b) => [`ACCRINT(10,100,300,0.05,1000,2,${b})`, `ACCRINT(10,100,300,0.05,1000,2,${b},FALSE)`, `ACCRINT(0,182,400,0.05,1000,2,${b})`, `ACCRINT(5,30,60,0.05,1000,4,${b})`, `ACCRINT(200,400,500,0.05,1000,2,${b})`]),
  ...[0, 1, 3].flatMap((b) => [`PRICE(43538,45656,0.05,0.06,100,2,${b})`, `YIELD(43538,45656,0.05,95,100,2,${b})`, `DURATION(43538,45656,0.05,0.06,2,${b})`, `ACCRINT(43538,43638,43738,0.05,1000,2,${b})`,
    `COUPDAYBS(43538,44560,2,${b})`, `COUPNUM(43538,44560,2,${b})`, `ODDFPRICE(43538,45656,43038,43829,0.05,0.06,100,2,${b})`, `ODDLPRICE(45438,45656,45290,0.05,0.06,100,2,${b})`,
    `PRICEMAT(43888,44237,43838,0.05,0.06,${b})`, `YEARFRAC(43538,44538,${b})`, `DISC(43538,44538,97,100,${b})`]),
  "AMORDEGRC(2400,38217,38351,300,1,0.15,1)", "AMORLINC(2400,38217,38351,300,1,0.15,1)", "AMORDEGRC(2400,100,300,300,1,0.15,1)", "AMORLINC(2400,100,300,300,1,0.15,1)",
  "XIRR({-100,50,60},{43538,43638,43738})", "YEARFRAC(0,1000,1)", "DISC(0,1000,97,100,1)", "PRICEDISC(0,1000,0.05,100,1)", "DAYS360(0,400)", "EDATE(0,1)", "EOMONTH(0,1)", "WEEKDAY(0)", "YEAR(0)", "DATE(1904,1,1)", "NETWORKDAYS(0,30)",
];
/** Review round 8: a third sheet E, holding something in rows 1 to 4 only, for whole columns read past their data
 *  (class B: COUNTIF(E!A:A,"") counts the million blanks below; a sum range on sheet D is read at the same offsets as
 *  the criteria on E, past where E ends), a small database (G:H) with its criteria (J1:J2, L1:L2), and defined names for
 *  INDIRECT (class D): a workbook one, one of sheet F's own, a block, a constant and a formula. Only the round-8
 *  oracle workbook has them ("round 8: …" cases, excel-fn-oracle-r8.json.gz). */
export const DATA_E: Record<string, string | number> = {
  A1: 1, A2: "a", A3: "b", C1: 10, C3: 30, C4: 40,
  G1: "k", H1: "v", G2: "ab", H2: 1, G3: "b", H3: 2, H4: 5, J1: "k", J2: "=", L1: "v", L2: ">1", N1: "k", N2: "a", P1: "k", P2: "ab", P3: "b", R1: "k",
  T1: "k", U1: "v", T2: "x", U2: 1, T4: "y", U4: 2, V1: "v", V2: "=",
};
export const NAMES_R8: { name: string; ref: string; local?: true }[] = [
  { name: "Amount", ref: "E!$C$1" }, { name: "Local", ref: "E!$C$3", local: true }, { name: "Block", ref: "E!$C$1:$C$4" }, { name: "Rate", ref: "0.05" }, { name: "Dyn", ref: "OFFSET(E!$C$1,0,0,2,1)" },
];
/** The round-8 cases. {row N} is the offset from the formula's own row to row N (0-based) of the sheet: an R1C1
 *  reference relative to the cell INDIRECT is in. */
export const ROUND8: string[] = [
  // B: whole columns past their data, criteria "", "=", "<>", "*" and the rest
  'COUNTIF(E!A:A,"")', 'COUNTIF(E!A:A,"=")', 'COUNTIF(E!A:A,"<>")', 'COUNTIF(E!A:A,"*")', 'COUNTIF(E!A:A,"<>*")', 'COUNTIF(E!A:A,"?*")', "COUNTIF(E!A:A,E!Z1)",
  'COUNTIF(E!1:1,"")', 'COUNTIF(E!A:C,"")', 'COUNTIF(E!A:A,"<>a")', 'COUNTIF(E!A:A,">0")', 'COUNTIF(E!A:A,"<>1")',
  'COUNTIFS(E!A:A,"",E!C:C,"")', 'COUNTIFS(E!A:A,"<>",E!C:C,"")', 'COUNTIFS(E!A:A,"",D!G:G,"<>")', 'COUNTIFS(E!A:A,"=",D!A:A,"=")', 'COUNTIFS(E!A:A,"*",E!C:C,"<>")',
  'SUMIF(E!A:A,"",E!C:C)', 'SUMIF(E!A:A,"",D!G:G)', 'SUMIF(E!A:A,"<>",D!G:G)', 'SUMIF(E!A:A,"*",D!G:G)', 'SUMIF(D!A:A,"",E!C:C)', 'SUMIF(E!A:A,"",D!G1)', 'SUMIF(E!A:A,"=",D!G:G)',
  'SUMIFS(D!G:G,E!A:A,"",E!C:C,"")', 'SUMIFS(D!G:G,E!A:A,"=")', 'SUMIFS(D!G:G,E!A:A,"<>")', 'AVERAGEIF(E!A:A,"",D!G:G)', 'AVERAGEIFS(D!G:G,E!A:A,"")', 'AVERAGEIF(E!A:A,"",E!C:C)',
  'MAXIFS(D!G:G,E!A:A,"")', 'MINIFS(D!G:G,E!A:A,"")', 'MAXIFS(D!G:G,E!A:A,"*")',
  "COUNTBLANK(E!A:C)", "COUNTBLANK(E!A:A)",
  'SUMPRODUCT(--(E!A:A=""))', 'SUMPRODUCT((E!A:A="")*1)', 'SUM(--(E!A:A=""))', "SUMPRODUCT(E!C:C,D!G:G)", 'SUMPRODUCT((E!A:A="")*(D!A:A=""))', 'COUNT(1/(E!A:A=""))',
  'SUM(E!C:C*(E!A:A=""))', 'MAX(--(E!A:A=""))', 'MIN(--(E!A:A=""))', 'AVERAGE(--(E!A:A=""))', 'COUNTA(--(E!A:A=""))', "SUM(ISBLANK(E!A:A)*1)", "SUM(LEN(E!A:A))", 'ROWS(E!A:A="")',
  // lookups on blanks, and a lookup and result range on different sheets
  'MATCH("",E!A:A,0)', "MATCH(E!Z1,E!A:A,0)", 'XMATCH("",E!A:A)', "XMATCH(E!Z1,E!A:A)", "XMATCH(E!Z1,E!A:A,0,-1)", 'XLOOKUP("",E!A:A,E!C:C)', "XLOOKUP(E!Z1,E!A:A,E!C:C)",
  'XLOOKUP(E!Z1,E!A:A,D!G:G,"none",0,-1)', 'XLOOKUP("b",E!A:A,D!G:G)', 'XLOOKUP("zz",E!A:A,D!G:G,"none")', 'XLOOKUP("*",E!A:A,D!G:G,"none",2)', 'VLOOKUP("",E!A:C,3,FALSE)',
  "VLOOKUP(E!Z1,E!A:C,3,FALSE)", 'INDEX(E!C:C,MATCH("b",E!A:A,0))', "XLOOKUP(E!Z1,E!A:A,E!A:A)",
  // the database functions over whole columns: criteria that match a blank key
  'DCOUNT(E!G:H,"v",E!J1:J2)', 'DSUM(E!G:H,"v",E!J1:J2)', 'DCOUNTA(E!G:H,"v",E!J1:J2)', 'DCOUNTA(E!G:H,"k",E!J1:J2)', 'DGET(E!G:H,"v",E!J1:J2)', 'DGET(E!G:H,"v",E!L1:L2)',
  'DAVERAGE(E!G:H,"v",E!J1:J2)', 'DMAX(E!G:H,"v",E!J1:J2)', 'DMIN(E!G:H,"v",E!J1:J2)', 'DPRODUCT(E!G:H,"v",E!J1:J2)',
  // the same over a block that runs past the data (are empty rows records?), text criteria (begins with), two rows of
  // criteria (either), the field by number, an empty criterion
  'DGET(E!G1:H10,"v",E!J1:J2)', 'DCOUNTA(E!G1:H10,"k",E!J1:J2)', 'DCOUNT(E!G1:H10,"v",E!R1:R2)', 'DCOUNT(E!G:H,"v",E!N1:N2)', 'DSUM(E!G:H,"v",E!P1:P3)', "DSUM(E!G:H,2,E!P1:P3)",
  'DSUM(E!G:H,"zz",E!P1:P3)', 'DCOUNT(E!G:H,"v",E!R1:R2)', 'DCOUNTA(E!G:H,"v",E!R1:R2)', 'DSTDEV(E!G:H,"v",E!R1:R2)', 'DVARP(E!G:H,"v",E!R1:R2)', 'DGET(E!G:H,"k",E!N1:N2)',
  'HLOOKUP(E!Z1,E!A1:C2,2,FALSE)', "E!Amount+0", "F!Local+0", "E!Local+0",
  // an empty row inside the data (T1:U4's row 3): a record or not
  'DGET(E!T1:U4,"k",E!V1:V2)', 'DCOUNTA(E!T1:U4,"k",E!R1:R2)', 'DCOUNT(E!T1:U4,"v",E!V1:V2)', 'DCOUNTA(E!T1:U4,"v",E!V1:V2)',
  // D: INDIRECT with defined names (the workbook's, sheet F's own, a block, a constant, a formula)
  'INDIRECT("Amount")', 'INDIRECT("amount")', 'INDIRECT("Local")', 'INDIRECT("F!Local")', 'INDIRECT("E!Local")', 'SUM(INDIRECT("Block"))', 'ROWS(INDIRECT("Block"))', 'INDIRECT("Rate")',
  'SUM(INDIRECT("Dyn"))', 'INDIRECT("Nope")', 'INDIRECT("Amount",FALSE)', 'INDIRECT("E!Amount")',
  // R1C1 (the a1 argument FALSE): absolute, relative to INDIRECT's own cell, mixed, rows, columns, ranges, past the edges
  'INDIRECT("E!R1C3",FALSE)', 'INDIRECT("E!R4C3",FALSE)', 'INDIRECT("R1C1",FALSE)', 'SUM(INDIRECT("E!R1C3:R4C3",FALSE))', 'SUM(INDIRECT("E!C3",FALSE))', 'SUM(INDIRECT("E!R4",FALSE))',
  'INDIRECT("E!R[{row 0}]C[1]",FALSE)', 'INDIRECT("E!R[{row 3}]C3",FALSE)', 'INDIRECT("E!R1C[1]",FALSE)', 'SUM(INDIRECT("E!R[{row 0}]:R[{row 3}]",FALSE))', 'SUM(INDIRECT("E!C[1]",FALSE))',
  'INDIRECT("E!R[{row -1}]C[1]",FALSE)', 'INDIRECT("E!RC[1]",FALSE)', 'INDIRECT("E!R[{row 2}]C",FALSE)', 'INDIRECT("e!r1c3",FALSE)', 'INDIRECT("E!R1048577C1",FALSE)', 'INDIRECT("E!R0C1",FALSE)',
  'INDIRECT("E!R1C16385",FALSE)', 'INDIRECT("E!R1C1:R2C1",FALSE)', 'INDIRECT("E!R1C1",0)', 'INDIRECT("E!R1C1",FALSE())', 'INDIRECT("E!R1C1",)',
  // the a1 argument, other sheets and strings that aren't references
  'INDIRECT("A1",FALSE)', 'INDIRECT("E!A1",FALSE)', 'INDIRECT("E!R1C1",TRUE)', 'INDIRECT("E!R1C1")', 'INDIRECT("E!A1",1)', 'INDIRECT("E!A1","x")', 'INDIRECT("E!A1",2)',
  "INDIRECT(\"'E'!C1\")", 'INDIRECT("e!c1")', 'INDIRECT("E!$C$1")', 'INDIRECT("")', 'INDIRECT("E!")', 'INDIRECT("E!XFE1")', 'INDIRECT("E!A0")', 'INDIRECT("Q!A1")', 'INDIRECT("E!C1:C4")',
  'SUM(INDIRECT("E!C:C"))', 'ROWS(INDIRECT("E!1:1"))', 'COLUMNS(INDIRECT("E!1:1"))', 'INDIRECT(" E!C1")', 'INDIRECT("E!C1 ")', 'INDIRECT("E!C1,E!C3")', 'INDIRECT("E!C1:E!C3")',
  "INDIRECT(E!A2)", 'INDIRECT("E!"&"C"&"1")', "INDIRECT(1)", "INDIRECT(TRUE)", 'INDIRECT("D!A1:A3")', 'INDIRECT("E!c$1")',
];
/** Review round 9: more on sheet E, from column AA (the round-8 cases don't read it): a database (AA1:AB5) and computed
 *  criteria beside it (class D: a formula under a heading that names no field, worked out for each record), columns with
 *  blanks among their values and below them (AO, AP: what the library is given of a block, class B), a sorted lookup
 *  table (AS:AT), a wide one (AV1:AX2), and a column holding one value (AZ; BA empty: Codex's round-9 cases). Only the
 *  round-9 oracle workbook has them, made from Excel's own re-save of the round-8 one (AGENTS.md §6m: only a file the
 *  app could have made goes to it). */
export const DATA_R9: Record<string, string | number> = {
  AA1: "Name", AB1: "Amount", AA2: "a", AB2: 5, AA3: "b", AB3: 15, AA4: "c", AB4: 8, AA5: "b", AB5: 2,
  AD1: "Check", AF1: "Name", AG1: "Big", AF2: "b", AH1: 4, AD4: "Check", AI1: "Amount", AJ1: "N", AK1: "E", AL1: "T", AM1: "Next",
  AO1: 1, AO2: 2, AO4: 4, AO5: 5, AO7: 7, AO8: 3, AP1: 2, AP3: 3, AP4: 5, AP5: 4, AP6: 6, AP8: 1,
  AS1: 10, AS2: 20, AS3: 30, AS4: 40, AS5: 50, AT1: "a", AT2: "b", AT3: "c", AT4: "d", AT5: "e", AV1: 1, AW1: 2, AX1: 3, AV2: "x", AW2: "y", AX2: "z", AZ1: 1,
};
/** …and its formulas (the computed criteria; AE1 is a blank heading). */
export const FORMULAS_R9: Record<string, string> = {
  AD2: "AB2>10", AE2: "AB2>$AH$1", AG2: "AB2>10", AD5: "AB2<3", AD6: 'AA2="c"', AI2: '">"&$AH$1', AJ2: "AB2-5", AK2: "1/(AB2-8)", AL2: 'IF(AB2>10,"yes","no")', AM2: "AB3>10",
};
export const ROUND9: string[] = [
  // D: computed criteria (a heading naming no field, a blank one; with a field's criterion; two rows; a field's heading
  // over a formula; a number, an error, text; a reference to the record after; a whole-column database)
  'DSUM(E!AA1:AB5,"Amount",E!AD1:AD2)', 'DCOUNT(E!AA1:AB5,"Amount",E!AE1:AE2)', 'DSUM(E!AA1:AB5,"Amount",E!AF1:AG2)', 'DSUM(E!AA1:AB5,"Amount",E!AD4:AD6)',
  'DSUM(E!AA1:AB5,"Amount",E!AI1:AI2)', 'DSUM(E!AA1:AB5,"Amount",E!AJ1:AJ2)', 'DSUM(E!AA1:AB5,"Amount",E!AK1:AK2)', 'DSUM(E!AA1:AB5,"Amount",E!AL1:AL2)',
  'DSUM(E!AA1:AB5,"Amount",E!AM1:AM2)', 'DSUM(E!AA:AB,"Amount",E!AD1:AD2)', 'DGET(E!AA1:AB5,"Name",E!AF1:AG2)', 'DCOUNTA(E!AA1:AB5,"Name",E!AD1:AD2)', 'DAVERAGE(E!AA1:AB5,2,E!AE1:AE2)',
  // B: what the library is given of a block with blanks among its values and below them
  "NPV(0.1,E!AO1:AO8)", "NPV(0.1,E!AO:AO)", "NPV(0.1,E!AO1:AO8,E!AP1:AP8)", "CORREL(E!AO1:AO8,E!AP1:AP8)", "CORREL(E!AO:AO,E!AP:AP)", "PEARSON(E!AO1:AO8,E!AP1:AP8)",
  "RSQ(E!AO1:AO8,E!AP1:AP8)", "SLOPE(E!AO1:AO8,E!AP1:AP8)", "INTERCEPT(E!AO1:AO8,E!AP1:AP8)", "STEYX(E!AO1:AO8,E!AP1:AP8)", "COVAR(E!AO1:AO8,E!AP1:AP8)",
  "COVARIANCE.S(E!AO1:AO8,E!AP1:AP8)", "FORECAST(3,E!AO1:AO8,E!AP1:AP8)", "SUMXMY2(E!AO1:AO8,E!AP1:AP8)", "SUMX2PY2(E!AO:AO,E!AP:AP)", "CORREL(E!AO1:AO3,D!A1:C1)",
  "AGGREGATE(12,6,E!AO1:AO8)", "AGGREGATE(12,6,E!AO:AO)", "AGGREGATE(14,6,E!AO:AO,2)", "AGGREGATE(1,6,E!AO:AO)", "AGGREGATE(16,6,E!AO1:AO8,0.5)",
  "Z.TEST(E!AO1:AO8,3)", "Z.TEST(E!AO:AO,3)", "Z.TEST(E!AO1:AO8,3,2)", "ZTEST(E!AO1:AO8,6)",
  "MATCH(100,E!AS:AS,1)", "MATCH(35,E!AS:AS,1)", "MATCH(100,E!AS1:AS20,1)", "MATCH(5,E!AS:AS,1)", "MATCH(35,E!AS:AS)", 'MATCH("c",E!AT:AT,0)',
  "VLOOKUP(100,E!AS:AT,2,TRUE)", "VLOOKUP(35,E!AS:AT,2)", "VLOOKUP(30,E!AS:AW,5,FALSE)", "HLOOKUP(2,E!AV1:BZ2,2,TRUE)", "HLOOKUP(10,E!AV1:BZ2,2,TRUE)",
  "LOOKUP(100,E!AS:AS)", "LOOKUP(35,E!AS:AS,E!AT:AT)", "LOOKUP(2,E!AV1:AX2)", "LOOKUP(25,E!AS1:AT5)", 'LOOKUP(2,1/(E!AT:AT="c"),E!AS:AS)',
  "LCM(E!AO1:AO8)", "GCD(E!AO1:AO8)", "IMSUM(E!AO1:AO8)", "MULTINOMIAL(E!AO1:AO8)", "AVEDEV(E!AO1:AO8)", "PROB(E!AO1:AO3,{0.5;0.25;0.25},1)",
  'TEXTJOIN(",",FALSE,E!AO1:AO8)', 'TEXTJOIN(",",TRUE,E!AO:AO)', 'TEXTJOIN(",",FALSE,E!AO:AO)', "CONCAT(E!AO1:AO8)", "CONCAT(1/3,TRUE)",
  'LEN(REPT("a",32767))', 'REPT("a",32768)', 'LEN(REPT("a",20000)&REPT("a",20000))', 'CONCAT(REPT("a",20000),REPT("a",20000))',
  "MMULT(TRANSPOSE(E!AO1:AO8),E!AP1:AP8)", "LINEST(E!AO1:AO8,E!AP1:AP8)", "CHOOSEROWS(E!AO1:AO8,3)",
  // B: Codex's round-9 cases, a whole column holding one value (and the stacking and filtering ones over it)
  "SUMPRODUCT(IFERROR(E!AZ1:AZ300000+E!BA1:BA400000,1))", 'SUMPRODUCT(CHOOSE(IF(E!AZ:AZ="",2,1),10,20))', "INDEX(E!AZ:AZ+1,2)", "SUMPRODUCT(TAKE(E!AZ:AZ+1,10))",
  "SUMPRODUCT(DROP(E!AZ:AZ+1,1048570))", "ROWS(HSTACK(E!AZ:AZ,1))", "ROWS(VSTACK(E!AZ:AZ,1))", "ROWS(UNIQUE(E!AZ:AZ))", 'ROWS(FILTER(E!AZ:AZ,E!AZ:AZ=""))', 'MATCH(TRUE,E!AZ:AZ="",0)',
  'XMATCH(1,--(E!AZ:AZ=""),0,-1)', 'MINA(--(E!AZ:AZ=""))', 'Z.TEST(--(E!AZ:AZ=""),1)', 'LEN(CONCAT(IF(E!AZ:AZ="","",E!AZ:AZ)))',
  // the t density near underflow (Codex round 9, finding 1)
  "T.DIST(38.55,2000,FALSE)", "T.DIST(30,2000,FALSE)", "T.DIST(-38.55,2000,FALSE)",
];
/** Review round 10, on sheet E from column BC: pairs with text, TRUE and FALSE among them (BC, BD), pairs that are all
 *  text (BH, BI), every x the same (BJ, BK), and an error in row 9 of BF, past where sheet D ends (its rows go to 7). */
export const DATA_R10: Record<string, string | number> = {
  BC1: 1, BC2: "a", BC3: 3, BC5: 5, BC6: 6, BC7: 8, BC8: "4", BD1: 2, BD2: 4, BD3: "b", BD4: 8, BD5: 9, BD7: 3, BD8: 5,
  BH1: "p", BH2: "q", BI1: 1, BI2: 2, BJ1: 4, BJ2: 4, BJ3: 4, BK1: 1, BK2: 2, BK3: 3, BF1: 1, BF2: 2,
};
/** …its formulas and its TRUE and FALSE (BC4 TRUE, BD6 FALSE, BF9 #DIV/0!). */
export const FORMULAS_R10: Record<string, string> = { BC4: "TRUE", BD6: "FALSE", BF9: "1/0" };
export const ROUND10: string[] = [
  // pairs where either isn't a number are left out (Microsoft's help on each: text, logical values or empty cells)
  ...["CORREL", "PEARSON", "RSQ", "SLOPE", "INTERCEPT", "STEYX", "COVAR", "COVARIANCE.P", "COVARIANCE.S", "SUMXMY2", "SUMX2MY2", "SUMX2PY2"].map((f) => `${f}(E!BC1:BC8,E!BD1:BD8)`),
  "FORECAST(2,E!BC1:BC8,E!BD1:BD8)", "FORECAST.LINEAR(2,E!BC1:BC8,E!BD1:BD8)", "CORREL(E!BC:BC,E!BD:BD)",
  'CORREL({1,"a",3,5},{2,4,TRUE,7})', 'SUMXMY2({1,2,"x"},{3,"y",5})', "SLOPE({1,2,3,4},{1,TRUE,3,5})",
  // too few pairs left, or no spread
  ...["CORREL", "RSQ", "SLOPE", "INTERCEPT", "STEYX", "COVAR", "COVARIANCE.S", "SUMXMY2"].map((f) => `${f}(E!BH1:BH2,E!BI1:BI2)`), "FORECAST(1,E!BH1:BH2,E!BI1:BI2)",
  "STEYX(E!BC1:BC5,E!BD1:BD5)", "COVARIANCE.S(E!BC1:BC2,E!BD1:BD2)", "CORREL(E!BK1:BK3,E!BJ1:BJ3)", "SLOPE(E!BK1:BK3,E!BJ1:BJ3)", "FORECAST(1,E!BK1:BK3,E!BJ1:BJ3)",
  // an error past where the other sheet ends
  "CORREL(E!BF:BF,D!A:A)", "SLOPE(E!BF:BF,D!A:A)", "SUMXMY2(E!BF:BF,D!A:A)",
  // one place taken out of a block's runs
  "TAKE(E!AZ:AZ+1,-1)", "DROP(E!AZ:AZ+1,1048575)", "INDEX(E!AZ:AZ+1,1048576)", 'N(TAKE(E!AZ:AZ="",-1))',
];
/** Review round 11, on a sheet H of its own (its hidden rows would hide sheet E's): A1:A8 with an error, a nested
 *  SUBTOTAL and AGGREGATE and a word, A9 a formula with the words SUBTOTAL( in a string, row 2 hidden by hand; a filter
 *  over C11:D17 showing only "a" (rows 13, 15 and 17 hidden by it, an error among them) with row 14 hidden by hand
 *  inside it (a file says only hidden: is it the filter's?); one-cell pairs in F1:G3 (numbers, a word, a blank). */
export const DATA_R11: Record<string, string | number> = {
  A1: 1, A2: 2, A3: 3, A5: 5, A7: "x", C11: "k", D11: "v", C12: "a", D12: 10, C13: "b", D13: 20, C14: "a", D14: 30, C15: "b", C16: "a", D16: 50, C17: "b", D17: 60,
  F1: 3, G1: 4, F2: "t", G2: 5, G3: 6,
};
export const FORMULAS_R11: Record<string, string> = { A4: "1/0", A6: "SUBTOTAL(9,A1:A2)", A8: "AGGREGATE(9,6,A1:A3)", A9: 'LEN("SUBTOTAL(x)")', D15: "1/0" };
/** Sheet H's hidden rows and filter, the same here and in the workbook Excel gets. */
export function sheetR11(b: Book, si: number): Book {
  b = ops.setFilter(b, si, { r1: 10, c1: 2, r2: 16, c2: 3 });
  b = ops.setFilterRule(b, si, 2, { only: ["a"] });
  return ops.setHidden(b, si, "row", [1, 13], true);
}
const OPTS = [0, 1, 2, 3, 4, 5, 6, 7];
export const ROUND11: string[] = [
  // AGGREGATE's options over a row hidden by hand, errors and nested totals; its 19 functions; more than one reference
  ...OPTS.map((o) => `AGGREGATE(9,${o},H!A1:A3)`), ...OPTS.map((o) => `AGGREGATE(9,${o},H!A1:A8)`),
  ...Array.from({ length: 13 }, (_, i) => `AGGREGATE(${i + 1},7,H!A1:A8)`), ...Array.from({ length: 13 }, (_, i) => `AGGREGATE(${i + 1},6,H!A1:A8)`),
  "AGGREGATE(14,6,H!A1:A8,2)", "AGGREGATE(15,7,H!A1:A8,1)", "AGGREGATE(16,6,H!A1:A8,0.5)", "AGGREGATE(17,6,H!A1:A8,1)", "AGGREGATE(18,7,H!A1:A8,0.5)", "AGGREGATE(19,6,H!A1:A8,3)",
  "AGGREGATE(14,5,H!A1:A3,1)", "AGGREGATE(14,4,H!A1:A8,1)", "AGGREGATE(14,6,H!A1:A8,{1,2})", "SUM(AGGREGATE(14,6,H!A1:A8,{1,2}))",
  "AGGREGATE(9,7,H!A1:A3,H!A5)", "AGGREGATE(9,3,H!A1:A3,H!D12:D14)", "AGGREGATE(4,6,H!A1:A8,H!D12:D17)",
  // the array form: hidden rows can't be left out of an array
  "AGGREGATE(4,6,H!A1:A5*2)", "AGGREGATE(14,6,H!A1:A5*2,1)", "AGGREGATE(14,5,H!A1:A3*1,1)", "AGGREGATE(9,6,{1,2,3})", "AGGREGATE(14,6,{1,#N/A,3},1)",
  // a filter's rows, and a row hidden by hand inside the filter
  ...OPTS.map((o) => `AGGREGATE(9,${o},H!D12:D17)`), "AGGREGATE(2,5,H!D12:D17)", "AGGREGATE(3,5,H!C12:D17)", "AGGREGATE(4,1,H!D12:D17)", "AGGREGATE(14,5,H!D12:D17,1)", "AGGREGATE(14,7,H!D12:D17,1)",
  // nested totals: does SUBTOTAL leave out an AGGREGATE? the words SUBTOTAL( in a string are no call (A9)
  "SUBTOTAL(9,H!A5:A9)", "SUBTOTAL(109,H!A5:A9)", "AGGREGATE(9,4,H!A5:A9)", "AGGREGATE(9,2,H!A5:A9)",
  "SUBTOTAL(9,H!D12:D17)", "SUBTOTAL(109,H!D12:D17)", "SUBTOTAL(9,H!A1:A3)", "SUBTOTAL(109,H!A1:A3)", "SUBTOTAL(2,H!D12:D17)", "SUBTOTAL(103,H!C12:C17)", "SUBTOTAL(3,H!C12:C17)",
  // what's wrong
  "AGGREGATE(20,6,H!A1:A8)", "AGGREGATE(9,8,H!A1:A8)", "AGGREGATE(14,6,H!A1:A8)", "AGGREGATE(1,6,H!A7)", "AGGREGATE(0,6,H!A1:A3)", "AGGREGATE(9,-1,H!A1:A3)",
  // (AGGREGATE(9,6) isn't among them: Excel takes no AGGREGATE with fewer than three values, refuses it as it's typed
  // and calls a file holding one damaged; round 16's oracle workbook was blocked by it. formula.ts formulaProblem)
  "AGGREGATE(9.9,6.9,H!A1:A3)", 'AGGREGATE("9","6",H!A1:A3)',
  // WEEKDAY's return types (46307 is Monday 12 October 2026, 46310 a Thursday)
  ...[1, 2, 3, 11, 12, 13, 14, 15, 16, 17].map((t) => `WEEKDAY(46307,${t})`), ...[11, 12, 13, 14, 15, 16, 17].map((t) => `WEEKDAY(46310,${t})`),
  ...["0", "4", "10", "18", "11.9", '"11"', "TRUE", "-1"].map((t) => `WEEKDAY(46307,${t})`), "WEEKDAY(0,11)", "WEEKDAY(1,17)",
  // a pair function given one cell each: numbers, a word, a blank
  ...["CORREL", "PEARSON", "RSQ", "SLOPE", "INTERCEPT", "STEYX", "COVAR", "COVARIANCE.P", "COVARIANCE.S", "SUMXMY2", "SUMX2MY2", "SUMX2PY2"].map((f) => `${f}(H!F1,H!G1)`),
  "FORECAST(1,H!F1,H!G1)", "FORECAST.LINEAR(1,H!F1,H!G1)", "CORREL(H!F2,H!G2)", "COVARIANCE.S(H!F3,H!G3)", "SLOPE(H!F2,H!G2)", "COVAR(H!F3,H!G3)",
];
/** Review round 13, on sheet H too, from column J: errors among values and a text that reads like one (J8, the words
 *  #N/A), with numbers beside them (K) for the sums. */
export const DATA_R13: Record<string, string | number> = { J1: 1, J3: 3, J5: "x", J8: "#N/A", K1: 10, K2: 20, K3: 30, K4: 40, K5: 50, K6: 60, K7: 70, K8: 80 };
export const FORMULAS_R13: Record<string, string> = { J2: "NA()", J4: "1/0", J6: "NA()" };
export const ROUND13: string[] = [
  // an error's words in a criterion are that error (COUNTIF(A:A,"#N/A")), and "<>" everything else
  'COUNTIF(H!J1:J8,"#N/A")', 'COUNTIF(H!J1:J8,"=#N/A")', 'COUNTIF(H!J1:J8,"<>#N/A")', 'COUNTIF(H!J1:J8,"#n/a")', 'COUNTIF(H!J1:J8,"#DIV/0!")', 'COUNTIF(H!J1:J8,"<>#DIV/0!")',
  'COUNTIF(H!J1:J8,"#*")', 'COUNTIF(H!J1:J8,">#N/A")', "COUNTIF(H!J1:J8,H!J2)", 'COUNTIFS(H!J1:J8,"<>#N/A",H!K1:K8,">20")', 'SUMIF(H!J1:J8,"<>#N/A",H!K1:K8)',
  'SUMIF(H!J1:J8,"#N/A",H!K1:K8)', 'AVERAGEIF(H!J1:J8,"<>#N/A",H!K1:K8)', 'COUNTIF(H!J1:J8,"<>x")', 'MAXIFS(H!K1:K8,H!J1:J8,"#N/A")',
];
/** The round-11 cases, after round 10's (a workbook of their own: sheet H added to the round-9 one). */
export const cases11 = (): Case[] => ROUND11.map((f, i) => ({ id: `round 11: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra" as const, f, r: 3000 + (ROUND9.length + ROUND10.length + i) * 10, c: 1 }));
/** …and round 13's after round 11's, in the same workbook. */
export const cases13 = (): Case[] => ROUND13.map((f, i) => ({ id: `round 13: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra" as const, f, r: 3000 + (ROUND9.length + ROUND10.length + ROUND11.length + i) * 10, c: 1 }));
/** Round 17 (the lookup oracle, approved after round 16's oracle: an approximate HLOOKUP over a row that isn't sorted
 *  answered differently): how Excel's approximate searches (MATCH 1 and -1, VLOOKUP, HLOOKUP and LOOKUP with TRUE,
 *  XMATCH and XLOOKUP's binary modes) go over blocks that aren't sorted, with blanks, text, TRUE and errors among the
 *  numbers, and over whole columns; the idioms people use for the last value (LOOKUP(2,1/(…),…), MATCH(9.99E+307,…));
 *  and which places the search looks at, one value in a row of others at every place, for 12 and 13 places. On a sheet
 *  L of their own (its data is nobody else's). */
const NA = "#N/A", DIV = "#DIV/0!";
const COLS: Record<string, (string | number | boolean | null)[]> = {
  A: [1, 5, 3, null, 2, 8, null, 4, 7, 6, null, 9], // numbers, unsorted, blanks among them
  B: [1, "x", 3, null, 5, true, 7, NA, 9, "y", 11, 2], // every kind among numbers
  C: [1, 2, null, 4, 5, null, 7, 8, 9, null, 11, 12], // sorted, blanks among them
  D: [1, 2, "a", 4, 5, "b", 7, 8, "c", 10, 11, 12], // sorted, text among them
  E: Array.from({ length: 12 }, (_, i) => `r${i + 1}`), // what's looked up
  F: [1, 2, DIV, 4, 5, DIV, 7, 8, NA, 10, 11, 12], // sorted, errors among them
  G: ["b", "d", "a", "f", null, "c", "h", "e", "g", null, "j", "i"], // words, unsorted, blanks among them
  I: [12, 11, null, 9, 8, "z", 6, 5, null, 3, 2, 1], // falling, a blank and a word among them
};
export const DATA_R17: Record<string, string | number> = {};
export const FORMULAS_R17: Record<string, string> = {};
const put = (a: string, v: string | number | boolean | null) => {
  if (v === null) return;
  if (v === true || v === false) FORMULAS_R17[a] = v ? "TRUE" : "FALSE";
  else if (v === NA) FORMULAS_R17[a] = "NA()";
  else if (v === DIV) FORMULAS_R17[a] = "1/0";
  else DATA_R17[a] = v;
};
for (const [c, vs] of Object.entries(COLS)) vs.forEach((v, i) => put(`${c}${i + 1}`, v));
// a whole column (N) holding a few values far apart
for (const [r, v] of [[1, 1], [5, "x"], [10, 3], [100, 2], [1000, 5], [2000, "w"]] as const) put(`N${r}`, v);
// across: row 20 column A's values, row 21 what's looked up, row 22 column B's, row 23 what's looked up
const L12 = "ABCDEFGHIJKL".split("");
COLS.A.forEach((v, i) => put(`${L12[i]}20`, v));
L12.forEach((c, i) => put(`${c}21`, `c${i + 1}`));
COLS.B.forEach((v, i) => put(`${L12[i]}22`, v));
L12.forEach((c, i) => put(`${c}23`, `d${i + 1}`));
// which places the search looks at: rows of 12 and 13 places, one 1 among 999s, among blanks, among words, at every place
const L13 = "ABCDEFGHIJKLM".split("");
const PROBE: { row: number; n: number; at: number; kind: string }[] = [];
let row = 30;
for (const kind of ["999", "blank", "word"]) for (const n of [12, 13]) for (let at = 1; at <= n; at++) {
  for (let i = 1; i <= n; i++) { const a = `${L13[i - 1]}${row}`; if (i === at) put(a, 1); else if (kind === "999") put(a, 999); else if (kind === "word") put(a, "t"); }
  PROBE.push({ row, n, at, kind }); row++;
}
const nums = ["0", "1", "2", "3.5", "4", "6", "9", "100"];
export const ROUND17: string[] = [
  // MATCH 1 over each kind of column
  ...["A", "B", "C", "D", "F"].flatMap((c) => nums.map((v) => `MATCH(${v},L!${c}1:${c}12,1)`)),
  ...['"a"', '"c"', '"e"', '"z"', '"0"'].map((v) => `MATCH(${v},L!G1:G12,1)`), ...['"x"', '"z"', '"a"', "TRUE"].map((v) => `MATCH(${v},L!B1:B12,1)`),
  // MATCH -1 over a falling column with a blank and a word
  ...["0", "1", "4", "7", "10", "13"].map((v) => `MATCH(${v},L!I1:I12,-1)`),
  // VLOOKUP, LOOKUP and HLOOKUP with TRUE over the same
  ...["2", "4", "6", "100"].map((v) => `VLOOKUP(${v},L!A1:E12,5,TRUE)`), ...["2", "6", "100"].map((v) => `VLOOKUP(${v},L!B1:E12,4,TRUE)`),
  ...["3", "6", "100"].map((v) => `VLOOKUP(${v},L!C1:E12,3)`), ...["3", "6", "100"].map((v) => `VLOOKUP(${v},L!D1:E12,2)`),
  ...["A", "B", "C", "D", "F"].flatMap((c) => ["2", "6", "100"].map((v) => `LOOKUP(${v},L!${c}1:${c}12,L!E1:E12)`)),
  ...["2", "4", "6", "100"].map((v) => `HLOOKUP(${v},L!A20:L21,2,TRUE)`), ...["2", "6", "100"].map((v) => `HLOOKUP(${v},L!A22:L23,2,TRUE)`),
  // the last value, as people find it
  'LOOKUP(2,1/(L!A1:A12<>""),L!E1:E12)', 'LOOKUP(2,1/(L!B1:B12<>""),L!B1:B12)', "LOOKUP(9.99E+307,L!B1:B12)", "LOOKUP(9.99E+307,L!N:N)", "MATCH(9.99E+307,L!N:N)",
  "MATCH(9.99E+307,L!B:B)", 'LOOKUP("zzz",L!G1:G12)', 'LOOKUP(REPT("z",255),L!N:N)', 'LOOKUP(2,1/(L!N:N<>""),L!N:N)', "MATCH(2,1/(L!A1:A12>4))",
  "LOOKUP(2,1/(L!A1:A12>4),L!E1:E12)", "MATCH(9.99E+307,L!A:A)", "LOOKUP(9.99E+307,L!F1:F12)", "INDEX(L!E1:E12,MATCH(9.99E+307,L!A1:A12))",
  // arrays written in the formula
  "MATCH(3,{1,5,3,2,8,4},1)", 'MATCH(4,{1,"a",3,"b",5},1)', "MATCH(2,{1,TRUE,3},1)", "MATCH(3,{1,2,#N/A,4,5},1)", "MATCH(6,{1,2,3,4,5,6,7,8,9,10,1,1,1},1)",
  "LOOKUP(5,{1,9,2,8,3,7,4,6})", 'MATCH("c",{"a","z","b","y"},1)',
  // XMATCH and XLOOKUP's binary searches over a column that isn't sorted
  "XMATCH(4,L!A1:A12,0,2)", "XMATCH(4,L!A1:A12,-1,2)", "XMATCH(4,L!A1:A12,1,2)", "XMATCH(6,L!C1:C12,-1,2)", "XMATCH(6,L!D1:D12,-1,2)",
  'XLOOKUP(4,L!A1:A12,L!E1:E12,"none",0,2)', "XMATCH(9,L!I1:I12,0,-2)", "XMATCH(4,L!I1:I12,-1,-2)",
  // the places looked at
  ...PROBE.map((p) => `MATCH(5,L!A${p.row}:${L13[p.n - 1]}${p.row},1)`),
];
/** The round-17 cases, after round 13's (their own sheet L, added to the round-16 oracle workbook). */
export const cases17 = (): Case[] => ROUND17.map((f, i) => ({ id: `round 17: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra" as const, f, r: 3000 + (ROUND9.length + ROUND10.length + ROUND11.length + ROUND13.length + i) * 10, c: 1 }));
/** The round-9 cases, on sheet F below the round-8 ones (its rooms go to row 2,000). */
export const cases9 = (): Case[] => ROUND9.map((f, i) => ({ id: `round 9: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra" as const, f, r: 3000 + i * 10, c: 1 }));
/** …and round 10's after them, in the same workbook. */
export const cases10 = (): Case[] => ROUND10.map((f, i) => ({ id: `round 10: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra" as const, f, r: 3000 + (ROUND9.length + i) * 10, c: 1 }));
export const cases8 = (): Case[] => ROUND8.map((tpl, i) => {
  const r = i * 10, f = tpl.replace(/\{row (-?\d+)\}/g, (_m, n: string) => String(Number(n) - r));
  return { id: `round 8: ${tpl}`, fn: f.replace(/\(.*$/, ""), shape: "extra" as const, f, r, c: 1 };
});
/** The 1904 workbook's cases, each in a room of its own on its sheet F. */
export const cases1904 = (): Case[] => MONEY_1904.map((f, i) => ({ id: `1904: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra" as const, f, r: i * 10, c: 1 }));

/** Every case: its id (function × shape), formula (without "="), and where it goes on sheet F (each in a 10×10 room of
 *  its own, so a spill has space). */
export type Case = { id: string; fn: string; shape: Shape | "extra"; f: string; r: number; c: number; mode?: "cse" | "legacy"; size?: readonly [number, number]; digits?: true };
export function cases(): Case[] {
  const out: Case[] = [];
  let r = 0;
  for (const fn of Object.keys(TEMPLATES).sort()) {
    const tm = TEMPLATES[fn];
    SHAPES.forEach((sh, k) => {
      if (tm.only && !tm.only.includes(sh)) return;
      const x = sh === "number" ? tm.s ?? "2" : SHAPE_TEXT[sh];
      out.push({ id: `${fn} × ${sh}`, fn, shape: sh, f: tm.f.replace(/(?<![A-Za-z0-9_.])X(?![A-Za-z0-9_.(])/g, x), r, c: 1 + k * 10 });
    });
    r += 10;
  }
  for (const x of EXTRA) { out.push({ id: x.id, fn: x.f.replace(/\(.*$/, ""), shape: "extra", f: x.f, r, c: 1 }); r += 10; }
  // round 5, class G: every other argument given a block (each function's places in a row of rooms of their own)
  for (const fn of Object.keys(TEMPLATES).sort()) {
    const tm = TEMPLATES[fn], call = templateArgs(tm.f);
    if (!call || tm.only) continue;
    call.args.forEach((arg, i) => {
      if (/^\s*X\s*$/.test(arg)) return;
      const rest = (a: string) => a.replace(/(?<![A-Za-z0-9_.])X(?![A-Za-z0-9_.(])/g, tm.s ?? "2");
      OTHER_SHAPES.forEach((sh, k) => {
        if (sh === "array" && REF_ONLY[fn]?.includes(i)) return;
        const f = `${call.name}(${call.args.map((a, j) => (j === i ? SHAPE_TEXT[sh as Exclude<Shape, "number">] : rest(a))).join(",")})`;
        out.push({ id: `${fn} × ${sh} as argument ${i + 1}`, fn, shape: sh, f, r, c: 1 + k * 10 });
      });
      r += 10;
    });
  }
  for (const f of BLANKS) { out.push({ id: `blanks: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra", f, r, c: 1 }); r += 10; }
  for (const f of HUGE) { out.push({ id: `huge: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra", f, r, c: 1 }); r += 10; }
  for (const [f, mode, h, w] of OLDER) { out.push({ id: `${mode} ${h}×${w}: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra", f, r, c: 1, mode, size: [h, w] }); r += 10; }
  for (const f of DIGITS) { out.push({ id: `digits: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra", f, r, c: 1, digits: true }); r += 10; }
  for (const f of MONEY) { out.push({ id: `money: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra", f, r, c: 1 }); r += 10; }
  for (const f of ROUND7) { out.push({ id: `round 7: ${f}`, fn: f.replace(/\(.*$/, ""), shape: "extra", f, r, c: 1, digits: true }); r += 10; }
  return out;
}

// ── The workbook Excel works out, and its answers read back ──
const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** The oracle workbook: sheet D (the data) and sheet F (one formula per case, each a dynamic-array formula as Excel 365
 *  writes one, with no value: Excel works them all out when it opens the file). Written plainly here, not by the editor.
 *  d1904: on the 1904 calendar (workbookPr date1904). */
export function oracleXlsx(list: Case[] = cases(), d1904 = false, r8 = false): Uint8Array {
  const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const rows = (cells: Map<number, [number, string][]>) => [...cells.entries()].sort((a, b) => a[0] - b[0]).map(([r, cs]) => `<row r="${r + 1}">${cs.sort((x, y) => x[0] - y[0]).map((x) => x[1]).join("")}</row>`).join("");
  const add = (m: Map<number, [number, string][]>, r: number, c: number, xml: string) => m.set(r, [...(m.get(r) ?? []), [c, xml]]);
  const d = new Map<number, [number, string][]>(), f = new Map<number, [number, string][]>();
  const put = (m: Map<number, [number, string][]>, data: Record<string, string | number>) => { for (const [a, v] of Object.entries(data)) { const p = parseA1(a)!; add(m, p.r, p.c, typeof v === "number" ? `<c r="${a}"><v>${v}</v></c>` : `<c r="${a}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`); } };
  put(d, DATA);
  const e = new Map<number, [number, string][]>();
  if (r8) put(e, DATA_E);
  for (const k of list) {
    const ref = `${colName(k.c)}${k.r + 1}`, f2 = esc(toExcel(k.f));
    // a Ctrl+Shift+Enter array over its own block, a plain older formula, or (the rest) a dynamic one as Excel 365 writes it
    if (k.mode === "cse") add(f, k.r, k.c, `<c r="${ref}"><f t="array" ref="${ref}:${colName(k.c + k.size![1] - 1)}${k.r + k.size![0]}">${f2}</f></c>`);
    else if (k.mode === "legacy") add(f, k.r, k.c, `<c r="${ref}"><f>${f2}</f></c>`);
    else add(f, k.r, k.c, `<c r="${ref}" cm="1"><f t="array" ref="${ref}">${f2}</f></c>`);
  }
  const DA = '<metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/>';
  const DA_BK = '<bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk>';
  const CT = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="${CT}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/><Override PartName="/xl/metadata.xml" ContentType="${CT}.sheetMetadata+xml"/></Types>`),
    "_rels/.rels": strToU8(`${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": strToU8(`${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${R}">${d1904 ? '<workbookPr date1904="1"/>' : ""}<sheets><sheet name="D" sheetId="1" r:id="rId1"/><sheet name="F" sheetId="2" r:id="rId2"/></sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId4" Type="${R}/sheetMetadata" Target="metadata.xml"/></Relationships>`),
    "xl/styles.xml": strToU8(`${HEAD}<styleSheet xmlns="${MAIN}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`),
    "xl/metadata.xml": strToU8(`${HEAD}<metadata xmlns="${MAIN}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1">${DA}</metadataTypes><futureMetadata name="XLDAPR" count="1">${DA_BK}</futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>`),
    "xl/worksheets/sheet1.xml": strToU8(`${HEAD}<worksheet xmlns="${MAIN}"><sheetData>${rows(d)}</sheetData></worksheet>`),
    "xl/worksheets/sheet2.xml": strToU8(`${HEAD}<worksheet xmlns="${MAIN}"><sheetData>${rows(f)}</sheetData></worksheet>`),
  };
  if (r8) {
    // sheet E, and the names INDIRECT reads (Local is sheet F's own: localSheetId 1)
    const patch = (p: string, from: string, to: string) => { files[p] = strToU8(strFromU8(files[p]).replace(from, to)); };
    patch("[Content_Types].xml", "</Types>", `<Override PartName="/xl/worksheets/sheet3.xml" ContentType="${CT}.worksheet+xml"/></Types>`);
    const names = NAMES_R8.map((n) => `<definedName name="${n.name}"${n.local ? ' localSheetId="1"' : ""}>${esc(n.ref)}</definedName>`).join("");
    patch("xl/workbook.xml", "</sheets>", `<sheet name="E" sheetId="3" r:id="rId5"/></sheets><definedNames>${names}</definedNames>`);
    patch("xl/_rels/workbook.xml.rels", "</Relationships>", `<Relationship Id="rId5" Type="${R}/worksheet" Target="worksheets/sheet3.xml"/></Relationships>`);
    files["xl/worksheets/sheet3.xml"] = strToU8(`${HEAD}<worksheet xmlns="${MAIN}"><sheetData>${rows(e)}</sheetData></worksheet>`);
  }
  return zipSync(files);
}
// ── Excel's answers as stored ──
const ANSWERS = new URL("./fixtures/office/sheet/excel-fn-oracle.json.gz", import.meta.url);
/** Excel's answers for the 1904 workbook (cases1904()). */
export const ANSWERS_1904 = new URL("./fixtures/office/sheet/excel-fn-oracle-1904.json.gz", import.meta.url);
/** Excel's answers for the round-8 workbook (cases8(), with sheet E and the names). */
export const ANSWERS_R8 = new URL("./fixtures/office/sheet/excel-fn-oracle-r8.json.gz", import.meta.url);
/** Excel's answers for the round-9 workbook (cases9(): DATA_R9 and FORMULAS_R9 on sheet E as well), and its round-10
 *  cases (cases10(), DATA_R10 and FORMULAS_R10). */
export const ANSWERS_R9 = new URL("./fixtures/office/sheet/excel-fn-oracle-r9.json.gz", import.meta.url);
export const ANSWERS_R10 = new URL("./fixtures/office/sheet/excel-fn-oracle-r10.json.gz", import.meta.url);
/** …and its round-11 cases (cases11(), on sheet H with its hidden rows and filter). */
export const ANSWERS_R11 = new URL("./fixtures/office/sheet/excel-fn-oracle-r11.json.gz", import.meta.url);
/** …and its round-13 cases (cases13(), errors in criteria). */
export const ANSWERS_R13 = new URL("./fixtures/office/sheet/excel-fn-oracle-r13.json.gz", import.meta.url);
/** …and round 17's lookup cases (cases17(), on sheet L), once Excel has answered them (excel16/batch17.sh). */
export const ANSWERS_R17 = new URL("./fixtures/office/sheet/excel-fn-oracle-r17.json.gz", import.meta.url);
const ABOUT = "Microsoft Excel for Mac (office-check's re-save of test/office-sheet-fn-oracle.ts's workbook)";
/** Excel's answers, one per case in cases() order (or cases1904()'s, from ANSWERS_1904). */
export const readAnswers = (file: URL = ANSWERS): Answer[] => (JSON.parse(strFromU8(gunzipSync(new Uint8Array(readFileSync(file))))) as { answers: Answer[] }).answers;
/** Keep Excel's answers (gzipped JSON, no time stamp, so the same answers make the same bytes). */
export const writeAnswers = (answers: Answer[], file: URL = ANSWERS) => writeFileSync(file, gzipSync(strToU8(JSON.stringify({ excel: ABOUT, answers })), { level: 9, mtime: 0 }));
export type V = number | string | boolean | null | { e: string };
export type Answer = { v: V } | { rows: V[][] } | { missing: true };
/** Excel's answers from its own re-save of the oracle workbook: each case's value, or the block it spilled, read
 *  straight from the cached values Excel wrote (never worked out here), its text's _xHHHH_ escapes read. */
export function answersFrom(bytes: Uint8Array, list: Case[] = cases()): Answer[] {
  const files = unzipSync(bytes), wb = parse(text(files, "xl/workbook.xml")!), rels = readRels(files, "xl/workbook.xml");
  const fEntry = kids(kid(wb, "sheets"), "sheet").find((x) => x.a.name === "F")!, sheet = rels.find((r) => r.id === attrOf(fEntry, "r:id"))!.target;
  const sstRel = rels.find((r) => relKind(r.type) === "sharedStrings");
  const sst = sstRel ? kids(parse(text(files, sstRel.target)!), "si").map((si) => kid(si, "t")?.t ?? kids(si, "r").map((r) => kid(r, "t")?.t ?? "").join("")) : [];
  const src = text(files, sheet)!, data = kid(parse(src, isSheetData), "sheetData")!;
  const vals = new Map<string, V>(), refs = new Map<string, string>(), has = new Set<string>();
  walkCells(src, data.i, data.j, data.m, () => {}, (c) => {
    const a = c.a.r!, t = c.a.t, v = c.v;
    vals.set(a, v === null ? null : t === "e" ? { e: v } : t === "s" ? unX(sst[Number(v)]) : t === "str" || t === "inlineStr" ? unX(v) : t === "b" ? v === "1" : Number(v));
    if (c.f) { has.add(a); if (c.f.a.ref) refs.set(a, c.f.a.ref); }
  });
  const at = (r: number, c: number) => vals.get(`${colName(c)}${r + 1}`) ?? null;
  return list.map((k) => {
    const a = `${colName(k.c)}${k.r + 1}`, ref = refs.get(a), q = ref ? parseRect(ref) : null;
    if (!has.has(a)) return { missing: true as const };
    if (!q || (q.r1 === q.r2 && q.c1 === q.c2)) return { v: at(k.r, k.c) };
    const rows: V[][] = [];
    for (let r = q.r1; r <= q.r2; r++) { const row: V[] = []; for (let c = q.c1; c <= q.c2; c++) row.push(at(r, c)); rows.push(row); }
    return { rows };
  });
}

// ── The engine's own answers, and how two answers are compared ──
/** The oracle workbook, worked out here: sheet D's data, and every case's formula on sheet F where Excel had it. */
export function oracleBook(all: Case[] = cases(), d1904 = false, r8 = false, r9 = false, r11 = false, r17 = false): Book {
  // (a 1904 workbook: the calendar is all the engine reads of the file it came from)
  const sheets = r8 ? ["D", "F", "E", ...(r11 ? ["H"] : []), ...(r17 ? ["L"] : [])] : ["D", "F"];
  let b = recalc(d1904 ? { ...newBook(sheets), pkg: { date1904: true } as unknown as Book["pkg"] } : newBook(sheets));
  const inputs = (data: Record<string, string | number>) => Object.entries(data).map(([a, v]) => { const p = parseA1(a)!; return { r: p.r, c: p.c, text: typeof v === "number" ? String(v) : `'${v}` }; });
  b = ops.setInputs(b, 0, inputs(DATA));
  if (r8) b = { ...ops.setInputs(b, 2, inputs(DATA_E)), names: NAMES_R8.map((n) => ({ name: n.name, ref: n.ref, ...(n.local ? { sid: b.sheets[1].id } : {}) })) };
  if (r9) b = ops.setInputs(b, 2, [...inputs({ ...DATA_R9, ...DATA_R10 }), ...Object.entries({ ...FORMULAS_R9, ...FORMULAS_R10 }).map(([a, f]) => { const p = parseA1(a)!; return { r: p.r, c: p.c, text: `=${f}` }; })]);
  if (r11) b = sheetR11(ops.setInputs(b, 3, [...inputs({ ...DATA_R11, ...DATA_R13 }), ...Object.entries({ ...FORMULAS_R11, ...FORMULAS_R13 }).map(([a, f]) => { const p = parseA1(a)!; return { r: p.r, c: p.c, text: `=${f}` }; })]), 3);
  if (r17) { const L = sheets.indexOf("L"); b = ops.setInputs(b, L, [...inputs(DATA_R17), ...Object.entries(FORMULAS_R17).map(([a, f]) => { const p = parseA1(a)!; return { r: p.r, c: p.c, text: `=${f}` }; })]); }
  b = ops.setInputs(b, 1, all.map((k) => ({ r: k.r, c: k.c, text: `=${k.f}` })));
  // the older ones: a Ctrl+Shift+Enter array over its block, a plain formula (then worked out again from scratch)
  const older = all.filter((k) => k.mode);
  if (!older.length) return b;
  const ed = editor(b.sheets[1]);
  for (const k of older) { const cell = ed.get(k.r, k.c)!, { dyn: _d, a: _a, sp: _s, ...rest } = cell; ed.set(k.r, k.c, k.mode === "cse" ? { ...rest, a: rectA1({ r1: k.r, c1: k.c, r2: k.r + k.size![0] - 1, c2: k.c + k.size![1] - 1 }) } : rest); }
  return recalc({ ...b, sheets: [b.sheets[0], ed.done(), ...b.sheets.slice(2)] });
}
const val = (cell: { v: Scalar; e?: 1 } | undefined): V => (!cell ? null : cell.e ? { e: String(cell.v) } : (cell.v as V));
/** What the engine gives for one case: its value, or the block it spills. */
export function ours(b: Book, k: Case): Answer {
  const sh = b.sheets[1], cell = getCell(sh, k.r, k.c), q = cell?.a ? parseRect(cell.a) : null;
  if (!q || (q.r1 === q.r2 && q.c1 === q.c2)) return { v: val(cell) };
  const rows: V[][] = [];
  for (let r = q.r1; r <= q.r2; r++) { const row: V[] = []; for (let c = q.c1; c <= q.c2; c++) row.push(val(getCell(sh, r, c))); rows.push(row); }
  return { rows };
}
/** Functions Excel works out by iteration (RATE, IRR, XIRR): Excel's own answer is only as exact as where its search
 *  stops (RATE: steps under 0.0000001; XIRR: within 0.000001%), so they agree to a millionth. */
const ITERATIVE = new Set(["RATE", "IRR", "XIRR"]);
/** Two numbers the same to 15 significant digits (what Excel shows; the last bits of a double may differ). The engine
 *  keeps a result to 15 digits (engine.ts result) where Excel keeps 17, so when Excel's own value lies within a few
 *  units in its last place of a 15-digit rounding edge (0.24197060353383154, the true value …83151), either 15-digit
 *  neighbour is the same answer (review round 7). */
const ulpOf = (y: number) => Math.pow(2, Math.floor(Math.log2(Math.abs(y))) - 52);
const unit15 = (y: number) => Math.pow(10, Math.floor(Math.log10(Math.abs(y))) - 14);
export const digits15 = (x: number, y: number) => x === y || x.toPrecision(15) === y.toPrecision(15) || Math.abs(x - y) <= 2e-15 * Math.max(Math.abs(x), Math.abs(y))
  || (y !== 0 && Number.isFinite(y) && Math.abs(x - y) <= unit15(y) / 2 + 8 * ulpOf(y));
const sameV = (x: V, y: V, tol: number | "digits" = 1e-9): boolean => {
  if (typeof x === "number" && typeof y === "number") return tol === "digits" ? digits15(x, y) : x === y || Math.abs(x - y) <= tol * Math.max(1, Math.abs(x), Math.abs(y));
  if (x && y && typeof x === "object" && typeof y === "object") return x.e === y.e;
  if ((x === null && y === 0) || (x === 0 && y === null)) return true; // an empty place of a block shows 0 in a cell
  return x === y;
};
/** Whether the engine's answer is Excel's: numbers within a billionth (a millionth for the iterative ones), or to 15
 *  significant digits for the distributions' "digits: …" cases. */
export const agrees = (a: Answer, b: Answer, fn = "", digits = false): boolean => {
  if ("missing" in a || "missing" in b) return false;
  const tol = digits ? "digits" : ITERATIVE.has(fn) ? 1e-6 : 1e-9, ra = "rows" in a ? a.rows : [[a.v]], rb = "rows" in b ? b.rows : [[b.v]];
  return ra.length === rb.length && ra.every((row, r) => row.length === rb[r].length && row.every((x, c) => sameV(x, rb[r][c], tol)));
};
export const show = (a: Answer) => JSON.stringify("rows" in a ? a.rows : "v" in a ? a.v : a);
