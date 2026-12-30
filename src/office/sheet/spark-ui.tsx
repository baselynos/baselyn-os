// Insert sparklines, the part a person touches: the kind, the cells of numbers, where they go, and which points to
// mark. Drawing and saving them is spark.ts.
import { useState } from "react";
import { parseRect, rectA1, type Rect } from "./model.ts";
import type { SparkLook } from "./spark.ts";
import { Pop } from "./parts";

export type SparkDraft = { type: SparkLook["type"]; data: Rect; where: Rect; markers?: 1; high?: 1; low?: 1; negative?: 1 };
export function SparkPanel({ at, data, where, onInsert, onClose }: { at: { x: number; y: number }; data: Rect; where: Rect; onInsert: (d: SparkDraft) => string | null; onClose: () => void }) {
  const [type, setType] = useState<SparkLook["type"]>("line"), [dataT, setDataT] = useState(rectA1(data)), [whereT, setWhereT] = useState(rectA1(where));
  const [flags, setFlags] = useState<{ markers?: 1; high?: 1; low?: 1; negative?: 1 }>({}), [err, setErr] = useState<string | null>(null);
  const flag = (k: keyof typeof flags, label: string) => <label className="sh-value"><input type="checkbox" checked={!!flags[k]} onChange={(e) => setFlags((f) => ({ ...f, [k]: e.target.checked ? 1 : undefined }))} /> {label}</label>;
  const go = () => {
    const d = parseRect(dataT.trim().replace(/\$/g, "")), w = parseRect(whereT.trim().replace(/\$/g, ""));
    if (!d) { setErr("Type the cells of numbers, like B2:G9."); return; }
    if (!w) { setErr("Type where the sparklines go, like H2:H9."); return; }
    const bad = onInsert({ type, data: d, where: w, ...flags, ...(type !== "line" ? { markers: undefined } : {}) });
    if (bad) setErr(bad); else onClose();
  };
  return (
    <Pop at={at} onClose={onClose} label="Insert sparklines" wide>
      <div className="sh-cf">
        <div className="label sh-pop-title">Insert sparklines</div>
        <label className="sh-cf-field"><span className="dim">Kind</span>
          <select className="select sm" value={type} onChange={(e) => setType(e.target.value as SparkLook["type"])}><option value="line">Line</option><option value="column">Column</option><option value="stacked">Win / loss</option></select>
        </label>
        <div className="sh-pop-row">
          <label className="sh-cf-field grow"><span className="dim">The numbers</span><input className="input sm" value={dataT} spellCheck={false} onChange={(e) => { setDataT(e.target.value); setErr(null); }} onKeyDown={(e) => { if (e.key === "Enter") go(); }} /></label>
          <label className="sh-cf-field grow"><span className="dim">Where they go (one cell per row)</span><input className="input sm" value={whereT} spellCheck={false} onChange={(e) => { setWhereT(e.target.value); setErr(null); }} onKeyDown={(e) => { if (e.key === "Enter") go(); }} /></label>
        </div>
        <div className="sh-tflags">{type === "line" && flag("markers", "Markers on every point")}{flag("high", "High point")}{flag("low", "Low point")}{flag("negative", "Points below zero")}</div>
        {err && <div className="sh-cf-err">{err}</div>}
        <div className="sh-pop-row"><span className="grow dim">Saved as Excel's own sparklines.</span><button className="btn sm ghost" onClick={onClose}>Cancel</button><button className="btn sm primary" onClick={go}>Insert</button></div>
      </div>
    </Pop>
  );
}
