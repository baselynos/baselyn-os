// More number formats: Excel's Format Cells list (number, currency, accounting, dates, times, percent, fractions,
// scientific, text, special) shown on the picked cell's own value, and a format code of your own. The formats
// themselves are worked out by format.ts, the way Excel shows them.
import { useMemo, useState } from "react";
import { MORE_FORMATS, formatText } from "./format.ts";
import type { Scalar } from "./model.ts";
import { Pop } from "./parts";

export function NumberFormatPanel({ at, code, value, d1904, onPick, onClose }: { at: { x: number; y: number }; code: string | undefined; value: Scalar; d1904?: boolean; onPick: (code: string | undefined) => void; onClose: () => void }) {
  const start = MORE_FORMATS.find((g) => code && g.codes.includes(code))?.group ?? (code ? "Custom" : "Number");
  const [group, setGroup] = useState(start), [own, setOwn] = useState(code ?? "General");
  const g = MORE_FORMATS.find((x) => x.group === group);
  // each choice shown on the cell's own value (a number), else on a sample
  const show = (c: string, sample: number) => { try { return formatText(typeof value === "number" ? value : sample, c, typeof value === "number" ? d1904 : false) || " "; } catch { return "?"; } };
  const preview = useMemo(() => { try { return formatText(typeof value === "number" || typeof value === "string" ? value : 1234.5, own === "General" ? undefined : own, d1904); } catch { return null; } }, [own, value, d1904]);
  return (
    <Pop at={at} onClose={onClose} label="Number format" wide>
      <div className="sh-cf sh-numfmt">
        <div className="label sh-pop-title">Number format</div>
        <div className="sh-numfmt-body">
          <div className="sh-numfmt-groups" role="listbox" aria-label="Kind">
            {[...MORE_FORMATS.map((x) => x.group), "Custom"].map((x) => <button key={x} className={`sh-numfmt-g${x === group ? " on" : ""}`} role="option" aria-selected={x === group} onClick={() => setGroup(x)}>{x}</button>)}
          </div>
          <div className="sh-numfmt-list">
            {g ? g.codes.map((c) => (
              <button key={c} className={`sh-numfmt-item${c === code ? " on" : ""}`} onClick={() => { onPick(c); onClose(); }} title={c}>
                <span className="sh-numfmt-show">{show(c, g.sample)}</span><span className="dim sh-numfmt-code">{c}</span>
              </button>
            )) : (
              <div className="sh-cf">
                <label className="sh-cf-field"><span className="dim">Format code (Excel's: 0.00, #,##0, "$"#,##0;[Red]-"$"#,##0, mmm d, @ …)</span>
                  <input className="input sm" autoFocus value={own} spellCheck={false} onChange={(e) => setOwn(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && preview !== null) { onPick(own.trim() && own.trim() !== "General" ? own.trim() : undefined); onClose(); } }} />
                </label>
                <div className="dim">Shows as: <b className="sh-numfmt-preview">{preview ?? "that code can't be read"}</b></div>
                <div className="sh-pop-row"><span className="grow" /><button className="btn sm primary" disabled={preview === null} onClick={() => { onPick(own.trim() && own.trim() !== "General" ? own.trim() : undefined); onClose(); }}>Use this format</button></div>
              </div>
            )}
          </div>
        </div>
      </div>
    </Pop>
  );
}
