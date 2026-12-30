// The helper panel in Spreadsheets (helper-ui.tsx), the part with no DOM: what goes to the helper (the sheet's used
// range up to a cap, the selection, the active cell), what comes back (a formula the engine must read, a column's new
// values), and how a suggestion is previewed and put in. The preview IS the change: the editor's own edit is run on a
// copy of the workbook as it is, and every cell that copy differs in is what's shown (table columns filling themselves,
// a header renamed to stay unique, spills, results worked out again); putting it in installs that very copy, as one
// edit through the editor's door (one Undo, the save checks), and only while the workbook is still the one it was
// worked out on. The server (server/office-sheet-helper.ts) uses the same caps and readers.
import { MAX_COLS, MAX_ROWS, a1, bounds, colName, eachIn, getCell, pushAll, rectA1, styleOf, type Book, type Cell, type Rect, type Sheet } from "./model.ts";
import { formatValue } from "./format.ts";
import { formulaProblem, tidyFormula } from "./formula.ts";
import * as ops from "./ops.ts";

export const SHEET_MAX = 60_000, SELECTION_MAX = 20_000, QUESTION_MAX = 4_000, CLEAN_MAX = 2_000, SPLIT_MAX = 6;
export const ACTIONS = {
  explain: { label: "Explain this formula" },
  formula: { label: "Write a formula" },
  error: { label: "Why this error" },
  summarise: { label: "Summarise this sheet" },
  clean: { label: "Clean up this column" },
} as const;
export type Action = keyof typeof ACTIONS;
/** Ready-made clean-ups (the question box can say anything else). */
export const CLEANUPS = [
  { id: "trim", label: "Trim spaces", job: "take out spaces at the start and end and doubled spaces inside" },
  { id: "proper", label: "Proper case", job: "write each in proper case (capitalise each word, as names and titles are)" },
  { id: "upper", label: "UPPER case", job: "write each in capitals" },
  { id: "split", label: "Split names", job: "split each full name into first name and last name (two columns)" },
] as const;

const shown = (book: Book, v: unknown, nf?: string) => (v === null || v === undefined ? "" : formatValue(v as never, nf, !!book.pkg?.date1904).text);
const oneLine = (t: string) => t.replace(/\r?\n/g, " ⏎ ").replace(/\t/g, " ");

/** The sheet as the helper reads it: its used range, a line per row (the row's number, then each cell as shown,
 *  tab-separated, under a line of column letters), then each formula with what it shows; cut at `cap` characters on a
 *  row's end, and saying so. */
export function sheetText(book: Book, si: number, cap = SHEET_MAX): { text: string; ref: string; rows: number; sentRows: number; cut: boolean; length: number } {
  const sh = book.sheets[si], b = { r1: Infinity, c1: Infinity, r2: -1, c2: -1 }, all = bounds(sh);
  if (all.count) eachIn(sh, { r1: 0, c1: 0, r2: all.rows - 1, c2: all.cols - 1 }, (r, c, cell) => { if (cell.v !== null || cell.f !== undefined) { b.r1 = Math.min(b.r1, r); b.c1 = Math.min(b.c1, c); b.r2 = Math.max(b.r2, r); b.c2 = Math.max(b.c2, c); } });
  if (b.r2 < 0) return { text: `The sheet “${sh.name}” is empty.`, ref: "", rows: 0, sentRows: 0, cut: false, length: 0 };
  const ref = `${a1(b.r1, b.c1)}:${a1(b.r2, b.c2)}`, rows = b.r2 - b.r1 + 1;
  const head = `Sheet “${sh.name}”, used range ${ref} (${rows} rows, ${b.c2 - b.c1 + 1} columns). A line per row: its number, then its cells as shown, tab-separated.\n\t${Array.from({ length: b.c2 - b.c1 + 1 }, (_, i) => colName(b.c1 + i)).join("\t")}`;
  const lines: string[] = [], formulas: string[] = [];
  let used = head.length, sentRows = 0, cut = false;
  for (let r = b.r1; r <= b.r2; r++) {
    const cells: string[] = [], fs: string[] = [];
    for (let c = b.c1; c <= b.c2; c++) {
      const cell = getCell(sh, r, c);
      cells.push(oneLine(shown(book, cell?.v ?? null, cell ? styleOf(book, cell).nf : undefined)));
      if (cell?.f !== undefined) fs.push(`${a1(r, c)}: =${cell.f} → ${oneLine(shown(book, cell.v, styleOf(book, cell).nf))}`);
    }
    const line = `${r + 1}\t${cells.join("\t").replace(/\t+$/, "")}`, more = line.length + 1 + fs.reduce((n, f) => n + f.length + 1, 0);
    if (used + more > cap) { cut = true; break; }
    used += more; lines.push(line); pushAll(formulas, fs); sentRows++;
  }
  const text = [head, ...lines].join("\n") + (formulas.length ? `\nFORMULAS (cell: formula → what it shows):\n${formulas.join("\n")}` : "") + (cut ? `\n(only the first ${sentRows} of ${rows} rows)` : "");
  return { text, ref, rows, sentRows, cut, length: text.length };
}

/** The selected cells: their address, then each row's cells as shown and the formulas in them (cut at `cap`). */
export function selectionText(book: Book, si: number, q: Rect, cap = SELECTION_MAX): { ref: string; text: string; cells: number; cut: boolean } {
  const sh = book.sheets[si], q2 = ops.reach(sh, q), ref = q2.r1 === q2.r2 && q2.c1 === q2.c2 ? a1(q2.r1, q2.c1) : `${a1(q2.r1, q2.c1)}:${a1(q2.r2, q2.c2)}`;
  const out: string[] = [];
  let used = 0, cut = false;
  for (let r = q2.r1; r <= Math.min(q2.r2, q2.r1 + 5000); r++) {
    const parts: string[] = [];
    for (let c = q2.c1; c <= Math.min(q2.c2, q2.c1 + 200); c++) {
      const cell = getCell(sh, r, c);
      if (!cell || (cell.v === null && cell.f === undefined)) continue;
      parts.push(`${a1(r, c)}=${oneLine(shown(book, cell.v, styleOf(book, cell).nf))}${cell.f !== undefined ? ` (=${cell.f})` : ""}`);
    }
    const line = parts.join("\t");
    if (!line) continue;
    if (used + line.length + 1 > cap) { cut = true; break; }
    used += line.length + 1; out.push(line);
  }
  return { ref, text: out.join("\n"), cells: (q2.r2 - q2.r1 + 1) * (q2.c2 - q2.c1 + 1), cut };
}

/** The active cell: its address, what's typed in it (a formula as written), what it shows, and its error if it has one. */
export function activeCell(book: Book, si: number, r: number, c: number): { ref: string; input: string; shown: string; error: string | null; formula: boolean } {
  const sh = book.sheets[si], cell = getCell(sh, r, c), v = cell?.v ?? null;
  return { ref: a1(r, c), input: ops.inputText(book, cell, { sh, r, c }), shown: shown(book, v, cell ? styleOf(book, cell).nf : undefined), error: cell?.e ? String(v) : null, formula: cell?.f !== undefined };
}

/** A formula out of a helper's answer: the first line that is one (an = put in front when it forgot), code fences and
 *  quotes taken off; and only if the engine reads it (else the reason, and it isn't offered). */
export function offerFormula(answer: string): { formula: string } | { problem: string } {
  const lines = answer.replace(/```[a-z]*\n?|```/gi, "").split(/\r?\n/).map((l) => l.trim().replace(/^[`"“]|[`"”]$/g, "").trim()).filter(Boolean);
  const pick = lines.find((l) => l.startsWith("=")) ?? (lines.length === 1 ? `=${lines[0]}` : "");
  if (!pick || pick.length < 2) return { problem: "The helper didn't answer with a formula." };
  const f = tidyFormula(pick.slice(1)), why = formulaProblem(f);
  return why ? { problem: `The helper's formula doesn't read as a formula here (${why}): =${f}` } : { formula: `=${f}` };
}

/** A cleaned column out of a helper's answer: a JSON array with one item per cell, each the cell's new value, or an
 *  array of values for a cell split across the columns to its right (at most SPLIT_MAX). Anything else is refused. */
export function parseClean(answer: string, n: number): (string[] | string)[] | { problem: string } {
  const raw = answer.replace(/^[\s\S]*?(\[[\s\S]*\])[\s\S]*$/, "$1");
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return { problem: "The helper's answer wasn't a list of the column's new values." }; }
  if (!Array.isArray(v) || v.length !== n) return { problem: `The helper gave ${Array.isArray(v) ? v.length : "no"} values for ${n} cells.` };
  const val = (x: unknown) => (x === null || x === undefined ? "" : typeof x === "string" ? x : typeof x === "number" || typeof x === "boolean" ? String(x) : null);
  const out: (string[] | string)[] = [];
  for (const x of v) {
    if (Array.isArray(x)) {
      const parts = x.map(val);
      if (!parts.length || parts.length > SPLIT_MAX || parts.some((p) => p === null)) return { problem: "The helper's answer wasn't a list of the column's new values." };
      out.push(parts as string[]);
    } else { const s = val(x); if (s === null) return { problem: "The helper's answer wasn't a list of the column's new values." }; out.push(s); }
  }
  return out;
}

/** The cells of a column the clean-up reads: the selection's first column, from its first row to its last (at most
 *  CLEAN_MAX), with what's typed in each. */
export function columnCells(book: Book, si: number, q: Rect): { r: number; c: number; text: string }[] {
  const sh = book.sheets[si], q2 = ops.reach(sh, q), out: { r: number; c: number; text: string }[] = [];
  for (let r = q2.r1; r <= q2.r2 && out.length < CLEAN_MAX; r++) out.push({ r, c: q2.c1, text: ops.inputText(book, getCell(sh, r, q2.c1), { sh, r, c: q2.c1 }) });
  return out;
}

// ── A suggestion: what it would type, and the change that is ──
/** What a suggestion types, on which sheet (by id): each cell as it would be typed. `src` is what the cells it was
 *  worked out from held when it was asked (the column sent for a clean-up, the active cell for a formula): if any of
 *  them hold something else now, the suggestion no longer fits. */
export type Plan = { sid: number; entries: ops.Entry[]; src: { r: number; c: number; text: string }[] };
/** One cell the change makes different. kind: content (what's in it: typed by the suggestion, or filled in by a table
 *  column), spill (a value an array spills there, or no longer), result (a formula's answer worked out again), format
 *  (only its look). before / after: as typed (content) or as shown (the rest); shows: what a formula put there shows. */
export type Change = { sid: number; sheet: string; r: number; c: number; kind: "content" | "spill" | "result" | "format"; before: string; after: string; shows?: string };
/** The change itself: the workbook it was worked out on, the workbook the editor's own edit gives, every cell they
 *  differ in, and anything else that differs (a table growing, a column renamed…), in words. */
export type Preview = { base: Book; next: Book; changes: Change[]; other: string[] };
/** The changes a preview lists on one page: every one is seen before any is put in. */
export const PAGE = 200;
export const pagesOf = (n: number) => Math.max(1, Math.ceil(n / PAGE));
/** Whether every page of a preview's changes has been on screen: nothing is put in before that. */
export const allSeen = (seen: readonly number[], changes: number) => { const pages = pagesOf(changes), on = new Set(seen.filter((k) => Number.isInteger(k) && k >= 0 && k < pages)); return on.size === pages; };

export const inSheet = (r: number, c: number) => Number.isInteger(r) && Number.isInteger(c) && r >= 0 && c >= 0 && r < MAX_ROWS && c < MAX_COLS;
const LAST = a1(MAX_ROWS - 1, MAX_COLS - 1);

/** A formula for one cell, as asked: the active cell held `input` then. */
export const formulaPlan = (book: Book, si: number, r: number, c: number, input: string, formula: string): Plan => ({ sid: book.sheets[si].id, entries: [{ r, c, text: formula }], src: [{ r, c, text: input }] });
/** A cleaned column: each cell's new value, a split value's extra parts in the cells to its right. Only the cells that
 *  change are typed. Refused before anything is worked out when a part would land past the sheet's last column. */
export function cleanPlan(book: Book, si: number, cells: { r: number; c: number; text: string }[], values: (string[] | string)[]): Plan | { problem: string } {
  const sh = book.sheets[si], entries: ops.Entry[] = [];
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i], parts = Array.isArray(values[i]) ? (values[i] as string[]) : [values[i] as string];
    if (!inSheet(cell.r, cell.c + parts.length - 1)) return { problem: `${a1(cell.r, cell.c)} split into ${parts.length} parts would go past the sheet's last column (${colName(MAX_COLS - 1)}). Nothing was changed.` };
    parts.forEach((after, k) => {
      const c = cell.c + k, before = k === 0 ? cell.text : ops.inputText(book, getCell(sh, cell.r, c), { sh, r: cell.r, c });
      if (after !== before) entries.push({ r: cell.r, c, text: after });
    });
  }
  return { sid: sh.id, entries, src: cells.map((x) => ({ r: x.r, c: x.c, text: x.text })) };
}
/** Whether the cells a suggestion was worked out from still hold what they held. */
export function stillFits(book: Book, plan: Plan): boolean {
  const sh = book.sheets.find((s) => s.id === plan.sid);
  return !!sh && plan.src.every((x) => ops.inputText(book, getCell(sh, x.r, x.c), { sh, r: x.r, c: x.c }) === x.text);
}
/** The change a plan is: the editor's own edit run on a copy of `book`, and every difference. Refused, with the reason,
 *  when a cell is outside the sheet or the edit itself is refused (part of an older array, the sheet gone…). */
export function previewOf(book: Book, plan: Plan): Preview | { problem: string } {
  const si = book.sheets.findIndex((s) => s.id === plan.sid);
  if (si < 0) return { problem: "That sheet isn't in the workbook any more." };
  const out = plan.entries.find((e) => !inSheet(e.r, e.c));
  if (out) return { problem: `That would go outside the sheet (its last cell is ${LAST}). Nothing was changed.` };
  if (!plan.entries.length) return { base: book, next: book, changes: [], other: [] };
  let next: Book;
  try { next = ops.setInputs(book, si, plan.entries); } catch (e: any) { return { problem: e?.message ?? String(e) }; }
  return { base: book, next, ...diffBooks(book, next) };
}
/** What putting a preview in comes to, now: the very workbook it showed (when the workbook is still the one it was
 *  worked out on), a new preview worked out on the workbook as it is now (when something else changed it since), or
 *  nothing (the cells it was worked out from changed: ask again; or the edit is refused now). */
export type Settled = { kind: "install"; book: Book } | { kind: "again"; preview: Preview } | { kind: "gone" } | { kind: "problem"; problem: string };
export function settle(current: Book, plan: Plan, p: Preview): Settled {
  if (!stillFits(current, plan)) return { kind: "gone" };
  if (current === p.base) return { kind: "install", book: p.next };
  const again = previewOf(current, plan);
  return "problem" in again ? { kind: "problem", problem: again.problem } : { kind: "again", preview: again };
}

// ── Every difference between two workbooks ──
const KEYS = ["v", "f", "s", "e", "si", "a", "m", "dyn", "g", "sp", "rx", "fx", "fe", "iso"] as const;
/** Two stored cells hold the same (an absent cell and an empty, unformatted one are the same). */
export function sameCell(x: Cell | undefined, y: Cell | undefined): boolean {
  if (x === y) return true;
  const ex = !x || (x.v === null && x.f === undefined && !x.s), ey = !y || (y.v === null && y.f === undefined && !y.s);
  if (ex || ey) return ex && ey;
  return KEYS.every((k) => (x as any)[k] === (y as any)[k]);
}
/** Plain data the same all the way down (Maps, Sets, arrays, objects). */
export function same(x: unknown, y: unknown): boolean {
  if (x === y) return true;
  if (typeof x !== "object" || typeof y !== "object" || !x || !y) return Number.isNaN(x) && Number.isNaN(y);
  if (x instanceof Map || y instanceof Map) { if (!(x instanceof Map && y instanceof Map) || x.size !== y.size) return false; for (const [k, v] of x) if (!y.has(k) || !same(v, y.get(k))) return false; return true; }
  if (x instanceof Set || y instanceof Set) { if (!(x instanceof Set && y instanceof Set) || x.size !== y.size) return false; for (const v of x) if (!y.has(v)) return false; return true; }
  if (Array.isArray(x) !== Array.isArray(y)) return false;
  const kx = Object.keys(x).filter((k) => (x as any)[k] !== undefined), ky = Object.keys(y).filter((k) => (y as any)[k] !== undefined);
  return kx.length === ky.length && kx.every((k) => same((x as any)[k], (y as any)[k]));
}
/** Each stored cell two versions of a sheet differ in (chunks they share are skipped). */
function eachDiff(a: Sheet, b: Sheet, fn: (r: number, c: number, x: Cell | undefined, y: Cell | undefined) => void) {
  if (a.chunks === b.chunks) return;
  for (const k of new Set([...a.chunks.keys(), ...b.chunks.keys()])) {
    const x = a.chunks.get(k), y = b.chunks.get(k);
    if (x === y) continue;
    const base = k << 6;
    for (const i of new Set([...(x?.keys() ?? []), ...(y?.keys() ?? [])])) {
      const p = x?.get(i), q = y?.get(i);
      if (!sameCell(p, q)) fn(base + (i >> 14), i & 16383, p, q);
    }
  }
}
type TableLike = { name: string; at: Rect; cols: readonly { id: number; name: string; calc?: string }[] };
/** What changes about a table, in words: its name, its range, its columns (named, added, gone, filling themselves). */
function tableWords(t: TableLike, u: TableLike, rest: boolean): string {
  const out: string[] = [];
  if (t.name !== u.name) out.push(`it's named ${u.name}`);
  if (rectA1(t.at) !== rectA1(u.at)) out.push(`it covers ${rectA1(u.at)} (it covered ${rectA1(t.at)})`);
  const was = new Map(t.cols.map((c) => [c.id, c]));
  for (const c of u.cols) {
    const o = was.get(c.id);
    if (!o) out.push(`a column “${c.name}” is added`);
    else {
      if (o.name !== c.name) out.push(`the column “${o.name}” is named “${c.name}”`);
      if (o.calc !== c.calc) out.push(c.calc === undefined ? `the column “${c.name}” no longer fills itself` : `the column “${c.name}” fills itself with =${c.calc}`);
    }
  }
  for (const o of t.cols) if (!u.cols.some((c) => c.id === o.id)) out.push(`the column “${o.name}” goes`);
  if (rest) out.push("its settings change");
  return `The table ${t.name}: ${out.join("; ")}.`;
}
const SHEET_PARTS: [keyof Sheet, string][] = [["merges", "merged cells"], ["colW", "column widths"], ["rowH", "row heights"], ["colS", "column formats"], ["freeze", "frozen panes"], ["filter", "the filter"], ["hideR", "hidden rows"], ["hideC", "hidden columns"], ["cf", "conditional formatting"], ["dv", "data validation"], ["notes", "notes"], ["threads", "comments"], ["drawing", "charts and pictures"], ["pivots", "pivot tables"], ["print", "page setup"], ["links", "links"], ["spark", "sparklines"], ["state", "whether it's hidden"]];
const KIND_ORDER = { content: 0, spill: 1, result: 2, format: 3 } as const;
/** Every cell `b` differs from `a` in, sheet by sheet, and in words anything else that differs (tables, names…). */
export function diffBooks(a: Book, b: Book): { changes: Change[]; other: string[] } {
  const changes: Change[] = [], other: string[] = [], order = new Map(b.sheets.map((s, i) => [s.id, i]));
  const byId = new Map(b.sheets.map((s) => [s.id, s]));
  for (const sa of a.sheets) {
    const sb = byId.get(sa.id);
    if (!sb) { other.push(`The sheet “${sa.name}” goes.`); continue; }
    if (sa === sb) continue;
    if (sa.name !== sb.name) other.push(`The sheet “${sa.name}” is named “${sb.name}”.`);
    eachDiff(sa, sb, (r, c, x, y) => {
      const was = ops.inputText(a, x, { sh: sa, r, c }), now = ops.inputText(b, y, { sh: sb, r, c });
      const before = shown(a, x?.v ?? null, x ? styleOf(a, x).nf : undefined), after = shown(b, y?.v ?? null, y ? styleOf(b, y).nf : undefined);
      // a value an array spills there (or no longer); what's in the cell; a formula's answer; only its look
      const kind: Change["kind"] = y?.g || (x?.g && !y) ? "spill" : x?.g || was !== now ? "content" : before !== after && y?.f !== undefined ? "result" : "format";
      const ch: Change = kind === "content" ? { sid: sb.id, sheet: sb.name, r, c, kind, before: was, after: now } : { sid: sb.id, sheet: sb.name, r, c, kind, before, after };
      if (kind === "content" && y?.f !== undefined) ch.shows = after;
      changes.push(ch);
    });
    if (!same(sa.tables ?? [], sb.tables ?? [])) {
      const ta = new Map((sa.tables ?? []).map((t) => [t.id, t])), tb = new Map((sb.tables ?? []).map((t) => [t.id, t]));
      for (const [id, t] of ta) {
        const u = tb.get(id);
        if (!u) other.push(`The table ${t.name} goes.`);
        else if (!same(t, u)) other.push(tableWords(t, u, !same({ ...t, at: 0, cols: 0, name: 0 }, { ...u, at: 0, cols: 0, name: 0 }) || !same(t.cols.map(({ name: _n, calc: _c, ...x }) => x), u.cols.map(({ name: _n, calc: _c, ...x }) => x))));
      }
      for (const [id, u] of tb) if (!ta.has(id)) other.push(`A table ${u.name} is made over ${rectA1(u.at)}.`);
    }
    for (const [k, words] of SHEET_PARTS) if (!same(sa[k], sb[k])) other.push(`The ${words} on “${sb.name}” change.`);
  }
  for (const sb of b.sheets) if (!a.sheets.some((s) => s.id === sb.id)) other.push(`A sheet “${sb.name}” is added.`);
  if (!same(a.names ?? [], b.names ?? [])) other.push("The workbook's names change.");
  changes.sort((x, y) => KIND_ORDER[x.kind] - KIND_ORDER[y.kind] || (order.get(x.sid) ?? 0) - (order.get(y.sid) ?? 0) || x.r - y.r || x.c - y.c);
  return { changes, other };
}
