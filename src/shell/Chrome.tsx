import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { openMenu, openMenuFrom, useMenuOpen, useTouchInput, type MenuItem } from "../components/ContextMenu";
import { CalendarPopover } from "./Calendar";
import { TodayIcon } from "./TodayIcon";
import { LOOK } from "../lib/layout";
import {
  Aperture, ArrowLeft, BookOpenText, Bot, Brain, Clapperboard, FolderTree, Landmark, LayoutDashboard, Sun, Moon, Library, Search, Settings2, SquareTerminal, X,
  FileText, User, Globe, Receipt, PanelLeft, KeyRound, Ellipsis, NotebookPen, FilePenLine, GraduationCap, Music, CalendarHeart, CircleHelp, type LucideIcon,
  Handshake, MessagesSquare, Shapes, Store,
} from "lucide-react";
import { familyOf, holds, itemFor, moveFamily, noteView, opens, type NavItem } from "../lib/nav-groups";
import { needsNow, useSchool } from "../lib/school-data";
import { useMessagesUnread } from "../lib/messages-data";
import { SpotifyBar } from "./SpotifyBar";
import { NotifyBell } from "./Notifications";
import { TrackBadge } from "./TrackBadge";
import { RefreshButton } from "./RefreshButton";
import { UpdatePill } from "./UpdatePill";
import { ProjectPicker } from "./ProjectPicker";
import { SpacePicker } from "./SpacePicker";
import { viewInSpace, type SpaceId } from "../lib/spaces";
import { ProjectsIcon } from "../lib/projects";
import { Logo } from "../components/Logo";
import { Button, IconButton, Menu } from "../components/ui";
import { useStripFade } from "../components/strip-fade";
import { logoutUrl } from "../lib/api";
import { useStore, rosterMode, navGroups, navItems, backTo, DEFAULT_PREFS, type Prefs, type Tab, type ViewId } from "../lib/store";
import { useData } from "../lib/data";
import { usePhone } from "../lib/viewport";
import { openApprovals, openAsks, openNewProject, openSecrets } from "../lib/go-to";
import { AGENT, Agent, BRAND, has, INSTANCE, SOLO, STOCK, ME, ME_NAME, VIEW_ONLY } from "../lib/instance";
import { newOfficeFile } from "../office/open";
import type { CoreViewId } from "../lib/store";
import { ADDON_UIS } from "../../addons/ui"; // the add-ons' icons (addons/ui.ts)
import { needsAll, useAddonNeeds } from "../lib/addon-hooks";
const ADDON_STATUS = ADDON_UIS.flatMap((u) => (u.Status ? [u.Status] : [])); // an add-on's own item in the status bar
const ADDON_LIVE = ADDON_UIS.flatMap((u) => (u.Live ? [u.Live] : [])); // what an add-on has running now, in the title bar

const CORE_VIEW_ICON: Record<CoreViewId, LucideIcon> = {
  command: LayoutDashboard, calendar: TodayIcon, projects: ProjectsIcon, jot: NotebookPen, memory: Brain, agents: Bot, content: Clapperboard,
  studio: Aperture, library: Library, artifacts: Shapes, files: FolderTree, office: FilePenLine, finance: Landmark, browser: Globe, vault: KeyRound, settings: Settings2, school: GraduationCap, pages: BookOpenText, music: Music, family: CalendarHeart, help: CircleHelp, messages: MessagesSquare, market: Store,
};
// an add-on's views and tabs bring their own icons (addons/ui.ts)
export const VIEW_ICON = { ...CORE_VIEW_ICON, ...Object.fromEntries(ADDON_UIS.flatMap((u) => Object.entries(u.views ?? {}).map(([id, v]) => [id, v.Icon]))) } as Record<ViewId, LucideIcon>;
// a sidebar button's icon: its area's own, or the group's when it isn't named after one of its areas
const GROUP_ICON: Record<string, LucideIcon> = { notes: NotebookPen, sales: Handshake };
export const navIcon = (id: string): LucideIcon => GROUP_ICON[id] ?? VIEW_ICON[id as ViewId];
const TAB_ICON: Record<string, LucideIcon> = { ...Object.fromEntries(ADDON_UIS.flatMap((u) => Object.entries(u.tabs ?? {}).filter(([, x]) => x.Icon).map(([k, x]) => [k, x.Icon!]))), agent: User, project: Clapperboard, file: FileText, invoice: Receipt, bwproject: ProjectsIcon, office: FilePenLine, page: BookOpenText };

function Clock() {
  const { s } = useStore();
  const [now, setNow] = useState(() => new Date());
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setNow(new Date());
    let next = 0;
    const onTheMinute = () => { next = window.setTimeout(() => { show(); onTheMinute(); }, 60_000 - (Date.now() % 60_000)); };
    onTheMinute();
    const back = ["focus", "pageshow"] as const; // a laptop that slept: right at once
    for (const e of back) addEventListener(e, show);
    return () => { clearTimeout(next); for (const e of back) removeEventListener(e, show); };
  }, []);
  return (
    <span className="tb-clock-wrap">
      <button className={`tb-clock ${open ? "on" : ""}`} title={calendarHint()} onClick={() => setOpen(!open)}>
        <span className="tb-date">{now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} · </span>
        {now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: s.prefs.clock === "12h" })}
      </button>
      {open && <CalendarPopover onClose={() => setOpen(false)} />}
    </span>
  );
}

// what the calendar and the search box say they hold: only the areas this OS has
const calendarHint = () => { const parts = [has("family") && "family and work events", has("school") && "assignments", has("content") && "ship dates", has("finance") && "bills", ...ADDON_UIS.flatMap((u) => (u.calendar?.hint && u.calendar.on() ? [u.calendar.hint] : []))].filter(Boolean); return `Calendar${parts.length ? `: ${parts.join(", ")}` : has("jot") ? ": reminders" : ""}`; };
const searchHint = () => `Search ${[has("crew") && "agents", ...ADDON_UIS.flatMap((u) => { const w = u.palette?.search?.(); return w ? [w] : []; }), has("content") && "videos", "files"].filter(Boolean).join(", ")}…`;

/** The other theme: dark when it's light now, whichever way that was picked. */
const otherTheme = (theme: Prefs["theme"]) => ((theme === "system" ? matchMedia("(prefers-color-scheme: light)").matches : theme === "light") ? "dark" : "light");
/** Light and dark, in the title bar of a layout that asks for it (LOOK.themeButton). */
function ThemeButton() {
  const { s, d } = useStore();
  const to = otherTheme(s.prefs.theme), Icon = to === "light" ? Sun : Moon;
  return <IconButton className="theme-toggle" label={`Switch to ${to} mode`} icon={<Icon size={18} />} onClick={() => d({ type: "prefs", prefs: { theme: to } })} />;
}

export function TitleBar() {
  const { s, d } = useStore();
  const phone = usePhone(); // the side panel covers a phone's page: the ? goes straight to Help's page
  return (
    <header className="titlebar">
      <div className="brand">
        <Logo size={20} wink />
        <span className="brand-name">{BRAND}</span>
        {ME.role === "owner" && <TrackBadge />}
      </div>
      {has("spaces") ? <SpacePicker /> : has("projects") && <ProjectPicker />}
      <div className="grow" />
      {!VIEW_ONLY && (
        <button className="search-trigger" aria-label="Search" title={`${searchHint()} (⌘K)`} onClick={() => d({ type: "palette", open: true })}>
          <Search size={13} strokeWidth={2.2} />
          <span>Search</span>
          <kbd>⌘K</kbd>
        </button>
      )}
      <div className="grow" />
      {has("spotify") && <SpotifyBar />}
      <div className="tb-right">
        {/* a team space has more than one person: say who's signed in, and let them sign out */}
        {ME.team && (
          <a className="who-chip" href={logoutUrl()} title="Sign out">
            <b>{ME_NAME}</b>{VIEW_ONLY ? <span className="who-role">View only</span> : null}<span className="who-out">Sign out</span>
          </a>
        )}
        <div style={{ display: "flex", gap: 2 }}>
          {/* (the Market has no side panel: App.tsx `wide`) */}
          {s.view !== "market" && <IconButton label="Side panel" title={`${s.sideOpen ? "Hide" : "Show"} side panel (⌘B)`} pressed={s.sideOpen} onClick={() => d({ type: "side", open: !s.sideOpen })}
            icon={<PanelLeft size={15} />} />}
        </div>
        {has("demo") && s.demo && <button className={`demo-toggle ${s.demo ? "on" : ""}`} aria-pressed={s.demo} onClick={() => d({ type: "demo" })}
          title={s.demo ? "Demo mode is on: everything on screen is sample data, and nothing you do is saved. Click to turn it off." : "Demo mode swaps in sample data for recording and screenshots"}>
          {s.demo ? <><span className="demo-hz" aria-hidden />DEMO<span className="demo-sub"> — SAMPLE DATA</span></> : "DEMO"}
        </button>}
        {!VIEW_ONLY && LOOK.themeButton && <ThemeButton />}
        {/* Help: where everything is, click by click (views/help), on a phone too; a view-only sign-in has one area and no Help */}
        {!VIEW_ONLY && phone && <button className={`icon-btn tb-help ${s.view === "help" ? "on" : ""}`} aria-label="Help" title="Help: where everything is" onClick={() => { d({ type: "view", view: "help" }); if (phone) d({ type: "side", open: false }); }}>
          <CircleHelp size={16} />
        </button>}
        {!phone && ADDON_LIVE.map((L, i) => <L key={i} />)}
        <RefreshButton />
        {ME.role === "owner" && <UpdatePill />}
        {has("notifications") && <NotifyBell />}
        <Clock />
      </div>
    </header>
  );
}

// Quick jumps per view, shown at the top of its right-click menu.
function quickActions(id: ViewId, d: (a: any) => void): MenuItem[] {
  const go = (view: ViewId) => d({ type: "view", view });
  switch (id) {
    case "agents": return [
      { label: "Roster", onClick: () => { d({ type: "crew", mode: rosterMode() }); go("agents"); } },
      { label: `New chat with ${AGENT}`, onClick: () => { d({ type: "comms", profile: INSTANCE.agentProfile, session: null }); d({ type: "crew", mode: "chat" }); go("agents"); } },
      ...(has("approvals") ? [{ label: "Approvals", onClick: () => openApprovals(d) }] : []),
      ...(has("usage") ? [{ label: "AI Usage", onClick: () => { d({ type: "crew", mode: "usage" }); go("agents"); } }] : []),
      ...ADDON_UIS.flatMap((u) => u.menu?.agents?.(d) ?? []), // an add-on's own (addons/ui.ts `menu`)
    ];
    case "jot": return [
      { label: "Jot something…", hint: "⌘⇧J", onClick: () => d({ type: "jot", open: true }) },
      { label: "Tasks", onClick: () => d({ type: "jotMode", mode: "task" }) },
      { label: "Don't Forget (Today)", onClick: () => d({ type: "jotMode", mode: "dont-forget" }) },
      { label: "Notes Board", onClick: () => d({ type: "jotMode", mode: "note" }) },
      { label: "Reminders", onClick: () => d({ type: "jotMode", mode: "remind" }) },
      { label: "Clipboard", onClick: () => d({ type: "jotMode", mode: "clip" }) },
      { label: "Task Archive", onClick: () => d({ type: "jotMode", mode: "archive" }) },
      { label: "Phone Share Setup", onClick: () => d({ type: "jotMode", mode: "phones" }) },
    ];
    case "projects": return [
      { label: "New project…", onClick: () => openNewProject("client") },
      { label: `${BRAND} (everything)`, onClick: () => d({ type: "project", id: null }) },
    ];
    case "studio": return [{ label: "New image", onClick: () => { d({ type: "studioDraft", draft: { prompt: "", preset: "none", aspect: "1:1" } }); go("studio"); } }];
    case "office": return [
      { label: "New document", onClick: () => newOfficeFile(d, "doc", null) },
      { label: "New spreadsheet", onClick: () => newOfficeFile(d, "sheet", null) },
      { label: "New presentation", onClick: () => newOfficeFile(d, "deck", null) },
    ];
    case "library": return [{ label: "All Assets", onClick: () => { d({ type: "libraryFolder", folder: "" }); go("library"); } }];
    case "browser": return [
      { label: "All Sites", onClick: () => { d({ type: "servicesGroup", group: "" }); go("browser"); } },
      { label: "Public · HTTPS", onClick: () => { d({ type: "servicesGroup", group: "public" }); go("browser"); } },
      { label: "Streamed Browser", onClick: () => { d({ type: "web", mode: "browser" }); go("browser"); } },
    ];
    case "finance": return [
      { label: "Invoices", onClick: () => { d({ type: "financeTab", tab: "invoices" }); go("finance"); } },
      { label: "Bills", onClick: () => { d({ type: "financeTab", tab: "bills" }); go("finance"); } },
      { label: "Import CSVs", onClick: () => { d({ type: "financeTab", tab: "import" }); go("finance"); } },
    ];
    default: return [];
  }
}

// Activity bar: drag an icon onto another to put it there (across groups too); right-click for more.
export function ActivityBar() {
  const { s, d } = useStore();
  const { overdue, pendingApprovals, pendingAsks, pendingSecrets } = useData();
  const schoolDue = needsNow(useSchool().data); // School's badge: what's overdue or due today
  const messagesNew = useMessagesUnread(); // Messages' badge: people with something unread, or asking to connect
  const g = navItems(s.prefs, s.space); // what this space shows: one button for areas that belong together
  const all = navGroups(s.prefs); // the whole order: a move here keeps every other space's views where they were
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null); // a button's id, or "end"
  useEffect(() => noteView(s.view), [s.view]); // a group opens on the area you were in last

  const items = [...g.top, ...g.bottom];
  const family = (id: string) => { const x = items.find((y) => y.id === id); return x ? familyOf(x, s.prefs.navGrouped !== false) : [id]; };
  const move = (id: string, to: Parameters<typeof moveFamily>[2]) => {
    const { top, bottom } = moveFamily<ViewId>({ top: all.top.map((x) => x.id), bottom: all.bottom.map((x) => x.id) }, family(id), to);
    d({ type: "prefs", prefs: { navTop: top, navBottom: bottom } });
  };
  const place = (id: string, before: string) => move(id, before === "end" ? "end" : { before: family(before) });
  // one place up or down among the buttons this space shows
  const nudge = (id: string, dir: -1 | 1) => {
    const shown = (g.top.some((x) => x.id === id) ? g.top : g.bottom).map((x) => x.id);
    const i = shown.indexOf(id), j = i + dir;
    if (j < 0 || j >= shown.length) return;
    if (dir < 0) place(id, shown[j]); else place(shown[j], id);
  };
  const phone = usePhone(); // bottom tab bar: no drag-to-reorder (long-press opens the menu instead)
  const touchIn = useTouchInput(); // a finger or the Pencil: the long press is the menu, so no drag either
  const hide = (v: NavItem<ViewId>) => d({ type: "prefs", prefs: { navHidden: [...new Set([...s.prefs.navHidden, ...v.views.map((x) => x.id)])] } });

  const menu = (v: NavItem<ViewId>, inTop: boolean): MenuItem[] => {
    const qa = quickActions(opens(v, s.view), d);
    const arr = inTop ? g.top : g.bottom;
    const i = arr.findIndex((x) => x.id === v.id);
    return [
      ...v.views.map((x) => ({ label: `Open ${x.label}`, warm: `view:${x.id}`, onClick: () => d({ type: "view", view: x.id }) })),
      ...(qa.length ? (["sep", ...qa] as MenuItem[]) : []),
      "sep",
      { label: "Move up", onClick: () => nudge(v.id, -1), disabled: i <= 0 },
      { label: "Move down", onClick: () => nudge(v.id, 1), disabled: i >= arr.length - 1 },
      { label: inTop ? "Move to bottom group" : "Move to top group", onClick: () => move(v.id, "other") },
      ...(v.id !== "settings" ? [{ label: "Hide from sidebar", onClick: () => hide(v), hint: "Settings brings it back" } as MenuItem] : []),
      "sep",
      { label: "Reset sidebar order", onClick: () => d({ type: "prefs", prefs: { navTop: DEFAULT_PREFS.navTop, navBottom: DEFAULT_PREFS.navBottom, navHidden: [] } }) },
    ];
  };

  const addonNeeds = useAddonNeeds();
  // what an add-on has waiting on the owner (taskings: Crew → Missions) and approvals waiting on the owner (Crew →
  // Approvals) count on Crew; an agent's ask (a
  // go or a question) in Command → Needs you; reminders that came due and aren't ticked off, in Jot; what's overdue or
  // due today, in School
  const badgeOf = (id: ViewId) => (id === "agents" ? addonNeeds.length + pendingApprovals.length : id === "command" ? pendingSecrets.length + pendingAsks.length : id === "jot" ? overdue.length : id === "school" ? schoolDue : id === "messages" ? messagesNew : 0);
  const badgeFor = (v: NavItem<ViewId>) => v.views.reduce((n, x) => n + badgeOf(x.id), 0); // a group's: all of its areas'

  // Phones show the top group as tabs; the bottom group and the terminal sit behind More. The tabs are all one width,
  // so the bar holds as many as leave each one room for the widest label (a skin's face can be wide: the owner's ten fit a
  // 375px phone, a rounder face fits seven). The ones that don't fit go to the top of More, in the sidebar's order.
  // A computer's rail is a column: a window too short for it first squeezes the icons closer (styles.css gives each a
  // floor), and when they still don't fit at that floor, the top group's last ones go behind More the same way; in a
  // window too short even for the bottom group, its first ones follow (Settings and the terminal are the last to go).
  // (Before 2026-11-30 a short window let the rail push the side panel and the page down over the status bar.)
  const bar = useRef<HTMLElement>(null);
  // More also holds the areas that live there (Music, Web): with any of those, its button is always on the rail.
  const tabs = g.top, tucked = g.more;
  const names = tabs.map((v) => v.label).join("|");
  const low = g.bottom, always = tucked.length ? 1 : 0, term = has("terminal") ? 1 : 0;
  const [fit, setFit] = useState(99);
  const [lost, setLost] = useState(0); // a computer's very short window: how many of the bottom group's first are behind More too
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return setFit(99);
    // More is always in the bar (hidden until it's needed), so it's what's asked for the label's face and the floor
    const sample = el.querySelector<HTMLElement>(".act-more .act-label"), probe = el.querySelector<HTMLElement>(".act-more");
    const measure = () => {
      if (!phone) {
        const cs = getComputedStyle(el), floor = probe ? parseFloat(getComputedStyle(probe).minHeight) || 0 : 0;
        const gap = el.querySelector<HTMLElement>(".act-spacer"); // the least it keeps between the two groups
        const room = el.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0) - (gap ? parseFloat(getComputedStyle(gap).minHeight) || 0 : 0);
        const count = names ? names.split("|").length : 0, slots = floor ? Math.floor(room / floor) : 0;
        if (!floor || room <= 0 || count + low.length + term + always <= slots) { setLost(0); return setFit(99); }
        const left = Math.max(0, slots - 1 - term); // More takes a place of its own, and the terminal keeps its button
        const kept = Math.min(low.length, left);
        setLost(low.length - kept);
        return setFit(left - kept);
      }
      setLost(0);
      if (!sample) return setFit(99);
      const cs = getComputedStyle(sample), ctx = document.createElement("canvas").getContext("2d");
      if (!ctx || !el.clientWidth) return;
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const gap = parseFloat(cs.letterSpacing) || 0, upper = cs.textTransform === "uppercase";
      const w = (t: string) => ctx.measureText(upper ? t.toUpperCase() : t).width + gap * t.length + 2;
      const need = [...names.split("|").map(w), w("More")];
      let n = need.length - 1;
      while (n > 3 && el.clientWidth / (n + 1) < Math.max(34, ...need.slice(0, n), need[need.length - 1])) n--;
      setFit(n);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // the skin's face arrives after the first paint, and may not even be asked for yet: every arrival counts
    if (phone) document.fonts?.addEventListener("loadingdone", measure);
    return () => { ro.disconnect(); document.fonts?.removeEventListener("loadingdone", measure); };
  }, [phone, names, low.length, term, always]);
  const spill = [...tabs.slice(fit), ...low.slice(0, lost)];
  const spilled = new Set(spill.map((v) => v.id));
  const spillBadge = spill.reduce((n, v) => n + badgeFor(v), 0) + tucked.reduce((n, v) => n + badgeOf(v.id), 0);

  const moreOpen = useMenuOpen("More");
  const more = (e: React.MouseEvent) => {
    // (its button goes with it: the menu is worked from the keyboard then, the arrows, Home and End through a list that
    // a short window caps and scrolls, and the focus comes back to More; ContextMenu.tsx)
    const from = e.currentTarget as HTMLElement;
    const rest: MenuItem[] = [
      ...spill.map((v) => ({ label: v.label, warm: `view:${opens(v, s.view)}`, hint: badgeFor(v) ? String(badgeFor(v)) : undefined, onClick: () => d({ type: "view", view: opens(v, s.view) }) })),
      ...tucked.map((v) => ({ label: v.label, warm: `view:${v.id}`, hint: badgeOf(v.id) ? String(badgeOf(v.id)) : undefined, onClick: () => d({ type: "view", view: v.id }) })),
    ];
    // a computer's rail: what lives in More, and what didn't fit (everything else is still on the rail and in the title bar)
    // beside the rail (under or over it would cover the rail itself), top edges in line, pushed up to fit
    openMenuFrom(from, !phone ? rest : [
      ...rest,
      ...(rest.length ? (["sep"] as MenuItem[]) : []),
      ...low.map((v) => ({ label: v.label, warm: `view:${opens(v, s.view)}`, onClick: () => d({ type: "view", view: opens(v, s.view) }) })),
      "sep",
      ...(has("terminal") ? [{ label: s.bottomOpen ? "Hide terminal" : "Terminal", onClick: () => d({ type: "bottom", open: !s.bottomOpen }) }] : []),
      ...(LOOK.themeButton ? [{ label: `Switch to ${otherTheme(s.prefs.theme)} mode`, onClick: () => d({ type: "prefs", prefs: { theme: otherTheme(s.prefs.theme) } }) }] : []),
      { label: "Search", onClick: () => d({ type: "palette", open: true }) },
    ], "More", "start", "beside");
  };
  // More is lit for a view behind it: on a phone that's the bottom group and the terminal too
  const moreOn = spill.some((v) => holds(v, s.view)) || tucked.some((v) => v.id === s.view) || (phone && (low.some((v) => holds(v, s.view)) || s.bottomOpen));

  const btn = (v: NavItem<ViewId>, inTop: boolean) => {
    if (spilled.has(v.id)) return null;
    const Icon = navIcon(v.id);
    const badge = badgeFor(v);
    return (
      <button key={v.id} aria-label={v.label} draggable={!phone && !touchIn}
        className={`act-btn tooltip ${inTop ? "" : "act-desk"} ${holds(v, s.view) ? "active" : ""} ${drag === v.id ? "dragging" : ""} ${drag && drag !== v.id && over === v.id ? "drop-before" : ""}`}
        data-tip={v.key ? `${v.label}  ⌘${v.key}` : v.label}
        data-warm={`view:${opens(v, s.view)}`} onClick={() => d({ type: "view", view: opens(v, s.view), toggle: true })}
        data-ctx="" onContextMenu={(e) => openMenu(e, menu(v, inTop), v.label)}
        onDragStart={(e) => { setDrag(v.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/bwos-nav", v.id); }}
        onDragEnd={() => { setDrag(null); setOver(null); }}
        onDragOver={(e) => { if (drag) { e.preventDefault(); setOver(v.id); } }}
        onDrop={(e) => { e.preventDefault(); if (drag && drag !== v.id) place(drag, v.id); setDrag(null); setOver(null); }}>
        <Icon size={21} strokeWidth={1.8} />
        <span className="act-label">{v.label}</span>
        {badge > 0 && <span className="badge">{badge}</span>}
      </button>
    );
  };

  return (
    <nav className="activity" ref={bar}>
      {g.top.map((v) => btn(v, true))}
      <div className={`act-spacer ${drag && over === "end" ? "drop-end" : ""}`}
        onDragOver={(e) => { if (drag) { e.preventDefault(); setOver("end"); } }}
        onDrop={(e) => { e.preventDefault(); if (drag) place(drag, "end"); setDrag(null); setOver(null); }} />
      {g.bottom.map((v) => btn(v, false))}
      {has("terminal") && <button aria-label="Terminal" className={`act-btn tooltip act-desk ${s.bottomOpen ? "active" : ""}`} data-tip="Terminal  ⌘J" data-warm="tab:terminal" onClick={() => d({ type: "bottom", open: !s.bottomOpen })}>
        <SquareTerminal size={21} strokeWidth={1.8} />
      </button>}
      {/* last in the bar's own order (a phone's last tab); a computer's short rail shows it after the top group (styles.css `order`) */}
      <button aria-label="More" aria-haspopup="menu" aria-expanded={moreOpen} className={`act-btn act-more tooltip ${spill.length || tucked.length ? "spill" : ""} ${moreOn ? "active" : ""}`} data-tip="More" onClick={more}>
        <Ellipsis size={21} strokeWidth={1.8} />
        <span className="act-label">More</span>
        {spillBadge > 0 && <span className="badge">{spillBadge}</span>}
      </button>
    </nav>
  );
}

/** Across the top of a page: the areas that share this one's sidebar button. */
export function AreaTabs() {
  const { s, d } = useStore();
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  useStripFade(strip);
  const at = s.active === `view:${s.view}` ? itemFor(navItems(s.prefs, s.space), s.view) : null; // an opened file, project or invoice has the page to itself
  useEffect(() => { strip?.querySelector<HTMLElement>(".on")?.scrollIntoView({ block: "nearest", inline: "center" }); }, [s.view, strip]);
  if (!at?.group) return null;
  return (
    <div className="area-tabs" role="group" aria-label={`Areas in ${at.label}`} ref={setStrip}>
      {at.views.map((v) => {
        const Icon = VIEW_ICON[v.id];
        return (
          <button key={v.id} className={v.id === s.view ? "on" : ""} aria-pressed={v.id === s.view} data-warm={`view:${v.id}`} onClick={() => v.id !== s.view && d({ type: "view", view: v.id })}>
            <Icon size={14} strokeWidth={1.9} aria-hidden /><span>{v.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// demo mode never shows a real project's name (a client's, on camera)
export const tabTitle = (t: Tab, demo: boolean) => (t.kind === "bwproject" && demo && !String(t.payload?.id).startsWith("demo-") ? "Project" : t.title);
export const tabIcon = (t: Tab): LucideIcon => (t.kind === "view" ? VIEW_ICON[t.view] : TAB_ICON[t.kind] ?? FileText);
/** What's open besides the areas themselves: files, projects, invoices, documents… With Spaces on, the open space's only. */
export const openItems = (tabs: Tab[], space: SpaceId) => tabs.filter((t) => t.kind !== "view" && (!has("spaces") || viewInSpace(t.view, space)));

/** Over an opened project, invoice, document, agent…: the way back, what it is, and anything else that's open. A file's
 *  preview has its own (preview/index.tsx), so it gets none. */
export function OpenBar() {
  const { s, d } = useStore();
  const t = s.tabs.find((x) => x.id === s.active);
  if (!t || t.kind === "view" || t.kind === "file") return null;
  const back = tabTitle(backTo(s.tabs, t), s.demo), Icon = tabIcon(t);
  const others = openItems(s.tabs, s.space).filter((x) => x.id !== t.id);
  const items = (): MenuItem[] => [
    ...others.map((x) => { const I = tabIcon(x); return { label: tabTitle(x, s.demo), icon: <I size={13} />, onClick: () => d({ type: "activate", id: x.id }) }; }),
    "sep", { label: "Close the others", icon: <X size={13} />, onClick: () => others.forEach((x) => d({ type: "close", id: x.id })) },
  ];
  return (
    <div className="open-bar">
      <Button kind="ghost" size="sm" className="open-back" icon={<ArrowLeft size={14} />} title={`Close this and go back to ${back} (⌘W)`} onClick={() => d({ type: "close", id: t.id })}><span className="ellipsis">{back}</span></Button>
      <span className="open-name"><Icon size={13} strokeWidth={2} aria-hidden /><span className="ellipsis">{tabTitle(t, s.demo)}</span></span>
      {others.length > 0 && <Menu kind="ghost" size="sm" align="end" caret label="What else is open" text={`${others.length} more open`} items={items} />}
    </div>
  );
}

export function StatusBar() {
  const { s, d } = useStore();
  const { agents, agentsError, jobs, sessions, pendingApprovals, pendingAsks, pendingSecrets } = useData();
  const addonNeeds = useAddonNeeds();
  const needYou = addonNeeds.length + pendingApprovals.length + pendingAsks.length + pendingSecrets.length;
  const working = agents.filter((a) => a.status === "working" || a.status === "waiting").length;
  // a roster read straight from Hermes (no Mission Control): nobody answering is the link being down
  const down = !!agentsError || (!STOCK && agents.length > 0 && agents.every((a) => a.status === "offline"));
  const live = agents.filter((a) => a.status !== "offline").length;
  const running = jobs.filter((j) => j.status === "running" || j.status === "queued").length;
  // quiet by default: the bar is there when something's wrong or on show, or when it's switched on (Settings → Look)
  if (!s.prefs.statusBar && !s.demo && !down && !LOOK.statusMark) return null;
  return (
    <footer className="statusbar">
      {needYou > 0 && (
        <button className="sb-item signal" title={pendingSecrets.length ? `${pendingSecrets.length} secret${pendingSecrets.length === 1 ? "" : "s"} to hand over` : pendingAsks.length ? `${pendingAsks.length} ask${pendingAsks.length === 1 ? "" : "s"} from the crew` : pendingApprovals.length ? `${pendingApprovals.length} approval${pendingApprovals.length === 1 ? "" : "s"} waiting` : undefined}
          onClick={() => (pendingSecrets.length ? openSecrets(d, pendingSecrets[0].id) : pendingAsks.length ? openAsks(d) : pendingApprovals.length ? openApprovals(d) : (() => { const all = needsAll(); return all ? all.open(d) : addonNeeds[0]?.open(); })())}>
          {needYou} need you
        </button>
      )}
      {(s.demo || has("crew")) && <span className={`sb-item ${s.demo ? "signal" : ""}`} title={s.demo ? "Demo mode: sample data only" : agentsError ?? (down ? "Hermes isn't answering for any agent" : `${Agent} link`)}>
        <span className={`dot ${s.demo ? "available" : down ? "error" : "working"}`} style={{ width: 6, height: 6, animation: "none" }} />
        {s.demo ? "Demo — sample data" : `${AGENT} link${down ? " down" : ""}`}
      </span>}
      {/* a crew of one: the link above already says how the agent is */}
      {has("crew") && !SOLO && <button className="sb-item" onClick={() => { d({ type: "crew", mode: rosterMode() }); d({ type: "view", view: "agents" }); }}>Fleet {working} working · {live}/{agents.length} up</button>}
      {ADDON_STATUS.map((S, i) => <S key={i} />)}
      <span className="sb-spacer" />
      {LOOK.statusMark && <span className="sb-item layout-mark" title="This layout's version">{LOOK.statusMark}</span>}
      {running > 0 && <button className="sb-item" onClick={() => d({ type: "view", view: "studio" })}>Studio {running} running</button>}
      {has("terminal") && <button className="sb-item" onClick={() => d({ type: "bottom", open: !s.bottomOpen })}>
        <SquareTerminal size={12} /> {sessions.length} terminal{sessions.length === 1 ? "" : "s"}
      </button>}
      {!VIEW_ONLY && <span className="sb-item">⌘K</span>}
    </footer>
  );
}
