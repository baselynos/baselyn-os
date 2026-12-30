// A selection that crosses a table's edge, as Word's does: once one end is inside a table and the other outside it,
// it takes whole rows, every row from that end's to the table's edge (Word selects rows, never part of a row, across
// a table's edge). Deleting, cutting or typing over it takes those rows and the words outside the table, never the
// paragraph mark right before a table (a table always has one before it); with Track changes on, the words are marked
// deleted and the rows deleted rows (§17.13.5.14), so Reject all puts it all back. A cut's paste brings the rows back
// as a table. No DOM.
import { Fragment, Slice, type Node as PmNode, type ResolvedPos } from "@tiptap/pm/model";
import { Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { Mappable } from "@tiptap/pm/transform";
import { TableMap } from "@tiptap/pm/tables";
import { dropRow, newRevId, rangeMarker, revDate, trackAuthor, trackKey } from "./track.ts";
import { joinIntoNext } from "./para-mark.ts";

/** One end of the range inside a table: the table, the row that end is in, and the boundary the range reaches to
 *  (before that row for the start, after it for the end). */
type Edge = { table: number; row: number; at: number };
export type RowsRange = { from: number; to: number; start?: Edge; end?: Edge };

/** Where a selection from a to b reaches when it crosses a table's edge, or null when it crosses none (inside one
 *  table's cells, or outside every table, it's an ordinary selection). */
export function rowsRange(doc: PmNode, a: number, b: number): RowsRange | null {
  const from = Math.min(a, b), to = Math.max(a, b);
  if (from === to) return null;
  const $f = doc.resolve(from), $t = doc.resolve(to), d = $f.sharedDepth(to);
  const edge = ($p: ResolvedPos, start: boolean): Edge | undefined => {
    if ($p.depth < d + 3 || $p.node(d + 1).type.name !== "table") return undefined;
    const table = $p.node(d + 1), row = $p.index(d + 1), tpos = $p.before(d + 1);
    let at = tpos + 1;
    for (let i = 0; i < (start ? row : row + 1); i++) at += table.child(i).nodeSize;
    return { table: tpos, row, at };
  };
  const start = edge($f, true), end = edge($t, false);
  return start || end ? { from: start ? start.at : from, to: end ? end.at : to, start, end } : null;
}

/** Whether a table comes next after `at` (a textblock's end) in document order, whatever closes in between: the
 *  textblock is the last before the table, at any depth (a quote's last paragraph, a list item's), and its mark the
 *  one Word never takes out before a table (review gate check). */
function tableAfter(doc: PmNode, at: number): boolean {
  for (let q = at; ; ) {
    const $q = doc.resolve(q);
    if ($q.nodeAfter) return $q.nodeAfter.type.name === "table";
    if ($q.depth === 0 || /^table(Cell|Header|Row)?$/.test($q.parent.type.name)) return false;
    q = $q.after();
  }
}
/** Whose change a tracked deletion is: the author, or null with Track changes off. */
type Who = () => string | null;
const own = (marks: readonly { type: { name: string }; attrs: Record<string, any> }[], author: string) => marks.some((m) => m.type.name === "insertion" && m.attrs.author === author) && !marks.some((m) => m.type.name === "deletion");

/** The range taken out as Word takes it out, `content` put in where the words outside the tables began (or, for a
 *  range that starts inside a table, where they end; tracked, after the deleted words). Untracked: the rows go (a merge reaching past them goes on, as
 *  Word's row deletion leaves it: track.ts dropRow) and the words with them. Tracked: the words are marked deleted,
 *  each paragraph mark inside too but the one right before a table, and each row a deleted row; the owner's own
 *  insertions really go. Where the words go in, after. */
export function replaceRows(tr: Transaction, r: RowsRange, content: Slice, author: string | null): number {
  const doc = tr.doc, schema = doc.type.schema;
  // the words outside the tables: from the start end (or the end of the table it's in) to the end end (or the end of
  // the words of the last paragraph before the table it's in: that paragraph's mark stays)
  const t1 = r.start ? doc.nodeAt(r.start.table)! : null, t2 = r.end ? doc.nodeAt(r.end.table)! : null;
  let ta = r.start ? r.start.table + t1!.nodeSize : r.from;
  let tb = r.to;
  if (r.end) {
    tb = ta;
    const $t = doc.resolve(r.end.table), i = $t.index();
    // (the last paragraph before the table, its mark the one that stays: past a rule or anything else with no words
    // of its own between, which stays too, review gate 4)
    let k = i - 1, pos = r.end.table;
    while (k >= 0 && $t.parent.child(k).isLeaf) { pos -= $t.parent.child(k).nodeSize; k--; }
    let before: PmNode | null = k >= 0 ? $t.parent.child(k) : null;
    if (before) pos -= before.nodeSize;
    while (before && !before.isTextblock && before.lastChild) { pos = pos + before.nodeSize - 1 - before.lastChild.nodeSize; before = before.lastChild; }
    if (before?.isTextblock && pos + before.nodeSize - 1 > ta) tb = pos + before.nodeSize - 1;
  }
  // (from a table's row out: the words begin inside the paragraph after the table when the words end there too, so
  // that paragraph stays, its words going, its mark with it, and two tables never end up side by side, review gate 3)
  if (r.start && tb > ta) { const next = doc.nodeAt(ta); if (next?.isTextblock && tb <= ta + next.nodeSize - 1) ta += 1; }
  const rows = (table: PmNode, tpos: number, from: number, to: number) => {
    const out: number[] = [];
    let p = tpos + 1;
    table.forEach((row, _o, i) => { if (i >= from && i <= to) out.push(p); p += row.nodeSize; });
    return out;
  };
  const gone2 = t2 ? rows(t2, r.end!.table, 0, r.end!.row) : [], gone1 = t1 ? rows(t1, r.start!.table, r.start!.row, t1.childCount - 1) : [];
  // (what's put in goes where the words outside began, nothing being left between; tracked, after the deleted words,
  // as typing over a selection puts the new words after the old)
  let put = author === null ? (r.start ? (r.end ? ta : r.to) : r.from) : r.end ? tb : r.to;
  if (author === null) {
    // last to first, so every place before is still where it was
    const steps = tr.mapping.maps.length, map = (p: number) => tr.mapping.slice(steps).map(p);
    const drop = (table: PmNode, tpos: number, list: number[]) => {
      if (list.length === table.childCount) { tr.delete(map(tpos), map(tpos + table.nodeSize)); return; }
      for (const p of [...list].reverse()) dropRow(tr, map(p));
    };
    if (t2) drop(t2, r.end!.table, gone2);
    if (tb > ta) tr.delete(map(ta), map(tb));
    if (t1) drop(t1, r.start!.table, gone1);
    put = map(put);
  } else {
    // marked, nothing moved: deleted words, deleted marks, deleted rows (the owner's own insertions really go); these
    // steps are the change as it's tracked, so the recorder leaves them be (what's put in after is its to record)
    const first = tr.steps.length, date = revDate(), id = newRevId(), del = schema.marks.deletion.create({ id, author, date });
    const really: [number, number][] = [], reallyRows: number[] = [], joins: number[] = [];
    const markWords = (a: number, b: number) => {
      doc.nodesBetween(a, b, (n, pos, parent, index) => {
        if (n.type.name === "tableRow" && pos >= a && pos + n.nodeSize <= b) {
          if (n.attrs.rRev?.kind === "ins" && n.attrs.rRev.author === author) { reallyRows.push(pos); return false; }
          if (n.attrs.rRev?.kind !== "del") tr.setNodeMarkup(pos, undefined, { ...n.attrs, rRev: { kind: "del", id, author, date } });
          return true;
        }
        if (n.isTextblock) {
          // (a paragraph's mark inside what goes: deleted, but a cell's last paragraph's, which is the cell's own end,
          // and the one right before a table, which stays, wherever the table is in the range, review gate 1; the
          // owner's own inserted mark goes outright, the two paragraphs one again, as Word cancels your own
          // insertion, review gate 2)
          const end = pos + n.nodeSize - 1, cellEnd = /^table(Cell|Header)$/.test(parent?.type.name ?? "") && index === parent!.childCount - 1;
          const beforeTable = tableAfter(doc, pos + n.nodeSize);
          if (end < b && end >= a && !cellEnd && !beforeTable && !n.attrs.pDel) {
            if (n.attrs.pIns?.author === author) { tr.setNodeMarkup(pos, undefined, { ...n.attrs, pIns: null }); if (parent?.maybeChild(index + 1)?.isTextblock) joins.push(pos + n.nodeSize); }
            else tr.setNodeMarkup(pos, undefined, { ...n.attrs, pDel: { id, author, date } });
          }
          n.forEach((c, off) => {
            const s = Math.max(a, pos + 1 + off), e = Math.min(b, pos + 1 + off + c.nodeSize);
            // (a range's marker is never part of a deletion, as in Word: markers sit between runs)
            if (e <= s || !c.isInline || rangeMarker(c)) return;
            if (own(c.marks as never, author)) really.push([s, e]);
            else if (!c.marks.some((m) => m.type.name === "deletion")) tr.addMark(s, e, del);
          });
          return false;
        }
        return true;
      });
    };
    for (const p of gone2) markWords(p, p + doc.nodeAt(p)!.nodeSize);
    if (tb > ta) markWords(ta, tb);
    for (const p of gone1) markWords(p, p + doc.nodeAt(p)!.nodeSize);
    const steps = tr.mapping.maps.length, map = (p: number) => tr.mapping.slice(steps).map(p);
    for (const p of reallyRows.sort((x, y) => y - x)) dropRow(tr, map(p));
    for (const [a, b] of really.sort((x, y) => y[0] - x[0])) tr.delete(map(a), map(b));
    // (the owner's own new paragraph marks gone: each paragraph joined to the next, which keeps its mark, unless its
    // row went with it)
    for (const jn of joins.sort((x, y) => y - x)) {
      const m = tr.mapping.slice(steps).mapResult(jn);
      if (!m.deleted) joinIntoNext(tr, m.pos); // (the second paragraph left, its key and properties: review gate check)
    }
    put = map(put);
    tr.setMeta(trackKey, { ...(tr.getMeta(trackKey) ?? {}), marked: [first, tr.steps.length] });
  }
  if (content.size) {
    const before = tr.doc.content.size;
    tr.replace(put, put, content);
    return put + (tr.doc.content.size - before);
  }
  return put;
}

/** The rows-and-words selection: its ends, and its range, are where the owner put them (inside the text, so the
 *  screen shows them and what works on words, a format, a comment, a bookmark, works on those words); what it takes
 *  out, copies and replaces reaches across whole rows (rowsRange). */
export class RowsSelection extends Selection {
  readonly rows: RowsRange;
  readonly who: Who;
  constructor($anchor: ResolvedPos, $head: ResolvedPos, rows: RowsRange, who: Who) {
    super($anchor, $head);
    this.rows = rows;
    this.who = who;
  }
  map(doc: PmNode, mapping: Mappable): Selection { return rowsOrText(doc.resolve(mapping.map(this.anchor)), doc.resolve(mapping.map(this.head)), this.who); }
  eq(other: Selection): boolean { return other instanceof RowsSelection && other.anchor === this.anchor && other.head === this.head; }
  toJSON() { return { type: "docRows", anchor: this.anchor, head: this.head }; }
  static fromJSON(doc: PmNode, json: { anchor: number; head: number }) { return rowsOrText(doc.resolve(json.anchor), doc.resolve(json.head), () => null); }
  /** What a copy or a cut takes: the words outside the tables and the whole rows, the rows a table of their own. */
  content(): Slice {
    const doc = this.$from.doc, r = this.rows, parts: PmNode[] = [];
    // (the rows a table of their own on their grid, as the table had them: a merge down rows from a row left behind
    // stands as an empty cell in the first row taken, as many rows down as it reaches among them, and one reaching past
    // the last row taken stops there, so every cell pasted keeps its column, review gate 5)
    const tableOf = (e: Edge, start: boolean) => {
      const t = doc.nodeAt(e.table)!, map = TableMap.get(t), r0 = start ? e.row : 0, r1 = start ? t.childCount - 1 : e.row, rows: PmNode[] = [];
      for (let r = r0; r <= r1; r++) {
        const row = t.child(r), cells: PmNode[] = [], seen = new Set<number>();
        for (let c = 0; c < map.width; c++) {
          const at = map.map[r * map.width + c];
          if (seen.has(at)) continue;
          seen.add(at);
          const rect = map.findCell(at), cell = t.nodeAt(at)!, down = Math.min(rect.bottom, r1 + 1);
          if (rect.top === r) cells.push(cell.attrs.rowspan === down - r ? cell : cell.type.create({ ...cell.attrs, rowspan: down - r }, cell.content, cell.marks));
          else if (r === r0 && rect.top < r0) cells.push(cell.type.create({ ...cell.attrs, rowspan: down - r0, wid: null }, cell.type.schema.nodes.paragraph.create()));
        }
        rows.push(row.type.create(row.attrs, cells, row.marks));
      }
      return t.type.create(t.attrs, rows);
    };
    if (r.start) parts.push(tableOf(r.start, true));
    const a = r.start ? r.start.table + doc.nodeAt(r.start.table)!.nodeSize : r.from, b = r.end ? r.end.table : r.to;
    const mid = b > a ? doc.slice(a, b) : Slice.empty;
    if (r.end) parts.push(tableOf(r.end, false));
    if (!r.start && !r.end) return doc.slice(r.from, r.to);
    // (the words: open where they begin or end in a paragraph; the tables whole)
    const content = Fragment.from(r.start ? [parts[0]] : []).append(mid.content).append(Fragment.from(r.end ? [parts[parts.length - 1]] : []));
    return new Slice(content, r.start ? 0 : mid.openStart, r.end ? 0 : mid.openEnd);
  }
  replace(tr: Transaction, content: Slice = Slice.empty): void {
    const end = replaceRows(tr, this.rows, content, this.who());
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(end, tr.doc.content.size)), -1));
  }
  replaceWith(tr: Transaction, node: PmNode): void { this.replace(tr, new Slice(Fragment.from(node), 0, 0)); }
}
// (once: a module loaded twice, as a test's module runner may, finds it there already)
try { Selection.jsonID("docRows", RowsSelection); } catch { /* registered by the first copy */ }

/** The selection from $a to $h: whole rows where it crosses a table's edge, else an ordinary text selection. */
export function rowsOrText($a: ResolvedPos, $h: ResolvedPos, who: Who): Selection {
  const r = rowsRange($a.doc, $a.pos, $h.pos);
  return r && $a.parent.inlineContent && $h.parent.inlineContent ? new RowsSelection($a, $h, r, who) : TextSelection.between($a, $h);
}
/** Whose deletion this editor's edits are now (the tracking plugin's author while Track changes is on). */
export const whoIn = (state: () => EditorState): Who => () => trackAuthor(state());

/** The rows a selection takes, drawn as selected (the browser's own selection shows only its ends' words). */
export function rowsDecorations(state: EditorState): { from: number; to: number }[] {
  const sel = state.selection;
  if (!(sel instanceof RowsSelection)) return [];
  const out: { from: number; to: number }[] = [], { from, to } = sel.rows;
  state.doc.nodesBetween(from, to, (n, pos) => { if (n.type.name === "tableRow" && pos >= from && pos + n.nodeSize <= to) { out.push({ from: pos, to: pos + n.nodeSize }); return false; } return true; });
  return out;
}
