// Excel's filters worked out: whether a cell passes a column's rule (ticked values by the text it shows; a custom filter
// by its value: the six operators, and / or, wildcards, errors by their words), and a filter applied over its own
// range. Shared by the editor's edits (ops.ts) and the reader, which gives each row a file hides to the filters whose
// criteria hide it (xlsx-read.ts; review round 13). No DOM.
import { bounds, d1904, getCell, styleOf, type Book, type Cell, type Cond, type Hid, type Rect, type Rule, type Sheet, type StyleTable } from "./model.ts";
import { formatText } from "./format.ts";
import { criterion, errOf, type Item } from "./functions.ts";

/** What a cell shows (ticked values are matched against it). */
export const shown = (book: { styles: StyleTable; pkg?: Book["pkg"] }, cell: Cell | undefined) => (cell ? formatText(cell.v, styleOf(book, cell).nf, d1904(book as Book)) : "");
const SYM: Record<Cond["op"], string> = { equal: "=", notEqual: "<>", greaterThan: ">", greaterThanOrEqual: ">=", lessThan: "<", lessThanOrEqual: "<=" };
const condTests = new Map<string, (v: Item) => boolean>();
/** One condition of Excel's custom filter as a test of a cell's value: a number compares as a number with numbers
 *  (dates and times are numbers), text as text with text whatever its case, equal and notEqual read * ? and ~ as Excel's
 *  wildcards (the criteria COUNTIF reads, functions.ts criterion), and a value of nothing but spaces is an empty cell
 *  (Excel's "non blanks" is notEqual " "). */
function condTest(c: Cond): (v: Item) => boolean {
  const key = `${c.op}\u0000${c.val}`;
  let t = condTests.get(key);
  if (!t) {
    if (/^ *$/.test(c.val) && (c.op === "equal" || c.op === "notEqual")) { const blank = (v: Item) => v === null || v === ""; t = c.op === "equal" ? blank : (v) => !blank(v); }
    else t = criterion(`${SYM[c.op]}${c.val}`);
    if (condTests.size > 1000) condTests.clear();
    condTests.set(key, t);
  }
  return t;
}
/** Excel's text comparison for a filter's values (the fold COUNTIF's criteria use: case aside): East and EAST are one. */
export const foldText = (t: string) => t.toLowerCase();
const folded = new WeakMap<readonly string[], ReadonlySet<string>>();
const onlySet = (only: readonly string[]) => { let s = folded.get(only); if (!s) folded.set(only, (s = new Set(only.map(foldText)))); return s; };
/** Whether a cell passes a column's rule: ticked values by the text the cell shows (Excel's filters list); a custom
 *  filter by the cell's value, one condition or two, both (and) or either (ECMA-376 Part 1 §18.3.2.2–3, Microsoft's help
 *  on filtering with custom criteria; review round 12); a criterion the editor can't work out lets every row through
 *  (the rows it hid are its filter's Hid.kept). */
export function passes(rule: Rule, cell: Cell | undefined, text: string): boolean {
  if (rule.only) return onlySet(rule.only).has(foldText(text)); // (ticked values whatever their case, as Excel's: review round 15)
  if (rule.custom) {
    const v: Item = !cell ? null : cell.e ? errOf(String(cell.v)) : (cell.v as Item);
    return rule.custom.and ? rule.custom.conds.every((x) => condTest(x)(v)) : rule.custom.conds.some((x) => condTest(x)(v));
  }
  return true;
}
/** "Keep rows that contain …" as Excel writes it: equal *text*, the text's own * ? ~ written as themselves (~). */
export const containsRule = (text: string): Rule => ({ custom: { conds: [{ op: "equal", val: `*${text.replace(/[~*?]/g, "~$&")}*` }] } });
/** What the filter box's Apply sets, from every choice the column has (`choices`, however many the box lists) and
 *  what's picked now (the rule's values, with what was ticked or unticked in the box): nothing at all when nothing was
 *  changed in the box (`changed` false: Apply unchanged is a no-op, review round 16); the words typed ("contains");
 *  else the choices picked, a picked one the box didn't list kept as it was, unless every choice is picked (membership,
 *  never how many: picked A and B of A and C keeps A; review round 15), which is no rule (null); a rule the box can't
 *  show (kept, or a custom one other than "contains") stays as it is (undefined). */
export function pickedRule(choices: readonly string[], picked: (text: string) => boolean, text: string, rule?: Rule, changed = true): Rule | null | undefined {
  if (!changed) return undefined;
  if (text) return containsRule(text);
  if (!choices.every(picked)) return { only: choices.filter(picked) };
  return rule?.kept || (rule?.custom && containsOf(rule) === null) ? undefined : null;
}
/** The words a rule keeps rows containing, when it's that and nothing else (what the filter box shows), else null. */
export function containsOf(rule: Rule | undefined): string | null {
  const c = rule?.custom?.conds;
  if (!c || c.length !== 1 || c[0].op !== "equal") return null;
  const m = /^\*((?:~[\s\S]|[^*?~])*)\*$/.exec(c[0].val);
  return m && m[1] ? m[1].replace(/~([\s\S])/g, "$1") : null;
}
/** A filter applied (Excel's Reapply, and what setting one of its rules does): a row of its range shows only if every
 *  column lets it through, a column with a criterion the editor can't work out letting through exactly the rows the
 *  file showed (Hid.kept: they stay hidden until that column's filter is cleared). What it hides is its own. */
export function applied(book: Book, sh: Sheet, f: { range: Rect; cols: Record<number, Rule> } & Hid): Hid {
  const all = Object.entries(f.cols).map(([c, rule]) => [Number(c), rule] as const).filter(([c]) => c >= f.range.c1 && c <= f.range.c2);
  const rules = all.filter(([, rule]) => !rule.kept), kept = all.some(([, rule]) => rule.kept) ? new Set(f.kept ?? []) : new Set<number>(), hid = new Set(kept);
  const ok = (r: number) => rules.every(([c, rule]) => { const cell = getCell(sh, r, c); return passes(rule, cell, shown(book, cell)); });
  if (rules.length) {
    // the rows under the sheet's data are blank in every column: one of them decides for all (up to 100,000 of them;
    // a filter over whole columns past that leaves the rest showing)
    const last = Math.min(f.range.r2, bounds(sh).rows - 1);
    for (let r = f.range.r1 + 1; r <= last; r++) if (!ok(r)) hid.add(r - f.range.r1);
    if (f.range.r2 > last && !ok(Math.max(last + 1, f.range.r1 + 1))) for (let r = Math.max(last + 1, f.range.r1 + 1); r <= Math.min(f.range.r2, last + 100_000); r++) hid.add(r - f.range.r1);
  }
  return { ...(hid.size ? { hid } : {}), ...(kept.size ? { kept } : {}) };
}
/** The rows a file hides, given to its filters (reviews 13 and 14): a row inside one or more filters' ranges belongs to
 *  those whose criteria hide it (a column with a criterion the editor can't work out hides every row the file hid in its
 *  range: those are its Hid.kept too); when none of them hides it now (a value changed since, a formula worked out
 *  again: Excel keeps a filter's rows as it last applied it), it belongs to every filter whose range holds it, until one
 *  is applied again. Only a row outside every filter's range is hidden by hand (`byHand`). Each counted from its
 *  filter's header row; `filters` in order, null for one that isn't a filter (`own` keeps the places). */
export function ownersOf(book: { styles: StyleTable; pkg?: Book["pkg"] }, sh: Sheet, hidden: ReadonlySet<number>, filters: readonly ({ range: Rect; cols: Record<number, Rule> } | null)[]): { own: Hid[]; byHand: Set<number> } {
  const fs = filters.map((f) => {
    if (!f) return null;
    const all = Object.entries(f.cols).map(([c, rule]) => [Number(c), rule] as const).filter(([c]) => c >= f.range.c1 && c <= f.range.c2);
    const rules = all.filter(([, rule]) => !rule.kept), kept = all.some(([, rule]) => rule.kept);
    const hides = (r: number) => kept || !rules.every(([c, rule]) => { const cell = getCell(sh, r, c); return passes(rule, cell, shown(book, cell)); });
    return { f, kept, hides, hid: new Set<number>() };
  });
  const byHand = new Set<number>();
  for (const r of hidden) {
    const over = fs.filter((x): x is NonNullable<typeof x> => !!x && r > x.f.range.r1 && r <= x.f.range.r2);
    if (!over.length) { byHand.add(r); continue; }
    const hiding = over.filter((x) => x.hides(r));
    for (const x of hiding.length ? hiding : over) x.hid.add(r - x.f.range.r1);
  }
  return { own: fs.map((x) => (!x || !x.hid.size ? {} : { hid: x.hid, ...(x.kept ? { kept: new Set(x.hid) } : {}) })), byHand };
}
