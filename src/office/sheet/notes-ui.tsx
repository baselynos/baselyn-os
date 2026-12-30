// Notes and threaded comments, the part a person touches: the note editor and the comment thread (read, reply,
// resolve, delete). What they are and how they're saved lives in notes.ts.
import { useState } from "react";
import type { Book, Note, Thread } from "./model.ts";
import { personName } from "./notes.ts";
import { Pop } from "./parts";
import { confirmBox } from "../../components/Dialog";

export function NoteEditor({ at, where, note, onSave, onDelete, onClose }: { at: { x: number; y: number }; where: string; note?: Note; onSave: (text: string) => void; onDelete: () => void; onClose: () => void }) {
  const [text, setText] = useState(note?.text ?? "");
  const save = () => { onSave(text); onClose(); };
  return (
    <Pop at={at} onClose={onClose} label="Note">
      <div className="sh-note-ed">
        <div className="label sh-pop-title">{note ? "Note" : "New note"} · <span className="mono">{where}</span></div>
        <textarea className="input sm sh-note-text" value={text} onChange={(e) => setText(e.target.value)} autoFocus placeholder="Type the note"
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); } }} />
        <div className="sh-pop-row">
          <button className="btn sm primary" onClick={save}>Save</button>
          {note && <button className="btn sm" onClick={() => { onDelete(); onClose(); }}>Delete note</button>}
          <span className="grow" />
          <button className="btn sm ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Pop>
  );
}

const when = (s?: string) => { if (!s) return ""; const d = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : `${s}Z`); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
export function ThreadPanel({ at, where, book, thread, onReply, onResolve, onDelete, onClose }: {
  at: { x: number; y: number }; where: string; book: Book; thread?: Thread;
  onReply: (text: string) => void; onResolve: (done: boolean) => void; onDelete: () => void; onClose: () => void;
}) {
  const [text, setText] = useState("");
  const done = !!thread?.items.find((x) => !x.parent)?.done;
  const send = () => { if (!text.trim()) return; onReply(text.trim()); setText(""); if (!thread) onClose(); };
  return (
    <Pop at={at} onClose={onClose} label="Comment thread" wide>
      <div className="sh-thread">
        <div className="sh-pop-row"><b className="grow">{thread ? "Comments" : "New comment"} · <span className="mono">{where}</span></b>{done && <span className="dim">Resolved</span>}</div>
        {thread && <div className="sh-thread-items">
          {thread.items.map((x) => (
            <div key={x.id} className={`sh-thread-item${x.parent ? " reply" : ""}`}>
              <div className="sh-pop-row"><b>{personName(book, x.who)}</b><span className="dim">{when(x.when)}</span></div>
              <div className="sh-thread-text">{x.text}</div>
            </div>
          ))}
        </div>}
        <textarea className="input sm sh-note-text" value={text} onChange={(e) => setText(e.target.value)} placeholder={thread ? "Reply" : "Write a comment"} autoFocus
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
        <div className="sh-pop-row">
          <button className="btn sm primary" disabled={!text.trim()} onClick={send}>{thread ? "Reply" : "Post"}</button>
          {thread && <button className="btn sm" onClick={() => onResolve(!done)}>{done ? "Reopen" : "Mark done"}</button>}
          {thread && <button className="btn sm" onClick={async () => { if (await confirmBox({ title: "Delete this whole thread?", yes: "Delete", danger: true })) { onDelete(); onClose(); } }}>Delete thread</button>}
          <span className="grow" />
          <button className="btn sm ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </Pop>
  );
}
