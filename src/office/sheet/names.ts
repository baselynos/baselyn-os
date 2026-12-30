// Defined names: what the Name Box and the Name Manager work with. A name is a formula (usually a range) that formulas
// can use by name; one may belong to a single sheet (sid) or to the whole workbook. No DOM. Built from ECMA-376 Part 1,
// 18.2.5 (definedName: name, localSheetId, hidden, comment) and Microsoft's help articles on defining and using names
// (the naming rules, scope, that renaming a name changes the formulas that use it).
import { MAX_COLS, MAX_ROWS, logged, parseRect, type Book, type Name, type Rect } from "./model.ts";
import { paramTokens, sheetPrefix, tokens } from "./formula.ts";
import { hasFunction } from "./functions.ts";
import { recalc } from "./engine.ts";
import { rewrite } from "./ops.ts";
import { renamePivotSources } from "./pivot.ts";

/** The names people see and manage (not Excel's hidden ones, like a filter's own). */
export const visibleNames = (book: Book) => (book.names ?? []).filter((n) => !n.hidden && !/^_xlnm\._FilterDatabase$/i.test(n.name));
/** "Print_Area" for Excel's built-in "_xlnm.Print_Area". */
export const shownName = (n: Name) => n.name.replace(/^_xlnm\./i, "");
const RESERVED = /^(r|c)$/i, LOOKS_LIKE_CELL = /^\$?[A-Za-z]{1,3}\$?\d+$/, R1C1 = /^[rR]\d*[cC]\d*$/;
/** Why a name can't be used, in words; null when it's fine. */
export function nameProblem(book: Book, name: string, sid: number | undefined, except?: Name): string | null {
  const n = name.trim();
  if (!n) return "A name needs at least one character.";
  if (n.length > 255) return "A name can be up to 255 characters.";
  if (!/^[A-Za-z_\\À-￿]/.test(n)) return "A name starts with a letter, an underscore or a backslash.";
  if (/[^\w.\\À-￿]/.test(n)) return "A name can have letters, numbers, periods and underscores, but no spaces or other signs.";
  if (RESERVED.test(n) || LOOKS_LIKE_CELL.test(n) || R1C1.test(n) || /^(true|false)$/i.test(n)) return `“${n}” reads as a cell or a value. Pick another name.`;
  const clash = (book.names ?? []).find((x) => x !== except && x.name.toLowerCase() === n.toLowerCase() && x.sid === sid);
  return clash ? `There's already a name “${shownName(clash)}” ${sid === undefined ? "in this workbook" : "on that sheet"}.` : null;
}
/** Rewrite a formula's uses of one name, read from its tokens (never text in quotes, a function's name, a LET name or a
 *  sheet's name). `plain`: the plain uses (Rate) mean this name where the formula is; `sheet`: the name is that sheet's
 *  own, so its qualified uses (Sheet2!Rate) are renamed too. */
export function renameIn(f: string, from: string, to: string, plain = true, sheet?: string): string {
  if (!f.toLowerCase().includes(from.toLowerCase())) return f;
  const t = tokens(f), own = paramTokens(t), called = !hasFunction(from.toUpperCase()); // a name called like a function is a LAMBDA
  const low = from.toLowerCase();
  let changed = false;
  const out = t.map((k, i) => {
    if (k.k !== "name" || own.has(i) || (!called && t[i + 1]?.k === "(")) return k.s;
    if (k.qn) { if (sheet !== undefined && k.qn.sheet.toLowerCase() === sheet.toLowerCase() && k.qn.name.toLowerCase() === low) { changed = true; return `${sheetPrefix(k.qn.sheet)}${to}`; } return k.s; }
    if (plain && k.s.toLowerCase() === low) { changed = true; return to; }
    return k.s;
  });
  return changed ? out.join("") : f;
}
/** Add a name, or change one (`old`). Renaming it changes the formulas that use it, as Excel does. */
export function setName(book: Book, old: Name | null, next: Name): Book {
  const names = [...(book.names ?? [])];
  const i = old ? names.indexOf(old) : -1;
  if (i >= 0) names[i] = { ...old, ...next }; else names.push(next);
  let out: Book = { ...book, names };
  if (old && old.name !== next.name) {
    // scope, as Excel reads it: a plain use means the sheet's own name where there is one, else the workbook's; a sheet's
    // own name is also reached from anywhere as Sheet2!Rate
    const local = old.sid !== undefined, home = local ? book.sheets.find((s) => s.id === old.sid)?.name : undefined;
    const shadows = (sid: number | undefined) => sid !== undefined && (book.names ?? []).some((n) => n !== old && n.sid === sid && n.name.toLowerCase() === old.name.toLowerCase());
    const fixFor = (sid: number | undefined) => (f: string) => renameIn(f, old.name, next.name, local ? sid === old.sid : !shadows(sid), home);
    // every place a formula is: cells, other names, rules, validation, tables' column and total formulas, charts,
    // sparklines, and a link to the name; what's kept as the file wrote it follows when it's written (the edit log)
    out = rewrite(out, (f, sh) => fixFor(sh?.id)(f), (f, sh) => fixFor(sh?.id)(f));
    out = { ...out, sheets: out.sheets.map((sh) => {
      if (!sh.links?.some((l) => l.loc)) return sh;
      const fix = fixFor(sh.id), links = sh.links.map((l) => { if (!l.loc) return l; const loc = fix(l.loc); return loc === l.loc ? l : { ...l, loc }; });
      return links.every((l, i) => l === sh.links![i]) ? sh : { ...sh, links };
    }) };
    if (!local) out = renamePivotSources(out, old.name, next.name); // (a pivot table reading the name by name)
    out = logged(out, { k: "name", from: old.name, to: next.name, ...(local ? { sid: old.sid } : {}), shadow: book.sheets.filter((s) => shadows(s.id)).map((s) => s.id) });
  }
  return recalc(out, book);
}
export function removeName(book: Book, n: Name): Book {
  const names = (book.names ?? []).filter((x) => x !== n);
  return recalc({ ...book, names: names.length ? names : undefined }, book);
}
/** Where a name points when it's a plain range: the sheet (index) and the block. */
export function nameTarget(book: Book, n: Name): { si: number; rect: Rect } | null {
  const m = /^(?:'((?:[^']|'')+)'|([^'!]+))!(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)$/.exec(n.ref.trim());
  if (!m) return null;
  const sheet = (m[1] ?? m[2]).replace(/''/g, "'"), si = book.sheets.findIndex((s) => s.name.toLowerCase() === sheet.toLowerCase());
  if (si < 0) return null;
  const a = m[3].replace(/\$/g, ""), cols = /^([A-Za-z]{1,3}):([A-Za-z]{1,3})$/.exec(a), rows = /^(\d+):(\d+)$/.exec(a);
  const rect = cols ? parseRect(`${cols[1]}1:${cols[2]}${MAX_ROWS}`) : rows ? parseRect(`A${rows[1]}:${"XFD"}${rows[2]}`) : parseRect(a);
  return rect ? { si, rect: { ...rect, c2: Math.min(rect.c2, MAX_COLS - 1) } } : null;
}
/** The name for exactly this block on this sheet (what the Name Box shows), if there is one. */
export function nameFor(book: Book, si: number, q: Rect): Name | undefined {
  const sid = book.sheets[si]?.id;
  return visibleNames(book).filter((n) => n.sid === undefined || n.sid === sid).find((n) => { const t = nameTarget(book, n); return !!t && t.si === si && t.rect.r1 === q.r1 && t.rect.c1 === q.c1 && t.rect.r2 === q.r2 && t.rect.c2 === q.c2; });
}
/** A name typed in the Name Box: the one seen from this sheet. */
export function findName(book: Book, si: number, typed: string): Name | undefined {
  const sid = book.sheets[si]?.id, t = typed.trim().toLowerCase(), all = visibleNames(book).filter((n) => shownName(n).toLowerCase() === t || n.name.toLowerCase() === t);
  return all.find((n) => n.sid === sid) ?? all.find((n) => n.sid === undefined);
}
