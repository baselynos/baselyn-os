// The rows under a project's page that open in place ("Links", "Waiting on the Client", "About"): one line each with
// how it stands at its right, and what it holds under it once pressed. Which ones are open is remembered in this
// browser, for every project (as the side panel's sections are). openFold opens one from elsewhere on the page (a row
// in Needs You) and brings it into view. Once opened, what a fold holds stays drawn, hidden, while it's folded: a form
// half filled in is still there when it opens again. What may not stay on the page (Finance's numbers) asks useFoldShown
// and is drawn only while it can be seen.
import { createContext, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { FoldButton } from "../components/ui";
import "./project-folds.css";

const KEY = "bwos.project.open";
let open = new Set<string>((() => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { return []; } })());
let wanted: string | null = null; // the one to bring into view once it's drawn
const subs = new Set<() => void>();
function set(id: string, on: boolean) {
  open = new Set(open);
  if (on) open.add(id); else open.delete(id);
  try { localStorage.setItem(KEY, JSON.stringify([...open])); } catch {}
  subs.forEach((f) => f());
}
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export function openFold(id: string) { wanted = id; set(id, true); }

/** Whether something that folds has been open yet: nothing in it is drawn (or loaded) before that, and from then on it
 *  stays drawn, with `hidden` while it's folded. */
export function useDrawn(open: boolean) {
  const [drawn, setDrawn] = useState(open);
  if (open && !drawn) setDrawn(true);
  return open || drawn;
}

/** Every fold this is inside of is open. */
const Shown = createContext(true);
/** Whether what the fold `id` holds can be seen: it's open, and so is every fold around it. Call it beside the PageFold. */
export function useFoldShown(id: string) {
  const isOpen = useSyncExternalStore(subscribe, () => open.has(id), () => false);
  return useContext(Shown) && isOpen;
}

export function PageFold({ id, label, state, children }: { id: string; label: ReactNode; state?: ReactNode; children: ReactNode }) {
  const isOpen = useSyncExternalStore(subscribe, () => open.has(id), () => false), shown = useFoldShown(id);
  const want = useSyncExternalStore(subscribe, () => wanted === id, () => false);
  const el = useRef<HTMLDivElement>(null), body = useId(), drawn = useDrawn(isOpen);
  useEffect(() => {
    if (!want || !isOpen) return;
    wanted = null;
    el.current?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    el.current?.querySelector<HTMLElement>(".fold-btn")?.focus({ preventScroll: true });
  });
  return (
    <div className="pj-fold" ref={el}>
      <div className="pj-fold-head"><FoldButton className="pj-fold-top" open={isOpen} onToggle={(on) => set(id, on)} label={label} count={state} controls={body} /></div>
      {drawn && <div className="pj-fold-in" id={body} hidden={!isOpen}><Shown.Provider value={shown}>{children}</Shown.Provider></div>}
    </div>
  );
}
