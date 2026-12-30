// The Analysis ToolPak's money functions on Excel's calendar: day counts by basis, coupon dates, bonds (whole, odd
// first and odd last periods), discounted and at-maturity securities, accrued interest and the French depreciation
// methods. Pure numbers on serial dates: the spreadsheet glue (arguments, errors) is in functions.ts.
//
// What each function means is Microsoft's help article for it (PRICE, YIELD, ODDFPRICE, ACCRINT, AMORDEGRC…). Where the
// article leaves a choice open, the choice is the one Excel's own answers show, read off the function oracle
// (test/office-sheet-fn-oracle.ts, the "money: …" cases): which DAYS360 a basis means, how a coupon date steps over a
// month end, how long a "normal" period is on an actual-day basis, and the like. Each such rule says so where it's made.
import { calendarOffset, dateSerial, serialParts } from "./format.ts";

// ── Excel's day 0, on the true calendar ──────────────────
/** A date's day on Excel's 1900 count (day 0 = 0 January 1900), whatever the workbook's calendar: the early-date rules
 *  below are about that day, not about the workbook's numbering (a 1904 workbook's serial 0 is 1 January 1904, four
 *  years after it). The one guard every early-date rule goes through. */
export const dayOn1900 = (serial: number) => serial + calendarOffset();
/** Whether a date falls on or before Excel's day 0 (a coupon schedule reaching back there: COUPNUM, the bonds and the
 *  odd periods are #NUM!), or strictly before it (ACCRINT's schedule: 0). */
export const atOrBeforeDay0 = (serial: number) => dayOn1900(serial) <= 0;
export const beforeDay0 = (serial: number) => dayOn1900(serial) < 0;

// ── Days ─────────────────────────────────────────────────
/** A serial's year, month and day (day 0 is the last of December 1899, as Excel counts it). */
const ymdOf = (n: number): [number, number, number] => { const p = serialParts(Math.floor(n)); return p.days === 0 ? [1899, 12, 31] : [p.y, p.m, p.d]; };
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 || y === 1900;
/** DAYS360: the US method (a start on the 31st is the 30th; an end on the 31st is the 1st of the next month unless the
 *  start was the 30th or 31st), or the European one (every 31st is the 30th). */
export function days360(a: number, b: number, eu: boolean): number {
  let [y1, m1, d1] = ymdOf(a), [y2, m2, d2] = ymdOf(b);
  if (eu) { if (d1 === 31) d1 = 30; if (d2 === 31) d2 = 30; }
  else {
    if (d1 === daysIn(y1, m1)) d1 = 30;
    if (d2 === 31 && d2 === daysIn(y2, m2)) { if (d1 < 30) { d2 = 1; m2 += 1; if (m2 > 12) { m2 = 1; y2 += 1; } } else d2 = 30; }
  }
  return (y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1);
}
/** 30/360 US (NASD), YEARFRAC's basis 0 and the money functions': the last day of February counts as the 30th. */
export function days360nasd(a: number, b: number): number {
  let [y1, m1, d1] = ymdOf(a), [y2, m2, d2] = ymdOf(b);
  const lastFeb = (y: number, m: number, d: number) => m === 2 && d === daysIn(y, 2);
  if (lastFeb(y1, m1, d1) && lastFeb(y2, m2, d2)) d2 = 30;
  if (lastFeb(y1, m1, d1)) d1 = 30;
  if (d2 === 31 && d1 >= 30) d2 = 30;
  if (d1 === 31) d1 = 30;
  return (y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1);
}
/** The days from a to b on a basis: 0 30/360 US (NASD), 4 30/360 European, 1–3 actual days. */
export const dayCount = (a: number, b: number, basis: number) => (basis === 0 ? days360nasd(a, b) : basis === 4 ? days360(a, b, true) : b - a);
/** The days in a year on a basis that has a fixed one (360, or 365 for actual/365). */
const yearDays = (basis: number) => (basis === 3 ? 365 : 360);
/** YEARFRAC: the years from a to b on a basis (actual/actual: by the years it spans, as Excel averages them). */
export function yearFrac(a0: number, b0: number, basis: number): number {
  const a = Math.floor(Math.min(a0, b0)), b = Math.floor(Math.max(a0, b0));
  if (basis === 0) return days360nasd(a, b) / 360;
  if (basis === 2) return (b - a) / 360;
  if (basis === 3) return (b - a) / 365;
  if (basis === 4) return days360(a, b, true) / 360;
  // (day 0 is 0 January 1900 here, and the years' lengths are the calendar's: 1900 has 365 days, as Excel's DISC
  // from day 0 shows)
  const ymd = (n: number) => { const p = serialParts(n); return p.days === 0 ? [1900, 1, 0] : [p.y, p.m, p.d]; }, greg = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const [y1, m1, d1] = ymd(a), [y2] = ymd(b);
  if (y1 === y2) return (b - a) / (leap(y1) ? 366 : 365);
  if (b <= dateSerial(y1 + 1, m1, d1)) { // within a year: 366 if a 29 February falls inside it
    const has = [y1, y2].some((y) => { if (!leap(y)) return false; const f = dateSerial(y, 2, 29); return f >= a && f <= b; });
    return (b - a) / (has ? 366 : 365);
  }
  let days = 0;
  for (let y = y1; y <= y2; y++) days += greg(y) ? 366 : 365;
  return (b - a) / (days / (y2 - y1 + 1));
}

// ── Coupon dates ─────────────────────────────────────────
const monthEnd = (n: number) => { const [y, m, d] = ymdOf(n); return d === daysIn(y, m); };
/** k months on from a date (EDATE: the same day, or the month's last when it's shorter); with eom, the month's last. */
export function addMonths(n: number, k: number, eom = false): number {
  const [y, m, d] = ymdOf(n), t = m - 1 + k, ty = y + Math.floor(t / 12), tm = (((t % 12) + 12) % 12) + 1, last = daysIn(ty, tm);
  return dateSerial(ty, tm, eom ? last : Math.min(d, last));
}
/** A bond's coupon dates around settlement: the one at or before it, the next, and how many there are from the next
 *  to maturity. They step back from maturity whole periods at a time, each the month's last day when maturity is. */
export function coupons(settle: number, mat: number, freq: number): { pcd: number; ncd: number; num: number } {
  const m = 12 / freq, eom = monthEnd(mat), [ys, ms] = ymdOf(settle), [ym, mm] = ymdOf(mat);
  let k = Math.max(0, Math.floor(((ym - ys) * 12 + (mm - ms)) / m) - 1);
  while (addMonths(mat, -k * m, eom) > settle) k++;
  while (k > 1 && addMonths(mat, -(k - 1) * m, eom) <= settle) k--;
  return { pcd: addMonths(mat, -k * m, eom), ncd: addMonths(mat, -(k - 1) * m, eom), num: k };
}
/** COUPDAYS: the days in the coupon period holding settlement (actual on basis 1, else the year's share). */
export const coupDays = (c: { pcd: number; ncd: number }, freq: number, basis: number) => (basis === 1 ? c.ncd - c.pcd : yearDays(basis) / freq);
/** COUPDAYBS: from the period's start to settlement. */
export const coupDayBs = (c: { pcd: number }, settle: number, basis: number) => dayCount(c.pcd, settle, basis);
/** COUPDAYSNC: from settlement to the next coupon (on 30/360 the period's days less those gone, as Excel has it). */
export const coupDaysNc = (c: { pcd: number; ncd: number }, settle: number, freq: number, basis: number) =>
  basis === 0 || basis === 4 ? coupDays(c, freq, basis) - coupDayBs(c, settle, basis) : c.ncd - settle;

// ── Solving for a yield ──────────────────────────────────
/** The y where a decreasing price(y) comes to `target`: Newton's method from `guess`, bisection when it strays. */
function solveYield(price: (y: number) => number, target: number, guess: number, lowest: number): number {
  let lo = lowest, hi = Math.max(guess, 0.1) * 2 + 1;
  for (let k = 0; k < 200 && price(hi) > target; k++) hi = hi * 2 + 1;
  if (!(price(hi) <= target) || !(price(lo + 1e-12) >= target)) return NaN;
  let y = Math.min(Math.max(guess, lo + 1e-9), hi);
  for (let i = 0; i < 300; i++) {
    const f = price(y) - target;
    if (f === 0) return y;
    if (f > 0) lo = y; else hi = y;
    const h = Math.max(1e-7, Math.abs(y) * 1e-7), d = (price(y + h) - price(y - h)) / (2 * h);
    let next = y - f / d;
    if (!(next > lo && next < hi) || !Number.isFinite(next)) next = lo + (hi - lo) / 2;
    if (Math.abs(next - y) <= 1e-15 * Math.max(1, Math.abs(y))) return next;
    y = next;
  }
  return y;
}

// ── Bonds ────────────────────────────────────────────────
/** PRICE: a bond's price per 100 at a yield (Microsoft's formula; one period left, the simple-interest one). The days to
 *  the next coupon are the period's days less those gone, on every basis (Excel's answers; COUPDAYSNC counts actual
 *  days on bases 2 and 3). */
export function price(settle: number, mat: number, rate: number, yld: number, red: number, freq: number, basis: number): number {
  const c = coupons(settle, mat, freq), E = coupDays(c, freq, basis), A = coupDayBs(c, settle, basis), DSC = E - A, N = c.num, cpn = (100 * rate) / freq;
  if (N <= 1) return (red + cpn) / (1 + (DSC / E) * (yld / freq)) - cpn * (A / E);
  const v = 1 + yld / freq, w = DSC / E;
  let p = red / Math.pow(v, N - 1 + w);
  for (let k = 1; k <= N; k++) p += cpn / Math.pow(v, k - 1 + w);
  return p - cpn * (A / E);
}
/** YIELD: the yield that prices the bond at pr (closed form inside the last period, else solved). */
export function yieldOf(settle: number, mat: number, rate: number, pr: number, red: number, freq: number, basis: number): number {
  const c = coupons(settle, mat, freq);
  if (c.num <= 1) { // (the period's actual days on bases 1, 2 and 3 alike here: Excel's answers)
    const E = basis === 0 || basis === 4 ? 360 / freq : c.ncd - c.pcd, A = coupDayBs(c, settle, basis), DSR = E - A, acc = (A / E) * (rate / freq);
    return ((red / 100 + rate / freq - (pr / 100 + acc)) / (pr / 100 + acc)) * ((freq * E) / DSR);
  }
  return solveYield((y) => price(settle, mat, rate, y, red, freq, basis), pr, rate || 0.05, -freq + 1e-9);
}
/** DURATION: Macaulay's, in years: each payment's time weighted by its present value. */
export function duration(settle: number, mat: number, cpnRate: number, yld: number, freq: number, basis: number): number {
  const c = coupons(settle, mat, freq), E = coupDays(c, freq, basis), DSC = E - coupDayBs(c, settle, basis), N = c.num, cpn = (100 * cpnRate) / freq, v = 1 + yld / freq, w = DSC / E;
  let num = 0, den = 0;
  for (let k = 1; k <= N; k++) { const t = k - 1 + w, pv = (cpn + (k === N ? 100 : 0)) / Math.pow(v, t); num += t * pv; den += pv; }
  return num / den / freq;
}

// ── Odd periods ──────────────────────────────────────────
/** ODDLPRICE / ODDLYIELD's sums over the odd last period's quasi-coupon periods (Microsoft's ΣDC/NL, ΣDSC/NL, ΣA/NL).
 *  Read off Excel's answers: the periods step on from the last coupon (EDATE), a period's normal length runs from its
 *  start one period on (so 30 June to 30 December, 183 days, after a 31 December coupon), on an actual-day basis (1, 2
 *  and 3 alike) in actual days, on 30/360 360/frequency; the last period's days run to maturity. */
function oddLast(settle: number, mat: number, last: number, freq: number, basis: number): { dc: number; dsc: number; a: number } {
  const m = 12 / freq, fixed = basis === 0 || basis === 4;
  let nc = 1;
  while (addMonths(last, nc * m) < mat) nc++;
  let dc = 0, dsc = 0, a = 0;
  for (let i = 1; i <= nc; i++) {
    const start = addMonths(last, (i - 1) * m), end = Math.min(addMonths(last, i * m), mat), normalEnd = addMonths(start, m), NL = fixed ? 360 / freq : normalEnd - start;
    dc += dayCount(start, end, basis) / NL;
    if (settle > start) a += dayCount(start, Math.min(settle, end), basis) / NL;
    const dEnd = Math.min(normalEnd, mat);
    if (settle < dEnd) dsc += dayCount(Math.max(settle, start), dEnd, basis) / NL;
  }
  return { dc, dsc, a };
}
export function oddLPrice(settle: number, mat: number, last: number, rate: number, yld: number, red: number, freq: number, basis: number): number {
  const s = oddLast(settle, mat, last, freq, basis), cpn = (100 * rate) / freq;
  return (red + s.dc * cpn) / (1 + s.dsc * (yld / freq)) - s.a * cpn;
}
export function oddLYield(settle: number, mat: number, last: number, rate: number, pr: number, red: number, freq: number, basis: number): number {
  const s = oddLast(settle, mat, last, freq, basis), cpn = (100 * rate) / freq, paid = pr + s.a * cpn;
  return ((red + s.dc * cpn - paid) / paid) * (freq / s.dsc);
}
/** ODDFPRICE: a bond whose first period is odd. Its quasi-coupon dates are the maturity's schedule carried back from
 *  the first coupon; a short first period is Microsoft's first formula. A long one (more than a period) is its second,
 *  with what Excel's answers show on 30/360: the days of the period holding the issue counted from that period's start
 *  (its length less the days before the issue), and the whole periods from settlement to the first coupon counted as
 *  its calendar months over the period's, rounded up (so a settlement month part-way through a period counts it
 *  whole, besides DSC/E). (On the actual-day bases Excel's long first period follows neither the help nor this; see
 *  the oracle's known list.) */
export function oddFPrice(settle: number, mat: number, issue: number, first: number, rate: number, yld: number, red: number, freq: number, basis: number): number {
  const m = 12 / freq, eom = monthEnd(mat);
  let kf = 0;
  while (addMonths(mat, -kf * m, eom) > first) kf++;
  if (addMonths(mat, -kf * m, eom) !== first) return NaN; // (the first coupon isn't on maturity's schedule)
  const q = (j: number) => addMonths(mat, -(kf + j) * m, eom); // q(0) is the first coupon, q(1) the quasi date before
  const NLof = (s: number, e: number) => (basis === 1 ? e - s : yearDays(basis) / freq);
  const cpn = (100 * rate) / freq, v = 1 + yld / freq, N = kf;
  let nc = 1;
  while (q(nc) > issue) nc++;
  if (nc === 1) {
    const E = NLof(q(1), first), DFC = dayCount(issue, first, basis), A = dayCount(issue, settle, basis), w = (DFC - A) / E;
    let p = red / Math.pow(v, N + w) + (cpn * (DFC / E)) / Math.pow(v, w);
    for (let k = 1; k <= N; k++) p += cpn / Math.pow(v, k + w);
    return p - cpn * (A / E);
  }
  let dc = 0, a = 0, w = 0;
  for (let i = nc; i >= 1; i--) { // oldest first
    const s = q(i), e = q(i - 1), NL = NLof(s, e), from = i === nc ? issue : s, days = i === nc ? NL - dayCount(s, issue, basis) : NL;
    dc += days / NL;
    if (settle >= e) a += days / NL;
    else if (settle > s) { const got = dayCount(from, settle, basis); a += got / NL; w = (i === nc ? days - got : NL - got) / NL; }
  }
  // the whole periods to the first coupon as Excel counts them: its calendar months over the period's, rounded up
  const [ys, ms] = ymdOf(settle), [yf, mf] = ymdOf(first), t0 = Math.ceil(((yf - ys) * 12 + (mf - ms)) / m) + w;
  let p = red / Math.pow(v, N + t0) + (cpn * dc) / Math.pow(v, t0);
  for (let k = 1; k <= N; k++) p += cpn / Math.pow(v, k + t0);
  return p - cpn * a;
}
export const oddFYield = (settle: number, mat: number, issue: number, first: number, rate: number, pr: number, red: number, freq: number, basis: number): number =>
  solveYield((y) => oddFPrice(settle, mat, issue, first, rate, y, red, freq, basis), pr, rate || 0.05, -freq + 1e-9);

// ── Accrued interest ─────────────────────────────────────
/** ACCRINT on par 1 at rate 1 (the caller multiplies): from issue (calc TRUE) to settlement, or (FALSE) from the date
 *  Excel starts from: the issue date stepped on whole periods to the last one at or before the first interest date,
 *  less one period (never before the issue). On 30/360 the days over 360; otherwise (calc TRUE) the quasi-coupon
 *  periods of the first interest date's schedule, each whole one before settlement as 1 and a partial one by its days:
 *  over the period's normal length (360 or 365 over the frequency) on bases 2 and 3; on actual/actual over its own
 *  length before the first interest date and the length of the period ending on it after (FALSE: all the days over
 *  that length, or over the year's on bases 2 and 3), as Excel's answers show. */
export function accrint(issue: number, first: number, settle: number, freq: number, basis: number, calc: boolean): number {
  const m = 12 / freq, eomF = monthEnd(first);
  // (the first interest date's schedule carried back before the issue: a date there before day 0 makes Excel's answer 0)
  if (issue < first) { let k = 0; while (addMonths(first, -k * m, eomF) > issue) k++; if (beforeDay0(addMonths(first, -k * m, eomF))) return 0; }
  let start = issue;
  if (!calc) {
    let k = 0;
    while (addMonths(issue, (k + 1) * m, monthEnd(issue)) <= first) k++;
    while (k > -2000 && addMonths(issue, k * m, monthEnd(issue)) > first) k--;
    start = Math.max(issue, addMonths(issue, (k - 1) * m, monthEnd(issue)));
  }
  if (basis !== 1 && (basis === 0 || basis === 4 || !calc)) return dayCount(start, settle, basis) / yearDays(basis);
  const eom = monthEnd(first), q = (k: number) => addMonths(first, k * m, eom), lastLen = first - q(-1), fixedNL = basis === 1 ? 0 : yearDays(basis) / freq;
  if (!calc) return (settle - start) / lastLen / freq;
  // the quasi period holding the issue: q(j) ≤ issue < q(j + 1)
  let j = 0;
  while (q(j) > issue) j--;
  while (q(j + 1) <= issue) j++;
  let sum = 0;
  for (let k = j; q(k) < settle; k++) {
    const s = q(k), e = q(k + 1), from = Math.max(s, issue), to = Math.min(e, settle);
    if (from === s && e < settle) sum += 1; // (a period ending on settlement is counted by its days, as Excel has it)
    else sum += (to - from) / (fixedNL || (issue >= first || e <= first ? e - s : lastLen));
  }
  return sum / freq;
}

// ── At maturity and discounted ───────────────────────────
/** PRICEMAT / YIELDMAT's year: 360 or 365 by basis, and on actual/actual the settlement year's days (Excel's answers). */
export const matYear = (settle: number, basis: number) => (basis === 1 ? (leap(ymdOf(settle)[0]) ? 366 : 365) : yearDays(basis));
export function priceMat(settle: number, mat: number, issue: number, rate: number, yld: number, basis: number): number {
  const B = matYear(settle, basis), DIM = dayCount(issue, mat, basis), DSM = dayCount(settle, mat, basis), A = dayCount(issue, settle, basis);
  return (100 + (DIM / B) * rate * 100) / (1 + (DSM / B) * yld) - (A / B) * rate * 100;
}
export function yieldMat(settle: number, mat: number, issue: number, rate: number, pr: number, basis: number): number {
  const B = matYear(settle, basis), DIM = dayCount(issue, mat, basis), DSM = dayCount(settle, mat, basis), A = dayCount(issue, settle, basis), paid = pr / 100 + (A / B) * rate;
  return ((1 + (DIM / B) * rate - paid) / paid) * (B / DSM);
}

// ── French depreciation ──────────────────────────────────
/** AMORLINC: straight line, the first period prorated by YEARFRAC from purchase to its end (never past cost less
 *  salvage), the last what's left. */
export function amorLinc(cost: number, bought: number, firstEnd: number, salvage: number, period: number, rate: number, basis: number): number {
  const one = cost * rate, total = cost - salvage, p0 = Math.min(total, yearFrac(bought, firstEnd, basis) * rate * cost), whole = Math.floor((total - p0) / one), per = Math.trunc(period);
  if (per === 0) return p0;
  if (per <= whole) return one;
  if (per === whole + 1) return total - one * whole - p0;
  return 0;
}
/** AMORDEGRC: declining balance at the rate times a coefficient by the asset's life (1/rate: up to 4 years 1.5, up to
 *  6 years 2, over that 2.5). Period 0 is prorated and rounded; each later one is that rate of the book value, which
 *  keeps the unrounded amounts, rounded only as the answer. The period two before the life's end (⌈life⌉ − 2) takes
 *  half of what's left, the next the rest, and those after none; and once the book value is down to the salvage value
 *  the periods after take none (Excel's answers). Undefined (#NUM!) for a life of 2 years or less. */
export function amorDegrc(cost: number, bought: number, firstEnd: number, salvage: number, period: number, rate: number, basis: number): number {
  const life = 1 / rate, coeff = life <= 4 ? 1.5 : life <= 6 ? 2 : 2.5, r = rate * coeff, per = Math.trunc(period), half = Math.ceil(life) - 2;
  if (half < 1) return NaN;
  const p0 = Math.round(yearFrac(bought, firstEnd, basis) * r * cost);
  if (per === 0) return p0;
  let left = cost - p0;
  for (let p = 1; p <= per; p++) {
    if (left - salvage <= 0 || p > half + 1) return 0;
    const n = p === half ? left * 0.5 : p === half + 1 ? left : r * left;
    if (p === per) return Math.round(n);
    left -= n;
  }
  return 0;
}
