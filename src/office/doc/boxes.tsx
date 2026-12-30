// Small dialogs: the words inside a text box (textbox.ts), bookmarks, and a cross-reference to a heading or a bookmark,
// its words or its page number (xref.ts).
import { useState } from "react";
import type { Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { Bookmark as BookmarkIcon, Link2, SquareDashed } from "lucide-react";
import { boxLines } from "./textbox";
import { bookmarks, refTargets } from "./xref";
import { clip, type PNode } from "./model";
import { addBookmark, insertCrossRef, placedBookmarks, removeBookmark, setBoxWords, type Placed } from "./doc-ops";

import { Dialog } from "../../components/Dialog";

export function TextBoxDialog({ editor, pos, xml, tracked, onClose }: { editor: Editor; pos: number; xml: string; tracked: boolean; onClose: () => void }) {
  const node = editor.state.doc.nodeAt(pos);
  const lines = Array.isArray(node?.attrs.edit) ? (node!.attrs.edit as string[]) : boxLines(xml);
  const [text, setText] = useState((lines ?? []).join("\n"));
  if (!node) return null;
  const save = () => { setBoxWords(editor, pos, text.split("\n"), xml); onClose(); };
  return (
    <Dialog title="Text Box" icon={<SquareDashed size={15} aria-hidden />} onClose={onClose} className="doc-setup" footer={<><span className="grow" /><button className="btn ghost" onClick={onClose}>Cancel</button>{lines !== null && <button className="btn primary" onClick={save}>Apply</button>}</>}>
          {lines === null
            ? <div className="banner">This text box holds more than plain words (a table, a picture, a field, a link, a comment or a tracked change). It's kept as it is; change it in Word.</div>
            : <label className="field"><span className="label">Its words, one paragraph per line</span>
              <textarea className="input doc-box-text" rows={6} autoFocus value={text} onChange={(e) => setText(e.target.value)} /></label>}
          <div className="dim" style={{ fontSize: 12, marginTop: 8 }}>The box keeps its place, size and look; the words take the box's first paragraph's formatting.{tracked ? " Track changes is on: the old words stay, struck through, inside the box, and the box can be changed again once that change is accepted or rejected." : ""}</div>
        </Dialog>
  );
}

export function BookmarkDialog({ editor, islands, tag, onClose }: { editor: Editor; islands: Record<string, string>; tag: string; onClose: () => void }) {
  const [, redraw] = useState(0);
  const [name, setName] = useState("");
  const [say, setSay] = useState("");
  const list = placedBookmarks(editor, islands), words = new Map(bookmarks(editor.getJSON() as PNode, islands).map((b) => [b.name, b.text]));
  const taken = list.find((b) => b.name.toLowerCase() === name.trim().toLowerCase());
  const add = () => {
    const why = addBookmark(editor, islands, tag, name); // (the same name again moves it, as in Word)
    if (why) { setSay(why); return; }
    setName(""); setSay(""); redraw((k) => k + 1);
  };
  const remove = (p: Placed) => { removeBookmark(editor, p); redraw((k) => k + 1); };
  const go = (p: Placed) => {
    const doc = editor.state.doc, a = Math.min(doc.content.size, p.start + 1), b = p.end !== null ? p.end : a;
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, a, Math.max(a, b))).scrollIntoView());
    editor.commands.focus();
    onClose();
  };
  return (
    <Dialog title="Bookmarks" icon={<BookmarkIcon size={15} aria-hidden />} onClose={onClose} className="doc-setup" footer={<><span className="grow" /><button className="btn ghost" onClick={onClose}>Close</button></>}>
          <label className="field"><span className="label">Name (marks the words selected, or the cursor's place)</span>
            <div style={{ display: "flex", gap: 6 }}>
              <input className="input" autoFocus value={name} placeholder="Budget_table" onChange={(e) => { setName(e.target.value); setSay(""); }} onKeyDown={(e) => { if (e.key === "Enter") add(); }} style={{ flex: 1 }} />
              <button className="btn primary" disabled={!name.trim()} onClick={add}>{taken ? "Move here" : "Add"}</button>
            </div></label>
          {say && <div className="banner" role="alert">{say}</div>}
          {list.length ? (
            <div className="doc-marks">
              {list.map((p) => (
                <div key={`${p.name}${p.start}`} className="doc-mark-row">
                  <span className="grow"><b>{p.name}</b>{words.get(p.name) ? <span className="dim"> · {clip(words.get(p.name)!, 60)}</span> : null}</span>
                  <button className="btn sm ghost" onClick={() => go(p)}>Go to</button>
                  <button className="btn sm ghost" onClick={() => remove(p)}>Delete</button>
                </div>
              ))}
            </div>
          ) : <div className="dim" style={{ fontSize: 12 }}>No bookmarks yet. Word's own hidden ones (for a table of contents, a cross-reference) aren't listed.</div>}
        </Dialog>
  );
}

/** `pages` lays the document out as the PDF does, filling in heading or bookmark pages. */
export function CrossRefDialog({ editor, islands, tag, pages, onClose }: { editor: Editor; islands: Record<string, string>; tag: string; pages: (o: { headingPages?: number[]; markPages?: Record<string, number> }) => Promise<unknown>; onClose: () => void }) {
  const doc = editor.getJSON() as PNode, targets = refTargets(doc, islands), marks = bookmarks(doc, islands);
  const [pick, setPick] = useState(targets.length ? "h0" : "b0");
  const [kind, setKind] = useState<"text" | "page">("text");
  const [busy, setBusy] = useState(false);
  const insert = async () => {
    setBusy(true);
    let page = 1;
    if (pick.startsWith("b")) {
      const b = marks[Number(pick.slice(1))];
      if (!b) return;
      const at: Record<string, number> = {};
      if (kind === "page") { await pages({ markPages: at }).catch(() => null); page = at[b.name] || 1; }
      insertCrossRef(editor, islands, tag, { bookmark: b.name }, kind, page);
    } else {
      const t = targets[Number(pick.slice(1))];
      if (!t) return;
      const all: number[] = [];
      if (kind === "page") { await pages({ headingPages: all }).catch(() => null); page = all[t.index] || 1; }
      insertCrossRef(editor, islands, tag, { heading: Number(pick.slice(1)) }, kind, page);
    }
    editor.commands.focus();
    onClose();
  };
  return (
    <Dialog title="Cross-reference" icon={<Link2 size={15} aria-hidden />} onClose={onClose} className="doc-setup" footer={<><span className="grow" /><button className="btn ghost" onClick={onClose}>Cancel</button>{(targets.length > 0 || marks.length > 0) && <button className="btn primary" disabled={busy} onClick={insert}>Insert</button>}</>}>
          {!targets.length && !marks.length ? <div className="banner">There's nothing to point at yet: use Heading 1–4 for the sections, or add a bookmark (Insert → Bookmark).</div> : <>
            <label className="field"><span className="label">To</span>
              <select className="select" value={pick} onChange={(e) => setPick(e.target.value)}>
                {targets.length > 0 && <optgroup label="Headings">{targets.map((t, i) => <option key={`h${i}`} value={`h${i}`}>{"\u2003".repeat(t.level - 1)}{clip(t.text, 80)}</option>)}</optgroup>}
                {marks.length > 0 && <optgroup label="Bookmarks">{marks.map((b, i) => <option key={`b${i}`} value={`b${i}`}>{b.name}{b.text ? ` · ${clip(b.text, 60)}` : ""}</option>)}</optgroup>}
              </select></label>
            <label className="field"><span className="label">Insert</span>
              <select className="select" value={kind} onChange={(e) => setKind(e.target.value as "text" | "page")}><option value="text">Its words</option><option value="page">Its page number</option></select></label>
            <div className="dim" style={{ fontSize: 12 }}>Word keeps it up to date when it updates fields (F9, or printing).</div>
          </>}
        </Dialog>
  );
}
