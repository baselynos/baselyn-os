// The Redact panel: mark areas (drag a box, or select text, with the Redact tool) or find words and mark every hit,
// review the marks, then apply. Applying writes a new file (redact.ts does the work in the worker) and never touches
// this one. The marks live on screen only: they aren't saved into this file, so it can't be mistaken for a redacted one.
import { useState, type CSSProperties } from "react";
import { EyeOff, Loader2, Search, Trash2 } from "lucide-react";
import { viewMatrix, at, type PageRef, type Rect } from "./model.ts";
import type { RedactReport } from "./redact.ts";
import { IconButton } from "../../components/ui";
import { Dialog } from "../../components/Dialog";
import { PanelHead } from "../panel";

export type RedactBox = { id: string; page: string; rects: Rect[]; label: string };
/** `pictures`: every redacted page becomes a picture; `dpi`: how sharp a page made into a picture is. */
/** `keepTitle` / `keepHidden`: what a redacted copy can keep on request (off unless ticked). `keepInteractive`: keep
 *  links, bookmarks and form fields instead of flattening the copy (less safe; the title can only be kept then). */
export type RedactChoice = { color: string; keepTitle: boolean; keepHidden: boolean; keepInteractive: boolean; pictures: boolean; dpi: number };
const DPIS = [150, 300, 600];
const COLORS: [string, string][] = [["#000000", "Black"], ["#ffffff", "White"], ["#7f7f7f", "Grey"]];

export function RedactPanel({ marks, pages, busy, onFind, onRemove, onClear, onApply, onClose }: {
  marks: RedactBox[]; pages: PageRef[]; busy: string;
  onFind: (words: string[], inside: boolean) => Promise<number>; onRemove: (id: string) => void; onClear: () => void; onApply: (c: RedactChoice) => void; onClose: () => void;
}) {
  const [q, setQ] = useState(""), [found, setFound] = useState<string | null>(null), [color, setColor] = useState("#000000"), [keepTitle, setKeepTitle] = useState(false), [keepHidden, setKeepHidden] = useState(false), [pictures, setPictures] = useState(false), [dpi, setDpi] = useState(300), [inside, setInside] = useState(false), [keepInteractive, setKeepInteractive] = useState(false);
  const find = async () => {
    const words = q.split(/\n|;/).map((w) => w.trim()).filter(Boolean);
    if (!words.length) return;
    const n = await onFind(words, inside);
    setFound(n ? `Marked ${n} place${n === 1 ? "" : "s"}.` : "Not found. Text in a scanned page can't be searched: mark it with a box.");
  };
  const pageNo = (id: string) => pages.findIndex((p) => p.id === id) + 1;
  const sorted = [...marks].sort((a, b) => pageNo(a.page) - pageNo(b.page));
  return (
    <aside className="pdf-side pdf-sign pdf-redact-panel" aria-label="Redact">
      <PanelHead icon={<EyeOff size={14} />} title="Redact" onClose={onClose} />
      <div className="pdf-side-body">
        <p className="pdf-note">Mark what has to go: select text or drag a box over anything on the page. Applying takes the text, pictures and shapes under the marks out of a new copy of this PDF, for good, and draws a box in their place.</p>
        <form className="pdf-make" onSubmit={(e) => { e.preventDefault(); void find(); }}>
          <span className="label">Find words and mark every one</span>
          <input className="input" value={q} onChange={(e) => { setQ(e.target.value); setFound(null); }} placeholder="A name, a number…" aria-label="Words to find" />
          <span className="dim pdf-note">Separate several with a semicolon. Case and spacing don't matter. Whole words only: "John" doesn't find "Johnson".</span>
          <label><input type="checkbox" checked={inside} onChange={(e) => { setInside(e.target.checked); setFound(null); }} /> Match inside words too</label>
          <button className="btn sm" disabled={!q.trim() || !!busy}><Search size={12} /> Find and mark</button>
          {found && <span className="pdf-note" role="status">{found}</span>}
        </form>
        <div className="pdf-redact-list">
          <div className="pdf-row" style={{ justifyContent: "space-between" }}><span className="label">Marks</span>{marks.length > 0 && <button className="btn sm ghost" onClick={onClear}>Clear all</button>}</div>
          {!marks.length && <span className="dim pdf-note">None yet.</span>}
          {sorted.map((m) => (
            <div key={m.id} className="pdf-redact-item">
              <span className="mono dim">p. {pageNo(m.page)}</span><span className="ellipsis grow" title={m.label}>{m.label}</span>
              <IconButton label={`Remove the mark on page ${pageNo(m.page)}`} onClick={() => onRemove(m.id)} icon={<Trash2 size={13} />} />
            </div>
          ))}
        </div>
        <div className="pdf-with">
          <span className="label">Box colour</span>
          <span className="pdf-swatches" role="radiogroup" aria-label="Box colour">{COLORS.map(([c, name]) => <button key={c} className={`pdf-swatch${color === c ? " on" : ""}`} style={{ "--swatch": c } as CSSProperties} onClick={() => setColor(c)} aria-label={name} aria-pressed={color === c} />)}</span>
          <span className="pdf-note" role="note">{keepInteractive
            ? "Links, bookmarks and form fields stay in the copy."
            : "The redacted copy is flattened: form fields, comments and links become part of the page, and bookmarks, links and page labels are removed. That's the safe way to share a redacted file."}</span>
          <span className="dim pdf-note">It's a new file made from scratch. Attachments, page thumbnails, accessibility tags, layers, scripts and the document's properties are not kept in a redacted copy. Hidden content is taken out too, unless you tick below.</span>
          <label><input type="checkbox" checked={keepInteractive} onChange={(e) => { setKeepInteractive(e.target.checked); if (!e.target.checked) setKeepTitle(false); }} /> Keep links, bookmarks and form fields (less safe)</label>
          {keepInteractive && <>
            <span className="dim pdf-note">Words under your boxes are also removed from these when we can match them; check the copy before you share it. A link, bookmark, label or form value holding them is replaced or cleared whole (a link stops being clickable). If a comment or field under a box draws text whose words can't be read, the copy is flattened anyway, and you're told why.</span>
            <label><input type="checkbox" checked={keepTitle} onChange={(e) => setKeepTitle(e.target.checked)} /> Keep the document's title (nothing else from its properties)</label>
          </>}
          <label><input type="checkbox" checked={keepHidden} onChange={(e) => setKeepHidden(e.target.checked)} /> Keep hidden content: invisible text (it makes a scan searchable) and anything outside the visible page{keepInteractive ? ", hidden layers and hidden comments" : " (a flattened copy never keeps hidden layers or comments)"}</label>
          <label><input type="checkbox" checked={pictures} onChange={(e) => setPictures(e.target.checked)} /> Make every redacted page a picture: nothing can be left under a box, but those pages' text can no longer be selected or searched</label>
          <label className="pdf-row">Pages made into pictures: <select className="input" value={dpi} onChange={(e) => setDpi(Number(e.target.value))} aria-label="How sharp pages made into pictures are">{DPIS.map((v) => <option key={v} value={v}>{v} dpi{v === 300 ? " (print)" : v === 150 ? " (smaller)" : " (sharpest)"}</option>)}</select></label>
          <span className="dim pdf-note">The new file is checked with a second reader before it's saved. A page that uses something this can't take apart exactly (a pattern, a shading, a Type 3 font…), or that the check doesn't pass, becomes a picture, and you're told which.</span>
        </div>
        <button className="btn primary" disabled={!!busy} onClick={() => onApply({ color, keepTitle: keepInteractive && keepTitle, keepHidden, keepInteractive, pictures, dpi })}>{busy ? <Loader2 size={12} className="spin" /> : <EyeOff size={12} />} Apply and save as a new file</button>
        <p className="dim pdf-note">The new file is called "… (redacted).pdf", next to this one. This PDF isn't changed, and the marks aren't saved in it.</p>
      </div>
    </aside>
  );
}

/** The marks over one page: outlined boxes with a light fill, so what's under them still shows until they're applied. */
export function RedactMarks({ page, turn, scale, marks }: { page: PageRef; turn: number; scale: number; marks: RedactBox[] }) {
  const m = viewMatrix(page.box, turn, scale);
  return (
    <svg className="pdf-redacts" aria-hidden>
      {marks.flatMap((k) => k.rects.map((r, i) => {
        const [x0, y0] = at(m, r[0], r[1]), [x1, y1] = at(m, r[0] + r[2], r[1] + r[3]);
        return <rect key={`${k.id}:${i}`} x={Math.min(x0, x1)} y={Math.min(y0, y1)} width={Math.abs(x1 - x0)} height={Math.abs(y1 - y0)} />;
      }))}
    </svg>
  );
}

/** What applying did, after the new file is saved. */
export function RedactedDialog({ name, where, lines, onOpen, onClose }: { name: string; where: string; lines: { removed: string[]; kept: string[]; pictures?: string | null }; onOpen: (() => void) | null; onClose: () => void }) {
  return (
    <Dialog title="Redacted copy saved" icon={<EyeOff size={14} aria-hidden />} onClose={onClose} className="pdf-modal" bodyClassName="pdf-form" footer={<><span className="grow" /><button className="btn" onClick={onClose}>Done</button>{onOpen && <button className="btn primary" onClick={() => { onClose(); onOpen(); }}>Open the redacted copy</button>}</>}>
          <p><b>{name}</b> is in {where}. It's a new file, made from scratch with only the pages and what belongs on them. A second reader checked it before it was saved: no text and nothing drawn is left under the boxes.</p>
          {lines.pictures && <p className="pdf-callout" role="note"><b>{lines.pictures}</b></p>}
          <p className="pdf-note">Attachments, page thumbnails and accessibility tags are not kept in a redacted copy.</p>
          {lines.removed.length > 0 && <div><span className="label">Taken out</span><ul className="pdf-names">{lines.removed.map((l, i) => <li key={i}>{l}</li>)}</ul></div>}
          {lines.kept.length > 0 && <div><span className="label">Good to know</span><ul className="pdf-names">{lines.kept.map((l, i) => <li key={i}>{l}</li>)}</ul></div>}
          <p className="dim pdf-note">Check the new file before you send it: a word that's part of a picture of a page (a scan) is only found if you marked it with a box.</p>
        </Dialog>
  );
}
export const redactStyle = (show: boolean): CSSProperties => (show ? {} : { display: "none" });
export type { RedactReport };
