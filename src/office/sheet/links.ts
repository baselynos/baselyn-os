// Links in cells: a web address, an email, or a place in the workbook (Sheet2!A1, a name), with an optional tip.
// Read from the sheet's <hyperlinks> (an outside address lives in the sheet's relationships), followed from the grid
// (⌘ / Ctrl + click, or the cell menu), added, changed and removed, moved with inserted and deleted rows and columns
// and renamed sheets, and written back the way Excel writes them. No DOM.
// Built from ECMA-376 Part 1, 18.3.1 (hyperlinks, hyperlink: ref, r:id, location, tooltip, display) and Part 2 (an
// External relationship of type hyperlink); Microsoft's help article on working with links in Excel.
import { editor, inRect, styleId, styleOf, withSheet, type Attrs, type Book, type Cell, type Rect, type Sheet } from "./model.ts";
import { attrKey, keepAttrs, kids, tag, xmlTrim, type El } from "./xml.ts";
import { renameInFormula } from "./formula.ts";
import { recalc } from "./engine.ts";

/** A link on a cell (or a block: `at`). url = an outside address (http(s), mailto…); loc = a place in this workbook. */
export type Link = { at: Rect; url?: string; loc?: string; tip?: string; display?: string; a?: Attrs };
export const REL_LINK = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";

/** A sheet's links as the editor sees them. `relTarget` answers a relationship id with its outside address. */
export function readLinks(root: El, relTarget: (id: string) => string | undefined, parseRect: (s: string) => Rect | null): Link[] {
  const out: Link[] = [];
  for (const h of kids(kids(root, "hyperlinks")[0], "hyperlink")) {
    const at = parseRect((h.a.ref ?? "").replace(/\$/g, "").split(" ")[0]);
    if (!at) continue;
    const { location, tooltip, display } = h.a, ridKey = attrKey(h, "r:id");
    const url = ridKey ? relTarget(h.a[ridKey]) : undefined;
    // the rest as written (xr:uid…), a prefix the sheet's root doesn't bind declared on it
    const a = keepAttrs(h.a, h.m, root.m, (k) => ["ref", "location", "tooltip", "display", ridKey].includes(k));
    out.push({ at, ...(url ? { url } : {}), ...(location ? { loc: location } : {}), ...(tooltip ? { tip: tooltip } : {}), ...(display ? { display } : {}), ...(Object.keys(a).length ? { a } : {}) });
  }
  return out;
}
/** The sheet's <hyperlinks>, with the relationship id each outside address needs (`rid` finds or makes one). */
export function linksXml(links: readonly Link[], rectA1: (q: Rect) => string, rid: (url: string) => string): string | null {
  if (!links.length) return null;
  return `<hyperlinks>${links.map((l) => tag("hyperlink", { ref: rectA1(l.at), "r:id": l.url ? rid(l.url) : undefined, location: l.loc, tooltip: l.tip, display: l.display, ...(l.a ?? {}) })).join("")}</hyperlinks>`;
}

export const linkAt = (sh: Sheet, r: number, c: number) => sh.links?.find((l) => inRect(l.at, r, c));
/** Addresses the OS opens: the web and email; never script, data or file addresses. */
export const safeUrl = (url: string) => /^(https?:\/\/|mailto:)/i.test(url.trim());
/** What a person typed as a link's address, read the way Excel's Insert Link box reads it. */
export function readAddress(text: string): { url?: string; loc?: string } | null {
  const t = text.trim();
  if (!t) return null;
  if (/^(https?:\/\/|mailto:)/i.test(t)) return { url: t };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return { url: `mailto:${t}` };
  if (/^www\./i.test(t) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t) && !/!/.test(t)) return { url: `https://${t.replace(/^\/\//, "")}` };
  return { loc: t.replace(/^#/, "") };
}
const LINK_LOOK = { color: "#467886", u: 1 as const }; // Excel's Hyperlink look in its current theme
/** Put a link on a cell (or change the one there); `text` fills an empty cell (the address when none is given). */
export function setLink(book: Book, si: number, r: number, c: number, link: Omit<Link, "at">, text?: string): Book {
  const sh = book.sheets[si], others = (sh.links ?? []).filter((l) => !inRect(l.at, r, c)), old = linkAt(sh, r, c);
  const next: Link = { ...(old?.a ? { a: old.a } : {}), at: old?.at ?? { r1: r, c1: c, r2: r, c2: c }, ...link };
  const ed = editor(sh), cell = ed.get(r, c), empty = !cell || ((cell.v === null || cell.v === "") && cell.f === undefined);
  // the text to show: what was typed for it, else (an empty cell) the address itself; new text replaces a formula
  const shown = text ? text : empty ? link.url?.replace(/^mailto:/i, "") ?? link.loc ?? "" : undefined;
  const base: Cell = shown !== undefined ? { v: shown } : { ...cell! }, s = styleId(book, { ...styleOf(book, cell), ...LINK_LOOK });
  ed.set(r, c, { ...base, s });
  return recalc(withSheet(book, si, { ...ed.done(), links: [...others, next] }), book); // (the text it shows is the cell's value: what reads it follows)
}
/** Take a cell's link off (its text stays; Excel's link look goes when it's exactly the link look). */
export function removeLink(book: Book, si: number, r: number, c: number): Book {
  const sh = book.sheets[si], link = linkAt(sh, r, c);
  if (!link) return book;
  const ed = editor(sh), cell = ed.get(r, c), st = styleOf(book, cell);
  if (cell && st.u && st.color?.toUpperCase() === LINK_LOOK.color) { const { u: _u, color: _c, ...rest } = st; ed.set(r, c, { ...cell, s: styleId(book, rest) || undefined }); }
  const links = (sh.links ?? []).filter((l) => l !== link);
  return withSheet(book, si, { ...ed.done(), links: links.length ? links : undefined });
}
/** A sheet's links after rows or columns were inserted (n > 0) or deleted (n < 0) at `at`. */
export function shiftLinks(links: readonly Link[] | undefined, move: (q: Rect) => Rect | null): Link[] | undefined {
  if (!links) return links;
  const out = links.map((l) => { const at = move(l.at); return at ? { ...l, at } : null; }).filter((l): l is Link => !!l);
  return out.length ? out : undefined;
}
/** Links to a place on a renamed (or, with `to` null, deleted) sheet: the place follows the name, as Excel's do. Read
 *  through the formula tokenizer, as every reference rewrite is (a place is written like a reference: 'My sheet'!B2). */
export function renameLinks(links: readonly Link[] | undefined, from: string, to: string | null): Link[] | undefined {
  if (!links?.some((l) => l.loc)) return links as Link[] | undefined;
  return links.map((l) => { if (!l.loc) return l; const loc = renameInFormula(l.loc, from, to); return loc === l.loc ? l : { ...l, loc }; });
}
/** Where a link to a place in the workbook goes: a sheet and a block (null: it doesn't point anywhere here). */
export function placeOf(book: Book, si: number, loc: string, parseRect: (s: string) => Rect | null): { si: number; rect: Rect } | null {
  const m = /^(?:'((?:[^']|'')+)'|([^!]+))!(.+)$/.exec(xmlTrim(loc));
  const sheet = m ? (m[1] ?? m[2]).replace(/''/g, "'") : undefined, cells = m ? m[3] : xmlTrim(loc);
  const at = sheet === undefined ? si : book.sheets.findIndex((s) => s.name.toLowerCase() === sheet.toLowerCase());
  const q = at >= 0 ? parseRect(cells.replace(/\$/g, "")) : null;
  return q ? { si: at, rect: q } : null;
}
