// Calculated and formatted form fields, without running JavaScript. No DOM, no pdf-lib.
// A PDF form's totals and formats are scripts (ISO 32000-1 §12.7.5.3 calculation order, §12.6.3 the field's additional
// actions: /C calculate, /F format, /K keystroke, /V validate). Nearly every form uses the same few built-in helpers
// that Acrobat's forms tools write, documented in Adobe's Acrobat JavaScript reference and its help on calculating
// field values. This file recognises those helpers by their names and arguments and does what they're documented to do:
//   - calculate: AFSimple_Calculate("SUM" | "AVG" | "PRD" | "MIN" | "MAX", fields), and simplified field notation
//     (the expression Acrobat keeps between /** BVCALC and EVCALC **/);
//   - format and keystroke: AFNumber_*, AFPercent_*, AFDate_*Ex, AFTime_*, AFSpecial_*.
// A script is one of these only when it is exactly one call to the helper (white space and a closing semicolon
// aside; round 18); anything more in it (`event.value *= 1.1` after a total) makes it a script this doesn't run, and
// says so (`scripted`): the field stays one anyone types in. Nothing here evaluates code: SFN is parsed by a small
// arithmetic grammar, and only numbers and field names come out of it. Each format has one reader (`readAs`), used
// both to check what's typed (`typedProblem`) and to show it (`formatValue`), so whatever passes shows as typed.
import { acrobatDate, daysIn, formatDate, parseDate, put, type Cal } from "./model.ts";

export type CalcOp = "SUM" | "AVG" | "PRD" | "MIN" | "MAX";
export type Calc = { kind: "simple"; op: CalcOp; fields: string[] } | { kind: "sfn"; expr: string };
export type Format =
  | { kind: "number"; dec: number; sep: number; neg: number; curr: string; prepend: boolean }
  | { kind: "percent"; dec: number; sep: number; prepend?: boolean }
  | { kind: "date"; fmt: string }
  | { kind: "time"; fmt: string }
  | { kind: "special"; style: number | string };
/** AFRange_Validate's bounds: a number at least `lo` and at most `hi` (each only when its flag is on). */
export type Range = { lo?: number; hi?: number };
export type Actions = { calc?: Calc; format?: Format; keystroke?: Format; range?: Range; scripted: string[] }; // scripted: which actions are scripts this can't run

const args = (s: string): string[] => { // the arguments of a call, as source text, split at top-level commas
  const out: string[] = []; let depth = 0, cur = "", q = "";
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q && !cur.endsWith("\\" + q)) q = ""; continue; }
    if (ch === "\"" || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
};
const str = (a: string | undefined) => { const m = a?.match(/^(["'])([\s\S]*)\1$/); return m ? m[2].replace(/\\(.)/g, "$1") : undefined; };
const int = (a: string | undefined, d = 0) => { const n = parseInt(a ?? "", 10); return isFinite(n) ? n : d; };
const bool = (a: string | undefined) => a === "true" || a === "1";
/** An argument written as a value, a number, a string or true / false (round 29: a helper is the standard one only
 *  when every argument is, as a calculation's list must be; anything else is worked out as the script runs). */
const literal = (a: string) => /^[-+]?(\d+\.?\d*|\.\d+)$/.test(a) || /^(["'])(?:\\[\s\S]|(?!\1)[^\\\n])*\1$/.test(a) || a === "true" || a === "false";
/** A script that is exactly one call (round 18): its function's name and its arguments, white space and a closing
 *  semicolon aside; null when the script is anything more or less (another statement, a comment, two calls). */
function soleCall(js: string): { name: string; args: string[] } | null {
  const m = js.match(/^\s*([A-Za-z_$][\w$]*)\s*\(/);
  if (!m) return null;
  let k = m[0].length, depth = 1, q = "";
  const start = k;
  for (; k < js.length && depth; k++) { const ch = js[k]; if (q) { if (ch === "\\") { k++; continue; } if (ch === q) q = ""; continue; } if (ch === "\"" || ch === "'") q = ch; else if (ch === "(" || ch === "[") depth++; else if (ch === ")" || ch === "]") depth--; }
  if (depth || !/^\s*;?\s*$/.test(js.slice(k))) return null;
  return { name: m[1], args: args(js.slice(start, k - 1)) };
}
/** A list of field names as AFSimple_Calculate takes them: new Array("a", "b"), ["a", "b"] or "a, b". */
/** Round 19: only a list written out in full (new Array("a", "b"), ["a", "b"] or "a, b") counts; anything else
 *  (["a"].concat(["b"]), a variable, an empty list) is null, and the calculation is a script this doesn't run. */
function names(a: string | undefined): string[] | null {
  if (!a) return null;
  const t = a.trim(), list = t.match(/^new\s+Array\s*\(([\s\S]*)\)$/) ?? t.match(/^\[([\s\S]*)\]$/);
  if (list) {
    const items = args(list[1]), out = items.map(str);
    return items.length && out.every((x): x is string => !!x && x.trim() !== "") ? out : null;
  }
  const s = str(t);
  const out = s?.split(",").map((x) => x.trim()).filter(Boolean) ?? [];
  return out.length ? out : null;
}
/** The AFDate_Format / AFDate_Keystroke patterns by index (Acrobat's forms tools list them in this order). */
export const AF_DATES = ["m/d", "m/d/yy", "mm/dd/yy", "mm/yy", "d-mmm", "d-mmm-yy", "dd-mmm-yy", "yy-mm-dd", "mmm-yy", "mmmm-yy", "mmm d, yyyy", "mmmm d, yyyy", "m/d/yy h:MM tt", "m/d/yy HH:MM"];
/** The AFTime_Format / AFTime_Keystroke patterns by index. */
export const AF_TIMES = ["HH:MM", "h:MM tt", "HH:MM:ss", "h:MM:ss tt"];
/** The format a format or keystroke script is, when it's exactly one call to a helper this knows; undefined otherwise
 *  (a script this doesn't run). */
function formatOf(js: string): Format | undefined {
  const c = soleCall(js);
  if (!c || !c.args.every(literal)) return undefined; // (round 29: AFNumber_Format(2, 0, 0, 0, this.getField("Currency").value) is a script)
  const a = c.args;
  switch (c.name) {
    case "AFNumber_Format": case "AFNumber_Keystroke": return { kind: "number", dec: int(a[0], 2), sep: int(a[1]), neg: int(a[2]), curr: str(a[4]) ?? "", prepend: a[5] === undefined ? true : bool(a[5]) };
    case "AFPercent_Format": case "AFPercent_Keystroke": return { kind: "percent", dec: int(a[0], 2), sep: int(a[1]), ...(bool(a[2]) ? { prepend: true } : {}) };
    case "AFDate_FormatEx": case "AFDate_KeystrokeEx": { const f = str(a[0]); return f ? { kind: "date", fmt: f } : undefined; }
    case "AFDate_Format": case "AFDate_Keystroke": { const f = AF_DATES[int(a[0], -1)]; return f ? { kind: "date", fmt: f } : undefined; }
    case "AFTime_FormatEx": case "AFTime_KeystrokeEx": { const f = str(a[0]); return f ? { kind: "time", fmt: f } : undefined; }
    case "AFTime_Format": case "AFTime_Keystroke": { const f = AF_TIMES[int(a[0], -1)]; return f ? { kind: "time", fmt: f } : undefined; }
    case "AFSpecial_Format": case "AFSpecial_Keystroke": { const n = int(a[0], -1); return n >= 0 && n <= 3 ? { kind: "special", style: n } : undefined; }
    case "AFSpecial_KeystrokeEx": { const m = str(a[0]); return m ? { kind: "special", style: m } : undefined; }
  }
  return undefined;
}
/** The calculation a calculate script is, when it's exactly a standard one: one AFSimple_Calculate call, or simplified
 *  field notation as Acrobat writes it (its expression between BVCALC and EVCALC, then `event.value = ` the same
 *  expression with each field read by AFMakeNumber(getField("…").value), and nothing else). */
function calcOf(js: string): Calc | undefined {
  const sfn = js.match(/^\s*\/\*\*\s*BVCALC\s+([\s\S]*?)\s+EVCALC\s*\*\*\/([\s\S]*)$/);
  if (sfn) {
    const toks = lex(sfn[1]);
    if (!toks || !parseSfn(sfn[1])) return undefined;
    const js2 = `event.value=${toks.map((t) => (t.t === "name" ? `AFMakeNumber(getField(${JSON.stringify(t.v)}).value)` : t.t === "num" ? t.raw : String(t.v))).join("")}`;
    const rest = sfn[2].replace(/\s+/g, "").replace(/;$/, "").replace(/'/g, "\"");
    return rest === js2.replace(/\s+/g, "") ? { kind: "sfn", expr: sfn[1] } : undefined;
  }
  const c = soleCall(js);
  if (c?.name === "AFSimple_Calculate" && /^["'](SUM|AVG|PRD|MIN|MAX)["']$/.test(c.args[0] ?? "") && c.args.length === 2) { const fields = names(c.args[1]); return fields ? { kind: "simple", op: str(c.args[0]) as CalcOp, fields } : undefined; }
  return undefined;
}

/** AFRange_Validate(bGreaterThan, nGreaterThan, bLessThan, nLessThan), exactly that call with literal arguments (round
 *  19: it's enforced): each bound when its flag is true, both inclusive, as the forms tools' "value must be greater than
 *  or equal to … and less than or equal to …". Null otherwise. */
function rangeOf(js: string): Range | null {
  const c = soleCall(js);
  if (c?.name !== "AFRange_Validate" || c.args.length !== 4) return null;
  const b = (x: string) => (x === "true" ? true : x === "false" ? false : null), n = (x: string) => (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(x) ? parseFloat(x) : null);
  const [gt, lo, lt, hi] = [b(c.args[0]), n(c.args[1]), b(c.args[2]), n(c.args[3])];
  if (gt === null || lt === null || (gt && lo === null) || (lt && hi === null)) return null;
  return { ...(gt ? { lo: lo! } : {}), ...(lt ? { hi: hi! } : {}) };
}
/** Read a field's additional actions (the scripts' text, by key: C, F, K, V). */
export function readActions(js: { C?: string; F?: string; K?: string; V?: string }): Actions {
  const out: Actions = { scripted: [] };
  if (js.C?.trim()) { const c = calcOf(js.C); if (c) out.calc = c; else out.scripted.push("calculate"); }
  if (js.F?.trim()) { const f = formatOf(js.F); if (f) out.format = f; else out.scripted.push("format"); }
  if (js.K?.trim()) { const f = formatOf(js.K); if (f) out.keystroke = f; else if (!out.format) out.scripted.push("keystroke"); }
  if (js.V?.trim()) { const r = rangeOf(js.V); if (r) out.range = r; else out.scripted.push("validate"); }
  return out;
}

// ── Numbers the way Acrobat's helpers read them (round 20: from the AF oracle's answers) ──
/** A field's text as Acrobat's number formats and totals read it (worked out from Acrobat 26's answers in the AF
 *  oracle; no code of Acrobat's read): its runs of digits. None: no number (null). One: that whole number, or a
 *  fraction when a point or a comma stands right before it (".5"). Two: the first whole and the second its fraction,
 *  whatever stands between ("1234,5" and "12,34" are 1234.5 and 12.34, "1e3" is 1.3). More: not a number (NaN:
 *  "1,234.5", "1.234,5", "1.2.3"). Negative when a minus sign stands anywhere in it ("12-", "$-12"); parentheses and
 *  currency signs say nothing ("(12)" is 12). */
export function acrobatNumber(s: string): number | null {
  const runs = [...String(s ?? "").matchAll(/\d+/g)];
  if (!runs.length) return null;
  if (runs.length > 2) return NaN;
  const n = runs.length === 2 ? Number(`${runs[0][0]}.${runs[1][0]}`) : /[.,]/.test(s[runs[0].index! - 1] ?? "") ? Number(`0.${runs[0][0]}`) : Number(runs[0][0]);
  return s.includes("-") ? -n : n;
}
/** A field's text as a total reads it (Acrobat's AFMakeNumber, as the oracle answered): no number is 0, not a number
 *  stays NaN (and so does the total: Acrobat shows NaN). */
export const toNumber = (s: string): number => acrobatNumber(s) ?? 0;
/** A number written out in full, never with an exponent (round 21: 1e-7 is 0.0000001, 1.5e21 is
 *  1500000000000000000000), the shortest digits that read back as that very number: a total stored so is read back
 *  exactly by the reading a typed value gets (`acrobatNumber`, where "1e-7" would be 1.7). NaN and ±Infinity as named. */
export function plainNumber(n: number): string {
  const s = String(n), m = s.match(/^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/);
  if (!m) return s;
  const [, sign, lead, rest = "", e] = m, digits = lead + rest, exp = +e;
  if (exp < 0) return `${sign}0.${"0".repeat(-exp - 1)}${digits}`;
  const point = 1 + exp;
  return sign + (digits.length <= point ? digits + "0".repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`);
}
/** AFSimple_Calculate's total as Acrobat keeps it: rounded to 6 decimal places (5 / 3 is 1.666667, 0.1 + 0.2 is 0.3). */
const round6 = (n: number) => (isFinite(n) ? Math.sign(n) * Math.round(Math.abs(n) * 1e6) / 1e6 + 0 : n);
/** A total from AFSimple_Calculate as stored: rounded to 6 places, written in full; NaN as NaN. */
export const numberText = (n: number) => plainNumber(round6(n));
/** A total in simplified field notation as stored: the number as JavaScript works it out (0.1 + 0.2 is
 *  0.30000000000000004, 7 / 0 is Infinity), written in full. */
export const sfnText = (n: number) => plainNumber(n);

// ── Simplified field notation: + - * / ( ), numbers, field names (a space or symbol in a name is escaped with \) ──
type Tok = { t: "num"; v: number; raw: string } | { t: "name"; v: string } | { t: "op"; v: string }; // (a number keeps its text: 0.0000001 is never written back as 1e-7)
function lex(expr: string): Tok[] | null {
  const out: Tok[] = [];
  for (let i = 0; i < expr.length;) {
    const c = expr[i];
    if (/\s/.test(c)) { i++; continue; }
    if ("+-*/()".includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
    if (/[\d.]/.test(c)) { const m = expr.slice(i).match(/^\d*\.?\d+(?:[eE][+-]?\d+)?/); if (!m) return null; out.push({ t: "num", v: parseFloat(m[0]), raw: m[0] }); i += m[0].length; continue; }
    let name = "";
    while (i < expr.length && !/[\s+\-*/()]/.test(expr[i])) { if (expr[i] === "\\" && i + 1 < expr.length) { name += expr[i + 1]; i += 2; } else name += expr[i++]; }
    if (!name) return null;
    out.push({ t: "name", v: name });
  }
  return out;
}
type Node = { n: number } | { f: string } | { op: string; a: Node; b?: Node };
export function parseSfn(expr: string): Node | null {
  const toks = lex(expr);
  if (!toks || !toks.length) return null;
  let k = 0;
  const peek = () => toks[k], take = () => toks[k++];
  const primary = (): Node | null => {
    const t = take();
    if (!t) return null;
    if (t.t === "num") return { n: t.v };
    if (t.t === "name") return { f: t.v };
    if (t.v === "(") { const e = sum(); if (!e || take()?.v !== ")") return null; return e; }
    if (t.v === "-" || t.v === "+") { const e = primary(); return e ? { op: t.v === "-" ? "neg" : "pos", a: e } : null; }
    return null;
  };
  const product = (): Node | null => { let a = primary(); while (a && peek()?.t === "op" && (peek()!.v === "*" || peek()!.v === "/")) { const op = String(take()!.v), b = primary(); if (!b) return null; a = { op, a, b }; } return a; };
  const sum = (): Node | null => { let a = product(); while (a && peek()?.t === "op" && (peek()!.v === "+" || peek()!.v === "-")) { const op = String(take()!.v), b = product(); if (!b) return null; a = { op, a, b }; } return a; };
  const e = sum();
  return e && k === toks.length ? e : null;
}
const sfnNames = (n: Node): string[] => ("f" in n ? [n.f] : "op" in n ? [...sfnNames(n.a), ...(n.b ? sfnNames(n.b) : [])] : []);
function evalSfn(n: Node, get: (name: string) => number): number {
  if ("n" in n) return n.n;
  if ("f" in n) return get(n.f);
  const a = evalSfn(n.a, get), b = n.b ? evalSfn(n.b, get) : 0;
  switch (n.op) { case "+": return a + b; case "-": return a - b; case "*": return a * b; case "/": return a / b; case "neg": return -a; default: return a; } // (as JavaScript works it out: 7 / 0 is Infinity, as in Acrobat)
}
/** The fields a calculation reads (a name also means every field under it: "qty" → "qty.0", "qty.1"…). */
export const calcInputs = (c: Calc) => (c.kind === "simple" ? c.fields : sfnNames(parseSfn(c.expr)!));

/** Work out every calculated field, in the form's calculation order. `values` are the fields' current texts; returns
 *  the new texts of the calculated ones (as a reader stores them in /V: plain numbers). */
export function recalc(calcs: { name: string; calc: Calc }[], values: Record<string, string>, all: string[]): Record<string, string> {
  // (round 22) every lookup by a field's name goes through a Map: a field called "constructor" or "__proto__" is a
  // name like any other (`x in worked` found Object.prototype's constructor, and the total broke)
  const v = new Map(Object.entries(values)), out: Record<string, string> = {}, worked = new Map<string, number>(), names = new Set(all);
  const expand = (n: string) => (names.has(n) ? [n] : all.filter((x) => x.startsWith(n + ".")));
  // (round 20) each value as Acrobat reads it, whatever the field's format; (round 21) a total worked out in this pass
  // is read as the number it is, as Acrobat's fields hand a calculation's number on, never its text again
  const num = (n: string) => expand(n).map((x) => worked.get(x) ?? toNumber(v.get(x) ?? ""));
  for (const { name, calc } of calcs) {
    let r: number;
    if (calc.kind === "simple") {
      const xs = calc.fields.flatMap(num);
      r = !xs.length ? 0 : calc.op === "SUM" ? xs.reduce((a, b) => a + b, 0) : calc.op === "PRD" ? xs.reduce((a, b) => a * b, 1) : calc.op === "AVG" ? xs.reduce((a, b) => a + b, 0) / xs.length : calc.op === "MIN" ? Math.min(...xs) : Math.max(...xs);
      worked.set(name, round6(r)); v.set(name, numberText(r)); put(out, name, numberText(r));
    } else {
      const tree = parseSfn(calc.expr);
      if (!tree) continue;
      r = evalSfn(tree, (n) => num(n).reduce((a, b) => a + b, 0));
      worked.set(name, r); v.set(name, sfnText(r)); put(out, name, sfnText(r));
    }
  }
  return out;
}
/** A standard calculation's script with every field name it reads put through `map` (round 24: a calculation in a
 *  combined file reads only its own source's fields), written the way Acrobat writes it; null when the script isn't
 *  a standard calculation (one the OS doesn't run keeps its own words). A name `map` gives null for (its field didn't
 *  come across) is never written (round 25: a reader's getField would give null and the script would stop): in
 *  simplified field notation it's 0, in AFSimple_Calculate's list it's left out, both what reading nothing gives; a
 *  list left with nothing is the notation's 0. */
export function remapCalc(js: string, map: (name: string) => string | null): string | null {
  const c = calcOf(js);
  if (!c) return null;
  const q = (s: string) => JSON.stringify(s);
  if (c.kind === "simple") {
    const kept = c.fields.map(map).filter((f): f is string => f !== null);
    return kept.length ? `AFSimple_Calculate(${q(c.op)}, new Array (${kept.map(q).join(", ")}));` : "/** BVCALC 0 EVCALC **/ event.value = 0;";
  }
  const toks = lex(c.expr)!, esc = (n: string) => n.replace(/[\s+\-*/()\\]/g, (ch) => `\\${ch}`), to = toks.map((t) => (t.t === "name" ? map(t.v) : undefined));
  const expr = toks.map((t, i) => (t.t === "name" ? (to[i] === null ? "0" : esc(to[i]!)) : t.t === "num" ? t.raw : String(t.v))).join(" ");
  const body = toks.map((t, i) => (t.t === "name" ? (to[i] === null ? "0" : `AFMakeNumber(getField(${q(to[i]!)}).value)`) : t.t === "num" ? t.raw : String(t.v))).join(" ");
  return `/** BVCALC ${expr} EVCALC **/ event.value = ${body};`;
}

// ── One reader per format (round 18): what a value means, or null when the format doesn't take it ──
/** The group and decimal marks of AFNumber's sepStyle: 0 1,234.56; 1 1234.56; 2 1.234,56; 3 1234,56; 4 1'234.56. */
const MARKS: [string, string][] = [[",", "."], ["", "."], [".", ","], ["", ","], ["'", "."]];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A number typed for AFNumber or AFPercent: an optional sign (or the whole in parentheses), the format's own currency
 *  symbol before or after (a number format only), digits grouped in threes by the style's group mark or not at all,
 *  and at most one of its decimal marks. "1.2.3", "12,34" and "1,234.5" in a 1.234,56 field are no numbers. */
function readNumber(value: string, sep: number, curr: string): number | null {
  let t = value.trim(), neg = false, signed = false;
  if (/^\(.*\)$/.test(t)) { neg = signed = true; t = t.slice(1, -1).trim(); }
  const sign = () => { if (/^[-+]/.test(t)) { if (signed) return false; signed = true; neg = t[0] === "-"; t = t.slice(1).trim(); } return true; }; // (round 19: one sign at most, as AFNumber_Keystroke takes: ++12 and (-5) aren't numbers)
  if (!sign()) return null;
  if (curr && t.startsWith(curr)) t = t.slice(curr.length).trim();
  else if (curr && t.endsWith(curr)) t = t.slice(0, -curr.length).trim();
  if (!sign()) return null;
  // a 1.234,56 or 1234,56 field: written its way when there's a comma in it, else as numbers are stored (1234.56:
  // what a calculation and a reader write into the field), as AFMakeNumber reads it
  const [g, d] = (sep === 2 || sep === 3) && !t.includes(",") ? ["", "."] : MARKS[sep] ?? MARKS[0], D = esc(d);
  const body = g ? `(?:\\d{1,3}(?:${esc(g)}\\d{3})+|\\d+)` : "\\d+";
  if (!new RegExp(`^(?:${body}(?:${D}\\d*)?|${D}\\d+)$`).test(t)) return null;
  const n = parseFloat(t.split(g || "\u0000").join("").replace(d, "."));
  return isFinite(n) ? (neg ? -n : n) : null;
}
type Special = { digits: string; text: string };
/** A ZIP, ZIP+4, phone or Social Security number (AFSpecial 0–3): exactly its digits, with only the separators it's
 *  written with (a ZIP+4's - or space, a phone's ( ) - . and spaces, an SSN's - or spaces), else null; and a mask of
 *  AFSpecial_KeystrokeEx (9 a digit, A a letter, O either, X anything; its other characters written as they are). */
function readSpecial(value: string, style: number | string): Special | null {
  const v = value.trim();
  if (typeof style === "string") {
    const slots = Array.from(style).filter((c) => "9AOX".includes(c)), lits = new Set(Array.from(style).filter((c) => !"9AOX".includes(c)));
    const fits = (c: string, k: string) => (k === "9" ? /\d/.test(c) : k === "A" ? /[A-Za-z]/.test(c) : k === "O" ? /[A-Za-z0-9]/.test(c) : true);
    const chars = Array.from(v).length === style.length && Array.from(style).every((k, i) => ("9AOX".includes(k) ? fits(Array.from(v)[i], k) : Array.from(v)[i] === k)) ? Array.from(style).flatMap((k, i) => ("9AOX".includes(k) ? [Array.from(v)[i]] : [])) : Array.from(v).filter((c) => !lits.has(c));
    if (chars.length !== slots.length || !chars.every((c, i) => fits(c, slots[i]))) return null;
    let k = 0; return { digits: chars.join(""), text: Array.from(style).map((c) => ("9AOX".includes(c) ? chars[k++] : c)).join("") };
  }
  const m = style === 0 ? v.match(/^(\d{5})$/) : style === 1 ? v.match(/^(\d{5})[- ]?(\d{4})$/) : style === 3 ? v.match(/^(\d{3})[- ]?(\d{2})[- ]?(\d{4})$/)
    : v.match(/^\((\d{3})\) ?(\d{3})[-. ]?(\d{4})$/) ?? v.match(/^(\d{3})[-. ]?(\d{3})[-. ]?(\d{4})$/) ?? v.match(/^(\d{3})[-. ]?(\d{4})$/);
  if (!m) return null;
  const d = m.slice(1).join("");
  const text = style === 0 ? d : style === 1 ? `${d.slice(0, 5)}-${d.slice(5)}` : style === 3 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : `${d.slice(0, 3)}-${d.slice(3)}`;
  return { digits: d, text };
}
/** What a value means under a format (the one reader both the check and the display use), or null when the format
 *  doesn't take it. */
export function readAs(value: string, f: Format): { n: number } | { date: Cal } | Special | null {
  if (f.kind === "number") { const n = readNumber(value, f.sep, f.curr); return n === null ? null : { n }; }
  if (f.kind === "percent") { const n = readNumber(value, f.sep, ""); return n === null ? null : { n }; }
  if (f.kind === "date" || f.kind === "time") { const d = parseDate(value, f.fmt); return d ? { date: d } : null; }
  return readSpecial(value, f.style);
}
function group(int: string, sep: string) { return sep ? int.replace(/\B(?=(\d{3})+(?!\d))/g, sep) : int; }
/** A number's digits as AFNumber writes them: its size rounded to `dec` places, half away from zero (999999.995 is
 *  1,000,000.00, as Acrobat answers), grouped and pointed the sepStyle's way, no sign. */
function numberWith(n: number, dec: number, sep: number): string {
  const places = Math.max(0, Math.min(10, dec)), k = 10 ** places;
  const [i, f] = (Math.round(Math.abs(n) * k) / k).toFixed(places).split("."), [g, point] = MARKS[sep] ?? MARKS[0];
  return group(i, g) + (f ? point + f : "");
}
/** AFSpecial_Format 0–3 as Acrobat shows a value (round 20, from the oracle): its digits, in the mask's places, the
 *  mask's marks always written (a ZIP+4 of "1234" is "1234-", of "abc" "-"); a phone number of ten digits or more in
 *  (999) 999-9999, else 999-9999; what's past the mask left out. */
function specialShown(value: string, style: number): string {
  const d = value.replace(/\D/g, "");
  if (style === 0) return d.slice(0, 5);
  if (style === 1) return `${d.slice(0, 5)}-${d.slice(5, 9)}`;
  if (style === 2) return d.length >= 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6, 10)}` : `${d.slice(0, 3)}-${d.slice(3, 7)}`;
  return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5, 9)}`;
}
/** The value as the field shows it in Acrobat, and whether Acrobat shows it red (round 20: every format as Acrobat 26
 *  answered in the AF oracle, for any value, the ones this editor refuses too). AFNumber: the value as Acrobat reads it
 *  (`acrobatNumber`), rounded, grouped, with the currency symbol inside the sign; a negative (one that rounds to
 *  nothing too: -0.004 is -0.00) by its negStyle: 0 a minus sign, 1 red, 2 parentheses, 3 both; no number shows
 *  nothing, not a number "nan". AFPercent: × 100 with its sign (after the % when it comes first), no number 0%, not a
 *  number nan%. A date or time as Acrobat reads it (`acrobatDate`), nothing when it can't. AFSpecial 0–3: the digits in
 *  the mask (`specialShown`); AFSpecial_KeystrokeEx's mask as a format: the value as it is. An empty field shows
 *  nothing. */
export function formatValue(value: string, f: Format | undefined): { text: string; red: boolean } {
  if (!f || value === "" || value === undefined) return { text: value ?? "", red: false };
  if (f.kind === "number" || f.kind === "percent") {
    const n0 = acrobatNumber(value);
    if (f.kind === "number" && n0 === null) return { text: "", red: false };
    const n = n0 ?? 0, curr = f.kind === "number" ? f.curr : "", put = (body: string) => (curr ? (f.prepend ? curr + body : body + curr) : body);
    if (isNaN(n)) return { text: f.kind === "number" ? put("nan") : f.prepend ? "%nan" : "nan%", red: false };
    if (f.kind === "percent") { const body = numberWith(n * 100, f.dec, f.sep), sign = n < 0 ? "-" : ""; return { text: f.prepend ? `%${sign}${body}` : `${sign}${body}%`, red: false }; }
    const cur = put(numberWith(n, f.dec, f.sep));
    if (!(n < 0)) return { text: cur, red: false };
    return f.neg === 0 ? { text: "-" + cur, red: false } : f.neg === 1 ? { text: cur, red: true } : f.neg === 2 ? { text: `(${cur})`, red: false } : { text: `(${cur})`, red: true };
  }
  if (f.kind === "date" || f.kind === "time") { const c = acrobatDate(value, f.fmt); return { text: c ? formatDate(c, f.fmt) : "", red: false }; }
  return { text: typeof f.style === "number" ? specialShown(value, f.style) : value, red: false };
}
/** Whether Acrobat reads a value as this editor does (round 20: a value the editor takes is one Acrobat shows the same:
 *  the number, the date and time, the special number in its mask). */
function readAlike(value: string, f: Format, r: NonNullable<ReturnType<typeof readAs>>): boolean {
  if ("n" in r) return acrobatNumber(value) === r.n;
  if ("date" in r) { const c = acrobatDate(value, f.kind === "date" || f.kind === "time" ? f.fmt : ""); return !!c && c.y === r.date.y && c.mo === r.date.mo && c.d === r.date.d && c.H === r.date.H && c.M === r.date.M && c.S === r.date.S; }
  return f.kind !== "special" || typeof f.style !== "number" || specialShown(value, f.style) === r.text;
}
/** Whether typed text is what a field's format or keystroke helper takes (what a reader refuses as it's typed), and
 *  is read by Acrobat as it's read here: 1,234.5 in a number field (Acrobat: not a number), (12) (Acrobat: 12, not -12)
 *  or 1/2/26 in a yyyy field (Acrobat: no date) is refused, never stored to show otherwise in Acrobat. Whether
 *  Acrobat's own keystroke check takes them is unverified (the oracle can't ask it: its refusals raise an alert). */
export function keystrokeOk(value: string, f: Format | undefined): string | null {
  if (!f || value === "") return null;
  const r = readAs(value, f);
  if (r && readAlike(value, f, r)) return null;
  if (f.kind === "number" || f.kind === "percent") {
    if (!r) return "isn't a number";
    const n = acrobatNumber(value);
    return n === null || isNaN(n) ? "isn't a number Acrobat reads (type it without thousands separators)" : `is read by Acrobat as ${n} (type a minus sign for a negative number, one decimal mark, no thousands separators)`;
  }
  if (f.kind === "date") return `isn't a date written ${f.fmt}`;
  if (f.kind === "time") return `isn't a time written ${f.fmt}`;
  return typeof f.style === "number" ? ["isn't a 5-digit ZIP code", "isn't a ZIP+4 code", "isn't a phone number", "isn't a Social Security number"][f.style] ?? "isn't what this field takes" : `doesn't fit ${f.style}`;
}
/** What's wrong with text typed into a field, or null (round 17's follow-up: one rule for the editor, which shows it at
 *  the field as it's typed, and for a save, which refuses it): more characters than its /MaxLen (a comb's boxes), or
 *  not what its standard keystroke or format helper takes (a date, a number, a ZIP code…). A field whose helper is a
 *  script this doesn't run takes anything. */
export function typedProblem(value: string, f: { maxLength?: number; comb?: boolean; keystroke?: Format; format?: Format; range?: Range }): string | null {
  const len = Array.from(value).length;
  if (f.maxLength !== undefined && len > f.maxLength) return `it takes at most ${f.maxLength} character${f.maxLength === 1 ? "" : "s"}${f.comb ? " (one per box)" : ""}`;
  const bad = keystrokeOk(value, f.keystroke ?? f.format);
  if (bad) return `"${value}" ${bad}`;
  // (round 19) a comb shows what its format writes, one character a box: more than it has boxes can't be shown
  const shown = f.format && value ? formatValue(value, f.format).text : value;
  if (f.comb && f.maxLength !== undefined && Array.from(shown).length > f.maxLength) return `"${value}" is shown as "${shown}", more characters than its ${f.maxLength} boxes`;
  // (round 19) AFRange_Validate: a number within its bounds, both inclusive
  if (f.range && value !== "") {
    const fm = f.keystroke ?? f.format, n = fm && (fm.kind === "number" || fm.kind === "percent") ? readNumber(value, fm.sep, fm.kind === "number" ? fm.curr : "") : readNumber(value, 0, "");
    const { lo, hi } = f.range, both = lo !== undefined && hi !== undefined;
    if (n === null) return `"${value}" isn't a number`;
    if ((lo !== undefined && n < lo) || (hi !== undefined && n > hi)) return `"${value}" must be ${both ? `from ${lo} to ${hi}` : lo !== undefined ? `${lo} or more` : `${hi} or less`}`;
  }
  return null;
}
/** An ISO date (YYYY-MM-DD) or date and time (YYYY-MM-DDTHH:MM, seconds too) written the way a date or time field's
 *  own pattern writes it (an agent's fill: agents needn't format dates form by form); null when it isn't a real ISO
 *  date, undefined when it isn't ISO at all. A pattern without a time drops the time; one with a time and no time
 *  given is midnight. */
export function fromIso(value: string, fmt: string): string | null | undefined {
  const c = isoCal(value);
  return c ? formatDate(c, fmt) : c;
}
/** An ISO date (YYYY-MM-DD, or with THH:MM[:SS]) as the calendar date and time it names; null when it's no real date,
 *  undefined when it isn't written that way. */
export function isoCal(value: string): Cal | null | undefined {
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return undefined;
  const [y, mo, d, H, M, S] = [+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)];
  // (round 19) the calendar date and time as written, never through a clock's Date: 02:30 on the night the clocks go
  // forward stays 02:30, and 29 February 2024 is a day even for a pattern without a year
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo) || H > 23 || M > 59 || S > 59) return null;
  return { y, mo, d, H, M, S };
}
/** Whether `back` (a date read back) is `want` in everything the pattern writes (round 22: compared as dates, never as
 *  the strings they're written as: 2050-01-02 in mm/dd/yy is written 01/02/50, which reads back as 1950). A part
 *  counts as written when changing it changes what the pattern writes. */
export function sameWritten(back: Cal, want: Cal, fmt: string): boolean {
  const base = formatDate(want, fmt), keys = ["y", "mo", "d", "H", "M", "S"] as const;
  const bump = (k: (typeof keys)[number]): Cal => ({ ...want, [k]: k === "y" ? want.y + 1 : k === "mo" ? (want.mo % 12) + 1 : k === "d" ? (want.d % 28) + 1 : k === "H" ? (want.H + 1) % 24 : (want[k] + 1) % 60 });
  return keys.every((k) => formatDate(bump(k), fmt) === base || back[k] === want[k]);
}
/** A date or time typed another way it takes (1/2/26 for mm/dd/yyyy, 1:30 pm for HH:MM), stored the way the field's
 *  format writes it (the value a reader keeps). */
export function normaliseDate(value: string, fmt: string): string { const d = parseDate(value, fmt); return d ? formatDate(d, fmt) : value; }

/** A field's value as a calculation reads it (round 19, as Acrobat's AFSimple_Calculate does: the field's /V): a check box's
 *  or radio button's export value, "Off" when off; text as typed; a list's first choice. */
export function calcText(f: { type: string; value?: unknown; picked?: number; widgets: { on?: string; index?: number; export?: string }[] }): string {
  if (f.type === "checkbox") return f.value ? f.widgets.find((w) => w.on)?.export ?? "Yes" : "Off";
  if (f.type === "radio") { const v = String(f.value ?? ""); if (!v) return "Off"; return (f.widgets.find((w) => w.index === f.picked && w.on === v) ?? f.widgets.find((w) => w.on === v))?.export ?? v; }
  return typeof f.value === "string" ? f.value : Array.isArray(f.value) ? f.value[0] ?? "" : "";
}
