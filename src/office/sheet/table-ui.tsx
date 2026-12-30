// Excel tables, the part a person touches: Format as table (where, whether the first row holds the names, a style)
// and the table panel (name, style, header and total rows, bands, first and last column, filter buttons, this
// column's total, convert to a range). How tables work is in table.ts and table-ops.ts; the looks in table-style.ts.
import { useMemo, useState } from "react";
import { rectA1, type Book, type Rect } from "./model.ts";
import { BUILTIN_NAMES, tableCell, tsStyle, type TsDef, type TsOpts } from "./table-style.ts";
import { TOTAL_FNS, customStyleNames, styleDef, type TablePatch } from "./table-ops.ts";
import type { Table, TStyle } from "./table.ts";
import { OFFICE_THEME } from "./styles.ts";
import { Pop } from "./parts";

const label = (name: string) => name.replace(/^TableStyle(Light|Medium|Dark)(\d+)$/, "$1 $2");
/** A tiny table in a style: what picking it would look like (5 rows, 4 columns, with the table's own options). */
function Swatch({ def, o, theme }: { def: TsDef; o: TsOpts; theme: string[] }) {
  const n = 5, m = 4, cells = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < m; c++) {
    const st = tsStyle(tableCell(def, n, m, o, r, c), theme), line = (s?: { c?: string }) => (s ? `1px solid ${s.c ?? "#000"}` : undefined);
    cells.push(<i key={`${r}:${c}`} style={{ background: st.fill ?? "#fff", borderTop: line(st.bt), borderBottom: line(st.bb), borderLeft: line(st.bl), borderRight: line(st.br) }}><b style={{ background: st.color ?? "#000", opacity: st.b ? 0.9 : 0.45 }} /></i>);
  }
  return <span className="sh-tswatch" aria-hidden>{cells}</span>;
}
/** Every style the workbook can use: its own first, then Excel's Light, Medium and Dark ones. */
function Gallery({ book, value, o, onPick }: { book: Book; value?: string; o: TsOpts; onPick: (name: string) => void }) {
  const theme = book.pkg?.theme ?? OFFICE_THEME;
  const groups = useMemo(() => {
    const own = customStyleNames(book);
    return [...(own.length ? [["In this workbook", own] as const] : []), ...(["Light", "Medium", "Dark"] as const).map((g) => [g, BUILTIN_NAMES.filter((x) => x.includes(g))] as const)];
  }, [book]);
  return (
    <div className="sh-tgallery">
      {groups.map(([g, names]) => (
        <div key={g}>
          <div className="dim sh-tgroup">{g}</div>
          <div className="sh-tgrid">
            {names.map((nm) => { const def = styleDef(book, nm); return def ? <button key={nm} className={`sh-tstyle${nm === value ? " on" : ""}`} title={label(nm)} aria-label={label(nm)} aria-pressed={nm === value} onClick={() => onPick(nm)}><Swatch def={def} o={o} theme={theme} /></button> : null; })}
          </div>
        </div>
      ))}
    </div>
  );
}

export function MakeTable({ at, book, where, header: guess, onMake, onClose }: { at: { x: number; y: number }; book: Book; where: Rect; header: boolean; onMake: (header: boolean, style: string) => void; onClose: () => void }) {
  const [header, setHeader] = useState(guess), [style, setStyle] = useState("TableStyleMedium2");
  const o: TsOpts = { header: true, totals: false, rows: true, cols: false, first: false, last: false };
  return (
    <Pop at={at} onClose={onClose} label="Format as a table" wide>
      <div className="sh-cf sh-table">
        <div className="label sh-pop-title">Format as a table</div>
        <div className="dim">Cells {rectA1(where)}</div>
        <label className="sh-value"><input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> The first row holds the column names</label>
        {!header && <div className="dim">A header row goes above the cells (Column1, Column2…).</div>}
        <Gallery book={book} value={style} o={o} onPick={setStyle} />
        <div className="sh-pop-row">
          <span className="dim grow">{label(style)}</span>
          <button className="btn sm ghost" onClick={onClose}>Cancel</button>
          <button className="btn sm primary" onClick={() => { onMake(header, style); onClose(); }}>Make the table</button>
        </div>
      </div>
    </Pop>
  );
}

export function TablePanel({ at, book, t, col, inTotals, onChange, onTotal, onConvert, onClose }: {
  at: { x: number; y: number }; book: Book; t: Table; col: number; inTotals: boolean;
  onChange: (p: TablePatch) => boolean; onTotal: (fn: string) => void; onConvert: () => void; onClose: () => void;
}) {
  const [name, setName] = useState(t.name);
  const st: TStyle = t.style ?? { rows: 1, cols: 0, first: 0, last: 0 };
  const o: TsOpts = { header: !!t.header, totals: !!t.totals, rows: !!st.rows, cols: !!st.cols, first: !!st.first, last: !!st.last };
  const flag = (key: "rows" | "cols" | "first" | "last", text: string) => <label className="sh-value"><input type="checkbox" checked={!!st[key]} onChange={(e) => onChange({ style: { [key]: e.target.checked ? 1 : 0 } })} /> {text}</label>;
  const c = t.cols[col - t.at.c1];
  return (
    <Pop at={at} onClose={onClose} label="Table" wide>
      <div className="sh-cf sh-table">
        <div className="label sh-pop-title">Table</div>
        <label className="sh-cf-field"><span className="dim">Name (formulas use it: {t.name}[{t.cols[0]?.name ?? "Column"}])</span>
          <input className="input sm" value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} onBlur={() => { if (name.trim() !== t.name && !onChange({ name })) setName(t.name); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
        </label>
        <div className="dim">Cells {rectA1(t.at)} · {t.cols.length} {t.cols.length === 1 ? "column" : "columns"}</div>
        <div className="sh-tflags">
          <label className="sh-value"><input type="checkbox" checked={!!t.header} onChange={(e) => onChange({ header: e.target.checked })} /> Header row</label>
          <label className="sh-value"><input type="checkbox" checked={!!t.totals} onChange={(e) => onChange({ totals: e.target.checked })} /> Total row</label>
          {flag("rows", "Banded rows")}{flag("cols", "Banded columns")}{flag("first", "First column")}{flag("last", "Last column")}
          <label className="sh-value"><input type="checkbox" checked={!!t.filter} disabled={!t.header} onChange={(e) => onChange({ filter: e.target.checked })} /> Filter buttons</label>
        </div>
        {t.totals && c && inTotals ? (
          <label className="sh-cf-field"><span className="dim">Total for {c.name}</span>
            <select className="select sm" value={c.fn && c.fn !== "custom" ? c.fn : c.fn === "custom" ? "custom" : "none"} onChange={(e) => onTotal(e.target.value)}>
              {TOTAL_FNS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              {c.fn === "custom" && <option value="custom">A formula of its own</option>}
            </select>
          </label>
        ) : null}
        <Gallery book={book} value={st.name} o={o} onPick={(nm) => onChange({ style: { name: nm } })} />
        <div className="sh-pop-row">
          <button className="btn sm" onClick={() => { onConvert(); onClose(); }} title="Keep the cells and their look; the table, its name and its filter buttons go">Convert to a range</button>
          <span className="grow" />
          <button className="btn sm ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </Pop>
  );
}
