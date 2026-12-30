// Seeded random edit sequences through the editor itself: a Word file opened as the editor opens it (a headless tiptap
// editor with every plugin the browser editor runs), then 5–30 random operations, each made the way the editor makes it
// (its own commands, and the functions its toolbar, menus, dialogs, dictation and helper call: doc-ops.ts, dictation.ts,
// helper-edit.ts, stories.ts), and after each one the document is held to what must always be true:
//  - it saves: every guard passes (strict XML, the package and content model, the inventory);
//  - saved and opened again, it's the same document;
//  - its accepted text, decided in the editor, is the same as decided in the saved file's XML;
//  - nothing the operation didn't take out is gone (an inventory of note numbers, comments, bookmarks, fields,
//    pictures, equations, content controls, text boxes, tables, rows, cells and breaks);
//  - after a run of tracked edits, Reject all gives back the text from before Track changes went on.
// Synthetic words only. No DOM.
import { Editor } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import { Fragment, Slice, type Node as PmNode } from "@tiptap/pm/model";
import { strFromU8, unzipSync } from "fflate";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { cases as oracleCases, fileFor, zipOf as oracleZip } from "./office-doc-oracle.ts";
import { differentialCases, zipOf as diffZip } from "./office-doc-differential.ts";
import { docEditor, islandIds, stripForeign } from "../src/office/doc/extensions.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { baseline } from "../src/office/doc/docx-keep.ts";
import { decideNotes, decided, decision, keptStories, xmlRevisions } from "../src/office/doc/stories.ts";
import { crossCheck, decidedInXml } from "../src/office/doc/crosscheck.ts";
import { digest } from "../src/office/doc/digest.ts";
import { modelAtoms, type Atoms } from "../src/office/doc/docx-check.ts";
import { authors, changes } from "../src/office/doc/track.ts";
import { dictate, TakePoint } from "../src/office/doc/dictation.ts";
import { rowsRange, type RowsRange } from "../src/office/doc/rows.ts";
import { applyRewrite, insertAs } from "../src/office/doc/helper-edit.ts";
import { addBookmark, buildToc, insertBreak, insertCrossRef, insertNote, placedBookmarks, removeBookmark, removeComment, removeNoteRef, replyTo, setBoxWords, setComment, startComment, updateCrossRefs, withUndone } from "../src/office/doc/doc-ops.ts";
import { boxLines } from "../src/office/doc/textbox.ts";
import { bookmarks, refTargets } from "../src/office/doc/xref.ts";
import type { DocComment } from "../src/office/doc/docx-comments.ts";
import { PASTE_MARK, clipOf, pasteMark, pasteOf, type Clip, type Where } from "../src/office/doc/clipboard.ts";
import { Mapping, ReplaceAroundStep, ReplaceStep } from "@tiptap/pm/transform";
import type { DocNote } from "../src/office/doc/notes.ts";
import { LIST_INDENT, linedLook, resolvePara, sameLook, type DocModel, type DocSettings, type ParaKind, type PNode, type SectType } from "../src/office/doc/model.ts";

// ── the files the sequences start from ──
/** Every Word-made fixture, every case of the Word oracle's revision matrix (office-doc-oracle.ts), and every 20th
 *  case of the differential matrix (office-doc-differential.ts): (name, bytes). */
export function corpus(): [string, Uint8Array][] {
  const dir = new URL("./fixtures/office/doc/", import.meta.url);
  return [
    ...readdirSync(dir).filter((f) => f.endsWith(".docx")).sort().map((f) => [f, new Uint8Array(readFileSync(new URL(f, dir)))] as [string, Uint8Array]),
    ...oracleCases().filter((c) => c.name !== "word-revisions").map((c) => [`oracle:${c.name}`, oracleZip(c.files)] as [string, Uint8Array]),
    ...differentialCases().filter((_, i) => i % 20 === 0).map((c) => [`diff:${c.name}`, diffZip(c.files)] as [string, Uint8Array]),
    ["seq:tables", oracleZip(fileFor((k) => (k.story === "body" ? TABLES_BODY : `<w:p><w:r><w:t>In ${k.story}</w:t></w:r></w:p>`), undefined, true))],
  ];
}
/** Several tables for the steps across a table's edge (rows.ts, its gate review): a merge down rows, paragraphs
 *  between them, a rule right before one, a list item before another. */
const TABLES_BODY = (() => {
  const r = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`, para = (t: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${t ? r(t) : ""}</w:p>`;
  const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${pr}</w:tcPr>${inner}</w:tc>`;
  const tbl = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;
  const row = (a: string, b: string) => `<w:tr>${tc(para(a))}${tc(para(b))}</w:tr>`;
  const vm = (start: boolean) => (start ? '<w:vMerge w:val="restart"/>' : "<w:vMerge/>");
  return para("Opening words here") + tbl(`<w:tr>${tc(para("Merged down"), vm(true))}${tc(para("First right"))}</w:tr><w:tr>${tc("<w:p/>", vm(false))}${tc(para("Second right"))}</w:tr>${row("Third left", "Third right")}`) +
    para("Words between them") + tbl(row("Next one", "Next two") + row("Last one", "Last two")) +
    para("Before the rule") + para("", '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="808080"/></w:pBdr>') + tbl(row("Ruled one", "Ruled two") + row("Ruled three", "Ruled four")) +
    para("An item", '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>') + tbl(row("Listed one", "Listed two")) + para("Closing words");
})();
/** How many operations the sequence with this seed takes: 5 to 30. */
export const lengthOf = (seed: number) => 5 + (seed * 7919) % 26;

// ── a seeded random source ──
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)], chance: (p: number) => next() < p };
}
type Rng = ReturnType<typeof rng>;
const WORDS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"];

// ── the document, open as the editor opens it ──
export class Session {
  editor: Editor;
  track = { on: false };
  /** How many edits Track changes stopped (it couldn't record them so that Reject all puts them back). */
  refusals = 0;
  /** Deleted comment threads Undo can bring back (index.tsx keeps them the same way: doc-ops.ts withUndone). */
  removed = new Map<string, DocComment[]>();
  settings: DocSettings;
  comments: DocComment[];
  notes: Record<string, DocNote>;
  decisions: { accept: boolean; author?: string }[];
  r: ReturnType<typeof importDocx>;
  constructor(bytes: Uint8Array) {
    this.r = importDocx(bytes);
    const m = this.r.model;
    this.track.on = !!m.track;
    this.settings = m.settings; this.comments = m.comments ?? []; this.notes = m.notes ?? {}; this.decisions = m.decisions ?? [];
    this.editor = new Editor({ element: null, extensions: docEditor({ author: () => "Owner", on: () => this.track.on, refuse: () => { this.refusals++; }, look: () => this.settings }, { islands: () => this.islands }), content: m.doc as never });
    // (headless, tiptap leaves the state without its plugins: the browser editor's view puts them in)
    this.editor.view.updateState(EditorState.create({ doc: this.editor.state.doc, plugins: this.editor.extensionManager.plugins }));
    // what "unchanged" means for saving: the document as the editor holds it right after opening (index.tsx)
    baseline(m.source!, this.editor.getJSON() as PNode, this.comments, this.notes);
    // each block as it was opened (by its key): what an edit that never touched it must write back as the file had it
    const walk = (n: PNode, path: string) => { const w = n.attrs?.wid; if (typeof w === "string" && n.type !== "text") this.opened.set(w, blockKey(n, path)); n.content?.forEach((c, i) => walk(c, `${path}/${n.type}${n.attrs?.numId ? `#${n.attrs.numId}` : ""}${n.type === "listItem" && !i ? "^" : ""}`)); };
    walk(this.editor.getJSON() as PNode, "");
  }
  opened = new Map<string, string>();
  settingsChanged = false;
  get state() { return this.editor.state; }
  dispatch = (tr: Transaction) => this.editor.view.dispatch(tr);
  get islands() { return this.r.model.source!.islands; }
  get tag() { return this.r.model.source!.tag; }
  /** Where a copy is taken or a paste goes in the text (clipboard.ts). */
  where(): Where { return { tag: this.tag, source: "main", part: "main", notes: this.notes, comments: this.comments, islands: this.islands, taken: Object.keys(this.r.model.source?.comments ?? {}) }; }
  /** A paste of `clip` at `p`, as the editor's clipboard makes it: the slice, then the notes and threads it brings. */
  paste(clip: Clip, p: number) {
    const out = pasteOf(clip, this.editor.schema, { ...this.where(), doc: this.state.doc, into: p });
    if (!out || out.refused) return;
    const before = this.state.doc;
    // (as the editor's own paste puts it in, clipboard.ts put: one whole block as itself, before the paragraph it's
    // pasted at the start of)
    const one = out.slice.openStart === 0 && out.slice.openEnd === 0 && out.slice.content.childCount === 1 ? out.slice.content.firstChild : null;
    const tr = this.state.tr.setSelection(TextSelection.create(this.state.doc, p)).setMeta(PASTE_MARK, pasteMark(out.slice));
    this.dispatch((one ? tr.replaceSelectionWith(one, false) : tr.replaceSelection(out.slice)).setMeta("paste", true).setMeta("uiEvent", "paste"));
    if (this.state.doc === before) return;
    if (out.notes.length) this.notes = { ...this.notes, ...Object.fromEntries(out.notes.map((n) => [n.nid, n])) };
    if (out.comments.length) this.comments = [...this.comments, ...out.comments.filter((c) => !this.comments.some((x) => x.id === c.id))];
  }
  model(): DocModel { return { ...this.r.model, settings: this.settings, doc: this.editor.getJSON() as PNode, comments: this.comments, track: this.track.on, notes: this.notes, decisions: this.decisions }; }
  destroy() { this.editor.destroy(); }
}

// ── places in the document ──
function textPositions(doc: PmNode): number[] {
  const out: number[] = [];
  doc.descendants((n, pos) => { if (n.isTextblock && n.type.name !== "codeBlock") for (let k = 0; k <= n.content.size; k++) out.push(pos + 1 + k); return !n.isTextblock; });
  return out;
}
const blockStarts = (doc: PmNode) => { const out: number[] = []; doc.descendants((n, pos) => { if (n.isTextblock) out.push(pos + 1); return !n.isTextblock; }); return out; };
function cellsOf(doc: PmNode): { pos: number; table: number }[] {
  const out: { pos: number; table: number }[] = [];
  doc.descendants((n, pos) => { if (n.type.name === "table") { n.descendants((c, p) => { if ((c.type.name === "tableCell" || c.type.name === "tableHeader") && !c.attrs.gap) out.push({ pos: pos + 1 + p, table: pos }); return c.type.name === "tableRow"; }); return false; } return true; });
  return out;
}
const range = (g: Rng, doc: PmNode): [number, number] | null => { const ps = textPositions(doc); if (ps.length < 2) return null; let a = g.pick(ps), b = g.pick(ps); if (a > b) [a, b] = [b, a]; if (b - a > 60) b = a + g.int(60); return [a, b]; };
const at = (g: Rng, doc: PmNode) => { const ps = textPositions(doc); return ps.length ? g.pick(ps) : null; };
/** The atoms in part of the document (what an operation that takes it out may lose): a note's number takes its note's
 *  words with it. */
function atomsIn(doc: PmNode, from: number, to: number, s: Session): Atoms {
  const slice = doc.slice(from, to);
  const a = modelAtoms({ type: "doc", content: (slice.content.toJSON() ?? []) as PNode[] }, s.notes, s.islands, s.comments);
  // (a row taken out whole takes the cells a merge from a row above has in it too: the file writes one per row)
  doc.nodesBetween(from, to, (n, pos) => {
    if (n.type.name !== "table") return true;
    const map = TableMap.get(n);
    let rp = pos + 1;
    n.forEach((row, _o, r) => {
      if (rp >= from && rp + row.nodeSize <= to) for (let c = 0; c < map.width; c++) { const at = map.map[r * map.width + c], top = map.findCell(at).top; if (top < r && (c === 0 || map.map[r * map.width + c - 1] !== at)) a.cells++; }
      rp += row.nodeSize;
    });
    return true; // (and a table inside one of its cells)
  });
  return a;
}
/** How many ranges have one end inside something kept whole between `from` and `to` and the other end outside it. */
function splitRanges(doc: PmNode, from: number, to: number, islands: Record<string, string>): number {
  const re = /<w:(bookmark|moveFromRange|moveToRange|perm)(Start|End)\b[^>]*?\bw:id="([^"]*)"/g, kept = new Set<string>(), inside = new Set<string>();
  doc.nodesBetween(from, to, (n, pos) => {
    if (pos < from || pos + n.nodeSize > to) return true;
    const x = String(n.attrs?.xml || islands[n.attrs?.id] || "");
    if (/^(island|islandBlock|islandMark|toc)$/.test(n.type.name)) for (const m of x.matchAll(re)) { (n.type.name === "islandMark" ? inside : kept).add(`${m[1]}:${m[3]}:${m[2]}`); inside.add(`${m[1]}:${m[3]}:${m[2]}`); }
    return true;
  });
  return new Set([...kept].filter((h) => !inside.has(h.replace(/(Start|End)$/, (e) => (e === "Start" ? "End" : "Start")))).map((h) => h.replace(/:(Start|End)$/, ""))).size;
}
/** What a deletion takes out: the range it really replaces (ProseMirror widens a deletion that covers all of a node's
 *  content, a table's, to the node). */
function takenOut(s: Session, tr: Transaction): Atoms {
  let a = s.state.selection.from, b = s.state.selection.to;
  // every replacement that takes something out, in this edit and what the plugins append to it (a table left with no
  // cells goes), read back in the document as it was
  const steps = s.state.applyTransaction(tr).transactions.flatMap((t) => t.steps), maps = steps.map((x) => x.getMap());
  steps.forEach((x, k) => {
    if (!(x instanceof ReplaceStep || x instanceof ReplaceAroundStep) || x.from >= x.to) return;
    const back = new Mapping(maps.slice(0, k)).invert();
    a = Math.min(a, back.map(x.from, -1)); b = Math.max(b, back.map(x.to, 1));
  });
  return atomsIn(s.state.doc, a, b, s);
}
const ALL = (s: Session) => modelAtoms(s.editor.getJSON() as PNode, s.notes, s.islands, s.comments);

/** What a copy and paste inside the editor brings: the clipboard's HTML read back with the editor's own parse rules, so
 *  a node or mark the editor never reads from HTML (a note's number, a comment, a tracked change) is left behind. */
function asPasted(slice: Slice, editor: Editor): Slice {
  const parsed = (t: { spec: { parseDOM?: readonly unknown[] } }) => !!t.spec.parseDOM?.length;
  // an attribute the HTML never carries (not rendered) or never reads back (a tracked change's): its default again
  const lost = new Map<string, Set<string>>();
  for (const a of editor.extensionManager.attributes) {
    const spec = a.attribute as { rendered?: boolean; parseHTML?: (el: unknown) => unknown };
    if (spec.rendered === false || /=>\s*null\s*$/.test(String(spec.parseHTML ?? ""))) (lost.get(a.type) ?? lost.set(a.type, new Set()).get(a.type)!).add(a.name);
  }
  const attrs = (n: PmNode) => { const drop = lost.get(n.type.name); if (!drop) return n.attrs; return Object.fromEntries(Object.entries(n.attrs).map(([k, v]) => [k, drop.has(k) ? n.type.spec.attrs?.[k]?.default ?? null : v])); };
  const keep = (f: Fragment): Fragment => {
    const out: PmNode[] = [];
    f.forEach((n) => {
      if (!parsed(n.type) && !n.isText && n.type.name !== "doc") return;
      const marks = n.marks.filter((m) => parsed(m.type));
      out.push(n.isText ? n.mark(marks) : n.type.create(attrs(n), keep(n.content), marks));
    });
    return Fragment.fromArray(out);
  };
  return new Slice(keep(slice.content), slice.openStart, slice.openEnd);
}

// ── the operations ──
/** `free`: an operation Track changes leaves alone by design, as Word does (Track changes switched, a decision, Undo
 *  and Redo of what came before, a table of contents updated): after it, Reject all is held to the text from then on.
 *  Every other operation, made with Track changes on, must be put back by Reject all. */
type Done = { op: string; lose?: Partial<Atoms> | "any"; free?: boolean; pure?: boolean; refused?: string };
type Op = { name: string; weight: number; run: (s: Session, g: Rng) => Done | null };
const tryCmd = (f: () => unknown) => { try { return f(); } catch (e) { return e as Error; } };
export const OPS: Op[] = [
  { name: "type", weight: 10, run: (s, g) => { const p = at(g, s.state.doc); if (p === null) return null; s.dispatch(s.state.tr.insertText(` ${g.pick(WORDS)}`, p)); return { op: "type", pure: true }; } },
  // typing over a selection, which may run from a paragraph into a table cell (review round 9, #2)
  { name: "typeOver", weight: 4, run: (s, g) => {
    const r = range(g, s.state.doc); if (!r || r[0] === r[1]) return null;
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, r[0], r[1])));
    // (the selection as it settled: across a table's edge, the whole rows it takes, as Word's does: rows.ts)
    const reach = (s.state.selection as unknown as { rows?: { from: number; to: number } }).rows ?? s.state.selection;
    const lose = atomsIn(s.state.doc, reach.from, reach.to, s), stopped = s.refusals;
    s.dispatch(s.state.tr.insertText(g.pick(WORDS)));
    return { op: `typeOver ${r[0]}-${r[1]}`, lose, ...(s.refusals > stopped ? { refused: "stopped" } : {}) };
  } },
  // a note's words edited in its own editor, made as the notes area makes it (docEditor, the document's Track changes:
  // review round 9, #3)
  { name: "noteText", weight: 2, run: (s, g) => {
    const nids = Object.keys(s.notes); if (!nids.length) return null;
    const nid = g.pick(nids), note = s.notes[nid];
    const ed = new Editor({ element: null, extensions: docEditor({ author: () => "Owner", on: () => s.track.on, look: () => s.settings }, { islands: () => s.islands }), content: { type: "doc", content: note.content.length ? note.content : [{ type: "paragraph" }] } as never });
    ed.view.updateState(EditorState.create({ doc: ed.state.doc, plugins: ed.extensionManager.plugins }));
    const r = range(g, ed.state.doc), p = at(g, ed.state.doc);
    if (r && r[0] < r[1] && g.chance(0.5)) ed.view.dispatch(ed.state.tr.insertText(g.pick(WORDS), r[0], r[1]));
    else if (p !== null) ed.view.dispatch(ed.state.tr.insertText(` ${g.pick(WORDS)}`, p));
    s.notes = { ...s.notes, [nid]: { ...note, content: (ed.getJSON().content ?? []) as PNode[] } };
    ed.destroy();
    return { op: `noteText ${nid}`, lose: "any" };
  } },
  { name: "delete", weight: 8, run: (s, g) => { const r = range(g, s.state.doc); if (!r) return null; s.editor.commands.setTextSelection({ from: r[0], to: r[1] }); const tr = s.state.tr.deleteSelection(), lose = takenOut(s, tr); s.dispatch(tr); return { op: `delete ${r[0]}-${r[1]}`, lose, pure: true }; } },
  // Enter: a new list item in a list (the editor's keymap), else the paragraph split; now and then the paragraph split
  // inside a list item too (a second paragraph in it, as a paste or Backspace can leave one)
  { name: "split", weight: 5, run: (s, g) => { const p = at(g, s.state.doc); if (p === null) return null; const item = g.chance(0.8); s.editor.chain().setTextSelection(p).command(({ commands }) => (item && commands.splitListItem("listItem")) || commands.splitBlock()).run(); return { op: `split ${p}`, pure: true }; } },
  { name: "join", weight: 5, run: (s, g) => { const p = g.pick(blockStarts(s.state.doc)); if (p === undefined) return null; const lose = atomsIn(s.state.doc, Math.max(0, p - 2), p, s); s.editor.chain().setTextSelection(p).joinBackward().run(); return { op: `join ${p}`, lose, pure: true }; } },
  { name: "bold", weight: 3, run: (s, g) => { const r = range(g, s.state.doc); if (!r) return null; const c = g.pick(["toggleBold", "toggleItalic", "toggleUnderline"] as const); s.editor.chain().setTextSelection({ from: r[0], to: r[1] })[c]().run(); return { op: `${c} ${r[0]}-${r[1]}`, pure: true }; } },
  { name: "align", weight: 2, run: (s, g) => { const p = at(g, s.state.doc); if (p === null) return null; s.editor.chain().setTextSelection(p).setPara({ textAlign: g.pick(["center", "right", null]) }).run(); return { op: `align ${p}`, pure: true }; } },
  // (through the toolbar's one paragraph-kind command, as the block menu and the keys do: extensions.ts paraKind; over
  // one paragraph or a few; every paragraph's own attributes kept, its kind aside: kindKept)
  // (now and then over a continuation made first, a nested item's or a continuation's own paragraph among them: kindKept)
  { name: "heading", weight: 3, run: (s, g) => {
    const r = range(g, s.state.doc); if (!r) return null;
    if (g.chance(0.3)) continuation(s, r);
    const lv = g.int(3), kind = g.chance(0.2) ? g.pick(["quote", "code"] as const) : lv ? (`h${lv}` as "h1") : "p", to = g.chance(0.6) ? r[0] : r[1];
    const was = kindAttrs(s), stopped = s.refusals;
    s.editor.chain().setTextSelection({ from: r[0], to }).paraKind(kind).run();
    kindKept(s, was, kind);
    // (now and then quoted and made Normal again at once: every paragraph that was a plain one outside lists and quotes
    // has the left indent it had, a quote's in and out the identity, review round 23)
    if (kind === "quote" && s.refusals === stopped && g.chance(0.5)) {
      const mid = kindAttrs(s);
      s.editor.chain().paraKind("p").run();
      kindKept(s, mid, "p");
      if (s.refusals === stopped) kindAttrs(s).forEach((n, i) => { if (was[i].where === "" && was[i].type === "paragraph" && n.where === "" && n.left !== was[i].left) throw new Error(`quote and back: paragraph ${i}'s indent ${was[i].left} → ${n.left}`); });
      return { op: `kind quote and back ${r[0]}-${to}` };
    }
    return { op: kind === "quote" || kind === "code" ? `kind ${kind} ${r[0]}-${to}` : `heading ${lv} ${r[0]}` };
  } },
  // a paragraph (or a few) made code or made a paragraph again: Word's code style on and off (extensions.ts WordCode)
  { name: "code", weight: 1, run: (s, g) => { const r = range(g, s.state.doc); if (!r) return null; const was = kindAttrs(s); s.editor.chain().setTextSelection({ from: r[0], to: g.chance(0.5) ? r[0] : r[1] }).toggleCodeStyle().run(); kindKept(s, was, "code"); return { op: `code ${r[0]}` }; } },
  // (a list put on or taken off over one paragraph or a few, quotes, headings, code and lists among them: kindKept)
  // (now and then an item's paragraph split first within its item: a continuation paragraph, which goes on under the
  // number, Word's unnumbered paragraph lined up under it, that a toggle must leave as it is)
  { name: "list", weight: 3, run: (s, g) => { const r = range(g, s.state.doc); if (!r) return null; const p = r[0]; const c = g.pick(["toggleBulletList", "toggleOrderedList", "sinkListItem", "liftListItem"] as const);
    if (g.chance(0.3)) continuation(s, r); const ch = s.editor.chain().setTextSelection(c === "toggleBulletList" || c === "toggleOrderedList" ? { from: p, to: g.chance(0.5) ? p : r[1] } : p); const was = kindAttrs(s); (c === "sinkListItem" || c === "liftListItem" ? ch[c]("listItem") : ch.paraKind(c === "toggleBulletList" ? "bullet" : "ordered")).run(); if (c === "toggleBulletList" || c === "toggleOrderedList") kindKept(s, was, c); return { op: `${c} ${p}` }; } },
  { name: "table", weight: 2, run: (s, g) => { const p = at(g, s.state.doc); if (p === null) return null; s.editor.chain().setTextSelection(p).insertTable({ rows: 1 + g.int(3), cols: 1 + g.int(3), withHeaderRow: false }).run(); return { op: `insertTable ${p}` }; } },
  { name: "rows", weight: 4, run: (s, g) => {
    const cells = cellsOf(s.state.doc); if (!cells.length) return null;
    const c = g.pick(cells), cmd = g.pick(["addRowAfter", "addRowBefore", "deleteRow", "addColumnAfter", "addColumnBefore", "deleteColumn", "mergeCells", "splitCell"] as const);
    const table = s.state.doc.nodeAt(c.table)!, lose = atomsIn(s.state.doc, c.table, c.table + table.nodeSize, s);
    if (cmd === "mergeCells") {
      const others = cells.filter((o) => o.table === c.table && o.pos !== c.pos); if (!others.length) return null;
      s.dispatch(s.state.tr.setSelection(CellSelection.create(s.state.doc, c.pos, g.pick(others).pos)));
      s.editor.commands.mergeCells();
    } else s.editor.chain().setTextSelection(c.pos + 2).command(({ commands }) => commands[cmd]()).run();
    return { op: `${cmd} at ${c.pos}`, lose };
  } },
  { name: "comment", weight: 4, run: (s, g) => {
    const what = g.int(4);
    const threads = s.comments.filter((c) => !c.parent);
    if (what === 0 || !threads.length) {
      const r = range(g, s.state.doc); if (!r || r[0] === r[1]) return null;
      s.editor.commands.setTextSelection({ from: r[0], to: r[1] });
      const c = startComment(s.editor, s.comments, Object.keys(s.r.model.source?.comments ?? {}));
      if (!c) return null;
      s.comments = [...s.comments, { ...c, text: g.pick(WORDS) }];
      return { op: `comment ${r[0]}-${r[1]}`, pure: true };
    }
    const t = g.pick(threads);
    if (what === 1) { const r = replyTo(s.comments, t.id, Object.keys(s.r.model.source?.comments ?? {})); s.comments = setComment(r.list, r.id, { text: g.pick(WORDS) }); return { op: `reply ${t.id}`, pure: true }; }
    if (what === 2) { s.comments = setComment(s.comments, t.id, { done: !t.done }); return { op: `resolve ${t.id}`, pure: true }; }
    const n = s.comments.filter((c) => c.id === t.id || c.parent === t.id).length;
    s.comments = removeComment(s.editor, s.comments, t.id, s.removed);
    return { op: `deleteComment ${t.id}`, lose: { comments: n } };
  } },
  { name: "note", weight: 3, run: (s, g) => {
    const refs: string[] = []; s.state.doc.descendants((n) => { if (n.type.name === "noteRef") refs.push(String(n.attrs.nid)); return true; });
    if (refs.length && g.chance(0.3)) {
      // the note goes with its number: what's in it may go too
      const nid = g.pick(refs), inNote = modelAtoms({ type: "doc", content: s.notes[nid]?.content ?? [] }, {}, s.islands, s.comments);
      // (and a comment marking nothing but the number goes with it, as in Word)
      let at = -1; s.state.doc.descendants((n, pos) => { if (n.type.name === "noteRef" && String(n.attrs.nid) === nid && at < 0) at = pos; return at < 0; });
      const own = at >= 0 ? atomsIn(s.state.doc, at, at + 1, s).comments : 0;
      removeNoteRef(s.editor, nid);
      return { op: `removeNote ${nid}`, lose: { ...inNote, noteRefs: 1, comments: inNote.comments + own } };
    }
    const p = at(g, s.state.doc); if (p === null) return null;
    s.editor.commands.setTextSelection(p);
    const n = insertNote(s.editor, g.chance(0.5) ? "footnote" : "endnote");
    s.notes = { ...s.notes, [n.nid]: { ...n, content: [{ type: "paragraph", content: [{ type: "text", text: g.pick(WORDS) }] }] } };
    return { op: `note ${p}` };
  } },
  { name: "section", weight: 2, run: (s, g) => {
    if (g.chance(0.5)) { const p = at(g, s.state.doc); if (p === null) return null; s.editor.commands.setTextSelection(p); insertBreak(s.editor, g.pick(["nextPage", "continuous", "evenPage", "oddPage"] as SectType[]), s.settings, (q) => { s.settings = { ...s.settings, ...q }; }); return { op: `sectionBreak ${p}`, pure: true }; }
    s.settings = { ...s.settings, landscape: !s.settings.landscape, columns: 1 + g.int(2), margins: { ...s.settings.margins, left: 0.75 + g.int(3) * 0.25 } };
    s.settingsChanged = true; // (the page setup rewrites the paragraphs that end sections)
    return { op: "pageSetup", pure: true };
  } },
  { name: "bookmark", weight: 3, run: (s, g) => {
    const placed = placedBookmarks(s.editor, s.islands);
    if (placed.length && g.chance(0.3)) { const b = g.pick(placed); removeBookmark(s.editor, b); return { op: `removeBookmark ${b.name}`, lose: { bookmarks: 1 }, pure: true }; }
    const r = range(g, s.state.doc); if (!r) return null;
    s.editor.commands.setTextSelection({ from: r[0], to: r[1] });
    const why = addBookmark(s.editor, s.islands, s.tag, `Mark_${g.pick(WORDS)}`);
    return { op: `bookmark ${r[0]}-${r[1]}`, refused: why ?? undefined, pure: true, lose: { bookmarks: 1 } };
  } },
  { name: "crossref", weight: 2, run: (s, g) => {
    const doc = s.editor.getJSON() as PNode, heads = refTargets(doc, s.islands), marks = bookmarks(doc, s.islands);
    if (!heads.length && !marks.length) return null;
    const p = at(g, s.state.doc); if (p === null) return null;
    s.editor.commands.setTextSelection(p);
    const kind = g.pick(["text", "page"] as const);
    if (marks.length && (!heads.length || g.chance(0.5))) insertCrossRef(s.editor, s.islands, s.tag, { bookmark: g.pick(marks).name }, kind, 1);
    else insertCrossRef(s.editor, s.islands, s.tag, { heading: g.int(heads.length) }, kind, 1);
    // (updating the fields isn't a tracked change, in Word either: after it, Reject all is held to the text from then)
    const updated = g.chance(0.3) && updateCrossRefs(s.editor, s.islands, [], {}) > 0;
    return { op: `crossref ${p}${updated ? " (updated)" : ""}`, pure: true, free: updated };
  } },
  { name: "toc", weight: 1, run: (s, g) => {
    let tocAt: number | null = null; s.state.doc.descendants((n, pos) => { if (n.type.name === "toc" && tocAt === null) tocAt = pos; return tocAt === null; });
    if (tocAt === null) { const p = g.pick(blockStarts(s.state.doc)); if (p === undefined) return null; s.editor.commands.setTextSelection(p); }
    buildToc(s.editor, tocAt, s.islands, [], s.tag);
    return { op: tocAt === null ? "insertToc" : "updateToc", free: tocAt !== null };
  } },
  { name: "textbox", weight: 2, run: (s, g) => {
    const boxes: number[] = []; s.state.doc.descendants((n, pos) => { if (n.type.name === "island" && n.attrs.kind === "textbox") boxes.push(pos); return true; });
    if (!boxes.length) return null;
    const pos = g.pick(boxes), n = s.state.doc.nodeAt(pos)!, xml = String(n.attrs.xml || s.islands[n.attrs.id] || "");
    const lines = Array.isArray(n.attrs.edit) ? n.attrs.edit as string[] : boxLines(xml);
    if (!lines) return null;
    // a line changed, one added, or one taken away (tracked inside the box while Track changes is on)
    const how = g.int(3), next = how === 0 ? [...lines.slice(0, -1), `${lines[lines.length - 1] ?? ""} ${g.pick(WORDS)}`] : how === 1 ? [...lines, g.pick(WORDS)] : lines.length > 1 ? lines.slice(0, -1) : [g.pick(WORDS)];
    setBoxWords(s.editor, pos, next, xml);
    return { op: `textbox ${pos} ${["edit", "add", "drop"][how]}`, pure: true };
  } },
  { name: "replace", weight: 3, run: (s, g) => {
    const words = s.state.doc.textContent.split(/\s+/).filter((w) => /^[A-Za-z]{3,}$/.test(w));
    if (!words.length) return null;
    const w = g.pick(words);
    s.editor.chain().setTextSelection(textPositions(s.state.doc)[0] ?? 1).setFind(w, false).replaceFound(g.pick(WORDS), g.chance(0.5)).run();
    return { op: `replace ${w}`, pure: true };
  } },
  // a paste of the clipboard's HTML alone (what came back through another program): what HTML can't carry stays out
  { name: "paste", weight: 1, run: (s, g) => {
    const r = range(g, s.state.doc), p = at(g, s.state.doc); if (!r || p === null || r[0] === r[1]) return null;
    let slice: Slice;
    try { slice = stripForeign(asPasted(s.state.doc.slice(r[0], r[1]), s.editor), s.tag, islandIds(s.state.doc)); } catch { return null; }
    const e = tryCmd(() => s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, p)).replaceSelection(slice)));
    return { op: `paste ${r[0]}-${r[1]} at ${p}`, refused: e instanceof Error ? e.message : undefined, pure: true };
  } },
  // copy and paste inside the document, as the editor's clipboard does it (clipboard.ts): nothing is lost, and the
  // copy brings its notes, comments, tracked changes and kept pieces as Word's copy does (Codex round 10, B)
  { name: "copyPaste", weight: 3, run: (s, g) => {
    const r = range(g, s.state.doc), p = at(g, s.state.doc); if (!r || p === null || r[0] === r[1]) return null;
    s.editor.commands.setTextSelection({ from: r[0], to: r[1] });
    const clip = clipOf(s.state.selection.content(), s.where());
    const e = tryCmd(() => s.paste(clip, p));
    return { op: `copyPaste ${r[0]}-${r[1]} at ${p}`, refused: e instanceof Error ? e.message : undefined, pure: true };
  } },
  // cut and paste: a move; what the cut took out is back (Track changes on: the cut is a deletion, the paste a copy)
  { name: "cutPaste", weight: 3, run: (s, g) => {
    const r = range(g, s.state.doc); if (!r || r[0] === r[1]) return null;
    s.editor.commands.setTextSelection({ from: r[0], to: r[1] });
    const { from, to } = s.state.selection, rows = (s.state.selection as { rows?: RowsRange }).rows;
    const clip = clipOf(s.state.selection.content(), s.where());
    const before = s.state.doc, tr = s.state.tr.deleteSelection().setMeta("uiEvent", "cut"), lose = takenOut(s, tr);
    s.dispatch(tr);
    const p = at(g, s.state.doc); if (p === null) return { op: `cut ${from}-${to}`, lose };
    const cut = s.state.doc !== before, mid = s.state.doc, stopped = s.refusals;
    const e = tryCmd(() => s.paste(clip, p)), op = `cutPaste ${from}-${to} at ${p}`;
    // (a paste Track changes stopped, or that failed, leaves the cut as a cut: what it took out may be gone, as an
    // own insertion cut with Track changes on is)
    if (cut && s.state.doc === mid) return { op, refused: e instanceof Error ? e.message : s.refusals > stopped ? "Track changes stopped the paste" : "nothing to paste", lose };
    // a move: nothing lost, but for a bookmark the cut split at something kept whole (a table of contents starting a
    // heading's _Toc bookmark): its other end went then, by design (marker.ts), and the piece comes back without it
    const split = splitRanges(before, from, to, s.islands);
    // (and a merged cell's rows: pasted, a cell keeps its words but not a merge down rows it didn't bring, so the
    // cells the file writes under it, continuing the merge, aren't written)
    let merged = 0;
    before.nodesBetween(from, to, (n) => { if (/^table(Cell|Header)$/.test(n.type.name)) merged += Math.max(0, (Number(n.attrs.rowspan) || 1) - 1); return true; });
    // (whole rows cut from a table's edge, Track changes off: a merge from a row above that reached into them is
    // shorter by them, as Word's row deletion leaves it, and one they start reaches no further than they do, pasted)
    if (rows && s.state.doc !== before && !s.track.on) merged += rowsMerged(before, rows);
    return { op, refused: e instanceof Error ? e.message : undefined, pure: true, ...(split || merged ? { lose: { bookmarks: split, cells: merged } } : {}) };
  } },
  { name: "track", weight: 3, run: (s) => { s.track.on = !s.track.on; return { op: s.track.on ? "trackOn" : "trackOff" }; } },
  // tracked content copied and pasted, then one change of the copy decided on its own: the copy's changes are its
  // own (each node kind that carries a revision gets a new id on copy: clipboard.ts), so the original's all stay
  { name: "copyDecide", weight: 2, run: (s, g) => {
    const r = range(g, s.state.doc), p = at(g, s.state.doc); if (!r || p === null || r[0] === r[1]) return null;
    const had = changes(s.state.doc), inside = had.filter((c) => c.from >= r[0] && c.to <= r[1]);
    if (!inside.length) return null;
    s.editor.commands.setTextSelection({ from: r[0], to: r[1] });
    const clip = clipOf(s.state.selection.content(), s.where()), before = s.state.doc;
    const e = tryCmd(() => s.paste(clip, p)), op = `copyDecide ${r[0]}-${r[1]} at ${p}`;
    if (e instanceof Error || s.state.doc === before) return { op, refused: e instanceof Error ? e.message : "nothing pasted", pure: true };
    const old = new Set(had.map((c) => c.id)), copies = changes(s.state.doc).filter((c) => !old.has(c.id));
    if (!copies.length) return { op, pure: true };
    const c = g.pick(copies), accept = g.chance(0.5), what = `${op}, then ${accept ? "accept" : "reject"} ${c.kind} ${c.id}`;
    const wrong = crossCheck(s.model(), s.editor.schema, accept, { ids: [c.id] });
    if (wrong.length) return { op: what, refused: `cross-check: ${wrong.slice(0, 2).join("; ")}` };
    // (each original change still there, by its id: a join may make two of its runs one)
    const kept = () => new Set(changes(s.state.doc).map((x) => `${x.kind}:${x.id}`));
    const originals = [...new Set(inside.map((x) => `${x.kind}:${x.id}`))].filter((k) => kept().has(k));
    s.dispatch(decision(s.state, accept, { ids: [c.id] }, s.islands));
    const now = kept(), gone = originals.filter((k) => !now.has(k));
    if (gone.length) throw new Error(`deciding the copy's ${c.kind} ${c.id} decided the original's ${gone.join(", ")} too`);
    return { op: what, lose: "any", free: true };
  } },
  { name: "decideOne", weight: 3, run: (s, g) => {
    const cs = changes(s.state.doc); if (!cs.length) return null;
    const c = g.pick(cs), accept = g.chance(0.5), op = `${accept ? "accept" : "reject"} ${c.kind} ${c.id}`;
    // as the review bar does a single one: the cross-check first (crosscheck.ts), then the text
    const wrong = crossCheck(s.model(), s.editor.schema, accept, { ids: [c.id] });
    if (wrong.length) return { op, refused: `cross-check: ${wrong.slice(0, 2).join("; ")}` };
    s.dispatch(decision(s.state, accept, { ids: [c.id] }, s.islands));
    return { op, lose: "any", free: true };
  } },
  { name: "decideAll", weight: 2, run: (s, g) => {
    const accept = g.chance(0.5), who = authors(s.state.doc), by = who.length > 1 && g.chance(0.3) ? g.pick(who) : undefined;
    const which = by === undefined ? {} : { author: by }, op = `${accept ? "acceptAll" : "rejectAll"}${by === undefined ? "" : ` by ${by}`}`;
    // as the review bar does it: the cross-check first (crosscheck.ts), then the text, the notes, what's kept outside
    const wrong = crossCheck(s.model(), s.editor.schema, accept, which);
    if (wrong.length) return { op, refused: `cross-check: ${wrong.slice(0, 2).join("; ")}` };
    s.dispatch(decision(s.state, accept, which, s.islands));
    s.notes = decideNotes(s.notes, s.editor.schema, accept, which, s.islands);
    if (keptStories(s.r.model.source!).some((x) => xmlRevisions(decided(x, s.decisions)).some((r) => by === undefined || r.author === by))) s.decisions = [...s.decisions, { accept, ...which }];
    return { op, lose: "any", free: true };
  } },
  { name: "dictate", weight: 3, run: (s, g) => {
    const r = range(g, s.state.doc); if (!r) return null;
    const point = new TakePoint(r[0], g.chance(0.7) ? r[0] : r[1]), rows = rowsRange(s.state.doc, point.from, point.to);
    const lose = point.to > point.from ? atomsIn(s.state.doc, rows?.from ?? point.from, rows?.to ?? point.to, s) : undefined;
    const follow = ({ transaction, appendedTransactions }: { transaction: Transaction; appendedTransactions?: Transaction[] }) => { for (const t of [transaction, ...(appendedTransactions ?? [])]) point.map(t); };
    s.editor.on("transaction", follow);
    const e = tryCmd(() => dictate(() => s.state, point, `${g.pick(WORDS)} ${g.pick(WORDS)}${g.chance(0.3) ? " new paragraph " + g.pick(WORDS) : ""}`, s.dispatch));
    s.editor.off("transaction", follow);
    return { op: `dictate ${r[0]}`, refused: e instanceof Error ? e.message : undefined, pure: true, lose };
  } },
  { name: "helper", weight: 3, run: (s, g) => {
    const r = range(g, s.state.doc); if (!r) return null;
    if (g.chance(0.5)) { const e = tryCmd(() => insertAs(() => s.state, s.dispatch, r[0], `${g.pick(WORDS)} ${g.pick(WORDS)}.\n\n${g.pick(WORDS)}.`, "Codex")); return { op: `helperInsert ${r[0]}`, refused: e instanceof Error ? e.message : undefined, pure: true }; }
    const e = tryCmd(() => applyRewrite(() => s.state, s.dispatch, r[0], r[1], `${g.pick(WORDS)} ${g.pick(WORDS)}`, "Codex"));
    return { op: `helperRewrite ${r[0]}-${r[1]}`, refused: e instanceof Error ? e.message : undefined, pure: true };
  } },
  { name: "undo", weight: 3, run: (s, g) => { const redo = g.chance(0.3); s.editor.commands[redo ? "redo" : "undo"](); return { op: redo ? "redo" : "undo", lose: "any", free: true }; } },
];
const TOTAL = OPS.reduce((a, o) => a + o.weight, 0);
export const pickOp = (g: Rng) => { let x = g.next() * TOTAL; for (const o of OPS) { x -= o.weight; if (x < 0) return o; } return OPS[OPS.length - 1]; };

// ── what a document is, for comparing two copies of it ──
/** The document's meaning, without the keys and ids that say where its pieces came from. */
export function shape(n: PNode, settings?: DocSettings, kind: ParaKind = "body"): unknown {
  if (n.type === "text") return [n.text, markShape(n.marks ?? [])];
  let a = n.attrs ?? {};
  // (a paragraph's spacing and indents as they come out: a value the same as its kind's own is that value, written or
  // left to the default)
  if (settings && (n.type === "paragraph" || n.type === "heading")) {
    const r = resolvePara(a, settings, n.type === "heading" ? "heading" : kind), d = resolvePara({}, settings, n.type === "heading" ? "heading" : kind);
    a = { ...a, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === (d as Record<string, unknown>)[k] ? null : v])) };
  }
  const keep: Record<string, unknown> = {};
  for (const k of ["level", "textAlign", "lineHeight", "spaceBefore", "spaceAfter", "indentLeft", "indentFirst", "breakBefore", "colspan", "rowspan", "gap", "kind", "start"]) if (a[k] !== undefined && a[k] !== null && !(k === "colspan" && a[k] === 1) && !(k === "rowspan" && a[k] === 1) && !(k === "start" && a[k] === 1)) keep[k] = a[k];
  for (const k of ["pIns", "pDel", "pChange", "pMark", "rRev"]) if (a[k]) keep[k] = a[k].kind ?? a[k].author ?? true;
  if (a.sect) keep.sect = a.sect;
  if (n.type === "island" || n.type === "islandBlock") keep.text = a.text ?? null;
  // (text whose pieces differ only in what isn't compared, a run's identity, is one piece of text)
  const kids: unknown[] = [];
  const inner: ParaKind = n.type === "listItem" ? "item" : n.type === "tableCell" || n.type === "tableHeader" ? "cell" : n.type === "blockquote" ? "quote" : kind;
  for (const c of n.content ?? []) { const k = shape(c, settings, inner) as unknown[], last = kids[kids.length - 1] as unknown[] | undefined; if (c.type === "text" && last && typeof last[0] === "string" && last.length === 2 && JSON.stringify(last[1]) === JSON.stringify(k[1])) last[0] += k[0] as string; else kids.push(k); }
  return [n.type, keep, markShape(n.marks ?? []), kids];
}
const markShape = (ms: { type: string; attrs?: Record<string, any> }[]) => ms.filter((m) => m.type !== "wrun").map((m) => m.type === "insertion" || m.type === "deletion" || m.type === "formatChange" ? `${m.type}:${m.attrs?.author ?? ""}` : m.type === "comment" ? "comment" : `${m.type}${m.attrs && Object.keys(m.attrs).length ? JSON.stringify(Object.fromEntries(Object.entries(m.attrs).filter(([, v]) => v !== null && v !== undefined).sort())) : ""}`).sort();

// ── the checks ──
export type Failure = { step: number; op: string; what: string };
/** What a block holds that rightly rewrites it though it wasn't edited: a comment or a note's number (their ranges and
 *  numbers follow edits elsewhere), a page break piece (written with its paragraph's other pieces). */
/** A block and where it sits (inside a list and which numbering, a quote, a cell; a list item's first paragraph, the numbered one, or not): untouched means neither changed. */
const blockKey = (n: PNode, path: string) => `${path}|${JSON.stringify(n)}`;
function untouchable(n: PNode): boolean {
  let yes = n.type === "pageBreak";
  const walk = (x: PNode) => { if (x.type === "noteRef" || x.marks?.some((m) => m.type === "comment")) yes = true; x.content?.forEach(walk); };
  walk(n);
  return yes;
}
/** The text Reject all gives, decided in the saved file's own XML (stories.ts decideXml, held to Word's answers). */
const rejectedText = (files: Record<string, Uint8Array>, main: string) => { const d = digest(decidedInXml(files, main, false)); return Object.keys(d).sort().map((k) => `${k}: ${d[k].p.map((p) => p.t).join("\n")}`).join("\n\n"); };

/** The rows of merges a row capture cuts through: of a cell outside the rows taken, the rows of its merge among
 *  them; of a cell taken, the rows of its merge past them. */
function rowsMerged(doc: PmNode, r: RowsRange): number {
  let n = 0;
  for (const [e, start] of [[r.start, true], [r.end, false]] as const) {
    if (!e) continue;
    const t = doc.nodeAt(e.table)!, lo = start ? e.row : 0, hi = start ? t.childCount - 1 : e.row;
    t.forEach((row, _o, i) => row.forEach((c) => {
      const rs = Number(c.attrs.rowspan) || 1;
      if (rs < 2) return;
      const among = Math.max(0, Math.min(i + rs - 1, hi) - Math.max(i, lo) + 1);
      n += i >= lo && i <= hi ? rs - among : among;
    }));
  }
  return n;
}
/** Every paragraph's own attributes, in order: all but its kind (a heading's level, the code style) and its paragraph
 *  change, which a kind change with Track changes on may record (one it had before must still be there). */
const SPACING = new Set(["lineHeight", "spaceBefore", "spaceAfter", "indentLeft", "indentFirst"]);
/** An item's paragraph split within its item, where the range reaches one with words: a continuation, Word's unnumbered
 *  paragraph lined up under the number, for a kind step to meet. */
function continuation(s: Session, r: [number, number]) {
  let at = -1;
  s.state.doc.nodesBetween(r[0], r[1], (n, pos, parent) => { if (at < 0 && n.isTextblock && n.content.size > 1 && parent?.type.name === "listItem") at = pos + 1 + Math.floor(n.content.size / 2); return at < 0; });
  if (at > 0) { try { s.dispatch(s.state.tr.split(at, 1)); } catch { /* not splittable there */ } }
}
type KindSeen = { own: string; look: string; change: string | null; type: string; toc: string | null; where: string; cont: number | null; numbered: boolean; left: unknown; seen: ReturnType<typeof resolvePara>; abs: number };
function kindAttrs(s: Session): KindSeen[] {
  const out: KindSeen[] = [];
  s.state.doc.descendants((n, pos) => {
    if (!n.isTextblock) return true;
    const $p = s.state.doc.resolve(pos + 1), up: string[] = [];
    for (let d = 1; d < $p.depth; d++) up.push($p.node(d).type.name);
    // (a heading's own: its level and its table of contents' bookmark, kept while it stays a heading; a paragraph's
    // spacing and indent, kept while it stays where it was as what it was: a list item's or a cell's paragraph has none
    // of its own, as the file reads them)
    const own = Object.entries(n.attrs).filter(([k]) => k !== "level" && k !== "codeStyle" && k !== "pChange" && k !== "tocMark" && !SPACING.has(k)).sort();
    // (and whether it goes on under a number, at which level: its item's later paragraph, Word's unnumbered paragraph
    // lined up under it; or is its item's numbered one)
    let level = -1; for (let d = 1; d < $p.depth; d++) if (/^(bullet|ordered)List$/.test($p.node(d).type.name)) level++;
    const inItem = $p.node($p.depth - 1).type.name === "listItem", first = inItem && $p.index($p.depth - 1) === 0;
    // (and its look as it's drawn: an item's paragraph lined up under its number, a quote's past the quote's own indent)
    const quoted = up.includes("blockquote"), cell = up.some((x) => /^table(Cell|Header)$/.test(x));
    const seen = inItem ? linedLook(level, n.attrs, s.settings) : resolvePara(n.attrs, s.settings, n.type.name === "heading" ? "heading" : n.attrs.codeStyle ? "code" : quoted ? "quote" : cell ? "cell" : "body");
    const abs = inItem ? LIST_INDENT * (level + 1) : n.attrs.indentLeft ?? (quoted ? LIST_INDENT : 0);
    out.push({ own: JSON.stringify(own), look: JSON.stringify(Object.entries(n.attrs).filter(([k]) => SPACING.has(k)).sort()), change: n.attrs.pChange ? String(n.attrs.pChange.id) : null, type: n.type.name, toc: n.attrs.tocMark ?? null, where: up.join(">"), cont: inItem && !first ? level : null, numbered: first, left: n.attrs.indentLeft ?? null, seen, abs });
    return false;
  });
  return out;
}
/** A paragraph-kind change keeps every paragraph's own attributes but its kind (review round 19): thrown, the step fails. */
function kindKept(s: Session, was: ReturnType<typeof kindAttrs>, kind: string) {
  const now = kindAttrs(s);
  if (now.length !== was.length) throw new Error(`${kind}: ${was.length} paragraphs became ${now.length}`);
  now.forEach((n, i) => {
    if (n.own !== was[i].own) throw new Error(`${kind}: paragraph ${i} lost its own attributes: ${was[i].own} → ${n.own}`);
    if (was[i].change && n.change !== was[i].change) throw new Error(`${kind}: paragraph ${i} lost its change ${was[i].change}`);
    if (was[i].type === "heading" && n.type === "heading" && n.toc !== was[i].toc) throw new Error(`${kind}: heading ${i} lost its bookmark ${was[i].toc}`);
    if (n.type === was[i].type && n.where === was[i].where && n.look !== was[i].look) throw new Error(`${kind}: paragraph ${i}, its kind and place the same, lost its spacing: ${was[i].look} → ${n.look}`);
    // (a kind step never numbers a paragraph that went on under a number, and one it takes out of every list starts
    // where it did: a paragraph still, with its whole look as it was drawn; a heading or a quote made of it, at its
    // indent, the quote's and its own not added up; and an item's numbered paragraph takes no indent from a list:
    // review rounds 21 and 22)
    const cont = was[i].cont, out = !n.where.includes("listItem");
    if (cont !== null && n.numbered) throw new Error(`${kind}: paragraph ${i}, going on under a number, was numbered`);
    if (cont !== null && out && n.type === "paragraph" && !n.where.includes("blockquote") && was[i].type === "paragraph" && !sameLook(was[i].seen, n.seen)) throw new Error(`${kind}: paragraph ${i}, going on under a number at level ${cont}, taken out of its list looking otherwise: ${JSON.stringify(was[i].seen)} → ${JSON.stringify(n.seen)}`);
    if (cont !== null && out && (n.type === "heading" || n.where.includes("blockquote")) && Math.abs(n.abs - was[i].abs) > 0.26) throw new Error(`${kind}: paragraph ${i}, going on under a number at level ${cont}, made a ${n.type === "heading" ? "heading" : "quote"} starting at ${n.abs} pt, not ${was[i].abs}`);
    if (was[i].numbered && out && n.left !== null) throw new Error(`${kind}: paragraph ${i}, an item's numbered paragraph, taken out of its list with an indent: ${n.left}`);
  });
}
/** One sequence: the file, opened, then `steps` operations, each held to what must always be true. After every
 *  operation: nothing it didn't take out is gone, the document saves with every guard passing, and, while Track
 *  changes is on, Reject all in the saved file's XML gives back the text from before it went on. After every fifth and
 *  the last (`every`: after each one too): saved and opened again it's the same document, and its accepted text is the
 *  same decided in the editor as in the XML. */
export function runSequence(bytes: Uint8Array, seed: number, steps: number, every = true): { ops: string[]; failures: Failure[]; refused: number } {
  const g = rng(seed), s = new Session(bytes), ops: string[] = [], failures: Failure[] = [];
  let snapshot: string | null = null, refused = 0;
  const fail = (step: number, op: string, what: string) => failures.push({ step, op, what });
  const main = s.r.model.source!.main;
  try {
    if (s.track.on) snapshot = rejectedText(unzipSync(writeDocx(s.model(), s.r.model.source!)), main);
    for (let step = 0; step < steps && !failures.length; step++) {
      const before = ALL(s);
      const op = pickOp(g);
      let done: Done | null;
      const stopped = s.refusals;
      try { done = op.run(s, g); } catch (e) { fail(step, op.name, `threw: ${(e as Error).message}`); break; }
      if (!done) continue;
      s.comments = withUndone(s.state.doc, s.comments, s.removed); // (as the editor's transaction listener does)
      if (s.refusals > stopped && !done.refused) done = { ...done, refused: "Track changes stopped it", lose: undefined };
      ops.push(done.refused ? `${done.op} (stopped)` : done.op);
      if (done.refused) refused++;
      // nothing the operation didn't take out is gone
      const after = ALL(s);
      if (done.lose !== "any") for (const k of Object.keys(before) as (keyof Atoms)[]) { const may = (done.lose as Partial<Atoms> | undefined)?.[k] ?? 0; if (after[k] < before[k] - may) fail(step, done.op, `${k}: ${before[k]} → ${after[k]} (it may take out ${may})`); }
      // it saves, every guard passing
      let saved: Uint8Array;
      try { saved = writeDocx(s.model(), s.r.model.source!); } catch (e) { fail(step, done.op, `save refused: ${(e as Error).message}`); break; }
      const files = unzipSync(saved);
      // every block no edit has touched since the file was opened is written back byte for byte (Codex round 10, D)
      if (!s.settingsChanged) {
        const xml = strFromU8(files[main]), src = s.r.model.source!;
        // (a paragraph the editor holds in pieces is untouched only when every piece is: one with pieces now that it
        // didn't have, a page break pasted after its words, is another paragraph)
        const run = (sibs: PNode[], i: number, w: string, path: string) => {
          let k = i + 1;
          for (; k < sibs.length && typeof sibs[k].attrs?.wid === "string" && String(sibs[k].attrs!.wid).startsWith(`${w}.`); k++) if (s.opened.get(String(sibs[k].attrs!.wid)) !== blockKey(sibs[k], path)) return false;
          return k - i - 1 === [...s.opened.keys()].filter((x) => x.startsWith(`${w}.`)).length;
        };
        const walk = (n: PNode, path: string, sibs: PNode[] = [], at = 0): string | null => {
          const w = n.attrs?.wid;
          if (/^(paragraph|heading|codeBlock|table)$/.test(n.type) && typeof w === "string" && !w.includes(".", w.lastIndexOf(":")) && src.blocks[w]?.xml && s.opened.get(w) === blockKey(n, path) && !untouchable(n) && run(sibs, at, w, path) && !xml.includes(src.blocks[w].xml)) return `${n.type} ${w}`;
          for (const [i, c] of (n.content ?? []).entries()) { const bad = walk(c, `${path}/${n.type}${n.attrs?.numId ? `#${n.attrs.numId}` : ""}${n.type === "listItem" && !i ? "^" : ""}`, n.content!, i); if (bad) return bad; }
          return null;
        };
        const bad = walk(s.editor.getJSON() as PNode, "");
        if (bad) fail(step, done.op, `a block nothing touched was rewritten: ${bad}`);
      }
      // Reject all gives back the text from before Track changes went on (or from the last thing it leaves alone)
      if (done.op === "trackOn" || (done.free && s.track.on)) snapshot = rejectedText(files, main);
      else if (done.op === "trackOff") snapshot = null;
      else if (snapshot !== null && s.track.on) { const now = rejectedText(files, main); if (now !== snapshot) fail(step, done.op, `Reject all (in the XML) doesn't give back the text from before Track changes:\n    ${firstDiff(now, snapshot)}`); }
      if (!(every || step === steps - 1 || step % 5 === 4)) continue;
      // saved and opened again, the same document
      const back = importDocx(saved), mine = s.editor.getJSON() as PNode;
      const a = JSON.stringify(shape(s.editor.schema.nodeFromJSON(mine).toJSON() as PNode, s.settings)), b = JSON.stringify(shape(s.editor.schema.nodeFromJSON(keptAsBefore(mine, back.model.doc, s.islands)).toJSON() as PNode, back.model.settings));
      if (a !== b) { fail(step, done.op, `reopened differently:\n    ${firstDiff(a, b)}`); if (process.env.SEQ_DUMP) { writeFileSync(process.env.SEQ_DUMP, saved); writeFileSync(`${process.env.SEQ_DUMP}.json`, JSON.stringify(mine)); } }
      // its accepted text the same both ways
      const cc = crossCheck(s.model(), s.editor.schema, true);
      if (cc.length) { fail(step, done.op, `accepted text differs: ${cc.slice(0, 2).join("; ")}`); if (process.env.SEQ_DUMP) { writeFileSync(process.env.SEQ_DUMP, saved); writeFileSync(`${process.env.SEQ_DUMP}.json`, JSON.stringify(s.editor.getJSON())); } }
    }
  } finally { s.destroy(); }
  return { ops, failures, refused };
}
/** The one difference saving and opening again may make: what the editor keeps whole because it has tracked cell
 *  changes (a table, and the paragraph before it a deleted mark joins into it: docx-import.ts keptTable), once they're
 *  all decided, opens again as the paragraph and table to edit. Those stand for the kept one here when their words are
 *  the same. */
function keptAsBefore(mine: PNode, back: PNode, islands: Record<string, string>): PNode {
  const flat = (t: string) => t.replace(/\s+/g, "");
  const xmlWords = (xml: string) => flat([...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join("").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
  const words = (n: PNode): string => (n.type === "text" ? n.text ?? "" : (n.content ?? []).map(words).join(""));
  const blocks = (xml: string) => { let depth = 0, n = 0; for (const m of xml.matchAll(/<(\/?)w:(tbl|p)\b[^>]*?(\/?)>/g)) { if (m[1]) { depth--; continue; } if (!depth) n++; if (!m[3]) depth++; } return n; };
  const walk = (m: PNode, b: PNode): PNode => {
    if (!m.content || !b.content || m.type !== b.type) return b;
    const out: PNode[] = [];
    let j = 0;
    for (let i = 0; i < m.content.length && j < b.content.length; i++) {
      const c = m.content[i], xml = String(c.attrs?.xml || islands[c.attrs?.id] || "");
      if (c.type === "islandBlock" && c.attrs?.kind === "table" && !/<w:cell(Ins|Del|Merge)\b/.test(xml) && b.content[j].type !== "islandBlock") {
        const k = blocks(xml), run = b.content.slice(j, j + k);
        if (run.length === k && flat(run.map(words).join("")) === xmlWords(xml)) { out.push(c); j += k; continue; }
      }
      out.push(walk(c, b.content[j++]));
    }
    out.push(...b.content.slice(j));
    return { ...b, content: out };
  };
  return walk(mine, back);
}
function firstDiff(a: string, b: string) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const w = Number(process.env.SEQ_WIDE ?? 0) || 80;
  return `editor …${a.slice(Math.max(0, i - w), i + w)}…\n    other  …${b.slice(Math.max(0, i - w), i + w)}…`;
}
