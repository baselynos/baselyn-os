// The functions a formula can call. @formulajs/formulajs (MIT) supplies the implementations, called by name; the ones
// here are ours because they need what a library of plain functions can't have: a reference (ROW, OFFSET, INDIRECT),
// not working out the branch that isn't taken (IF, IFERROR), Excel's matching rules (SUMIF's ">10" and "a*"), our
// number formats (TEXT) or our serial dates (DATE, TODAY).
// Rules it keeps: a function never throws out of here (a thrown error is #VALUE!), and errors are values.
import * as F from "@formulajs/formulajs";
import { MAX_COLS, MAX_ROWS, maxOf, minOf, type Scalar } from "./model.ts";
import { eachCall, parse, shiftFormula, tokens, type Node } from "./formula.ts";
import * as D from "./distributions.ts";
import * as $ from "./money.ts";
import { at2, cellAt, full, hasTail, lineOf, pastHeld, placewise, sizeOf, slice, tailOf, zip } from "./tail.ts";
import { approxIndex, binaryIndex, valueAt } from "./lookup-search.ts";
import { optionalAt } from "./fn-syntax.ts";
import { calendarOffset, dateSerial, formatValue, general, lastSerial, parseInput, serialOfDate, serialParts, valueText } from "./format.ts";

export type Area = { sid: number; r1: number; c1: number; r2: number; c2: number };
export type Item = Scalar | Error;
export type Arr = Item[][];
export type Val = Item | Area | Arr;
export type Ctx = {
  sid: number; r: number; c: number;                         // the cell being worked out
  at: (sid: number, r: number, c: number) => Item;
  arr: (a: Area) => Arr;                                      // the values of an area (a huge one is cut to where the sheet ends)
  sheetId: (name: string) => number | undefined;
  formulaAt: (sid: number, r: number, c: number) => string | undefined;
  /** A defined name, as seen from the sheet being worked out (its own names first), parsed; null = no such name. */
  name?: (name: string) => import("./formula.ts").Node | null;
  /** The cells a defined name stands for when it is a reference (INDIRECT("Amount")); null for none, a constant or a formula. */
  nameRef?: (name: string) => Area | null;
  /** The cells an Excel table reference (Sales[Qty]) means from the cell being worked out, or its error. */
  sref?: (s: import("./formula.ts").SRef) => Area | string;
  /** Whether a row is hidden: 1 by a filter, 2 by hand (Hide), 0 not (SUBTOTAL leaves those rows out). */
  hidden?: (sid: number, r: number) => 0 | 1 | 2;
  /** What a dynamic array spilled from this cell (D2#): its whole block, or null when nothing spills there. */
  spill?: (sid: number, r: number, c: number) => Area | null;
  /** LET and LAMBDA names in reach (paramKey → value), the LAMBDA parameters left out, and how deep LAMBDA calls go. */
  scope?: ReadonlyMap<string, Val>; omit?: ReadonlySet<string>; lam?: number;
  /** An older formula (no dynamic-array mark, not a Ctrl+Shift+Enter one): a block where one value is wanted is cut to
   *  the formula's own row or column (implicit intersection), except inside an argument that takes arrays (inArray). */
  legacy?: boolean; inArray?: boolean;
  /** A formula's text worked out as if it were in (sid, r, c), as an older formula (the D-functions' computed criteria). */
  evalAt?: (f: string, sid: number, r: number, c: number) => Val;
};
/** Functions whose arguments take arrays even in an older formula (SUMPRODUCT((A1:A9="x")*B1:B9) works without
 *  Ctrl+Shift+Enter in every Excel). */
export const ARRAY_ARGS = new Set(["SUMPRODUCT", "MMULT", "TRANSPOSE", "FREQUENCY", "MINVERSE", "MDETERM", "INDEX", "LINEST", "TREND", "GROWTH", "LOGEST", "SUMX2MY2", "SUMX2PY2", "SUMXMY2", "AGGREGATE"]); // (not MATCH: Excel's older =MATCH(60,B2:B5*2,0) is #VALUE!; AGGREGATE: its array form, =AGGREGATE(14,6,A1:A9/(A1:A9>0),1) without Ctrl+Shift+Enter, review round 12)
// The argument-shape table: which arguments of a function take one value ("all", or their places), and what a block
// there does. Given a block, a dynamic formula works the function out for each place and gives a block back (Excel
// 365's lifting: =LEN(A2:A5) spills four lengths); an older formula takes its own row's or column's cell instead
// (=LEN(A2:A5) in row 3 is LEN(A3)). Every other argument takes the whole block (=SUM, =GCD(A1:A2) is one number).
// Read off Excel's own answers for every function × shape of argument (test/office-sheet-fn-oracle.test.ts): most lift
// a block of cells and an array constant alike; the Analysis ToolPak's functions (BESSELI, EDATE, ISEVEN, the IM… and
// conversion functions…) lift an array constant but give #VALUE! for a block of cells ("arrays"); N and T read a block
// of cells' first cell and lift an array ("first").
// A function may treat its places differently (Excel's MATCH lifts the value it looks for, and reads a block's first
// cell for its match type): each lift() adds a group of places, and "one" is a place that takes a single value only
// (a block or an array there is #VALUE!, EXPAND's pad).
const ONE = "all" as const;
type Kind = "lift" | "arrays" | "first" | "one";
type Lift = { at: typeof ONE | readonly number[]; cells: Kind };
const LIFT: Record<string, Lift[]> = {};
const lift = (names: string, at: Lift["at"] = ONE, cells: Kind = "lift") => { for (const n of names.split(/\s+/).filter(Boolean)) (LIFT[n] ??= []).push({ at, cells }); };
const pairs = (from: number) => Array.from({ length: 127 }, (_, k) => from + 2 * k); // the criteria of …IFS: every other argument
lift(`LEN LEFT RIGHT MID UPPER LOWER PROPER TRIM CLEAN CHAR CODE UNICHAR UNICODE EXACT REPT SUBSTITUTE REPLACE FIND SEARCH TEXT VALUE NUMBERVALUE FIXED DOLLAR CONCATENATE
  ROUND ROUNDUP ROUNDDOWN TRUNC INT ABS SIGN SQRT EXP LN LOG LOG10 POWER MOD EVEN ODD FACT COMBIN COMBINA PERMUT PERMUTATIONA CEILING FLOOR CEILING.MATH FLOOR.MATH
  CEILING.PRECISE FLOOR.PRECISE ISO.CEILING RADIANS DEGREES ROMAN ARABIC BASE DECIMAL BITAND BITOR BITXOR BITLSHIFT BITRSHIFT GAMMA GAMMALN GAMMALN.PRECISE GAUSS PHI
  SIN COS TAN ASIN ACOS ATAN ATAN2 SINH COSH TANH ACOSH ASINH ATANH ACOT ACOTH COT COTH CSC CSCH SEC SECH PI FISHER FISHERINV STANDARDIZE
  DATE TIME YEAR MONTH DAY HOUR MINUTE SECOND WEEKDAY ISOWEEKNUM DATEVALUE TIMEVALUE DAYS DATEDIF DAYS360
  ISNUMBER ISTEXT ISNONTEXT ISBLANK ISERROR ISERR ISNA ISLOGICAL NOT ERROR.TYPE HYPERLINK NUMBERVALUE SEQUENCE MUNIT
  PMT FV PV NPER IPMT PPMT RATE ISPMT DB DDB SLN SYD PDURATION RRI
  NORM.DIST NORMDIST NORM.INV NORMINV NORM.S.DIST NORMSDIST NORM.S.INV NORMSINV LOGNORM.DIST LOGNORMDIST LOGNORM.INV LOGINV EXPON.DIST EXPONDIST
  GAMMA.DIST GAMMADIST GAMMA.INV GAMMAINV BETA.DIST BETADIST BETA.INV BETAINV BINOM.DIST BINOMDIST BINOM.INV CRITBINOM BINOM.DIST.RANGE
  CHISQ.DIST CHISQ.DIST.RT CHIDIST CHISQ.INV CHISQ.INV.RT CHIINV F.DIST F.DIST.RT FDIST F.INV F.INV.RT FINV T.DIST T.DIST.2T T.DIST.RT TDIST T.INV T.INV.2T TINV
  HYPGEOM.DIST HYPGEOMDIST NEGBINOM.DIST NEGBINOMDIST POISSON.DIST POISSON WEIBULL.DIST WEIBULL CONFIDENCE CONFIDENCE.NORM CONFIDENCE.T`);
lift(`EDATE EOMONTH WEEKNUM ISEVEN ISODD MROUND QUOTIENT YEARFRAC FACTDOUBLE SQRTPI ERF ERFC DELTA GESTEP CONVERT COMPLEX
  BESSELI BESSELJ BESSELK BESSELY BIN2DEC BIN2HEX BIN2OCT DEC2BIN DEC2HEX DEC2OCT HEX2BIN HEX2DEC HEX2OCT OCT2BIN OCT2DEC OCT2HEX
  IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMCOSH IMCOT IMCSC IMCSCH IMDIV IMEXP IMLN IMLOG10 IMLOG2 IMPOWER IMREAL IMSEC IMSECH IMSIN IMSINH IMSQRT IMSUB IMTAN
  ACCRINT COUPDAYS DISC PRICEDISC TBILLEQ TBILLPRICE TBILLYIELD DOLLARDE DOLLARFR EFFECT NOMINAL CUMIPMT CUMPRINC
  ACCRINTM AMORDEGRC AMORLINC COUPDAYBS COUPDAYSNC COUPNCD COUPNUM COUPPCD DURATION MDURATION INTRATE RECEIVED PRICE YIELD PRICEMAT YIELDMAT YIELDDISC
  ODDFPRICE ODDFYIELD ODDLPRICE ODDLYIELD`, ONE, "arrays");
lift("NETWORKDAYS WORKDAY", [0, 1], "arrays"); lift("NETWORKDAYS.INTL WORKDAY.INTL", [0, 1], "arrays"); lift("NETWORKDAYS.INTL WORKDAY.INTL", [2]); // (their holidays are a list; the weekend lifts a block of cells too)
lift("SERIESSUM", [0, 1, 2], "arrays"); lift("XNPV", [0], "arrays"); lift("XIRR", [2], "arrays");
lift("N T", ONE, "first");
lift("VLOOKUP HLOOKUP", [0, 2, 3]); lift("MATCH", [0]); lift("MATCH", [2], "first"); lift("XMATCH", [0, 2, 3]); lift("XLOOKUP", [0, 3, 4, 5]); lift("LOOKUP", [0]); lift("INDEX", [1, 2, 3]);
lift("LARGE SMALL PERCENTILE PERCENTILE.INC PERCENTILE.EXC QUARTILE QUARTILE.INC QUARTILE.EXC", [1]); lift("RANK RANK.EQ RANK.AVG", [0, 2]);
lift("COUNTIF SUMIF AVERAGEIF", [1]); lift("COUNTIFS", pairs(1)); lift("SUMIFS AVERAGEIFS MAXIFS MINIFS", pairs(2));
lift("PROB", [2, 3]); lift("Z.TEST ZTEST", [1, 2]);
lift("TEXTBEFORE TEXTAFTER", [0, 2, 3, 4, 5]); lift("TEXTSPLIT", [0]); // (their delimiters may be a list of them)
// (round 5, class G: every argument place given a block in Excel) the single-value places of functions that take arrays
lift("TAKE DROP", [1, 2]); lift("EXPAND", [1, 2]); lift("EXPAND", [3], "one"); lift("TEXTJOIN", [1]); lift("NPV", [0]); lift("MIRR", [1, 2]);
lift("TRIMMEAN", [1]); lift("PERCENTRANK PERCENTRANK.INC PERCENTRANK.EXC", [1, 2]); lift("T.TEST TTEST", [2, 3]); lift("FORECAST FORECAST.LINEAR", [0]);
lift("FVSCHEDULE", [0], "arrays");
/** Functions that read two lists pair by pair: the places of the two (a different number of values in each is #N/A). */
const PAIRED: Record<string, readonly [number, number]> = {
  CORREL: [0, 1], PEARSON: [0, 1], RSQ: [0, 1], SLOPE: [0, 1], INTERCEPT: [0, 1], STEYX: [0, 1], COVAR: [0, 1], "COVARIANCE.P": [0, 1], "COVARIANCE.S": [0, 1],
  FORECAST: [1, 2], "FORECAST.LINEAR": [1, 2], SUMX2MY2: [0, 1], SUMX2PY2: [0, 1], SUMXMY2: [0, 1], "CHISQ.TEST": [0, 1], CHITEST: [0, 1], PROB: [0, 1],
};
/** VLOOKUP / HLOOKUP looking for an empty cell exactly (range_lookup FALSE): it matches nothing, not even an empty cell
 *  (#N/A, as Excel answers; XLOOKUP and XMATCH do find one). */
const blankExact = (args: Val[], ctx: Ctx): boolean => {
  if (args.length < 4 || isMany(args[0]) || isMany(args[3])) return false;
  const k = isArea(args[0]) ? single(args[0], ctx) : args[0], e = isArea(args[3]) ? single(args[3], ctx) : args[3];
  return k === null && (e === false || e === 0 || e === null);
};
/** How many values an argument holds (a block's cells, an array's places; one value is one). */
const count = (v: Val) => { const [h, w] = dimsOf(v); return h * w; };
/** The exceptions: optional arguments where one written but left empty stands for something other than one left out,
 *  and what (gate review): an empty match type is 0, an exact match, where a missing one is 1 (=MATCH(2,A1:A2,)); an
 *  empty range_lookup is FALSE where a missing one is TRUE (=VLOOKUP(x,A:B,2,), the well-known exact-match shorthand);
 *  an empty a1 is FALSE (=INDIRECT("R1C1",)). Every other optional value of its own left empty is left out
 *  (fn-syntax.ts optionalAt: SEQUENCE(5,,10) is a column of five, EXPAND({1},2,2,) pads with #N/A, TEXTAFTER's empty
 *  if_not_found is #N/A), and a required or repeating one is an empty value. Unverified against Excel: XLOOKUP's empty
 *  if_not_found and search_mode, FIND's start, LOG's base and WEEKDAY's type, left out until an oracle round asks.
 *  One place: callOnce applies it, for the formula's own empty values only, before anything reads the arguments. */
const EMPTY_AS: Record<string, Record<number, Item>> = {
  MATCH: { 2: 0 }, VLOOKUP: { 3: false }, HLOOKUP: { 3: false }, INDIRECT: { 1: false },
};
/** What a function makes of its arguments as a whole before anything is lifted: an answer (VLOOKUP: a column number
 *  past the table's edge anywhere in a block of them is #REF! for the lot), or the arguments as it reads them
 *  ({ args }: LOOKUP's vector form reads a block's first column; MMULT takes a number as a 1×1 matrix). */
const WHOLE: Record<string, (args: Val[], ctx: Ctx) => Val | { args: Val[] } | undefined> = {
  LOOKUP: (args) => {
    if (args.length === 2 && manyOf(args[1])) {
      // the array form: wider than tall, the first row searched and the last row's value given; else the first and last
      // columns (Microsoft's help article on LOOKUP), by the block's true size
      const [h, w] = dimsOf(args[1]), cut = (r1: number, r2: number, c1: number, c2: number) => (isArea(args[1]) ? { ...args[1], r1: args[1].r1 + r1, r2: args[1].r1 + r2, c1: args[1].c1 + c1, c2: args[1].c1 + c2 } : slice(args[1] as Arr, r1, r2, c1, c2));
      if (h > 1 && w > 1) return { args: [args[0], ...(w > h ? [cut(0, 0, 0, w - 1), cut(h - 1, h - 1, 0, w - 1)] : [cut(0, h - 1, 0, 0), cut(0, h - 1, w - 1, w - 1)])] };
      return undefined;
    }
    if (args.length < 3) return undefined;
    const [rh, rw] = dimsOf(args[2]), [lh, lw] = dimsOf(args[1]);
    if (rh > 1 && rw > 1) return ERR.NA;
    if (lh > 1 && lw > 1) return { args: [args[0], isArea(args[1]) ? { ...args[1], c2: args[1].c1 } : isArr(args[1]) ? slice(args[1], 0, lh - 1, 0, 0) : args[1], args[2]] };
    return undefined;
  },
  MMULT: (args) => (args.some((a) => typeof a === "number") ? { args: args.map((a) => (typeof a === "number" ? [[a]] : a)) } : undefined),
  // any match type over 0 is 1 and under 0 is −1, as Excel reads it
  MATCH: (args) => {
    const [h, w] = dimsOf(args[1]);
    if (h > 1 && w > 1) return ERR.NA; // (one row or one column)
    return typeof args[2] === "number" && args[2] !== 0 && Math.abs(args[2]) !== 1 ? { args: [args[0], args[1], Math.sign(args[2])] } : undefined;
  },
  // a unit is text: a number there is #N/A
  CONVERT: (args) => (typeof args[1] === "number" || typeof args[2] === "number" ? ERR.NA : undefined),
  // tails 1 or 2 and type 1 to 3 (#NUM!); paired, as many of each (#N/A); otherwise two values at least in each (#DIV/0!)
  "T.TEST": (args, ctx) => {
    if ([args[0], args[1]].some((a) => isArea(a) && !isMany(a) && ctx.at(a.sid, a.r1, a.c1) === null)) return ERR.VALUE; // (a lone empty cell)
    if (isMany(args[2]) || isMany(args[3])) return undefined; // (lifted first: each place says its own)
    const tails = num1(args[2], ctx), type = num1(args[3], ctx);
    if (isErr(tails)) return tails;
    if (isErr(type)) return type;
    const tl = Math.trunc(tails), ty = Math.trunc(type);
    if ((tl !== 1 && tl !== 2) || ty < 1 || ty > 3) return ERR.NUM;
    if (ty === 1 && count(args[0]) !== count(args[1])) return ERR.NA;
    if (ty !== 1 && [args[0], args[1]].some((a) => held(a, ctx).flat().filter((x) => typeof x === "number").length < 2)) return ERR.DIV0;
    return undefined;
  },
  VLOOKUP: (args, ctx) => (blankExact(args, ctx) ? ERR.NA : isMany(args[2]) && held(args[2], ctx).flat().some((x) => typeof x === "number" && x > dimsOf(args[1])[1]) ? ERR.REF : undefined),
  HLOOKUP: (args, ctx) => (blankExact(args, ctx) ? ERR.NA : isMany(args[2]) && held(args[2], ctx).flat().some((x) => typeof x === "number" && x > dimsOf(args[1])[0]) ? ERR.REF : undefined),
};
/** The arguments that are text (any value goes in as its text): their places, or "all". */
const TEXT_AT: Record<string, typeof ONE | readonly number[]> = {
  CLEAN: [0], CODE: [0], UNICODE: [0], TRIM: [0], LOWER: [0], UPPER: [0], PROPER: [0], LEN: [0], LEFT: [0], RIGHT: [0], MID: [0], REPT: [0],
  REPLACE: [0, 3], SUBSTITUTE: [0, 1, 2], FIND: [0, 1], SEARCH: [0, 1], EXACT: [0, 1], CONCATENATE: ONE, TEXTJOIN: ONE,
};
/** Complex-number arguments: a plain number there is that number as text (=IMSUB("3+4i",1) is 2+4i, as in Excel). */
const COMPLEX_AT: Record<string, readonly number[]> = {
  ...Object.fromEntries("IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMCOSH IMCOT IMCSC IMCSCH IMEXP IMLN IMLOG10 IMLOG2 IMREAL IMSEC IMSECH IMSIN IMSINH IMSQRT IMTAN IMPOWER".split(" ").map((n) => [n, [0]])),
  IMDIV: [0, 1], IMSUB: [0, 1],
};
/** Complex numbers given back as text, each part to 15 significant digits as Excel writes them (3+4i, not 3.0000000000000004+3.9999999999999996i). */
const IM_TEXT = new Set("IMCONJUGATE IMCOS IMCOSH IMCOT IMCSC IMCSCH IMEXP IMLN IMLOG10 IMLOG2 IMSEC IMSECH IMSIN IMSINH IMSQRT IMTAN IMPOWER IMDIV IMSUB".split(" "));
const imTidy = (t: string) => (/^[-+0-9.eE]*[ij]?$|^[-+0-9.eE]+[-+][0-9.eE]*[ij]$/.test(t) ? t.replace(/\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g, (x) => String(Number(Number(x).toPrecision(15))).toUpperCase()) : t);
/** Functions whose answer is #NUM! where it would be infinite (Excel's ATANH(1)). */
const INFINITE_NUM = new Set(["ATANH", "FISHER", "ACOTH"]);
/** Checks before the library works a function out: an answer of their own where Excel has one (PROB's probabilities
 *  each from 0 to 1 and adding up to 1, #NUM! otherwise, a value that isn't a number left out with its probability:
 *  =PROB({1;2;blank},{0.5;0.25;0.25},1) is #NUM!, Excel's answer in round 16's oracle; LINEST's values all numbers,
 *  #VALUE! for a blank, text or TRUE among them, Excel's answer there too). */
const flatOf = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[][]).flat() : [v]);
const BEFORE: Record<string, (plain: unknown[]) => Val | undefined> = {
  PROB: (p) => {
    const xs = flatOf(p[0]), all = flatOf(p[1]), paired = xs.length === all.length;
    const ps = all.filter((x, i) => typeof x === "number" && (!paired || typeof xs[i] === "number" || isErr(xs[i]))) as number[];
    return ps.some((x) => x < 0 || x > 1) || Math.abs(ps.reduce((a, b) => a + b, 0) - 1) > 1e-9 ? ERR.NUM : undefined;
  },
  LINEST: (p) => (p.slice(0, 2).some((a) => a !== undefined && flatOf(a).some((x) => typeof x !== "number" && !isErr(x))) ? ERR.VALUE : undefined),
};
WHOLE.TTEST = WHOLE["T.TEST"];
/** Is a value more than one value (an array, or a block of cells)? */
export const isMany = (v: Val) => isArr(v) || (isArea(v) && (v.r1 !== v.r2 || v.c1 !== v.c2));
/** A function made with LAMBDA: its names (from `optional` on they may be left out), its body and the LET / LAMBDA
 *  names it saw where it was made. Anything but a call gets #CALC! from it (a cell that ends on one shows #CALC!, as
 *  in Excel), so it travels as that error. */
export class Lambda extends Error {
  readonly params: string[]; readonly optional: number; readonly body: import("./formula.ts").Node; readonly scope?: ReadonlyMap<string, Val>;
  constructor(params: string[], optional: number, body: import("./formula.ts").Node, scope?: ReadonlyMap<string, Val>) { super("#CALC!"); this.params = params; this.optional = optional; this.body = body; this.scope = scope; }
}

// ── Errors ───────────────────────────────────────────────
const fe = (F as any).utils.errors as Record<string, Error>;
const known = new Map<string, Error>(Object.values(fe).map((e) => [e.message, e]));
export const errOf = (text: string): Error => { let e = known.get(text); if (!e) known.set(text, (e = new Error(text))); return e; };
export const ERR = { DIV0: errOf("#DIV/0!"), NA: errOf("#N/A"), NAME: errOf("#NAME?"), NUM: errOf("#NUM!"), REF: errOf("#REF!"), VALUE: errOf("#VALUE!"), NULL: errOf("#NULL!"), CIRC: errOf("#CIRC!"), CALC: errOf("#CALC!"), SPILL: errOf("#SPILL!") };
const EXCEL = new Set(["#DIV/0!", "#N/A", "#NAME?", "#NUM!", "#REF!", "#VALUE!", "#NULL!", "#CIRC!", "#CALC!", "#SPILL!"]);
export const isErr = (v: unknown): v is Error => v instanceof Error;
export const isArea = (v: unknown): v is Area => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Error) && !(v instanceof Date);
export const isArr = (v: unknown): v is Arr => Array.isArray(v);

// ── Turning values into what an operation needs ──────────
const NUMERIC = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/;
export function toNum(v: Item): number | Error {
  if (typeof v === "number") return v;
  if (v === null) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isErr(v)) return v;
  if (NUMERIC.test(v)) return Number(v);
  const p = parseInput(v).v; // "$1,200", "12%", "3/4/2026"
  return typeof p === "number" ? p : ERR.VALUE;
}
export const toText = (v: Item): string => (v === null ? "" : typeof v === "number" ? valueText(v) : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : isErr(v) ? v.message : v);
export function toBool(v: Item): boolean | Error {
  if (typeof v === "boolean") return v;
  if (v === null) return false;
  if (typeof v === "number") return v !== 0;
  if (isErr(v)) return v;
  return /^true$/i.test(v) ? true : /^false$/i.test(v) ? false : ERR.VALUE;
}
const rank = (v: Item) => (v === null ? 0 : typeof v === "number" ? 1 : typeof v === "string" ? 2 : typeof v === "boolean" ? 3 : 4);
/** Excel's ordering: numbers before text before TRUE/FALSE; text ignores case; an empty cell is 0 or "". */
/** The order SORT and SORTBY put two keys in (dir 1 up, -1 down): an empty cell goes last either way, as Excel's own sort puts them. */
const sortOrder = (a: Item, b: Item, dir: number) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : dir * compare(a, b));
export function compare(a: Item, b: Item): number {
  if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "string") { const x = a.toLowerCase(), y = (b as string).toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
  return (a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0;
}
/** One value out of whatever a sub-expression produced: a range gives the cell on this formula's row (a column of
 *  cells) or column (a row of cells), and #VALUE! when it has none there, Excel's implicit intersection (=A2:A5 typed
 *  as a plain formula on row 10 is #VALUE! in Excel). */
export function single(v: Val, ctx: Ctx): Item {
  if (isArr(v)) return cellAt(v, 0, 0) ?? null; // (its first place may be in a run: TAKE(A:A+1,-1))
  if (!isArea(v)) return v;
  if (v.r1 === v.r2 && v.c1 === v.c2) return ctx.at(v.sid, v.r1, v.c1);
  if (v.c1 === v.c2) return ctx.r >= v.r1 && ctx.r <= v.r2 ? ctx.at(v.sid, ctx.r, v.c1) : ERR.VALUE;
  if (v.r1 === v.r2) return ctx.c >= v.c1 && ctx.c <= v.c2 ? ctx.at(v.sid, v.r1, ctx.c) : ERR.VALUE;
  return ctx.r >= v.r1 && ctx.r <= v.r2 && ctx.c >= v.c1 && ctx.c <= v.c2 ? ctx.at(v.sid, ctx.r, ctx.c) : ERR.VALUE;
}
/** A value as a block laid out in full: what lies past what it holds too, blanks past a sheet's data and an operator's
 *  runs alike (past 4,194,304 places, #NUM!). For what reads places by where they are (FILTER, SORT, the stacks…). */
export const grid = (v: Val, ctx: Ctx): Arr => { const m = laidOut(v, ctx); return isErr(m) ? [[m]] : m; };
/** A value as a block as far as it holds anything: past that, laid out only where it isn't blank. Only for what skips
 *  blank places wherever they are (numbers only, the D-functions' records), so the blanks left out change nothing. */
const held = (v: Val, ctx: Ctx): Arr => { const m = laidOut(v, ctx, true); return isErr(m) ? [[m]] : m; };
/** grid and held, with #NUM! for a block too big to lay out (past 4,194,304 places) rather than inside it. */
function laidOut(v: Val, ctx: Ctx, heldOnly = false): Arr | Error {
  const m = isArr(v) ? v : isArea(v) ? ctx.arr(v) : [[v]];
  return !pastHeld(m) || (heldOnly && !hasTail(m)) ? m : full(m);
}
// A block of cells read as values is read only as far as the sheet has anything when it's huge (a whole column): what
// lies past that is empty. Its true size goes with it (TRUE_SIZE), so nothing that depends on the size reads the
// clipped one: ROWS, COLUMNS, COUNTBLANK, TAKE and DROP, a spill's size. (Up to 200,000 cells a block is read whole.)
// What lies past it is a block's runs (tail.ts): blanks for a block of cells, or what an operator or a function made of
// them (A:A="" is TRUE all the way down). Functions that walk a block count them at once (block, tailOf, zip); the
// rest get it laid out in full (grid), never the part held as if it were all of it (review round 9).
export { at2, cellAt, full, pastHeld, placewise, sizeOf, sizedArr, slice, tailOf } from "./tail.ts";
/** A value's size as Excel sees it (a block of cells by its address, an array by its true size, one value 1×1). */
export const dimsOf = (v: Val): readonly [number, number] => (isArea(v) ? [v.r2 - v.r1 + 1, v.c2 - v.c1 + 1] : isArr(v) ? sizeOf(v) : [1, 1]);
/** A value as a block, its runs kept (for what counts what lies past what it holds at once). */
export const block = (v: Val, ctx: Ctx): Arr => (isArr(v) ? v : isArea(v) ? ctx.arr(v) : [[v]]);
const flat = (v: Val, ctx: Ctx): Item[] => (isArr(v) || isArea(v) ? grid(v, ctx).flat() : [v]);
/** …and as far as it holds anything (for what skips blanks, as held). */
const heldFlat = (v: Val, ctx: Ctx): Item[] => (isArr(v) || isArea(v) ? held(v, ctx).flat() : [v]);
/** How many places past a clipped block's data hold something that counts (none for plain blanks). */
/** How many places of a block hold something that counts: what it holds one by one, its runs at once. */
const counted = (v: Val, ctx: Ctx, counts: (x: Item) => boolean): number => { const g = block(v, ctx); let n = 0; for (const row of g) for (const x of row) if (counts(x)) n++; for (const [x, k] of tailOf(g)) if (counts(x)) n += k; return n; };
const firstErr = (items: Item[]) => items.find(isErr);

// ── Matching (SUMIF, COUNTIF, XLOOKUP's wildcards) ───────
function wild(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "~" && i + 1 < pattern.length) re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else re += ch === "*" ? "[\\s\\S]*" : ch === "?" ? "[\\s\\S]" : ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}
/** A test from a criterion like 5, "apple", ">10", "<>done", "a*". */
export function criterion(c: Item): (v: Item) => boolean {
  if (isErr(c)) return (v) => v === c;
  if (c === null) return criterion(0); // an empty criteria cell is 0 (Microsoft's COUNTIFS article), not "" (review round 8)
  if (typeof c === "number") return (v) => (typeof v === "number" ? v === c : typeof v === "string" && NUMERIC.test(v) && Number(v) === c);
  if (typeof c === "boolean") return (v) => v === c;
  const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(c)!, op = m[1] ?? "=", rest = m[2];
  if (rest === "") return op === "<>" ? (v) => v !== null && v !== "" : op === "=" ? (v) => v === null || v === "" : () => false;
  // an error's own words are that error, as Excel's criteria read them: COUNTIF(A:A,"#N/A") counts the #N/A errors and
  // "<>#N/A" everything else (review round 13); an error has no order
  const named = [...EXCEL].find((x) => x === rest.toUpperCase());
  if (named) { const e = errOf(named); return op === "=" ? (v) => v === e : op === "<>" ? (v) => v !== e : () => false; }
  const p = /^(true|false)$/i.test(rest) ? /^true$/i.test(rest) : parseInput(rest).v;
  if (typeof p === "number" || typeof p === "boolean") {
    const same = (v: Item) => (typeof p === "number" ? (typeof v === "number" ? v === p : typeof v === "string" && NUMERIC.test(v) && Number(v) === p) : v === p);
    if (op === "=") return same;
    if (op === "<>") return (v) => !same(v);
    return (v) => typeof v === typeof p && ((x: any) => (op === "<" ? x < p : op === ">" ? x > p : op === "<=" ? x <= p : x >= p))(v);
  }
  if (op === "=" || op === "<>") {
    const re = /[*?~]/.test(rest) ? wild(rest) : null, low = rest.toLowerCase();
    const hit = (v: Item) => typeof v === "string" && (re ? re.test(v) : v.toLowerCase() === low);
    return op === "=" ? hit : (v) => !hit(v);
  }
  const low = rest.toLowerCase();
  return (v) => typeof v === "string" && ((x) => (op === "<" ? x < low : op === ">" ? x > low : op === "<=" ? x <= low : x >= low))(v.toLowerCase());
}
/** h rows × w columns read from `other`'s top-left corner (SUMIF's sum_range takes its range's shape; past the sheet's
 *  edge there's nothing). */
const shaped = (other: Val, h: number, w: number, ctx: Ctx): Arr =>
  (isArea(other) ? ctx.arr({ ...other, r2: Math.min(MAX_ROWS - 1, other.r1 + h - 1), c2: Math.min(MAX_COLS - 1, other.c1 + w - 1) }) : block(other, ctx));
/** The …IFS walk: the ranges (and the sum range) paired place by place whatever sheet each is on, through tail.ts zip:
 *  the places within what any of them holds tried one by one, the rest (blank, or runs) once per run. What comes back:
 *  how many places pass every criterion, and the sum range's value at them, with how many places hold it. */
function ifs(args: Val[], ctx: Ctx, from: number, sumArg?: Val): { count: number; vals: [Item, number][]; bad?: Error } {
  if ((args.length - from) % 2 || args.length - from < 2) return { count: 0, vals: [], bad: ERR.VALUE };
  // every range (and SUMIFS's sum range) the same size as the first: #VALUE! otherwise, as in Excel
  const [h, w] = dimsOf(args[from]);
  for (let i = 0; i < args.length; i += i < from ? 1 : 2) { const [a, b] = dimsOf(args[i]); if (i !== from && (a !== h || b !== w)) return { count: 0, vals: [], bad: ERR.VALUE }; }
  const arrs: Arr[] = [], tests: ((v: Item) => boolean)[] = [];
  for (let i = from; i < args.length; i += 2) { arrs.push(i === from ? block(args[from], ctx) : shaped(args[i], h, w, ctx)); tests.push(criterion(single(args[i + 1], ctx))); }
  const sumArr = sumArg === undefined ? undefined : shaped(sumArg, h, w, ctx);
  let count = 0;
  const vals: [Item, number][] = [];
  const visit = (v: Item[], n: number) => { for (let k = 0; k < tests.length; k++) if (!tests[k](v[k])) return; count += n; if (sumArr) vals.push([v[tests.length], n]); };
  zip(sumArr ? [...arrs, sumArr] : arrs, (_r, _c, v) => visit(v, 1), (_q, v, n) => visit(v, n));
  return { count, vals };
}
/** SUMIF / AVERAGEIF: the range, one criterion, and the sum range (the range itself when it's left out). */
const ifsOver = (args: Val[], ctx: Ctx) => { const rng = block(args[0], ctx), x = ifs([rng, args[1] ?? null], ctx, 0, args[2] === undefined || args[2] === null ? rng : args[2]); return x.bad ?? weighted(x.vals); };
/** SUMIFS, AVERAGEIFS, MAXIFS, MINIFS: the sum range first, then ranges and criteria. */
const ifsSum = (args: Val[], ctx: Ctx) => { const x = ifs(args, ctx, 1, args[0]); return x.bad ?? weighted(x.vals); };
/** The numbers among values with how many places hold each (an error among them is the answer). */
function weighted(vals: [Item, number][]): { s: number; n: number; lo: number; hi: number } | Error {
  let s = 0, n = 0, lo = Infinity, hi = -Infinity;
  for (const [v, k] of vals) { if (isErr(v)) return v; if (typeof v === "number") { s += v * k; n += k; if (v < lo) lo = v; if (v > hi) hi = v; } }
  return { s, n, lo, hi };
}
const sum = (xs: number[]) => { let s = 0; for (const x of xs) s += x; return s; };

// ── Numbers out of arguments, the way SUM reads them ─────
// a number typed straight into the call counts whatever it is ("3", TRUE); inside a range only real numbers do. What a
// clipped block holds past its data (its fill: --(A:A="") is 1 all the way down) goes to `past` as [value, how many]
// when it's given (SUM, AVERAGE, MIN, MAX, PRODUCT: counted at once), else is counted out (up to four million of them)
const PAST_MAX = 1 << 22;
function pastOf(g: Arr, past: [number, number][] | undefined, out: number[], as: (v: Item) => number | null): Error | null {
  for (const [f, n] of tailOf(g)) {
    if (f === null) continue;
    if (isErr(f)) return f;
    const x = as(f);
    if (x === null) continue;
    if (past) past.push([x, n]);
    else if (n > PAST_MAX) return ERR.NUM;
    else for (let i = 0; i < n; i++) out.push(x);
  }
  return null;
}
function numbers(args: Val[], ctx: Ctx, past?: [number, number][]): number[] | Error {
  const out: number[] = [];
  for (const a of args) {
    if (isArr(a) || (isArea(a) && !(a.r1 === a.r2 && a.c1 === a.c2))) {
      const g = block(a, ctx);
      for (const row of g) for (const v of row) { if (typeof v === "number") out.push(v); else if (isErr(v)) return v; }
      const e = pastOf(g, past, out, (v) => (typeof v === "number" ? v : null));
      if (e) return e;
    }
    else if (isArea(a)) { const v = single(a, ctx); if (typeof v === "number") out.push(v); else if (isErr(v)) return v; }
    else if (a !== null) { const n = toNum(a); if (isErr(n)) return n; out.push(n); }
  }
  return out;
}
const agg = (fn: (xs: number[]) => Item) => (args: Val[], ctx: Ctx): Item => { const xs = numbers(args, ctx); return isErr(xs) ? xs : fn(xs); };
/** SUM and the like over numbers and [value, how many] of the ones past a clipped block's data, counted at once. */
const aggPast = (fn: (xs: number[], past: [number, number][]) => Item) => (args: Val[], ctx: Ctx): Item => { const past: [number, number][] = [], xs = numbers(args, ctx, past); return isErr(xs) ? xs : fn(xs, past); };
/** The …A functions' reading (AVERAGEA, STDEVA, MAXA…): in a range or an array TRUE is 1, FALSE and text are 0, an
 *  empty cell is left out; typed straight in, a value counts as it reads (text that isn't a number is #VALUE!). */
function numbersA(args: Val[], ctx: Ctx): number[] | Error {
  const out: number[] = [];
  const one = (v: Item): Error | null => { if (isErr(v)) return v; if (typeof v === "number") out.push(v); else if (typeof v === "boolean") out.push(v ? 1 : 0); else if (typeof v === "string") out.push(0); return null; };
  for (const a of args) {
    if (isArr(a) || isArea(a)) {
      const g = block(a, ctx);
      for (const row of g) for (const v of row) { const e = one(v); if (e) return e; }
      const e = pastOf(g, undefined, out, (v) => (typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : typeof v === "string" ? 0 : null));
      if (e) return e;
    }
    else if (a !== null) { const n = toNum(a); if (isErr(n)) return n; out.push(n); }
  }
  return out;
}
const aggA = (fn: (xs: number[]) => Item) => (args: Val[], ctx: Ctx): Item => { const xs = numbersA(args, ctx); return isErr(xs) ? xs : fn(xs); };
/** AND, OR and XOR: how many TRUEs and FALSEs among the arguments. In a block or an array TRUE, FALSE and numbers count
 *  (0 is FALSE), text and blanks are left out, and what lies past a clipped block's data counts at once (AND(A:A<>"")
 *  is FALSE for the million blanks below); typed straight in, text must say TRUE or FALSE (#VALUE! otherwise). */
function truths(args: Val[], ctx: Ctx): { t: number; f: number } | Error {
  let t = 0, f = 0;
  const one = (v: Item, inBlock: boolean, n = 1): Error | null => {
    if (isErr(v)) return v;
    if (typeof v === "boolean" || typeof v === "number") { if (v === true || (typeof v === "number" && v !== 0)) t += n; else f += n; return null; }
    if (v === null || inBlock) return null;
    if (/^true$/i.test(v)) t += n; else if (/^false$/i.test(v)) f += n; else return ERR.VALUE;
    return null;
  };
  for (const a of args) {
    if (isArr(a) || isArea(a)) {
      const g = block(a, ctx);
      for (const row of g) for (const v of row) { const e = one(v, true); if (e) return e; }
      for (const [v, n] of tailOf(g)) { const e = one(v, true, n); if (e) return e; }
    } else if (a !== null) { const e = one(a, false); if (e) return e; }
  }
  return { t, f };
}
/** Variance with n − d in the divisor (d = 1 for a sample, 0 for a population): too few values is #DIV/0!. */
const variance = (d: 0 | 1) => (xs: number[]): Item => { const n = xs.length; if (n - d < 1 || n < 1) return ERR.DIV0; const m = sum(xs) / n; let q = 0; for (const x of xs) q += (x - m) ** 2; return q / (n - d); };
const stdev = (d: 0 | 1) => (xs: number[]): Item => { const v = variance(d)(xs); return typeof v === "number" ? Math.sqrt(v) : v; };

// ── The database functions (DSUM, DCOUNT, DGET…) ─────────
// Written here from Microsoft's help articles on them (review round 8: the library's gave #VALUE! for a whole-column
// database and for "=" as a criterion) and Excel's own answers (the round-8 oracle). The database's first row names its
// fields and every later row is a record, an empty one not (nor what lies past a whole column's data: Excel's DGET over
// G:H finds one record, not a million blank ones). The criteria's first row names fields too; a record matches when
// every condition in some row of them holds, an empty cell being no condition. A condition is COUNTIF's, but text with
// no comparison in front means "begins with" ("a" finds "ab").
const fieldName = (v: Item) => (v === null ? "" : typeof v === "string" ? v.trim().toLowerCase() : String(v).toLowerCase());
function dbCriterion(v: Item): (x: Item) => boolean {
  if (typeof v === "string" && !/^(<=|>=|<>|<|>|=)/.test(v)) { const t = criterion(`${v}*`); return (x) => typeof x === "string" && t(x); }
  return criterion(v);
}
/** The field's value in each matching record (1 for each when the field is left out: DCOUNT and DCOUNTA count records). */
function dbValues(args: Val[], ctx: Ctx, optional = false): Item[] | Error {
  if (!isMany(args[0]) || !isMany(args[2] ?? null)) return ERR.VALUE;
  const db = held(args[0], ctx), crit = held(args[2], ctx), head = (db[0] ?? []).map(fieldName); // (records past the sheet's data are skipped)
  let col: number | null = null;
  // (left out: DCOUNT and DCOUNTA count the records; an empty cell given for it is #VALUE!, as in Excel)
  const omitted = args[1] === undefined || args[1] === null, f = omitted ? null : single(args[1], ctx);
  if (isErr(f)) return f;
  if (f === null) { if (!optional || !omitted) return ERR.VALUE; }
  else if (typeof f === "number" || typeof f === "boolean") { const n = Math.trunc(Number(f)); if (n < 1 || n > head.length) return ERR.VALUE; col = n - 1; }
  else { const i = head.indexOf(fieldName(f)); if (i < 0) return ERR.VALUE; col = i; }
  const cHead = (crit[0] ?? []).map(fieldName), cAt = isArea(args[2]) ? args[2] : null;
  // a computed criterion: a formula under a heading that names no field (or none), true or false for each record, its
  // relative references to the first record moved down to the record (Microsoft's help on criteria ranges)
  type Cond = { at: number; test: (x: Item) => boolean } | { f: string; sid: number; r: number; c: number };
  const rows = crit.slice(1).map((row, i) => cHead.flatMap((h, j): Cond[] => {
    const f = cAt && ctx.evalAt && head.indexOf(h) < 0 ? ctx.formulaAt(cAt.sid, cAt.r1 + 1 + i, cAt.c1 + j) : undefined;
    if (f !== undefined) return [{ f, sid: cAt!.sid, r: cAt!.r1 + 1 + i, c: cAt!.c1 + j }];
    const v = row[j] ?? null;
    return v === null || v === "" ? [] : [{ at: head.indexOf(h), test: dbCriterion(v) }];
  }));
  const holds = (x: Cond, rec: Item[], k: number) => {
    if ("test" in x) return x.at >= 0 && x.test(rec[x.at] ?? null);
    const v = ctx.evalAt!(shiftFormula(x.f, k, 0), x.sid, x.r + k, x.c), one = isArea(v) ? ctx.at(v.sid, v.r1, v.c1) : isArr(v) ? cellAt(v, 0, 0) ?? null : v;
    return one === true || (typeof one === "number" && one !== 0);
  };
  const out: Item[] = [];
  for (let r = 1; r < db.length; r++) {
    const rec = db[r];
    if (rec.every((v) => v === null || v === "")) continue;
    if (rows.length && !rows.some((conds) => conds.every((x) => holds(x, rec, r - 1)))) continue;
    out.push(col === null ? 1 : rec[col] ?? null);
  }
  return out;
}
/** A database function from what it makes of the matching records' numbers. */
const dbNumbers = (fn: (xs: number[]) => Item, optional = false) => (args: Val[], ctx: Ctx): Item => {
  const vs = dbValues(args, ctx, optional);
  if (isErr(vs)) return vs;
  const xs: number[] = [];
  for (const v of vs) { if (isErr(v)) return v; if (typeof v === "number") xs.push(v); }
  return fn(xs);
};
/** The numbers of a data argument (an array or range: its numbers; typed straight in: as it reads), sorted up. */
function dataOf(v: Val, ctx: Ctx): number[] | Error { const xs = numbers([v], ctx); return isErr(xs) ? xs : xs.sort((a, b) => a - b); }
/** PERCENTILE.INC / .EXC on sorted numbers: interpolated between the two values around the rank. */
function pct(xs: number[], k: number, exc: boolean): Item {
  const n = xs.length;
  if (!n) return ERR.NUM;
  if (exc ? k <= 0 || k >= 1 : k < 0 || k > 1) return ERR.NUM;
  const rank = exc ? k * (n + 1) - 1 : k * (n - 1); // 0-based
  if (exc && (rank < 0 || rank > n - 1)) return ERR.NUM;
  const lo = Math.floor(rank), hi = Math.min(n - 1, lo + 1);
  return xs[lo] + (xs[hi] - xs[lo]) * (rank - lo);
}
/** MODE and MODE.MULT: the numbers that come up most (at least twice), in the order they first come; text typed in
 *  is a value that never repeats; nothing to look at is #VALUE!. */
function modes(args: Val[], ctx: Ctx): number[] | Error {
  const xs: number[] = [];
  let typed = false;
  for (const a of args) {
    if (isArr(a) || (isArea(a) && !(a.r1 === a.r2 && a.c1 === a.c2))) { for (const row of held(a, ctx)) for (const v of row) { if (isErr(v)) return v; if (typeof v === "number") xs.push(v); } }
    else if (isArea(a)) { const v = single(a, ctx); if (isErr(v)) return v; if (typeof v === "number") xs.push(v); }
    else if (a !== null) { const n = toNum(a); if (isErr(n)) { if (typeof a === "string") { typed = true; continue; } return n; } xs.push(n); typed = true; }
  }
  if (!xs.length && !typed) return ERR.VALUE;
  const count = new Map<number, number>();
  for (const x of xs) count.set(x, (count.get(x) ?? 0) + 1);
  const most = maxOf([...count.values()], 0);
  return most < 2 ? ERR.NA : [...count.keys()].filter((x) => count.get(x) === most);
}
/** Excel's own day of the week (0 = Sunday) for a serial, on the workbook's calendar (day 1 is a Sunday there). */
const dowOf = (n: number) => serialParts(Math.floor(n)).dow;
/** A WORKDAY.INTL / NETWORKDAYS.INTL weekend: which days of the week (0 = Sunday) are off. */
function weekendOf(v: Val | undefined, ctx: Ctx): Set<number> | Error {
  const w = v === undefined ? 1 : single(v, ctx);
  if (isErr(w)) return w;
  if (typeof w === "string") {
    if (!/^[01]{7}$/.test(w)) return ERR.VALUE; // (every day off: no working days to count, or to step to)
    return new Set([...w].flatMap((ch, i) => (ch === "1" ? [(i + 1) % 7] : []))); // Monday first
  }
  const k = w === null ? 1 : toNum(w);
  if (isErr(k)) return k;
  const n = Math.trunc(k);
  if (n >= 1 && n <= 7) return new Set([(n + 5) % 7, (n + 6) % 7]); // 1: Saturday and Sunday … 7: Friday and Saturday
  if (n >= 11 && n <= 17) return new Set([(n - 11) % 7]); // 11: Sunday only … 17: Saturday only
  return ERR.NUM;
}
/** A list of holidays: their whole days. */
function holidaysOf(v: Val | undefined, ctx: Ctx): Set<number> | Error {
  if (v === undefined || v === null) return new Set();
  const out = new Set<number>();
  for (const x of heldFlat(v, ctx)) { if (isErr(x)) return x; if (typeof x === "number") out.add(Math.floor(x)); else if (typeof x === "string") { const n = toNum(x); if (isErr(n)) return ERR.VALUE; out.add(Math.floor(n)); } }
  return out;
}
function networkdays(a: Val, b: Val, weekend: Set<number>, hol: Set<number>, ctx: Ctx): Item {
  const s = toNum(single(a, ctx) ?? 0), e = toNum(single(b, ctx) ?? 0);
  if (isErr(s)) return s;
  if (isErr(e)) return e;
  const lo = Math.floor(Math.min(s, e)), hi = Math.floor(Math.max(s, e));
  if (lo < 0) return ERR.NUM;
  let n = 0;
  for (let d = lo; d <= hi; d++) if (!weekend.has(dowOf(d)) && !hol.has(d)) n++;
  return s > e ? -n : n;
}
function workday(a: Val, b: Val, weekend: Set<number>, hol: Set<number>, ctx: Ctx): Item {
  const s = toNum(single(a, ctx) ?? 0), k = toNum(single(b, ctx) ?? 0);
  if (isErr(s)) return s;
  if (isErr(k)) return k;
  if (s < 0) return ERR.NUM;
  let d = Math.floor(s), left = Math.trunc(k);
  const step = left < 0 ? -1 : 1;
  if (left && weekend.size === 7) return ERR.VALUE;
  while (left !== 0) { d += step; if (d < 0) return ERR.NUM; if (!weekend.has(dowOf(d)) && !hol.has(d)) left -= step; }
  return d;
}
/** DAYS360: 30-day months; the US method (method FALSE) or the European one (TRUE), as Microsoft's help describes. */
const days360 = $.days360;
const num1 = (v: Val | undefined, ctx: Ctx, def?: number): number | Error => (v === undefined || (v === null && def !== undefined) ? def ?? ERR.VALUE : toNum(single(v, ctx)));
const dateOf = (v: Val | undefined, ctx: Ctx): number | Error => { const n = num1(v, ctx); return isErr(n) ? n : n < 0 ? ERR.NUM : n; };
const part = (get: (p: ReturnType<typeof serialParts>) => number) => (args: Val[], ctx: Ctx): Item => { const n = dateOf(args[0], ctx); return isErr(n) ? n : get(serialParts(n)); };
const monthsOn = (args: Val[], ctx: Ctx, end: boolean): Item => {
  const n = dateOf(args[0], ctx), k = num1(args[1], ctx);
  if (isErr(n)) return n;
  if (isErr(k)) return k;
  const p = serialParts(n), m = p.m + Math.trunc(k);
  if (end) return dateSerial(p.y, m + 1, 0);
  const last = new Date(Date.UTC(p.y, m, 0)).getUTCDate();
  return dateSerial(p.y, m, Math.min(p.d, last));
};
function lookupIndex(key: Item, line: ReturnType<typeof lineOf>, mode: number, dir: number): number {
  // search modes 2 and -2: Excel's binary search, whatever order the line is really in (lookup-search.ts)
  if (Math.abs(dir) === 2 && mode !== 2) return binaryIndex(line, key, mode, dir < 0);
  const reverse = dir < 0;
  // a whole column's runs past what it holds (blank, or what an operator made of blanks) stand each for all of its
  // places: found as its first place searching forwards, its last backwards (XMATCH of an empty cell finds the first
  // empty one, or 1,048,576 backwards)
  const held = line.held.map((v, i) => [i, v] as const);
  const order: (readonly [number, Item])[] = reverse ? [...line.runs.map((q) => [q.to, q.v] as const).reverse(), ...held.reverse()] : [...held, ...line.runs.map((q) => [q.from, q.v] as const)];
  if (mode === 2 && typeof key === "string") { const re = wild(key); for (const [i, v] of order) if (typeof v === "string" && re.test(v)) return i; return -1; }
  for (const [i, v] of order) if (rank(v) === rank(key) && compare(v, key) === 0) return i;
  if (mode !== -1 && mode !== 1) return -1;
  let best: readonly [number, Item] | null = null;
  for (const e of order) {
    const v = e[1];
    if (v === null || rank(v) !== rank(key)) continue;
    const d = compare(v, key);
    if (mode === -1 ? d < 0 && (!best || compare(v, best[1]) > 0) : d > 0 && (!best || compare(v, best[1]) < 0)) best = e;
  }
  return best ? best[0] : -1;
}

/** An R1C1 reference (INDIRECT with a1 FALSE): R2C3; R[1]C[-1], counted from (r0, c0) and going round past an edge
 *  as Excel's do; R or C alone for that row or column; whole rows (R2, R[1]:R[3]) and columns (C3); a range of two of
 *  a kind; a sheet's name before it as in A1 ('My sheet'!R1C1). null if it isn't one. */
export function r1c1Ref(text: string, r0: number, c0: number): { sheet?: string; r1: number; c1: number; r2: number; c2: number } | null {
  const MR = MAX_ROWS, MC = MAX_COLS;
  let sheet: string | undefined, rest = text;
  const sm = /^(?:'((?:[^']|'')+)'|([^'!:[\]]+))!(.*)$/s.exec(text);
  if (sm) { sheet = sm[1] !== undefined ? sm[1].replace(/''/g, "'") : sm[2]; rest = sm[3]; }
  const at = (t: string | undefined, here: number, max: number): number | null => {
    if (t === undefined || t === "") return here;
    if (t[0] === "[") { const n = Number(t.slice(1, -1)); return (((here + n) % max) + max) % max; }
    const n = Number(t);
    return n >= 1 && n <= max ? n - 1 : null;
  };
  const part = (p: string): { r: [number, number] | null; c: [number, number] | null } | null => {
    const m = /^(?:(R)(\[[-+]?\d+\]|\d+)?)?(?:(C)(\[[-+]?\d+\]|\d+)?)?$/i.exec(p);
    if (!m || (!m[1] && !m[3])) return null;
    const r = m[1] ? at(m[2], r0, MR) : null, c = m[3] ? at(m[4], c0, MC) : null;
    if ((m[1] && r === null) || (m[3] && c === null)) return null;
    return { r: m[1] ? [r!, r!] : null, c: m[3] ? [c!, c!] : null };
  };
  const bits = rest.split(":");
  if (bits.length > 2) return null;
  const ps = bits.map(part);
  if (ps.some((x) => !x)) return null;
  const [p, q = p] = ps as { r: [number, number] | null; c: [number, number] | null }[];
  if (!!p.r !== !!q.r || !!p.c !== !!q.c) return null; // (a row with a column, a cell with a row: not a reference)
  const rr = p.r ? [Math.min(p.r[0], q.r![0]), Math.max(p.r[0], q.r![0])] : [0, MR - 1], cc = p.c ? [Math.min(p.c[0], q.c![0]), Math.max(p.c[0], q.c![0])] : [0, MC - 1];
  return { ...(sheet !== undefined ? { sheet } : {}), r1: rr[0], r2: rr[1], c1: cc[0], c2: cc[1] };
}

/** TOCOL / TOROW: a block's values in one column or row (ignore: 1 blanks, 2 errors, 3 both; scan by column or row). */
function line(args: Val[], ctx: Ctx, col: boolean): Val {
  const a = grid(args[0], ctx), ig = num1(args[1], ctx, 0), byCol = args[2] !== undefined && toBool(single(args[2], ctx)) === true;
  if (isErr(ig)) return ig;
  const out: Item[] = [];
  const take = (v: Item) => { if ((ig === 1 || ig === 3) && v === null) return; if ((ig === 2 || ig === 3) && isErr(v)) return; out.push(v); };
  if (byCol) { for (let c = 0; c < (a[0]?.length ?? 0); c++) for (let r = 0; r < a.length; r++) take(a[r][c]); }
  else for (const row of a) for (const v of row) take(v);
  if (!out.length) return ERR.CALC;
  return col ? out.map((v) => [v]) : [out];
}

// ── Ours ─────────────────────────────────────────────────
type Native = (args: Val[], ctx: Ctx) => Val;
/** A value for each cell of a block (one for its first cell in an older formula, or for a single cell). */
const eachOf = (a: Area, ctx: Ctx, fn: (r: number, c: number) => Item): Val => (a.r1 === a.r2 && a.c1 === a.c2) || (ctx.legacy && !ctx.inArray) ? fn(a.r1, a.c1) : Array.from({ length: a.r2 - a.r1 + 1 }, (_, i) => Array.from({ length: a.c2 - a.c1 + 1 }, (_, j) => fn(a.r1 + i, a.c1 + j)));
/** The size several values laid over each other take: the most rows and the most columns among them. */
const dims = (gs: Arr[]): [number, number] => [Math.max(1, ...gs.map((g) => g.length)), Math.max(1, ...gs.map((g) => g[0]?.length ?? 0))];
/** TAKE / DROP: the first (last, when negative) rows and columns of an array, or all but them. Nothing left is #CALC!. */
function cut(args: Val[], ctx: Ctx, take: boolean): Val {
  // (of a block of cells, the cells it keeps, as a block: its true size whatever the sheet holds)
  const A = isArea(args[0]) ? args[0] : null, a = A ? null : block(args[0], ctx), [h, w] = A ? dimsOf(A) : sizeOf(a!);
  const pick = (v: Val | undefined, n: number): [number, number] | Error => {
    if (v === undefined || v === null) return [0, n];
    const k = toNum(single(v, ctx));
    if (isErr(k)) return k;
    const m = Math.trunc(k), keep = take ? Math.min(Math.abs(m), n) : Math.max(0, n - Math.abs(m));
    return take ? (m >= 0 ? [0, keep] : [n - keep, n]) : m >= 0 ? [n - keep, n] : [0, keep];
  };
  const rs = pick(args[1], h), cs = pick(args[2], w);
  if (isErr(rs)) return rs;
  if (isErr(cs)) return cs;
  if (rs[1] <= rs[0] || cs[1] <= cs[0]) return take ? ERR.CALC : ERR.VALUE; // (Excel: DROP of every row is #VALUE!)
  if (A) return { ...A, r1: A.r1 + rs[0], r2: A.r1 + rs[1] - 1, c1: A.c1 + cs[0], c2: A.c1 + cs[1] - 1 };
  return slice(a!, rs[0], rs[1] - 1, cs[0], cs[1] - 1); // (of an array: what it keeps, runs and all)
}
/** A list of values and their dates (XNPV, XIRR): as many of each, every value a number, every date on or after the
 *  first (#NUM! otherwise, as in Excel). */
function cashOf(vals: Val, dates: Val, ctx: Ctx): [number, number][] | Error {
  const vs = flat(vals, ctx), ds = flat(dates, ctx);
  const e = firstErr(vs) ?? firstErr(ds);
  if (e) return e;
  if (vs.length !== ds.length || vs.length < 2) return ERR.NUM;
  const out: [number, number][] = [];
  for (let i = 0; i < vs.length; i++) {
    const v = vs[i], d = ds[i];
    if (typeof v !== "number" || typeof d !== "number") return ERR.VALUE;
    out.push([v, Math.floor(d)]);
  }
  if (out.some(([, d]) => d < out[0][1])) return ERR.NUM;
  return out;
}
/** A rate where f is zero: Newton's method from the guess, then, if that doesn't settle, a search outward from it for
 *  a change of sign narrowed by halving (#NUM! when there's none). */
function root(f: (r: number) => number, guess: number, search = true): Item {
  let r = guess;
  for (let i = 0; i < 100; i++) {
    const y = f(r), h = Math.max(1e-9, Math.abs(r) * 1e-9), d = (f(r + h) - f(r - h)) / (2 * h);
    if (!Number.isFinite(y) || !Number.isFinite(d) || d === 0) break;
    const next = r - y / d;
    if (!Number.isFinite(next) || next <= -1) break;
    if (Math.abs(next - r) < 1e-12 * Math.max(1, Math.abs(r))) return next;
    r = next;
  }
  if (!search) return ERR.NUM; // (XIRR: Newton's method only, as Excel's; a guess it wanders off from is #NUM!)
  // a sign change between -99.9999% and the guess or above it
  const pts = [-0.999999, -0.99, -0.9, -0.5, -0.2, 0, guess, 0.1, 0.25, 0.5, 1, 2, 5, 10, 100].sort((x, y) => x - y);
  let best: number | null = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    let lo = pts[i], hi = pts[i + 1], flo = f(lo), fhi = f(hi);
    if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) continue;
    for (let k = 0; k < 200 && hi - lo > 1e-15 * Math.max(1, Math.abs(lo)); k++) { const mid = (lo + hi) / 2, fm = f(mid); if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; } }
    const x = (lo + hi) / 2;
    if (best === null || Math.abs(x - guess) < Math.abs(best - guess)) best = x;
  }
  return best ?? ERR.NUM;
}
/** IRR's and MIRR's values: the numbers among them (text, TRUE and empty cells are left out, an error is the answer). */
const cashflow = (v: Val, ctx: Ctx): number[] | Error => { const xs = heldFlat(v, ctx), e = firstErr(xs); return e ?? xs.filter((x): x is number => typeof x === "number"); };
/** The delimiters of TEXTSPLIT / TEXTBEFORE / TEXTAFTER: one text, or a list of them. */
function delimsOf(v: Val, ctx: Ctx): string[] | Error {
  const xs = isArr(v) || isArea(v) ? flat(v, ctx) : [single(v, ctx)];
  const e = firstErr(xs);
  return e ? e : xs.map((x) => toText(x));
}
/** The first of several delimiters in a text from a place (the longest when two start together). */
function firstOf(t: string, ds: string[], from: number, fold: boolean): { at: number; len: number } | null {
  const hay = fold ? t.toLowerCase() : t;
  let best: { at: number; len: number } | null = null;
  for (const d of ds) {
    if (!d) continue;
    const at = hay.indexOf(fold ? d.toLowerCase() : d, from);
    if (at >= 0 && (!best || at < best.at || (at === best.at && d.length > best.len))) best = { at, len: d.length };
  }
  return best;
}
/** TEXTBEFORE / TEXTAFTER (Microsoft's help): the text before (after) the n-th delimiter, counted from the end when n is
 *  negative; the end of the text counts as one when match_end is 1. */
function textAround(args: Val[], ctx: Ctx, before: boolean): Item {
  const v = single(args[0], ctx);
  if (isErr(v)) return v;
  const t = toText(v), ds = delimsOf(args[1], ctx), n0 = num1(args[2], ctx, 1), mm = num1(args[3], ctx, 0), me = num1(args[4], ctx, 0);
  if (isErr(ds)) return ds;
  if (isErr(n0)) return n0;
  if (isErr(mm)) return mm;
  if (isErr(me)) return me;
  const n = Math.trunc(n0), fold = mm === 1, atEnd = me === 1, missing: Item = args[5] === undefined ? ERR.NA : single(args[5], ctx);
  if (n === 0 || Math.abs(n) > Math.max(1, t.length)) return ERR.VALUE;
  if (ds.every((d) => d === "")) return before ? (n > 0 ? "" : t) : n > 0 ? t : "";
  // every delimiter's place, in order
  const hits: { at: number; len: number }[] = [];
  for (let from = 0; ;) { const m = firstOf(t, ds, from, fold); if (!m) break; hits.push(m); from = m.at + m.len; }
  if (atEnd) { if (n > 0) hits.push({ at: t.length, len: 0 }); else hits.unshift({ at: 0, len: 0 }); }
  const k = n > 0 ? n - 1 : hits.length + n;
  if (k < 0 || k >= hits.length) return missing;
  const h = hits[k];
  return before ? t.slice(0, h.at) : t.slice(h.at + h.len);
}
/** RANK.EQ / RANK.AVG: where a number stands among the numbers of a range (biggest first unless order says), #N/A
 *  when it isn't among them. */
function rankOf(args: Val[], ctx: Ctx, avg: boolean): Item {
  const x = toNum(single(args[0], ctx) ?? 0), list = numbers([args[1]], ctx), o = num1(args[2], ctx, 0);
  if (isErr(x)) return x;
  if (isErr(list)) return list;
  if (isErr(o)) return o;
  const up = o !== 0, ahead = list.filter((v) => (up ? v < x : v > x)).length, same = list.filter((v) => v === x).length;
  if (!same) return ERR.NA;
  return avg ? ahead + (same + 1) / 2 : ahead + 1;
}
/** The ISO week (weeks start on Monday; week 1 holds the year's first Thursday), on Excel's calendar: its day 1 is a
 *  Sunday, so 1 January 1900 is in week 52 of 1899, as Excel has it. */
function isoWeek(n: number): number {
  const d = Math.floor(n), mon = (dowOf(d) + 6) % 7, thu = d - mon + 3;
  const y = thu < 1 ? 1899 : serialParts(thu).y, jan1 = y === 1899 ? -364 : dateSerial(y, 1, 1);
  return Math.floor((thu - jan1) / 7) + 1;
}
const areaArg = (v: Val | undefined, ctx: Ctx): Area => (v !== undefined && isArea(v) ? v : { sid: ctx.sid, r1: ctx.r, c1: ctx.c, r2: ctx.r, c2: ctx.c });
function dollars(args: Val[], ctx: Ctx, toDecimal: boolean): Item {
  const [d, f] = [num1(args[0], ctx), num1(args[1], ctx)];
  if (isErr(d)) return d;
  if (isErr(f)) return f;
  const frac = Math.trunc(f);
  if (frac < 0) return ERR.NUM;
  if (frac === 0) return ERR.DIV0;
  const sign = d < 0 ? -1 : 1, a = Math.abs(d), whole = Math.trunc(a), part = a - whole, scale = Math.pow(10, Math.ceil(Math.log10(frac)));
  return sign * (whole + (toDecimal ? (part * scale) / frac : (part * frac) / scale));
}
function hypgeom(args: Val[], ctx: Ctx, cumulative: Val | undefined | false): Item {
  const xs = [0, 1, 2, 3].map((i) => num1(args[i], ctx));
  for (const v of xs) if (isErr(v)) return v;
  const [k, n, K, N] = (xs as number[]).map(Math.trunc);
  let cum = false;
  if (cumulative !== false) { const c = toBool(single(cumulative ?? null, ctx)); if (isErr(c)) return c; cum = c; }
  if (k < 0 || n < 0 || n > N || K < 0 || K > N || N <= 0) return ERR.NUM; // (more successes than can be drawn is a chance of 0)
  // (distributions.ts: exact while the binomial coefficients are whole doubles, else Loader's identity; never a table of
  // log factorials as long as the population)
  return cum ? D.hypgeomCdf(k, n, K, N) : D.hypgeomPmf(k, n, K, N);
}
function percentRank(args: Val[], ctx: Ctx, exclusive: boolean): Item {
  if (typeof args[0] === "string") return ERR.VALUE; // (text typed in the call; a cell's text is just not a number)
  const xsAll = heldFlat(args[0], ctx), e = firstErr(xsAll);
  if (e) return e;
  const xs = xsAll.filter((x): x is number => typeof x === "number").sort((a, b) => a - b), x = num1(args[1], ctx), sig = num1(args[2], ctx, 3);
  if (isErr(x)) return x;
  if (isErr(sig)) return sig;
  const digits = Math.trunc(sig), n = xs.length;
  if (digits < 1) return ERR.NUM;
  if (!n) return ERR.NA;
  if (x < xs[0] || x > xs[n - 1]) return ERR.NA;
  const rankAt = (i: number) => (n === 1 ? 1 : exclusive ? (i + 1) / (n + 1) : i / (n - 1)); // (a lone value is all the way up)
  let i = xs.findIndex((v) => v >= x), r: number;
  if (xs[i] === x) r = rankAt(i);
  else r = rankAt(i - 1) + ((x - xs[i - 1]) / (xs[i] - xs[i - 1])) * (rankAt(i) - rankAt(i - 1));
  const f = Math.pow(10, digits);
  return Math.floor(r * f + 1e-9) / f;
}
function tbill(args: Val[], ctx: Ctx): { days: number; x: number } | Error {
  const [s, m, x] = [num1(args[0], ctx), num1(args[1], ctx), num1(args[2], ctx)];
  for (const v of [s, m, x]) if (isErr(v)) return v;
  const days = Math.trunc(m as number) - Math.trunc(s as number);
  if ((x as number) <= 0 || days <= 0 || days > 365 || (s as number) < 0) return ERR.NUM;
  return { days, x: x as number };
}
// ── The distributions (distributions.ts), with each one's domain as Microsoft's help article and Excel's answers give it ──
/** The first n arguments as numbers (an empty cell 0, TRUE 1, text that reads as a number), or the first that isn't. */
function numsOf(args: Val[], ctx: Ctx, n: number): number[] | Error {
  const out: number[] = [];
  for (let i = 0; i < n; i++) { const v = num1(args[i] ?? null, ctx); if (isErr(v)) return v; out.push(v); }
  return out;
}
const flagOf = (v: Val | undefined, ctx: Ctx): boolean | Error => toBool(single(v ?? null, ctx));
/** A probability or density as a value: past what a double holds (a density's infinite peak) is #NUM!. */
const prob = (x: number): Item => (Number.isFinite(x) ? x : ERR.NUM);
/** A distribution of (some numbers, then a TRUE/FALSE "cumulative" at place n): checked, then worked out. */
const withFlag = (n: number, fn: (v: number[], cum: boolean) => Item): Native => (args, ctx) => {
  const v = numsOf(args, ctx, n);
  if (isErr(v)) return v;
  const c = flagOf(args[n], ctx);
  return isErr(c) ? c : fn(v, c);
};
const plain = (n: number, fn: (v: number[]) => Item): Native => (args, ctx) => { const v = numsOf(args, ctx, n); return isErr(v) ? v : fn(v); };
/** A degrees-of-freedom argument: whole (cut toward zero), from 1 to 10^10. */
const dfOk = (k: number) => k >= 1 && k <= 1e10;
/** The numbers of a sample argument (a block's or an array's numbers; a value typed in counts only as a number), or its first error. */
function sample(v: Val, ctx: Ctx): number[] | Error {
  const out: number[] = [];
  for (const x of heldFlat(v, ctx)) { if (isErr(x)) return x; if (typeof x === "number") out.push(x); }
  return out;
}
const loneEmpty = (v: Val, ctx: Ctx) => isArea(v) && !isMany(v) && ctx.at(v.sid, v.r1, v.c1) === null;
const meanVar = (xs: number[]): [number, number] => { const m = sum(xs) / xs.length; let q = 0; for (const x of xs) q += (x - m) ** 2; return [m, q / (xs.length - 1)]; };
const DIST: Record<string, Native> = {};
const dist = (names: string, fn: Native) => { for (const n of names.split(" ")) DIST[n] = fn; };
dist("NORM.DIST NORMDIST", withFlag(3, ([x, m, s], cum) => (s <= 0 ? ERR.NUM : prob(cum ? D.normCdf((x - m) / s) : D.normPdf((x - m) / s) / s))));
dist("NORM.S.DIST", withFlag(1, ([z], cum) => prob(cum ? D.normCdf(z) : D.normPdf(z))));
dist("NORMSDIST", plain(1, ([z]) => prob(D.normCdf(z))));
dist("NORM.INV NORMINV", plain(3, ([p, m, s]) => (p <= 0 || p >= 1 || s <= 0 ? ERR.NUM : prob(m + s * D.normInv(p)))));
dist("NORM.S.INV NORMSINV", plain(1, ([p]) => (p <= 0 || p >= 1 ? ERR.NUM : prob(D.normInv(p)))));
dist("GAUSS", plain(1, ([z]) => prob(D.gaussHalf(z))));
dist("PHI", plain(1, ([z]) => prob(D.normPdf(z))));
dist("LOGNORM.DIST", withFlag(3, ([x, m, s], cum) => (x <= 0 || s <= 0 ? ERR.NUM : prob(cum ? D.normCdf((Math.log(x) - m) / s) : D.normPdf((Math.log(x) - m) / s) / (x * s)))));
dist("LOGNORMDIST", plain(3, ([x, m, s]) => (x <= 0 || s <= 0 ? ERR.NUM : prob(D.normCdf((Math.log(x) - m) / s)))));
dist("LOGNORM.INV LOGINV", plain(3, ([p, m, s]) => (p <= 0 || p >= 1 || s <= 0 ? ERR.NUM : prob(Math.exp(m + s * D.normInv(p))))));
dist("EXPON.DIST EXPONDIST", withFlag(2, ([x, l], cum) => (x < 0 || l <= 0 ? ERR.NUM : prob(cum ? -Math.expm1(-l * x) : l * Math.exp(-l * x)))));
// (the density at 0 is 0, whatever the shape: Excel's)
dist("WEIBULL.DIST WEIBULL", withFlag(3, ([x, a, b], cum) => {
  if (x < 0 || a <= 0 || b <= 0) return ERR.NUM;
  const t = Math.pow(x / b, a);
  return prob(cum ? -Math.expm1(-t) : x === 0 ? 0 : (a / b) * Math.pow(x / b, a - 1) * Math.exp(-t));
}));
// (the density at 0 is #NUM! for a shape up to 1, 0 above: Excel's)
dist("GAMMA.DIST GAMMADIST", withFlag(3, ([x, a, b], cum) => (x < 0 || a <= 0 || b <= 0 || (!cum && x === 0 && a <= 1) ? ERR.NUM : prob(cum ? D.gammaCdf(x, a, b) : D.gammaPdf(x, a, b)))));
dist("GAMMA.INV GAMMAINV", plain(3, ([p, a, b]) => (p < 0 || p >= 1 || a <= 0 || b <= 0 ? ERR.NUM : prob(D.gammaInv(p, a, b)))));
dist("GAMMALN GAMMALN.PRECISE", plain(1, ([x]) => (x <= 0 ? ERR.NUM : prob(D.lnGamma(x)))));
// Γ: #NUM! at 0 and the negative whole numbers, and past what a double holds
dist("GAMMA", plain(1, ([x]) => prob(D.gamma(x))));
// BETA.DIST(x, α, β, cumulative, [A], [B]) and the older BETADIST(x, α, β, [A], [B]) (cumulative only): x from A to B
const betaOn = (args: Val[], ctx: Ctx, at: number): number[] | Error => {
  const v = numsOf(args, ctx, 3);
  if (isErr(v)) return v;
  const lo = num1(args[at], ctx, 0), hi = num1(args[at + 1], ctx, 1);
  return isErr(lo) ? lo : isErr(hi) ? hi : [...v, lo, hi];
};
dist("BETA.DIST", (args, ctx) => {
  const v = betaOn(args, ctx, 4), cum = flagOf(args[3], ctx);
  if (isErr(v)) return v;
  if (isErr(cum)) return cum;
  const [x, a, b, lo, hi] = v;
  if (a <= 0 || b <= 0 || x < lo || x > hi || lo === hi) return ERR.NUM;
  const u = (x - lo) / (hi - lo), w = (hi - x) / (hi - lo);
  if (!cum && ((u === 0 && a <= 1) || (w === 0 && b <= 1))) return ERR.NUM; // (the density at an end: #NUM! for a shape up to 1, Excel's)
  return prob(cum ? D.betaCdf(u, a, b, w) : D.betaPdf(u, a, b, w) / (hi - lo));
});
dist("BETADIST", (args, ctx) => {
  const v = betaOn(args, ctx, 3);
  if (isErr(v)) return v;
  const [x, a, b, lo, hi] = v;
  if (a <= 0 || b <= 0 || x < lo || x > hi || lo === hi) return ERR.NUM;
  return prob(D.betaCdf((x - lo) / (hi - lo), a, b, (hi - x) / (hi - lo)));
});
dist("BETA.INV BETAINV", (args, ctx) => {
  const v = betaOn(args, ctx, 3);
  if (isErr(v)) return v;
  const [p, a, b, lo, hi] = v;
  if (p <= 0 || p >= 1 || a <= 0 || b <= 0 || lo >= hi) return ERR.NUM;
  return prob(lo + (hi - lo) * D.betaInv(p, a, b));
});
dist("CHISQ.DIST", withFlag(2, ([x, k], cum) => { const n = Math.trunc(k); return x < 0 || !dfOk(n) ? ERR.NUM : prob(cum ? D.chiCdf(x, n) : D.chiPdf(x, n)); }));
dist("CHISQ.DIST.RT CHIDIST", plain(2, ([x, k]) => { const n = Math.trunc(k); return x < 0 || !dfOk(n) ? ERR.NUM : prob(D.chiRight(x, n)); }));
dist("CHISQ.INV", plain(2, ([p, k]) => { const n = Math.trunc(k); return p < 0 || p >= 1 || !dfOk(n) ? ERR.NUM : prob(D.gammaInv(p, n / 2, 2)); }));
dist("CHISQ.INV.RT CHIINV", plain(2, ([p, k]) => { const n = Math.trunc(k); return p <= 0 || p > 1 || !dfOk(n) ? ERR.NUM : prob(D.gammaInvRight(p, n / 2, 2)); }));
dist("F.DIST", withFlag(3, ([x, a, b], cum) => { const m = Math.trunc(a), n = Math.trunc(b); return x < 0 || !dfOk(m) || !dfOk(n) ? ERR.NUM : prob(cum ? D.fCdf(x, m, n) : D.fPdf(x, m, n)); }));
dist("F.DIST.RT FDIST", plain(3, ([x, a, b]) => { const m = Math.trunc(a), n = Math.trunc(b); return x < 0 || !dfOk(m) || !dfOk(n) ? ERR.NUM : prob(D.fRight(x, m, n)); }));
dist("F.INV", plain(3, ([p, a, b]) => { const m = Math.trunc(a), n = Math.trunc(b); return p < 0 || p >= 1 || !dfOk(m) || !dfOk(n) ? ERR.NUM : prob(D.fInv(p, m, n)); }));
dist("F.INV.RT FINV", plain(3, ([p, a, b]) => { const m = Math.trunc(a), n = Math.trunc(b); return p <= 0 || p > 1 || !dfOk(m) || !dfOk(n) ? ERR.NUM : prob(D.fInvRight(p, m, n)); }));
dist("T.DIST", withFlag(2, ([x, k], cum) => { const n = Math.trunc(k); return !cum && n < 1 ? ERR.DIV0 : !dfOk(n) ? ERR.NUM : prob(cum ? D.tCdf(x, n) : D.tPdf(x, n)); }));
dist("T.DIST.RT", plain(2, ([x, k]) => { const n = Math.trunc(k); return !dfOk(n) ? ERR.NUM : prob(D.tRight(x, n)); }));
dist("T.DIST.2T", plain(2, ([x, k]) => { const n = Math.trunc(k); return x < 0 || !dfOk(n) ? ERR.NUM : prob(Math.min(1, 2 * D.tRight(x, n))); }));
dist("TDIST", plain(3, ([x, k, t]) => { const n = Math.trunc(k), tails = Math.trunc(t); return x < 0 || !dfOk(n) || (tails !== 1 && tails !== 2) ? ERR.NUM : prob(Math.min(1, tails * D.tRight(x, n))); }));
dist("T.INV", plain(2, ([p, k]) => { const n = Math.trunc(k); return p <= 0 || p >= 1 || !dfOk(n) ? ERR.NUM : prob(D.tInv(p, n)); }));
dist("T.INV.2T TINV", plain(2, ([p, k]) => { const n = Math.trunc(k); return p <= 0 || p > 1 || !dfOk(n) ? ERR.NUM : prob(D.tInvRight(p / 2, n)); }));
dist("CONFIDENCE CONFIDENCE.NORM", plain(3, ([a, s, k]) => { const n = Math.trunc(k); return a <= 0 || a >= 1 || s <= 0 || n < 1 ? ERR.NUM : prob((-D.normInv(a / 2) * s) / Math.sqrt(n)); }));
dist("CONFIDENCE.T", plain(3, ([a, s, k]) => { const n = Math.trunc(k); return a <= 0 || a >= 1 || s <= 0 || n < 1 ? ERR.NUM : n === 1 ? ERR.DIV0 : prob((D.tInvRight(a / 2, n - 1) * s) / Math.sqrt(n)); }));
dist("POISSON.DIST POISSON", withFlag(2, ([x, m], cum) => { const k = Math.trunc(x); return k < 0 || m < 0 ? ERR.NUM : prob(cum ? D.poissonCdf(k, m) : D.poissonPmf(k, m)); }));
dist("BINOM.DIST BINOMDIST", withFlag(3, ([x, t, p], cum) => {
  const k = Math.trunc(x), n = Math.trunc(t);
  return k < 0 || k > n || p < 0 || p > 1 ? ERR.NUM : prob(cum ? D.binomCdf(k, n, p) : D.binomPmf(k, n, p));
}));
dist("BINOM.DIST.RANGE", (args, ctx) => {
  const v = numsOf(args, ctx, 3), s2v = args.length > 3 ? num1(args[3], ctx) : undefined;
  if (isErr(v)) return v;
  if (s2v !== undefined && isErr(s2v)) return s2v;
  const n = Math.trunc(v[0]), p = v[1], s = Math.trunc(v[2]), s2 = s2v === undefined ? s : Math.trunc(s2v);
  if (n < 0 || p < 0 || p > 1 || s < 0 || s > n || s2 < s || s2 > n) return ERR.NUM;
  let out = 0;
  for (let k = s; k <= s2; k++) out += D.binomPmf(k, n, p);
  return prob(out);
});
// the least k whose cumulative chance reaches alpha (the terms added up from 0, as Excel's ties come out)
dist("BINOM.INV CRITBINOM", plain(3, ([t, p, a]) => {
  const n = Math.trunc(t);
  if (n < 0 || p <= 0 || p >= 1 || a <= 0 || a >= 1) return ERR.NUM;
  let acc = 0;
  for (let k = 0; k < n; k++) { acc += D.binomPmf(k, n, p); if (acc >= a) return k; }
  return n;
}));
dist("NEGBINOM.DIST", withFlag(3, ([x, y, p], cum) => {
  const f = Math.trunc(x), s = Math.trunc(y);
  return f < 0 || s < 1 || p <= 0 || p >= 1 ? ERR.NUM : prob(cum ? D.negbinomCdf(f, s, p) : D.negbinomPmf(f, s, p));
}));
dist("NEGBINOMDIST", plain(3, ([x, y, p]) => { const f = Math.trunc(x), s = Math.trunc(y); return f < 0 || s < 1 || p <= 0 || p >= 1 ? ERR.NUM : prob(D.negbinomPmf(f, s, p)); }));
// the tests: F.TEST (two-tailed, the ratio of the samples' variances), T.TEST (paired, equal or unequal variances),
// CHISQ.TEST (observed against expected; paired and checked in call(): PAIRED)
dist("F.TEST FTEST", (args, ctx) => {
  if (loneEmpty(args[0], ctx) || loneEmpty(args[1], ctx)) return ERR.VALUE;
  const xs = sample(args[0], ctx), ys = sample(args[1], ctx);
  if (isErr(xs)) return xs;
  if (isErr(ys)) return ys;
  if (xs.length < 2 || ys.length < 2) return ERR.DIV0;
  const v1 = meanVar(xs)[1], v2 = meanVar(ys)[1];
  if (v1 === 0 || v2 === 0) return ERR.DIV0;
  const f = v1 / v2, lo = D.fCdf(f, xs.length - 1, ys.length - 1), hi = D.fRight(f, xs.length - 1, ys.length - 1);
  return prob(Math.min(1, 2 * Math.min(lo, hi)));
});
// the one-tailed P-value of a z-test: 1 − Φ((x̄ − x) / (σ / √n)), σ the sample's own standard deviation when it isn't
// given (Microsoft's help article on Z.TEST); the array's numbers only, none is #N/A (the library runs out of stack on
// a long array, so it's worked out here)
dist("Z.TEST ZTEST", (args, ctx) => {
  const xs = sample(args[0], ctx), x = num1(args[1], ctx);
  if (isErr(xs)) return xs;
  if (isErr(x)) return x;
  if (!xs.length) return ERR.NA;
  const [m, v] = meanVar(xs), sigma = args[2] === undefined ? Math.sqrt(v) : num1(args[2], ctx);
  if (isErr(sigma)) return sigma;
  if (!(sigma > 0)) return sigma < 0 ? ERR.NUM : ERR.DIV0;
  return prob(1 - D.normCdf((m - x) / (sigma / Math.sqrt(xs.length))));
});
dist("T.TEST TTEST", (args, ctx) => {
  const tails = num1(args[2], ctx), type = num1(args[3], ctx);
  if (isErr(tails)) return tails;
  if (isErr(type)) return type;
  const tl = Math.trunc(tails), ty = Math.trunc(type);
  let t: number, df: number;
  if (ty === 1) {
    const a = flat(args[0], ctx), b = flat(args[1], ctx), e = firstErr(a) ?? firstErr(b);
    if (e) return e;
    const d: number[] = [];
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const x = a[i], y = b[i]; if (typeof x === "number" && typeof y === "number") d.push(x - y); }
    if (d.length < 2) return ERR.DIV0;
    const [m, v] = meanVar(d);
    if (v === 0) return ERR.DIV0;
    t = m / Math.sqrt(v / d.length); df = d.length - 1;
  } else {
    const xs = sample(args[0], ctx), ys = sample(args[1], ctx);
    if (isErr(xs)) return xs;
    if (isErr(ys)) return ys;
    if (xs.length < 2 || ys.length < 2) return ERR.DIV0;
    const [m1, v1] = meanVar(xs), [m2, v2] = meanVar(ys), n1 = xs.length, n2 = ys.length;
    if (ty === 2) {
      const pooled = ((n1 - 1) * v1 + (n2 - 1) * v2) / (n1 + n2 - 2);
      if (pooled === 0) return ERR.DIV0;
      t = (m1 - m2) / Math.sqrt(pooled * (1 / n1 + 1 / n2)); df = n1 + n2 - 2;
    } else {
      const s1 = v1 / n1, s2 = v2 / n2;
      if (s1 + s2 === 0) return ERR.DIV0;
      t = (m1 - m2) / Math.sqrt(s1 + s2); df = (s1 + s2) ** 2 / (s1 ** 2 / (n1 - 1) + s2 ** 2 / (n2 - 1));
    }
  }
  return prob(Math.min(1, tl * D.tRight(Math.abs(t), df)));
});
dist("CHISQ.TEST CHITEST", (args, ctx) => {
  const a = grid(args[0], ctx), e = grid(args[1], ctx), rows = a.length, cols = a[0]?.length ?? 0;
  const err = firstErr(a.flat()) ?? firstErr(e.flat());
  if (err) return err;
  let chi = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = a[r][c], y = e[r]?.[c] ?? null;
    if (typeof x !== "number" || typeof y !== "number") continue;
    if (y < 0) return ERR.NUM;
    if (y === 0) return ERR.DIV0;
    chi += (x - y) ** 2 / y;
  }
  const df = rows > 1 && cols > 1 ? (rows - 1) * (cols - 1) : rows * cols - 1;
  return df < 1 ? ERR.NA : prob(D.chiRight(chi, df));
});
// ── The Analysis ToolPak's money functions (money.ts), with each one's checks as Microsoft's help and Excel's answers give them ──
/** Arguments read as numbers, in order (the text "1000" too; TRUE and FALSE are refused where the ToolPak's are, in
 *  call()); dates and the other whole-number ones cut to whole numbers by the caller. */
const moneyNums = (args: Val[], ctx: Ctx, n: number, defs: Record<number, number> = {}): number[] | Error => {
  const out: number[] = [];
  for (let i = 0; i < n; i++) { const v = num1(args[i], ctx, defs[i]); if (isErr(v)) return v; out.push(v); }
  return out;
};
const okFreq = (f: number) => f === 1 || f === 2 || f === 4;
const okBasis = (b: number) => b >= 0 && b <= 4;
const fin = (x: number): Item => (Number.isFinite(x) ? x : ERR.NUM);
/** settlement, maturity, …, frequency at `fAt`, basis at `bAt`: whole dates, settlement before maturity. */
const bond = (args: Val[], ctx: Ctx, n: number, fAt: number, bAt: number): { v: number[]; s: number; m: number; f: number; b: number } | Error => {
  const v = moneyNums(args, ctx, n, { [bAt]: 0 });
  if (isErr(v)) return v;
  const s = Math.trunc(v[0]), m = Math.trunc(v[1]), f = fAt < 0 ? 0 : Math.trunc(v[fAt]), b = Math.trunc(v[bAt]);
  if (s < 0 || m < 0 || s >= m || (fAt >= 0 && !okFreq(f)) || !okBasis(b)) return ERR.NUM;
  return { v, s, m, f, b };
};
/** A coupon schedule that reaches back to Excel's day 0 (a settlement in January 1900): COUPNUM, the bonds and the odd
 *  periods are #NUM! there in Excel, while COUPPCD and the day counts still answer. Day 0 on the true calendar (money.ts
 *  atOrBeforeDay0), so a 1904 workbook's dates in 1904 are dates like any other. */
const early = (x: { s: number; m: number; f: number }) => $.atOrBeforeDay0($.coupons(x.s, x.m, x.f).pcd);
const MONEY: Record<string, Native> = {
  // the coupon dates and days around settlement (COUPPCD … COUPNUM)
  COUPPCD: (args, ctx) => { const x = bond(args, ctx, 4, 2, 3); return isErr(x) ? x : $.coupons(x.s, x.m, x.f).pcd; },
  COUPNCD: (args, ctx) => { const x = bond(args, ctx, 4, 2, 3); return isErr(x) ? x : $.coupons(x.s, x.m, x.f).ncd; },
  COUPNUM: (args, ctx) => { const x = bond(args, ctx, 4, 2, 3); return isErr(x) ? x : early(x) ? ERR.NUM : $.coupons(x.s, x.m, x.f).num; },
  COUPDAYS: (args, ctx) => { const x = bond(args, ctx, 4, 2, 3); return isErr(x) ? x : $.coupDays($.coupons(x.s, x.m, x.f), x.f, x.b); },
  COUPDAYBS: (args, ctx) => { const x = bond(args, ctx, 4, 2, 3); return isErr(x) ? x : $.coupDayBs($.coupons(x.s, x.m, x.f), x.s, x.b); },
  COUPDAYSNC: (args, ctx) => { const x = bond(args, ctx, 4, 2, 3); return isErr(x) ? x : $.coupDaysNc($.coupons(x.s, x.m, x.f), x.s, x.f, x.b); },
  // bonds: price per 100 at a yield, the yield at a price, durations (rate and yield not below 0, a price and redemption above it)
  PRICE: (args, ctx) => { const x = bond(args, ctx, 7, 5, 6); if (isErr(x)) return x; if (early(x)) return ERR.NUM; const [, , r, y, red] = x.v; return r < 0 || y < 0 || red <= 0 ? ERR.NUM : fin($.price(x.s, x.m, r, y, red, x.f, x.b)); },
  YIELD: (args, ctx) => { const x = bond(args, ctx, 7, 5, 6); if (isErr(x)) return x; if (early(x)) return ERR.NUM; const [, , r, pr, red] = x.v; return r < 0 || pr <= 0 || red <= 0 ? ERR.NUM : fin($.yieldOf(x.s, x.m, r, pr, red, x.f, x.b)); },
  DURATION: (args, ctx) => { const x = bond(args, ctx, 6, 4, 5); if (isErr(x)) return x; if (early(x)) return ERR.NUM; const [, , c, y] = x.v; return c < 0 || y < 0 ? ERR.NUM : fin($.duration(x.s, x.m, c, y, x.f, x.b)); },
  MDURATION: (args, ctx) => { const x = bond(args, ctx, 6, 4, 5); if (isErr(x)) return x; if (early(x)) return ERR.NUM; const [, , c, y] = x.v; return c < 0 || y < 0 ? ERR.NUM : fin($.duration(x.s, x.m, c, y, x.f, x.b) / (1 + y / x.f)); },
  // odd first period: maturity > first coupon > settlement > issue; odd last: maturity > settlement > last coupon
  ODDFPRICE: (args, ctx) => {
    const x = bond(args, ctx, 9, 7, 8);
    if (isErr(x)) return x;
    const [, , iss, fst, r, y, red] = x.v, i = Math.trunc(iss), f1 = Math.trunc(fst);
    return r < 0 || y < 0 || red <= 0 || !(x.m > f1 && f1 > x.s && x.s > i) || early({ s: i, m: x.m, f: x.f }) ? ERR.NUM : fin($.oddFPrice(x.s, x.m, i, f1, r, y, red, x.f, x.b));
  },
  ODDFYIELD: (args, ctx) => {
    const x = bond(args, ctx, 9, 7, 8);
    if (isErr(x)) return x;
    const [, , iss, fst, r, pr, red] = x.v, i = Math.trunc(iss), f1 = Math.trunc(fst);
    return r < 0 || pr <= 0 || red <= 0 || !(x.m > f1 && f1 > x.s && x.s > i) || early({ s: i, m: x.m, f: x.f }) ? ERR.NUM : fin($.oddFYield(x.s, x.m, i, f1, r, pr, red, x.f, x.b));
  },
  ODDLPRICE: (args, ctx) => {
    const x = bond(args, ctx, 8, 6, 7);
    if (isErr(x)) return x;
    const [, , last, r, y, red] = x.v, l = Math.trunc(last);
    return r < 0 || y < 0 || red <= 0 || !(x.s > l) || early({ s: l, m: x.m, f: x.f }) ? ERR.NUM : fin($.oddLPrice(x.s, x.m, l, r, y, red, x.f, x.b));
  },
  ODDLYIELD: (args, ctx) => {
    const x = bond(args, ctx, 8, 6, 7);
    if (isErr(x)) return x;
    const [, , last, r, pr, red] = x.v, l = Math.trunc(last);
    return r < 0 || pr <= 0 || red <= 0 || !(x.s > l) || early({ s: l, m: x.m, f: x.f }) ? ERR.NUM : fin($.oddLYield(x.s, x.m, l, r, pr, red, x.f, x.b));
  },
  // at maturity: settlement after issue (issue after settlement is #NUM!), price and rates per 100
  PRICEMAT: (args, ctx) => { const x = bond(args, ctx, 6, -1, 5); if (isErr(x)) return x; const [, , iss, r, y] = x.v, i = Math.trunc(iss); return r < 0 || y < 0 || i > x.s ? ERR.NUM : fin($.priceMat(x.s, x.m, i, r, y, x.b)); },
  YIELDMAT: (args, ctx) => { const x = bond(args, ctx, 6, -1, 5); if (isErr(x)) return x; const [, , iss, r, pr] = x.v, i = Math.trunc(iss); return r < 0 || pr <= 0 || i > x.s ? ERR.NUM : fin($.yieldMat(x.s, x.m, i, r, pr, x.b)); },
  // discounted and simple securities, on YEARFRAC's years
  DISC: (args, ctx) => { const x = bond(args, ctx, 5, -1, 4); if (isErr(x)) return x; const [, , pr, red] = x.v; return pr <= 0 || red <= 0 ? ERR.NUM : fin((red - pr) / red / $.yearFrac(x.s, x.m, x.b)); },
  PRICEDISC: (args, ctx) => { const x = bond(args, ctx, 5, -1, 4); if (isErr(x)) return x; const [, , d, red] = x.v; return d <= 0 || red <= 0 ? ERR.NUM : fin(red - d * red * $.yearFrac(x.s, x.m, x.b)); },
  YIELDDISC: (args, ctx) => { const x = bond(args, ctx, 5, -1, 4); if (isErr(x)) return x; const [, , pr, red] = x.v; return pr <= 0 || red <= 0 ? ERR.NUM : fin((red - pr) / pr / $.yearFrac(x.s, x.m, x.b)); },
  INTRATE: (args, ctx) => { const x = bond(args, ctx, 5, -1, 4); if (isErr(x)) return x; const [, , inv, red] = x.v; return inv <= 0 || red <= 0 ? ERR.NUM : fin((red - inv) / inv / $.yearFrac(x.s, x.m, x.b)); },
  RECEIVED: (args, ctx) => {
    const x = bond(args, ctx, 5, -1, 4);
    if (isErr(x)) return x;
    const [, , inv, d] = x.v, left = 1 - d * $.yearFrac(x.s, x.m, x.b);
    return inv <= 0 || d <= 0 || left <= 0 ? ERR.NUM : fin(inv / left);
  },
  // accrued interest: from issue to settlement (issue on settlement or after it is #NUM!), or to maturity (ACCRINTM: the
  // same day is 0)
  ACCRINT: (args, ctx) => {
    const v = moneyNums(args, ctx, 7, { 6: 0 });
    if (isErr(v)) return v;
    const calc = args[7] === undefined || args[7] === null ? true : toBool(single(args[7], ctx));
    if (isErr(calc)) return calc;
    const [iss, fst, set, r, par, fq, bs] = v, i = Math.trunc(iss), f1 = Math.trunc(fst), s = Math.trunc(set), f = Math.trunc(fq), b = Math.trunc(bs);
    if (i < 0 || f1 < 0 || s < 0 || i >= s || r <= 0 || par <= 0 || !okFreq(f) || !okBasis(b)) return ERR.NUM;
    return fin(par * r * $.accrint(i, f1, s, f, b, calc));
  },
  ACCRINTM: (args, ctx) => {
    const v = moneyNums(args, ctx, 5, { 4: 0 });
    if (isErr(v)) return v;
    const [iss, set, r, par, bs] = v, i = Math.trunc(iss), s = Math.trunc(set), b = Math.trunc(bs);
    if (i < 0 || s < 0 || i > s || r <= 0 || par <= 0 || !okBasis(b)) return ERR.NUM;
    return fin(par * r * $.yearFrac(i, s, b));
  },
  // French depreciation (basis 2 isn't one of theirs; the purchase on or before the first period's end)
  AMORLINC: (args, ctx) => {
    const v = moneyNums(args, ctx, 7, { 6: 0 });
    if (isErr(v)) return v;
    const [cost, bought, end, salv, per, r, bs] = v, b = Math.trunc(bs);
    if (cost < 0 || salv < 0 || salv > cost || per < 0 || r <= 0 || Math.trunc(bought) > Math.trunc(end) || !okBasis(b) || b === 2) return ERR.NUM;
    return fin($.amorLinc(cost, Math.trunc(bought), Math.trunc(end), salv, per, r, b));
  },
  AMORDEGRC: (args, ctx) => {
    const v = moneyNums(args, ctx, 7, { 6: 0 });
    if (isErr(v)) return v;
    const [cost, bought, end, salv, per, r, bs] = v, b = Math.trunc(bs);
    if (cost < 0 || salv < 0 || salv > cost || per < 0 || r <= 0 || Math.trunc(bought) > Math.trunc(end) || !okBasis(b) || b === 2) return ERR.NUM;
    return fin($.amorDegrc(cost, Math.trunc(bought), Math.trunc(end), salv, per, r, b));
  },
  // double-declining balance: a fractional period takes the balance after its whole periods' fraction of the decline
  // ((1 − rate)^(period − 1), from period 1), never below salvage (Excel's answers)
  DDB: (args, ctx) => {
    const v = moneyNums(args, ctx, 5, { 4: 2 });
    if (isErr(v)) return v;
    const [cost, salv, life, per, fac] = v;
    if (cost < 0 || salv < 0 || life <= 0 || per <= 0 || per > life || fac <= 0) return ERR.NUM;
    const r = Math.min(1, fac / life), book = cost * Math.pow(1 - r, Math.max(0, per - 1));
    return fin(Math.min(book * r, Math.max(0, book - salv)));
  },
  // the interest (principal) of each whole period from start to end: periods ⌈start⌉ … ⌊end⌋, the payment worked out
  // on nper as given (Excel's answers); type 0 or 1, a number
  CUMIPMT: (args, ctx) => cumulative(args, ctx, true),
  CUMPRINC: (args, ctx) => cumulative(args, ctx, false),
  // the principal grown by each rate in turn: rates are numbers or empty cells (text typed in that reads as a number too)
  FVSCHEDULE: (args, ctx) => {
    const p0 = isArea(args[0]) ? single(args[0], ctx) : args[0];
    if (typeof p0 === "boolean") return ERR.VALUE;
    const p = num1(args[0], ctx);
    if (isErr(p)) return p;
    let out = p;
    const sch = args[1] ?? null;
    if (isArr(sch) || (isArea(sch) && isMany(sch))) {
      for (const x of heldFlat(sch, ctx)) { if (isErr(x)) return x; if (x === null) continue; if (typeof x !== "number") return ERR.VALUE; out *= 1 + x; }
      return out;
    }
    const one = isArea(sch) ? single(sch, ctx) : (sch as Item);
    if (one === null) return out;
    if (typeof one === "boolean") return ERR.VALUE;
    const r = toNum(one);
    return isErr(r) ? r : out * (1 + r);
  },
};
/** CUMIPMT / CUMPRINC: rate, nper and pv above 0, periods from 1 with start up to end and end up to nper, type 0 or 1. */
function cumulative(args: Val[], ctx: Ctx, interest: boolean): Item {
  const ty = isArea(args[5]) ? single(args[5], ctx) : args[5];
  if (typeof ty === "boolean") return ERR.VALUE;
  const v = moneyNums(args, ctx, 6);
  if (isErr(v)) return v;
  const [r, n, pv, a, b, t] = v;
  if (r <= 0 || n <= 0 || pv <= 0 || a < 1 || b < a || b > n || (t !== 0 && t !== 1)) return ERR.NUM;
  const g = Math.pow(1 + r, n), pmt0 = (-pv * r * g) / (g - 1), pmt = t === 1 ? pmt0 / (1 + r) : pmt0;
  let total = 0;
  for (let k = Math.ceil(a); k <= Math.floor(b); k++) {
    // the interest in period k: on the balance after k − 1 payments (type 1: the first payment comes before any interest)
    let ip: number;
    if (t === 0) { const gk = Math.pow(1 + r, k - 1); ip = -(pv * gk + (pmt * (gk - 1)) / r) * r; }
    else if (k === 1) ip = 0;
    else { const gk = Math.pow(1 + r, k - 2); ip = -((pv + pmt) * gk + (pmt * (gk - 1)) / r) * r; }
    total += interest ? ip : pmt - ip;
  }
  return fin(total);
}
const AGG_NAMES = ["AVERAGE", "COUNT", "COUNTA", "MAX", "MIN", "PRODUCT", "STDEV.S", "STDEV.P", "SUM", "VAR.S", "VAR.P", "MEDIAN", "MODE.SNGL", "LARGE", "SMALL", "PERCENTILE.INC", "QUARTILE.INC", "PERCENTILE.EXC", "QUARTILE.EXC"];
/** Test only: how many numbers repeated by runs AGGREGATE still lays out one by one (more: aggregateOf). */
export const aggKnobs = { spread: 4096 };
/** AGGREGATE's array form (functions 14 to 19) over numbers as [value, how many] (a run past a computed array's values
 *  is one pair, however long): each worked out as its own worksheet function answers it (LARGE's k rounded up and
 *  SMALL's down; PERCENTILE and QUARTILE as pct), never laying a million copies out (review round 12). Functions 1 to 13
 *  take references only, so never a run (round 16's oracle). */
function aggregateOf(fn: number, ps: readonly [number, number][], kArg: Val | undefined, ctx: Ctx): Val {
  let N = 0;
  for (const [, n] of ps) N += n;
  const by = new Map<number, number>();
  for (const [v, n] of ps) by.set(v, (by.get(v) ?? 0) + n);
  const sorted = [...by.keys()].sort((a, b) => a - b), cum: number[] = [];
  let acc = 0;
  for (const v of sorted) { acc += by.get(v)!; cum.push(acc); }
  /** The i-th smallest number (from 0). */
  const kth = (i: number) => { let lo = 0, hi = sorted.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] > i) hi = mid; else lo = mid + 1; } return sorted[lo]; };
  const pctOf = (k: number, exc: boolean): Item => { // (as pct, the i-th smallest read by kth)
    if (!N) return ERR.NUM;
    if (exc ? k <= 0 || k >= 1 : k < 0 || k > 1) return ERR.NUM;
    const rank = exc ? k * (N + 1) - 1 : k * (N - 1);
    if (exc && (rank < 0 || rank > N - 1)) return ERR.NUM;
    const lo = Math.floor(rank), hi = Math.min(N - 1, lo + 1);
    return kth(lo) + (kth(hi) - kth(lo)) * (rank - lo);
  };
  const one = (kv: Item): Item => {
    const k = num1(kv, ctx);
    if (isErr(k)) return k;
    switch (fn) {
      case 14: { const i = Math.ceil(k); return i < 1 || i > N ? ERR.NUM : kth(N - i); }
      case 15: { const i = Math.floor(k); return i < 1 || i > N ? ERR.NUM : kth(i - 1); }
      case 16: return pctOf(k, false);
      case 17: { const q = Math.trunc(k); return q < 0 || q > 4 ? ERR.NUM : pctOf(q / 4, false); }
      case 18: return pctOf(k, true);
      default: { const q = Math.trunc(k); return q <= 0 || q >= 4 ? ERR.NUM : pctOf(q / 4, true); }
    }
  };
  if (!isMany(kArg as Val)) return one(isArea(kArg as Val) ? single(kArg as Val, ctx) : (kArg as Item));
  return placewise([block(kArg as Val, ctx)], ([x]) => one(x));
}
/** Whether a cell's formula calls SUBTOTAL or AGGREGATE: SUBTOTAL leaves such cells out of what it totals, and
 *  AGGREGATE with options 0 to 3 (their help articles: no counting twice; SUBTOTAL leaving out an AGGREGATE is Excel's
 *  own answer in round 16's oracle). Read by the formula's tokens, so the words in a quoted string don't count; each
 *  formula's answer kept. */
const TOTALS = new Map<string, number>();
function callsTotal(f: string): boolean {
  if (!/(SUBTOTAL|AGGREGATE)\s*\(/i.test(f)) return false;
  let m = TOTALS.get(f);
  if (m === undefined) {
    // a call of the built-in, read from the formula's tree with LET and LAMBDA names in scope: a LET's own AGGREGATE
    // (bound to a LAMBDA) is no total (Codex round 19), the same walk the formula check reads (formula.ts eachCall)
    const ast = parse(f).ast;
    let hit = 0;
    if (ast) eachCall(ast, (n, _d, local) => { if (!local && /^(SUBTOTAL|AGGREGATE)$/.test(n.name.toUpperCase().replace(/^(_XLFN\.|_XLWS\.)+/, ""))) { hit = 1; return true; } });
    else {
      const t = tokens(f).filter((x) => x.k !== "ws");
      for (let i = 0; i + 1 < t.length; i++) if (t[i].k === "name" && t[i + 1].k === "(" && /^(_xlfn\.)?(SUBTOTAL|AGGREGATE)$/i.test(t[i].s)) hit = 1;
    }
    m = hit;
    if (TOTALS.size >= 10_000) TOTALS.clear();
    TOTALS.set(f, m);
  }
  return m !== 0;
}
/** The approximate searches, worked out here as Excel's own steps go (lookup-search.ts: the middle of what's left,
 *  past blanks, errors and other kinds of value), over the block's whole size, its runs too; undefined leaves the
 *  function to the library (an exact match, an empty key). Round 17's lookup oracle. */
const lineIn = (v: Val, ctx: Ctx, across: boolean, at = 0) => {
  // a block's first column (`across`: first row), or the `at`-th
  const m = block(v, ctx), [h, w] = sizeOf(m);
  return lineOf(across ? (h > 1 ? slice(m, at, at, 0, w - 1) : m) : w > 1 ? slice(m, 0, h - 1, at, at) : m);
};
const approxKey = (v: Val, ctx: Ctx): Item | undefined => { const k = isArea(v) ? single(v, ctx) : (v as Item); return k === null || isErr(k) ? undefined : k; };
const truthy = (v: Item) => v === null ? false : typeof v === "boolean" ? v : typeof v === "number" ? v !== 0 : typeof v === "string" ? /^true$/i.test(v) : true;
const APPROX: Record<string, (args: Val[], ctx: Ctx) => Val | undefined> = {
  MATCH: (args, ctx) => {
    const t = args.length < 3 ? 1 : num1(args[2], ctx);
    if (isErr(t) || t === 0) return undefined;
    const key = approxKey(args[0], ctx);
    if (key === undefined) return undefined;
    const [h] = dimsOf(args[1]), i = approxIndex(lineIn(args[1], ctx, h === 1), key, t < 0);
    return i < 0 ? ERR.NA : i + 1;
  },
  LOOKUP: (args, ctx) => {
    if (args.length < 2) return undefined;
    const key = approxKey(args[0], ctx);
    if (key === undefined) return undefined;
    const [lh] = dimsOf(args[1]), line = lineIn(args[1], ctx, lh === 1), i = approxIndex(line, key);
    if (i < 0) return ERR.NA;
    if (args.length < 3) return valueAt(line, i);
    // the result as far along its own row or column (a reference reaching past its end, as Excel's does)
    const r = args[2], [rh, rw] = dimsOf(r), across = rh === 1 && (rw > 1 || lh === 1);
    if (isArea(r)) return ctx.at(r.sid, across ? r.r1 : r.r1 + i, across ? r.c1 + i : r.c1);
    const m = block(r, ctx);
    return (across ? cellAt(m, 0, i) : cellAt(m, i, 0)) ?? ERR.NA;
  },
  VLOOKUP: (args, ctx) => lookupTable(args, ctx, false),
  HLOOKUP: (args, ctx) => lookupTable(args, ctx, true),
};
/** VLOOKUP / HLOOKUP with TRUE (or nothing) for range_lookup: the table's first column (row) searched, the value
 *  that many columns (rows) along given back. */
function lookupTable(args: Val[], ctx: Ctx, across: boolean): Val | undefined {
  const approx = args.length < 4 || truthy(isArea(args[3]) ? single(args[3], ctx) : (args[3] as Item));
  if (!approx) return undefined;
  const key = approxKey(args[0], ctx);
  if (key === undefined) return undefined;
  const n = num1(args[2], ctx);
  if (isErr(n)) return n;
  const k = Math.trunc(n), [h, w] = dimsOf(args[1]);
  if (k < 1) return ERR.VALUE;
  if (k > (across ? h : w)) return ERR.REF;
  const i = approxIndex(lineIn(args[1], ctx, across), key);
  if (i < 0) return ERR.NA;
  const t = args[1];
  if (isArea(t)) return ctx.at(t.sid, across ? t.r1 + k - 1 : t.r1 + i, across ? t.c1 + i : t.c1 + k - 1);
  return (across ? cellAt(block(t, ctx), k - 1, i) : cellAt(block(t, ctx), i, k - 1)) ?? null;
}
const NATIVE: Record<string, Native> = {
  ...DIST,
  ...MONEY,
  SUM: aggPast((xs, past) => past.reduce((s, [v, n]) => s + v * n, sum(xs))),
  SUMSQ: aggPast((xs, past) => past.reduce((s, [v, n]) => s + v * v * n, xs.reduce((s, x) => s + x * x, 0))),
  AND: (args, ctx) => { const x = truths(args, ctx); return isErr(x) ? x : x.t + x.f === 0 ? ERR.VALUE : x.f === 0; },
  OR: (args, ctx) => { const x = truths(args, ctx); return isErr(x) ? x : x.t + x.f === 0 ? ERR.VALUE : x.t > 0; },
  XOR: (args, ctx) => { const x = truths(args, ctx); return isErr(x) ? x : x.t + x.f === 0 ? ERR.VALUE : x.t % 2 === 1; },
  AVERAGE: aggPast((xs, past) => { const n = past.reduce((k, p) => k + p[1], xs.length); return n ? past.reduce((s, [v, k]) => s + v * k, sum(xs)) / n : ERR.DIV0; }),
  MIN: aggPast((xs, past) => { const all = [...xs, ...past.map((p) => p[0])]; return all.length ? all.reduce((a, b) => (b < a ? b : a)) : 0; }),
  MAX: aggPast((xs, past) => { const all = [...xs, ...past.map((p) => p[0])]; return all.length ? all.reduce((a, b) => (b > a ? b : a)) : 0; }),
  PRODUCT: aggPast((xs, past) => (xs.length || past.length ? past.reduce((p, [v, n]) => p * Math.pow(v, n), xs.reduce((a, b) => a * b, 1)) : 0)),
  // (what a clipped block holds past its data counts too: COUNT(1/(A:A="")) counts the million 1s below)
  COUNT: (args, ctx) => args.reduce((n: number, a) => n + (isArr(a) || isArea(a) ? counted(a, ctx, (v) => typeof v === "number") : typeof a === "number" || typeof a === "boolean" || (typeof a === "string" && NUMERIC.test(a)) ? 1 : 0), 0),
  COUNTA: (args, ctx) => args.reduce((n: number, a) => n + (isArr(a) || isArea(a) ? counted(a, ctx, (v) => v !== null) : a !== null ? 1 : 0), 0),
  // (what a huge block's clipped read leaves out is all empty)
  COUNTBLANK: (args, ctx) => { const m = block(args[0], ctx); let n = 0; for (const row of m) for (const v of row) if (v === null || v === "") n++; for (const [v, k] of tailOf(m)) if (v === null || v === "") n += k; return n; },
  // ── statistics, reading their arguments as Excel does (Microsoft's help for each; Excel's own answers) ──
  AVERAGEA: aggA((xs) => (xs.length ? sum(xs) / xs.length : ERR.DIV0)),
  MAXA: aggA((xs) => (xs.length ? maxOf(xs) : 0)), MINA: aggA((xs) => (xs.length ? minOf(xs) : 0)),
  MEDIAN: agg((xs) => { if (!xs.length) return ERR.NUM; const s = xs.slice().sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; }),
  "VAR.S": agg(variance(1)), VAR: agg(variance(1)), "VAR.P": agg(variance(0)), VARP: agg(variance(0)), VARA: aggA(variance(1)), VARPA: aggA(variance(0)),
  "STDEV.S": agg(stdev(1)), STDEV: agg(stdev(1)), "STDEV.P": agg(stdev(0)), STDEVP: agg(stdev(0)), STDEVA: aggA(stdev(1)), STDEVPA: aggA(stdev(0)),
  // means and spread read as SUM reads its values: none is #NUM! (HARMEAN's #N/A), a value of 0 or below #NUM! where a
  // logarithm or a reciprocal can't take it; TRIMMEAN leaves out the share given, rounded down to an even number of values
  DEVSQ: agg((xs) => { if (!xs.length) return ERR.NUM; const m = sum(xs) / xs.length; let q = 0; for (const x of xs) q += (x - m) ** 2; return q; }),
  GEOMEAN: agg((xs) => (!xs.length || xs.some((x) => x <= 0) ? ERR.NUM : Math.exp(sum(xs.map(Math.log)) / xs.length))),
  HARMEAN: agg((xs) => (!xs.length ? ERR.NA : xs.some((x) => x <= 0) ? ERR.NUM : xs.length / sum(xs.map((x) => 1 / x)))),
  TRIMMEAN: (args, ctx) => {
    const xs = numbers([args[0] ?? null], ctx), p = num1(args[1], ctx);
    if (isErr(xs)) return xs;
    if (isErr(p)) return p;
    if (!xs.length || p < 0 || p >= 1) return ERR.NUM;
    const k = 2 * Math.floor((xs.length * p) / 2), sorted = xs.slice().sort((a, b) => a - b).slice(k / 2, xs.length - k / 2);
    return sum(sorted) / sorted.length;
  },
  // the shape of the values (Microsoft's help for SKEW, SKEW.P and KURT): too few of them, or none apart, is #DIV/0!
  SKEW: agg((xs) => { const n = xs.length; if (n < 3) return ERR.DIV0; const m = sum(xs) / n, sd = Math.sqrt(xs.reduce((t, x) => t + (x - m) ** 2, 0) / (n - 1)); return sd === 0 ? ERR.DIV0 : (n / ((n - 1) * (n - 2))) * xs.reduce((t, x) => t + ((x - m) / sd) ** 3, 0); }),
  "SKEW.P": agg((xs) => { const n = xs.length; if (n < 1) return ERR.DIV0; const m = sum(xs) / n, sd = Math.sqrt(xs.reduce((t, x) => t + (x - m) ** 2, 0) / n); return sd === 0 ? ERR.DIV0 : xs.reduce((t, x) => t + ((x - m) / sd) ** 3, 0) / n; }),
  KURT: agg((xs) => {
    const n = xs.length;
    if (n < 4) return ERR.DIV0;
    const m = sum(xs) / n, sd = Math.sqrt(xs.reduce((t, x) => t + (x - m) ** 2, 0) / (n - 1));
    if (sd === 0) return ERR.DIV0;
    return ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * xs.reduce((t, x) => t + ((x - m) / sd) ** 4, 0) - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3));
  }),
  "MODE.SNGL": (args, ctx) => { const m = modes(args, ctx); return isErr(m) ? m : m[0]; },
  MODE: (args, ctx) => { const m = modes(args, ctx); return isErr(m) ? m : m[0]; },
  "PERCENTILE.INC": (args, ctx) => { const xs = dataOf(args[0], ctx), k = num1(args[1], ctx); return isErr(xs) ? xs : isErr(k) ? k : pct(xs, k, false); },
  PERCENTILE: (args, ctx) => { const xs = dataOf(args[0], ctx), k = num1(args[1], ctx); return isErr(xs) ? xs : isErr(k) ? k : pct(xs, k, false); },
  "PERCENTILE.EXC": (args, ctx) => { const xs = dataOf(args[0], ctx), k = num1(args[1], ctx); return isErr(xs) ? xs : isErr(k) ? k : pct(xs, k, true); },
  "QUARTILE.INC": (args, ctx) => { const xs = dataOf(args[0], ctx), q = num1(args[1], ctx); if (isErr(xs)) return xs; if (isErr(q)) return q; const k = Math.trunc(q); return k < 0 || k > 4 ? ERR.NUM : pct(xs, k / 4, false); },
  QUARTILE: (args, ctx) => { const xs = dataOf(args[0], ctx), q = num1(args[1], ctx); if (isErr(xs)) return xs; if (isErr(q)) return q; const k = Math.trunc(q); return k < 0 || k > 4 ? ERR.NUM : pct(xs, k / 4, false); },
  "QUARTILE.EXC": (args, ctx) => { const xs = dataOf(args[0], ctx), q = num1(args[1], ctx); if (isErr(xs)) return xs; if (isErr(q)) return q; const k = Math.trunc(q); return k <= 0 || k >= 4 ? ERR.NUM : pct(xs, k / 4, true); },
  LARGE: (args, ctx) => { const xs = dataOf(args[0], ctx), k = num1(args[1], ctx); if (isErr(xs)) return xs; if (isErr(k)) return k; const i = Math.ceil(k); return i < 1 || i > xs.length ? ERR.NUM : xs[xs.length - i]; },
  SMALL: (args, ctx) => { const xs = dataOf(args[0], ctx), k = num1(args[1], ctx); if (isErr(xs)) return xs; if (isErr(k)) return k; const i = Math.floor(k); return i < 1 || i > xs.length ? ERR.NUM : xs[i - 1]; }, // (k rounds down here, up for LARGE: Excel's)
  "RANK.EQ": (args, ctx) => rankOf(args, ctx, false), RANK: (args, ctx) => rankOf(args, ctx, false), "RANK.AVG": (args, ctx) => rankOf(args, ctx, true),
  // the sum of the products of same-sized arrays (a single value is a 1×1 array; anything not a number is 0)
  DSUM: dbNumbers(sum), DAVERAGE: dbNumbers((xs) => (xs.length ? sum(xs) / xs.length : ERR.DIV0)), DCOUNT: dbNumbers((xs) => xs.length, true),
  DMAX: dbNumbers((xs) => (xs.length ? xs.reduce((a, b) => (b > a ? b : a)) : 0)), DMIN: dbNumbers((xs) => (xs.length ? xs.reduce((a, b) => (b < a ? b : a)) : 0)),
  DPRODUCT: dbNumbers((xs) => (xs.length ? xs.reduce((a, b) => a * b, 1) : 0)), DSTDEV: dbNumbers(stdev(1)), DSTDEVP: dbNumbers(stdev(0)), DVAR: dbNumbers(variance(1)), DVARP: dbNumbers(variance(0)),
  DCOUNTA: (args, ctx) => { const vs = dbValues(args, ctx, true); return isErr(vs) ? vs : vs.filter((v) => v !== null && v !== "").length; },
  DGET: (args, ctx) => { const vs = dbValues(args, ctx); return isErr(vs) ? vs : vs.length === 0 ? ERR.VALUE : vs.length > 1 ? ERR.NUM : vs[0]; },
  SUMPRODUCT: (args, ctx) => {
    if (args.some((a) => isArea(a) && a.r1 === a.r2 && a.c1 === a.c2 && single(a, ctx) === null)) return ERR.VALUE; // one empty cell: Excel's #VALUE!
    // the same size each (as Excel sees them: a whole column on another sheet is as long), paired place by place; past
    // what any of them holds, every one is its fill (blank, or what an operator made of blanks), multiplied out once
    const gs = args.map((a) => block(a, ctx)), sizes = gs.map(sizeOf), [h, w] = sizes[0] ?? [0, 0];
    if (!gs.length || sizes.some(([a, b]) => a !== h || b !== w)) return ERR.VALUE;
    let total = 0, bad: Error | null = null;
    const add = (vals: Item[], n: number) => { if (bad) return; let prod = 1; for (const v of vals) { if (isErr(v)) { bad = v; return; } prod *= typeof v === "number" ? v : 0; } total += prod * n; };
    zip(gs, (_r, _c, vals) => add(vals, 1), (_q, vals, n) => add(vals, n));
    return bad ?? total;
  },
  // ── dates, on Excel's own calendar (its days before March 1900 too) ──
  NETWORKDAYS: (args, ctx) => { const hol = holidaysOf(args[2], ctx); return isErr(hol) ? hol : networkdays(args[0], args[1], new Set([0, 6]), hol, ctx); },
  "NETWORKDAYS.INTL": (args, ctx) => { const wk = weekendOf(args[2], ctx), hol = holidaysOf(args[3], ctx); return isErr(wk) ? wk : isErr(hol) ? hol : networkdays(args[0], args[1], wk, hol, ctx); },
  WORKDAY: (args, ctx) => { const hol = holidaysOf(args[2], ctx); return isErr(hol) ? hol : workday(args[0], args[1], new Set([0, 6]), hol, ctx); },
  "WORKDAY.INTL": (args, ctx) => { const wk = weekendOf(args[2], ctx), hol = holidaysOf(args[3], ctx); return isErr(wk) ? wk : isErr(hol) ? hol : workday(args[0], args[1], wk, hol, ctx); },
  // the week of the year: week 1 holds 1 January, weeks start on the day the type says (21: ISO)
  WEEKNUM: (args, ctx) => {
    const n = num1(args[0], ctx, 0), t = num1(args[1], ctx, 1);
    if (isErr(n)) return n;
    if (isErr(t)) return t;
    if (n < 0) return ERR.NUM;
    const type = Math.trunc(t), start = type === 1 || type === 17 ? 0 : type === 2 || type === 11 ? 1 : type >= 12 && type <= 16 ? type - 10 : type === 21 ? -1 : null;
    if (start === null) return ERR.NUM;
    if (start === -1) return isoWeek(n);
    const p = serialParts(Math.floor(n));
    if (p.days === 0) return 0; // "January 0, 1900"
    const jan1 = dateSerial(p.y, 1, 1), lead = (dowOf(jan1) - start + 7) % 7;
    return Math.floor((Math.floor(n) - jan1 + lead) / 7) + 1;
  },
  ISOWEEKNUM: (args, ctx) => { const n = num1(args[0], ctx, 0); return isErr(n) ? n : n < 0 ? ERR.NUM : isoWeek(n); },
  DAYS360: (args, ctx) => {
    const a = num1(args[0], ctx, 0), b = num1(args[1], ctx, 0), m = args[2] === undefined ? false : toBool(single(args[2], ctx));
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    if (isErr(m)) return m;
    return a < 0 || b < 0 ? ERR.NUM : days360(a, b, m);
  },
  // the whole years, months or days between two dates (Microsoft's help for DATEDIF: Y, M, D, MD, YM, YD)
  DATEDIF: (args, ctx) => {
    const a = num1(args[0], ctx, 0), b = num1(args[1], ctx, 0), u = toText(single(args[2] ?? null, ctx)).toUpperCase();
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    if (a > b || a < 0) return ERR.NUM;
    const p = serialParts(Math.floor(a)), q = serialParts(Math.floor(b));
    const months = (q.y - p.y) * 12 + (q.m - p.m) - (q.d < p.d ? 1 : 0);
    if (u === "D") return Math.floor(b) - Math.floor(a);
    if (u === "M") return months;
    if (u === "Y") return Math.floor(months / 12);
    if (u === "YM") return months % 12;
    if (u === "MD") return q.d >= p.d ? q.d - p.d : new Date(Date.UTC(q.y, q.m - 1, 0)).getUTCDate() - p.d + q.d;
    if (u === "YD") { let y = q.y; let start = dateSerial(y, p.m, p.d); if (start > Math.floor(b)) start = dateSerial(--y, p.m, p.d); return Math.floor(b) - start; }
    return ERR.NUM;
  },
  // ── text ──
  // text as a number, with the decimal and group separators given (Microsoft's help for NUMBERVALUE)
  NUMBERVALUE: (args, ctx) => {
    const v = single(args[0], ctx), ds = args[1] === undefined ? "." : toText(single(args[1], ctx)), gs = args[2] === undefined ? "," : toText(single(args[2], ctx));
    if (isErr(v)) return v;
    if (typeof v === "number") return v;
    if (typeof v === "boolean") return ERR.VALUE;
    const dec = ds[0] ?? ".", grp = gs[0] ?? ",";
    if (dec === grp && args[1] !== undefined && args[2] !== undefined) return ERR.VALUE;
    let t = (v ?? "").replace(/\s+/g, "");
    if (t === "") return 0;
    let pctN = 0;
    while (t.endsWith("%")) { pctN++; t = t.slice(0, -1); }
    const at = t.indexOf(dec);
    if (at >= 0 && t.indexOf(dec, at + 1) >= 0) return ERR.VALUE;
    const intPart = (at >= 0 ? t.slice(0, at) : t).split(grp).join(""), frac = at >= 0 ? t.slice(at + 1) : "";
    if (frac.includes(grp)) return ERR.VALUE;
    const n = Number(`${intPart}${frac ? `.${frac}` : ""}`);
    if (!/^[+-]?\d*$/.test(intPart) || !/^\d*$/.test(frac) || (intPart.replace(/[+-]/, "") === "" && frac === "") || !Number.isFinite(n)) return ERR.VALUE;
    return n / 100 ** pctN;
  },
  TEXTBEFORE: (args, ctx) => textAround(args, ctx, true),
  TEXTAFTER: (args, ctx) => textAround(args, ctx, false),
  // text split into a block by its column and row delimiters (Microsoft's help for TEXTSPLIT)
  TEXTSPLIT: (args, ctx) => {
    const v = single(args[0], ctx);
    if (isErr(v)) return v;
    if (v === null) return ERR.VALUE; // an empty cell (Excel's answer)
    const t = toText(v), cols = delimsOf(args[1], ctx), rows = args[2] === undefined || args[2] === null ? [] : delimsOf(args[2], ctx);
    if (isErr(cols)) return cols;
    if (isErr(rows)) return rows;
    if (!cols.length && !rows.length) return ERR.VALUE;
    const skip = args[3] !== undefined && args[3] !== null && toBool(single(args[3], ctx)) === true, fold = args[4] !== undefined && args[4] !== null && toNum(single(args[4], ctx)) === 1;
    const pad: Item = args[5] === undefined ? ERR.NA : single(args[5], ctx);
    const split = (x: string, ds: string[]) => { if (!ds.length) return [x]; const out: string[] = []; let cur = 0; for (;;) { const m = firstOf(x, ds, cur, fold); if (!m) { out.push(x.slice(cur)); return out; } out.push(x.slice(cur, m.at)); cur = m.at + m.len; } };
    const lines = split(t, rows).filter((l) => !skip || l !== "").map((l) => split(l, cols).filter((c) => !skip || c !== ""));
    const w = maxOf(lines.map((l) => l.length), 1);
    const out = lines.filter((l) => l.length).map((l) => Array.from({ length: w }, (_, c) => (c < l.length ? l[c] : pad)));
    return out.length ? out : ERR.CALC;
  },
  // ── money ──
  // the rate that makes a loan's or annuity's values balance: Newton's method from the guess (10%), until a step
  // moves less than 0.0000001 (Microsoft's help for RATE; #NUM! when it doesn't settle)
  RATE: (args, ctx) => {
    const [n, pmt, pv, fv, type, guess] = [num1(args[0], ctx), num1(args[1], ctx, 0), num1(args[2], ctx, 0), num1(args[3], ctx, 0), num1(args[4], ctx, 0), num1(args[5], ctx, 0.1)];
    for (const x of [n, pmt, pv, fv, type, guess]) if (isErr(x)) return x;
    const N = n as number, P = pmt as number, PV = pv as number, FV = fv as number, T = type ? 1 : 0;
    if (N <= 0) return ERR.NUM;
    const f = (r: number) => (Math.abs(r) < 1e-12 ? PV + P * N + FV : PV * (1 + r) ** N + P * (1 + r * T) * (((1 + r) ** N - 1) / r) + FV);
    let r = guess as number;
    for (let i = 0; i < 1000; i++) {
      const h = Math.max(1e-7, Math.abs(r) * 1e-7), d = (f(r + h) - f(r - h)) / (2 * h), y = f(r);
      if (!Number.isFinite(y) || !Number.isFinite(d) || d === 0) return ERR.NUM;
      const next = r - y / d;
      if (!Number.isFinite(next) || next <= -1) { r = (r - 1) / 2; continue; } // stays above -100%
      if (Math.abs(next - r) < 1e-7) return next;
      r = next;
    }
    return ERR.NUM;
  },
  // the rate of return of periodic values (at least one paid out and one paid in, or #NUM!)
  IRR: (args, ctx) => {
    const vs = cashflow(args[0], ctx), g = num1(args[1], ctx, 0.1);
    if (isErr(vs)) return vs;
    if (isErr(g)) return g;
    if (!vs.some((v) => v > 0) || !vs.some((v) => v < 0)) return ERR.NUM;
    return root((r) => vs.reduce((acc, v, i) => acc + v / (1 + r) ** i, 0), g);
  },
  // the modified rate of return (Microsoft's help for MIRR): needs a value paid out and one paid in, or #DIV/0!
  MIRR: (args, ctx) => {
    const vs = cashflow(args[0], ctx), fr = num1(args[1], ctx), rr = num1(args[2], ctx);
    if (isErr(vs)) return vs;
    if (isErr(fr)) return fr;
    if (isErr(rr)) return rr;
    const n = vs.length;
    if (!vs.some((v) => v > 0) || !vs.some((v) => v < 0)) return ERR.DIV0;
    let fvPos = 0, pvNeg = 0;
    vs.forEach((v, i) => { if (v > 0) fvPos += v * (1 + rr) ** (n - 1 - i); else pvNeg += v / (1 + fr) ** i; });
    return (-fvPos / pvNeg) ** (1 / (n - 1)) - 1;
  },
  // the net present value of values on dates (Microsoft's help for XNPV)
  XNPV: (args, ctx) => {
    if (args[0] === null || (isArea(args[0]) && single(args[0], ctx) === null)) return ERR.NUM; // no rate (Excel's answer)
    const r = num1(args[0], ctx), cash = cashOf(args[1], args[2], ctx);
    if (isErr(r)) return r;
    if (isErr(cash)) return cash;
    if (r <= 0) return ERR.NUM; // a rate of zero or below is #NUM! here, as Excel has it
    return cash.reduce((acc, [v, d]) => acc + v / (1 + r) ** ((d - cash[0][1]) / 365), 0);
  },
  // the rate that makes XNPV zero, searched from the guess (10%): Newton's method on ln(1 + rate), which can't step
  // below −100%, then a search for a change of sign. From a guess below 0 Excel finds only a rate below 0 (its answers:
  // every negative guess for cash whose rate is 25% is #NUM!, while −50% finds −92%), so that's kept.
  XIRR: (args, ctx) => {
    const cash = cashOf(args[0], args[1], ctx), g = num1(args[2], ctx, 0.1);
    if (isErr(cash)) return cash;
    if (isErr(g)) return g;
    if (!cash.some(([v]) => v > 0) || !cash.some(([v]) => v < 0)) return ERR.NUM;
    if (g <= -1) return ERR.NUM;
    const ts = cash.map(([, d]) => (d - cash[0][1]) / 365), npv = (x: number) => cash.reduce((acc, [v], i) => acc + v * Math.exp(-ts[i] * x), 0);
    let x = Math.log1p(g), found: number | null = null;
    for (let i = 0; i < 100; i++) {
      const y = npv(x), d = cash.reduce((acc, [v], j) => acc - ts[j] * v * Math.exp(-ts[j] * x), 0);
      if (!Number.isFinite(y) || !Number.isFinite(d) || d === 0) break;
      const next = x - y / d;
      if (!Number.isFinite(next)) break;
      if (Math.abs(next - x) <= 1e-14 * Math.max(1, Math.abs(x))) { found = next; break; }
      x = next;
    }
    const rate = found !== null ? Math.expm1(found) : root((r) => npv(Math.log1p(r)), g);
    if (isErr(rate)) return rate;
    return g < 0 && (rate as number) >= 0 ? ERR.NUM : rate;
  },
  // a fraction of a year between two dates, on the day count the basis names (Microsoft's help for YEARFRAC)
  YEARFRAC: (args, ctx) => {
    const a0 = num1(args[0], ctx, 0), b0 = num1(args[1], ctx, 0), bs = num1(args[2], ctx, 0);
    if (isErr(a0)) return a0;
    if (isErr(b0)) return b0;
    if (isErr(bs)) return bs;
    const basis = Math.trunc(bs);
    if (a0 < 0 || b0 < 0 || basis < 0 || basis > 4) return ERR.NUM;
    return $.yearFrac(a0, b0, basis);
  },
  NPER: (args, ctx) => {
    const [r, pmt, pv, fv, type] = [num1(args[0], ctx), num1(args[1], ctx, 0), num1(args[2], ctx, 0), num1(args[3], ctx, 0), num1(args[4], ctx, 0)];
    for (const x of [r, pmt, pv, fv, type]) if (isErr(x)) return x;
    const R = r as number, P = pmt as number, PV = pv as number, FV = fv as number, T = type ? 1 : 0;
    if (R === 0) return P === 0 ? ERR.NUM : -(PV + FV) / P;
    const num = P * (1 + R * T) - FV * R, den = P * (1 + R * T) + PV * R;
    if (den === 0 || num / den <= 0 || R <= -1) return ERR.NUM;
    return Math.log(num / den) / Math.log(1 + R);
  },
  // ── dynamic arrays: each returns a block that spills from its cell ──
  SEQUENCE: (args, ctx) => {
    if (isArea(args[0]) && single(args[0], ctx) === null) return ERR.VALUE; // an empty cell for its rows (Excel's answer)
    const rows = num1(args[0], ctx), cols = num1(args[1], ctx, 1), start = num1(args[2], ctx, 1), step = num1(args[3], ctx, 1);
    for (const x of [rows, cols, start, step]) if (isErr(x)) return x;
    const R = Math.trunc(rows as number), C = Math.trunc(cols as number);
    if (R < 1 || C < 1) return ERR.VALUE; // (Excel's answer for no rows or columns)
    if (R * C > 1_048_576) return ERR.NUM;
    return Array.from({ length: R }, (_, i) => Array.from({ length: C }, (_, j) => (start as number) + (i * C + j) * (step as number)));
  },
  FILTER: (args, ctx) => {
    const a = grid(args[0], ctx), inc = grid(args[1], ctx);
    if (!a.length) return ERR.CALC;
    const byRow = inc.length === a.length && (inc[0]?.length ?? 0) === 1, byCol = inc.length === 1 && inc[0].length === (a[0]?.length ?? 0) && !byRow;
    if (!byRow && !byCol) return ERR.VALUE;
    const keep = (v: Item) => { if (isErr(v)) return v; const b = toBool(v === null ? false : v); return isErr(b) ? b : b; };
    let out: Arr;
    if (byRow) { const rows: Arr = []; for (let r = 0; r < a.length; r++) { const k = keep(inc[r][0]); if (isErr(k)) return k; if (k) rows.push(a[r]); } out = rows; }
    else { const cols: number[] = []; for (let c = 0; c < inc[0].length; c++) { const k = keep(inc[0][c]); if (isErr(k)) return k; if (k) cols.push(c); } out = cols.length ? a.map((row) => cols.map((c) => row[c])) : []; }
    if (!out.length || !out[0].length) return args[2] !== undefined ? args[2] : ERR.CALC;
    return out;
  },
  SORT: (args, ctx) => {
    const a = grid(args[0], ctx), idx = num1(args[1], ctx, 1), ord = num1(args[2], ctx, 1), byCol = args[3] !== undefined && toBool(single(args[3], ctx)) === true;
    if (isErr(idx)) return idx;
    if (isErr(ord)) return ord;
    const k = Math.trunc(idx) - 1, dir = ord === -1 ? -1 : ord === 1 ? 1 : 0;
    if (!dir) return ERR.VALUE;
    if (byCol) { if (k < 0 || k >= a.length) return ERR.VALUE; const order = a[0].map((_, c) => c).sort((x, y) => sortOrder(a[k][x], a[k][y], dir) || x - y); return a.map((row) => order.map((c) => row[c])); }
    if (k < 0 || k >= (a[0]?.length ?? 0)) return ERR.VALUE;
    return a.slice().sort((x, y) => sortOrder(x[k], y[k], dir));
  },
  // each key is a column as tall as the array (its rows sorted) or a row as wide as it (its columns sorted), all keys
  // the same way: =SORTBY({10,20,30},{3,1,2}) is {20,30,10}, as Excel has it
  SORTBY: (args, ctx) => {
    const a = grid(args[0], ctx), rows = a.length, cols = a[0]?.length ?? 0, keys: [Item[], number][] = [];
    let byCols: boolean | null = null;
    for (let i = 1; i < args.length; i += 2) {
      const by = grid(args[i], ctx), o = num1(args[i + 1], ctx, 1);
      if (isErr(o)) return o;
      if (o !== 1 && o !== -1) return ERR.VALUE;
      const h = by.length, w = by[0]?.length ?? 0;
      const down = w === 1 && h === rows, across = h === 1 && w === cols;
      if (!down && !across) return ERR.VALUE;
      const way: boolean | null = down && across ? byCols : across; // a single cell sorts either way: as the other keys do
      if (byCols !== null && way !== null && way !== byCols) return ERR.VALUE;
      byCols = way ?? byCols;
      keys.push([down && (!across || byCols !== true) ? by.map((r) => r[0]) : by[0], o]);
    }
    if (!keys.length) return ERR.VALUE;
    const n = byCols ? cols : rows;
    const order = Array.from({ length: n }, (_, k) => k).sort((x, y) => { for (const [by, d] of keys) { const c = sortOrder(by[x], by[y], d); if (c) return c; } return x - y; });
    return byCols ? a.map((row) => order.map((c) => row[c])) : order.map((r) => a[r]);
  },
  UNIQUE: (args, ctx) => {
    const a = grid(args[0], ctx), byCol = args[1] !== undefined && toBool(single(args[1], ctx)) === true, once = args[2] !== undefined && toBool(single(args[2], ctx)) === true;
    const lines = byCol ? a[0].map((_, c) => a.map((row) => row[c])) : a;
    const key = (line: Item[]) => JSON.stringify(line.map((v) => (typeof v === "string" ? `s:${v.toLowerCase()}` : isErr(v) ? `e:${v.message}` : v)));
    const count = new Map<string, number>();
    for (const l of lines) count.set(key(l), (count.get(key(l)) ?? 0) + 1);
    const seen = new Set<string>(), out: Item[][] = [];
    for (const l of lines) { const k = key(l); if (seen.has(k) || (once && count.get(k)! > 1)) continue; seen.add(k); out.push(l); }
    if (!out.length) return ERR.CALC;
    return byCol ? a.map((_, r) => out.map((l) => l[r])) : out;
  },
  RANDARRAY: (args, ctx) => {
    const rows = num1(args[0], ctx, 1), cols = num1(args[1], ctx, 1), lo = num1(args[2], ctx, 0), hi = num1(args[3], ctx, 1), whole = args[4] !== undefined && toBool(single(args[4], ctx)) === true;
    for (const x of [rows, cols, lo, hi]) if (isErr(x)) return x;
    if ((lo as number) > (hi as number) || (rows as number) < 1 || (cols as number) < 1) return ERR.VALUE;
    const pick = () => (whole ? Math.floor(Math.random() * ((hi as number) - (lo as number) + 1)) + (lo as number) : Math.random() * ((hi as number) - (lo as number)) + (lo as number));
    return Array.from({ length: Math.trunc(rows as number) }, () => Array.from({ length: Math.trunc(cols as number) }, pick));
  },
  TOCOL: (args, ctx) => line(args, ctx, true),
  // Excel 365's stacking and shaping functions (Microsoft's help articles on each): a single value is a 1×1 array,
  // a shorter piece is padded with #N/A
  // (a stack past the sheet's last row or column is #NUM!, Excel's answer in round 16's oracle; worked out from the
  // pieces' sizes before any is laid out)
  HSTACK: (args, ctx) => {
    if (!args.length) return ERR.VALUE;
    if (args.reduce<number>((n, a) => n + dimsOf(a)[1], 0) > MAX_COLS) return ERR.NUM;
    const gs = args.map((a) => grid(a, ctx)), rows = Math.max(...gs.map((g) => g.length));
    return Array.from({ length: rows }, (_, r) => gs.flatMap((g) => (g[r] ?? Array.from({ length: g[0]?.length ?? 0 }, () => ERR.NA)) as Item[]));
  },
  VSTACK: (args, ctx) => {
    if (!args.length) return ERR.VALUE;
    if (args.reduce<number>((n, a) => n + dimsOf(a)[0], 0) > MAX_ROWS) return ERR.NUM;
    const gs = args.map((a) => grid(a, ctx)), cols = Math.max(...gs.map((g) => g[0]?.length ?? 0));
    return gs.flatMap((g) => g.map((row) => Array.from({ length: cols }, (_, c) => (c < row.length ? row[c] : ERR.NA))));
  },
  TAKE: (args, ctx) => cut(args, ctx, true),
  DROP: (args, ctx) => cut(args, ctx, false),
  EXPAND: (args, ctx) => {
    const a = grid(args[0], ctx), rows = num1(args[1], ctx, a.length), cols = num1(args[2], ctx, a[0]?.length ?? 1);
    if (isErr(rows)) return rows;
    if (isErr(cols)) return cols;
    const pad: Item = args[3] === undefined ? ERR.NA : single(args[3], ctx), h = Math.trunc(rows), w = Math.trunc(cols);
    if (h < a.length || w < (a[0]?.length ?? 0)) return ERR.VALUE;
    if (h * w > 1_048_576 * 16_384) return ERR.NUM;
    return Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => (r < a.length && c < a[r].length ? (a[r][c] ?? 0) : pad)));
  },
  TRANSPOSE: (args, ctx) => { const a = grid(args[0], ctx); return a[0].map((_, c) => a.map((row) => row[c] ?? 0)); },
  // how many of the data fall at or under each bin and over the last: a column, one more than the bins (numbers only)
  FREQUENCY: (args, ctx) => {
    const data = heldFlat(args[0], ctx).filter((x): x is number => typeof x === "number"), bins = heldFlat(args[1], ctx).filter((x): x is number => typeof x === "number");
    const e = firstErr(heldFlat(args[0], ctx)) ?? firstErr(heldFlat(args[1], ctx));
    if (e) return e;
    const order = bins.map((b, i) => [b, i] as const).sort((x, y) => x[0] - y[0]), out = new Array<number>(bins.length + 1).fill(0);
    for (const d of data) { const at = order.find(([b]) => d <= b); out[at ? at[1] : bins.length]++; }
    return out.map((n) => [n]);
  },
  // a power series: the coefficients a block or array of numbers, Σ aᵢ·xⁿ⁺ⁱᵐ (Microsoft's help article on SERIESSUM)
  SERIESSUM: (args, ctx) => {
    const [x, n, m] = [0, 1, 2].map((i) => num1(args[i], ctx));
    for (const v of [x, n, m]) if (isErr(v)) return v;
    const cs = flat(args[3] ?? null, ctx), e = firstErr(cs);
    if (e) return e;
    let out = 0;
    for (let i = 0; i < cs.length; i++) { const a = cs[i]; if (typeof a !== "number") return ERR.VALUE; out += a * Math.pow(x as number, (n as number) + i * (m as number)); }
    return out;
  },
  // (round 5, class G) as Microsoft's help articles define them, where the library's answers differ from Excel's
  // a number written in a base from 2 to 36, at least min_length digits long
  BASE: (args, ctx) => {
    const [n, b, len] = [num1(args[0], ctx), num1(args[1], ctx), num1(args[2], ctx, 0)];
    for (const v of [n, b, len]) if (isErr(v)) return v;
    const x = Math.trunc(n as number), r = Math.trunc(b as number), l = Math.trunc(len as number);
    if (x < 0 || x >= 2 ** 53 || r < 2 || r > 36 || l < 0 || l > 255) return ERR.NUM;
    return x.toString(r).toUpperCase().padStart(l, "0");
  },
  // text in a base from 2 to 36 as a number: a digit the base doesn't have is #NUM!
  DECIMAL: (args, ctx) => {
    const t = single(args[0], ctx), b = num1(args[1], ctx);
    if (isErr(t)) return t;
    if (isErr(b)) return b;
    const r = Math.trunc(b), text = toText(t).trim();
    if (r < 2 || r > 36 || text.length > 255) return ERR.NUM;
    let out = 0;
    for (const ch of text.toUpperCase()) { const d = parseInt(ch, 36); if (Number.isNaN(d) || d >= r) return ERR.NUM; out = out * r + d; }
    return out;
  },
  PERMUT: (args, ctx) => {
    const [n, k] = [num1(args[0], ctx), num1(args[1], ctx)];
    if (isErr(n)) return n;
    if (isErr(k)) return k;
    const a = Math.trunc(n), b = Math.trunc(k);
    if (a < 0 || b < 0 || a < b) return ERR.NUM;
    let out = 1;
    for (let i = 0; i < b; i++) out *= a - i;
    return out;
  },
  // combinations with repetitions: C(n + k − 1, k), k may be more than n
  COMBINA: (args, ctx) => {
    const [n, k] = [num1(args[0], ctx), num1(args[1], ctx)];
    if (isErr(n)) return n;
    if (isErr(k)) return k;
    const a = Math.trunc(n), b = Math.trunc(k);
    if (a < 0 || b < 0) return ERR.NUM;
    if (a === 0) return b === 0 ? 1 : ERR.NUM;
    let out = 1;
    for (let i = 1; i <= b; i++) out = (out * (a + b - i)) / i;
    return out;
  },
  // a dollar price written as a fraction (1.02 in sixteenths) as a decimal, and back
  DOLLARDE: (args, ctx) => dollars(args, ctx, true),
  DOLLARFR: (args, ctx) => dollars(args, ctx, false),
  // the declining balance at a fixed rate (rounded to three places), the first year's months only part of a year
  DB: (args, ctx) => {
    const [cost, salvage, life, period, month] = [num1(args[0], ctx), num1(args[1], ctx), num1(args[2], ctx), num1(args[3], ctx), num1(args[4], ctx, 12)];
    for (const v of [cost, salvage, life, period, month]) if (isErr(v)) return v;
    const c = cost as number, sv = salvage as number, l = life as number, p = Math.trunc(period as number), m = Math.trunc(month as number);
    if (c < 0 || sv < 0 || l <= 0 || p <= 0 || m < 1 || m > 12 || p > l + (m < 12 ? 1 : 0)) return ERR.NUM;
    if (c === 0) return 0;
    const rate = Math.round((1 - Math.pow(sv / c, 1 / l)) * 1000) / 1000;
    let total = 0, dep = (c * rate * m) / 12;
    if (p === 1) return dep;
    total = dep;
    for (let i = 2; i <= p; i++) { dep = i === Math.trunc(l) + 1 ? ((c - total) * rate * (12 - m)) / 12 : (c - total) * rate; if (i < p) total += dep; }
    return dep;
  },
  // the chance of k successes drawn n at a time from N things of which K are successes (and of up to k, cumulative)
  "HYPGEOM.DIST": (args, ctx) => hypgeom(args, ctx, args[4]),
  HYPGEOMDIST: (args, ctx) => hypgeom(args, ctx, false),
  // percent ranks: the place of x among the values (between two, the share of the way), cut to `significance` digits
  PERCENTRANK: (args, ctx) => percentRank(args, ctx, false),
  "PERCENTRANK.INC": (args, ctx) => percentRank(args, ctx, false),
  "PERCENTRANK.EXC": (args, ctx) => percentRank(args, ctx, true),
  // Treasury bills: on a 360-day year, at most a year from settlement to maturity
  TBILLPRICE: (args, ctx) => { const t = tbill(args, ctx); if (isErr(t)) return t; const out = 100 * (1 - (t.x * t.days) / 360); return out <= 0 ? ERR.NUM : out; },
  TBILLYIELD: (args, ctx) => { const t = tbill(args, ctx); return isErr(t) ? t : ((100 - t.x) / t.x) * (360 / t.days); },
  TBILLEQ: (args, ctx) => {
    const t = tbill(args, ctx);
    if (isErr(t)) return t;
    if (t.days <= 182) { const d = 360 - t.x * t.days; return d <= 0 ? ERR.NUM : (365 * t.x) / d; }
    const price = 100 * (1 - (t.x * t.days) / 360), y = t.days / 365;
    if (price <= 0) return ERR.NUM;
    const inside = y * y - (2 * y - 1) * (1 - 100 / price);
    return inside < 0 ? ERR.NUM : (-y + Math.sqrt(inside)) / (y - 0.5);
  },
  // the product of every complex number given (blocks too), as text: =IMPRODUCT(A1:A3) is one number, as Excel gives it
  // every value's text joined: a block's in reading order, its blanks nothing; the first error is the answer (the
  // library runs out of stack on a long block); past 32,767 characters #VALUE! (call)
  CONCAT: (args, ctx) => {
    let out = "";
    for (const a of args) {
      const m = isArr(a) || isArea(a) ? laidOut(a, ctx, true) : [[a as Item]];
      if (isErr(m)) return m;
      for (const row of m) for (const v of row) { if (isErr(v)) return v; out += toText(v); if (out.length > TEXT_MOST) return ERR.VALUE; }
    }
    return out;
  },
  IMPRODUCT: (args, ctx) => {
    const items = args.flatMap((a) => flat(a, ctx)), e = firstErr(items);
    if (e) return e;
    let acc = "1";
    for (const x of items) {
      if (typeof x === "boolean") return ERR.VALUE;
      const r = (F as any).IMPRODUCT(acc, x === null ? "0" : String(x));
      if (r instanceof Error) return ERR.NUM; // (not a complex number Excel reads)
      acc = String(r);
    }
    return acc;
  },
  // the values that come up most, each once, as a column (#N/A when none comes up twice)
  "MODE.MULT": (args, ctx) => { const m = modes(args, ctx); return isErr(m) ? m : m.map((x) => [x]); },

  TOROW: (args, ctx) => line(args, ctx, false),
  HYPERLINK: (args, ctx) => { const v = args.length > 1 ? single(args[1], ctx) : single(args[0], ctx); return v === null ? 0 : v; },
  // SUBTOTAL leaves out rows a filter hides (101–111: rows hidden by hand too) and other SUBTOTALs and AGGREGATEs, as in Excel
  SUBTOTAL: (args, ctx) => {
    const code = num1(args[0], ctx);
    if (isErr(code)) return code;
    const fn = Math.trunc(code) % 100, byHand = Math.trunc(code) > 100;
    if (fn < 1 || fn > 11 || (Math.trunc(code) > 11 && Math.trunc(code) < 101) || Math.trunc(code) > 111) return ERR.VALUE;
    const vals: Item[] = [];
    for (const a of args.slice(1)) {
      if (!isArea(a)) { for (const v of flat(a, ctx)) vals.push(v); continue; }
      const m = ctx.arr(a);
      m.forEach((row, i) => {
        const r = a.r1 + i, h = ctx.hidden?.(a.sid, r) ?? 0;
        if (h === 1 || (h === 2 && byHand)) return;
        row.forEach((v, j) => { const f = ctx.formulaAt(a.sid, r, a.c1 + j); if (f && callsTotal(f)) return; vals.push(v); });
      });
    }
    const err = vals.find(isErr);
    if (err && fn !== 2 && fn !== 3) return err;
    const nums = vals.filter((v): v is number => typeof v === "number"), n = nums.length, total = sum(nums), mean = n ? total / n : 0;
    const dev = (k: number) => (n - k > 0 ? nums.reduce((t, x) => t + (x - mean) ** 2, 0) / (n - k) : ERR.DIV0);
    switch (fn) {
      case 1: return n ? mean : ERR.DIV0;
      case 2: return n;
      case 3: return vals.filter((v) => v !== null).length;
      case 4: return n ? maxOf(nums) : 0;
      case 5: return n ? minOf(nums) : 0;
      case 6: return n ? nums.reduce((x, y) => x * y, 1) : 0;
      case 7: { const v = dev(1); return isErr(v) ? v : Math.sqrt(v); }
      case 8: { const v = dev(0); return isErr(v) ? v : Math.sqrt(v); }
      case 9: return total;
      case 10: return dev(1);
      default: return dev(0);
    }
  },
  // AGGREGATE (Microsoft's help article): function_num 1 to 19, options 0 to 7 (0–3 leave out cells holding a SUBTOTAL or
  // AGGREGATE; 1, 3, 5 and 7 hidden rows, by hand or by a filter; 2, 3, 6 and 7 error values; 4 nothing), over references
  // (1 to 13) or one array or reference and its k (14 to 19). Hidden rows are a reference's only: an array computed has
  // none, and columns are never left out (it's made for columns of data)
  AGGREGATE: (args, ctx) => {
    const code = num1(args[0], ctx), opt = args[1] === undefined || args[1] === null ? 0 : num1(args[1], ctx);
    if (isErr(code)) return code;
    if (isErr(opt)) return opt;
    const fn = Math.trunc(code), o = Math.trunc(opt);
    if (fn < 1 || fn > 19 || o < 0 || o > 7) return ERR.VALUE;
    const hidden = o % 2 === 1, errors = o === 2 || o === 3 || o === 6 || o === 7, nested = o <= 3, kForm = fn >= 14;
    const refs = kForm ? args.slice(2, 3) : args.slice(2);
    if (!refs.length || refs.some((a) => a === undefined) || (kForm && args[3] === undefined)) return ERR.VALUE;
    // functions 1 to 13 are the reference form only: an array, computed or written, is #VALUE! (Excel's answers in round
    // 16's oracle, =AGGREGATE(4,6,A1:A5*2) and =AGGREGATE(9,6,{1,2,3}); Microsoft's help gives them ref1, ref2…)
    if (!kForm && refs.some(isArr)) return ERR.VALUE;
    // what it works on, in order, as [value, how many]: a reference's cells (its hidden rows and nested totals left out
    // as the option says), a computed array's own values, and what lies past them counted at once (a whole column's
    // A:A/(A:A>0) is its data and one run of #DIV/0!, never laid out; review round 12)
    const seq: [Item, number][] = [];
    for (const a of refs) {
      if (isArea(a)) {
        held(a, ctx).forEach((row, i) => {
          const r = a.r1 + i;
          if (hidden && (ctx.hidden?.(a.sid, r) ?? 0)) return;
          row.forEach((v, j) => { if (nested) { const f = ctx.formulaAt(a.sid, r, a.c1 + j); if (f && callsTotal(f)) return; } seq.push([v, 1]); });
        });
      } else if (isArr(a)) {
        const [h, w] = sizeOf(a);
        for (let r = 0; r < Math.min(a.length, h); r++) for (let c = 0; c < Math.min(a[r].length, w); c++) seq.push([a[r][c], 1]);
        for (const p of tailOf(a)) seq.push(p);
      } else seq.push([a as Item, 1]);
    }
    const kept = errors ? seq.filter(([v]) => !isErr(v)) : seq, err = kept.find(([v]) => isErr(v));
    if (err && fn !== 2 && fn !== 3) return err[0];
    const nums = kept.filter((p): p is [number, number] => typeof p[0] === "number");
    if (fn === 2) return nums.reduce((s, p) => s + p[1], 0);
    if (fn === 3) return kept.reduce((s, [v, n]) => s + (v === null ? 0 : n), 0);
    // a value many times over (a run): worked out from how many times, never one by one
    if (kForm && nums.reduce((s, p) => s + (p[1] > 1 ? p[1] : 0), 0) > aggKnobs.spread) return aggregateOf(fn, nums, args[3], ctx);
    const col: Arr = [];
    for (const [x, n] of nums) for (let i = 0; i < n; i++) col.push([x]);
    // each function as its own worksheet function answers it, given the numbers left
    const one = (name: string, more: Val[] = []) => NATIVE[name]([col, ...more], ctx);
    switch (fn) {
      case 4: return col.length ? one("MAX") : 0;
      case 5: return col.length ? one("MIN") : 0;
      case 6: return col.length ? one("PRODUCT") : 0;
      default: break;
    }
    const name = AGG_NAMES[fn - 1];
    if (!kForm) return one(name);
    // the k: one value, or an array of them (a value each)
    const k = args[3];
    if (!isMany(k)) return one(name, [isArea(k) ? single(k, ctx) : (k as Item)]);
    return placewise([block(k, ctx)], ([x]) => single(one(name, [x]), ctx));
  },
  COUNTIF: (args, ctx) => {
    // (what a whole column holds past its data: blanks, counted at once)
    const m = block(args[0], ctx), t = criterion(single(args[1] ?? null, ctx));
    let n = 0;
    for (const row of m) for (const v of row) if (t(v)) n++;
    for (const [v, k] of tailOf(m)) if (t(v)) n += k;
    return n;
  },
  COUNTIFS: (args, ctx) => { const x = ifs(args, ctx, 0); return x.bad ?? x.count; },
  SUMIF: (args, ctx) => { const x = ifsOver(args, ctx); return isErr(x) ? x : x.s; },
  AVERAGEIF: (args, ctx) => { const x = ifsOver(args, ctx); return isErr(x) ? x : x.n ? x.s / x.n : ERR.DIV0; },
  SUMIFS: (args, ctx) => { const x = ifsSum(args, ctx); return isErr(x) ? x : x.s; },
  AVERAGEIFS: (args, ctx) => { const x = ifsSum(args, ctx); return isErr(x) ? x : x.n ? x.s / x.n : ERR.DIV0; },
  MAXIFS: (args, ctx) => { const x = ifsSum(args, ctx); return isErr(x) ? x : x.n ? x.hi : 0; },
  MINIFS: (args, ctx) => { const x = ifsSum(args, ctx); return isErr(x) ? x : x.n ? x.lo : 0; },

  ISERROR: (args, ctx) => isErr(single(args[0], ctx)),
  ISERR: (args, ctx) => { const v = single(args[0], ctx); return isErr(v) && v !== ERR.NA; },
  ISNA: (args, ctx) => single(args[0], ctx) === ERR.NA,
  ISBLANK: (args, ctx) => single(args[0], ctx) === null,
  ISNUMBER: (args, ctx) => typeof single(args[0], ctx) === "number",
  ISTEXT: (args, ctx) => typeof single(args[0], ctx) === "string",
  ISNONTEXT: (args, ctx) => typeof single(args[0], ctx) !== "string",
  ISLOGICAL: (args, ctx) => typeof single(args[0], ctx) === "boolean",
  // each cell of a block, in a dynamic formula (an older one reads the first)
  ISFORMULA: (args, ctx) => { const a = args[0]; return isArea(a) ? eachOf(a, ctx, (r, c) => ctx.formulaAt(a.sid, r, c) !== undefined) : ERR.VALUE; },
  FORMULATEXT: (args, ctx) => { const a = args[0]; return isArea(a) ? eachOf(a, ctx, (r, c) => { const f = ctx.formulaAt(a.sid, r, c); return f === undefined ? ERR.NA : `=${f}`; }) : ERR.NA; },

  // of a block: its rows as a column, its columns as a row (a dynamic formula; an older one takes the first)
  ROW: (args, ctx) => { const a = areaArg(args[0], ctx); return a.r2 > a.r1 && (!ctx.legacy || ctx.inArray) ? Array.from({ length: a.r2 - a.r1 + 1 }, (_, k) => [a.r1 + k + 1]) : a.r1 + 1; },
  COLUMN: (args, ctx) => { const a = areaArg(args[0], ctx); return a.c2 > a.c1 && (!ctx.legacy || ctx.inArray) ? [Array.from({ length: a.c2 - a.c1 + 1 }, (_, k) => a.c1 + k + 1)] : a.c1 + 1; },
  // (an error is the answer: Excel's ROWS(#N/A), and ROWS(VSTACK(A:A,1)) a stack past the sheet's edge, #NUM!)
  ROWS: (args, ctx) => (isErr(args[0]) ? args[0] : isArea(args[0]) ? args[0].r2 - args[0].r1 + 1 : sizeOf(block(args[0], ctx))[0]),
  COLUMNS: (args, ctx) => (isErr(args[0]) ? args[0] : isArea(args[0]) ? args[0].c2 - args[0].c1 + 1 : sizeOf(block(args[0], ctx))[1]),
  OFFSET: (args, ctx) => {
    const a = args[0], dr = num1(args[1], ctx, 0), dc = num1(args[2], ctx, 0);
    if (!isArea(a)) return ERR.VALUE;
    const h = num1(args[3], ctx, a.r2 - a.r1 + 1), w = num1(args[4], ctx, a.c2 - a.c1 + 1);
    for (const x of [dr, dc, h, w]) if (isErr(x)) return x;
    const r1 = a.r1 + Math.trunc(dr as number), c1 = a.c1 + Math.trunc(dc as number), hh = Math.trunc(h as number), ww = Math.trunc(w as number);
    if (hh < 1 || ww < 1 || r1 < 0 || c1 < 0 || r1 + hh > MAX_ROWS || c1 + ww > MAX_COLS) return ERR.REF;
    return { sid: a.sid, r1, c1, r2: r1 + hh - 1, c2: c1 + ww - 1 };
  },
  // (review round 8, class D) its text is an A1 reference, or with a1 FALSE an R1C1 one (R[1]C[-1] counted from
  // INDIRECT's own cell), or a defined name that stands for a reference; white space after it is let go, before it isn't
  INDIRECT: (args, ctx) => {
    const s = single(args[0], ctx);
    if (isErr(s)) return s;
    const a = args.length < 2 ? true : single(args[1], ctx); // (an empty a1 is FALSE: EMPTY_AS)
    if (isErr(a)) return a;
    const a1 = typeof a === "boolean" ? a : typeof a === "number" ? a !== 0 : a === null ? false : /^true$/i.test(a) ? true : /^false$/i.test(a) ? false : ERR.VALUE;
    if (isErr(a1)) return a1;
    if (typeof s !== "string") return ERR.REF;
    const text = s.replace(/\s+$/, "");
    if (!text || /^\s/.test(text)) return ERR.REF;
    let ref: { sheet?: string; r1: number; c1: number; r2: number; c2: number } | null = null;
    if (a1) { const t = tokens(text); if (t.length === 1 && t[0].k === "ref") ref = t[0].ref!; }
    else ref = r1c1Ref(text, ctx.r, ctx.c);
    if (ref) { const sid = ref.sheet === undefined ? ctx.sid : ctx.sheetId(ref.sheet); return sid === undefined ? ERR.REF : { sid, r1: ref.r1, c1: ref.c1, r2: ref.r2, c2: ref.c2 }; }
    return ctx.nameRef?.(text) ?? ERR.REF;
  },
  INDEX: (args, ctx) => {
    // of a block of cells, a reference into it (what an older formula then cuts to its own row or column, as Excel's
    // =INDEX(A1:C3,2,0) in column B is B2); of an array, its values
    // (an array by its true size, what lies past what it holds read from its runs: review round 9)
    const A = isArea(args[0]) ? args[0] : null, a = A ? null : block(args[0], ctx), [rows, cols] = A ? [A.r2 - A.r1 + 1, A.c2 - A.c1 + 1] : sizeOf(a!);
    let r = num1(args[1], ctx, 0), c = num1(args[2], ctx, 0);
    if (isErr(r)) return r;
    if (isErr(c)) return c;
    if (args.length < 3 && rows === 1) { c = r; r = 1; } // INDEX(a row, n) counts along it
    r = Math.trunc(r); c = Math.trunc(c);
    if (r < 0 || c < 0 || r > rows || c > cols) return ERR.REF;
    if (A) return { ...A, ...(r ? { r1: A.r1 + r - 1, r2: A.r1 + r - 1 } : {}), ...(c ? { c1: A.c1 + c - 1, c2: A.c1 + c - 1 } : {}) };
    if (r === 0 && c === 0) return a!;
    if (r === 0) return slice(a!, 0, rows - 1, c - 1, c - 1);
    if (c === 0) return cols === 1 ? cellAt(a!, r - 1, 0) ?? null : slice(a!, r - 1, r - 1, 0, cols - 1);
    return cellAt(a!, r - 1, c - 1) ?? null;
  },
  XLOOKUP: (args, ctx) => {
    const key = single(args[0], ctx), look = block(args[1], ctx), ret = block(args[2] ?? null, ctx);
    // where it looks is one row or one column, and what it gives back as long that way (#VALUE! otherwise, as in Excel),
    // by their true sizes: a whole column on another sheet is as long, whatever each sheet holds
    const [lh, lw] = sizeOf(look), [rh, rw] = sizeOf(ret);
    if (lh > 1 && lw > 1) return ERR.VALUE;
    if (lh > 1 ? rh !== lh : lw > 1 ? rw !== lw : rh !== 1 && rw !== 1) return ERR.VALUE;
    const mode = num1(args[4], ctx, 0), dir = num1(args[5], ctx, 1);
    if (isErr(key)) return key;
    if (isErr(mode)) return mode;
    if (isErr(dir)) return dir;
    const vertical = lh > 1 || lw === 1;
    const i = lookupIndex(key, lineOf(look), mode, Math.trunc(dir));
    if (i < 0) return args[3] === undefined || args[3] === null ? ERR.NA : args[3];
    // what it gives back: a row of the return block (a slice of it, runs and all), or one value
    if (vertical) return rw === 1 ? cellAt(ret, i, 0) ?? null : slice(ret, i, i, 0, rw - 1);
    return rh === 1 ? cellAt(ret, 0, i) ?? null : slice(ret, 0, rh - 1, i, i);
  },
  XMATCH: (args, ctx) => {
    const key = single(args[0], ctx), look = block(args[1], ctx), mode = num1(args[2], ctx, 0), dir = num1(args[3], ctx, 1), [lh, lw] = sizeOf(look);
    if (lh > 1 && lw > 1) return ERR.VALUE; // (one row or one column)
    if (isErr(key)) return key;
    if (isErr(mode)) return mode;
    if (isErr(dir)) return dir;
    const i = lookupIndex(key, lineOf(look), mode, Math.trunc(dir));
    return i < 0 ? ERR.NA : i + 1;
  },

  TEXT: (args, ctx) => { const v = single(args[0], ctx), f = single(args[1] ?? null, ctx); return isErr(v) ? v : isErr(f) ? f : formatValue(v === null ? 0 : typeof v === "string" && typeof toNum(v) === "number" ? (toNum(v) as number) : v, toText(f)).text; }, // (an empty cell is 0: TEXT(E1,"0.00") is 0.00)
  // the angle of the point (x, y): Excel takes x first (=ATAN2(1,2) is the angle of (1, 2))
  ATAN2: (args, ctx) => { const x = num1(args[0], ctx), y = num1(args[1], ctx); if (isErr(x)) return x; if (isErr(y)) return y; return x === 0 && y === 0 ? ERR.DIV0 : Math.atan2(y, x); },
  VALUE: (args, ctx) => { const v = single(args[0], ctx); return typeof v === "boolean" ? ERR.VALUE : toNum(v); },
  DATEVALUE: (args, ctx) => { const v = single(args[0], ctx), n = typeof v === "string" ? toNum(v) : ERR.VALUE; return isErr(n) ? n : Math.floor(n); },
  TIMEVALUE: (args, ctx) => { const v = single(args[0], ctx), n = typeof v === "string" ? toNum(v) : ERR.VALUE; return isErr(n) ? n : n - Math.floor(n); },
  TODAY: () => Math.floor(serialOfDate(new Date())),
  NOW: () => serialOfDate(new Date()),
  DATE: (args, ctx) => {
    const y = num1(args[0], ctx), m = num1(args[1], ctx), d = num1(args[2], ctx);
    for (const x of [y, m, d]) if (isErr(x)) return x;
    const yy = Math.trunc(y as number), n = dateSerial(yy < 1900 ? yy + 1900 : yy, Math.trunc(m as number), Math.trunc(d as number));
    return n < 0 || n > lastSerial() ? ERR.NUM : n;
  },
  TIME: (args, ctx) => {
    const h = num1(args[0], ctx), m = num1(args[1], ctx), s = num1(args[2], ctx);
    for (const x of [h, m, s]) if (isErr(x)) return x;
    const t = ((h as number) * 3600 + (m as number) * 60 + (s as number)) / 86400;
    return t < 0 ? ERR.NUM : t - Math.floor(t);
  },
  YEAR: part((p) => p.y), MONTH: part((p) => p.m), DAY: part((p) => p.d), HOUR: part((p) => p.H), MINUTE: part((p) => p.M), SECOND: part((p) => p.S),
  WEEKDAY: (args, ctx) => {
    const n = dateOf(args[0], ctx), type = num1(args[1], ctx, 1);
    if (isErr(n)) return n;
    if (isErr(type)) return type;
    const dow = serialParts(n).dow, t = Math.trunc(type); // 0 = Sunday
    // 1: Sunday 1 … Saturday 7; 2: Monday 1 … Sunday 7; 3: Monday 0 … Sunday 6; 11 to 17: the week starting on Monday
    // (11), Tuesday (12) … Sunday (17), its first day 1 (Microsoft's help article on WEEKDAY)
    if (t >= 11 && t <= 17) return ((dow - (t - 10) % 7 + 7) % 7) + 1;
    return t === 2 ? ((dow + 6) % 7) + 1 : t === 3 ? (dow + 6) % 7 : t === 1 ? dow + 1 : ERR.NUM;
  },
  EDATE: (args, ctx) => monthsOn(args, ctx, false),
  EOMONTH: (args, ctx) => monthsOn(args, ctx, true),
  DAYS: (args, ctx) => { const a = dateOf(args[0], ctx), b = dateOf(args[1], ctx); return isErr(a) ? a : isErr(b) ? b : Math.floor(a) - Math.floor(b); },
  NA: () => ERR.NA,
  TRUE: () => true,
  FALSE: () => false,
};

// what lets an error through instead of answering with it
const KEEP_ERRORS = new Set(["SUBTOTAL", "FILTER", "SORT", "SORTBY", "UNIQUE", "TOCOL", "TOROW", "ISERROR", "ISERR", "ISNA", "ISBLANK", "ISNUMBER", "ISTEXT", "ISNONTEXT", "ISLOGICAL", "ISFORMULA", "FORMULATEXT", "ERROR.TYPE", "TYPE", "COUNT", "COUNTA", "COUNTBLANK", "ROW", "COLUMN", "ROWS", "COLUMNS", "OFFSET", "AGGREGATE", "XLOOKUP", "INDEX", "COUNTIF", "COUNTIFS", "SUMIF", "SUMIFS", "AVERAGEIF", "AVERAGEIFS", "MAXIFS", "MINIFS"]);
// an error somewhere in the table doesn't stop a lookup that doesn't land on it
const NO_SCAN = new Set(["VLOOKUP", "HLOOKUP", "LOOKUP", "MATCH", "XMATCH", "CHOOSE", "TRANSPOSE", "SORT", "SORTBY", "UNIQUE", "FILTER", "TOCOL", "TOROW", "OFFSET"]);

// ── formulajs, by name ───────────────────────────────────
const LIB = new Map<string, (...a: any[]) => any>();
/** Library functions that read every array they're given as a list of values in reading order (row by row): each goes
 *  over as one row. The library reads a long column a row at a time, which grows with the square of its length (65,536
 *  rows: 1.6 s; a whole column: minutes), and one row of the same values at once. (Not CHISQ.TEST: its degrees of
 *  freedom come from the block's rows and columns. Not the matrix and regression functions: shape is what they read.) */
const ROW_LIST = new Set(`CORREL PEARSON RSQ SLOPE STEYX COVAR COVARIANCE.P COVARIANCE.S FORECAST FORECAST.LINEAR SUMX2MY2 SUMX2PY2 SUMXMY2
  PROB NPV TEXTJOIN GCD LCM MULTINOMIAL IMSUM AVEDEV`.split(/\s+/));
/** …and those that read a one-column array as a list (MATCH's, LOOKUP's: a block of more columns they read otherwise). */
const ROW_VECTOR: Record<string, readonly number[]> = { MATCH: [1], LOOKUP: [1, 2] };
/** The library's arguments with long arrays as rows where that changes nothing but the time it takes (ROW_LIST). */
export function asRows<T>(name: string, plain: T[]): T[] {
  const list = ROW_LIST.has(name), vec = Object.hasOwn(ROW_VECTOR, name) ? ROW_VECTOR[name] : undefined;
  if (!list && !vec) return plain;
  return plain.map((a, i) => {
    if (!Array.isArray(a) || a.length < 2) return a;
    if (list) return [(a as unknown[][]).flat()] as T;
    return vec!.includes(i) && (a as unknown[][]).every((row) => row.length === 1) ? ([(a as unknown[][]).map((row) => row[0])] as T) : a;
  });
}
// What the library is given of a block (review round 9, class B). A block of cells is read only as far as its sheet
// holds anything, and an operator's answer holds runs past what it holds; either way the library gets what the whole
// block gives, never the part held as if it were all of it:
// - functions it answers the same for with blank places after a block's values (a black-box test in
//   test/office-sheet-tails.test.ts checks every one): the part held, blanks past it left out (LIB_HELD; TEXTJOIN
//   ignoring empty values);
// - functions that leave blank places out, as Microsoft's help articles say ("empty cells … are ignored"), where the
//   library counts them: a block's values with the blank places left out (LIB_SKIP: NPV),
//   pairs where either place isn't a number left out (LIB_PAIRS: a blank, text, TRUE or FALSE, as the help says);
// - the lookups (VLOOKUP, HLOOKUP, MATCH, LOOKUP): blank lines at the end of the block, the way it's searched, left
//   out (Excel's search never stops on one; the library's approximate search does), the other way its whole size;
// - every other: the block laid out in full (past 4,194,304 places, four whole columns, #NUM!).
const LIB_HELD = new Set(["AVEDEV", "GCD", "MULTINOMIAL"]);
const LIB_SKIP = new Set(["NPV", "IMSUM"]); // (IMSUM: Excel's =IMSUM(A1:A8) over blanks adds up the rest, round 16's oracle)
const LIB_PAIRS = new Set(["CORREL", "PEARSON", "RSQ", "SLOPE", "INTERCEPT", "STEYX", "COVAR", "COVARIANCE.P", "COVARIANCE.S", "FORECAST", "FORECAST.LINEAR", "SUMX2MY2", "SUMX2PY2", "SUMXMY2"]);
const manyOf = (a: Val) => isArr(a) || (isArea(a) && (a.r1 !== a.r2 || a.c1 !== a.c2));
/** A block without its blank rows at the end (down) or its blank columns at the end (across). */
function trimEnd(m: Arr, down: boolean): Arr {
  if (down) { let n = m.length; while (n > 0 && m[n - 1].every((x) => x === null)) n--; return n === m.length ? m : m.slice(0, n); }
  const w = m[0]?.length ?? 0;
  let n = w;
  while (n > 0 && m.every((row) => row[n - 1] === null)) n--;
  return n === w ? m : m.map((row) => row.slice(0, n));
}
/** A block made `h` rows by `w` columns: cut, or blanks added. */
const fit = (m: Arr, h: number, w: number): Arr => Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => m[r]?.[c] ?? null));
/** Two blocks of as many places read pair by pair over their whole size (what each holds and its runs past that, so an
 *  error past where the other one's sheet ends is still met): a pair where either isn't a number is left out, as
 *  Microsoft's help on CORREL, PEARSON, RSQ, SLOPE, INTERCEPT, STEYX, COVAR, COVARIANCE, FORECAST and the SUMX functions
 *  says ("text, logical values, or empty cells … are ignored"); a pair holding an error keeps it (the error is the
 *  answer). Past 4,194,304 pairs, #NUM!. */
function pairsOf(a: Val, b: Val, ctx: Ctx): [Item[], Item[]] | Error {
  const xs: Item[] = [], ys: Item[] = [], [ha, wa] = dimsOf(a), [hb, wb] = dimsOf(b);
  let big = false;
  const keep = (x: Item, y: Item, n = 1) => {
    if (isErr(x) || isErr(y)) { xs.push(x); ys.push(y); return; }
    if (typeof x !== "number" || typeof y !== "number") return;
    if (xs.length + n > 1 << 22) { big = true; return; }
    for (let i = 0; i < n; i++) { xs.push(x); ys.push(y); }
  };
  if (ha === hb && wa === wb) zip([block(a, ctx), block(b, ctx)], (_r, _c, [x, y]) => keep(x, y), (_q, [x, y], n) => keep(x, y, n));
  else {
    // laid out differently (a row and a column): read in order
    const fa = flat(a, ctx), fb = flat(b, ctx);
    for (let i = 0; i < Math.min(fa.length, fb.length); i++) keep(fa[i], fb[i]);
  }
  return big ? ERR.NUM : [xs, ys];
}
/** The sum of squared deviations from the mean (0: every value the same, or none). */
const spread = (xs: number[]) => { if (!xs.length) return 0; const m = sum(xs) / xs.length; let q = 0; for (const x of xs) q += (x - m) ** 2; return q; };
/** The pair functions' answers for too few pairs left (after text, TRUE, FALSE and blanks are), or no spread where they
 *  divide by one, as Microsoft's help article on each says: n pairs, the first list's spread and the second's (the
 *  known_x's of SLOPE, INTERCEPT, STEYX and FORECAST). The library's own answers there were #NUM! or #VALUE!. */
const TOO_FEW: Record<string, (n: number, sy: number, sx: number) => Error | undefined> = {
  CORREL: (n, sy, sx) => (n === 0 || sy === 0 || sx === 0 ? ERR.DIV0 : undefined),
  RSQ: (n, sy, sx) => (n < 2 || sy === 0 || sx === 0 ? ERR.DIV0 : undefined),
  // (none left: #DIV/0!, Excel's answer in round 16's oracle, though Microsoft's help says #N/A for empty ones)
  SLOPE: (n, _sy, sx) => (n === 0 || sx === 0 ? ERR.DIV0 : undefined),
  STEYX: (n, _sy, sx) => (n < 3 || sx === 0 ? ERR.DIV0 : undefined),
  FORECAST: (n, _sy, sx) => (n === 0 || sx === 0 ? ERR.DIV0 : undefined),
  COVAR: (n) => (n === 0 ? ERR.DIV0 : undefined),
  "COVARIANCE.S": (n) => (n < 2 ? ERR.DIV0 : undefined),
  SUMXMY2: (n) => (n === 0 ? ERR.DIV0 : undefined), // Excel's answer for no pairs (round 16's oracle; SUMX2MY2 and SUMX2PY2 untested)
};
TOO_FEW.PEARSON = TOO_FEW.CORREL; TOO_FEW.INTERCEPT = TOO_FEW.SLOPE; TOO_FEW["FORECAST.LINEAR"] = TOO_FEW.FORECAST; TOO_FEW["COVARIANCE.P"] = TOO_FEW.COVAR;
/** The arguments as the library gets them: every block an array (a single cell stays a cell), as listed above. */
function forLibrary(name: string, args: Val[], ctx: Ctx): Val[] | Error {
  const out: Val[] = args.slice(), done = new Set<number>();
  const pair = LIB_PAIRS.has(name) && Object.hasOwn(PAIRED, name) ? PAIRED[name] : undefined;
  const block2 = (a: Val) => isArr(a) || isArea(a); // (one cell is a block of one: COVARIANCE.S(A1,B1) has one pair)
  if (pair && block2(args[pair[0]]) && block2(args[pair[1]])) {
    const ps = pairsOf(args[pair[0]], args[pair[1]], ctx);
    if (isErr(ps)) return ps;
    const [xs, ys] = ps, few = Object.hasOwn(TOO_FEW, name) && !xs.some(isErr) && !ys.some(isErr) ? TOO_FEW[name](xs.length, spread(xs as number[]), spread(ys as number[])) : undefined;
    if (few) return few;
    out[pair[0]] = xs.map((x) => [x]); out[pair[1]] = ys.map((y) => [y]); done.add(pair[0]); done.add(pair[1]); // (columns: INTERCEPT reads no other; asRows makes rows of them for the rest)
  }
  const lookup = name === "VLOOKUP" || name === "HLOOKUP" ? 1 : name === "MATCH" ? 1 : -1;
  if (name === "LOOKUP" && manyOf(args[1])) {
    // the vector form (the array form is made one in WHOLE): blank places at the end of the vector left out, and the
    // results as many as it has left
    const [h, w] = dimsOf(args[1]), down = !(h === 1 && w > 1), m = laidOut(args[1], ctx, true);
    if (isErr(m)) return m;
    const v = trimEnd(m, down), n = down ? v.length : v[0]?.length ?? 0;
    out[1] = v; done.add(1);
    if (args[2] !== undefined && manyOf(args[2])) {
      const [rh, rw] = dimsOf(args[2]), across = rh === 1 && rw > 1;
      const g = n === 0 ? [] : laidOut(across ? sliceOf(args[2], 0, 0, 0, Math.min(rw, n) - 1) : sliceOf(args[2], 0, Math.min(rh, n) - 1, 0, 0), ctx);
      if (isErr(g)) return g;
      out[2] = g; done.add(2);
    }
  } else if (lookup >= 0 && manyOf(args[lookup])) {
    const [h, w] = dimsOf(args[lookup]), m = laidOut(args[lookup], ctx, true);
    if (isErr(m)) return m;
    if (name === "MATCH") out[1] = trimEnd(m, !(h === 1 && w > 1));
    else {
      // a table: blank lines at its end the way it's searched left out, the other way as far as the place asked for
      const k = toNum(isArea(args[2]) ? single(args[2], ctx) : ((args[2] ?? null) as Item)), at = isErr(k) ? 0 : Math.trunc(k), down = name === "VLOOKUP", t = trimEnd(m, down);
      out[1] = down ? fit(t, t.length, Math.max(t[0]?.length ?? 0, Math.min(w, at))) : fit(t, Math.max(t.length, Math.min(h, at)), t[0]?.length ?? 0);
    }
    done.add(lookup);
  }
  const ignoring = name === "TEXTJOIN" && args[1] !== undefined && toBool(isArea(args[1]) ? single(args[1], ctx) : (args[1] as Item)) === true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (done.has(i) || !manyOf(a)) continue;
    const skip = LIB_SKIP.has(name);
    const m = laidOut(a, ctx, skip || LIB_HELD.has(name) || (ignoring && i >= 2));
    if (isErr(m)) return m;
    out[i] = skip ? [m.flat().filter((x) => x !== null)] : m;
  }
  return out;
}
/** Part of a block or an array, inclusive, as the same kind of value. */
const sliceOf = (v: Val, r1: number, r2: number, c1: number, c2: number): Val => (isArea(v) ? { ...v, r1: v.r1 + r1, r2: v.r1 + r2, c1: v.c1 + c1, c2: v.c1 + c2 } : isArr(v) ? slice(v, r1, r2, c1, c2) : v);
/** The library's own function by Excel's name, where it's the library that works it out (for black-box tests of it). */
export const libFunction = (name: string) => (Object.hasOwn(NATIVE, name) ? undefined : LIB.get(name));
export const ROWS_FOR_LIBRARY = { list: [...ROW_LIST], vector: ROW_VECTOR };
export const BLANKS_FOR_LIBRARY = { held: [...LIB_HELD] };
(function walk(o: any, prefix: string, depth: number) {
  for (const k of Object.keys(o)) {
    if (!prefix && k === "utils") continue;
    const v = o[k], name = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "function") LIB.set(name, v);
    if (v && (typeof v === "object" || typeof v === "function") && depth < 3) walk(v, name, depth + 1);
  }
})(F, "", 0);
const ALIAS: Record<string, string> = {
  STDEV: "STDEV.S", VAR: "VAR.S", RANK: "RANK.EQ", MODE: "MODE.SNGL", PERCENTILE: "PERCENTILE.INC", QUARTILE: "QUARTILE.INC", PERCENTRANK: "PERCENTRANK.INC",
  POISSON: "POISSON.DIST", WEIBULL: "WEIBULL.DIST", CONFIDENCE: "CONFIDENCE.NORM", "FORECAST.LINEAR": "FORECAST", NORMSDIST: "NORM.S.DIST", "ERROR.TYPE": "ERROR.TYPE",
};
for (const [a, b] of Object.entries(ALIAS)) if (!LIB.has(a) && LIB.has(b)) LIB.set(a, LIB.get(b)!);
// formulajs also answers to spellings Excel doesn't have (STDEVS for STDEV.S, TDIST.RT…). A formula that works here
// and is #NAME? in Excel helps nobody, so only Excel's own names stay: the dotted ones and its older dotless ones.
const LEGACY = new Set("BETADIST BETAINV BINOMDIST CHIDIST CHIINV CHITEST EXPONDIST FDIST FINV FTEST GAMMADIST GAMMAINV HYPGEOMDIST LOGNORMDIST NEGBINOMDIST NORMDIST NORMINV NORMSDIST NORMSINV STDEVP VARP TDIST TINV TTEST ZTEST".split(" "));
for (const name of [...LIB.keys()]) {
  if (name.includes(".")) { if (/^(BINOMDIST|CHIDIST|CHIINV|FDIST|FINV|TDIST|TINV)\.|^ISO\.CEILING\./.test(name)) LIB.delete(name); else if (!LEGACY.has(name.replace(/\./g, ""))) LIB.delete(name.replace(/\./g, "")); }
}
// The library counts dates on the 1900 calendar. In a 1904 workbook every library function that takes a date gets its
// serials moved onto that calendar first (the places listed, a list of holidays too) and a date it gives back is moved
// back, so NETWORKDAYS, WORKDAY, YEARFRAC and the rest answer what Excel does there. Text dates need nothing: the
// library reads them as dates, not serials. (The date functions written here use the workbook's calendar already.)
const LIB_DATES: Record<string, { at: number[]; date?: 1 }> = {
  DATEDIF: { at: [0, 1] }, DAYS360: { at: [0, 1] }, WEEKNUM: { at: [0] }, ISOWEEKNUM: { at: [0] }, YEARFRAC: { at: [0, 1] },
  NETWORKDAYS: { at: [0, 1, 2] }, "NETWORKDAYS.INTL": { at: [0, 1, 3] }, WORKDAY: { at: [0, 2], date: 1 }, "WORKDAY.INTL": { at: [0, 3], date: 1 },
  ACCRINT: { at: [0, 1, 2] }, ACCRINTM: { at: [0, 1] }, COUPDAYBS: { at: [0, 1] }, COUPDAYS: { at: [0, 1] }, COUPDAYSNC: { at: [0, 1] }, COUPNCD: { at: [0, 1], date: 1 }, COUPNUM: { at: [0, 1] }, COUPPCD: { at: [0, 1], date: 1 },
  DISC: { at: [0, 1] }, DURATION: { at: [0, 1] }, MDURATION: { at: [0, 1] }, INTRATE: { at: [0, 1] }, PRICE: { at: [0, 1] }, PRICEDISC: { at: [0, 1] }, PRICEMAT: { at: [0, 1, 2] }, RECEIVED: { at: [0, 1] },
  TBILLEQ: { at: [0, 1] }, TBILLPRICE: { at: [0, 1] }, TBILLYIELD: { at: [0, 1] }, YIELD: { at: [0, 1] }, YIELDDISC: { at: [0, 1] }, YIELDMAT: { at: [0, 1, 2] },
  ODDFPRICE: { at: [0, 1, 2, 3] }, ODDFYIELD: { at: [0, 1, 2, 3] }, ODDLPRICE: { at: [0, 1, 2] }, ODDLYIELD: { at: [0, 1, 2] }, AMORDEGRC: { at: [1, 2] }, AMORLINC: { at: [1, 2] },
  XIRR: { at: [1] }, XNPV: { at: [2] },
};
const onto1900 = (a: unknown, off: number): unknown => (typeof a === "number" ? a + off : Array.isArray(a) ? a.map((row) => (Array.isArray(row) ? row.map((x) => (typeof x === "number" ? x + off : x)) : typeof row === "number" ? row + off : row)) : a);
// SUBTOTAL and AGGREGATE too: what they leave out changes when a filter or Hide does, with no cell changing
/** The database functions: a computed criterion reads, for each record, cells its formula only names for the first
 *  (its relative references moved down a record at a time), which no formula names. So they're worked out on every
 *  change, as OFFSET and INDIRECT are (VOLATILE), never left reading what a record's cell held before. */
export const DATABASE = new Set(["DAVERAGE", "DCOUNT", "DCOUNTA", "DGET", "DMAX", "DMIN", "DPRODUCT", "DSTDEV", "DSTDEVP", "DSUM", "DVAR", "DVARP"]);
export const VOLATILE = new Set(["TODAY", "NOW", "RAND", "RANDBETWEEN", "RANDARRAY", "OFFSET", "INDIRECT", "SUBTOTAL", "AGGREGATE"]);
const LAZY_NAMES = ["IF", "IFS", "IFERROR", "IFNA", "CHOOSE", "SWITCH", "LET", "LAMBDA", "MAP", "REDUCE", "SCAN", "BYROW", "BYCOL", "MAKEARRAY", "ISOMITTED"]; // the last nine: engine.ts
export const hasFunction = (name: string) => Object.hasOwn(NATIVE, name) || LIB.has(name) || LAZY_NAMES.includes(name);
/** Every function name a formula can use here. */
export const functionNames = (): string[] => [...new Set([...Object.keys(NATIVE), ...LIB.keys(), ...LAZY_NAMES])].sort();

function fromLib(v: any): Val {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? ERR.VALUE : serialOfDate(v);
  if (isErr(v)) return EXCEL.has(v.message) ? errOf(v.message) : ERR.VALUE;
  if (typeof v === "number") return Number.isNaN(v) ? ERR.NUM : Number.isFinite(v) ? v : ERR.DIV0;
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (v === null || v === undefined) return v === null ? null : ERR.VALUE;
  if (Array.isArray(v)) { const rows = (v.length && v.every(Array.isArray) ? v : [v]) as any[][]; return rows.map((row) => row.map((x) => { const y = fromLib(x); return isArr(y) || isArea(y) ? ERR.VALUE : y; })); }
  return ERR.VALUE;
}
/** Call a function with arguments that are already worked out. */
/** The most characters a text value holds (a cell's most): a longer one is #VALUE!, as Excel's REPT, CONCAT, TEXTJOIN
 *  and & answer (Microsoft's help articles on them). */
export const TEXT_MOST = 32_767;
export function call(name: string, args: Val[], ctx: Ctx, empty?: readonly number[]): Val {
  const v = callOnce(name, args, ctx, empty);
  return typeof v === "string" && v.length > TEXT_MOST ? ERR.VALUE : v;
}
function callOnce(name: string, args: Val[], ctx: Ctx, empty?: readonly number[]): Val {
  const native: Native | undefined = Object.hasOwn(NATIVE, name) ? NATIVE[name] : undefined, lib = native ? undefined : LIB.get(name);
  if (!native && !lib) return ERR.NAME;
  // values written but left empty (the formula's own, never a blank cell's value), before anything reads them: what
  // EMPTY_AS says one stands for; else an optional value of its own is left out (EXPAND({1},2,2,) pads with #N/A, as
  // left out does); else (a required value, a repeating one) it's an empty value, 0 or "" or FALSE (gate review)
  if (empty) {
    const as = Object.hasOwn(EMPTY_AS, name) ? EMPTY_AS[name] : undefined;
    args = args.slice();
    for (const i of empty) args[i] = as && Object.hasOwn(as, i) ? as[i] : optionalAt(name, i) ? (undefined as unknown as Val) : null;
    while (args.length && args[args.length - 1] === undefined) args.pop();
  }
  const groups = Object.hasOwn(LIFT, name) ? LIFT[name] : undefined;
  const kind = (i: number): Kind | undefined => groups?.find((g) => g.at === ONE || g.at.includes(i))?.cells;
  if (groups) {
    if (ctx.legacy && !ctx.inArray) args = args.map((a, i) => (kind(i) && isArea(a) && isMany(a) ? single(a, ctx) : a));
    else {
      // a block of cells where Excel's Analysis ToolPak wants one value is #VALUE!; N and T read its first cell; a place
      // that takes one value only gives #VALUE! for any block
      for (let i = 0; i < args.length; i++) {
        const a = args[i], k = kind(i);
        if (k === "one" && isMany(a)) return ERR.VALUE;
        if ((k === "arrays" || k === "first") && isArea(a) && isMany(a)) { if (k === "arrays") return ERR.VALUE; args = args.map((x, j) => (j === i ? ctx.at(a.sid, a.r1, a.c1) : x)); }
      }
    }
  }
  const whole = Object.hasOwn(WHOLE, name) ? WHOLE[name](args, ctx) : undefined;
  if (whole !== undefined && !isErr(whole as Val) && !isArr(whole as Val) && typeof whole === "object" && whole !== null && "args" in whole) args = whole.args;
  else if (whole !== undefined) return whole as Val;
  if (groups) {
    if (!(ctx.legacy && !ctx.inArray) && args.some((a, i) => kind(i) && kind(i) !== "one" && isMany(a))) {
      const gs = args.map((a, i) => (kind(i) && kind(i) !== "one" && isMany(a) ? block(a, ctx) : null)), lifted = gs.filter((g): g is Arr => !!g);
      return placewise(lifted, (vals) => { let k = 0; return single(call(name, args.map((a, i) => (gs[i] ? vals[k++] : a)), ctx), ctx); });
    }
  }
  // the Analysis ToolPak's functions take no TRUE or FALSE where they want a number or a date (#VALUE!, as in Excel)
  if (groups) for (let i = 0; i < args.length; i++) {
    if (kind(i) !== "arrays") continue;
    if (name === "ACCRINT" && i === 7) continue; // (its calc_method is TRUE or FALSE)
    const a = args[i], v = isArea(a) && a.r1 === a.r2 && a.c1 === a.c2 ? ctx.at(a.sid, a.r1, a.c1) : a;
    if (typeof v === "boolean") return ERR.VALUE;
  }
  // two lists read pair by pair (CORREL, SLOPE, SUMXMY2…): as many values in each, or #N/A
  const pair = Object.hasOwn(PAIRED, name) ? PAIRED[name] : undefined;
  if (pair && pair[0] < args.length && pair[1] < args.length) {
    const empty = (v: Val) => isArea(v) && !isMany(v) && ctx.at(v.sid, v.r1, v.c1) === null; // (a lone empty cell is #VALUE!)
    if (empty(args[pair[0]]) || empty(args[pair[1]])) return ERR.VALUE;
    if (count(args[pair[0]]) !== count(args[pair[1]])) return ERR.NA;
    // as many of each but laid out differently (a row and a column): read pair by pair, in order
    const shape = (v: Val) => dimsOf(v).join("x");
    if (shape(args[pair[0]]) !== shape(args[pair[1]])) args = args.map((a, i) => (i === pair[0] || i === pair[1] ? grid(a, ctx).flat().map((x) => [x]) : a));
  }
  try {
    if (!KEEP_ERRORS.has(name)) for (const a of args) { if (isErr(a)) return a; if (isArea(a) && a.r1 === a.r2 && a.c1 === a.c2) { const v = ctx.at(a.sid, a.r1, a.c1); if (isErr(v)) return v; } }
    if (native) return native(args, ctx);
    // MATCH 1 and -1, LOOKUP, VLOOKUP and HLOOKUP TRUE: Excel's own search, over the whole block (lookup-search.ts)
    const approx = Object.hasOwn(APPROX, name) ? APPROX[name](args, ctx) : undefined;
    if (approx !== undefined) return approx;
    // the library gets copies: some of its functions change the arrays they're given, and a block of cells is read
    // once and shared by every formula that reads it (INTERCEPT emptied D!A1:A3 for a LEN worked out after it)
    const copy = (m: Arr): Arr => m.map((row) => row.slice());
    const given = forLibrary(name, args, ctx);
    if (isErr(given)) return given;
    let plain = given.map((a) => (isArea(a) ? ctx.at(a.sid, a.r1, a.c1) : isArr(a) ? copy(a) : a));
    // text arguments take any value as its text, as Excel does (=CODE(1) is 49, =CLEAN(TRUE) is "TRUE", an empty cell is "")
    const txt = Object.hasOwn(TEXT_AT, name) ? TEXT_AT[name] : undefined;
    if (txt) plain = plain.map((a, i) => (txt !== ONE && !txt.includes(i) ? a : isArr(a) ? a.map((row) => row.map((x) => (isErr(x) ? x : toText(x)))) : isErr(a) ? a : toText(a as Item)));
    const cx = Object.hasOwn(COMPLEX_AT, name) ? COMPLEX_AT[name] : undefined;
    if (cx) plain = plain.map((a, i) => (cx.includes(i) && typeof a === "number" ? String(a) : a));
    if (!NO_SCAN.has(name) && !KEEP_ERRORS.has(name)) for (const a of plain) if (isArr(a)) for (const row of a) { const e = firstErr(row); if (e) return e; }
    const off = calendarOffset(), dd = off ? LIB_DATES[name] : undefined;
    const before = Object.hasOwn(BEFORE, name) ? BEFORE[name](plain) : undefined;
    if (before) return before;
    plain = asRows(name, plain);
    if (!dd) {
      const raw = lib!(...plain);
      if (INFINITE_NUM.has(name) && typeof raw === "number" && !Number.isFinite(raw)) return ERR.NUM;
      const out = fromLib(raw);
      return IM_TEXT.has(name) && typeof out === "string" ? imTidy(out) : out;
    }
    const raw = lib!(...plain.map((a, i) => (dd.at.includes(i) ? onto1900(a, off) : a)));
    // a date given back as a serial is moved back (one given back as a Date is read on the workbook's calendar already)
    return fromLib(dd.date && typeof raw === "number" ? raw - off : raw);
  } catch { return ERR.VALUE; }
}

// ── The ones that choose what to work out ────────────────
type Ev = (n: Node) => Val;
/** IFERROR / IFNA: the value, or the fallback where it's that kind of error (place by place over a block in a dynamic formula). */
function orElse(a: Node[], ev: Ev, ctx: Ctx, bad: (x: Item) => boolean): Val {
  const v = ev(a[0]);
  if (isMany(v) && (!ctx.legacy || ctx.inArray)) {
    const g = block(v, ctx);
    if (!g.some((row) => row.some(bad)) && !tailOf(g).some(([x]) => bad(x))) return v;
    const alt = a[1] ? block(ev(a[1]), ctx) : [[null]];
    return placewise([g, alt], ([x, y]) => (bad(x) ? y ?? 0 : x));
  }
  return bad(isArea(v) ? single(v, ctx) : (v as Item)) ? (a[1] ? ev(a[1]) : null) : v;
}
export const LAZY: Record<string, (args: Node[], ev: Ev, ctx: Ctx) => Val> = {
  IF: (a, ev, ctx) => {
    if (a.length < 2 || a.length > 3) return ERR.VALUE;
    const test = ev(a[0]);
    if (isMany(test) && (!ctx.legacy || ctx.inArray)) { // a block of tests: an answer for each place (Excel 365's =IF(B2:B5>10,"big","small"))
      const g = block(test, ctx), yes = block(ev(a[1]), ctx), no = a[2] ? block(ev(a[2]), ctx) : [[false]];
      return placewise([g, yes, no], ([t, y, n]) => { const b = isErr(t) ? t : toBool(t); return isErr(b) ? b : b ? y ?? 0 : n ?? 0; });
    }
    const t = toBool(single(test, ctx));
    if (isErr(t)) return t;
    return t ? ev(a[1]) : a[2] ? ev(a[2]) : false;
  },
  IFS: (a, ev, ctx) => {
    const tests: Val[] = [];
    for (let i = 0; i + 1 < a.length; i += 2) tests.push(ev(a[i]));
    if (tests.some(isMany) && (!ctx.legacy || ctx.inArray)) { // a block among the tests: an answer for each place, every part laid over the biggest
      const ts = tests.map((t) => block(t, ctx)), vs: Arr[] = [];
      for (let i = 1; i < a.length; i += 2) vs.push(block(ev(a[i]), ctx));
      return placewise([...ts, ...vs], (vals) => {
        for (let k = 0; k < ts.length; k++) { const t0 = vals[k], t = isErr(t0) ? t0 : toBool(t0); if (isErr(t)) return t; if (t) return vals[ts.length + k] ?? 0; }
        return ERR.NA;
      });
    }
    for (let i = 0; i + 1 < a.length; i += 2) { const t = toBool(single(tests[i / 2], ctx)); if (isErr(t)) return t; if (t) return ev(a[i + 1]); }
    return ERR.NA;
  },
  IFERROR: (a, ev, ctx) => orElse(a, ev, ctx, isErr),
  IFNA: (a, ev, ctx) => orElse(a, ev, ctx, (x) => x === ERR.NA),
  CHOOSE: (a, ev, ctx) => {
    const first = ev(a[0]);
    if (isMany(first) && (!ctx.legacy || ctx.inArray)) { // a block of choices: one for each place, laid over the biggest of them and the values chosen
      const idx = block(first, ctx), got = new Map<number, Arr>();
      // (every choice the block asks for, what lies past what it holds too: review round 9)
      for (const x of [...idx.flat(), ...tailOf(idx).map(([v]) => v)]) { const n = toNum(x); if (!isErr(n)) { const k = Math.trunc(n); if (k >= 1 && k < a.length && !got.has(k)) got.set(k, block(ev(a[k]), ctx)); } }
      const ks = [...got.keys()];
      return placewise([idx, ...ks.map((k) => got.get(k)!)], (vals) => {
        const n = toNum(vals[0]);
        if (isErr(n)) return n;
        const k = Math.trunc(n);
        return k < 1 || k >= a.length ? ERR.VALUE : vals[1 + ks.indexOf(k)] ?? 0;
      });
    }
    const n = toNum(single(first, ctx));
    return isErr(n) ? n : Math.trunc(n) < 1 || Math.trunc(n) >= a.length ? ERR.VALUE : ev(a[Math.trunc(n)]);
  },
  SWITCH: (a, ev, ctx) => {
    const first = ev(a[0]), lifting = !ctx.legacy || ctx.inArray;
    // a block of values, or of values to match: an answer for each place
    if (lifting && (isMany(first) || a.slice(1).some((n, i) => i % 2 === 0 && i + 2 < a.length && isMany(ev(n))))) {
      const keys: Arr[] = [], vals: Arr[] = [];
      let i = 1;
      for (; i + 1 < a.length; i += 2) { keys.push(block(ev(a[i]), ctx)); vals.push(block(ev(a[i + 1]), ctx)); }
      const other = i < a.length ? block(ev(a[i]), ctx) : null, vg = block(first, ctx), n = keys.length;
      return placewise([vg, ...keys, ...vals, ...(other ? [other] : [])], (xs) => {
        const v = xs[0];
        if (isErr(v)) return v;
        for (let k = 0; k < n; k++) { const key = xs[1 + k]; if (rank(key) === rank(v) && compare(key, v) === 0) return xs[1 + n + k] ?? 0; }
        return other ? xs[1 + 2 * n] ?? 0 : ERR.NA;
      });
    }
    const v = single(first, ctx);
    if (isErr(v)) return v;
    let i = 1;
    for (; i + 1 < a.length; i += 2) { const k = single(ev(a[i]), ctx); if (rank(k) === rank(v) && compare(k, v) === 0) return ev(a[i + 1]); }
    return i < a.length ? ev(a[i]) : ERR.NA;
  },
};
