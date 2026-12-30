// The smaller pieces around the grid: a popover, the colour picker, a column's filter, the sheet tabs.
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowDownAZ, ArrowDownZA, ChevronDown, Plus } from "lucide-react";
import { openMenu, type MenuItem } from "../../components/ContextMenu";
import type { Book, Cond, Rule } from "./model.ts";
import { containsOf, filterChoices } from "./ops.ts";
import { foldText, pickedRule } from "./filter.ts";
import { IconButton, Popover } from "../../components/ui";

/** A small panel at a point on screen: the shared Popover (placed and kept on screen, Escape and a press outside close
 *  it, a sheet from the bottom on a phone), as wide as what's in it (320 at most, 560 `wide`). */
export function Pop({ at, onClose, label, children, wide }: { at: { x: number; y: number }; onClose: () => void; label: string; children: ReactNode; wide?: boolean }) {
  return <Popover anchor={at} onClose={onClose} label={label} width="fit" className={`sh-form${wide ? " wide" : ""}`}>{children}</Popover>;
}

const SWATCHES = [
  "#000000", "#434343", "#666666", "#999999", "#CCCCCC", "#EFEFEF", "#FFFFFF", "#15181C",
  "#C7392B", "#E06C1F", "#FEB019", "#5B9E4D", "#2F8F9D", "#2F6FDB", "#6B4FBB", "#B5468A",
  "#F4CCCC", "#FCE5CD", "#FFF2CC", "#D9EAD3", "#D0E0E3", "#CFE2F3", "#D9D2E9", "#EAD1DC",
];
export function ColorPop({ at, title, value, none, onPick, onClose }: { at: { x: number; y: number }; title: string; value?: string; none: string; onPick: (hex: string | undefined) => void; onClose: () => void }) {
  return (
    <Pop at={at} onClose={onClose} label={title}>
      <div className="label sh-pop-title">{title}</div>
      <div className="sh-swatches">
        {SWATCHES.map((hex) => <button key={hex} className={`sh-swatch${value?.toUpperCase() === hex ? " on" : ""}`} style={{ "--swatch": hex } as CSSProperties} title={hex} aria-label={hex} onClick={() => { onPick(hex); onClose(); }} />)}
      </div>
      <div className="sh-pop-row">
        <button className="btn sm" onClick={() => { onPick(undefined); onClose(); }}>{none}</button>
        <label className="btn sm sh-custom">Other…<input type="color" value={/^#[0-9a-f]{6}$/i.test(value ?? "") ? value : "#feb019"} onChange={(e) => onPick(e.target.value.toUpperCase())} /></label>
      </div>
    </Pop>
  );
}

/** A box to type in with a list beside it (Excel's font and size boxes): what's typed goes in on Enter (Esc, or leaving
 *  the box, puts back what the cell has); a pick from the list goes in at once. */
export function PickBox({ value, label, className, onPick, onList, onDone }: { value: string; label: string; className?: string; onPick: (text: string) => void; onList: (e: React.MouseEvent) => void; onDone: () => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <span className={`sh-pick${className ? ` ${className}` : ""}`}>
      <input className="sh-pick-in" value={text ?? value} title={label} aria-label={label} spellCheck={false} autoComplete="off"
        onFocus={(e) => e.currentTarget.select()} onChange={(e) => setText(e.target.value)} onBlur={() => setText(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); const t = (text ?? "").trim(); setText(null); if (t && t !== value) onPick(t); onDone(); }
          else if (e.key === "Escape") { e.preventDefault(); setText(null); onDone(); }
        }} />
      <IconButton tabIndex={-1} label={`${label}: pick one`} onMouseDown={(e) => e.preventDefault()} onClick={onList} icon={<ChevronDown size={11} />} />
    </span>
  );
}

const OP_WORDS: Record<Cond["op"], string> = { equal: "equals", notEqual: "doesn't equal", greaterThan: "is greater than", greaterThanOrEqual: "is at least", lessThan: "is less than", lessThanOrEqual: "is at most" };
/** A custom filter in words: "is greater than 10 or equals x". */
const condWords = (c: NonNullable<Rule["custom"]>) => c.conds.map((x) => `${OP_WORDS[x.op]} ${/^ *$/.test(x.val) ? "nothing" : x.val}`).join(c.and ? " and " : " or ");
/** One column's filter: tick the values to keep, or keep rows that contain some text (one or the other, as a file
 *  holds one kind of filter per column: review round 12); sort from here too. */
export function FilterPop({ book, si, col, table, at, onApply, onSort, onClose }: { book: Book; si: number; col: number; table?: number; at: { x: number; y: number }; onApply: (rule: Rule | null) => void; onSort: (desc: boolean) => void; onClose: () => void }) {
  const sh = book.sheets[si], rule = table !== undefined ? sh.tables?.find((t) => t.id === table)?.filter?.[col] : sh.filter?.cols[col];
  // (every choice the column has: the box lists 500 at a time, and Apply changes only what was changed in it, a picked
  // value it didn't list kept as it was; review round 16)
  const all = useMemo(() => filterChoices(book, si, col, Infinity, table), [book, si, col, table]);
  const words = containsOf(rule), other = !!rule?.custom && words === null; // (a custom filter from Excel other than "contains")
  // (what's picked by Excel's text comparison, case aside: a rule's EAST ticks the choice East; review round 15)
  const [picked, setPicked] = useState(() => new Set((rule?.only ?? all.map((x) => x.text)).map(foldText)));
  const [contains, setContainsState] = useState(words ?? ""), [changed, setChanged] = useState(false);
  const setContains = (t: string) => { setChanged(true); setContainsState(t); };
  const [q, setQ] = useState("");
  const shown = q ? all.filter((x) => x.text.toLowerCase().includes(q.toLowerCase())) : all;
  const listed = shown.slice(0, 500);
  const flip = (t: string) => { setChanged(true); setPicked((s) => { const n = new Set(s), k = foldText(t); if (n.has(k)) n.delete(k); else n.add(k); return n; }); };
  const isPicked = (t: string) => picked.has(foldText(t));
  const text = contains.trim();
  // (a criterion from the file the editor can't change, or a custom one it can't show here, stays unless values are
  // ticked or text typed to replace it)
  const apply = () => {
    const next = pickedRule(all.map((x) => x.text), isPicked, text, rule, changed);
    if (next !== undefined) onApply(next);
    onClose();
  };
  return (
    <Pop at={at} onClose={onClose} label="Filter">
      <div className="sh-filter">
        <div className="sh-pop-row">
          <button className="btn sm" onClick={() => { onSort(false); onClose(); }}><ArrowDownAZ size={13} /> Sort A to Z</button>
          <button className="btn sm" onClick={() => { onSort(true); onClose(); }}><ArrowDownZA size={13} /> Sort Z to A</button>
        </div>
        {rule?.kept && <div className="dim sh-more">This column is filtered by a rule made in Excel that can't be changed here (a Top 10, a date group, a colour…). Clear shows its rows again; ticking values or typing below replaces it.</div>}
        {other && <div className="dim sh-more">This column keeps the rows whose value {condWords(rule!.custom!)}. Clear shows its rows again; ticking values or typing below replaces it.</div>}
        <input className="input sm sh-wide" placeholder="Keep rows that contain…" value={contains} onChange={(e) => setContains(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") apply(); }} />
        {text && <div className="dim sh-more">Rows containing “{text}” are kept. The ticks below aren't used with it: a column holds one kind of filter, as in Excel.</div>}
        <div className="sh-pop-row">
          <input className="input sm grow" placeholder="Find a value" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn sm ghost" onClick={() => { setChanged(true); setPicked(new Set([...picked, ...listed.map((x) => foldText(x.text))])); }}>All</button>
          <button className="btn sm ghost" onClick={() => { setChanged(true); const n = new Set(picked); for (const x of listed) n.delete(foldText(x.text)); setPicked(n); }}>None</button>
        </div>
        <div className={`sh-values${text ? " off" : ""}`} aria-disabled={!!text}>
          {listed.map((x) => (
            <label key={x.text} className="sh-value"><input type="checkbox" checked={isPicked(x.text)} disabled={!!text} onChange={() => flip(x.text)} /><span className="ellipsis grow">{x.text === "" ? "(Blanks)" : x.text}</span><span className="mono dim">{x.count}</span></label>
          ))}
          {shown.length > 500 && <div className="dim sh-more">{(shown.length - 500).toLocaleString()} more {q ? "that match" : "choices"} not shown (their ticks stay as they are): narrow them with “Find a value”.</div>}
          {!shown.length && <div className="dim sh-more">Nothing matches.</div>}
        </div>
        <div className="sh-pop-row">
          <button className="btn sm primary" onClick={apply}>Apply</button>
          <button className="btn sm" disabled={!rule} onClick={() => { onApply(null); onClose(); }}>Clear</button>
          <span className="grow" />
          <button className="btn sm ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Pop>
  );
}

/** The sheet tabs along the bottom. Without `edit` (a preview) they only switch sheets. */
export function Tabs({ book, si, onPick, edit }: { book: Book; si: number; onPick: (i: number) => void; edit?: { add: () => void; rename: (i: number) => void; remove: (i: number) => void; move: (from: number, to: number) => void } }) {
  const dragging = useRef<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const menu = (e: React.MouseEvent, i: number) => {
    if (!edit) return;
    const items: MenuItem[] = [
      { label: "Rename…", onClick: () => edit.rename(i) },
      { label: "Move left", onClick: () => edit.move(i, i - 1), disabled: i === 0 },
      { label: "Move right", onClick: () => edit.move(i, i + 1), disabled: i === book.sheets.length - 1 },
      "sep",
      { label: "Delete…", onClick: () => edit.remove(i), danger: true, disabled: book.sheets.length < 2 },
    ];
    openMenu(e, items, book.sheets[i].name);
  };
  return (
    <div className="sh-tabs" role="tablist" aria-label="Sheets">
      {book.sheets.map((s, i) => (
        <button key={s.id} role="tab" aria-selected={i === si} className={`sh-tab${i === si ? " on" : ""}${over === i ? " drop" : ""}${s.state ? " hid" : ""}`} title={`${s.name}${s.state ? " (hidden in Excel)" : ""}${edit ? " (double-click to rename, right-click for more)" : ""}`}
          onClick={() => onPick(i)} onDoubleClick={() => edit?.rename(i)} onContextMenu={(e) => menu(e, i)}
          draggable={!!edit} onDragStart={(e) => { dragging.current = i; e.dataTransfer.effectAllowed = "move"; }}
          onDragOver={(e) => { if (dragging.current !== null) { e.preventDefault(); setOver(i); } }} onDragLeave={() => setOver((o) => (o === i ? null : o))}
          onDrop={(e) => { e.preventDefault(); const from = dragging.current; dragging.current = null; setOver(null); if (from !== null && from !== i) edit?.move(from, i); }}
          onDragEnd={() => { dragging.current = null; setOver(null); }}>
          <span className="ellipsis">{s.name}</span>
        </button>
      ))}
      {edit && <IconButton label="Add a sheet" className="sh-tab-add" onClick={edit.add} icon={<Plus size={14} />} />}
    </div>
  );
}
