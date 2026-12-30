// Right-click menus, and every menu a button opens (Menu in ui.tsx). One host is mounted at the app root; anything can
// open a menu with openMenu(e, items), or from a button with openMenuFrom(button, items).
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { placeNear, type Box, type Prefer } from "./place";
import "./context-menu.css";

// `on` makes the item one of a pick-one list (a tick on the chosen one); `note` is a second line under the label;
// `icon` goes before the label; `hint` at the right (a shortcut, a quiet word). "sep" is a line between groups.
export type MenuItem = { label: string; onClick: () => void; disabled?: boolean; hint?: string; danger?: boolean; on?: boolean; note?: string; icon?: ReactNode; warm?: string } | "sep";
// "above-end": the point is the opening button's top right corner, and the menu sits above it, right edges in line.
type Place = "above-end";
// `from`: the button that opened it. Given one, the menu is worked from the keyboard too: it takes the focus (the ticked
// item, else the first), the arrows, Home and End move through it, and Escape, Tab or a pick hands the focus back.
// A right-click menu has none and never takes the focus (an editor would lose its selection).
// `anchor`: the box it opened from (openMenuFrom): the menu goes under it, or above it when there's no room below.
// `origin`: what was right-clicked, so a menu inside an open dialog is drawn inside it (above it, and not inert).
// `prefer`: from a button, where it would rather go (under it, above it, or beside it: place.ts Prefer).
type Menu = { x: number; y: number; items: MenuItem[]; title?: string; place?: Place; from?: HTMLElement | null; anchor?: Box; align?: "start" | "end"; origin?: Element | null; prefer?: Prefer };

/** Where something that floats over the page goes so it shows and can be used: inside the open dialog `el` is in, else
 *  inside the dialog on top (an open modal <dialog> is above every z-index and makes the rest of the page inert), else
 *  inside what's in the browser's full screen (nothing outside it is drawn), else the page itself. Popover, Menu and
 *  the right-click menu use it. */
export function layerHost(el?: Element | null): Element {
  const own = el?.closest?.("dialog[open]");
  if (own) return own;
  const modal = [...document.querySelectorAll("dialog[open]")].filter((d) => { try { return d.matches(":modal"); } catch { return false; } });
  return modal.at(-1) ?? document.fullscreenElement ?? document.body;
}

let show: ((m: Menu | null) => void) | null = null;

// Which menu is open (by title, and by the button that opened it), so that button can say so (aria-expanded).
let openTitle: string | null = null;
let openFrom: HTMLElement | null = null;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useMenuOpen = (title: string) => useSyncExternalStore(subscribe, () => openTitle === title, () => false);
/** Whether the menu open right now is the one `el` opened (Menu's aria-expanded). */
export const useMenuOpenFrom = (el: HTMLElement | null) => useSyncExternalStore(subscribe, () => !!el && openFrom === el, () => false);

export function openMenu(e: React.MouseEvent, items: MenuItem[], title?: string) {
  e.preventDefault();
  e.stopPropagation();
  show?.({ x: e.clientX, y: e.clientY, items, title, origin: e.currentTarget as Element });
}

/** Open a menu from a button (or a row): under it, lined up with its left edge (`align="end"`: its right edge), above it
 *  when there's no room below, worked from the keyboard, and the focus back on it after. A phone shows it as a sheet.
 *  `prefer`: "above" (above first: a composer at the bottom of the window), "beside" (at its right: a side rail). */
export function openMenuFrom(el: HTMLElement, items: MenuItem[], title?: string, align: "start" | "end" = "start", prefer: Prefer = "below") {
  const r = el.getBoundingClientRect();
  show?.({ x: align === "end" ? r.right : r.left, y: r.bottom, items, title, from: el, anchor: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, align, prefer });
}

// Open a menu at a point, e.g. from a plain tap (phones show every menu as a bottom sheet anyway).
export function openMenuAt(x: number, y: number, items: MenuItem[], title?: string, place?: Place, from?: HTMLElement | null) {
  show?.({ x, y, items, title, place, from });
}

// Close whatever menu is open (an editor whose content changed under it).
export const closeMenu = () => show?.(null);

// What the last press was made with ("mouse", "touch" or "pen"; null before the first one). With touch or the Pencil
// a long press is a menu, so what a mouse drags to reorder (a sidebar entry, a page in the tree, a row) isn't
// draggable then: Chrome would lift it for a drag instead of opening the menu (Safari is told so in styles.css).
let inputKind: string | null = null;
const inputSubs = new Set<() => void>();
export const useTouchInput = () => {
  const k = useSyncExternalStore((f) => { inputSubs.add(f); return () => { inputSubs.delete(f); }; }, () => inputKind);
  return k === "touch" || k === "pen";
};

export function ContextMenuHost() {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [pos, setPos] = useState<{ left: number; right?: number; top: number; room: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { show = setMenu; return () => { show = null; }; }, []);
  useEffect(() => { openTitle = menu ? menu.title ?? "" : null; openFrom = menu?.from ?? null; subs.forEach((f) => f()); }, [menu]);

  // iOS Safari never fires contextmenu, so a long press stands in for right-click. Android fires its own;
  // when it does we stand down. Only when an app menu actually opened (its handler called preventDefault) is
  // the touchend cancelled so no click follows — everywhere else the long press stays the OS's (text
  // selection, link previews, copy).
  // On what opens a menu of ours (marked data-ctx), a finger's or the Pencil's long press must not also start iPadOS's
  // own text selection and its Copy / Look Up callout: <html data-input> says what the last press was made with, which styles.css uses to
  // make those elements unselectable for touch and pen only (a mouse keeps selecting as before), and a selection that
  // starts during such a press anyway is refused, and cleared once the menu opens.
  useEffect(() => {
    let timer = 0, fired = false, sx = 0, sy = 0, onMenu = false;
    const cancel = () => { clearTimeout(timer); timer = 0; onMenu = false; };
    const input = (e: PointerEvent) => {
      if (!e.pointerType || inputKind === e.pointerType) return;
      inputKind = e.pointerType;
      document.documentElement.dataset.input = e.pointerType;
      inputSubs.forEach((f) => f());
    };
    const noSelect = (e: Event) => { if (onMenu) e.preventDefault(); };
    const start = (e: TouchEvent) => {
      fired = false;
      cancel();
      if (e.touches.length !== 1) return;
      const t = e.touches[0], target = e.target as Element;
      if (target.closest?.("input, textarea, select, [contenteditable], .term, canvas")) return;
      onMenu = !!target.closest?.("[data-ctx]") && !target.closest?.(".more-text");
      sx = t.clientX; sy = t.clientY;
      timer = window.setTimeout(() => {
        timer = 0;
        fired = !target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: sx, clientY: sy }));
        if (fired && onMenu) window.getSelection()?.removeAllRanges();
      }, 520);
    };
    const move = (e: TouchEvent) => { const t = e.touches[0]; if (t && Math.hypot(t.clientX - sx, t.clientY - sy) > 10) cancel(); };
    const end = (e: TouchEvent) => { cancel(); if (fired) { e.preventDefault(); fired = false; } };
    const native = () => cancel();
    window.addEventListener("pointerdown", input, { capture: true, passive: true });
    document.addEventListener("selectstart", noSelect, true);
    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", end, { passive: false });
    window.addEventListener("touchcancel", cancel);
    window.addEventListener("contextmenu", native, true);
    return () => {
      cancel();
      window.removeEventListener("pointerdown", input, true);
      document.removeEventListener("selectstart", noSelect, true);
      window.removeEventListener("touchstart", start);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", end);
      window.removeEventListener("touchcancel", cancel);
      window.removeEventListener("contextmenu", native, true);
    };
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const back = () => { close(); if (menu.from?.isConnected) menu.from.focus(); };
    // its own: the menu, and the button that opened it (a press on that button is the button's to answer: it closes its list)
    // (and the scrim behind a phone's sheet: its own click closes the menu, so the press never reaches what's under it)
    const own = (t: EventTarget | null) => !!ref.current?.contains(t as Node) || !!menu.from?.contains(t as Node) || !!(t as Element | null)?.classList?.contains("ctx-scrim");
    const onDown = (e: PointerEvent) => { if (!own(e.target)) close(); };
    const onFocus = (e: FocusEvent) => { if (menu.from && !own(e.target)) close(); }; // the keyboard went somewhere else (⌘K, a click into a field)
    const onKey = (e: KeyboardEvent) => {
      // (preventDefault: inside a dialog, the Escape closes only the menu)
      if (e.key === "Escape") { e.preventDefault(); return menu.from ? back() : close(); }
      if (!menu.from || e.defaultPrevented || !own(e.target)) return; // only its own keys: never another surface's arrows
      if (e.key === "Tab") { e.preventDefault(); return back(); }
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "Home" || e.key === "End" ? 0 : null;
      if (step === null) return;
      e.preventDefault();
      const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>(".ctx-item:not(:disabled)") ?? [])];
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      (e.key === "Home" ? items[0] : e.key === "End" ? items[items.length - 1] : items[(at + step + items.length) % items.length])?.focus();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("focusin", onFocus);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focusin", onFocus);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  // keep the menu on screen (one placed from its own size is measured at the window's corner first: against the right
  // edge it would be measured squeezed)
  useLayoutEffect(() => {
    if (!menu || !ref.current) return setPos(null);
    // (its foot above the status bar, where there is one: at the bottom of an iPad it sat over Fleet's line). Its height
    // is capped to the room above the bar before it's measured, and the list scrolls inside: capped to the window's, a
    // tall menu (More) in a short window still ran over the bar. (A phone's sheet keeps its own cap, styles.css.)
    const bar = document.querySelector(".statusbar"), floor = bar && bar.getClientRects().length ? Math.min(innerHeight, bar.getBoundingClientRect().top) : innerHeight;
    const room = Math.max(0, floor - 12);
    ref.current.style.setProperty("--ctx-room", `${room}px`);
    const r = ref.current.getBoundingClientRect();
    if (menu.anchor) { // from a button: under it, or above it when it doesn't fit (src/components/place.ts)
      const p = placeNear(menu.anchor, { width: r.width, height: r.height }, { width: innerWidth, height: innerHeight, floor }, menu.align, 4, 6, menu.prefer);
      // Keep the actual end edge pinned as fonts load. A left offset based on the fallback font drifts when the
      // menu changes width. Keep placeNear's left edge when it had to move the menu to fit the window.
      const end = menu.align === "end" && menu.prefer !== "beside" && p.left === menu.anchor.right - r.width;
      return setPos({ left: p.left, right: end ? innerWidth - menu.anchor.right : undefined, top: p.top, room: Math.min(room, p.maxHeight) });
    }
    const x = menu.place === "above-end" ? menu.x - r.width : menu.x, y = menu.place === "above-end" ? menu.y - r.height : menu.y;
    setPos({ left: Math.max(6, Math.min(x, innerWidth - r.width - 6)), top: Math.max(6, Math.min(y, floor - r.height - 6)), room });
  }, [menu]);

  // opened from a button: once it's placed, the focus goes to the ticked item (else the first)
  useEffect(() => {
    if (!menu?.from || !pos || ref.current?.contains(document.activeElement)) return;
    (ref.current?.querySelector<HTMLButtonElement>(".ctx-item[aria-checked='true']:not(:disabled)") ?? ref.current?.querySelector<HTMLButtonElement>(".ctx-item:not(:disabled)"))?.focus();
  }, [menu, pos]);

  if (!menu) return null;
  // inside the dialog it came from (or the one on top), so it's above it and can be used; the page otherwise
  const host = layerHost(menu.from ?? menu.origin);
  return createPortal(
    <>
    {/* a phone shows every menu as a sheet from the bottom: the page behind it dims, and a tap there closes it (and goes
        no further: what's under it isn't pressed) */}
    <div className="ctx-scrim" aria-hidden onClick={() => { const from = menu.from; setMenu(null); if (from?.isConnected) from.focus(); }} />
    <div ref={ref} className="ctx-menu" role="menu" aria-label={menu.title} style={{ left: pos?.right != null ? undefined : pos?.left ?? (menu.place || menu.anchor ? 0 : menu.x), right: pos?.right, top: pos?.top ?? (menu.place || menu.anchor ? 0 : menu.y), visibility: pos ? "visible" : "hidden", ...(pos ? { ["--ctx-room" as string]: `${pos.room}px` } : {}) }}>
      {menu.title && <div className="ctx-title">{menu.title}</div>}
      {menu.items.map((it, i) =>
        it === "sep" ? <div key={i} className="ctx-sep" /> : (
          <button key={i} data-warm={it.warm} role={it.on === undefined ? "menuitem" : "menuitemradio"} aria-checked={it.on} className={`ctx-item ${it.danger ? "danger" : ""}`} disabled={it.disabled}
            onClick={() => {
              setMenu(null);
              if (!menu.from) return it.onClick();
              if (!menu.from.isConnected) return; // its button is gone, and what the list offered with it
              menu.from.focus();
              it.onClick();
            }}>
            {it.on !== undefined && <span className="ctx-tick" aria-hidden="true">{it.on && <Check size={13} />}</span>}
            {it.icon && <span className="ctx-icon" aria-hidden="true">{it.icon}</span>}
            {it.note ? <span className="ctx-two"><span>{it.label}</span><span className="ctx-note">{it.note}</span></span> : <span>{it.label}</span>}
            {it.hint && <span className="ctx-hint">{it.hint}</span>}
          </button>
        ),
      )}
    </div>
    </>,
    host,
  );
}
