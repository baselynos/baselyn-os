// Reading an .xlsx: the package (a zip of XML parts, ECMA-376 Part 2) straight into a Book, with every part kept as it
// came (`Pkg`), so xlsx-write.ts can put back whatever the editor doesn't change: charts, pictures, pivot tables, rules,
// notes, links, print settings, themes, extensions it has never heard of. Built from ECMA-376 Part 1 (SpreadsheetML,
// 18.2 workbook, 18.3 worksheet, 18.4 shared strings) and [MS-OI29500] for what Excel does on top. No DOM; runs in Node.
import { unzipSync } from "fflate";
import { SHEET_MAX_CELLS } from "../../lib/office.ts";
import { MAX_COLS, MAX_ROWS, a1, colIndex, editor, emptySheet, newStyles, parseRect, styleId, type Attrs, type Book, type Cell, type Hid, type Name, type Rect, type Rule, type Scalar, type Sheet, type Style } from "./model.ts";
import { fromExcel, shiftFormula } from "./formula.ts";
import { D1904 } from "./format.ts";
import { ownersOf } from "./filter.ts";
import { readSparks } from "./spark.ts";
import { OFFICE_THEME, readStyles, type StylesDoc } from "./styles.ts";
import { readCf } from "./cf.ts";
import { readDv, readDvLists } from "./dv.ts";
import { readNotes, readPeople } from "./notes.ts";
import { readDrawing } from "./drawing.ts";
import { readChart } from "./chart.ts";
import { readPivot } from "./pivot.ts";
import { readFilterRules, readTable } from "./table.ts";
import { readPrint } from "./print.ts";
import { readLinks } from "./links.ts";
import { decodeXml } from "../xml-text.ts";
import { all, attrKey, attrOf, charData, decode, esc, escAttr, isSheetData, lineEnds, xmlTrim, keepAttrs, kid, kids, local, parse, path as elPath, raw, scan, tag, textOf, unX, xbool, type El, type Scope } from "./xml.ts";

// ── Relationships ────────────────────────────────────────
export type Rel = { id: string; type: string; target: string; external?: boolean };
/** "…/relationships/worksheet" → "worksheet". */
export const relKind = (type: string) => type.slice(type.lastIndexOf("/") + 1);
export const relsPath = (part: string) => { const i = part.lastIndexOf("/"); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
/** A relationship's target as a part name ("xl/worksheets/sheet1.xml"), from the part that points at it. */
export function resolvePart(from: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const out = from.split("/").slice(0, -1);
  for (const seg of target.split("/")) { if (seg === "..") out.pop(); else if (seg && seg !== ".") out.push(seg); }
  return out.join("/");
}
export function readRels(files: Files, part: string): Rel[] {
  const src = text(files, relsPath(part));
  if (!src) return [];
  return kids(parse(src), "Relationship").map((r) => ({ id: r.a.Id ?? "", type: r.a.Type ?? "", target: r.a.TargetMode === "External" ? r.a.Target ?? "" : resolvePart(part, r.a.Target ?? ""), ...(r.a.TargetMode === "External" ? { external: true } : {}) }));
}
export type Files = Record<string, Uint8Array>;
/** A part's text, in the encoding its bytes give (src/office/xml-text.ts: a UTF-16 part reads as itself, a byte-order
 *  mark dropped), the one decoder every part goes through. */
export function text(files: Files, p: string): string | null {
  const b = files[p];
  return b ? decodeXml(b) : null;
}

// ── What a workbook part holds that the editor keeps whole ──
export type SheetSrc = {
  path: string; src: string; root: El;   // the worksheet part as read (its sheetData isn't parsed)
  entry: Record<string, string>;         // its <sheet> element in the workbook (name, sheetId, state, r:id…)
  filter?: string;                        // the autoFilter as read, in A1, so an unchanged one is written back as it was
};
export type Pkg = {
  files: Files;
  wb: { path: string; src: string; root: El; rels: Rel[] };
  sheets: ReadonlyMap<number, SheetSrc>;  // by the editor's sheet id
  loaded: Map<number, Sheet>;             // each sheet as read: one still identical to this is written back byte for byte
  others: { entry: Record<string, string>; after: number | null }[]; // chart sheets and the like: kept, after the sheet they followed
  names: ReadonlyMap<number, string>;     // each sheet's name as read (the edit log starts from these)
  styles: StylesDoc | null; theme: string[];
  sst: { path: string; src: string; root: El; items: El[]; text: string[] } | null;
  date1904: boolean;
  people?: readonly import("./model.ts").Person[]; // the person list as read (threaded comments)
  /** Defined names scoped to a sheet the editor doesn't model (a chart sheet): as written, with that sheet's sheetId, so
   *  each goes back verbatim with its localSheetId following the sheet's place. */
  keptNames?: { xml: string; sheet: string }[];
  /** The defined names as read (the content check compares what's written with what was there). */
  defined?: readonly Name[];
};

function themeColors(src: string | null): string[] {
  if (!src) return OFFICE_THEME;
  const scheme = all(parse(src), "clrScheme")[0];
  if (!scheme) return OFFICE_THEME;
  const slot = (name: string, i: number) => { const el = kid(scheme, name), c = el?.k[0]; const v = c ? (local(c.n) === "sysClr" ? c.a.lastClr : c.a.val) : undefined; return v && /^[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : OFFICE_THEME[i]; };
  return ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"].map(slot);
}
/** A shared string's plain text: its runs, never the phonetic guide (rPh) some East Asian files carry. */
export function plainOf(si: El): string {
  const t = kid(si, "t");
  if (t) return unX(t.t);
  return kids(si, "r").map((r) => unX(kid(r, "t")?.t ?? "")).join("");
}

// ── Cells ────────────────────────────────────────────────
const ROW_OWN = new Set(["r", "spans", "ht", "hidden"]), COL_OWN = new Set(["min", "max", "width", "hidden", "style"]);
type Seen = { rich: number; arrays: number; total: number };
/** The cell metadata indexes (a cell's cm="…") that mean "a dynamic array" in this package: the cellMetadata blocks that
 *  point at an XLDAPR type whose dynamicArrayProperties say fDynamic ([MS-XLSX]'s dynamic array properties, as Excel
 *  for Mac writes them). */
export function dynamicCms(src: string | null): Set<string> {
  const out = new Set<string>();
  if (!src) return out;
  const root = parse(src), types = kids(kid(root, "metadataTypes"), "metadataType").map((t) => t.a.name ?? "");
  const future = kids(root, "futureMetadata").find((f) => f.a.name === "XLDAPR");
  const dyn = kids(future, "bk").map((bk) => xbool(all(bk, "xda:dynamicArrayProperties")[0]?.a.fDynamic));
  kids(kid(root, "cellMetadata"), "bk").forEach((bk, i) => { const rc = kid(bk, "rc"); if (rc && types[Number(rc.a.t) - 1] === "XLDAPR" && dyn[Number(rc.a.v)]) out.add(String(i + 1)); });
  return out;
}
/** SpreadsheetML's main namespace, transitional and strict. */
export const MAIN_NS = new Set(["http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"]);
/** One cell of a sheetData as the file wrote it: its attributes, its formula (attributes, text, and the element written
 *  plainly in SpreadsheetML's namespace), its value text, and its inline string as a tree. */
export type RawCell = { a: Record<string, string>; f?: { a: Record<string, string>; text: string; xml: string }; v: string | null; is?: El };
/** The rows and cells of a sheetData, streamed through the XML scanner (scan): every element's namespace is resolved
 *  from the declarations in scope at it (a row may declare one), and rows, cells and their formula, value and inline
 *  string are SpreadsheetML's by namespace and local name, whatever prefix. `scope`: the namespaces in scope inside the
 *  sheetData. A part that declares no default namespace has its plain names read as SpreadsheetML (some programs leave
 *  it out). */
export function walkCells(src: string, from: number, to: number, scope: Scope, onRow: (a: Record<string, string>, scope: Scope) => void, onCell: (c: RawCell) => void): void {
  const lenient = !scope.has(""), main = (ns: string) => MAIN_NS.has(ns) || (ns === "" && lenient);
  let cell: RawCell | null = null, depth = 0, part: "f" | "v" | null = null, text = "", fa: Record<string, string> = {}, isAt = -1;
  let cellScope: Scope = scope;
  scan(src, {
    open(t) {
      if (!cell) {
        if (!main(t.ns)) return;
        if (t.local === "row") onRow(t.a, t.scope);
        else if (t.local === "c") { cell = { a: t.a, v: null }; depth = 0; cellScope = t.scope; }
        return;
      }
      depth++;
      if (depth !== 1 || !main(t.ns)) return;
      if (t.local === "f") { part = "f"; text = ""; fa = t.a; }
      else if (t.local === "v") { part = "v"; text = ""; }
      else if (t.local === "is") isAt = t.s;
    },
    text(s, e, cdata) { if (part) text += cdata ? lineEnds(src.slice(s, e)) : charData(src.slice(s, e)); }, // (XML's line ends, then references)
    close(_qn, _ns, local, _s, e) {
      if (!cell) return;
      if (depth === 0) { const done = cell; cell = null; onCell(done); return; }
      if (depth === 1) {
        if (part === "f" && local === "f") {
          const own = Object.fromEntries(Object.entries(fa).filter(([k]) => k !== "xmlns" && !k.startsWith("xmlns:")));
          cell.f = { a: fa, text, xml: tag("f", own, text ? esc(text) : "") };
          part = null;
        } else if (part === "v" && local === "v") { cell.v = text; part = null; }
        else if (local === "is" && isAt >= 0) { cell.is = parse(src.slice(isAt, e), undefined, cellScope); isAt = -1; }
      }
      depth--;
    },
  }, from, to, scope);
}
/** An element tree written plainly: SpreadsheetML's elements without a prefix (in a part whose default namespace is
 *  SpreadsheetML's), anything else with its prefix declared on it. Rich text moved into the shared strings. */
function plainXml(el: El): string {
  const own = MAIN_NS.has(el.u) || el.u === "", ci = el.n.indexOf(":"), name = own ? local(el.n) : el.n;
  const a: Record<string, string> = {};
  for (const [k, v] of Object.entries(el.a)) if (k !== "xmlns" && !k.startsWith("xmlns:")) a[k] = v;
  if (!own && ci > 0) a[`xmlns:${el.n.slice(0, ci)}`] = el.u;
  const body = (el.t ? esc(el.t) : "") + el.k.map(plainXml).join("");
  return tag(name, a, body);
}
/** An ISO date and time as a serial number on the workbook's calendar (null when it isn't one). On the 1900 calendar a
 *  date before 1 March 1900 is a day less (Excel counts a 29 February 1900 that never was: 1 January 1900 is 1). */
export const serialOfIso = (s: string, d1904 = false) => {
  const d = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
  if (!Number.isFinite(d)) return null;
  const n = d / 86_400_000 + 25569;
  return Number((d1904 ? n - D1904 : n < 61 ? n - 1 : n).toPrecision(15));
};
/** The cells of a sheetData (walkCells), as the editor's cells. */
function readCells(src: string, from: number, to: number, scope: Scope, put: (r: number, c: number, cell: Cell) => void, rows: (r: number, a: Record<string, string>, scope: Scope) => void, sst: string[], rich: Set<number>, xfStyle: (xf: number) => number, seen: Seen, dyn: Set<string> = new Set(), anchors: [number, number, string][] = [], d1904 = false) {
  const shared = new Map<string, { f: string; r: number; c: number }>();
  let r = -1, c = -1;
  walkCells(src, from, to, scope, (a, sc) => { r = a.r ? Number(a.r) - 1 : r + 1; c = -1; rows(r, a, sc); }, (raw) => {
    const a = raw.a;
    if (a.r) { const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(a.r); if (m) { c = colIndex(m[1].toUpperCase()); r = Number(m[2]) - 1; } else c++; } else c++;
    if (r < 0 || c < 0 || r >= MAX_ROWS || c >= MAX_COLS) return;
    const s = a.s ? xfStyle(Number(a.s)) : 0;
    let f: string | undefined, arr: string | undefined, fx: string | undefined, fe: string | undefined;
    if (raw.f) {
      const fa = raw.f.a, ftext = raw.f.text;
      // what of the <f> this editor doesn't model goes back with it as written (ca="1" on a volatile formula, aca…)
      const extra = Object.entries(fa).filter(([key]) => !["t", "ref", "si"].includes(key) && key !== "xmlns" && !key.startsWith("xmlns:")).map(([key, x]) => ` ${key}="${escAttr(x)}"`).join("");
      if (fa.t === "dataTable") fx = raw.f.xml; // a what-if data table: Excel's own, kept as written, its values shown
      else if (fa.t === "shared" && fa.si !== undefined) {
        if (ftext) { f = fromExcel(ftext); shared.set(fa.si, { f, r, c }); }
        else { const m = shared.get(fa.si); if (m) f = shiftFormula(m.f, r - m.r, c - m.c); }
      } else if (ftext) {
        f = fromExcel(ftext);
        if (fa.t === "array" && fa.ref) { arr = fa.ref; seen.arrays++; }
      }
      if (f !== undefined && extra) fe = extra;
    }
    const vtext = raw.v;
    let v: Scalar = null, e: 1 | undefined, si: number | undefined, rx: string | undefined, iso: string | undefined;
    const t = a.t ?? "n";
    if (t === "s") { const n = Number(vtext); v = sst[n] ?? ""; if (rich.has(n)) si = n; }
    else if (t === "inlineStr") { // inline text holding anything more than one plain <t> (runs, phonetic readings) is kept
      const el = raw.is;                // whole as the cell's own string item, written plainly
      if (el) { v = plainOf(el); if (kid(el, "r")) seen.rich++; if (el.k.length !== 1 || !kid(el, "t")) rx = `<si>${el.k.map(plainXml).join("")}</si>`; }
    }
    else if (t === "str") v = vtext === null ? (f ? null : "") : unX(vtext);
    else if (t === "b") v = xbool(vtext);
    else if (t === "e") { if (vtext !== null) { v = vtext; e = 1; } }
    else if (t === "d") { const n = vtext === null ? null : serialOfIso(vtext, d1904); v = vtext === null ? null : n ?? vtext; if (n !== null && f === undefined) iso = vtext!; }
    else if (vtext !== null && vtext !== "") { const n = Number(vtext); v = Number.isFinite(n) ? n : vtext; }
    if (v === null && f === undefined && fx === undefined && !s && !a.cm && !a.vm && !xbool(a.ph)) return;
    const cell: Cell = { v };
    if (f !== undefined) cell.f = f;
    if (s) cell.s = s;
    if (e) cell.e = 1;
    if (si !== undefined) cell.si = si;
    if (rx !== undefined) cell.rx = rx;
    if (fx !== undefined) cell.fx = fx;
    if (fe !== undefined) cell.fe = fe;
    if (iso !== undefined) cell.iso = iso;
    if (arr) { cell.a = arr; anchors.push([r, c, arr]); }
    const isDyn = !!a.cm && dyn.has(a.cm) && f !== undefined;
    if (isDyn) cell.dyn = 1; // Excel 365's dynamic array: it spills (its cm is written again by the writer)
    const meta = (a.cm && !isDyn ? ` cm="${a.cm}"` : "") + (a.vm ? ` vm="${a.vm}"` : "") + (a.ph !== undefined ? ` ph="${escAttr(a.ph)}"` : ""); // (ph: show its phonetic reading)
    if (meta) cell.m = meta;
    seen.total++;
    if (seen.total <= SHEET_MAX_CELLS) put(r, c, cell);
  });
}
// ── Sizes ────────────────────────────────────────────────
export const pxOfChars = (w: number) => Math.round(w * 7 + 5), charsOfPx = (px: number) => Math.round(((px - 5) / 7) * 100) / 100;
// (a height in points is kept to the fraction of a pixel it is: 16 pt is 21⅓ px, so what sits below many rows stays
// where Excel puts it)
export const pxOfPt = (pt: number) => (pt * 96) / 72, ptOfPx = (px: number) => Math.round(px * 0.75 * 100) / 100;

// ── The workbook ─────────────────────────────────────────
export type Read = { book: Book; seen: { rich: number; arrays: number; hiddenSheets: string[]; protectedSheets: string[]; unknown: string[] }; names: string[] };
export function readPackage(bytes: Uint8Array): Read {
  let files: Files;
  try { files = unzipSync(bytes); } catch (e: any) { throw new Error(`This file couldn't be read as an Excel workbook (${e?.message ?? e}).`); }
  const rootRels = readRels(files, ""); // the package's own relationships: _rels/.rels
  const wbPath = rootRels.find((r) => relKind(r.type) === "officeDocument")?.target ?? (files["xl/workbook.xml"] ? "xl/workbook.xml" : "");
  const wbSrc = text(files, wbPath);
  if (!wbSrc) throw new Error("This file couldn't be read as an Excel workbook (it has no workbook part).");
  const wbRoot = parse(wbSrc), wbRels = readRels(files, wbPath);
  const relOf = (kind: string) => wbRels.find((r) => relKind(r.type) === kind)?.target;
  const theme = themeColors(text(files, relOf("theme") ?? ""));
  const stylesPath = relOf("styles"), styles = readStyles(stylesPath ? text(files, stylesPath) : null, theme);
  const sstPath = relOf("sharedStrings"), sstSrc = sstPath ? text(files, sstPath) : null;
  let sst: Pkg["sst"] = null;
  const rich = new Set<number>();
  if (sstPath && sstSrc) {
    const root = parse(sstSrc), items = kids(root, "si");
    items.forEach((si, k) => { if (kid(si, "r") || kid(si, "rPh")) rich.add(k); });
    sst = { path: sstPath, src: sstSrc, root, items, text: items.map(plainOf) };
  }
  const date1904 = xbool(kid(wbRoot, "workbookPr")?.a.date1904);
  const metaPath = relOf("sheetMetadata"), dynCm = dynamicCms(metaPath ? text(files, metaPath) : null);

  const book: Book = { sheets: [], styles: { ...newStyles(), ...(styles ? { base: styles.base } : {}) }, nextId: 1 };
  // xf → the editor's style (xf 0 is the workbook's own default look: the editor's style 0)
  const xfIds = new Map<number, number>();
  const xfStyle = (xf: number) => {
    if (!xf || !styles || xf >= styles.look.length) return 0;
    let id = xfIds.get(xf);
    if (id === undefined) { id = styleId(book, { ...styles.look[xf], xf } as Style); xfIds.set(xf, id); }
    return id;
  };
  const entries = kids(kid(wbRoot, "sheets"), "sheet");
  const sheets: Sheet[] = [], srcs = new Map<number, SheetSrc>(), loadedNames = new Map<number, string>(), others: Pkg["others"] = [];
  const byIndex: (number | undefined)[] = []; // a sheet's place in the workbook (what localSheetId counts) → the editor's id
  const seen: Seen = { rich: 0, arrays: 0, total: 0 };
  const hiddenSheets: string[] = [], protectedSheets: string[] = [];
  let itemIds = 1; // charts, pictures and shapes: an id each, across the workbook
  for (const entry of entries) {
    // its relationship id by namespace (r:id however the file spells r), kept under the conventional name; its other
    // attributes as written, a prefix declared on it kept with it
    const ridKey = attrKey(entry, "r:id"), rid = ridKey ? entry.a[ridKey] : undefined;
    const entryA = { ...keepAttrs(entry.a, entry.m, wbRoot.m, (k) => k === ridKey), ...(rid !== undefined ? { "r:id": rid } : {}) };
    const rel = wbRels.find((r) => r.id === rid);
    const src = rel && relKind(rel.type) === "worksheet" ? text(files, rel.target) : null;
    if (!rel || !src) { others.push({ entry: entryA, after: sheets.length ? sheets[sheets.length - 1].id : null }); byIndex.push(undefined); continue; }
    const id = book.nextId++, name = entry.a.name ?? `Sheet${id}`;
    byIndex.push(id);
    const root = parse(src, isSheetData);
    const ed = editor(emptySheet(id, name));
    const rowH = new Map<number, number>(), hideR = new Set<number>(), rowA = new Map<number, Attrs>();
    const data = kid(root, "sheetData");
    const anchors: [number, number, string][] = [];
    if (data) readCells(src, data.i, data.j, data.m, (r, c, cell) => ed.set(r, c, cell), (r, a, sc) => {
      if (a.ht !== undefined && Number(a.ht) > 0) rowH.set(r, pxOfPt(Number(a.ht)));
      if (xbool(a.hidden)) hideR.add(r);
      const rest = keepAttrs(a, sc, root.m, (k) => ROW_OWN.has(k));
      if (a.ht !== undefined) rest._ht = a.ht; // "_" keys are ours: the exact height the file wrote, kept while it's unchanged
      if (Object.keys(rest).length) rowA.set(r, rest);
    }, sst?.text ?? [], rich, xfStyle, seen, dynCm, anchors, date1904);
    if (seen.total > SHEET_MAX_CELLS) { sheets.push(ed.done()); continue; }
    // the values an array formula spilled (or fills, for a legacy one) are its, not their cells' own
    for (const [r0, c0, ref] of anchors) {
      const q = parseRect(ref.replace(/\$/g, ""));
      if (q && (q.r2 - q.r1 + 1) * (q.c2 - q.c1 + 1) <= SHEET_MAX_CELLS) for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) {
        if (r === r0 && c === c0) continue;
        const x = ed.get(r, c);
        if (x && x.f === undefined) ed.set(r, c, { ...x, g: 1 });
      }
    }
    const fmt = kid(root, "sheetFormatPr");
    const dw = fmt?.a.defaultColWidth ? pxOfChars(Number(fmt.a.defaultColWidth)) : fmt?.a.baseColWidth ? pxOfChars(Number(fmt.a.baseColWidth) + 0.71) : 64;
    const dh = fmt?.a.defaultRowHeight && Number(fmt.a.defaultRowHeight) > 0 ? pxOfPt(Number(fmt.a.defaultRowHeight)) : 20;
    // for printing (print-layout.ts): the default width in the file's own characters, and whether the default height is
    // Excel's own (its rows then print as tall as their fonts) rather than one set for the sheet
    const bcw = !fmt?.a.defaultColWidth && Number(fmt?.a.baseColWidth) > 0 ? Number(fmt!.a.baseColWidth) : undefined, dhAuto = !xbool(fmt?.a.customHeight);
    const colW = new Map<number, number>(), colS = new Map<number, number>(), hideC = new Set<number>(), colA = new Map<number, Attrs>();
    for (const col of kids(kid(root, "cols"), "col")) {
      const lo = Math.max(1, Number(col.a.min ?? 1)), hi = Math.min(MAX_COLS, Number(col.a.max ?? lo));
      const rest = keepAttrs(col.a, col.m, root.m, (k) => COL_OWN.has(k));
      if (col.a.width !== undefined) rest._w = col.a.width;
      const st = col.a.style ? xfStyle(Number(col.a.style)) : 0;
      for (let c = lo - 1; c < hi; c++) {
        if (col.a.width !== undefined && (xbool(col.a.customWidth) || Math.abs(pxOfChars(Number(col.a.width)) - dw) > 1)) colW.set(c, pxOfChars(Number(col.a.width)));
        if (xbool(col.a.hidden)) hideC.add(c);
        if (st) colS.set(c, st);
        if (Object.keys(rest).length) colA.set(c, rest);
      }
    }
    const merges: Rect[] = [];
    for (const m of kids(kid(root, "mergeCells"), "mergeCell")) { const q = parseRect((m.a.ref ?? "").replace(/\$/g, "")); if (q && (q.r2 > q.r1 || q.c2 > q.c1)) merges.push(q); }
    const pane = elPath(root, "sheetViews", "sheetView", "pane");
    const frozen = pane && (pane.a.state === "frozen" || pane.a.state === "frozenSplit");
    const freeze = frozen ? { rows: Math.max(0, Math.floor(Number(pane.a.ySplit ?? 0))), cols: Math.max(0, Math.floor(Number(pane.a.xSplit ?? 0))) } : { rows: 0, cols: 0 };
    const af = kid(root, "autoFilter"), range = af?.a.ref ? parseRect(af.a.ref.replace(/\$/g, "")) : null;
    const rules: Record<number, Rule> = af && range ? readFilterRules(af, range) : {};
    const state = entry.a.state === "hidden" || entry.a.state === "veryHidden" ? entry.a.state : undefined;
    if (state) hiddenSheets.push(name);
    if (kid(root, "sheetProtection")) protectedSheets.push(name);
    const cf = readCf(src, root, theme, styles), dv = readDv(src, root);
    // notes and threaded comments: the comments part, the threaded comments part, and the note boxes in the VML drawing
    const srels = readRels(files, rel.target), relOfKind = (k: string) => srels.find((x) => relKind(x.type) === k && !x.external)?.target;
    const legacy = attrOf(kid(root, "legacyDrawing"), "r:id"), vmlPath = (legacy ? srels.find((x) => x.id === legacy)?.target : undefined) ?? relOfKind("vmlDrawing");
    // charts, pictures and shapes: the drawing part the sheet points at
    const drawId = attrOf(kid(root, "drawing"), "r:id"), drawPath = drawId ? srels.find((x) => x.id === drawId)?.target : undefined, drawSrc = drawPath ? text(files, drawPath) : null;
    const items = drawPath && drawSrc ? readDrawing(drawSrc, readRels(files, drawPath), (p) => { const x = text(files, p); return x ? readChart(p, x, theme) : null; }, itemIds) : [];
    itemIds += items.length;
    const pivots = srels.filter((x) => relKind(x.type) === "pivotTable" && !x.external).map((x) => {
      const xml = text(files, x.target), cache = readRels(files, x.target).find((y) => relKind(y.type) === "pivotCacheDefinition")?.target;
      return xml ? readPivot(x.target, xml, cache ? text(files, cache) : null) : null;
    }).filter((x): x is NonNullable<typeof x> => !!x);
    // Excel tables: each its own part, through the sheet's relationships
    const tables0 = srels.filter((x) => relKind(x.type) === "table" && !x.external).map((x) => { const xml = text(files, x.target); return xml ? readTable(x.target, xml) : null; }).filter((x): x is NonNullable<typeof x> => !!x);
    // a row the file hides inside filters belongs to every one whose criteria hide it (a criterion the editor can't work
    // out: every row the file hid in its range, kept as Hid.kept), or, when none hides it now, to every one whose range
    // holds it; only one outside every filter is hidden by hand. Counted from each filter's header row, hidden as the file
    // has them, since Excel shows a filter's rows as it last applied it and applies it again only when asked (review
    // rounds 12 to 14)
    const cells = ed.done(), sheetFilter = range && range.r2 >= range.r1 ? { range, cols: rules } : null; // (a filter over its header row alone too: the rows under it all deleted)
    const owners = ownersOf({ styles: book.styles, pkg: { date1904 } as Pkg }, cells, hideR, [...(sheetFilter ? [sheetFilter] : []), ...tables0.map((t) => (t.filter && t.header ? { range: { ...t.at, r2: t.at.r2 - t.totals }, cols: t.filter } : null))]);
    const sheetHid = sheetFilter ? owners.own[0] : {}, tables = tables0.map((t, i) => (t.filter && t.header ? { ...t, ...owners.own[i + (sheetFilter ? 1 : 0)] } : t));
    hideR.clear();
    for (const r of owners.byHand) hideR.add(r);
    const print = readPrint(root), links = readLinks(root, (rid) => srels.find((x) => x.id === rid && x.external)?.target, parseRect), spark = readSparks(root, theme, styles?.indexed, src);
    const { notes, threads } = readNotes(text(files, relOfKind("comments") ?? ""), text(files, relOfKind("threadedComment") ?? ""), vmlPath ? text(files, vmlPath) : null);
    const sh: Sheet = {
      ...cells, colW, rowH, dw, dh, ...(bcw !== undefined ? { bcw } : {}), ...(dhAuto ? { dhAuto: 1 as const } : {}), merges, freeze, filter: sheetFilter ? { ...sheetFilter, ...sheetHid, ...(af && src ? { x: raw(src, af) } : {}) } : null, ...(cf.length ? { cf } : {}), ...(dv.length ? { dv } : {}), ...readDvLists(src, root), ...(notes.length ? { notes } : {}), ...(threads.length ? { threads } : {}), ...(drawPath && drawSrc ? { drawing: { path: drawPath, items } } : {}), ...(pivots.length ? { pivots } : {}), ...(tables.length ? { tables } : {}), ...(print ? { print } : {}), ...(links.length ? { links } : {}), ...(spark ? { spark } : {}),
      ...(colS.size ? { colS } : {}), ...(hideR.size ? { hideR } : {}), ...(hideC.size ? { hideC } : {}), ...(rowA.size ? { rowA } : {}), ...(colA.size ? { colA } : {}), ...(state ? { state } : {}),
    };
    sheets.push(sh);
    srcs.set(id, { path: rel.target, src, root, entry: entryA, ...(range ? { filter: a1(range.r1, range.c1) + ":" + a1(range.r2, range.c2) } : {}) });
    loadedNames.set(id, name);
  }
  if (seen.total > SHEET_MAX_CELLS) throw new Error(`This workbook has ${seen.total.toLocaleString("en-US")} filled cells. The spreadsheet editor opens up to ${SHEET_MAX_CELLS.toLocaleString("en-US")}.`);
  if (!sheets.length) sheets.push(emptySheet(book.nextId++, "Sheet1"));

  const names: Name[] = [], kept: { xml: string; sheet: string }[] = [];
  for (const d of kids(kid(wbRoot, "definedNames"), "definedName")) {
    const { name, localSheetId, hidden } = d.a, rest = keepAttrs(d.a, d.m, wbRoot.m, (k) => k === "name" || k === "localSheetId" || k === "hidden");
    if (!name) continue;
    const sid = localSheetId !== undefined ? byIndex[Number(localSheetId)] : undefined;
    // scoped to a sheet the editor doesn't model (a chart sheet): kept as written, with that sheet
    if (localSheetId !== undefined && sid === undefined) { const e = entries[Number(localSheetId)]; if (e?.a.sheetId) kept.push({ xml: raw(wbSrc, d), sheet: e.a.sheetId }); continue; }
    names.push({ name, ref: fromExcel(xmlTrim(unX(d.t)).replace(/^=/, "")), ...(sid !== undefined ? { sid } : {}), ...(xbool(hidden) ? { hidden: 1 as const } : {}), ...(Object.keys(rest).length ? { a: rest } : {}), x: raw(wbSrc, d) });
  }
  const people = readPeople(text(files, relOf("person") ?? ""));
  const pkg: Pkg = {
    files, wb: { path: wbPath, src: wbSrc, root: wbRoot, rels: wbRels }, sheets: srcs, loaded: new Map(), others, names: loadedNames, styles, theme, sst, date1904, ...(people.length ? { people } : {}), ...(kept.length ? { keptNames: kept } : {}),
  };
  const out: Book = { ...book, sheets, ...(names.length ? { names } : {}), ...(people.length ? { people } : {}), pkg };
  return { book: out, seen: { rich: seen.rich + rich.size, arrays: seen.arrays, hiddenSheets, protectedSheets, unknown: [] }, names: names.filter((x) => !x.hidden && !/^_xlnm\./i.test(x.name)).map((x) => x.name) };
}
