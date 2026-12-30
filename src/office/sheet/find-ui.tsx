// Find and replace, the part a person touches: what to look for, what to put instead, and Excel's options. The
// searching and replacing itself is find.ts.
import { useState } from "react";
import type { FindOpts } from "./find.ts";
import { Pop } from "./parts";

export type FindDraft = FindOpts & { by: string; replace: boolean };
export function FindPanel({ at, draft, onFind, onReplace, onReplaceAll, onClose }: {
  at: { x: number; y: number }; draft: FindDraft;
  onFind: (d: FindDraft, back: boolean) => string; onReplace: (d: FindDraft) => string; onReplaceAll: (d: FindDraft) => string; onClose: (d: FindDraft) => void;
}) {
  const [d, setD] = useState(draft), [status, setStatus] = useState("");
  const put = (patch: Partial<FindDraft>) => { setD((x) => ({ ...x, ...patch })); setStatus(""); };
  const find = (back = false) => setStatus(d.what ? onFind(d, back) : "Type what to look for.");
  return (
    <Pop at={at} onClose={() => onClose(d)} label="Find and replace" wide>
      <div className="sh-cf sh-find">
        <div className="sh-pop-row">
          <div className="label sh-pop-title grow">{d.replace ? "Find and replace" : "Find"}</div>
          <button className="btn sm ghost" onClick={() => put({ replace: !d.replace, ...(d.replace ? {} : { values: false }) })}>{d.replace ? "Find only" : "Replace…"}</button>
        </div>
        <label className="sh-cf-field"><span className="dim">Find</span>
          <input className="input sm" autoFocus value={d.what} spellCheck={false} placeholder="Words, numbers or part of a formula (? and * work as in Excel)" onChange={(e) => put({ what: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); find(e.shiftKey); } }} />
        </label>
        {d.replace && <label className="sh-cf-field"><span className="dim">Replace with</span>
          <input className="input sm" value={d.by} spellCheck={false} onChange={(e) => put({ by: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); setStatus(onReplace(d)); } }} />
        </label>}
        <div className="sh-tflags">
          <label className="sh-value"><input type="checkbox" checked={!!d.matchCase} onChange={(e) => put({ matchCase: e.target.checked || undefined })} /> Match case</label>
          <label className="sh-value"><input type="checkbox" checked={!!d.whole} onChange={(e) => put({ whole: e.target.checked || undefined })} /> Match the whole cell</label>
          <label className="sh-value"><input type="checkbox" checked={!!d.everywhere} onChange={(e) => put({ everywhere: e.target.checked || undefined })} /> Every sheet</label>
          {!d.replace && <label className="sh-value"><input type="checkbox" checked={!!d.values} onChange={(e) => put({ values: e.target.checked || undefined })} /> Look in the values shown (not the formulas)</label>}
        </div>
        <div className="sh-pop-row">
          <span className="dim grow sh-find-status" aria-live="polite">{status}</span>
          {d.replace && <><button className="btn sm" onClick={() => setStatus(onReplaceAll(d))} disabled={!d.what}>Replace all</button><button className="btn sm" onClick={() => setStatus(onReplace(d))} disabled={!d.what}>Replace</button></>}
          <button className="btn sm" onClick={() => find(true)} disabled={!d.what} title="Shift + Enter">Previous</button>
          <button className="btn sm primary" onClick={() => find(false)} disabled={!d.what} title="Enter">Find next</button>
        </div>
      </div>
    </Pop>
  );
}
