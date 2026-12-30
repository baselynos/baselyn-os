// Bookmarks (the outline) and page labels: shown, followed and edited. Both are part of the edit (undo works) and are
// written into the file when it saves (outline.ts); until they're changed, the file's own stay exactly as they were.
import { useState } from "react";
import { ArrowDown, ArrowUp, Bookmark as BookmarkIcon, BookmarkPlus, ExternalLink, IndentIncrease, IndentDecrease, Tag, Trash2 } from "lucide-react";
import { pageLabel, uid, type Bookmark, type LabelRange, type PageRef } from "./model.ts";
import { IconButton } from "../../components/ui";
import { Dialog } from "../../components/Dialog";
import { PanelHead } from "../panel";

type Path = number[];
const at = (list: Bookmark[], p: Path): Bookmark[] => p.slice(0, -1).reduce((l, i) => l[i].kids, list);
const clone = (l: Bookmark[]): Bookmark[] => l.map((b) => ({ ...b, kids: clone(b.kids) }));

export function BookmarksPanel({ marks, pages, current, labels, onJump, onChange, onClose }: { marks: Bookmark[]; pages: PageRef[]; current: number; labels: LabelRange[] | null; onJump: (i: number) => void; onChange: (l: Bookmark[]) => void; onClose: () => void }) {
  const [editing, setEditing] = useState<string | null>(null), [draft, setDraft] = useState("");
  const edit = (fn: (l: Bookmark[]) => void) => { const l = clone(marks); fn(l); onChange(l); };
  const idx = (b: Bookmark) => (b.page ? pages.findIndex((p) => p.id === b.page) : -1);
  const name = (i: number) => pageLabel(labels, i) || String(i + 1);
  const row = (b: Bookmark, p: Path): React.ReactNode => {
    const i = idx(b), last = at(marks, p).length - 1, k = p[p.length - 1];
    return (
      <div key={b.id} className="pdf-bm" style={{ paddingLeft: (p.length - 1) * 14 }}>
        <div className="pdf-bm-row">
          {editing === b.id
            ? <input className="input sm grow" value={draft} autoFocus onChange={(e) => setDraft(e.target.value)} onBlur={() => { edit((l) => { at(l, p)[k].title = draft.trim() || b.title; }); setEditing(null); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditing(null); }} aria-label="The bookmark's name" />
            : <button className="pdf-bm-title grow ellipsis" title={b.uri ?? (i >= 0 ? `Page ${name(i)}` : b.other ? "A jump this can't follow" : "No page")} disabled={i < 0 && !b.uri} onClick={() => (b.uri ? window.open(b.uri, "_blank", "noopener") : onJump(i))} onDoubleClick={() => { setEditing(b.id); setDraft(b.title); }}>
                {b.uri && <ExternalLink size={11} />} {b.title}{i >= 0 && <span className="dim mono"> {name(i)}</span>}</button>}
          <span className="pdf-bm-acts">
            <IconButton label="Move up" disabled={k === 0} onClick={() => edit((l) => { const a = at(l, p); [a[k - 1], a[k]] = [a[k], a[k - 1]]; })} icon={<ArrowUp size={12} />} />
            <IconButton label="Move down" disabled={k === last} onClick={() => edit((l) => { const a = at(l, p); [a[k + 1], a[k]] = [a[k], a[k + 1]]; })} icon={<ArrowDown size={12} />} />
            <IconButton label="Put it under the one above" disabled={k === 0} onClick={() => edit((l) => { const a = at(l, p), [x] = a.splice(k, 1); a[k - 1].kids.push(x); a[k - 1].open = true; })} icon={<IndentIncrease size={12} />} />
            <IconButton label="Move it out a level" disabled={p.length < 2} onClick={() => edit((l) => { const a = at(l, p), [x] = a.splice(k, 1), up = at(l, p.slice(0, -1)); up.splice(p[p.length - 2] + 1, 0, x); })} icon={<IndentDecrease size={12} />} />
            <IconButton label="Delete the bookmark (the bookmarks under it go too)" onClick={() => edit((l) => { at(l, p).splice(k, 1); })} icon={<Trash2 size={12} />} />
          </span>
        </div>
        {b.kids.map((c, j) => row(c, [...p, j]))}
      </div>
    );
  };
  return (
    <aside className="pdf-side pdf-sign pdf-bookmarks" aria-label="Bookmarks">
      <PanelHead icon={<BookmarkIcon size={14} />} title="Bookmarks" onClose={onClose} />
      <div className="pdf-side-body">
        <button className="btn sm" disabled={!pages[current]} onClick={() => { const b: Bookmark = { id: uid("bm"), title: `Page ${name(current)}`, page: pages[current].id, top: null, open: false, kids: [] }; onChange([...clone(marks), b]); setEditing(b.id); setDraft(b.title); }}><BookmarkPlus size={12} /> Add one for page {name(current)}</button>
        {!marks.length && <p className="dim pdf-note">This PDF has no bookmarks yet.</p>}
        <div>{marks.map((b, i) => row(b, [i]))}</div>
        <p className="dim pdf-note">Double-click a bookmark to rename it. They're saved in the file, so every reader's bookmarks panel shows them.</p>
      </div>
    </aside>
  );
}

const STYLES: [LabelRange["style"], string][] = [["D", "1, 2, 3"], ["r", "i, ii, iii"], ["R", "I, II, III"], ["a", "a, b, c"], ["A", "A, B, C"], ["", "No number (prefix only)"]];
export function LabelsDialog({ ranges, count, onChange, onClose }: { ranges: LabelRange[]; count: number; onChange: (r: LabelRange[]) => void; onClose: () => void }) {
  const set = (i: number, p: Partial<LabelRange>) => onChange(ranges.map((r, k) => (k === i ? { ...r, ...p } : r)));
  return (
    <Dialog title="Page Labels" icon={<Tag size={14} aria-hidden />} onClose={onClose} className="pdf-modal" bodyClassName="pdf-form" footer={<><span className="grow" /><button className="btn primary" onClick={onClose}>Done</button></>}>
          <p className="dim pdf-note">How readers number the pages: front matter in i, ii, iii, then 1, 2, 3 from where the book starts, or a prefix like A-1. Each range runs until the next one starts.</p>
          {ranges.map((r, i) => (
            <div key={i} className="pdf-row" style={{ justifyContent: "flex-start", alignItems: "end" }}>
              <label><span className="label">From page</span><input className="input pdf-num" type="number" min={1} max={count} value={r.start + 1} onChange={(e) => set(i, { start: Math.max(0, Math.min(count - 1, (+e.target.value || 1) - 1)) })} /></label>
              <label><span className="label">Numbers</span><select className="select" value={r.style} onChange={(e) => set(i, { style: e.target.value as LabelRange["style"] })}>{STYLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
              <label><span className="label">Prefix</span><input className="input" style={{ width: 80 }} value={r.prefix} onChange={(e) => set(i, { prefix: e.target.value })} /></label>
              <label><span className="label">Start at</span><input className="input pdf-num" type="number" min={1} value={r.first} onChange={(e) => set(i, { first: Math.max(1, Math.round(+e.target.value) || 1) })} /></label>
              <IconButton label="Remove this range" onClick={() => onChange(ranges.filter((_, k) => k !== i))} icon={<Trash2 size={13} />} />
            </div>
          ))}
          <div className="pdf-row" style={{ justifyContent: "flex-start" }}><button className="btn sm" onClick={() => onChange([...ranges, { start: ranges.length ? Math.min(count - 1, Math.max(...ranges.map((r) => r.start)) + 1) : 0, style: ranges.length ? "D" : "r", prefix: "", first: 1 }])}>Add a range</button></div>
          {ranges.length > 0 && <p className="pdf-note">Pages read: {Array.from({ length: Math.min(count, 8) }, (_, i) => pageLabel(ranges, i) || String(i + 1)).join(", ")}{count > 8 ? "…" : ""}</p>}
        </Dialog>
  );
}
