// Title bar, with Spaces on: pick a space (Work, Family, School), then, if you like, one of its projects. The button
// reads "● Work / All of Work" or "● Work / Harbor Bakery". A space shows only its own views in the sidebar and tabs
// (lib/spaces.ts, lib/store.tsx); a project scopes the whole OS to it, as the plain project picker does.
// Keeps the two in step: scoping to a project in another space (from Projects, a link) moves to that space, and moving
// to a space the scoped project isn't in leaves the project.
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, LayoutGrid, Plus, Search } from "lucide-react";
import { useStore } from "../lib/store";
import { ProjectDot, STATUS_LABEL, useProjects, type BwProject } from "../lib/projects";
import { openNewProject, scopeTo } from "../lib/go-to";
import { has, stock } from "../lib/instance";
import { SPACES, spaceDef, type SpaceId } from "../lib/spaces";
import "./spaces.css";
import { Button, Seg } from "../components/ui";

const SpaceDot = ({ space, size = 9 }: { space: SpaceId; size?: number }) => <span className="sp-dot" style={{ width: size, height: size, background: spaceDef(space).color }} aria-hidden />;

export function SpacePicker() {
  const { s, d } = useStore();
  const { projects, scope, roots } = useProjects();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const wrap = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const space = spaceDef(s.space);
  const projectsOn = has("projects");

  // the scope and the space stay in step (whichever moved last wins)
  const last = useRef({ project: s.project, space: s.space });
  useEffect(() => {
    const was = last.current;
    last.current = { project: s.project, space: s.space };
    if (!scope || scope.space === s.space) return;
    // moved to another space by hand: the project stays behind; scoped to a project elsewhere, or its label changed: follow it
    if (s.space !== was.space && s.project === was.project) scopeTo(d, null, true);
    else d({ type: "space", id: scope.space });
  }, [s.project, s.space, scope?.space]);

  // Help's "Take me there" on "How do I switch spaces?" opens this picker
  useEffect(() => { const f = () => setOpen(true); window.addEventListener("bwos:open-spaces", f); return () => window.removeEventListener("bwos:open-spaces", f); }, []);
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

  // this space's projects (done ones only in a search, or while you're in one)
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const hit = (p: BwProject) => !t || `${p.name} ${p.contact} ${p.folder}`.toLowerCase().includes(t);
    return projects.filter((p) => p.space === s.space && hit(p) && (t || p.status !== "done" || p.id === s.project));
  }, [projects, q, s.project, s.space]);
  const groups: [string, BwProject[]][] = [["Clients", shown.filter((p) => p.kind === "client")], [s.space === "work" ? "Mine" : space.name, shown.filter((p) => p.kind === "mine")]];
  const flat: (BwProject | null)[] = [...(q.trim() ? [] : [null]), ...groups.flatMap(([, g]) => g)];
  const pick = (p: BwProject | null) => { setOpen(false); if ((p?.id ?? null) !== s.project) scopeTo(d, p); };
  const go = (id: SpaceId) => { if (id !== s.space) d({ type: "space", id }); setQ(""); setSel(0); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((x) => Math.min(x + 1, flat.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setSel((x) => Math.max(x - 1, 0)); }
    if (e.key === "Enter" && flat[sel] !== undefined) pick(flat[sel]);
  };
  const offline = roots.filter((r) => !r.online && (r.space ?? "work") === s.space);
  let i = -1;
  const item = (p: BwProject | null) => {
    const n = ++i;
    const on = (p?.id ?? null) === s.project;
    return (
      <button key={p?.id ?? "all"} role="option" aria-selected={on} className={`pj-opt ${n === sel ? "hot" : ""}`} onMouseEnter={() => setSel(n)} onClick={() => pick(p)}>
        {p ? <ProjectDot color={p.color} /> : <SpaceDot space={s.space} size={8} />}
        <span className="ellipsis">{p ? p.name : `All of ${space.name}`}</span>
        <span className="pj-opt-hint">{p ? (p.status !== "active" ? STATUS_LABEL[p.status] : p.contact) : ""}</span>
        {on && <Check size={13} className="signal-text" />}
      </button>
    );
  };

  return (
    <>
    <span className="pj-pick-wrap sp-pick-wrap" ref={wrap}>
      <button className={`pj-pick sp-pick ${open ? "on" : ""}`} style={{ ["--pj" as any]: scope ? scope.color : space.color }}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}
        title={`${space.name} space${scope ? `, scoped to ${scope.name}` : ""}. Click to switch space or project.`}>
        <SpaceDot space={s.space} />
        <span className="sp-pick-space">{space.name}</span>
        {projectsOn && <><span className="sp-pick-sep">/</span><span className="pj-pick-name sp-pick-proj">{scope ? scope.name : `All of ${space.name}`}</span></>}
        <ChevronDown size={12} className="pj-pick-chev" />
      </button>
      {open && (
        <div className="pj-pop sp-pop" role="dialog" aria-label="Pick a space, then a project">
          <div className="sp-spaces">
            <Seg big label="Space" value={s.space} onChange={go}
              options={SPACES.map((x) => ({ id: x.id, title: x.id === "work" ? stock("Bruce Works, Government, leads, clients, content", x.hint) : x.hint, label: <><SpaceDot space={x.id} size={8} />{x.name}</> }))} />
          </div>
          {projectsOn && (
            <>
              <div className="pj-pop-search">
                <Search size={13} />
                <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={onKey} placeholder={`Find a ${space.name} project…`} aria-label={`Find a ${space.name} project`} />
              </div>
              <div className="pj-pop-list" role="listbox">
                {!q.trim() && item(null)}
                {groups.map(([label, g]) => g.length > 0 && (
                  <div key={label}>
                    <div className="pj-pop-group label">{label}</div>
                    {g.map((p) => item(p))}
                  </div>
                ))}
                {q.trim() && !shown.length && <div className="pj-pop-empty muted">No {space.name} project called that.</div>}
                {!q.trim() && !shown.length && <div className="pj-pop-empty muted">No projects in {space.name} yet. Give one this space in its settings, or make a new one here.</div>}
                {offline.length > 0 && <div className="pj-pop-empty label dim">{offline.map((r) => r.name).join(", ")} offline</div>}
              </div>
              <div className="pj-pop-foot">
                <Button size="sm" icon={<Plus size={12} />} onClick={() => { setOpen(false); openNewProject(s.space === "work" ? "client" : "mine"); }}>New project…</Button>
                <Button kind="ghost" size="sm" icon={<LayoutGrid size={12} />} onClick={() => { setOpen(false); d({ type: "view", view: "projects" }); }}>All projects</Button>
              </div>
            </>
          )}
        </div>
      )}
    </span>
    </>
  );
}
