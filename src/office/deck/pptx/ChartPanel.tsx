// A chart's panel (double-click a chart, its menu, or the chart button): its type, its title, its axes' titles, where
// its legend goes, its data labels, and its data in a grid as PowerPoint's Edit Data shows it: a row per category
// (a scatter chart's X values), a column per series, the series' names on top. Nothing changes until Put it in, and
// then what the owner changed goes in as one undo step (Editor.tsx, through chart-edit.ts). What changed is known from
// the panel's own controls as they're typed in or picked (each cell and field marked when its input leaves it other
// than it started, cleared when it's put back), never by comparing with a reading of the chart: a RAND() read again
// reads otherwise, and is no edit (chart-grid.ts). What this chart can't have done to it here (a kind not offered,
// data that isn't one table in its workbook) is said, and those controls are off.
import { useState } from "react";
import { BarChart3, Plus, TriangleAlert, X as Close } from "lucide-react";
import type { ChartInfo, ChartKind, LegendPos, Stack } from "./chart-edit";
import { addRow, addSeries, controlChanges, controlsOf, dropRow, dropSeries, gridChanged, gridData, gridOf, kindKey, typeCat, typeCell, typeName, type ChartChange, type Controls, type Grid } from "./chart-grid";
import { IconButton } from "../../../components/ui";
import { Dialog } from "../../../components/Dialog";

export type { ChartChange } from "./chart-grid";
/** The kinds offered, as PowerPoint's Change Chart Type names them (in plain words). */
export const CHART_KINDS: { label: string; kind: ChartKind; stack: Stack }[] = [
  { label: "Column", kind: "col", stack: "" }, { label: "Stacked column", kind: "col", stack: "stacked" }, { label: "100% stacked column", kind: "col", stack: "percent" },
  { label: "Bar", kind: "bar", stack: "" }, { label: "Stacked bar", kind: "bar", stack: "stacked" }, { label: "100% stacked bar", kind: "bar", stack: "percent" },
  { label: "Line", kind: "line", stack: "" }, { label: "Area", kind: "area", stack: "" }, { label: "Stacked area", kind: "area", stack: "stacked" },
  { label: "Pie", kind: "pie", stack: "" }, { label: "Doughnut", kind: "doughnut", stack: "" }, { label: "Scatter", kind: "scatter", stack: "" },
];
const LEGENDS: [LegendPos | "none", string][] = [["r", "Right"], ["b", "Bottom"], ["t", "Top"], ["l", "Left"], ["tr", "Top right"], ["none", "No legend"]];

export function ChartPanel({ info, onApply, onClose }: { info: ChartInfo; onApply: (c: ChartChange) => Promise<string | null>; onClose: () => void }) {
  // (the controls as they stand, and the grid with each cell's changed mark; rows kept by which row they were, series
  // by which series)
  const [c, setC] = useState<Controls>(() => controlsOf(info)), set = <K extends keyof Controls>(k: K, x: Controls[K]) => setC((o) => ({ ...o, [k]: x }));
  const [g, setG] = useState<Grid>(() => gridOf(info));
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const { kind, hasTitle, title, cat: catT, val: valT, legend, labels } = c;
  const [k0] = kind.split("|") as [ChartKind, Stack];
  const pie = k0 === "pie" || k0 === "doughnut", scatter = k0 === "scatter";
  const locked = info.can.data, fixed = locked ?? info.can.grow;
  const put = async () => {
    const ch = controlChanges(info, c);
    if (!locked && gridChanged(info, g)) {
      const out = gridData(info, g);
      if (typeof out === "string") { setErr(out); return; }
      ch.data = out;
    }
    if (!Object.keys(ch).length) { onClose(); return; }
    setBusy(true);
    const why = await onApply(ch);
    setBusy(false);
    if (why) setErr(why);
  };
  const setVal = (j: number, i: number, t: string) => setG((x) => typeCell(info, x, j, i, t));
  const setName = (j: number, t: string) => setG((x) => typeName(info, x, j, t));
  const setCat = (i: number, t: string) => setG((x) => typeCat(info, x, i, t));
  const dropRowAt = (i: number) => setG((x) => dropRow(x, i));
  const addRowEnd = () => setG((x) => addRow(x, info.autoCats ? String(x.cats.length + 1) : scatter ? "" : `Category ${x.cats.length + 1}`));
  const dropSeriesAt = (j: number) => setG((x) => dropSeries(x, j));
  const addSeriesEnd = () => setG((x) => addSeries(x, `Series ${x.series.length + 1}`));
  const { cats, series } = g;
  const vertical = k0 === "bar";
  return (
    <Dialog title="Chart" icon={<BarChart3 size={15} aria-hidden />} onClose={onClose} size="wide" className="pptx-chart" bodyClassName="pptx-chart-body" footer={<>
          {err && <span className="pptx-chart-err">{err}</span>}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={put}>{busy ? "Putting it in…" : "Put it in"}</button>
        </>}>
          <div className="pptx-chart-opts">
            <label><span className="dim">Type</span>
              <select className="select sm" value={kind} disabled={!!info.can.kind} title={info.can.kind ?? undefined} onChange={(e) => set("kind", e.target.value)}>
                {!CHART_KINDS.some((c) => kindKey(c.kind, c.stack) === kind) && <option value={kind}>As it is</option>}
                {CHART_KINDS.map((c) => <option key={c.label} value={kindKey(c.kind, c.stack)}>{c.label}</option>)}
              </select>
            </label>
            <label><span className="dim"><input type="checkbox" checked={hasTitle} onChange={(e) => set("hasTitle", e.target.checked)} /> Title</span>
              <textarea className="input sm" rows={1} value={title} disabled={!hasTitle} onChange={(e) => set("title", e.target.value)} aria-label="Chart title" />
            </label>
            {!pie && <label><span className="dim">{vertical ? "Up the side (categories)" : scatter ? "Across (X)" : "Across (categories)"}</span><input className="input sm" value={catT} onChange={(e) => set("cat", e.target.value)} placeholder="No axis title" aria-label="Category axis title" /></label>}
            {!pie && <label><span className="dim">{vertical ? "Across (values)" : scatter ? "Up (Y)" : "Up (values)"}</span><input className="input sm" value={valT} onChange={(e) => set("val", e.target.value)} placeholder="No axis title" aria-label="Value axis title" /></label>}
            <label><span className="dim">Legend</span>
              <select className="select sm" value={legend} onChange={(e) => set("legend", e.target.value as LegendPos | "none")}>{LEGENDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            </label>
            <label className="pptx-chart-check"><input type="checkbox" checked={labels} onChange={(e) => set("labels", e.target.checked)} /> Show the values on the chart</label>
          </div>
          <div className="pptx-chart-data">
            <div className="dim small">{locked ?? (info.workbook === "embedded" ? "The data, as its workbook holds it: changing it here changes the workbook inside the file too." : info.workbook === "linked" ? "This chart's data lives in another file, which isn't changed here: the chart shows what you put in." : "The chart's own data.")}</div>
            {fixed && !locked && <div className="dim small">{fixed}</div>}
            {info.workbookNote && <div className="pptx-chart-note small" role="note"><TriangleAlert size={13} /><span>{info.workbookNote}</span></div>}
            <div className="pptx-chart-grid">
              <table>
                <thead><tr>
                  <th className="dim small">{scatter ? "X" : "Categories"}</th>
                  {series.map((s, j) => <th key={j}><div className="pptx-chart-head">
                    <input className="input sm" value={s.name} disabled={!!locked} onChange={(e) => setName(j, e.target.value)} aria-label={`Series ${j + 1} name`} />
                    <IconButton label={fixed ?? "Take this series away"} disabled={!!fixed || series.length < 2} onClick={() => dropSeriesAt(j)} icon={<Close size={12} />} />
                  </div></th>)}
                </tr></thead>
                <tbody>{cats.map((c, i) => <tr key={i}>
                  <td><div className="pptx-chart-head">
                    <input className="input sm" value={info.autoCats ? String(i + 1) : c} disabled={!!locked || info.autoCats || !!info.can.cats} title={info.can.cats ?? undefined} onChange={(e) => setCat(i, e.target.value)} aria-label={`Category ${i + 1}`} />
                    <IconButton label={fixed ?? "Take this row away"} disabled={!!fixed || cats.length < 2} onClick={() => dropRowAt(i)} icon={<Close size={12} />} />
                  </div></td>
                  {series.map((s, j) => <td key={j}><input className="input sm num" inputMode="decimal" value={s.values[i] ?? ""} disabled={!!locked} onChange={(e) => setVal(j, i, e.target.value)} aria-label={`${s.name || `Series ${j + 1}`}, ${c || `row ${i + 1}`}`} /></td>)}
                </tr>)}</tbody>
              </table>
            </div>
            <div className="pptx-chart-add">
              <button className="btn sm" disabled={!!fixed} title={fixed ?? undefined} onClick={addRowEnd}><Plus size={12} /> Row</button>
              <button className="btn sm" disabled={!!fixed || pie} title={pie ? "A pie chart shows one series." : fixed ?? undefined} onClick={addSeriesEnd}><Plus size={12} /> Series</button>
            </div>
          </div>
        </Dialog>
  );
}
