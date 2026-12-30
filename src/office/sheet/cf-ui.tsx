// The Conditional formatting menu, the rule editor and the rules list. What a rule means and how it's worked out and
// saved lives in cf.ts; this is only the part a person touches.
import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Pencil, Trash2 } from "lucide-react";
import type { MenuItem } from "../../components/ContextMenu";
import { a1, rectA1, type Book, type CfRule, type Cfvo, type Rect, type Style } from "./model.ts";
import { ICON_SETS, describe, parseSqref, ruleFormula, sqrefOf } from "./cf.ts";
import { formulaProblem } from "./formula.ts";
import { CfIcon } from "./CfIcon";
import { Pop } from "./parts";
import { IconButton } from "../../components/ui";

// ── Presets (the looks Excel's own menus offer, in our words) ──
export const LOOKS: { id: string; label: string; look: Style }[] = [
  { id: "red", label: "Light red fill, dark red text", look: { fill: "#FFC7CE", color: "#9C0006" } },
  { id: "yellow", label: "Yellow fill, dark yellow text", look: { fill: "#FFEB9C", color: "#9C5700" } },
  { id: "green", label: "Green fill, dark green text", look: { fill: "#C6EFCE", color: "#006100" } },
  { id: "redfill", label: "Light red fill", look: { fill: "#FFC7CE" } },
  { id: "redtext", label: "Red text", look: { color: "#9C0006" } },
  { id: "bold", label: "Bold text", look: { b: 1 } },
];
const SCALES: { id: string; label: string; c: string[] }[] = [
  { id: "gyr", label: "High green, middle yellow, low red", c: ["#F8696B", "#FFEB84", "#63BE7B"] },
  { id: "ryg", label: "High red, middle yellow, low green", c: ["#63BE7B", "#FFEB84", "#F8696B"] },
  { id: "gw", label: "High green, low white", c: ["#FCFCFF", "#63BE7B"] },
  { id: "rw", label: "High red, low white", c: ["#FCFCFF", "#F8696B"] },
  { id: "bwr", label: "High red, middle white, low blue", c: ["#5A8AC6", "#FCFCFF", "#F8696B"] },
];
const BARS: { label: string; c: string }[] = [{ label: "Blue", c: "#638EC6" }, { label: "Green", c: "#63C384" }, { label: "Red", c: "#FF555A" }, { label: "Orange", c: "#FFB628" }, { label: "Light blue", c: "#008AEF" }, { label: "Purple", c: "#D6007B" }];
const ICONS = ["3Arrows", "3TrafficLights1", "3Symbols", "3Flags", "4Rating", "5Arrows", "3ArrowsGray", "3Signs", "4TrafficLights", "5Quarters"];
const steps = (n: number): Cfvo[] => Array.from({ length: n }, (_, k) => ({ t: "percent", v: String(Math.round((k * 100) / n)) }));
export const scaleRule = (c: string[]): Omit<CfRule, "pri"> => ({ type: "colorScale", scale: { v: c.length === 3 ? [{ t: "min" }, { t: "percentile", v: "50" }, { t: "max" }] : [{ t: "min" }, { t: "max" }], c } });
export const barRule = (c: string): Omit<CfRule, "pri"> => ({ type: "dataBar", bar: { v: [{ t: "min" }, { t: "max" }], c, minL: 0, maxL: 100 } });
export const iconRule = (set: string): Omit<CfRule, "pri"> => ({ type: "iconSet", icons: { set, v: steps(Number(set[0]) || 3) } });

// ── The menu ─────────────────────────────────────────────
export type Kind = "cell" | "text" | "date" | "top" | "average" | "dupes" | "blanks" | "formula" | "scale" | "bar" | "icons";
export type Draft = { kind: Kind; op?: string; top?: "top" | "bottom"; pct?: boolean; below?: boolean; dupe?: "duplicateValues" | "uniqueValues" };
export function cfMenu(o: { open: (d: Draft) => void; quick: (rule: Omit<CfRule, "pri">) => void; manage: () => void; clear: (all: boolean) => void; sub: (title: string, items: MenuItem[]) => MenuItem; hasRules: boolean }): MenuItem[] {
  return [
    o.sub("Highlight cells", [
      { label: "Greater than…", onClick: () => o.open({ kind: "cell", op: "greaterThan" }) }, { label: "Less than…", onClick: () => o.open({ kind: "cell", op: "lessThan" }) },
      { label: "Between…", onClick: () => o.open({ kind: "cell", op: "between" }) }, { label: "Equal to…", onClick: () => o.open({ kind: "cell", op: "equal" }) }, "sep",
      { label: "Text that contains…", onClick: () => o.open({ kind: "text" }) }, { label: "A date occurring…", onClick: () => o.open({ kind: "date" }) },
      { label: "Duplicate values…", onClick: () => o.open({ kind: "dupes", dupe: "duplicateValues" }) }, { label: "Unique values…", onClick: () => o.open({ kind: "dupes", dupe: "uniqueValues" }) },
      { label: "Blank cells, errors…", onClick: () => o.open({ kind: "blanks" }) },
    ]),
    o.sub("Top and bottom", [
      { label: "Top 10 items…", onClick: () => o.open({ kind: "top", top: "top" }) }, { label: "Top 10%…", onClick: () => o.open({ kind: "top", top: "top", pct: true }) },
      { label: "Bottom 10 items…", onClick: () => o.open({ kind: "top", top: "bottom" }) }, { label: "Bottom 10%…", onClick: () => o.open({ kind: "top", top: "bottom", pct: true }) }, "sep",
      { label: "Above average…", onClick: () => o.open({ kind: "average" }) }, { label: "Below average…", onClick: () => o.open({ kind: "average", below: true }) },
    ]),
    o.sub("Data bars", BARS.map((b) => ({ label: b.label, onClick: () => o.quick(barRule(b.c)) }))),
    o.sub("Colour scales", SCALES.map((s) => ({ label: s.label, onClick: () => o.quick(scaleRule(s.c)) }))),
    o.sub("Icon sets", ICONS.map((set) => ({ label: ICON_SETS[set][0].toUpperCase() + ICON_SETS[set].slice(1), onClick: () => o.quick(iconRule(set)) }))),
    "sep",
    { label: "New rule with a formula…", onClick: () => o.open({ kind: "formula" }) },
    { label: "Manage rules…", onClick: o.manage },
    "sep",
    { label: "Clear rules from the selection", onClick: () => o.clear(false), disabled: !o.hasRules },
    { label: "Clear rules from this sheet", onClick: () => o.clear(true), disabled: !o.hasRules },
  ];
}

// ── The rule editor ──────────────────────────────────────
const KINDS: { id: Kind; label: string }[] = [
  { id: "cell", label: "Cell value" }, { id: "text", label: "Text" }, { id: "date", label: "Dates" }, { id: "top", label: "Top or bottom" }, { id: "average", label: "Above or below average" },
  { id: "dupes", label: "Duplicates or unique values" }, { id: "blanks", label: "Blanks or errors" }, { id: "formula", label: "A formula is true" },
  { id: "scale", label: "Colour scale" }, { id: "bar", label: "Data bar" }, { id: "icons", label: "Icon set" },
];
const CELL_OPS: [string, string][] = [["greaterThan", "greater than"], ["greaterThanOrEqual", "greater than or equal to"], ["lessThan", "less than"], ["lessThanOrEqual", "less than or equal to"], ["equal", "equal to"], ["notEqual", "not equal to"], ["between", "between"], ["notBetween", "not between"]];
const TEXT_OPS: [string, string, string][] = [["containsText", "containsText", "contains"], ["notContainsText", "notContains", "doesn't contain"], ["beginsWith", "beginsWith", "begins with"], ["endsWith", "endsWith", "ends with"]];
const PERIOD_OPS: [string, string][] = [["yesterday", "yesterday"], ["today", "today"], ["tomorrow", "tomorrow"], ["last7Days", "in the last 7 days"], ["lastWeek", "last week"], ["thisWeek", "this week"], ["nextWeek", "next week"], ["lastMonth", "last month"], ["thisMonth", "this month"], ["nextMonth", "next month"]];
const BLANK_OPS: [string, string][] = [["containsBlanks", "blank"], ["notContainsBlanks", "not blank"], ["containsErrors", "an error"], ["notContainsErrors", "not an error"]];
const kindOf = (r: CfRule): Kind => r.scale ? "scale" : r.bar ? "bar" : r.icons ? "icons" : r.type === "cellIs" ? "cell" : r.type === "timePeriod" ? "date" : r.type === "top10" ? "top" : r.type === "aboveAverage" ? "average"
  : r.type === "duplicateValues" || r.type === "uniqueValues" ? "dupes" : /Blanks|Errors/.test(r.type) ? "blanks" : /Text|With$/.test(r.type) ? "text" : "formula";
/** A value typed for a rule: a number stays a number, "=…" is a formula, anything else is text in quotes. */
const asFormula = (s: string) => { const t = s.trim(); return t.startsWith("=") ? t.slice(1) : t !== "" && Number.isFinite(Number(t)) ? t : `"${t.replace(/"/g, '""')}"`; };
const asTyped = (f?: string) => (f === undefined ? "" : /^"(.*)"$/s.test(f) ? f.slice(1, -1).replace(/""/g, '"') : Number.isFinite(Number(f)) ? f : `=${f}`);

export function CfEditor({ at, sel, rule, ranges, draft, onSave, onClose }: {
  at: { x: number; y: number }; sel: Rect; rule?: CfRule; ranges?: readonly Rect[]; draft?: Draft;
  onSave: (rule: Omit<CfRule, "pri"> & { pri?: number }, ranges: Rect[]) => string | null; onClose: () => void;
}) {
  const r0 = rule;
  const [kind, setKind] = useState<Kind>(r0 ? kindOf(r0) : draft?.kind ?? "cell");
  const [op, setOp] = useState(r0?.type === "cellIs" ? r0.op ?? "equal" : draft?.op ?? "greaterThan");
  const [v1, setV1] = useState(r0?.type === "cellIs" ? asTyped(r0.f?.[0]) : "");
  const [v2, setV2] = useState(r0?.type === "cellIs" ? asTyped(r0.f?.[1]) : "");
  const [textOp, setTextOp] = useState(r0 && kindOf(r0) === "text" ? r0.type : "containsText");
  const [text, setText] = useState(r0?.text ?? "");
  const [period, setPeriod] = useState(r0?.period ?? "yesterday");
  const [rank, setRank] = useState(String(r0?.rank ?? 10));
  const [pct, setPct] = useState(!!(r0?.pct ?? draft?.pct));
  const [bottom, setBottom] = useState(!!(r0?.bottom ?? (draft?.top === "bottom")));
  const [below, setBelow] = useState(!!(r0?.below ?? draft?.below));
  const [dupe, setDupe] = useState(r0 && kindOf(r0) === "dupes" ? r0.type : draft?.dupe ?? "duplicateValues");
  const [blank, setBlank] = useState(r0 && kindOf(r0) === "blanks" ? r0.type : "containsBlanks");
  const [formula, setFormula] = useState(r0?.type === "expression" ? `=${r0.f?.[0] ?? ""}` : "=");
  const startLook = r0?.look ?? LOOKS[0].look;
  const [lookId, setLookId] = useState(LOOKS.find((l) => JSON.stringify(l.look) === JSON.stringify(startLook))?.id ?? "custom");
  const [custom, setCustom] = useState<Style>(startLook);
  const [scale, setScale] = useState(r0?.scale ? "keep" : "gyr");
  const [barC, setBarC] = useState(r0?.bar?.c ?? BARS[0].c);
  const [iconSet, setIconSet] = useState(r0?.icons?.set ?? "3TrafficLights1");
  const [rev, setRev] = useState(!!r0?.icons?.rev);
  const [hide, setHide] = useState(!!(r0?.icons?.hide ?? r0?.bar?.hide));
  const [stop, setStop] = useState(!!r0?.stop);
  const [where, setWhere] = useState(sqrefOf(ranges ?? [sel]));
  const [err, setErr] = useState<string | null>(null);
  const first = useMemo(() => { const q = parseSqref(where)[0] ?? sel; return a1(q.r1, q.c1); }, [where, sel]);
  const look = lookId === "custom" ? custom : LOOKS.find((l) => l.id === lookId)!.look;

  const build = (): Omit<CfRule, "pri"> | string => {
    const keep = { ...(stop ? { stop: 1 as const } : {}) };
    if (kind === "cell") {
      if (!v1.trim() || ((op === "between" || op === "notBetween") && !v2.trim())) return "Type the value to compare with.";
      return { type: "cellIs", op, f: op === "between" || op === "notBetween" ? [asFormula(v1), asFormula(v2)] : [asFormula(v1)], look, ...keep };
    }
    if (kind === "text") {
      if (!text) return "Type the text to look for.";
      const t = TEXT_OPS.find((x) => x[0] === textOp)!;
      return { type: t[0], op: t[1], text, f: [ruleFormula({ type: t[0], text }, first)!], look, ...keep };
    }
    if (kind === "date") return { type: "timePeriod", period, f: [ruleFormula({ type: "timePeriod", period }, first)!], look, ...keep };
    if (kind === "top") { const n = Math.round(Number(rank)); if (!(n >= 1 && n <= (pct ? 100 : 1000))) return pct ? "Pick a percent from 1 to 100." : "Pick how many, from 1 to 1,000."; return { type: "top10", rank: n, ...(pct ? { pct: 1 } : {}), ...(bottom ? { bottom: 1 } : {}), look, ...keep }; }
    if (kind === "average") return { type: "aboveAverage", ...(below ? { below: 1 } : {}), look, ...keep };
    if (kind === "dupes") return { type: dupe, look, ...keep };
    if (kind === "blanks") return { type: blank, f: [ruleFormula({ type: blank }, first)!], look, ...keep };
    if (kind === "formula") {
      const f = formula.trim().replace(/^=/, "");
      if (!f) return "Type a formula, like =$B2>100.";
      const bad = formulaProblem(f);
      if (bad) return bad;
      return { type: "expression", f: [f], look, ...keep };
    }
    if (kind === "scale") return scale === "keep" && r0?.scale ? { type: "colorScale", scale: r0.scale } : scaleRule(SCALES.find((s) => s.id === scale)!.c);
    // an edited bar keeps what it had (lengths, axis, the newer-Excel settings) unless its colour changes
    if (kind === "bar") { const base = r0?.bar ? { ...r0.bar, c: barC, ext: barC === r0.bar.c ? r0.bar.ext : undefined } : barRule(barC).bar!; const { hide: _h, ...rest } = base; return { type: "dataBar", bar: hide ? { ...rest, hide: 1 } : rest }; }
    return { type: "iconSet", icons: { set: iconSet, v: r0?.icons && r0.icons.set[0] === iconSet[0] ? r0.icons.v : steps(Number(iconSet[0]) || 3), ...(rev ? { rev: 1 as const } : {}), ...(hide ? { hide: 1 as const } : {}) } };
  };
  const save = () => {
    const q = parseSqref(where.replace(/\$/g, "").toUpperCase());
    if (!q.length) { setErr("Applies to: type cells like B2:B20 (or several, with spaces between)."); return; }
    const out = build();
    if (typeof out === "string") { setErr(out); return; }
    const problem = onSave(out, q);
    if (problem) setErr(problem); else onClose();
  };
  const field = (label: string, el: ReactNode) => <label className="sh-cf-field"><span className="dim">{label}</span>{el}</label>;
  const sel_ = (value: string, set: (v: string) => void, opts: [string, string][]) => <select className="select sm" value={value} onChange={(e) => set(e.target.value)}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
  const paints = kind !== "scale" && kind !== "bar" && kind !== "icons";
  return (
    <Pop at={at} onClose={onClose} label={rule ? "Edit rule" : "New rule"} wide>
      <div className="sh-cf">
        <div className="label sh-pop-title">{rule ? "Edit rule" : "New rule"}</div>
        {field("Format cells when", sel_(kind, (v) => { setKind(v as Kind); setErr(null); }, KINDS.map((k) => [k.id, k.label])))}
        {kind === "cell" && <div className="sh-pop-row">{sel_(op, setOp, CELL_OPS)}<input className="input sm grow" value={v1} onChange={(e) => setV1(e.target.value)} placeholder="a number, text, or =formula" autoFocus />{(op === "between" || op === "notBetween") && <><span className="dim">and</span><input className="input sm grow" value={v2} onChange={(e) => setV2(e.target.value)} /></>}</div>}
        {kind === "text" && <div className="sh-pop-row">{sel_(textOp, setTextOp, TEXT_OPS.map(([t, , l]) => [t, l]))}<input className="input sm grow" value={text} onChange={(e) => setText(e.target.value)} autoFocus /></div>}
        {kind === "date" && field("The date is", sel_(period, setPeriod, PERIOD_OPS))}
        {kind === "top" && <div className="sh-pop-row">{sel_(bottom ? "bottom" : "top", (v) => setBottom(v === "bottom"), [["top", "Top"], ["bottom", "Bottom"]])}<input className="input sm sh-cf-num" value={rank} onChange={(e) => setRank(e.target.value)} inputMode="numeric" />{sel_(pct ? "pct" : "items", (v) => setPct(v === "pct"), [["items", "items"], ["pct", "percent"]])}</div>}
        {kind === "average" && field("Values", sel_(below ? "below" : "above", (v) => setBelow(v === "below"), [["above", "above the average"], ["below", "below the average"]]))}
        {kind === "dupes" && field("Values that are", sel_(dupe, setDupe, [["duplicateValues", "duplicates"], ["uniqueValues", "unique (only once)"]]))}
        {kind === "blanks" && field("Cells that are", sel_(blank, setBlank, BLANK_OPS))}
        {kind === "formula" && <>{field(`Formula (written for ${first}; $ keeps a column or row fixed)`, <input className="input sm code" value={formula} onChange={(e) => setFormula(e.target.value)} spellCheck={false} autoFocus />)}</>}
        {kind === "scale" && field("Colours", sel_(scale, setScale, [...(r0?.scale ? [["keep", "As it is now"] as [string, string]] : []), ...SCALES.map((s) => [s.id, s.label] as [string, string])]))}
        {kind === "bar" && field("Bar colour", sel_(barC, setBarC, BARS.map((b) => [b.c, b.label])))}
        {kind === "icons" && <>
          {field("Icons", sel_(iconSet, setIconSet, Object.entries(ICON_SETS).map(([k, l]) => [k, l[0].toUpperCase() + l.slice(1)])))}
          <div className="sh-cf-icons">{Array.from({ length: Number(iconSet[0]) || 3 }, (_, i) => <CfIcon key={i} set={iconSet} i={rev ? (Number(iconSet[0]) || 3) - 1 - i : i} n={Number(iconSet[0]) || 3} />)}<span className="dim">lowest to highest</span></div>
          <label className="sh-value"><input type="checkbox" checked={rev} onChange={(e) => setRev(e.target.checked)} /> Reverse the order</label>
        </>}
        {(kind === "icons" || kind === "bar") && <label className="sh-value"><input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} /> Show the {kind === "bar" ? "bar" : "icon"} only (hide the value)</label>}
        {paints && <>
          {field("Format with", sel_(lookId, setLookId, [...LOOKS.map((l) => [l.id, l.label] as [string, string]), ["custom", "Custom…"]]))}
          {lookId === "custom" && <div className="sh-pop-row">
            <label className="btn sm sh-custom">Fill<input type="color" value={custom.fill ?? "#ffffff"} onChange={(e) => setCustom({ ...custom, fill: e.target.value.toUpperCase() })} /></label>
            <label className="btn sm sh-custom">Text<input type="color" value={custom.color ?? "#000000"} onChange={(e) => setCustom({ ...custom, color: e.target.value.toUpperCase() })} /></label>
            <label className="sh-value"><input type="checkbox" checked={!!custom.b} onChange={(e) => setCustom({ ...custom, b: e.target.checked ? 1 : undefined })} /> Bold</label>
            <label className="sh-value"><input type="checkbox" checked={!!custom.i} onChange={(e) => setCustom({ ...custom, i: e.target.checked ? 1 : undefined })} /> Italic</label>
            <button className="btn sm ghost" onClick={() => setCustom({})}>No fill</button>
          </div>}
          <div className="sh-cf-sample" style={{ background: look.fill ?? "#fff", color: look.color ?? "#000", fontWeight: look.b ? 700 : 400, fontStyle: look.i ? "italic" : "normal" }}>AaBb 123</div>
          <label className="sh-value"><input type="checkbox" checked={stop} onChange={(e) => setStop(e.target.checked)} /> Stop here when this rule is true</label>
        </>}
        {field("Applies to", <input className="input sm mono" value={where} onChange={(e) => setWhere(e.target.value)} spellCheck={false} />)}
        {err && <div className="sh-cf-err" role="alert">{err}</div>}
        <div className="sh-pop-row">
          <button className="btn sm primary" onClick={save}>{rule ? "Save" : "Add rule"}</button>
          <span className="grow" />
          <button className="btn sm ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Pop>
  );
}

// ── The rules list ───────────────────────────────────────
export function CfManager({ book, si, sel, at, onEdit, onMove, onDelete, onNew, onClose }: {
  book: Book; si: number; sel: Rect; at: { x: number; y: number };
  onEdit: (bi: number, ri: number) => void; onMove: (bi: number, ri: number, dir: -1 | 1) => void; onDelete: (bi: number, ri: number) => void; onNew: () => void; onClose: () => void;
}) {
  const [scope, setScope] = useState<"sel" | "sheet">("sheet");
  const cf = book.sheets[si].cf ?? [];
  const hit = (q: Rect) => q.r1 <= sel.r2 && q.r2 >= sel.r1 && q.c1 <= sel.c2 && q.c2 >= sel.c1;
  const rows = cf.flatMap((b, bi) => b.rules.map((r, ri) => ({ b, r, bi, ri }))).filter((x) => scope === "sheet" || x.b.ranges.some(hit)).sort((x, y) => x.r.pri - y.r.pri);
  const swatch = (r: CfRule) => r.scale ? <i className="sh-cf-sw" style={{ background: `linear-gradient(90deg, ${r.scale.c.join(", ")})` }} />
    : r.bar ? <i className="sh-cf-sw" style={{ background: `linear-gradient(90deg, ${r.bar.c} 60%, transparent 60%)` }} />
    : r.icons ? <span className="sh-cf-sw icons">{[0, 1, 2].map((i) => <CfIcon key={i} set={r.icons!.set} i={Math.round((i * (Number(r.icons!.set[0]) - 1 || 2)) / 2)} n={Number(r.icons!.set[0]) || 3} />)}</span>
    : <i className="sh-cf-sw" style={{ background: r.look?.fill ?? "#fff", color: r.look?.color ?? "#000", fontWeight: r.look?.b ? 700 : 400 }}>Aa</i>;
  return (
    <Pop at={at} onClose={onClose} label="Conditional formatting rules" wide>
      <div className="sh-cf sh-cf-list">
        <div className="sh-pop-row"><b className="grow">Conditional formatting rules</b>
          <select className="select sm" value={scope} onChange={(e) => setScope(e.target.value as "sel" | "sheet")}><option value="sheet">This sheet</option><option value="sel">The selected cells</option></select>
        </div>
        <div className="dim">Rules higher in the list are checked first.</div>
        <div className="sh-cf-rows">
          {rows.map(({ b, r, bi, ri }, k) => (
            <div key={`${bi}:${ri}`} className="sh-cf-row">
              {swatch(r)}
              <span className="grow ellipsis" title={describe(r)}>{describe(r)}{r.stop ? " · stops" : ""}</span>
              <span className="mono dim ellipsis sh-cf-where" title={sqrefOf(b.ranges)}>{b.ranges.map(rectA1).join(" ")}</span>
              <IconButton label="Move up" title="Check it earlier" disabled={k === 0} onClick={() => onMove(bi, ri, -1)} icon={<ArrowUp size={13} />} />
              <IconButton label="Move down" title="Check it later" disabled={k === rows.length - 1} onClick={() => onMove(bi, ri, 1)} icon={<ArrowDown size={13} />} />
              <IconButton label="Edit" title={r.x14 ? "This rule was made in a newer Excel and can only be moved or deleted here" : "Edit"} disabled={!!r.x14} onClick={() => onEdit(bi, ri)} icon={<Pencil size={13} />} />
              <IconButton label="Delete" onClick={() => onDelete(bi, ri)} icon={<Trash2 size={13} />} />
            </div>
          ))}
          {!rows.length && <div className="dim sh-more">{scope === "sel" ? "No rules on the selected cells." : "No rules on this sheet yet."}</div>}
        </div>
        <div className="sh-pop-row"><button className="btn sm primary" onClick={onNew}>New rule</button><span className="grow" /><button className="btn sm ghost" onClick={onClose}>Close</button></div>
      </div>
    </Pop>
  );
}
