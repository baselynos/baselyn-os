// Sections in the editor: the bar after a paragraph that ends one ("Section break · next page · 2 columns"), inserting a
// break, and the dialog that sets a section's layout — how it starts, portrait or landscape, columns, a different first
// page. A section's layout lives on the paragraph that ends it (the `sect` attribute, its sectPr in the file); the last
// section's is the document's own (page setup). §17.6: a sectPr's type says how *its* section starts.
import { useState } from "react";
import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PmNode } from "@tiptap/pm/model";
import { Columns2 } from "lucide-react";
import { sectOf, type DocSettings, type SectProps, type SectType } from "./model";
import { breaks, insertBreak, lastSect } from "./doc-ops";

import { Dialog } from "../../components/Dialog";

export const START: Record<SectType, string> = { nextPage: "Next page", continuous: "Continuous", evenPage: "Next even page", oddPage: "Next odd page", nextColumn: "Next column" };
export { breaks, insertBreak, lastSect }; // (doc-ops.ts: the same actions the tests run)
const label = (next: SectProps, own: SectProps) => [`Section break · ${START[next.type].toLowerCase()}`, own.landscape ? "landscape" : "", own.cols > 1 ? `${own.cols} columns` : "", own.titlePage ? "own first page" : ""].filter(Boolean).join(" · ");

const key = new PluginKey<DecorationSet>("docSectionBreaks");
/** The bars that show where sections end; clicking one asks for that section's layout (onOpen gets its position). */
export const SectionBars = Extension.create<{ last: () => SectProps; onOpen: (pos: number) => void }>({
  name: "docSectionBars",
  addOptions() { return { last: () => ({ type: "nextPage", landscape: false, cols: 1, colSpace: 36, titlePage: false }), onOpen: () => {} }; },
  addProseMirrorPlugins() {
    const { last, onOpen } = this.options;
    const deco = (doc: PmNode) => DecorationSet.create(doc, breaks(doc, last()).map((b) => Decoration.widget(b.pos + b.node.nodeSize, () => {
      const el = document.createElement("div");
      el.className = "doc-sectbreak";
      el.contentEditable = "false";
      el.title = "Set this section's layout";
      const span = document.createElement("span");
      span.textContent = label(b.next, b.props);
      el.append(span);
      el.addEventListener("mousedown", (e) => { e.preventDefault(); onOpen(b.pos); });
      return el;
    }, { side: -1, key: `sect-${b.pos}-${label(b.next, b.props)}` })));
    return [new Plugin({ key, state: { init: (_, st) => deco(st.doc), apply: (tr, old) => (tr.docChanged || tr.getMeta(key) ? deco(tr.doc) : old) }, props: { decorations(st) { return key.getState(st); } } })];
  },
});
/** Redraw the bars (the last section's layout changed in page setup). */
export const refreshBars = (editor: Editor) => editor.view.dispatch(editor.state.tr.setMeta(key, true));

/** The layout of the section that ends at `pos`, and how the next one starts. */
export function SectionDialog({ editor, pos, settings, onSettings, onClose }: { editor: Editor; pos: number; settings: DocSettings; onSettings: (p: Partial<DocSettings>) => void; onClose: () => void }) {
  const all = breaks(editor.state.doc, lastSect(settings));
  const i = all.findIndex((b) => b.pos === pos), b = all[i];
  const [f, setF] = useState<SectProps | null>(b ? { ...b.props } : null);
  const [next, setNext] = useState<SectType>(b ? b.next.type : "nextPage");
  if (!b || !f) return null;
  const apply = () => {
    const tr = editor.state.tr.setNodeMarkup(b.pos, undefined, { ...b.node.attrs, sect: f });
    const after = all[i + 1];
    if (after) tr.setNodeMarkup(after.pos, undefined, { ...after.node.attrs, sect: { ...after.props, type: next } });
    editor.view.dispatch(tr);
    if (!after && next !== settings.sectType) onSettings({ sectType: next });
    onClose();
  };
  const remove = () => { editor.view.dispatch(editor.state.tr.setNodeMarkup(b.pos, undefined, { ...b.node.attrs, sect: null })); onClose(); };
  return (
    <Dialog title={<>Section {i + 1}</>} icon={<Columns2 size={15} aria-hidden />} onClose={onClose} className="doc-setup" footer={<><button className="btn ghost" onClick={remove} title="Join this section with the next one">Remove the break</button><span className="grow" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={apply}>Apply</button></>}>
          <div className="doc-grid">
            <label className="field"><span className="label">This section starts on</span>
              <select className="select" value={f.type} disabled={i === 0} title={i === 0 ? "The first section starts the document" : undefined} onChange={(e) => setF({ ...f, type: e.target.value as SectType })}>{Object.entries(START).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label className="field"><span className="label">The next section starts on</span>
              <select className="select" value={next} onChange={(e) => setNext(e.target.value as SectType)}>{Object.entries(START).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label className="field"><span className="label">Orientation</span>
              <select className="select" value={f.landscape ? "l" : "p"} onChange={(e) => setF({ ...f, landscape: e.target.value === "l" })}><option value="p">Portrait</option><option value="l">Landscape</option></select></label>
            <label className="field"><span className="label">Columns</span>
              <select className="select" value={f.cols} onChange={(e) => setF({ ...f, cols: Number(e.target.value) })}>{[1, 2, 3].map((n) => <option key={n} value={n}>{n === 1 ? "One" : n === 2 ? "Two" : "Three"}</option>)}</select></label>
            {f.cols > 1 && <label className="field"><span className="label">Space between columns (inches)</span>
              <input className="input" type="number" min={0} max={2} step={0.05} value={Math.round((f.colSpace / 72) * 100) / 100} onChange={(e) => setF({ ...f, colSpace: Math.max(0, Number(e.target.value) || 0) * 72 })} /></label>}
            <label className="doc-check"><input type="checkbox" checked={f.titlePage} onChange={(e) => setF({ ...f, titlePage: e.target.checked })} /> Different first page: no header or footer on this section's first page</label>
          </div>
          <div className="dim" style={{ fontSize: 12, marginTop: 8 }}>Columns and orientation show in the PDF and in Word; the editor shows the text in one column.</div>
        </Dialog>
  );
}
