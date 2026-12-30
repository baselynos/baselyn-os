// Sort (by one column, then others) and Remove duplicates, the part a person touches. The sorting and removing are
// ops.ts (sortBy, removeDuplicates).
import { useState } from "react";
import { colName, type Rect } from "./model.ts";
import type { SortKey } from "./ops.ts";
import { Pop } from "./parts";

type Cols = { c: number; label: string }[];
const where = (q: Rect) => `${colName(q.c1)}${q.r1 + 1}:${colName(q.c2)}${q.r2 + 1}`;

export function SortPanel({ at, q, col, header: header0, names, onSort, onClose }: {
  at: { x: number; y: number }; q: Rect; col: number; header: boolean; names: (header: boolean) => Cols;
  onSort: (keys: SortKey[], header: boolean) => void; onClose: () => void;
}) {
  const [header, setHeader] = useState(header0), cols = names(header);
  const [keys, setKeys] = useState<SortKey[]>([{ col: col >= q.c1 && col <= q.c2 ? col : q.c1 }]); // the picked cell's column first, as in Excel
  const put = (i: number, k: Partial<SortKey>) => setKeys((ks) => ks.map((x, j) => (j === i ? { ...x, ...k } : x)));
  return (
    <Pop at={at} onClose={onClose} label="Sort" wide>
      <div className="sh-cf sh-data">
        <div className="label sh-pop-title">Sort · {where(q)}</div>
        {keys.map((k, i) => (
          <div key={i} className="sh-pop-row">
            <span className="dim sh-data-by">{i ? "Then by" : "Sort by"}</span>
            <select className="select sm grow" value={k.col} aria-label={i ? "Then by column" : "Sort by column"} onChange={(e) => put(i, { col: Number(e.target.value) })}>{cols.map((x) => <option key={x.c} value={x.c}>{x.label}</option>)}</select>
            <select className="select sm" value={k.desc ? "desc" : "asc"} aria-label="Order" onChange={(e) => put(i, { desc: e.target.value === "desc" || undefined })}><option value="asc">A to Z, smallest first</option><option value="desc">Z to A, largest first</option></select>
            {i > 0 && <button className="btn sm ghost" onClick={() => setKeys((ks) => ks.filter((_, j) => j !== i))} aria-label="Take this level away">Remove</button>}
          </div>
        ))}
        <div className="sh-pop-row">
          {keys.length < 6 && <button className="btn sm" onClick={() => setKeys((ks) => [...ks, { col: cols.find((x) => !ks.some((k) => k.col === x.c))?.c ?? q.c1 }])}>Add a level</button>}
          <label className="sh-value grow"><input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> The first row is headings</label>
        </div>
        <div className="sh-pop-row"><span className="grow" /><button className="btn sm ghost" onClick={onClose}>Cancel</button><button className="btn sm primary" onClick={() => { onSort(keys, header); onClose(); }}>Sort</button></div>
      </div>
    </Pop>
  );
}

export function DupesPanel({ at, q, header: header0, names, onRemove, onClose }: {
  at: { x: number; y: number }; q: Rect; header: boolean; names: (header: boolean) => Cols;
  onRemove: (cols: number[], header: boolean) => string; onClose: () => void;
}) {
  const [header, setHeader] = useState(header0), cols = names(header);
  const [pick, setPick] = useState<Set<number>>(() => new Set(cols.map((x) => x.c))), [done, setDone] = useState<string | null>(null);
  return (
    <Pop at={at} onClose={onClose} label="Remove duplicates" wide>
      <div className="sh-cf sh-data">
        <div className="label sh-pop-title">Remove duplicates · {where(q)}</div>
        <div className="dim">Rows that repeat an earlier row in the columns ticked are taken out; the rest move up.</div>
        <div className="sh-tflags sh-data-cols">
          {cols.map((x) => <label key={x.c} className="sh-value"><input type="checkbox" checked={pick.has(x.c)} onChange={(e) => setPick((p) => { const n = new Set(p); if (e.target.checked) n.add(x.c); else n.delete(x.c); return n; })} /> {x.label}</label>)}
        </div>
        <div className="sh-pop-row">
          <button className="btn sm ghost" onClick={() => setPick(new Set(cols.map((x) => x.c)))}>Tick all</button>
          <button className="btn sm ghost" onClick={() => setPick(new Set())}>Untick all</button>
          <label className="sh-value grow"><input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> The first row is headings</label>
        </div>
        {done && <div className="sh-find-status">{done}</div>}
        <div className="sh-pop-row"><span className="grow" /><button className="btn sm ghost" onClick={onClose}>{done ? "Close" : "Cancel"}</button>{!done && <button className="btn sm primary" disabled={!pick.size} onClick={() => setDone(onRemove([...pick].sort((a, b) => a - b), header))}>Remove duplicates</button>}</div>
      </div>
    </Pop>
  );
}
