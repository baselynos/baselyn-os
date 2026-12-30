// Text with mixed formatting inside one cell (a bold word, a red word, H₂O): Excel's rich text. Read from the shared
// string's runs, shown run by run on the grid, and kept through a change of the cell's font the way Excel keeps it:
// the change goes onto every run, and what made the runs differ stays. No DOM.
// Built from ECMA-376 Part 1, 18.4 (shared strings: si, r, rPr, t; the run properties rFont, b, i, strike, u, sz,
// color, vertAlign, family, scheme) and what Excel for Mac wrote for rich text (its first run carries no rPr and takes
// the cell's own font; every later run carries its whole font).
import { colorOf } from "./styles.ts";
import { baseFont, type Book, type Cell, type Style } from "./model.ts";
import type { Pkg } from "./xlsx-read.ts";
import { esc, escAttr, kid, kids, local, parse, toX, unX, xbool, type El } from "./xml.ts";

/** A run's own font. Absent on a run: the run uses the cell's font. On a run, a missing flag is off, a missing size,
 *  family or colour is the cell's. */
export type RunLook = { b?: 1; i?: 1; u?: 1; x?: 1; size?: number; font?: string; color?: string; va?: "sup" | "sub" };
export type Run = { t: string; look?: RunLook };

const DEFAULT_FONTS = new Set(["Calibri", "Aptos Narrow"]); // the grid draws these in the OS's own face, as fontStyle does
const on = (el: El | undefined) => !!el && el.a.val !== "none" && xbool(el.a.val, true); // (a setting's val defaults to true)
function lookOf(rPr: El, theme: string[], indexed?: string[]): RunLook {
  const out: RunLook = {}, v = (n: string) => kid(rPr, n)?.a.val;
  if (on(kid(rPr, "b"))) out.b = 1;
  if (on(kid(rPr, "i"))) out.i = 1;
  if (on(kid(rPr, "strike"))) out.x = 1;
  const u = kid(rPr, "u");
  if (u && u.a.val !== "none") out.u = 1;
  const sz = Number(v("sz"));
  if (Number.isFinite(sz) && sz > 0) out.size = sz;
  const name = v("rFont");
  if (name && !DEFAULT_FONTS.has(name)) out.font = name;
  const c = kid(rPr, "color");
  if (c) out.color = colorOf(c.a, theme, indexed, "000000") ?? "auto";
  const va = v("vertAlign");
  if (va === "superscript") out.va = "sup"; else if (va === "subscript") out.va = "sub";
  return out;
}
const cache = new WeakMap<El, Run[] | null>();
/** The runs of one shared string (null: it's plain text, one run with nothing of its own). */
export function runsOf(si: El | undefined, theme: string[], indexed?: string[]): Run[] | null {
  if (!si) return null;
  const hit = cache.get(si);
  if (hit !== undefined) return hit;
  const rs = kids(si, "r");
  const out = rs.length && rs.some((r) => kid(r, "rPr")) ? rs.map((r): Run => { const p = kid(r, "rPr"), t = unX(kid(r, "t")?.t ?? ""); return p ? { t, look: lookOf(p, theme, indexed) } : { t }; }) : null;
  cache.set(si, out);
  return out;
}
const made = new Map<string, El>(); // rich strings made here (a cell's rx), parsed once
const madeEl = (rx: string) => { let el = made.get(rx); if (!el) { el = parse(rx); if (made.size > 2000) made.clear(); made.set(rx, el); } return el; };
/** The plain text of a rich string made here (what the writer checks against the cell's value). */
export const plainOfRx = (rx: string) => { const el = madeEl(rx), t = kid(el, "t"); return t && !kid(el, "r") ? unX(t.t) : kids(el, "r").map((r) => unX(kid(r, "t")?.t ?? "")).join(""); }; // (a phonetic reading is no part of the text)
/** A cell's runs: its own (made here by a font change) or the file's shared string, while the text is still that. */
export function cellRuns(pkg: Pkg | undefined, cell: Cell | undefined): Run[] | null {
  if (!cell || typeof cell.v !== "string") return null;
  const theme = pkg?.theme ?? [], indexed = pkg?.styles?.indexed;
  if (cell.rx) return plainOfRx(cell.rx) === cell.v && kid(madeEl(cell.rx), "r") ? runsOf(madeEl(cell.rx), theme, indexed) : null;
  const sst = pkg?.sst;
  if (cell.si === undefined || !sst || sst.text[cell.si] !== cell.v) return null;
  return runsOf(sst.items[cell.si], theme, indexed);
}
/** The <si> XML behind a cell's rich text (made here, or the file's own), null when it has none. */
function siXml(book: Book, cell: Cell): string | null {
  if (cell.rx) return plainOfRx(cell.rx) === cell.v && kid(madeEl(cell.rx), "r") ? cell.rx : null; // (one kept for its phonetic reading has no runs to restyle)
  const sst = book.pkg?.sst;
  if (cell.si === undefined || !sst || sst.text[cell.si] !== cell.v) return null;
  const el = sst.items[cell.si];
  return kids(el, "r").some((r) => kid(r, "rPr")) ? sst.src.slice(el.s, el.e) : null;
}

const FONT_KEYS = ["b", "i", "u", "x", "size", "font", "color"] as const;
/** Does this change of format touch the font (and so every run of a rich cell)? */
export const touchesFont = (patch: Partial<Style>) => FONT_KEYS.some((k) => k in patch);
/** A rich cell after a font change made to the whole cell: the change goes onto every run that has its own font (the
 *  first run takes the cell's, which changes anyway), the rest of each run's font stays. Returns the cell's new rx
 *  (undefined: nothing to do). Excel does the same when a whole cell is made bold or red. */
export function restyleRuns(book: Book, cell: Cell, patch: Partial<Style>): string | undefined {
  if (!touchesFont(patch)) return undefined;
  const xml = siXml(book, cell);
  if (!xml) return undefined;
  const si = parse(xml), parts: string[] = [], prefixed = (e: El): boolean => e.n.includes(":") || e.k.some(prefixed);
  if (prefixed(si)) return undefined; // (a prefixed string from another writer: left as it is)
  for (const r of kids(si, "r")) {
    const p = kid(r, "rPr"), t = kid(r, "t"), text = t ? xml.slice(t.s, t.e) : "<t/>";
    if (!p) { parts.push(`<r>${text}</r>`); continue; }
    // the run's own properties, each one replaced or dropped by the change; anything else (family, scheme, charset) kept
    const keep = p.k.filter((k) => {
      const n = local(k.n);
      return !(("b" in patch && n === "b") || ("i" in patch && n === "i") || ("u" in patch && n === "u") || ("x" in patch && n === "strike")
        || ("size" in patch && n === "sz") || ("font" in patch && n === "rFont") || ("color" in patch && n === "color"));
    }).map((k) => xml.slice(k.s, k.e));
    const add: string[] = [];
    if (patch.b) add.push("<b/>");
    if (patch.i) add.push("<i/>");
    if (patch.x) add.push("<strike/>");
    if (patch.u) add.push("<u/>");
    if ("size" in patch) add.push(`<sz val="${patch.size ?? baseFont(book).size}"/>`);
    if ("color" in patch) add.push(patch.color ? `<color rgb="FF${patch.color.replace("#", "").toUpperCase()}"/>` : '<color theme="1"/>');
    if ("font" in patch) add.push(`<rFont val="${escAttr(patch.font ?? baseFont(book).name)}"/>`);
    parts.push(`<r><rPr>${[...add, ...keep].join("")}</rPr>${text}</r>`);
  }
  return `<si>${parts.join("")}</si>`;
}
/** A rich string from runs (the tests build cells with it): each run with a look gets its whole font. */
export function richXml(runs: readonly Run[]): string {
  return `<si>${runs.map((r) => {
    const t = `<t${/^[ \t\r\n]|[ \t\r\n]$|\n/.test(r.t) ? ' xml:space="preserve"' : ""}>${toX(r.t)}</t>`;
    if (!r.look) return `<r>${t}</r>`;
    const l = r.look, p = [l.b ? "<b/>" : "", l.i ? "<i/>" : "", l.x ? "<strike/>" : "", l.u ? "<u/>" : "", l.va ? `<vertAlign val="${l.va === "sup" ? "superscript" : "subscript"}"/>` : "",
      `<sz val="${l.size ?? 11}"/>`, l.color && l.color !== "auto" ? `<color rgb="FF${l.color.replace("#", "").toUpperCase()}"/>` : '<color theme="1"/>', `<rFont val="${escAttr(l.font ?? "Calibri")}"/>`].join("");
    return `<r><rPr>${p}</rPr>${t}</r>`;
  }).join("")}</si>`;
}
