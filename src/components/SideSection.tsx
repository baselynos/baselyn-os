// A side-panel section with a prominent, collapsible heading. Which sections are closed is remembered
// per browser (localStorage "bwos.side.closed"), keyed by the id you pass.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FoldButton } from "./ui";

const KEY = "bwos.side.closed";
let closed = new Set<string>((() => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { return []; } })());
const subs = new Set<() => void>();
function toggle(id: string) {
  closed = new Set(closed);
  closed.has(id) ? closed.delete(id) : closed.add(id);
  try { localStorage.setItem(KEY, JSON.stringify([...closed])); } catch {}
  subs.forEach((f) => f());
}

/** The side panel: the area's name on top, its list under it. An area puts its own buttons beside that name, and the
 *  words about it behind that name, with SideTop: no second heading saying the same thing, no note under the list. */
type Slots = { name: HTMLElement | null; acts: HTMLElement | null };
const SideSlots = createContext<Slots>({ name: null, acts: null });
export function SideFrame({ label, hide, children }: { label: ReactNode; hide?: ReactNode; children: ReactNode }) {
  const [name, setName] = useState<HTMLElement | null>(null);
  const [acts, setActs] = useState<HTMLElement | null>(null);
  return (
    <SideSlots.Provider value={{ name, acts }}>
      <div className="side-head">
        <div className="side-name" ref={setName}><span className="label">{label}</span></div>
        <span className="side-acts" ref={setActs} />
        {hide}
      </div>
      <div className="side-body">{children}</div>
    </SideSlots.Provider>
  );
}
/** `help`: what this list is (it waits behind the area's name, Help.tsx; never a state or a warning). `children`: its buttons. */
export function SideTop({ help, children }: { help?: ReactNode; children?: ReactNode }) {
  const { name, acts } = useContext(SideSlots);
  return <>
    {help && name && createPortal(<span className="help">{help}</span>, name)}
    {children && acts && createPortal(children, acts)}
  </>;
}

export function SideSection({ id, label, right, children }: { id: string; label: string; right?: ReactNode; children: ReactNode }) {
  const [, rerender] = useState(0);
  useEffect(() => { const f = () => rerender((n) => n + 1); subs.add(f); return () => { subs.delete(f); }; }, []);
  const open = !closed.has(id);
  return (
    <>
      <div className={`side-section collapsible ${open ? "" : "closed"}`}>
        <FoldButton open={open} onToggle={() => toggle(id)} label={label} title={open ? "Collapse" : "Expand"} />
        {right}
      </div>
      {open && children}
    </>
  );
}
