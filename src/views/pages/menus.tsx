// Pages: the small floating pieces: a popover anchored to a point or a rect (flips above when there's no room below,
// closes on Escape or a click outside), a keyboard-driven list (the "/" menu, the @ menu, pickers), and the icon picker.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Field, Popover as KitPopover } from "../../components/ui";

export type Anchor = { x: number; y: number; h?: number };
export const anchorOf = (el: Element | null | undefined): Anchor => { const r = el?.getBoundingClientRect(); return r ? { x: r.left, y: r.top, h: r.height } : { x: 100, y: 100, h: 0 }; };
/** Where the caret is, for menus that open at the cursor. */
export function caretAnchor(): Anchor | null {
  const s = window.getSelection();
  if (!s?.rangeCount) return null;
  const r = s.getRangeAt(0).cloneRange();
  r.collapse(true);
  let rect = r.getClientRects()[0] ?? r.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height && !rect.left)) { const el = (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement) as Element | null; if (el) rect = el.getBoundingClientRect(); }
  return rect ? { x: rect.left, y: rect.top, h: rect.height || 18 } : null;
}

/** Pages' popovers are the shared one (components/ui.tsx Popover), anchored to a point (a caret, a cell's corner),
 *  never a sheet on a phone: they edit what's under them in place. `.pg-pop` stays as a hook for Pages' own insides. */
export function Popover({ at, onClose, children, width = 300, className = "", keep }: { at: Anchor; onClose: () => void; children: ReactNode; width?: number; className?: string; keep?: (t: EventTarget | null) => boolean }) {
  return <KitPopover anchor={at} onClose={onClose} width={width} sheet={false} keep={keep} className={`pg-pop ${className}`.trim()}>{children}</KitPopover>;
}

export type Item = { id: string; label: string; hint?: string; icon?: ReactNode; group?: string; danger?: boolean };
/** A list you move through with the arrows and pick from with Enter (the parent passes keys in while focus stays in
 *  the text, as the "/" menu does). */
export function useListNav(items: Item[], onPick: (it: Item) => void) {
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [items.length, items[0]?.id]);
  const onKey = (e: KeyboardEvent | React.KeyboardEvent): boolean => {
    if (!items.length) return false;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (a + 1) % items.length); return true; }
    if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (a - 1 + items.length) % items.length); return true; }
    if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); onPick(items[Math.min(active, items.length - 1)]); return true; }
    return false;
  };
  return { active, setActive, onKey };
}
export function ItemList({ items, active, onPick, onHover, empty = "Nothing matches" }: { items: Item[]; active: number; onPick: (it: Item) => void; onHover?: (i: number) => void; empty?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);
  if (!items.length) return <div className="pg-pop-empty">{empty}</div>;
  let last = "";
  return (
    <div ref={box} className="pg-list" role="listbox">
      {items.map((it, i) => {
        const head = it.group && it.group !== last ? <div className="pg-list-h" key={`h${it.group}`}>{it.group}</div> : null;
        last = it.group ?? last;
        return [head, (
          <button key={it.id} type="button" data-i={i} role="option" aria-selected={i === active} className={`pg-list-i ${i === active ? "on" : ""} ${it.danger ? "danger" : ""}`}
            onMouseEnter={() => onHover?.(i)} onClick={() => onPick(it)}>
            {it.icon !== undefined && <span className="pg-list-ic">{it.icon}</span>}
            <span className="pg-list-t"><b>{it.label}</b>{it.hint && <small>{it.hint}</small>}</span>
          </button>
        )];
      })}
    </div>
  );
}

/** A plain menu: a list you click (or arrow through) in a popover. */
export function MenuPop({ at, items, onPick, onClose, title, width = 240 }: { at: Anchor; items: Item[]; onPick: (it: Item) => void; onClose: () => void; title?: string; width?: number }) {
  const pick = (it: Item) => { onClose(); onPick(it); };
  const nav = useListNav(items, pick);
  useEffect(() => { const k = (e: KeyboardEvent) => nav.onKey(e); document.addEventListener("keydown", k); return () => document.removeEventListener("keydown", k); });
  return (
    <Popover at={at} onClose={onClose} width={width}>
      {title && <div className="pg-pop-h">{title}</div>}
      <ItemList items={items} active={nav.active} onPick={pick} onHover={nav.setActive} />
    </Popover>
  );
}

const EMOJI = ("📄 📝 📌 📎 📚 📖 🗂️ 🗃️ 📅 🗓️ ✅ ☑️ 💡 ⭐ 🌙 ☀️ 🌸 🌿 🍀 🔥 ✨ 💫 🎯 🎓 🏫 🧠 ✍️ 🧬 📊 📈 💰 💳 🧾 🏠 🛒 🍳 🍜 ☕ 🎵 🎬 📷 🎨 🖌️ " +
  "💻 ⚙️ 🔧 🛠️ 🚀 ✈️ 🧳 🗺️ 🏋️ 🧘 ❤️ 💖 💌 🎁 🎉 🐱 🐶 🦋 🌊 ⛰️ 🌈 🔒 🔑 📦 🏷️ 🧩 🪴 🕯️ 👀 🙌 💬 📣 🧪 🔬 ➗ 📐").split(" ");
export function IconPicker({ at, onPick, onClose }: { at: Anchor; onPick: (icon: string) => void; onClose: () => void }) {
  return (
    <Popover at={at} onClose={onClose} width={296} className="pg-emoji">
      <div className="pg-pop-h">Icon <Button kind="ghost" size="sm" onClick={() => { onPick(""); onClose(); }}>Remove</Button></div>
      <div className="pg-emoji-grid">{EMOJI.map((e) => <button key={e} type="button" onClick={() => { onPick(e); onClose(); }} aria-label={e}>{e}</button>)}</div>
    </Popover>
  );
}

/** A one-line prompt in a popover (a link's address, a new name). */
export function PromptPop({ at, label, initial = "", placeholder, onDone, onClose }: { at: Anchor; label: string; initial?: string; placeholder?: string; onDone: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(initial);
  return (
    <Popover at={at} onClose={onClose} width={300}>
      <form className="pg-prompt" onSubmit={(e) => { e.preventDefault(); onDone(v); onClose(); }}>
        <Field label={label} className="pg-prompt-field"><input className="input" autoFocus value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} /></Field>
        <div className="pg-prompt-b"><Button kind="ghost" size="sm" onClick={onClose}>Cancel</Button><Button kind="primary" size="sm" type="submit">Save</Button></div>
      </form>
    </Popover>
  );
}
