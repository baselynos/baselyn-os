// What a menu or a waiting operation is for, and how it's found again when it fires. Two rules, both always:
//  identity: a slide is held by its part, shapes by their ids, a table by its id and its row and column by their own ids
//    (a16:rowId / a16:colId, [MS-ODRAWXML] 2.5.2 / 2.5.1) when the file has them; never a slide index, a row or column
//    number or a text offset taken when it opened, which an undo or another edit makes point at something else;
//  invalidation: the editor counts every change to the deck (gen). Whatever was opened on one count and fires on
//    another (an undo, a redo, another edit came between) does nothing and says so; the editor closes open menus then.
// Pure: Editor.tsx holds these, test/office-deck-fuzz.test.ts drives them through random edits.
import { xmlOf, type Pkg } from "./pkg.ts";
import { deckInfo } from "./model.ts";
import { cellIdOf, cellNowOf, find, idOfKey, keyOfId, type CellId } from "./edit.ts";
import { deep } from "./xml.ts";

/** The deck as it was when something was opened: the editor's count of changes then. */
export type Stamp = { gen: number };
export const STALE = "The presentation changed while that was open (an undo, a redo or another edit), so nothing was done.";
/** Whether anything changed the deck since `s` was opened. */
export const stale = (s: Stamp, gen: number) => s.gen !== gen;

/** A slide by its part, where it is in the deck now; -1 when it's gone. */
export const slideNow = (pkg: Pkg, part: string) => deckInfo(pkg).slides.findIndex((s) => s.part === part);

/** A table cell held by the table's id and its row and column (edit.ts cellIdOf: their own ids when the file gives
 *  them, else their numbers while the table keeps its size). */
export type CellHeld = { part: string; id: string; r: number; c: number; rowId?: string; colId?: string; cellId: CellId };
const tblOf = (pkg: Pkg, part: string, key: string) => { const x = xmlOf(pkg, part), f = x && find(x, key); return f ? deep(f.el, "a:tbl")[0] : undefined; };
/** Hold the cell "row:col" of the table at `key` on slide `part`, as the deck is now. */
export function holdCell(pkg: Pkg, part: string, key: string, cell: string): CellHeld | null {
  const x = xmlOf(pkg, part), id = x ? idOfKey(x, key) : null, tbl = tblOf(pkg, part, key), cellId = tbl ? cellIdOf(tbl, cell) : null;
  if (!id || !cellId) return null;
  const [r, c] = cell.split(":").map(Number);
  return { part, id, r, c, rowId: cellId.rowId, colId: cellId.colId, cellId };
}
/** The held cell in the deck now: the table by its id, the cell by cellNowOf. Null when any of it is gone. */
export function cellNow(pkg: Pkg, h: CellHeld): { key: string; r: number; c: number } | null {
  const x = xmlOf(pkg, h.part), key = x ? keyOfId(x, h.id) : null, tbl = key !== null ? tblOf(pkg, h.part, key) : undefined;
  const cell = tbl ? cellNowOf(tbl, h.cellId, `${h.r}:${h.c}`) : null;
  if (key === null || !cell) return null;
  const [r, c] = cell.split(":").map(Number);
  return { key, r, c };
}
