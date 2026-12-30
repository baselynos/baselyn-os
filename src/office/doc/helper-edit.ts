// A helper's rewrite of the selected words, put into the document as the smallest real tracked edit: a word-level
// diff of the selection against the rewrite, each changed run its own deletion / insertion, signed with the helper's
// name ("Codex", "Claude", "Mira"…) and today's date, whatever the Track Changes switch says (track.ts records each
// step as it records typing; the step names its author). The owner then accepts or rejects each with the review bar.
// No DOM: runs in Node too.
import { Fragment, Slice, type Node as PmNode } from "@tiptap/pm/model";
import { EditorState, Selection, type Transaction } from "@tiptap/pm/state";
import { changes, oneContainer, placeName, plainMarks, reversibly, trackKey, untrackable } from "./track.ts";
import { spaced } from "./dictation.ts";
import { acceptedBefore, gone, goneRow } from "./accepted.ts";

// ── words ──
export type Tok = { t: string; s: number; e: number };
/** Words, runs of spaces, line breaks and single punctuation marks, with where each sits in the text. */
export function tokens(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(/\n|[^\S\n]+|[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu)) out.push({ t: m[0], s: m.index!, e: m.index! + m[0].length });
  return out;
}
export type Op = { op: "keep" | "del" | "ins"; text: string; a: number; b: number }; // a..b: where in the old text (ins: b = a)

/** The word-level difference between two texts: the longest run of shared words kept, the rest deleted or inserted;
 *  then a tidy pass so a change reads as one (a lone "the" or a space between two changes goes with them). */
export function wordDiff(before: string, after: string): Op[] {
  const A = tokens(before), B = tokens(after);
  let p = 0, s = 0;
  while (p < A.length && p < B.length && A[p].t === B[p].t) p++;
  while (s < A.length - p && s < B.length - p && A[A.length - 1 - s].t === B[B.length - 1 - s].t) s++;
  const a = A.slice(p, A.length - s), b = B.slice(p, B.length - s);
  // the middle: the longest common subsequence when it's small enough to work out, else all of it changes
  const pairs: [number, number][] = [];
  if (a.length && b.length && a.length * b.length <= 4_000_000) {
    const w = b.length + 1, L = new Uint16Array((a.length + 1) * w);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i * w + j] = a[i].t === b[j].t ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
      if (a[i].t === b[j].t) { pairs.push([i, j]); i++; j++; } else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) i++; else j++;
    }
  }
  type Raw = { op: Op["op"]; ai: number[]; bj: number[] };
  const raw: Raw[] = [];
  const push = (op: Op["op"], ai: number[], bj: number[]) => { const last = raw[raw.length - 1]; if (last && last.op === op) { last.ai.push(...ai); last.bj.push(...bj); } else raw.push({ op, ai, bj }); };
  let i = 0, j = 0;
  for (const [pi, pj] of [...pairs, [a.length, b.length] as [number, number]]) {
    while (i < pi) push("del", [i++], []);
    while (j < pj) push("ins", [], [j++]);
    if (pi < a.length) push("keep", [i++], [j++]);
  }
  // a short shared stretch between two changes (spaces, punctuation, one or two short words) is changed with them
  for (let k = 1; k < raw.length - 1; k++) {
    const r = raw[k];
    if (r.op !== "keep") continue;
    const words = r.ai.map((x) => a[x].t).filter((t) => /[\p{L}\p{N}]/u.test(t));
    if (words.length <= 2 && words.every((t) => t.length <= 4) && raw[k - 1].op !== "keep" && raw[k + 1].op !== "keep") {
      raw.splice(k, 1, { op: "del", ai: r.ai, bj: [] }, { op: "ins", ai: [], bj: r.bj });
    }
  }
  // the changes in each stretch between kept words: one deletion, then one insertion
  const out: Op[] = [];
  const at = (x: number) => (x < a.length ? a[x].s : p + a.length > 0 ? (A[p + a.length - 1]?.e ?? 0) : 0);
  if (p) out.push({ op: "keep", text: before.slice(0, A[p - 1].e), a: 0, b: A[p - 1].e });
  for (let k = 0; k < raw.length;) {
    if (raw[k].op === "keep") { const r = raw[k++]; const s0 = a[r.ai[0]].s, e0 = a[r.ai[r.ai.length - 1]].e; out.push({ op: "keep", text: before.slice(s0, e0), a: s0, b: e0 }); continue; }
    const del: number[] = [], ins: number[] = [];
    while (k < raw.length && raw[k].op !== "keep") { del.push(...raw[k].ai); ins.push(...raw[k].bj); k++; }
    del.sort((x, y) => x - y); ins.sort((x, y) => x - y);
    const start = del.length ? a[del[0]].s : at(k < raw.length ? raw[k].ai[0] : a.length);
    if (del.length) out.push({ op: "del", text: before.slice(a[del[0]].s, a[del[del.length - 1]].e), a: a[del[0]].s, b: a[del[del.length - 1]].e });
    const end = del.length ? a[del[del.length - 1]].e : start;
    if (ins.length) out.push({ op: "ins", text: after.slice(b[ins[0]].s, b[ins[ins.length - 1]].e), a: end, b: end });
  }
  if (s) { const s0 = A[A.length - s].s; out.push({ op: "keep", text: before.slice(s0), a: s0, b: before.length }); }
  return out.filter((o) => o.text);
}

// ── the selection as text, and back to positions ──
type Seg = { s: number; e: number; from: number; to: number; kind: "text" | "break" | "atom" };
const REVISED = new Set(["insertion", "formatChange"]);
/** The selected words as plain text, as they read with every change accepted (paragraphs one line each; words already
 *  marked deleted left out; anything that isn't text, a picture or a kept piece, as one "\ufffc" that a rewrite never
 *  removes), and where each character sits in the document. `pending`: the words hold an unsettled change other than
 *  a deletion (an insertion, a formatting change, a paragraph mark's); `cells`: how many table cells they reach into. */
export function selectionText(doc: PmNode, from: number, to: number) {
  const segs: Seg[] = [];
  let text = "", lastEnd = -1, pending = false;
  const cells = new Set<number>();
  let wall = false; // something left out since the last paragraph (a deleted row): never joined across
  doc.nodesBetween(from, to, (n, pos) => {
    // a deleted table row reads as gone, as deleted words do; an inserted one is an unsettled change
    if (goneRow(n)) { wall = true; return false; }
    if (n.type.name === "tableRow" && n.attrs.rRev) pending = true;
    // a block kept whole or with no words to edit (a table of contents, a content control, a page break, a rule): a wall
    // too, never joined across or taken out by a rewrite
    if (n.isBlock && n.isAtom) { wall = true; return false; }
    if (n.isTextblock) {
      const a = Math.max(from, pos + 1), z = Math.min(to, pos + n.nodeSize - 1);
      // which cell it's in (-1: none)
      const $p = doc.resolve(pos);
      let cell = -1;
      for (let d = $p.depth; d > 0; d--) if (/^table(Cell|Header)$/.test($p.node(d).type.name)) { cell = $p.before(d); break; }
      cells.add(cell);
      if (n.attrs.pIns || n.attrs.pDel || n.attrs.pChange || n.attrs.pMark || n.attrs.pSect) pending = true;
      if (lastEnd >= 0) { segs.push({ s: text.length, e: text.length + 1, from: lastEnd, to: a, kind: wall ? "atom" : "break" }); text += "\n"; }
      wall = false;
      n.forEach((c, off) => {
        const cs = pos + 1 + off, ce = cs + c.nodeSize, x = Math.max(a, cs), y = Math.min(z, ce);
        if (y <= x) return;
        if (gone(c)) return; // already deleted: not part of the words (accepted-text.ts)
        if (c.marks.some((m) => REVISED.has(m.type.name))) pending = true;
        if (c.isText) { segs.push({ s: text.length, e: text.length + (y - x), from: x, to: y, kind: "text" }); text += c.text!.slice(x - cs, y - cs); }
        else { segs.push({ s: text.length, e: text.length + 1, from: x, to: y, kind: "atom" }); text += "\ufffc"; }
      });
      lastEnd = z;
      return false;
    }
    return true;
  });
  /** The document position of a place in the text (at a paragraph break: the end of the paragraph before it). */
  const posAt = (o: number) => {
    for (const g of segs) {
      if (o < g.s) return g.from;
      if (o < g.e || (o === g.e && g === segs[segs.length - 1])) return g.kind === "text" ? g.from + (o - g.s) : o === g.s ? g.from : g.to;
    }
    return segs.length ? segs[segs.length - 1].to : from;
  };
  /** The document ranges a stretch of the text covers, never a kept piece. */
  const rangesOf = (a: number, b: number): [number, number][] => {
    const out: [number, number][] = [];
    for (const g of segs) {
      const x = Math.max(a, g.s), y = Math.min(b, g.e);
      if (y <= x || g.kind === "atom") continue;
      const r: [number, number] = g.kind === "text" ? [g.from + (x - g.s), g.from + (y - g.s)] : [g.from, g.to];
      const last = out[out.length - 1];
      if (last && last[1] === r[0]) last[1] = r[1]; else out.push(r);
    }
    return out;
  };
  // `untrackable`: the words are somewhere tracked changes can't be marked (a code block)
  // `crosses`: the words reach across a list's, a quote's or a table cell's edge
  return { text, posAt, rangesOf, pending, cells: cells.size, untrackable: untrackable(doc, from, to), crosses: !oneContainer(doc, from, to) };
}
/** What a helper's change that Track changes couldn't put back says (track.ts reversibly). */
export const NOT_REVERSIBLE = "The helper's change didn't go in: Track changes couldn't have put it back exactly, so nothing was changed. Try fewer words.";
/** Why a rewrite of these words can't go in, or null. */
export function cantRewrite(sel: { pending: boolean; cells: number; untrackable?: string | null; crosses?: boolean }): string | null {
  if (sel.untrackable) return `The helper can't change words in ${placeName(sel.untrackable)}: tracked changes can't be marked there. Copy its suggestion instead.`;
  if (sel.cells > 1) return "Select the words of one table cell, or text outside a table: a rewrite can't move words between cells.";
  if (sel.crosses) return "Select words in one place: a rewrite can't reach across the edge of a list, a quote or a table cell, because Track changes couldn't put it back exactly. Do each part on its own.";
  if (sel.pending) return "Accept or reject the changes in the selected words first: a helper reworks settled text.";
  return null;
}

/** The words a suggestion was asked about, followed through every edit since (its own and the owner's), so it's put
 *  back where they are now, and never over other words that happen to read the same; gone when they were deleted. */
export class Passage {
  from: number; to: number; gone = false;
  constructor(from: number, to: number) { this.from = from; this.to = to; }
  map(tr: Transaction) {
    const a = tr.mapping.mapResult(this.from, 1), b = tr.mapping.mapResult(this.to, -1);
    if (a.deletedAfter && b.deletedBefore && a.pos >= b.pos) this.gone = true; // everything it held was taken out
    this.from = a.pos; this.to = Math.max(a.pos, b.pos);
  }
}

/** A helper's text as the selection's lines: paragraphs one line each (a blank line between them, or one line break). */
export const asLines = (s: string) => s.replace(/\r\n?/g, "\n").replace(/\n[^\S\n]*\n+/g, "\n").trim();

/** Puts the helper's rewrite of `from`..`to` into the document as tracked changes in `author`'s name: from the end
 *  back, so every position still holds. Returns how many tracked changes it really made, counted in the document
 *  after (0: the rewrite is the same text). */
export function applyRewrite(state: () => EditorState, dispatch: (tr: Transaction) => void, from: number, to: number, rewrite: string, author: string): number {
  const sel = selectionText(state().doc, from, to);
  const why = cantRewrite(sel);
  if (why) throw new Error(why);
  const ops = wordDiff(sel.text, asLines(rewrite).replace(/￼/g, ""));
  // made only if Track changes could put it back exactly (tried on a copy first)
  return reversibly(state, dispatch, (state, dispatch) => {
    const send = (tr: Transaction) => dispatch(tr.setMeta(trackKey, { as: author, keepSelection: true }));
    const had = new Set(changes(state().doc).map((c) => c.id));
    for (let k = ops.length - 1; k >= 0; k--) {
      const o = ops[k];
      if (o.op === "keep") continue;
      if (o.op === "del") { for (const [x, y] of sel.rangesOf(o.a, o.b).reverse()) send(state().tr.delete(x, y)); continue; }
      // an insertion: its lines in one step, a new paragraph between them
      send(linesAt(state(), sel.posAt(o.a), o.text.split("\n")));
    }
    return new Set(changes(state().doc).filter((c) => c.author === author && !had.has(c.id)).map((c) => c.id)).size;
  }, NOT_REVERSIBLE);
}

/** A rewrite put in the way the owner typing it would (Replace in the helper panel): only the words that change
 *  (wordDiff), all in one transaction, so one ⌘Z takes it back. Nothing is signed by the helper: with the document's
 *  Track changes off the new words simply take the old ones' place, and with it on they're tracked as the owner's own
 *  typing is. Refused where a rework would be (cantRewrite). */
export function replaceWords(state: EditorState, from: number, to: number, rewrite: string): Transaction {
  const sel = selectionText(state.doc, from, to);
  const why = cantRewrite(sel);
  if (why) throw new Error(why);
  const ops = wordDiff(sel.text, asLines(rewrite).replace(/￼/g, ""));
  const tr = state.tr;
  // from the end back, so every place found in the words as they were is still where it was
  for (let k = ops.length - 1; k >= 0; k--) {
    const o = ops[k];
    if (o.op === "keep") continue;
    if (o.op === "del") { for (const [x, y] of sel.rangesOf(o.a, o.b).reverse()) tr.delete(x, y); continue; }
    const now = EditorState.create({ schema: state.schema, doc: tr.doc });
    for (const step of linesAt(now, sel.posAt(o.a), o.text.split("\n")).steps) tr.step(step);
  }
  return tr;
}

// what a paragraph made by Enter doesn't take from the one it splits (extensions.ts: keepOnSplit false), nor a new one here
const NOT_ON_SPLIT = new Set(["sect", "breakBefore", "pIns", "pDel", "pChange", "pMark", "pSect", "sectPr", "ppr", "markRpr", "tocMark"]);
/** Lines of text put in at `at` (inside a paragraph) as one step, as a paste of plain paragraphs goes in: the first
 *  carries on the paragraph there, each next one is a paragraph of its own like it (as Enter makes one), and the words
 *  that were after `at` end the last. Each line has the formatting at `at`, as typing there would; Track Changes
 *  records the step like any paste (the words inserted, the new paragraph marks inserted). */
export function linesAt(state: EditorState, at: number, lines: string[]): Transaction {
  const $at = state.doc.resolve(at), block = $at.parent, marks = plainMarks($at.marks());
  if (lines.length < 2) return lines[0] ? state.tr.insert(at, state.schema.text(lines[0], marks)) : state.tr;
  const attrs = Object.fromEntries(Object.entries(block.attrs).map(([k, v]) => [k, NOT_ON_SPLIT.has(k) ? null : v]));
  const paras = lines.map((line) => block.type.create(attrs, line ? state.schema.text(line, marks) : null));
  // in a list item's numbered paragraph, each line after the first is a numbered item of its own, as Enter makes one
  // there in Word (a paragraph under the number would take the number away when its mark is rejected)
  const item = $at.depth >= 2 ? $at.node(-1) : null;
  if (item?.type.name === "listItem" && $at.index(-1) === 0) return state.tr.replace(at, at, new Slice(Fragment.from(paras.map((p) => item.type.create(null, p))), 2, 2));
  return state.tr.replace(at, at, new Slice(Fragment.from(paras), 1, 1));
}

/** The place in a paragraph nearest `at`, looking back first: a cursor's own place; the end of a table cell's words
 *  after a cell selection, of the document's after Select All. */
export function textPlace(doc: PmNode, at: number): number {
  const $at = doc.resolve(Math.max(0, Math.min(at, doc.content.size)));
  if ($at.parent.isTextblock) return $at.pos;
  return (Selection.findFrom($at, -1, true) ?? Selection.findFrom($at, 1, true))?.from ?? $at.pos;
}

/** Puts the helper's words in at `at` as one tracked insertion (a new paragraph for each of its lines after the first)
 *  in its name. The first line follows what's before it with a space and a capital as needed, read from the accepted
 *  text, as dictation does. */
/** An answer put in at the cursor the way the owner typing it would (Insert at cursor in the helper panel), in one
 *  step, so one ⌘Z takes it back: plain with the document's Track changes off, tracked as the owner's typing with it on.
 *  Never signed by the helper. Null when there's nothing to put in. */
export function insertPlain(state: EditorState, at: number, words: string): Transaction | null {
  const lines = asLines(words).split("\n");
  if (!lines[0]) return null;
  const place = textPlace(state.doc, at);
  const no = untrackable(state.doc, place);
  if (no) throw new Error(`The helper's words can't go into ${placeName(no)}. Put the cursor outside it, or copy the answer.`);
  lines[0] = spaced(acceptedBefore(state.doc.resolve(place)), lines[0]);
  return linesAt(state, place, lines);
}

export function insertAs(state: () => EditorState, dispatch: (tr: Transaction) => void, at: number, words: string, author: string) {
  const lines = asLines(words).split("\n");
  if (!lines[0]) return;
  const st = state(), place = textPlace(st.doc, at);
  const no = untrackable(st.doc, place);
  if (no) throw new Error(`The helper's words can't go into ${placeName(no)}: tracked changes can't be marked there. Put the cursor outside it, or copy the answer.`);
  lines[0] = spaced(acceptedBefore(st.doc.resolve(place)), lines[0]);
  reversibly(state, dispatch, (state, dispatch) => dispatch(linesAt(state(), place, lines).setMeta(trackKey, { as: author })), NOT_REVERSIBLE);
}
