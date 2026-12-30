// The page rail of the PDF editor: a thumbnail of every page (click to jump), and, when the file can be edited, the
// page operations: reorder (drag, or up / down), rotate, delete, add a blank page, bring in pages of another PDF,
// merge whole PDFs, extract pages to a new file.
// Nothing here touches the file: each action changes the page list in the edit model (undoable); ops.ts does the real
// work, in place, when the PDF is saved.
import { memo, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, FileOutput, FilePlus, Files, Plus, RotateCw, Trash2 } from "lucide-react";
import { openMenu } from "../../components/ContextMenu";
import { pageTurn, parseRange, type PageRef } from "./model.ts";
import { Thumb, type Pdf } from "./view.tsx";
import { IconButton } from "../../components/ui";
import { Dialog } from "../../components/Dialog";
import { PanelHead } from "../panel";

export type PageActions = {
  move: (from: number, to: number) => void;
  turn: (ids: string[] | null, by: number) => void;
  remove: (ids: string[]) => void;
  blank: (at: number) => void;
  insert: (at: number) => void;   // pick another PDF, choose pages
  merge: () => void;              // pick PDFs, append them whole
  extract: (ids: string[]) => void;
};

export const Rail = memo(function Rail({ pages, docs, current, viewRot, picked, onPick, onJump, act, sheet, onClose, label }: {
  pages: PageRef[]; docs: Record<string, Pdf>; current: number; viewRot: number; label?: (i: number) => string;
  picked: string[]; onPick: (ids: string[]) => void; onJump: (index: number) => void;
  act: PageActions | null; sheet: boolean; onClose: () => void;
}) {
  const [drag, setDrag] = useState<number | null>(null), [over, setOver] = useState<number | null>(null), list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector(".pdf-thumb.now")?.scrollIntoView({ block: "nearest" }); }, [current]);
  const ids = picked.length ? picked : pages[current] ? [pages[current].id] : [];
  const at = (id: string) => pages.findIndex((p) => p.id === id);
  const click = (e: React.MouseEvent, i: number) => {
    const id = pages[i].id;
    if (act && (e.metaKey || e.ctrlKey)) onPick(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
    else if (act && e.shiftKey) { const a = picked.length ? at(picked[picked.length - 1]) : current, [lo, hi] = a < i ? [a, i] : [i, a]; onPick(pages.slice(lo, hi + 1).map((p) => p.id)); }
    else { onPick(act ? [id] : []); onJump(i); if (sheet) onClose(); }
  };
  const one = ids.length === 1 ? at(ids[0]) : -1;
  return (
    <aside className={`pdf-side pdf-rail${act ? " edit" : ""}`} aria-label="Pages">
      <PanelHead icon={<Files size={14} />} title="Pages" help={act ? "Drag a page to move it. ⌘-click picks several." : undefined} count={pages.length} onClose={onClose} closeLabel="Hide the pages" />
      {act && (
        <div className="pdf-rail-acts">
          <IconButton label="Move the page up" title="Move up" disabled={one <= 0} onClick={() => act.move(one, one - 1)} icon={<ArrowUp size={14} />} />
          <IconButton label="Move the page down" title="Move down" disabled={one < 0 || one >= pages.length - 1} onClick={() => act.move(one, one + 1)} icon={<ArrowDown size={14} />} />
          <IconButton label="Rotate" title={ids.length > 1 ? "Rotate these pages" : "Rotate this page"} onClick={(e) => openMenu(e, [{ label: ids.length > 1 ? `Rotate ${ids.length} pages right` : "Rotate this page right", onClick: () => act.turn(ids, 90) }, { label: ids.length > 1 ? `Rotate ${ids.length} pages left` : "Rotate this page left", onClick: () => act.turn(ids, 270) }, "sep", { label: "Rotate all pages right", onClick: () => act.turn(null, 90) }, { label: "Rotate all pages left", onClick: () => act.turn(null, 270) }], "Rotate pages")} icon={<RotateCw size={14} />} />
          <IconButton label="Add pages" onClick={(e) => { const where = one >= 0 ? one + 1 : pages.length; openMenu(e, [{ label: "Blank page", hint: one >= 0 ? `after page ${one + 1}` : "at the end", onClick: () => act.blank(where) }, { label: "Pages from another PDF…", onClick: () => act.insert(where) }, { label: "Merge PDFs (add whole files at the end)…", onClick: () => act.merge() }], "Add pages"); }} icon={<Plus size={14} />} />
          <IconButton label="Extract to a new PDF" onClick={() => act.extract(ids)} icon={<FileOutput size={14} />} />
          <IconButton label="Delete" title={ids.length > 1 ? `Delete ${ids.length} pages` : "Delete this page"} disabled={ids.length >= pages.length} onClick={() => { act.remove(ids); onPick([]); }} icon={<Trash2 size={14} />} />
        </div>
      )}
      <div className="pdf-thumbs" ref={list} onDragOver={(e) => { if (drag !== null) e.preventDefault(); }}>
        {pages.map((p, i) => (
          <button key={p.id} className={`pdf-thumb${i === current ? " now" : ""}${picked.includes(p.id) ? " picked" : ""}${over === i && drag !== null && drag !== i ? (drag < i ? " drop-after" : " drop-before") : ""}`}
            onClick={(e) => click(e, i)} aria-label={`Page ${i + 1}`} aria-current={i === current ? "page" : undefined}
            draggable={!!act} onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(i + 1)); }}
            onDragOver={(e) => { if (drag !== null) { e.preventDefault(); setOver(i); } }} onDragEnd={() => { setDrag(null); setOver(null); }}
            onDrop={(e) => { e.preventDefault(); if (act && drag !== null && drag !== i) act.move(drag, i); setDrag(null); setOver(null); }}>
            <Thumb pdf={p.src === "blank" ? null : docs[p.src] ?? null} index={p.index} turn={pageTurn(p) + viewRot} box={p.box} />
            <span className="mono">{label?.(i) || i + 1}{p.src !== "base" && <i title={p.src === "blank" ? "A blank page added here" : "From another PDF"}> +</i>}</span>
          </button>
        ))}
      </div>
    </aside>
  );
});

/** After another PDF was picked: which of its pages, and where they go. */
export function InsertDialog({ name, count, pageCount, at, onInsert, onClose }: { name: string; count: number; pageCount: number; at: number; onInsert: (which: number[], at: number) => void; onClose: () => void }) {
  const [range, setRange] = useState(`1-${count}`), [where, setWhere] = useState(String(Math.min(at, pageCount)));
  const which = parseRange(range, count);
  return (
    <Dialog title="Pages from Another PDF" icon={<FilePlus size={14} aria-hidden />} onClose={onClose} className="pdf-modal" bodyClassName="pdf-form" footer={<><span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!which} onClick={() => which && onInsert(which, +where)}>Insert</button></>}>
          <p><b className="ellipsis">{name}</b> <span className="dim">· {count} page{count === 1 ? "" : "s"}</span></p>
          <label><span className="label">Which pages</span><input className="input" value={range} onChange={(e) => setRange(e.target.value)} placeholder="1-3, 5" autoFocus aria-invalid={!which} />
            <span className="dim pdf-note">{which ? `${which.length} page${which.length === 1 ? "" : "s"} will be added.` : `Write page numbers from 1 to ${count}, like 1-3, 5.`}</span></label>
          <label><span className="label">Where</span>
            <select className="select" value={where} onChange={(e) => setWhere(e.target.value)}>
              <option value="0">At the start</option>
              {Array.from({ length: pageCount }, (_, i) => <option key={i} value={i + 1}>{i + 1 === pageCount ? `At the end (after page ${pageCount})` : `After page ${i + 1}`}</option>)}
            </select></label>
          <p className="dim pdf-note">The pages are copied in as they look. Their form fields come along and can be filled once this file is saved and opened again; this PDF's own form keeps working.</p>
        </Dialog>
  );
}
