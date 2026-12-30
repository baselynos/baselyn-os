// The review row under the toolbar: Track Changes on / off, how changes show (all markup, simple markup, no markup,
// the original), moving from change to change, and accepting or rejecting one, all, or one reviewer's (track.ts).
import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { openMenuFrom } from "../../components/ContextMenu";
import { Switch } from "../../components/ui";
import { authors, changes, decide, type Change } from "./track";

export type Markup = "all" | "simple" | "final" | "original";
/** Changes outside the main text (notes, text boxes, headers, footers: stories.ts): counted with it, and decided by
 *  Accept all / Reject all with it. */
export type Others = {
  list: () => { author: string }[];
  /** The notes and what's kept outside the text (headers, footers, their notes). */
  decide: (accept: boolean, author?: string) => void;
  /** The text's decision, what it keeps whole included (stories.ts decision). */
  text?: (state: EditorState, accept: boolean, which: { ids?: string[]; author?: string }) => Transaction;
  /** Why this Accept / Reject (all, one reviewer's, or one change) mustn't be made (crosscheck.ts; the owner is told),
   *  or null. */
  check?: (accept: boolean, which: { author?: string; ids?: string[] }) => string | null;
};
export const MARKUP: { id: Markup; label: string; hint: string }[] = [
  { id: "all", label: "All markup", hint: "Insertions underlined, deletions struck through, in each reviewer's colour" },
  { id: "simple", label: "Simple markup", hint: "The text as it would be with every change accepted, a bar beside changed lines" },
  { id: "final", label: "No markup", hint: "The text as it would be with every change accepted" },
  { id: "original", label: "Original", hint: "The text as it was before any change" },
];

/** The change(s) the cursor is in, else none. */
const here = (editor: Editor): Change[] => {
  const { from, to } = editor.state.selection;
  return changes(editor.state.doc).filter((c) => c.from <= from && to <= c.to);
};

export function ReviewBar({ editor, tracking, setTracking, markup, setMarkup, others }: { editor: Editor; tracking: boolean; setTracking: (on: boolean) => void; markup: Markup; setMarkup: (m: Markup) => void; others?: Others }) {
  const [list, setList] = useState<Change[]>(() => changes(editor.state.doc));
  const [elsewhere, setElsewhere] = useState<{ author: string }[]>(() => others?.list() ?? []);
  const [cur, setCur] = useState<Change[]>([]);
  useEffect(() => {
    const on = () => { setList(changes(editor.state.doc)); setCur(here(editor)); setElsewhere(others?.list() ?? []); };
    on();
    editor.on("transaction", on);
    return () => { editor.off("transaction", on); };
  }, [editor]);
  const go = (dir: 1 | -1) => {
    const at = editor.state.selection.from, all = changes(editor.state.doc);
    const next = dir > 0 ? all.find((c) => c.from > at) ?? all[0] : [...all].reverse().find((c) => c.to < at) ?? all[all.length - 1];
    if (!next) return;
    const inline = !next.kind.startsWith("p") && !next.kind.startsWith("r");
    // a paragraph's change: its start; a row's: its first cell's first paragraph
    editor.chain().focus().setTextSelection(inline ? { from: next.from, to: next.to } : next.from + (next.kind.startsWith("r") ? 3 : 1)).scrollIntoView().run();
  };
  const act = (accept: boolean, which: { ids?: string[]; author?: string } = {}) => {
    const why = others?.check?.(accept, which); // (every decision, a single one too: crosscheck.ts)
    if (why) return; // (the owner has been told why)
    editor.view.dispatch(others?.text ? others.text(editor.state, accept, which) : decide(editor.state, accept, which));
    if (!which.ids) { others?.decide(accept, which.author); setElsewhere(others?.list() ?? []); } // all, or all by one: every story
    editor.commands.focus();
  };
  const total = list.length + elsewhere.length;
  const menu = (accept: boolean) => (e: React.MouseEvent) => {
    const who = [...new Set([...authors(editor.state.doc), ...elsewhere.map((c) => c.author)])].sort();
    const by = (a: string) => list.filter((c) => c.author === a).length + elsewhere.filter((c) => c.author === a).length;
    openMenuFrom(e.currentTarget as HTMLElement, [
      { label: accept ? "Accept all changes" : "Reject all changes", hint: `${total}`, onClick: () => act(accept) },
      ...(who.length > 1 ? ["sep" as const, ...who.map((a) => ({ label: `${accept ? "Accept" : "Reject"} all by ${a || "someone"}`, hint: `${by(a)}`, onClick: () => act(accept, { author: a }) }))] : []),
    ], accept ? "Accept" : "Reject");
  };
  const ids = cur.map((c) => c.id);
  return (
    <div className="doc-review" role="toolbar" aria-label="Review">
      <label className="doc-track" title="Record every edit as a change others can accept or reject, signed with your name">
        <Switch checked={tracking} onChange={setTracking} label="Track changes" /> Track changes
      </label>
      <select className="select sm" value={markup} onChange={(e) => setMarkup(e.target.value as Markup)} aria-label="How changes show" title={MARKUP.find((m) => m.id === markup)?.hint}>
        {MARKUP.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select>
      <span className="doc-tb-sep" />
      <span className="mono dim doc-review-n" title={elsewhere.length ? `${elsewhere.length} of them in notes, text boxes, headers or footers` : undefined}>{total ? `${total} change${total === 1 ? "" : "s"}` : "No changes"}</span>
      <button className="btn sm" disabled={!list.length} onClick={() => go(-1)} title="Previous change"><ChevronLeft size={12} /></button>
      <button className="btn sm" disabled={!list.length} onClick={() => go(1)} title="Next change"><ChevronRight size={12} /></button>
      <button className="btn sm" disabled={!ids.length} onClick={() => act(true, { ids })} title={cur[0] ? `Accept: ${describe(cur[0])}` : "Put the cursor in a change"}><Check size={12} /> Accept</button>
      <button className="btn sm" disabled={!ids.length} onClick={() => act(false, { ids })} title={cur[0] ? `Reject: ${describe(cur[0])}` : "Put the cursor in a change"}><X size={12} /> Reject</button>
      <button className="btn sm" aria-haspopup="menu" disabled={!total} onClick={menu(true)}>Accept all <ChevronDown size={11} /></button>
      <button className="btn sm" aria-haspopup="menu" disabled={!total} onClick={menu(false)}>Reject all <ChevronDown size={11} /></button>
    </div>
  );
}
const describe = (c: Change) => `${{ insertion: "inserted", deletion: "deleted", formatChange: "formatted", pIns: c.move ? "paragraph moved here" : "new paragraph", pDel: c.move ? "paragraph moved away" : "paragraph joined", pChange: "paragraph formatting", pMark: "paragraph mark formatted", pSect: "section layout", rIns: "row inserted", rDel: "row deleted" }[c.kind]} by ${c.author || "someone"}`;
