// The document editor's dialogs: page setup (what Word keeps in Layout + the Normal style) and the find & replace bar.
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { CaseSensitive, ChevronDown, ChevronUp, Settings2, X } from "lucide-react";
import { findKey } from "./extensions";
import { FONTS, LINE_HEIGHTS, PAGES, PRESETS, SIZES, cleanSettings, type DocSettings, type NumberSpot } from "./model";
import { IconButton } from "../../components/ui";
import { Dialog } from "../../components/Dialog";

const SPOTS: [NumberSpot, string][] = [["none", "No page numbers"], ["header-right", "Top right"], ["header-center", "Top centre"], ["header-left", "Top left"], ["footer-center", "Bottom centre"], ["footer-right", "Bottom right"], ["footer-left", "Bottom left"]];

export function PageSetup({ settings, onChange, onClose, plain, sections = 1 }: { settings: DocSettings; onChange: (s: DocSettings) => void; onClose: () => void; plain: string | null; sections?: number }) {
  const [f, setF] = useState(settings);
  const set = (p: Partial<DocSettings>) => setF((x) => cleanSettings({ ...x, ...p }));
  const margin = (k: keyof DocSettings["margins"], v: string) => set({ margins: { ...f.margins, [k]: Number(v) } });
  const num = (v: string, d: number) => (v === "" || !isFinite(Number(v)) ? d : Number(v));
  const save = () => { onChange(cleanSettings(f)); onClose(); };
  return (
    <Dialog title="Page Setup" icon={<Settings2 size={15} aria-hidden />} onClose={onClose} className="doc-setup" footer={<><span className="grow" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Apply</button></>}>
          {plain && <div className="banner" style={{ marginBottom: 12 }}>{plain}</div>}
          <div className="field"><span className="label">Start from</span>
            <div className="doc-presets">{PRESETS.map((p) => <button key={p.id} className="btn sm" title={p.hint} onClick={() => set(p.set)}>{p.name}</button>)}</div>
          </div>
          <div className="doc-grid">
            <label className="field"><span className="label">Paper</span>
              <select className="select" value={f.page} onChange={(e) => set({ page: e.target.value as DocSettings["page"] })}>{Object.entries(PAGES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
            <div className="field"><span className="label">Margins (inches)</span>
              <div className="doc-margins">{(["top", "bottom", "left", "right"] as const).map((k) => (
                <label key={k}><span>{k}</span><input className="input" type="number" min={0.25} max={3} step={0.05} value={f.margins[k]} onChange={(e) => margin(k, e.target.value)} /></label>
              ))}</div></div>
            <label className="field"><span className="label">Font</span>
              <select className="select" value={f.font} onChange={(e) => set({ font: e.target.value })}>{[...new Set([f.font, ...FONTS])].map((x) => <option key={x}>{x}</option>)}</select></label>
            <label className="field"><span className="label">Size</span>
              <select className="select" value={f.size} onChange={(e) => set({ size: Number(e.target.value) })}>{[...new Set([f.size, ...SIZES])].sort((a, b) => a - b).map((x) => <option key={x} value={x}>{x} pt</option>)}</select></label>
            <label className="field"><span className="label">Line spacing</span>
              <select className="select" value={f.lineHeight} onChange={(e) => set({ lineHeight: Number(e.target.value) })}>{[...new Set([f.lineHeight, ...LINE_HEIGHTS])].sort((a, b) => a - b).map((x) => <option key={x} value={x}>{x === 1 ? "Single" : x === 2 ? "Double" : x}</option>)}</select></label>
            <label className="field"><span className="label">Space after a paragraph (pt)</span>
              <input className="input" type="number" min={0} max={72} value={f.spaceAfter} onChange={(e) => set({ spaceAfter: num(e.target.value, 0) })} /></label>
            <label className="field"><span className="label">First-line indent (inches)</span>
              <input className="input" type="number" min={0} max={2} step={0.25} value={f.indentFirst / 72} onChange={(e) => set({ indentFirst: num(e.target.value, 0) * 72 })} /></label>
            <label className="field"><span className="label">Page numbers</span>
              <select className="select" value={f.pageNumber} onChange={(e) => set({ pageNumber: e.target.value as NumberSpot })}>{SPOTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="field"><span className="label">Before the number</span>
              <input className="input" value={f.pageNumberPrefix} maxLength={60} placeholder="MLA: your last name and a space" title="MLA puts your last name before the page number: “Rivera 3”" onChange={(e) => setF({ ...f, pageNumberPrefix: e.target.value })} /></label>
            <label className="field"><span className="label">Header text</span><input className="input" value={f.header} maxLength={200} onChange={(e) => setF({ ...f, header: e.target.value })} /></label>
            <label className="field"><span className="label">Footer text</span><input className="input" value={f.footer} maxLength={200} onChange={(e) => setF({ ...f, footer: e.target.value })} /></label>
            <label className="doc-check"><input type="checkbox" checked={f.titlePage} onChange={(e) => set({ titlePage: e.target.checked })} /> Title page: no header, footer or number on page 1</label>
            <label className="field"><span className="label">Orientation</span>
              <select className="select" value={f.landscape ? "l" : "p"} onChange={(e) => set({ landscape: e.target.value === "l" })}><option value="p">Portrait</option><option value="l">Landscape</option></select></label>
            <label className="field"><span className="label">Columns</span>
              <select className="select" value={f.columns} onChange={(e) => set({ columns: Number(e.target.value) })} title="Shown in the PDF and in Word; the editor shows one column">{[1, 2, 3].map((n) => <option key={n} value={n}>{n === 1 ? "One" : n === 2 ? "Two" : "Three"}</option>)}</select></label>
            {plain === null && <>
              <label className="doc-check"><input type="checkbox" checked={f.evenOdd} onChange={(e) => set({ evenOdd: e.target.checked })} /> Different odd and even pages</label>
              {f.evenOdd && <label className="field"><span className="label">Even-page header text</span><input className="input" value={f.headerEven} maxLength={200} onChange={(e) => setF({ ...f, headerEven: e.target.value })} /></label>}
              {f.evenOdd && <label className="field"><span className="label">Even-page footer text</span><input className="input" value={f.footerEven} maxLength={200} onChange={(e) => setF({ ...f, footerEven: e.target.value })} /></label>}
            </>}
            {sections > 1 && <div className="dim" style={{ gridColumn: "1 / -1", fontSize: 12 }}>This document has {sections} sections: orientation, columns and the title page here are the last section's. Click a section break to set the others.</div>}
          </div>
        </Dialog>
  );
}

export function FindBar({ editor, onClose, canReplace }: { editor: Editor; onClose: () => void; canReplace: boolean }) {
  const [q, setQ] = useState(() => { const { from, to } = editor.state.selection; const t = editor.state.doc.textBetween(from, to, " "); return t.length < 80 ? t : ""; });
  const [r, setR] = useState("");
  const [matchCase, setCase] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const st = findKey.getState(editor.state);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  useEffect(() => { editor.commands.setFind(q, matchCase); }, [q, matchCase]);
  useEffect(() => () => { editor.commands.setFind(""); }, []);
  // keep the current match in view
  useEffect(() => {
    const m = st?.matches[st.index];
    if (!m) return;
    try { const el = editor.view.domAtPos(m.from).node as Node; (el.nodeType === 1 ? (el as Element) : el.parentElement)?.scrollIntoView({ block: "center", behavior: "smooth" }); } catch {}
  }, [st?.index, st?.matches.length, st?.query]);
  const step = (dir: 1 | -1) => editor.commands.findStep(dir);
  return (
    <div className="doc-find-bar" role="search" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); editor.commands.focus(); } }}>
      <input ref={input} className="input sm" placeholder="Find" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); } }} aria-label="Find" />
      <span className="mono dim doc-find-n">{q ? (st?.matches.length ? `${st.index + 1} of ${st.matches.length}` : "none") : ""}</span>
      <IconButton label="Match case" onClick={() => setCase(!matchCase)} pressed={matchCase} icon={<CaseSensitive size={15} />} />
      <IconButton label="Previous (Shift+Enter)" disabled={!st?.matches.length} onClick={() => step(-1)} icon={<ChevronUp size={15} />} />
      <IconButton label="Next (Enter)" disabled={!st?.matches.length} onClick={() => step(1)} icon={<ChevronDown size={15} />} />
      {canReplace && <>
        <input className="input sm" placeholder="Replace with" value={r} onChange={(e) => setR(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); editor.commands.replaceFound(r); } }} aria-label="Replace with" />
        <button className="btn sm" disabled={!st?.matches.length} onClick={() => editor.commands.replaceFound(r)}>Replace</button>
        <button className="btn sm" disabled={!st?.matches.length} onClick={() => editor.commands.replaceFound(r, true)}>All</button>
      </>}
      <IconButton label="Close" keys="Esc" onClick={onClose} icon={<X size={14} />} />
    </div>
  );
}
