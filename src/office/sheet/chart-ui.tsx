// Charts, the part a person touches: the kinds to insert, and the chart panel (kind, title, legend, data labels, axis
// titles, the cells it shows). How charts are read, drawn and saved lives in chart.ts and ChartView.tsx.
import { useState } from "react";
import { KINDS, kindId, withKind, type Chart } from "./chart.ts";
export { KINDS, withKind };
import { Pop } from "./parts";

export function ChartPanel({ at, ch, onChange, onData, onDelete, onClose }: { at: { x: number; y: number }; ch: Chart; onChange: (ch: Chart) => void; onData: () => void; onDelete: () => void; onClose: () => void }) {
  const [title, setTitle] = useState(ch.title?.text ?? "");
  const [xT, setXT] = useState(ch.axes?.x ?? ""), [yT, setYT] = useState(ch.axes?.y ?? ""), [y2T, setY2T] = useState(ch.axes?.y2 ?? "");
  // a column-and-line chart can put its lines on a second axis on the right (a total beside a percent, say)
  const combo = kindId(ch) === "combo", second = ch.series.some((s) => s.axis === 2);
  const titleMode = !ch.title ? "none" : ch.title.text !== undefined ? "text" : ch.title.f ? "cell" : "auto";
  const pie = ch.kind === "pie" || ch.kind === "doughnut";
  const put = (patch: Partial<Chart>) => onChange({ ...ch, ...patch, dirty: 1 });
  return (
    <Pop at={at} onClose={onClose} label="Chart" wide>
      <div className="sh-cf">
        <div className="label sh-pop-title">Chart</div>
        <label className="sh-cf-field"><span className="dim">Kind</span>
          <select className="select sm" value={kindId(ch)} onChange={(e) => onChange(withKind(ch, e.target.value))}>{KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</select>
        </label>
        <label className="sh-cf-field"><span className="dim">Title</span>
          <div className="sh-pop-row">
            <select className="select sm" value={titleMode} onChange={(e) => { const m = e.target.value; put({ title: m === "none" ? null : m === "auto" ? { auto: 1 } : m === "cell" ? ch.title : { text: title || "Chart Title" } }); if (m === "text" && !title) setTitle("Chart Title"); }}>
              <option value="text">Words of my own</option><option value="auto">Automatic</option>{ch.title?.f && <option value="cell">From a cell</option>}<option value="none">No title</option>
            </select>
            {titleMode === "text" && <input className="input sm grow" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => put({ title: { text: title } })} onKeyDown={(e) => { if (e.key === "Enter") put({ title: { text: title } }); }} />}
          </div>
        </label>
        <label className="sh-cf-field"><span className="dim">Legend</span>
          <select className="select sm" value={ch.legend ?? "none"} onChange={(e) => put({ legend: e.target.value === "none" ? null : (e.target.value as Chart["legend"]) })}>
            <option value="r">Right</option><option value="b">Bottom</option><option value="t">Top</option><option value="l">Left</option><option value="none">No legend</option>
          </select>
        </label>
        <label className="sh-value"><input type="checkbox" checked={!!ch.labels} onChange={(e) => put({ labels: e.target.checked ? 1 : undefined })} /> Show the values on the chart</label>
        {!pie && <div className="sh-pop-row">
          <input className="input sm grow" value={xT} onChange={(e) => setXT(e.target.value)} onBlur={() => put({ axes: { ...ch.axes, x: xT || undefined } })} placeholder="Across axis title" aria-label="Horizontal axis title" />
          <input className="input sm grow" value={yT} onChange={(e) => setYT(e.target.value)} onBlur={() => put({ axes: { ...ch.axes, y: yT || undefined } })} placeholder="Up axis title" aria-label="Vertical axis title" />
        </div>}
        {combo && <label className="sh-value"><input type="checkbox" checked={second} onChange={(e) => put({ series: ch.series.map((s) => (s.kind === "line" ? (e.target.checked ? { ...s, axis: 2 as const } : (({ axis: _a, ...rest }) => rest)(s)) : s)) })} /> Put the lines on a second axis, on the right</label>}
        {combo && second && <input className="input sm" value={y2T} onChange={(e) => setY2T(e.target.value)} onBlur={() => put({ axes: { ...ch.axes, y2: y2T || undefined } })} placeholder="Second axis title" aria-label="Second axis title" />}
        <div className="dim sh-chart-src">{ch.series.length} {ch.series.length === 1 ? "series" : "series"}: {ch.series.map((s) => s.val.f ?? "values in the chart").slice(0, 3).join(", ")}{ch.series.length > 3 ? "…" : ""}</div>
        <div className="sh-pop-row">
          <button className="btn sm" onClick={onData} title="Pick cells in the sheet first">Use the selected cells</button>
          <button className="btn sm" onClick={() => { onDelete(); onClose(); }}>Delete chart</button>
          <span className="grow" />
          <button className="btn sm ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </Pop>
  );
}
