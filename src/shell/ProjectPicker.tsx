// Title bar: which project the whole OS is scoped to. "Bruce Works" = everything (null); a project = its colour and name.
// Phones collapse it to a chip (the dot, or the icon when unscoped); the popover then takes the width of the screen.
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, LayoutGrid, Plus, Search } from "lucide-react";
import { useStore } from "../lib/store";
import { KIND_LABEL, ProjectDot, ProjectsIcon, STATUS_LABEL, useProjects, type BwProject } from "../lib/projects";
import { openNewProject, scopeTo } from "../lib/go-to";
import { BRAND } from "../lib/instance";
import { Button } from "../components/ui";

export function ProjectPicker() {
  const { s, d } = useStore();
  const { projects, scope, roots } = useProjects();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const wrap = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setQ(""); setSel(0);
    if (matchMedia("(hover: hover)").matches) setTimeout(() => input.current?.focus(), 0);
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open]);

  // done projects only turn up in a search (or while you're in one)
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const hit = (p: BwProject) => !t || `${p.name} ${p.contact} ${p.folder}`.toLowerCase().includes(t);
    return projects.filter((p) => hit(p) && (t || p.status !== "done" || p.id === s.project));
  }, [projects, q, s.project]);
  const groups: [string, BwProject[]][] = [["Clients", shown.filter((p) => p.kind === "client")], ["Mine", shown.filter((p) => p.kind === "mine")]];
  const flat: (BwProject | null)[] = [...(q.trim() ? [] : [null]), ...groups.flatMap(([, g]) => g)];
  const pick = (p: BwProject | null) => { setOpen(false); if ((p?.id ?? null) !== s.project) scopeTo(d, p); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((x) => Math.min(x + 1, flat.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setSel((x) => Math.max(x - 1, 0)); }
    if (e.key === "Enter" && flat[sel] !== undefined) pick(flat[sel]);
  };
  const offline = roots.filter((r) => !r.online);
  let i = -1;
  const item = (p: BwProject | null) => {
    const n = ++i;
    const on = (p?.id ?? null) === s.project;
    return (
      <button key={p?.id ?? "all"} role="option" aria-selected={on} className={`pj-opt ${n === sel ? "hot" : ""}`} onMouseEnter={() => setSel(n)} onClick={() => pick(p)}>
        {p ? <ProjectDot color={p.color} /> : <ProjectsIcon size={13} />}
        <span className="ellipsis">{p ? p.name : BRAND}</span>
        <span className="pj-opt-hint">{p ? (p.status !== "active" ? STATUS_LABEL[p.status] : p.contact) : "everything"}</span>
        {on && <Check size={13} className="signal-text" />}
      </button>
    );
  };

  return (
    <>
    <span className="pj-pick-wrap" ref={wrap}>
      <button className={`pj-pick ${scope ? "scoped" : ""} ${open ? "on" : ""}`} style={scope ? { ["--pj" as any]: scope.color } : undefined}
        aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}
        title={scope ? `Scoped to ${scope.name} (${KIND_LABEL[scope.kind].toLowerCase()}): the OS shows only this project. Click to switch.` : `${BRAND}: everything. Pick a project to scope the whole OS to it.`}>
        {scope ? <ProjectDot color={scope.color} /> : <ProjectsIcon size={13} strokeWidth={2.2} />}
        <span className="pj-pick-name">{scope ? scope.name : BRAND}</span>
        <ChevronDown size={12} className="pj-pick-chev" />
      </button>
      {open && (
        <div className="pj-pop" role="dialog" aria-label="Scope the OS to a project">
          <div className="pj-pop-search">
            <Search size={13} />
            <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={onKey} placeholder="Find a project…" aria-label="Find a project" />
          </div>
          <div className="pj-pop-list" role="listbox">
            {!q.trim() && item(null)}
            {groups.map(([label, g]) => g.length > 0 && (
              <div key={label}>
                <div className="pj-pop-group label">{label}</div>
                {g.map((p) => item(p))}
              </div>
            ))}
            {q.trim() && !shown.length && <div className="pj-pop-empty muted">No project called that.</div>}
            {offline.length > 0 && <div className="pj-pop-empty label dim">{offline.map((r) => r.name).join(", ")} offline</div>}
          </div>
          <div className="pj-pop-foot">
            <Button size="sm" icon={<Plus size={12} />} onClick={() => { setOpen(false); openNewProject("client"); }}>New project…</Button>
            <Button kind="ghost" size="sm" icon={<LayoutGrid size={12} />} onClick={() => { setOpen(false); d({ type: "view", view: "projects" }); }}>All projects</Button>
          </div>
        </div>
      )}
    </span>
    </>
  );
}
