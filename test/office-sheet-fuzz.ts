// Random edit sequences over the Spreadsheets editor's own edits (Codex round 5, class A; Documents and Presentations
// have theirs). The runner is test/office-sheet-fuzz.test.ts; this is the engine and what it asserts.
//
// From every Excel-made fixture and a set of awkward workbooks made from them (older array formulas, dynamic arrays and
// spills that start or end with blanks, a pivot table, sparklines with their own axis and colours, absolute / oneCell /
// twoCell anchors, rules with relative formulas, newer rules and validation under odd prefixes, inline strings with
// phonetic readings, tables, names, charts), each sequence makes 5 to 30 of the editor's own edits, picked at random:
// typing and formulas; inserting and deleting rows and columns; cut, copy and paste in the sheet and to another sheet;
// clearing contents, formats and rules (all of a range or part of one); sorting; Remove duplicates; fill; merge and
// unmerge; renaming, moving, adding and deleting sheets; making, renaming, totalling, sorting and converting tables;
// rules, validation, notes, links and names; undo and redo. After every step:
//  - the save's own checks (check.ts: the content, the places of what's drawn, the package) let it through;
//  - the workbook saved and opened again reads as what the editor held: cells, formulas, older arrays, styles, merges,
//    rules (their ranges and formulas), validation, names, tables, charts' series, pivot tables' sources, sparklines
//    (what they read and every setting), drawing anchors, notes, comments and links (a formula's dynamic-array mark as
//    the writer would write it: one with a single answer that reads no block is a plain formula to Excel either way);
//  - an edit that takes nothing away leaves every kind of thing at least as many as before;
//  - undo gives back exactly what was, and redo what undo took back;
//  - every filter's hidden rows are its own (review round 12): what it hid before, followed through the rows the step
//    moved (the edit log: rows in and out, a sort or Remove duplicates over every one of its columns, its table cut
//    whole), never touched by a step anywhere else; one whose rules the step changed hides exactly what its criteria
//    give over its own range, with the rows a criterion the editor can't work out hid kept; Unhide shows every row picked.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { MAX_COLS, MAX_ROWS, a1, baseFont, eachCell, filterHidden, filtersOf, fromRows, getCell, newBook, parseRect, rectA1, rowHidden, sheetIndex, styleOf, type Book, type Edit, type Rect, type Rule } from "../src/office/sheet/model.ts";
import { cleanPlan, columnCells, formulaPlan, previewOf, same, settle, type Plan } from "../src/office/sheet/helper.ts";
import { parse } from "../src/office/sheet/formula.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import { QUICK } from "../src/office/sheet/format.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { writesDynamic } from "../src/office/sheet/xlsx-write.ts";
import { addCf, clearCf } from "../src/office/sheet/cf.ts";
import { setDv } from "../src/office/sheet/dv.ts";
import { setNote } from "../src/office/sheet/notes.ts";
import { setLink } from "../src/office/sheet/links.ts";
import { convertToRange, makeTable, setTable, sortTable } from "../src/office/sheet/table-ops.ts";
import { setName } from "../src/office/sheet/names.ts";
import { setBreak } from "../src/office/sheet/print.ts";

const FIX = new URL("./fixtures/office/sheet/", import.meta.url);
const readOf = async (bytes: Uint8Array) => (await readXlsx(bytes)).book;

// ── What a workbook holds, as plain data to compare ──────
/** Everything the editor models that a save must keep, in a form two readings of the same workbook agree on: styles by
 *  how they look, rules in their order without their priority numbers, numbers to 12 digits. Kept XML is left out (its
 *  own bytes are the keep tests'); what it says is in here through the model. */
const projected = new WeakMap<Book, string>();
export function projection(b: Book): string {
  let out = projected.get(b);
  if (out === undefined) projected.set(b, (out = project(b)));
  return out;
}
function project(b: Book): string {
  // a style made here adds to the workbook's default look (the file's first cell format); one read from the file states it all
  const plain = (x: object) => { const { xf: _x, ...rest } = x as Record<string, unknown>; return JSON.stringify(rest, Object.keys(rest).sort()); };
  const base = b.pkg?.styles?.look[0] ?? {}, none = plain(base), looks = new Map<number, string>();
  const style = (s: number | undefined) => {
    if (!s) return "";
    let out = looks.get(s);
    if (out === undefined) { const st = styleOf(b, { v: null, s }); out = plain(st.xf !== undefined ? st : { ...base, ...st }); if (out === none) out = ""; looks.set(s, out); }
    return out;
  };
  const num = (v: unknown) => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toPrecision(12)) : v);
  const sheets = b.sheets.map((sh) => {
    const cells: string[] = [];
    eachCell(sh, (r, c, cell) => {
      const look = style(cell.s), v = cell.v === null || cell.v === undefined ? "" : num(cell.v);
      if (v === "" && cell.f === undefined && !look) return;
      cells.push(`${a1(r, c)}=${JSON.stringify([v, cell.f ?? null, cell.e ? 1 : 0, cell.a && !cell.dyn ? cell.a : null, writesDynamic(b, sh, r, c, cell) ? 1 : 0, look])}`);
    });
    const rule = (x: object) => JSON.stringify(x, (k, v) => (k === "pri" || k === "dxf" || k === "x14" || k === "ext" || k === "xml" || k === "a" ? undefined : num(v)));
    return {
      name: sh.name, state: sh.state ?? "", cells: cells.sort(),
      merges: sh.merges.map(rectA1).sort(), freeze: sh.freeze, filter: sh.filter ? rectA1(sh.filter.range) : null,
      // (every hidden row with how it's hidden as the engine reads it: inside a filter's range a row is the filter's, as a
      // file opened again has it, since the file can't say which; review round 10)
      hiddenRows: [...new Set([...(sh.hideR ?? []), ...filterHidden(sh)])].sort((x, y) => x - y).map((r) => `${r}:${rowHidden(sh, r)}`), hiddenCols: [...(sh.hideC ?? [])].sort((x, y) => x - y),
      // (heights to a hundredth of a point, as the file writes them; widths to the pixel)
      heights: [...sh.rowH].map(([r, h]) => `${r}:${Math.round(h * 0.75 * 100) / 100}`).sort(), widths: [...sh.colW].map(([c, w]) => `${c}:${Math.round(w)}`).sort(),
      // the rules in the order they're checked (their priority), each with its ranges
      cf: (sh.cf ?? []).flatMap((x, bi) => x.rules.map((r, ri) => ({ k: [r.pri, bi, ri], s: `${x.ranges.map(rectA1).join(" ")}|${rule(r)}${x.pivot ? "|pivot" : ""}` })))
        .sort((p, q) => p.k[0] - q.k[0] || p.k[1] - q.k[1] || p.k[2] - q.k[2]).map((x) => x.s),
      // (between is the operator when none is said)
      dv: (sh.dv ?? []).map((d) => `${d.ranges.map(rectA1).join(" ")}|${rule({ ...d, ranges: undefined, op: d.op === "between" ? undefined : d.op })}`).sort(),
      tables: (sh.tables ?? []).map((t) => `${t.name}|${rectA1(t.at)}|${t.header}|${t.totals}|${t.cols.map((c) => `${c.name}:${c.fn ?? ""}:${c.calc ?? ""}:${c.totalF ?? ""}:${c.label ?? ""}`).join(",")}|${t.style?.name ?? ""}`).sort(),
      drawing: (sh.drawing?.items ?? []).map((x) => `${x.k}|${JSON.stringify(x.anchor)}${x.k === "chart" ? `|${JSON.stringify([x.chart.title?.f, x.chart.series.map((s) => [s.val?.f, s.cat?.f, s.name?.f])])}` : ""}`).sort(),
      pivots: (sh.pivots ?? []).map((p) => `${rectA1(p.at)}|${p.src ? `${p.src.sheet}!${p.src.ref.replace(/\$/g, "")}` : ""}|${p.srcName ?? ""}`).sort(),
      spark: (sh.spark ?? []).flatMap((g) => g.items.map((s) => `${a1(s.r, s.c)}|${s.f}|${JSON.stringify(g.look)}|${g.date ?? ""}`)).sort(),
      notes: (sh.notes ?? []).map((n) => `${a1(n.r, n.c)}|${n.text}`).sort(),
      threads: (sh.threads ?? []).map((t) => `${a1(t.r, t.c)}|${t.items.map((x) => x.text).join("/")}`).sort(),
      links: (sh.links ?? []).map((l) => `${rectA1(l.at)}|${l.url ?? ""}|${l.loc ?? ""}`).sort(),
      breaks: [sh.print?.rowBreaks ?? [], sh.print?.colBreaks ?? []],
    };
  });
  const sheetName = (sid?: number) => (sid === undefined ? "" : b.sheets.find((s) => s.id === sid)?.name ?? "?");
  // (a sheet's _FilterDatabase is the writer's, made from its filter as Excel makes it)
  const names = (b.names ?? []).filter((n) => !/^_xlnm\._FilterDatabase$/i.test(n.name)).map((n) => `${n.name}|${n.ref}|${sheetName(n.sid)}|${n.hidden ? 1 : 0}`).sort();
  return JSON.stringify({ sheets, names });
}
/** How many of each kind of thing a workbook holds (an edit that takes nothing away mustn't make any fewer). */
function counts(b: Book): Record<string, number> {
  const n: Record<string, number> = { sheets: b.sheets.length, names: b.names?.length ?? 0 };
  const add = (k: string, v: number) => { n[k] = (n[k] ?? 0) + v; };
  for (const sh of b.sheets) {
    let formulas = 0;
    eachCell(sh, (_r, _c, cell) => { if (cell.f !== undefined && !cell.g) formulas++; });
    add("formulas", formulas); add("rules", (sh.cf ?? []).reduce((k, x) => k + x.rules.length, 0)); add("validation", sh.dv?.length ?? 0); add("tables", sh.tables?.length ?? 0);
    add("drawings", sh.drawing?.items.length ?? 0); add("pivots", sh.pivots?.length ?? 0); add("sparklines", (sh.spark ?? []).reduce((k, g) => k + g.items.length, 0));
    add("notes", sh.notes?.length ?? 0); add("threads", sh.threads?.length ?? 0); add("links", sh.links?.length ?? 0); add("merges", sh.merges.length);
  }
  return n;
}
/** What differs between two projections: per sheet and kind, what only the one has and only the other. */
function diffHint(a: string, b: string): string {
  const A = JSON.parse(a) as { sheets: Record<string, unknown>[]; names: string[] }, B = JSON.parse(b) as typeof A, out: string[] = [];
  const list = (x: unknown) => (Array.isArray(x) ? x.map((v) => (typeof v === "string" ? v : JSON.stringify(v))) : [JSON.stringify(x)]);
  const cmp = (where: string, x: unknown, y: unknown) => {
    const xs = list(x), ys = list(y), only = (p: string[], q: string[]) => p.filter((v) => !q.includes(v));
    if (JSON.stringify(xs) === JSON.stringify(ys)) return;
    const held = only(xs, ys), saved = only(ys, xs);
    out.push(`  ${where}: held ${held.length ? held.join(" ; ") : saved.length ? "(nothing more)" : "(the same, in another order)"}\n  ${" ".repeat(where.length)}  saved ${saved.length ? saved.join(" ; ") : xs.length === ys.length ? JSON.stringify(ys) : "(nothing else)"}`);
  };
  if (A.sheets.length !== B.sheets.length) out.push(`  sheets: ${A.sheets.map((s) => s.name).join(",")} / ${B.sheets.map((s) => s.name).join(",")}`);
  A.sheets.forEach((sa, i) => { const sb = B.sheets[i] ?? {}; for (const k of Object.keys(sa)) cmp(`${sa.name}.${k}`, sa[k], sb[k]); });
  cmp("names", A.names, B.names);
  return `\n${out.join("\n")}`;
}

// ── The workbooks they start from ────────────────────────
const X14 = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main", XM = "http://schemas.microsoft.com/office/excel/2006/main";
const fixture = (f: string) => new Uint8Array(readFileSync(new URL(f, FIX)));
/** Workbooks with the awkward things in them, made from ours and Excel's. */
async function awkward(): Promise<[string, Uint8Array][]> {
  const out: [string, Uint8Array][] = [];
  // arrays (spills that start and end with blanks), rules with relative formulas, validation, names, notes, links, a table
  let b = recalc(fromRows(newBook(["Data", "Calc"]), 0, [["k", "v", "w"], [1, 10, 5], [2, null, 7], [3, 30, 0], [2, 20, 9], [5, 50, null]]));
  b = ops.setInputs(b, 1, [{ r: 0, c: 0, text: "=SORT(Data!A2:A6)" }, { r: 0, c: 2, text: "=Data!B2:B6*2" }, { r: 0, c: 4, text: "=SUM(Data!B2:B6)" }, { r: 8, c: 0, text: "=MAP(Data!B2:B4,LAMBDA(x,x+1))" }, { r: 0, c: 6, text: "=Data!C2:C6" }, { r: 0, c: 7, text: "=IF(Data!B2:B6=\"\",\"\",Data!B2:B6)" }]);
  b = addCf(b, 0, [{ r1: 1, c1: 1, r2: 5, c2: 1 }], { type: "expression", f: ["C2>B2"], look: { b: 1 } });
  b = addCf(b, 0, [{ r1: 1, c1: 0, r2: 5, c2: 0 }, { r1: 1, c1: 2, r2: 5, c2: 2 }], { type: "cellIs", op: "greaterThan", f: ["$B$2"], look: { i: 1 } });
  b = addCf(b, 1, [{ r1: 0, c1: 0, r2: 4, c2: 2 }], { type: "expression", f: ["MOD(ROW(),2)=0"], look: { fill: "#FFEE99" } });
  b = setDv(b, 0, [{ r1: 1, c1: 2, r2: 5, c2: 2 }], { type: "custom", f1: "C2<B2+10" });
  b = setName(b, null, { name: "Vals", ref: "Data!$B$2:$B$6" });
  b = setName(b, null, { name: "Here", ref: "Calc!$A$1", sid: b.sheets[1].id });
  b = setNote(b, 0, 2, 1, "a note"); b = setLink(b, 0, 3, 0, { url: "https://example.com/" }); b = setLink(b, 1, 6, 0, { loc: "Data!B4" }, "go");
  b = ops.setInputs(b, 1, [{ r: 10, c: 0, text: "a" }, { r: 10, c: 1, text: "b" }, { r: 11, c: 0, text: "1" }, { r: 11, c: 1, text: "2" }, { r: 12, c: 0, text: "3" }, { r: 12, c: 1, text: "=A13*2" }]);
  b = makeTable(b, 1, { r1: 10, c1: 0, r2: 12, c2: 1 }, true);
  const z = unzipSync(await writeXlsx(recalc(b)));
  // an older array formula over two cells, an inline string with a phonetic reading, newer rules and validation under
  // odd prefixes (one bound twice over, as a file may)
  z["xl/worksheets/sheet2.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet2.xml"])
    .replace("</sheetData>", `<row r="20"><c r="A20"><f t="array" ref="A20:B20">TRANSPOSE(Data!A2:A3)</f><v>1</v></c><c r="B20"><v>2</v></c><c r="D20" t="inlineStr"><is><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh><phoneticPr fontId="1"/></is></c></row></sheetData>`)
    .replace(/<extLst>|<\/worksheet>/, (m) => `<extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:q14="${X14}"><q14:conditionalFormattings><q14:conditionalFormatting xmlns:qm="${XM}"><q14:cfRule type="expression" priority="9" id="{00000000-1111-2222-3333-444444444444}"><qm:f>Data!A2&gt;2</qm:f><q14:dxf><font><b/></font></q14:dxf></q14:cfRule><qm:sqref>A1:A5</qm:sqref></q14:conditionalFormatting></q14:conditionalFormattings></ext><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:p="${X14}"><p:dataValidations count="1" xmlns:xm="${XM}"><p:dataValidation type="list" allowBlank="1" xmlns:x14="urn:other"><p:formula1><xm:f>Data!$A$2:$A$6</xm:f></p:formula1><xm:sqref>G1:G3</xm:sqref></p:dataValidation></p:dataValidations></ext>${m === "<extLst>" ? "" : "</extLst></worksheet>"}`));
  out.push(["awkward-arrays", zipSync(z)]);
  // anchors of every kind: absolute, oneCell and twoCell (editAs), and a real oneCellAnchor and absoluteAnchor
  const shapes = unzipSync(fixture("excel-shapes.xlsx"));
  let n = 0;
  shapes["xl/drawings/drawing1.xml"] = strToU8(strFromU8(shapes["xl/drawings/drawing1.xml"]).replace(/<xdr:twoCellAnchor>(<xdr:from>[\s\S]*?<\/xdr:from>)(<xdr:to>[\s\S]*?<\/xdr:to>)([\s\S]*?)<\/xdr:twoCellAnchor>/g, (_m, from: string, to: string, body: string) => {
    const k = n++ % 5, ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(body), size = ext ? `<xdr:ext cx="${ext[1]}" cy="${ext[2]}"/>` : `<xdr:ext cx="1270000" cy="635000"/>`;
    if (k === 3 && ext) return `<xdr:oneCellAnchor>${from}${size}${body}</xdr:oneCellAnchor>`;
    if (k === 4 && ext) return `<xdr:absoluteAnchor><xdr:pos x="${254000 * n}" y="381000"/>${size}${body}</xdr:absoluteAnchor>`;
    return `<xdr:twoCellAnchor editAs="${["absolute", "oneCell", "twoCell", "absolute", "oneCell"][k]}">${from}${to}${body}</xdr:twoCellAnchor>`;
  }));
  out.push(["awkward-anchors", zipSync(shapes)]);
  // the pivot table, charts, table and comments of excel-parts with their anchors made absolute and oneCell
  const parts = unzipSync(fixture("excel-parts.xlsx"));
  let m = 0;
  parts["xl/drawings/drawing1.xml"] = strToU8(strFromU8(parts["xl/drawings/drawing1.xml"]).replace(/<xdr:twoCellAnchor(?: editAs="[^"]*")?>/g, () => `<xdr:twoCellAnchor editAs="${["absolute", "oneCell", "twoCell"][m++ % 3]}">`));
  // (and its pivot table reading the table Scores by name, which table renames must reach)
  const byName = { ...parts };
  byName["xl/pivotCache/pivotCacheDefinition1.xml"] = strToU8(strFromU8(parts["xl/pivotCache/pivotCacheDefinition1.xml"]).replace(/<worksheetSource [^>]*\/>/, '<worksheetSource name="Scores"/>'));
  out.push(["awkward-parts", zipSync(parts)], ["awkward-pivot-by-name", zipSync(byName)]);
  // sparklines with date axes
  const sp = unzipSync(fixture("excel-sparklines.xlsx"));
  sp["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(sp["xl/worksheets/sheet1.xml"]).replace(/<x14:sparklineGroup /g, '<x14:sparklineGroup dateAxis="1" ').replace(/<x14:sparklines>/g, "<xm:f>Data!$A$1:$G$1</xm:f><x14:sparklines>"));
  out.push(["awkward-sparkline-dates", zipSync(sp)]);
  // filters and what they hide (review round 12): the sheet's own with a Top 10 the editor can't work out and a custom
  // filter of two conditions, a table filtered by ticked values under it, and a table on the other sheet filtered by a
  // Top 10 too, rows hidden as the file has them
  let fb = recalc(fromRows(newBook(["Filtered", "Other"]), 0, [["k", "v", "w"], ["a", 10, 1], ["b", 20, 2], ["a", 30, 3], ["b", 40, 4], ["c", 50, 5], ["a", 60, 6]]));
  // (the table's names are formulas reading E11:E15: typing there changes what they show, and the rows its filter hid
  // stay hidden, the filter's, saved and opened again, until it's applied again: review round 14)
  fb = fromRows(fb, 0, [["Name", "Qty", null, null, null], [{ f: "E11" }, 1, null, null, "x"], [{ f: "E12" }, 2, null, null, "y"], [{ f: "E13" }, 3, null, null, "x"], [{ f: "E14" }, 4, null, null, "y"], [{ f: "E15" }, 5, null, null, "z"]], { r: 9, c: 0 });
  fb = fromRows(fb, 1, [["Item", "N"], ["p", 5], ["q", 6], ["r", 7], ["s", 8]]);
  fb = ops.setFilter(fb, 0, { r1: 0, c1: 0, r2: 6, c2: 2 });
  fb = makeTable(makeTable(fb, 0, { r1: 9, c1: 0, r2: 14, c2: 1 }, true), 1, { r1: 0, c1: 0, r2: 4, c2: 1 }, true);
  fb = ops.setFilterRule(fb, 0, 0, { only: ["x", "z"] }, fb.sheets[0].tables![0].id);
  const fz = unzipSync(await writeXlsx(recalc(fb))), hide = (x: string, rows: number[]) => rows.reduce((t, r) => t.replace(`<row r="${r}"`, `<row r="${r}" hidden="1"`), x);
  fz["xl/worksheets/sheet1.xml"] = strToU8(hide(strFromU8(fz["xl/worksheets/sheet1.xml"]).replace('<autoFilter ref="A1:C7"/>', '<autoFilter ref="A1:C7"><filterColumn colId="1"><top10 val="3" filterVal="40"/></filterColumn><filterColumn colId="2"><customFilters and="1"><customFilter operator="greaterThan" val="1"/><customFilter operator="lessThan" val="6"/></customFilters></filterColumn></autoFilter>'), [2, 3, 7]));
  fz["xl/tables/table2.xml"] = strToU8(strFromU8(fz["xl/tables/table2.xml"]).replace('<autoFilter ref="A1:B5"/>', '<autoFilter ref="A1:B5"><filterColumn colId="1"><top10 val="2" filterVal="7"/></filterColumn></autoFilter>'));
  fz["xl/worksheets/sheet2.xml"] = strToU8(hide(strFromU8(fz["xl/worksheets/sheet2.xml"]), [2, 3]));
  out.push(["awkward-filters", zipSync(fz)]);
  // a long chain of arrays, each reading the next one's spill
  let chain = recalc(newBook(["Chain"]));
  chain = ops.setInputs(chain, 0, [...Array.from({ length: 59 }, (_, j) => ({ r: 0, c: j, text: `=${a1(1, j + 1)}*{1;1}+1` })), { r: 0, c: 59, text: "=5*{1;1}" }]);
  out.push(["awkward-spill-chain", await writeXlsx(chain)]);
  return out;
}
/** Kept for one sequence in 32 of its turns: a big table-style gallery (a step there takes forty times as long). */
const HEAVY = new Set(["excel-table-styles.xlsx"]);
export async function starts(): Promise<{ name: string; book: Book; heavy: boolean }[]> {
  const files: [string, Uint8Array][] = [...readdirSync(FIX).filter((f) => /^excel-.*\.xlsx$/.test(f)).sort().map((f) => [f, fixture(f)] as [string, Uint8Array]), ...(await awkward())];
  return Promise.all(files.map(async ([name, bytes]) => ({ name, book: await readOf(bytes), heavy: HEAVY.has(name) })));
}
export function startFor<T extends { name: string; heavy: boolean }>(list: readonly T[], seed: number): T {
  const s = list[seed % list.length];
  // (by a hash of the seed, so the ones kept don't all fall to the same worker, which takes every k-th seed)
  if (!s.heavy || (Math.imul(seed, 2654435761) >>> 27) === 0) return s;
  const light = list.filter((x) => !x.heavy && x.name.startsWith("awkward"));
  return light[seed % light.length];
}

// ── The edits ────────────────────────────────────────────
export type Rng = () => number;
export const rngOf = (seed: number): Rng => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
/** kind: the tally it counts under; takes: it may take something away (cells, rules, a sheet…). */
/** shows: the rows Unhide shows; target: the filter whose rules the step sets (applied again); meanwhile: the edit a
 *  helper step made in between, if any (what it shows or applies counts for the step). */
type Op = { kind: string; name: string; takes: boolean; run: (b: Book) => Book; check?: () => string | null; shows?: { sid: number; from: number; to: number }; target?: string; meanwhile?: () => Op | null };
const TEXTS = ["42", "-7.5", "word", "", "TRUE", "3/4/2026", "=1+2", "=A1:A3", "=SEQUENCE(3)", "=TRANSPOSE(A1:C1)", "=SUM(A1:B8)", "=IFERROR(1/A1,\"\")", "=Vals", "=COUNTA(A:A)", "=A1&\"x\""];
function pickOp(b: Book, rnd: Rng): Op {
  const int = (n: number) => Math.floor(rnd() * n), si = int(b.sheets.length), sh = b.sheets[si], on = ` on ${sh.name}`;
  let rows = 6, cols = 4;
  // half the time an edit starts where something is: a cell's content, a rule's or validation's range, a table, a
  // pivot table, a sparkline, a chart or picture, a note, a link, a merge
  const spots: { r: number; c: number }[] = [], spot = (r: number, c: number) => { if (r < 200 && c < 40) spots.push({ r, c }); };
  eachCell(sh, (r, c) => { if (r < 200 && c < 40) { rows = Math.max(rows, r + 2); cols = Math.max(cols, c + 2); if (spots.length < 400) spot(r, c); } });
  for (const x of sh.cf ?? []) for (const q of x.ranges) spot(q.r1, q.c1);
  for (const x of sh.dv ?? []) for (const q of x.ranges) spot(q.r1, q.c1);
  for (const x of [...(sh.tables ?? []).map((t) => t.at), ...(sh.pivots ?? []).map((p) => p.at), ...sh.merges, ...(sh.links ?? []).map((l) => l.at)]) { spot(x.r1, x.c1); spot(x.r2, x.c2); }
  for (const x of [...(sh.notes ?? []), ...(sh.threads ?? []), ...(sh.spark ?? []).flatMap((g) => g.items)]) spot(x.r, x.c);
  for (const x of sh.drawing?.items ?? []) spot(x.anchor.from.r, x.anchor.from.c);
  const cell = () => (spots.length && rnd() < 0.5 ? spots[int(spots.length)] : { r: int(rows), c: int(cols) });
  const rect = (): Rect => { const p = cell(), h = 1 + int(4), w = 1 + int(3), r1 = Math.max(0, p.r - int(2)), c1 = Math.max(0, p.c - int(2)); return { r1, c1, r2: r1 + h - 1, c2: c1 + w - 1 }; };
  const p = cell(), q = rect(), other = int(b.sheets.length), dest = { r: int(rows + 4), c: int(cols + 3) };
  const tables = sh.tables ?? [], t = tables.length ? tables[int(tables.length)] : null;
  // older arrays and spills: where a cut, a paste or typing lands on (part of) one
  const arrays: Rect[] = [...ops.arrayBlocks(sh)];
  eachCell(sh, (r, c, cell) => { if (cell.dyn && cell.a && arrays.length < 50) { const q = parseRect(cell.a); if (q) arrays.push(q); } });
  // the filters here (the sheet's own, each table's with buttons) and the columns they cover
  const filters = filtersOf(sh);
  const rowsIn = (x: Rect) => Array.from({ length: x.r2 - x.r1 + 1 }, (_, i) => x.r1 + i);
  switch (int(56)) {
    case 55: { // a page break put in by hand, or taken out (Page Layout > Breaks; rows and columns going in or out move it)
      const row = rnd() < 0.6, at = row ? Math.max(1, p.r) : Math.max(1, p.c), on = !(sh.print?.[row ? "rowBreaks" : "colBreaks"] ?? []).includes(at);
      return { kind: "page break", name: `page break ${on ? "put in" : "taken out"} ${row ? `above row ${at + 1}` : `left of column ${at}`} on ${sh.name}`, takes: false, run: (x) => setBreak(x, si, row ? "row" : "col", at, on) };
    }
    case 53: { const text = TEXTS[int(TEXTS.length)] || "x"; return { kind: "ctrl+enter", name: `${text} into every cell of ${rectA1(q)}${on} (Ctrl+Enter)`, takes: true, run: (x) => ops.fillWith(x, si, q, { r: q.r1, c: q.c1 }, text) }; }
    case 54: { // the fill handle double-clicked: down as far as the data beside goes
      const src = { r1: p.r, c1: p.c, r2: p.r, c2: p.c + int(2) }, end = ops.fillEnd(sh, src);
      if (!end) return { kind: "type", name: `type 4 at ${a1(p.r, p.c)}${on}`, takes: true, run: (x) => ops.setInputs(x, si, [{ ...p, text: "4" }]) };
      return { kind: "fill to the end", name: `fill ${rectA1(src)} down to ${rectA1(end)}${on}`, takes: true, run: (x) => ops.fill(x, si, src, end) };
    }
    case 48: { // the font and size (and rows fitted to them), or the workbook's own named outright
      const base = baseFont(b), patch = [{ font: "Georgia" }, { size: 8 + int(30) }, { font: base.name, size: base.size }, { font: "Courier New", size: 20 }][int(4)];
      return { kind: "font", name: `font ${JSON.stringify(patch)} on ${rectA1(q)}${on}`, takes: false, run: (x) => ops.fitRows(ops.format(x, si, [q], patch), si, rowsIn(q)) };
    }
    case 49: { const nf = [QUICK.money, QUICK.percent, QUICK.comma][int(3)]; return { kind: "quick format", name: `${nf} on ${rectA1(q)}${on}`, takes: false, run: (x) => ops.format(x, si, [q], { nf }) }; }
    case 50: { // Format Painter: a block (or whole columns) onto a cell or a block, here or on another sheet
      const whole = rnd() < 0.15, src = whole ? { r1: 0, c1: q.c1, r2: MAX_ROWS - 1, c2: q.c1 } : q, to = rnd() < 0.5 ? { r1: dest.r, c1: dest.c, r2: dest.r, c2: dest.c } : rect();
      return { kind: "format painter", name: `paint ${whole ? `column ${q.c1}` : rectA1(q)}${on} onto ${rectA1(to)} on ${b.sheets[other].name}`, takes: true, run: (x) => { const p = ops.paintFormats(x, si, src, other, to); return ops.fitRows(p.book, other, rowsIn({ ...p.at, r2: Math.min(p.at.r2, p.at.r1 + 300) })); } };
    }
    case 51: case 52: { // a table's headers typed over in one edit with its own names in another order (review round 15)
      const tt = tables.find((x) => x.header && x.cols.length > 1);
      if (!tt) return { kind: "type", name: `type 3 at ${a1(p.r, p.c)}${on}`, takes: true, run: (x) => ops.setInputs(x, si, [{ ...p, text: "3" }]) };
      const names = tt.cols.map((c) => c.name), order = names.map((_, i) => i).sort(() => rnd() - 0.5), text = order.map((i) => names[i]).join("\t");
      let fail: string | null = null;
      // every formula reading the table's columns gives what it gave: each reference follows its column
      const reads = (x: Book) => { const out: string[] = []; x.sheets.forEach((s2) => eachCell(s2, (r, c, cell) => { if (cell.f && cell.f.toLowerCase().includes(`${tt.name.toLowerCase()}[`) && !/#headers|#all/i.test(cell.f)) out.push(`${s2.id}:${r}:${c}=${JSON.stringify(typeof cell.v === "number" ? Number(cell.v.toPrecision(12)) : cell.v)}`); })); return out.sort().join(" "); };
      return { kind: "headers swapped", name: `headers of ${tt.name} typed over as ${order.map((i) => names[i]).join(", ")}${on}`, takes: true, check: () => fail, run: (x) => { const before = reads(x), y = ops.pasteText(x, si, tt.at.r1, tt.at.c1, text); if (reads(y) !== before) fail = `formulas reading ${tt.name} changed: ${before} → ${reads(y)}`; return y; } };
    }
    case 43: case 44: { // a filter's rule set, changed or cleared (ticked values, "contains", a custom filter of two conditions)
      const f = filters[int(Math.max(1, filters.length))];
      if (!f) return { kind: "filter on", name: `filter ${rectA1(q)}${on}`, takes: false, run: (x) => ops.setFilter(x, si, q.r2 > q.r1 ? q : { ...q, r2: q.r1 + 1 }) };
      const c = f.range.c1 + int(f.range.c2 - f.range.c1 + 1), k = int(4), all = ops.filterChoices(b, si, c, 50, f.table).map((x) => x.text);
      const rule: Rule | null = k === 0 ? { only: all.filter(() => rnd() < 0.5) } : k === 1 ? ops.containsRule(["a", "x", "1", "?"][int(4)]) : k === 2 ? { custom: { ...(rnd() < 0.5 ? { and: 1 as const } : {}), conds: [{ op: "greaterThan", val: String(int(40)) }, { op: rnd() < 0.5 ? "lessThan" : "equal", val: rnd() < 0.5 ? String(int(60)) : "*y*" }] } } : null;
      return { kind: "filter rule", name: `filter ${f.table === undefined ? "the sheet's" : `table ${f.table}'s`} column ${c} ${JSON.stringify(rule)}${on}`, takes: false, target: f.table === undefined ? `sheet ${sh.id}` : `table ${f.table}`, run: (x) => ops.setFilterRule(x, si, c, rule, f.table) };
    }
    case 45: { // sorted: a filtered table or range whole, or only some of its columns (its rows don't move then)
      const f = filters[int(Math.max(1, filters.length))];
      if (!f) return { kind: "sort", name: `sort ${rectA1(q)}${on}`, takes: false, run: (x) => ops.sortBy(x, si, q, [{ col: q.c1 }]) };
      const part = rnd() < 0.5 && f.range.c2 > f.range.c1, c1 = part ? f.range.c1 + int(f.range.c2 - f.range.c1 + 1) : f.range.c1, c2 = part ? c1 : f.range.c2, span = { r1: f.range.r1 + 1, c1, r2: f.range.r2, c2 };
      return { kind: part ? "sort part of a filter" : "sort a filter's rows", name: `sort ${rectA1(span)}${on}`, takes: false, run: (x) => ops.sortBy(x, si, span, [{ col: c1, desc: rnd() < 0.5 }]) };
    }
    case 46: { // Unhide: some rows, or the whole sheet picked
      const whole = rnd() < 0.4, from = whole ? 0 : int(rows), to = whole ? MAX_ROWS - 1 : from + int(6);
      return { kind: "unhide", name: `unhide rows ${from + 1} to ${to + 1}${on}`, takes: false, shows: { sid: sh.id, from, to }, run: (x) => ops.setHidden(x, si, "row", { from, to }, false) };
    }
    case 47: { const r = int(rows); return { kind: "hide", name: `hide row ${r + 1}${on}`, takes: false, run: (x) => ops.setHidden(x, si, "row", [r], true) }; }
    case 37: { const nm = `New${int(1000)}`, d = { r: int(12), c: int(8) }; return { kind: "cut to a new sheet", name: `add ${nm} and cut ${rectA1(q)}${on} to ${a1(d.r, d.c)} there`, takes: true, run: (x) => { const y = ops.addSheet(x, nm); return ops.paste(y, y.sheets.length - 1, d.r, d.c, ops.copy(y, si, q, true)); } }; }
    case 38: { const nm = `R${int(1000)}`, d = { r: int(rows + 4), c: int(cols + 3) }; return { kind: "rename then cut", name: `rename ${sh.name} to ${nm}, cut ${rectA1(q)} there to ${a1(d.r, d.c)} on ${b.sheets[other].name}`, takes: true, run: (x) => { const y = ops.renameSheet(x, si, nm); return ops.paste(y, other, d.r, d.c, ops.copy(y, si, q, true)); } }; }
    case 39: { const r = int(rows + 2), h = 8 + int(70); return { kind: "row height", name: `row ${r + 1} ${h}px${on}`, takes: false, run: (x) => ops.setRowHeight(x, si, [r], h) }; }
    case 40: { const c = int(cols + 2), w = 20 + int(180); return { kind: "column width", name: `column ${c} ${w}px${on}`, takes: false, run: (x) => ops.setColWidth(x, si, [c], w) }; }
    case 41: { const axis = rnd() < 0.5 ? "row" : "col", k = int(axis === "row" ? rows : cols), hide = rnd() < 0.7; return { kind: "hide", name: `${hide ? "hide" : "show"} ${axis} ${k}${on}`, takes: false, ...(axis === "row" && !hide ? { shows: { sid: sh.id, from: k, to: k } } : {}), run: (x) => ops.setHidden(x, si, axis, [k], hide) }; }
    case 42: { // onto (part of) an older array or a spill
      if (!arrays.length) return { kind: "type", name: `type 2 at ${a1(p.r, p.c)}${on}`, takes: true, run: (x) => ops.setInputs(x, si, [{ ...p, text: "2" }]) };
      const t = arrays[int(arrays.length)], d = { r: t.r1 + int(t.r2 - t.r1 + 1), c: t.c1 + int(t.c2 - t.c1 + 1) }, cutting = rnd() < 0.5;
      return { kind: cutting ? "cut onto an array" : "paste onto an array", name: `${cutting ? "cut" : "copy"} ${rectA1(q)}${on} onto ${a1(d.r, d.c)} (the array ${rectA1(t)})`, takes: true, run: (x) => ops.paste(x, si, d.r, d.c, ops.copy(x, si, q, cutting)) };
    }
    case 34: case 35: case 36: { // a whole block something reads (a pivot table's source, a chart's series, sparklines' data, a name, a table, a pivot table itself) cut somewhere
      const blocks = readBlocks(b);
      if (!blocks.length) return { kind: "type", name: `type 1 at ${a1(p.r, p.c)}${on}`, takes: true, run: (x) => ops.setInputs(x, si, [{ ...p, text: "1" }]) };
      const k = blocks[int(blocks.length)], to = rnd() < 0.5 ? k.si : other, d = { r: int(12), c: int(8) };
      return { kind: `cut what a ${k.what} reads${to === k.si ? "" : " to another sheet"}`, name: `cut ${rectA1(k.q)} on ${b.sheets[k.si].name} (what a ${k.what} reads) to ${a1(d.r, d.c)} on ${b.sheets[to].name}`, takes: true, run: (x) => ops.paste(x, to, d.r, d.c, ops.copy(x, k.si, k.q, true)) };
    }
    case 0: case 1: case 2: { const text = TEXTS[int(TEXTS.length)]; return { kind: "type", name: `type ${text || "nothing"} at ${a1(p.r, p.c)}${on}`, takes: true, run: (x) => ops.setInputs(x, si, [{ ...p, text }]) }; }
    case 3: { const at = int(rows + 1), n = 1 + int(2); return { kind: "insert rows", name: `insert ${n} rows at ${at + 1}${on}`, takes: false, run: (x) => ops.shiftCells(x, si, "row", at, n) }; }
    case 4: { const at = int(rows), n = 1 + int(2); return { kind: "delete rows", name: `delete ${n} rows at ${at + 1}${on}`, takes: true, run: (x) => ops.shiftCells(x, si, "row", at, -n) }; }
    case 5: { const at = int(cols + 1); return { kind: "insert columns", name: `insert a column at ${at}${on}`, takes: false, run: (x) => ops.shiftCells(x, si, "col", at, 1) }; }
    case 6: { const at = int(cols); return { kind: "delete columns", name: `delete a column at ${at}${on}`, takes: true, run: (x) => ops.shiftCells(x, si, "col", at, -1) }; }
    case 7: case 8: return { kind: "cut", name: `cut ${rectA1(q)}${on} to ${a1(dest.r, dest.c)}`, takes: true, run: (x) => ops.paste(x, si, dest.r, dest.c, ops.copy(x, si, q, true)) };
    case 9: return { kind: "cut to another sheet", name: `cut ${rectA1(q)}${on} to ${a1(dest.r, dest.c)} on ${b.sheets[other].name}`, takes: true, run: (x) => ops.paste(x, other, dest.r, dest.c, ops.copy(x, si, q, true)) };
    case 10: return { kind: "copy", name: `copy ${rectA1(q)}${on} to ${a1(dest.r, dest.c)}`, takes: true, run: (x) => ops.paste(x, si, dest.r, dest.c, ops.copy(x, si, q)) };
    case 11: return { kind: "copy to another sheet", name: `copy ${rectA1(q)}${on} to ${a1(dest.r, dest.c)} on ${b.sheets[other].name}`, takes: true, run: (x) => ops.paste(x, other, dest.r, dest.c, ops.copy(x, si, q)) };
    case 12: { const what = (["values", "format", "all"] as const)[int(3)]; return { kind: `clear ${what}`, name: `clear ${what} ${rectA1(q)}${on}`, takes: true, run: (x) => ops.clear(x, si, [q], what) }; }
    case 13: return { kind: "clear rules", name: `clear rules from ${rectA1(q)}${on}`, takes: true, run: (x) => clearCf(x, si, [q]) };
    case 14: return { kind: "clear rules", name: `clear the sheet's rules${on}`, takes: true, run: (x) => clearCf(x, si, null) };
    case 15: { const desc = rnd() < 0.5; return { kind: "sort", name: `sort ${rectA1(q)}${desc ? " down" : ""}${on}`, takes: false, run: (x) => ops.sortBy(x, si, q, [{ col: q.c1, desc }]) }; }
    case 16: return { kind: "remove duplicates", name: `remove duplicates in ${rectA1(q)}${on}`, takes: true, run: (x) => ops.removeDuplicates(x, si, q, [q.c1]).book };
    case 17: return { kind: "fill", name: `fill down ${rectA1(q)}${on}`, takes: true, run: (x) => ops.fillDown(x, si, q) };
    case 18: return { kind: "fill", name: `fill right ${rectA1(q)}${on}`, takes: true, run: (x) => ops.fillRight(x, si, q) };
    case 19: { const src = { r1: q.r1, c1: q.c1, r2: q.r1, c2: q.c2 }, to = { ...q, r2: q.r2 + 3 }; return { kind: "fill", name: `fill ${rectA1(src)} over ${rectA1(to)}${on}`, takes: true, run: (x) => ops.fill(x, si, src, to) }; }
    case 20: return { kind: "merge", name: `merge ${rectA1(q)}${on}`, takes: true, run: (x) => ops.merge(x, si, q) };
    case 21: { const mg = sh.merges[int(Math.max(1, sh.merges.length))] ?? q; return { kind: "unmerge", name: `unmerge ${rectA1(mg)}${on}`, takes: true, run: (x) => ops.unmerge(x, si, mg) }; }
    case 22: { const patch = rnd() < 0.5 ? { b: 1 as const } : { fill: "#C6EFCE" }; return { kind: "format", name: `format ${rectA1(q)} ${JSON.stringify(patch)}${on}`, takes: false, run: (x) => ops.format(x, si, [q], patch) }; }
    case 23: { const nm = rnd() < 0.2 ? "Data" : `S${int(1000)}`; return { kind: "rename sheet", name: `rename ${sh.name} to ${nm}`, takes: false, run: (x) => ops.renameSheet(x, si, nm) }; }
    case 24: { const to = int(b.sheets.length); return { kind: "move sheet", name: `move ${sh.name} to ${to}`, takes: false, run: (x) => ops.moveSheet(x, si, to) }; }
    case 25: { const at = int(b.sheets.length + 1); return { kind: "add sheet", name: `add a sheet at ${at}`, takes: false, run: (x) => ops.addSheet(x, undefined, at) }; }
    case 26: return { kind: "delete sheet", name: `delete ${sh.name}`, takes: true, run: (x) => ops.deleteSheet(x, si) };
    case 27: return { kind: "rule", name: `a rule on ${rectA1(q)}${on}`, takes: false, run: (x) => addCf(x, si, [q], rnd() < 0.5 ? { type: "expression", f: [`${a1(q.r1, q.c1 + 1)}>1`], look: { i: 1 } } : { type: "cellIs", op: "between", f: ["1", `$${a1(q.r1, 0).replace(/(\d+)$/, "$$$1")}`], look: { color: "#9C0006" } }) };
    case 28: return { kind: "validation", name: `validation on ${rectA1(q)}${on}`, takes: true, run: (x) => setDv(x, si, [q], rnd() < 0.5 ? { type: "whole", op: "between", f1: "0", f2: "100" } : { type: "custom", f1: `${a1(q.r1, q.c1)}<>""` }) };
    case 29: return { kind: "note", name: `a note at ${a1(p.r, p.c)}${on}`, takes: false, run: (x) => setNote(x, si, p.r, p.c, "fuzz") };
    case 30: return { kind: "link", name: `a link at ${a1(p.r, p.c)}${on}`, takes: true, run: (x) => setLink(x, si, p.r, p.c, rnd() < 0.5 ? { url: "https://example.com/x" } : { loc: `'${sh.name}'!A1` }) };
    case 31: { const nm = `N${int(100)}`; return { kind: "name", name: `name ${nm} for ${rectA1(q)}${on}`, takes: false, run: (x) => setName(x, null, { name: nm, ref: `'${sh.name.replace(/'/g, "''")}'!${rectA1(q).replace(/([A-Z]+)(\d+)/g, "$$$1$$$2")}` }) }; }
    case 32: return t ? { kind: "table edit", name: `table ${t.name}: ${["totals", "rename", "sort", "to a range"][q.r1 % 4]}${on}`, takes: q.r1 % 4 !== 1, run: (x) => { // (the total row's formulas go with it)
      const k = q.r1 % 4;
      return k === 0 ? setTable(x, si, t.id, { totals: !t.totals }) : k === 1 ? setTable(x, si, t.id, { name: `T${int(100)}` }) : k === 2 ? sortTable(x, si, t.id, t.at.c1 + int(t.cols.length), rnd() < 0.5) : convertToRange(x, si, t.id);
    } } : { kind: "table", name: `make a table of ${rectA1(q)}${on}`, takes: true, run: (x) => makeTable(x, si, q, true) };
    // (a table's header row is text: a formula or number there becomes its text, as in Excel)
    default: return { kind: "table", name: `make a table of ${rectA1(q)}${on}`, takes: true, run: (x) => makeTable(x, si, q, rnd() < 0.7) };
  }
}

// ── The helper panel's suggestions ──────────────────────
/** Every cell two workbooks differ in, as "sheet id:row:column", found by reading every cell of both (nothing shared is
 *  skipped): what the helper's preview is held to. */
export function cellsDiffering(a: Book, b: Book): string[] {
  const all = (bk: Book) => {
    const m = new Map<string, string>();
    for (const sh of bk.sheets) eachCell(sh, (r, c, cell) => {
      if (cell.v === null && cell.f === undefined && !cell.s) return;
      m.set(`${sh.id}:${r}:${c}`, JSON.stringify(Object.entries(cell).filter(([, v]) => v !== undefined).sort(([x], [y]) => (x < y ? -1 : 1))));
    });
    return m;
  };
  const x = all(a), y = all(b), out: string[] = [];
  for (const k of new Set([...x.keys(), ...y.keys()])) if (x.get(k) !== y.get(k)) out.push(k);
  return out.sort();
}
/** Whether two workbooks are the same apart from their cells (sheets, tables, rules, names…). */
const sameButCells = (a: Book, b: Book) => same(a.names ?? [], b.names ?? []) && a.sheets.length === b.sheets.length && a.sheets.every((sh, i) => { const { chunks: _x, ...p } = sh, { chunks: _y, ...q } = b.sheets[i]; return same(p, q); });
const HELPER_FORMULAS = ["=1+2", "=SUM(A1:B8)", "=SEQUENCE(3)", "=TRANSPOSE(A1:C1)", "=A1&\"x\"", "=COUNTA(A:A)", "=B2*2"];
const HELPER_WORDS = ["Ann Lee", "bo", "", "42", "=1+1", "Name", "Qty", "x y", "Total"];
/** A suggestion from the helper panel (a formula for a cell, or a cleaned column, some split, some by the sheet's last
 *  column, on a table's header row, in a table column or just under one), previewed; then nothing, an edit elsewhere or
 *  typing in a cell it was worked out from (what the editor puts in first); then put in as the panel puts it in. What
 *  changed must be exactly the preview it put in (its very workbook, the cells it listed, nothing else unless it said
 *  so), or nothing. */
function helperOp(b: Book, rnd: Rng, rep: Report): Op {
  const int = (n: number) => Math.floor(rnd() * n), si = int(b.sheets.length), sh = b.sheets[si];
  let rows = 6, cols = 4;
  eachCell(sh, (r, c) => { if (r < 200 && c < 40) { rows = Math.max(rows, r + 2); cols = Math.max(cols, c + 2); } });
  const t = sh.tables?.length ? sh.tables[int(sh.tables.length)] : null, where = int(10);
  // where it lands: anywhere, the last columns, a table's header row, a table's data, the row under a table
  const r0 = t && where === 2 ? t.at.r1 : t && where === 3 ? t.at.r1 + t.header + int(Math.max(1, t.at.r2 - t.at.r1)) : t && where === 4 ? t.at.r2 + 1 : int(rows);
  const c0 = where === 1 ? MAX_COLS - 1 - int(2) : t && where >= 2 && where <= 4 ? t.at.c1 + int(t.at.c2 - t.at.c1 + 1) : int(cols);
  let plan: Plan | { problem: string }, name: string;
  if (rnd() < 0.4) {
    const f = HELPER_FORMULAS[int(HELPER_FORMULAS.length)];
    plan = formulaPlan(b, si, r0, c0, ops.inputText(b, getCell(sh, r0, c0), { sh, r: r0, c: c0 }), f);
    name = `helper: ${f} for ${a1(r0, c0)} on ${sh.name}`;
  } else {
    const n = 1 + int(5), cells = columnCells(b, si, { r1: r0, c1: c0, r2: r0 + n - 1, c2: c0 });
    const values = cells.map(() => (rnd() < 0.3 ? [HELPER_WORDS[int(HELPER_WORDS.length)], HELPER_WORDS[int(HELPER_WORDS.length)]] : HELPER_WORDS[int(HELPER_WORDS.length)]));
    plan = cleanPlan(b, si, cells, values);
    name = `helper: clean ${a1(r0, c0)}:${a1(r0 + n - 1, c0)} on ${sh.name} to ${JSON.stringify(values)}`;
  }
  let fail: string | null = null, inner: Op | null = null;
  const between = int(3);
  return { kind: "helper", name: `${name}${between === 1 ? ", an edit meanwhile" : between === 2 ? ", typing meanwhile" : ""}`, takes: true, check: () => fail, meanwhile: () => inner, run: (x) => {
    if ("problem" in plan) throw new Error(plan.problem); // refused before anything is worked out (past the last column)
    const p = previewOf(x, plan);
    if ("problem" in p) throw new Error(p.problem);
    let cur = x;
    if (between === 1) { const o = pickOp(x, rnd); try { cur = o.run(x); inner = o; } catch { /* refused: nothing in between */ } }
    if (between === 2 && plan.src.length) { const at = plan.src[int(plan.src.length)], i = x.sheets.findIndex((s) => s.id === plan.sid); try { cur = ops.setInput(x, i, at.r, at.c, "typed meanwhile"); } catch { /* part of an array */ } }
    let s = settle(cur, plan, p), shown = p;
    if (s.kind === "again") {
      shown = s.preview;
      if (shown.base !== cur) fail = "a preview worked out again isn't on the workbook as it is now";
      s = settle(cur, plan, shown);
    }
    tally(rep.ran, `(helper: ${s.kind === "install" ? (shown === p ? "put in" : "worked out again, then put in") : s.kind === "gone" ? "no longer fits" : s.kind})`);
    if (s.kind !== "install") return cur; // nothing of the suggestion goes in
    if (s.book !== shown.next) fail = "what's put in isn't the preview's own workbook";
    const want = shown.changes.map((c) => `${c.sid}:${c.r}:${c.c}`).sort(), got = cellsDiffering(cur, s.book);
    if (JSON.stringify(want) !== JSON.stringify(got)) fail = `the cells that changed (${got.slice(0, 8).join(" ")}${got.length > 8 ? "…" : ""}) aren't the ones previewed (${want.slice(0, 8).join(" ")}${want.length > 8 ? "…" : ""})`;
    else if (!shown.other.length && !sameButCells(cur, s.book)) fail = "something besides the previewed cells changed, and the preview didn't say so";
    return s.book;
  } };
}

/** The blocks the workbook's things read or are: pivot tables' sources and the pivot tables, charts' series, sparklines'
 *  data, names, tables (the edit-sequence test cuts them whole, to another place or sheet). */
function readBlocks(b: Book): { si: number; q: Rect; what: string }[] {
  const out: { si: number; q: Rect; what: string }[] = [];
  const add = (f: string | undefined, home: number, what: string) => {
    if (!f) return;
    for (const r of parse(f).refs) { const si = r.sheet ? sheetIndex(b, r.sheet) : home; if (si >= 0 && r.r2 < 1000 && r.c2 < 200) out.push({ si, q: { r1: r.r1, c1: r.c1, r2: r.r2, c2: r.c2 }, what }); }
  };
  b.sheets.forEach((sh, si) => {
    for (const p of sh.pivots ?? []) { out.push({ si, q: p.at, what: "pivot table (itself)" }); const at = p.src ? parseRect(p.src.ref.replace(/\$/g, "")) : null, ssi = p.src ? sheetIndex(b, p.src.sheet) : -1; if (at && ssi >= 0) out.push({ si: ssi, q: at, what: "pivot table" }); }
    for (const it of sh.drawing?.items ?? []) if (it.k === "chart") for (const x of it.chart.series) { add(x.val?.f, si, "chart"); add(x.cat?.f, si, "chart"); }
    for (const g of sh.spark ?? []) for (const x of g.items) add(x.f, si, "sparkline");
    for (const t of sh.tables ?? []) out.push({ si, q: t.at, what: "table (itself)" });
  });
  for (const n of b.names ?? []) add(n.ref, Math.max(0, b.sheets.findIndex((s) => s.id === n.sid)), "name");
  return out;
}

// ── Every filter's own hidden rows ───────────────────────
type FState = { sid: number; range: Rect; cols: string; rules: Record<number, Rule>; hid: Set<number>; kept: Set<number> };
/** Each filter of the workbook (the sheet's own by its sheet, a table by its id) with the rows it hides, as rows of the sheet. */
function filterStates(b: Book): Map<string, FState> {
  const out = new Map<string, FState>();
  for (const sh of b.sheets) for (const f of filtersOf(sh)) out.set(f.table === undefined ? `sheet ${sh.id}` : `table ${f.table}`, {
    sid: sh.id, range: f.range, cols: JSON.stringify(Object.entries(f.cols).map(([c, x]) => [Number(c) - f.range.c1, x]).sort((x, y) => (x[0] as number) - (y[0] as number))), rules: f.cols,
    hid: new Set([...(f.hid ?? [])].map((o) => f.range.r1 + o)), kept: new Set([...(f.kept ?? [])].map((o) => f.range.r1 + o)),
  });
  return out;
}
/** What a step should leave each filter hiding, worked out here from what it hid before and the edit log alone: rows in
 *  and out move it, a sort or Remove duplicates over every one of its columns carries its rows, a cut that took its
 *  table whole takes it along (to another sheet too), Unhide takes the rows picked out, and nothing else touches it. */
function followed(before: Map<string, FState>, after: Map<string, FState>, log: readonly Edit[], shows?: Op["shows"]): Map<string, { sid: number; hid: Set<number>; kept: Set<number> }> {
  const out = new Map([...before].map(([k, f]) => [k, { sid: f.sid, hid: new Set(f.hid), kept: new Set(f.kept) }]));
  const mapRows = (x: { hid: Set<number>; kept: Set<number> }, to: (r: number) => number | null) => { for (const key of ["hid", "kept"] as const) x[key] = new Set([...x[key]].map(to).filter((r): r is number => r !== null)); };
  for (const e of log) for (const [k, x] of out) {
    if (e.k === "shift" && e.sid === x.sid && e.axis === "row") mapRows(x, (r) => (r < e.at ? r : e.n < 0 && r < e.at - e.n ? null : r + e.n));
    else if (e.k === "sort" && e.sid === x.sid) {
      const q = after.get(k)?.range ?? before.get(k)!.range;
      if (q.c1 >= e.c1 && q.c2 <= e.c2) { const to = new Map(e.from.map((f, i) => [f, e.rows[i]])), drop = new Set(e.drop ?? []); mapRows(x, (r) => (drop.has(r) ? null : to.get(r) ?? r)); }
    } else if (e.k === "move" && e.sid === x.sid && k.startsWith("table")) {
      const q = before.get(k)!.range;
      if (q.r1 >= e.from.r1 && q.r2 <= e.from.r2 && q.c1 >= e.from.c1 && q.c2 <= e.from.c2) { const dr = e.r - e.from.r1; mapRows(x, (r) => r + dr); x.sid = e.to; }
    }
  }
  if (shows) for (const x of out.values()) if (x.sid === shows.sid) mapRows(x, (r) => (r >= shows.from && r <= shows.to ? null : r));
  return out;
}
/** What's wrong with who hides what in a workbook just opened (reviews 13 and 14): each row it hides inside filters
 *  belongs to every one whose criteria hide it (a criterion the editor can't work out: every hidden row in its range,
 *  kept), or, when none hides it now, to every one whose range holds it; a row outside every filter is hidden by hand.
 *  Null: nothing. */
function ownershipProblem(b: Book): string | null {
  const list = (xs: Iterable<number>) => [...xs].sort((x, y) => x - y).map((r) => r + 1).join(",");
  for (const sh of b.sheets) {
    const hidden = new Set([...(sh.hideR ?? []), ...filterHidden(sh)]), fs = filtersOf(sh);
    const info = fs.map((f) => {
      const inRange = ([c]: readonly [number, Rule]) => c >= f.range.c1 && c <= f.range.c2;
      const entries = Object.entries(f.cols).map(([c, x]) => [Number(c), x] as const).filter(inRange), kept = entries.some(([, x]) => x.kept), rules = entries.filter(([, x]) => !x.kept);
      return { f, kept, hides: (r: number) => kept || !rules.every(([c, x]) => { const cell = getCell(sh, r, c); return ops.passes(x, cell, ops.shown(b, cell)); }), want: new Set<number>() };
    });
    const hand = new Set<number>();
    for (const r of hidden) {
      const over = info.filter((x) => r > x.f.range.r1 && r <= x.f.range.r2);
      if (!over.length) { hand.add(r); continue; }
      const hiding = over.filter((x) => x.hides(r));
      for (const x of hiding.length ? hiding : over) x.want.add(r);
    }
    for (const x of info) {
      const got = [...(x.f.hid ?? [])].map((o) => x.f.range.r1 + o), keptGot = [...(x.f.kept ?? [])].map((o) => x.f.range.r1 + o);
      const name = x.f.table === undefined ? `${sh.name}'s filter` : `table ${x.f.table}`;
      if (list(x.want) !== list(got)) return `${name} owns rows ${list(got)} opened again, but should own ${list(x.want)} (those its criteria hide, else every row in its range no filter hides now)`;
      if (list(x.kept ? x.want : []) !== list(keptGot)) return `${name} keeps rows ${list(keptGot)} opened again, but ${x.kept ? `its kept criterion hid ${list(x.want)}` : "it has no kept criterion"}`;
    }
    if (list(hand) !== list(sh.hideR ?? [])) return `${sh.name} has rows ${list(sh.hideR ?? [])} hidden by hand opened again, but the rows outside every filter are ${list(hand)}`;
  }
  return null;
}
/** What's wrong with the filters' hidden rows after a step (null: nothing). */
function filterProblem(b: Book, next: Book, step: Op): string | null {
  const op = step.meanwhile?.() ?? step;
  const before = filterStates(b), after = filterStates(next), want = followed(before, after, (next.log ?? []).slice(b.log?.length ?? 0), op.shows);
  const list = (s: Set<number>) => [...s].sort((x, y) => x - y).map((r) => r + 1).join(",");
  for (const [k, f] of after) {
    const was = before.get(k), w = want.get(k);
    if (!was || !w) continue; // (a filter that's new, or a sheet's filter turned on again)
    const inside = (s: Set<number>) => new Set([...s].filter((r) => r > f.range.r1 && r <= f.range.r2));
    if (op.target === k && op !== step) continue; // (set in a helper step's meanwhile, its cells changed after: not applied again, as in Excel)
    if (op.target === k) {
      // its rules changed: what its criteria give over its own range, the rows a kept criterion hid kept while one is there
      const sh = next.sheets.find((x) => x.id === f.sid)!, kept = Object.values(f.rules).some((x) => x.kept) ? inside(w.kept) : new Set<number>(), hid = new Set(kept);
      const rules = Object.entries(f.rules).map(([c, x]) => [Number(c), x] as const).filter(([c, x]) => !x.kept && c >= f.range.c1 && c <= f.range.c2);
      if (rules.length) for (let r = f.range.r1 + 1; r <= f.range.r2 && r < 2000; r++) if (!rules.every(([c, x]) => { const cell = getCell(sh, r, c); return ops.passes(x, cell, ops.shown(next, cell)); })) hid.add(r);
      if (list(hid) !== list(f.hid) || list(kept) !== list(f.kept)) return `${k}'s rules changed: it hides ${list(f.hid)} (kept ${list(f.kept)}), its criteria give ${list(hid)} (kept ${list(kept)})`;
    } else if (w.sid !== f.sid || list(inside(w.hid)) !== list(f.hid) || list(inside(w.kept)) !== list(f.kept)) {
      return `${k} hides ${list(f.hid)} (kept ${list(f.kept)}) on sheet ${f.sid}, but what it hid, followed through the step, is ${list(inside(w.hid))} (kept ${list(inside(w.kept))}) on sheet ${w.sid}`;
    }
  }
  return null;
}

// ── A sequence ───────────────────────────────────────────
export type Report = { sequences: number; steps: number; ran: Map<string, number>; refused: Map<string, number> };
export const report = (): Report => ({ sequences: 0, steps: 0, ran: new Map(), refused: new Map() });
const tally = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
/** One sequence from `start`; throws (an assertion) at the first step that breaks, naming every step so far. */
export async function sequence(start: { name: string; book: Book }, seed: number, rep: Report, log = false, out?: string, watch?: (b: Book, step: string) => void): Promise<void> {
  const rnd = rngOf(seed), n = 5 + Math.floor(rnd() * 26);
  let b = start.book, h = ops.newHistory();
  const done: string[] = [], why = () => `seed ${seed} (${start.name}) after ${done.join(" → ")}`;
  for (let i = 0; i < n; i++) {
    if (rnd() < 0.1 && h.past.length) {
      const was = projection(b), u = ops.undo(h, b)!;
      done.push("undo"); if (log) console.log(seed, i, "undo");
      const r = ops.redo(u.h, u.book);
      assert.ok(r && projection(r.book) === was, `${why()}: redo gives back what undo took back`);
      h = u.h; b = u.book; rep.steps++; tally(rep.ran, "undo");
      continue;
    }
    const op = rnd() < 0.1 ? helperOp(b, rnd, rep) : pickOp(b, rnd);
    let next: Book;
    try { next = op.run(b); } catch (e) { tally(rep.refused, `${op.kind}: ${(e as Error).message.slice(0, 70)}`); continue; } // refused, as the editor would say
    const broke = op.check?.();
    if (broke) assert.fail(`${why()} → ${op.name}: ${broke}`);
    if (next === b) continue;
    const filters = filterProblem(b, next, op);
    if (filters) assert.fail(`${why()} → ${op.name}: ${filters}`);
    if (log) console.log(seed, i, op.name);
    watch?.(next, op.name);
    done.push(op.name); rep.steps++; tally(rep.ran, op.kind);
    // the save's own checks let it through, and what's saved reads as what the editor holds
    let back: Book;
    // (stored, not squeezed: the zip isn't what's tested)
    try { back = await readOf(await writeXlsx(next, 0)); } catch (e) { assert.fail(`${why()}: the save is refused: ${(e as Error).message}`); }
    const want = projection(next), got = projection(back);
    if (want !== got) assert.fail(`${why()}: opened again it isn't what was saved${diffHint(want, got)}`);
    const owners = ownershipProblem(back);
    if (owners) assert.fail(`${why()}: ${owners}`);
    // (what a cut took to another sheet, tallied: the report says how often each kind went across)
    if (op.kind === "cut to another sheet") for (const [k, of] of [["pivot table", (x: Book["sheets"][number]) => x.pivots?.length ?? 0], ["sparkline", (x: Book["sheets"][number]) => (x.spark ?? []).reduce((n, g) => n + g.items.length, 0)], ["chart or picture", (x: Book["sheets"][number]) => x.drawing?.items.length ?? 0], ["rule", (x: Book["sheets"][number]) => x.cf?.length ?? 0], ["validation", (x: Book["sheets"][number]) => x.dv?.length ?? 0], ["note", (x: Book["sheets"][number]) => x.notes?.length ?? 0]] as const) {
      if (next.sheets.some((sh) => of(sh) > of(b.sheets.find((x) => x.id === sh.id) ?? sh))) tally(rep.ran, `(${k} taken to another sheet)`);
    }
    // an edit that takes nothing away leaves everything at least as many as before
    if (!op.takes) { const was = counts(b), now = counts(next); for (const k of Object.keys(was)) assert.ok((now[k] ?? 0) >= was[k], `${why()}: ${op.kind} lost ${k} (${was[k]} → ${now[k]})`); }
    // undo gives back exactly what was
    const hh = ops.remember(h, b, next), u = ops.undo(hh, next);
    assert.ok(u && projection(u.book) === projection(b), `${why()}: undo gives back what was`);
    h = hh; b = back; // go on from the workbook as opened again (what the editor holds after it reloads the file)
  }
  if (out) { mkdirSync(out, { recursive: true }); writeFileSync(`${out}/fuzz-${seed}-${start.name.replace(/\.xlsx$/, "")}.xlsx`, await writeXlsx(b)); }
  rep.sequences++;
}

// as a worker (test/office-sheet-fuzz.test.ts runs several): its seeds, then what it ran, or the first failure
if (!isMainThread && workerData?.sheetFuzz) {
  const rep = report(), { seeds, out } = workerData as { seeds: number[]; out?: string };
  try { const list = await starts(); for (const seed of seeds) await sequence(startFor(list, seed), seed, rep, false, out); parentPort!.postMessage({ rep }); }
  catch (e) { parentPort!.postMessage({ error: (e as Error)?.message ?? String(e) }); }
}
