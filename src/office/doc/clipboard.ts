// Copy, cut and paste inside one document, as Word does them. ProseMirror's own clipboard is HTML, which carries only
// what the editor reads back from HTML: a note's number, a comment, a tracked change and a kept piece's identity don't
// survive it. So what a copy or a cut takes is also kept whole here, as the slice it was (with the notes, comments and
// kept XML it holds), under a token the clipboard's HTML carries; a paste in the same document finds it and puts that
// back, with Word's rules for what can't be in two places at once:
//  - a note's number: cut and pasted, the same note moves, its words with it; copied, a new note with a copy of its
//    words (and a note never goes into a note).
//  - a comment: cut, it moves with its words; copied, the copy carries a copy of the thread, replies and all.
//  - a bookmark: cut, it moves; copied, the copy has none (Word drops a bookmark name the document already has); the
//    same for every other marker that carries an id (a comment's range, a move's, a permission's).
//  - a kept piece (a field, a text box, a symbol, a drawing, a kept table): cut, it moves; copied, a copy of its XML,
//    made here, with what in it must be unique in a file numbered afresh by the writer (a tracked change's id, a
//    drawing's) and its bookmarks and comment anchors left out. Pictures and links in it belong to the part it came
//    from (their relationships): into another part (the text's into a note's), it's left out.
//  - a tracked change: kept as it was, so Reject all still puts back what it says; a copy's is numbered afresh, and a
//    copy of a move is a plain insertion or deletion.
//  - a table of contents: copied, a new one made from the same entries.
// What isn't this document's (another file's kept pieces, its notes and comments) is left out, as before. No DOM is
// needed except by clipboardProps, which hooks it into an editor.
import { DOMSerializer, Slice, type Node as PmNode, type Schema } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { dropPoint } from "@tiptap/pm/transform";
import { PARA_KEYS, type PNode } from "./model.ts";
import { markOf } from "./para-mark.ts";
import type { DocNote } from "./notes.ts";
import { nextCommentId, type DocComment } from "./docx-comments.ts";
import { newRevId } from "./track.ts";

/** Where a copy is taken or a paste goes: the document (its tag: its kept pieces' ids start with it), which editor
 *  (`source`: the text's, or one note's), which part of the file that editor writes (`part`: a picture's relationships
 *  are that part's), and the document's notes, comments and kept XML. */
export type Where = { tag: string; source: string; part: string; notes: Record<string, DocNote>; comments: DocComment[]; islands: Record<string, string>; taken?: string[] };
type SliceJson = { content?: PNode[]; openStart?: number; openEnd?: number };
/** What a copy or a cut took. */
export type Clip = { tag: string; source: string; part: string; slice: SliceJson; notes: Record<string, DocNote>; comments: DocComment[]; xml: Record<string, string> };
/** What pasting it puts in: the slice, and the notes and comment threads it brings that the document doesn't have. */
export type Pasted = { slice: Slice; notes: DocNote[]; comments: DocComment[]; refused?: string };
/** Why a paste can't go where it was put (nothing goes in then). */
/** What's said when a paste would put the words after the cursor into a table: the copy ends inside a table's cell. */
export const ENDS_IN_TABLE = "Not pasted: what was copied starts or ends inside a table's cell, so the words round the cursor would go into that table. Copy whole rows with what's round them, or words from one cell.";
export const KEPT_IN_CELL = "A table kept whole (one with tracked cell changes) can't go into a table's cell: the file would then keep the whole table round it as it is. Paste it outside the table.";

const KEPT = new Set(["island", "islandMark", "islandBlock"]);
const REV_MARKS = new Set(["insertion", "deletion", "formatChange"]);
const BLOCK_REVS = ["pIns", "pDel", "pChange", "pMark", "pSect", "rRev", "ins"] as const; // (ins: a table of contents put in)
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** What a copy or a cut of `slice` takes, with the notes, comment threads and kept XML in it as they are now. */
export function clipOf(slice: Slice, at: Where): Clip {
  const json = clone((slice.toJSON() ?? { content: [] }) as SliceJson);
  const notes: Record<string, DocNote> = {}, xml: Record<string, string> = {}, threads = new Set<string>();
  const walk = (n: PNode) => {
    if (n.type === "noteRef") { const nid = String(n.attrs?.nid ?? ""), note = at.notes[nid]; if (note && !notes[nid]) { notes[nid] = clone(note); note.content.forEach(walk); } }
    if ((KEPT.has(n.type) || n.type === "toc") && typeof n.attrs?.id === "string") { const x = n.attrs.xml || at.islands[n.attrs.id]; if (x) xml[n.attrs.id] = String(x); }
    for (const m of n.marks ?? []) if (m.type === "comment") threads.add(String(m.attrs?.id));
    n.content?.forEach(walk);
  };
  json.content?.forEach(walk);
  const comments = clone(at.comments.filter((c) => threads.has(c.id) || (!!c.parent && threads.has(c.parent))));
  return { tag: at.tag, source: at.source, part: at.part, slice: json, notes, comments, xml };
}

/** What a document holds now that a paste mustn't repeat: note numbers, comment threads, kept pieces, tracked changes. */
function presentIn(doc: PmNode, kept: Record<string, string>) {
  const nids = new Set<string>(), comments = new Set<string>(), islands = new Set<string>(), revs = new Set<string>(), halves = new Set<string>();
  doc.descendants((n) => {
    if (n.type.name === "noteRef") nids.add(String(n.attrs.nid));
    if ((KEPT.has(n.type.name) || n.type.name === "toc") && n.attrs.id) { islands.add(String(n.attrs.id)); for (const h of halvesIn(String(n.attrs.xml || kept[n.attrs.id] || ""))) halves.add(h); }
    for (const k of BLOCK_REVS) if (n.attrs?.[k]?.id != null) revs.add(String(n.attrs[k].id));
    for (const m of n.marks) { if (m.type.name === "comment") comments.add(String(m.attrs.id)); else if (REV_MARKS.has(m.type.name)) revs.add(String(m.attrs.id)); }
    return true;
  });
  return { nids, comments, islands, revs, halves };
}
// a range's marker (a bookmark's, a move's, a permission's, a comment's): its kind, id and end
const HALVES = /<w:(bookmark|moveFromRange|moveToRange|perm|commentRange)(Start|End)\b[^>]*?\bw:id="([^"]*)"/g;
const halvesIn = (xml: string) => [...xml.matchAll(HALVES)].map((m) => `${m[1]}:${m[3]}:${m[2]}`);
const partnerOf = (half: string) => half.replace(/:(Start|End)$/, (_, e: string) => `:${e === "Start" ? "End" : "Start"}`);

// a range marker or a comment's reference: what marks a place by an id or a name, which a copy can't share
const ANCHORS = /<w:(?:bookmarkStart|bookmarkEnd|commentRangeStart|commentRangeEnd|permStart|permEnd|moveFromRangeStart|moveFromRangeEnd|moveToRangeStart|moveToRangeEnd)\b[^>]*\/>|<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<w:commentReference\b[^>]*\/>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g;
// a tracked change's own element and its id (§17.13.5): unique in a file
const REV_IDS = /(<w:(?:ins|del|moveFrom|moveTo|rPrChange|pPrChange|sectPrChange|tblPrChange|tblPrExChange|trPrChange|tcPrChange|tblGridChange|numberingChange|cellIns|cellDel|cellMerge)\b[^>]*?\bw:id=")([^"]*)"/g;
/** A kept piece's XML as a copy of it: no anchors; tracked changes and drawings numbered by the writer (its `rv:` and
 *  `dp:` placeholders, docx-write.ts); no paragraph ids (Word gives a copy its own). */
export function copiedXml(xml: string, fresh: () => string = () => newRevId().slice(3)): string {
  const revs = new Map<string, string>();
  return xml.replace(ANCHORS, "")
    .replace(REV_IDS, (_, head: string, id: string) => `${head}rv:${revs.get(id) ?? revs.set(id, fresh()).get(id)}"`)
    .replace(/(<wp:docPr\b[^>]*?\bid=")[^"]*"/g, (_, head: string) => `${head}dp:${fresh()}"`)
    .replace(/\s+w14:(?:paraId|textId)="[^"]*"/g, "");
}
// a relationship a piece's XML points at (a picture, a chart, a link, an embedded object): the part's own
const RELS = /\br:(?:id|embed|link|pict|dm|lo|qs|cs|href)="/;
const newNid = () => `new-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** What pasting `clip` at `at` (whose document is `at.doc` now) puts in, or null when it's another document's (the
 *  clipboard's HTML is pasted then, less what isn't this document's: extensions.ts stripForeign). */
export function pasteOf(clip: Clip, schema: Schema, at: Where & { doc: PmNode; into?: number }): Pasted | null {
  if (clip.tag !== at.tag) return null;
  // a table kept whole put into a table's cell: Word keeps a table holding one whole too, so the file would open
  // with the table round it kept whole, not as the editor would hold it
  if (at.into !== undefined) {
    const $p = at.doc.resolve(Math.min(at.into, at.doc.content.size)), inCell = [...Array($p.depth + 1).keys()].some((d) => /^table(Cell|Header)$/.test($p.node(d).type.name));
    const keptTable = (n: PNode): boolean => (n.type === "islandBlock" && n.attrs?.kind === "table") || !!n.content?.some(keptTable);
    if (inCell && (clip.slice.content ?? []).some(keptTable)) return { slice: Slice.empty, notes: [], comments: [], refused: KEPT_IN_CELL };
  }
  const present = presentIn(at.doc, at.islands), main = at.part === "main", here = clip.source === at.source, samePart = clip.part === at.part;
  const notes: DocNote[] = [], comments: DocComment[] = [];
  const revs = new Map<string, string>(), threads = new Map<string, string>(), moved = new Set<string>();
  const own = (id: unknown) => typeof id === "string" && id.startsWith(`${at.tag || "new"}:`);
  const fresh = () => newRevId().slice(3);
  const freshRev = (id: string) => revs.get(id) ?? revs.set(id, newRevId()).get(id)!;
  const known = (id: string) => [...at.comments, ...clip.comments].find((c) => c.id === id && !c.parent);
  // a copy of a thread: the same words, author and date, under new numbers, its replies with it
  const copyThread = (id: string): string => {
    const all = [...at.comments, ...clip.comments], seen = new Set<string>();
    const thread = all.filter((c) => (c.id === id || c.parent === id) && !seen.has(c.id) && seen.add(c.id));
    const top = nextCommentId([...at.comments, ...comments], at.taken ?? []);
    comments.push({ ...clone(thread.find((c) => c.id === id)!), id: top });
    for (const r of thread.filter((c) => c.parent === id)) comments.push({ ...clone(r), id: nextCommentId([...at.comments, ...comments], at.taken ?? []), parent: top });
    threads.set(id, top);
    return top;
  };
  // a tracked change: a move (nothing of it left behind) keeps its id; a copy's is new, and a copy of a move isn't one
  const rev = <T extends Record<string, unknown> | null | undefined>(a: T, copy: boolean): T => {
    if (!a || a.id == null) return a;
    const id = String(a.id);
    if (!copy && here && !present.revs.has(id)) return a;
    return { ...a, id: freshRev(id), ...("move" in a ? { move: null } : {}) };
  };
  type M = { type: string; attrs?: Record<string, any> };
  const marks = (list: PNode["marks"], copy: boolean): PNode["marks"] => ((list ?? []) as M[]).flatMap((m): M[] => {
    if (m.type === "comment") {
      const id = String(m.attrs?.id ?? "");
      if (!main || !known(id)) return []; // (a note holds no comment of the text's)
      if (!copy && here && !present.comments.has(id)) {
        if (!at.comments.some((c) => c.id === id) && !moved.has(id)) { moved.add(id); comments.push(...clone(clip.comments.filter((c) => c.id === id || c.parent === id))); }
        return [m];
      }
      return [{ ...m, attrs: { ...m.attrs, id: threads.get(id) ?? copyThread(id) } }];
    }
    if (REV_MARKS.has(m.type)) return [{ ...m, attrs: rev(m.attrs, copy) }];
    return [m];
  }) as PNode["marks"];
  // (every block's revisions, a table of contents' among them: one remapping, whatever else the block is)
  const blockRevs = (a: PNode["attrs"], copy: boolean): PNode["attrs"] => (a && BLOCK_REVS.some((k) => a[k]) ? { ...a, ...Object.fromEntries(BLOCK_REVS.filter((k) => a[k]).map((k) => [k, rev(a[k], copy)])) } : a);
  const node = (n: PNode, copy: boolean): PNode | null => {
    const ms = marks(n.marks, copy);
    if (n.type === "noteRef") {
      if (!main) return null;
      const nid = String(n.attrs?.nid ?? ""), note = clip.notes[nid] ?? at.notes[nid];
      if (!note) return null;
      if (!copy && here && !present.nids.has(nid) && !moved.has(`note:${nid}`)) {
        moved.add(`note:${nid}`);
        if (!at.notes[nid]) notes.push(clone(note));
        return { ...n, marks: ms };
      }
      const nid2 = newNid(), words = note.content.map((c) => node(c, true)).filter((c): c is PNode => !!c);
      // (a copy of a note from the file carries the file's number in its words, as the note does: kept as it is)
      const numbered = JSON.stringify(words).includes('"label":"Note number"');
      notes.push({ nid: nid2, kind: note.kind, ...(numbered || note.numbered ? { numbered: true } : {}), content: words.length ? words : [{ type: "paragraph" }] });
      return { ...n, attrs: { ...n.attrs, nid: nid2, id: null, wid: null }, marks: ms };
    }
    if (n.type === "toc") {
      const id = n.attrs?.id, x = String(clip.xml[String(id)] ?? (n.attrs?.xml || at.islands[String(id)] || "")), attrs = blockRevs(n.attrs, copy);
      if (!copy && here && (id == null || !present.islands.has(String(id))) && whole(x)) return { ...n, attrs, marks: ms };
      return { ...n, attrs: { ...attrs, id: null, changed: true, tail: null, xml: null }, marks: ms };
    }
    if (KEPT.has(n.type)) {
      const id = n.attrs?.id;
      // (another document's kept XML stays there; one made here carries its own, a page break or a cross-reference)
      if (!own(id) && !(typeof n.attrs?.xml === "string" && n.attrs.xml)) return null;
      const x = clip.xml[String(id)] ?? (n.attrs?.xml || at.islands[String(id)]);
      if (!copy && here && !present.islands.has(String(id))) {
        // cut: it moves; a range's marker only with its other end (in the document, or coming with it): the end a
        // cut left alone, Word drops, as it drops a move's markers once its words are gone
        if (n.type === "islandMark" && x && halvesIn(String(x)).some((h) => !present.halves.has(partnerOf(h)) && !inClip.has(partnerOf(h)))) return null;
        // (a piece holding a range's marker whose other end the cut left out, or one the document holds again, goes
        // in as a copy: its anchors left out)
        if (n.type === "islandMark" || whole(String(x ?? ""))) return { ...n, marks: ms };
      }
      if (!x) return null;
      if (n.type === "islandMark" && /\bw:(?:id|name)="/.test(x)) return null; // an anchor: the copy has none
      if (!samePart && RELS.test(x)) return null; // its pictures and links are the other part's
      return { ...n, attrs: { ...n.attrs, id: `${id}~${fresh()}`, xml: copiedXml(String(x), fresh) }, marks: ms };
    }
    const attrs = blockRevs(n.attrs, copy);
    if (!n.content) return { ...n, ...(attrs ? { attrs } : {}), ...(n.marks ? { marks: ms } : {}) };
    let content = n.content.map((c) => node(c, copy)).filter((c): c is PNode => !!c);
    // (a container emptied of what was left out still holds a paragraph, as it must)
    if (!content.length && n.content.length && !schema.nodes[n.type]?.isTextblock) content = [{ type: "paragraph" }];
    return { ...n, ...(attrs ? { attrs } : {}), content, ...(n.marks ? { marks: ms } : {}) };
  };
  /** Every range marker inside a kept piece's XML has its other end (in the document or coming with it), and none is
   *  in the document already: it can move as it is. */
  const whole = (xml: string) => halvesIn(xml).every((h) => !present.halves.has(h) && (present.halves.has(partnerOf(h)) || inClip.has(partnerOf(h))));
  const inClip = new Set<string>();
  // (a range's ends the clip holds: its markers', and those inside what it keeps whole: a table of contents starts the
  // _Toc bookmarks its heading ends)
  const look = (n: PNode) => { if (KEPT.has(n.type) || n.type === "toc") for (const h of halvesIn(String(clip.xml[String(n.attrs?.id)] ?? n.attrs?.xml ?? at.islands[String(n.attrs?.id)] ?? ""))) inClip.add(h); n.content?.forEach(look); };
  clip.slice.content?.forEach(look);
  const content = (clip.slice.content ?? []).map((c) => node(c, false)).filter((c): c is PNode => !!c);
  const slice = narrowed(Slice.fromJSON(schema, { content, openStart: clip.slice.openStart ?? 0, openEnd: clip.slice.openEnd ?? 0 } as never));
  // (a copy that starts or ends inside a table's cell: ProseMirror would put the paragraph pasted into, its words
  // before or after the cursor and its mark, into the copy's first or last cell, inside rows that are the copy's; Word
  // keeps them outside the table)
  const through = (first: boolean, depth: number) => { let n: PmNode | null = first ? slice.content.firstChild : slice.content.lastChild; for (let d = 0; n && d < depth; d++) { if (/^table/.test(n.type.name)) return true; n = first ? n.firstChild : n.lastChild; } return false; };
  if (at.into !== undefined && (through(true, slice.openStart) || through(false, slice.openEnd))) return { slice: Slice.empty, notes: [], comments: [], refused: ENDS_IN_TABLE };
  return { slice, notes, comments };
}

/** Words taken from inside one paragraph paste as words, into the paragraph the cursor is in, as Word pastes them:
 *  never with the list, quote or table cell they were copied from wrapped round them (ProseMirror would put that in
 *  as a list inside the list item there). A slice of more than one paragraph keeps its shape. */
export function narrowed(slice: Slice): Slice {
  let { content, openStart, openEnd } = slice;
  while (openStart > 0 && openEnd > 0 && content.childCount === 1) {
    const only = content.firstChild!;
    if (only.isTextblock) return only.type.spec.code ? slice : new Slice(only.content, 0, 0);
    if (only.isLeaf) break;
    content = only.content; openStart--; openEnd--;
  }
  return slice;
}

/** What the first paragraph mark a paste brings carries (its revision, its formatting change, its section): ProseMirror
 *  fits a slice's open first paragraph into the one pasted into and drops its attributes, so the paste says it in
 *  its transaction's meta, and the first part of the paragraph ends in it (extensions.ts MarkFollowsSplit). */
export const PASTE_MARK = "docPasteMark";
export function pasteMark(slice: Slice): Record<string, unknown> | null {
  if (!slice.openStart || slice.content.childCount < 2) return null;
  let n: PmNode | null = slice.content.firstChild;
  while (n && !n.isTextblock) n = n.firstChild;
  // (and its properties, its paragraph change with them: the first part is that paragraph now, as in Word)
  return n ? { ...markOf(n.attrs), ...Object.fromEntries(["pChange", "ppr", ...PARA_KEYS].map((k) => [k, n!.attrs[k] ?? null])), type: n.type.name, level: n.attrs.level ?? null } : null;
}

// ── the clipboard itself ──
const clips = new Map<string, Clip>();
/** Keep what a copy or a cut took; the token the clipboard's HTML carries for it. The last few are kept. */
export function keepClip(clip: Clip): string {
  const token = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  clips.set(token, clip);
  while (clips.size > 16) clips.delete(clips.keys().next().value!);
  return token;
}
/** The clip the clipboard's HTML names, if this page kept it. */
export function clipFrom(html: string): Clip | null {
  const m = /data-doc-clip="([a-z0-9]+)"/.exec(html);
  return (m && clips.get(m[1])) || null;
}

/** An editor's copy, cut, paste and drop going through the clip (`host`: where it is, and how the notes and comment
 *  threads a paste brings are added to the document). Spread into the editor's editorProps. */
export type ClipHost = { where: () => Where; add: (notes: DocNote[], comments: DocComment[]) => void; refuse?: (why: string) => void };
export function clipboardProps(host: ClipHost) {
  let token = "", schema: Schema | null = null, base: DOMSerializer | null = null;
  // (inserting into the editor: as ProseMirror's own paste does, a single node replaces the selection whole)
  const put = (view: EditorView, out: Pasted, tr = view.state.tr, at?: number) => {
    const one = out.slice.openStart === 0 && out.slice.openEnd === 0 && out.slice.content.childCount === 1 ? out.slice.content.firstChild : null;
    tr.setMeta(PASTE_MARK, pasteMark(out.slice));
    if (at !== undefined) tr.replaceRange(at, at, out.slice);
    else if (one) tr.replaceSelectionWith(one, false);
    else tr.replaceSelection(out.slice);
    const before = view.state.doc;
    view.dispatch(tr.scrollIntoView());
    if (view.state.doc !== before && (out.notes.length || out.comments.length)) host.add(out.notes, out.comments); // (an edit Track changes stopped brings nothing)
  };
  return {
    transformCopied: (slice: Slice, view: EditorView) => { schema = view.state.schema; token = keepClip(clipOf(slice, host.where())); return slice; },
    // the HTML ProseMirror writes, with the token after it
    clipboardSerializer: {
      serializeFragment(fragment: never, options: { document?: Document } = {}, target?: never) {
        base ??= DOMSerializer.fromSchema(schema!);
        const out = base.serializeFragment(fragment, options, target);
        const doc = options.document ?? document, span = doc.createElement("span");
        span.setAttribute("data-doc-clip", token);
        out.appendChild(span);
        return out;
      },
    } as unknown as DOMSerializer,
    handlePaste: (view: EditorView, event: ClipboardEvent) => {
      const clip = clipFrom(event.clipboardData?.getData("text/html") ?? "");
      if (!clip || view.state.selection.$from.parent.type.spec.code) return false; // (into code: its words only, ProseMirror's own)
      const out = pasteOf(clip, view.state.schema, { ...host.where(), doc: view.state.doc, into: view.state.selection.from });
      if (!out) return false;
      event.preventDefault();
      if (out.refused) { host.refuse?.(out.refused); return true; }
      put(view, out, view.state.tr.setMeta("paste", true).setMeta("uiEvent", "paste"));
      return true;
    },
    // a drag inside the editor: a cut and a paste (a copy, with the copy key held)
    handleDrop: (view: EditorView, event: DragEvent, _slice: Slice, moved: boolean) => {
      const drag = (view as unknown as { dragging: { slice: Slice; node?: { replace(tr: unknown): void } } | null }).dragging;
      const at = drag && view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (!drag || !at) return false;
      const clip = clipOf(drag.slice, host.where()), tr = view.state.tr;
      const pos = dropPoint(view.state.doc, at.pos, drag.slice) ?? at.pos;
      if (moved) { if (drag.node) drag.node.replace(tr); else tr.deleteSelection(); }
      const into = pasteOf(clip, view.state.schema, { ...host.where(), doc: view.state.doc, into: pos });
      if (into?.refused) { event.preventDefault(); host.refuse?.(into.refused); return true; }
      const out = pasteOf(clip, view.state.schema, { ...host.where(), doc: tr.doc });
      if (!out) return false;
      event.preventDefault();
      put(view, out, tr.setMeta("uiEvent", "drop"), tr.mapping.map(pos));
      return true;
    },
  };
}
