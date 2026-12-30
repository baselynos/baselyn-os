// Helper words that stay out of the way until they're wanted. Anything with a child marked `.help` (a settings row's
// explanation, a page's description) shows only its name; the words come up beside it when it's pointed at (a mouse),
// held or tapped (a finger), or reached with Tab: on the control they explain, or on the name itself when it explains no
// control. Settings' ? shows them all in place at once (data-help on <html>), and a screen reader always has them. Never
// put a state, a price or a warning in `.help`: those stay on screen.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { CircleHelp } from "lucide-react";
import { IconButton } from "./ui";
import { layerHost } from "./ContextMenu";
import { placeNear } from "./place";
import "./help.css";

const KEY = "bwos.help.all";
const subs = new Set<() => void>();
const read = () => { try { return localStorage.getItem(KEY) === "1"; } catch { return false; } };
let all = read();
const paint = () => { document.documentElement.dataset.help = all ? "on" : "off"; };
paint();
function setAll(on: boolean) {
  all = on;
  try { on ? localStorage.setItem(KEY, "1") : localStorage.removeItem(KEY); } catch { /* (this visit only, then) */ }
  paint();
  subs.forEach((f) => f());
}
const useAll = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => all);

/** The page's ?: every explanation on the page, in place, until it's pressed again. */
export function HelpToggle() {
  const on = useAll();
  return <IconButton className="help-all" pressed={on} label={on ? "Hide explanations" : "Show explanations"} icon={<CircleHelp size={16} />} onClick={() => setAll(!on)} />;
}

const WAIT = 260, HOLD = 380; // a mouse resting on a name; a finger held on one
const CONTROL = "button, a, input, select, textarea, summary, [role=button], [contenteditable=true]";
type Shown = { at: Element; words: Element };

/** The name whose words explain what the keyboard is on: that name itself, or the one in its control, field or row. */
function named(on: Element) {
  if (on.matches(":has(> .help)")) return on;
  const row = on.closest(".set-row");
  return (on.matches(CONTROL) ? on.querySelector(":has(> .help)") : null) ?? on.closest(".field")?.querySelector(":has(> .help)") ?? row?.querySelector(":scope > :has(> .help)") ?? null;
}
/** Tab stops at a name that explains no control of its own (a page's title, a group's). Looked for when Tab is pressed,
 *  so it costs nothing to anyone else. */
function stops() {
  for (const words of document.querySelectorAll(".help")) {
    const at = words.parentElement;
    if (!at || at.hasAttribute("tabindex") || at.closest(CONTROL)) continue;
    const near = [...(at.closest(".field, .set-row")?.querySelectorAll<HTMLElement>(CONTROL) ?? [])].some((c) => !c.matches(":disabled"));
    if (!near) at.setAttribute("tabindex", "0");
  }
}

/** Drawn once (App.tsx): shows the words of whichever name is being pointed at, held or tabbed to. */
export function HelpHost() {
  const [shown, set] = useState<Shown | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [pos, place] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    let timer = 0, over: Element | null = null, down: { x: number; y: number } | null = null, tabbed = false;
    const stop = () => { clearTimeout(timer); timer = 0; };
    const find = (t: EventTarget | null) => {
      if (all || !(t instanceof Element)) return null;
      const at = t.closest(":has(> .help)");
      return at && !(t.closest(CONTROL) && at.contains(t.closest(CONTROL))) ? at : null;
    };
    const show = (at: Element) => { const words = at.querySelector(":scope > .help"); if (words?.textContent?.trim()) set({ at, words }); };
    const hide = () => { stop(); over = null; set(null); };
    // only a scroll that moves the words' own setting: a list settling somewhere else on the page isn't one. Tab scrolls
    // the page to what it reached, so its words go along with it for as long as it's in sight
    const scrolled = (e: Event) => set((s) => {
      if (!s || !(e.target instanceof Node) || !e.target.contains(s.at)) return s;
      const r = s.at.getBoundingClientRect(), view = e.target instanceof Element ? e.target.getBoundingClientRect() : { top: 0, bottom: innerHeight };
      if (tabbed && document.activeElement && named(document.activeElement) === s.at && r.bottom > view.top && r.top < view.bottom) return { ...s };
      stop(); over = null; return null;
    });
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const at = find(e.target);
      if (at === over) return;
      stop(); over = at;
      if (at) timer = window.setTimeout(() => show(at), WAIT); else set(null);
    };
    const press = (e: PointerEvent) => {
      tabbed = false;
      if (e.pointerType === "mouse") return hide();
      stop();
      const at = find(e.target);
      set((s) => (s && s.at === at ? s : null));
      down = at ? { x: e.clientX, y: e.clientY } : null;
      if (at) timer = window.setTimeout(() => { down = null; show(at); }, HOLD);
    };
    const drag = (e: PointerEvent) => { if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) { down = null; stop(); } };
    const lift = (e: PointerEvent) => { if (e.pointerType !== "mouse" && down) { stop(); down = null; const at = find(e.target); if (at) set((s) => (s?.at === at ? null : s)), show(at); } };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { tabbed = false; hide(); } // (put away until Tab is pressed again)
      else if (e.key === "Tab") { tabbed = true; if (!all) stops(); }
    };
    // what Tab reached, never what a finger or a mouse pressed (a text box takes the focus ring from those too)
    const focus = (e: FocusEvent) => {
      const at = tabbed && !all && e.target instanceof Element ? named(e.target) : null;
      if (at) show(at); else if (!over) set(null);
    };
    document.addEventListener("pointerover", move);
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("pointermove", drag, { passive: true });
    document.addEventListener("pointerup", lift);
    document.addEventListener("pointercancel", stop);
    document.addEventListener("keydown", key, true);
    document.addEventListener("focusin", focus);
    document.addEventListener("scroll", scrolled, true);
    return () => {
      stop();
      document.removeEventListener("pointerover", move); document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("pointermove", drag); document.removeEventListener("pointerup", lift);
      document.removeEventListener("pointercancel", stop); document.removeEventListener("keydown", key, true);
      document.removeEventListener("focusin", focus); document.removeEventListener("scroll", scrolled, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (!shown || !box.current) return place(null);
    // the words are this page's own, already drawn in the hidden element: its nodes copied, never a string of HTML
    box.current.replaceChildren(...shown.words.cloneNode(true).childNodes);
    const r = shown.at.getBoundingClientRect(); // under the whole name, its state line too
    const p = placeNear(r, { width: box.current.offsetWidth, height: box.current.offsetHeight }, { width: innerWidth, height: innerHeight }, "start", 8, 12);
    place({ left: p.left, top: p.top });
  }, [shown]);
  if (!shown) return null;
  return createPortal(<div ref={box} className="help-pop" aria-hidden="true" style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? "visible" : "hidden" }} />, layerHost(shown.at));
}
