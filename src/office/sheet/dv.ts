// Data validation: which values a cell takes, read from a worksheet (and newer Excel's extension), checked as a person
// types, offered as a drop-down for lists, and written back the way Excel writes it. No DOM. Built from ECMA-376 Part 1,
// 18.3.1.32 / .33 (dataValidation, dataValidations), 18.18.20 / .21 / .22 (the type, operator and error style values),
// [MS-XLSX] 2.6 (x14 dataValidations: a list whose source is on another sheet) and Microsoft's help article on applying
// data validation to cells (what each kind allows, the three alert styles, the input message).
import { d1904, editor, eachIn, rectA1, withSheet, type Book, type Dv, type Rect, type Scalar } from "./model.ts";
import { fromExcel, parse, shiftFormula, splitName, toExcel } from "./formula.ts";
import { evaluate } from "./engine.ts";
import { compare, type Item } from "./functions.ts";
import { parseSqref, sqrefOf, subtract } from "./cf.ts";
import { shrinkRanged } from "./ranged.ts";
import { esc, fitTo, kid, kids, local, patchEl, prefixIn, scopeOfMap, standalone, tag, xbool, type El, type Scope } from "./xml.ts";
import { formatText } from "./format.ts";

export const DV_EXT = "{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}";
const NS_X14 = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main", NS_XM = "http://schemas.microsoft.com/office/excel/2006/main";
/** A sheet this writes from nothing: SpreadsheetML its default namespace, r: the relationships'. */
const SHEET_OUT: Scope = scopeOfMap({ "": "http://schemas.openxmlformats.org/spreadsheetml/2006/main", r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships" });

// ── Reading ──────────────────────────────────────────────
/** A list's other forms (Excel 2010's x12ac:list, for choices holding commas, inside an mc:AlternateContent whose
 *  fallback has the plain formula1, or on its own): matched by local name. */
const isAlt = (k: El) => local(k.n) === "AlternateContent" || local(k.n) === "list";
function dvOf(el: El, x14: boolean, src: string): Dv | null {
  const a = el.a, ranges = parseSqref(x14 ? kid(el, "xm:sqref")?.t ?? "" : a.sqref ?? "");
  if (!ranges.length) return null;
  const fallback = el.k.filter((k) => local(k.n) === "AlternateContent").flatMap((k) => k.k.filter((c) => local(c.n) === "Fallback"))[0];
  // (a fallback's formula1 is SpreadsheetML inside Markup Compatibility's element: found by its local name)
  const f = (n: string) => { const e = kid(el, n) ?? fallback?.k.find((c) => local(c.n) === n); const t = x14 ? kid(e, "xm:f")?.t : e?.t; return t !== undefined && t !== "" ? fromExcel(t) : undefined; };
  // the element as written goes along: written again from itself, what the editor holds patched in (patchEl)
  // (kept standing on its own, every namespace it uses declared on it, and fitted to where it's written: fitTo)
  const dv: Dv = { ranges, type: (a.type ?? "any") === "none" ? "any" : (a.type as Dv["type"]), xml: standalone(src, el) };
  if (a.operator && a.operator !== "between") dv.op = a.operator;
  const f1 = f("formula1"), f2 = f("formula2");
  if (f1 !== undefined) dv.f1 = f1;
  if (f2 !== undefined) dv.f2 = f2;
  if (el.k.some(isAlt)) dv.alt = f1 ?? "";
  if (xbool(a.allowBlank)) dv.blank = 1;
  if (xbool(a.showDropDown)) dv.noArrow = 1;
  if (a.promptTitle || a.prompt || xbool(a.showInputMessage)) dv.prompt = { ...(a.promptTitle ? { title: a.promptTitle } : {}), ...(a.prompt ? { text: a.prompt } : {}), ...(xbool(a.showInputMessage) ? { show: 1 as const } : {}) };
  if (a.errorTitle || a.error || a.errorStyle || xbool(a.showErrorMessage)) dv.alert = { ...(a.errorStyle && a.errorStyle !== "stop" ? { style: a.errorStyle as "warning" | "information" } : {}), ...(a.errorTitle ? { title: a.errorTitle } : {}), ...(a.error ? { text: a.error } : {}), ...(xbool(a.showErrorMessage) ? { show: 1 as const } : {}) };
  if (x14) dv.x14 = 1;
  return dv;
}
/** The file's own validation lists as written (their disablePrompts, xWindow, yWindow: where the prompt box sits; an
 *  extension list), the base one and newer Excel's, written again from themselves (count is worked out again). */
export function readDvLists(src: string, root: El): { dvXml?: string; dvXml14?: string } {
  const base = kid(root, "dataValidations"), ext = kids(kid(root, "extLst"), "ext").find((e) => e.a.uri === DV_EXT), newer = kid(ext, "x14:dataValidations");
  return { ...(base ? { dvXml: standalone(src, base) } : {}), ...(newer ? { dvXml14: standalone(src, newer) } : {}) };
}
export function readDv(src: string, root: El): Dv[] {
  const out: Dv[] = [];
  for (const el of kids(kid(root, "dataValidations"), "dataValidation")) { const d = dvOf(el, false, src); if (d) out.push(d); }
  const ext = kids(kid(root, "extLst"), "ext").find((e) => e.a.uri === DV_EXT);
  for (const el of kids(kid(ext, "x14:dataValidations"), "dataValidation")) { const d = dvOf(el, true, src); if (d) out.push(d); }
  return out;
}

// ── Writing ──────────────────────────────────────────────
function attrsOf(d: Dv): Record<string, string | number | undefined> {
  return {
    type: d.type === "any" ? undefined : d.type, errorStyle: d.alert?.style, operator: d.op,
    allowBlank: d.blank ? 1 : undefined, showDropDown: d.noArrow ? 1 : undefined, showInputMessage: d.prompt?.show ? 1 : undefined, showErrorMessage: d.alert?.show ? 1 : undefined,
    errorTitle: d.alert?.title, error: d.alert?.text, promptTitle: d.prompt?.title, prompt: d.prompt?.text,
  };
}
/** A sheet's rules as XML: the <dataValidations> list, and newer Excel's extension (or null) for the ones that came from it.
 *  Every element the file had is written again from itself (patchEl, review round 9): its other attributes (imeMode, an
 *  id) and children (an x12ac:list) kept where they were. A list's other forms go only when the list itself changed. */
export function dvXml(dvs: readonly Dv[], own: { dvXml?: string; dvXml14?: string } = {}, dest: Scope = SHEET_OUT): { base: string; ext: string | null } {
  // where they're written: the sheet's own root (`dest`); newer Excel's inside the extension this writes, x14 and xm bound there
  const dest14 = new Map([...dest, ["x14", NS_X14]]), in14 = new Map([...dest14, ["xm", NS_XM]]);
  const base = dvs.filter((d) => !d.x14 && d.ranges.length), newer = dvs.filter((d) => d.x14 && d.ranges.length);
  const fx = (d: Dv, x14: boolean, which: readonly ("f1" | "f2")[]) => which.map((k) => { const i = k === "f1" ? 1 : 2; return d[k] === undefined ? "" : x14 ? `<x14:formula${i}><xm:f>${esc(toExcel(d[k]!))}</xm:f></x14:formula${i}>` : `<formula${i}>${esc(toExcel(d[k]!))}</formula${i}>`; }).join("");
  const one = (d: Dv, x14: boolean) => {
    const set = { ...attrsOf(d), ...(x14 ? {} : { sqref: sqrefOf(d.ranges) }) };
    if (!d.xml) return tag(x14 ? "x14:dataValidation" : "dataValidation", set, fx(d, x14, ["f1", "f2"]) + (x14 ? `<xm:sqref>${sqrefOf(d.ranges)}</xm:sqref>` : ""));
    const { xml, el } = fitTo(d.xml, x14 ? in14 : dest), keepAlt = d.alt !== undefined && d.alt === (d.f1 ?? ""), direct = !!kid(el, "formula1");
    // (a list kept in its other form, its plain formula1 inside that form's fallback, isn't written again beside it)
    let body = fx(d, x14, keepAlt && !direct ? ["f2"] : ["f1", "f2"]);
    if (x14) {
      // newer Excel's names written with the prefixes the element's own scope binds to them (a file's p: for x14, and
      // x14 bound there to something else: review round 5)
      const X = prefixIn(el, NS_X14, "x14"), M = prefixIn(el, NS_XM, "xm"), decl = X.decl + M.decl;
      body = body.replace(/<x14:formula(\d)><xm:f>/g, `<${X.p}:formula$1${decl}><${M.p}:f>`).replace(/<\/xm:f><\/x14:formula(\d)>/g, `</${M.p}:f></${X.p}:formula$1>`)
        + `<${M.p}:sqref${M.decl}>${sqrefOf(d.ranges)}</${M.p}:sqref>`;
    }
    return patchEl(xml, el, set, { mine: (k) => ["formula1", "formula2"].includes(local(k.n)) || (x14 && local(k.n) === "sqref") || (!keepAlt && isAlt(k)), body });
  };
  const list = (kept: string | undefined, to: Scope, name: string, set: Record<string, string | number>, body: string) => { if (!kept) return tag(name, set, body); const { xml, el } = fitTo(kept, to); return patchEl(xml, el, set, { mine: (k) => local(k.n) === "dataValidation", body }); };
  return {
    base: base.length ? list(own.dvXml, dest, "dataValidations", { count: base.length }, base.map((d) => one(d, false)).join("")) : "",
    ext: newer.length ? `<ext uri="${DV_EXT}" xmlns:x14="${NS_X14}">${list(own.dvXml14, dest14, "x14:dataValidations", { count: newer.length, "xmlns:xm": NS_XM }, newer.map((d) => one(d, true)).join(""))}</ext>` : null,
  };
}

// ── Checking a value ─────────────────────────────────────
export const dvAt = (book: Book, si: number, r: number, c: number): Dv | undefined => book.sheets[si]?.dv?.find((d) => d.ranges.some((q) => r >= q.r1 && r <= q.r2 && c >= q.c1 && c <= q.c2));
const rel = (book: Book, si: number, d: Dv, f: string, r: number, c: number) => evaluate(book, si, shiftFormula(f, r - d.ranges[0].r1, c - d.ranges[0].c1), r, c);
/** The choices of a list rule: typed ones ("Yes,No") or the values of a range, as shown. */
export function listItems(book: Book, si: number, d: Dv, r: number, c: number): string[] {
  const f = d.f1 ?? "";
  if (/^".*"$/s.test(f)) return f.slice(1, -1).replace(/""/g, '"').split(",").map((x) => x.trim()).filter((x, i, all) => x !== "" || all.length === 1);
  // a range (or a name of one): its cells, as they're shown, in order, blanks left out; read with the formula parser
  // ($A$1:$A$2, Sheet2!A1:A9, 'Q3 costs'!B2:B5, a name), never by guessing at the text
  const rangeOf = (src: string, depth = 0): { si: number; q: Rect } | null => {
    const ast = parse(src).ast;
    if (ast?.t === "ref") { const i = ast.ref.sheet === undefined ? si : book.sheets.findIndex((s) => s.name.toLowerCase() === ast.ref.sheet!.toLowerCase()); return i < 0 ? null : { si: i, q: { r1: ast.ref.r1, c1: ast.ref.c1, r2: ast.ref.r2, c2: ast.ref.c2 } }; }
    if (ast?.t === "name" && depth < 4) { const q = splitName(ast.v), sid = q.sheet !== undefined ? book.sheets.find((s) => s.name.toLowerCase() === q.sheet!.toLowerCase())?.id : book.sheets[si]?.id; const n = (book.names ?? []).filter((x) => x.name.toLowerCase() === q.name.toLowerCase()); const hit = n.find((x) => x.sid === sid) ?? (q.sheet === undefined ? n.find((x) => x.sid === undefined) : undefined); return hit ? rangeOf(hit.ref, depth + 1) : null; }
    return null;
  };
  const got = rangeOf(shiftFormula(f, r - d.ranges[0].r1, c - d.ranges[0].c1));
  const sh = got ? book.sheets[got.si] : undefined, q = got?.q;
  if (!sh || !q) return [];
  const out: string[] = [];
  eachIn(sh, { ...q, r2: Math.min(q.r2, q.r1 + 5000) }, (_r, _c, cell) => { if (cell.v !== null && cell.v !== "") out.push(cell.e ? String(cell.v) : formatText(cell.v, cell.s ? book.styles.list[cell.s]?.nf : undefined, d1904(book))); });
  return out;
}
const OPS: Record<string, (d: number) => boolean> = { equal: (d) => d === 0, notEqual: (d) => d !== 0, lessThan: (d) => d < 0, lessThanOrEqual: (d) => d <= 0, greaterThan: (d) => d > 0, greaterThanOrEqual: (d) => d >= 0 };
/** Does a value pass the cell's rule? `v` is the value the cell would hold (null for empty). */
export function passes(book: Book, si: number, r: number, c: number, v: Scalar, d = dvAt(book, si, r, c)): boolean {
  if (!d || d.type === "any") return true;
  if (v === null || v === "") return true; // emptying a cell is never checked (Excel doesn't either)
  if (d.type === "list") { const items = listItems(book, si, d, r, c).map((x) => x.toLowerCase()), t = typeof v === "number" ? formatText(v) : String(v).toLowerCase(); return items.includes(t.toLowerCase()) || items.includes(String(v).toLowerCase()); }
  if (d.type === "custom") { // worked out with the new value already in its cell, as Excel does
    const ed = editor(book.sheets[si]), old = ed.get(r, c);
    ed.set(r, c, { ...(old ?? {}), v, f: undefined, e: undefined });
    const ok = evaluate(withSheet(book, si, ed.done()), si, shiftFormula(d.f1 ?? "TRUE", r - d.ranges[0].r1, c - d.ranges[0].c1), r, c);
    return ok === true || (typeof ok === "number" && ok !== 0);
  }
  let x: number;
  if (d.type === "textLength") x = (typeof v === "number" ? formatText(v) : String(v)).length;
  else if (typeof v !== "number") return false;
  else x = v;
  if (d.type === "whole" && !Number.isInteger(x)) return false;
  if (d.type === "time" && (x < 0 || x >= 1) && !Number.isInteger(x)) { /* a time with a date is still a number to compare */ }
  const a = rel(book, si, d, d.f1 ?? "0", r, c) as Item, cmp = (y: Item) => compare(x, y);
  if (!d.op || d.op === "between" || d.op === "notBetween") {
    const b = rel(book, si, d, d.f2 ?? d.f1 ?? "0", r, c) as Item, inside = cmp(a) >= 0 && cmp(b) <= 0;
    return d.op === "notBetween" ? !inside : inside;
  }
  return OPS[d.op]?.(cmp(a)) ?? true;
}
const KIND: Record<string, string> = { whole: "a whole number", decimal: "a number", date: "a date", time: "a time", textLength: "text whose length is", list: "one of the choices", custom: "a value the rule allows" };
/** The alert a bad entry gets: the rule's own words, or Excel-like plain ones. */
export function alertOf(d: Dv, choices?: string[]): { style: "stop" | "warning" | "information"; title: string; text: string } {
  const style = d.alert?.style ?? "stop", some = choices?.slice(0, 12) ?? [];
  const list = some.length ? `: ${some.join(", ")}${(choices?.length ?? 0) > some.length ? "…" : ""}` : "";
  return { style, title: d.alert?.title || (style === "stop" ? "Not allowed here" : style === "warning" ? "Check this value" : "About this value"), text: d.alert?.text || `This cell takes ${KIND[d.type] ?? "a different value"}${d.type === "list" ? list : d.type !== "custom" && d.f1 !== undefined ? ` ${ruleWords(d)}` : ""}.` };
}
const OP_WORDS: Record<string, string> = { between: "between", notBetween: "not between", equal: "equal to", notEqual: "not equal to", lessThan: "less than", lessThanOrEqual: "at most", greaterThan: "more than", greaterThanOrEqual: "at least" };
export function ruleWords(d: Dv): string {
  if (d.type === "list") return `List: ${d.f1 ?? ""}`;
  if (d.type === "custom") return `Formula: =${d.f1 ?? ""}`;
  if (d.type === "any") return "Any value";
  const op = d.op ?? "between", v = (s?: string) => (s ?? "").replace(/^"(.*)"$/, "$1");
  return `${op === "between" || op === "notBetween" ? `${OP_WORDS[op]} ${v(d.f1)} and ${v(d.f2)}` : `${OP_WORDS[op]} ${v(d.f1)}`}`;
}

// ── Changing rules ───────────────────────────────────────
/** Put a rule on some ranges (null: take validation off them). Other rules give up those cells, as in Excel. */
export function setDv(book: Book, si: number, rects: Rect[], dv: Omit<Dv, "ranges"> | null): Book {
  // what's left of each rule keeps reading what it read: its formulas written for its new first cell
  const left = (q: Rect) => rects.reduce<Rect[]>((rs, cut) => rs.flatMap((x) => subtract(x, cut)), [q]);
  const sh = book.sheets[si], rest = (sh.dv ?? []).flatMap((d) => shrinkRanged(d, left, (x, fn) => mapDvFormulas([x], fn)![0]));
  // "any value" is only worth keeping for its input message
  const keep = dv && (dv.type !== "any" || !!dv.prompt?.title || !!dv.prompt?.text);
  const list = keep ? [...rest, { ...dv, ranges: rects } as Dv] : rest;
  return { ...book, sheets: book.sheets.map((s, i) => (i === si ? { ...sh, dv: list.length ? list : undefined } : s)) };
}
/** Rules with every formula rewritten (a sheet renamed or deleted elsewhere). */
export function mapDvFormulas(dvs: readonly Dv[] | undefined, fn: (f: string) => string): readonly Dv[] | undefined {
  if (!dvs) return dvs;
  let changed = false;
  const out = dvs.map((d) => { const f1 = d.f1 !== undefined ? fn(d.f1) : undefined, f2 = d.f2 !== undefined ? fn(d.f2) : undefined; if (f1 === d.f1 && f2 === d.f2) return d; changed = true; return { ...d, ...(f1 !== undefined ? { f1 } : {}), ...(f2 !== undefined ? { f2 } : {}) }; });
  return changed ? out : dvs;
}
export const dvRect = (d: Dv) => d.ranges.map(rectA1).join(" ");
