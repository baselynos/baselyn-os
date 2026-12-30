// The comment margin beside the page: each thread (a comment and its replies) sits level with the text it's on, the
// way Word shows them. Add one on a selection, reply, edit your own, resolve / reopen, delete. The author is this OS's
// owner (instance names, src/lib/instance.ts); Word shows the same threads (docx-comments.ts writes them).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Check, CornerDownRight, MessageSquarePlus, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { OWNER } from "../../lib/instance";
import { initialsOf, nextCommentId, type DocComment } from "./docx-comments";
import { dropMarks, removeComment, replyTo, setComment, startComment } from "./doc-ops";
import { IconButton } from "../../components/ui";
import { confirmBox } from "../../components/Dialog";

/** Every comment id's first position in the document (where its mark starts). */
function anchors(editor: Editor) {
  const at = new Map<string, number>();
  editor.state.doc.descendants((node, pos) => {
    for (const m of node.marks) if (m.type.name === "comment" && !at.has(String(m.attrs.id))) at.set(String(m.attrs.id), pos);
  });
  return at;
}
export { nextCommentId };
const when = (d: string) => {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(d);
  if (!m) return "";
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" }) + ", " + date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
};

export { dropMarks, startComment }; // (doc-ops.ts: the same actions the tests run)

type Props = { taken?: string[]; removed?: Map<string, DocComment[]>;
  editor: Editor; comments: DocComment[]; onChange: (next: DocComment[]) => void; readOnly: boolean;
  row: React.RefObject<HTMLDivElement | null>; active: string | null; setActive: (id: string | null) => void;
  editing: string | null; setEditing: (id: string | null) => void;
};
export function CommentMargin({ editor, comments, onChange, readOnly, row, active, setActive, editing, setEditing, taken = [], removed }: Props) {
  const [tops, setTops] = useState<Record<string, number>>({});
  const [rev, setRev] = useState(0);
  const cards = useRef(new Map<string, HTMLDivElement>());
  const threads = useMemo(() => comments.filter((c) => !c.parent), [comments]);
  const repliesOf = (id: string) => comments.filter((c) => c.parent === id);
  // where each thread wants to sit: level with its text; ones the editor couldn't place go last
  const want = useCallback(() => {
    const at = anchors(editor), box = row.current?.getBoundingClientRect();
    const out: Record<string, number> = {};
    if (!box) return out;
    for (const t of threads) {
      const pos = at.get(t.id);
      if (pos === undefined) continue;
      try { out[t.id] = editor.view.coordsAtPos(Math.min(pos + 1, editor.state.doc.content.size)).top - box.top; } catch { /* not laid out yet */ }
    }
    return out;
  }, [editor, threads, row]);
  const layout = useCallback(() => {
    const desired = want();
    const order = threads.filter((t) => desired[t.id] !== undefined).sort((a, b) => desired[a.id] - desired[b.id]);
    const rest = threads.filter((t) => desired[t.id] === undefined);
    const next: Record<string, number> = {};
    const h = (id: string) => (cards.current.get(id)?.offsetHeight ?? 80) + 8;
    for (const t of order) next[t.id] = desired[t.id];
    // the current thread stays level with its text if it can: the ones above it move up to make room
    const act = active ? order.findIndex((t) => t.id === active) : -1;
    if (act > 0) { let up = next[order[act].id]; for (let i = act - 1; i >= 0; i--) { up = Math.min(next[order[i].id], up - h(order[i].id)); next[order[i].id] = Math.max(0, up); } }
    // then nothing overlaps: each one starts below the one before it
    let y = 0;
    for (const t of order) { next[t.id] = Math.max(next[t.id], y); y = next[t.id] + h(t.id); }
    for (const t of rest) { next[t.id] = y; y += h(t.id); }
    setTops((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
  }, [want, threads, active]);
  useLayoutEffect(() => { layout(); }, [layout, rev, comments, editing]);
  useEffect(() => {
    let raf = 0;
    const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setRev((r) => r + 1)); };
    editor.on("update", later);
    const ro = new ResizeObserver(later);
    if (row.current) ro.observe(row.current);
    addEventListener("resize", later);
    return () => { cancelAnimationFrame(raf); editor.off("update", later); ro.disconnect(); removeEventListener("resize", later); };
  }, [editor, row]);

  const set = (id: string, patch: Partial<DocComment>) => onChange(setComment(comments, id, patch));
  const remove = (id: string) => {
    onChange(removeComment(editor, comments, id, removed));
    if (active === id) setActive(null);
  };
  const reply = (parent: string) => {
    const r = replyTo(comments, parent, taken);
    onChange(r.list);
    setEditing(r.id);
  };
  const placed = anchors(editor);
  return (
    <div className="doc-comments" aria-label="Comments">
      {threads.map((t) => (
        <div key={t.id} ref={(el) => { if (el) cards.current.set(t.id, el); else cards.current.delete(t.id); }}
          className={`doc-cthread ${active === t.id ? "on" : ""} ${t.done ? "done" : ""}`} style={{ top: tops[t.id] ?? 0 }}
          onMouseDown={() => setActive(t.id)}>
          {!placed.has(t.id) && <div className="doc-cnote">On something kept as it is from Word</div>}
          {[t, ...repliesOf(t.id)].map((c) => (
            <CommentBody key={c.id} c={c} reply={c !== t} editing={editing === c.id} readOnly={readOnly}
              onSave={(text) => { set(c.id, { text }); setEditing(null); }}
              onCancel={() => { setEditing(null); if (!c.text) remove(c.id); }}
              onEdit={() => setEditing(c.id)} onDelete={() => remove(c.id)} />
          ))}
          {!readOnly && editing === null && (
            <div className="doc-cacts">
              {t.done
                ? <button className="btn sm" onClick={() => set(t.id, { done: false })} title="Open the thread again"><RotateCcw size={11} /> Reopen</button>
                : <>
                  <button className="btn sm" onClick={() => reply(t.id)}><CornerDownRight size={11} /> Reply</button>
                  <button className="btn sm" onClick={() => set(t.id, { done: true })} title="Mark it done: Word shows it as resolved"><Check size={11} /> Mark done</button>
                </>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function CommentBody({ c, reply, editing, readOnly, onSave, onCancel, onEdit, onDelete }: { c: DocComment; reply: boolean; editing: boolean; readOnly: boolean; onSave: (t: string) => void; onCancel: () => void; onEdit: () => void; onDelete: () => void }) {
  const [draft, setDraft] = useState(c.text);
  useEffect(() => { if (editing) setDraft(c.text); }, [editing, c.text]);
  const mine = c.author === OWNER;
  return (
    <div className={`doc-comment-body ${reply ? "reply" : ""}`}>
      <div className="doc-chead">
        <span className="doc-cwho" title={c.author}>{c.initials || initialsOf(c.author)}</span>
        <b className="ellipsis">{c.author || "Someone"}</b>
        <span className="dim">{when(c.date)}</span>
        <span className="grow" />
        {!readOnly && !editing && mine && <IconButton label="Edit" onClick={onEdit} icon={<Pencil size={11} />} />}
        {!readOnly && !editing && <IconButton label={reply ? "Delete this reply" : "Delete the comment and its replies"} onClick={async () => { if (reply || await confirmBox({ title: "Delete this comment and its replies?", yes: "Delete", danger: true })) onDelete(); }} icon={<Trash2 size={11} />} />}
      </div>
      {editing
        ? <div className="doc-cedit">
          <textarea className="input" autoFocus rows={3} value={draft} placeholder={reply ? "Reply" : "Comment"} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && draft.trim()) onSave(draft.trim()); if (e.key === "Escape") onCancel(); }} />
          <div className="doc-cacts">
            <button className="btn sm primary" disabled={!draft.trim()} onClick={() => onSave(draft.trim())}>{reply ? "Reply" : "Comment"}</button>
            <button className="btn sm" onClick={onCancel}><X size={11} /> Cancel</button>
          </div>
        </div>
        : <div className="doc-ctext">{c.text || <span className="dim">(no words)</span>}</div>}
    </div>
  );
}
export { MessageSquarePlus };
