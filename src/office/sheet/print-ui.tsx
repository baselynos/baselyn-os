// Page setup, the part a person touches: how this sheet prints in Excel and in its PDF. What it means and how it's
// saved is in print.ts.
import { useState } from "react";
import { colName, rectA1, type Book, type Rect } from "./model.ts";
import { MARGINS, PAPERS, hfCode, hfParts, printName, printTitles, type Print } from "./print.ts";
import { Pop } from "./parts";

const marginName = (m: Print["margins"]) => (!m ? "normal" : Object.entries(MARGINS).find(([, x]) => JSON.stringify(x) === JSON.stringify(m))?.[0] ?? "custom");
const scaleMode = (p: Print) => (p.fit ? (p.fit.w === 1 && p.fit.h === 1 ? "page" : p.fit.w === 1 && p.fit.h === 0 ? "cols" : p.fit.h === 1 && p.fit.w === 0 ? "rows" : "fit") : p.scale && p.scale !== 100 ? "custom" : "actual");

export function PrintPanel({ at, book, si, sel, pages, busy, onPdf, onPrint, onChange, onArea, onTitles, onClose }: {
  at: { x: number; y: number }; book: Book; si: number; sel: Rect; pages?: string; busy?: boolean; onPdf: () => void; onPrint: () => void;
  onChange: (p: Partial<Print>) => void; onArea: (q: Rect | null) => void; onTitles: (rows: [number, number] | null) => void; onClose: () => void;
}) {
  const sh = book.sheets[si], p = sh.print ?? {};
  const [pct, setPct] = useState(String(p.scale ?? 100));
  const [hf, setHf] = useState(() => ({ header: hfParts(p.header), footer: hfParts(p.footer), firstHeader: hfParts(p.firstHeader), firstFooter: hfParts(p.firstFooter), evenHeader: hfParts(p.evenHeader), evenFooter: hfParts(p.evenFooter) }));
  const area = printName(book, sh.id, "area"), titles = printTitles(book, sh.id);
  const mode = scaleMode(p);
  type HfKey = keyof typeof hf;
  const parts = (label: string, key: HfKey) => { const v = hf[key], set = (x: [string, string, string]) => setHf((h) => ({ ...h, [key]: x })); return (
    <label className="sh-cf-field"><span className="dim">{label}</span>
      <div className="sh-pop-row">
        {(["Left", "Centre", "Right"] as const).map((pos, i) => (
          <input key={pos} className="input sm grow" value={v[i]} placeholder={pos} aria-label={`${label}: ${pos}`} spellCheck={false}
            onChange={(e) => { const next = [...v] as [string, string, string]; next[i] = e.target.value; set(next); }} onBlur={() => onChange({ [key]: hfCode(v) || undefined })} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
        ))}
      </div>
    </label>
  ); };
  return (
    <Pop at={at} onClose={onClose} label="Page setup" wide>
      <div className="sh-cf sh-print">
        <div className="label sh-pop-title">Page setup · {sh.name}</div>
        <div className="sh-print-row">
          <label className="sh-cf-field"><span className="dim">Orientation</span>
            <select className="select sm" value={p.orient ?? "portrait"} onChange={(e) => onChange({ orient: e.target.value === "landscape" ? "landscape" : undefined })}><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select>
          </label>
          <label className="sh-cf-field"><span className="dim">Paper</span>
            <select className="select sm" value={p.paper ?? 1} onChange={(e) => onChange({ paper: Number(e.target.value) === 1 ? undefined : Number(e.target.value) })}>{PAPERS.map(([n, l]) => <option key={n} value={n}>{l}</option>)}</select>
          </label>
          <label className="sh-cf-field"><span className="dim">Page order</span>
            <select className="select sm" value={p.order ?? "down"} onChange={(e) => onChange({ order: e.target.value === "over" ? "over" : undefined })}><option value="down">Down, then over</option><option value="over">Over, then down</option></select>
          </label>
          <label className="sh-cf-field"><span className="dim">Margins</span>
            <select className="select sm" value={marginName(p.margins)} onChange={(e) => onChange({ margins: e.target.value === "normal" ? undefined : MARGINS[e.target.value] })}>
              <option value="normal">Normal</option><option value="wide">Wide</option><option value="narrow">Narrow</option>{marginName(p.margins) === "custom" && <option value="custom">The file's own</option>}
            </select>
          </label>
        </div>
        <label className="sh-cf-field"><span className="dim">Scaling</span>
          <div className="sh-pop-row">
            <select className="select sm grow" value={mode} onChange={(e) => {
              const m = e.target.value;
              onChange(m === "actual" ? { fit: undefined, scale: undefined } : m === "page" ? { fit: { w: 1, h: 1 }, scale: undefined } : m === "cols" ? { fit: { w: 1, h: 0 }, scale: undefined } : m === "rows" ? { fit: { w: 0, h: 1 }, scale: undefined } : m === "custom" ? { fit: undefined, scale: Number(pct) || 100 } : {});
            }}>
              <option value="actual">Actual size</option><option value="cols">Fit all columns on one page</option><option value="rows">Fit all rows on one page</option><option value="page">Fit the sheet on one page</option><option value="custom">Custom percent</option>{mode === "fit" && <option value="fit">Fit to {p.fit!.w || "any"} × {p.fit!.h || "any"} pages</option>}
            </select>
            {mode === "custom" && <input className="input sm sh-cf-num" value={pct} inputMode="numeric" aria-label="Percent" onChange={(e) => setPct(e.target.value)} onBlur={() => { const n = Math.max(10, Math.min(400, Math.round(Number(pct) || 100))); setPct(String(n)); onChange({ scale: n }); }} />}
          </div>
        </label>
        <div className="sh-tflags">
          <label className="sh-value"><input type="checkbox" checked={!!p.grid} onChange={(e) => onChange({ grid: e.target.checked ? 1 : undefined })} /> Print gridlines</label>
          <label className="sh-value"><input type="checkbox" checked={!!p.headings} onChange={(e) => onChange({ headings: e.target.checked ? 1 : undefined })} /> Print row and column headings</label>
          <label className="sh-value"><input type="checkbox" checked={!!p.hCenter} onChange={(e) => onChange({ hCenter: e.target.checked ? 1 : undefined })} /> Centre across the page</label>
          <label className="sh-value"><input type="checkbox" checked={!!p.vCenter} onChange={(e) => onChange({ vCenter: e.target.checked ? 1 : undefined })} /> Centre down the page</label>
        </div>
        <div className="sh-pop-row">
          <span className="dim grow">Print area: {area ? area.ref.replace(/^.*!/, "").replace(/\$/g, "") : "the whole sheet"}</span>
          <button className="btn sm" onClick={() => onArea(sel)} title={`Print only ${rectA1(sel)}`}>Set to the selection</button>
          {area && <button className="btn sm ghost" onClick={() => onArea(null)}>Clear</button>}
        </div>
        <div className="sh-pop-row">
          <span className="dim grow">Repeat at the top of each page: {titles.rows ? `rows ${titles.rows[0] + 1}${titles.rows[1] !== titles.rows[0] ? `–${titles.rows[1] + 1}` : ""}` : "nothing"}</span>
          <button className="btn sm" onClick={() => onTitles([sel.r1, sel.r2])} title="Repeat the selected rows on every page">Use the selected rows</button>
          {titles.rows && <button className="btn sm ghost" onClick={() => onTitles(null)}>Clear</button>}
        </div>
        {parts(p.diffOddEven ? "Header (odd pages)" : "Header", "header")}
        {parts(p.diffOddEven ? "Footer (odd pages)" : "Footer", "footer")}
        <div className="sh-tflags">
          <label className="sh-value"><input type="checkbox" checked={!!p.diffFirst} onChange={(e) => onChange({ diffFirst: e.target.checked ? 1 : undefined })} /> Different first page</label>
          <label className="sh-value"><input type="checkbox" checked={!!p.diffOddEven} onChange={(e) => onChange({ diffOddEven: e.target.checked ? 1 : undefined })} /> Different odd and even pages</label>
        </div>
        {p.diffFirst && <>{parts("First page header", "firstHeader")}{parts("First page footer", "firstFooter")}</>}
        {p.diffOddEven && <>{parts("Even page header", "evenHeader")}{parts("Even page footer", "evenFooter")}</>}
        <div className="dim sh-print-hint">In a header or footer: &amp;P page number, &amp;N pages, &amp;D date, &amp;T time, &amp;F file name, &amp;A sheet name.</div>
        {(!!p.rowBreaks?.length || !!p.colBreaks?.length) && <div className="dim sh-print-hint">Page breaks put in by hand: {[p.rowBreaks?.length && `above row${p.rowBreaks.length === 1 ? "" : "s"} ${p.rowBreaks.map((r) => r + 1).join(", ")}`, p.colBreaks?.length && `left of column${p.colBreaks.length === 1 ? "" : "s"} ${p.colBreaks.map(colName).join(", ")}`].filter(Boolean).join("; ")} (Rows and columns menu).</div>}
        <div className="sh-pop-row"><span className="grow dim">{pages ? `Prints on ${pages}, as Excel prints it.` : "Excel prints and makes its PDF with these."}</span>
          <button className="btn sm" disabled={busy} onClick={onPdf} title="Save a PDF of this sheet next to the file">PDF</button>
          <button className="btn sm" disabled={busy} onClick={onPrint}>Print…</button>
          <button className="btn sm ghost" onClick={onClose}>Close</button></div>
      </div>
    </Pop>
  );
}
