// Spreadsheet files in and out: .xlsx through our own package reader and writer (xlsx-read.ts, xlsx-write.ts), .csv
// through our own RFC 4180 reader and writer. Works the same in Node (tests, the demo sample) and the browser. Rules:
//  · saving keeps what the file had: whatever the editor doesn't change goes back as it came (charts, pictures, pivot
//    tables, rules, notes, names, print settings…); what isn't shown here yet is said on open (`warnings`);
//  · a formula is written with its last result beside it, so Excel, Numbers and Quick Look show numbers at once;
//  · `ours` is true only for a workbook the OS wrote last, so an imported one keeps its original on the first save;
//  · a workbook over SHEET_MAX_CELLS is refused with the numbers, never half-opened.
import { OS_AUTHOR, SHEET_MAX_CELLS, isOsAuthor } from "../../lib/office.ts";
import { bounds, countCells, d1904, eachCell, editor, getCell, newBook, styleId, styleOf, type Book, type CsvDialect } from "./model.ts";
import { exportText, parseInput } from "./format.ts";
import { settle, unknownNames } from "./engine.ts";
import { readPackage } from "./xlsx-read.ts";
import { writePackage } from "./xlsx-write.ts";
import { all, parse, textOf } from "./xml.ts";
import { decodeXml } from "../xml-text.ts";

export const APP = OS_AUTHOR;
const n = (x: number) => x.toLocaleString("en-US");
const tooBig = (count: number) => new Error(`This workbook has ${n(count)} filled cells. The spreadsheet editor opens up to ${n(SHEET_MAX_CELLS)}.`);
/** Throws when a workbook holds more cells than the editor takes. */
export function checkSize(book: Book): Book { const c = countCells(book); if (c > SHEET_MAX_CELLS) throw tooBig(c); return book; }

const some = (k: number, one: string, many: string) => (k === 1 ? one : `${n(k)} ${many}`);
function list(items: string[]): string { return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`; }
const named = (names: string[]) => (names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : list(names));
const cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

// ── .xlsx ────────────────────────────────────────────────
export async function readXlsx(bytes: Uint8Array): Promise<{ book: Book; warnings: string[]; ours: boolean }> {
  const { book: raw, seen } = readPackage(bytes);
  // the rows the file's filters hide are the ones it has hidden (Excel applies a filter again only when asked: a date
  // filter or a top 10, which the editor can't work out, stays as Excel left it; review round 9); SUBTOTAL skips them
  const book = settle(raw);
  if (book.pkg) { book.pkg.loaded = new Map(book.sheets.map((s) => [s.id, s])); book.pkg.defined = book.names ?? []; } // "unchanged" from here on
  const files = book.pkg?.files ?? {}, parts = Object.keys(files);
  const count = (re: RegExp) => parts.filter((x) => re.test(x)).length;
  // elements of a kind in the parts named so, found by namespace through the XML scanner
  const inParts = (re: RegExp, name: string) => parts.filter((x) => re.test(x)).reduce((k, p) => k + all(parse(decodeXml(files[p])), name).length, 0);

  // what this file has that isn't shown here yet (all of it is kept when it's saved)
  const w: string[] = [];
  const charts = count(/^xl\/charts\/chart\d+\.xml$/i), pivots = count(/^xl\/pivotTables\/pivotTable\d+\.xml$/i);
  const pics = inParts(/^xl\/drawings\/drawing\d+\.xml$/i, "xdr:pic"), shapes = inParts(/^xl\/drawings\/drawing\d+\.xml$/i, "xdr:sp");
  const slicers = count(/^xl\/slicers\//i) + count(/^xl\/timelines\//i), chartSheets = book.pkg?.others.length ?? 0;
  // charts drawn here are the ones in a sheet's drawing; a chart sheet's aren't (yet)
  const drawn = book.sheets.reduce((k, sh) => k + (sh.drawing?.items.filter((x) => x.k === "chart").length ?? 0), 0);
  const unseen = [slicers && some(slicers, "a slicer", "slicers"), chartSheets && some(chartSheets, "a chart sheet", "chart sheets"), Math.max(0, charts - drawn - chartSheets) && some(Math.max(0, charts - drawn - chartSheets), "another chart", "other charts")].filter((x): x is string => !!x);
  if (unseen.length) w.push(`${cap(list(unseen))} ${unseen.length === 1 && /^(an?|another) /.test(unseen[0]) ? "isn't" : "aren't"} shown here yet. Saving keeps ${unseen.length === 1 && /^(an?|another) /.test(unseen[0]) ? "it" : "them"} as ${unseen.length === 1 && /^(an?|another) /.test(unseen[0]) ? "it is" : "they are"}.`);
  if (shapes) w.push(`${shapes === 1 ? "A shape or text box" : "Shapes and text boxes"} can be moved, sized and deleted here, but ${shapes === 1 ? "its" : "their"} words and look can't be changed yet. Saving keeps ${shapes === 1 ? "it" : "them"} as ${shapes === 1 ? "it is" : "they are"}.`);
  if (pivots) w.push(`${cap(some(pivots, "a pivot table shows", "pivot tables show"))} the results Excel last worked out. Refresh (in the toolbar, with a cell of ${pivots === 1 ? "it" : "one"} picked) works out a one-row-field table again here; Excel refreshes ${pivots === 1 ? "it" : "them"} when the file opens if the data changed.`);
  if (parts.some((x) => /vbaProject\.bin$/i.test(x))) w.push("This workbook has macros. They don't run here.");
  const newer = book.sheets.filter((sh) => sh.cf?.some((b) => b.rules.some((r) => r.x14 && !r.icons && !r.look))).map((sh) => sh.name);
  if (newer.length) w.push(`Some colour rules on ${named(newer)} were made in a newer Excel and aren't drawn here. They're kept when you save.`);
  if (seen.protectedSheets.length) w.push(`${named(seen.protectedSheets)} ${seen.protectedSheets.length === 1 ? "is" : "are"} protected in Excel. You can edit ${seen.protectedSheets.length === 1 ? "it" : "them"} here; the protection stays on in Excel.`);
  if (seen.hiddenSheets.length) w.push(`${seen.hiddenSheets.length === 1 ? `A hidden sheet (${seen.hiddenSheets[0]}) is` : `Hidden sheets (${named(seen.hiddenSheets)}) are`} shown here, dimmed. ${seen.hiddenSheets.length === 1 ? "It stays" : "They stay"} hidden in Excel.`);
  const colLook = book.sheets.some((sh) => [...(sh.colS?.values() ?? [])].some((id) => { const st = book.styles.list[id] ?? {}; return !!(st.fill || st.bt || st.br || st.bb || st.bl); }));
  if (colLook) w.push("A colour or border set on a whole column shows only on the cells that have something in them.");
  if (parts.some((x) => /^xl\/externalLinks\//i.test(x))) w.push("This workbook reads from other workbooks. Those links are kept, but the values they bring in don't update here.");
  const unknown = [...new Set(unknownNames(book).functions.map((n) => n.replace(/^(_xlfn\.|_xlws\.)+/i, "").toUpperCase()))];
  if (unknown.length) w.push(`${cap(some(unknown.length, "a function isn't", "functions aren't"))} known here (${named(unknown)}). Those cells keep the value Excel last worked out until something they depend on changes, then show #NAME?.`);
  const core = files["docProps/core.xml"] ? decodeXml(files["docProps/core.xml"]) : "";
  const by = core ? all(parse(core), "cp:lastModifiedBy").map((el) => textOf(el))[0] : undefined;
  return { book, warnings: w, ours: isOsAuthor(by) };
}
export async function writeXlsx(book: Book, level: 0 | 6 = 6): Promise<Uint8Array> {
  return writePackage(book, APP, level);
}

// ── CSV ──────────────────────────────────────────────────
function sniff(text: string): string {
  const head = text.slice(0, 20_000), counts: Record<string, number[]> = { ",": [], ";": [], "\t": [], "|": [] };
  let q = false, line: Record<string, number> = { ",": 0, ";": 0, "\t": 0, "|": 0 }, lines = 0;
  for (let i = 0; i < head.length && lines < 20; i++) {
    const ch = head[i];
    if (ch === '"') q = !q;
    else if (!q && ch in line) line[ch]++;
    else if (!q && ch === "\n") { for (const d in line) counts[d].push(line[d]); line = { ",": 0, ";": 0, "\t": 0, "|": 0 }; lines++; }
  }
  if (Object.values(line).some(Boolean) || !lines) for (const d in line) counts[d].push(line[d]);
  // the delimiter is the one every line has the same (non-zero) number of; failing that, the most common
  let best = ",", score = -1;
  for (const d of [",", ";", "\t", "|"]) {
    const xs = counts[d].filter((_, i, all) => i < all.length - 1 || all.length === 1 || counts[d][i] > 0), total = xs.reduce((a, b) => a + b, 0);
    if (!total) continue;
    const steady = xs.every((x) => x === xs[0]) ? 1_000_000 : 0;
    if (steady + total > score) { score = steady + total; best = d; }
  }
  return best;
}
/** Rows of fields from CSV text (quotes, doubled quotes, line breaks inside quotes, CRLF). */
export function csvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cur = "", i = 0, quoted = false;
  const len = text.length;
  while (i < len) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i += 2; } else { quoted = false; i++; } }
      else { cur += ch; i++; }
    } else if (ch === '"' && cur === "") { quoted = true; i++; }
    else if (ch === delimiter) { row.push(cur); cur = ""; i++; }
    else if (ch === "\r" || ch === "\n") { row.push(cur); cur = ""; rows.push(row); row = []; i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1; }
    else { cur += ch; i++; }
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
/** A one-sheet workbook from CSV text. Numbers, dates, percents and money are recognised when they plainly are; "007" and long digit strings stay text; nothing becomes a formula. */
export function readCsv(text: string, name = "Sheet1"): Book {
  const bom = text.charCodeAt(0) === 0xfeff, body = bom ? text.slice(1) : text;
  const delimiter = sniff(body), rows = csvRows(body, delimiter);
  const total = rows.reduce((k, r) => k + r.length, 0);
  if (total > SHEET_MAX_CELLS) throw new Error(`This file has ${n(total)} cells. The spreadsheet editor opens up to ${n(SHEET_MAX_CELLS)}.`);
  const book = newBook([name.slice(0, 31).replace(/[\\/?*[\]:]/g, " ") || "Sheet1"]);
  const ed = editor(book.sheets[0]);
  rows.forEach((row, r) => row.forEach((field, c) => {
    if (field === "") return;
    const p = parseInput(field);
    ed.set(r, c, p.nf ? { v: p.v, s: styleId(book, { nf: p.nf }) } : { v: p.v });
  }));
  const csv: CsvDialect = { delimiter, bom, crlf: /\r\n/.test(body) };
  return { ...book, sheets: [ed.done()], csv };
}
/** One sheet as CSV: values, not formulas. Numbers keep the way they were written (a date, a percent, money) when that reads back the same. */
export function writeCsv(book: Book, si = 0): string {
  const sh = book.sheets[si], b = bounds(sh), d = book.csv?.delimiter ?? ",", eol = book.csv ? (book.csv.crlf ? "\r\n" : "\n") : "\r\n";
  const needs = new RegExp(`["\\r\\n${d === "\t" ? "\\t" : d === "|" ? "\\|" : d}]|^\\s|\\s$`);
  const lines: string[] = [];
  for (let r = 0; r < b.rows; r++) {
    const row: string[] = [];
    for (let c = 0; c < b.cols; c++) {
      const cell = getCell(sh, r, c), t = !cell ? "" : cell.e ? String(cell.v) : exportText(cell.v, styleOf(book, cell).nf, d1904(book));
      row.push(needs.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
    }
    lines.push(row.join(d));
  }
  return (book.csv?.bom ? "﻿" : "") + lines.join(eol) + (lines.length ? eol : "");
}
/** What saving this workbook as CSV would leave behind, in words (empty = nothing). */
export function csvLoses(book: Book): string[] {
  const out: string[] = [];
  let formula = false, look = false;
  for (const sh of book.sheets.slice(0, 1)) {
    eachCell(sh, (_r, _c, cell) => {
      if (cell.f !== undefined) formula = true;
      if (cell.s) { const s = styleOf(book, cell); if (Object.keys(s).some((k) => k !== "nf")) look = true; }
    });
    if (sh.merges.length) look = true;
  }
  if (formula) out.push("formulas");
  if (look) out.push("formatting");
  if (book.sheets.length > 1) out.push("other sheets");
  return out;
}
