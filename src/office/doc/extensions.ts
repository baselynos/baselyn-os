// What the document editor adds to TipTap / ProseMirror: paragraph formatting as real attributes (so Word and PDF export
// can read them back), a page-break block, and find & replace. The schema here is the one model.ts describes.
import { Extension, Mark, Node, markInputRule, markPasteRule, type AnyExtension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection as TextSelectionClass, type TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { Fragment, Slice, type Mark as PmMark, type Node as PmNode, type ResolvedPos } from "@tiptap/pm/model";
import { Mapping, ReplaceAroundStep, ReplaceStep, canJoin, findWrapping, liftTarget } from "@tiptap/pm/transform";
import { wrapRangeInList } from "@tiptap/pm/schema-list";
import StarterKit from "@tiptap/starter-kit";
import { PASTE_MARK, narrowed } from "./clipboard.ts";
import { ListItem } from "@tiptap/extension-list";
import { Color, FontFamily, FontSize, TextStyle } from "@tiptap/extension-text-style";
import { Highlight } from "@tiptap/extension-highlight";
import { TableKit } from "@tiptap/extension-table";
import { Image } from "@tiptap/extension-image";
import { Subscript } from "@tiptap/extension-subscript";
import { Superscript } from "@tiptap/extension-superscript";
import { CODE_FONT, LIST_INDENT, NATURAL, PAGE_BREAK_XML, PARA_KEYS, linedAttrs, linedLevel, pageBreakIsland, type ParaAttrs } from "./model.ts";
import { MARKS_PLACED, authorColor, docLook, isRev, listsAsRead, trackAuthor, trackKey, trackPlugin, tracking, type TrackOptions } from "./track.ts";
import { RowsSelection, rowsDecorations, rowsOrText } from "./rows.ts";
import { acceptedChars, goneRow } from "./accepted-text.ts";
import { keepBookmarks } from "./marker.ts";
import { MARK_ATTRS, markOf } from "./para-mark.ts";
import { NOTE_DEFAULTS, noteLabel, type NotePr } from "./notes.ts";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    paraFormat: { setPara: (attrs: ParaAttrs) => ReturnType };
    pageBreak: { setPageBreak: () => ReturnType };
    wordCode: { setCodeStyle: () => ReturnType; unsetCodeStyle: () => ReturnType; toggleCodeStyle: () => ReturnType; paraKind: (kind: ParaKindName) => ReturnType };
    docFind: { setFind: (query: string, matchCase?: boolean) => ReturnType; findStep: (dir: 1 | -1) => ReturnType; replaceFound: (text: string, all?: boolean) => ReturnType };
  }
}

const one = (key: string, data: string, css: (v: number) => string) => ({
  default: null as number | null,
  parseHTML: (el: HTMLElement) => { const v = el.getAttribute(data); return v !== null && v !== "" && isFinite(Number(v)) ? Number(v) : null; },
  renderHTML: (a: Record<string, any>) => (a[key] === null || a[key] === undefined ? {} : { [data]: String(a[key]), style: css(a[key]) }),
});

/** Alignment, line spacing, space before / after and indents on paragraphs and headings. null = the document default. */
export const ParaFormat = Extension.create({
  name: "paraFormat",
  addGlobalAttributes() {
    return [{
      types: ["paragraph", "heading"],
      attributes: {
        textAlign: { default: null, parseHTML: (el: HTMLElement) => (/^(center|right|justify)$/.test(el.style.textAlign) ? el.style.textAlign : null), renderHTML: (a: Record<string, any>) => (a.textAlign && a.textAlign !== "left" ? { style: `text-align: ${a.textAlign}` } : {}) },
        lineHeight: one("lineHeight", "data-lh", (v) => `line-height: calc(${Math.round(v * 1000) / 1000} * var(--doc-lf, ${NATURAL}))`), // the font's own line (model.ts lineFactor)
        spaceBefore: one("spaceBefore", "data-sb", (v) => `margin-top: ${v}pt`),
        spaceAfter: one("spaceAfter", "data-sa", (v) => `margin-bottom: ${v}pt`),
        // (in a quote, a paragraph's own left indent is where it starts, over the quote's: doc.css)
        indentLeft: one("indentLeft", "data-il", (v) => `--il: ${v}pt; margin-left: ${v}pt`),
        indentFirst: one("indentFirst", "data-if", (v) => `text-indent: ${v}pt`),
      },
    }];
  },
  addCommands() {
    return {
      setPara: (attrs) => ({ state, tr, dispatch }) => {
        const { from, to } = state.selection;
        let any = false;
        state.doc.nodesBetween(from, to, (node, pos) => {
          if (node.type.name !== "paragraph" && node.type.name !== "heading") return;
          any = true;
          if (dispatch) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs });
        });
        return any;
      },
    };
  },
  addKeyboardShortcuts() {
    const inList = () => this.editor.isActive("listItem") || this.editor.isActive("table");
    return {
      "Mod-Shift-l": () => this.editor.commands.setPara({ textAlign: null }),
      "Mod-Shift-e": () => this.editor.commands.setPara({ textAlign: "center" }),
      "Mod-Shift-r": () => this.editor.commands.setPara({ textAlign: "right" }),
      "Mod-Shift-j": () => this.editor.commands.setPara({ textAlign: "justify" }),
      // Tab outside a list or a table types a real tab (Word's half-inch stops), the way students indent by hand
      Tab: () => (inList() || this.editor.isActive("codeBlock") ? false : this.editor.commands.insertContent("\t")),
    };
  },
});

/** A page break where Word has one: inside the paragraph, an inline piece of it (`island`, kind "break", drawn as a bar
 *  across the column), so a paragraph with page breaks in it is one paragraph with one mark and one set of properties,
 *  as in the file; Ctrl+Enter puts one in at the cursor, as Word does, the words typed after it in the look they had
 *  before it (in a paragraph in a code style too: it's a paragraph like any other). This block is only what Markdown's
 *  own break and older documents the OS made hold, written back as a paragraph that's nothing but its break. */
/** The look the words typed after a page break keep (the plugins an edit runs drop a transaction's stored marks). */
const KEEP_LOOK = "docKeepLook";
export const PageBreak = Node.create({
  name: "pageBreak",
  group: "block",
  atom: true,
  selectable: true,
  parseHTML() { return [{ tag: "div[data-page-break]" }]; },
  renderHTML() { return ["div", { "data-page-break": "", class: "doc-pagebreak" }, ["span", {}, "Page break"]]; },
  addCommands() {
    return { setPageBreak: () => ({ state, tr, dispatch }) => {
      const island = state.schema.nodes.island, { $from } = state.selection;
      if (!island) return false;
      // (the words typed after the break keep the look they had before it)
      const look = (state.storedMarks ?? $from.marks()).filter((m) => !isRev(m));
      const brk = island.create(pageBreakIsland().attrs);
      // (a Markdown code block holds text alone: no break goes in there)
      if ($from.parent.type.spec.code || !$from.parent.type.allowsMarkType(state.schema.marks.insertion ?? state.schema.marks.bold)) return false;
      if (dispatch) tr.replaceSelectionWith(brk, false).setStoredMarks(look).setMeta(KEEP_LOOK, look);
      return true;
    } };
  },
  addKeyboardShortcuts() { return { "Mod-Enter": () => this.editor.commands.setPageBreak() }; },
  addProseMirrorPlugins() {
    // (what the edit's plugins append clears the stored marks: set again, while the cursor is still after the break)
    const key = new PluginKey<{ look: readonly PmMark[]; at: number } | null>("docKeepLook");
    return [new Plugin({
      key,
      state: {
        init: (): { look: readonly PmMark[]; at: number } | null => null,
        apply(tr, v: { look: readonly PmMark[]; at: number } | null): { look: readonly PmMark[]; at: number } | null {
          const look = tr.getMeta(KEEP_LOOK) as readonly PmMark[] | undefined;
          if (look) return look.length ? { look, at: tr.selection.head } : null;
          if (!v) return null;
          // (what the edit's plugins append keeps it, mapped; the next edit of the owner's own uses it up)
          return tr.getMeta("appendedTransaction") ? { look: v.look, at: tr.mapping.map(v.at) } : tr.docChanged || tr.selectionSet ? null : v;
        },
      },
      appendTransaction(_trs, _old, state) {
        const v = key.getState(state), $c = (state.selection as TextSelection).$cursor;
        return v && !state.storedMarks && $c && $c.pos === v.at ? state.tr.setStoredMarks(v.look) : null;
      },
    })];
  },
});

// ── Find & replace: matches are decorations; the current one is marked and can be replaced ──
export type FindState = { query: string; matchCase: boolean; index: number; matches: { from: number; to: number }[] };
export const findKey = new PluginKey<FindState & { deco: DecorationSet }>("docFind");
function search(doc: PmNode, query: string, matchCase: boolean) {
  const out: { from: number; to: number }[] = [];
  if (!query) return out;
  const q = matchCase ? query : query.toLowerCase();
  doc.descendants((node, pos) => {
    if (goneRow(node)) return false; // (a deleted row's words: gone, as accepted)
    if (!node.isTextblock) return;
    const text = acceptedChars(node); // (the words as they read accepted: deleted ones are never found)
    const hay = matchCase ? text : text.toLowerCase();
    for (let i = hay.indexOf(q); i >= 0 && out.length < 5000; i = hay.indexOf(q, i + q.length)) out.push({ from: pos + 1 + i, to: pos + 1 + i + q.length });
    return false;
  });
  return out;
}
const decorate = (doc: PmNode, st: FindState) => DecorationSet.create(doc, st.matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === st.index ? "doc-find doc-find-cur" : "doc-find" })));
export const DocFind = Extension.create({
  name: "docFind",
  addProseMirrorPlugins() {
    return [new Plugin({
      key: findKey,
      state: {
        init: (): FindState & { deco: DecorationSet } => ({ query: "", matchCase: false, index: 0, matches: [], deco: DecorationSet.empty }),
        apply(tr, prev) {
          const meta = tr.getMeta(findKey) as Partial<FindState> | undefined;
          if (!meta && !tr.docChanged) return prev;
          const query = meta?.query ?? prev.query, matchCase = meta?.matchCase ?? prev.matchCase;
          const matches = search(tr.doc, query, matchCase);
          const index = matches.length ? Math.max(0, Math.min(matches.length - 1, meta?.index ?? prev.index)) : 0;
          const st = { query, matchCase, index, matches };
          return { ...st, deco: decorate(tr.doc, st) };
        },
      },
      props: { decorations(state) { return findKey.getState(state)?.deco; } },
    })];
  },
  addCommands() {
    return {
      setFind: (query, matchCase = false) => ({ tr, dispatch, state }) => {
        // start at the first match after the cursor
        const at = search(state.doc, query, matchCase).findIndex((m) => m.from >= state.selection.from);
        if (dispatch) dispatch(tr.setMeta(findKey, { query, matchCase, index: Math.max(0, at) }));
        return true;
      },
      findStep: (dir) => ({ tr, dispatch, state }) => {
        const st = findKey.getState(state);
        if (!st?.matches.length) return false;
        if (dispatch) dispatch(tr.setMeta(findKey, { index: (st.index + dir + st.matches.length) % st.matches.length }));
        return true;
      },
      replaceFound: (text, all = false) => ({ tr, dispatch, state }) => {
        const st = findKey.getState(state);
        if (!st?.matches.length) return false;
        if (dispatch) {
          const list = all ? [...st.matches].reverse() : [st.matches[st.index]];
          // the new words take the found words' look and stay in their comment, as Word's Replace does (a comment whose
          // words are all replaced keeps its place); a tracked change's mark is Track changes' to give
          const REV = /^(insertion|deletion|formatChange)$/;
          for (const m of list) {
            if (!text) { tr.delete(m.from, m.to); continue; }
            // (the first found character's look; every comment any of them is in, so none loses its words)
            let first: PmNode | null = null;
            const notes: PmMark[] = [];
            tr.doc.nodesBetween(m.from, m.to, (n) => { if (n.isText) { first ??= n; for (const k of n.marks) if (k.type.name === "comment" && !k.isInSet(notes)) notes.push(k); } return true; });
            const look = ((first as PmNode | null)?.marks ?? []).filter((k) => !REV.test(k.type.name) && k.type.name !== "comment");
            tr.replaceWith(m.from, m.to, state.schema.text(text, notes.reduce((set: readonly PmMark[], k) => k.addToSet(set), look)));
          }
          dispatch(tr.setMeta(findKey, { index: st.index }));
        }
        return true;
      },
    };
  },
});

// ── What a Word file's blocks remember (docx-keep.ts) ──
// `wid` is the key of the element a block came from; it rides along through edits (and a cut and paste in the same
// document) so saving can write the block back from that element. `sect` / `breakBefore` say the paragraph ends a
// section / starts a page (kept in the paragraph's own properties); `numId` is the numbering a list had in the file.
const data = (name: string, attr: string, keepOnSplit = true, bool = false) => ({
  default: null,
  keepOnSplit,
  parseHTML: (el: HTMLElement) => { const v = el.getAttribute(attr); return v === null ? null : bool ? true : v; },
  renderHTML: (a: Record<string, any>) => (a[name] === null || a[name] === undefined || a[name] === false ? {} : { [attr]: bool ? "" : String(a[name]) }),
});
export const WordKeep = Extension.create({
  name: "wordKeep",
  addGlobalAttributes() {
    return [
      { types: ["paragraph", "heading", "codeBlock", "horizontalRule", "pageBreak", "table", "tableRow", "tableCell", "tableHeader", "image"], attributes: { wid: data("wid", "data-wid") } },
      // codeStyle: a paragraph in the code style's look that a code block can't be (it holds a line break, a field, a
      // note's number…: docx-import.ts), the style written back (docx-write.ts)
      { types: ["paragraph"], attributes: { codeStyle: { default: null, parseHTML: () => null, renderHTML: (a: Record<string, any>) => (a.codeStyle ? { class: "doc-codestyle" } : {}) } } },
      { types: ["paragraph", "heading"], attributes: {
        // the section this paragraph ends (sections.tsx draws its bar); rendered as its start type for a copy within the document
        sect: { default: null, keepOnSplit: false, parseHTML: (el: HTMLElement) => el.getAttribute("data-sect"), renderHTML: (a: Record<string, any>) => (a.sect ? { "data-sect": typeof a.sect === "string" ? a.sect : String(a.sect.type ?? "nextPage") } : {}) },
        breakBefore: data("breakBefore", "data-break-before", false, true),
      } },
      // a table row's gridBefore / gridAfter (§17.4): the grid columns a row leaves out, held as a cell of their own
      // width that's never typed in and never written as a cell, so the table's grid is Word's and nothing "fixes" it
      { types: ["tableCell"], attributes: { gap: { default: null, keepOnSplit: false, parseHTML: (el: HTMLElement) => (el.hasAttribute("data-gap") ? true : null), renderHTML: (a: Record<string, any>) => (a.gap ? { "data-gap": "", contenteditable: "false" } : {}) } } },
      { types: ["bulletList", "orderedList"], attributes: { numId: data("numId", "data-num") } },
      { types: ["heading"], attributes: { tocMark: { default: null, rendered: false } } }, // the _Toc bookmark a table of contents links to
    ];
  },
});
/** Which Word run a piece of text came from: its properties the editor doesn't show (spacing, language, effects…) are kept. */
export const WordRun = Mark.create({
  name: "wrun",
  inclusive: true,
  // k: the source run whose rPr is the template; x / xm: an rPr given back by a rejected format change (its XML, and
  // the marks it means), which then stands in for the source run's (track.ts decide)
  addAttributes() {
    return {
      k: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute("data-wr"), renderHTML: (a: Record<string, any>) => (a.k ? { "data-wr": a.k } : {}) },
      x: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute("data-wx"), renderHTML: (a: Record<string, any>) => (a.x ? { "data-wx": a.x } : {}) },
      xm: { default: null, parseHTML: (el: HTMLElement) => { try { return JSON.parse(el.getAttribute("data-wxm") ?? "null"); } catch { return null; } }, renderHTML: (a: Record<string, any>) => (a.xm ? { "data-wxm": JSON.stringify(a.xm) } : {}) },
    };
  },
  parseHTML() { return [{ tag: "span[data-wr]" }]; },
  renderHTML({ HTMLAttributes }) { return ["span", HTMLAttributes, 0]; },
});
/** The text a comment is on (docx-comments.ts). Several can overlap; typing next to one doesn't extend it; a paste
 *  never brings one along (the thread stays where it was). */
export const CommentMark = Mark.create({
  name: "comment",
  excludes: "", inclusive: false, spanning: true,
  addAttributes() { return { id: { default: null, parseHTML: () => null, renderHTML: (a: Record<string, any>) => ({ "data-comment": a.id }) } }; },
  parseHTML() { return []; },
  renderHTML({ HTMLAttributes }) { return ["span", { ...HTMLAttributes, class: "doc-comment" }, 0]; },
  // a comment marks a range, as Word's two markers do: whatever lands inside it (a field, a note's number, a picture
  // put in) is in the comment, so the editor never holds a gap the saved file can't
  addProseMirrorPlugins() {
    return [new Plugin({ key: new PluginKey("docCommentRanges"), appendTransaction(trs, _, state) {
      if (!trs.some((t) => t.docChanged)) return null;
      const span = new Map<string, { from: number; to: number; mark: PmMark }>();
      state.doc.descendants((n, pos) => {
        if (!n.isInline) return true;
        for (const m of n.marks) if (m.type.name === "comment") { const s = span.get(m.attrs.id); if (s) s.to = pos + n.nodeSize; else span.set(m.attrs.id, { from: pos, to: pos + n.nodeSize, mark: m }); }
        return false;
      });
      const tr = state.tr;
      for (const { from, to, mark } of span.values()) {
        let gap = false;
        state.doc.nodesBetween(from, to, (n, pos, parent) => { if (n.isInline && n.type.name !== "islandMark" && !mark.isInSet(n.marks) && parent?.type.allowsMarkType(mark.type) && pos >= from) gap = true; return !gap; });
        if (gap) { tr.addMark(from, to, mark); tr.doc.nodesBetween(from, to, (n, pos) => { if (n.type.name === "islandMark" && mark.isInSet(n.marks)) tr.removeMark(pos, pos + 1, mark); return !n.isInline; }); }
      }
      return tr.docChanged ? tr : null;
    } })];
  },
});
// ── Tracked changes (track.ts): an insertion, a deletion and a format change are marks; a paragraph mark inserted /
// deleted and a paragraph's own change are attributes. Rendered with the author's colour; the view (all markup,
// simple, no markup, original) is a class on the sheet. ──
const revAttrs = (extra: Record<string, any> = {}) => ({ id: { default: null }, author: { default: null }, date: { default: null }, ...extra });
const revTitle = (verb: string, a: Record<string, any>) => `${verb} by ${a.author || "someone"}${a.date ? `, ${String(a.date).slice(0, 10)}` : ""}`;
export const Insertion = Mark.create({
  name: "insertion", inclusive: false, excludes: "insertion",
  addAttributes() { return revAttrs({ move: { default: null } }); },
  parseHTML() { return []; },
  renderHTML({ mark }) { return ["ins", { class: `doc-ins${mark.attrs.move ? " moved" : ""}`, style: `--rev:${authorColor(String(mark.attrs.author ?? ""))}`, title: revTitle(mark.attrs.move ? "Moved here" : "Inserted", mark.attrs) }, 0]; },
});
export const Deletion = Mark.create({
  name: "deletion", inclusive: false, excludes: "deletion",
  addAttributes() { return revAttrs({ move: { default: null } }); },
  parseHTML() { return []; },
  renderHTML({ mark }) { return ["del", { class: `doc-del${mark.attrs.move ? " moved" : ""}`, style: `--rev:${authorColor(String(mark.attrs.author ?? ""))}`, title: revTitle(mark.attrs.move ? "Moved away" : "Deleted", mark.attrs) }, 0]; },
});
export const FormatChange = Mark.create({
  name: "formatChange", inclusive: false,
  addAttributes() { return revAttrs({ xml: { default: null }, before: { default: null } }); },
  parseHTML() { return []; },
  renderHTML({ mark }) { return ["span", { class: "doc-fmt", style: `--rev:${authorColor(String(mark.attrs.author ?? ""))}`, title: revTitle("Formatted", mark.attrs) }, 0]; },
});
const paraRev = (name: string, data: string) => ({
  default: null, keepOnSplit: false,
  parseHTML: () => null,
  renderHTML: (a: Record<string, any>) => (a[name] ? { [data]: String(a[name].author ?? ""), style: `--rev:${authorColor(String(a[name].author ?? ""))}` } : {}),
});
export const ParaRevisions = Extension.create({
  name: "paraRevisions",
  addGlobalAttributes() {
    // ppr: a paragraph's whole earlier pPr, given back by a rejected Word paragraph change (track.ts decide, docx-write.ts)
    // pMark: the paragraph mark's own formatting changed (Word's rPrChange in the mark's rPr: what it was, what it is);
    // markRpr: the mark's formatting once that change is decided. rRev: a table row inserted or deleted (§17.13.5.17, .14)
    return [
      { types: ["paragraph", "heading"], attributes: { pIns: paraRev("pIns", "data-pins"), pDel: paraRev("pDel", "data-pdel"), pChange: paraRev("pChange", "data-pchange"), pMark: paraRev("pMark", "data-pmark"), pSect: paraRev("pSect", "data-psect"), ppr: { default: null, keepOnSplit: false, rendered: false }, markRpr: { default: null, keepOnSplit: false, rendered: false }, sectPr: { default: null, keepOnSplit: false, rendered: false } } },
      { types: ["tableRow"], attributes: { rRev: { default: null, keepOnSplit: false, parseHTML: () => null, renderHTML: (a: Record<string, any>) => (a.rRev ? { "data-rrev": String(a.rRev.kind ?? ""), style: `--rev:${authorColor(String(a.rRev.author ?? ""))}` } : {}) } } },
    ];
  },
});
/** What a paragraph's mark carries (§17.3.1.29 the mark's rPr with its revision, §17.6.18 a section break): split a
 *  paragraph (Enter, a paste, a helper's new paragraphs) and its mark ends the last part, so these go with that part;
 *  the first part ends in a new, plain mark (Track changes then records it as inserted: track.ts). ProseMirror copies
 *  them to both parts in the middle of a paragraph and keeps them on the first at its end; this puts them right, before
 *  Track changes looks (a higher priority: its plugin runs first). */
const MARK_KEYS = MARK_ATTRS;
export const MarkFollowsSplit = Extension.create({
  name: "markFollowsSplit",
  priority: 150,
  addProseMirrorPlugins() {
    return [new Plugin({ key: new PluginKey("docMarkFollowsSplit"), appendTransaction(trs, _, state) {
      const root = trs.find((t) => !t.getMeta("appendedTransaction"));
      if (!root?.docChanged || root.getMeta("history$") || root.getMeta(MARKS_PLACED)) return null;
      const later = new Mapping();
      for (const t of trs.slice(trs.indexOf(root) + 1)) later.appendMapping(t.mapping);
      const tr = state.tr, pasted = !!root.getMeta("paste") || root.getMeta("uiEvent") === "drop";
      const keys = (n: PmNode | null | undefined) => Object.fromEntries(MARK_KEYS.map((k) => [k, n?.attrs[k] ?? null]));
      root.steps.forEach((step, i) => {
        // a paragraph made another kind (a heading a paragraph, as a list put on it does first): it's the same paragraph,
        // its key and its mark (with what that carries) and its paragraph change with it, which the new kind's defaults
        // would drop
        if (step instanceof ReplaceAroundStep) {
          const { from, to, gapFrom, gapTo, insert, slice } = step as unknown as { from: number; to: number; gapFrom: number; gapTo: number; insert: number; slice: Slice };
          if (gapFrom !== from + 1 || gapTo !== to - 1 || insert !== 1 || slice.content.childCount !== 1) return;
          const was = root.docs[i].nodeAt(from), now = slice.content.firstChild!;
          if (!was?.isTextblock || !now.isTextblock || was.type === now.type || !("pIns" in now.attrs)) return;
          const keep = ["wid", ...MARK_KEYS, "pChange", "ppr"].filter((k) => k in now.attrs && was.attrs[k] != null && now.attrs[k] == null);
          if (!keep.length || ["wid", ...MARK_KEYS, "pChange", "ppr"].some((k) => k in now.attrs && now.attrs[k] != null)) return;
          const at = tr.mapping.map(later.map(root.mapping.slice(i + 1).map(from, 1), 1), 1), n = tr.doc.nodeAt(at);
          if (n?.isTextblock && n.type === now.type) tr.setNodeMarkup(at, undefined, { ...n.attrs, ...Object.fromEntries(keep.map((k) => [k, was.attrs[k]])) });
          return;
        }
        if (!(step instanceof ReplaceStep)) return;
        const { from, to, slice } = step as unknown as { from: number; to: number; slice: Slice };
        const d = slice.openStart, rest = root.mapping.slice(i + 1), map = (p: number, assoc: number) => tr.mapping.map(later.map(rest.map(p, assoc), assoc), assoc);
        const said = root.getMeta(PASTE_MARK) as Record<string, unknown> | null | undefined, whole = pasted && !!said;
        // (a paste's last part is the paragraph pasted into, its key with it)
        const props: readonly string[] = whole ? [...MARK_KEYS, ...PARA_KEYS, "pChange", "ppr"] : MARK_KEYS;
        const key = (x: Record<string, unknown>) => (whole && typeof x.wid === "string" ? { wid: x.wid } : {});
        const pick = (x: Record<string, unknown> | null | undefined) => Object.fromEntries(props.map((k) => [k, x?.[k] ?? null]));
        // whole paragraphs put in before a paragraph's words, the last one open into it (ProseMirror places a paste at a
        // paragraph's start so): that paragraph's mark is still the one it had, which ProseMirror gave the last pasted
        // paragraph's place to; it ends the last part again (with its properties and paragraph change, for a paste)
        if (!d && slice.openEnd > 0 && slice.content.childCount >= 1) {
          const $t = root.docs[i].resolve(to), orig = $t.parent, $b = tr.doc.resolve(map(from + slice.size, 1)), b = $b.parent;
          if (!orig.isTextblock || !b.isTextblock || !("pIns" in orig.attrs) || !("pIns" in b.attrs)) return;
          const t = whole && orig.type !== b.type && $b.node(-1).canReplaceWith($b.index(-1), $b.index(-1) + 1, orig.type) ? orig.type : undefined;
          tr.setNodeMarkup($b.before(), t, { ...b.attrs, ...pick(orig.attrs), ...key(orig.attrs), ...((t ?? b.type).name === "heading" ? { level: whole ? orig.attrs.level : b.attrs.level } : {}) });
          return;
        }
        if (!d || slice.openEnd !== d || slice.content.childCount < 2) return;
        const $a = tr.doc.resolve(map(from, -1)), $b = tr.doc.resolve(map(from + slice.size, 1));
        const a = $a.parent, b = $b.parent;
        if (!a.isTextblock || !b.isTextblock || a === b || !("pIns" in a.attrs) || !("pIns" in b.attrs)) return;
        // a paste: the first part ends in the pasted first paragraph's mark, the last in the mark the paragraph had
        // (put in over words from one paragraph into another: the first's mark went with them, the last's is the one
        // that's left, its own revision with it, and ends the last part)
        const $f = root.docs[i].resolve(from), $t = root.docs[i].resolve(to), across = $f.parent !== $t.parent && $t.parent.isTextblock;
        // (a paste: the paragraph's properties and its paragraph change live in its mark too, so they end the last
        // part with it, and the first part has the pasted first paragraph's, as Word makes them)
        const orig = across ? $t.parent : a, move: Record<string, unknown> = { ...pick(orig.attrs), ...key(orig.attrs) }, lead = whole ? pick(said) : pick(null);
        if (!across && !whole && MARK_KEYS.every((k) => move[k] === null && lead[k] === null)) return;
        const typed = (t: unknown) => (t === "heading" || t === "paragraph" ? state.schema.nodes[t] : undefined);
        const bType = whole ? orig.type : undefined, aType = whole ? typed(said!.type) ?? a.type : undefined;
        const fits = (pos: number, t: typeof bType) => { if (!t) return undefined; const $x = tr.doc.resolve(pos); return $x.parent.canReplaceWith($x.index(), $x.index() + 1, t) ? t : undefined; };
        tr.setNodeMarkup($b.before(), fits($b.before(), bType), { ...b.attrs, ...move, ...(bType?.name === "heading" ? { level: orig.attrs.level } : {}) });
        tr.setNodeMarkup($a.before(), fits($a.before(), aType), { ...a.attrs, ...lead, ...(aType?.name === "heading" ? { level: said!.level ?? 1 } : {}) });
      });
      return tr.docChanged ? tr : null;
    } })];
  },
});
/** Change bars: a line in the left margin beside every paragraph with a tracked change in it. */
const barsKey = new PluginKey("docChangeBars");
const bars = (doc: PmNode) => {
  const out: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let changed = !!(node.attrs.pIns || node.attrs.pDel || node.attrs.pChange || node.attrs.pMark || node.attrs.pSect);
    if (!changed) node.descendants((n) => { if (n.marks.some(isRev)) changed = true; return !changed; });
    if (changed) out.push(Decoration.node(pos, pos + node.nodeSize, { class: "doc-changed" }));
    return false;
  });
  return DecorationSet.create(doc, out);
};
export const Tracking = Extension.create<TrackOptions>({
  name: "docTracking",
  addOptions() { return { author: () => "", on: () => false }; },
  addProseMirrorPlugins() {
    return [
      trackPlugin(this.options),
      new Plugin({ key: barsKey, state: { init: (_, st) => bars(st.doc), apply: (tr, old) => (tr.docChanged ? bars(tr.doc) : old) }, props: { decorations(st) { return barsKey.getState(st); } } }),
    ];
  },
});

// ── Footnotes and endnotes (notes.ts): the reference is an atom in the text; its number comes from its place among
// the others (a decoration), in the format the document sets. Its words are edited in the notes under the text. ──
export type NoteOptions = { pr: () => NotePr };
const notesKey = new PluginKey<DecorationSet>("docNoteNumbers");
export const NoteRef = Node.create<NoteOptions>({
  name: "noteRef",
  inline: true, group: "inline", atom: true, selectable: true, draggable: false,
  addOptions() { return { pr: () => NOTE_DEFAULTS }; },
  addAttributes() { return { nid: { default: null, rendered: false }, kind: { default: "footnote", rendered: false }, id: { default: null, rendered: false }, wid: { default: null, rendered: false } }; },
  parseHTML() { return []; }, // a pasted reference would be a second reference to one note: not brought along
  renderHTML({ node }) { return ["sup", { class: `doc-noteref ${node.attrs.kind}`, "data-nid": node.attrs.nid ?? "", contenteditable: "false", title: node.attrs.kind === "endnote" ? "Endnote" : "Footnote" }]; },
  addProseMirrorPlugins() {
    const pr = this.options.pr;
    const deco = (doc: PmNode) => {
      const p = pr(), count = { footnote: 0, endnote: 0 }, out: Decoration[] = [];
      doc.descendants((n, pos) => {
        if (n.type.name !== "noteRef") return true;
        const k = n.attrs.kind === "endnote" ? "endnote" : "footnote";
        out.push(Decoration.node(pos, pos + n.nodeSize, { "data-n": noteLabel(p[k].start + count[k]++, p[k].fmt) }));
        return false;
      });
      return DecorationSet.create(doc, out);
    };
    return [new Plugin({ key: notesKey, state: { init: (_, st) => deco(st.doc), apply: (tr, old) => (tr.docChanged ? deco(tr.doc) : old) }, props: { decorations(st) { return notesKey.getState(st); } } })];
  },
});

// ── A table of contents (toc.ts): its entries as Word last laid them out, with Update to rebuild them from the
// headings; until it's updated it's written back exactly as it was. ──
export const TocNode = Node.create<{ onUpdate: (pos: number) => void }>({
  name: "toc",
  group: "block", atom: true, selectable: true, draggable: false,
  addOptions() { return { onUpdate: () => {} }; },
  // levels / titles: its paragraph styles (toc.ts tocEntriesOf); xml: its own XML once a change in it is decided;
  // ins: put in while Track changes was on (Word tracks the field's words and paragraph marks as inserted)
  addAttributes() { return { id: { default: null, rendered: false }, instr: { default: null, rendered: false }, entries: { default: [], rendered: false }, title: { default: null, rendered: false }, changed: { default: null, rendered: false }, tail: { default: null, rendered: false }, levels: { default: null, rendered: false }, titles: { default: null, rendered: false }, xml: { default: null, rendered: false }, ins: { default: null, rendered: false } }; },
  parseHTML() { return []; },
  renderHTML() { return ["div", { class: "doc-toc" }]; },
  addNodeView() {
    return ({ node, getPos }) => {
      const dom = document.createElement("div");
      dom.className = "doc-toc";
      dom.contentEditable = "false";
      if (node.attrs.ins) { dom.dataset.ins = "1"; dom.style.setProperty("--rev", authorColor(String(node.attrs.ins.author ?? ""))); dom.title = `Inserted by ${node.attrs.ins.author || "someone"}`; }
      const head = document.createElement("div");
      head.className = "doc-toc-head";
      const name = document.createElement("span");
      name.textContent = node.attrs.title || "Table of contents";
      const btn = document.createElement("button");
      btn.className = "doc-toc-update";
      btn.textContent = "Update";
      btn.title = "Rebuild it from the headings, with the page numbers as the PDF lays them out";
      btn.addEventListener("mousedown", (e) => { e.preventDefault(); const pos = typeof getPos === "function" ? getPos() : undefined; if (typeof pos === "number") this.options.onUpdate(pos); });
      head.append(name, btn);
      dom.append(head);
      const entries = (node.attrs.entries ?? []) as { level: number; text: string; page: string }[];
      if (!entries.length) { const e = document.createElement("div"); e.className = "doc-toc-empty"; e.textContent = "No headings yet: use Heading 1–3, then Update."; dom.append(e); }
      for (const e of entries) {
        const row = document.createElement("div");
        row.className = "doc-toc-entry";
        row.style.paddingLeft = `${(Math.max(1, e.level) - 1) * 12}pt`; // Word's "toc N": 12 pt further in per level
        const t = document.createElement("span"); t.textContent = e.text;
        const dots = document.createElement("span"); dots.className = e.page ? "doc-toc-dots" : "doc-toc-gap"; // no page, no leader (\n)
        const pg = document.createElement("span"); pg.textContent = e.page;
        row.append(t, dots, pg);
        dom.append(row);
      }
      return { dom };
    };
  },
});

// ── Islands: what the editor shows but doesn't edit (a text box, a chart, a field, an equation, a tracked change…).
// Its XML stays in the document's source and is written back as it was; deleting the island deletes it. ──
const islandAttrs = () => {
  const one = (k: string, name = k) => ({ default: null, parseHTML: (el: HTMLElement) => el.getAttribute(`data-${k}`), renderHTML: (a: Record<string, any>) => (a[name] ? { [`data-${k}`]: String(a[name]) } : {}) });
  // edit: a text box's new lines (textbox.ts); xml: an island made here (a cross-reference), its own XML. Both ride on
  // the element too, so cutting and pasting one inside the document keeps it whole.
  const lines = { default: null, parseHTML: (el: HTMLElement) => { try { const v = JSON.parse(el.getAttribute("data-edit") ?? "null"); return Array.isArray(v) ? v.map(String) : null; } catch { return null; } }, renderHTML: (a: Record<string, any>) => (Array.isArray(a.edit) ? { "data-edit": JSON.stringify(a.edit) } : {}) };
  return { id: one("island", "id"), kind: one("kind"), label: one("label"), text: one("text"), img: { default: null, rendered: false }, title: { default: null, rendered: false }, edit: lines, xml: one("xml") };
};
const chip = (a: Record<string, any>): any[] => {
  const say = a.text ? `${a.label}: ${a.text}` : a.label;
  if (a.img) return ["img", { src: a.img, alt: say, class: "doc-isl-img" }];
  return ["span", { class: "doc-isl-label" }, say];
};
export const Island = Node.create({
  name: "island",
  inline: true, group: "inline", atom: true, selectable: true, draggable: false,
  addAttributes: islandAttrs,
  addProseMirrorPlugins() { return [plainIslands()]; },
  parseHTML() { return [{ tag: "span[data-island]" }]; },
  renderHTML({ node, HTMLAttributes }) {
    const a = node.attrs, tip = [a.label, a.title].filter(Boolean).join(": ") + (a.kind === "textbox" ? " (double-click to edit its words)" : "");
    const base = { ...HTMLAttributes, contenteditable: "false", class: `doc-isl doc-isl-${a.kind ?? "other"}`, title: tip };
    switch (a.kind) {
      case "note": return ["span", base, ["sup", {}, a.text ?? "*"]];
      case "field": case "symbol": case "ins": case "del": case "link": return ["span", base, a.text || a.label || ""];
      case "equation": return ["span", base, a.text || "Equation"];
      // (a page break: a bar across the column, the words before it above, the words after it below)
      case "break": return ["span", base, ["span", {}, a.label || "Page break"]];
      default: return ["span", base, chip(a)];
    }
  },
});
/** A kept piece's look is its own Word XML (a text box's, a field's, a marker's), which the save writes as it is: so
 *  bold, a colour or a font put on one in the editor would show here and be gone from the file. Formatting is taken off
 *  a kept piece as soon as an edit puts it there; what stays is what the file can say about it: that it's inserted,
 *  deleted, or in a comment. (ProseMirror lets a paragraph's marks reach any inline node in it, so this is a plugin.) */
const KEPT_MARKS = new Set(["insertion", "deletion", "comment"]);
function plainIslands() {
  return new Plugin({
    key: new PluginKey("docPlainIslands"),
    appendTransaction(trs, _, state) {
      if (!trs.some((t) => t.docChanged)) return null;
      const tr = state.tr;
      state.doc.descendants((n, pos) => {
        // (a zero-width marker holds no comment either: the words round it do; a line break no look of its own, as the
        // importer reads one)
        if (n.type.name === "island" || n.type.name === "islandMark" || n.type.name === "hardBreak") for (const m of n.marks) if (!KEPT_MARKS.has(m.type.name) || (m.type.name === "comment" && n.type.name === "islandMark")) tr.removeMark(pos, pos + n.nodeSize, m);
        return !n.isTextblock || n.childCount > 0;
      });
      return tr.docChanged ? tr : null;
    },
  });
}
/** Zero-width marks (a bookmark, a comment's range, a field's code): kept in place, never shown, never in the way. */
export const IslandMark = Node.create({
  name: "islandMark",
  inline: true, group: "inline", atom: true, selectable: false, draggable: false,
  addAttributes: islandAttrs,
  parseHTML() { return [{ tag: "span[data-island-mark]" }]; },
  renderHTML({ node }) { return ["span", { "data-island-mark": node.attrs.id ?? "", "data-island": node.attrs.id ?? "", ...(node.attrs.xml ? { "data-xml": node.attrs.xml } : {}), contenteditable: "false", class: "doc-isl-mark" }]; },
});
export const IslandBlock = Node.create({
  name: "islandBlock",
  group: "block", atom: true, selectable: true, draggable: false,
  addAttributes: islandAttrs,
  parseHTML() { return [{ tag: "div[data-island]" }]; },
  renderHTML({ node, HTMLAttributes }) {
    const a = node.attrs;
    return ["div", { ...HTMLAttributes, contenteditable: "false", class: `doc-isl-block doc-isl-${a.kind ?? "other"}` },
      ["div", { class: "doc-isl-block-label" }, `${a.label ?? "Kept from Word"} · kept as it is`],
      ["div", { class: "doc-isl-block-text" }, a.text ?? ""]];
  },
});

/** A pasted slice without islands from another document (their XML lives in that file's package, not this one's). */
/** The XML of a piece that's Word's generic run, the same in any document: a page or column break, a symbol in its font
 *  (its run, which it carries); null for anything else. */
export function genericXml(n: PmNode): string | null {
  if (n.attrs.kind === "break") return n.attrs.label === "Column break" ? '<w:r><w:br w:type="column"/></w:r>' : n.attrs.label === "Page break" ? PAGE_BREAK_XML : null;
  if (n.attrs.kind === "symbol" && typeof n.attrs.xml === "string" && /^<w:r\b[^>]*>(?:<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>)?<w:sym\b(?=[^>]*\bw:font=)(?=[^>]*\bw:char=)[^>]*\/><\/w:r>$/.test(n.attrs.xml)) return n.attrs.xml;
  return null;
}
export function stripForeign(slice: Slice, tag: string, present: Set<string> = new Set()): Slice {
  const own = (id: unknown) => typeof id === "string" && !!tag && id.startsWith(`${tag}:`);
  const keep = (f: Fragment): Fragment => {
    const out: PmNode[] = [];
    f.forEach((n) => {
      // this file's own, once: cut and pasted it moves; copied, a second copy of the same Word XML (the same drawing,
      // bookmark or comment marker twice) is left out. One made here that carries its own XML (a cross-reference) is
      // copied as a new one.
      // (a piece that's Word's generic run, nothing of the file it came from in it: a page or column break, a symbol in
      // its font, carried by its own XML, goes in from any document, as a new piece)
      const generic = n.type.name === "island" && !own(n.attrs.id) ? genericXml(n) : null;
      if (generic) { out.push(n.type.create({ ...n.attrs, id: `g:${Math.random().toString(36).slice(2, 10)}`, xml: generic }, null, n.marks)); return; }
      if ((n.type.name === "island" || n.type.name === "islandMark" || n.type.name === "islandBlock") && (!own(n.attrs.id) || (present.has(n.attrs.id) && !(n.type.name === "island" && n.attrs.xml)))) return;
      if (n.type.name === "island" && n.attrs.xml && present.has(n.attrs.id)) { out.push(n.type.create({ ...n.attrs, id: `${n.attrs.id}~${Math.random().toString(36).slice(2, 7)}` }, null, n.marks)); return; }
      out.push(n.isLeaf ? n : n.copy(keep(n.content)));
    });
    return Fragment.fromArray(out);
  };
  return narrowed(new Slice(keep(slice.content), slice.openStart, slice.openEnd));
}

/** The kept pieces' ids in a document (what a paste mustn't repeat). */
export function islandIds(doc: PmNode): Set<string> {
  const out = new Set<string>();
  doc.descendants((n) => { if (n.type.name.startsWith("island") && typeof n.attrs.id === "string") out.add(n.attrs.id); return true; });
  return out;
}

/** A bookmark keeps its two markers through any edit that leaves either (marker.ts); `islands`: the document's kept
 *  XML. Its plugin runs after Track changes' (a lower priority: tiptap orders plugins by it), so it sees an edit as
 *  recorded: a tracked deletion keeps its markers, struck through, and there's nothing to put back. */
export const KeepBookmarks = Extension.create<{ islands: () => Record<string, string> }>({
  name: "keepBookmarks",
  priority: 50,
  addOptions() { return { islands: () => ({}) }; },
  addProseMirrorPlugins() { return [keepBookmarks(this.options.islands)]; },
});

/** Where a transaction (and those appended to it so far) changed the document, as ranges of the document now: what a
 *  normalising rule may touch. Whatever lies outside is written back exactly as the file had it. */
export function touched(trs: readonly Transaction[]): [number, number][] {
  const out: [number, number][] = [];
  const maps = trs.flatMap((t) => t.mapping.maps);
  maps.forEach((m, i) => m.forEach((_a, _b, from, to) => {
    let x = from, y = to;
    for (const later of maps.slice(i + 1)) { x = later.map(x, -1); y = later.map(y, 1); }
    out.push([x, y]);
  }));
  return out;
}
const hit = (ranges: [number, number][], from: number, to: number) => ranges.some(([a, b]) => a <= to && b >= from);
/** A table cell ends with a paragraph, as Word's must (§17.4.66): one an edit leaves ending in a table, a table of
 *  contents or something kept whole gets an empty paragraph after it, the one the save would write and the file would
 *  open with. A heading, a list, a quote or code ends a cell as it is (each is paragraphs in Word), and a cell the
 *  edit didn't touch is left as the file had it. */
const CELL_ENDS_NEED = new Set(["table", "islandBlock", "toc"]);
const CellEnds = Extension.create({
  name: "cellEnds",
  addProseMirrorPlugins() {
    return [new Plugin({ key: new PluginKey("docCellEnds"), appendTransaction(trs, _, state) {
      if (!trs.some((t) => t.docChanged)) return null;
      const ranges = touched(trs);
      const tr = state.tr, para = state.schema.nodes.paragraph, ends: number[] = [];
      state.doc.descendants((n, pos) => {
        if (n.type.name === "tableCell" || n.type.name === "tableHeader") { if (n.lastChild && CELL_ENDS_NEED.has(n.lastChild.type.name) && hit(ranges, pos, pos + n.nodeSize)) ends.push(pos + n.nodeSize - 1); }
        return n.isBlock && !n.isTextblock;
      });
      // (last first: a cell's end comes after the ends of the cells inside it, which are visited after it)
      for (const at of ends.sort((a, b) => b - a)) tr.insert(at, para.create());
      return tr.docChanged ? tr : null;
    } })];
  },
});

/** A selection across a table's edge takes whole rows, as Word's does (rows.ts RowsSelection): an ordinary selection
 *  from words outside a table into its cells, or out of them, is made that, and typing over it goes through it too. */
export const RowsSelect = Extension.create({
  name: "rowsSelect",
  addProseMirrorPlugins() {
    let view: EditorView | null = null;
    const key = new PluginKey("docRowsSelect");
    return [new Plugin({
      key,
      view: (v) => { view = v; return { destroy: () => { view = null; } }; },
      appendTransaction(trs, _old, state) {
        const sel = state.selection;
        if (!trs.some((t) => t.selectionSet || t.docChanged) || !(sel instanceof TextSelectionClass) || sel.empty || sel instanceof RowsSelection) return null;
        const made = rowsOrText(sel.$anchor, sel.$head, () => (view ? trackAuthor(view.state) : trackAuthor(state)));
        return made instanceof RowsSelection ? state.tr.setSelection(made) : null;
      },
      props: {
        handleTextInput(v, from, to, text) {
          const sel = v.state.selection;
          if (!(sel instanceof RowsSelection) || from !== sel.anchor && from !== sel.head && from !== sel.from) return false;
          v.dispatch(v.state.tr.replaceSelectionWith(v.state.schema.text(text, v.state.storedMarks ?? sel.$from.marks()), false));
          return true;
        },
        decorations(state) {
          const rows = rowsDecorations(state);
          return rows.length ? DecorationSet.create(state.doc, rows.map((r) => Decoration.node(r.from, r.to, { class: "doc-rows-sel" }))) : null;
        },
      },
    })];
  },
});

/** Two lists side by side that the file opens as one list (docx-import.ts nest) are one list: bullets side by side,
 *  numbered ones of the same numbering (docx-write.ts numFor: Word numbers them on from each other), and any two inside
 *  a list item. A deletion between them, or a paste after one, leaves them so. */
const ITEM_OWN = ["indentLeft", "indentFirst", "lineHeight", "spaceBefore", "spaceAfter"] as const;
/** A table cell's paragraph lined up under a list's level (no first-line indent): it keeps that indent (docx-import.ts nest). */
const cellLined = (n: PmNode) => n.type.name === "paragraph" && n.attrs.indentFirst == null && linedLevel(n.attrs.indentLeft) !== undefined;
const OneList = Extension.create({
  name: "oneList",
  addProseMirrorPlugins() {
    return [new Plugin({ key: new PluginKey("docOneList"), appendTransaction(trs, _, state) {
      if (!trs.some((t) => t.docChanged)) return null;
      // (each rule's result can be another's case, a fold then a join: repeated until the lists are as the file opens
      // them, since a plugin never sees what it appended itself)
      const tr = state.tr;
      for (let round = 0; round < 64 && oneListPass(tr); round++) { /* again */ }
      return tr.docChanged ? tr : null;
    } })];
  },
});
/** One pass of the rules (OneList): what it changes goes into `tr`; whether it changed anything. */
function oneListPass(tr: Transaction): boolean {
      const doc = tr.doc, steps = tr.steps.length;
      const joins: number[] = [];
      const isList = (n: PmNode | null | undefined) => !!n && (n.type.name === "bulletList" || n.type.name === "orderedList");
      // (one numbering: the same kind and numId, or a list made here with none yet, which takes its neighbour's; two
      // numberings are two lists, at any level and of either kind, as Word numbers them)
      const one = (a: PmNode, b: PmNode, _nested: boolean) => a.type === b.type && !(b.attrs.start > 1) && (!a.attrs.numId || !b.attrs.numId || a.attrs.numId === b.attrs.numId);
      // (and an item holding only a deeper list after another item is that item's: Word's deeper paragraphs after a
      // numbered one belong to it, as the file opens; only a list's first item stands for a level Word skips)
      const look = (n: PmNode, start: number) => { let prev: PmNode | null = null; n.forEach((c, off) => { if ((isList(prev) && isList(c) && one(prev!, c, n.type.name === "listItem")) || (isList(n) && prev && isList(c.firstChild))) joins.push(start + off); prev = c; }); };
      look(doc, 0);
      // a list standing for a level Word skips (its first item starts with a deeper list, not a paragraph) is the kind
      // the file opens it as: the list round it's, or at the top the first list with words of its own
      const skips: { pos: number; type: PmNode["type"]; numId: unknown }[] = [], lined: number[] = [];
      // (a list whose first item starts with the list inside it: the importer makes it for the level Word skips, the
      // kind of the list round it, or at the top the kind of the first paragraph with words: docx-import.ts nest)
      const skipFirst = (l: PmNode) => isList(l) && isList(l.firstChild?.firstChild), kindAt = new Map<number, PmNode["type"]>();
      const words = (l: PmNode): PmNode | null => { let n: PmNode | null = l; while (n && isList(n) && !n.firstChild?.firstChild?.isTextblock) n = n.firstChild?.firstChild ?? null; return isList(n) ? n : null; };
      doc.descendants((n, pos, parent) => {
        // (a list item's paragraphs are lined up by its numbering, as Word lines up a paragraph a list is put on, and
        // spaced as list items are: an indent or spacing of their own goes, as the file opens them: docx-import.ts
        // paraAttrs keeps only an item's alignment)
        // (a table cell's paragraphs too: the importer keeps only a cell paragraph's alignment)
        // (one lined up under a list's level, with no first-line indent, keeps that indent in a cell: the importer keeps it,
        // and a list put back before it makes it that list's next paragraph)
        if (n.isTextblock) { if ((parent?.type.name === "listItem" || (/^table(Cell|Header)$/.test(parent?.type.name ?? "") && n.type.name === "paragraph")) && ITEM_OWN.some((k) => n.attrs[k] != null && !(k === "indentLeft" && parent?.type.name !== "listItem" && cellLined(n)))) lined.push(pos); return false; }
        // (a list put in an item of a list of its kind, as a Tab in Word does it: that list's numbering, a level down)
        if (isList(n) && !n.attrs.numId && parent?.type.name === "listItem") { const up = doc.resolve(pos).node(-1); if (up.type === n.type && up.attrs.numId) skips.push({ pos, type: n.type, numId: up.attrs.numId }); }
        look(n, pos + 1);
        if (skipFirst(n)) {
          // (the list round it as it's made now: one standing for a skipped level too takes its kind first)
          const $l = doc.resolve(pos), above = parent?.type.name === "listItem" ? $l.node(-1) : null, deep = words(n);
          const type = above && isList(above) ? kindAt.get($l.before($l.depth - 1)) ?? above.type : deep?.type;
          if (type) kindAt.set(pos, type);
          if (type && (type !== n.type || (deep && deep.attrs.numId !== n.attrs.numId))) skips.push({ pos, type, numId: deep?.attrs.numId ?? n.attrs.numId });
        }
        return true;
      });
      // a list whose first item holds only a deeper list, right after another list: those deeper paragraphs are the
      // other list's last item's (the file opens them so: docx-import.ts nest)
      let fold: { prev: number; prevNode: PmNode; at: number; node: PmNode } | null = null;
      const seek = (n: PmNode, start: number) => { let prev: { pos: number; node: PmNode } | null = null; n.forEach((c, off) => { if (!fold && prev && isList(prev.node) && isList(c) && isList(c.firstChild?.firstChild) && c.firstChild!.content.content.every(isList)) fold = { prev: prev.pos, prevNode: prev.node, at: start + off, node: c }; prev = { pos: start + off, node: c }; }); };
      seek(doc, 0);
      doc.descendants((n, pos) => { if (n.isTextblock || fold) return false; seek(n, pos + 1); return true; });
      // lists side by side in a story are one run of numbered paragraphs in the file: held as the importer nests them
      // (a level-0 item of another numbering a list of its own, a deeper one going on in the list above it)
      let run: { from: number; blocks: PmNode[]; nodes: PmNode[] } | null = null;
      const runs = (box: PmNode, start: number) => {
        let i = 0;
        const kids = box.content.content;
        let pos = start;
        while (i < kids.length && !run) {
          if (!isList(kids[i])) { pos += kids[i].nodeSize; i++; continue; }
          let j = i, end = pos;
          while (j < kids.length && isList(kids[j])) { end += kids[j].nodeSize; j++; }
          // (one list too, when it starts with an item standing for a level Word skips: the items after it in another
          // numbering are a list of their own)
          if (j - i >= 2 || skipFirst(kids[i])) {
            const blocks = kids.slice(i, j), made = listsAsRead(doc.type.schema, blocks, pos);
            if (made && (made.nodes.length !== blocks.length || made.nodes.some((n, k) => !n.eq(blocks[k])))) run = { from: pos, blocks, nodes: made.nodes };
          }
          pos = end; i = j;
        }
      };
      runs(doc, 0);
      doc.descendants((n, pos) => { if (n.isTextblock || run) return false; if (/^(tableCell|tableHeader|blockquote)$/.test(n.type.name)) runs(n, pos + 1); return true; });
      if (run) {
        const r = run as { from: number; blocks: PmNode[]; nodes: PmNode[] };
        tr.replaceWith(r.from, r.from + r.blocks.reduce((n, b) => n + b.nodeSize, 0), r.nodes);
        return true;
      }
      // a paragraph right after a list, lined up under one of its levels (its text's indent, no number, no first-line
      // indent): that level's last item's next paragraph, as the file reads it (docx-import.ts nest)
      let under: { at: number; node: PmNode; end: number } | null = null;
      const lineUp = (box: PmNode, start: number) => {
        let prev: { pos: number; node: PmNode } | null = null;
        box.forEach((c, off) => {
          const at = start + off;
          if (!under && prev && isList(prev.node) && c.type.name === "paragraph" && typeof c.attrs.indentLeft === "number" && !c.attrs.indentFirst) {
            let list: PmNode | null = prev.node, lp = prev.pos, best = -1;
            for (let lv = 0; list && isList(list) && list.lastChild; lv++) {
              const item: PmNode = list.lastChild, ip = lp + list.nodeSize - 1 - item.nodeSize;
              if (Math.abs(c.attrs.indentLeft - LIST_INDENT * (lv + 1)) < 0.5) best = ip + item.nodeSize - 1;
              const inner: PmNode | null = item.lastChild;
              lp = ip + item.nodeSize - 1 - (inner?.nodeSize ?? 0);
              list = inner && isList(inner) ? inner : null;
            }
            if (best >= 0) under = { at, node: c, end: best };
          }
          prev = { pos: at, node: c };
        });
      };
      lineUp(doc, 0);
      doc.descendants((n, pos) => { if (n.isTextblock || under) return false; if (/^(tableCell|tableHeader|blockquote)$/.test(n.type.name)) lineUp(n, pos + 1); return true; });
      if (under) {
        const u = under as { at: number; node: PmNode; end: number }, $e = tr.doc.resolve(u.end);
        if ($e.parent.canReplaceWith($e.index(), $e.index(), u.node.type)) { tr.delete(u.at, u.at + u.node.nodeSize).insert(u.end, u.node.type.create({ ...u.node.attrs, indentLeft: null }, u.node.content, u.node.marks)); return true; }
      }
      if (fold) {
        const f = fold as { prev: number; prevNode: PmNode; at: number; node: PmNode }, item = f.node.firstChild!;
        // (the item's lists go at the end of the list before's last item)
        const lastEnd = f.prev + f.prevNode.nodeSize - 2;
        if (f.node.childCount === 1) tr.delete(f.at, f.at + f.node.nodeSize); else tr.delete(f.at + 1, f.at + 1 + item.nodeSize);
        tr.insert(lastEnd, item.content);
        return true;
      }
      if (!joins.length && !skips.length && !lined.length) return false;
      for (const at of lined) { const n = tr.doc.nodeAt(at), keep = !!n && tr.doc.resolve(at).parent.type.name !== "listItem" && cellLined(n); if (n) tr.setNodeMarkup(at, undefined, { ...n.attrs, ...Object.fromEntries(ITEM_OWN.map((k) => [k, null])), ...(keep ? { indentLeft: n.attrs.indentLeft } : {}) }); }
      for (const k of skips) { const n = tr.doc.nodeAt(k.pos); if (n) tr.setNodeMarkup(k.pos, k.type, { ...n.attrs, ...("numId" in k.type.spec.attrs! ? { numId: k.numId ?? null } : {}) }); }
      for (const at of joins.reverse()) {
        if (!canJoin(tr.doc, at)) continue;
        // (the list a new one joins keeps its numbering, as Word numbers a paragraph on from the list next to it)
        const $j = tr.doc.resolve(at), a = $j.nodeBefore, b = $j.nodeAfter;
        if (a && b && isList(a) && isList(b) && !a.attrs.numId && b.attrs.numId) tr.setNodeMarkup(at - a.nodeSize, undefined, { ...a.attrs, numId: b.attrs.numId });
        tr.join(at);
      }
      return tr.steps.length > steps;
}

/** Code in a Word document is paragraphs in a code style: Word has no code blocks, only paragraphs with a style, so a
 *  paragraph in Code (or Source Code, HTML Preformatted, Plain Text) is a paragraph like any other, its pPr, runs and
 *  changes as the file has them, drawn in the code look (`codeStyle`; review round 15). Making a paragraph code is
 *  giving it the code style (a style change, tracked as one); Enter goes on in it, Tab types a tab, Shift+Enter a line
 *  break and Ctrl+Enter a page break, as in any paragraph. The editor's code block is Markdown's: in a Word document one
 *  that comes in (a web page's code pasted, ``` typed) is the code-style paragraphs it stands for, a line each. So is
 *  inline code: Word has no such mark, so in a Word document nothing makes one (DocCode), and one that comes in is the
 *  font it stands for, Courier New (review round 16). */
const codeParas = (block: PmNode, schema: import("@tiptap/pm/model").Schema): PmNode[] => block.textContent.split("\n").map((l, i) => schema.nodes.paragraph.create({ codeStyle: true, wid: i ? null : block.attrs.wid ?? null }, l ? schema.text(l) : null));
const codeFont = (schema: import("@tiptap/pm/model").Schema) => schema.marks.textStyle.create({ fontFamily: CODE_FONT });
const codeFree = (f: Fragment, schema: import("@tiptap/pm/model").Schema): Fragment => {
  const out: PmNode[] = [];
  f.forEach((n) => {
    if (n.type.spec.code && n.isTextblock) out.push(...codeParas(n, schema));
    else if (n.isText && n.marks.some((m) => m.type.spec.code)) out.push(n.mark([...n.marks.filter((m) => !m.type.spec.code && m.type !== schema.marks.textStyle), codeFont(schema)]));
    else out.push(n.isLeaf ? n : n.copy(codeFree(n.content, schema)));
  });
  return Fragment.from(out);
};
/** What a paragraph-kind command makes. */
export type ParaKindName = "p" | "h1" | "h2" | "h3" | "h4" | "quote" | "code" | "bullet" | "ordered";
export const WordCode = Extension.create<{ word: boolean }>({
  name: "wordCode",
  priority: 200, // (before Track changes' plugin and the core's keys)
  addOptions() { return { word: true }; },
  addCommands() {
    // the selection's paragraphs (and headings, made paragraphs) in the code style or not, in the transaction as it is
    // now (after whatever the same command did before: one mapping); only the paragraph's style changes, never its
    // words' own formatting, as Word applies a paragraph style (review round 17)
    const codeTo = (on: boolean) => ({ tr, dispatch }: { tr: Transaction; dispatch?: unknown }) => {
      const { from, to } = tr.selection, para = tr.doc.type.schema.nodes.paragraph, todo: { pos: number; node: PmNode }[] = [];
      tr.doc.nodesBetween(from, to, (n: PmNode, pos: number) => {
        if (n.type.name !== "paragraph" && n.type.name !== "heading") return true;
        if ((on ? !!n.attrs.codeStyle && n.type === para : !n.attrs.codeStyle)) return false;
        todo.push({ pos, node: n });
        return false;
      });
      if (!dispatch) return todo.length > 0;
      for (const { pos, node } of todo) tr.setNodeMarkup(pos, para, { ...node.attrs, codeStyle: on ? true : null }, node.marks);
      return todo.length > 0;
    };
    return {
      // (code on and off are paragraph kinds too, so they go through paraKind: out of a quote, a heading made a paragraph)
      setCodeStyle: () => ({ commands }) => commands.paraKind("code"),
      unsetCodeStyle: () => ({ commands }) => commands.paraKind("p"),
      toggleCodeStyle: () => ({ commands, editor }) => commands.paraKind(editor.isActive("paragraph", { codeStyle: true }) || editor.isActive("codeBlock") ? "p" : "code"),
      // every paragraph-kind command, in one place: the kind's own structure through the core's commands, each step
      // taken on the transaction as the one before left it (none of them cut short by another's answer), then the code
      // style exactly as the kind says (on for code, off for everything else); done when the selection is that kind
      paraKind: (kind: ParaKindName) => (props) => {
        // A kind change made by hand, never through the core's setParagraph / setNode / clearNodes, which build each
        // paragraph anew and drop what it carries (its mark's change, its section, its key: review round 19): a
        // paragraph whose kind changes is the same node with another type (setNodeMarkup, every attribute of its own
        // kept), lists and quotes are left and entered by lifting and wrapping, which move paragraphs as they are, and
        // a paragraph whose kind doesn't change isn't touched. Every paragraph the selection reaches is looked at, each
        // step on the transaction as the one before left it (a chain: a command's own `commands` read the state it began
        // with), and the code style is set as the kind says.
        // (lists too, by hand, never the core's toggleList, whose fallback is clearNodes: review round 20; and every loop
        // runs until it's done, bounded by the paragraphs it can move, never by a fixed count)
        const { tr } = props, step = (f: (c: ReturnType<typeof props.chain>) => ReturnType<typeof props.chain>) => f(props.chain()).run();
        type Block = { node: PmNode; pos: number; up: string[] };
        const blocks = () => { const out: Block[] = [], { from, to } = tr.selection; tr.doc.nodesBetween(from, to, (n, pos) => { if (!n.isTextblock) return true; const $p = tr.doc.resolve(pos + 1), up: string[] = []; for (let d = $p.depth - 1; d > 0; d--) up.push($p.node(d).type.name); out.push({ node: n, pos, up }); return false; }); return out; };
        const any = (f: (b: Block) => boolean) => blocks().some(f), all = (f: (b: Block) => boolean) => blocks().every(f);
        const inside = (name: string) => (b: Block) => b.up.includes(name);
        const isA = (name: string, level?: number) => (b: Block) => b.node.type.name === name && (level === undefined || b.node.attrs.level === level);
        const schema = tr.doc.type.schema;
        // (the same node, another type: its own attributes all kept, a heading's level as given)
        const retype = (pick: (b: Block) => boolean, type: import("@tiptap/pm/model").NodeType, extra: Record<string, unknown> = {}) => { for (const b of blocks()) if (pick(b)) tr.setNodeMarkup(b.pos, type, { ...b.node.attrs, ...extra }, b.node.marks); };
        // (out of every list or quote round them, each paragraph lifted as it is, as the core's clearNodes lifts, without
        // building it anew)
        // (`numbered`: a list's own toggle takes out only the paragraphs that had a number, as Word takes numbering off
        // only what has it: one that went on under a number has none to take off, and stays as it is)
        const outOf = (name: "listItem" | "blockquote", numbered = false) => {
          // (what each paragraph is, decided once from where it is at the start, never from where a lift has left it:
          // its item's numbered paragraph, or one going on under a number at a level (a continuation); and whether the
          // selection reaches it: review round 22)
          const start = tr.steps.length, firsts: number[] = [], conts: { pos: number; level: number }[] = [], chosen = new Set(blocks().map((b) => b.pos));
          if (name === "listItem") tr.doc.descendants((n, pos) => {
            if (!n.isTextblock) return true;
            const $n = tr.doc.resolve(pos);
            if ($n.parent.type.name === "listItem") {
              if ($n.index() === 0) firsts.push(pos);
              else { let level = -1; for (let d = $n.depth; d > 0; d--) if ($n.node(d).type.name === "listItem") level++; conts.push({ pos, level }); }
            }
            return false;
          });
          // (a paragraph's place now, from its place at the start: lifts move it, never take it out)
          const here = (p: number) => tr.mapping.slice(start).map(p, 1);
          // (each lift takes one paragraph a level out at least: no more lifts than its paragraphs times the depth)
          for (let k = 0, most = (blocks().length + 1) * (tr.doc.content.size + 1); k < most; k++) {
            const numberedNow = numbered ? new Set(firsts.map(here)) : null;
            const b = blocks().find((x) => inside(name)(x) && (!numberedNow || numberedNow.has(x.pos)));
            if (!b) break;
            // (a list item's paragraph takes the paragraphs that go on under it after it in its item, its continuations,
            // out with it, as the unnumbered paragraphs they are: never handed to the next item as its numbered
            // paragraph, at any level, review round 21)
            let end = b.pos + b.node.nodeSize;
            const $b = tr.doc.resolve(b.pos);
            if (name === "listItem" && $b.parent.type.name === "listItem") for (let i = $b.index() + 1; i < $b.parent.childCount && $b.parent.child(i).isTextblock; i++) end += $b.parent.child(i).nodeSize;
            const range = tr.doc.resolve(b.pos + 1).blockRange(tr.doc.resolve(end - 1)), target = range ? liftTarget(range) : null;
            if (!range || target === null || target === undefined) break;
            tr.lift(range, target);
          }
          // (each continuation out of every list now looks as it did under its number: one that went out with the
          // paragraph before it its whole look, its indent and spacing written out where a body paragraph's would be
          // another (Word leaves those paragraphs as they were), a list's toggle leaving each a paragraph; one the
          // selection reached, made a heading or a quote next, its indent, as Word keeps a paragraph's own indent when it
          // applies a style: review rounds 21 and 22)
          const look = docLook(props.editor.state);
          for (const c of conts) {
            const pos = here(c.pos), n = tr.doc.nodeAt(pos);
            if (!n?.isTextblock) continue;
            const $n = tr.doc.resolve(pos);
            let inList = false; for (let d = $n.depth; d > 0; d--) if ($n.node(d).type.name === "listItem") inList = true;
            if (inList) continue;
            const set: Record<string, unknown> = chosen.has(c.pos) && !numbered ? { indentLeft: LIST_INDENT * (c.level + 1) } : linedAttrs(c.level, n.attrs, look), attrs: Record<string, unknown> = { ...n.attrs };
            for (const [key, v] of Object.entries(set)) if (attrs[key] == null) attrs[key] = v;
            tr.setNodeMarkup(pos, undefined, attrs);
          }
        };
        // (each run of paragraphs side by side, outside any list, one at a time from the last)
        const runsOf = (pick: (b: Block) => boolean) => {
          const runs: Block[][] = [];
          for (const b of blocks().filter(pick)) {
            const last = runs[runs.length - 1]?.at(-1), $b = tr.doc.resolve(b.pos);
            if (last && tr.doc.resolve(last.pos).parent === $b.parent && last.pos + last.node.nodeSize === b.pos) runs[runs.length - 1].push(b); else runs.push([b]);
          }
          return runs.reverse().map((run) => tr.doc.resolve(run[0].pos + 1).blockRange(tr.doc.resolve(run[run.length - 1].pos + run[run.length - 1].node.nodeSize - 1)));
        };
        // (the list a paragraph is in, the nearest round it)
        const listOf = (b: Block) => { const $p = tr.doc.resolve(b.pos + 1); for (let d = $p.depth - 1; d > 0; d--) { const n = $p.node(d); if (n.type.name === "bulletList" || n.type.name === "orderedList") return { pos: $p.before(d), node: n }; } return null; };
        const para = schema.nodes.paragraph, notPara = (b: Block) => b.node.type !== para;
        if (kind === "quote") {
          if (!all(inside("blockquote"))) {
            // (a quote is a paragraph kind, Word's Quote style on each paragraph: out of every list and quote first, a
            // heading made a paragraph, then each run of paragraphs side by side quoted as it is, never a table, a list
            // or anything else between them)
            // (a paragraph quoted keeps its own indent attributes as they are, as Word's Quote style leaves a paragraph's
            // direct indent: one with a left indent of its own starts there, one with none at the quote's 36 pt, the
            // editor's look and the file's, review round 23's last check)
            outOf("listItem"); outOf("blockquote");
            retype(notPara, para);
            for (const range of runsOf(() => true)) { const wrap = range && findWrapping(range, schema.nodes.blockquote); if (range && wrap) tr.wrap(range, wrap); }
          }
        } else if (kind === "bullet" || kind === "ordered") {
          const type = schema.nodes[kind === "bullet" ? "bulletList" : "orderedList"];
          if (all((b) => listOf(b)?.node.type === type)) outOf("listItem", true); // (every one in a list of this kind: out of it, as the button's second press does)
          else {
            // (a list isn't in a Word quote: out of one first; a heading made a paragraph; a list of the other kind made
            // this kind, its items as they are; the rest, each run of paragraphs side by side, wrapped, an item each)
            outOf("blockquote");
            retype(notPara, para);
            const lists = new Map<number, PmNode>();
            for (const b of blocks()) { const l = listOf(b); if (l && l.node.type !== type) lists.set(l.pos, l.node); }
            for (const [pos, node] of lists) tr.setNodeMarkup(pos, type, node.attrs);
            for (const range of runsOf((b) => !inside("listItem")(b))) if (range) wrapRangeInList(tr, range, type);
          }
        } else {
          outOf("blockquote");
          if (kind === "p") retype(notPara, para);
          else if (kind === "code") { if (this.options.word) retype(notPara, para); else step((c) => c.setCodeBlock()); } // (a Markdown code block: words alone, nothing of a paragraph's to keep)
          else { const level = Number(kind[1]); outOf("listItem"); retype((b) => !isA("heading", level)(b) && !inside("listItem")(b), schema.nodes.heading, { level }); }
        }
        if (this.options.word) codeTo(kind === "code")(props);
        return kind === "quote" ? all(inside("blockquote")) : kind === "bullet" || kind === "ordered" ? true : kind === "p" ? all(isA("paragraph")) : kind === "code" ? all((b) => (this.options.word ? !!b.node.attrs.codeStyle : !!b.node.type.spec.code)) : all(isA("heading"));
      },
    };
  },
  addKeyboardShortcuts() {
    const keys: Record<string, () => boolean> = {};
    if (!this.options.word) return keys;
    const k = (kind: ParaKindName) => () => this.editor.commands.paraKind(kind);
    keys["Mod-Alt-c"] = () => this.editor.commands.toggleCodeStyle();
    keys["Mod-Alt-0"] = k("p");
    for (const n of [1, 2, 3, 4] as const) keys[`Mod-Alt-${n}`] = () => this.editor.commands.paraKind(this.editor.isActive("heading", { level: n }) ? "p" : (`h${n}` as ParaKindName));
    keys["Mod-Shift-b"] = () => this.editor.commands.paraKind(this.editor.isActive("blockquote") ? "p" : "quote");
    keys["Mod-Shift-7"] = k("ordered");
    keys["Mod-Shift-8"] = k("bullet");
    return keys;
  },
  addProseMirrorPlugins() {
    if (!this.options.word) return [];
    return [new Plugin({
      key: new PluginKey("docWordCode"),
      props: { transformPasted: (slice, view) => { let has = false; slice.content.descendants((n) => { if (n.type.spec.code) has = true; if (n.isText && n.marks.some((m) => m.type.spec.code)) has = true; return !has; }); return has ? new Slice(codeFree(slice.content, view.state.schema), slice.openStart, slice.openEnd) : slice; } },
      // (whatever else made one: ``` typed, a command; the paragraphs it stands for, the font it stands for. Nothing
      // else of a word's formatting is touched here, ever: a word's own look is what was said of it, review round 17)
      // (and a quote is Word's Quote style on paragraphs, so a quote holds paragraphs only, none of them in a code style:
      // a table, a list, a table of contents, a quote or a code paragraph put in one goes out of it, the quote parted
      // round it, and quotes side by side are one, as the importer reads the file's Quote paragraphs, review round 19)
      // (only where the edit reached, never a paragraph nobody edited: what the file had stays as it opened, review round
      // 20; every loop until it's done, bounded by what it can move)
      appendTransaction(trs, _, state) {
        if (!trs.some((t) => t.docChanged)) return null;
        // where the edit reached, in the document as it is now
        const maps = trs.flatMap((t) => t.mapping.maps), reached: [number, number][] = [];
        maps.forEach((m, i) => m.forEach((_a, _b, from, to) => { const rest = new Mapping(maps.slice(i + 1)); reached.push([rest.map(from, -1), rest.map(to, 1)]); }));
        const near = (a: number, b: number, doc: PmNode) => reached.some(([x, y]) => x <= Math.min(b, doc.content.size) && y >= a);
        const blocks: { pos: number; node: PmNode }[] = [], codeMarks: [number, number][] = [];
        state.doc.descendants((n, pos) => {
          if (!near(pos, pos + n.nodeSize, state.doc)) return false;
          if (n.type.spec.code && n.isTextblock) { blocks.push({ pos, node: n }); return false; }
          if (n.isText && n.marks.some((m) => m.type.spec.code)) codeMarks.push([pos, pos + n.nodeSize]);
          return true;
        });
        const tr = state.tr, code = Object.values(state.schema.marks).find((m) => m.spec.code);
        for (const [a, b] of codeMarks) { if (code) tr.removeMark(a, b, code); tr.addMark(a, b, codeFont(state.schema)); }
        for (const b of blocks.reverse()) tr.replaceWith(b.pos, b.pos + b.node.nodeSize, codeParas(b.node, state.schema));
        const quote = state.schema.nodes.blockquote, para = state.schema.nodes.paragraph;
        // (the quotes the edit reached, where they are now)
        const now = () => { const m = new Mapping(tr.mapping.maps); return reached.map(([a, b]) => [m.map(a, -1), m.map(b, 1)] as [number, number]); };
        const touched = (a: number, b: number) => now().some(([x, y]) => x <= b && y >= a);
        for (let k = 0, most = tr.doc.content.size + 1; k < most; k++) {
          let range: import("@tiptap/pm/model").NodeRange | null = null;
          tr.doc.descendants((n, pos) => {
            if (range) return false;
            if (n.type !== quote) return true;
            if (!touched(pos, pos + n.nodeSize)) return false;
            // (a paragraph in a code style is Code's, never the quote's too: one style to a paragraph, as in the file)
            n.forEach((c, off) => { if (!range && (c.type !== para || c.attrs.codeStyle)) range = tr.doc.resolve(pos + 1 + off).blockRange(tr.doc.resolve(pos + 1 + off + c.nodeSize)); });
            return false;
          });
          const target = range ? liftTarget(range) : null;
          if (!range || target === null || target === undefined) break;
          tr.lift(range, target);
        }
        for (let k = 0, most = tr.doc.content.size + 1; k < most; k++) {
          let at = -1;
          tr.doc.descendants((n, pos, parent, index) => { if (at >= 0) return false; if (n.type === quote && parent && index + 1 < parent.childCount && parent.child(index + 1).type === quote && (touched(pos, pos + n.nodeSize) || touched(pos + n.nodeSize, pos + n.nodeSize + parent.child(index + 1).nodeSize))) at = pos + n.nodeSize; return at < 0 && !n.isTextblock; });
          if (at < 0 || !canJoin(tr.doc, at)) break;
          tr.join(at);
        }
        return tr.docChanged ? tr : null;
      },
    })];
  },
});
/** Inline code: Markdown's `code`. Word has no such mark (a font is all it is there), so in a Word document nothing
 *  makes one: no Mod-E, no backticks, no command (WordCode turns one that comes in into its font). In Markdown it's as
 *  it was: excluding every other mark, as Markdown's code span holds nothing else. */
export const DocCode = Mark.create<{ word: boolean }>({
  name: "code",
  excludes: "_",
  code: true,
  exitable: true,
  addOptions() { return { word: true }; },
  parseHTML() { return [{ tag: "code" }]; },
  renderHTML({ HTMLAttributes }) { return ["code", HTMLAttributes, 0]; },
  addCommands() {
    return {
      setCode: () => ({ commands }) => !this.options.word && commands.setMark(this.name),
      toggleCode: () => ({ commands }) => !this.options.word && commands.toggleMark(this.name),
      unsetCode: () => ({ commands }) => !this.options.word && commands.unsetMark(this.name),
    };
  },
  addKeyboardShortcuts() { const keys: Record<string, () => boolean> = {}; if (!this.options.word) keys["Mod-e"] = () => this.editor.commands.toggleCode(); return keys; },
  addInputRules() { return this.options.word ? [] : [markInputRule({ find: /`([^`]+)`$/, type: this.type })]; },
  addPasteRules() { return this.options.word ? [] : [markPasteRule({ find: /`([^`]+)`/g, type: this.type })]; },
});

/** A list item as Word can hold one: its paragraph, then more paragraphs (lined up under its text, with no number: the
 *  writer's and Word's "continue the item") and lists inside it; or only a list inside it, where Word's list goes
 *  straight to a deeper level (an item at level 2 with none at level 1 before it). A table, a heading, a quote or a
 *  table of contents put in a list ends the list there, as it does in Word, so the editor never holds a list the saved
 *  file can't. */
const WordListItem = ListItem.extend({ content: "(paragraph | list) (paragraph | list)*" });

/** A table of contents and the end of its field in the heading after it (TocNode `tail`), kept together. Its plugin runs
 *  after Track changes' (a lower priority), so it sees an edit as recorded: a tracked deletion keeps that end, struck
 *  through, and there's nothing to rebuild. */
export const TocTail = Extension.create({
  name: "tocTail",
  priority: 50,
  // Word's table of contents can end in the paragraph after it (`tail`: that end's marker, first in the heading there,
  // whose words follow it: docx-import.ts). The two go together: the table taken out takes its end with it; the end
  // moved or taken out, or anything put between them, or the words after it gone, leaves a table the save writes new,
  // ending its own field, and the old end goes. Either way the file never holds half a field, nor a field that runs
  // on over what was put after it.
  addProseMirrorPlugins() {
    return [new Plugin({ key: new PluginKey("docTocTail"), appendTransaction(trs, before, state) {
      if (!trs.some((t) => t.docChanged)) return null;
      const tocs = (d: PmNode) => { const m = new Map<string, { pos: number; node: PmNode; next: PmNode | null }>(); d.descendants((n, pos, parent, index) => { if (n.type.name === "toc" && n.attrs.tail && n.attrs.id) m.set(String(n.attrs.id), { pos, node: n, next: parent && index + 1 < parent.childCount ? parent.child(index + 1) : null }); return !n.isTextblock; }); return m; };
      const was = tocs(before.doc);
      if (!was.size) return null;
      const now = tocs(state.doc), marks = new Map<string, number>();
      state.doc.descendants((n, pos) => { if (n.type.name === "islandMark") marks.set(String(n.attrs.id), pos); return true; });
      const tr = state.tr, gone: number[] = [];
      for (const [id, w] of was) {
        const tail = String(w.node.attrs.tail), n = now.get(id);
        if (!n) { if (marks.has(tail)) gone.push(marks.get(tail)!); continue; }
        const next = n.next, words = !!next?.isTextblock && next.textContent.trim().length > 0;
        const inPlace = !!next?.isTextblock && next.firstChild?.type.name === "islandMark" && String(next.firstChild.attrs.id) === tail && words;
        if (inPlace) continue;
        // words put in before the end, in its own paragraph: they go after it (the field ends where its paragraph
        // starts, as Word keeps it: there's no typing before a field's end in Word)
        const at = marks.get(tail), start = n.pos + n.node.nodeSize + 1;
        if (next?.isTextblock && words && at !== undefined && at > start && at < start + next.content.size) {
          const m = state.doc.nodeAt(at)!;
          tr.delete(tr.mapping.map(at), tr.mapping.map(at) + 1);
          tr.insert(tr.mapping.map(start), m);
          continue;
        }
        tr.setNodeMarkup(n.pos, undefined, { ...n.node.attrs, changed: true, tail: null });
        if (marks.has(tail)) gone.push(marks.get(tail)!);
      }
      for (const p of gone.sort((a, b) => b - a)) tr.delete(tr.mapping.map(p), tr.mapping.map(p) + 1);
      return tr.docChanged ? tr : null;
    } })];
  },
});

/** The one way an editor of the document is made: the text's, and each note's words', so none starts without the
 *  document's Track changes (its switch, its author, and where an edit it can't record is said to be stopped). */
export const docEditor = (track: TrackOptions, o: { notes?: NoteOptions; islands?: () => Record<string, string>; extra?: AnyExtension[]; word?: boolean } = {}) =>
  docExtensions(track, o.notes, [...(o.islands ? [KeepBookmarks.configure({ islands: o.islands })] : []), ...(o.word === false ? [WordCode.configure({ word: false }), DocCode.configure({ word: false })] : []), ...(o.extra ?? [])]);
/** Every extension the document editor runs with (alone: the schema; an editor is made with `docEditor`). */
export const docExtensions = (track: TrackOptions = { author: () => "", on: () => false }, notes: NoteOptions = { pr: () => NOTE_DEFAULTS }, extra: AnyExtension[] = []) => withExtra(extra, [
  // (an empty paragraph at the end only after what Word can't end a document with, a table or a kept block: a document
  // may end with a heading, a list, a quote or code, and one that does opens and saves as it is)
  StarterKit.configure({ code: false, heading: { levels: [1, 2, 3, 4] }, link: { openOnClick: false, autolink: true, protocols: ["http", "https", "mailto"] }, listItem: false, trailingNode: { notAfter: ["paragraph", "heading", "codeBlock", "bulletList", "orderedList", "blockquote"] } }), WordListItem,
  TextStyle, Color, FontFamily, FontSize,
  Highlight.configure({ multicolor: true }),
  Subscript, Superscript,
  TableKit.configure({ table: { resizable: true, cellMinWidth: 40 } }),
  Image.configure({ inline: true, allowBase64: true, resize: { enabled: true, alwaysPreserveAspectRatio: true, minWidth: 24, minHeight: 24, directions: ["bottom-right", "bottom-left", "top-right", "top-left"] } }),
  ParaFormat, PageBreak, DocFind,
  WordKeep, WordRun, Island, IslandMark, IslandBlock, CommentMark,
  Insertion, Deletion, FormatChange, ParaRevisions, RowsSelect, MarkFollowsSplit, Tracking.configure(track), KeepBookmarks, TocTail, CellEnds, OneList, WordCode, DocCode, NoteRef.configure(notes), TocNode,
]);
// the editor's own copies of an extension (configured with its callbacks) replace the plain ones
const withExtra = (extra: AnyExtension[], base: AnyExtension[]) => { const names = new Set(extra.map((e) => e.name)); return [...base.filter((e) => !names.has(e.name)), ...extra]; };
