// The spreadsheet editor: our own grid (Grid.tsx) over our own engine (model / formula / engine / ops), reading and
// writing .xlsx and .csv (io.ts). This file is the part a person touches: the toolbar, the formula bar, the keyboard,
// the clipboard, sheet tabs and saving. Every change goes through one door (`change`), which is what undo, autosave
// and the cell cap hang off. `readOnly` draws the grid and the tabs only (a preview): nothing edits, nothing saves.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlignCenter, AlignLeft, AlignRight, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, ArrowDownAZ, ArrowDownZA, Baseline, Bold, Check, ChevronDown,
  ChartColumn, ImagePlus, RefreshCw, Sparkles, Table2, Printer, Link2, Search, Sigma, DecimalsArrowLeft, DecimalsArrowRight, Download, Filter as FilterIcon, Grid2x2, Highlighter, Italic, ListChecks, Loader2, MessageSquareText, StickyNote, PaintBucket,
  DollarSign, Percent, Paintbrush, Redo2, Rows3, Snowflake, Strikethrough, TableCellsMerge, Underline, Undo2, WrapText, X as XIcon,
} from "lucide-react";
import { Empty, IconButton } from "../../components/ui";
import { openMenu, openMenuAt, openMenuFrom, type MenuItem } from "../../components/ContextMenu";
import { confirmBox, promptBox } from "../../components/Dialog";
import { toolbarKeysTo } from "../keys";
import { toast, useStore } from "../../lib/store";
import { usePhone } from "../../lib/viewport";
import { IMAGE_MAX_EDGE, OS_AUTHOR, SHEET_MAX_CELLS, stemOf } from "../../lib/office";
import type { EditorProps } from "../Tab";
import { OfficeBar, OfficeNotices, useSaveKey, useSaver, type OfficeFile } from "../file";
import { MAX_COLS, MAX_ROWS, a1, rectA1, baseFont, bounds, colName, colWidth, countCells, eachIn, filterHidden, getCell, mergeAt, norm, overlaps, parseRect, rowHeight, styleOf, type Book, type Cell, type Rect, type Style } from "./model.ts";
import { FORMATS, QUICK, changeDecimals, formatKind, formatText, general } from "./format.ts";
import { formulaProblem, tidyFormula, tokens } from "./formula.ts";
import * as ops from "./ops.ts";
import { csvLoses, readCsv, readXlsx, writeCsv, writeXlsx } from "./io.ts";
import { anchorOf, colAxis, jump, pickKeeping, rowAxis, select, step, wholeCols, wholeRows, type Pt, type Sel } from "./layout.ts";
import { Grid, display, fontOf, readable, textWidth, useThemeBg, type EditState, type GridHandle, type Hit } from "./Grid";
import { ColorPop, FilterPop, PickBox, Tabs } from "./parts";
import { addCf, clearCf, moveCf, painter, removeCf, setCf } from "./cf.ts";
import { CfEditor, CfManager, cfMenu, type Draft } from "./cf-ui";
import { alertOf, dvAt, listItems, passes, setDv } from "./dv.ts";
import { DvAlert, DvEditor, DvList } from "./dv-ui";
import { addComment, noteAt, personName, removeThread, resolveThread, setNote, threadAt } from "./notes.ts";
import { NoteEditor, ThreadPanel } from "./notes-ui";
import { findName, nameFor, nameProblem, nameTarget, removeName, setName, shownName, visibleNames } from "./names.ts";
import { NameManager } from "./names-ui";
import { sheetPrefix } from "./formula.ts";
import { EMU, addItem, anchorAt, newAnchor, removeItem, setItem, type Box, type Item } from "./drawing.ts";
import { chartFrom } from "./chart.ts";
import { ChartView } from "./ChartView";
import { ChartPanel, KINDS, withKind } from "./chart-ui";
import { OFFICE_THEME } from "./styles.ts";
import { pivotAt, refreshPivot } from "./pivot.ts";
import { spillAt } from "./engine.ts";
import { dataRows, tableAt } from "./table.ts";
import { convertToRange, makeTable, setTable, sortTable, tableLook, tablesIn, totalFormula } from "./table-ops.ts";
import { cellRuns } from "./rich.ts";
import { addSparks, newLook, sparkDrawer } from "./spark.ts";
import { SparkPanel, type SparkDraft } from "./spark-ui";
import { findAll, findNext, replaceAll, replaceOne, replacedText } from "./find.ts";
import { FindPanel, type FindDraft } from "./find-ui";
import { DupesPanel, SortPanel } from "./data-ui";
import { NumberFormatPanel } from "./numfmt-ui";
import { isShapeXml, shapesIn } from "./shape.ts";
import { ShapeArt } from "./ShapeArt";
import { MakeTable, TablePanel } from "./table-ui";
import { printTitles, setBreak, setPrint, setPrintArea, setPrintTitles } from "./print.ts";
import { layoutPages } from "./print-layout.ts";
import { printPdf } from "../images";
import { chartSvg } from "./ChartView";
import { PrintPanel } from "./print-ui";
import { linkAt, placeOf, removeLink, safeUrl, setLink } from "./links.ts";
import { LinkEditor } from "./links-ui";
import { SheetHelper, SheetSide, useSheetSide } from "./helper-ui";
import "./sheet.css";

type Loaded = { book: Book; warnings: string[]; imported: boolean; csv: boolean };
function decode(bytes: Uint8Array): { text: string; note?: string } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), note: "This file was UTF-16. It will be saved as UTF-8." };
  try { return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }; }
  catch { return { text: new TextDecoder("windows-1252").decode(bytes), note: "This file isn't UTF-8, so it was read as Western (Windows-1252). It will be saved as UTF-8." }; }
}
async function load(file: OfficeFile): Promise<Loaded> {
  if (file.meta.ext === "csv") {
    const { text, note } = decode(file.bytes), book = readCsv(text, stemOf(file.meta.name));
    return { book, warnings: note ? [note] : [], imported: !!note || writeCsv(book) !== text, csv: true };
  }
  const { book, warnings, ours } = await readXlsx(file.bytes);
  return { book, warnings, imported: !ours, csv: false };
}

export default function SheetEditor({ file, readOnly }: EditorProps) {
  const [st, setSt] = useState<Loaded | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    load(file).then((x) => { if (live) setSt(x); }, (e) => { if (live) setSt({ error: e?.message ?? String(e) }); });
    return () => { live = false; };
  }, [file]);
  if (!st) return <div className="of-loading"><Loader2 size={16} className="spin" /> Reading the spreadsheet…</div>;
  if ("error" in st) return <>{!readOnly && <OfficeBar file={file} />}<Empty title="Couldn't open this spreadsheet">{st.error}</Empty></>;
  return readOnly ? <Preview book={st.book} /> : <Editor file={file} loaded={st} />;
}

const NOOP = () => {};
// a picture's bytes as a data: URL, made once per picture (nothing to revoke, so nothing to get wrong)
const urls = new WeakMap<Uint8Array, string>();
function dataUrl(bytes: Uint8Array, type: string): string {
  let u = urls.get(bytes);
  if (!u) { let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); u = `data:${type};base64,${btoa(bin)}`; urls.set(bytes, u); }
  return u;
}
const rectWords = (q: Rect) => (q.r1 === q.r2 && q.c1 === q.c2 ? a1(q.r1, q.c1) : `${a1(q.r1, q.c1)}:${a1(q.r2, q.c2)}`);
const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
/** The fonts the font box offers besides the workbook's own (any other can be typed in). */
const FONTS = ["Aptos", "Aptos Display", "Aptos Narrow", "Arial", "Arial Black", "Calibri", "Calibri Light", "Cambria", "Candara", "Century Gothic", "Consolas", "Courier New", "Garamond", "Georgia", "Helvetica", "Helvetica Neue", "Lucida Grande", "Menlo", "Palatino", "Segoe UI", "Tahoma", "Times New Roman", "Trebuchet MS", "Verdana"];
/** Excel's font sizes list. */
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
function extent(book: Book, si: number, sel: Sel | null, extra: { rows: number; cols: number }) {
  const b = bounds(book.sheets[si]);
  const sr = sel ? Math.max(sel.a.r, wholeCols(sel.rect) ? 0 : Math.min(sel.b.r, MAX_ROWS - 1)) : 0, sc = sel ? Math.max(sel.a.c, wholeRows(sel.rect) ? 0 : Math.min(sel.b.c, MAX_COLS - 1)) : 0;
  return { rows: Math.min(MAX_ROWS, Math.max(b.rows + 40, sr + 30, 100) + extra.rows), cols: Math.min(MAX_COLS, Math.max(b.cols + 8, sc + 6, 26) + extra.cols) };
}

// ── A preview: the grid and its tabs, nothing else ───────
function Preview({ book }: { book: Book }) {
  const phone = usePhone();
  const [si, setSi] = useState(0);
  const [extra, setExtra] = useState({ rows: 0, cols: 0 });
  const sh = book.sheets[si], n = extent(book, si, null, extra);
  const X = useMemo(() => colAxis(sh, n.cols), [sh, n.cols]), Y = useMemo(() => rowAxis(sh, n.rows), [sh, n.rows]);
  const sel = useMemo(() => select(sh, { r: 0, c: 0 }), [sh]);
  const paint = useMemo(() => painter(book, si), [book, si]), tlook = useMemo(() => tableLook(book, sh), [book.pkg, sh.tables]), runs = useMemo(() => (cell: Cell) => cellRuns(book.pkg, cell), [book.pkg]), sparks = useMemo(() => sparkDrawer(book, sh), [book, sh]);
  return (
    <div className="sh-root ro">
      <Grid styles={book.styles} sh={sh} X={X} Y={Y} sel={sel} paint={paint} tlook={tlook} runs={runs} sparks={sparks} d1904={!!book.pkg?.date1904} readOnly phone={phone} edit={null} marks={[]} onSel={NOOP} onPoint={() => false} onEditText={NOOP} onEditAt={NOOP} onEditKey={NOOP} onCommit={NOOP} onOpen={NOOP}
        onKey={NOOP} onType={NOOP} onClip={NOOP} onFill={NOOP} onResize={NOOP} onMenu={NOOP} onFilter={NOOP}
        onNearEnd={(axis) => setExtra((e) => (axis === "row" ? (e.rows < 200 ? { ...e, rows: e.rows + 50 } : e) : e.cols < 40 ? { ...e, cols: e.cols + 10 } : e))} />
      {book.sheets.length > 1 && <div className="sh-foot"><Tabs book={book} si={si} onPick={(i) => { setSi(i); setExtra({ rows: 0, cols: 0 }); }} /></div>}
    </div>
  );
}

// ── The editor ───────────────────────────────────────────
type At = { x: number; y: number };
type PopState = null | { kind: "find" | "numfmt"; at: At } | { kind: "spark"; at: At; data: Rect; where: Rect } | { kind: "sort" | "dupes"; at: At; q: Rect; header: boolean } | { kind: "filter"; col: number; at: At; table?: number } | { kind: "table"; at: At; id: number } | { kind: "print"; at: At } | { kind: "link"; at: At; r: number; c: number } | { kind: "mktable"; at: At; where: Rect; header: boolean } | { kind: "color" | "fill"; at: At } | { kind: "cf"; at: At; draft?: Draft; edit?: { bi: number; ri: number } } | { kind: "cfm"; at: At }
  | { kind: "note" | "thread"; at: At; r: number; c: number } | { kind: "names"; at: At } | { kind: "chart"; at: At; id: number } | { kind: "dv"; at: At } | { kind: "dvalert"; at: At; style: "stop" | "warning" | "information"; title: string; text: string } | { kind: "dvlist"; at: At; r: number; c: number };
function Editor({ file, loaded }: { file: OfficeFile; loaded: Loaded }) {
  const { d } = useStore();
  const phone = usePhone();
  const [book, setBook] = useState(loaded.book);
  const [siRaw, setSi] = useState(0);
  const si = Math.min(siRaw, book.sheets.length - 1), sh = book.sheets[si];
  const [sel, setSelState] = useState<Sel>(() => select(sh, { r: 0, c: 0 }));
  const [edit, setEdit] = useState<EditState | null>(null);
  const [clip, setClip] = useState<ops.Clip | null>(null);
  // Format Painter: the look of the cells picked when it was pressed, for the next cells picked (sticky: double-clicked,
  // on until Esc or a click on it again)
  const [brush, setBrushState] = useState<{ sid: number; rect: Rect; sticky: boolean } | null>(null);
  const brushRef = useRef(brush);
  const setBrush = (b: typeof brush) => { brushRef.current = b; setBrushState(b); };
  const [extra, setExtra] = useState({ rows: 0, cols: 0 });
  const [notes, setNotes] = useState(loaded.warnings);
  const [pop, setPop] = useState<PopState>(null);
  const [, redraw] = useState(0);
  const skipDv = useRef(false), afterDv = useRef<[number, number] | undefined>(undefined);
  const [itemSel, setItemSelState] = useState<number | null>(null);
  const itemRef = useRef<number | null>(null);
  const axes = useRef<{ X: ReturnType<typeof colAxis>; Y: ReturnType<typeof rowAxis> } | null>(null);
  const setItemSel = (id: number | null) => { itemRef.current = id; setItemSelState(id); };
  const hist = useRef(ops.newHistory()), sels = useRef(new Map<number, Sel>()), caret = useRef(0), point = useRef<{ start: number; end: number } | null>(null), wantCaret = useRef<number | null>(null);
  const grid = useRef<GridHandle>(null), bar = useRef<HTMLInputElement>(null);
  const side = useSheetSide(); // the helper panel beside the grid (helper-ui.tsx)
  // what handlers read: always the latest, whatever render they were made in
  const L = useRef({ book, si, sh, sel, edit, clip });
  L.current = { book, si, sh, sel, edit, clip };

  const saver = useSaver(file, () => (loaded.csv ? writeCsv(L.current.book, 0) : writeXlsx(L.current.book)), { imported: loaded.imported });
  useSaveKey(saver);

  const setSel = useCallback((s: Sel) => { sels.current.set(L.current.sh.id, s); L.current.sel = s; setSelState(s); }, []);
  const put = (next: Book, before: Book) => {
    L.current.book = next;
    L.current.si = Math.min(L.current.si, next.sheets.length - 1);
    L.current.sh = next.sheets[L.current.si];
    setBook(next);
    if (!loaded.csv || next.sheets[0]?.chunks !== before.sheets[0]?.chunks) saver.dirty();
    redraw((x) => x + 1);
  };
  /** The one door every change goes through. Returns false when nothing changed (or it was refused). */
  const change = (fn: (b: Book) => Book): boolean => {
    const pending = L.current.edit;
    if (pending) { // what's being typed goes in first, so a toolbar press can't leave it behind
      L.current.edit = null; setEdit(null); point.current = null;
      if (pending.text !== ops.inputText(L.current.book, getCell(L.current.sh, pending.r, pending.c), { sh: L.current.sh, r: pending.r, c: pending.c })) change((b) => ops.setInput(b, L.current.si, pending.r, pending.c, pending.text));
    }
    const before = L.current.book;
    let next: Book;
    try { next = fn(before); } catch (e: any) { toast(d, e?.message ?? String(e), true); return false; }
    if (next === before) return false;
    const cells = countCells(next);
    if (cells > SHEET_MAX_CELLS && cells > countCells(before)) { toast(d, `That would make ${cells.toLocaleString("en-US")} filled cells. A workbook here holds up to ${SHEET_MAX_CELLS.toLocaleString("en-US")}.`, true); return false; }
    hist.current = ops.remember(hist.current, before, next);
    put(next, before);
    return true;
  };
  /** What's being typed goes in (as a toolbar press puts it in), then the workbook as it is now (the helper panel puts
   *  a change in only on the very workbook it was worked out on). */
  const flush = (): Book => { change((b) => b); return L.current.book; };
  const pickSheet = (i: number) => {
    if (L.current.edit) commit();
    const next = L.current.book.sheets[i];
    if (!next) return;
    L.current.si = i; L.current.sh = next;
    setSi(i);
    setExtra({ rows: 0, cols: 0 });
    const s = sels.current.get(next.id) ?? select(next, { r: 0, c: 0 });
    L.current.sel = s;
    setSelState(s);
  };
  const travel = (u: { h: ops.History; book: Book } | null) => {
    if (!u) return;
    const before = L.current.book, id = L.current.sh.id;
    hist.current = u.h;
    setClip(null);
    put(u.book, before);
    const at = u.book.sheets.findIndex((s) => s.id === id);
    pickSheet(at >= 0 ? at : Math.min(L.current.si, u.book.sheets.length - 1));
  };
  const undo = () => { if (L.current.edit) cancel(); travel(ops.undo(hist.current, L.current.book)); };
  const redo = () => travel(ops.redo(hist.current, L.current.book));

  // ── moving around ──
  const move = (dr: number, dc: number, o: { extend?: boolean; far?: boolean } = {}) => {
    const { sh, sel } = L.current, from = o.extend ? { r: Math.min(sel.b.r, MAX_ROWS - 1), c: Math.min(sel.b.c, MAX_COLS - 1) } : sel.a;
    let to: Pt = from;
    if (o.far) to = jump(sh, from, Math.sign(dr), Math.sign(dc));
    else for (let i = Math.max(Math.abs(dr), Math.abs(dc)); i > 0; i--) to = step(sh, to, Math.sign(dr), Math.sign(dc), MAX_ROWS, MAX_COLS);
    setSel(o.extend ? select(sh, sel.a, to) : select(sh, anchorOf(sh, to)));
  };

  // ── editing a cell ──
  const startEdit = (text: string | null, at: "cell" | "bar", typed: boolean) => {
    const { book, sh, sel } = L.current, t = text ?? ops.inputText(book, getCell(sh, sel.a.r, sel.a.c), { sh, r: sel.a.r, c: sel.a.c });
    caret.current = t.length; point.current = null;
    const e: EditState = { r: sel.a.r, c: sel.a.c, text: t, at, typed };
    L.current.edit = e;
    setEdit(e);
  };
  const commit = (then?: [number, number]) => {
    const e = L.current.edit;
    const problem = e && e.text.startsWith("=") && e.text.length > 1 && styleOf(L.current.book, getCell(L.current.sh, e.r, e.c)).nf !== "@" ? formulaProblem(tidyFormula(e.text.slice(1))) : null;
    if (problem) { toast(d, `${problem} Fix it, or press Esc to leave the cell as it was.`, true); return; } // stays in the cell, as typed
    // data validation: a value the cell's rule doesn't allow gets the rule's alert before it goes in (typing only, as in Excel)
    if (e && !skipDv.current) {
      const { book, si, sh } = L.current, rule = dvAt(book, si, e.r, e.c);
      if (rule && rule.type !== "any" && rule.alert?.show && e.text !== ops.inputText(book, getCell(sh, e.r, e.c), { sh, r: e.r, c: e.c })) {
        const trial = ops.setInput(book, si, e.r, e.c, e.text), v = getCell(trial.sheets[si], e.r, e.c)?.v ?? null;
        if (!passes(trial, si, e.r, e.c, v, rule)) { afterDv.current = then; setPop({ kind: "dvalert", at: { x: Math.max(8, innerWidth / 2 - 160), y: 140 }, ...alertOf(rule, rule.type === "list" ? listItems(book, si, rule, e.r, e.c) : undefined) }); return; }
      }
    }
    skipDv.current = false;
    if (e) {
      // what was typed goes in, and its row is fitted to it in the same step (one Undo takes both back: gate review)
      L.current.edit = null; setEdit(null); point.current = null;
      const si = L.current.si;
      change((b) => {
        const sh0 = b.sheets[si], typed = e.text !== ops.inputText(b, getCell(sh0, e.r, e.c), { sh: sh0, r: e.r, c: e.c }) ? ops.setInput(b, si, e.r, e.c, e.text) : b;
        return styleOf(typed, getCell(typed.sheets[si], e.r, e.c)).wrap ? ops.fitRows(typed, si, [e.r], measure) : typed;
      });
    }
    if (!phone) grid.current?.focus(); else bar.current?.blur();
    if (then) move(then[0], then[1]);
  };
  // rows fitted to what's in them (ops.fitRows: their fonts and wrapped lines, measured in the grid's own font, the
  // lines the grid draws), unless their height was set by hand
  const measure: ops.Measure = (t, st) => textWidth(t, fontOf(st, L.current.book.styles.base));
  const cancel = () => { L.current.edit = null; setEdit(null); point.current = null; if (!phone) grid.current?.focus(); else bar.current?.blur(); };
  const onEditText = (text: string, at: number) => {
    const e = L.current.edit;
    caret.current = at;
    if (e && text !== e.text) { point.current = null; const next = { ...e, text }; L.current.edit = next; setEdit(next); }
  };
  const onEditKey = (e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const cur = L.current.edit;
    if (!cur) return;
    if (e.key === "Enter" && e.altKey && e.currentTarget instanceof HTMLTextAreaElement) {
      e.preventDefault();
      const el = e.currentTarget, at = el.selectionStart ?? cur.text.length, text = `${cur.text.slice(0, at)}\n${cur.text.slice(el.selectionEnd ?? at)}`;
      wantCaret.current = at + 1; caret.current = at + 1;
      const next = { ...cur, text }; L.current.edit = next; setEdit(next);
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); fillEntry(); }
    else if (e.key === "Enter") { e.preventDefault(); commit(phone ? undefined : [e.shiftKey ? -1 : 1, 0]); }
    else if (e.key === "F4" || ((e.ctrlKey || e.metaKey) && e.code === "Semicolon")) { // $ on the reference at the cursor; today's date or the time
      e.preventDefault();
      const el = e.currentTarget, at = el.selectionStart ?? cur.text.length, end = el.selectionEnd ?? at;
      const x = e.key === "F4" ? ops.cycleRef(cur.text, at) : ((t) => ({ text: `${cur.text.slice(0, at)}${t}${cur.text.slice(end)}`, caret: at + t.length }))(e.shiftKey || (MAC && e.metaKey) ? timeNow() : today());
      if (x) { wantCaret.current = x.caret; caret.current = x.caret; point.current = null; const next = { ...cur, text: x.text }; L.current.edit = next; setEdit(next); }
    }
    else if (e.key === "Tab") { e.preventDefault(); commit([0, e.shiftKey ? -1 : 1]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
    else if ((e.metaKey || e.ctrlKey) && /^[biu]$/i.test(e.key)) { e.preventDefault(); e.stopPropagation(); toggle(e.key.toLowerCase() as "b" | "i" | "u"); grid.current?.focus(); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") commit(); // then ⌘S saves it
    else if (cur.typed && cur.at === "cell" && !cur.text.startsWith("=") && /^Arrow/.test(e.key)) { e.preventDefault(); commit(e.key === "ArrowUp" ? [-1, 0] : e.key === "ArrowDown" ? [1, 0] : e.key === "ArrowLeft" ? [0, -1] : [0, 1]); }
  };
  // a click on a cell while a formula is being typed puts that cell's reference in (dragging makes it a range)
  const onPoint = (a: Pt, b: Pt): boolean => {
    const e = L.current.edit;
    if (!e || !e.text.startsWith("=")) return false;
    const pr = point.current, at = caret.current < 0 ? e.text.length : caret.current;
    let start = at, end = at;
    if (pr && at === pr.end) { start = pr.start; end = pr.end; }
    else if (!/[=+\-*/^&(,<>:%]\s*$/.test(e.text.slice(0, at))) return false;
    const q = norm({ r1: a.r, c1: a.c, r2: b.r, c2: b.c }), ref = q.r1 === q.r2 && q.c1 === q.c2 ? a1(q.r1, q.c1) : `${a1(q.r1, q.c1)}:${a1(q.r2, q.c2)}`;
    point.current = { start, end: start + ref.length };
    caret.current = wantCaret.current = start + ref.length;
    const next = { ...e, text: e.text.slice(0, start) + ref + e.text.slice(end) };
    L.current.edit = next;
    setEdit(next);
    return true;
  };
  useLayoutEffect(() => {
    const at = wantCaret.current, el = document.activeElement;
    if (at === null) return;
    wantCaret.current = null;
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) el.setSelectionRange(at, at);
  });

  // ── formatting and the rest of the toolbar ──
  const cell = getCell(sh, sel.a.r, sel.a.c), style = styleOf(book, cell);
  const rects = () => [L.current.sel.rect];
  const fmt = (patch: Partial<Style>) => change((b) => ops.format(b, L.current.si, rects(), patch));
  const toggle = (k: "b" | "i" | "u" | "x" | "wrap") => {
    const on = !styleOf(L.current.book, getCell(L.current.sh, L.current.sel.a.r, L.current.sel.a.c))[k];
    // (wrapping on fits the rows in the same step as the format)
    if (k !== "wrap" || !on) { fmt({ [k]: on ? 1 : undefined }); return; }
    change((b) => { const si = L.current.si, f = ops.format(b, si, rects(), { wrap: 1 }), q = ops.reach(f.sheets[si], L.current.sel.rect); return ops.fitRows(f, si, Array.from({ length: Math.min(q.r2 - q.r1 + 1, 500) }, (_, i) => q.r1 + i), measure); });
  };
  // the font and its size (Excel's boxes): a family typed or picked, a size from 1 to 409 points in halves; a bigger
  // size makes rows whose height wasn't set by hand taller, as Excel does (ops.fitRows)
  const base = baseFont(book), fontName = style.font ?? base.name, fontSize = style.size ?? base.size;
  // (every row picked, used or not, up to 20,000: fitRows leaves a row whose height was set by hand: gate review)
  const rowsOfRects = (qs: Rect[]) => { const out: number[] = []; for (const q of qs) for (let r = q.r1; r <= q.r2 && out.length < 20_000; r++) out.push(r); return out; };
  const setFont = (text: string) => {
    const t = text.trim(), known = FONTS.find((f) => f.toLowerCase() === t.toLowerCase());
    if (!/^[\p{L}\p{N} .&'()_-]{1,31}$/u.test(t)) { toast(d, "That isn't a font's name: up to 31 letters, digits, spaces and . & ' ( ) - _.", true); return; }
    fmt({ font: known ?? t });
  };
  const setSize = (text: string) => {
    const n = Number(text.replace(",", "."));
    if (!(n >= 1 && n <= 409)) { toast(d, "Pick a size from 1 to 409 points.", true); return; }
    const size = Math.round(n * 2) / 2;
    change((b) => ops.fitRows(ops.format(b, L.current.si, rects(), { size }), L.current.si, rowsOfRects(rects()), measure));
  };
  const fontsHere = useMemo(() => { const out = new Set<string>([baseFont(book).name]); for (const st of book.styles.list) if (st.font) out.add(st.font); return [...out].sort((a, b) => a.localeCompare(b)); }, [book.styles.list.length, book.styles.base]);
  const fontItems = (): MenuItem[] => [...fontsHere.map((f) => ({ label: tick(f === fontName, f), onClick: () => setFont(f) })), "sep", ...FONTS.filter((f) => !fontsHere.includes(f)).map((f) => ({ label: tick(f === fontName, f), onClick: () => setFont(f) }))];
  const sizeItems = (): MenuItem[] => SIZES.map((n) => ({ label: tick(n === fontSize, String(n)), onClick: () => setSize(String(n)) }));
  // Format Painter: pressed once it paints the next cells picked; double-clicked it stays on (Esc, or a click on it, stops)
  const pickBrush = (e: React.MouseEvent) => {
    const { sh, sel } = L.current;
    if (e.detail >= 2) { setBrush({ sid: sh.id, rect: sel.rect, sticky: true }); return; }
    setBrush(brushRef.current ? null : { sid: sh.id, rect: sel.rect, sticky: false });
  };
  const paintNow = () => {
    const b0 = brushRef.current;
    if (!b0) return;
    const { si, sel, book } = L.current, fsi = book.sheets.findIndex((x) => x.id === b0.sid), got: { at?: Rect } = {};
    if (!b0.sticky || fsi < 0) setBrush(null);
    if (fsi < 0) return;
    if (change((b) => { const p = ops.paintFormats(b, fsi, b0.rect, si, sel.rect); got.at = p.at; return ops.fitRows(p.book, si, rowsOfRects([p.at]), measure); }) && got.at) {
      const q = got.at, whole = (x: Rect) => wholeCols(x) || wholeRows(x);
      if (!whole(sel.rect)) setSel(select(L.current.sh, { r: q.r1, c: q.c1 }, { r: q.r2, c: q.c2 }));
    }
  };
  const merged = sh.merges.some((m) => overlaps(m, sel.rect));
  const dataRect = (): Rect => { const { sh, sel } = L.current; return sel.rect.r1 === sel.rect.r2 && sel.rect.c1 === sel.rect.c2 ? ops.region(sh, sel.a.r, sel.a.c) : ops.reach(sh, sel.rect); };
  const sort = (desc: boolean, col = L.current.sel.a.c, table?: number) => {
    const { book, sh, si, sel } = L.current, f = sh.filter;
    // in a table: its rows of data, whatever is picked
    const t = table !== undefined ? sh.tables?.find((x) => x.id === table) : tableAt(sh, sel.a.r, col);
    if (t && col >= t.at.c1 && col <= t.at.c2) { change((b) => sortTable(b, si, t.id, col, desc)); return; }
    const one = sel.rect.r1 === sel.rect.r2 || wholeCols(sel.rect), inFilter = !!f && col >= f.range.c1 && col <= f.range.c2;
    const raw = inFilter ? { ...f.range, r2: Math.max(f.range.r2, ops.region(sh, f.range.r1, f.range.c1).r2) } : one ? ops.region(sh, Math.min(sel.a.r, Math.max(bounds(sh).rows - 1, 0)), col) : dataRect();
    const q = inFilter || one ? ops.withoutTotals(sh, raw) : raw; // a Total row under the table isn't part of what gets sorted
    const header = f && q.r1 === f.range.r1 ? true : ops.hasHeader(book, sh, q);
    if (q.r2 - q.r1 < (header ? 2 : 1)) { toast(d, "There's nothing to sort here: click a cell inside the table first."); return; }
    change((b) => ops.sortRange(b, si, q, col, desc, header));
  };
  const toggleFilter = () => {
    const { sh, si, sel } = L.current, t = tableAt(sh, sel.a.r, sel.a.c);
    if (t) { if (!t.header) { toast(d, "Turn the table's header row on first: the filter buttons sit on it."); return; } change((b) => setTable(b, si, t.id, { filter: !t.filter })); return; }
    if (sh.filter) { change((b) => ops.setFilter(b, si, null)); return; }
    const q = dataRect();
    if (q.r2 <= q.r1) { toast(d, "A filter needs a header row and rows under it: click a cell inside the table first."); return; }
    change((b) => ops.setFilter(b, si, q));
  };
  const lines = (axis: "row" | "col", how: "before" | "after" | "delete") => {
    const { sel, si } = L.current, q = sel.rect;
    const at = axis === "row" ? q.r1 : q.c1, n = Math.min(axis === "row" ? q.r2 - q.r1 + 1 : q.c2 - q.c1 + 1, 1000);
    if (axis === "row" ? wholeCols(q) : wholeRows(q)) { toast(d, `Pick the ${axis === "row" ? "rows" : "columns"} first.`); return; }
    if (how === "delete") change((b) => ops.shiftCells(b, si, axis, at, -n));
    else change((b) => ops.shiftCells(b, si, axis, how === "before" ? at : at + n, n));
  };
  // Excel's shortcuts (item #2): every one through the editor's own edits
  /** Ctrl+− / Ctrl++: whole rows or columns picked go (or come in before them) at once; anything else asks which. */
  const editLines = (how: "insert" | "delete") => {
    const q = L.current.sel.rect, kind = how === "delete" ? "delete" : "before", word = how === "delete" ? "Delete" : "Insert";
    if (wholeRows(q) && !wholeCols(q)) { lines("row", kind); return; }
    if (wholeCols(q) && !wholeRows(q)) { lines("col", kind); return; }
    openMenuAt(Math.max(8, innerWidth / 2 - 100), Math.max(80, innerHeight / 3), [{ label: `${word} entire rows`, onClick: () => lines("row", kind) }, { label: `${word} entire columns`, onClick: () => lines("col", kind) }], word);
  };
  /** Ctrl+PgDn / Ctrl+PgUp: the next or the one before of the sheets that show. */
  const nextSheet = (dir: 1 | -1) => { const { book, si } = L.current; for (let i = si + dir; i >= 0 && i < book.sheets.length; i += dir) if (!book.sheets[i].state) { pickSheet(i); return; } };
  /** Ctrl+; and Ctrl+Shift+; (⌘; for the time on a Mac): today's date and the time now, as typing them would read. */
  const today = () => { const t = new Date(); return `${t.getMonth() + 1}/${t.getDate()}/${t.getFullYear()}`; };
  const timeNow = () => { const t = new Date(), h = t.getHours(); return `${h % 12 || 12}:${String(t.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
  /** Ctrl+Enter (⌘↩): what's typed goes into every cell picked, the active one staying where it is. */
  const fillEntry = () => {
    const e = L.current.edit;
    if (!e) return;
    const problem = e.text.startsWith("=") && e.text.length > 1 && styleOf(L.current.book, getCell(L.current.sh, e.r, e.c)).nf !== "@" ? formulaProblem(tidyFormula(e.text.slice(1))) : null;
    if (problem) { toast(d, `${problem} Fix it, or press Esc to leave the cell as it was.`, true); return; }
    const { si, sel } = L.current;
    L.current.edit = null; setEdit(null); point.current = null;
    change((b) => ops.fillWith(b, si, sel.rect, { r: e.r, c: e.c }, e.text));
    if (!phone) grid.current?.focus();
  };
  /** A double-click on the fill handle: down as far as the data beside the block goes. */
  const fillToEnd = () => {
    const { sh, si, sel } = L.current, dest = ops.fillEnd(sh, sel.rect);
    if (!dest) return;
    if (change((b) => ops.fill(b, si, sel.rect, dest))) setSel(select(L.current.sh, { r: dest.r1, c: dest.c1 }, { r: dest.r2, c: dest.c2 }));
  };
  const fit = (c: number): number => {
    const { book, sh } = L.current;
    let w = 40, seen = 0;
    eachIn(sh, { r1: 0, c1: c, r2: MAX_ROWS - 1, c2: c }, (r, _c, x) => { if (x.v === null || seen++ > 5000 || mergeAt(sh, r, c)) return; const st = styleOf(book, x); w = Math.max(w, textWidth(display(x, st, 9999, !!book.pkg?.date1904, book.styles.base).text, fontOf(st, book.styles.base)) + 14); });
    return Math.min(600, Math.ceil(w));
  };
  const onResize = (axis: "col" | "row", index: number, px: number | null) => {
    const { sel, si } = L.current, q = sel.rect;
    const many = axis === "col" ? wholeCols(q) && index >= q.c1 && index <= q.c2 && q.c2 - q.c1 < 500 : wholeRows(q) && index >= q.r1 && index <= q.r2 && q.r2 - q.r1 < 2000;
    const from = many ? (axis === "col" ? q.c1 : q.r1) : index, to = many ? (axis === "col" ? q.c2 : q.r2) : index, list = Array.from({ length: to - from + 1 }, (_, i) => from + i);
    if (axis === "row") change((b) => ops.setRowHeight(b, si, list, px));
    else change((b) => list.reduce((acc, c) => ops.setColWidth(acc, si, [c], px ?? fit(c)), b));
  };
  const ask = async (what: string, now: number): Promise<number | null> => {
    const raw = await promptBox({ title: what, label: "In pixels", value: String(now), yes: "Set" });
    if (raw === null) return null;
    const v = Number(raw);
    if (!Number.isFinite(v) || v < 8) { toast(d, "Type a number of pixels, 8 or more.", true); return null; }
    return v;
  };
  const exportAs = async (kind: "xlsx" | "csv") => {
    if (L.current.edit) commit();
    const { book, si, sh } = L.current, stem = stemOf(file.meta.name);
    try {
      if (kind === "xlsx") await saver.exportFile(`${stem}.xlsx`, await writeXlsx(book));
      else await saver.exportFile(`${stem}${book.sheets.length > 1 ? ` - ${sh.name}` : ""}.csv`, writeCsv({ ...book, csv: undefined }, si));
    } catch (e: any) { toast(d, e?.message ?? String(e), true); }
  };
  // a PDF of this sheet (or every sheet shown), laid out as Excel prints it (sheet-pdf.ts, loaded when it's asked for)
  const [busy, setBusy] = useState<string | null>(null);
  const makePdf = async (all: boolean) => {
    if (L.current.edit) commit();
    const { book, si } = L.current, { sheetPdf } = await import("./sheet-pdf.ts");
    const sheets = all ? book.sheets.flatMap((x, i) => (x.state ? [] : [i])) : [si];
    const out = await sheetPdf(book, sheets, { file: file.meta.name, art: async (at, it, w, h) => (it.k === "chart" ? chartSvg(book, at, it.chart, w, h) : null) });
    if (out.skipped) toast(d, `${out.skipped} picture${out.skipped === 1 ? "" : "s"} or chart${out.skipped === 1 ? "" : "s"} couldn't be drawn.`, true);
    return out;
  };
  /** Before a PDF with characters its built-in fonts can't write is saved or printed, how many will print as "?", said
   *  plainly, and a chance to stop (gate review: Chinese, Japanese and Korean print as ??; no font is added for them). */
  const okWithMissing = async (missing: number) => !missing || await confirmBox({ title: "Make the PDF anyway?", body: `${missing.toLocaleString("en-US")} character${missing === 1 ? "" : "s"} in this sheet will print as “?” in the PDF: its built-in fonts write Western European letters only (Chinese, Japanese, Korean and other scripts can't be written yet). ${missing === 1 ? "It" : "They"} stay as they are in the workbook.`, yes: "Make the PDF" });
  const pdfAs = async (all: boolean, print: boolean) => {
    setBusy(print ? "Preparing to print…" : "Making the PDF…");
    try {
      const out = await makePdf(all), { book, sh } = L.current;
      if (!out.pages) { toast(d, all ? "Nothing to print in this workbook." : "Nothing to print on this sheet.", true); return; }
      if (!(await okWithMissing(out.missing))) return;
      if (print) printPdf(out.bytes);
      else await saver.exportFile(`${stemOf(file.meta.name)}${!all && book.sheets.length > 1 ? ` - ${sh.name}` : ""}.pdf`, out.bytes);
    } catch (e: any) { toast(d, e?.message ?? String(e), true); } finally { setBusy(null); }
  };
  const saveAsExcel = async () => {
    if (L.current.edit) commit();
    try { await saver.exportFile(`${stemOf(file.meta.name)}.xlsx`, await writeXlsx(L.current.book), { open: true }); } catch (e: any) { toast(d, e?.message ?? String(e), true); }
  };

  // ── the keyboard (when the grid has it) ──
  const clearCells = () => change((b) => ops.clear(b, L.current.si, rects(), "values"));
  const onKey = (e: React.KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey, k = e.key, { sel, si, sh } = L.current;
    const done = () => { e.preventDefault(); e.stopPropagation(); };
    if (itemRef.current !== null) { // a chart or picture is picked: Delete takes it away, Esc goes back to the cells
      const id = itemRef.current;
      if (k === "Backspace" || k === "Delete") { // (a form control stays: its parts are the file's)
        done(); setItemSel(null);
        const it = sh.drawing?.items.find((x) => x.id === id);
        if (it && (it.k !== "other" || isShapeXml(it.raw))) change((b) => removeItem(b, si, id));
        return;
      }
      if (k === "Escape") { done(); setItemSel(null); return; }
      if (k === "Enter") { done(); openItem(id); return; }
      setItemSel(null);
    }
    if (k === "ArrowDown" && e.altKey) { done(); const r = dvAt(L.current.book, si, sel.a.r, sel.a.c); const b = document.querySelector(".sh-dv-at")?.getBoundingClientRect(); if (r?.type === "list") openList(b ? { x: b.right - 200, y: b.bottom + 2 } : { x: innerWidth / 2 - 100, y: innerHeight / 3 }); }
    else if (e.ctrlKey && (k === "PageDown" || k === "PageUp")) { done(); nextSheet(k === "PageDown" ? 1 : -1); }
    // the columns (rows) picked, whole, the active cell staying where it is, as Excel keeps it
    else if (e.ctrlKey && !e.shiftKey && !e.metaKey && (k === " " || e.code === "Space")) { done(); setSel(pickKeeping(sel.a, { r1: 0, c1: sel.rect.c1, r2: MAX_ROWS - 1, c2: sel.rect.c2 })); }
    else if (e.shiftKey && !mod && (k === " " || e.code === "Space")) { done(); setSel(pickKeeping(sel.a, { r1: sel.rect.r1, c1: 0, r2: sel.rect.r2, c2: MAX_COLS - 1 })); }
    else if ((e.ctrlKey || e.metaKey) && e.code === "Semicolon") { done(); startEdit(e.shiftKey || (MAC && e.metaKey) ? timeNow() : today(), "cell", true); }
    else if (mod && !e.shiftKey && (k === "1" || e.code === "Digit1")) { done(); setPop({ kind: "numfmt", at: { x: Math.max(8, innerWidth / 2 - 280), y: 110 } }); } // Format Cells
    else if (mod && e.shiftKey && (k.toLowerCase() === "l" || (MAC && e.metaKey && k.toLowerCase() === "f"))) { done(); toggleFilter(); }
    else if (e.ctrlKey && !e.shiftKey && (k === "-" || e.code === "Minus")) { done(); editLines("delete"); }
    else if (e.ctrlKey && (k === "+" || (e.shiftKey && (k === "=" || e.code === "Equal")))) { done(); editLines("insert"); }
    else if (k === "ArrowUp" || k === "ArrowDown" || k === "ArrowLeft" || k === "ArrowRight") { done(); move(k === "ArrowUp" ? -1 : k === "ArrowDown" ? 1 : 0, k === "ArrowLeft" ? -1 : k === "ArrowRight" ? 1 : 0, { extend: e.shiftKey, far: mod }); }
    else if (k === "Tab") { done(); move(0, e.shiftKey ? -1 : 1); }
    else if (k === "Enter") { done(); move(e.shiftKey ? -1 : 1, 0); }
    else if (k === "Home") { done(); const to = mod ? { r: 0, c: 0 } : { r: sel.a.r, c: 0 }; setSel(e.shiftKey ? select(sh, sel.a, to) : select(sh, to)); }
    else if (k === "End") { done(); const b = bounds(sh); let c = Math.max(b.cols - 1, 0); if (!mod) while (c > 0 && !getCell(sh, sel.a.r, c)) c--; const to = { r: mod ? Math.max(b.rows - 1, 0) : sel.a.r, c }; setSel(e.shiftKey ? select(sh, sel.a, to) : select(sh, to)); }
    else if (k === "PageDown" || k === "PageUp") { done(); move((k === "PageDown" ? 1 : -1) * (grid.current?.pageRows() ?? 20), 0, { extend: e.shiftKey }); }
    else if (k === "F2") { done(); startEdit(null, "cell", false); }
    else if (k === "Backspace" || k === "Delete") { done(); clearCells(); }
    else if (k === "Escape") { if (brushRef.current) { done(); setBrush(null); } else if (L.current.clip) { done(); setClip(null); } }
    else if (mod && k.toLowerCase() === "z") { done(); if (e.shiftKey) redo(); else undo(); }
    else if (mod && k.toLowerCase() === "y") { done(); redo(); }
    else if (mod && k.toLowerCase() === "k") { done(); setPop({ kind: "link", at: { x: Math.max(8, innerWidth / 2 - 170), y: 120 }, r: sel.a.r, c: sel.a.c }); }
    else if (mod && e.shiftKey && k.toLowerCase() === "v") { done(); pasteHow("values"); }
    else if ((mod && e.shiftKey && k.toLowerCase() === "t") || (e.altKey && (k === "=" || e.code === "Equal"))) { done(); autoSumNow(); } // ⌘⇧T on a Mac, Alt+= on Windows: AutoSum
    else if (mod && (k.toLowerCase() === "f" || k.toLowerCase() === "h")) { done(); openFind(k.toLowerCase() === "h"); } // ⌘F find, ⌃H (Ctrl+H) replace, as in Excel
    else if (mod && k.toLowerCase() === "b") { done(); toggle("b"); }
    else if (mod && k.toLowerCase() === "i") { done(); toggle("i"); }
    else if (mod && k.toLowerCase() === "u") { done(); toggle("u"); }
    else if (mod && k.toLowerCase() === "d") { done(); change((b) => ops.fillDown(b, si, ops.reach(sh, sel.rect))); }
    else if (mod && k.toLowerCase() === "r") { done(); change((b) => ops.fillRight(b, si, ops.reach(sh, sel.rect))); }
    else if (mod && k.toLowerCase() === "a") { done(); setSel(select(sh, { r: 0, c: 0 }, { r: MAX_ROWS - 1, c: MAX_COLS - 1 })); }
    else if (!mod && !e.altKey && k.length === 1) { done(); startEdit(k, "cell", true); }
  };
  const pasteIn = (text: string | null) => {
    const { si, sel, clip } = L.current, t = text === null ? null : text.replace(/\r\n?/g, "\n");
    const inside = !!clip && (t === null || t.replace(/\n$/, "") === clip.text);
    if (!inside && !t) return false;
    const ok = inside ? change((b) => ops.paste(b, si, sel.rect.r1, sel.rect.c1, clip!, sel.rect)) : change((b) => ops.pasteText(b, si, sel.rect.r1, sel.rect.c1, t!));
    if (!ok) return true;
    const h = sel.rect.r2 - sel.rect.r1 + 1, w = sel.rect.c2 - sel.rect.c1 + 1, grid = inside ? null : ops.parseTsv(t!);
    const rows = inside ? (h % clip!.rows === 0 && !clip!.cut ? Math.max(h, clip!.rows) : clip!.rows) : grid!.length, cols = inside ? (w % clip!.cols === 0 && !clip!.cut ? Math.max(w, clip!.cols) : clip!.cols) : Math.max(1, ...grid!.map((r) => r.length));
    setSel(select(L.current.sh, { r: sel.rect.r1, c: sel.rect.c1 }, { r: Math.min(sel.rect.r1 + rows - 1, MAX_ROWS - 1), c: Math.min(sel.rect.c1 + cols - 1, MAX_COLS - 1) }));
    if (inside && clip!.cut) setClip(null);
    return true;
  };
  const onClip = (kind: "copy" | "cut" | "paste", e: React.ClipboardEvent) => {
    const { book, si, sel } = L.current;
    e.preventDefault();
    if (kind === "paste") { pasteIn(e.clipboardData.getData("text/plain")); return; }
    const c = ops.copy(book, si, sel.rect, kind === "cut");
    e.clipboardData.setData("text/plain", c.text);
    setClip(c);
  };
  // Copy / Cut / Paste from a menu: ask the browser to do what ⌘C would, so the same handlers run
  const clipCmd = async (kind: "copy" | "cut" | "paste") => {
    grid.current?.focus();
    const key = `${MAC ? "⌘" : "Ctrl+"}${kind === "copy" ? "C" : kind === "cut" ? "X" : "V"}`;
    if (kind !== "paste") { if (!document.execCommand(kind)) toast(d, `Press ${key} to ${kind}.`); return; }
    let text: string | null = null;
    try { text = (await navigator.clipboard?.readText?.()) ?? null; } catch { /* not allowed here: fall back to what was copied in this editor */ }
    if (!pasteIn(text)) toast(d, `Press ${key} to paste.`);
  };
  // Paste Special (from what was copied in this editor): values, formulas, formats, or rows turned into columns
  const pasteHow = (how: ops.PasteHow) => {
    const { si, sel, clip } = L.current;
    if (!clip) { toast(d, "Copy cells in this workbook first: Paste special works on what was copied here."); return; }
    if (change((b) => ops.pasteSpecial(b, si, sel.rect.r1, sel.rect.c1, clip, how, sel.rect))) {
      const rows = how === "transpose" ? clip.cols : clip.rows, cols = how === "transpose" ? clip.rows : clip.cols;
      setSel(select(L.current.sh, { r: sel.rect.r1, c: sel.rect.c1 }, { r: Math.min(sel.rect.r1 + rows - 1, MAX_ROWS - 1), c: Math.min(sel.rect.c1 + cols - 1, MAX_COLS - 1) }));
    }
  };
  const pasteItems = (): MenuItem[] => [
    { label: "Values only", hint: MAC ? "⌘⇧V" : "Ctrl+Shift+V", onClick: () => pasteHow("values"), disabled: !L.current.clip }, { label: "Formulas only", onClick: () => pasteHow("formulas"), disabled: !L.current.clip },
    { label: "Formats only", onClick: () => pasteHow("formats"), disabled: !L.current.clip }, { label: "Transpose (rows to columns)", onClick: () => pasteHow("transpose"), disabled: !L.current.clip },
  ];
  // AutoSum (Σ): one cell: a SUM of the numbers above it (or to its left) to check and Enter; a block: totals under it
  const autoSumNow = (fn = "SUM") => {
    const { book, sh, si, sel } = L.current, q = sel.rect;
    if (q.r1 === q.r2 && q.c1 === q.c2) {
      const range = ops.autoRange(sh, q.r1, q.c1), text = `=${fn}(${range ? rectA1(range) : ""})`;
      startEdit(text, "cell", false);
      if (!range) { caret.current = text.length - 1; wantCaret.current = text.length - 1; }
      return;
    }
    const r = ops.autoSum(book, si, ops.reach(sh, q), fn);
    if (!r.at) { toast(d, "There are no numbers in the picked cells to total."); return; }
    if (change(() => r.book)) setSel(select(L.current.sh, { r: r.at.r1, c: r.at.c1 }, { r: r.at.r2, c: r.at.c2 }));
  };
  const sumItems = (): MenuItem[] => [["SUM", "Sum"], ["AVERAGE", "Average"], ["COUNT", "Count numbers"], ["MAX", "Max"], ["MIN", "Min"]].map(([fn, label]) => ({ label, onClick: () => autoSumNow(fn) }));
  // notes and comment threads on a cell: what the menus offer
  const noteItems = (r: number, c: number): MenuItem[] => {
    const { sh, si } = L.current, n = noteAt(sh, r, c), t = threadAt(sh, r, c), at = { x: Math.max(8, innerWidth / 2 - 170), y: 120 };
    return [
      { label: n ? "Edit note…" : "New note…", onClick: () => setPop({ kind: "note", at, r, c }) },
      ...(n ? [{ label: "Delete note", onClick: () => change((b) => setNote(b, si, r, c, "")) }] : []),
      { label: t ? "Open comments…" : "New comment…", onClick: () => setPop({ kind: "thread", at, r, c }) },
    ];
  };
  const onMenu = (e: React.MouseEvent, h: Hit) => {
    const { sel, sh, si } = L.current, inside = h.r >= sel.rect.r1 && h.r <= sel.rect.r2 && h.c >= sel.rect.c1 && h.c <= sel.rect.c2;
    if (L.current.edit) commit();
    if (h.zone === "corner") { e.preventDefault(); return; }
    if (h.zone === "col" && !(wholeCols(sel.rect) && inside)) setSel(select(sh, { r: 0, c: h.c }, { r: MAX_ROWS - 1, c: h.c }));
    else if (h.zone === "row" && !(wholeRows(sel.rect) && inside)) setSel(select(sh, { r: h.r, c: 0 }, { r: h.r, c: MAX_COLS - 1 }));
    else if (h.zone === "cell" && !inside) setSel(select(sh, anchorOf(sh, { r: h.r, c: h.c })));
    const rowItems: MenuItem[] = [{ label: "Insert row above", onClick: () => lines("row", "before") }, { label: "Insert row below", onClick: () => lines("row", "after") }, { label: "Delete row", onClick: () => lines("row", "delete"), danger: true }];
    const colItems: MenuItem[] = [{ label: "Insert column left", onClick: () => lines("col", "before") }, { label: "Insert column right", onClick: () => lines("col", "after") }, { label: "Delete column", onClick: () => lines("col", "delete"), danger: true }];
    // Hide / Unhide: unhide shows the hidden ones inside the picked lines, or right next to the one clicked
    const hideItems = (axis: "row" | "col"): MenuItem[] => {
      // (hidden by hand or by a filter: every one in the picked lines, the whole sheet too, in one pass over what's
      // hidden, review round 12; next to them looked for only around the picked lines, review round 11)
      const q = L.current.sel.rect, from = axis === "row" ? q.r1 : q.c1, to = axis === "row" ? q.r2 : q.c2;
      const pick = Array.from({ length: Math.min(to - from + 1, 2000) }, (_, i) => from + i), near = ops.hiddenNear(sh, axis, from, to);
      const span = ops.unhideSpan(sh, axis, from, to);
      const word = axis === "row" ? (pick.length > 1 ? "rows" : "row") : pick.length > 1 ? "columns" : "column";
      return [{ label: `Hide ${word}`, onClick: () => change((b) => ops.setHidden(b, si, axis, pick, true)) }, { label: `Unhide ${axis === "row" ? "rows" : "columns"}`, onClick: () => change((b) => ops.setHidden(b, si, axis, span, false)), disabled: !near.length && !ops.anyHidden(sh, axis, from, to) }];
    };
    const clipItems: MenuItem[] = [{ label: "Cut", hint: MAC ? "⌘X" : "Ctrl+X", onClick: () => clipCmd("cut") }, { label: "Copy", hint: MAC ? "⌘C" : "Ctrl+C", onClick: () => clipCmd("copy") }, { label: "Paste", hint: MAC ? "⌘V" : "Ctrl+V", onClick: () => clipCmd("paste") }, sub("Paste special", pasteItems())];
    const items: MenuItem[] = h.zone === "col"
      ? [...clipItems, "sep", ...colItems, "sep", ...hideItems("col"), "sep", { label: "Column width…", onClick: async () => { const v = await ask("Column width", sh.colW.get(h.c) ?? sh.dw ?? 96); if (v !== null) onResize("col", h.c, v); } }, { label: "Fit to contents", onClick: () => onResize("col", h.c, null) }, "sep", { label: "Sort A to Z", onClick: () => sort(false, h.c) }, { label: "Sort Z to A", onClick: () => sort(true, h.c) }]
      : h.zone === "row"
        ? [...clipItems, "sep", ...rowItems, "sep", ...hideItems("row"), "sep", { label: "Row height…", onClick: async () => { const v = await ask("Row height", sh.rowH.get(h.r) ?? sh.dh ?? 24); if (v !== null) onResize("row", h.r, v); } }, { label: "Default height", onClick: () => onResize("row", h.r, null) }]
        : [...clipItems, "sep", ...rowItems, ...colItems, "sep", { label: "Clear contents", hint: "Del", onClick: clearCells }, { label: "Clear formatting", onClick: () => change((b) => ops.clear(b, si, rects(), "format")) }, "sep",
          ...noteItems(h.r, h.c), "sep",
          ...(linkAt(sh, h.r, h.c) ? [{ label: "Open link", onClick: () => follow(h.r, h.c) }, { label: "Edit link…", hint: MAC ? "⌘K" : "Ctrl+K", onClick: () => setPop({ kind: "link", at: { x: Math.max(8, innerWidth / 2 - 170), y: 120 }, r: h.r, c: h.c }) }, { label: "Remove link", onClick: () => change((b) => removeLink(b, si, h.r, h.c)) }] as MenuItem[]
            : [{ label: "Link…", hint: MAC ? "⌘K" : "Ctrl+K", onClick: () => setPop({ kind: "link", at: { x: Math.max(8, innerWidth / 2 - 170), y: 120 }, r: h.r, c: h.c }) }] as MenuItem[]), "sep", { label: "Data validation…", onClick: () => setPop({ kind: "dv", at: { x: Math.max(8, innerWidth / 2 - 190), y: 96 } }) },
          { label: tableAt(sh, h.r, h.c) ? `Table ${tableAt(sh, h.r, h.c)!.name}…` : "Format as a table…", onClick: () => openTable({ x: Math.max(8, innerWidth / 2 - 280), y: 96 }) }];
    openMenu(e, items, h.zone === "col" ? `Column ${colName(h.c)}` : h.zone === "row" ? `Row ${h.r + 1}` : a1(h.r, h.c));
  };

  // ── what's drawn ──
  const n = extent(book, si, sel, extra);
  const X = useMemo(() => colAxis(sh, n.cols), [sh.colW, sh.dw, sh.hideC, n.cols]), Y = useMemo(() => rowAxis(sh, n.rows), [sh.rowH, sh.filter, sh.tables, sh.hideR, sh.dh, n.rows]);
  axes.current = { X, Y };
  const marks = useMemo(() => {
    const out: { rect: Rect; kind: "ants" | "point" | "spill" }[] = [];
    if (clip && clip.sid === sh.id) out.push({ rect: clip.at, kind: "ants" });
    if (brush && brush.sid === sh.id) out.push({ rect: brush.rect, kind: "ants" });
    if (edit?.text.startsWith("=")) for (const t of tokens(edit.text.slice(1))) if (t.k === "ref" && (t.ref!.sheet === undefined || t.ref!.sheet.toLowerCase() === sh.name.toLowerCase())) out.push({ rect: t.ref!, kind: "point" });
    // the block a dynamic array spilled, outlined while a cell of it is picked (as Excel does)
    const sp = !edit && spillAt(sh, sel.a.r, sel.a.c);
    if (sp) out.push({ rect: sp.rect, kind: "spill" });
    return out;
  }, [clip, brush, edit?.text, sh, sel.a.r, sel.a.c, !!edit]);
  const stats = useMemo(() => {
    let sum = 0, nums = 0, filled = 0;
    const q = sel.rect;
    if (q.r1 === q.r2 && q.c1 === q.c2) return null;
    const off = filterHidden(sh);
    eachIn(sh, q, (r, _c, x) => { if (x.v === null || off.has(r)) return; filled++; if (typeof x.v === "number" && !x.e) { sum += x.v; nums++; } });
    if (filled < 2) return null;
    const k = formatKind(style.nf), nf = style.nf && k !== "date" && k !== "time" && k !== "text" ? style.nf : undefined;
    const show = (v: number) => (nf ? formatText(v, nf) : general(Number(v.toPrecision(12))));
    return { sum: nums ? show(sum) : null, avg: nums ? show(sum / nums) : null, count: filled };
  }, [sh.chunks, sh.filter, sh.tables, sel.rect, style.nf]);
  const loses = useMemo(() => (loaded.csv ? csvLoses(book) : []), [book, loaded.csv]);
  const paint = useMemo(() => painter(book, si), [book, si]);
  const dvHere = useMemo(() => dvAt(book, si, sel.a.r, sel.a.c), [book, si, sel.a.r, sel.a.c]);
  const pivotHere = pivotAt(book, si, sel.a.r, sel.a.c), tableHere = tableAt(sh, sel.a.r, sel.a.c);
  const tlook = useMemo(() => tableLook(book, sh), [book.pkg, sh.tables]);
  const runs = useMemo(() => (cell: Cell) => cellRuns(book.pkg, cell), [book.pkg]); // rich text, run by run
  const sparks = useMemo(() => sparkDrawer(book, sh), [book, sh]);
  // a link: ⌘ / Ctrl + click follows it (a web or email address in a new tab; a place in the workbook is gone to)
  const follow = useCallback((r: number, c: number): boolean => {
    const { book, sh, si } = L.current, l = linkAt(sh, r, c);
    if (!l) return false;
    if (l.url) { if (safeUrl(l.url)) window.open(l.url, "_blank", "noopener,noreferrer"); else toast(d, "That link isn't a web or email address, so it doesn't open from here."); return true; }
    const named = l.loc ? findName(book, si, l.loc) : undefined, to = l.loc ? placeOf(book, si, l.loc, parseRect) ?? (named ? nameTarget(book, named) : null) : null;
    if (to) goTo(to.si, to.rect); else toast(d, `That link points at ${l.loc ?? "nothing"}, which isn't in this workbook.`);
    return true;
  }, []);
  const noteOf = useCallback((r: number, c: number) => {
    const { book, sh } = L.current, n = noteAt(sh, r, c), t = threadAt(sh, r, c), l = linkAt(sh, r, c);
    if (l && !n && !t) return { title: l.tip ?? "Link", text: `${l.url ?? l.loc ?? ""}\n${MAC ? "⌘" : "Ctrl"}-click to open it` };
    if (t) { const first = t.items.find((x) => !x.parent) ?? t.items[0]; return { title: `${personName(book, first?.who)}${t.items.length > 1 ? ` · ${t.items.length - 1} ${t.items.length === 2 ? "reply" : "replies"}` : ""}`, text: first?.text ?? "" }; }
    if (n) { const m = /^([^\n:]{1,60}):\n/.exec(n.text); return { title: n.author ?? "Note", text: m && m[1] === n.author ? n.text.slice(m[0].length) : n.text }; }
    return null;
  }, []);
  // charts and pictures: what each draws, moving and sizing, the chart panel, inserting a chart
  const theme = book.pkg?.theme ?? OFFICE_THEME, gridBg = useThemeBg();
  const picUrl = (it: Extract<Item, { k: "pic" }>) => {
    const bytes = it.pic.data ?? L.current.book.pkg?.files[it.pic.path];
    return bytes ? dataUrl(bytes, it.pic.type) : null;
  };
  const renderItem = useCallback((it: Item, w: number, h: number) => {
    if (it.k === "chart") return <ChartView book={book} ch={it.chart} theme={theme} w={w} h={h} home={si} />;
    if (it.k === "pic") { const u = picUrl(it); return u ? <img src={u} alt={it.pic.descr ?? it.pic.name ?? "Picture"} draggable={false} /> : <div className="sh-item-note">A picture this browser can't show</div>; }
    const shapes = shapesIn(it.raw, theme, it.m);
    return shapes ? <ShapeArt shapes={shapes} w={w} h={h} tone={(c, filled) => (filled ? c : readable(c, gridBg))} /> : <div className="sh-item-note">A control, kept as it is</div>;
  }, [book, si, theme, gridBg]);
  const onItemBox = useCallback((id: number, box: Box) => { const a = axes.current; if (a) change((b) => setItem(b, L.current.si, id, (it) => ({ ...it, anchor: anchorAt(it.anchor, box, a.X, a.Y) }))); }, []);
  const openItem = (id: number) => { const it = L.current.sh.drawing?.items.find((x) => x.id === id); if (it?.k === "chart") setPop({ kind: "chart", at: { x: Math.max(8, innerWidth / 2 - 200), y: 96 }, id }); };
  const insertChart = (kindId: string) => {
    const { book, si, sh } = L.current, k = KINDS.find((x) => x.id === kindId) ?? KINDS[0], q = dataRect(), a = axes.current;
    let ch = chartFrom(book, si, q, k.kind, k.stack);
    if (k.combo) ch = withKind(ch, "combo");
    if (!ch.series.length || !a) { toast(d, "Pick the cells to chart first: a block with a header row works best."); return; }
    const anchor = newAnchor(a.X, a.Y, Math.max(0, q.r1), Math.min(q.c2 + 2, Math.max(0, bounds(sh).cols + 1)), 480, 288);
    let id: number | null = null;
    if (change((b) => { const r = addItem(b, si, { k: "chart", anchor, chart: ch }); id = r.id; return r.book; })) { setItemSel(id); grid.current?.reveal({ r: anchor.from.r, c: anchor.from.c }); }
  };
  const chartMenu: MenuItem[] = KINDS.map((k) => ({ label: k.label, onClick: () => insertChart(k.id) }));
  // a picture from this device, placed at the selected cell at its own size (shown no bigger than 480 px across)
  const picInput = useRef<HTMLInputElement>(null);
  const insertPicture = async (f: File) => {
    if (f.size > 10 * 1024 * 1024) { toast(d, "That picture is over 10 MB. Use a smaller one.", true); return; }
    const type = f.type === "image/jpg" ? "image/jpeg" : f.type, ext = ({ "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif" } as Record<string, string>)[type];
    if (!ext) { toast(d, "Pictures here can be PNG, JPEG or GIF.", true); return; }
    const data = new Uint8Array(await f.arrayBuffer());
    const size = await new Promise<{ w: number; h: number }>((ok) => { const img = new Image(); img.onload = () => ok({ w: img.naturalWidth || 200, h: img.naturalHeight || 150 }); img.onerror = () => ok({ w: 200, h: 150 }); img.src = dataUrl(data, type); });
    const k = Math.min(1, 480 / size.w, IMAGE_MAX_EDGE / Math.max(size.w, size.h)), w = Math.max(16, Math.round(size.w * k)), h = Math.max(16, Math.round(size.h * k));
    const { si, sel } = L.current, a = axes.current;
    if (!a) return;
    const anchor = { ...newAnchor(a.X, a.Y, sel.a.r, sel.a.c, w, h), editAs: "oneCell" };
    let id: number | null = null;
    if (change((b) => { const r = addItem(b, si, { k: "pic", anchor, pic: { path: `xl/media/image.${ext}`, type, name: f.name.replace(/\.[^.]+$/, "").slice(0, 60) || "Picture", descr: f.name.slice(0, 120), data, cx: w * EMU, cy: h * EMU } }); id = r.id; return r.book; })) setItemSel(id);
  };
  const onItemMenu = (e: React.MouseEvent, id: number) => {
    const it = L.current.sh.drawing?.items.find((x) => x.id === id);
    if (!it || (it.k === "other" && !isShapeXml(it.raw))) return;
    openMenu(e, [
      ...(it.k === "chart" ? [{ label: "Chart settings…", onClick: () => openItem(id) }, "sep" as const] : []),
      { label: it.k === "chart" ? "Delete chart" : it.k === "pic" ? "Delete picture" : "Delete shape", danger: true, onClick: () => { setItemSel(null); change((b) => removeItem(b, L.current.si, id)); } },
    ], it.k === "chart" ? "Chart" : it.k === "pic" ? "Picture" : "Shape");
  };
  const openList = (at: At) => setPop({ kind: "dvlist", at, r: L.current.sel.a.r, c: L.current.sel.a.c });
  const onFilter = useCallback((col: number, at: { x: number; y: number }, table?: number) => setPop({ kind: "filter", col, at, table }), []);
  // Excel tables: the one under the cursor opens its panel; anywhere else, Format as a table
  const openTable = (at: At) => {
    const { book, sh, sel } = L.current, t = tableAt(sh, sel.a.r, sel.a.c);
    if (t) { setPop({ kind: "table", at, id: t.id }); return; }
    const q = dataRect();
    if (bounds(sh).count === 0 && q.r1 === q.r2 && q.c1 === q.c2) { toast(d, "Type the column names and the rows first, then click a cell inside them."); return; }
    setPop({ kind: "mktable", at, where: q, header: ops.hasHeader(book, sh, q) || (q.r1 !== q.r2 && [...Array(q.c2 - q.c1 + 1)].every((_, i) => typeof getCell(sh, q.r1, q.c1 + i)?.v === "string")) });
  };
  const onNearEnd = useCallback((axis: "row" | "col") => setExtra((e) => (axis === "row" ? { ...e, rows: Math.min(e.rows + 50, 5000) } : { ...e, cols: Math.min(e.cols + 10, 500) })), []);
  const canUndo = hist.current.past.length > 0, canRedo = hist.current.future.length > 0;
  const named = useMemo(() => (book.names?.length ? nameFor(book, si, sel.rect) : undefined), [book.names, si, sel.rect]);
  const kind = formatKind(style.nf), name = named ? shownName(named) : wholeRows(sel.rect) && wholeCols(sel.rect) ? "All" : a1(sel.a.r, sel.a.c);
  // a name's cells: switch to its sheet and pick them
  // Sort (with levels) and Remove duplicates: on the table the cell is in, the block it's in, or what's picked
  const dataRange = (): { q: Rect; header: boolean } => {
    const { book, sh, sel } = L.current, t = tableAt(sh, sel.a.r, sel.a.c);
    if (t) { const dr = dataRows(t); return { q: { r1: t.header ? t.at.r1 : dr.r1, c1: t.at.c1, r2: dr.r2, c2: t.at.c2 }, header: !!t.header }; }
    const one = sel.rect.r1 === sel.rect.r2 && sel.rect.c1 === sel.rect.c2, raw = one ? ops.region(sh, sel.a.r, sel.a.c) : ops.reach(sh, sel.rect), q = ops.withoutTotals(sh, raw);
    return { q, header: ops.hasHeader(book, sh, q) };
  };
  const openData = (kind: "sort" | "dupes") => {
    const r = dataRange();
    if (r.q.r2 - r.q.r1 < 1) { toast(d, "Click a cell inside a block of rows first."); return; }
    setPop({ kind, at: { x: Math.max(8, innerWidth / 2 - 230), y: 110 }, ...r });
  };
  const colNames = (q: Rect) => (header: boolean) => Array.from({ length: q.c2 - q.c1 + 1 }, (_, k) => {
    const c = q.c1 + k, v = header ? getCell(L.current.sh, q.r1, c)?.v : null;
    return { c, label: v !== null && v !== undefined && v !== "" ? `${String(v).slice(0, 40)} (${colName(c)})` : `Column ${colName(c)}` };
  });
  // Insert sparklines: the numbers picked (or the block around the cell), drawn in the column just right of them
  const openSpark = () => {
    const { sh, sel } = L.current, one = sel.rect.r1 === sel.rect.r2 && sel.rect.c1 === sel.rect.c2, data = one ? ops.region(sh, sel.a.r, sel.a.c) : ops.reach(sh, sel.rect);
    setPop({ kind: "spark", at: { x: Math.max(8, innerWidth / 2 - 230), y: 110 }, data, where: { r1: data.r1, c1: data.c2 + 1, r2: data.r2, c2: data.c2 + 1 } });
  };
  const insertSpark = (dr: SparkDraft): string | null => {
    const { book, si, sh } = L.current, look = newLook(book.pkg?.theme ?? OFFICE_THEME, dr.type, { markers: dr.markers, high: dr.high, low: dr.low, negative: dr.negative });
    let bad: string | null = null;
    change((b) => { try { return addSparks(b, si, dr.data, dr.where, look, (q) => `${sheetPrefix(sh.name)}${rectA1(q)}`); } catch (e: any) { bad = e?.message ?? String(e); return b; } });
    return bad;
  };
  // find and replace: the last search is kept, so ⌘F again picks up where it left off
  const findDraft = useRef<FindDraft>({ what: "", by: "", replace: false });
  const openFind = (replace = false) => { if (replace) findDraft.current = { ...findDraft.current, replace: true, values: undefined }; setPop({ kind: "find", at: { x: Math.max(8, innerWidth - 470), y: 110 } }); };
  const onFind = (f: FindDraft, back: boolean): string => {
    findDraft.current = f;
    const { book, si, sel } = L.current, h = findNext(book, si, sel.a, f, back);
    if (!h) return "Not found.";
    goTo(h.si, { r1: h.r, c1: h.c, r2: h.r, c2: h.c });
    const all = findAll(book, si, f), i = all.findIndex((x) => x.si === h.si && x.r === h.r && x.c === h.c);
    return `${i + 1} of ${all.length}${all.length >= 10_000 ? "+" : ""}${h.si !== si ? ` · ${book.sheets[h.si].name}` : ""}`;
  };
  const onReplace = (f: FindDraft): string => { // the cell a find landed on is replaced, then on to the next
    findDraft.current = f;
    const { book, si, sel } = L.current, here = { si, r: sel.a.r, c: sel.a.c };
    if (replacedText(book, getCell(book.sheets[si], here.r, here.c), f, f.by) !== null) change((b) => replaceOne(b, here, f, f.by));
    const left = findAll(L.current.book, L.current.si, f).filter((x) => replacedText(L.current.book, getCell(L.current.book.sheets[x.si], x.r, x.c), f, f.by) !== null).length;
    if (!left) return "Nothing more to replace.";
    onFind(f, false);
    return `${left} more to replace.`;
  };
  const onReplaceAll = (f: FindDraft): string => {
    findDraft.current = f;
    let n = 0;
    change((b) => { const r = replaceAll(b, L.current.si, f, f.by); n = r.n; return r.book; });
    return n ? `Replaced ${n} ${n === 1 ? "cell" : "cells"}.` : "Nothing to replace.";
  };
  const goTo = (si2: number, q: Rect) => {
    if (L.current.edit) commit();
    if (si2 !== L.current.si) pickSheet(si2);
    setSel(select(L.current.sh, { r: q.r1, c: q.c1 }, { r: q.r2, c: q.c2 }));
    grid.current?.reveal({ r: q.r1, c: q.c1 });
  };
  const here = () => { const { sh, sel } = L.current, q = ops.reach(sh, sel.rect); return `${sheetPrefix(sh.name)}${a1(q.r1, q.c1).replace(/([A-Z]+)(\d+)/, "$$$1$$$2")}${q.r1 === q.r2 && q.c1 === q.c2 ? "" : `:${a1(q.r2, q.c2).replace(/([A-Z]+)(\d+)/, "$$$1$$$2")}`}`; };
  const namesMenu = (): MenuItem[] => [
    ...visibleNames(L.current.book).map((n): MenuItem => ({ label: shownName(n), hint: n.sid === undefined ? undefined : L.current.book.sheets.find((s) => s.id === n.sid)?.name, onClick: () => { const t = nameTarget(L.current.book, n); if (t) goTo(t.si, t.rect); else toast(d, `“${shownName(n)}” stands for a value (=${n.ref}), not cells.`); } })),
    ...tablesIn(L.current.book).map(({ si: tsi, t }): MenuItem => ({ label: t.name, hint: "table", onClick: () => goTo(tsi, t.at) })),
    ...(visibleNames(L.current.book).length || tablesIn(L.current.book).length ? ["sep" as const] : []),
    { label: "Manage names…", onClick: () => setTimeout(() => setPop({ kind: "names", at: { x: Math.max(8, innerWidth / 2 - 280), y: 96 } }), 0) },
  ];
  const under = (e: React.MouseEvent) => { const b = e.currentTarget.getBoundingClientRect(); return { x: b.left, y: b.bottom + 4 }; };
  // a toolbar menu opens from its button, through the shared placement (under it, above when there's no room, kept on screen)
  const menuAt = (e: React.MouseEvent, items: MenuItem[], title: string) => { e.preventDefault(); openMenuFrom(e.currentTarget as HTMLElement, items, title); };
  const tick = (on: boolean, label: string) => (on ? `${label}  ✓` : label);
  const pageCount = () => { try { const n = layoutPages(book, si).length; return `${n} page${n === 1 ? "" : "s"}`; } catch { return undefined; } };
  const mergeNow = () => change((b) => (L.current.sh.merges.some((m) => overlaps(m, L.current.sel.rect)) ? ops.unmerge(b, L.current.si, L.current.sel.rect) : ops.merge(b, L.current.si, L.current.sel.rect)));
  const BORDERS = { all: "All borders", outer: "Outside border", bottom: "Bottom border", top: "Top border", none: "No borders" } as const;
  const bordersMenu: MenuItem[] = (Object.keys(BORDERS) as ops.BorderMode[]).map((m) => ({ label: BORDERS[m], onClick: () => change((b) => ops.borders(b, L.current.si, rects(), m)) }));
  const freezeMenu: MenuItem[] = [
    { label: tick(sh.freeze.rows === 1 && !sh.freeze.cols, "First row"), onClick: () => change((b) => ops.setFreeze(b, L.current.si, 1, 0)) },
    { label: tick(sh.freeze.cols === 1 && !sh.freeze.rows, "First column"), onClick: () => change((b) => ops.setFreeze(b, L.current.si, 0, 1)) },
    { label: `Above and left of ${a1(sel.a.r, sel.a.c)}`, onClick: () => change((b) => ops.setFreeze(b, L.current.si, L.current.sel.a.r, L.current.sel.a.c)), disabled: !sel.a.r && !sel.a.c },
    { label: tick(!sh.freeze.rows && !sh.freeze.cols, "None"), onClick: () => change((b) => ops.setFreeze(b, L.current.si, 0, 0)) },
  ];
  const span = (from: number, to: number, max: number) => Array.from({ length: Math.min(to, from + max - 1) - from + 1 }, (_, i) => from + i);
  const linesMenu: MenuItem[] = [
    { label: "Insert row above", onClick: () => lines("row", "before") }, { label: "Insert row below", onClick: () => lines("row", "after") },
    { label: "Insert column left", onClick: () => lines("col", "before") }, { label: "Insert column right", onClick: () => lines("col", "after") }, "sep",
    { label: "Delete row", onClick: () => lines("row", "delete"), danger: true }, { label: "Delete column", onClick: () => lines("col", "delete"), danger: true }, "sep",
    { label: "Row height…", onClick: async () => { const q = L.current.sel.rect, v = await ask("Row height", sh.rowH.get(q.r1) ?? sh.dh ?? 24); if (v !== null) change((b) => ops.setRowHeight(b, L.current.si, span(q.r1, q.r2, 2000), v)); } },
    { label: "Column width…", onClick: async () => { const q = L.current.sel.rect, v = await ask("Column width", sh.colW.get(q.c1) ?? sh.dw ?? 96); if (v !== null) change((b) => ops.setColWidth(b, L.current.si, span(q.c1, q.c2, 500), v)); } }, "sep",
    // page breaks put in by hand (Excel's Page Layout > Breaks): a new page starts at the row or column picked
    { label: tick(!!sh.print?.rowBreaks?.includes(sel.a.r), `Page break above row ${sel.a.r + 1}`), disabled: !sel.a.r, onClick: () => { const r = L.current.sel.a.r; change((b) => setBreak(b, L.current.si, "row", r, !b.sheets[L.current.si].print?.rowBreaks?.includes(r))); } },
    { label: tick(!!sh.print?.colBreaks?.includes(sel.a.c), `Page break left of column ${colName(sel.a.c)}`), disabled: !sel.a.c, onClick: () => { const c = L.current.sel.a.c; change((b) => setBreak(b, L.current.si, "col", c, !b.sheets[L.current.si].print?.colBreaks?.includes(c))); } },
    { label: "Take out every page break", disabled: !sh.print?.rowBreaks?.length && !sh.print?.colBreaks?.length, onClick: () => change((b) => setPrint(b, L.current.si, { rowBreaks: undefined, colBreaks: undefined })) },
  ];
  const formatMenu: MenuItem[] = [...FORMATS.map((f) => ({ label: tick(kind === f.id, f.label), onClick: () => fmt({ nf: f.code }) })), { label: "More formats…", onClick: () => setTimeout(() => setPop({ kind: "numfmt", at: { x: 8, y: 110 } }), 0) }];
  const alignMenu: MenuItem[] = [
    { label: tick(style.ah === "left", "Left"), onClick: () => fmt({ ah: style.ah === "left" ? undefined : "left" }) }, { label: tick(style.ah === "center", "Center"), onClick: () => fmt({ ah: style.ah === "center" ? undefined : "center" }) }, { label: tick(style.ah === "right", "Right"), onClick: () => fmt({ ah: style.ah === "right" ? undefined : "right" }) }, "sep",
    { label: tick(style.av === "top", "Top"), onClick: () => fmt({ av: "top" }) }, { label: tick(style.av === "middle", "Middle"), onClick: () => fmt({ av: "middle" }) }, { label: tick(!style.av, "Bottom"), onClick: () => fmt({ av: undefined }) }, "sep",
    { label: tick(!!style.wrap, "Wrap text"), onClick: () => toggle("wrap") },
  ];
  // on a phone everything past bold / italic lives in one menu, a level at a time
  const sub = (title: string, items: MenuItem[]): MenuItem => ({ label: `${title}…`, onClick: () => setTimeout(() => openMenuAt(innerWidth / 2, innerHeight / 2, items, title), 0) });
  // conditional formatting: rules on the selection (or the sheet), checked before the cell's own look
  const mid = (): At => ({ x: Math.max(8, innerWidth / 2 - 190), y: 96 });
  const cfItems = (at: At): MenuItem[] => cfMenu({
    open: (draft) => setPop({ kind: "cf", at: mid(), draft }), manage: () => setPop({ kind: "cfm", at: mid() }), hasRules: !!sh.cf?.length,
    quick: (rule) => change((b) => addCf(b, L.current.si, [ops.reach(L.current.sh, L.current.sel.rect)], rule)),
    clear: (all) => change((b) => clearCf(b, L.current.si, all ? null : [ops.reach(L.current.sh, L.current.sel.rect)])),
    sub: (title, items) => ({ label: `${title}…`, onClick: () => setTimeout(() => openMenuAt(at.x, at.y, items, title), 0) }),
  });
  const decimals: MenuItem[] = [{ label: "More decimals", onClick: () => fmt({ nf: changeDecimals(style.nf, 1, cell?.v ?? null) }) }, { label: "Fewer decimals", onClick: () => fmt({ nf: changeDecimals(style.nf, -1, cell?.v ?? null) }) }];
  const phoneMenu: MenuItem[] = [
    sub("Number format", [...formatMenu, "sep", { label: "Accounting ($)", onClick: () => fmt({ nf: QUICK.money }) }, { label: "Percent style", onClick: () => fmt({ nf: QUICK.percent }) }, { label: "Comma style", onClick: () => fmt({ nf: QUICK.comma }) }, "sep", ...decimals]), sub("Font", fontItems()), sub("Font size", sizeItems()), sub("Align", alignMenu), sub("Borders", bordersMenu),
    { label: "Format Painter (the next cells picked take this look)", onClick: () => setBrush({ sid: L.current.sh.id, rect: L.current.sel.rect, sticky: false }) },
    { label: tick(!!style.u, "Underline"), onClick: () => toggle("u") }, { label: tick(!!style.x, "Strikethrough"), onClick: () => toggle("x") }, sub("Conditional formatting", cfItems({ x: innerWidth / 2, y: innerHeight / 2 })),
    { label: "Text colour…", onClick: () => setTimeout(() => setPop({ kind: "color", at: { x: 8, y: innerHeight } }), 0) }, { label: "Fill colour…", onClick: () => setTimeout(() => setPop({ kind: "fill", at: { x: 8, y: innerHeight } }), 0) }, "sep",
    { label: merged ? "Unmerge cells" : "Merge cells", onClick: mergeNow }, sub("Freeze", freezeMenu),
    { label: "Sort A to Z", onClick: () => sort(false) }, { label: "Sort Z to A", onClick: () => sort(true) }, { label: tableHere ? (tableHere.filter ? "Hide the filter buttons" : "Show the filter buttons") : sh.filter ? "Turn the filter off" : "Filter", onClick: toggleFilter },
    { label: tableHere ? `Table ${tableHere.name}…` : "Format as a table…", onClick: () => setTimeout(() => openTable(mid()), 0) },
    { label: "Page setup…", onClick: () => setTimeout(() => setPop({ kind: "print", at: mid() }), 0) },
    { label: "Find and replace…", hint: MAC ? "⌘F" : "Ctrl+F", onClick: () => setTimeout(() => openFind(), 0) },
    { label: "Sort…", onClick: () => setTimeout(() => openData("sort"), 0) }, { label: "Insert sparklines…", onClick: () => setTimeout(openSpark, 0) }, { label: "Remove duplicates…", onClick: () => setTimeout(() => openData("dupes"), 0) },
    sub("AutoSum", sumItems()), sub("Paste special", pasteItems()),
    { label: linkAt(sh, sel.a.r, sel.a.c) ? "Open link" : "Link…", onClick: () => { if (!follow(L.current.sel.a.r, L.current.sel.a.c)) setTimeout(() => setPop({ kind: "link", at: mid(), r: L.current.sel.a.r, c: L.current.sel.a.c }), 0); } },
    sub("Rows and columns", linesMenu), sub("Insert a chart", chartMenu), { label: "Insert a picture…", onClick: () => picInput.current?.click() }, { label: "Note…", onClick: () => setTimeout(() => setPop({ kind: "note", at: mid(), r: L.current.sel.a.r, c: L.current.sel.a.c }), 0) }, { label: "Comments…", onClick: () => setTimeout(() => setPop({ kind: "thread", at: mid(), r: L.current.sel.a.r, c: L.current.sel.a.c }), 0) }, { label: "Data validation…", onClick: () => setTimeout(() => setPop({ kind: "dv", at: mid() }), 0) }, "sep", { label: "Clear contents", onClick: clearCells },
  ];
  const exportMenu = (): MenuItem[] => [
    { label: "Excel (.xlsx)", onClick: () => exportAs("xlsx") }, { label: "CSV (this sheet)", onClick: () => exportAs("csv") }, "sep",
    { label: "PDF (this sheet)", hint: pageCount(), onClick: () => pdfAs(false, false) },
    ...(book.sheets.filter((x) => !x.state).length > 1 ? [{ label: "PDF (every sheet)", onClick: () => pdfAs(true, false) }] : []),
  ];
  const tb = (tip: string, icon: React.ReactNode, onClick: (e: React.MouseEvent) => void, on?: boolean, off?: boolean) => (
    <IconButton label={tip} pressed={on} disabled={off} onMouseDown={(e) => e.preventDefault()} onClick={onClick} icon={icon} />
  );
  const kept = (x: string) => (x === "other sheets" ? "the other sheets" : x);
  // a value a dynamic array spilled shows the array's formula, dimmed (it's the formula's, typing over it blocks the spill)
  const spilled = !edit && cell?.g ? spillAt(sh, sel.a.r, sel.a.c) : null, spillFormula = spilled ? getCell(sh, spilled.r, spilled.c)?.f : undefined;
  const barText = edit ? edit.text : spillFormula !== undefined ? `=${spillFormula}` : ops.inputText(book, cell, { sh, r: sel.a.r, c: sel.a.c });

  return (
    <div className={`sh-root${phone ? " phone" : ""}${brush ? " painting" : ""}`}>
      <OfficeBar file={file} saver={saver}>
        <button className="btn sm" disabled={!!busy} onClick={() => pdfAs(false, true)} title="Print this sheet (through a PDF laid out as Excel prints it; Page setup says how)">{busy ? <Loader2 size={12} className="spin" /> : <Printer size={12} />} Print</button>
        <button className="btn sm" disabled={!!busy} onClick={(e) => menuAt(e, exportMenu(), "Export")} title="Save a copy in another format, next to this file"><Download size={12} /> Export</button>
      </OfficeBar>
      <div className="sh-toolbar" role="toolbar" aria-label="Formatting" onKeyDown={toolbarKeysTo(() => grid.current?.focus())}>
        {tb(`Undo (${MAC ? "⌘Z" : "Ctrl+Z"})`, <Undo2 size={15} />, undo, false, !canUndo)}
        {tb(`Redo (${MAC ? "⌘⇧Z" : "Ctrl+Y"})`, <Redo2 size={15} />, redo, false, !canRedo)}
        {!phone && tb(brush ? "Format Painter is on: pick the cells to give this look (Esc stops it)" : "Format Painter: copy the look of the cells picked onto the next ones you pick (double-click to paint several)", <Paintbrush size={15} />, pickBrush, !!brush)}
        <i className="sh-sep" />
        {!phone && <>
          <PickBox className="sh-font" label="Font" value={fontName} onPick={setFont} onList={(e) => menuAt(e, fontItems(), "Font")} onDone={() => grid.current?.focus()} />
          <PickBox className="sh-size" label="Font size" value={String(fontSize)} onPick={setSize} onList={(e) => menuAt(e, sizeItems(), "Font size")} onDone={() => grid.current?.focus()} />
        </>}
        {tb("Bold", <Bold size={15} />, () => toggle("b"), !!style.b)}
        {tb("Italic", <Italic size={15} />, () => toggle("i"), !!style.i)}
        {phone ? <button className="btn sm sh-more-btn" onClick={(e) => menuAt(e, phoneMenu, "Format")}>Format <ChevronDown size={12} /></button> : <>
          {tb("Underline", <Underline size={15} />, () => toggle("u"), !!style.u)}
          {tb("Strikethrough", <Strikethrough size={15} />, () => toggle("x"), !!style.x)}
          <IconButton className="sh-ink" label="Text colour" onMouseDown={(e) => e.preventDefault()} onClick={(e) => setPop({ kind: "color", at: under(e) })} icon={<><Baseline size={15} /><i style={{ background: style.color ?? "var(--text)" }} /></>} />
          <IconButton className="sh-ink" label="Fill colour" onMouseDown={(e) => e.preventDefault()} onClick={(e) => setPop({ kind: "fill", at: under(e) })} icon={<><PaintBucket size={15} /><i style={style.fill ? { background: style.fill } : undefined} className={style.fill ? "" : "none"} /></>} />
          <i className="sh-sep" />
          <select className="select sm sh-format" value={kind} title="Number format" aria-label="Number format" onChange={(e) => { if (e.target.value === "more") { setPop({ kind: "numfmt", at: { x: Math.max(8, innerWidth / 2 - 280), y: 110 } }); return; } const f = FORMATS.find((x) => x.id === e.target.value); if (f) fmt({ nf: f.code }); grid.current?.focus(); }}>
            {FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            {kind === "other" && <option value="other">Custom: {style.nf}</option>}
            <option value="more">More formats…</option>
            {kind === "other" && <option value="other">Custom</option>}
          </select>
          {tb("Accounting format ($)", <DollarSign size={15} />, () => fmt({ nf: QUICK.money }), style.nf === QUICK.money)}
          {tb("Percent style (%)", <Percent size={15} />, () => fmt({ nf: QUICK.percent }), style.nf === QUICK.percent)}
          {tb("Comma style (thousands separator, two decimals)", <span className="sh-tb-glyph">,</span>, () => fmt({ nf: QUICK.comma }), style.nf === QUICK.comma)}
          {tb("Fewer decimals", <DecimalsArrowLeft size={15} />, () => fmt({ nf: changeDecimals(style.nf, -1, cell?.v ?? null) }))}
          {tb("More decimals", <DecimalsArrowRight size={15} />, () => fmt({ nf: changeDecimals(style.nf, 1, cell?.v ?? null) }))}
          <i className="sh-sep" />
          {tb("Borders", <Grid2x2 size={15} />, (e) => menuAt(e, bordersMenu, "Borders"))}
          {tb("Align left", <AlignLeft size={15} />, () => fmt({ ah: style.ah === "left" ? undefined : "left" }), style.ah === "left")}
          {tb("Center", <AlignCenter size={15} />, () => fmt({ ah: style.ah === "center" ? undefined : "center" }), style.ah === "center")}
          {tb("Align right", <AlignRight size={15} />, () => fmt({ ah: style.ah === "right" ? undefined : "right" }), style.ah === "right")}
          {tb("Top", <AlignVerticalJustifyStart size={15} />, () => fmt({ av: "top" }), style.av === "top")}
          {tb("Middle", <AlignVerticalJustifyCenter size={15} />, () => fmt({ av: "middle" }), style.av === "middle")}
          {tb("Bottom", <AlignVerticalJustifyEnd size={15} />, () => fmt({ av: undefined }), !style.av)}
          {tb("Wrap text", <WrapText size={15} />, () => toggle("wrap"), !!style.wrap)}
          {tb(merged ? "Unmerge cells" : "Merge cells", <TableCellsMerge size={15} />, mergeNow, merged)}
          <i className="sh-sep" />
          {tb("Freeze rows and columns", <Snowflake size={15} />, (e) => menuAt(e, freezeMenu, "Freeze"), !!(sh.freeze.rows || sh.freeze.cols))}
          {tb("Sort A to Z", <ArrowDownAZ size={15} />, () => sort(false))}
          {tb("Sort Z to A", <ArrowDownZA size={15} />, () => sort(true))}
          <IconButton className="sh-sort-more" label="More ways to sort, and remove duplicates" onMouseDown={(e) => e.preventDefault()} onClick={(e) => menuAt(e, [{ label: "Sort by several columns…", onClick: () => setTimeout(() => openData("sort"), 0) }, { label: "Remove duplicates…", onClick: () => setTimeout(() => openData("dupes"), 0) }, { label: "Insert sparklines…", onClick: () => setTimeout(openSpark, 0) }, "sep", ...pasteItems().map((x) => (typeof x === "string" ? x : { ...x, label: `Paste ${x.label.toLowerCase()}` }))], "Data")} icon={<ChevronDown size={12} />} />
          {tb(tableHere ? (tableHere.filter ? "Hide the table's filter buttons" : "Show the table's filter buttons") : sh.filter ? "Turn the filter off" : "Filter", <FilterIcon size={15} />, toggleFilter, tableHere ? !!tableHere.filter : !!sh.filter)}
          {tb(tableHere ? `Table ${tableHere.name}: name, style, total row…` : "Format as a table", <Table2 size={15} />, (e) => openTable(under(e)), !!tableHere)}
          {pivotHere && tb(`Refresh the pivot table ${pivotHere.name} from its data`, <RefreshCw size={15} />, () => { const i = sh.pivots!.indexOf(pivotHere); if (change((b) => refreshPivot(b, L.current.si, i))) toast(d, `Refreshed ${pivotHere.name}.`); })}
          {tb("Insert a chart of the selected cells", <ChartColumn size={15} />, (e) => menuAt(e, chartMenu, "Insert a chart"))}
          {tb("Insert a picture at the selected cell", <ImagePlus size={15} />, () => picInput.current?.click())}
          {tb(`AutoSum (${MAC ? "⌘⇧T" : "Alt+="})`, <Sigma size={15} />, () => autoSumNow())}
          {tb(`Find and replace (${MAC ? "⌘F" : "Ctrl+F"})`, <Search size={15} />, () => openFind())}
          {tb(linkAt(sh, sel.a.r, sel.a.c) ? `Edit the link (${MAC ? "⌘K" : "Ctrl+K"})` : `Link (${MAC ? "⌘K" : "Ctrl+K"})`, <Link2 size={15} />, () => setPop({ kind: "link", at: mid(), r: sel.a.r, c: sel.a.c }), !!linkAt(sh, sel.a.r, sel.a.c))}
          {tb(noteAt(sh, sel.a.r, sel.a.c) ? "Edit the note" : "New note", <StickyNote size={15} />, () => setPop({ kind: "note", at: mid(), r: sel.a.r, c: sel.a.c }), !!noteAt(sh, sel.a.r, sel.a.c))}
          {tb(threadAt(sh, sel.a.r, sel.a.c) ? "Comments on this cell" : "New comment", <MessageSquareText size={15} />, () => setPop({ kind: "thread", at: mid(), r: sel.a.r, c: sel.a.c }), !!threadAt(sh, sel.a.r, sel.a.c))}
          {tb("Data validation (what a cell may hold)", <ListChecks size={15} />, () => setPop({ kind: "dv", at: mid() }), !!dvHere)}
          {tb("Conditional formatting", <Highlighter size={15} />, (e) => { const p = under(e); menuAt(e, cfItems(p), "Conditional formatting"); }, !!sh.cf?.some((b) => b.ranges.some((q) => overlaps(q, sel.rect))))}
          {tb("Insert or delete rows and columns", <Rows3 size={15} />, (e) => menuAt(e, linesMenu, "Rows and columns"))}
          {tb("Page setup: how this sheet prints (orientation, scaling, margins, header and footer)", <Printer size={15} />, () => setPop({ kind: "print", at: { x: Math.max(8, innerWidth / 2 - 280), y: 96 } }), !!sh.print?.orient || !!sh.print?.fit)}
          <i className="sh-sep" />
          {tb(side.open ? "Hide the helper" : "The helper: ask about this sheet, explain or write a formula, clean up a column", <Sparkles size={15} />, side.toggle, side.open)}
        </>}
      </div>
      <div className="sh-fx">
        <input key={`${name}:${si}`} className="sh-name mono" defaultValue={name} title="The selected cell (or its name). Type a cell like B12, a block like A1:C5 or a name and press Enter to go there; a new name names the selection" aria-label="Go to cell or name" spellCheck={false} autoCapitalize="characters" autoCorrect="off"
          onFocus={(e) => e.currentTarget.select()} onBlur={(e) => { e.currentTarget.value = name; }}
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.currentTarget.value = name; if (!phone) grid.current?.focus(); else e.currentTarget.blur(); }
            if (e.key !== "Enter") return;
            const typed = e.currentTarget.value.trim(), q = parseRect(typed.replace(/\$/g, ""));
            if (!q) {
              // a name: go to its cells; a new, valid name: give it to the selection (as Excel's Name Box does)
              const tb0 = tablesIn(L.current.book).find((x) => x.t.name.toLowerCase() === typed.toLowerCase());
              if (tb0) { goTo(tb0.si, tb0.t.at); if (!phone) grid.current?.focus(); else e.currentTarget.blur(); return; }
              const n = findName(L.current.book, L.current.si, typed), t = n && nameTarget(L.current.book, n);
              if (t) { goTo(t.si, t.rect); if (!phone) grid.current?.focus(); else e.currentTarget.blur(); return; }
              if (n) { toast(d, `“${shownName(n)}” stands for a value (=${n.ref}), not cells.`); return; }
              const bad = nameProblem(L.current.book, typed, undefined);
              if (bad) { toast(d, `That isn't a cell or a name. Type something like B12, A1:C5 or a name. (${bad})`); return; }
              const ref = here();
              if (change((b) => setName(b, null, { name: typed, ref }))) toast(d, `Named the selection “${typed}”.`);
              if (!phone) grid.current?.focus(); else e.currentTarget.blur();
              return;
            }
            if (L.current.edit) commit();
            setSel(select(L.current.sh, { r: q.r1, c: q.c1 }, { r: q.r2, c: q.c2 }));
            grid.current?.reveal({ r: q.r1, c: q.c1 });
            if (!phone) grid.current?.focus(); else e.currentTarget.blur();
          }} />
        <IconButton className="sh-name-more" label="Names" onMouseDown={(e) => e.preventDefault()} onClick={(e) => menuAt(e, namesMenu(), "Names")} icon={<ChevronDown size={12} />} />
        <span className="sh-fx-mark mono">fx</span>
        <input ref={bar} className={`sh-fx-input${spillFormula !== undefined ? " spilled" : ""}`} value={barText} spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-label="Cell contents" placeholder={phone ? "Tap a cell, then type here" : ""}
          onFocus={() => { const e = L.current.edit; if (!e) startEdit(null, "bar", false); else if (e.at !== "bar") { const next = { ...e, at: "bar" as const }; L.current.edit = next; setEdit(next); } }}
          onChange={(e) => onEditText(e.target.value, e.target.selectionStart ?? e.target.value.length)} onSelect={(e) => { caret.current = e.currentTarget.selectionStart ?? 0; }} onKeyDown={onEditKey} />
        {edit && <>
          <IconButton label="Cancel" onMouseDown={(e) => e.preventDefault()} onClick={() => cancel()} keys="Esc" icon={<XIcon size={14} />} />
          <IconButton label="Done" className="on" onMouseDown={(e) => e.preventDefault()} onClick={() => commit()} title="Done (Enter)" icon={<Check size={14} />} />
        </>}
      </div>
      <OfficeNotices file={file} saver={saver}>
        {loses.length > 0 && (
          <div className="banner of-notice" role="status">
            <span className="grow"><b>CSV keeps values only.</b> Save as Excel to keep {loses.length === 1 ? kept(loses[0]) : `${loses.slice(0, -1).map(kept).join(", ")} and ${kept(loses[loses.length - 1])}`}.</span>
            <button className="btn sm primary" onClick={saveAsExcel}>Save as Excel</button>
          </div>
        )}
        {notes.length > 0 && (
          <div className="banner of-notice sh-notes" role="status">
            <div className="grow">
              <b>{loaded.csv ? "About this file" : "About this workbook"}</b>
              <ul>{notes.map((w) => <li key={w}>{w}</li>)}</ul>
              {loaded.imported && !loaded.csv && !file.readOnly && !file.demo && !file.meta.hasOriginal && <div className="dim">The first time you save, the file as it is now is kept beside it as “{stemOf(file.meta.name)} (original).{file.meta.ext}”.</div>}
            </div>
            <button className="btn sm" onClick={() => setNotes([])}>Dismiss</button>
          </div>
        )}
      </OfficeNotices>
      <div className="sh-main">
      <Grid ref={grid} styles={book.styles} sh={sh} X={X} Y={Y} sel={sel} paint={paint} tlook={tlook} runs={runs} sparks={sparks} d1904={!!book.pkg?.date1904} readOnly={false} onSelEnd={paintNow} listArrow={dvHere?.type === "list" && !dvHere.noArrow} onList={openList} hint={dvHere?.prompt?.show ? dvHere.prompt : null} noteOf={noteOf}
        itemSel={itemSel} onItem={setItemSel} onItemBox={onItemBox} onItemOpen={openItem} onItemMenu={onItemMenu} renderItem={renderItem} phone={phone} edit={edit} marks={marks} onSel={setSel} onPoint={onPoint} onEditText={onEditText} onEditCaret={(at) => { caret.current = at; }}
        onEditAt={(where) => { const e = L.current.edit; if (e && e.at !== where) { const next = { ...e, at: where }; L.current.edit = next; setEdit(next); } }} onEditKey={onEditKey} onCommit={() => commit()}
        onOpen={(_h, how) => { if (how === "bar") bar.current?.focus(); else startEdit(null, "cell", false); }}
        onKey={onKey} onType={(t) => startEdit(t, "cell", true)} onClip={onClip} onFillEnd={fillToEnd} onFill={(src, dest) => { if (change((b) => ops.fill(b, L.current.si, src, dest))) setSel(select(L.current.sh, { r: dest.r1, c: dest.c1 }, { r: dest.r2, c: dest.c2 })); }}
        onResize={onResize} onMenu={onMenu} onFilter={onFilter} onNearEnd={onNearEnd} onFollow={follow} />
      {!phone && (
        <SheetSide side={side}>
          {(shown) => <SheetHelper book={book} si={si} sel={sel} name={file.meta.name} loc={file.meta.loc} shown={shown} apply={change} flush={flush}
            goTo={(at, r, c) => goTo(at, { r1: r, c1: c, r2: r, c2: c })} onError={(m) => toast(d, m, true)} />}
        </SheetSide>
      )}
      </div>
      <input ref={picInput} type="file" accept="image/png,image/jpeg,image/gif" hidden onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (f) void insertPicture(f); }} />
      <div className="sh-foot">
        <Tabs book={book} si={si} onPick={pickSheet} edit={{
          add: () => { if (change((b) => ops.addSheet(b))) pickSheet(L.current.book.sheets.length - 1); },
          rename: async (i) => { const raw = await promptBox({ title: "Rename Sheet", label: "Sheet name", value: L.current.book.sheets[i].name, yes: "Rename" }); if (raw !== null) change((b) => ops.renameSheet(b, i, raw)); },
          remove: async (i) => {
            const s = L.current.book.sheets[i], id = L.current.sh.id;
            if (!(await confirmBox({ title: `Delete the sheet “${s.name}”?`, body: "Formulas that point at it will show #REF!.", yes: "Delete", danger: true }))) return;
            if (change((b) => ops.deleteSheet(b, i))) { const at = L.current.book.sheets.findIndex((x) => x.id === id); pickSheet(at >= 0 ? at : Math.min(i, L.current.book.sheets.length - 1)); }
          },
          move: (from, to) => { const id = L.current.sh.id; if (change((b) => ops.moveSheet(b, from, to))) pickSheet(L.current.book.sheets.findIndex((s) => s.id === id)); },
        }} />
        {stats && <div className="sh-stats mono" role="status">{stats.sum !== null && <span>Sum <b>{stats.sum}</b></span>}{stats.avg !== null && <span>Average <b>{stats.avg}</b></span>}<span>Count <b>{stats.count.toLocaleString("en-US")}</b></span></div>}
      </div>
      {pop?.kind === "filter" && (pop.table !== undefined ? sh.tables?.some((t) => t.id === pop.table && t.filter) : sh.filter) && <FilterPop book={book} si={si} col={pop.col} table={pop.table} at={pop.at} onClose={() => setPop(null)} onApply={(rule) => change((b) => ops.setFilterRule(b, L.current.si, pop.col, rule, pop.table))} onSort={(desc) => sort(desc, pop.col, pop.table)} />}
      {pop?.kind === "sort" && <SortPanel at={pop.at} q={pop.q} col={sel.a.c} header={pop.header} names={colNames(pop.q)} onSort={(keys, header) => change((b) => ops.sortBy(b, si, pop.q, keys, header))} onClose={() => { setPop(null); grid.current?.focus(); }} />}
      {pop?.kind === "dupes" && <DupesPanel at={pop.at} q={pop.q} header={pop.header} names={colNames(pop.q)} onClose={() => { setPop(null); grid.current?.focus(); }}
        onRemove={(cols, header) => { let r = { removed: 0, left: 0 }; change((b) => { const x = ops.removeDuplicates(b, si, pop.q, cols, header); r = x; return x.book; }); return r.removed ? `${r.removed} duplicate ${r.removed === 1 ? "row" : "rows"} taken out; ${r.left} unique ${r.left === 1 ? "row" : "rows"} left.` : "No duplicates found."; }} />}
      {pop?.kind === "numfmt" && <NumberFormatPanel at={pop.at} code={style.nf} value={cell?.v ?? null} d1904={!!book.pkg?.date1904} onPick={(code) => fmt({ nf: code })} onClose={() => { setPop(null); grid.current?.focus(); }} />}
      {pop?.kind === "spark" && <SparkPanel at={pop.at} data={pop.data} where={pop.where} onInsert={insertSpark} onClose={() => { setPop(null); grid.current?.focus(); }} />}
      {pop?.kind === "find" && <FindPanel at={pop.at} draft={findDraft.current} onFind={onFind} onReplace={onReplace} onReplaceAll={onReplaceAll} onClose={(f) => { findDraft.current = f; setPop(null); grid.current?.focus(); }} />}
      {pop?.kind === "link" && <LinkEditor at={pop.at} where={a1(pop.r, pop.c)} link={linkAt(sh, pop.r, pop.c)} text={ops.inputText(book, getCell(sh, pop.r, pop.c)).replace(/^'/, "")} onClose={() => { setPop(null); grid.current?.focus(); }}
        onSave={(l, text) => { if (l.loc && !placeOf(L.current.book, L.current.si, l.loc, parseRect) && !findName(L.current.book, L.current.si, l.loc)) return `There's no ${l.loc} in this workbook. Type a place like Sheet2!A1 or a name.`; change((b) => setLink(b, L.current.si, pop.r, pop.c, l, text)); return null; }}
        onRemove={() => change((b) => removeLink(b, L.current.si, pop.r, pop.c))} />}
      {pop?.kind === "print" && <PrintPanel key={sh.id} at={pop.at} book={book} si={si} sel={ops.reach(sh, sel.rect)} pages={pageCount()} busy={!!busy} onPdf={() => pdfAs(false, false)} onPrint={() => pdfAs(false, true)} onClose={() => setPop(null)}
        onChange={(p) => change((b) => setPrint(b, L.current.si, p))} onArea={(q) => change((b) => setPrintArea(b, L.current.si, q))}
        onTitles={(rows) => change((b) => setPrintTitles(b, L.current.si, rows, printTitles(b, L.current.sh.id).cols))} />}
      {pop?.kind === "mktable" && <MakeTable at={pop.at} book={book} where={pop.where} header={pop.header} onClose={() => setPop(null)} onMake={(header, style) => {
        if (change((b) => makeTable(b, L.current.si, pop.where, header, style))) { const t = L.current.sh.tables?.[L.current.sh.tables.length - 1]; if (t) toast(d, `Made the table ${t.name}. Formulas can use ${t.name}[${t.cols[0]?.name ?? "Column1"}].`); }
      }} />}
      {pop?.kind === "table" && (() => { const t = sh.tables?.find((x) => x.id === pop.id); return t ? <TablePanel key={`${t.id}:${t.name}`} at={pop.at} book={book} t={t} col={sel.a.c} inTotals={!!t.totals && sel.a.r === t.at.r2}
        onClose={() => setPop(null)} onChange={(p) => change((b) => setTable(b, L.current.si, t.id, p))} onConvert={() => change((b) => convertToRange(b, L.current.si, t.id))}
        onTotal={(fn) => { const col = t.cols[L.current.sel.a.c - t.at.c1]; if (!col) return; change((b) => ops.setInput(b, L.current.si, t.at.r2, L.current.sel.a.c, fn === "none" ? "" : `=${totalFormula(t, col.name, fn)}`)); }} /> : null; })()}
      {pop?.kind === "color" && <ColorPop at={pop.at} title="Text colour" value={style.color} none="Automatic" onClose={() => setPop(null)} onPick={(hex) => fmt({ color: hex })} />}
      {pop?.kind === "cf" && <CfEditor at={pop.at} sel={ops.reach(sh, sel.rect)} draft={pop.draft} rule={pop.edit ? sh.cf?.[pop.edit.bi]?.rules[pop.edit.ri] : undefined} ranges={pop.edit ? sh.cf?.[pop.edit.bi]?.ranges : undefined}
        onClose={() => setPop(null)} onSave={(rule, ranges) => {
          const e = pop.edit, ok = change((b) => (e ? setCf(b, L.current.si, e.bi, e.ri, { ...rule, pri: b.sheets[L.current.si].cf![e.bi].rules[e.ri].pri }, ranges) : addCf(b, L.current.si, ranges, rule)));
          return ok || e ? null : "Nothing changed.";
        }} />}
      {pop?.kind === "cfm" && <CfManager book={book} si={si} sel={sel.rect} at={pop.at} onClose={() => setPop(null)} onNew={() => setPop({ kind: "cf", at: pop.at })}
        onEdit={(bi, ri) => setPop({ kind: "cf", at: pop.at, edit: { bi, ri } })} onMove={(bi, ri, dir) => change((b) => moveCf(b, L.current.si, bi, ri, dir))} onDelete={(bi, ri) => change((b) => removeCf(b, L.current.si, bi, ri))} />}
      {pop?.kind === "chart" && (() => { const it = sh.drawing?.items.find((x) => x.id === pop.id); return it?.k === "chart" ? <ChartPanel key={pop.id} at={pop.at} ch={it.chart} onClose={() => setPop(null)}
        onChange={(ch) => change((b) => setItem(b, L.current.si, pop.id, (x) => (x.k === "chart" ? { ...x, chart: ch } : x)))}
        onData={() => { const { book, si } = L.current, fresh = chartFrom(book, si, dataRect(), it.chart.kind, it.chart.stack); if (!fresh.series.length) { toast(d, "Pick the cells to chart first."); return; } change((b) => setItem(b, si, pop.id, (x) => (x.k === "chart" ? { ...x, chart: { ...x.chart, series: fresh.series.map((s, i) => ({ ...s, ...(x.chart.series[i]?.kind ? { kind: x.chart.series[i].kind } : {}), ...(x.chart.series[i]?.color ? { color: x.chart.series[i].color } : {}) })), dirty: 1 } } : x))); }}
        onDelete={() => { setItemSel(null); change((b) => removeItem(b, L.current.si, pop.id)); }} /> : null; })()}
      {pop?.kind === "names" && <NameManager book={book} si={si} at={pop.at} here={here()} onClose={() => setPop(null)}
        onSave={(old, next) => change((b) => setName(b, old, next))} onDelete={(n) => change((b) => removeName(b, n))}
        onGo={(n) => { const t = nameTarget(L.current.book, n); if (t) { setPop(null); goTo(t.si, t.rect); } else toast(d, `“${shownName(n)}” stands for a value (=${n.ref}), not cells.`); }} />}
      {pop?.kind === "note" && <NoteEditor at={pop.at} where={a1(pop.r, pop.c)} note={noteAt(sh, pop.r, pop.c)} onClose={() => { setPop(null); grid.current?.focus(); }}
        onSave={(text) => change((b) => setNote(b, L.current.si, pop.r, pop.c, text, OS_AUTHOR))} onDelete={() => change((b) => setNote(b, L.current.si, pop.r, pop.c, ""))} />}
      {pop?.kind === "thread" && <ThreadPanel at={pop.at} where={a1(pop.r, pop.c)} book={book} thread={threadAt(sh, pop.r, pop.c)} onClose={() => { setPop(null); grid.current?.focus(); }}
        onReply={(text) => change((b) => addComment(b, L.current.si, pop.r, pop.c, text, OS_AUTHOR))} onResolve={(done) => change((b) => resolveThread(b, L.current.si, pop.r, pop.c, done))} onDelete={() => change((b) => removeThread(b, L.current.si, pop.r, pop.c))} />}
      {pop?.kind === "dv" && <DvEditor at={pop.at} rule={dvHere} d1904={!!book.pkg?.date1904} where={ops.reach(sh, sel.rect) ? rectWords(ops.reach(sh, sel.rect)) : ""} onClose={() => setPop(null)}
        onApply={(rule) => change((b) => setDv(b, L.current.si, [ops.reach(L.current.sh, L.current.sel.rect)], rule))} onClear={() => change((b) => setDv(b, L.current.si, [ops.reach(L.current.sh, L.current.sel.rect)], null))} />}
      {pop?.kind === "dvalert" && <DvAlert at={pop.at} style={pop.style} title={pop.title} text={pop.text}
        onKeep={() => { setPop(null); skipDv.current = true; commit(afterDv.current); }}
        onRetry={() => { setPop(null); requestAnimationFrame(() => (document.querySelector(".sh-editor") as HTMLElement | null ?? bar.current)?.focus()); }}
        onCancel={() => { setPop(null); cancel(); }} />}
      {pop?.kind === "dvlist" && (() => { const rule = dvAt(book, si, pop.r, pop.c); return rule ? <DvList at={pop.at} items={listItems(book, si, rule, pop.r, pop.c)} value={ops.inputText(book, getCell(sh, pop.r, pop.c))} onClose={() => { setPop(null); grid.current?.focus(); }} onPick={(v) => change((b) => ops.setInput(b, L.current.si, pop.r, pop.c, v))} /> : null; })()}
      {pop?.kind === "fill" && <ColorPop at={pop.at} title="Fill colour" value={style.fill} none="No fill" onClose={() => setPop(null)} onPick={(hex) => fmt({ fill: hex })} />}
    </div>
  );
}
