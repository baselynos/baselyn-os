// Formulas as text: reading one into a tree (our own tokenizer and parser), and rewriting the references inside one
// when cells move (fill, paste, inserted or deleted rows and columns, a renamed sheet).
// Rules it keeps: the text a person typed is kept as typed apart from the references that had to change; a reference
// that no longer points anywhere becomes #REF!; nothing here evaluates anything (engine.ts does) or touches the DOM.
import { MAX_COLS, MAX_ROWS, colIndex, colName, moveSpan } from "./model.ts";
import { takes, takesText } from "./fn-syntax.ts";

/** A reference. a = which parts are absolute ($): 1 = first row, 2 = first column, 4 = last row, 8 = last column. */
export type Ref = { sheet?: string; r1: number; c1: number; r2: number; c2: number; a: number; kind: "cell" | "range" | "cols" | "rows" };
/** A structured reference to an Excel table (ECMA-376 Part 1, 18.17): Sales[Qty], Sales[[#This Row],[Qty]],
 *  Sales[#All], Sales[[Jan]:[Mar]], [@Qty] inside the table. table: its name (none: the table the formula sits in);
 *  items: which rows, in lower case ("#all", "#data", "#headers", "#totals", "#this row"; none = the data rows);
 *  c1 / c2: the first and last column by name (none: every column). */
export type SRef = { table?: string; items: string[]; c1?: string; c2?: string };
export type Node =
  | { t: "num"; v: number } | { t: "str"; v: string } | { t: "bool"; v: boolean } | { t: "err"; v: string } | { t: "empty" }
  | { t: "ref"; ref: Ref } | { t: "name"; v: string } | { t: "sref"; s: SRef } | { t: "spill"; ref: Ref }
  | { t: "un"; op: string; x: Node } | { t: "bin"; op: string; a: Node; b: Node }
  | { t: "fn"; name: string; args: Node[] } | { t: "arr"; rows: Node[][] }
  | { t: "call"; f: Node; args: Node[] }; // a LAMBDA called where it's made: LAMBDA(x,x+1)(41)
export type Parsed = { ast: Node | null; refs: Ref[]; fns: string[]; names: string[]; srefs: SRef[] };

export type Tok = { k: "num" | "str" | "err" | "ref" | "sref" | "name" | "op" | "hash" | "(" | ")" | "," | ";" | "{" | "}" | "ws" | "bad"; s: string; ref?: Ref; sref?: SRef; qn?: { sheet: string; name: string } };
const SHEET = "(?:'((?:[^']|'')+)'|([A-Za-z_\\u00C0-\\uFFFF][\\w.\\u00C0-\\uFFFF]*))!";
const CELL = "(\\$?)([A-Za-z]{1,3})(\\$?)([1-9]\\d{0,6})";
const RE = {
  ws: /\s+/y,
  str: /"(?:[^"]|"")*"/y,
  err: new RegExp(`(?:${SHEET})?#(?:REF!|DIV/0!|N/A|NAME\\?|VALUE!|NUM!|NULL!|CIRC!|CALC!|SPILL!)`, "iy"),
  ref: new RegExp(`(?:${SHEET})?(?:${CELL}(?::${CELL})?|(\\$?)([A-Za-z]{1,3}):(\\$?)([A-Za-z]{1,3})|(\\$?)([1-9]\\d{0,6}):(\\$?)([1-9]\\d{0,6}))(?![\\w(.!\\u00C0-\\uFFFF])`, "y"),
  num: /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y,
  name: /[A-Za-z_\\\u00C0-\uFFFF][\w.\\\u00C0-\uFFFF]*/y,
  // a name that belongs to one sheet, named from anywhere: Sheet2!Rate, 'Q3 costs'!Rate
  qname: new RegExp(`${SHEET}([A-Za-z_\\\\\\u00C0-\\uFFFF][\\w.\\\\\\u00C0-\\uFFFF]*)`, "y"),
  op: /<=|>=|<>|[-+*/^&=<>%]/y,
};

function readRef(m: RegExpExecArray): Ref | null {
  const sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2];
  let ref: Ref;
  if (m[4] !== undefined) {
    const c1 = colIndex(m[4]), r1 = Number(m[6]) - 1;
    const two = m[8] !== undefined, c2 = two ? colIndex(m[8]) : c1, r2 = two ? Number(m[10]) - 1 : r1;
    ref = { r1, c1, r2, c2, a: (m[5] ? 1 : 0) | (m[3] ? 2 : 0) | ((two ? m[9] : m[5]) ? 4 : 0) | ((two ? m[7] : m[3]) ? 8 : 0), kind: two ? "range" : "cell" };
  } else if (m[12] !== undefined) ref = { r1: 0, c1: colIndex(m[12]), r2: MAX_ROWS - 1, c2: colIndex(m[14]), a: (m[11] ? 2 : 0) | (m[13] ? 8 : 0), kind: "cols" };
  else ref = { r1: Number(m[16]) - 1, c1: 0, r2: Number(m[18]) - 1, c2: MAX_COLS - 1, a: (m[15] ? 1 : 0) | (m[17] ? 4 : 0), kind: "rows" };
  if (ref.r1 >= MAX_ROWS || ref.r2 >= MAX_ROWS || ref.c1 >= MAX_COLS || ref.c2 >= MAX_COLS) return null;
  if (sheet !== undefined) ref.sheet = sheet;
  return order(ref);
}
function order(ref: Ref): Ref {
  let { r1, c1, r2, c2, a } = ref;
  if (r1 > r2) { [r1, r2] = [r2, r1]; a = (a & ~5) | (a & 1 ? 4 : 0) | (a & 4 ? 1 : 0); }
  if (c1 > c2) { [c1, c2] = [c2, c1]; a = (a & ~10) | (a & 2 ? 8 : 0) | (a & 8 ? 2 : 0); }
  return { ...ref, r1, c1, r2, c2, a };
}

// ── Structured references ────────────────────────────────
const KEYWORDS = new Set(["#all", "#data", "#headers", "#totals", "#this row"]);
/** Where the brackets that open at `i` close ('' escapes the next character, as in a column called "Unit '[kg']"); -1: they don't. */
function closing(src: string, i: number): number {
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    if (ch === "'") { j++; continue; }
    if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) return j;
  }
  return -1;
}
const unescape = (s: string) => s.replace(/'(.)/g, "$1");
/** The inside of a structured reference's brackets as rows and columns; null when it isn't one. */
function readSpec(inner: string): SRef | null {
  const s = inner.trim(), items: string[] = [], cols: string[] = [];
  if (!s) return { items };
  if (s[0] === "#") { const k = s.toLowerCase(); return KEYWORDS.has(k) ? { items: [k] } : null; }
  let rest = s;
  if (s[0] === "@") { items.push("#this row"); rest = s.slice(1).trim(); if (!rest) return { items }; if (rest[0] !== "[") return { items, c1: unescape(rest) }; }
  if (rest[0] !== "[") return /[[\]]/.test(rest.replace(/'./g, "")) ? null : { items, c1: unescape(rest) };
  // a list of [..] parts: keywords, then a column or a column range [A]:[B]
  let i = 0, range = false;
  while (i < rest.length) {
    const ch = rest[i];
    if (ch === " ") { i++; continue; }
    if (ch === "," && !range) { i++; continue; }
    if (ch === ":" && cols.length === 1) { range = true; i++; continue; }
    if (ch !== "[") return null;
    const end = closing(rest, i);
    if (end < 0) return null;
    const part = rest.slice(i + 1, end).trim();
    if (part[0] === "#") { if (cols.length || !KEYWORDS.has(part.toLowerCase())) return null; items.push(part.toLowerCase()); }
    else cols.push(unescape(part));
    i = end + 1;
  }
  if (cols.length > 2 || (range && cols.length !== 2)) return null;
  return { items, ...(cols[0] !== undefined ? { c1: cols[0] } : {}), ...(cols[1] !== undefined ? { c2: cols[1] } : {}) };
}
const TABLE_NAME = /[A-Za-z_\\\u00C0-\uFFFF][\w.\\\u00C0-\uFFFF]*/y;
/** A structured reference starting at `i` ("Sales[Qty]", or "[@Qty]" when `bare`): its text and meaning, or null. */
function srefAt(src: string, i: number, bare: boolean): { s: string; sref: SRef } | null {
  let j = i, table: string | undefined;
  if (src[i] !== "[") {
    TABLE_NAME.lastIndex = i;
    const m = TABLE_NAME.exec(src);
    if (!m || src[i + m[0].length] !== "[") return null;
    table = m[0]; j = i + m[0].length;
  } else if (!bare) return null;
  const end = closing(src, j);
  if (end < 0) return null;
  const inner = src.slice(j + 1, end);
  if (!table && !/^\s*[@#[A-Za-z_\u00C0-\uFFFF]/.test(inner)) return null; // [1]Sheet!A1 is another workbook, not a table
  const spec = readSpec(inner);
  return spec ? { s: src.slice(i, end + 1), sref: table ? { table, ...spec } : spec } : null;
}
const SPECIAL = /[\t\n\r,:.[\]#'"{}$^&*+=\-<>/]/;
const escCol = (c: string) => c.replace(/[[\]#']/g, "'$&");
const KEY_TEXT: Record<string, string> = { "#all": "#All", "#data": "#Data", "#headers": "#Headers", "#totals": "#Totals", "#this row": "#This Row" };
/** A structured reference written out the way Excel stores it (Sales[[#This Row],[Qty]], never the @ shorthand). */
export function srefText(s: SRef): string {
  const t = s.table ?? "", cols = s.c1 === undefined ? [] : s.c2 === undefined || s.c2 === s.c1 ? [s.c1] : [s.c1, s.c2];
  const items = s.items.map((k) => `[${KEY_TEXT[k] ?? k}]`);
  if (!cols.length) return items.length === 1 ? `${t}${items[0]}` : items.length ? `${t}[${items.join(",")}]` : `${t}[]`;
  const colText = cols.map((c) => `[${escCol(c)}]`).join(":");
  if (!items.length && cols.length === 1) return SPECIAL.test(cols[0]) ? `${t}[${colText}]` : `${t}[${escCol(cols[0])}]`;
  return `${t}[${[...items, colText].join(",")}]`;
}
/** Rewrite every structured reference in a formula: the callback returns a new reference, replacement text, null for
 *  #REF!, or undefined to keep it as written. */
export function mapSrefs(f: string, fn: (s: SRef) => SRef | string | null | undefined): string {
  if (!f.includes("[")) return f;
  let changed = false;
  const out = tokens(f).map((t) => {
    if (t.k !== "sref") return t.s;
    const r = fn(t.sref!);
    if (r === undefined) return t.s;
    changed = true;
    return r === null ? "#REF!" : typeof r === "string" ? r : srefText(r);
  });
  return changed ? out.join("") : f;
}

export function tokens(src: string): Tok[] {
  const out: Tok[] = [];
  const at = (re: RegExp, i: number) => { re.lastIndex = i; return re.exec(src); };
  for (let i = 0; i < src.length;) {
    let m: RegExpExecArray | null;
    const sr = src[i] === "[" || /[A-Za-z_\\\u00C0-\uFFFF]/.test(src[i]) ? srefAt(src, i, out[out.length - 1]?.k !== "name") : null;
    if (sr) { out.push({ k: "sref", s: sr.s, sref: sr.sref }); i += sr.s.length; continue; }
    if ((m = at(RE.ws, i))) out.push({ k: "ws", s: m[0] });
    else if ((m = at(RE.str, i))) out.push({ k: "str", s: m[0] });
    else if ((m = at(RE.err, i))) out.push({ k: "err", s: m[0] });
    else if ((m = at(RE.ref, i)) && readRef(m)) {
      out.push({ k: "ref", s: m[0], ref: readRef(m)! });
      // D2#: everything the dynamic array in D2 spilled (Excel's spill reference)
      if (src[i + m[0].length] === "#" && !/^#(REF!|DIV\/0!|N\/A|NAME\?|VALUE!|NUM!|NULL!|SPILL!|CALC!)/i.test(src.slice(i + m[0].length))) { out.push({ k: "hash", s: "#" }); i += m[0].length + 1; continue; }
    }
    else if ((m = at(RE.qname, i))) out.push({ k: "name", s: m[0], qn: { sheet: m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2], name: m[3] } });
    else if ((m = at(RE.num, i))) out.push({ k: "num", s: m[0] });
    else if ((m = at(RE.name, i))) out.push({ k: "name", s: m[0] });
    else if ((m = at(RE.op, i))) out.push({ k: "op", s: m[0] });
    else if ("(),;{}".includes(src[i])) { out.push({ k: src[i] as "(", s: src[i] }); i++; continue; }
    else { out.push({ k: "bad", s: src[i] }); i++; continue; }
    i += m[0].length;
  }
  return out;
}

// ── Writing a reference back out ─────────────────────────
const bare = (name: string) => /^[A-Za-z_\u00C0-\uFFFF][\w.\u00C0-\uFFFF]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) && !/^(true|false)$/i.test(name);
export const sheetPrefix = (name: string) => `${bare(name) ? name : `'${name.replace(/'/g, "''")}'`}!`;
export function refText(ref: Ref): string {
  const p = ref.sheet !== undefined ? sheetPrefix(ref.sheet) : "", d = (on: number) => (ref.a & on ? "$" : "");
  if (ref.kind === "cols") return `${p}${d(2)}${colName(ref.c1)}:${d(8)}${colName(ref.c2)}`;
  if (ref.kind === "rows") return `${p}${d(1)}${ref.r1 + 1}:${d(4)}${ref.r2 + 1}`;
  const a = `${d(2)}${colName(ref.c1)}${d(1)}${ref.r1 + 1}`;
  return ref.kind === "cell" ? p + a : `${p}${a}:${d(8)}${colName(ref.c2)}${d(4)}${ref.r2 + 1}`;
}
/** Rewrite every reference in a formula. The callback returns the new reference, null for #REF!, or undefined to keep it. */
export function mapRefs(f: string, fn: (ref: Ref) => Ref | null | undefined): string {
  if (!/[A-Za-z$]\d|[A-Za-z]:|\d:/.test(f)) return f;
  let changed = false;
  const out = tokens(f).map((t) => {
    if (t.k !== "ref") return t.s;
    const r = fn(t.ref!);
    if (r === undefined) return t.s;
    changed = true;
    return r === null ? "#REF!" : refText(order(r));
  });
  return changed ? out.join("") : f;
}
const inside = (ref: Ref) => ref.r1 >= 0 && ref.c1 >= 0 && ref.r2 < MAX_ROWS && ref.c2 < MAX_COLS;
/** The formula as it reads after being copied `dr` rows down and `dc` columns right: relative parts move, $ parts don't. */
export function shiftFormula(f: string, dr: number, dc: number): string {
  if (!dr && !dc) return f;
  return mapRefs(f, (ref) => {
    const rows = ref.kind !== "cols", cols = ref.kind !== "rows";
    const out = order({
      ...ref,
      r1: rows && !(ref.a & 1) ? ref.r1 + dr : ref.r1, c1: cols && !(ref.a & 2) ? ref.c1 + dc : ref.c1,
      r2: rows && !(ref.a & 4) ? ref.r2 + dr : ref.r2, c2: cols && !(ref.a & 8) ? ref.c2 + dc : ref.c2,
    });
    return inside(out) ? out : null;
  });
}
/** A formula pasted rows-for-columns (Paste Special, Transpose), as Excel rewrites it: every reference goes through the
 *  same turn as the cells, (r, c) → (to.r + c − from.c, to.c + r − from.r), its row's $ becoming its column's and back
 *  (=$A1+A$1 in C1, copied with A1:C1 and transposed to E1, is =E$1+$E1 in E3). */
export function transposeFormula(f: string, from: { r: number; c: number }, to: { r: number; c: number }): string {
  return mapRefs(f, (ref) => {
    if (ref.kind === "cols" || ref.kind === "rows") return { ...ref, kind: ref.kind === "cols" ? "rows" : "cols", r1: ref.c1, c1: ref.r1, r2: ref.c2, c2: ref.r2, a: ((ref.a & 1) << 1) | ((ref.a & 2) >> 1) | ((ref.a & 4) << 1) | ((ref.a & 8) >> 1) };
    const out = order({
      ...ref, r1: to.r + ref.c1 - from.c, c1: to.c + ref.r1 - from.r, r2: to.r + ref.c2 - from.c, c2: to.c + ref.r2 - from.r,
      a: ((ref.a & 1) << 1) | ((ref.a & 2) >> 1) | ((ref.a & 4) << 1) | ((ref.a & 8) >> 1),
    });
    return inside(out) ? out : null;
  });
}
export type Shift = { sheet: string; axis: "row" | "col"; at: number; n: number }; // n > 0: inserted at `at`; n < 0: -n deleted from `at`
/** The formula after rows or columns were inserted or deleted on `op.sheet`. `home` is the sheet the formula sits on. */
export function adjustFormula(f: string, home: string, op: Shift): string {
  const target = op.sheet.toLowerCase(), max = op.axis === "row" ? MAX_ROWS : MAX_COLS;
  return mapRefs(f, (ref) => {
    if ((ref.sheet ?? home).toLowerCase() !== target) return undefined;
    if (op.axis === "row" ? ref.kind === "cols" : ref.kind === "rows") return undefined;
    const a = op.axis === "row" ? ref.r1 : ref.c1, b = op.axis === "row" ? ref.r2 : ref.c2;
    if (b < op.at) return undefined;
    const s = moveSpan(a, b, op.at, op.n, max);
    if (!s) return null;
    if (s[0] === a && s[1] === b) return undefined;
    return op.axis === "row" ? { ...ref, r1: s[0], r2: s[1] } : { ...ref, c1: s[0], c2: s[1] };
  });
}
/** A block of cells cut and pasted: from sheet `from`, the block `at`, to sheet `to`, moved `dr` rows and `dc` columns. */
export type CutMove = { from: string; at: { r1: number; c1: number; r2: number; c2: number }; to: string; dr: number; dc: number };
/** The formula after a block was cut and pasted, the way Excel moves references (recorded from Excel for Mac,
 *  test/fixtures/office/sheet/excel-cutpaste.json): a reference wholly inside the block moves with it (relative and $
 *  parts alike, to the other sheet when it went there); one wholly inside the cells it was pasted over (and not the
 *  block's own) becomes #REF! (with its sheet when it named one: Dst!#REF!); a range one edge of which is the block
 *  (its whole width at the top or bottom, or its whole height at the left or right), moved straight along, follows
 *  with that edge (=SUM(A1:A5) with A5 moved to A8 is =SUM(A1:A8)); anything else stays. `home` is the sheet the
 *  formula sits on; `after` the sheet it sits on afterwards (a formula inside the block that went to another sheet,
 *  whose references that stayed now name their sheet). Whole rows and columns stay. Read through the tokenizer. */
export function cutFormula(f: string, home: string, m: CutMove, after = home): string {
  const from = m.from.toLowerCase(), to = m.to.toLowerCase(), moved = home.toLowerCase() !== after.toLowerCase();
  const dest = { r1: m.at.r1 + m.dr, c1: m.at.c1 + m.dc, r2: m.at.r2 + m.dr, c2: m.at.c2 + m.dc };
  const within = (r: Ref, q: typeof dest) => r.r1 >= q.r1 && r.r2 <= q.r2 && r.c1 >= q.c1 && r.c2 <= q.c2;
  if (!/[A-Za-z$]\d|[A-Za-z]:|\d:/.test(f)) return f;
  let changed = false;
  const out = tokens(f).map((t) => {
    if (t.k !== "ref") return t.s;
    const ref = t.ref!, sheet = (ref.sheet ?? home).toLowerCase();
    // who the reference names, written for where the formula sits afterwards
    const named = (r: Ref, on: string) => ({ ...r, sheet: ref.sheet !== undefined || on.toLowerCase() !== after.toLowerCase() ? on : undefined });
    let next: Ref | null | undefined;
    if (ref.kind === "cols" || ref.kind === "rows") next = undefined;
    else if (sheet === from && within(ref, m.at)) next = named({ ...ref, r1: ref.r1 + m.dr, r2: ref.r2 + m.dr, c1: ref.c1 + m.dc, c2: ref.c2 + m.dc }, m.to);
    else if (sheet === to && within(ref, dest)) next = null;
    else if (sheet === from && from === to && (ref.r1 !== ref.r2 || ref.c1 !== ref.c2)) {
      const a = m.at;
      if (m.dc === 0 && a.c1 === ref.c1 && a.c2 === ref.c2 && a.r1 >= ref.r1 && a.r2 <= ref.r2) {
        if (a.r2 === ref.r2 && ref.r1 <= ref.r2 + m.dr) next = { ...ref, r2: ref.r2 + m.dr };
        else if (a.r1 === ref.r1 && ref.r1 + m.dr <= ref.r2) next = { ...ref, r1: ref.r1 + m.dr };
      } else if (m.dr === 0 && a.r1 === ref.r1 && a.r2 === ref.r2 && a.c1 >= ref.c1 && a.c2 <= ref.c2) {
        if (a.c2 === ref.c2 && ref.c1 <= ref.c2 + m.dc) next = { ...ref, c2: ref.c2 + m.dc };
        else if (a.c1 === ref.c1 && ref.c1 + m.dc <= ref.c2) next = { ...ref, c1: ref.c1 + m.dc };
      }
      if (next) next = named(next, ref.sheet ?? home);
    }
    if (next === undefined && moved && ref.sheet === undefined) next = { ...ref, sheet: home }; // it stays where it was: say which sheet
    if (next === undefined) return t.s;
    changed = true;
    if (next === null) return `${ref.sheet !== undefined ? sheetPrefix(ref.sheet) : ""}#REF!`;
    return refText(order(next));
  });
  return changed ? out.join("") : f;
}
/** Point references at a sheet's new name (or at #REF! when `to` is null: the sheet was deleted). */
export function renameInFormula(f: string, from: string, to: string | null): string {
  if (!f.includes("!")) return f;
  const old = from.toLowerCase();
  const refs = mapRefs(f, (ref) => (ref.sheet?.toLowerCase() === old ? (to === null ? null : { ...ref, sheet: to }) : undefined));
  // a sheet's own names, named from elsewhere (Sheet1!Rate), follow it too; read from the tokens, so words in quotes stay
  const t = tokens(refs);
  if (!t.some((k) => k.qn && k.qn.sheet.toLowerCase() === old)) return refs;
  return t.map((k) => (k.qn && k.qn.sheet.toLowerCase() === old ? (to === null ? "#REF!" : `${sheetPrefix(to)}${k.qn.name}`) : k.s)).join("");
}
/** A name as written in a formula: a sheet's own (Sheet2!Rate) or plain. */
export function splitName(s: string): { sheet?: string; name: string } {
  const t = tokens(s);
  return t.length === 1 && t[0].qn ? { sheet: t[0].qn.sheet, name: t[0].qn.name } : { name: s };
}

// ── Excel's prefixes for newer functions ─────────────────
// Excel writes (and wants) "_xlfn." in front of functions newer than 2007; without it a file shows #NAME? there.
const FUTURE = new Set(("XLOOKUP XMATCH IFS SWITCH CONCAT TEXTJOIN MAXIFS MINIFS IFNA XOR DAYS ISOWEEKNUM NUMBERVALUE UNICHAR UNICODE ISFORMULA SHEET SHEETS FORMULATEXT "
  + "STDEV.S STDEV.P VAR.S VAR.P MODE.SNGL MODE.MULT PERCENTILE.INC PERCENTILE.EXC QUARTILE.INC QUARTILE.EXC RANK.EQ RANK.AVG PERCENTRANK.INC PERCENTRANK.EXC "
  + "COVARIANCE.P COVARIANCE.S NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST "
  + "CHISQ.DIST CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST BINOM.DIST BINOM.INV BINOM.DIST.RANGE POISSON.DIST EXPON.DIST GAMMA GAMMA.DIST GAMMA.INV GAMMALN.PRECISE "
  + "BETA.DIST BETA.INV LOGNORM.DIST LOGNORM.INV WEIBULL.DIST NEGBINOM.DIST HYPGEOM.DIST CONFIDENCE.NORM CONFIDENCE.T Z.TEST SKEW.P PHI GAUSS "
  + "CEILING.MATH FLOOR.MATH CEILING.PRECISE FLOOR.PRECISE ISO.CEILING ERF.PRECISE ERFC.PRECISE BITAND BITOR BITXOR BITLSHIFT BITRSHIFT ACOT ACOTH COT COTH CSC CSCH SEC SECH "
  + "ARABIC BASE DECIMAL COMBINA PERMUTATIONA MUNIT PDURATION RRI NETWORKDAYS.INTL WORKDAY.INTL AGGREGATE "
  + "FORECAST.LINEAR FORECAST.ETS FORECAST.ETS.CONFINT FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT IMCOSH IMCOT IMCSC IMCSCH IMSEC IMSECH IMSINH IMTAN").split(" "));
// FILTER and SORT also carry _xlws ("_xlfn._xlws.SORT"); UNIQUE, SEQUENCE and the rest only _xlfn (what Excel wrote)
const SPILL = new Set(["FILTER", "SORT"]);
for (const n of "SORTBY UNIQUE SEQUENCE RANDARRAY TAKE DROP CHOOSECOLS CHOOSEROWS HSTACK VSTACK EXPAND TOCOL TOROW WRAPROWS WRAPCOLS TEXTSPLIT TEXTBEFORE TEXTAFTER LET LAMBDA MAP REDUCE SCAN BYROW BYCOL MAKEARRAY ISOMITTED".split(" ")) FUTURE.add(n);
// a spill reference is _xlfn.ANCHORARRAY(D2) in the file and D2# on screen
// (read from the tokens, never the raw text: words in quotes that look like one stay words)
const fromAnchor = (f: string) => {
  if (!/ANCHORARRAY/i.test(f)) return f;
  const t = tokens(f), out: string[] = [];
  const next = (i: number) => { let j = i; while (t[j]?.k === "ws") j++; return j; };
  for (let i = 0; i < t.length; i++) {
    const k = t[i];
    if (k.k === "name" && /^_xlfn\.ANCHORARRAY$/i.test(k.s) && t[i + 1]?.k === "(") {
      const a = next(i + 2), b = next(a + 1);
      if (t[a]?.k === "ref" && t[a].ref!.kind === "cell" && t[b]?.k === ")") { out.push(`${t[a].s}#`); i = b; continue; }
    }
    out.push(k.s);
  }
  return out.join("");
};
const toAnchor = (f: string) => (!f.includes("#") ? f : tokens(f).map((t, i, all) => (t.k === "ref" && all[i + 1]?.k === "hash" ? `_xlfn.ANCHORARRAY(${t.s})` : t.k === "hash" && all[i - 1]?.k === "ref" ? "" : t.s)).join(""));
const inFile = (n: string) => { const u = n.toUpperCase(); return SPILL.has(u) ? `_xlfn._xlws.${u}` : FUTURE.has(u) ? `_xlfn.${u}` : n; };
// LET and LAMBDA names: _xlpm.x in the file and x on screen; an optional LAMBDA parameter is _xlop.x there and [x] here
const LET_LAMBDA = new Set(["LET", "LAMBDA"]);
/** Which name tokens are LET / LAMBDA names (declared, or used where one is in scope), and what each is in the file. */
function paramsInFile(t: Tok[]): Map<number, string> {
  const out = new Map<number, string>(), scopes: { name: string; from: number; to: number }[] = [];
  type Frame = { fn: string | null; args: number[][] };
  const stack: Frame[] = [];
  const prev = (i: number) => { for (let j = i - 1; j >= 0; j--) if (t[j].k !== "ws") return t[j]; return undefined; };
  const upper = (s: string) => s.toUpperCase().replace(/^_XL(FN|PM|OP)\./, "");
  for (let i = 0; i < t.length; i++) {
    const k = t[i], top = stack[stack.length - 1];
    if (k.k === "ws") continue;
    if (k.k === "(" || k.k === "{") {
      top?.args[top.args.length - 1].push(i);
      const p = prev(i);
      stack.push({ fn: k.k === "{" ? "{" : p?.k === "name" ? upper(p.s) : null, args: [[]] });
    } else if ((k.k === ")" || k.k === "}") && top) {
      stack.pop();
      if (top.fn && LET_LAMBDA.has(top.fn)) {
        // names are lexical: a LET name reaches from the argument after its value (never its own value, which reads
        // the name from outside) to the end; a LAMBDA's parameters reach its body only
        const n = top.args.length, body = top.args[n - 1]?.[0] ?? i;
        for (let a = 0; a < n - 1; a += top.fn === "LET" ? 2 : 1) {
          const one = top.args[a].length === 1 ? t[top.args[a][0]] : undefined, at = top.args[a][0];
          const from = top.fn === "LET" ? top.args[a + 2]?.[0] ?? i : body;
          if (one?.k === "name") { const nm = one.s.replace(/^_xl(pm|op)\./i, ""); out.set(at, /^_xlop\./i.test(one.s) ? `_xlop.${nm}` : `_xlpm.${nm}`); scopes.push({ name: nm.toUpperCase(), from, to: i }); }
          else if (one?.k === "sref" && top.fn === "LAMBDA" && /^\[[^\[\]@#]+\]$/.test(one.s)) { const nm = one.s.slice(1, -1); out.set(at, `_xlop.${nm}`); scopes.push({ name: nm.toUpperCase(), from, to: i }); }
        }
      }
      const parent = stack[stack.length - 1];
      parent?.args[parent.args.length - 1].push(i);
    } else if (k.k === "," && top && top.fn !== "{") top.args.push([]);
    else top?.args[top.args.length - 1].push(i);
  }
  if (scopes.length) t.forEach((k, i) => {
    if (k.k !== "name" || out.has(i)) return;
    const nm = k.s.replace(/^_xlpm\./i, "");
    if (scopes.some((s) => s.name === nm.toUpperCase() && i >= s.from && i <= s.to)) out.set(i, `_xlpm.${nm}`);
  });
  return out;
}
/** The tokens of a formula that are LET / LAMBDA names (renaming a defined name leaves them alone). */
export const paramTokens = (t: Tok[]): Set<number> => new Set(/LET|LAMBDA/i.test(t.map((k) => k.s).join("")) ? paramsInFile(t).keys() : []);
// a prefix comes off only when writing puts the same one back: a function this list doesn't know (_xlfn.IMAGE…)
// keeps its prefix, so the file gets back exactly what Excel wrote, not a bare name it would show as #NAME?
export const fromExcel = (f: string) => {
  if (!/_xl/i.test(f)) return f;
  const t = tokens(fromAnchor(f));
  return t.map((k, i) => {
    if (k.k !== "name") return k.s;
    if (/^_xlpm\./i.test(k.s)) return k.s.slice(6);
    if (/^_xlop\./i.test(k.s)) return `[${k.s.slice(6)}]`;
    if (t[i + 1]?.k !== "(") return k.s;
    const bare = k.s.replace(/^(_xlfn\.|_xlws\.)+/i, "");
    return bare !== k.s && inFile(bare).toUpperCase() === k.s.toUpperCase() ? bare : k.s;
  }).join("");
};
export const toExcel = (f: string) => {
  const t = tokens(toAnchor(f)), params = /LET|LAMBDA/i.test(f) ? paramsInFile(t) : null;
  return t.map((k, i) => params?.get(i) ?? (k.k === "name" && t[i + 1]?.k === "(" ? (/^_xl/i.test(k.s) ? k.s : inFile(k.s)) : k.s)).join("");
};

// ── Parsing ──────────────────────────────────────────────
/** A number written in a formula, the way Excel reads it: digits past the 15th significant one are dropped, not
 *  rounded (="x"&1234567.891234567 is "x1234567.89123456" in Excel). */
export function literal(s: string): number {
  const m = /^(\d*)\.?(\d*)(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) return Number(s);
  const all = m[1] + m[2], lead = all.length - all.replace(/^0+/, "").length;
  if (all.length - lead <= 15) return Number(s);
  const kept = all.slice(0, lead + 15) + "0".repeat(all.length - lead - 15);
  return Number(`${kept.slice(0, m[1].length)}.${kept.slice(m[1].length)}e${m[3] ?? 0}`);
}
/** A LET or LAMBDA name the way the engine keys it: upper case, without the file's _xlpm. / _xlop. */
export const paramKey = (name: string) => name.toUpperCase().replace(/^_XL(PM|OP)\./, "");
const BIN: Record<string, number> = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5 };
function build(src: string): Parsed {
  const toks = tokens(src).filter((t) => t.k !== "ws");
  const refs: Ref[] = [], fns: string[] = [], names: string[] = [], srefs: SRef[] = [];
  let i = 0;
  const fail = (): never => { throw new Error("parse"); };
  const eat = (k: Tok["k"]) => (toks[i]?.k === k ? toks[i++] : fail());
  const constant = (): Node => {
    const t = toks[i++] ?? fail();
    if (t.k === "op" && (t.s === "-" || t.s === "+") && toks[i]?.k === "num") { const n = literal(toks[i++].s); return { t: "num", v: t.s === "-" ? -n : n }; }
    if (t.k === "num") return { t: "num", v: literal(t.s) };
    if (t.k === "str") return { t: "str", v: t.s.slice(1, -1).replace(/""/g, '"') };
    if (t.k === "err") return { t: "err", v: t.s.toUpperCase() };
    if (t.k === "name" && /^(true|false)$/i.test(t.s)) return { t: "bool", v: /^true$/i.test(t.s) };
    return fail();
  };
  const primary = (): Node => {
    const t = toks[i++] ?? fail();
    if (t.k === "num") return { t: "num", v: literal(t.s) };
    if (t.k === "str") return { t: "str", v: t.s.slice(1, -1).replace(/""/g, '"') };
    if (t.k === "err") return { t: "err", v: t.s.replace(/^.*!(?=#)/, "").toUpperCase() };
    if (t.k === "ref" && toks[i]?.k === "hash") { i++; refs.push(t.ref!); return { t: "spill", ref: t.ref! }; }
    if (t.k === "ref") { refs.push(t.ref!); return { t: "ref", ref: t.ref! }; }
    if (t.k === "sref") { srefs.push(t.sref!); return { t: "sref", s: t.sref! }; }
    if (t.k === "(") { const x = expr(0); eat(")"); return x; }
    if (t.k === "{") {
      const rows: Node[][] = [[]];
      for (;;) {
        rows[rows.length - 1].push(constant());
        const s = toks[i++] ?? fail();
        if (s.k === "}") break;
        if (s.k === ";") rows.push([]); else if (s.k !== ",") fail();
      }
      return { t: "arr", rows };
    }
    if (t.k === "name") {
      if (toks[i]?.k === "(") {
        i++;
        const name = t.s.toUpperCase().replace(/^(_XLFN\.|_XLWS\.)+/, ""), args: Node[] = [];
        fns.push(name);
        if (toks[i]?.k === ")") { i++; return { t: "fn", name, args }; }
        for (;;) {
          args.push(toks[i]?.k === "," || toks[i]?.k === ")" ? { t: "empty" } : expr(0));
          const s = toks[i++] ?? fail();
          if (s.k === ")") break;
          if (s.k !== ",") fail();
        }
        return { t: "fn", name, args };
      }
      if (/^(true|false)$/i.test(t.s)) return { t: "bool", v: /^true$/i.test(t.s) };
      names.push(t.s);
      return { t: "name", v: t.s };
    }
    return fail();
  };
  const unary = (): Node => {
    const t = toks[i];
    if (t?.k === "op" && (t.s === "-" || t.s === "+")) { i++; return { t: "un", op: t.s, x: unary() }; }
    let x = primary();
    while (toks[i]?.k === "(" && (x.t === "fn" || x.t === "call")) { // a function's answer called: LAMBDA(x,x+1)(41)
      i++;
      const args: Node[] = [];
      if (toks[i]?.k === ")") i++;
      else for (;;) {
        args.push(toks[i]?.k === "," || toks[i]?.k === ")" ? { t: "empty" } : expr(0));
        const s = toks[i++] ?? fail();
        if (s.k === ")") break;
        if (s.k !== ",") fail();
      }
      x = { t: "call", f: x, args };
    }
    while (toks[i]?.k === "op" && toks[i].s === "%") { i++; x = { t: "un", op: "%", x }; }
    return x;
  };
  const expr = (min: number): Node => {
    let a = unary();
    for (;;) {
      const t = toks[i], p = t?.k === "op" ? BIN[t.s] : undefined;
      if (p === undefined || p <= min) return a;
      i++;
      a = { t: "bin", op: t.s, a, b: expr(p) };
    }
  };
  try {
    const ast = expr(0);
    if (i < toks.length) fail();
    // LET and LAMBDA names aren't defined names or functions, and an optional [x] isn't a table column. Names are
    // lexical: a LET name is its own from the argument after its value to the end of the LET (its value, and anything
    // outside, reads the defined name of that name: =Rate+LET(Rate,1,Rate) and =LET(Rate,Rate+1,Rate) both read the
    // workbook's Rate); a LAMBDA's parameters are its own in its body only.
    if (fns.includes("LET") || fns.includes("LAMBDA")) {
      const outNames: string[] = [], outFns: string[] = [], opt = new Set<SRef>();
      const walk = (n: Node, scope: ReadonlySet<string>): void => {
        if (n.t === "name") { if (!scope.has(paramKey(n.v))) outNames.push(n.v); return; }
        if (n.t === "fn") {
          if (!scope.has(paramKey(n.name))) outFns.push(n.name);
          if (n.name === "LET") {
            let sc = scope;
            for (let k = 0; k + 1 < n.args.length; k += 2) {
              const nm = n.args[k];
              walk(n.args[k + 1], sc);
              if (nm.t === "name") sc = new Set(sc).add(paramKey(nm.v)); else walk(nm, sc);
            }
            if (n.args.length % 2) walk(n.args[n.args.length - 1], sc);
            return;
          }
          if (n.name === "LAMBDA") {
            const sc = new Set(scope);
            n.args.slice(0, -1).forEach((a) => { if (a.t === "name") sc.add(paramKey(a.v)); else if (a.t === "sref") { opt.add(a.s); if (a.s.c1) sc.add(paramKey(a.s.c1)); } else walk(a, scope); });
            if (n.args.length) walk(n.args[n.args.length - 1], sc);
            return;
          }
          n.args.forEach((a) => walk(a, scope));
        } else if (n.t === "call") { walk(n.f, scope); n.args.forEach((a) => walk(a, scope)); }
        else if (n.t === "un") walk(n.x, scope);
        else if (n.t === "bin") { walk(n.a, scope); walk(n.b, scope); }
      };
      walk(ast, new Set());
      return { ast, refs, fns: outFns, names: outNames, srefs: srefs.filter((s) => !opt.has(s)) };
    }
    return { ast, refs, fns, names, srefs };
  } catch { return { ast: null, refs: [], fns: [], names: [], srefs: [] }; }
}
const cache = new Map<string, Parsed>();
let cachedRows = MAX_ROWS, cachedCols = MAX_COLS;
/** The tree for a formula (text without "="). ast is null when it can't be read; the cell then shows #NAME?. */
export function parse(src: string): Parsed {
  // (a whole column's last row is the sheet's: the trees go when a test sets a smaller sheet, sheetSizeForTests)
  if (cachedRows !== MAX_ROWS || cachedCols !== MAX_COLS) { cache.clear(); cachedRows = MAX_ROWS; cachedCols = MAX_COLS; }
  let p = cache.get(src);
  if (!p) { if (cache.size > 60_000) cache.clear(); cache.set(src, (p = build(src))); }
  return p;
}
/** Why a formula (text without "=") can't be kept as typed, in words for the person typing it; null when it's fine.
 *  Excel refuses a formula it can't read and treats a file that holds one as damaged (it offers to repair it), so a
 *  formula outside what it takes is never written as one: a built-in function given fewer or more values than it takes
 *  (fn-syntax.ts arityOf, every function the engine knows), more than 8,192 characters as Excel shows it, or calls
 *  nested more than 64 deep (Microsoft's help on Excel's limits). A name a LET or LAMBDA binds is its own, never the
 *  built-in it's spelt like: =LET(FILTER,LAMBDA(x,x),FILTER(42)) calls the LET's FILTER (Codex round 18). */
export function formulaProblem(src: string): string | null {
  if (shown(src).length > 8192) return "Excel takes a formula of up to 8,192 characters; this one is longer.";
  const p = parse(src);
  if (!p.ast) return "That formula can't be read. Check the brackets, the quotes and the commas.";
  return limitsOf(p.ast);
}
/** What of Excel's limits a formula as a file writes it breaks (check.ts, before a save): its length as Excel shows it
 *  (without the file's _xlfn. / _xlpm. / _xlop. prefixes: Codex round 18), its functions' values, its nesting; null
 *  when it keeps them, or when this parser can't read it (not this check's to judge). */
export function formulaLimits(src: string): string | null {
  if (shown(src).length > 8192) return "longer than 8,192 characters";
  const p = parse(src);
  return p.ast ? limitsOf(p.ast) : null;
}
/** A formula as Excel shows it, whichever way it's written (what the 8,192 characters are counted on): _xlfn., _xlws.,
 *  _xlpm. and _xludf. off, a function the engine knows or not (_xlfn.REGEXREPLACE: Codex rounds 18 and 19); an optional
 *  LAMBDA parameter, _xlop.x, as Excel shows it, [x] (Codex round 20); ANCHORARRAY(D2) as D2#, and SINGLE(x), Excel's
 *  implicit intersection, as @x. */
const shown = (src: string) => {
  if (src.length <= 8192 || !/_xl/i.test(src)) return src;
  const t = tokens(fromAnchor(src)), out: string[] = [], at: boolean[] = [];
  for (let i = 0; i < t.length; i++) {
    const k = t[i];
    if (k.k === "name" && /^_xlfn\.SINGLE$/i.test(k.s) && t[i + 1]?.k === "(") { out.push("@"); at.push(true); i++; continue; }
    if (k.k === "(") at.push(false);
    if (k.k === ")" && at.pop()) continue;
    if (k.k !== "name") { out.push(k.s); continue; }
    const bare = k.s.replace(/^(_xl(fn|ws|pm|op|udf)\.)+/i, "");
    out.push(/^(_xl(fn|ws|pm|udf)\.)*_xlop\./i.test(k.s) ? `[${bare}]` : bare);
  }
  return out.join("");
};
/** A name a LET or LAMBDA binds, as its scope keys it: upper case, without _xlpm. / _xlop. (an optional [x] too). */
const bindName = (n: Node | undefined): string | null => (n?.t === "name" ? paramKey(n.v) : n?.t === "sref" && !n.s.items?.length && n.s.c1 && !n.s.c2 ? paramKey(n.s.c1) : null);
type FnNode = Extract<Node, { t: "fn" }>;
/** Every function call in a formula's tree with how deep it sits (the outermost 1) and whether its name is one a LET or
 *  LAMBDA around it binds (then it's that name's, never the built-in spelt the same: =LET(FILTER,LAMBDA(x,x),FILTER(42)),
 *  Codex round 18), as Excel scopes them: a LET name from the value after its own to the end, a LAMBDA's parameters in
 *  its body. `visit` returning true stops the walk. Read by the formula check and by SUBTOTAL's nested totals. */
export function eachCall(ast: Node, visit: (n: FnNode, depth: number, local: boolean) => boolean | void): void {
  let stop = false;
  const walk = (n: Node, depth: number, local: ReadonlySet<string>) => {
    if (stop) return;
    if (n.t === "fn") {
      const key = paramKey(bareName(n.name)), mine = local.has(key);
      if (visit(n, depth, mine)) { stop = true; return; }
      if (!mine && key === "LET") {
        // a LET name reaches from the value after its own to the end (its own value reads the name from outside)
        let scope = local;
        n.args.forEach((a, i) => {
          if (i % 2 === 0 && i < n.args.length - 1 && bindName(a)) return;
          walk(a, depth + 1, scope);
          if (i % 2 === 1) { const nm = bindName(n.args[i - 1]); if (nm) scope = new Set([...scope, nm]); }
        });
        return;
      }
      if (!mine && key === "LAMBDA") {
        // its parameters reach its body only
        const params = n.args.slice(0, -1).map(bindName).filter((x): x is string => !!x), body = n.args[n.args.length - 1];
        if (body) walk(body, depth + 1, params.length ? new Set([...local, ...params]) : local);
        return;
      }
      n.args.forEach((a) => walk(a, depth + 1, local));
    } else if (n.t === "un") walk(n.x, depth, local);
    else if (n.t === "bin") { walk(n.a, depth, local); walk(n.b, depth, local); }
    else if (n.t === "call") { walk(n.f, depth, local); n.args.forEach((a) => walk(a, depth + 1, local)); }
  };
  walk(ast, 1, new Set());
}
function limitsOf(ast: Node): string | null {
  let bad: string | null = null;
  eachCall(ast, (n, depth, local) => {
    if (depth > 64) { bad = "Excel takes functions inside functions up to 64 deep; this goes deeper."; return true; }
    // a name in scope is the LET's or LAMBDA's own: its values are its LAMBDA's business, never a built-in's
    if (!local && takes(n.name, n.args.length) === false) { bad = `${bareName(n.name)} takes ${takesText(n.name)} between its brackets; this has ${n.args.length}.`; return true; }
  });
  return bad;
}
const bareName = (name: string) => name.toUpperCase().replace(/^(_XLFN\.|_XLWS\.)+/, "");
/** Tidy what was typed after "=": close brackets left open, the way Excel does on Enter. */
export function tidyFormula(src: string): string {
  let open = 0;
  for (const t of tokens(src)) { if (t.k === "(") open++; else if (t.k === ")") open--; }
  const out = open > 0 ? src + ")".repeat(open) : src;
  return parse(out).ast ? out : src;
}
