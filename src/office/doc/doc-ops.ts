// The editor's own actions on a document, as functions on a tiptap Editor: what the toolbar, the menus and the dialogs
// do when the owner clicks (the notes, section breaks, comments, a text box's words, bookmarks, cross-references, a
// table of contents, updating fields). The React parts (notes-area.tsx, sections.tsx, comments.tsx, boxes.tsx,
// index.tsx) call these; the tests run the very same functions on a headless editor with the editor's own plugins
// (test/doc-editor.ts). No DOM: runs in Node too.
import type { Editor } from "@tiptap/core";
import type { Node as PmNode } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { OWNER } from "../../lib/instance.ts";
import { clip, sectOf, type DocSettings, type PNode, type SectProps, type SectType } from "./model.ts";
import { noteRefDeletion, type DocNote, type NoteKind } from "./notes.ts";
import { initialsOf, nextCommentId, wordDate, type DocComment } from "./docx-comments.ts";
import { MARKS_PLACED, newRevId, refuseTracked, revDate, trackAuthor, trackKey, tracking } from "./track.ts";
import { boxLines, boxShown, setBoxLines } from "./textbox.ts";
import { bookmarks, markXml, markerOf, okMarkName, refIsland, refName, refTargets, refUpdates } from "./xref.ts";
import { TOC_INSTR, tocFor } from "./toc.ts";
import { acceptedHeadings } from "./accepted.ts";

// ── notes ──
/** Put a new note's reference at the cursor; returns the note to add (its words start empty). */
export function insertNote(editor: Editor, kind: NoteKind): DocNote {
  const nid = `new-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  // (raised, as its style raises it in Word: what the saved file reads back as)
  editor.chain().focus().insertContent({ type: "noteRef", attrs: { nid, kind }, marks: [{ type: "superscript" }] }).run();
  return { nid, kind, content: [{ type: "paragraph" }] };
}
/** Take a note's reference out of the text (its words stay, so Undo brings the note back whole: notes.ts). */
export function removeNoteRef(editor: Editor, nid: string) {
  const tr = noteRefDeletion(editor.state, nid);
  if (tr.docChanged) editor.view.dispatch(tr);
}

// ── sections ──
export const lastSect = (s: DocSettings): SectProps => ({ type: s.sectType, landscape: s.landscape, cols: s.columns, colSpace: s.colSpace, titlePage: s.titlePage });
/** Every section-ending paragraph in order: its position, its layout, and the layout of the section after it. */
export function breaks(doc: PmNode, last: SectProps) {
  const out: { pos: number; node: PmNode; props: SectProps }[] = [];
  doc.forEach((n, pos) => { const p = sectOf(n.attrs?.sect); if (p && n.isTextblock) out.push({ pos, node: n, props: p }); });
  return out.map((b, i) => ({ ...b, next: out[i + 1]?.props ?? last }));
}
/** A section break after the cursor's paragraph: the section it ends keeps the layout it had; the one it starts
 *  begins the way asked. While Track changes is on, Word's own form: a new paragraph mark that holds the layout,
 *  inserted (the paragraph's own mark goes on to an empty paragraph after it, in the new section), and the next
 *  section's new start a section change remembering the old one (§17.13.5.32), so Reject all takes it all back. */
export function insertBreak(editor: Editor, start: SectType, settings: DocSettings, setLast: (p: Partial<DocSettings>) => void) {
  const { $from } = editor.state.selection;
  if ($from.depth < 1) return;
  const pos = $from.before(1), node = editor.state.doc.nodeAt(pos);
  if (!node?.isTextblock || sectOf(node.attrs.sect)) return;
  // the section the cursor is in: its layout (and its own start) stays with the part before the break
  const all = breaks(editor.state.doc, lastSect(settings));
  const after = all.find((b) => b.pos > pos);
  const own = after ? after.props : lastSect(settings);
  const tracked = tracking(editor.state);
  // (the document's last section starting another way is the document's own layout, which a change here can't carry)
  if (tracked && !after && start !== own.type) { refuseTracked(editor.state, LAST_START); return; }
  const tr = editor.state.tr;
  if (tracked) tr.split(pos + node.nodeSize - 1).setMeta(MARKS_PLACED, true);
  tr.setNodeMarkup(pos, undefined, { ...tr.doc.nodeAt(pos)!.attrs, sect: { ...own } });
  if (after) { const at = tr.mapping.map(after.pos); tr.setNodeMarkup(at, undefined, { ...tr.doc.nodeAt(at)!.attrs, sect: { ...after.props, type: start } }); }
  editor.view.dispatch(tr);
  if (!after && !tracked) setLast({ sectType: start });
}
/** What the owner is told when a section break would change how the last section starts while Track changes is on. */
export const LAST_START = "Track changes can't record a new start for the document's last section, so nothing was changed. Put in the kind of break that section already starts with, or turn Track changes off for this one.";

// ── comments ──
/** Start a comment on the selection: marks it and returns the new (empty) comment, or null with nothing selected. */
export function startComment(editor: Editor, list: DocComment[], taken: string[] = []): DocComment | null {
  const { from, to, empty } = editor.state.selection;
  if (empty) return null;
  const id = nextCommentId(list, taken);
  const type = editor.schema.marks.comment;
  editor.view.dispatch(editor.state.tr.addMark(from, to, type.create({ id })));
  return { id, author: OWNER, initials: initialsOf(OWNER), date: wordDate(), text: "" };
}
/** Take a thread's mark off the text. */
export function dropMarks(editor: Editor, id: string) {
  const tr = editor.state.tr, type = editor.schema.marks.comment;
  editor.state.doc.descendants((node, pos) => {
    for (const m of node.marks) if (m.type === type && String(m.attrs.id) === id) tr.removeMark(pos, pos + node.nodeSize, m);
  });
  if (tr.docChanged) editor.view.dispatch(tr);
}
/** A comment's words, or its resolved state, changed. */
export const setComment = (list: DocComment[], id: string, patch: Partial<DocComment>) => list.map((c) => (c.id === id ? { ...c, ...patch } : c));
/** A reply to a thread, signed with the owner's name. */
export function replyTo(list: DocComment[], parent: string, taken: Iterable<string> = []): { list: DocComment[]; id: string } {
  const id = nextCommentId(list, taken);
  return { list: [...list, { id, author: OWNER, initials: initialsOf(OWNER), date: wordDate(), text: "", parent }], id };
}
/** A comment deleted: a thread takes its mark off the text and its replies with it. `removed`: where a deleted thread
 *  is kept (with its replies) while Undo can bring its mark back (withUndone). */
export function removeComment(editor: Editor, list: DocComment[], id: string, removed?: Map<string, DocComment[]>): DocComment[] {
  const thread = list.find((c) => c.id === id);
  if (thread && !thread.parent) { removed?.set(id, list.filter((c) => c.id === id || c.parent === id)); dropMarks(editor, id); }
  return list.filter((c) => c.id !== id && c.parent !== id);
}
/** The comments with every deleted thread whose mark is in the text again (Undo brought it back) put back, replies and
 *  all: a mark with no comment would show highlighted with no words beside it, and never be saved. The same list when
 *  nothing came back. */
export function withUndone(doc: PmNode, list: DocComment[], removed: Map<string, DocComment[]>): DocComment[] {
  if (!removed.size) return list;
  const marked = new Set<string>();
  doc.descendants((n) => { for (const m of n.marks) if (m.type.name === "comment") marked.add(String(m.attrs.id)); return true; });
  const back = [...removed].filter(([id]) => marked.has(id) && !list.some((c) => c.id === id));
  for (const [id] of back) removed.delete(id);
  return back.length ? [...list, ...back.flatMap(([, cs]) => cs)] : list;
}

// ── a text box's words ──
/** A text box's words, one paragraph per line (textbox.ts writes them over its XML when it's saved). */
/** A text box's words, from the Text box dialog: the box's XML (`xml`: as it is now, stories.ts islandXml) made again
 *  with them, and what it shows in the text with it. With Track changes on, the change is tracked inside the box,
 *  signed by its author (textbox.ts setBoxLines), so Reject all puts the old words back; the box is then changed in
 *  Word until that change is decided (boxLines). Nothing happens to a box that holds more than words. */
export function setBoxWords(editor: Editor, pos: number, lines: string[], xml: string) {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return;
  const src = Array.isArray(node.attrs.edit) ? setBoxLines(xml, node.attrs.edit.map(String)) : xml, was = boxLines(src);
  if (!was || (was.length === lines.length && was.every((l, i) => l === lines[i]))) return;
  const by = trackAuthor(editor.state);
  const next = by === null ? setBoxLines(src, lines) : setBoxLines(src, lines, { id: `rv:${newRevId()}`, author: by, date: revDate() }, was);
  editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, xml: next, edit: null, text: clip(boxShown(next), 400) || null }).setMeta(trackKey, { skip: true }));
}

// ── bookmarks ──
/** The bookmarks in the editor and where their two markers are. */
export type Placed = { name: string; start: number; end: number | null };
export function placedBookmarks(editor: Editor, islands: Record<string, string>): Placed[] {
  const open = new Map<string, Placed>(), out: Placed[] = [];
  editor.state.doc.descendants((n, pos) => {
    if (n.type.name !== "islandMark") return true;
    const m = markerOf(islands[n.attrs.id] ?? n.attrs.xml ?? "");
    if (m?.start && m.name && !m.name.startsWith("_")) { const p = { name: m.name, start: pos, end: null }; open.set(m.id, p); out.push(p); }
    else if (m?.end && open.has(m.id)) { open.get(m.id)!.end = pos; open.delete(m.id); }
    return false;
  });
  return out;
}
/** Take a bookmark's markers out (Word doesn't track bookmarks as changes). */
const unmark = (tr: Transaction, p: Placed) => { for (const at of [p.end, p.start].filter((x): x is number => x !== null).sort((a, b) => b - a)) tr.delete(tr.mapping.map(at), tr.mapping.map(at) + 1); };
/** A bookmark on the selection (or at the cursor): the same name again moves it, as in Word. A sentence when it can't. */
export function addBookmark(editor: Editor, islands: Record<string, string>, tag: string, name: string): string | null {
  const n = name.trim();
  if (!okMarkName(n)) return "A bookmark's name starts with a letter and has only letters, numbers and _ (no spaces), 40 at most.";
  const { from, to, $from } = editor.state.selection;
  if (!$from.parent.inlineContent) return "Put the cursor in the text, or select the words to mark, first.";
  const taken = placedBookmarks(editor, islands).find((b) => b.name.toLowerCase() === n.toLowerCase());
  const tr = editor.state.tr.setMeta(trackKey, { skip: true });
  if (taken) unmark(tr, taken);
  const x = markXml(n), id = `${tag || "new"}:bm${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, mk = editor.schema.nodes.islandMark;
  // (each marker in the text: a selection's end between table cells or blocks comes back to the nearest words, so
  // nothing has to be made round a marker to hold it)
  const inText = (p: number, dir: 1 | -1) => { const $p = tr.doc.resolve(p); return $p.parent.inlineContent ? p : (TextSelection.findFrom($p, dir, true) ?? TextSelection.findFrom($p, -dir, true))?.from ?? p; };
  const a = inText(tr.mapping.map(from), 1), b = Math.max(a, inText(tr.mapping.map(to, -1), -1));
  // (markers, as the importer reads a bookmark's two ends from a file)
  tr.insert(b, mk.create({ id: `${id}e`, kind: "marker", label: "bookmarkEnd", xml: x.end }));
  tr.insert(a, mk.create({ id: `${id}s`, kind: "marker", label: "bookmarkStart", xml: x.start }));
  editor.view.dispatch(tr);
  return null;
}
export function removeBookmark(editor: Editor, p: Placed) {
  const tr = editor.state.tr.setMeta(trackKey, { skip: true });
  unmark(tr, p);
  editor.view.dispatch(tr);
}

/** A heading's own bookmark (the one a cross-reference or a table of contents entry points at): the two markers Word
 *  writes around its words, made as the importer reads them back (one representation, so a saved file opens the same). */
function markHeading(tr: Transaction, at: number, name: string, tag: string) {
  const h = tr.doc.nodeAt(at), mk = tr.doc.type.schema.nodes.islandMark;
  if (!h) return;
  const x = markXml(name), id = `${tag || "new"}:hm${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  tr.insert(at + 1 + h.content.size, mk.create({ id: `${id}e`, kind: "marker", label: "bookmarkEnd", xml: x.end }));
  tr.insert(at + 1, mk.create({ id: `${id}s`, kind: "marker", label: "bookmarkStart", xml: x.start }));
}

// ── cross-references ──
/** A cross-reference at the cursor, to a heading (its index among the headings) or a bookmark (its name), as its words
 *  or its page number (`pages`: the heading or bookmark's page, as the PDF lays the document out). */
export function insertCrossRef(editor: Editor, islands: Record<string, string>, tag: string, to: { heading: number } | { bookmark: string }, kind: "text" | "page", page = 1) {
  const doc = editor.getJSON() as PNode;
  const id = `${tag || "new"}:xr${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  if ("bookmark" in to) {
    const b = bookmarks(doc, islands).find((x) => x.name === to.bookmark);
    if (!b) return;
    editor.view.dispatch(editor.state.tr.replaceSelectionWith(editor.schema.nodes.island.create(refIsland(id, kind, b.name, kind === "page" ? String(page || 1) : b.text)), false));
    return;
  }
  const t = refTargets(doc, islands)[to.heading];
  if (!t) return;
  // its words: what the heading's bookmark marks (Word's may cover less than the heading says now), else the heading's
  const shown = kind === "page" ? String(page || 1) : (t.mark && bookmarks(doc, islands, true).find((b) => b.name === t.mark)?.text) || t.text;
  const name = t.mark ?? refName();
  const tr = editor.state.tr;
  let i = 0, at = -1;
  tr.doc.descendants((n, pos) => { if (n.type.name !== "heading") return true; if (i++ === t.index) at = pos; return false; });
  if (!t.mark && at >= 0) markHeading(tr, at, name, tag); // the heading carries the bookmark the field points at
  tr.replaceSelectionWith(editor.schema.nodes.island.create(refIsland(id, kind, name, shown)), false);
  editor.view.dispatch(tr);
}
/** Every cross-reference brought up to date (its heading or bookmark's words or page now); how many changed. */
export function updateCrossRefs(editor: Editor, islands: Record<string, string>, headingPages: number[], markPages: Record<string, number>): number {
  const next = refUpdates(editor.getJSON() as PNode, islands, headingPages, markPages);
  const tr = editor.state.tr;
  editor.state.doc.descendants((n, pos) => { const u = n.type.name === "island" ? next.get(String(n.attrs.id)) : undefined; if (u) tr.setNodeMarkup(pos, undefined, { ...n.attrs, text: u.text || null, xml: u.xml }); return true; });
  // (a field brought up to date isn't a tracked change, in Word either: its result is the field's own)
  if (next.size) editor.view.dispatch(tr.setMeta(trackKey, { skip: true }));
  return next.size;
}

// ── a table of contents ──
/** A table of contents rebuilt from the headings (the one at `pos`, or a new one at the cursor): each heading gets the
 *  _Toc bookmark Word links its entry to (the one it already has, else a new one); `pages`: each heading's page. */
export function buildToc(editor: Editor, pos: number | null, islands: Record<string, string>, pages: number[], tag = "") {
  const at = pos !== null ? editor.state.doc.nodeAt(pos) : null;
  const instr = String(at?.attrs.instr || TOC_INSTR);
  const { heads, entries } = tocFor(acceptedHeadings(editor.getJSON() as PNode, islands, editor.schema), instr, islands, pages);
  const tr = editor.state.tr, made: [number, string][] = [];
  let i = 0;
  editor.state.doc.descendants((n, p) => {
    if (n.type.name !== "heading") return true;
    const h = heads.find((x) => x.index === i++);
    if (h?.made) made.push([p, h.anchor]);
    return false;
  });
  for (const [p, name] of made.reverse()) markHeading(tr, p, name, tag);
  // its id stays; Word's old field ended in the paragraph after it (`tail`, that end's marker): the table written new
  // ends its own field, so the old end goes from the text now, as the save leaves it out (docx-write.ts)
  const tail = at?.attrs.tail ? String(at.attrs.tail) : null;
  if (tail) { const gone: number[] = []; tr.doc.descendants((n, p) => { if (n.type.name === "islandMark" && n.attrs.id === tail) gone.push(p); return true; }); for (const p of gone.reverse()) tr.delete(p, p + 1); }
  const attrs = { ...(at?.attrs ?? {}), instr, entries, changed: true, tail: null };
  // (updating one isn't a tracked change, in Word either: a field's result and bookmarks never are; a new one is)
  if (pos !== null && at) tr.setNodeMarkup(tr.mapping.map(pos), undefined, attrs).setMeta(trackKey, { skip: true });
  else tr.replaceSelectionWith(editor.schema.nodes.toc.create(attrs));
  editor.view.dispatch(tr);
}
