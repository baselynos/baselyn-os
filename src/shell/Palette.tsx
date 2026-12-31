import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, Clapperboard, SquareTerminal, Aperture, Eye, PanelLeft, Plus, NotebookPen, AlarmClock, ClipboardPaste, Brain, StickyNote, ShieldCheck, CircleHelp, ListTodo } from "lucide-react";
import { useStore, navGroups, navItems } from "../lib/store";
import { useData } from "../lib/data";
import { openItems, tabIcon, tabTitle, VIEW_ICON } from "./Chrome";
import { newTerminal } from "../lib/terminal";
import { warm } from "../lib/warm";
import { api, projectTab, type JotKind } from "../lib/api";
import { openApprovals, openNewProject } from "../lib/go-to";
import { projectPage, useProjects, ProjectsIcon } from "../lib/projects";
import { KIND } from "../views/jot";
import { AGENT, BRAND, has, INSTANCE, OWNER, VIEW_ONLY } from "../lib/instance";
import type { FeatureKey } from "../lib/instance-defs";
import { newOfficeFile, openOffice } from "../office/open";
import { KIND_ICON, useOfficeRecent } from "../office/recent";
import { helpTopics } from "../lib/help-mine";
import { question } from "../lib/help";
import { paletteWords, useAddonPalette } from "../lib/addon-hooks";

type Found = { notes: { id: string; kind: JotKind; text: string; done: boolean }[]; tasks: { id: string; title: string; project: { id: string; name: string } }[] };
type Item = { group: string; label: string; hint?: string; icon: any; run: () => void; needs?: FeatureKey; words?: string; searchOnly?: boolean; warm?: string }; // warm: what it opens, fetched while it's picked (lib/warm.ts); needs: only when that area is on; words: more it answers to
const placeholder = () => `Type a command${[has("crew") && "agent", has("content") && "episode", ...paletteWords()].filter(Boolean).map((x, i, all) => `${all.length > 1 && i === all.length - 1 ? ", or " : ", "}${x}`).join("")}…`;

export function Palette() {
  if (VIEW_ONLY) return null; // a viewer's OS has one or two views and nothing to search (fixed for the page's life)
  return <PaletteBody />;
}

function PaletteBody() {
  const { s, d } = useStore();
  const data = useData();
  const addonItems = useAddonPalette();
  const bw = useProjects();
  const office = useOfficeRecent();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  const items = useMemo<Item[]>(() => {
    const close = () => d({ type: "palette", open: false });
    const keys = new Map(navItems(s.prefs).top.map((x) => [x.views[0].id, x.key])); // a group's ⌘ number, on the area it opens with
    const out: Item[] = [
      ...[...navGroups(s.prefs).top, ...navGroups(s.prefs).bottom].map((v) => ({ group: "Go to", label: v.label, hint: keys.get(v.id) ? `⌘${keys.get(v.id)}` : undefined, icon: VIEW_ICON[v.id], warm: `view:${v.id}`, run: () => d({ type: "view", view: v.id }) })),
      ...openItems(s.tabs, s.space).filter((t) => t.id !== s.active).map((t) => ({ group: "Still open", label: tabTitle(t, s.demo), icon: tabIcon(t), warm: t.kind === "view" ? `view:${t.view}` : `tab:${t.kind}`, run: () => d({ type: "activate", id: t.id }) })),
      { group: "Actions", label: "Jot something…", hint: "⌘⇧J", icon: NotebookPen, needs: "jot", run: () => d({ type: "jot", open: true }) },
      { group: "Actions", label: "Jot: don't forget (today's list)", icon: Brain, needs: "jot", run: () => d({ type: "jotMode", mode: "dont-forget" }) },
      { group: "Actions", label: "Jot: notes board", icon: StickyNote, needs: "jot", run: () => d({ type: "jotMode", mode: "note" }) },
      { group: "Actions", label: "Jot: reminders", icon: AlarmClock, needs: "jot", run: () => d({ type: "jotMode", mode: "remind" }) },
      { group: "Actions", label: "Jot: clipboard (copy between phones)", icon: ClipboardPaste, needs: "jot", run: () => d({ type: "jotMode", mode: "clip" }) },
      { group: "Actions", label: data.pendingApprovals.length ? `Approvals · ${data.pendingApprovals.length} waiting` : "Approvals", hint: "Crew", icon: ShieldCheck, warm: "view:agents", needs: "approvals", run: () => openApprovals(d) },
      { group: "Actions", label: "Import finance CSVs", icon: VIEW_ICON.finance, needs: "finance", run: () => { d({ type: "financeTab", tab: "import" }); d({ type: "view", view: "finance" }); } },
      { group: "Actions", label: "Open invoices", icon: VIEW_ICON.finance, needs: "finance", run: () => { d({ type: "financeTab", tab: "invoices" }); d({ type: "view", view: "finance" }); } },
      { group: "Actions", label: "New Claude Code terminal", icon: SquareTerminal, needs: "terminal", run: () => newTerminal(d, data.reloadSessions, "claude") },
      { group: "Actions", label: "New Codex terminal", icon: SquareTerminal, needs: "terminal", run: () => newTerminal(d, data.reloadSessions, "codex") },
      { group: "Actions", label: "New shell", icon: SquareTerminal, needs: "terminal", run: () => newTerminal(d, data.reloadSessions, "shell") },
      { group: "Actions", label: "Generate an image…", icon: Aperture, warm: "view:studio", needs: "studio", run: () => d({ type: "view", view: "studio" }) },
      { group: "Actions", label: "New video project", icon: Plus, needs: "content", run: () => { d({ type: "contentMode", mode: "youtube" }); window.dispatchEvent(new Event("bwos:new-project")); } },
      { group: "Actions", label: "Content today", icon: Clapperboard, needs: "content", run: () => d({ type: "contentMode", mode: "today" }) },
      { group: "Actions", label: "Search assets…", icon: Clapperboard, needs: "content", run: () => d({ type: "contentMode", mode: "assets" }) },
      { group: "Actions", label: s.demo ? "Turn demo mode off" : "Turn demo mode on", icon: Eye, needs: "demo", run: () => d({ type: "demo" }) },
      { group: "Actions", label: "Toggle side panel", hint: "⌘B", icon: PanelLeft, run: () => d({ type: "side", open: !s.sideOpen }) },
      { group: "Actions", label: "Toggle terminal", hint: "⌘J", icon: SquareTerminal, needs: "terminal", run: () => d({ type: "bottom", open: !s.bottomOpen }) },
      { group: "Office", label: "New document", hint: ".docx", icon: KIND_ICON.doc, needs: "office", run: () => { newOfficeFile(d, "doc", null); } },
      { group: "Office", label: "New spreadsheet", hint: ".xlsx", icon: KIND_ICON.sheet, needs: "office", run: () => { newOfficeFile(d, "sheet", null); } },
      { group: "Office", label: "New presentation", hint: "slides", icon: KIND_ICON.deck, needs: "office", run: () => { newOfficeFile(d, "deck", null); } },
      ...(office.rows ?? []).slice(0, 20).map((r) => ({ group: "Office", label: `Open ${r.name}`, hint: r.where, icon: KIND_ICON[r.kind], warm: "tab:office", needs: "office" as FeatureKey, run: () => openOffice(d, r.loc, r.name) })),
      { group: "Projects", label: "New project…", icon: ProjectsIcon, needs: "projects", run: () => openNewProject("client") },
      { group: "Projects", label: `${BRAND} (everything)`, hint: s.project ? "leave the project" : "now", icon: ProjectsIcon, needs: "projects", run: () => d({ type: "project", id: null }) },
      ...bw.projects.filter((p) => p.status !== "done").map((p) => ({ group: "Projects", label: `Scope to ${p.name}`, hint: p.kind === "client" ? "CLIENT" : "MINE", icon: ProjectsIcon, run: () => d({ type: "project", id: p.id }) })),
      ...data.agents.map((a) => ({ group: "Agents", label: a.name, hint: a.role, icon: Bot, warm: "tab:agent", run: () => d({ type: "open", tab: { id: `agent:${a.id}`, kind: "agent", view: "agents", title: a.name, payload: { id: a.id } } }) })),
      ...(has("content") ? data.projects : []).map((p) => ({ group: "Videos", label: `${p.code} // ${p.title}`, hint: (data.content?.statuses.find((x) => x.id === p.status)?.label ?? p.status).toUpperCase(), icon: Clapperboard, warm: "tab:project", run: () => d({ type: "open", tab: projectTab(p) }) })),
      ...addonItems, // an add-on's own (addons/ui.ts `palette`: taskings)
      // Help's answers (views/help): typing "call list" or "readme" offers "Where's the call list?"
      ...helpTopics(data.config).map((t) => ({ group: "Help", label: question(t, { agent: AGENT, owner: OWNER, brand: BRAND, agentProfile: INSTANCE.agentProfile }), hint: "Help", icon: CircleHelp, warm: "view:help", words: (t.also ?? []).join(" "), run: () => d({ type: "help", topic: t.id }) })),
    ];
    return out.filter((i) => !i.needs || has(i.needs)).map((i) => ({ ...i, run: () => { close(); i.run(); } }));
  }, [data, addonItems, bw.projects, office.rows, s.project, s.demo, s.sideOpen, s.bottomOpen, s.tabs, s.active, s.space, d]);

  // notes and project tasks that hold the words: the server looks (a moment after the typing stops)
  const [found, setFound] = useState<Item[]>([]);
  useEffect(() => {
    setFound([]);
    if (s.demo || q.trim().length < 2) return;
    let live = true;
    const go = (run: () => void) => () => { d({ type: "palette", open: false }); run(); };
    const wait = setTimeout(() => {
      api<Found>(`/os/api/find?q=${encodeURIComponent(q.trim())}`).then((r) => live && setFound([
        ...r.tasks.map((t) => ({ group: "Project Tasks", label: t.title, hint: t.project.name, icon: ListTodo, run: go(() => d({ type: "open", tab: projectPage(t.project) })) })),
        ...r.notes.map((n) => ({ group: "Jot", label: n.text || KIND[n.kind].label, hint: n.done ? "Done" : KIND[n.kind].label, icon: KIND[n.kind].icon, run: go(() => d({ type: "jotMode", mode: n.done && n.kind === "task" ? "archive" : n.kind })) })),
      ])).catch(() => {}); // (what's here already still answers)
    }, 150);
    return () => { live = false; clearTimeout(wait); };
  }, [q, s.demo, d]);

  const filtered = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const list = terms.length ? items.filter((i) => terms.every((t) => `${i.label} ${i.hint ?? ""} ${i.group} ${i.words ?? ""}`.toLowerCase().includes(t))) : items.filter((i) => !i.searchOnly && i.group !== "Help" && !i.label.startsWith("Scope to ") && !(i.group === "Office" && i.label.startsWith("Open ")));
    return [...list.slice(0, 60), ...found];
  }, [q, items, found]);
  useEffect(() => setSel(0), [q]);
  const next = filtered[sel]?.warm;
  useEffect(() => { if (next) return warm(next, false); }, [next]); // the picked entry, by the arrows, the pointer or typing

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((x) => Math.min(x + 1, filtered.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setSel((x) => Math.max(x - 1, 0)); }
    if (e.key === "Enter") filtered[sel]?.run();
    if (e.key === "Escape") d({ type: "palette", open: false });
  };

  let lastGroup = "";
  return (
    <div className="palette-scrim" onMouseDown={() => d({ type: "palette", open: false })}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <input ref={input} className="palette-field" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder={placeholder()} aria-label="Search the OS" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={filtered[sel] ? `palette-${sel}` : undefined} />
        <div className="palette-list" id="palette-list" role="listbox">
          {filtered.map((it, i) => {
            const head = it.group !== lastGroup ? (lastGroup = it.group) : null;
            const Icon = it.icon;
            return (
              <div key={`${it.group}-${it.label}-${i}`}>
                {head && <div className="palette-group label">{head}</div>}
                <button type="button" id={`palette-${i}`} role="option" aria-selected={i === sel} tabIndex={-1} className={`palette-item ${i === sel ? "on" : ""}`} onMouseEnter={() => setSel(i)} onClick={it.run}>
                  <Icon size={14} strokeWidth={2} />
                  <span className="ellipsis">{it.label}</span>
                  {it.hint && <span className="hint">{it.hint}</span>}
                </button>
              </div>
            );
          })}
          {!filtered.length && <div className="empty-line">Nothing matches.</div>}
        </div>
      </div>
    </div>
  );
}
