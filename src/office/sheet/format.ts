// Number formats: turning a cell's value into what the grid shows, from an Excel format code ("#,##0.00", "0.0%",
// "$#,##0.00;[Red]($#,##0.00)", "m/d/yyyy", "h:mm AM/PM", "@"…), and the reverse for typing: "$1,200", "12%", "3/4/2026".
// Rules it keeps: never throws (a code it can't read falls back to General), dates are Excel serial numbers (day 1 =
// 1 Jan 1900, or in a 1904 workbook day 0 = 1 Jan 1904), and typing is read conservatively: "007" and long digit
// strings stay text.
import type { Scalar } from "./model.ts";

// ── Dates as serial numbers ──────────────────────────────
const DAY = 86_400_000, EPOCH = Date.UTC(1899, 11, 30);
/** A workbook's calendar (workbookPr date1904, old Mac Excel): its day 0 is 1 Jan 1904, day 1462 of the 1900 one. */
export const D1904 = 1462;
let cal = 0; // the calendar being used: 0, or D1904 while a 1904 workbook's dates are read, shown or worked out
/** Run `f` on a workbook's calendar (undefined: the one already in use, as inside a formula being worked out). */
export function withCalendar<T>(d1904: boolean | undefined, f: () => T): T {
  if (d1904 === undefined || (d1904 ? D1904 : 0) === cal) return f();
  const was = cal;
  cal = d1904 ? D1904 : 0;
  try { return f(); } finally { cal = was; }
}
/** How far the calendar in use is from the 1900 one (D1904 in a 1904 workbook, else 0). */
export const calendarOffset = () => cal;
/** The last serial a date can have on the calendar in use (31 Dec 9999). */
export const lastSerial = () => 2_958_465 - cal;
export function dateSerial(y: number, m: number, d: number, H = 0, M = 0, S = 0): number {
  const days = Math.round((Date.UTC(y, m - 1, d) - EPOCH) / DAY);
  return (days < 61 ? days - 1 : days) - cal + (H * 3600 + M * 60 + S) / 86400; // Excel counts a 29 Feb 1900 that never was
}
/** A JS Date read by its local clock (what DATE(), TODAY() and NOW() mean). */
export const serialOfDate = (d: Date) => dateSerial(d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds() + d.getMilliseconds() / 1000);
export function serialParts(serial: number, ms = false) {
  serial += cal;
  const unit = ms ? 86_400_000 : 86_400;
  const total = Math.round(serial * unit), days = Math.floor(total / unit), rest = total - days * unit;
  const secs = ms ? rest / 1000 : rest;
  const d = new Date(EPOCH + (days < 61 ? days + 1 : days) * DAY);
  // Excel's calendar before March 1900: day 0 is "1/0/1900", day 60 the 29 February that never was, and its weekdays
  // count from day 1 as a Sunday (so day 0 is a Saturday)
  const ymd = days === 0 ? { y: 1900, m: 1, d: 0 } : days === 60 ? { y: 1900, m: 2, d: 29 } : { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
  const dow = days < 61 ? (((days - 1) % 7) + 7) % 7 : d.getUTCDay();
  return { ...ymd, dow, H: Math.floor(secs / 3600), M: Math.floor((secs % 3600) / 60), S: Math.floor(secs % 60), frac: secs % 1, days };
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const validDate = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() && y >= (cal ? 1904 : 1900) && y <= 9999;

// ── Reading a format code ────────────────────────────────
const FILL = "\uE000"; // stands where a "*" fill goes, followed by the character that fills
type Tok =
  | { t: "lit"; s: string } | { t: "dig"; ch: string } | { t: "dot" } | { t: "comma" } | { t: "pct" } | { t: "exp"; plus: boolean }
  | { t: "slash" } | { t: "at" } | { t: "gen" } | { t: "date"; k: string; n: number } | { t: "ampm"; s: string } | { t: "elapsed"; k: string; n: number } | { t: "sub"; n: number };
type Section = { toks: Tok[]; color?: string; cond?: { op: string; n: number }; kind: "num" | "date" | "text" | "general" | "lit" };
const COLORS: Record<string, string> = { black: "#000000", blue: "#2f6fdb", cyan: "#1aa6b7", green: "#2e9e4f", magenta: "#c0399f", red: "#d93025", white: "#ffffff", yellow: "#c9a100" };

function splitSections(code: string): string[] {
  const out: string[] = [];
  let cur = "", q = false, br = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === "\\" && !q) { cur += ch + (code[++i] ?? ""); continue; }
    if (ch === '"') q = !q;
    else if (!q && ch === "[") br = true;
    else if (!q && ch === "]") br = false;
    if (ch === ";" && !q && !br) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}
function readSection(src: string): Section {
  const toks: Tok[] = [], sec: Section = { toks, kind: "lit" };
  const lit = (s: string) => { const last = toks[toks.length - 1]; if (last?.t === "lit") last.s += s; else toks.push({ t: "lit", s }); };
  for (let i = 0; i < src.length;) {
    const ch = src[i], rest = src.slice(i);
    if (ch === '"') { const j = src.indexOf('"', i + 1); lit(src.slice(i + 1, j < 0 ? src.length : j)); i = j < 0 ? src.length : j + 1; continue; }
    if (ch === "\\") { lit(src[i + 1] ?? ""); i += 2; continue; }
    if (ch === "_") { lit(" "); i += 2; continue; }
    if (ch === "*") { lit(FILL + (src[i + 1] ?? " ")); i += 2; continue; } // repeated to fill the cell: marked, placed by formatValue
    if (ch === "[") {
      const j = src.indexOf("]", i), x = src.slice(i + 1, j < 0 ? src.length : j);
      i = j < 0 ? src.length : j + 1;
      let m: RegExpExecArray | null;
      if (COLORS[x.toLowerCase()]) sec.color = COLORS[x.toLowerCase()];
      else if ((m = /^\$([^-\]]*)(-[0-9A-Fa-f]+)?$/.exec(x))) { if (m[1]) lit(m[1]); }
      else if ((m = /^(>=|<=|<>|>|<|=)\s*(-?\d+(?:\.\d+)?)$/.exec(x))) sec.cond = { op: m[1], n: Number(m[2]) };
      else if (/^(h+|m+|s+)$/i.test(x)) toks.push({ t: "elapsed", k: x[0].toLowerCase(), n: x.length });
      continue;
    }
    if (/^general/i.test(rest)) { toks.push({ t: "gen" }); i += 7; continue; }
    if (/^am\/pm/i.test(rest)) { toks.push({ t: "ampm", s: rest.slice(0, 5) }); i += 5; continue; }
    if (/^a\/p/i.test(rest)) { toks.push({ t: "ampm", s: rest.slice(0, 3) }); i += 3; continue; }
    if (ch === "0" || ch === "#" || ch === "?") { toks.push({ t: "dig", ch }); i++; continue; }
    if (ch === ".") { toks.push({ t: "dot" }); i++; continue; }
    if (ch === ",") { toks.push({ t: "comma" }); i++; continue; }
    if (ch === "%") { toks.push({ t: "pct" }); i++; continue; }
    if (ch === "@") { toks.push({ t: "at" }); i++; continue; }
    if (ch === "/") { toks.push({ t: "slash" }); i++; continue; }
    if ((ch === "E" || ch === "e") && (src[i + 1] === "+" || src[i + 1] === "-")) { toks.push({ t: "exp", plus: src[i + 1] === "+" }); i += 2; continue; }
    if (/[ymdhs]/i.test(ch)) { let n = 1; while (src[i + n]?.toLowerCase() === ch.toLowerCase()) n++; toks.push({ t: "date", k: ch.toLowerCase(), n }); i += n; continue; }
    lit(ch); i++;
  }
  const has = (t: Tok["t"]) => toks.some((k) => k.t === t);
  if (has("date") || has("ampm") || has("elapsed")) {
    sec.kind = "date";
    // m is minutes next to hours or seconds, a month otherwise; ".00" after seconds is fractions of a second
    const dates = toks.filter((k) => k.t === "date" || k.t === "elapsed") as { t: string; k: string; n: number }[];
    dates.forEach((k, j) => { if (k.t === "date" && k.k === "m" && (dates[j - 1]?.k === "h" || dates[j + 1]?.k === "s")) k.k = "M"; });
    for (let j = 0; j < toks.length; j++) {
      const k = toks[j];
      if (k.t === "dot" && toks[j + 1]?.t === "dig") { let n = 0; while (toks[j + 1 + n]?.t === "dig") n++; toks.splice(j, n + 1, { t: "sub", n }); }
      else if (k.t === "dot") toks[j] = { t: "lit", s: "." };
      else if (k.t === "comma") toks[j] = { t: "lit", s: "," };
      else if (k.t === "slash") toks[j] = { t: "lit", s: "/" };
      else if (k.t === "dig") toks[j] = { t: "lit", s: k.ch === "0" ? "0" : "" };
      else if (k.t === "pct") toks[j] = { t: "lit", s: "%" };
    }
  } else if (has("dig")) sec.kind = "num";
  else if (has("gen")) sec.kind = "general";
  else if (has("at")) sec.kind = "text";
  return sec;
}
// Excel shows some built-in formats differently from their codes: the short date follows the computer's region (US:
// m/d/yyyy), and 47 has the colon its code lacks (what Excel for Mac showed for each)
const SHOWN_AS: Record<string, string> = { "mm-dd-yy": "m/d/yyyy", "mmss.0": "mm:ss.0" };
const parsed = new Map<string, Section[]>();
function sections(code: string): Section[] {
  let s = parsed.get(code);
  if (!s) {
    try { s = splitSections(SHOWN_AS[code] ?? code).map(readSection); } catch { s = [{ toks: [{ t: "gen" }], kind: "general" }]; }
    if (parsed.size > 2000) parsed.clear();
    parsed.set(code, s);
  }
  return s;
}
export function isDateFormat(code: string | undefined): boolean { return !!code && code !== "General" && code !== "@" && sections(code)[0]?.kind === "date"; }
export function isTextFormat(code: string | undefined): boolean { return code === "@"; }
export type FormatKind = "general" | "number" | "currency" | "percent" | "date" | "time" | "text" | "other";
export function formatKind(code: string | undefined): FormatKind {
  if (!code || code === "General") return "general";
  if (code === "@") return "text";
  const s = sections(code)[0];
  if (!s) return "general";
  if (s.kind === "date") return s.toks.some((k) => k.t === "date" && /[yd]|^m$/.test(k.k)) ? "date" : "time";
  if (s.kind === "num") return s.toks.some((k) => k.t === "pct") ? "percent" : s.toks.some((k) => k.t === "lit" && /[$€£¥₱₩₹]/.test(k.s)) ? "currency" : "number";
  return s.kind === "general" ? "general" : "other";
}

// ── General ──────────────────────────────────────────────
const sci = (n: number, digits: number) => { const [m, e] = n.toExponential(digits).split("e"); return `${m.replace(/\.?0+$/, "")}E${Number(e) < 0 ? "-" : "+"}${String(Math.abs(Number(e))).padStart(2, "0")}`; };
/** A number the way an unformatted cell shows it: at most 11 characters (Excel's General in a wide column), rounded to
 *  fit, no trailing zeros; one too big or too small to fit as a decimal is 1.23457E+15. */
export function general(n: number): string {
  if (Number.isNaN(n)) return "#NUM!";
  if (!Number.isFinite(n)) return "#DIV/0!";
  if (Object.is(n, -0)) return "0";
  const a = Math.abs(n), sign = n < 0 ? "-" : "";
  if (Number.isInteger(n) && a < 1e11) return String(n);
  if (a >= 1e11 || a < 1e-9) return sci(n, 5);
  const intLen = a < 1 ? 1 : Math.floor(Math.log10(a)) + 1, room = 11 - intLen - 1; // digits after the point
  if (room < 0) return sci(n, 5);
  const t = (Math.round(a * 10 ** room) / 10 ** room).toFixed(room).replace(/\.?0+$/, "");
  if (t === "0" && a > 0) return sci(n, 5); // 0.000000001234: nothing of it fits, so it's shown in E notation
  return sign + t;
}
/** A number as text inside a formula (="Total: "&A1, CONCAT, TEXTJOIN): Excel's 15 significant digits, written out in
 *  full while that takes 20 characters or fewer (1E+15 is "1000000000000000", 1E-10 "0.0000000001"), else 1E+20. */
export function valueText(n: number): string {
  if (!Number.isFinite(n)) return general(n);
  if (n === 0) return "0";
  const [m, e] = Math.abs(n).toPrecision(15).split("e"), exp = e ? Number(e) : 0, digits = m.replace(".", "").replace(/0+$/, "") || "0";
  const point = (e ? 1 : m.indexOf(".") < 0 ? m.length : m.indexOf(".")) + exp; // where the decimal point falls in `digits`
  const plain = point <= 0 ? `0.${"0".repeat(-point)}${digits}` : point >= digits.length ? digits + "0".repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`;
  if (plain.length <= 20) return (n < 0 ? "-" : "") + plain;
  return `${n < 0 ? "-" : ""}${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ""}E${point - 1 < 0 ? "-" : "+"}${String(Math.abs(point - 1)).padStart(2, "0")}`;
}
function fixed(x: number, d: number): string {
  if (Math.abs(x) >= 1e21) return String(x);
  const r = Number(`${Math.round(Number(`${x}e${d}`))}e-${d}`);
  return (Number.isFinite(r) ? r : x).toFixed(d);
}

// ── Numbers ──────────────────────────────────────────────
function numberText(sec: Section, value: number): string {
  const toks = sec.toks;
  let x = Math.abs(value);
  for (const k of toks) if (k.t === "pct") x *= 100;
  const expAt = toks.findIndex((k) => k.t === "exp"), slashAt = toks.findIndex((k) => k.t === "slash");
  const end = expAt >= 0 ? expAt : toks.length;
  const dotAt = toks.findIndex((k, i) => k.t === "dot" && i < end);
  const intEnd = dotAt >= 0 ? dotAt : end;
  // commas: between digits = group by thousands; after the last digit = show in thousands
  let lastDig = -1, firstDig = -1;
  for (let i = 0; i < intEnd; i++) if (toks[i].t === "dig") { lastDig = i; if (firstDig < 0) firstDig = i; }
  let group = false, lastAny = lastDig;
  for (let i = intEnd; i < end; i++) if (toks[i].t === "dig") lastAny = i;
  for (let i = 0; i < end; i++) if (toks[i].t === "comma") { if (i > lastAny && lastAny >= 0) x /= 1000; else if (i < intEnd && i > firstDig && firstDig >= 0) group = true; }
  if (slashAt >= 0 && dotAt < 0 && expAt < 0) return fractionText(toks, slashAt, x);
  let decimals = 0;
  for (let i = intEnd + 1; i < end; i++) if (toks[i].t === "dig") decimals++;
  let expText = "";
  if (expAt >= 0) {
    let places = 0, intDigs = 0;
    for (let i = expAt + 1; i < toks.length; i++) if (toks[i].t === "dig") places++;
    for (let i = 0; i < intEnd; i++) if (toks[i].t === "dig") intDigs++;
    let e: number;
    if (intDigs > 1 && x !== 0) { // engineering: the exponent a multiple of the integer placeholders (##0.0E+0 → 45.7E+3)
      e = Math.floor(Math.floor(Math.log10(x) + 1e-12) / intDigs) * intDigs;
      x = Number((x / 10 ** e).toFixed(Math.min(decimals, 20)));
      if (x >= 10 ** intDigs) { e += intDigs; x = Number((x / 10 ** intDigs).toFixed(Math.min(decimals, 20))); }
    } else { const [m, ee] = x.toExponential(Math.min(decimals, 20)).split("e"); x = Number(m); e = Number(ee); }
    expText = `E${e < 0 ? "-" : (toks[expAt] as { plus: boolean }).plus ? "+" : ""}${String(Math.abs(e)).padStart(places, "0")}`;
    if (value === 0 && intDigs > 1) return "0".repeat(intDigs) + (decimals ? `.${"0".repeat(decimals)}` : "") + expText; // as Excel shows 0
  }
  const s = fixed(x, Math.min(decimals, 20));
  if (/e/i.test(s)) return general(value);
  let [int, frac = ""] = s.split(".");
  if (int === "0" && !toks.slice(0, intEnd).some((k) => k.t === "dig" && k.ch === "0")) int = "";
  // the integer part, right to left: each placeholder takes a digit, the leftmost takes all that are left
  const left: string[] = [];
  let p = int.length - 1, n = 0;
  for (let i = intEnd - 1; i >= 0; i--) {
    const k = toks[i];
    if (k.t === "lit") left.unshift(k.s);
    else if (k.t === "pct") left.unshift("%");
    else if (k.t === "dig") {
      const sep = () => (group && n > 0 && n % 3 === 0 ? "," : "");
      let out = "";
      if (i === firstDig) { for (; p >= 0; p--, n++) out = int[p] + sep() + out; if (!out && k.ch === "0") out = "0"; else if (!out && k.ch === "?") out = " "; }
      else if (p >= 0) { out = int[p--] + sep(); n++; }
      else if (k.ch === "0") { out = "0" + sep(); n++; }
      else if (k.ch === "?") out = " ";
      left.unshift(out);
    }
  }
  if (firstDig < 0 && int) left.push(int);
  let right = "";
  if (dotAt >= 0) {
    right = ".";
    let j = 0;
    for (let i = dotAt + 1; i < end; i++) {
      const k = toks[i];
      if (k.t === "lit") right += k.s;
      else if (k.t === "pct") right += "%";
      else if (k.t === "dig") { const d = frac[j] ?? "0", more = /[1-9]/.test(frac.slice(j)); right += k.ch === "0" || more ? d : k.ch === "?" ? " " : ""; j++; }
    }
  }
  let tail = "";
  if (expAt >= 0) { tail = expText; for (let i = expAt + 1; i < toks.length; i++) { const k = toks[i]; if (k.t === "lit") tail += k.s; else if (k.t === "pct") tail += "%"; } }
  return left.join("") + right + tail;
}
/** The fraction Excel picks: the last continued-fraction convergent whose denominator fits (0.14159 in ??/?? is 1/7). */
function convergent(f: number, max: number): [number, number] {
  let h0 = 0, h1 = 1, k0 = 1, k1 = 0, x = f;
  for (let i = 0; i < 64; i++) {
    const a = Math.floor(x), h2 = a * h1 + h0, k2 = a * k1 + k0;
    if (k2 > max) break;
    [h0, h1, k0, k1] = [h1, h2, k1, k2];
    if (Math.abs(x - a) < 1e-12 || Math.abs(f - h1 / k1) < 1e-15) break;
    x = 1 / (x - a);
  }
  return k1 ? [h1, k1] : [0, 1];
}
function fractionText(toks: Tok[], slashAt: number, x: number): string {
  // the denominator: placeholders (?? → up to 99), or a number written in the code (/4, /100)
  let den = 0, fixedDen = "";
  for (let i = slashAt + 1; i < toks.length; i++) {
    const k = toks[i];
    if (k.t === "dig" && !fixedDen) den++;
    else if (k.t === "lit" && /^[1-9]\d*/.test(k.s) && !den && !fixedDen) fixedDen = /^\d+/.exec(k.s)![0];
    else if (k.t === "dig" && fixedDen && k.ch === "0") fixedDen += "0";
    else break;
  }
  let numStart = slashAt;
  while (numStart > 0 && toks[numStart - 1].t === "dig") numStart--;
  const numDigs = slashAt - numStart, intToks = toks.slice(0, numStart), whole = intToks.some((k) => k.t === "dig");
  const zeroInt = intToks.some((k) => k.t === "dig" && k.ch === "0");
  let w = whole ? Math.floor(x + 1e-12) : 0, bn = 0, bd = 1;
  const f = x - w;
  if (fixedDen) { bd = Number(fixedDen); bn = Math.round(f * bd); }
  else [bn, bd] = convergent(f, Math.pow(10, Math.max(den, 1)) - 1);
  if (whole && bn === bd) { w++; bn = 0; }
  const pre = intToks.filter((k) => k.t === "lit").map((k) => (k as { s: string }).s.replace(/ +$/, "")).join("");
  const dw = fixedDen ? fixedDen.length : den;
  // "?" placeholders line fractions up with spaces, "#" ones don't (what Excel showed for # ?/?, # ??/?? and # #/8):
  // no fraction part is the whole number with spaces where the fraction would be
  const numQ = toks.slice(numStart, slashAt).some((k) => k.t === "dig" && k.ch === "?");
  const denQ = !fixedDen && toks.slice(slashAt + 1).some((k) => k.t === "dig" && k.ch === "?");
  if (bn === 0 && whole) return `${pre}${w}${numQ ? " ".repeat(1 + numDigs + 1 + dw) : ""}`;
  if (bn === 0) return `${pre}0/${fixedDen || 1}`;
  if (!whole && String(bn).length > 15) return "#####"; // a numerator past 15 digits: Excel shows hashes
  const num = numQ ? String(bn).padStart(numDigs, " ") : String(bn), dd = denQ ? String(bd).padEnd(den, " ") : String(bd);
  return `${pre}${whole ? (w || zeroInt ? `${w} ` : numQ ? " " : "") : ""}${num}/${dd}`;
}

// ── Dates and times ──────────────────────────────────────
function dateText(sec: Section, serial: number): string {
  const sub = sec.toks.find((k) => k.t === "sub") as { n: number } | undefined;
  // a lone elapsed count ([s], [h]) shows a negative time with its minus; anything else can't show one
  const lone = sec.toks.filter((k) => k.t !== "lit").length === 1 && sec.toks.some((k) => k.t === "elapsed");
  if (serial < 0 && lone) return `-${dateText(sec, -serial)}`;
  if (serial < 0 || (serial > lastSerial() && !lone)) return "#####";
  // rounded to what's shown (to the second, or to the fractions of a second the code has), as Excel does
  serial = Math.round(serial * 86400 * 10 ** (sub?.n ?? 0)) / (86400 * 10 ** (sub?.n ?? 0));
  const twelve = sec.toks.some((k) => k.t === "ampm");
  const p = serialParts(serial, !!sub);
  const pad = (n: number, w: number) => String(n).padStart(w, "0");
  let out = "";
  for (const k of sec.toks) {
    if (k.t === "lit") out += k.s;
    else if (k.t === "sub") out += `.${pad(Math.min(10 ** k.n - 1, Math.round(p.frac * 10 ** k.n)), k.n)}`;
    else if (k.t === "ampm") { const pm = p.H >= 12, up = k.s === k.s.toUpperCase(); const s = k.s.length === 3 ? (pm ? "p" : "a") : pm ? "pm" : "am"; out += up ? s.toUpperCase() : s; }
    else if (k.t === "elapsed") out += pad(k.k === "h" ? Math.floor(serial * 24 + 1e-9) : k.k === "m" ? Math.floor(serial * 1440 + 1e-9) : Math.floor(serial * 86400 + 1e-6), k.n);
    else if (k.t === "date") {
      if (k.k === "y") out += k.n <= 2 ? pad(p.y % 100, 2) : String(p.y);
      else if (k.k === "m") out += k.n === 1 ? String(p.m) : k.n === 2 ? pad(p.m, 2) : k.n === 3 ? MONTHS[p.m - 1].slice(0, 3) : k.n === 5 ? MONTHS[p.m - 1][0] : MONTHS[p.m - 1];
      else if (k.k === "d") out += k.n === 1 ? String(p.d) : k.n === 2 ? pad(p.d, 2) : k.n === 3 ? DAYS[p.dow].slice(0, 3) : DAYS[p.dow];
      else if (k.k === "h") { const h = twelve ? p.H % 12 || 12 : p.H; out += k.n === 1 ? String(h) : pad(h, 2); }
      else if (k.k === "M") out += k.n === 1 ? String(p.M) : pad(p.M, 2);
      else if (k.k === "s") out += k.n === 1 ? String(p.S) : pad(p.S, 2);
    }
  }
  return out;
}

// ── The one entry point ──────────────────────────────────
const test = (c: { op: string; n: number }, v: number) => (c.op === ">" ? v > c.n : c.op === ">=" ? v >= c.n : c.op === "<" ? v < c.n : c.op === "<=" ? v <= c.n : c.op === "=" ? v === c.n : v !== c.n);
export type Shown = { text: string; color?: string; fill?: { at: number; ch: string } };
/** A "*x" fill in the code: taken out of the text and said where it goes (the grid repeats x there to fill the cell). */
function placeFill(o: Shown): Shown {
  const i = o.text.indexOf(FILL);
  if (i < 0) return o;
  const ch = o.text[i + 1] ?? " ";
  return { ...o, text: (o.text.slice(0, i) + o.text.slice(i + 2)).split(FILL).map((x, k) => (k ? x.slice(1) : x)).join(""), fill: { at: i, ch } };
}
/** What a cell shows. `color` is set when the format itself asks for one ("[Red]"); `fill` when it fills the cell.
 *  `d1904`: the workbook counts dates from 1904 (Book.pkg.date1904); left out, the calendar already in use. */
export function formatValue(v: Scalar, code?: string, d1904?: boolean): Shown { return withCalendar(d1904, () => placeFill(formatRaw(v, code))); }
function formatRaw(v: Scalar, code?: string): Shown {
  if (v === null || v === undefined) return { text: "" };
  if (typeof v === "boolean") return { text: v ? "TRUE" : "FALSE" };
  try {
    const secs = code && code !== "General" ? sections(code) : null;
    if (typeof v === "string") {
      if (!secs) return { text: v };
      const t = secs.length >= 4 ? secs[3] : secs.length === 1 && secs[0].kind === "text" ? secs[0] : null;
      return t ? { text: t.toks.map((k) => (k.t === "at" ? v : k.t === "lit" ? k.s : "")).join(""), color: t.color } : { text: v };
    }
    if (!secs) return { text: general(v) };
    if (!Number.isFinite(v)) return { text: general(v) };
    // which section: conditions if the code has them, otherwise positive; negative; zero
    let sec: Section | undefined, minus = false;
    if (secs.some((s) => s.cond)) {
      sec = secs.find((s, i) => i < 3 && (s.cond ? test(s.cond, v) : true)) ?? secs[secs.length - 1];
      // a section meant for negatives ([<0], [<=-1]) shows them without the sign; any other shows it, as Excel does:
      // [>=100]"big";"small" makes -5 "-small", [<=9999999]###-#### makes -1 "--1"
      const forNegatives = !!sec.cond && ((sec.cond.op === "<" && sec.cond.n <= 0) || ((sec.cond.op === "<=" || sec.cond.op === "=") && sec.cond.n < 0));
      minus = v < 0 && !forNegatives;
    } else if (secs.length === 1) { sec = secs[0]; minus = v < 0; }
    else if (v > 0) sec = secs[0];
    else if (v < 0) sec = secs[1];
    else sec = secs.length >= 3 ? secs[2] : secs[0];
    // a text section is for text only: a number that would land there takes the first section (a date can't be negative: ####)
    if (sec.kind === "text" && secs[0].kind !== "text") { sec = secs[0]; minus = v < 0; }
    if (sec.kind === "text") return { text: general(v), color: sec.color };
    if (sec.kind === "general") return { text: sec.toks.map((k) => (k.t === "gen" ? general(minus ? v : Math.abs(v)) : k.t === "lit" ? k.s : "")).join(""), color: sec.color };
    if (sec.kind === "lit") return { text: (minus ? "-" : "") + sec.toks.map((k) => (k.t === "lit" ? k.s : "")).join(""), color: sec.color };
    if (sec.kind === "date") return { text: dateText(sec, v), color: sec.color };
    const body = numberText(sec, v);
    return { text: minus && /[1-9]/.test(body) ? `-${body}` : body, color: sec.color };
  } catch { return { text: typeof v === "number" ? general(v) : String(v) }; }
}
export const formatText = (v: Scalar, code?: string, d1904?: boolean) => formatValue(v, code, d1904).text;

// ── The toolbar's formats ────────────────────────────────
export const FORMATS: { id: FormatKind; label: string; code: string | undefined }[] = [
  { id: "general", label: "General", code: undefined },
  { id: "number", label: "Number", code: "#,##0.00" },
  { id: "currency", label: "Currency", code: "$#,##0.00" },
  { id: "percent", label: "Percent", code: "0%" },
  { id: "date", label: "Date", code: "m/d/yyyy" },
  { id: "time", label: "Time", code: "h:mm AM/PM" },
  { id: "text", label: "Text", code: "@" },
];
/** The toolbar's quick formats as Excel's buttons give them (an English-language Excel's: Accounting with $, its
 *  numFmtId 44; Percent Style; Comma Style, its 43). The file says each one out, so another language's Excel reads
 *  the same thing (styles.ts LOCALE). */
export const QUICK = { money: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)', percent: "0%", comma: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)' } as const;
// Excel's Format Cells list (More formats…): each kind's common codes, and a sample value to show them on
const ACCT = (d: string) => `_($* #,##0${d}_);_($* (#,##0${d});_($* "-"${d ? "??" : ""}_);_(@_)`;
export const MORE_FORMATS: { group: string; codes: string[]; sample: number }[] = [
  { group: "Number", sample: -1234.567, codes: ["0", "0.00", "#,##0", "#,##0.00", "#,##0.00;[Red]#,##0.00", "#,##0.00_);(#,##0.00)", "#,##0.00_);[Red](#,##0.00)"] },
  { group: "Currency", sample: -1234.567, codes: ["$#,##0.00", "$#,##0", "$#,##0.00;[Red]$#,##0.00", "$#,##0.00_);($#,##0.00)", "$#,##0.00_);[Red]($#,##0.00)", "€#,##0.00", "£#,##0.00"] },
  { group: "Accounting", sample: -1234.567, codes: [ACCT(".00"), ACCT(""), "_(€* #,##0.00_);_(€* (#,##0.00);_(€* \"-\"??_);_(@_)"] },
  { group: "Date", sample: 46306.6, codes: ["m/d/yyyy", "mm/dd/yyyy", "d-mmm-yy", "d-mmm", "mmm-yy", "mmmm d, yyyy", "dddd, mmmm d, yyyy", "yyyy-mm-dd", "m/d/yy h:mm", "d/m/yyyy"] },
  { group: "Time", sample: 0.6542, codes: ["h:mm AM/PM", "h:mm:ss AM/PM", "h:mm", "h:mm:ss", "[h]:mm:ss", "mm:ss", "mm:ss.0"] },
  { group: "Percentage", sample: 0.12345, codes: ["0%", "0.0%", "0.00%"] },
  { group: "Fraction", sample: 2.34375, codes: ["# ?/?", "# ??/??", "# ???/???", "# ?/2", "# ?/4", "# ?/8", "# ??/16", "# ?/10", "# ??/100"] },
  { group: "Scientific", sample: 123456.789, codes: ["0.00E+00", "0.0E+00", "##0.0E+0"] },
  { group: "Text", sample: 1234, codes: ["@"] },
  { group: "Special", sample: 4155550123, codes: ["00000", "00000-0000", "[<=9999999]###-####;(###) ###-####", "000-00-0000"] },
];

/** One more or one fewer decimal place in a number format. `sample` decides where General starts from. */
export function changeDecimals(code: string | undefined, delta: number, sample?: Scalar): string | undefined {
  if (!code || code === "General") {
    if (typeof sample !== "number") return delta > 0 ? "0.0" : "0";
    const shown = (general(sample).split(".")[1] ?? "").replace(/E.*$/, "").length, n = Math.max(0, Math.min(15, shown + delta));
    return n ? `0.${"0".repeat(n)}` : "0";
  }
  const kind = formatKind(code);
  if (kind === "date" || kind === "time" || kind === "text" || kind === "other") return code;
  return splitSections(code).map((sec) => {
    const m = /\.([0#?]+)/.exec(sec);
    if (m) { const n = Math.max(0, Math.min(15, m[1].length + delta)); return sec.replace(/\.[0#?]+/, n ? `.${"0".repeat(n)}` : ""); }
    if (delta <= 0) return sec;
    let at = -1, q = false;
    for (let i = 0; i < sec.length; i++) { if (sec[i] === '"') q = !q; else if (!q && /[0#?]/.test(sec[i])) at = i; }
    return at < 0 ? sec : `${sec.slice(0, at + 1)}.${"0".repeat(delta)}${sec.slice(at + 1)}`;
  }).join(";");
}

// ── Reading what was typed (and what a CSV holds) ────────
const NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const GROUPED = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const plain = (t: string): number | null => {
  if (NUM.test(t)) {
    if (/^[+-]?0\d/.test(t)) return null;                      // 007, 02134: a code, not a number
    if (t.replace(/\D/g, "").length > 15 && !/[.eE]/.test(t)) return null; // card / tracking numbers lose digits as numbers
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};
const decimalsOf = (t: string) => (t.split(".")[1] ?? "").replace(/\D.*$/, "").length;
/** A value from text. `nf` is the format that keeps it looking the way it was written (a date, a percent, money). */
export function parseInput(raw: string, d1904?: boolean): { v: Scalar; nf?: string } {
  return withCalendar(d1904, () => readInput(raw));
}
function readInput(raw: string): { v: Scalar; nf?: string } {
  const t = raw.trim();
  if (t === "") return { v: raw === "" ? null : raw };
  if (/^true$/i.test(t)) return { v: true };
  if (/^false$/i.test(t)) return { v: false };
  let n = plain(t);
  if (n !== null) return { v: n };
  if (GROUPED.test(t)) return { v: Number(t.replace(/,/g, "")), nf: decimalsOf(t) ? `#,##0.${"0".repeat(decimalsOf(t))}` : "#,##0" };
  let m: RegExpExecArray | null;
  if ((m = /^([+-]?)\$\s?(.+)$/.exec(t)) || (m = /^\((\$)\s?(.+)\)$/.exec(t))) {
    const body = m[2], neg = m[1] === "-" || t.startsWith("(");
    n = GROUPED.test(body) && !/^[+-]/.test(body) ? Number(body.replace(/,/g, "")) : /^[+-]/.test(body) ? null : plain(body);
    if (n !== null && !/e/i.test(body)) return { v: neg ? -n : n, nf: decimalsOf(body) ? "$#,##0.00" : "$#,##0" };
  }
  if ((m = /^(.+?)\s?%$/.exec(t))) {
    n = plain(m[1]);
    if (n !== null && !/e/i.test(m[1])) { const d = decimalsOf(m[1]); const pct = Number(`${n}e-2`); return { v: Number.isFinite(pct) ? pct : n / 100, nf: d ? `0.${"0".repeat(d)}%` : "0%" }; }
  }
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t))) {
    const [y, mo, d, H, M, S] = m.slice(1).map((x) => Number(x ?? 0));
    if (validDate(y, mo, d) && H < 24 && M < 60 && S < 60) return { v: dateSerial(y, mo, d, H, M, S), nf: m[4] === undefined ? "yyyy-mm-dd" : m[6] === undefined ? "yyyy-mm-dd h:mm" : "yyyy-mm-dd h:mm:ss" };
  }
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/.exec(t))) {
    const mo = Number(m[1]), d = Number(m[2]), y = m[3].length === 2 ? (Number(m[3]) < 30 ? 2000 : 1900) + Number(m[3]) : Number(m[3]);
    if (validDate(y, mo, d)) return { v: dateSerial(y, mo, d), nf: m[3].length === 2 ? "m/d/yy" : "m/d/yyyy" };
  }
  if ((m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?$/i.exec(t))) {
    let H = Number(m[1]);
    const M = Number(m[2]), S = Number(m[3] ?? 0), ap = m[4]?.toLowerCase();
    if (M < 60 && S < 60 && (ap ? H >= 1 && H <= 12 : H < 24)) {
      if (ap) H = (H % 12) + (ap === "pm" ? 12 : 0);
      return { v: (H * 3600 + M * 60 + S) / 86400, nf: ap ? (m[3] ? "h:mm:ss AM/PM" : "h:mm AM/PM") : m[3] ? "h:mm:ss" : "h:mm" };
    }
  }
  return { v: raw };
}
/** Text for a value that reads back as the same value: what CSV and the clipboard get. */
export function exportText(v: Scalar, nf: string | undefined, d1904?: boolean): string {
  return withCalendar(d1904, () => textFor(v, nf));
}
function textFor(v: Scalar, nf: string | undefined): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "string") return v;
  if (nf && nf !== "General") {
    const shown = formatValue(v, nf).text.trim(), back = parseInput(shown).v;
    if (typeof back === "number" && Math.abs(back - v) <= 1e-9 * Math.max(1, Math.abs(v))) return shown;
    if (isDateFormat(nf)) return formatValue(v, v % 1 === 0 ? "yyyy-mm-dd" : v < 1 ? "h:mm:ss" : "yyyy-mm-dd h:mm:ss").text;
  }
  return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(15)));
}
