// Page setup: how a sheet prints in Excel (and in its PDF): portrait or landscape, the paper, scaling (a percent, or
// fit to so many pages wide and tall), margins, centring, gridlines and row / column headings, the header and footer,
// and the print area and the rows or columns repeated on every page (Excel keeps those two as the sheet's own names,
// _xlnm.Print_Area and _xlnm.Print_Titles). Read from the sheet and written back by patching the file's own elements,
// so whatever the editor doesn't set (printer settings, first-page headers…) stays. No DOM.
// Built from ECMA-376 Part 1: 18.3.1 (pageSetup, pageMargins, printOptions, headerFooter with its &L &C &R &P &N &D &T
// &F &A codes, sheetPr / pageSetUpPr fitToPage) and 18.2.5 (the built-in names); Microsoft's help articles on page
// setup, print titles, and headers and footers.
import { MAX_COLS, MAX_ROWS, colName, withSheet, type Book, type Name, type Rect } from "./model.ts";
import { sheetPrefix } from "./formula.ts";
import { kid, kids, local, patchEl, tag, xbool, type El } from "./xml.ts";

export type Margins = { l: number; r: number; t: number; b: number; h: number; f: number }; // inches
export type Print = {
  orient?: "portrait" | "landscape"; paper?: number;    // paperSize: 1 Letter, 5 Legal, 9 A4…
  scale?: number;                                        // percent (10–400), when not fitting
  fit?: { w: number; h: number };                        // fit to w pages wide by h tall (0 = as many as it takes)
  margins?: Margins;
  grid?: 1; headings?: 1; hCenter?: 1; vCenter?: 1;
  header?: string; footer?: string;                      // Excel's codes: "&LLeft&CCentre&RPage &P of &N"
  /** A first page's own header and footer, and even pages' (headerFooter differentFirst / differentOddEven, ECMA-376
   *  Part 1 §18.3.1.46): the odd ones are `header` and `footer`. */
  diffFirst?: 1; firstHeader?: string; firstFooter?: string;
  diffOddEven?: 1; evenHeader?: string; evenFooter?: string;
  /** The pages over, then down (pageSetup pageOrder overThenDown); down, then over when unset, Excel's default. */
  order?: "over";
  /** Page breaks put in by hand (rowBreaks / colBreaks, ECMA-376 Part 1 §18.3.1.73, 18.3.1.14): the first row (column)
   *  of each new page, 0-based. They stay where they are when cells move, and follow rows and columns going in or out. */
  rowBreaks?: number[]; colBreaks?: number[];
};
export const PAPERS: [number, string][] = [[1, "Letter"], [5, "Legal"], [3, "Tabloid"], [9, "A4"], [8, "A3"], [11, "A5"]];
/** Excel's margin presets (Page Layout > Margins), in inches. */
export const MARGINS: Record<string, Margins> = {
  normal: { l: 0.7, r: 0.7, t: 0.75, b: 0.75, h: 0.3, f: 0.3 },
  wide: { l: 1, r: 1, t: 1, b: 1, h: 0.5, f: 0.5 },
  narrow: { l: 0.25, r: 0.25, t: 0.75, b: 0.75, h: 0.3, f: 0.3 },
};
const num = (v: string | undefined) => (v === undefined || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));

// ── Reading ──────────────────────────────────────────────
/** A sheet's page setup as the editor sees it (undefined when it has none of its own). */
export function readPrint(root: El): Print | undefined {
  const ps = kid(root, "pageSetup"), pm = kid(root, "pageMargins"), po = kid(root, "printOptions"), hf = kid(root, "headerFooter"), fitTo = kid(kid(root, "sheetPr"), "pageSetUpPr");
  const rb = manualBreaks(kid(root, "rowBreaks")), cb = manualBreaks(kid(root, "colBreaks"));
  if (!ps && !pm && !po && !hf && !fitTo && !rb.length && !cb.length) return undefined;
  const p: Print = {};
  if (ps?.a.orientation === "landscape" || ps?.a.orientation === "portrait") p.orient = ps.a.orientation;
  if (num(ps?.a.paperSize)) p.paper = num(ps!.a.paperSize);
  if (xbool(fitTo?.a.fitToPage)) p.fit = { w: num(ps?.a.fitToWidth) ?? 1, h: num(ps?.a.fitToHeight) ?? 1 };
  else if (num(ps?.a.scale) && num(ps!.a.scale) !== 100) p.scale = num(ps!.a.scale);
  if (pm) p.margins = { l: num(pm.a.left) ?? 0.7, r: num(pm.a.right) ?? 0.7, t: num(pm.a.top) ?? 0.75, b: num(pm.a.bottom) ?? 0.75, h: num(pm.a.header) ?? 0.3, f: num(pm.a.footer) ?? 0.3 };
  if (xbool(po?.a.gridLines)) p.grid = 1;
  if (xbool(po?.a.headings)) p.headings = 1;
  if (xbool(po?.a.horizontalCentered)) p.hCenter = 1;
  if (xbool(po?.a.verticalCentered)) p.vCenter = 1;
  const text = (name: string) => kid(hf, name)?.t || undefined;
  if (text("oddHeader")) p.header = text("oddHeader");
  if (text("oddFooter")) p.footer = text("oddFooter");
  if (xbool(hf?.a.differentFirst)) p.diffFirst = 1;
  if (xbool(hf?.a.differentOddEven)) p.diffOddEven = 1;
  for (const [k, name] of [["firstHeader", "firstHeader"], ["firstFooter", "firstFooter"], ["evenHeader", "evenHeader"], ["evenFooter", "evenFooter"]] as const) if (text(name)) p[k] = text(name);
  if (ps?.a.pageOrder === "overThenDown") p.order = "over";
  if (rb.length) p.rowBreaks = [...new Set(rb)];
  if (cb.length) p.colBreaks = [...new Set(cb)];
  return p;
}
/** The page breaks put in by hand in a rowBreaks or colBreaks element (its brk with man set), in order. */
const manualBreaks = (el: El | undefined) => [...new Set(kids(el, "brk").filter((b) => xbool(b.a.man)).map((b) => Number(b.a.id)).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
/** The page breaks put in by hand, as the file writes them (null: none of that kind): the file's own element as it was
 *  while it holds the same ones (`was`, in `src`). */
export function breaksXml(p: Print | undefined, which: "row" | "col", was?: El, src?: string): string | null {
  const list = which === "row" ? p?.rowBreaks : p?.colBreaks, name = which === "row" ? "rowBreaks" : "colBreaks";
  if (was && src !== undefined && manualBreaks(was).join() === (list ?? []).join()) return patchEl(src, was, {});
  if (!list?.length) return null;
  const max = which === "row" ? MAX_COLS - 1 : MAX_ROWS - 1;
  return tag(name, { count: list.length, manualBreakCount: list.length }, list.map((id) => tag("brk", { id, max, man: 1 })).join(""));
}
/** A page break put in before row (column) `at`, or taken out (Page Layout > Breaks). */
export function setBreak(book: Book, si: number, axis: "row" | "col", at: number, on: boolean): Book {
  const p = book.sheets[si].print ?? {}, key = axis === "row" ? "rowBreaks" : "colBreaks", list = new Set(p[key] ?? []);
  if (at <= 0) return book;
  if (on) list.add(at); else list.delete(at);
  return setPrint(book, si, { [key]: list.size ? [...list].sort((a, b) => a - b) : undefined });
}

// ── Writing (the worksheet's elements, each patched from the file's own) ──
const fmt = (x: number) => String(Math.round(x * 1000) / 1000);
// Each written again from the file's own element when it had one (patchEl: what the editor doesn't model kept as it
// was, attributes and children; review round 9, class A), else made fresh.
export function pageMarginsXml(p: Print | undefined, was?: El, src?: string): string {
  const m = p?.margins ?? MARGINS.normal, set = { left: fmt(m.l), right: fmt(m.r), top: fmt(m.t), bottom: fmt(m.b), header: fmt(m.h), footer: fmt(m.f) };
  return was && src !== undefined ? patchEl(src, was, set) : tag("pageMargins", set);
}
/** What's left of an element when it would have no attributes and no children: nothing (the element left out). */
const orNull = (xml: string) => (/^<[^ \t\r\n>/]+[ \t\r\n]*\/>$/.test(xml) ? null : xml);
export function pageSetupXml(p: Print | undefined, was?: El, src?: string): string | null {
  const set: Record<string, string | undefined> = {
    orientation: p?.orient, paperSize: p?.paper !== undefined ? String(p.paper) : was?.a.paperSize,
    scale: p?.fit ? was?.a.scale : p?.scale !== undefined ? String(p.scale) : undefined,
    fitToWidth: p?.fit && p.fit.w !== 1 ? String(p.fit.w) : undefined, fitToHeight: p?.fit && p.fit.h !== 1 ? String(p.fit.h) : undefined, // (1 is the default)
    pageOrder: p?.order === "over" ? "overThenDown" : undefined,
  };
  return orNull(was && src !== undefined ? patchEl(src, was, set) : tag("pageSetup", set));
}
export function printOptionsXml(p: Print | undefined, was?: El, src?: string): string | null {
  const set = { horizontalCentered: p?.hCenter ? "1" : undefined, verticalCentered: p?.vCenter ? "1" : undefined, headings: p?.headings ? "1" : undefined, gridLines: p?.grid ? "1" : undefined };
  return orNull(was && src !== undefined ? patchEl(src, was, set) : tag("printOptions", set));
}
export function headerFooterXml(p: Print | undefined, src: string | undefined, was?: El): string | null {
  const own = (name: string, text?: string) => (text ? `<${name}>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</${name}>` : "");
  const body = own("oddHeader", p?.header) + own("oddFooter", p?.footer) + own("evenHeader", p?.evenHeader) + own("evenFooter", p?.evenFooter) + own("firstHeader", p?.firstHeader) + own("firstFooter", p?.firstFooter);
  const set = { differentOddEven: p?.diffOddEven ? "1" : undefined, differentFirst: p?.diffFirst ? "1" : undefined };
  // (the six in the schema's order, before anything else the file has in it)
  const SIX = ["oddHeader", "oddFooter", "evenHeader", "evenFooter", "firstHeader", "firstFooter"];
  return orNull(was && src !== undefined ? patchEl(src, was, set, { mine: (k) => k.u === was.u && SIX.includes(local(k.n)), body, before: () => true }) : tag("headerFooter", set, body));
}
/** sheetPr with its pageSetUpPr fitToPage set (the rest of it as it was). */
export function sheetPrXml(p: Print | undefined, src: string | undefined, was?: El): string | null {
  const own = (k: El, ...names: string[]) => k.u === was!.u && names.includes(local(k.n)), old = was?.k.find((k) => own(k, "pageSetUpPr"));
  const pa: Record<string, string | undefined> = { fitToPage: p?.fit ? "1" : undefined };
  const setup = old && src !== undefined ? orNull(patchEl(src, old, pa)) ?? "" : pa.fitToPage ? tag("pageSetUpPr", pa) : "";
  // children in their order: tabColor, outlinePr, pageSetUpPr
  return orNull(was && src !== undefined ? patchEl(src, was, {}, { mine: (k) => k === old, body: setup, before: (k) => !own(k, "tabColor", "outlinePr") }) : setup ? `<sheetPr>${setup}</sheetPr>` : "<sheetPr/>");
}

// ── Header and footer: Excel's codes, in three parts ─────
/** "&LLeft&CCentre&RRight" as its three parts (codes like &P stay as they are; && is one &). */
export function hfParts(code: string | undefined): [string, string, string] {
  const out: [string, string, string] = ["", "", ""];
  let at = 1; // text before any &L / &C / &R is the centre's
  for (let i = 0; i < (code ?? "").length; i++) {
    const c = code![i];
    if (c === "&" && /[LCR]/.test(code![i + 1] ?? "")) { at = "LCR".indexOf(code![i + 1]); i++; continue; }
    if (c === "&" && code![i + 1] === "&") { out[at] += "&&"; i++; continue; }
    out[at] += c;
  }
  return out;
}
export const hfCode = (parts: [string, string, string]) => (parts[0] ? `&L${parts[0]}` : "") + (parts[1] ? `&C${parts[1]}` : "") + (parts[2] ? `&R${parts[2]}` : "");

// ── The print area and print titles (the sheet's own names) ──
const PA = "_xlnm.Print_Area", PT = "_xlnm.Print_Titles";
const abs = (q: Rect) => (q.r1 === 0 && q.r2 >= MAX_ROWS - 1 ? `$${colName(q.c1)}:$${colName(q.c2)}` : q.c1 === 0 && q.c2 >= MAX_COLS - 1 ? `$${q.r1 + 1}:$${q.r2 + 1}` : `$${colName(q.c1)}$${q.r1 + 1}:$${colName(q.c2)}$${q.r2 + 1}`);
export const printName = (book: Book, sid: number, which: "area" | "titles") => book.names?.find((n) => n.sid === sid && n.name.toLowerCase() === (which === "area" ? PA : PT).toLowerCase());
function putName(book: Book, sid: number, name: string, ref: string | null): Book {
  const others = (book.names ?? []).filter((n) => !(n.sid === sid && n.name.toLowerCase() === name.toLowerCase()));
  const old = (book.names ?? []).find((n) => n.sid === sid && n.name.toLowerCase() === name.toLowerCase());
  const names: Name[] = ref ? [...others, { ...(old ?? {}), name, ref, sid }] : others;
  return { ...book, names: names.length ? names : undefined };
}
/** Print only these cells (null: the whole sheet). */
export function setPrintArea(book: Book, si: number, q: Rect | null): Book {
  const sh = book.sheets[si];
  return putName(book, sh.id, PA, q ? `${sheetPrefix(sh.name)}${abs(q)}` : null);
}
/** Repeat these rows at the top of every page (and / or these columns at the left); null for none. */
export function setPrintTitles(book: Book, si: number, rows: [number, number] | null, cols: [number, number] | null): Book {
  const sh = book.sheets[si], p = sheetPrefix(sh.name);
  const parts = [cols && `${p}$${colName(cols[0])}:$${colName(cols[1])}`, rows && `${p}$${rows[0] + 1}:$${rows[1] + 1}`].filter(Boolean);
  return putName(book, sh.id, PT, parts.length ? parts.join(",") : null);
}
/** The rows and columns the print titles repeat, read back from the name. */
export function printTitles(book: Book, sid: number): { rows: [number, number] | null; cols: [number, number] | null } {
  const ref = printName(book, sid, "titles")?.ref ?? "";
  const r = /\$?(\d+):\$?(\d+)/.exec(ref.replace(/'[^']*'!|[^,!]*!/g, "")), c = /\$?([A-Z]{1,3}):\$?([A-Z]{1,3})/.exec(ref.replace(/'[^']*'!|[^,!]*!/g, ""));
  const ci = (s: string) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  return { rows: r ? [Number(r[1]) - 1, Number(r[2]) - 1] : null, cols: c ? [ci(c[1]), ci(c[2])] : null };
}
/** Change a sheet's page setup. */
export const setPrint = (book: Book, si: number, patch: Partial<Print>): Book => {
  const sh = book.sheets[si], next: Print = { ...(sh.print ?? {}), ...patch };
  for (const k of Object.keys(next) as (keyof Print)[]) if (next[k] === undefined) delete next[k];
  return withSheet(book, si, { ...sh, print: next });
};
