// Data validation, the part a person touches: the rule editor, the alert on a bad entry and the list of choices a
// list rule offers. What the rules mean and how they're checked and saved lives in dv.ts.
import { useMemo, useState } from "react";
import type { Dv } from "./model.ts";
import { formatText, parseInput } from "./format.ts";
import { formulaProblem } from "./formula.ts";
import { Pop } from "./parts";

type Kind = Dv["type"];
const KINDS: [Kind, string][] = [["any", "Any value"], ["whole", "Whole number"], ["decimal", "Decimal"], ["list", "List"], ["date", "Date"], ["time", "Time"], ["textLength", "Text length"], ["custom", "Custom (a formula)"]];
const OPS: [string, string][] = [["between", "between"], ["notBetween", "not between"], ["equal", "equal to"], ["notEqual", "not equal to"], ["greaterThan", "greater than"], ["lessThan", "less than"], ["greaterThanOrEqual", "greater than or equal to"], ["lessThanOrEqual", "less than or equal to"]];
const STYLES: [string, string][] = [["stop", "Stop (the value isn't kept)"], ["warning", "Warning (asks before keeping it)"], ["information", "Information (keeps it, and says so)"]];

/** A bound typed in the editor as a formula: a number, a date or time read like typing it, or "=…". */
function boundOf(kind: Kind, s: string, d1904?: boolean): string | null {
  const t = s.trim();
  if (!t) return null;
  if (t.startsWith("=")) return t.slice(1);
  if (kind === "date" || kind === "time") { const p = parseInput(t, d1904); return typeof p.v === "number" ? String(p.v) : null; }
  return Number.isFinite(Number(t)) ? String(Number(t)) : null;
}
function boundText(kind: Kind, f?: string, d1904?: boolean): string {
  if (f === undefined) return "";
  const n = Number(f);
  if (!Number.isFinite(n)) return `=${f}`;
  return kind === "date" ? formatText(n, "m/d/yyyy", d1904) : kind === "time" ? formatText(n, "h:mm AM/PM", d1904) : f;
}
const listText = (f?: string) => (f === undefined ? "" : /^".*"$/s.test(f) ? f.slice(1, -1).replace(/""/g, '"') : `=${f}`);

export function DvEditor({ at, rule, where, d1904, onApply, onClear, onClose }: {
  at: { x: number; y: number }; rule?: Dv; where: string; d1904?: boolean;
  onApply: (rule: Omit<Dv, "ranges">) => void; onClear: () => void; onClose: () => void;
}) {
  const [kind, setKind] = useState<Kind>(rule?.type ?? "list");
  const [op, setOp] = useState(rule?.op ?? "between");
  const [lo, setLo] = useState(rule && rule.type !== "list" && rule.type !== "custom" ? boundText(rule.type, rule.f1, d1904) : "");
  const [hi, setHi] = useState(rule && rule.type !== "list" && rule.type !== "custom" ? boundText(rule.type, rule.f2, d1904) : "");
  const [source, setSource] = useState(rule?.type === "list" ? listText(rule.f1) : "");
  const [formula, setFormula] = useState(rule?.type === "custom" ? `=${rule.f1 ?? ""}` : "=");
  const [blank, setBlank] = useState(rule ? !!rule.blank : true);
  const [arrow, setArrow] = useState(rule ? !rule.noArrow : true);
  const [showPrompt, setShowPrompt] = useState(rule ? !!rule.prompt?.show : true);
  const [pTitle, setPTitle] = useState(rule?.prompt?.title ?? "");
  const [pText, setPText] = useState(rule?.prompt?.text ?? "");
  const [showAlert, setShowAlert] = useState(rule ? !!rule.alert?.show : true);
  const [style, setStyle] = useState<string>(rule?.alert?.style ?? "stop");
  const [aTitle, setATitle] = useState(rule?.alert?.title ?? "");
  const [aText, setAText] = useState(rule?.alert?.text ?? "");
  const [err, setErr] = useState<string | null>(null);
  const two = op === "between" || op === "notBetween", bounded = kind !== "any" && kind !== "list" && kind !== "custom";
  const hint = useMemo(() => (kind === "date" ? "like 3/31/2026, or =TODAY()" : kind === "time" ? "like 9:00 AM" : kind === "textLength" ? "a number of characters" : "a number, or =formula"), [kind]);

  const apply = () => {
    const out: Omit<Dv, "ranges"> = { type: kind };
    if (bounded) {
      const a = boundOf(kind, lo, d1904), b = two ? boundOf(kind, hi, d1904) : null;
      if (a === null || (two && b === null)) { setErr(two ? "Fill in both ends: a lowest and a highest value." : "Fill in the value to compare with."); return; }
      if (op !== "between") out.op = op;
      out.f1 = a;
      if (two) out.f2 = b!;
    }
    if (kind === "list") {
      const t = source.trim();
      if (!t) { setErr("Type the choices, separated by commas, or a range like =$H$2:$H$9."); return; }
      if (t.startsWith("=")) { const bad = formulaProblem(t.slice(1)); if (bad) { setErr(bad); return; } out.f1 = t.slice(1); }
      else { const items = t.split(",").map((x) => x.trim()).filter(Boolean).join(","); if (items.length > 255) { setErr("A typed list holds up to 255 characters. Put the choices in cells and point at them instead."); return; } out.f1 = `"${items.replace(/"/g, '""')}"`; }
      if (!arrow) out.noArrow = 1;
    }
    if (kind === "custom") { const f = formula.trim().replace(/^=/, ""); const bad = f ? formulaProblem(f) : "Type a formula that's TRUE for a value that's allowed, like =A2<=B2."; if (bad) { setErr(bad); return; } out.f1 = f; }
    if (blank) out.blank = 1;
    if (showPrompt || pTitle || pText) out.prompt = { ...(pTitle ? { title: pTitle } : {}), ...(pText ? { text: pText } : {}), ...(showPrompt ? { show: 1 as const } : {}) };
    if (showAlert || aTitle || aText || style !== "stop") out.alert = { ...(style !== "stop" ? { style: style as "warning" | "information" } : {}), ...(aTitle ? { title: aTitle } : {}), ...(aText ? { text: aText } : {}), ...(showAlert ? { show: 1 as const } : {}) };
    if (rule?.xml) { out.xml = rule.xml; if (rule.alt !== undefined) out.alt = rule.alt; } // (the file's own element, written again from itself)
    if (rule?.x14) out.x14 = 1;
    onApply(out);
    onClose();
  };
  const sel = (value: string, set: (v: string) => void, opts: [string, string][], label: string) => <select className="select sm" aria-label={label} value={value} onChange={(e) => { set(e.target.value); setErr(null); }}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
  return (
    <Pop at={at} onClose={onClose} label="Data validation" wide>
      <div className="sh-cf">
        <div className="label sh-pop-title">Data validation · <span className="mono">{where}</span></div>
        <label className="sh-cf-field"><span className="dim">Allow</span>{sel(kind, (v) => setKind(v as Kind), KINDS, "Allow")}</label>
        {bounded && <div className="sh-pop-row">{sel(op, setOp, OPS, "Data")}
          <input className="input sm grow" value={lo} onChange={(e) => setLo(e.target.value)} placeholder={two ? `lowest: ${hint}` : hint} aria-label={two ? "Lowest" : "Value"} />
          {two && <><span className="dim">and</span><input className="input sm grow" value={hi} onChange={(e) => setHi(e.target.value)} placeholder="highest" aria-label="Highest" /></>}
        </div>}
        {kind === "list" && <>
          <label className="sh-cf-field"><span className="dim">Choices (separated by commas), or a range like =$H$2:$H$9</span><input className="input sm" value={source} onChange={(e) => setSource(e.target.value)} placeholder="Yes, No, Maybe" autoFocus /></label>
          <label className="sh-value"><input type="checkbox" checked={arrow} onChange={(e) => setArrow(e.target.checked)} /> Show the drop-down arrow in the cell</label>
        </>}
        {kind === "custom" && <label className="sh-cf-field"><span className="dim">Formula that's TRUE for an allowed value (written for the first cell)</span><input className="input sm code" value={formula} onChange={(e) => setFormula(e.target.value)} spellCheck={false} /></label>}
        {kind !== "any" && <label className="sh-value"><input type="checkbox" checked={blank} onChange={(e) => setBlank(e.target.checked)} /> An empty cell is fine</label>}
        <div className="sh-dv-part">
          <label className="sh-value"><input type="checkbox" checked={showPrompt} onChange={(e) => setShowPrompt(e.target.checked)} /> Show a message when the cell is picked</label>
          {showPrompt && <><input className="input sm" value={pTitle} onChange={(e) => setPTitle(e.target.value)} placeholder="Title" maxLength={32} aria-label="Message title" /><textarea className="input sm sh-dv-text" value={pText} onChange={(e) => setPText(e.target.value)} placeholder="What to type here" maxLength={255} aria-label="Message" /></>}
        </div>
        {kind !== "any" && <div className="sh-dv-part">
          <label className="sh-value"><input type="checkbox" checked={showAlert} onChange={(e) => setShowAlert(e.target.checked)} /> Say so when a value isn't allowed</label>
          {showAlert && <>{sel(style, setStyle, STYLES, "Alert style")}<input className="input sm" value={aTitle} onChange={(e) => setATitle(e.target.value)} placeholder="Title" maxLength={32} aria-label="Alert title" /><textarea className="input sm sh-dv-text" value={aText} onChange={(e) => setAText(e.target.value)} placeholder="What's wrong, and what to type instead" maxLength={255} aria-label="Alert message" /></>}
        </div>}
        {err && <div className="sh-cf-err" role="alert">{err}</div>}
        <div className="sh-pop-row">
          <button className="btn sm primary" onClick={apply}>Apply</button>
          {rule && <button className="btn sm" onClick={() => { onClear(); onClose(); }}>Remove the rule here</button>}
          <span className="grow" />
          <button className="btn sm ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Pop>
  );
}

/** A bad entry: Stop keeps the cell as it was (or lets you try again); Warning asks; Information keeps it and says why. */
export function DvAlert({ at, style, title, text, onKeep, onRetry, onCancel }: { at: { x: number; y: number }; style: "stop" | "warning" | "information"; title: string; text: string; onKeep: () => void; onRetry: () => void; onCancel: () => void }) {
  return (
    <Pop at={at} onClose={onRetry} label={title}>
      <div className="sh-dv-alert" role="alertdialog" aria-label={title}>
        <b className={`sh-dv-title ${style}`}>{title}</b>
        <div className="sh-dv-msg">{text}</div>
        {style === "warning" && <div className="dim">Keep this value anyway?</div>}
        <div className="sh-pop-row">
          {style === "stop" && <><button className="btn sm primary" onClick={onRetry} autoFocus>Try again</button><button className="btn sm" onClick={onCancel}>Cancel</button></>}
          {style === "warning" && <><button className="btn sm" onClick={onKeep}>Keep it</button><button className="btn sm primary" onClick={onRetry} autoFocus>Change it</button><button className="btn sm" onClick={onCancel}>Cancel</button></>}
          {style === "information" && <><button className="btn sm primary" onClick={onKeep} autoFocus>OK</button><button className="btn sm" onClick={onCancel}>Cancel</button></>}
        </div>
      </div>
    </Pop>
  );
}

/** The choices of a list rule, under the cell. */
export function DvList({ at, items, value, onPick, onClose }: { at: { x: number; y: number }; items: string[]; value: string; onPick: (v: string) => void; onClose: () => void }) {
  return (
    <Pop at={at} onClose={onClose} label="Choices">
      <div className="sh-dv-list" role="listbox">
        {items.map((x, i) => <button key={`${i}:${x}`} role="option" aria-selected={x.toLowerCase() === value.toLowerCase()} className={`sh-dv-item${x.toLowerCase() === value.toLowerCase() ? " on" : ""}`} onClick={() => { onPick(x); onClose(); }}>{x || "(empty)"}</button>)}
        {!items.length && <div className="dim sh-more">This list has no choices yet.</div>}
      </div>
    </Pop>
  );
}
