// The probability distributions Excel's statistics functions are built on, worked out to double precision: the
// log-gamma function, the regularized incomplete gamma and beta functions, the normal distribution, and each
// distribution's density, cumulative probability and inverse. Pure numbers: no spreadsheet types here.
//
// What each function means is Microsoft's help article for it (NORM.DIST, T.DIST, F.DIST, CHISQ.DIST, BETA.DIST,
// GAMMA.DIST, BINOM.DIST…). How it's worked out is standard numerical analysis, aimed at 15 significant digits:
//  · ln Γ: a Taylor series about 1 and 2 (where ln Γ is 0, so its digits are relative ones), the recurrence below 10 and
//    Stirling's series above; ζ(k) for the series from the Euler–Maclaurin formula.
//  · the incomplete gamma and beta functions: their power series and continued fractions (Lentz's method), with the
//    factor in front (x^a·e^−x/Γ(a), x^a·y^b/B(a,b)) in the saddle-point form of C. Loader's "Fast and Accurate
//    Computation of Binomial Probabilities" (2000) for large parameters, so it keeps its digits there too.
//  · the normal's tail with e^(−z²/2) from z² split exactly in two (Dekker), so a tail of 1e−300 keeps its digits.
//  · inverses: Brent's method on whichever tail is the smaller (1 − p is exact for p ≥ ½), then bisection to the
//    neighbouring doubles.

const LN_SQRT_2PI = 0.91893853320467274178; // ln √(2π)
const SQRT_2PI = 2.5066282746310005024; // √(2π)
const EULER = 0.57721566490153286061; // γ
const EPS = 2.220446049250313e-16, TINY = 1e-300, MAX_ITER = 1_000_000;

// ── ln Γ ─────────────────────────────────────────────────
/** ζ(s) for s ≥ 2 (the Euler–Maclaurin formula at N = 12, to the 16th Bernoulli number). */
function zeta(s: number): number {
  const N = 12, B = [1 / 6, -1 / 30, 1 / 42, -1 / 30, 5 / 66, -691 / 2730, 7 / 6, -3617 / 510];
  let sum = 0;
  for (let n = N - 1; n >= 1; n--) sum += Math.pow(n, -s);
  sum += Math.pow(N, 1 - s) / (s - 1) + Math.pow(N, -s) / 2;
  let fact = 1, rising = s;
  for (let j = 1; j <= B.length; j++) {
    fact *= (2 * j - 1) * (2 * j);
    sum += (B[j - 1] / fact) * rising * Math.pow(N, -s - 2 * j + 1);
    rising *= (s + 2 * j - 1) * (s + 2 * j);
  }
  return sum;
}
/** ln Γ(1 + z) = −γz + Σ (−1)^k ζ(k) z^k / k, for |z| ≤ ½: its coefficients from k = 2. */
const LNG1P: number[] = [];
for (let k = 2; k <= 58; k++) LNG1P.push(((k % 2 ? -1 : 1) * zeta(k)) / k);
function lnGamma1p(z: number): number {
  let s = 0;
  for (let i = LNG1P.length - 1; i >= 0; i--) s = s * z + LNG1P[i];
  return z * (-EULER + z * s);
}
const FACT: number[] = [1];
for (let i = 1; i <= 170; i++) FACT.push(FACT[i - 1] * i);
/** ln Γ(x) for x > 0 (NaN otherwise). */
export function lnGamma(x: number): number {
  if (!(x > 0)) return NaN;
  if (x === Infinity) return Infinity;
  if (x < 0.5) return -Math.log(Math.sin(Math.PI * x) / Math.PI) - lnGamma1p(-x); // Γ(x)Γ(1−x) = π / sin πx, and Γ(1−x) = Γ(1 + (−x))
  if (x < 1.5) return lnGamma1p(x - 1);
  if (x < 2.5) return lnGamma1p(x - 2) + Math.log1p(x - 2);
  if (Number.isInteger(x) && x <= 171) return Math.log(FACT[x - 1]);
  if (x < 10) { // down to [1.5, 2.5): Γ(x) = (x−1)(x−2)…Γ(z)
    let z = x, prod = 1;
    while (z >= 2.5) { z -= 1; prod *= z; }
    return lnGamma(z) + Math.log(prod);
  }
  return (x - 0.5) * Math.log(x) - x + LN_SQRT_2PI + stirling(x);
}
/** Stirling's series, ln Γ(x) − ((x − ½) ln x − x + ln √(2π)), for x ≥ 10. */
function stirling(x: number): number {
  const r = 1 / x, r2 = r * r;
  return r * (1 / 12 - r2 * (1 / 360 - r2 * (1 / 1260 - r2 * (1 / 1680 - r2 * (1 / 1188 - r2 * (691 / 360360 - r2 / 156))))));
}
/** sin(πx), reduced exactly first so a large x or one near a whole number keeps its digits. */
function sinPi(x: number): number {
  let r = x % 2;
  if (r < -1) r += 2; else if (r > 1) r -= 2;
  if (r > 0.5) r = 1 - r; else if (r < -0.5) r = -1 - r;
  return Math.sin(Math.PI * r);
}
/** Γ(x): whole numbers exactly, about 1 and 2 from the series, the recurrence below 10 and Stirling's series above
 *  (√(2π)·x^(x−½)·e^−x, the power taken in two halves so it doesn't overflow before e^−x), reflected below ½. NaN at
 *  0 and the negative whole numbers, ∞ past what a double holds. */
export function gamma(x: number): number {
  if (Number.isNaN(x) || (x <= 0 && Number.isInteger(x))) return NaN;
  if (x > 171.62434) return Infinity;
  if (Number.isInteger(x)) return FACT[x - 1];
  if (x < 0.5) return Math.PI / (sinPi(x) * gamma(1 - x));
  if (x < 1.5) return Math.exp(lnGamma1p(x - 1));
  if (x < 2.5) return (x - 1) * Math.exp(lnGamma1p(x - 2));
  if (x < 10) { let z = x, prod = 1; while (z >= 2.5) { z -= 1; prod *= z; } return prod * gamma(z); }
  const half = Math.pow(x, (x - 0.5) / 2);
  return half * Math.exp(-x) * half * SQRT_2PI * Math.exp(stirling(x));
}
/** (1 − s)^m with every digit of 1 − s: the power of its double, corrected by what rounding 1 − s lost. */
export function pow1m(s: number, m: number): number {
  const q = 1 - s, lost = 1 - q - s; // (exact: Sterbenz)
  return lost === 0 ? Math.pow(q, m) : Math.pow(q, m) * Math.exp(m * Math.log1p(lost / q));
}

// ── Loader's saddle-point pieces ─────────────────────────
/** ln(n!) − ln(√(2πn)·(n/e)^n), Stirling's error. */
function stirlerr(n: number): number {
  if (n > 15) { const r2 = 1 / (n * n); return (1 / 12 - (1 / 360 - (1 / 1260 - (1 / 1680 - r2 / 1188) * r2) * r2) * r2) / n; }
  if (n < 0.5) return lnGamma(n + 1) - (n + 0.5) * Math.log(n) + n - LN_SQRT_2PI;
  // stirlerr(t) − stirlerr(t + 1) = (t + ½)·ln(1 + 1/t) − 1 = Σ u^2k / (2k + 1), u = 1/(2t + 1): every term positive
  let m = 0;
  while (n + m <= 15) m++;
  let out = stirlerr(n + m);
  for (let j = m - 1; j >= 0; j--) {
    const u = 1 / (2 * (n + j) + 1), u2 = u * u;
    let term = 1, d = 0;
    for (let k = 1; k < 200; k++) { term *= u2; const next = d + term / (2 * k + 1); if (next === d) break; d = next; }
    out += d;
  }
  return out;
}
/** x·ln(x/np) + np − x, without losing its digits when x is near np (its series in v = (x − np)/(x + np), every term
 *  the same sign, for x/np from ⅓ to 3). */
function bd0(x: number, np: number): number {
  if (Math.abs(x - np) < 0.5 * (x + np)) {
    let v = (x - np) / (x + np), s = (x - np) * v, ej = 2 * x * v;
    v *= v;
    for (let j = 1; j < 1000; j++) { ej *= v; const s1 = s + ej / (2 * j + 1); if (s1 === s) return s1; s = s1; }
    return s;
  }
  return x * Math.log(x / np) + np - x;
}
/** λ^k·e^−λ / Γ(k + 1), k ≥ 0 real. */
function poissonRaw(k: number, lambda: number): number {
  if (lambda === 0) return k === 0 ? 1 : 0;
  if (k === 0) return Math.exp(-lambda);
  return Math.exp(-stirlerr(k) - bd0(k, lambda)) / Math.sqrt(2 * Math.PI * k);
}
/** C(n, k)·p^k·q^(n−k) for real 0 ≤ k ≤ n, q = 1 − p given separately. */
function binomRaw(k: number, n: number, p: number, q: number): number {
  if (p === 0) return k === 0 ? 1 : 0;
  if (q === 0) return k === n ? 1 : 0;
  if (k === 0) return n === 0 ? 1 : p <= q ? pow1m(p, n) : Math.pow(q, n);
  if (k === n) return q <= p ? pow1m(q, n) : Math.pow(p, n);
  // n·p and n·q from whichever of p and q is the exact one (the other is 1 minus it, rounded), each with what its
  // rounding left out (far out in a tail with n in the millions, bd0 feels the last bit of n·p), put back to first order
  const [m, mLo] = twoProd(n, p <= q ? p : q), rest = n - m, restLo = n - rest - m - mLo; // (n − rest and that − m: Sterbenz)
  const np = p <= q ? m : rest, npLo = p <= q ? mLo : restLo, nq = p <= q ? rest : m, nqLo = p <= q ? restLo : mLo;
  const lc = stirlerr(n) - stirlerr(k) - stirlerr(n - k) - bd0(k, np) - npLo * (1 - k / np) - bd0(n - k, nq) - nqLo * (1 - (n - k) / nq);
  return Math.exp(lc) * Math.sqrt(n / (2 * Math.PI * k * (n - k)));
}

/** log(1 + x) − x without the subtraction losing bits: from −½ to 1 by log(1 + x) = 2·atanh(u), u = x/(2 + x), whose
 *  first term less x is −x²/(2 + x) exactly, the rest 2·(u³/3 + u⁵/5 + …) with |u| ≤ ⅓; elsewhere directly. */
export function log1pMinus(x: number): number {
  if (!(x >= -0.5 && x <= 1)) return Math.log1p(x) - x;
  const u = x / (2 + x), u2 = u * u;
  let s = 0, t = u * u2;
  for (let k = 3; k < 80; k += 2) { const term = t / k; s += term; if (Math.abs(term) <= 1e-20 * Math.abs(s)) break; t *= u2; }
  return 2 * s - (x * x) / (2 + x);
}
/** a·b as the double nearest and what it left out, exactly (Dekker's split). */
function twoProd(a: number, b: number): [number, number] {
  const hi = a * b, ca = 134217729 * a, ah = ca - (ca - a), al = a - ah, cb = 134217729 * b, bh = cb - (cb - b), bl = b - bh;
  return [hi, ((ah * bh - hi) + ah * bl + al * bh) + al * bl];
}
/** log(1 + num/den) with the division's rounding put back (num − r·den is exact): far into a tail, where a peak integral
 *  ends is that sensitive. */
function log1pRatio(num: number, den: number): number {
  const r = num / den, [hi, lo] = twoProd(r, den);
  return Math.log1p(r) + (num - hi - lo) / den / (1 + r);
}
/** e^u − 1 − u, its series for a small u. */
function expm1Minus(u: number): number {
  if (Math.abs(u) > 0.5) return Math.expm1(u) - u;
  let s = 0, t = u;
  for (let k = 2; k < 40; k++) { t *= u / k; s += t; if (Math.abs(t) <= 1e-20 * Math.abs(s)) break; }
  return s;
}

// ── Integrals around a peak (large parameters) ───────────
// With a parameter in the thousands or more, the series and continued fractions below need O(√a) steps and their
// rounding adds up (10^−12 at 10^8). There the distribution's own integral is worked out instead: its integrand written
// about its peak in a form whose large terms never cancel (Loader's idea for the density, carried along the integral),
// times the density at the peak (Loader's form, exact to the last bits), integrated by Gauss–Legendre, refined where needed.
/** The 24-point Gauss–Legendre rule on [−1, 1]: its 12 positive nodes and their weights, worked out once to 70 digits
 *  (Newton's method on the Legendre recurrence) and rounded to the nearest double. Worked out in doubles, the outer
 *  weights come out a part in 10^14 off, and a tail integral leans on exactly those. */
const GL_X = [0.9951872199970213, 0.9747285559713095, 0.9382745520027328, 0.8864155270044011, 0.820001985973903, 0.7401241915785544,
  0.6480936519369755, 0.5454214713888396, 0.4337935076260451, 0.3150426796961634, 0.1911188674736163, 0.06405689286260563];
const GL_W = [0.0123412297999872, 0.028531388628933663, 0.04427743881741981, 0.05929858491543678, 0.0733464814110803, 0.08619016153195327,
  0.09761865210411388, 0.10744427011596563, 0.1155056680537256, 0.12167047292780339, 0.1258374563468283, 0.12793819534675216];
const GL = { x: [...GL_X, ...GL_X.map((v) => -v)], w: [...GL_W, ...GL_W] };
const glPanel = (g: (d: number) => number, lo: number, hi: number) => { const m = (lo + hi) / 2, r = (hi - lo) / 2; let s = 0; for (let i = 0; i < GL.x.length; i++) s += GL.w[i] * g(m + r * GL.x[i]); return s * r; };
/** A panel split in two until both halves agree with it to `tol` (or to the rounding of their own sum: asking for more
 *  than that would split for ever). */
function refine(g: (d: number) => number, lo: number, hi: number, whole: number, tol: number, depth: number): number {
  const mid = (lo + hi) / 2, l = glPanel(g, lo, mid), r = glPanel(g, mid, hi), both = l + r;
  if (depth >= 12 || Math.abs(both - whole) <= Math.max(tol, 8 * EPS * Math.abs(both))) return both;
  return refine(g, lo, mid, l, tol / 2, depth + 1) + refine(g, mid, hi, r, tol / 2, depth + 1);
}
/** ∫ e^f over (−∞, end] (lower) or [end, ∞), where f ≤ 0 peaks at f(0) = 0, about σ wide. */
function peakTail(f: (d: number) => number, end: number, lower: boolean, sigma: number): number {
  const top = lower ? Math.min(end, 0) : Math.max(end, 0), ftop = f(top), dir = lower ? -1 : 1;
  let w = sigma;
  while (f(top + dir * w) > ftop - 70 && w < 1e9 * sigma) w *= 2; // out to where it's e^−70 of its largest
  const lo = lower ? top - w : end, hi = lower ? end : top + w, g = (d: number) => Math.exp(f(d));
  const n = Math.max(4, Math.min(256, Math.ceil((hi - lo) / sigma))), step = (hi - lo) / n, parts: number[] = [];
  let total = 0;
  for (let i = 0; i < n; i++) { const v = glPanel(g, lo + i * step, i === n - 1 ? hi : lo + (i + 1) * step); parts.push(v); total += v; }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += refine(g, lo + i * step, i === n - 1 ? hi : lo + (i + 1) * step, parts[i], total * 1e-17, 0);
  return sum;
}
/** P(a, x) or Q(a, x) for a large a with x in its bulk: t = a·e^u turns γ(a, x)/Γ(a) into √(a/2π)·e^(−stirlerr(a))·
 *  ∫ e^(−a·(e^u − 1 − u)) du, up to (or from) u0 = ln(x/a); e^u − 1 − u by its series near 0. */
function gammaByIntegral(a: number, x: number, upper: boolean): number {
  const u0 = log1pRatio(x - a, a), lower = u0 <= 0;
  const side = peakTail((u) => -a * expm1Minus(u), u0, lower, 1 / Math.sqrt(a)) * Math.sqrt(a / (2 * Math.PI)) * Math.exp(-stirlerr(a));
  return lower === !upper ? side : 1 - side;
}
/** p = a/(a+b) and q = 1 − p as an exact pair (the larger worked out, the smaller 1 minus it, which Sterbenz makes exact). */
const peakOf = (a: number, b: number) => { const n = a + b, q0 = b / n, p = a <= b ? 1 - q0 : a / n; return { p, q: a <= b ? q0 : 1 - p }; };
/** I_x(a, b) for large a and b with x in the bulk: in v = logit(t), measured from the peak (t = p = a/(a+b)) as d,
 *  t^a·(1−t)^b / B(a, b) is its value at the peak times e^f, f(d) = −4c·sinh²(d/2) − a·L((1−p)·(e^−d − 1)) −
 *  b·L(p·(e^d − 1)), c = ab/(a+b), L(y) = log(1 + y) − y: the terms of size c·d that cancel taken out exactly. */
function betaByIntegral(x: number, y: number, a: number, b: number): number {
  // (with p + q = 1 exactly, (1 − x) − q is exactly p − x)
  const { p, q } = peakOf(a, b);
  // where it ends, logit(x) − logit(p), from whichever of x and y is the smaller (the exact one: 1 − x rounds below ½)
  const end = x <= y ? log1pRatio(x - p, p) - log1pRatio(p - x, q) : log1pRatio(q - y, p) - log1pRatio(y - q, q);
  return betaPeak(end, a, b, false);
}
/** I(a, b) up to `end`, measured in logit(t) from the peak: from p as a double (exact = false), or from the true peak
 *  a/(a+b), whose logit is ln(a/b) (exact = true: F's ln x is that), the two apart by log(1 + (b·p − a·q)/(a·q)). */
function betaPeak(end0: number, a: number, b: number, exact: boolean): number {
  const { p, q } = peakOf(a, b);
  // a·q and b·p are equal only up to p's rounding: what's left of the first-order terms, (b·p − a·q)·(e^d − 1), is kept,
  // its difference worked out exactly (else at 10^7 it's a part in 10^12)
  const [aq, aqLo] = twoProd(a, q), [bp, bpLo] = twoProd(b, p), skew = bp - aq + (bpLo - aqLo);
  const end = exact ? end0 - Math.log1p(skew / aq) : end0, lower = end <= 0;
  const f = (d: number) => { const sh = Math.sinh(d / 2); return -4 * aq * sh * sh - skew * Math.expm1(d) - a * log1pMinus(q * Math.expm1(-d)) - b * log1pMinus(p * Math.expm1(d)); };
  const side = peakTail(f, end, lower, 1 / Math.sqrt(aq)) * betaFront(p, q, a, b);
  return lower ? side : 1 - side;
}

// ── The regularized incomplete gamma function ────────────
/** x^a·e^−x / Γ(a). */
function gammaFront(a: number, x: number): number {
  if (a >= 10) return a * poissonRaw(a, x);
  if (!(a * Math.log(x) - x - lnGamma(a) >= -746)) return 0; // (also x = ∞)
  // by halves, (x^(a/2)·e^(−x/2))², so neither factor's underflow reaches the product and no exponent of hundreds goes
  // through exp (its last bits would be the exponent's own rounding)
  const h = Math.pow(x, a / 2) * Math.exp(-x / 2);
  return (h / gamma(a)) * h;
}
/** Σ x^n / (a(a+1)…(a+n)): P(a, x) = front · this. */
function gammaSeries(a: number, x: number): number {
  let ap = a, del = 1 / a, sum = del;
  for (let n = 0; n < MAX_ITER; n++) { ap += 1; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * EPS) break; }
  return sum;
}
/** A continued fraction b0 + a1/(b1 + a2/(b2 + …)), by Lentz's method. */
function fraction(a: (i: number) => number, b: (i: number) => number): number {
  let f = b(0) || TINY, c = f, d = 0;
  for (let i = 1; i < MAX_ITER; i++) {
    const ai = a(i), bi = b(i);
    d = bi + ai * d; if (Math.abs(d) < TINY) d = TINY;
    c = bi + ai / c; if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = c * d;
    f *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return f;
}
/** The continued fraction of Γ(a, x): Q(a, x) = front · this. */
const gammaFraction = (a: number, x: number): number => 1 / fraction((i) => -i * (i - a), (i) => x + 2 * i + 1 - a);
/** P(a, x) = γ(a, x) / Γ(a), the lower one: its series below a + 1, 1 − Q above, unless that would take most of 1
 *  away (then the series anyway, which converges everywhere). */
/** Whether a large a's x is in its bulk (within 30 standard deviations), where the integral is used. */
const gammaBulk = (a: number, x: number) => a >= 2000 && Math.abs(x - a) <= 30 * Math.sqrt(a);
export function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  if (x === Infinity) return 1;
  if (gammaBulk(a, x)) return gammaByIntegral(a, x, false);
  if (x < a + 1) return gammaFront(a, x) * gammaSeries(a, x);
  const q = gammaFront(a, x) * gammaFraction(a, x);
  return q <= 0.5 ? 1 - q : gammaFront(a, x) * gammaSeries(a, x);
}
/** Q(a, x) = 1 − P(a, x), the upper one: its continued fraction above a + 1, 1 − P below, unless that would take most of
 *  1 away (then the fraction anyway, where it still converges well: x from 1). */
export function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  if (x === Infinity) return 0;
  if (gammaBulk(a, x)) return gammaByIntegral(a, x, true);
  if (x >= a + 1) return gammaFront(a, x) * gammaFraction(a, x);
  const p = gammaFront(a, x) * gammaSeries(a, x);
  return p <= 0.5 || x < 1 ? 1 - p : gammaFront(a, x) * gammaFraction(a, x);
}

// ── The regularized incomplete beta function ─────────────
export const lnBeta = (a: number, b: number) => lnGamma(a) + lnGamma(b) - lnGamma(a + b);
/** x^a·y^b / B(a, b), y = 1 − x. */
function betaFront(x: number, y: number, a: number, b: number): number {
  if (a + b < 20) {
    const px = x <= y ? Math.pow(x, a) : pow1m(y, a), py = y <= x ? Math.pow(y, b) : pow1m(x, b), B = (gamma(a) * gamma(b)) / gamma(a + b);
    if (px > 1e-290 && py > 1e-290 && px * py > 1e-290 && B > 0 && Number.isFinite(B)) return (px * py) / B;
    if (a * Math.log(x) + b * Math.log(y) - lnBeta(a, b) < -746) return 0;
    // by halves, as gammaFront: (x^(a/2)·y^(b/2))² / B
    const hx = x <= y ? Math.pow(x, a / 2) : pow1m(y, a / 2), hy = y <= x ? Math.pow(y, b / 2) : pow1m(x, b / 2), h = hx * hy;
    return B > 0 && Number.isFinite(B) ? (h / B) * h : Math.exp(a * Math.log(x) + b * Math.log(y) - lnBeta(a, b));
  }
  return (binomRaw(a, a + b, x, y) * a * b) / (a + b);
}
/** The continued fraction of I_x(a, b): 1/(1 + d1/(1 + d2/(1 + …))), d(2m+1) = −(a+m)(a+b+m)x / ((a+2m)(a+2m+1)),
 *  d(2m) = m(b−m)x / ((a+2m−1)(a+2m)). */
const betaFraction = (x: number, a: number, b: number): number =>
  1 / fraction((i) => { const m = i >> 1; return i % 2 ? (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1)) : (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m)); }, () => 1);
/** I_x(a, b) as Σ_k x^(a+k)·y^b / ((a+k)·B(a+k, b)) (A&S 26.5.16 added up), every term positive: each the last times
 *  x(a+k+b)/(a+k+1), worked out afresh every 16 terms, what rounding 1 − y to x lost put back, the sum compensated
 *  (Neumaier). Undefined when it would take more than 200,000 terms. */
function betaSeriesA(x: number, y: number, a: number, b: number): number | undefined {
  if (40 / Math.min(y, 1) > 200_000) return undefined;
  const xs = y < x ? 1 - y : x, eps = y < x ? (1 - xs - y) / xs : 0;
  let sum = 0, comp = 0, k = 0;
  for (;;) {
    let t = betaFront(x, y, a + k, b) / (a + k), last = t;
    for (let i = 0; i < 16; i++) {
      const v = t * (1 + i * eps), s2 = sum + v;
      comp += Math.abs(sum) >= Math.abs(v) ? sum - s2 + v : v - s2 + sum;
      sum = s2; last = v;
      t *= (xs * (a + k + i + b)) / (a + k + i + 1);
    }
    k += 16;
    if (last <= (sum + comp) * 1e-17 || k > 200_000) return sum + comp;
  }
}
/** The coefficients of (sinh(s/2)/(s/2))^(b−1) in s², from its logarithm (b − 1)·Σ B₂ₖ s²ᵏ / (2k·(2k)!). */
const BERN2K = [1 / 6, -1 / 30, 1 / 42, -1 / 30, 5 / 66, -691 / 2730, 7 / 6, -3617 / 510, 43867 / 798, -174611 / 330];
function sinhPowers(b: number, count: number): number[] {
  const L: number[] = [0];
  let fact = 1;
  for (let k = 1; k <= count; k++) { fact *= (2 * k - 1) * (2 * k); L.push(((b - 1) * BERN2K[k - 1]) / (2 * k * fact)); }
  const g = [1];
  for (let n = 1; n <= count; n++) { let t = 0; for (let k = 1; k <= n; k++) t += k * L[k] * g[n - k]; g.push(t / n); }
  return g;
}
/** I_x(a, b) (or, upper, 1 − I_x(a, b)) for a large and x near 1, where the continued fraction can't keep its digits.
 *  With x = e^−s and T = a + (b − 1)/2 the integrand is e^(−Ts)·s^(b−1)·(sinh(s/2)/(s/2))^(b−1); integrating that
 *  series term by term gives Γ(a+b)/(Γ(a)·T^b) · Σ g_n·(b)_{2n}·Q(b + 2n, u) / T^(2n), u = −T·ln x (the idea of
 *  DiDonato and Morris's BGRAT, worked out here), with P for Q in the upper one. Undefined if its terms don't settle. */
function betaLargeA(x: number, y: number, a: number, b: number, upper: boolean): number | undefined {
  const T = a + (b - 1) / 2, u = -T * (y < 0.5 ? Math.log1p(-y) : Math.log(x));
  // ln(Γ(a+b)/(Γ(a)·T^b)) from Stirling's form, no large logarithms subtracted
  const lnK = (a - 0.5) * Math.log1p(b / a) - b + b * Math.log1p((b + 1) / (2 * T)) + stirling(a + b) - stirling(a);
  const g = sinhPowers(b, 10), K = Math.exp(lnK);
  let q = upper ? gammaP(b, u) : gammaQ(b, u), c = b, sum = q, rising = 1, last = Infinity;
  for (let n = 1; n <= 10; n++) {
    for (let j = 0; j < 2; j++) { const step = gammaFront(c, u) / c; q = upper ? q - step : q + step; c += 1; } // Q(c+1, u) = Q(c, u) + u^c e^−u / Γ(c+1)
    rising *= (b + 2 * n - 2) * (b + 2 * n - 1);
    const t = (g[n] * rising * q) / Math.pow(T, 2 * n);
    sum += t;
    if (Math.abs(t) <= Math.abs(sum) * 1e-17) return K * sum;
    if (Math.abs(t) > last) return undefined;
    last = Math.abs(t);
  }
  return undefined;
}
/** I_x(a, b); y is 1 − x, given exactly by the caller where it can be. A large a with x near 1 (or a large b with x
 *  near 0) by the expansion above; else its continued fraction where that converges fast; past there, 1 minus the
 *  other side's, or (when that would take most of 1 away) the series above. */
export function betaI(x: number, a: number, b: number, y = 1 - x): number {
  if (x <= 0) return 0;
  if (y <= 0) return 1;
  if (a >= 500 && b <= 50 && y <= 0.1) { const v = betaLargeA(x, y, a, b, false); if (v !== undefined) return v; }
  if (b >= 500 && a <= 50 && x <= 0.1) { const v = betaLargeA(y, x, b, a, true); if (v !== undefined) return v; }
  // both large, x within 30 standard deviations of the peak: the integral
  if (a >= 100 && b >= 100 && Math.abs(x - a / (a + b)) <= 30 * Math.sqrt((a * b) / ((a + b) * (a + b) * (a + b)))) return betaByIntegral(x, y, a, b);
  if (x < (a + 1) / (a + b + 2)) return (betaFront(x, y, a, b) * betaFraction(x, a, b)) / a;
  const c = (betaFront(x, y, a, b) * betaFraction(y, b, a)) / b;
  return c <= 0.5 ? 1 - c : betaSeriesA(x, y, a, b) ?? 1 - c;
}
/** 1 − I_x(a, b), worked out on its own where it's small. */
export const betaIc = (x: number, a: number, b: number, y = 1 - x) => betaI(y, b, a, x);

// ── Solving for an inverse ───────────────────────────────
/** A root of g between a and b, where g(a) and g(b) differ in sign: Brent's method, then bisection to the last bit. */
function brent(g: (x: number) => number, a: number, b: number): number {
  let fa = g(a), fb = g(b);
  if (fa === 0) return a;
  if (fb === 0) return b;
  let c = a, fc = fa, d = b - a, e = d;
  for (let i = 0; i < 400; i++) {
    if ((fb > 0) === (fc > 0)) { c = a; fc = fa; d = b - a; e = d; }
    if (Math.abs(fc) < Math.abs(fb)) { a = b; b = c; c = a; fa = fb; fb = fc; fc = fa; }
    const tol = 2 * EPS * Math.abs(b) + 1e-320, m = (c - b) / 2;
    if (Math.abs(m) <= tol || fb === 0) break;
    if (Math.abs(e) >= tol && Math.abs(fa) > Math.abs(fb)) {
      const s = fb / fa;
      let p: number, q: number;
      if (a === c) { p = 2 * m * s; q = 1 - s; }
      else { const qq = fa / fc, r = fb / fc; p = s * (2 * m * qq * (qq - r) - (b - a) * (r - 1)); q = (qq - 1) * (r - 1) * (s - 1); }
      if (p > 0) q = -q; else p = -p;
      if (2 * p < Math.min(3 * m * q - Math.abs(tol * q), Math.abs(e * q))) { e = d; d = p / q; } else { d = m; e = m; }
    } else { d = m; e = m; }
    a = b; fa = fb;
    b += Math.abs(d) > tol ? d : m > 0 ? tol : -tol;
    fb = g(b);
  }
  if (fb === 0 || (fb > 0) === (fc > 0)) return b;
  // the bracket [b, c] is a few doubles wide: halve it until it's two neighbours, and keep the nearer
  let lo = Math.min(b, c), hi = Math.max(b, c), glo = lo === b ? fb : fc, ghi = hi === b ? fb : fc;
  for (let i = 0; i < 64; i++) {
    const mid = lo + (hi - lo) / 2;
    if (mid <= lo || mid >= hi) break;
    const gm = g(mid);
    if (gm === 0) return mid;
    if ((gm > 0) === (glo > 0)) { lo = mid; glo = gm; } else { hi = mid; ghi = gm; }
  }
  return Math.abs(glo) <= Math.abs(ghi) ? lo : hi;
}
/** The x ≥ 0 where an increasing f reaches p (a bracket found from `guess` by doubling and halving). */
function solveUp(f: (x: number) => number, p: number, guess: number): number {
  let lo = guess, hi = guess;
  if (f(guess) < p) { for (let k = 0; k < 2100 && f(hi) < p; k++) { lo = hi; hi *= 2; if (hi === Infinity) return Infinity; } }
  else { for (let k = 0; k < 2100 && f(lo) > p; k++) { hi = lo; lo /= 2; if (lo === 0) break; } }
  return brent((x) => f(x) - p, lo, hi);
}
/** The x ≥ 0 where a decreasing g (a right tail) comes down to q. */
const solveDown = (g: (x: number) => number, q: number, guess: number): number => solveUp((x) => -g(x), -q, guess);

// ── The normal distribution ──────────────────────────────
/** e^(−z²/2), z² split exactly so its rounding never reaches the exponent. */
function expHalfSq(z: number): number {
  if (Math.abs(z) > 40) return 0;
  const c = 134217729 * z, hi = c - (c - z), lo = z - hi;
  return Math.exp((-hi * hi) / 2) * Math.exp(-(2 * hi * lo + lo * lo) / 2);
}
/** The standard normal density φ(z). */
export const normPdf = (z: number) => expHalfSq(z) / SQRT_2PI;
/** P(|Z| < |z|) (erf of |z|/√2; x^½·e^−x / Γ(½) at x = z²/2 is |z|·φ(z)), for the middle. */
const normCentral = (z: number) => { const az = Math.abs(z); return az * normPdf(az) * gammaSeries(0.5, (az * az) / 2); };
/** P(Z > |z|): from the middle while that keeps its digits, else φ(z) times Mills' ratio, Laplace's continued fraction
 *  1/(z + 1/(z + 2/(z + 3/(z + …)))) worked out from the far end back (stable, and deep enough for the last bit). */
function normTail(z: number): number {
  const az = Math.abs(z);
  if (az > 40) return 0;
  if (az < 0.7) return (1 - normCentral(az)) / 2;
  let f = az;
  for (let k = Math.ceil(24 + 1200 / (az * az)); k >= 1; k--) f = az + k / f;
  return normPdf(az) / f;
}
/** Φ(z). */
export function normCdf(z: number): number {
  if (Number.isNaN(z)) return NaN;
  if (z === 0) return 0.5;
  return z < 0 ? normTail(z) : 1 - normTail(z);
}
/** Φ(z) − ½ (Excel's GAUSS), keeping the digits of a small z. */
export function gaussHalf(z: number): number {
  if (z === 0 || Number.isNaN(z)) return z;
  const az = Math.abs(z), v = (az * az) / 2 < 1.5 ? normCentral(az) / 2 : 0.5 - normTail(az);
  return z < 0 ? -v : v;
}
/** The z with Φ(z) = p, 0 < p < 1. */
export function normInv(p: number): number {
  if (p === 0.5) return 0;
  const q = p < 0.5 ? p : 1 - p;
  const z = q > 0.05 ? solveUp(normCentral, 1 - 2 * q, 1) : solveDown(normTail, q, 2);
  return p < 0.5 ? -z : z;
}

// ── Student's t ──────────────────────────────────────────
/** P(T > |t|) with n degrees of freedom: ½·I_{n/(n+t²)}(n/2, ½). */
function tTail(t: number, n: number): number {
  if (t === 0) return 0.5;
  const r = n / (t * t);
  // so far out that t² overflows (or n/t² underflows): the first term, x^(n/2) / (2·(n/2)·B(n/2, ½)), x = n/(n + t²),
  // is the whole answer, its power taken of √n/|t| (else 10^−201 at t = 10^200 would be 0)
  if (!(r > 1e-290)) { const a = n / 2, B = a < 80 ? (gamma(a) * Math.sqrt(Math.PI)) / gamma(a + 0.5) : Math.exp(lnBeta(a, 0.5)); return Math.pow(Math.sqrt(n) / Math.abs(t), n) / (2 * a * B); }
  return betaI(r / (1 + r), n / 2, 0.5, 1 / (1 + r)) / 2;
}
/** P(|T| < |t|) = I_{t²/(n+t²)}(½, n/2), for the middle (no digits lost to 1 − …). */
function tCentral(t: number, n: number): number {
  if (t === 0) return 0;
  const r = n / (t * t);
  return betaI(1 / (1 + r), 0.5, n / 2, r / (1 + r));
}
export const tCdf = (t: number, n: number) => (t < 0 ? tTail(t, n) : 1 - tTail(t, n));
export const tRight = (t: number, n: number) => (t < 0 ? 1 - tTail(t, n) : tTail(t, n));
/** ln Γ(z + ½) − ln Γ(z) − ½ ln z, for z ≥ 25, from Stirling's series: the difference of the two series is
 *  Σ (B_{2k}(½) − B_{2k}) / (2k(2k−1) z^{2k−1}) with B_{2k}(½) = (2^{1−2k} − 1) B_{2k}, so it never subtracts two log-gammas
 *  (at 10^10 degrees of freedom those are 10^11 and agree in all but their last few digits). The first term left out is
 *  below 10^−20 from z = 25. */
function halfStep(z: number): number {
  const w = 1 / (z * z);
  return (-1 / 8 + w * (1 / 192 + w * (-1 / 640 + w * (17 / 14336 + w * (-31 / 18432 + w * (2073 / 540672)))))) / z;
}
/** The t density Γ((n+1)/2) / (Γ(n/2)·√(nπ)) · (1 + t²/n)^(−(n+1)/2). From 50 degrees of freedom: the gamma ratio over
 *  √(n/2) is the series above (e^S), and (1 + x)^(−(n+1)/2), x = t²/n, is e^(−t²/2) (φ's, with t² exact) times
 *  e^(−(n+1)/2·(log(1+x) − x) − x/2), so at 10^10 degrees of freedom it's the normal density to the last digit or two.
 *  Below 50, the ratio of the two gammas themselves (both well inside Γ's range), not of their logarithms. */
export function tPdf(t: number, n: number): number {
  const at = Math.abs(t), h = (n + 1) / 2, S = n >= 50 ? halfStep(n / 2) : 0;
  const coef = n >= 50 ? Math.exp(S) / SQRT_2PI : gamma(h) / gamma(n / 2) / Math.sqrt(n * Math.PI);
  if (at * at <= n) { // x = t²/n ≤ 1
    if (n < 50) return coef * Math.exp(-h * Math.log1p((at * at) / n));
    // φ(t)·e^c, its exponent −t²/2 + S − h·L(x) − x/2 kept in two parts to the end and one exp taken of their sum (review
    // round 9: φ alone went subnormal near underflow and took a quarter of the answer with it). Each large term is
    // carried with what its rounding left out: t² and x = t²/n by Dekker's product, L(x) = log(1 + x) − x as 2s − x²/(2 + x)
    // with x²/(2 + x) worked out to the last bit, h·L(x) by Dekker's product; so the exponent's error is a few units in
    // its last place, not h times L's (4·10^−14 at 2,000 degrees of freedom)
    const [t2, t2Lo] = twoProd(at, at), x = t2 / n, [xn, xnLo] = twoProd(x, n), xLo = (t2 - xn - xnLo + t2Lo) / n;
    const u = x / (2 + x), u2 = u * u;
    let ser = 0, tt = u * u2;
    for (let k = 3; k < 80; k += 2) { const term = tt / k; ser += term; if (Math.abs(term) <= 1e-20 * Math.abs(ser)) break; tt *= u2; }
    const [q, qLo] = twoProd(x, x), d = 2 + x, dLo = x - (d - 2), r0 = q / d, [rd, rdLo] = twoProd(r0, d);
    const r = r0 + (q - rd - rdLo + qLo - r0 * dLo) / d, rLo = r0 - r + (q - rd - rdLo + qLo - r0 * dLo) / d;
    // L = 2·ser − r (2·ser is small, so its own error is too); L's part from x's rounding: L′(x) = −x/(1 + x)
    const s2 = 2 * ser, L = s2 - r, Lb = L - s2, LLo = (s2 - (L - Lb)) + (-r - Lb) - rLo - (x / (1 + x)) * xLo;
    const [hl, hlLo] = twoProd(h, L);
    // the exponent: −hi²/2 (exact: t split in halves of 26 bits) − h·L, summed exactly, then the small terms
    const sp = 134217729 * at, hi = sp - (sp - at), lo = at - hi, a = -(hi * hi) / 2, sum = a - hl, bb = sum - a, err = (a - (sum - bb)) + (-hl - bb);
    const small = err - hlLo - h * LLo + S - x / 2 - xLo / 2 - (2 * hi * lo + lo * lo) / 2;
    return (Math.exp(sum) * Math.exp(small)) / SQRT_2PI;
  }
  // past t² = n: (1 + x)^(−h) = (n/t²)^h·(1 + n/t²)^(−h), the power of n/t² taken whole by pow, which keeps its last bits
  // (never a huge exponent through exp, nor two that cancel: 10^10 at 50 degrees of freedom is 0, not φ(0))
  if (at > 1e150) return coef * Math.pow(Math.sqrt(n) / at, n + 1); // (t² overflows; 1 + n/t² is 1)
  const r = n / (at * at);
  return coef * Math.pow(r, h) * Math.exp(-h * Math.log1p(r));
}
/** The t ≥ 0 with P(T > t) = q, 0 < q ≤ ½. */
export function tInvRight(q: number, n: number): number {
  if (q >= 0.5) return 0;
  return q > 0.05 ? solveUp((t) => tCentral(t, n), 1 - 2 * q, 1) : solveDown((t) => tTail(t, n), q, 2);
}
/** The t with P(T ≤ t) = p. */
export const tInv = (p: number, n: number): number => (p === 0.5 ? 0 : p < 0.5 ? -tInvRight(p, n) : tInvRight(1 - p, n));

// ── Gamma, χ², F and beta ────────────────────────────────
export const gammaCdf = (x: number, a: number, s: number) => gammaP(a, x / s);
export const gammaRight = (x: number, a: number, s: number) => gammaQ(a, x / s);
export const gammaPdf = (x: number, a: number, s: number): number => (x === 0 ? (a === 1 ? 1 / s : a < 1 ? Infinity : 0) : gammaFront(a, x / s) / x);
/** The x with P(a, x/s) = p, 0 ≤ p < 1 (from the smaller tail). */
export function gammaInv(p: number, a: number, s: number): number {
  if (p === 0) return 0;
  const g = Math.max(a, 1e-3);
  return s * (p < 0.5 ? solveUp((x) => gammaP(a, x), p, g) : solveDown((x) => gammaQ(a, x), 1 - p, g));
}
/** The x with Q(a, x/s) = q, 0 < q ≤ 1. */
export function gammaInvRight(q: number, a: number, s: number): number {
  if (q === 1) return 0;
  const g = Math.max(a, 1e-3);
  return s * (q < 0.5 ? solveDown((x) => gammaQ(a, x), q, g) : solveUp((x) => gammaP(a, x), 1 - q, g));
}
export const chiCdf = (x: number, k: number) => gammaP(k / 2, x / 2);
export const chiRight = (x: number, k: number) => gammaQ(k / 2, x / 2);
export const chiPdf = (x: number, k: number) => gammaPdf(x, k / 2, 2);

/** The F distribution: with u = d1·x / d2, the beta function's x and 1 − x are u/(1+u) and 1/(1+u). With both degrees
 *  of freedom large and x in the bulk, the peak integral: in its logit coordinates F's x ends it at exactly ln x (the
 *  peak's logit is ln(d1/d2), u's is ln(d1·x/d2)), so nothing is rounded on the way (u/(1+u) is, and 10^8 degrees of
 *  freedom turn its last bit into a part in 10^12). */
const fBulk = (x: number, d1: number, d2: number) => d1 >= 200 && d2 >= 200 && Math.abs(Math.log(x)) <= 30 * Math.sqrt(2 / d1 + 2 / d2);
export function fCdf(x: number, d1: number, d2: number): number {
  if (x <= 0) return 0;
  if (fBulk(x, d1, d2)) return betaPeak(Math.log(x), d1 / 2, d2 / 2, true);
  const u = (d1 * x) / d2;
  return u === Infinity ? 1 : betaI(u / (1 + u), d1 / 2, d2 / 2, 1 / (1 + u));
}
export function fRight(x: number, d1: number, d2: number): number {
  if (x <= 0) return 1;
  if (fBulk(x, d1, d2)) return betaPeak(-Math.log(x), d2 / 2, d1 / 2, true); // (1 − I_x(a, b) = I_(1−x)(b, a), which ends at −ln x)
  const u = (d1 * x) / d2;
  return u === Infinity ? 0 : betaIc(u / (1 + u), d1 / 2, d2 / 2, 1 / (1 + u));
}
/** The density: the beta density at u/(1+u) times its derivative, which comes to front / x. */
export function fPdf(x: number, d1: number, d2: number): number {
  if (x === 0) return d1 === 2 ? 1 : d1 < 2 ? Infinity : 0;
  const u = (d1 * x) / d2;
  return u === Infinity ? 0 : betaFront(u / (1 + u), 1 / (1 + u), d1 / 2, d2 / 2) / x;
}
export const fInv = (p: number, d1: number, d2: number) => (p === 0 ? 0 : p < 0.5 ? solveUp((x) => fCdf(x, d1, d2), p, 1) : solveDown((x) => fRight(x, d1, d2), 1 - p, 1));
export const fInvRight = (q: number, d1: number, d2: number) => (q === 1 ? 0 : q < 0.5 ? solveDown((x) => fRight(x, d1, d2), q, 1) : solveUp((x) => fCdf(x, d1, d2), 1 - q, 1));

export const betaCdf = (x: number, a: number, b: number, y = 1 - x) => betaI(x, a, b, y);
export function betaPdf(x: number, a: number, b: number, y = 1 - x): number {
  if (x === 0) return a === 1 ? b : a < 1 ? Infinity : 0;
  if (y === 0) return b === 1 ? a : b < 1 ? Infinity : 0;
  return betaFront(x, y, a, b) / (x * y);
}
/** The x in [0, 1] with I_x(a, b) = p, 0 < p < 1: from the smaller tail (near 1 as 1 − y, with I_y(b, a) = 1 − p),
 *  bracketed by halving from ½ so a root near 0 is found as fast as one in the middle. */
export function betaInv(p: number, a: number, b: number): number {
  const lower = p < 0.5, target = lower ? p : 1 - p, f = lower ? (x: number) => betaI(x, a, b) : (y: number) => betaI(y, b, a, 1 - y);
  let lo = 0.5, hi = 1;
  if (f(lo) > target) { hi = lo; for (let k = 0; k < 1100 && f(lo) > target; k++) { hi = lo; lo /= 2; if (lo === 0) break; } }
  const v = brent((x) => f(x) - target, lo, hi);
  return lower ? v : 1 - v;
}

// ── Discrete ones ────────────────────────────────────────
/** P(X = k) for a binomial of n tries with chance p (k and n whole): C(n, k)·p^k·(1−p)^(n−k) worked out directly while
 *  the smaller side has at most 100 factors (C(n, k) is then exact up to 2^53), else Loader's form. */
export function binomPmf(k: number, n: number, p: number): number {
  if (k < 0 || k > n) return 0;
  const q = 1 - p;
  if (p === 0) return k === 0 ? 1 : 0;
  if (q === 0) return k === n ? 1 : 0;
  const m = Math.min(k, n - k);
  if (m <= 100) {
    let c = 1;
    for (let i = 1; i <= m; i++) c = (c * (n - m + i)) / i;
    const pk = Math.pow(p, k), qk = pow1m(p, n - k), out = c * pk * qk;
    if (Number.isFinite(c) && pk > 1e-290 && qk > 1e-290 && out > 1e-290 && Number.isFinite(out)) return out;
  }
  return binomRaw(k, n, p, q);
}
/** Σ t_j where t_0 = 1 and each next term is the last times step(j): added until the terms no longer count. */
function ratioSum(step: (j: number) => number, from: number, to: number, dir: 1 | -1): number {
  let t = 1, s = 1;
  for (let j = from, n = 0; (dir > 0 ? j <= to : j >= to) && n < 10_000_000; j += dir, n++) { t *= step(j); s += t; if (t <= s * 1e-17) break; }
  return s;
}
/** P(X ≤ k): the terms from k down (or 1 − those from k + 1 up, past the mean), each the last times its ratio; a
 *  huge n through the incomplete beta function, I_{1−p}(n − k, k + 1). */
export function binomCdf(k: number, n: number, p: number): number {
  if (k < 0) return 0;
  if (k >= n || p === 0) return 1;
  if (p === 1) return 0;
  const q = 1 - p;
  if (n > 1e7) return betaI(q, n - k, k + 1, p);
  // each term on its own (none carries another's rounding), added smallest first
  const terms: number[] = [];
  let total = 0;
  const below = k <= n * p;
  for (let j = below ? k : k + 1; below ? j >= 0 : j <= n; j += below ? -1 : 1) {
    const t = binomPmf(j, n, p);
    terms.push(t); total += t;
    if (t <= total * 1e-17) break;
  }
  let sum = 0;
  for (let i = terms.length - 1; i >= 0; i--) sum += terms[i];
  return below ? sum : 1 - sum;
}
/** m^k·e^−m / k!: directly while it fits, else Loader's form. */
export function poissonPmf(k: number, m: number): number {
  if (m === 0) return k === 0 ? 1 : 0;
  if (k <= 170) { const e = Math.exp(-m), pw = Math.pow(m, k), out = (e * pw) / FACT[k]; if (e > 1e-290 && pw > 1e-290 && Number.isFinite(pw) && out > 1e-290) return out; }
  return poissonRaw(k, m);
}
/** P(X ≤ k), as the binomial's (or Q(k + 1, m) for a huge mean). */
export function poissonCdf(k: number, m: number): number {
  if (m === 0 || k === Infinity) return 1;
  if (k < 0) return 0;
  if (m > 1e7) return gammaQ(k + 1, m);
  if (k <= m) return poissonPmf(k, m) * ratioSum((j) => j / m, k, 1, -1);
  return 1 - poissonPmf(k + 1, m) * ratioSum((j) => m / j, k + 2, Infinity, 1);
}
/** f failures before the s-th success, chance p each: C(f + s − 1, f)·p^s·(1−p)^f. */
export function negbinomPmf(f: number, s: number, p: number): number {
  if (p === 1) return f === 0 ? 1 : 0;
  const n = f + s - 1, m = Math.min(f, s - 1);
  if (m <= 100) {
    let c = 1;
    for (let i = 1; i <= m; i++) c = (c * (n - m + i)) / i;
    const ps = Math.pow(p, s), qf = pow1m(p, f), out = c * ps * qf;
    if (Number.isFinite(c) && ps > 1e-290 && qf > 1e-290 && out > 1e-290 && Number.isFinite(out)) return out;
  }
  return (s / (f + s)) * binomRaw(s, f + s, p, 1 - p);
}
/** P(X = k) for k successes in a sample of n from N with K successes: exactly while the three binomial coefficients are
 *  whole numbers a double holds, else Loader's identity C(K,k)·C(N−K,n−k)/C(N,n) = b(k; K, p)·b(n−k; N−K, p) / b(n; N, p)
 *  at p = n/N (the powers of p and 1 − p cancel), each b in his form: no logarithms of factorials subtracted, and nothing
 *  kept that grows with N. */
export function hypgeomPmf(k: number, n: number, K: number, N: number): number {
  if (k < Math.max(0, n - (N - K)) || k > Math.min(n, K)) return 0;
  const C = (a: number, b: number) => { const m = Math.min(b, a - b); let out = 1; for (let i = 1; i <= m && out <= 2 ** 53; i++) out = (out * (a - m + i)) / i; return out; };
  const c1 = C(K, k), c2 = C(N - K, n - k), c3 = C(N, n);
  if (c1 <= 2 ** 53 && c2 <= 2 ** 53 && c3 <= 2 ** 53) return (c1 * c2) / c3;
  const q0 = (N - n) / N, p = n <= N - n ? 1 - q0 : n / N, q = n <= N - n ? q0 : 1 - p; // (an exact pair, as peakOf)
  return (binomRaw(k, K, p, q) * binomRaw(n - k, N - K, p, q)) / binomRaw(n, N, p, q);
}
/** P(X ≤ k): the terms from k down (or 1 − those past k, above the mean), each on its own, added smallest first. */
export function hypgeomCdf(k: number, n: number, K: number, N: number): number {
  const lo = Math.max(0, n - (N - K)), hi = Math.min(n, K);
  if (k < lo) return 0;
  if (k >= hi) return 1;
  const below = k <= (n * K) / N, terms: number[] = [];
  let total = 0;
  for (let j = below ? k : k + 1; below ? j >= lo : j <= hi; j += below ? -1 : 1) {
    const t = hypgeomPmf(j, n, K, N);
    terms.push(t); total += t;
    if (t <= total * 1e-17) break;
  }
  let sum = 0;
  for (let i = terms.length - 1; i >= 0; i--) sum += terms[i];
  return below ? sum : 1 - sum;
}
/** At most f failures: the terms from f down (or 1 − those past f, above the mean), else I_p(s, f + 1). */
export function negbinomCdf(f: number, s: number, p: number): number {
  if (p === 1) return 1;
  const q = 1 - p, mean = (s * q) / p;
  if (f + s > 1e7) return betaI(p, s, f + 1, q);
  if (f <= mean) return negbinomPmf(f, s, p) * ratioSum((j) => j / ((j + s - 1) * q), f, 1, -1);
  return 1 - negbinomPmf(f + 1, s, p) * ratioSum((j) => ((j + s - 1) / j) * q, f + 2, Infinity, 1);
}
