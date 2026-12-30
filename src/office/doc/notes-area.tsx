// The notes under the text: footnotes after a short rule, then endnotes, each numbered the way the document numbers
// them (notes.ts) and edited in a small editor of its own (the document's own schema, so its runs and islands keep
// their source). Inserting one puts its reference at the cursor and opens its words; deleting one takes both away.
import { useEffect, useMemo, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { Trash2 } from "lucide-react";
import { docEditor, islandIds, stripForeign } from "./extensions";
import { clipboardProps } from "./clipboard";
import type { TrackOptions } from "./track";
import { noteNumbers, notesInOrder, type DocNote, type NotePr } from "./notes";
import { insertNote, removeNoteRef } from "./doc-ops";
import type { PNode } from "./model";

export { insertNote, removeNoteRef }; // (doc-ops.ts: the same actions the tests run)

export function NotesArea({ editor, tag, notes, pr, track, islands, onChange, readOnly, fresh }: { editor: Editor; tag: string; notes: Record<string, DocNote>; pr?: NotePr; track: TrackOptions; islands: () => Record<string, string>; onChange: (nid: string, content: PNode[] | null) => void; readOnly: boolean; fresh: string | null }) {
  const [rev, setRev] = useState(0);
  useEffect(() => { const on = () => setRev((r) => r + 1); editor.on("update", on); return () => { editor.off("update", on); }; }, [editor]);
  const { list, labels } = useMemo(() => { const doc = editor.getJSON() as PNode; return { list: notesInOrder(doc, notes), labels: noteNumbers(doc, pr) }; }, [editor, notes, pr, rev]);
  if (!list.length) return null;
  const foot = list.filter((n) => n.kind === "footnote"), end = list.filter((n) => n.kind === "endnote");
  const row = (n: DocNote) => (
    <div className="doc-note" key={n.nid}>
      <span className="doc-note-n">{labels.get(n.nid)}</span>
      <NoteEditor note={n} tag={tag} track={track} islands={islands} readOnly={readOnly} focus={fresh === n.nid} onChange={(c) => onChange(n.nid, c)} />
      {!readOnly && <button className="doc-note-del" contentEditable={false} title={`Delete this ${n.kind} and its number in the text`} onMouseDown={(e) => e.preventDefault()} onClick={() => removeNoteRef(editor, n.nid)}><Trash2 size={11} /></button>}
    </div>
  );
  return (
    <div className="doc-notes" aria-label="Notes">
      {foot.length > 0 && <div className="doc-notes-group"><hr className="doc-notes-rule" />{foot.map(row)}</div>}
      {end.length > 0 && <div className="doc-notes-group"><hr className="doc-notes-rule" /><div className="doc-notes-head">Endnotes</div>{end.map(row)}</div>}
    </div>
  );
}

function NoteEditor({ note, tag, track, islands, readOnly, focus, onChange }: { note: DocNote; tag: string; track: TrackOptions; islands: () => Record<string, string>; readOnly: boolean; focus: boolean; onChange: (content: PNode[]) => void }) {
  // copy, cut and paste as the text's (clipboard.ts): a note holds no note number or comment of the text's, and a kept
  // piece from elsewhere comes as a copy (one with pictures or links of another part's stays out)
  const clip = useMemo(() => clipboardProps({ where: () => ({ tag, source: `note:${note.nid}`, part: note.kind, notes: {}, comments: [], islands: islands() }), add: () => {} }), [note.nid, tag]);
  const ed = useEditor({
    // the document's own Track changes: a note's words are recorded as the text's are
    extensions: docEditor(track, { islands }), content: { type: "doc", content: note.content.length ? note.content : [{ type: "paragraph" }] }, editable: !readOnly,
    editorProps: {
      attributes: { class: "doc-content doc-note-text", "aria-label": `${note.kind === "endnote" ? "Endnote" : "Footnote"} text` },
      transformCopied: clip.transformCopied, clipboardSerializer: clip.clipboardSerializer, handlePaste: clip.handlePaste, handleDrop: (v, e, s, moved) => clip.handleDrop(v, e as DragEvent, s, moved),
      transformPasted: (slice, view) => stripForeign(slice, tag, islandIds(view.state.doc)),
    },
    onUpdate: ({ editor }) => onChange((editor.getJSON().content ?? []) as PNode[]),
  }, [note.nid]);
  useEffect(() => { if (ed && focus) ed.commands.focus("end"); }, [ed, focus]);
  return <EditorContent editor={ed} className="doc-note-body" />;
}
