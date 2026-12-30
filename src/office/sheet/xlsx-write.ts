// Writing an .xlsx by patching the file it was read from (or a small package of our own for a new workbook). The parts
// the editor owns are made again: the cells, column widths, row heights, merges, panes, the filter, defined names, the
// list of sheets. Every other part and element goes back as it came: charts, pictures, pivot tables, rules, notes, links,
// print settings, themes, extensions. When rows or columns were inserted or deleted, or a sheet renamed or deleted, what
// was carried through is moved to match (the book's edit log), the way Excel itself moves it. A sheet that didn't change
// at all goes back byte for byte. Built from ECMA-376 Part 1 (18.2, 18.3, 18.4, 18.8; 20.5 for drawing anchors) and
// Part 2 (packaging), checked against what Excel for Mac reads without a repair (scripts/office-check.mjs).
import { strFromU8, strToU8, zipSync, type Zippable } from "fflate";
import { COL_W, MAX_COLS, MAX_ROWS, ROW_H, a1, colName, eachCell, filterHidden, moveSpan, parseRect, rectA1, type Book, type Cell, type Edit, type Name, type Rect, type Sheet } from "./model.ts";
import { adjustFormula, cutFormula, fromExcel, renameInFormula, sheetPrefix, toExcel } from "./formula.ts";
import { hasFunction } from "./functions.ts";
import { readsThrough } from "./engine.ts";
import { contentProblem, placeProblem, saveProblem } from "./check.ts";
import { renameIn } from "./names.ts";
import { OFFICE_THEME, StyleWriter } from "./styles.ts";
import { charsOfPx, dynamicCms, pxOfChars, pxOfPt, ptOfPx, readRels, relKind, relsPath, serialOfIso, text, type Files, type Pkg, type Rel } from "./xlsx-read.ts";
import { asUtf8, declaredEncoding } from "../xml-text.ts";
import { XML_HEAD, XML_WS, escAttr, xmlTrim, all, assemble, attrKey, attrOf, declareUsed, edit, editPart, patchEl, esc, kid, kids, local, NS as XNS, nsWrap, parse, parseOne, raw, relIds, retag, standalone, tag, textOf, toX, unX, xbool, type El, type Fix } from "./xml.ts";
import { CF_EXT, cfXml } from "./cf.ts";
import { DV_EXT, dvXml } from "./dv.ts";
import { REL_PERSON, REL_THREAD, commentsXml, peopleXml, threadsXml, vmlBlock, vmlXml } from "./notes.ts";
import { anchorXml, patchAnchor, type Item } from "./drawing.ts";
import { chartXml, keptXml } from "./chart.ts";
import { TABLE_CT, headersFixed, keptFilterXml, ruleXml, tableXml } from "./table.ts";
import { breaksXml, headerFooterXml, pageMarginsXml, pageSetupXml, printOptionsXml, sheetPrXml } from "./print.ts";
import { REL_LINK, linksXml } from "./links.ts";
import { plainOfRx } from "./rich.ts";
import { SPARK_EXT, madeGroupsXml, sparkExt } from "./spark.ts";

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL = (kind: string) => `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}`;
const CT = {
  wb: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml", ws: "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
  comments: "application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml", threads: "application/vnd.ms-excel.threadedcomments+xml", person: "application/vnd.ms-excel.person+xml",
  vml: "application/vnd.openxmlformats-officedocument.vmlDrawing",
  drawing: "application/vnd.openxmlformats-officedocument.drawing+xml", chart: "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
  styles: "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml", sst: "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml",
  core: "application/vnd.openxmlformats-package.core-properties+xml", app: "application/vnd.openxmlformats-officedocument.extended-properties+xml",
};
const CELL_MAX = 32767; // the most characters a cell holds (Excel refuses a file with more)

const DRAWING_HEAD = `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">`;
/** What the prefixes in a drawing the writer makes mean. */
const DRAWING_NS: Record<string, string> = { xdr: "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing", a: "http://schemas.openxmlformats.org/drawingml/2006/main", c: "http://schemas.openxmlformats.org/drawingml/2006/chart", r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships" };

// ── The edit log, replayed on what's carried through ─────
type Replay = { active: boolean; formula: (f: string, home: number) => string; rect: (q: Rect, home: number) => Rect | null; sqref: (s: string, home: number) => string; sheetOf: (name: string) => number | undefined; nameNow: (sid: number) => string | undefined };
function shiftRect(q: Rect, axis: "row" | "col", at: number, n: number): Rect | null {
  const s = moveSpan(axis === "row" ? q.r1 : q.c1, axis === "row" ? q.r2 : q.c2, at, n, axis === "row" ? MAX_ROWS : MAX_COLS);
  if (!s) return null;
  return axis === "row" ? { ...q, r1: s[0], r2: s[1] } : { ...q, c1: s[0], c2: s[1] };
}
function replayer(book: Book): Replay {
  const log: readonly Edit[] = book.log ?? [], start = new Map(book.pkg?.names ?? []);
  // a sheet added since the file was opened has the name it was given first (its first rename's old name, else its
  // name now, else the name it had when it was deleted), so a move to it is replayed too
  const sidsOf = (e: Edit): number[] => (e.k === "move" ? [e.sid, e.to] : e.k === "name" ? (e.sid !== undefined ? [e.sid] : []) : [e.sid]);
  for (const e of log) for (const sid of sidsOf(e)) {
    if (start.has(sid)) continue;
    const first = log.find((x) => x.k === "rename" && x.sid === sid) as Extract<Edit, { k: "rename" }> | undefined, dropped = log.find((x) => x.k === "drop" && x.sid === sid) as Extract<Edit, { k: "drop" }> | undefined;
    const name = first?.from ?? book.sheets.find((x) => x.id === sid)?.name ?? dropped?.name;
    if (name !== undefined) start.set(sid, name);
  }
  // the name every sheet had before each step, so a step is read the way it was made
  const before: Map<number, string>[] = [];
  let names = new Map(start);
  for (const e of log) { before.push(names); if (e.k === "rename") { names = new Map(names); names.set(e.sid, e.to); } }
  const now = names, ids = new Map([...(book.pkg?.names ?? [])].map(([id, n]) => [n.toLowerCase(), id]));
  const formula = (f: string, home: number) => {
    let out = f;
    log.forEach((e, i) => {
      const nm = before[i];
      if (e.k === "shift") { const s = nm.get(e.sid); if (s !== undefined) out = adjustFormula(out, nm.get(home) ?? "", { sheet: s, axis: e.axis, at: e.at, n: e.n }); }
      else if (e.k === "rename") out = renameInFormula(out, e.from, e.to);
      else if (e.k === "name") out = renameIn(out, e.from, e.to, e.sid !== undefined ? home === e.sid : !e.shadow.includes(home), e.sid !== undefined ? nm.get(e.sid) : undefined);
      else if (e.k === "drop") out = renameInFormula(out, e.name, null);
      else if (e.k === "move") { const a = nm.get(e.sid), b = nm.get(e.to); if (a !== undefined && b !== undefined) out = cutFormula(out, nm.get(home) ?? "", { from: a, at: e.from, to: b, dr: e.r - e.from.r1, dc: e.c - e.from.c1 }); }
      // a sort moves values, not references: nothing kept as written changes for it
    });
    return out;
  };
  const rect = (q: Rect, home: number): Rect | null => {
    let out: Rect | null = q;
    for (const e of log) {
      if (out && e.k === "shift" && e.sid === home) out = shiftRect(out, e.axis, e.at, e.n);
      else if (out && e.k === "move") {
        // a range wholly inside a block cut and pasted goes with it: along on its own sheet, off this one to another
        // (the editor carries what it models there itself); one wholly on the cells it was pasted over goes
        const dr = e.r - e.from.r1, dc = e.c - e.from.c1, dest = { r1: e.from.r1 + dr, c1: e.from.c1 + dc, r2: e.from.r2 + dr, c2: e.from.c2 + dc };
        const within = (q: Rect, b: Rect) => q.r1 >= b.r1 && q.r2 <= b.r2 && q.c1 >= b.c1 && q.c2 <= b.c2;
        if (e.sid === home && within(out, e.from)) out = e.to === home ? { r1: out.r1 + dr, c1: out.c1 + dc, r2: out.r2 + dr, c2: out.c2 + dc } : null;
        else if (e.to === home && within(out, dest)) out = null;
      }
    }
    return out;
  };
  const sqref = (s: string, home: number) => s.split(XML_WS).filter(Boolean).map((part) => {
    const whole = /^\$?([A-Z]{1,3}):\$?([A-Z]{1,3})$/i.exec(part) || /^\$?(\d+):\$?(\d+)$/.exec(part);
    const q = whole ? parseRect(/^\d/.test(whole[1]) ? `A${whole[1]}:XFD${whole[2]}` : `${whole[1]}1:${whole[2]}1048576`) : parseRect(part.replace(/\$/g, ""));
    if (!q) return part;
    const m = rect(q, home);
    return m ? rectA1(m) : "";
  }).filter(Boolean).join(" ");
  return { active: log.length > 0, formula, rect, sqref, sheetOf: (name) => ids.get(name.toLowerCase()), nameNow: (sid) => now.get(sid) };
}

const FORMULA_TAGS = new Set(["formula", "formula1", "formula2", "f"]);
/** A worksheet element carried through, moved to match the edit log (sqref / ref ranges, formulas inside rules). */
function carried(src: string, el: El, home: number, rp: Replay): string {
  if (!rp.active) return raw(src, el);
  const gone = (x: El): boolean => {
    const ln = local(x.n);
    if (x.a.sqref !== undefined && ["conditionalFormatting", "dataValidation", "ignoredError", "protectedRange", "selection"].includes(ln)) return !rp.sqref(x.a.sqref, home);
    if (ln === "hyperlink" && x.a.ref) return !rp.sqref(x.a.ref, home);
    const sq = kid(x, "xm:sqref");
    if (sq && ["conditionalFormatting", "dataValidation", "sparkline"].includes(ln)) return !rp.sqref(sq.t, home);
    return false;
  };
  const fix = (x: El): Fix => {
    const ln = local(x.n);
    if (gone(x)) return { drop: true };
    // a list whose every item went goes too (an empty list isn't allowed)
    if (["hyperlinks", "dataValidations", "ignoredErrors", "protectedRanges", "conditionalFormattings", "dataValidations", "sparklines"].includes(ln) && x.k.length && x.k.every((k) => gone(k) || local(k.n) === "extLst" && x.k.length === 1)) return { drop: true };
    if (ln === "sparklineGroup" && kids(kid(x, "sparklines"), "sparkline").every(gone)) return { drop: true };
    const set: Record<string, string> = {};
    if (x.a.sqref !== undefined) set.sqref = rp.sqref(x.a.sqref, home);
    if (ln === "hyperlink" && x.a.ref) set.ref = rp.sqref(x.a.ref, home);
    if (ln === "dataValidations" && x.a.count) set.count = String(x.k.filter((k) => !gone(k)).length);
    if (FORMULA_TAGS.has(ln) && !x.k.length && x.t) return { text: rp.formula(x.t, home), ...(Object.keys(set).length ? { set } : {}) };
    if (ln === "sqref" && !x.k.length) return { text: rp.sqref(x.t, home) };
    return Object.keys(set).length ? { set } : undefined;
  };
  return edit(src, el, fix);
}

// ── Cells and lines ──────────────────────────────────────
type Strings = { index: (t: string, si?: number, rx?: string) => number; count: () => number; added: () => number; xml: () => string | null };
function stringTable(pkg: Pkg | undefined): Strings {
  const o = pkg?.sst, items: string[] = [], at = new Map<string, number>(), rxAt = new Map<string, number>();
  let refs = 0;
  if (o) o.items.forEach((si, k) => { if (!kid(si, "r") && !kid(si, "rPh") && !at.has(o.text[k])) at.set(o.text[k], k); });
  const base = o?.items.length ?? 0;
  return {
    index(t, si, rx) {
      refs++;
      // rich text made here: its own item while the text is the same (one item for the same runs)
      if (rx && plainOfRx(rx) === t) { let k = rxAt.get(rx); if (k === undefined) { k = base + items.length; items.push(rx); rxAt.set(rx, k); } return k; }
      if (si !== undefined && o && si < base && o.text[si] === t) return si;
      let k = at.get(t);
      if (k === undefined) { k = base + items.length; items.push(`<si><t${/^[ \t\r\n]|[ \t\r\n]$|\n/.test(t) ? ' xml:space="preserve"' : ""}>${toX(t)}</t></si>`); at.set(t, k); }
      return k;
    },
    count: () => base + items.length,
    added: () => items.length,
    xml() {
      if (!o && !items.length) return null;
      const body = (o ? o.src.slice(o.root.i, o.root.j) : "") + (o ? items.map(nsWrap(o.root)) : items).join("");
      const head = o ? tag(o.root.n, { ...o.root.a, count: refs || undefined, uniqueCount: base + items.length }).slice(0, -2) + ">" : `<sst xmlns="${NS}" count="${refs}" uniqueCount="${items.length}">`;
      return `${XML_HEAD}${head}${body}</${o ? o.root.n : "sst"}>`;
    },
  };
}
const num = (v: number) => (Number.isFinite(v) ? String(v) : "0");
// the errors a cell's value can say in the file; Excel keeps the newer ones (#SPILL!, #CALC!) as rich values, so those
// are written as #VALUE! (Excel works every formula out again on open and shows its own)
const FILE_ERRORS = new Set(["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#GETTING_DATA"]);
const errText = (v: unknown) => (FILE_ERRORS.has(String(v)) ? String(v) : "#VALUE!");
// what can give a block, or read one where a single value is wanted: functions of arrays and LAMBDAs
const ARRAYISH = new Set("FILTER SORT SORTBY UNIQUE SEQUENCE RANDARRAY TOCOL TOROW TAKE DROP CHOOSECOLS CHOOSEROWS HSTACK VSTACK EXPAND WRAPROWS WRAPCOLS TEXTSPLIT MAP REDUCE SCAN BYROW BYCOL MAKEARRAY LAMBDA INDEX OFFSET INDIRECT TRANSPOSE MMULT MINVERSE FREQUENCY ROW COLUMN".split(" "));
/** Is this cell's formula written as Excel 365 writes a dynamic one (an array formula with the cm metadata)? One that
 *  spills, always; one with a single answer when it reads a block or calls something that can give one (a range, a
 *  spill, a table column, an array function, a LAMBDA), so Excel works it out as typed here and doesn't put an @ in
 *  front (a plain formula is an older one to Excel, read with implicit intersection). What a defined name stands for
 *  counts as read by the formula (=SUM(IF(Qty>15,1,0)) reads Qty's block), and so does a LAMBDA name's body. Not in a
 *  table's cells, where Excel keeps plain formulas. */
export function writesDynamic(book: Book, sh: Sheet, r: number, c: number, cell: Cell): boolean {
  if (!cell.dyn || cell.f === undefined) return false;
  if (cell.a || cell.sp) return true;
  if (sh.tables?.some((t) => r >= t.at.r1 && r <= t.at.r2 && c >= t.at.c1 && c <= t.at.c2)) return false;
  const p = readsThrough(book, cell.f, sh.id);
  // a name nothing defines may come to stand for a block (Excel writes =LET(x,1,y) as a dynamic formula)
  return p.refs.some((x) => x.r1 !== x.r2 || x.c1 !== x.c2) || p.srefs.length > 0 || p.unknown.length > 0 || cell.f.includes("#") || p.fns.some((n) => ARRAYISH.has(n) || !hasFunction(n));
}
function cellXml(r: number, c: number, cell: Cell, xf: number, sst: Strings, dynCm: string | null, d1904 = false): string {
  const ref = colName(c) + (r + 1), s = xf ? ` s="${xf}"` : "";
  const v = cell.v, clip = (t: string) => (t.length > CELL_MAX ? t.slice(0, CELL_MAX) : t);
  if (cell.f !== undefined || cell.fx) {
    // a dynamic array formula (dynCm given: see writesDynamic) is an array formula over its block, or its own cell for
    // one answer, with the dynamic-array metadata (cm), the way Excel 365 writes one; its spilled values are plain values.
    // A formula this editor doesn't model (a data table) goes back exactly as it came, with its value (guard c).
    const spills = cell.f !== undefined ? dynCm : null, arr = cell.a ?? (spills ? ref : undefined);
    const m = (cell.m ?? "") + (spills ? ` cm="${dynCm}"` : "");
    const f = cell.f !== undefined ? esc(toExcel(cell.f)) : "", fe = cell.fe ?? "";
    const ft = cell.f === undefined ? cell.fx! : arr ? `<f t="array" ref="${esc(arr)}"${fe}>${f}</f>` : `<f${fe}>${f}</f>`;
    if (cell.e && v === "#CIRC!") return `<c r="${ref}"${s}${m}>${ft}</c>`; // ours, not Excel's: it works the loop out itself
    if (cell.e) return `<c r="${ref}"${s} t="e"${m}>${ft}<v>${esc(errText(v))}</v></c>`;
    if (typeof v === "string") return `<c r="${ref}"${s} t="str"${m}>${ft}<v>${toX(clip(v))}</v></c>`;
    if (typeof v === "boolean") return `<c r="${ref}"${s} t="b"${m}>${ft}<v>${v ? 1 : 0}</v></c>`;
    if (typeof v === "number") return `<c r="${ref}"${s}${m}>${ft}<v>${num(v)}</v></c>`;
    return `<c r="${ref}"${s}${m}>${ft}</c>`;
  }
  const m = cell.m ?? "";
  if (v === null) return `<c r="${ref}"${s}${m}/>`;
  // an ISO date the file wrote goes back as it was while the value is still the one it reads as
  if (cell.iso && typeof v === "number" && serialOfIso(cell.iso, d1904) === v) return `<c r="${ref}"${s} t="d"${m}><v>${esc(cell.iso)}</v></c>`;
  if (cell.e) return `<c r="${ref}"${s} t="e"${m}><v>${esc(errText(v))}</v></c>`;
  // a value an array spilled is written as Excel writes one, in the cell (t="str"), not added to the shared strings
  if (typeof v === "string" && cell.g && !cell.rx) return `<c r="${ref}"${s} t="str"${m}><v>${toX(clip(v))}</v></c>`;
  if (typeof v === "string") return `<c r="${ref}"${s} t="s"${m}><v>${sst.index(clip(v), cell.si, cell.rx)}</v></c>`;
  if (typeof v === "boolean") return `<c r="${ref}"${s} t="b"${m}><v>${v ? 1 : 0}</v></c>`;
  return `<c r="${ref}"${s}${m}><v>${num(v)}</v></c>`;
}
function sheetData(book: Book, sh: Sheet, styles: StyleWriter, sst: Strings, dynCm: string | null): { xml: string; dim: string } {
  const rows = new Map<number, [number, Cell][]>();
  let maxR = -1, maxC = -1, minR = MAX_ROWS, minC = MAX_COLS;
  eachCell(sh, (r, c, cell) => {
    let row = rows.get(r);
    if (!row) rows.set(r, (row = []));
    row.push([c, cell]);
    if (r > maxR) maxR = r; if (c > maxC) maxC = c; if (r < minR) minR = r; if (c < minC) minC = c;
  });
  const filtered = filterHidden(sh), lines = new Set<number>([...rows.keys(), ...sh.rowH.keys(), ...(sh.hideR ?? []), ...filtered, ...(sh.rowA?.keys() ?? [])]);
  const out: string[] = [];
  for (const r of [...lines].sort((a, b) => a - b)) {
    const a: Record<string, string> = { r: String(r + 1) };
    const extra = sh.rowA?.get(r);
    const h = sh.rowH.get(r);
    // the height as the file wrote it while it's still the same on screen (no rounding drift), else ours
    if (h !== undefined) { a.ht = extra?._ht && pxOfPt(Number(extra._ht)) === h ? extra._ht : String(ptOfPx(h)); if (!extra) a.customHeight = "1"; }
    if (sh.hideR?.has(r) || filtered.has(r)) a.hidden = "1";
    if (extra) for (const [k, v] of Object.entries(extra)) if (!(k in a) && k[0] !== "_") a[k] = v; // a row format (s) is an xf of the file's own, still there
    const cells = rows.get(r);
    if (!cells) { out.push(tag("row", a)); continue; }
    cells.sort((x, y) => x[0] - y[0]);
    let body = "";
    for (const [c, cell] of cells) body += cellXml(r, c, cell, cell.s ? styles.xf(book.styles.list[cell.s]) : 0, sst, dynCm && writesDynamic(book, sh, r, c, cell) ? dynCm : null, !!book.pkg?.date1904);
    out.push(tag("row", a, body));
  }
  return { xml: out.length ? `<sheetData>${out.join("")}</sheetData>` : "<sheetData/>", dim: maxR < 0 ? "A1" : rectA1({ r1: minR, c1: minC, r2: maxR, c2: maxC }) };
}
function colsXml(book: Book, sh: Sheet, styles: StyleWriter): string {
  const keys = new Set<number>([...sh.colW.keys(), ...(sh.colS?.keys() ?? []), ...(sh.hideC ?? []), ...(sh.colA?.keys() ?? [])]);
  if (!keys.size) return "";
  const one = (c: number) => {
    const a: Record<string, string> = {}, extra = sh.colA?.get(c), w = sh.colW.get(c), st = sh.colS?.get(c);
    a.width = extra?._w && pxOfChars(Number(extra._w)) === (w ?? sh.dw ?? 64) ? extra._w : String(charsOfPx(w ?? sh.dw ?? 64));
    if (st) a.style = String(styles.xf(book.styles.list[st]));
    if (sh.hideC?.has(c)) a.hidden = "1";
    if (w !== undefined && !extra) a.customWidth = "1";
    if (extra) for (const [k, v] of Object.entries(extra)) if (!(k in a) && k[0] !== "_") a[k] = v;
    return a;
  };
  const sorted = [...keys].sort((a, b) => a - b), out: string[] = [];
  for (let i = 0; i < sorted.length;) {
    const c = sorted[i], a = one(c), key = JSON.stringify(a);
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1 && JSON.stringify(one(sorted[j + 1])) === key) j++;
    out.push(tag("col", { min: c + 1, max: sorted[j] + 1, ...a }));
    i = j + 1;
  }
  return `<cols>${out.join("")}</cols>`;
}
function paneXml(sh: Sheet): string {
  const { rows, cols } = sh.freeze;
  if (!rows && !cols) return "";
  const pane = rows && cols ? "bottomRight" : rows ? "bottomLeft" : "topRight";
  return tag("pane", { xSplit: cols || undefined, ySplit: rows || undefined, topLeftCell: a1(rows, cols), activePane: pane, state: "frozen" }) + tag("selection", { pane });
}
/** The sheet's filter as the file wrote it (moved along with the cells, Filter.x), column by column (keptFilterXml). */
function keptFilter(f: Sheet["filter"]): string | undefined {
  if (!f?.x) return undefined;
  const el = parse(f.x), q = parseRect((el.a.ref ?? "").replace(/\$/g, ""));
  return q ? keptFilterXml(f.x, el, q, f.range, f.cols, (c) => c) : undefined;
}
function filterXml(sh: Sheet): string {
  const f = sh.filter;
  if (!f) return "";
  const cols = Object.entries(f.cols).map(([c, rule]) => [Number(c) - f.range.c1, rule] as const).filter(([k]) => k >= 0 && k <= f.range.c2 - f.range.c1).sort((x, y) => x[0] - y[0]);
  const body = cols.map(([k, rule]) => { const x = ruleXml(rule); return x ? tag("filterColumn", { colId: k }, x) : ""; }).join("");
  return tag("autoFilter", { ref: rectA1(f.range) }, body);
}
const SHEET_ORDER = ["sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr", "sheetProtection", "protectedRanges", "scenarios", "autoFilter", "sortState", "dataConsolidate", "customSheetViews", "mergeCells", "phoneticPr", "conditionalFormatting", "dataValidations", "hyperlinks", "printOptions", "pageMargins", "pageSetup", "headerFooter", "rowBreaks", "colBreaks", "customProperties", "cellWatches", "ignoredErrors", "smartTags", "drawing", "legacyDrawing", "legacyDrawingHF", "drawingHF", "picture", "oleObjects", "controls", "webPublishItems", "tableParts", "extLst"];
const WB_ORDER = ["fileVersion", "fileSharing", "workbookPr", "workbookProtection", "bookViews", "sheets", "functionGroups", "externalReferences", "definedNames", "calcPr", "oleSize", "customWorkbookViews", "pivotCaches", "smartTagPr", "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst"];
// ── One worksheet ────────────────────────────────────────
function worksheet(book: Book, sh: Sheet, styles: StyleWriter, sst: Strings, rp: Replay, selected: boolean, legacy?: string | null, draw?: string | null, tparts?: string | null, links?: string | null, dynCm: string | null = null): string {
  const src = book.pkg?.sheets.get(sh.id), was = book.pkg?.loaded.get(sh.id);
  const { xml: data, dim } = sheetData(book, headersFixed(sh), styles, sst, dynCm); // a table's header cells always say its column names
  // (what's kept as the file wrote it is fitted to this sheet's root: its own, or one written from nothing)
  const cf = cfXml(sh.cf ?? [], styles, book.pkg?.styles ?? null, book.pkg?.theme ?? OFFICE_THEME, src?.root.m), dv = dvXml(sh.dv ?? [], sh, src?.root.m);
  const made: Record<string, string | null> = {
    dimension: tag("dimension", { ref: dim }), cols: colsXml(book, sh, styles) || null, sheetData: data,
    mergeCells: sh.merges.length ? tag("mergeCells", { count: sh.merges.length }, sh.merges.map((m) => tag("mergeCell", { ref: rectA1(m) })).join("")) : null,
    conditionalFormatting: cf.base || null, dataValidations: dv.base || null,
  };
  if (legacy !== undefined) made.legacyDrawing = legacy ? `<legacyDrawing r:id="${legacy}"/>` : null;
  if (draw !== undefined) made.drawing = draw ? `<drawing r:id="${draw}"/>` : null;
  if (tparts !== undefined) made.tableParts = tparts;
  if (links !== undefined) made.hyperlinks = links;
  // page setup: the file's own elements patched with what the editor changed (a new sheet: Excel's defaults)
  if (!src ? !!sh.print : was?.print !== sh.print) {
    const el = (n: string) => kid(src?.root, n);
    made.pageMargins = pageMarginsXml(sh.print, el("pageMargins"), src?.src);
    made.pageSetup = pageSetupXml(sh.print, el("pageSetup"), src?.src);
    made.printOptions = printOptionsXml(sh.print, el("printOptions"), src?.src);
    made.headerFooter = headerFooterXml(sh.print, src?.src, el("headerFooter"));
    made.sheetPr = sheetPrXml(sh.print, src?.src, el("sheetPr"));
    made.rowBreaks = breaksXml(sh.print, "row", el("rowBreaks"), src?.src);
    made.colBreaks = breaksXml(sh.print, "col", el("colBreaks"), src?.src);
  }
  // the extension list: newer Excel's colour rules and validation are ours to write, every other extension is carried through
  const exts = kids(kid(src?.root, "extLst"), "ext"), mine: Record<string, string | null> = { [CF_EXT]: cf.ext, [DV_EXT]: dv.ext };
  // sparklines made here go into the file's own sparkline extension (its groups kept as written), or a new one
  const sparks = madeGroupsXml(sh.spark, (f) => toExcel(f), (r, c) => colName(c) + (r + 1));
  let sparkPlaced = !sparks;
  if (exts.length || cf.ext || dv.ext || sparks) {
    let body = "";
    const placed = new Set<string>();
    for (const e of exts) {
      if (e.a.uri in mine) { if (mine[e.a.uri] && !placed.has(e.a.uri)) body += mine[e.a.uri]; placed.add(e.a.uri); continue; }
      let x = carried(src!.src, e, sh.id, rp);
      if (!sparkPlaced && e.a.uri === SPARK_EXT) {
        // into the file's own group list, found by namespace (its prefixes declared where they mean something else)
        const xe = parseOne(x, e.m), groups = kid(xe, "x14:sparklineGroups");
        if (groups) { x = edit(x, xe, (el) => (el === groups ? { append: declareUsed(sparks, groups.m, { x14: XNS.x14[0], xm: XNS.xm[0] }) } : undefined)); sparkPlaced = true; }
      }
      body += x;
    }
    for (const [uri, x] of Object.entries(mine)) if (x && !placed.has(uri)) body = x + body;
    if (!sparkPlaced) body += sparkExt(sparks);
    made.extLst = body ? `<extLst>${body}</extLst>` : null;
  }
  // the filter: the file's own XML (moved along with the rows and columns) while its rules still read the same, since it
  // may hold criteria the editor can't show; else ours
  made.autoFilter = keptFilter(sh.filter) ?? (filterXml(sh) || null);
  if (!src) {
    made.sheetViews = `<sheetViews>${tag("sheetView", { tabSelected: selected || undefined, workbookViewId: 0 }, paneXml(sh))}</sheetViews>`;
    made.sheetFormatPr = tag("sheetFormatPr", { defaultColWidth: charsOfPx(sh.dw ?? COL_W), defaultRowHeight: ptOfPx(sh.dh ?? ROW_H), customHeight: (sh.dh ?? ROW_H) !== 20 || undefined });
    made.pageMargins ??= '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>';
    const root = parse(`<worksheet xmlns="${NS}" xmlns:r="${NS_R}"></worksheet>`);
    return XML_HEAD + assemble(`<worksheet xmlns="${NS}" xmlns:r="${NS_R}"></worksheet>`, root, SHEET_ORDER, made);
  }
  const views = kid(src.root, "sheetViews"), view = kid(views, "sheetView");
  const freezeSame = was && was.freeze.rows === sh.freeze.rows && was.freeze.cols === sh.freeze.cols;
  if (views && view && (!freezeSame || xbool(view.a.tabSelected) !== selected || rp.active)) {
    // the sheet's own view, patched (patchEl): which tab is selected, and the panes and selection when they changed
    const first = patchEl(src.src, view, { tabSelected: selected ? "1" : undefined }, freezeSame
      ? { mine: (k) => local(k.n) === "selection" && rp.active, body: "" }
      : { mine: (k) => ["pane", "selection"].includes(local(k.n)), body: paneXml(sh), before: () => true });
    made.sheetViews = `${src.src.slice(views.s, views.i)}${first}${views.k.slice(1).map((k) => raw(src.src, k)).join("")}</${views.n}>`;
  }
  return XML_HEAD + assemble(src.src, src.root, SHEET_ORDER, made, (el) => carried(src.src, el, sh.id, rp));
}

// ── Parts that hang off a sheet, moved to match the edit log ──
const whole = (src: string, root: El, body: string) => src.slice(0, root.s) + body + src.slice(root.e);
function splice(src: string, edits: [number, number, string][]): string {
  let out = src;
  for (const [s, e, t] of edits.sort((x, y) => y[0] - x[0])) out = out.slice(0, s) + t + out.slice(e);
  return out;
}
/** A sheet's drawing (anchors), notes, threaded comments, tables and pivot tables, moved with inserted or deleted rows and columns. */
function sheetParts(files: Files, out: Files, sheetPath: string, home: number, rp: Replay, notesDone: boolean, drawingDone: boolean) {
  for (const rel of readRels(files, sheetPath)) {
    if (rel.external || (notesDone && /^(comments|threadedComment|vmlDrawing)$/.test(relKind(rel.type))) || (drawingDone && /^(drawing|pivotTable)$/.test(relKind(rel.type)))) continue;
    const kind = relKind(rel.type), src = text(files, rel.target);
    if (!src || !/^(drawing|comments|threadedComment|pivotTable|vmlDrawing)$/.test(kind)) continue; // tables are the editor's own (tableParts)
    let next = src;
    if (kind === "vmlDrawing") {
      // each box's cell (its client data's Row and Column), found by namespace through the scanner
      const root = parse(src), to = new Map<El, string>();
      for (const cd of all(root, "vx:ClientData")) {
        const row = kid(cd, "vx:Row"), col = kid(cd, "vx:Column"), r = row ? xmlTrim(row.t) : undefined, c = col ? xmlTrim(col.t) : undefined;
        if (!row || !col || !r || !c || !/^\d+$/.test(r) || !/^\d+$/.test(c)) continue;
        const q = rp.rect({ r1: Number(r), c1: Number(c), r2: Number(r), c2: Number(c) }, home);
        if (q && q.r1 !== Number(r)) to.set(row, String(q.r1));
        if (q && q.c1 !== Number(c)) to.set(col, String(q.c1));
      }
      if (to.size) next = editPart(src, root, (el) => (to.has(el) ? { text: to.get(el)! } : undefined));
    } else {
      const root = parse(src);
      if (kind === "drawing") {
        // each anchor as its editAs says (drawing.ts shiftAnchor): twoCell corners follow their cells, oneCell moves its
        // far corner as far as its first, absolute (and an absoluteAnchor) stays
        const edits: [number, number, string][] = [];
        const placeOf = (r: number, c: number) => rp.rect({ r1: r, c1: c, r2: r, c2: c }, home) ?? (() => { const top = rp.rect({ r1: Math.max(0, r - 1), c1: Math.max(0, c - 1), r2: Math.max(0, r - 1), c2: Math.max(0, c - 1) }, home); return top ? { r1: top.r1 + 1, c1: top.c1 + 1 } : null; })();
        for (const anchor of root.k) {
          const ln = local(anchor.n);
          if (ln === "absoluteAnchor" || anchor.a.editAs === "absolute") continue;
          const from = kid(anchor, "xdr:from"), to = kid(anchor, "xdr:to");
          const at = (end: El | undefined) => { const col = kid(end, "col"), row = kid(end, "row"); return col && row ? { col, row, r: Number(row.t), c: Number(col.t) } : null; };
          const f = at(from), t = at(to), fq = f ? placeOf(f.r, f.c) : null;
          if (f && fq) { if (fq.r1 !== f.r) edits.push([f.row.i, f.row.j, String(fq.r1)]); if (fq.c1 !== f.c) edits.push([f.col.i, f.col.j, String(fq.c1)]); }
          if (!t) continue;
          const tq = anchor.a.editAs === "oneCell" ? (f && fq ? { r1: t.r + fq.r1 - f.r, c1: t.c + fq.c1 - f.c } : null) : placeOf(t.r, t.c);
          if (tq) { if (tq.r1 !== t.r) edits.push([t.row.i, t.row.j, String(tq.r1)]); if (tq.c1 !== t.c) edits.push([t.col.i, t.col.j, String(tq.c1)]); }
        }
        next = splice(src, edits);
      } else {
        next = whole(src, root, edit(src, root, (el) => {
          // the comments, threaded comments and pivot table parts' own elements (by namespace, whatever their prefix)
          const ln = XNS.x.includes(el.u) || XNS.tc.includes(el.u) ? local(el.n) : "";
          if ((ln === "comment" || ln === "threadedComment") && el.a.ref) { const s = rp.sqref(el.a.ref, home); return s ? { set: { ref: s } } : { drop: true }; }
          if (["table", "autoFilter", "location", "sortState", "sortCondition"].includes(ln) && el.a.ref) { const s = rp.sqref(el.a.ref, home); return s ? { set: { ref: s } } : undefined; }
          if (ln === "calculatedColumnFormula" && el.t) return { text: rp.formula(el.t, home) };
          return undefined;
        }));
      }
    }
    if (next !== src) out[rel.target] = strToU8(next);
  }
}
/** A sheet's notes and threads written again: the comments part, the threaded comments part and the VML drawing (its
 *  other shapes kept), with the sheet's relationships brought in line. Returns the drawing's relationship id (null: none). */
function noteParts(book: Book, sh: Sheet, path: string, out: Files, ct: Map<string, string>, freeBlock: () => number): string | null {
  const src = book.pkg?.sheets.get(sh.id), relsP = relsPath(path);
  let rels: Rel[] = out[relsP] ? readRels(out, path) : [];
  const notes = sh.notes ?? [], threads = sh.threads ?? [];
  const legacy = src ? attrOf(kid(src.root, "legacyDrawing"), "r:id") : undefined;
  const find = (k: string, id?: string) => rels.find((r) => (id ? r.id === id : relKind(r.type) === k) && !r.external);
  const free = (dir: string, stem: string, ext: string) => { for (let n = 1; ; n++) { const p = `${dir}${stem}${n}.${ext}`; if (!out[p] && !ct.has(p)) return p; } };
  const place = (kind: string, type: string, xml: string | null, dir: string, stem: string, ext: string, ctype: string | null, existing?: Rel) => {
    const rel = existing ?? find(kind);
    if (xml === null) { if (rel) rels = rels.filter((r) => r !== rel); return null; }
    const target = rel?.target ?? free(dir, stem, ext);
    out[target] = strToU8(ext === "vml" ? xml : XML_HEAD + xml);
    if (ctype) ct.set(target, ctype);
    if (rel) return rel.id;
    const id = freeId(rels);
    rels = [...rels, { id, type, target }];
    return id;
  };
  const commentsRel = find("comments");
  place("comments", REL("comments"), commentsXml(notes, threads, commentsRel ? text(out, commentsRel.target) : null), "xl/", "comments", "xml", CT.comments);
  const threadsRel = find("threadedComment");
  place("threadedComment", REL_THREAD, threadsXml(threads, threadsRel ? text(out, threadsRel.target) : null), "xl/threadedComments/", "threadedComment", "xml", CT.threads);
  const vmlRel = find("vmlDrawing", legacy) ?? find("vmlDrawing"), old = vmlRel ? text(out, vmlRel.target) : null;
  const vml = place("vmlDrawing", REL("vmlDrawing"), vmlXml(old, notes, threads, vmlBlock(old) || freeBlock()), "xl/drawings/", "vmlDrawing", "vml", null, vmlRel);
  if (rels.length) out[relsP] = strToU8(relsXml(rels, path)); else delete out[relsP];
  return vml;
}
/** A sheet's drawing written again: each chart (kept with its formulas brought up to date, or made anew when it was
 *  changed or added here), picture and shape in its anchor, with the drawing's and the sheet's relationships brought in
 *  line. Returns the drawing's relationship id on the sheet (null: the sheet has no drawing any more). */
function drawingParts(book: Book, sh: Sheet, sheetPath: string, out: Files, ct: Map<string, string>, theme: string[], si: number): string | null {
  const d = sh.drawing, items = d?.items ?? [];
  const sheetRelsP = relsPath(sheetPath);
  let sheetRels: Rel[] = out[sheetRelsP] ? readRels(out, sheetPath) : [];
  const old = sheetRels.find((r) => relKind(r.type) === "drawing" && r.target === d?.path) ?? (d?.path ? undefined : undefined);
  if (!items.length) {
    if (old) { sheetRels = sheetRels.filter((r) => r !== old); if (sheetRels.length) out[sheetRelsP] = strToU8(relsXml(sheetRels, sheetPath)); else delete out[sheetRelsP]; }
    return null;
  }
  const free = (stem: string) => { for (let n = 1; ; n++) { const p = `${stem}${n}.xml`; if (!out[p] && !ct.has(p)) return p; } };
  const path = d?.path ?? free("xl/drawings/drawing");
  let rels: Rel[] = out[relsPath(path)] ? readRels(out, path) : [];
  const src = d?.path ? text(out, d.path) : null, root = src ? parse(src) : null;
  // what the drawing's own prefixes mean where the anchors go (the file's root, or the one written here), so a new
  // anchor declares any of its prefixes the file binds to something else
  const scope = root?.m ?? parse(DRAWING_HEAD + "</xdr:wsDr>").m, made = (xml: string) => declareUsed(xml, scope, DRAWING_NS);
  const idOf = (x: Item) => (x.raw ? Math.max(0, ...all(parseOne(x.raw, x.m), "xdr:cNvPr").map((c) => Number(c.a.id) || 0)) : 0);
  let nextId = Math.max(1, ...items.map(idOf)) + 1;
  const body = items.map((it: Item) => {
    if (it.k === "chart") {
      const ch = it.chart, fresh = !ch.src || ch.dirty, cpath = ch.src?.path ?? free("xl/charts/chart");
      out[cpath] = strToU8(fresh ? XML_HEAD + chartXml(book, ch, theme, si) : keptXml(ch)); // a kept part keeps its own first line
      if (!ch.src) ct.set(cpath, CT.chart);
      let rid = it.rid && rels.some((r) => r.id === it.rid) ? it.rid : rels.find((r) => r.target === cpath)?.id;
      if (!rid) { rid = freeId(rels); rels = [...rels, { id: rid, type: REL("chart"), target: cpath }]; }
      if (it.raw) return patchAnchor(it.raw, it.anchor, it.m, (el) => { const k = local(el.n) === "chart" && XNS.c.includes(el.u) ? attrKey(el, "r:id") : undefined; return k ? { set: { [k]: rid } } : undefined; });
      const id = nextId++;
      return made(anchorXml(it.anchor, `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="${escAttr(it.name ?? `Chart ${id - 1}`)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${NS_R}" r:id="${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame>`));
    }
    if (it.k === "pic") {
      let rid = it.rid && rels.some((r) => r.id === it.rid) ? it.rid : undefined;
      if (!rid) {
        const ext = it.pic.path.slice(it.pic.path.lastIndexOf(".") + 1).toLowerCase();
        let target = it.pic.path;
        if (it.pic.data) { for (let n = 1; ; n++) { const p = `xl/media/image${n}.${ext}`; if (!out[p]) { target = p; break; } } out[target] = it.pic.data; }
        rid = freeId(rels); rels = [...rels, { id: rid, type: REL("image"), target }];
      }
      if (it.raw) return patchAnchor(it.raw, it.anchor, it.m);
      const id = nextId++, cx = it.pic.cx ?? 0, cy = it.pic.cy ?? 0;
      return made(anchorXml(it.anchor, `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="${escAttr(it.pic.name ?? `Picture ${id - 1}`)}"${it.pic.descr ? ` descr="${escAttr(it.pic.descr)}"` : ""}/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="${NS_R}" r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>`));
    }
    return patchAnchor(it.raw, it.anchor, it.m);
  }).join("");
  // relationships nothing points at any more (a deleted chart or picture) go, so their parts go too
  const head = root ? src!.slice(root.s, root.i) : DRAWING_HEAD;
  // relationships nothing points at any more (a deleted chart or picture) go, so their parts go too: every
  // relationship id the drawing holds, read by namespace through the scanner
  const used = relIds(parse(`${head}${body}</${root?.n ?? "xdr:wsDr"}>`));
  rels = rels.filter((r) => used.has(r.id));
  out[path] = strToU8(`${XML_HEAD}${head}${body}</${root?.n ?? "xdr:wsDr"}>`);
  if (rels.length) out[relsPath(path)] = strToU8(relsXml(rels, path)); else delete out[relsPath(path)];
  if (!d?.path) ct.set(path, CT.drawing);
  const have = sheetRels.find((r) => relKind(r.type) === "drawing" && r.target === path);
  if (have) return have.id;
  const id = freeId(sheetRels);
  sheetRels = [...sheetRels, { id, type: REL("drawing"), target: path }];
  out[sheetRelsP] = strToU8(relsXml(sheetRels, sheetPath));
  return id;
}
/** A sheet's Excel tables written from the editor's model: each part patched from the one it came from (or new), the
 *  sheet's relationships brought in line (a deleted table's goes, so its part goes too). Returns the sheet's
 *  <tableParts> element (null: no tables). */
function tableParts(book: Book, sh: Sheet, sheetPath: string, out: Files, ct: Map<string, string>): string | null {
  const relsP = relsPath(sheetPath), files = book.pkg?.files ?? {};
  const live = new Set((sh.tables ?? []).map((t) => t.path).filter((p): p is string => !!p));
  let rels: Rel[] = (out[relsP] ? readRels(out, sheetPath) : []).filter((r) => relKind(r.type) !== "table" || live.has(r.target));
  const ids: string[] = [];
  for (const t of sh.tables ?? []) {
    let path = t.path;
    if (!path) { for (let n = 1; ; n++) { const p = `xl/tables/table${n}.xml`; if (!out[p] && !ct.has(p)) { path = p; break; } } ct.set(path!, TABLE_CT); }
    const src = t.path ? text(files, t.path) : null, head = src ? src.slice(0, parse(src).s) : ""; // the part's own first line (all before its root)
    out[path!] = strToU8((head.startsWith("<?xml") ? head : XML_HEAD) + tableXml(t, src));
    let rel = rels.find((r) => relKind(r.type) === "table" && r.target === path);
    if (!rel) { rel = { id: freeId(rels), type: REL("table"), target: path! }; rels = [...rels, rel]; }
    ids.push(rel.id);
  }
  if (rels.length) out[relsP] = strToU8(relsXml(rels, sheetPath)); else delete out[relsP];
  return ids.length ? tag("tableParts", { count: ids.length }, ids.map((id) => tag("tablePart", { "r:id": id })).join("")) : null;
}
/** A sheet's links written from the editor's model: the <hyperlinks> element, and an outside address's relationship
 *  (the one it had, else a new one; one no link uses any more goes). */
function linkParts(sh: Sheet, sheetPath: string, out: Files): string | null {
  const relsP = relsPath(sheetPath), urls = new Set((sh.links ?? []).map((l) => l.url).filter((u): u is string => !!u));
  let rels: Rel[] = (out[relsP] ? readRels(out, sheetPath) : []).filter((r) => r.type !== REL_LINK || urls.has(r.target));
  const rid = (url: string) => { let r = rels.find((x) => x.type === REL_LINK && x.target === url); if (!r) { r = { id: freeId(rels), type: REL_LINK, target: url, external: true }; rels = [...rels, r]; } return r.id; };
  const xml = linksXml(sh.links ?? [], rectA1, rid);
  if (rels.length) out[relsP] = strToU8(relsXml(rels, sheetPath)); else delete out[relsP];
  return xml;
}
// ── Dynamic arrays' metadata ([MS-XLSX]: the XLDAPR type and its dynamicArrayProperties), as Excel for Mac writes it ──
const META_CT = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml";
const DA = '<metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/>';
const DA_BK = '<bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk>';
/** The cm number that marks a dynamic array: the workbook's own when it has one, else a block added to its metadata
 *  part (a new part when it has none). */
function dynamicMetadata(out: Files, wbPath: string, wbRels: Rel[], ct: Map<string, string>): string {
  const rel = wbRels.find((r) => relKind(r.type) === "sheetMetadata"), path = rel?.target ?? "xl/metadata.xml", src = rel ? text(out, path) : null;
  const have = dynamicCms(src);
  if (have.size) return [...have].sort((a, b) => Number(a) - Number(b))[0];
  if (!src) {
    out[path] = strToU8(`${XML_HEAD}<metadata xmlns="${NS}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1">${DA}</metadataTypes><futureMetadata name="XLDAPR" count="1">${DA_BK}</futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>`);
    if (!rel) wbRels.push({ id: freeId(wbRels), type: REL("sheetMetadata"), target: path });
    ct.set(path, META_CT);
    return "1";
  }
  // the file's own metadata (pictures in cells, say) with the dynamic-array type, its block and a cell block added,
  // each where the schema puts it: metadataTypes, futureMetadata…, cellMetadata, valueMetadata, extLst
  const root = parse(src), kidsOf = (n: string) => root.k.filter((k) => local(k.n) === n);
  const types = kids(kid(root, "metadataTypes"), "metadataType").length, cellBlock = kid(root, "cellMetadata"), cells = kids(cellBlock, "bk").length;
  const edits: [number, number, string][] = [];
  // what's put in: plain names in the part's own namespace (declared on each piece if the file prefixes it), xda
  // declared where the file doesn't bind it
  const wrap = nsWrap(root), put = (x: string) => wrap(declareUsed(x, root.m, { xda: "http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray" }));
  const at = (names: string[]) => root.k.find((k) => names.includes(local(k.n)))?.s ?? root.j; // before the first of these, else at the end
  const mt = kid(root, "metadataTypes");
  if (mt) { edits.push([mt.s, mt.i, tag(mt.n, { ...mt.a, count: types + 1 }).slice(0, -2) + ">"]); edits.push([mt.j, mt.j, put(DA)]); }
  else edits.push([at(["metadataStrings", "mdxMetadata", "futureMetadata", "cellMetadata", "valueMetadata", "extLst"]), 0, put(`<metadataTypes count="1">${DA}</metadataTypes>`)]);
  const futures = kidsOf("futureMetadata"), afterFutures = futures.length ? futures[futures.length - 1].e : at(["cellMetadata", "valueMetadata", "extLst"]);
  edits.push([afterFutures, 0, put(`<futureMetadata name="XLDAPR" count="1">${DA_BK}</futureMetadata>`)]);
  const bk = `<bk><rc t="${types + 1}" v="0"/></bk>`;
  if (cellBlock) { edits.push([cellBlock.s, cellBlock.i, tag(cellBlock.n, { ...cellBlock.a, count: cells + 1 }).slice(0, -2) + ">"]); edits.push([cellBlock.j, cellBlock.j, put(bk)]); }
  else edits.push([at(["valueMetadata", "extLst"]), 0, put(`<cellMetadata count="1">${bk}</cellMetadata>`)]);
  let next = src;
  // from the back, and at one spot the later edit first, so what was pushed first ends up first
  for (const [s, e, t] of edits.map((x, i) => [...x, i] as const).sort((x, y) => y[0] - x[0] || y[3] - x[3])) next = next.slice(0, s) + t + next.slice(e || s);
  out[path] = strToU8(next);
  return String(cells + 1);
}
/** Charts and pivot caches read cells by sheet name: their references follow every insert, delete and rename. */
function bookParts(files: Files, out: Files, rp: Replay, modeled: Set<string>) {
  for (const p of Object.keys(files)) {
    if (/^xl\/charts\/chart\w*\.xml$/i.test(p) && !modeled.has(p)) {
      const src = text(files, p)!;
      // every formula in the chart (c:f, by namespace), through the formula mover
      const root = parse(src), next = editPart(src, root, (el) => (local(el.n) === "f" && XNS.c.includes(el.u) && !el.k.length ? { text: rp.formula(el.t, 0) } : undefined));
      if (next !== src) out[p] = strToU8(next);
    } else if (/^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/i.test(p)) {
      const src = text(files, p)!, root = parse(src);
      const next = whole(src, root, edit(src, root, (el) => {
        if (local(el.n) !== "worksheetSource" || !el.a.sheet) return undefined;
        const sid = rp.sheetOf(el.a.sheet), set: Record<string, string | undefined> = {};
        if (sid !== undefined) { const now = rp.nameNow(sid); if (now && now !== el.a.sheet) set.sheet = now; if (el.a.ref) { const s = rp.sqref(el.a.ref, sid); if (s && s !== el.a.ref) set.ref = s; } }
        return Object.keys(set).length ? { set } : undefined;
      }));
      if (next !== src) out[p] = strToU8(next);
    }
  }
}

// ── The workbook ─────────────────────────────────────────
const TEMPLATE: Files = {
  "[Content_Types].xml": strToU8(`${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT.wb}"/><Override PartName="/docProps/core.xml" ContentType="${CT.core}"/><Override PartName="/docProps/app.xml" ContentType="${CT.app}"/></Types>`),
  "_rels/.rels": strToU8(`${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL("officeDocument")}" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL("extended-properties")}" Target="docProps/app.xml"/></Relationships>`),
  "xl/workbook.xml": strToU8(`${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${NS_R}"><workbookPr/><bookViews><workbookView/></bookViews><sheets/><calcPr calcId="191029"/></workbook>`),
  "xl/_rels/workbook.xml.rels": strToU8(`${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`),
};
const relsXml = (rels: Rel[], from: string) => `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.map((r) => tag("Relationship", { Id: r.id, Type: r.type, Target: r.external ? r.target : relative(from, r.target), TargetMode: r.external ? "External" : undefined })).join("")}</Relationships>`;
function relative(from: string, to: string): string {
  const a = from.split("/").slice(0, -1), b = to.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}
const freeId = (rels: Rel[]) => { let n = rels.length + 1; const ids = new Set(rels.map((r) => r.id)); while (ids.has(`rId${n}`)) n++; return `rId${n}`; };

/** The workbook as .xlsx bytes. `app` is who it's from (docProps: lastModifiedBy; the creator too on a new file).
 *  `level`: how hard the zip squeezes the parts (0 stores them: the edit-sequence test, where only what they say counts). */
export function writePackage(book: Book, app: string, level: 0 | 6 = 6): Uint8Array {
  const pkg = book.pkg, base: Files = pkg ? pkg.files : TEMPLATE, out: Files = { ...base };
  const theme = pkg?.theme ?? OFFICE_THEME, rp = replayer(book);
  const styles = new StyleWriter(pkg?.styles ?? null, theme), sst = stringTable(pkg);
  const wbPath = pkg?.wb.path ?? "xl/workbook.xml", wbSrc = pkg?.wb.src ?? text(TEMPLATE, wbPath)!, wbRoot = pkg?.wb.root ?? parse(wbSrc);
  // the sheets' relationships are made again below, and so are the chart sheets' (placeOthers puts each back with its
  // entry): kept here as well, a chart sheet's would be written twice
  const otherRids = new Set((pkg?.others ?? []).map((o) => o.entry["r:id"]).filter(Boolean));
  let wbRels: Rel[] = (pkg?.wb.rels ?? []).filter((r) => !["calcChain", "worksheet"].includes(relKind(r.type)) && !otherRids.has(r.id));
  const kept = new Set<string>();
  const ctAdd = new Map<string, string>();

  // the sheets, in order, with the chart sheets and the like back where they were
  const visible = book.sheets.findIndex((s) => !s.state);
  const oldActive = Number(kid(kid(wbRoot, "bookViews"), "workbookView")?.a.activeTab ?? 0);
  // the active tab, found by its place among all the file's sheets (chart sheets too): a worksheet still there and
  // shown, a chart sheet (no worksheet selected then: its own sheet view says it's the one), else the first shown
  const oldEntry = kids(kid(wbRoot, "sheets"), "sheet")[oldActive], oldId = oldEntry?.a.sheetId;
  const activeOther = oldId !== undefined && (pkg?.others ?? []).some((o) => o.entry.sheetId === oldId) ? oldId : undefined;
  const activeId = activeOther !== undefined ? -1 : (() => { const was = pkg ? [...pkg.sheets.entries()].find(([, x]) => x.entry.sheetId === oldId)?.[0] : undefined; const i = book.sheets.findIndex((s) => s.id === was && !s.state); return book.sheets[i >= 0 ? i : Math.max(0, visible)].id; })();
  const entries: string[] = [];
  const index = new Map<number, number>(); // sheet id → its place in <sheets>
  let nextSheetId = Math.max(0, ...[...(pkg?.sheets.values() ?? [])].map((s) => Number(s.entry.sheetId) || 0), ...(pkg?.others ?? []).map((o) => Number(o.entry.sheetId) || 0)) + 1;
  const used = new Set(Object.keys(base)), modeledCharts = new Set<string>();
  // VML drawings number their shapes in blocks of 1,024 (o:idmap): a new drawing takes a block no other one uses
  const blocks = new Set(Object.keys(base).filter((p) => /\.vml$/i.test(p)).map((p) => vmlBlock(text(base, p))));
  const freeBlock = () => { let k = 1; while (blocks.has(k)) k++; blocks.add(k); return k; };
  const others = pkg?.others ?? [];
  // dynamic arrays need the workbook's cell metadata to say so: the file's own block for them, or one added
  const spilling = book.sheets.some((sh) => { let any = false; eachCell(sh, (r, c, cell) => { if (!any && writesDynamic(book, sh, r, c, cell)) any = true; }); return any; });
  const dynCm = spilling ? dynamicMetadata(out, wbPath, wbRels, ctAdd) : null;
  const otherAt = new Map<string, number>(); // a chart sheet's (and the like) sheetId → its place in <sheets>
  const placeOthers = (after: number | null) => { for (const o of others) if (o.after === after || (after === null && o.after !== null && !book.sheets.some((s) => s.id === o.after))) { if (o.entry.sheetId) otherAt.set(o.entry.sheetId, entries.length); entries.push(tag("sheet", o.entry)); const rid = o.entry["r:id"]; const r = pkg!.wb.rels.find((x) => x.id === rid); if (r) wbRels.push(r); } };
  placeOthers(null);
  for (const sh of book.sheets) {
    const src = pkg?.sheets.get(sh.id), selected = sh.id === activeId;
    let path = src?.path, rid = src?.entry["r:id"];
    if (!path) { for (let n = 1; ; n++) if (!used.has(`xl/worksheets/sheet${n}.xml`)) { path = `xl/worksheets/sheet${n}.xml`; break; } used.add(path); ctAdd.set(path, CT.ws); }
    if (!rid || wbRels.some((r) => r.id === rid)) rid = freeId(wbRels);
    wbRels.push({ id: rid, type: REL("worksheet"), target: path });
    index.set(sh.id, entries.length);
    entries.push(tag("sheet", { ...(src?.entry ?? {}), name: sh.name, sheetId: src?.entry.sheetId ?? String(nextSheetId++), state: sh.state, "r:id": rid }));
    const untouched = src && pkg!.loaded.get(sh.id) === sh && !rp.active && xbool(kid(kid(src.root, "sheetViews"), "sheetView")?.a.tabSelected) === selected;
    const was = pkg?.loaded.get(sh.id), notesChanged = !src ? !!(sh.notes || sh.threads) : was?.notes !== sh.notes || was?.threads !== sh.threads;
    const legacy = notesChanged ? noteParts(book, sh, path, out, ctAdd, freeBlock) : undefined;
    const drawingChanged = !src ? !!sh.drawing?.items.length : was?.drawing !== sh.drawing;
    const draw = drawingChanged ? drawingParts(book, sh, path, out, ctAdd, theme, book.sheets.indexOf(sh)) : undefined;
    for (const it of sh.drawing?.items ?? []) if (it.k === "chart" && it.chart.src) modeledCharts.add(it.chart.src.path);
    const tablesChanged = !src ? !!sh.tables?.length : was?.tables !== sh.tables;
    const tparts = tablesChanged ? tableParts(book, sh, path, out, ctAdd) : undefined;
    const linksChanged = !src ? !!sh.links?.length : was?.links !== sh.links;
    const hl = linksChanged ? linkParts(sh, path, out) : undefined;
    if (!untouched || notesChanged || drawingChanged || tablesChanged || linksChanged) out[path] = strToU8(worksheet(book, sh, styles, sst, rp, selected, legacy, draw, tparts, hl, dynCm));
    if (src && rp.active) sheetParts(base, out, src.path, sh.id, rp, notesChanged, true);
    kept.add(path);
    placeOthers(sh.id);
  }
  if (rp.active) bookParts(base, out, rp, modeledCharts);
  // pivot tables: each sits where the editor says (it moves with rows and a refresh can grow it), and one whose source
  // sheet changed is marked to be worked out again when Excel opens the file
  const changedNames = new Set(book.sheets.filter((s) => pkg?.loaded.get(s.id) !== s).map((s) => s.name.toLowerCase()));
  for (const sh of book.sheets) for (const pv of sh.pivots ?? []) {
    const src = text(out, pv.path);
    if (!src) continue;
    const proot = parse(src), loc = kid(proot, "location");
    const next = loc && loc.a.ref !== rectA1(pv.at) ? editPart(src, proot, (el) => (el === loc ? { set: { ref: rectA1(pv.at) } } : undefined)) : src;
    if (next !== src) out[pv.path] = strToU8(next);
    const cachePath = readRels(out, pv.path).find((r) => relKind(r.type) === "pivotCacheDefinition")?.target;
    let cache = cachePath ? text(out, cachePath) : null;
    // where it reads is the model's (a cut to another sheet moves it there, a rename renames it): written from it
    let croot = cache ? parse(cache) : null;
    const ws = croot ? kid(kid(croot, "cacheSource"), "worksheetSource") : undefined;
    if (cache && croot && cachePath && ws && pv.src && ws.a.sheet !== undefined && (ws.a.sheet !== pv.src.sheet || (ws.a.ref ?? "") !== pv.src.ref)) {
      cache = editPart(cache, croot, (el) => (el === ws ? { set: { sheet: pv.src!.sheet, ref: pv.src!.ref } } : undefined));
      out[cachePath] = strToU8(cache);
      croot = parse(cache);
    }
    // one that reads a table or a name by its name: that name as it is now (a renamed table, a renamed name)
    if (cache && croot && cachePath && ws && pv.srcName && ws.a.name !== undefined && ws.a.name !== pv.srcName) {
      cache = editPart(cache, croot, (el) => (el === ws ? { set: { name: pv.srcName } } : undefined));
      out[cachePath] = strToU8(cache);
      croot = parse(cache);
    }
    if (cache && croot && cachePath && pv.src && changedNames.has(pv.src.sheet.toLowerCase()) && !xbool(croot.a.refreshOnLoad)) {
      out[cachePath] = strToU8(editPart(cache, croot, (el) => (el === croot ? { set: { refreshOnLoad: "1" } } : undefined)));
    }
  }

  // the people who wrote threaded comments (the OS joins the list when it first comments)
  if (book.people !== pkg?.people && book.people?.length) {
    const r = wbRels.find((x) => x.type === REL_PERSON), p = r?.target ?? "xl/persons/person.xml";
    out[p] = strToU8(XML_HEAD + peopleXml(book.people));
    if (!r) { wbRels.push({ id: freeId(wbRels), type: REL_PERSON, target: p }); ctAdd.set(p, CT.person); }
  }

  // defined names, with the filter's own (Excel keeps one per filtered sheet)
  const names: Name[] = (book.names ?? []).filter((n) => !(/^_xlnm\._FilterDatabase$/i.test(n.name) && n.sid !== undefined));
  for (const sh of book.sheets) if (sh.filter) names.push({ name: "_xlnm._FilterDatabase", ref: `${sheetPrefix(sh.name)}${rectA1(sh.filter.range).replace(/([A-Z]+)(\d+)/g, "$$$1$$$2")}`, sid: sh.id, hidden: 1 });
  // a name nobody changed goes back as the file wrote it (its sheet number following its sheet); a changed or new one is
  // written from what the editor holds; one scoped to a chart sheet goes back as written, following that sheet
  const nameXml = (n: Name) => {
    const at = n.sid !== undefined ? index.get(n.sid) : undefined;
    if (n.x) {
      const el = parse(n.x), hid = xbool(el.a.hidden);
      if (el.a.name === n.name && (el.a.localSheetId !== undefined) === (n.sid !== undefined) && hid === !!n.hidden && fromExcel(xmlTrim(unX(el.t)).replace(/^=/, "")) === n.ref)
        return at === undefined || el.a.localSheetId === String(at) ? n.x : retag(n.x, el, { localSheetId: at });
    }
    const text = esc(toExcel(n.ref)) || "#REF!";
    if (n.x) { const t = retag(n.x, parse(n.x), { name: n.name, localSheetId: at, hidden: n.hidden ? 1 : undefined }), el = parse(t); return el.i === el.j && t[el.e - 2] === "/" ? `${t.slice(0, -2)}>${text}</${el.n}>` : `${t.slice(0, el.i)}${text}${t.slice(el.j)}`; }
    return tag("definedName", { name: n.name, ...(n.a ?? {}), localSheetId: at, hidden: n.hidden ? 1 : undefined }, text);
  };
  const defined = names.filter((n) => n.sid === undefined || index.has(n.sid)).map(nameXml);
  for (const k of pkg?.keptNames ?? []) {
    const at = otherAt.get(k.sheet);
    if (at === undefined) continue;
    // its formula moves like every other (rows and columns in and out, sheets renamed or deleted), through the tokenizer;
    // the element itself stays as the file wrote it
    let xml = k.xml, el = parse(xml);
    if (rp.active) {
      const f0 = fromExcel(xmlTrim(unX(el.t)).replace(/^=/, "")), f1 = rp.formula(f0, -1);
      if (f1 !== f0) { xml = `${xml.slice(el.s, el.i)}${esc(toExcel(f1)) || "#REF!"}</${el.n}>`; el = parse(xml); }
    }
    defined.push(el.a.localSheetId === String(at) ? xml : retag(xml, el, { localSheetId: at }));
  }
  const views = kid(wbRoot, "bookViews"), view = kid(views, "workbookView");
  const calc = kid(wbRoot, "calcPr");
  const made: Record<string, string | null> = {
    sheets: `<sheets>${entries.join("")}</sheets>`,
    definedNames: defined.length ? `<definedNames>${defined.join("")}</definedNames>` : null,
    calcPr: calc ? patchEl(wbSrc, calc, { fullCalcOnLoad: 1 }) : tag("calcPr", { calcId: "191029", fullCalcOnLoad: 1 }), // Excel works everything out again on open
  };
  // the first tab the bar shows: the same sheet as before, wherever it is now (gone, the first)
  const firstId = view?.a.firstSheet !== undefined ? kids(kid(wbRoot, "sheets"), "sheet")[Number(view.a.firstSheet)]?.a.sheetId : undefined;
  const firstNow = firstId === undefined ? undefined : otherAt.get(firstId) ?? index.get(book.sheets.find((s) => pkg?.sheets.get(s.id)?.entry.sheetId === firstId)?.id ?? -1);
  // the workbook's own view, patched (patchEl): its active tab and first tab where those sheets are now
  if (views && view) made.bookViews = `${wbSrc.slice(views.s, views.i)}${patchEl(wbSrc, view, { activeTab: (activeOther !== undefined ? otherAt.get(activeOther) : index.get(activeId)) || undefined, firstSheet: firstNow || undefined })}${views.k.slice(1).map((k) => raw(wbSrc, k)).join("")}</${views.n}>`;
  out[wbPath] = strToU8(XML_HEAD + assemble(wbSrc, wbRoot, WB_ORDER, made));

  // styles and strings
  const stylesRel = wbRels.find((r) => relKind(r.type) === "styles");
  const stylesPath = stylesRel?.target ?? "xl/styles.xml";
  // the file's own styles and strings go back as their bytes when the save added nothing to them (guard c)
  if (!(pkg?.styles && stylesRel && base[stylesPath] && !styles.changed)) out[stylesPath] = strToU8(XML_HEAD + styles.xml());
  if (!stylesRel) { wbRels.push({ id: freeId(wbRels), type: REL("styles"), target: stylesPath }); ctAdd.set(stylesPath, CT.styles); }
  const sstXml = pkg?.sst && base[pkg.sst.path] && !sst.added() ? null : sst.xml();
  if (sstXml) {
    const r = wbRels.find((x) => relKind(x.type) === "sharedStrings"), p = r?.target ?? pkg?.sst?.path ?? "xl/sharedStrings.xml";
    out[p] = strToU8(sstXml);
    if (!r) { wbRels.push({ id: freeId(wbRels), type: REL("sharedStrings"), target: p }); ctAdd.set(p, CT.sst); }
  }
  out[relsPath(wbPath)] = strToU8(relsXml(wbRels, wbPath));

  // who saved it, and when
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const core = text(base, "docProps/core.xml");
  if (core) {
    // the file's own properties: who last saved it and when replaced (found by namespace), each prefix declared where
    // the file binds it to something else
    const root = parse(core), stamp = declareUsed(`<cp:lastModifiedBy>${esc(app)}</cp:lastModifiedBy><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>`, root.m, { cp: XNS.cp[0], dcterms: XNS.dcterms[0], xsi: XNS.xsi[0] });
    out["docProps/core.xml"] = strToU8(editPart(core, root, (el) => (el === root ? { append: stamp } : el !== root && ((local(el.n) === "lastModifiedBy" && XNS.cp.includes(el.u)) || (local(el.n) === "modified" && XNS.dcterms.includes(el.u))) ? { drop: true } : undefined)));
  }
  else out["docProps/core.xml"] = strToU8(`${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>${esc(app)}</dc:creator><cp:lastModifiedBy>${esc(app)}</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`);
  const appXml = text(base, "docProps/app.xml");
  const renamed = !pkg || book.sheets.length !== pkg.sheets.size || book.sheets.some((s) => pkg.names.get(s.id) !== s.name);
  if (!appXml) out["docProps/app.xml"] = strToU8(`${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>${esc(app)}</Application></Properties>`);
  else if (renamed) { const root = parse(appXml); out["docProps/app.xml"] = strToU8(editPart(appXml, root, (el) => (el !== root && XNS.ep.includes(el.u) && ["HeadingPairs", "TitlesOfParts"].includes(local(el.n)) ? { drop: true } : undefined))); }
  if (!pkg) {
    const root = text(TEMPLATE, "_rels/.rels");
    out["_rels/.rels"] = strToU8(root!);
  }

  // what nothing points at any more (a deleted sheet's part, its drawing and notes, the old calculation chain) goes
  const reach = new Set<string>(["[Content_Types].xml"]);
  const walk = (part: string) => {
    const rp2 = relsPath(part);
    if (out[rp2]) reach.add(rp2);
    const list = part === "" ? relsOf(out, "") : relsOf(out, part);
    for (const r of list) if (!r.external && !reach.has(r.target) && out[r.target]) { reach.add(r.target); walk(r.target); }
  };
  walk("");
  for (const p of Object.keys(out)) if (!reach.has(p)) delete out[p];

  // content types: overrides only for the parts that are there
  const ctSrc = text(out, "[Content_Types].xml") ?? text(TEMPLATE, "[Content_Types].xml")!, ctRoot = parse(ctSrc);
  const overridden = kids(ctRoot, "Override").filter((o) => out[(o.a.PartName ?? "").replace(/^\//, "")]);
  const overrides = overridden.map((o) => raw(ctSrc, o)), named = new Set(overridden.map((o) => (o.a.PartName ?? "").replace(/^\//, "")));
  for (const [p, t] of ctAdd) if (out[p] && !named.has(p)) { overrides.push(tag("Override", { PartName: `/${p}`, ContentType: t })); named.add(p); }
  const defaults = kids(ctRoot, "Default").map((d) => raw(ctSrc, d));
  if (Object.keys(out).some((p) => /\.vml$/i.test(p)) && !kids(ctRoot, "Default").some((d) => (d.a.Extension ?? "").toLowerCase() === "vml")) defaults.push(tag("Default", { Extension: "vml", ContentType: CT.vml }));
  // a picture added here needs its kind of file listed (png, jpeg, gif…) unless the package already lists it
  const listed = new Set([...kids(ctRoot, "Default").map((d) => (d.a.Extension ?? "").toLowerCase()), "vml"]);
  for (const p of Object.keys(out)) { const ext = p.slice(p.lastIndexOf(".") + 1).toLowerCase(); if (/^xl\/media\//.test(p) && !listed.has(ext) && !named.has(p)) { listed.add(ext); defaults.push(tag("Default", { Extension: ext, ContentType: ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", webp: "image/webp", tif: "image/tiff", tiff: "image/tiff" } as Record<string, string>)[ext] ?? "application/octet-stream" })); } }
  // the ones made here in the part's own namespace (declared on each if the file prefixes it: <s:Types>); the file's
  // own as written
  const ctWrap = nsWrap(ctRoot), mine = new Set([...kids(ctRoot, "Default"), ...overridden].map((o) => raw(ctSrc, o)));
  out["[Content_Types].xml"] = strToU8(`${XML_HEAD}${ctSrc.slice(ctRoot.s, ctRoot.i)}${[...defaults, ...overrides].map((x) => (mine.has(x) ? x : ctWrap(x))).join("")}</${ctRoot.n}>`);

  // every part written here goes out as UTF-8 (strToU8), so its declaration says UTF-8 and it has no byte-order mark,
  // whatever the part it came from was (a UTF-16 part read and written again); parts not written go back as their bytes
  for (const [p, b] of Object.entries(out)) {
    if (b === base[p] || !/\.(xml|rels|vml)$/i.test(p)) continue;
    const head = strFromU8(b.subarray(0, 256)), said = declaredEncoding(head);
    if (head.charCodeAt(0) === 0xfeff || (said !== undefined && said !== "utf-8")) out[p] = strToU8(asUtf8(strFromU8(b)));
  }
  // the last look (check.ts): a save that would write a broken part or a broken package is refused, nothing written
  const why = contentProblem(book, base, out) ?? placeProblem(book, base, out) ?? saveProblem(base, out);
  if (why) throw new Error(why);
  const zip: Zippable = { "[Content_Types].xml": out["[Content_Types].xml"] };
  for (const [p, b] of Object.entries(out)) if (p !== "[Content_Types].xml") zip[p] = /\.(png|jpe?g|gif|emf|wmf|tiff?|bin|bmp|webp)$/i.test(p) ? [b, { level: 0 }] : b;
  return zipSync(zip, { level });
}
const relsOf = (files: Files, part: string) => readRels(files, part);
