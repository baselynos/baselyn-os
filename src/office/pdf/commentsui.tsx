// The Comments panel: the file's own comments (sticky notes, highlights, drawings, stamps… with who wrote them, when,
// and their replies) and the ones added here, page by page. Reply to any of them, add a note, take one out. Everything
// is saved as real annotations (comments.ts), so Acrobat, Preview and the rest show the same thread.
import { useEffect, useRef, useState } from "react";
import { MessageSquare, MessageSquarePlus, Reply, Trash2 } from "lucide-react";
import { KIND_WORDS, type Comment, type Mark, type NoteObj, type PageRef } from "./model.ts";
import { IconButton } from "../../components/ui";
import { PanelHead } from "../panel";

type Item = { key: string; kind: string; author: string; date: string | null; text: string; state?: string | null; page: number; mine: boolean; replies: Item[] };
const when = (iso: string | null) => { if (!iso) return ""; const d = new Date(iso); return isNaN(+d) ? "" : d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }); };

export function CommentsPanel({ comments, dropped, notes, marks, pages, focus, onJump, onAddNote, onReply, onEdit, onRemoveNew, onRemoveOld, onClose, bare = false }: {
  comments: Comment[]; dropped: string[]; notes: NoteObj[]; marks: Mark[]; pages: PageRef[]; focus: string | null; /** only its body: inside the side column's Comments tab */ bare?: boolean;
  onJump: (index: number) => void; onAddNote: () => void; onReply: (to: string, text: string) => void; onEdit: (id: string, text: string) => void;
  onRemoveNew: (id: string) => void; onRemoveOld: (key: string) => void; onClose: () => void;
}) {
  const [replying, setReplying] = useState<string | null>(null), [draft, setDraft] = useState("");
  const at = (c: { page: number }) => pages.findIndex((p) => p.src === "base" && p.index === c.page); // a comment's page (the file's page N) in the pages as they are now
  const idx = (id: string) => pages.findIndex((p) => p.id === id);
  const live = comments.filter((c) => !dropped.includes(c.key) && at(c) >= 0);
  const all: Item[] = [
    ...live.map((c) => ({ key: c.key, kind: c.kind, author: c.author, date: c.date, text: c.text, state: c.state, page: at(c), mine: false, replies: [], replyTo: c.replyTo })),
    ...notes.map((n) => ({ key: n.id, kind: "Text", author: n.author, date: n.date, text: n.text, page: idx(n.page), mine: true, replies: [], replyTo: n.replyTo ?? null })),
    ...marks.map((m) => ({ key: m.id, kind: m.kind === "highlight" ? "Highlight" : m.kind === "underline" ? "Underline" : "StrikeOut", author: m.author ?? "", date: m.date ?? null, text: "", page: idx(m.page), mine: true, replies: [], replyTo: null })),
  ];
  const byKey = new Map(all.map((i) => [i.key, i]));
  const top: Item[] = [];
  for (const i of all) { const parent = (i as any).replyTo ? byKey.get((i as any).replyTo) : undefined; if (parent) parent.replies.push(i); else if (!(i as any).replyTo) top.push(i); }
  top.sort((a, b) => a.page - b.page);
  const send = (to: string) => { if (draft.trim()) onReply(to, draft.trim()); setReplying(null); setDraft(""); };
  const one = (i: Item, reply = false) => (
    <div key={i.key} className={`pdf-comment${reply ? " reply" : ""}`}>
      <div className="pdf-comment-head">
        <b className="ellipsis">{i.author || "Someone"}</b><span className="dim">{reply ? (i.state ? `marked it ${i.state}` : "replied") : KIND_WORDS[i.kind] ?? i.kind}</span><span className="grow" />
        <span className="dim mono">{when(i.date)}</span>
      </div>
      {i.mine && i.kind === "Text"
        ? <NoteText id={i.key} value={i.text} focus={focus === i.key} onEdit={onEdit} />
        : i.text ? <p className="pdf-comment-text">{i.text}</p> : null}
      <div className="pdf-comment-acts">
        {!reply && <button className="btn sm ghost" onClick={() => onJump(i.page)}>Page {i.page + 1}</button>}
        {!reply && <button className="btn sm ghost" onClick={() => { setReplying(i.key); setDraft(""); }}><Reply size={12} /> Reply</button>}
        <span className="grow" />
        <IconButton label="Delete the comment" onClick={() => (i.mine ? onRemoveNew(i.key) : onRemoveOld(i.key))} title={i.mine ? "Delete" : "Take this comment out of the file when it saves"} icon={<Trash2 size={13} />} />
      </div>
      {i.replies.map((r) => one(r, true))}
      {replying === i.key && (
        <form className="pdf-reply" onSubmit={(e) => { e.preventDefault(); send(i.key); }}>
          <textarea className="input" value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus rows={2} placeholder="Your reply" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(i.key); if (e.key === "Escape") setReplying(null); }} aria-label="Your reply" />
          <div className="pdf-row" style={{ justifyContent: "flex-end" }}><button type="button" className="btn sm" onClick={() => setReplying(null)}>Cancel</button><button className="btn sm primary" disabled={!draft.trim()}>Reply</button></div>
        </form>
      )}
    </div>
  );
  const body = (
      <div className="pdf-side-body">
        <button className="btn sm" onClick={onAddNote}><MessageSquarePlus size={12} /> Add a note: click on the page</button>
        {!top.length && <p className="dim pdf-note">No comments yet. Highlights, underlines and strike-throughs you make show here too, and you can reply to them.</p>}
        {top.map((i) => one(i))}
        {dropped.length > 0 && <p className="dim pdf-note">{dropped.length === 1 ? "1 comment" : `${dropped.length} comments`} will be taken out of the file when it saves. Until the file is opened again, the page may still show {dropped.length === 1 ? "it" : "them"}.</p>}
        <p className="dim pdf-note">Comments are saved as the PDF's own comments, with your name and the time, so Acrobat and Preview show them and their replies.</p>
      </div>
  );
  if (bare) return body;
  return (
    <aside className="pdf-side pdf-sign pdf-comments" aria-label="Comments">
      <PanelHead icon={<MessageSquare size={14} />} title="Comments" count={top.length} onClose={onClose} />
      {body}
    </aside>
  );
}
function NoteText({ id, value, focus, onEdit }: { id: string; value: string; focus: boolean; onEdit: (id: string, text: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (focus) { ref.current?.focus(); ref.current?.scrollIntoView({ block: "nearest" }); } }, [focus]);
  return <textarea ref={ref} className="input pdf-comment-edit" value={value} onChange={(e) => onEdit(id, e.target.value)} rows={2} placeholder="Type your note" aria-label="The note's text" />;
}
