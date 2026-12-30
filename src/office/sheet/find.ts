// Find and replace in a workbook, the way Excel's Find and Replace box works: in the formulas as typed (what the
// formula bar shows) or in the values as shown, part of a cell or the whole of it, matching case or not, with Excel's
// wildcards (? one character, * any run, ~ before either for the character itself), on this sheet or every sheet, by
// rows. Replacing changes the text and enters it again (a number stays a number, a formula stays a formula). No DOM.
// Built from Microsoft's help article on finding and replacing text and numbers on a worksheet (the options, the
// wildcards, the search order).
import { d1904, eachCell, getCell, pushAll, type Book, type Cell } from "./model.ts";
import { formatText } from "./format.ts";
import { inputText, setInputs } from "./ops.ts";

export type FindOpts = { what: string; matchCase?: boolean; whole?: boolean; values?: boolean; everywhere?: boolean };
export type Hit = { si: number; r: number; c: number };

/** The pattern as a regular expression: Excel's wildcards, the rest taken as it is. */
export function patternOf(o: FindOpts, global = false): RegExp | null {
  if (!o.what) return null;
  let src = "";
  for (let i = 0; i < o.what.length; i++) {
    const ch = o.what[i];
    if (ch === "~" && i + 1 < o.what.length && "*?~".includes(o.what[i + 1])) { src += `\\${o.what[++i]}`; continue; }
    src += ch === "*" ? "[\\s\\S]*?" : ch === "?" ? "[\\s\\S]" : ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  if (o.whole) src = `^(?:${src})$`;
  return new RegExp(src, `${o.matchCase ? "" : "i"}${global ? "g" : ""}`);
}
/** What a cell is searched in: its formula or typed entry, or the value as shown. */
export function searchText(book: Book, cell: Cell | undefined, o: FindOpts): string {
  if (!cell || (cell.g && !o.values)) return ""; // a value an array spilled isn't typed anywhere (Excel finds it under Values)
  if (o.values) return cell.v === null ? "" : cell.e ? String(cell.v) : formatText(cell.v, cell.s ? book.styles.list[cell.s]?.nf : undefined, d1904(book));
  return inputText(book, cell);
}
/** Every match, sheet by sheet (this one alone unless `everywhere`), row by row. */
export function findAll(book: Book, si: number, o: FindOpts, limit = 10_000): Hit[] {
  const re = patternOf(o);
  if (!re) return [];
  const out: Hit[] = [];
  const sheets = o.everywhere ? book.sheets.map((_, i) => i) : [si];
  for (const i of sheets) {
    const found: Hit[] = [];
    eachCell(book.sheets[i], (r, c, cell) => { if (found.length < limit && re.test(searchText(book, cell, o))) found.push({ si: i, r, c }); });
    found.sort((a, b) => a.r - b.r || a.c - b.c);
    pushAll(out, found);
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}
/** The next match after (r, c) on sheet si (or the one before, `back`), wrapping round; null when there's none. */
export function findNext(book: Book, si: number, at: { r: number; c: number }, o: FindOpts, back = false): Hit | null {
  const all = findAll(book, si, o);
  if (!all.length) return null;
  const order = (h: Hit) => (h.si - si + book.sheets.length) % book.sheets.length;
  const key = (h: Hit) => [order(h), h.r, h.c] as const, here = [0, at.r, at.c] as const;
  const cmp = (a: readonly number[], b: readonly number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  const sorted = [...all].sort((a, b) => cmp(key(a), key(b)));
  if (back) { for (let i = sorted.length - 1; i >= 0; i--) if (cmp(key(sorted[i]), here) < 0) return sorted[i]; return sorted[sorted.length - 1]; }
  return sorted.find((h) => cmp(key(h), here) > 0) ?? sorted[0];
}
/** A cell's entry with the matches replaced (null: nothing in it matches, or it can't be replaced: a value as shown). */
export function replacedText(book: Book, cell: Cell | undefined, o: FindOpts, by: string): string | null {
  if (o.values || !cell || cell.g) return null;
  const text = inputText(book, cell), re = patternOf(o, true);
  if (!re || !patternOf(o)!.test(text)) return null;
  const next = text.replace(re, () => by);
  return next === text ? null : next;
}
/** Replace in one cell (the one a find landed on). */
export function replaceOne(book: Book, h: Hit, o: FindOpts, by: string): Book {
  const t = replacedText(book, getCell(book.sheets[h.si], h.r, h.c), o, by);
  return t === null ? book : setInputs(book, h.si, [{ r: h.r, c: h.c, text: t }]);
}
/** Replace everywhere it's found: one change (one undo), and how many cells changed. */
export function replaceAll(book: Book, si: number, o: FindOpts, by: string): { book: Book; n: number } {
  let out = book, n = 0;
  const bySheet = new Map<number, { r: number; c: number; text: string }[]>();
  for (const h of findAll(book, si, o, 200_000)) {
    const t = replacedText(book, getCell(book.sheets[h.si], h.r, h.c), o, by);
    if (t === null) continue;
    const list = bySheet.get(h.si) ?? [];
    list.push({ r: h.r, c: h.c, text: t });
    bySheet.set(h.si, list);
    n++;
  }
  for (const [i, entries] of bySheet) out = setInputs(out, i, entries);
  return { book: out, n };
}
