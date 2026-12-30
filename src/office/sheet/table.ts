// Excel tables (ListObjects): a block of cells with a header row of column names, a style (bands, a bold header, a
// total row), filter buttons, and a name formulas use (Sales[Qty], Sales[[#This Row],[Qty]]). This file holds what a
// table is, how its part is read and written, where its rows and columns are, how a structured reference finds its
// cells, and how tables move when rows and columns are inserted or deleted. The things a person does to a table
// (make one, rename it, the total row, convert to a range) are in table-ops.ts. No DOM.
// Built from ECMA-376 Part 1: 18.5 (table, tableColumns, tableColumn, calculatedColumnFormula, totalsRowFormula,
// tableStyleInfo, autoFilter), 18.18 (ST_TotalsRowFunction), 18.17 (structured references in the formula grammar), and what Excel for
// Mac writes and reads (a workbook it made with two tables, a total row, a calculated column and references to them).
import { MAX_COLS, MAX_ROWS, a1, carryHid, editor, getCell, inRect, parseRect, rectA1, type Book, type Cond, type Hid, type Rect, type Rule, type Sheet } from "./model.ts";
import { fromExcel, mapSrefs, sheetPrefix, shiftFormula, srefText, toExcel, type SRef } from "./formula.ts";
import { assemble, esc, xmlTrim, kid, kids, local, parse, patchEl, raw, retag, tag, unX, xbool, type El } from "./xml.ts";

/** A column: its id and name (the header cell's text), what its total row shows (fn: sum, average, count, countNums,
 *  max, min, stdDev, var, custom; label: words instead), the formula every data row has (calc), and, from a file,
 *  the column element as written (so what the editor doesn't know about it is kept). */
export type TCol = { id: number; name: string; fn?: string; label?: string; calc?: string; totalF?: string; xml?: string };
export type TStyle = { name?: string; rows: 0 | 1; cols: 0 | 1; first: 0 | 1; last: 0 | 1 };
/** A table on a sheet. at = all of it (header row, data rows, total row). filter: the filter buttons on its header row
 *  (null: none), with each column's rule keyed by sheet column. path = its part in the file it came from. */
/** top: the highest column id the table has ever had (read from its file, or given out here): a new column's id is
 *  above it, so a deleted column's id (and whatever the file kept against it, a filter's criterion) never comes back. */
/** hid, kept: what its filter hides (Hid, counted from its header row), its own: it moves with the table. */
export type Table = { id: number; name: string; at: Rect; header: 0 | 1; totals: 0 | 1; cols: readonly TCol[]; style: TStyle | null; filter: Record<number, Rule> | null; path?: string; top?: number } & Hid;
/** The id the next new column of a table gets. */
export const nextColId = (t: Pick<Table, "cols" | "top">) => Math.max(t.top ?? 0, 0, ...t.cols.map((x) => x.id)) + 1;

export const TABLE_CT = "application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml";
export const DEFAULT_STYLE = "TableStyleMedium2"; // what Excel gives a new table
/** The rows that hold data (between the header row and the total row). */
export const dataRows = (t: Table) => ({ r1: t.at.r1 + t.header, r2: t.at.r2 - t.totals });
/** The range the filter buttons cover: the header row and the data, not the total row. */
export const filterRange = (t: Table): Rect => ({ ...t.at, r2: t.at.r2 - t.totals });
export const tableAt = (sh: Sheet, r: number, c: number) => sh.tables?.find((t) => r >= t.at.r1 && r <= t.at.r2 && c >= t.at.c1 && c <= t.at.c2);
export const colIndexOf = (t: Table, name: string) => { const n = name.toLowerCase(); return t.cols.findIndex((c) => c.name.toLowerCase() === n); };

// ── Reading ──────────────────────────────────────────────
/** A filter's rules (filterColumn: ticked values, or Excel's custom filter), keyed by sheet column. */
const CRITERIA = new Set(["filters", "customFilters", "top10", "dynamicFilter", "colorFilter", "iconFilter"]);
const OPS = new Set(["equal", "notEqual", "greaterThan", "greaterThanOrEqual", "lessThan", "lessThanOrEqual"]);
export function readFilterRules(af: El | undefined, range: Rect): Record<number, Rule> {
  const rules: Record<number, Rule> = {};
  for (const fc of kids(af, "filterColumn")) {
    const col = range.c1 + Number(fc.a.colId ?? 0), fl = kid(fc, "filters"), cf = kid(fc, "customFilters");
    const conds = kids(cf, "customFilter").map((x) => ({ op: (x.a.operator ?? "equal") as Cond["op"], val: x.a.val ?? "" }));
    // (a list holding dates by year, month or day, which the editor doesn't read, is no rule here: its rows stay as the file has them)
    if (fl && !fl.k.some((k) => local(k.n) !== "filter")) { const only = kids(fl, "filter").map((x) => x.a.val ?? ""); rules[col] = { only: xbool(fl.a.blank) ? [...only, ""] : only }; }
    // Excel's custom filter: one or two conditions (ECMA-376 Part 1 §18.3.2.2–3), worked out as Excel does (review round 12)
    else if (cf && conds.length >= 1 && conds.length <= 2 && conds.every((x) => OPS.has(x.op))) rules[col] = { custom: { ...(xbool(cf.a.and) ? { and: 1 as const } : {}), conds } };
    // criteria the editor can't work out (a Top 10, a date group, a colour, an icon, a dynamic one): kept as the file
    // wrote them, the rows they hid hidden as the file has them (Hid.kept)
    else if (fc.k.some((k) => CRITERIA.has(local(k.n)))) rules[col] = { kept: 1 };
  }
  return rules;
}
/** One rule as the file holds it (one kind per column: the schema's filterColumn takes one): ticked values as filters,
 *  a custom filter as customFilters (equal is the operator when none is said, as Excel writes it). */
export function ruleXml(rule: Rule): string {
  if (rule.only) return `<filters${rule.only.includes("") ? ' blank="1"' : ""}>${rule.only.filter((x) => x !== "").map((x) => tag("filter", { val: x })).join("")}</filters>`;
  if (rule.custom) return tag("customFilters", { and: rule.custom.and ? 1 : undefined }, rule.custom.conds.map((x) => tag("customFilter", { operator: x.op === "equal" ? undefined : x.op, val: x.val })).join(""));
  return "";
}
export function filterColumnsXml(rules: Record<number, Rule>, range: Rect): string {
  return Object.entries(rules).map(([c, rule]) => [Number(c) - range.c1, rule] as const).filter(([k]) => k >= 0 && k <= range.c2 - range.c1).sort((x, y) => x[0] - y[0]).map(([k, rule]) => {
    const body = ruleXml(rule);
    return body ? tag("filterColumn", { colId: k }, body) : "";
  }).join("");
}
/** A filter's own XML (`af`, read from `src` with its range `wasQ`) written for where it is now (`now`), filterColumn by
 *  filterColumn: each moved to its column's new place (`move`: a sheet column then → now, null once deleted, whose
 *  criteria then go), kept as written while the editor holds the same rule for it (criteria it can't show included),
 *  written anew where the editor changed it, and a rule set here on another column added. Never rebuilt from the rules
 *  alone. The file's own XML, byte for byte, when nothing about it changed. */
export function keptFilterXml(src: string, af: El, wasQ: Rect, now: Rect, rules: Record<number, Rule>, move: (c: number) => number | null): string {
  const cols: [number, string][] = [], seen = new Set<number>();
  let changed = rectA1(wasQ) !== rectA1(now);
  for (const fc of kids(af, "filterColumn")) {
    const id = Number(fc.a.colId ?? 0), old = wasQ.c1 + id, c = move(old);
    if (c === null || c < now.c1 || c > now.c2) { changed = true; continue; } // its column went: so do its criteria
    seen.add(c);
    const had = readFilterRules({ ...af, k: [fc] }, wasQ)[old], want = rules[c];
    if (JSON.stringify(had ?? null) === JSON.stringify(want ?? null)) { if (c - now.c1 !== id) changed = true; cols.push([c - now.c1, c - now.c1 === id ? raw(src, fc) : retag(src, fc, { colId: c - now.c1 })]); }
    else { changed = true; if (want) cols.push([c - now.c1, filterColumnsXml({ [c]: want }, now)]); }
  }
  for (const [k, rule] of Object.entries(rules)) { const c = Number(k); if (!seen.has(c) && c >= now.c1 && c <= now.c2) { changed = true; cols.push([c - now.c1, filterColumnsXml({ [c]: rule }, now)]); } }
  if (!changed) return raw(src, af);
  cols.sort((x, y) => x[0] - y[0]);
  // what else it holds goes back as it was (a sort record only while the range hasn't moved): the element patched
  const moved = rectA1(wasQ) !== rectA1(now);
  return patchEl(src, af, { ref: rectA1(now) }, { mine: (k) => local(k.n) === "filterColumn" || (moved && local(k.n) === "sortState"), body: cols.map((x) => x[1]).join(""), before: () => true });
}
/** A table part as the editor sees it (null when it can't be read). */
export function readTable(path: string, xml: string): Table | null {
  try {
    const root = parse(xml), at = parseRect((root.a.ref ?? "").replace(/\$/g, ""));
    if (!at || local(root.n) !== "table") return null;
    const cols: TCol[] = kids(kid(root, "tableColumns"), "tableColumn").map((el) => {
      const calc = kid(el, "calculatedColumnFormula"), tf = kid(el, "totalsRowFormula");
      return {
        id: Number(el.a.id ?? 0), name: unX(el.a.name ?? ""), xml: raw(xml, el),
        ...(el.a.totalsRowFunction && el.a.totalsRowFunction !== "none" ? { fn: el.a.totalsRowFunction } : {}),
        ...(el.a.totalsRowLabel !== undefined ? { label: unX(el.a.totalsRowLabel) } : {}),
        ...(calc && calc.t ? { calc: fromExcel(xmlTrim(calc.t)) } : {}), ...(tf && tf.t ? { totalF: fromExcel(xmlTrim(tf.t)) } : {}),
      };
    });
    const header = Number(root.a.headerRowCount ?? 1) === 0 ? 0 : 1, totals = Number(root.a.totalsRowCount ?? 0) > 0 ? 1 : 0;
    const af = kid(root, "autoFilter"), si = kid(root, "tableStyleInfo");
    const t: Table = {
      id: Number(root.a.id ?? 0), name: root.a.displayName ?? root.a.name ?? "Table", at, header, totals, cols, path, top: Math.max(0, ...cols.map((x) => x.id)),
      style: si ? { ...(si.a.name ? { name: si.a.name } : {}), rows: xbool(si.a.showRowStripes, false) ? 1 : 0, cols: xbool(si.a.showColumnStripes, false) ? 1 : 0, first: xbool(si.a.showFirstColumn, false) ? 1 : 0, last: xbool(si.a.showLastColumn, false) ? 1 : 0 } : null,
      filter: null,
    };
    if (af) { const q = parseRect((af.a.ref ?? "").replace(/\$/g, "")) ?? filterRange(t); t.filter = readFilterRules(af, q); }
    return t;
  } catch { return null; }
}

// ── Writing ──────────────────────────────────────────────
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const TABLE_ORDER = ["autoFilter", "sortState", "tableColumns", "tableStyleInfo", "extLst"];
function colXml(c: TCol): string {
  const el = c.xml ? parse(c.xml) : null, src = c.xml ?? "";
  const a: Record<string, string | undefined> = { ...(el?.a ?? {}), id: String(c.id), name: c.name, totalsRowFunction: c.fn, totalsRowLabel: c.label };
  if (!c.fn) delete a.totalsRowFunction;
  if (c.label === undefined) delete a.totalsRowLabel;
  const keep = (el?.k ?? []).filter((k) => !["calculatedColumnFormula", "totalsRowFormula"].includes(local(k.n))).map((k) => raw(src, k)).join("");
  const own = (name: string, f: string | undefined) => { if (f === undefined) return ""; const was = kid(el ?? undefined, name); return tag(was?.n ?? name, was?.a ?? {}, esc(toExcel(f))); };
  return tag(el?.n ?? "tableColumn", a, own("calculatedColumnFormula", c.calc) + own("totalsRowFormula", c.fn === "custom" ? c.totalF : undefined) + keep);
}
/** A table's part: the one it came from with the editor's parts made again (range, header and total rows, filter,
 *  columns, style), everything else (sort state, extensions, column details) as it was. */
export function tableXml(t: Table, src: string | null): string {
  const root = src ? parse(src) : null;
  const a: Record<string, string | undefined> = root ? { ...root.a } : { xmlns: NS };
  if (!root || root.a.displayName !== t.name) a.name = t.name; // Excel's own name follows a rename
  a.id = String(t.id); a.displayName = t.name; a.ref = rectA1(t.at);
  a.headerRowCount = t.header ? undefined : "0";
  a.totalsRowCount = t.totals ? "1" : undefined;
  // "has the total row ever been shown": left as the file said, and true from the moment it is
  a.totalsRowShown = t.totals || (root && Number(root.a.totalsRowCount ?? 0) > 0) ? undefined : root?.a.totalsRowShown ?? "0";
  if (!root) a.totalsRowShown = t.totals ? undefined : "0";
  const order = ["xmlns", "id", "name", "displayName", "ref"];
  // a file's own table keeps its attributes in their order; a new one has Excel's
  const attrs = root ? a : Object.fromEntries([...order.filter((k) => k in a).map((k) => [k, a[k]] as const), ...Object.entries(a).filter(([k]) => !order.includes(k))]);
  const made: Record<string, string | null> = {};
  // the filter buttons: the file's own while nothing about them changed (they may hold criteria the editor can't show)
  const af = kid(root ?? undefined, "autoFilter"), fr = filterRange(t);
  if (t.filter && t.header) {
    const wasQ = af ? parseRect((af.a.ref ?? "").replace(/\$/g, "")) : null;
    if (af && wasQ) {
      // the file's own filter, each column's criteria following that column by its id (columns put in or taken out
      // anywhere move the rest; a column that went takes its criteria with it)
      const wasT = parseRect((root!.a.ref ?? "").replace(/\$/g, "")) ?? wasQ, ids = kids(kid(root!, "tableColumns"), "tableColumn").map((el) => Number(el.a.id ?? 0));
      const move = (c: number) => { const id = ids[c - wasT.c1]; if (id === undefined) return null; const k = t.cols.findIndex((x) => x.id === id); return k < 0 ? null : t.at.c1 + k; };
      made.autoFilter = keptFilterXml(src!, af, wasQ, fr, t.filter, move);
    } else made.autoFilter = tag("autoFilter", { ref: rectA1(fr) }, filterColumnsXml(t.filter, fr));
  } else made.autoFilter = null;
  // a sort state is only a record of the last sort: kept while the table hasn't moved, else left out
  const ss = kid(root ?? undefined, "sortState");
  if (ss) { const q = parseRect((ss.a.ref ?? "").replace(/\$/g, "")), was = parseRect((root!.a.ref ?? "").replace(/\$/g, "")); made.sortState = q && was && rectA1(was) === rectA1(t.at) ? raw(src!, ss) : null; }
  made.tableColumns = tag("tableColumns", { count: t.cols.length }, t.cols.map(colXml).join(""));
  const si = kid(root ?? undefined, "tableStyleInfo");
  made.tableStyleInfo = t.style ? tag(si?.n ?? "tableStyleInfo", { ...(si?.a ?? {}), name: t.style.name, showFirstColumn: t.style.first ? "1" : "0", showLastColumn: t.style.last ? "1" : "0", showRowStripes: t.style.rows ? "1" : "0", showColumnStripes: t.style.cols ? "1" : "0" }) : null;
  const shell = root ? `${tag(root.n, attrs).slice(0, -2)}></${root.n}>` : `${tag("table", attrs).slice(0, -2)}></table>`;
  if (!root) return assemble(shell, parse(shell), TABLE_ORDER, made);
  // the original's children, under the new start tag
  const body = assemble(src!, root, TABLE_ORDER, made);
  return tag(root.n, attrs).slice(0, -2) + ">" + body.slice(root.i - root.s);
}

/** The sheet with every table's header cells saying their column names (Excel repairs a file where they don't). */
export function headersFixed(sh: Sheet): Sheet {
  let ed: ReturnType<typeof editor> | null = null;
  for (const t of sh.tables ?? []) {
    if (!t.header) continue;
    t.cols.forEach((col, i) => {
      const c = t.at.c1 + i, cell = (ed ?? null)?.get(t.at.r1, c) ?? getCell(sh, t.at.r1, c);
      if (cell?.v === col.name && cell.f === undefined && !cell.g) return; // (a value spilled here isn't the cell's own)
      ed ??= editor(sh);
      ed.set(t.at.r1, c, { v: col.name, ...(cell?.s ? { s: cell.s } : {}) });
    });
  }
  return ed ? (ed as ReturnType<typeof editor>).done() : sh;
}

// ── Names ────────────────────────────────────────────────
/** Why a name can't be a table's name (null: it can). Excel's rules: a letter, underscore or backslash first, then
 *  letters, digits, periods and underscores; not a cell reference; up to 255 characters; unique across the workbook's
 *  tables and defined names. */
export function tableNameProblem(book: Book, name: string, except?: { si: number; id: number }): string | null {
  const n = name.trim();
  if (!n) return "A table needs a name.";
  if (n.length > 255) return "A table name can be up to 255 characters.";
  if (!/^[A-Za-z_\\À-￿][\w.À-￿]*$/.test(n)) return "A table name starts with a letter or an underscore and has only letters, numbers, periods and underscores (no spaces).";
  if (/^[A-Za-z]{1,3}\d+$/.test(n) || /^[RrCc]\d*$/.test(n) || /^R\d*C\d*$/i.test(n)) return "That reads as a cell address. Pick another name.";
  const low = n.toLowerCase();
  for (const [si, sh] of book.sheets.entries()) for (const t of sh.tables ?? []) if (t.name.toLowerCase() === low && !(except && except.si === si && except.id === t.id)) return `There's already a table called “${t.name}”.`;
  if (book.names?.some((x) => x.name.toLowerCase() === low)) return `There's already a name “${n}” in this workbook.`;
  return null;
}
export function freeTableName(book: Book, base = "Table"): string {
  for (let i = 1; ; i++) if (!tableNameProblem(book, `${base}${i}`)) return `${base}${i}`;
}
export const nextTableId = (book: Book) => 1 + Math.max(0, ...book.sheets.flatMap((s) => (s.tables ?? []).map((t) => t.id)));
/** Column names as Excel makes them: text, not empty (Column1…), and no two alike (a second "Qty" is "Qty2"). */
export function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>(), out: string[] = [];
  names.forEach((raw0, i) => {
    let n = raw0.replace(/[\r\n]+/g, " ").trim() || `Column${i + 1}`;
    if (seen.has(n.toLowerCase())) { const base = n; for (let k = 2; ; k++) if (!seen.has(`${base}${k}`.toLowerCase())) { n = `${base}${k}`; break; } }
    seen.add(n.toLowerCase());
    out.push(n);
  });
  return out;
}

// ── Structured references ────────────────────────────────
export type Located = { sid: number; si: number; t: Table };
/** Every table in the workbook by its name (lower case). */
const indexes = new WeakMap<readonly Sheet[], Map<string, Located>>();
export function tableIndex(book: Book): Map<string, Located> {
  let m = indexes.get(book.sheets);
  if (!m) {
    m = new Map();
    book.sheets.forEach((sh, si) => { for (const t of sh.tables ?? []) m!.set(t.name.toLowerCase(), { sid: sh.id, si, t }); });
    indexes.set(book.sheets, m);
  }
  return m;
}
/** The cells a structured reference means, written in a formula at (r, c) of sheet `sid`: a range, or an error. */
export function srefArea(book: Book, s: SRef, sid: number, r: number, c: number): { sid: number; r1: number; c1: number; r2: number; c2: number } | "#REF!" | "#VALUE!" {
  let hit: Located | undefined;
  if (s.table !== undefined) hit = tableIndex(book).get(s.table.toLowerCase());
  else { const sh = book.sheets.find((x) => x.id === sid), t = sh && tableAt(sh, r, c); if (t) hit = { sid, si: book.sheets.indexOf(sh!), t }; }
  if (!hit) return "#REF!";
  const t = hit.t, d = dataRows(t);
  let r1 = d.r1, r2 = d.r2;
  const items = new Set(s.items);
  if (items.has("#all")) { r1 = t.at.r1; r2 = t.at.r2; }
  else if (items.has("#this row")) { if (hit.sid !== sid || r < d.r1 || r > d.r2) return "#VALUE!"; r1 = r2 = r; }
  else {
    const head = items.has("#headers"), tot = items.has("#totals"), data = items.has("#data") || (!head && !tot);
    if ((head && !t.header) || (tot && !t.totals)) return "#REF!";
    r1 = head ? t.at.r1 : data ? d.r1 : t.at.r2;
    r2 = tot ? t.at.r2 : data ? d.r2 : t.at.r1;
  }
  let c1 = t.at.c1, c2 = t.at.c2;
  if (s.c1 !== undefined) {
    const a = colIndexOf(t, s.c1), b = s.c2 !== undefined ? colIndexOf(t, s.c2) : a;
    if (a < 0 || b < 0) return "#REF!";
    c1 = t.at.c1 + Math.min(a, b); c2 = t.at.c1 + Math.max(a, b);
  }
  if (r2 < r1) return "#REF!";
  return { sid: hit.sid, r1, c1, r2, c2 };
}
/** The same references with a table, or one of its columns, renamed (null: renamed to nothing, the column was deleted). */
export function renameInSrefs(f: string, table: string, from: { col?: string; table?: string }, to: string | null): string {
  const low = table.toLowerCase();
  return mapSrefs(f, (s) => {
    if ((s.table ?? "").toLowerCase() !== low) return undefined;
    if (from.table !== undefined) return to === null ? null : { ...s, table: to };
    const k = from.col!.toLowerCase(), hit = (x?: string) => x !== undefined && x.toLowerCase() === k;
    if (!hit(s.c1) && !hit(s.c2)) return undefined;
    if (to === null) return null;
    return { ...s, ...(hit(s.c1) ? { c1: to } : {}), ...(hit(s.c2) ? { c2: to } : {}) };
  });
}
/** A table's columns renamed all at once (old name, any case, to new): every structured reference to one of them
 *  follows that column, in one pass, so headers swapped (A, B typed over as B, A) swap the references too, never chain
 *  A to B to A (review round 15). */
export function renameColsInSrefs(f: string, table: string, map: ReadonlyMap<string, string>): string {
  const low = table.toLowerCase();
  return mapSrefs(f, (s) => {
    if ((s.table ?? "").toLowerCase() !== low) return undefined;
    const to = (x?: string) => (x === undefined ? undefined : map.get(x.toLowerCase()));
    const n1 = to(s.c1), n2 = to(s.c2);
    if (n1 === undefined && n2 === undefined) return undefined;
    return { ...s, ...(n1 !== undefined ? { c1: n1 } : {}), ...(n2 !== undefined ? { c2: n2 } : {}) };
  });
}
/** References to a table written as plain cell addresses (what Convert to Range does, and what a deleted table leaves:
 *  #REF!). Excel writes them with the sheet name and $ signs; "this row" keeps its row relative. */
export function srefsToA1(f: string, book: Book, table: string, home: number, at: { r: number; c: number }, gone = false): string {
  const low = table.toLowerCase();
  return mapSrefs(f, (s) => {
    if ((s.table ?? "").toLowerCase() !== low) return undefined;
    if (gone) return null;
    const area = srefArea(book, s, home, at.r, at.c);
    if (typeof area === "string") return null;
    const sh = book.sheets.find((x) => x.id === area.sid)!, p = sheetPrefix(sh.name), row = s.items.includes("#this row");
    const cell = (r: number, c: number) => `$${a1(r, c).replace(/(\d+)$/, row ? "$1" : "$$$1")}`;
    return area.r1 === area.r2 && area.c1 === area.c2 ? p + cell(area.r1, area.c1) : `${p}${cell(area.r1, area.c1)}:${cell(area.r2, area.c2)}`;
  });
}

// ── Inserted and deleted rows and columns ────────────────
/** A sheet's tables after rows or columns were inserted (n > 0) or deleted (n < 0) at `at`. A table whose every row or
 *  column went goes too (its name is returned in `gone`); one that lost columns loses them (`dropped`). */
export function shiftTables(sh: Sheet, axis: "row" | "col", at: number, n: number): { tables: Table[] | undefined; gone: string[]; dropped: { table: string; col: string }[]; grown: { t: Table; from: number; n: number }[] } {
  const gone: string[] = [], dropped: { table: string; col: string }[] = [], grown: { t: Table; from: number; n: number }[] = [];
  const out: Table[] = [];
  // (each row of a table's filter goes where its row goes: what the filter hides is its own, review round 12)
  const rowTo = (r: number) => (r < at ? r : n < 0 && r < at - n ? null : r + n);
  const carried = (t: Table, now: Table): Table => (t.hid || t.kept ? carryHid(now, t.at.r1, filterRange(now), rowTo) : now);
  for (const t of sh.tables ?? []) {
    let { r1, c1, r2, c2 } = t.at;
    if (axis === "row") {
      if (n > 0) { if (at <= r1) { r1 += n; r2 += n; } else if (at <= r2) { r2 += n; grown.push({ t, from: at, n }); } }
      else {
        const end = at - n;
        if (at <= r1 && end > r2) { gone.push(t.name); continue; }
        // (ops refuse to delete a header row or every data row on their own; a deleted total row is just gone)
        const lostTotal = t.totals && t.at.r2 >= at && t.at.r2 < end;
        r1 = r1 < at ? r1 : r1 < end ? at : r1 + n; r2 = r2 < at ? r2 : r2 < end ? at - 1 : r2 + n;
        if (lostTotal) { out.push(carried(t, { ...t, at: { r1, c1, r2, c2 }, totals: 0 })); continue; }
      }
      if (r1 >= MAX_ROWS) { gone.push(t.name); continue; } // pushed off the sheet's last row
      if (r2 >= MAX_ROWS) r2 = MAX_ROWS - 1;
      out.push(carried(t, { ...t, at: { r1, c1, r2, c2 } }));
    } else {
      let cols = t.cols.slice();
      if (n > 0) {
        if (at <= c1) { c1 += n; c2 += n; }
        else if (at <= c2) { // new columns inside the table are new table columns
          const first = nextColId(t);
          const fresh = uniqueNames([...cols.map((x) => x.name), ...Array.from({ length: n }, () => "")]).slice(cols.length).map((name, i) => ({ id: first + i, name }));
          cols.splice(at - c1, 0, ...fresh);
          c2 += n;
        }
      } else {
        const end = at - n;
        if (at <= c1 && end > c2) { gone.push(t.name); continue; }
        const lo = Math.max(at, c1), hi = Math.min(end - 1, c2);
        if (lo <= hi) { for (const x of cols.slice(lo - c1, hi - c1 + 1)) dropped.push({ table: t.name, col: x.name }); cols = [...cols.slice(0, lo - c1), ...cols.slice(hi - c1 + 1)]; }
        c1 = c1 < at ? c1 : c1 < end ? at : c1 + n; c2 = c2 < at ? c2 : c2 < end ? at - 1 : c2 + n;
      }
      if (c1 >= MAX_COLS) { gone.push(t.name); continue; }
      if (c2 >= MAX_COLS) c2 = MAX_COLS - 1;
      const filter = t.filter ? Object.fromEntries(Object.entries(t.filter).flatMap(([k, v]) => { const c = Number(k); if (n < 0 && c >= at && c < at - n) return []; return [[c >= at ? c + n : c, v]]; })) : t.filter;
      out.push({ ...t, at: { r1, c1, r2, c2 }, cols, filter, top: Math.max(nextColId(t), nextColId({ cols })) - 1 });
    }
  }
  return { tables: out.length ? out : undefined, gone, dropped, grown };
}

// ── Typing into and next to a table ──────────────────────
/** A formula as Excel shows it in a table's own cells: Sales[[#This Row],[Qty]] is [@Qty] there (the file keeps the
 *  long form; typing either is fine, qualify() writes it out again). */
export function friendly(sh: Sheet, r: number, c: number, f: string): string {
  const t = f.includes("[") ? tableAt(sh, r, c) : undefined;
  if (!t) return f;
  const low = t.name.toLowerCase();
  return mapSrefs(f, (s) => {
    if ((s.table ?? "").toLowerCase() !== low || s.items.length !== 1 || s.items[0] !== "#this row" || s.c1 === undefined) return undefined;
    const one = s.c2 === undefined || s.c2 === s.c1, plain = one && /^[\w ]+$/.test(s.c1) && !/^\d/.test(s.c1);
    return plain ? `[@${s.c1}]` : `[@${srefText({ items: [], c1: s.c1, c2: one ? undefined : s.c2 }).replace(/^\[|\]$/g, "").replace(/^([^[])/, "[$1").replace(/([^\]])$/, "$1]")}]`;
  });
}


/** A typed formula's table references checked and written in full: [@Qty] in a table is Sales[[#This Row],[Qty]], the
 *  way Excel stores it. Throws, in words, for a table or column that isn't there. */
export function qualify(book: Book, sh: Sheet, r: number, c: number, f: string): string {
  if (!f.includes("[")) return f;
  const index = tableIndex(book);
  return mapSrefs(f, (s) => {
    const t = s.table === undefined ? tableAt(sh, r, c) : index.get(s.table.toLowerCase())?.t;
    if (!t) throw new Error(s.table === undefined ? "[Column] and [@Column] work only inside a table. Outside one, name the table: Table1[Column]." : `There's no table called “${s.table}”.`);
    for (const col of [s.c1, s.c2]) if (col !== undefined && colIndexOf(t, col) < 0) throw new Error(`The table ${t.name} has no column called “${col}”.`);
    return { ...s, table: t.name };
  });
}
const blank = (sh: Sheet, r: number, c: number) => { const x = getCell(sh, r, c); return !x || (x.v === null && x.f === undefined); };
/** What Excel's AutoExpansion does: typing in the row just under a table (with no total row) or the column just right
 *  of it makes that row or column part of the table, and a calculated column fills the new row. A formula typed into
 *  an empty table column fills the whole column and becomes its calculated column. */
export function autoGrow(sh: Sheet, before: Sheet, entries: readonly { r: number; c: number; text: string }[]): Sheet {
  if (!sh.tables?.length || !entries.length) return sh;
  let ed: ReturnType<typeof editor> | null = null;
  const get = (r: number, c: number) => (ed ? ed.get(r, c) : getCell(sh, r, c));
  const put = (r: number, c: number, f: string) => { ed ??= editor(sh); const old = ed.get(r, c); ed.set(r, c, { v: null, f, ...(old?.s ? { s: old.s } : {}) }); };
  const typed = (pred: (e: { r: number; c: number; text: string }) => boolean) => entries.filter((e) => e.text !== "" && pred(e));
  const others = (t: Table, r: number, c: number) => sh.tables!.some((x) => x !== t && inRect(x.at, r, c));
  let changed = false;
  const tables = sh.tables.map((t0) => {
    let t = t0;
    const below = t.at.r2 + 1;
    if (!t.totals && below < MAX_ROWS && typed((e) => e.r === below && e.c >= t.at.c1 && e.c <= t.at.c2).length) {
      let clear = true;
      for (let c = t.at.c1; c <= t.at.c2 && clear; c++) if (!blank(before, below, c) || others(t, below, c)) clear = false;
      if (clear) {
        t = { ...t, at: { ...t.at, r2: below } };
        t.cols.forEach((col, i) => { // the calculated columns reach the new row
          const c = t.at.c1 + i;
          const now = get(below, c);
          if (col.calc === undefined || (now && (now.v !== null || now.f !== undefined))) return;
          const up = get(below - 1, c);
          put(below, c, up?.f !== undefined ? shiftFormula(up.f, 1, 0) : col.calc);
        });
      }
    }
    const right = t.at.c2 + 1, inCol = typed((e) => e.c === right && e.r >= t.at.r1 && e.r <= t.at.r2);
    if (right < MAX_COLS && inCol.length) {
      let clear = true;
      for (let r = t.at.r1; r <= t.at.r2 && clear; r++) if (!blank(before, r, right) || others(t, r, right)) clear = false;
      if (clear) {
        const head = t.header ? inCol.find((e) => e.r === t.at.r1)?.text ?? "" : "";
        const name = uniqueNames([...t.cols.map((x) => x.name), head]).pop()!;
        { const id = nextColId(t); t = { ...t, at: { ...t.at, c2: right }, cols: [...t.cols, { id, name }], top: id }; }
      }
    }
    // a formula typed into an empty column of the table becomes the whole column's
    const d = dataRows(t);
    for (const e of typed((x) => x.text.startsWith("=") && x.r >= d.r1 && x.r <= d.r2 && x.c >= t.at.c1 && x.c <= t.at.c2)) {
      const cell = get(e.r, e.c), i = e.c - t.at.c1;
      if (cell?.f === undefined || t.cols[i].calc !== undefined) continue;
      let empty = true;
      for (let r = d.r1; r <= d.r2 && empty; r++) if (r !== e.r && !blank(before, r, e.c)) empty = false;
      if (!empty || d.r2 === d.r1) continue;
      for (let r = d.r1; r <= d.r2; r++) if (r !== e.r) put(r, e.c, shiftFormula(cell.f, r - e.r, 0));
      t = { ...t, cols: t.cols.map((x, k) => (k === i ? { ...x, calc: shiftFormula(cell.f!, d.r1 - e.r, 0) } : x)) };
    }
    if (t !== t0) changed = true;
    return t;
  });
  if (!changed && !ed) return sh;
  const base = ed ? (ed as ReturnType<typeof editor>).done() : sh;
  return headersFixed({ ...base, tables });
}
