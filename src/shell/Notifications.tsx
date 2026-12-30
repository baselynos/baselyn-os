// The bell in the title bar (newest first; click one to go there) and the banners that come in when a notification
// arrives while the OS is open. Both read src/lib/notify.tsx.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlarmClock, Aperture, Bell, CalendarClock, Check, CheckCheck, ChevronDown, FolderKanban, GraduationCap, MessageSquare, ServerCrash, Settings2, ShieldCheck, Trash2, X, type LucideIcon } from "lucide-react";
import type { Notice } from "../lib/api";
import { ago } from "../lib/format";
import { useNotify } from "../lib/notify";
import { useStore } from "../lib/store";
import { usePhone } from "../lib/viewport";
import { ADDON_UIS } from "../../addons/ui";
import { Button, IconButton } from "../components/ui";

export const NOTICE_ICON: Record<Notice["category"], LucideIcon> = {
  approvals: ShieldCheck, reminders: AlarmClock, crons: CalendarClock, studio: Aperture, crew: MessageSquare, system: ServerCrash, school: GraduationCap, projects: FolderKanban,
};
const LABEL: Record<Notice["category"], string> = { approvals: "Approval", reminders: "Reminder", crons: "Cron", studio: "Studio", crew: "Crew", system: "System", school: "School", projects: "Project" };

// an add-on's own categories bring their icon and word (addons/ui.ts `notify`)
for (const u of ADDON_UIS) for (const [id, n] of Object.entries(u.notify ?? {})) { (NOTICE_ICON as Record<string, LucideIcon>)[id] = n.Icon; (LABEL as Record<string, string>)[id] = n.label; }

function Row({ n, now, onOpen }: { n: Notice; now: number; onOpen: () => void }) {
  const { markRead, clear } = useNotify();
  const Icon = NOTICE_ICON[n.category] ?? Bell;
  return (
    <div className={`list-row nb-item ${n.readAt ? "" : "unread"} u-${n.urgency}`}>
      <button className="nb-main" onClick={onOpen} title={n.url ? "Open" : undefined}>
        <Icon size={15} className="nb-ico" />
        <span className="nb-text">
          <span className="nb-title">{n.title}</span>
          {n.body && <span className="nb-body">{n.body}</span>}
          <span className="nb-meta">{LABEL[n.category]} · {ago(n.createdAt, now)}</span>
        </span>
      </button>
      <span className="list-row-acts nb-acts">
        {!n.readAt && <IconButton label="Mark read" icon={<Check size={13} />} onClick={() => markRead([n.id])} />}
        <IconButton label="Remove" icon={<X size={13} />} onClick={() => clear([n.id])} />
      </span>
    </div>
  );
}

export function NotifyBell() {
  const { s, d } = useStore();
  const n = useNotify();
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false); // Clear asks once
  const ref = useRef<HTMLSpanElement>(null);
  const now = Date.now();
  useEffect(() => {
    if (!open) { setSure(false); return; }
    n.refresh();
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    addEventListener("pointerdown", down);
    addEventListener("keydown", key);
    return () => { removeEventListener("pointerdown", down); removeEventListener("keydown", key); };
  }, [open]);
  useEffect(() => { if (!sure) return; const t = setTimeout(() => setSure(false), 3000); return () => clearTimeout(t); }, [sure]);
  const go = (url: string) => { d({ type: "link", url }); setOpen(false); };
  return (
    <span className="nb-wrap" ref={ref}>
      <button className={`icon-btn nb-bell ${open ? "on" : ""}`} title="Notifications" aria-label={`Notifications${n.unread ? `, ${n.unread} unread` : ""}`}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Bell size={15} />
        {n.unread > 0 && <span className="nb-count">{n.unread > 99 ? "99+" : n.unread}</span>}
      </button>
      {open && (
        <div className="nb-pop" role="dialog" aria-label="Notifications">
          <div className="nb-head">
            <span className="label">Notifications{s.demo ? " · demo" : ""}</span>
            <span className="grow" />
            <Button kind="ghost" size="sm" icon={<CheckCheck size={12} />} disabled={!n.unread} onClick={n.markAll}>Mark all read</Button>
            <Button kind="ghost" size="sm" danger={sure} className={sure ? "nb-sure" : undefined} icon={<Trash2 size={12} />} disabled={!n.items.length} onClick={() => { if (!sure) return setSure(true); n.clear(); setSure(false); }}>
              {sure ? "Clear all?" : "Clear"}
            </Button>
          </div>
          <div className="nb-list">
            {n.items.length
              ? n.items.map((x) => <Row key={x.id} n={x} now={now} onOpen={() => { n.open(x); if (x.url) setOpen(false); }} />)
              : <div className="empty-line nb-empty">Nothing yet. Failed cron runs, reminders, finished renders and agent replies land here.</div>}
          </div>
          <div className="nb-foot">
            <Button kind="ghost" size="sm" icon={<Settings2 size={12} />} onClick={() => go("/?view=settings&section=notifications")}>Devices and what you get</Button>
          </div>
        </div>
      )}
    </span>
  );
}

function Banner({ b, onDismiss }: { b: Notice; onDismiss?: (id: string) => void }) {
  const n = useNotify();
  const Icon = NOTICE_ICON[b.category] ?? Bell;
  return (
    <div className={`nb-banner u-${b.urgency}`} role={b.urgency === "high" ? "alert" : "status"}>
      <button className="nb-main" onClick={() => n.open(b)}>
        <Icon size={16} className="nb-ico" />
        <span className="nb-text">
          <span className="nb-title">{b.title}</span>
          {b.body && <span className="nb-body">{b.body}</span>}
        </span>
      </button>
      <IconButton label="Dismiss" icon={<X size={14} />} onClick={() => (onDismiss ?? n.dismiss)(b.id)} />
    </div>
  );
}

/** "Messages at the top". A notice that stays until it's dismissed (high urgency) never floats over the page: it sits
 *  in a band of its own above the page (NotifyStrip), so the page's tabs and the page's own buttons stay reachable.
 *  Normal ones float in at the top and leave after 6 s, except on a phone, where everything goes in the band. With the
 *  band up they come in under it (--nb-h), never over its link. */
export function NotifyBanners() {
  const n = useNotify();
  const phone = usePhone();
  const passing = phone ? [] : n.banners.filter((b) => b.urgency !== "high");
  if (!passing.length) return null;
  return <div className="nb-banners nb-float">{passing.map((b) => <Banner key={b.id} b={b} />)}</div>;
}

/** The band above the page (App.tsx puts it first in the page column, outside the part a phone's side panel makes
 *  unreachable): the notices that stay, newest first, and on a phone every banner. Two or more fold into one line, the
 *  newest, with a count that opens the rest; a body cut short gets the same button (More) to show it whole. That one
 *  button stays put while notices come and go, so keyboard focus stays on it, and sits outside the rows' scroller, so
 *  it's always on screen. Opened, the band is capped to what leaves the tabs and a page their room, never less than one
 *  folded row, and the rows scroll inside it (styles.css .nb-strip.open). Dismissing a row that had focus moves it to the
 *  next row's Dismiss (the previous one's if it was last), or to the bell when none are left. The band's height goes on
 *  .app as --nb-h: a phone's side panel and its scrim start under it, and a floating banner comes in under it. */
export function NotifyStrip() {
  const n = useNotify();
  const { s: { active } } = useStore();
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const ref = useRef<HTMLDivElement>(null), moreFocused = useRef(false), was = useRef(0), refocus = useRef<number | null>(null);
  const list = phone ? n.banners : n.banners.filter((b) => b.urgency === "high");
  const many = list.length > 1;
  // folded again when the last of several goes, or all of them
  useEffect(() => { if (!list.length || (was.current > 1 && list.length < 2)) setOpen(false); was.current = list.length; }, [list.length]);
  useLayoutEffect(() => {
    const el = ref.current, app = document.querySelector<HTMLElement>(".app");
    if (!el) { app?.style.removeProperty("--nb-h"); return; }
    const measure = () => {
      app?.style.setProperty("--nb-h", `${el.offsetHeight}px`);
      // one folded row: the opened band's least height. Measured folded only, so a row shown whole never raises it.
      const first = el.querySelector<HTMLElement>(".nb-banner");
      if (first && !open) el.style.setProperty("--nb-row", `${first.offsetHeight}px`);
      el.style.setProperty("--nb-tabs", `${document.querySelector<HTMLElement>(".center-body > :is(.area-tabs, .open-bar)")?.offsetHeight ?? 0}px`);
      setCut([...el.querySelectorAll<HTMLElement>(".nb-body")].some((b) => b.scrollHeight > b.clientHeight + 1 || b.scrollWidth > b.clientWidth + 1));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const b of el.querySelectorAll(".nb-banner")) ro.observe(b);
    return () => ro.disconnect();
  }, [list, open, active]); // active: the row on top of the page comes and goes with it
  useEffect(() => () => { document.querySelector<HTMLElement>(".app")?.style.removeProperty("--nb-h"); }, []);
  // a row dismissed while focus was in the band: focus goes on to the row now in its place, else the one before it,
  // else (the band empty) the bell, never to the page's start
  useLayoutEffect(() => {
    const i = refocus.current;
    if (i === null) return;
    refocus.current = null;
    if (document.activeElement && document.activeElement !== document.body) return; // focus went somewhere on purpose
    const left = ref.current ? [...ref.current.querySelectorAll<HTMLElement>('.nb-banner button[aria-label="Dismiss"]')] : [];
    (left[Math.min(i, left.length - 1)] ?? document.querySelector<HTMLElement>(".nb-bell"))?.focus();
  }, [list]);
  const dismiss = (id: string) => {
    const rows = ref.current ? [...ref.current.querySelectorAll(".nb-banner")] : [];
    const i = rows.findIndex((r) => r.contains(document.activeElement));
    if (i >= 0) refocus.current = i;
    n.dismiss(id);
  };
  const toggle = many || open || cut;
  // the button goes (one notice left, its words all showing) while it had focus: focus goes to that notice
  useLayoutEffect(() => {
    if (toggle || !moreFocused.current) return;
    moreFocused.current = false;
    if (document.activeElement && document.activeElement !== document.body) return; // focus went somewhere on purpose
    ref.current?.querySelector<HTMLElement>(".nb-main")?.focus();
  }, [toggle]);
  if (!list.length) return null;
  const shown = open ? list : list.slice(0, 1);
  const label = many ? (open ? `${list.length} notices, showing all. Show one` : `${list.length} notices, show all`) : open ? "Show less of the notice" : "Show the whole notice";
  return (
    <div ref={ref} className={`nb-banners nb-strip ${open ? "open" : ""}`}>
      <div className="nb-list" id="nb-strip-list">{shown.map((b) => <Banner key={b.id} b={b} onDismiss={dismiss} />)}</div>
      {toggle && (
        <div className="nb-more-cell">
          <button type="button" className={`nb-more ${open ? "on" : ""}`} aria-expanded={open} aria-controls="nb-strip-list" aria-label={label}
            onClick={() => setOpen(!open)} onFocus={() => { moreFocused.current = true; }} onBlur={(e) => { if (e.relatedTarget) moreFocused.current = false; }}>
            {many ? `${list.length} notices` : open ? "Less" : "More"} <ChevronDown size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
