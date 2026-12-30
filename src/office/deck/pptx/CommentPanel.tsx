// The comments panel beside the slide: each thread (a comment and its replies), on the slide or on one of its shapes,
// in Documents' comment look. Add one on the slide or the selected shape, reply, edit your own, resolve / reopen,
// delete. What's written is signed with this OS's owner name (OWNER) and saved as PowerPoint 365's own comments
// (comments.ts); a comment in the older form is shown as it is and kept exactly as PowerPoint wrote it.
import { useEffect, useState } from "react";
import { Check, CornerDownRight, MessageSquarePlus, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { OWNER } from "../../../lib/instance";
import { initialsOf, type Comment, type Reply } from "./comments";
import { IconButton } from "../../../components/ui";
import { confirmBox } from "../../../components/Dialog";

/** A new comment being written: on this slide (`part`), on the shape with this id or on the slide itself. */
export type Draft = { part: string; shape: string | null };
type Props = {
  comments: Comment[]; names: Map<string, string>; picked: string[]; draft: Draft | null; readOnly?: boolean;
  onDraft: (d: Draft | null) => void; onAdd: (d: Draft, text: string) => void; onReply: (id: string, text: string) => void;
  onEdit: (id: string, text: string) => void; onResolve: (id: string, done: boolean) => void; onDelete: (id: string) => void;
  onPick: (shape: string) => void; onClose: () => void; part: string;
};
const when = (d: string) => {
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(d) ? d : `${d}Z`);
  if (!Number.isFinite(t)) return "";
  const date = new Date(t);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" }) + ", " + date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
};

export function CommentsPanel({ comments, names, picked, draft, readOnly, onDraft, onAdd, onReply, onEdit, onResolve, onDelete, onPick, part }: Props) {
  const [editing, setEditing] = useState<string | null>(null), [replying, setReplying] = useState<string | null>(null);
  // a slide of its own: what was being edited on another slide isn't carried over
  useEffect(() => { setEditing(null); setReplying(null); }, [part]);
  const open = comments.filter((c) => !c.done).length;
  const busy = editing !== null || replying !== null || !!draft;
  return (
    <aside className="pptx-cpanel" aria-label="Comments">
      <div className="pptx-cpanel-head">
        <span className="pptx-cpanel-count mono">{open} open</span><span className="grow" />
        {!readOnly && <button className="btn sm" disabled={!!draft} title="A comment on the selected shape, or on the slide (⌥⌘M)" onClick={() => onDraft({ part, shape: picked.length === 1 ? picked[0] : null })}><MessageSquarePlus size={12} /> New</button>}
      </div>
      {draft && draft.part === part && (
        <div className="pptx-cthread on">
          <div className="pptx-cnote">{draft.shape === null ? "On the slide" : `On ${names.get(draft.shape) || "a shape"}`}</div>
          <Write label="Comment" onSave={(t) => onAdd(draft, t)} onCancel={() => onDraft(null)} />
        </div>
      )}
      {!comments.length && !draft && <div className="pptx-cpanel-none dim">No comments on this slide. Select a shape and press New to comment on it, or press New with nothing selected to comment on the whole slide.</div>}
      {comments.map((t) => {
        const on = t.shape !== null && picked.includes(t.shape), legacy = t.kind === "legacy";
        return (
          <div key={t.id} className={`pptx-cthread ${on ? "on" : ""} ${t.done ? "done" : ""}`}>
            {legacy ? <div className="pptx-cnote">An older-form comment, kept as PowerPoint wrote it</div>
              : t.shape === null ? <div className="pptx-cnote">On the slide</div>
              : names.has(t.shape) ? <button className="pptx-cnote pptx-con" title="Select that shape" onClick={() => onPick(t.shape!)}>On {names.get(t.shape) || "a shape"}</button>
              : <div className="pptx-cnote">On a shape that's no longer on the slide</div>}
            {[t as Reply, ...t.replies].map((c, i) => (
              <Body key={c.id} c={c} reply={i > 0} editing={editing === c.id} readOnly={!!readOnly || legacy}
                onSave={(text) => { onEdit(c.id, text); setEditing(null); }} onCancel={() => setEditing(null)}
                onEdit={() => { setReplying(null); setEditing(c.id); }} onDelete={() => onDelete(c.id)} />
            ))}
            {replying === t.id && <Write label="Reply" onSave={(text) => { onReply(t.id, text); setReplying(null); }} onCancel={() => setReplying(null)} />}
            {!readOnly && !legacy && !busy && (
              <div className="pptx-cacts">
                {t.done
                  ? <button className="btn sm" onClick={() => onResolve(t.id, false)} title="Open the thread again"><RotateCcw size={11} /> Reopen</button>
                  : <>
                    <button className="btn sm" onClick={() => setReplying(t.id)}><CornerDownRight size={11} /> Reply</button>
                    <button className="btn sm" onClick={() => onResolve(t.id, true)} title="Mark it done: PowerPoint shows it as resolved"><Check size={11} /> Mark done</button>
                  </>}
              </div>
            )}
          </div>
        );
      })}
    </aside>
  );
}

function Write({ label, onSave, onCancel, start = "" }: { label: string; onSave: (t: string) => void; onCancel: () => void; start?: string }) {
  const [draft, setDraft] = useState(start);
  const save = () => { if (draft.trim()) onSave(draft.trim()); };
  return (
    <div className="pptx-cedit">
      <textarea className="input" autoFocus rows={3} value={draft} placeholder={label} aria-label={label} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); } if (e.key === "Escape") onCancel(); }} />
      <div className="pptx-cacts">
        <button className="btn sm primary" disabled={!draft.trim()} onClick={save}>{label}</button>
        <button className="btn sm" onClick={onCancel}><X size={11} /> Cancel</button>
      </div>
    </div>
  );
}

function Body({ c, reply, editing, readOnly, onSave, onCancel, onEdit, onDelete }: { c: Reply; reply: boolean; editing: boolean; readOnly: boolean; onSave: (t: string) => void; onCancel: () => void; onEdit: () => void; onDelete: () => void }) {
  const mine = c.author === OWNER;
  return (
    <div className={`pptx-cbody ${reply ? "reply" : ""}`}>
      <div className="pptx-chead">
        <span className="pptx-cwho" title={c.author}>{c.initials || initialsOf(c.author)}</span>
        <b className="ellipsis">{c.author || "Someone"}</b>
        <span className="dim">{when(c.when)}</span>
        <span className="grow" />
        {!readOnly && !editing && mine && <IconButton label="Edit" onClick={onEdit} icon={<Pencil size={11} />} />}
        {!readOnly && !editing && <IconButton label={reply ? "Delete this reply" : "Delete the comment and its replies"} onClick={async () => { if (reply || await confirmBox({ title: "Delete this comment and its replies?", body: "This can't be undone after you save.", yes: "Delete", danger: true })) onDelete(); }} icon={<Trash2 size={11} />} />}
      </div>
      {editing ? <Write label="Save" start={c.text} onSave={onSave} onCancel={onCancel} /> : <div className="pptx-ctext">{c.text || <span className="dim">(no words)</span>}</div>}
    </div>
  );
}
