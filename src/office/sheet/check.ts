// The last look before an .xlsx is saved: anything wrong that an edit brought in refuses the save with a plain message,
// and nothing is written (the file on disk stays as it was). The same idea as Presentations' (deck/pptx/check.ts):
//  (a) every part written or changed is well-formed XML with every prefix declared in scope (src/office/xml-check.ts),
//      every r:id it uses is one of its own relationships, every range in it (sqref, ref, a defined name's) sits
//      inside A1:XFD1048576, and every shared string and cell format a sheet uses is there;
//  (b) the package holds together: every relationship's target is there and no two relationships in a part share an
//      id; every part has a content type; the workbook's sheets have their own sheetIds, names and r:ids, each
//      reaching a sheet.
// A problem the opened file already had isn't held against the edit: only new ones refuse a save, counted occurrence
// by occurrence (two of a thing the file had once lets one through and refuses the other).
// And (c) the content check: the package can be sound and still have lost cells. Per sheet, what the file had (cells
// holding something, conditional formatting rules, validation rules, tables, merged blocks, links) and the workbook's
// defined names are counted in the opened file and in what would be written. Whatever fewer there are must be accounted
// for by the editor's own changes: what it holds now against what it read (cleared cells, deleted rows, columns, names,
// rules, tables; a deleted sheet's whole content). A drop beyond that is something the reader or the writer lost, and
// refuses the save.
// And (d) the check by position and value (placeProblem): what the file had where, against what was read; what the
// editor holds where, against what would be written; and every cell and anchor (a link, a note, a comment) nobody
// edited, against where the editor's own moves put it (inserted and deleted rows and columns, sorts: the edit log). A
// cell read in the wrong place, written in the wrong place or left behind by a move refuses the save. Pure; runs in Node.
import { checkXml } from "../xml-check.ts";
import { decodeStrict, decodeXml, encodingProblem } from "../xml-text.ts";
import { formulaLimits, tokens } from "./formula.ts";
import { MAX_COLS, MAX_ROWS, a1, colIndex, eachCell, pushAll, type Book, type Cell, type Edit, type Sheet } from "./model.ts";
import { headersFixed } from "./table.ts";
import { XML_WS, isSheetData, kid, xmlTrim, kids, local, parse, xbool, type El } from "./xml.ts";
import { MAIN_NS, plainOf, readRels, relKind, resolvePart, serialOfIso, walkCells, type Files, type RawCell } from "./xlsx-read.ts";

const R_NS = new Set(["http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://purl.oclc.org/ooxml/officeDocument/relationships"]);
const SHEETISH = new Set(["worksheet", "chartsheet", "dialogsheet", "macrosheet", "xlMacrosheet", "xlIntlMacrosheet"]);
/** A part's text in the encoding its bytes give (the shared decoder: a UTF-16 part reads as itself). */
const textOf = (files: Files, p: string): string | null => { const b = files[p]; return b ? decodeXml(b) : null; };
const isXmlPart = (n: string) => /\.(xml|rels)$/i.test(n);
const ownerOfRels = (rels: string) => { const m = /^(.*?)_rels\/(.+)\.rels$/.exec(rels); return m ? `${m[1]}${m[2]}` : null; };
const tryParse = (s: string): El | null => { try { return parse(s); } catch { return null; } };

// ── The package as a whole ───────────────────────────────
/** Content types: the parts named one, and the extensions that have a default. */
function contentTypes(files: Files): { named: Set<string>; exts: Set<string> } {
  const src = textOf(files, "[Content_Types].xml"), root = src ? tryParse(src) : null;
  return {
    named: new Set(kids(root ?? undefined, "Override").map((o) => (o.a.PartName ?? "").replace(/^\/+/, "").toLowerCase())),
    exts: new Set(kids(root ?? undefined, "Default").map((d) => (d.a.Extension ?? "").toLowerCase())),
  };
}
/** Every problem with how the package holds together, each as a plain sentence (the same problem, the same words). */
export function packageProblems(files: Files): string[] {
  const out: string[] = [];
  const all = Object.keys(files).filter((n) => !n.endsWith("/")), set = new Set(all);
  const ct = contentTypes(files);
  for (const n of all) {
    if (n === "[Content_Types].xml") continue;
    const ext = n.slice(n.lastIndexOf(".") + 1).toLowerCase();
    if (!ct.named.has(n.toLowerCase()) && !ct.exts.has(ext)) out.push(`${n} has no content type`);
  }
  for (const rn of all.filter((n) => n.endsWith(".rels"))) {
    const owner = ownerOfRels(rn);
    if (owner === null || (owner && !set.has(owner))) continue;
    const src = textOf(files, rn), root = src ? tryParse(src) : null, ids = new Set<string>();
    for (const r of kids(root ?? undefined, "Relationship")) {
      const id = r.a.Id ?? "";
      if (ids.has(id)) out.push(`${rn} has two relationships with the id ${id}`);
      ids.add(id);
      if (r.a.TargetMode === "External" || !r.a.Target) continue;
      const part = resolvePart(owner, r.a.Target);
      if (!set.has(part)) out.push(`${owner || "the package"} points at ${part}, which isn't there (${id})`);
    }
  }
  // the workbook's list of sheets
  const wb = readRels(files, "").find((r) => relKind(r.type) === "officeDocument")?.target;
  const wbSrc = wb ? textOf(files, wb) : null, wbRoot = wbSrc ? tryParse(wbSrc) : null;
  if (wb && wbRoot) {
    const rels = readRels(files, wb), sheetIds = new Set<string>(), names = new Set<string>(), rids = new Set<string>();
    for (const s of kids(kid(wbRoot, "sheets"), "sheet")) {
      const name = s.a.name ?? "", rid = Object.entries(s.a).find(([k]) => local(k) === "id" && k.includes(":"))?.[1] ?? "";
      if (sheetIds.has(s.a.sheetId ?? "")) out.push(`two sheets share the sheetId ${s.a.sheetId}`);
      sheetIds.add(s.a.sheetId ?? "");
      if (names.has(name.toLowerCase())) out.push(`two sheets share the name "${name}"`);
      names.add(name.toLowerCase());
      if (rids.has(rid)) out.push(`two sheets use the same relationship ${rid}`);
      rids.add(rid);
      const rel = rels.find((r) => r.id === rid);
      if (!rel || rel.external || !SHEETISH.has(relKind(rel.type)) || !set.has(rel.target)) out.push(`the sheet "${name}" doesn't reach a sheet (${rid || "no relationship"})`);
    }
  }
  return out;
}

// ── One part ─────────────────────────────────────────────
/** The r:ids a part uses that aren't among its relationships (`attr="value"` each; an empty one is allowed). */
function danglingRids(files: Files, part: string, root: El): string[] {
  const ids = new Set(readRels(files, part).map((r) => r.id)), out: string[] = [];
  const walk = (e: El, scope: ReadonlySet<string>) => {
    let here = scope;
    for (const [k, v] of Object.entries(e.a)) if (k.startsWith("xmlns:") && R_NS.has(v)) { if (here === scope) here = new Set(scope); (here as Set<string>).add(k.slice(6)); }
    for (const [k, v] of Object.entries(e.a)) { const i = k.indexOf(":"); if (i > 0 && here.has(k.slice(0, i)) && v && !ids.has(v)) out.push(`${part} refers to ${k}="${v}", which it has no relationship for`); }
    for (const k of e.k) walk(k, here);
  };
  walk(root, new Set());
  return out;
}
const colNum = (s: string) => { let n = 0; for (const ch of s.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n; };
const CELLISH = /^\$?([A-Za-z]{1,4})?\$?(\d+)?$/;
/** Is one end of a range ("B7", "$XFD$1048576", "C", "12") past the sheet's last row or column? */
function pastEdge(end: string): boolean {
  const m = CELLISH.exec(end);
  if (!m || (!m[1] && !m[2])) return false; // not a cell: someone else's syntax, not ours to judge
  return (!!m[1] && colNum(m[1]) > MAX_COLS) || (!!m[2] && (Number(m[2]) < 1 || Number(m[2]) > MAX_ROWS));
}
const rangeBad = (item: string) => item.split(":").some(pastEdge);
/** Ranges in a sheet or table part past the sheet's edge: sqref and ref attributes, topLeftCell, and xm:sqref text. */
function edgeProblems(part: string, root: El): string[] {
  const out: string[] = [];
  const walk = (e: El) => {
    for (const [k, v] of Object.entries(e.a)) {
      const ln = local(k);
      if (ln !== "sqref" && ln !== "ref" && ln !== "topLeftCell") continue;
      for (const item of v.split(XML_WS).filter(Boolean)) if (rangeBad(item)) out.push(`${part} has a range past the edge of the sheet (${item})`);
    }
    if (local(e.n) === "sqref") for (const item of e.t.split(XML_WS).filter(Boolean)) if (rangeBad(item)) out.push(`${part} has a range past the edge of the sheet (${item})`);
    for (const k of e.k) walk(k);
  };
  walk(root);
  return out;
}
/** A defined name's references past the sheet's edge, read through the formula tokenizer so text in quotes isn't read. */
function nameEdgeProblems(part: string, root: El): string[] {
  const out: string[] = [];
  for (const d of kids(kid(root, "definedNames"), "definedName")) {
    const f = d.t, blank = tokens(f).map((t) => (t.k === "str" ? " ".repeat(t.s.length) : t.s)).join("");
    for (const m of blank.matchAll(/!(\$?[A-Za-z]{1,4}\$?\d+(?::\$?[A-Za-z]{1,4}\$?\d+)?)/g)) if (rangeBad(m[1])) out.push(`${part} has a name (${d.a.name}) with a range past the edge of the sheet (${m[1]})`);
  }
  return out;
}
const XM = "http://schemas.microsoft.com/office/excel/2006/main";
const FORMULA_ELS = new Set(["definedName", "formula", "formula1", "formula2", "calculatedColumnFormula", "totalsRowFormula"]);
/** Formulas outside cells that Excel can't read (a function given too few or too many values, too long, too deep):
 *  a defined name's, a rule's, a validation's, a table column's (SpreadsheetML's elements, by namespace and local
 *  name) and newer Excel's xm:f, as formulaLimits judges them. Excel calls such a file damaged and repairs it. */
function ruleFormulaProblems(part: string, root: El): string[] {
  const out: string[] = [];
  const walk = (e: El) => {
    const ln = local(e.n);
    if ((MAIN_NS.has(e.u) && FORMULA_ELS.has(ln)) || (e.u === XM && ln === "f")) {
      const why = e.t ? formulaLimits(unXs(e.t)) : null;
      if (why) out.push(`${part} has a formula Excel can't read (${why})`);
    }
    for (const k of e.k) walk(k);
  };
  walk(root);
  return out;
}
/** The shared strings and cell formats a sheet uses that the package hasn't got (one line per missing index), and the
 *  formulas' ranges past the sheet's edge; read through the XML scanner, cell by cell (walkCells). */
function indexProblems(part: string, src: string, root: El, strings: number, formats: number): string[] {
  const sst = new Set<number>(), fmt = new Set<number>(), out: string[] = [];
  const style = (v: string | undefined) => { if (v !== undefined && /^\d+$/.test(v) && Number(v) >= formats) fmt.add(Number(v)); };
  for (const col of kids(kid(root, "cols"), "col")) style(col.a.style);
  const data = kid(root, "sheetData");
  if (data) walkCells(src, data.i, data.j, data.m, (a) => style(a.s), (c) => {
    style(c.a.s);
    if (c.a.t === "s" && c.v !== null && /^\d+$/.test(xmlTrim(c.v)) && Number(c.v) >= strings) sst.add(Number(c.v));
    const ref = c.f?.a.ref;
    if (ref) for (const item of ref.split(XML_WS).filter(Boolean)) if (rangeBad(item)) out.push(`${part} has a range past the edge of the sheet (${item})`);
    // a formula Excel can't read (a function given too few or too many values…): Excel calls the file damaged. (Said
    // without its cell, so one the opened file had is still the same problem after rows go in above it.)
    const why = c.f && c.f.text && c.f.a.t !== "dataTable" ? formulaLimits(unXs(c.f.text)) : null;
    if (why) out.push(`${part} has a formula Excel can't read (${why})`);
  });
  return [...out, ...[...sst].map((i) => `${part} uses shared string ${i}, which isn't there`), ...[...fmt].map((i) => `${part} uses cell format ${i}, which isn't there`)];
}
/** How many shared strings and cell formats a package has. */
function counts(files: Files, wb: string | undefined): { strings: number; formats: number } {
  const rels = wb ? readRels(files, wb) : [];
  const sstP = rels.find((r) => relKind(r.type) === "sharedStrings")?.target, stP = rels.find((r) => relKind(r.type) === "styles")?.target;
  const sst = sstP ? textOf(files, sstP) : null, st = stP ? textOf(files, stP) : null;
  const sstRoot = sst ? tryParse(sst) : null, strings = sstRoot ? kids(sstRoot, "si").length : 0;
  const xfs = st ? tryParse(st) : null;
  return { strings, formats: Math.max(1, kids(kid(xfs ?? undefined, "cellXfs"), "xf").length) };
}
/** Every problem in one part (beyond its being well-formed). */
function partProblems(files: Files, part: string, src: string, root: El, wb: string | undefined, n: { strings: number; formats: number }): string[] {
  const out = part.endsWith(".rels") ? [] : danglingRids(files, part, root);
  if (["worksheet", "table"].includes(local(root.n))) pushAll(out, edgeProblems(part, root));
  if (part === wb) pushAll(out, nameEdgeProblems(part, root));
  pushAll(out, ruleFormulaProblems(part, root));
  if (local(root.n) === "worksheet") pushAll(out, indexProblems(part, src, root, n.strings, n.formats));
  return out;
}

// ── The check ────────────────────────────────────────────
const tally = (xs: string[]) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m; };
/** The problems in `now` beyond what `had` allowed, occurrence by occurrence. */
function beyond(now: string[], had: Map<string, number>): string[] {
  const left = new Map(had), out: string[] = [];
  for (const x of now) { const k = left.get(x) ?? 0; if (k > 0) left.set(x, k - 1); else out.push(x); }
  return out;
}
const opened = new WeakMap<Files, Map<string, number>>();
const refused = (why: string) => `This workbook wasn't saved: ${why}. Nothing was written, so the file is as it was; undo the last change and try again.`;
const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** Why this save mustn't happen, in a plain sentence, or null when it's fine. `base` is the package as opened (or the
 *  blank one a new workbook starts from), `out` what would be written. */
export function saveProblem(base: Files, out: Files): string | null {
  const wbOut = readRels(out, "").find((r) => relKind(r.type) === "officeDocument")?.target;
  const wbBase = readRels(base, "").find((r) => relKind(r.type) === "officeDocument")?.target;
  let nOut: { strings: number; formats: number } | null = null, nBase: { strings: number; formats: number } | null = null;
  // (a) every part written or changed
  for (const part of Object.keys(out)) {
    if (!isXmlPart(part) || same(out[part], base[part])) continue;
    // its bytes decode cleanly in the encoding they give, and its declaration (if any) says that encoding
    const strict = decodeStrict(out[part]), enc = strict.problem;
    if (enc && (!base[part] || !encodingProblem(base[part]))) return refused(`${part} came out in the wrong encoding (${enc})`);
    const src = strict.text ?? textOf(out, part)!, bad = checkXml(src);
    if (bad) {
      const was = base[part] ? checkXml(textOf(base, part)!) : null;
      if (!was) return refused(`${part} came out as broken XML (${bad})`);
      continue; // it was broken in the file as opened: not this save's doing
    }
    const root = parse(src, isSheetData); // the cells are read streaming (walkCells), not as a tree
    nOut ??= counts(out, wbOut);
    const now = partProblems(out, part, src, root, wbOut, nOut);
    if (!now.length) continue;
    let had = new Map<string, number>();
    const old = base[part] ? textOf(base, part) : null;
    if (old && !checkXml(old)) { nBase ??= counts(base, wbBase); had = tally(partProblems(base, part, old, parse(old, isSheetData), wbBase, nBase)); }
    const fresh = beyond(now, had);
    if (fresh.length) return refused(`${fresh[0]}${fresh.length > 1 ? ` (and ${fresh.length - 1} more)` : ""}`);
  }
  // (b) nothing new wrong with how the package holds together
  let had = opened.get(base);
  if (!had) opened.set(base, (had = tally(packageProblems(base))));
  const fresh = beyond(packageProblems(out), had);
  if (fresh.length) return refused(`${fresh[0]}${fresh.length > 1 ? ` (and ${fresh.length - 1} more)` : ""}`);
  return null;
}

// ── What the file has, against what the editor did ───────
type Counts = { cells: number; cf: number; dv: number; tables: number; merges: number; links: number };
const KINDS: [keyof Counts, string, string][] = [["cells", "cell", "cells"], ["cf", "conditional formatting rule", "conditional formatting rules"], ["dv", "validation rule", "validation rules"], ["tables", "table", "tables"], ["merges", "merged block", "merged blocks"], ["links", "link", "links"]];
/** What a worksheet part holds, counted from its XML (SpreadsheetML's elements by local name, whatever the prefix). */
// a part's bytes are read once: the opened file's parts stay the same objects from save to save
const countCache = new WeakMap<Uint8Array, Counts>(), printCache = new WeakMap<Uint8Array, Map<number, string>>();
function fileCounts(files: Files, part: string, strings: () => readonly string[], d1904: boolean): Counts {
  const bytes = files[part], hit = countCache.get(bytes);
  if (hit) return hit;
  const xml = textOf(files, part)!, root = parse(xml, isSheetData);
  const count = (list: string, item: string) => kids(root, list).reduce((k, el) => k + kids(el, item).length, 0);
  const out = {
    cells: printsOf(files, part, strings, d1904).size,
    cf: count("conditionalFormatting", "cfRule"), dv: count("dataValidations", "dataValidation"), tables: count("tableParts", "tablePart"),
    merges: count("mergeCells", "mergeCell"), links: count("hyperlinks", "hyperlink"),
  };
  countCache.set(bytes, out);
  return out;
}
/** A worksheet part's cells by place (filePrints), read once per part. */
function printsOf(files: Files, part: string, strings: () => readonly string[], d1904: boolean): Map<number, string> {
  const bytes = files[part];
  let hit = printCache.get(bytes);
  if (!hit) printCache.set(bytes, (hit = filePrints(textOf(files, part)!, strings(), d1904)));
  return hit;
}
/** What the editor holds for a sheet, counted the way the writer writes it. */
function modelCounts(sh: Sheet): Counts {
  let cells = 0;
  eachCell(sh, (_r, _c, cell) => { if (cell.v !== null || cell.f !== undefined || cell.fx) cells++; });
  return {
    cells, cf: (sh.cf ?? []).filter((b) => b.ranges.length).reduce((k, b) => k + b.rules.filter((r) => !r.x14).length, 0),
    dv: (sh.dv ?? []).filter((d) => !d.x14 && d.ranges.length).length, tables: sh.tables?.length ?? 0, merges: sh.merges.length, links: sh.links?.length ?? 0,
  };
}
const userNames = (list: readonly { name: string }[] | undefined) => (list ?? []).filter((n) => !/^_xlnm\./i.test(n.name)).length;
function fileNames(files: Files): number {
  const wb = readRels(files, "").find((r) => relKind(r.type) === "officeDocument")?.target, src = wb ? textOf(files, wb) : null, root = src ? tryParse(src) : null;
  return root ? userNames(kids(kid(root, "definedNames"), "definedName").map((d) => ({ name: d.a.name ?? "" }))) : 0;
}
const some = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** Why this save would lose content nobody deleted, in a plain sentence, or null. `book` is what the editor holds (its
 *  pkg says what was read), `base` the opened package, `out` what would be written. */
export function contentProblem(book: Book, base: Files, out: Files): string | null {
  const pkg = book.pkg;
  if (!pkg) return null;
  const d19 = !!pkg.date1904, baseStrings = stringsOf(base, pkg), outStrings = stringsOf(out, pkg);
  for (const sh of book.sheets) {
    const src = pkg.sheets.get(sh.id), was = pkg.loaded.get(sh.id);
    if (!src || !was || out[src.path] === base[src.path]) continue; // a new sheet, or one written back as it was
    const before = base[src.path] ? textOf(base, src.path) : null, after = out[src.path] ? textOf(out, src.path) : null;
    if (!before) continue;
    const had = fileCounts(base, src.path, baseStrings, d19), has = after ? fileCounts(out, src.path, outStrings, d19) : { cells: 0, cf: 0, dv: 0, tables: 0, merges: 0, links: 0 };
    const then = modelCounts(was), now = modelCounts(sh);
    for (const [k, one, many] of KINDS) {
      const lost = had[k] - has[k] - (then[k] - now[k]); // what's gone from the file beyond what the editor took away
      if (lost > 0) return refused(`${sh.name} would lose ${some(lost, one, many)} that weren't deleted here`);
    }
  }
  const lost = fileNames(base) - fileNames(out) - (userNames(pkg.defined ?? []) - userNames(book.names));
  if (lost > 0) return refused(`it would lose ${some(lost, "defined name", "defined names")} that weren't deleted here`);
  return null;
}

// ── Where everything is, and what it says ───────────────
const CELL_MAX = 32767;
/** What a cell says, the same way for the file and the editor: "f" for a formula (its text moves with the cells), else
 *  its value ("n:1.5", "s:text", "b:1", "e" for any error). Null: nothing in it. */
function cellPrint(cell: Cell | undefined): string | null {
  if (!cell) return null;
  if (cell.f !== undefined || cell.fx) return "f";
  const v = cell.v;
  if (v === null) return null;
  if (cell.e) return "e";
  if (typeof v === "number") return `n:${Number.isFinite(v) ? v : 0}`;
  if (typeof v === "boolean") return `b:${v ? 1 : 0}`;
  return `s:${v.length > CELL_MAX ? v.slice(0, CELL_MAX) : v}`;
}
const KEY = 16384, keyOf = (r: number, c: number) => r * KEY + c, addr = (k: number) => a1(Math.floor(k / KEY), k % KEY);
/** Every cell of a worksheet part that holds something, by place, as the file says it (its own reading of addresses and
 *  values, through the XML scanner). */
function filePrints(xml: string, strings: readonly string[], d1904: boolean): Map<number, string> {
  const out = new Map<number, string>(), root = parse(xml, isSheetData), data = kid(root, "sheetData");
  if (!data) return out;
  let r = -1, c = -1;
  walkCells(xml, data.i, data.j, data.m, (a) => { r = a.r && /^\d+$/.test(a.r) ? Number(a.r) - 1 : r + 1; c = -1; }, (raw) => {
    const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(raw.a.r ?? "");
    if (m) { c = colIndex(m[1].toUpperCase()); r = Number(m[2]) - 1; } else c++;
    if (r < 0 || c < 0 || r >= MAX_ROWS || c >= MAX_COLS) return;
    const p = rawPrint(raw, strings, d1904);
    if (p !== null) out.set(keyOf(r, c), p);
  });
  return out;
}
/** What a cell of the file says (cellPrint's form), read the way the reader reads it: a formula; else its value by its
 *  type (shared string, inline string, formula string, boolean, error, ISO date, number). Null: nothing the reader keeps. */
function rawPrint(raw: RawCell, strings: readonly string[], d1904: boolean): string | null {
  const t = raw.a.t ?? "n", v = raw.v;
  if (raw.f) return "f";
  if (t === "s") return `s:${strings[Number(v)] ?? ""}`;
  if (t === "inlineStr") return raw.is ? `s:${plainOf(raw.is)}` : null;
  if (t === "str") return `s:${v === null ? "" : unXs(v)}`;
  if (t === "b") return v === null ? null : `b:${xbool(v) ? 1 : 0}`;
  if (t === "e") return v === null ? null : "e";
  if (t === "d") { const n = v === null ? null : serialOfIso(v, d1904); return v === null ? null : n !== null ? `n:${n}` : `s:${v}`; }
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? `n:${n}` : `s:${v}`;
}
const unXs = (s: string) => (s.includes("_x") ? s.replace(/_x([0-9A-Fa-f]{4})_/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))) : s);
/** The shared strings of a package, as text. */
function sharedTexts(files: Files): string[] {
  const wb = readRels(files, "").find((r) => relKind(r.type) === "officeDocument")?.target;
  const p = wb ? readRels(files, wb).find((r) => relKind(r.type) === "sharedStrings")?.target : undefined, src = p ? textOf(files, p) : null, root = src ? tryParse(src) : null;
  return root ? kids(root, "si").map(plainOf) : [];
}
/** Where a cell of a sheet went through the editor's own moves since the file was read (null: deleted with its row,
 *  column or sheet). */
function mover(log: readonly Edit[], sid: number): (r: number, c: number) => [number, number] | null {
  const mine = log.filter((e) => (("sid" in e && e.sid === sid) && (e.k === "shift" || e.k === "sort" || e.k === "drop" || e.k === "move")) || (e.k === "move" && e.to === sid));
  const sorts = new Map(mine.filter((e): e is Extract<Edit, { k: "sort" }> => e.k === "sort").map((e) => [e, { to: new Map(e.from.map((f, i) => [f, e.rows[i]])), drop: new Set(e.drop ?? []) }]));
  return (r, c) => {
    for (const e of mine) {
      if (e.k === "drop") return null;
      if (e.k === "shift") {
        const p = e.axis === "row" ? r : c, end = e.at - e.n;
        if (e.n < 0 && p >= e.at && p < end) return null;
        const q = p >= e.at ? p + e.n : p;
        if (q < 0 || q >= (e.axis === "row" ? MAX_ROWS : MAX_COLS)) return null;
        if (e.axis === "row") r = q; else c = q;
      } else if (e.k === "sort" && c >= e.c1 && c <= e.c2) { const s = sorts.get(e)!; if (s.drop.has(r)) return null; const to = s.to.get(r); if (to !== undefined) r = to; }
      else if (e.k === "move") {
        // cut and paste: a cell of the block goes along (off this sheet: gone from it); one it was pasted over is gone
        const dr = e.r - e.from.r1, dc = e.c - e.from.c1, inFrom = e.sid === sid && r >= e.from.r1 && r <= e.from.r2 && c >= e.from.c1 && c <= e.from.c2;
        if (inFrom) { if (e.to !== sid) return null; r += dr; c += dc; }
        else if (e.to === sid && r >= e.from.r1 + dr && r <= e.from.r2 + dr && c >= e.from.c1 + dc && c <= e.from.c2 + dc) return null;
      }
    }
    return [r, c];
  };
}
/** The shared strings a package's cells read through, as text, read once (the opened file's from what was read). */
function stringsOf(files: Files, pkg: NonNullable<Book["pkg"]>): () => readonly string[] {
  let got: readonly string[] | null = null;
  return () => (got ??= files === pkg.files && pkg.sst?.text ? pkg.sst.text : sharedTexts(files));
}
/** Whether what was read from a sheet (its cells as loaded) is what its part says, place by place: done once for each
 *  opened sheet (null when it is). A spilled value is the formula's, worked out again on opening (as is a legacy
 *  array's block): not compared. */
const readChecked = new WeakMap<Sheet, string | null>();
function readCheck(name: string, was: Sheet, file: ReadonlyMap<number, string>): string | null {
  const spilled = new Set<number>();
  eachCell(was, (r, c, cell) => {
    if (cell.g) spilled.add(keyOf(r, c));
    const q = cell.a ? /^([A-Za-z]{1,3})(\d+)(?::([A-Za-z]{1,3})(\d+))?$/.exec(cell.a.replace(/\$/g, "")) : null;
    if (q) { const r2 = Number(q[4] ?? q[2]) - 1, c2 = colIndex((q[3] ?? q[1]).toUpperCase()); for (let rr = r; rr <= Math.min(r2, r + 20000); rr++) for (let cc = c; cc <= Math.min(c2, c + 500); cc++) if (rr !== r || cc !== c) spilled.add(keyOf(rr, cc)); }
  });
  for (const [k, p] of file) {
    if (spilled.has(k)) continue;
    const r = Math.floor(k / KEY), cell = was.chunks.get(r >> 6)?.get(((r & 63) << 14) | (k % KEY));
    if (cellPrint(cell) !== p) return refused(`${name}!${addr(k)} isn't where the file had it (what was read there differs from the file)`);
  }
  let stray: number | null = null;
  eachCell(was, (r, c, cell) => { if (stray === null && !spilled.has(keyOf(r, c)) && cellPrint(cell) !== null && !file.has(keyOf(r, c))) stray = keyOf(r, c); });
  return stray !== null ? refused(`${name}!${addr(stray)} isn't where the file had it (the file has nothing there)`) : null;
}
/** Why this save would put something in the wrong place, in a plain sentence, or null. */
export function placeProblem(book: Book, base: Files, out: Files): string | null {
  const pkg = book.pkg;
  if (!pkg) return null;
  const log = book.log ?? [], d19 = !!pkg.date1904, baseStrings = stringsOf(base, pkg), outStrings = stringsOf(out, pkg);
  for (const sh of book.sheets) {
    const src = pkg.sheets.get(sh.id), was = pkg.loaded.get(sh.id);
    if (!src || !was || was === sh && out[src.path] === base[src.path]) continue;
    // (1) what the file had where, against what was read
    if (out[src.path] !== base[src.path] && base[src.path] && !readChecked.has(was)) {
      const why = readCheck(sh.name, was, printsOf(base, src.path, baseStrings, d19));
      readChecked.set(was, why);
    }
    const read = readChecked.get(was);
    if (read) return read;
    // (2) what the editor holds where, against what would be written
    if (out[src.path] !== base[src.path] && out[src.path]) {
      const written = printsOf(out, src.path, outStrings, d19), now = headersFixed(sh), want = new Map<number, string>();
      eachCell(now, (r, c, cell) => { const p = cellPrint(cell); if (p !== null) want.set(keyOf(r, c), p); });
      for (const [k, p] of want) if (written.get(k) !== p) return refused(`${sh.name}!${addr(k)} would be written wrong or in the wrong place`);
      for (const k of written.keys()) if (!want.has(k)) return refused(`${sh.name}!${addr(k)} would be written where the editor has nothing`);
    }
    // (3) every cell and anchor nobody edited, against where the editor's own moves put it
    if (was !== sh) {
      const move = mover(log, sh.id), from = new Map<Cell, number>();
      eachCell(was, (r, c, cell) => { if (cellPrint(cell) !== null) from.set(cell, keyOf(r, c)); });
      let bad: [number, number] | null = null;
      eachCell(sh, (r, c, cell) => {
        if (bad) return;
        const k0 = from.get(cell);
        if (k0 === undefined) return;
        const to = move(Math.floor(k0 / KEY), k0 % KEY);
        if (!to || to[0] !== r || to[1] !== c) bad = [k0, keyOf(r, c)];
      });
      if (bad) return refused(`${sh.name}!${addr(bad[0])} moved to ${addr(bad[1])}, where no edit put it`);
      const anchored = <T>(list0: readonly T[] | undefined, list1: readonly T[] | undefined, at: (x: T) => [number, number] | null, key: (x: T) => string, what: string): string | null => {
        for (const x of list0 ?? []) {
          const p = at(x);
          if (!p) continue;
          const to = move(p[0], p[1]);
          if (!to || (to[0] === p[0] && to[1] === p[1])) continue;
          const same = (list1 ?? []).filter((y) => key(y) === key(x)).map(at);
          if (same.some((q) => q && q[0] === to[0] && q[1] === to[1])) continue;
          if (same.some((q) => q && q[0] === p[0] && q[1] === p[1])) return refused(`the ${what} on ${sh.name}!${a1(p[0], p[1])} didn't move with its cell (it belongs on ${a1(to[0], to[1])})`);
        }
        return null;
      };
      const linkAt = (l: NonNullable<Sheet["links"]>[number]): [number, number] | null => (l.at.r1 === l.at.r2 && l.at.c1 === l.at.c2 ? [l.at.r1, l.at.c1] : null);
      const why = anchored(was.links, sh.links, linkAt, (l) => JSON.stringify([l.url ?? null, l.loc ?? null, l.tip ?? null, l.display ?? null]), "link")
        ?? anchored(was.notes, sh.notes, (n) => [n.r, n.c], (n) => JSON.stringify([n.text, n.author ?? null]), "note")
        ?? anchored(was.threads, sh.threads, (t) => [t.r, t.c], (t) => JSON.stringify(t.items.map((i) => i.id)), "comment");
      if (why) return why;
    }
  }
  return null;
}
