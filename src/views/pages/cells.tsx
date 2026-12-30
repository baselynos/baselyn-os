// Pages: one property's value, shown (a table cell, a card, the row's page) and edited (inline for text and numbers, a
// picker for options, dates and relations). Computed properties (Linked from, rollups, created, edited) only show.
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { cleanInline, COLORS, localDay, newId, plainText, type Color, type Computed, type Linked, type Option, type Prop, type Row, type Value } from "../../lib/pages-model";
import { anchorOf, ItemList, Popover, useListNav, type Anchor, type Item } from "./menus";

export const PROP_ICON: Record<string, string> = {
  title: "Aa", text: "≡", number: "#", select: "◉", multi: "☰", status: "◔", date: "📅", checkbox: "☑", url: "🔗", email: "@",
  relation: "↗", backrel: "↙", rollup: "Σ", created: "⏱", updated: "✎",
};
const fmtDate = (v: string) => {
  const d = new Date(v.length === 10 ? `${v}T12:00:00` : v);
  if (Number.isNaN(+d)) return v;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }) + (v.length > 10 ? ` ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : "");
};
const today = () => localDay();
export function dueHint(v: string): { text: string; late: boolean } {
  const days = Math.round((Date.parse(`${v.slice(0, 10)}T12:00:00`) - Date.parse(`${today()}T12:00:00`)) / 864e5);
  return { text: days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday" : days < 0 ? `${-days}d ago` : days <= 7 ? `in ${days}d` : "", late: days < 0 };
}
export const Tag = ({ name, color }: { name: string; color: Color }) => <span className={`pg-tag c-${color}`}>{name}</span>;

/** The value as it reads (no editing). `linked` gives relation titles; `rowOf` opens one. */
export function CellView({ prop, value, computed, linked, onOpen, wrap = false, finished = false }: {
  prop: Prop; value: Value | undefined; computed?: Computed; linked?: Record<string, Linked>; onOpen?: (id: string) => void; wrap?: boolean;
  /** the row is done (rowFinished): a date is just a date, not "6d ago" */
  finished?: boolean;
}) {
  const v = prop.type === "backrel" || prop.type === "rollup" || prop.type === "created" || prop.type === "updated" ? computed?.[prop.id] : value;
  if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) return <span className="pg-empty">{prop.type === "checkbox" ? <span className="pg-cb" /> : ""}</span>;
  switch (prop.type) {
    case "text": return <span className={`pg-cell-text ${wrap ? "wrap" : ""}`} dangerouslySetInnerHTML={{ __html: cleanInline(String(v)) }} />;
    case "number": return <span className="pg-num">{fmtNumber(Number(v), prop.format)}</span>;
    case "select": case "status": { const o = prop.options?.find((x) => x.id === v); return o ? <Tag name={o.name} color={o.color} /> : <span className="pg-empty" />; }
    case "multi": return <span className="pg-tags">{(v as string[]).map((id) => { const o = prop.options?.find((x) => x.id === id); return o ? <Tag key={id} name={o.name} color={o.color} /> : null; })}</span>;
    case "date": { const h = finished ? { text: "", late: false } : dueHint(String(v)); return <span className="pg-date">{fmtDate(String(v))}{h.text && <small className={h.late ? "late" : ""}> · {h.text}</small>}</span>; }
    case "checkbox": return <span className={`pg-cb ${v ? "on" : ""}`}>{v ? <Check size={11} /> : null}</span>;
    case "url": return <a className="pg-link" href={String(v)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>{String(v).replace(/^https?:\/\/(www\.)?/, "").slice(0, 60)}</a>;
    case "email": return <a className="pg-link" href={`mailto:${v}`} onClick={(e) => e.stopPropagation()}>{String(v)}</a>;
    case "relation": case "backrel": {
      const db = prop.type === "relation" ? prop.to : prop.from;
      const rows = db ? linked?.[db]?.rows ?? [] : [];
      return <span className="pg-tags">{(v as string[]).map((id) => { const r = rows.find((x) => x.id === id); if (!r) return null;
        // on a card (itself a button) a linked row is a plain chip: the card opens the row
        return onOpen ? <button key={id} type="button" className="pg-rel" onClick={(e) => { e.stopPropagation(); onOpen(id); }}><span className="pg-rel-t">{r.icon || "📄"} {r.title || "Untitled"}</span></button> : <span key={id} className="pg-rel">{r.icon || "📄"} {r.title || "Untitled"}</span>; })}</span>;
    }
    case "rollup": return prop.fn === "percent-where" ? <span className="pg-progress"><i><b style={{ width: `${Math.min(100, Number(v))}%` }} /></i>{v}%</span> : <span className="pg-num">{typeof v === "number" ? fmtNumber(v) : String(v)}</span>;
    case "created": case "updated": return <span className="pg-date dim">{fmtDate(String(v).slice(0, 16))}</span>;
    default: return <span>{String(v)}</span>;
  }
}
export const fmtNumber = (n: number, f?: Prop["format"]) => f === "percent" ? `${n}%` : f === "dollar" ? n.toLocaleString(undefined, { style: "currency", currency: "USD" }) : n.toLocaleString(undefined, { useGrouping: f !== "ungrouped" });

/** Edit one value. Text-like values edit inline (Enter or leaving saves, Escape cancels); options, dates and relations
 *  open a picker. `onSet(v)` stores it (null clears); `onSchema(prop)` saves new options created while picking. */
export function CellEdit({ prop, value, linked, at, onSet, onSchema, onDone, onAddLinked }: {
  prop: Prop; value: Value | undefined; linked?: Record<string, Linked>; at: Anchor;
  onSet: (v: Value) => void; onSchema: (p: Prop) => void; onDone: () => void; onAddLinked?: (db: string, title: string) => Promise<Row>;
}) {
  if (prop.type === "select" || prop.type === "status" || prop.type === "multi") return <OptionPicker prop={prop} value={value} at={at} onSet={onSet} onSchema={onSchema} onDone={onDone} />;
  if (prop.type === "date") return <DatePicker value={typeof value === "string" ? value : ""} at={at} onSet={onSet} onDone={onDone} />;
  if (prop.type === "relation") return <RelationPicker prop={prop} value={(value as string[] | undefined) ?? []} linked={linked} at={at} onSet={onSet} onDone={onDone} onAdd={onAddLinked} />;
  return <TextPop prop={prop} value={value} at={at} onSet={onSet} onDone={onDone} />;
}

function TextPop({ prop, value, at, onSet, onDone }: { prop: Prop; value: Value | undefined; at: Anchor; onSet: (v: Value) => void; onDone: () => void }) {
  const [v, setV] = useState(prop.type === "text" ? plainText(String(value ?? "")) : value === undefined || value === null ? "" : String(value));
  const done = (save: boolean) => { if (save) { const t = v.trim(); onSet(prop.type === "number" ? (t === "" ? null : Number(t)) : t === "" ? null : prop.type === "text" ? v.replace(/&/g, "&amp;").replace(/</g, "&lt;") : t); } onDone(); };
  return (
    <Popover at={at} onClose={() => done(true)} width={prop.type === "text" ? 360 : 260}>
      {prop.type === "text"
        ? <textarea className="textarea pg-cell-input" autoFocus rows={3} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); done(true); } if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } }} />
        : <input className="input pg-cell-input" autoFocus inputMode={prop.type === "number" ? "decimal" : undefined} type={prop.type === "email" ? "email" : prop.type === "url" ? "url" : "text"} value={v}
            placeholder={prop.type === "url" ? "https://…" : prop.type === "email" ? "name@mail.example" : ""} onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); done(true); } if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } }} />}
    </Popover>
  );
}

function OptionPicker({ prop, value, at, onSet, onSchema, onDone }: { prop: Prop; value: Value | undefined; at: Anchor; onSet: (v: Value) => void; onSchema: (p: Prop) => void; onDone: () => void }) {
  const multi = prop.type === "multi";
  const [q, setQ] = useState("");
  const [opts, setOpts] = useState<Option[]>(prop.options ?? []);
  const [sel, setSel] = useState<string[]>(Array.isArray(value) ? value : typeof value === "string" ? [value] : []);
  const [editing, setEditing] = useState<{ o: Option; at: Anchor } | null>(null);
  const shown = opts.filter((o) => o.name.toLowerCase().includes(q.trim().toLowerCase()));
  const exact = opts.some((o) => o.name.toLowerCase() === q.trim().toLowerCase());
  const items: Item[] = [
    ...shown.map((o) => ({ id: o.id, label: o.name, icon: sel.includes(o.id) ? <Check size={13} /> : <span className={`pg-dot c-${o.color}`} /> })),
    ...(q.trim() && !exact ? [{ id: "new", label: `Create “${q.trim()}”`, icon: <Plus size={13} /> }] : []),
  ];
  const choose = (it: Item) => {
    let id = it.id;
    if (id === "new") {
      const o: Option = { id: newId(), name: q.trim().slice(0, 100), color: COLORS[1 + (opts.length % (COLORS.length - 1))] };
      const next = [...opts, o]; setOpts(next); onSchema({ ...prop, options: next }); id = o.id; setQ("");
    }
    if (multi) { const next = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]; setSel(next); onSet(next); }
    else { onSet(sel[0] === id ? null : id); onDone(); }
  };
  const nav = useListNav(items, choose);
  const saveOpt = (o: Option) => { const next = opts.map((x) => (x.id === o.id ? o : x)); setOpts(next); onSchema({ ...prop, options: next }); };
  return (
    <Popover at={at} onClose={onDone} width={280} keep={(t) => !!(t as HTMLElement)?.closest?.(".pg-opt-edit")}>
      <div className="pg-pick-head">
        {multi && sel.length > 0 && <div className="pg-tags">{sel.map((id) => { const o = opts.find((x) => x.id === id); return o ? <span key={id} className={`pg-tag c-${o.color}`}>{o.name}<button type="button" onClick={() => { const next = sel.filter((x) => x !== id); setSel(next); onSet(next); }} aria-label={`Remove ${o.name}`}><X size={10} /></button></span> : null; })}</div>}
        <input className="input" autoFocus placeholder={opts.length ? "Search or create an option" : "Type to create an option"} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (!nav.onKey(e) && e.key === "Backspace" && !q && multi && sel.length) { const next = sel.slice(0, -1); setSel(next); onSet(next); } }} />
      </div>
      <ItemList items={items} active={nav.active} onHover={nav.setActive} onPick={choose} empty="No options yet" />
      {shown.length > 0 && <div className="pg-pop-foot">{shown.slice(0, 12).map((o) => <button key={o.id} type="button" className="pg-opt" title="Rename, recolor or remove" onClick={(e) => setEditing({ o, at: anchorOf(e.currentTarget) })}><span className={`pg-dot c-${o.color}`} />{o.name}</button>)}</div>}
      {editing && (
        <Popover at={editing.at} onClose={() => setEditing(null)} width={220} className="pg-opt-edit">
          <input className="input" defaultValue={editing.o.name} autoFocus onKeyDown={(e) => { if (e.key === "Enter") { const name = (e.target as HTMLInputElement).value.trim(); if (name) saveOpt({ ...editing.o, name }); setEditing(null); } }} onBlur={(e) => { const name = e.target.value.trim(); if (name && name !== editing.o.name) saveOpt({ ...editing.o, name }); }} />
          <div className="pg-colors">{COLORS.map((c) => <button key={c} type="button" className={`pg-dot big c-${c} ${editing.o.color === c ? "on" : ""}`} aria-label={c} onClick={() => { saveOpt({ ...editing.o, color: c }); setEditing({ ...editing, o: { ...editing.o, color: c } }); }} />)}</div>
          <button type="button" className="btn ghost sm danger" onClick={() => { const next = opts.filter((x) => x.id !== editing.o.id); setOpts(next); onSchema({ ...prop, options: next }); if (sel.includes(editing.o.id)) { const s2 = sel.filter((x) => x !== editing.o.id); setSel(s2); onSet(multi ? s2 : null); } setEditing(null); }}>Delete option</button>
        </Popover>
      )}
    </Popover>
  );
}

function DatePicker({ value, at, onSet, onDone }: { value: string; at: Anchor; onSet: (v: Value) => void; onDone: () => void }) {
  const [day, setDay] = useState(value.slice(0, 10));
  const [time, setTime] = useState(value.length > 10 ? value.slice(11, 16) : "");
  const [withTime, setWithTime] = useState(value.length > 10);
  const out = (d: string, t: string, wt: boolean) => (d ? (wt && t ? `${d}T${t}` : d) : null);
  return (
    <Popover at={at} onClose={onDone} width={260}>
      <div className="pg-date-pop">
        <input className="input" type="date" autoFocus value={day} onChange={(e) => { setDay(e.target.value); onSet(out(e.target.value, time, withTime)); }} />
        {withTime && <input className="input" type="time" value={time} onChange={(e) => { setTime(e.target.value); onSet(out(day, e.target.value, true)); }} />}
        <div className="pg-date-row">
          <button type="button" className="btn ghost sm" onClick={() => { const t = today(); setDay(t); onSet(out(t, time, withTime)); }}>Today</button>
          <button type="button" className="btn ghost sm" onClick={() => { const nt = !withTime; setWithTime(nt); onSet(out(day, time, nt)); }}>{withTime ? "No time" : "Add a time"}</button>
          <button type="button" className="btn ghost sm" onClick={() => { onSet(null); onDone(); }}>Clear</button>
        </div>
      </div>
    </Popover>
  );
}

function RelationPicker({ prop, value, linked, at, onSet, onDone, onAdd }: { prop: Prop; value: string[]; linked?: Record<string, Linked>; at: Anchor; onSet: (v: Value) => void; onDone: () => void; onAdd?: (db: string, title: string) => Promise<Row> }) {
  const target = prop.to ? linked?.[prop.to] : undefined;
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(value);
  const [extra, setExtra] = useState<Row[]>([]);
  const rows = useMemo(() => [...(target?.rows ?? []), ...extra], [target, extra]);
  const shown = rows.filter((r) => (r.title || "Untitled").toLowerCase().includes(q.trim().toLowerCase())).slice(0, 80);
  const items: Item[] = [
    ...shown.map((r) => ({ id: r.id, label: r.title || "Untitled", icon: sel.includes(r.id) ? <Check size={13} /> : r.icon || "📄" })),
    ...(q.trim() && onAdd && prop.to ? [{ id: "new", label: `New “${q.trim()}” in ${target?.title || "that database"}`, icon: <Plus size={13} /> }] : []),
  ];
  const choose = async (it: Item) => {
    let id = it.id;
    if (id === "new" && onAdd && prop.to) { const r = await onAdd(prop.to, q.trim()); setExtra((x) => [...x, r]); id = r.id; setQ(""); }
    const next = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id];
    setSel(next); onSet(next);
  };
  const nav = useListNav(items, choose);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  if (!target) return <Popover at={at} onClose={onDone} width={280}><div className="pg-pop-empty">The database this links to isn't here (it may be in the trash).</div></Popover>;
  return (
    <Popover at={at} onClose={onDone} width={300}>
      <div className="pg-pop-h">{target.icon || "🗂️"} {target.title || "Untitled"}</div>
      <div className="pg-pick-head"><input ref={inputRef} className="input" placeholder="Find a row, or type a new one" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => nav.onKey(e)} /></div>
      <ItemList items={items} active={nav.active} onHover={nav.setActive} onPick={choose} empty={rows.length ? "No rows match" : "That database has no rows yet"} />
    </Popover>
  );
}
