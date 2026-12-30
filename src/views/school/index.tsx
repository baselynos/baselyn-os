// School: what's due (today, this week, upcoming, overdue, done) and each class, from Canvas, its calendar feed or
// added by hand (server/school.ts). An assignment opens as a page: instructions, the files from Canvas, her own work,
// and handing it in. Shown only while the `school` feature is on.
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ExternalLink, EyeOff, FolderOpen, Plus, RefreshCw, Settings2, Trash2, TriangleAlert } from "lucide-react";
import { useStore, toast } from "../../lib/store";
import { del, patch, post } from "../../lib/api";
import { Button, Empty, Field, IconButton, Loading, Menu, PageHead, Popover, Sec, Tabs } from "../../components/ui";
import { SideTop } from "../../components/SideSection";
import { useConfirm } from "../../components/Dialog";
import { ago } from "../../lib/format";
import { has, ME, OWNER } from "../../lib/instance";
import type { AddonClient } from "../../lib/addon";
import { ADDON_CLIENTS } from "../../../addons/client";
import { ADDON_UIS } from "../../../addons/ui";
import type { Shown } from "../../lib/addon-ui";
import { isPhone } from "../../lib/viewport";
import { onDemoChange } from "../../lib/demo-mode";
import { titleCase } from "../../lib/title-case";
import { fromLocalInput } from "../../lib/when";
import { useSchool, reloadSchool } from "../../lib/school-data";
import {
  addDays, bucketOf, COURSE_COLORS, fmtDue, fmtScore, inBucket, isDone, mondayOf, NO_DUE, STATUS_LABEL, timeLeft, weekOf, ymdKey, ymdOf,
  type Assignment, type Bucket, type Course, type SchoolEvent, type SchoolOverview,
} from "../../lib/school";
import { LISTS, openAssignment, reloadNav, setNav, showCourse, showEssays, showList, showSchoolTab, useNav } from "./nav";
import { AssignmentPage } from "./assignment";
import { openFolder } from "./open";
import { SchoolEssays } from "./essays";
import "./school.css";

const ADDON_SCHOOL_TABS = (ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => c.schoolTabs ?? []);
const ADDON_SCHOOL_PANELS = Object.assign({}, ...ADDON_UIS.map((u) => u.schoolTabs ?? {})) as Record<string, Shown>;
const visibleSchoolTabs = () => ADDON_SCHOOL_TABS.filter((t) => !t.ownerOnly || ME.role === "owner");

onDemoChange(() => setTimeout(reloadNav)); // demo mode keeps its own place

const goSettings = (d: (a: any) => void) => d({ type: "link", url: "/?view=settings&section=school" });
const closeSideOnPhone = (d: (a: any) => void) => { if (isPhone()) d({ type: "side", open: false }); };

function useBuckets(o: SchoolOverview | null) {
  // "now" moves: something due at 3 PM is overdue at 3:01 without waiting for the next fetch
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  return useMemo(() => {
    const counts: Record<Bucket, number> = { today: 0, week: 0, upcoming: 0, overdue: 0, done: 0 };
    const of = new Map<string, Bucket>();
    for (const a of o?.assignments ?? []) {
      const b = bucketOf(a, now, o!.tz);
      of.set(a.id, b);
      counts[b]++;
      if (b === "today") counts.week++;
    }
    return { now, counts, of };
  }, [o, now]);
}

// ── side panel ───────────────────────────────────────────
export function SchoolSide() {
  const { d } = useStore();
  const { data, error } = useSchool();
  const nav = useNav();
  const { counts, of } = useBuckets(data);
  const [busy, setBusy] = useState(false);
  const pick = (f: () => void) => () => { f(); closeSideOnPhone(d); };
  const sync = async () => {
    setBusy(true);
    try { const r = await post<{ ok: boolean; note: string }>("/os/api/school/sync"); toast(d, r.ok ? `Synced: ${r.note}` : r.note, !r.ok); }
    catch (e: any) { toast(d, e.message, true); }
    await reloadSchool();
    setBusy(false);
  };
  const linked = data?.mode === "token" || data?.mode === "feed";
  const open = (c: Course) => (data?.assignments ?? []).filter((a) => a.courseId === c.id && of.get(a.id) !== "done").length;
  return (
    <>
      <SideTop help={data && (data.mode === "token" ? `Canvas, ${data.canvas?.host}. ${data.lastOkAt ? `Synced ${ago(data.lastOkAt)}.` : "Not synced yet."}`
        : data.mode === "feed" ? `Calendar feed, ${data.feed?.host}. ${data.lastOkAt ? `Synced ${ago(data.lastOkAt)}.` : "Not synced yet."}` : "No Canvas linked: added by hand.")}>
        {linked && <IconButton label={busy || data?.syncing ? "Syncing…" : "Sync with Canvas now"} disabled={busy || data?.syncing} onClick={sync} icon={<RefreshCw size={13} className={busy || data?.syncing ? "spin" : ""} />} />}
        <Menu label="Add to School" align="end" icon={<Plus size={14} />} items={[
          { label: "Assignment", icon: <Plus size={14} />, onClick: pick(() => setNav({ form: "assignment", open: null })) },
          { label: "Class", icon: <Plus size={14} />, onClick: pick(() => setNav({ form: "course", open: null })) },
          "sep",
          { label: "School settings", icon: <Settings2 size={14} />, onClick: () => { goSettings(d); closeSideOnPhone(d); } },
        ]} />
      </SideTop>
      {error && <div className="row sch-side-err">{error}</div>}
      {LISTS.map((l) => (
        <button key={l.id} className={`row ${!nav.open && !nav.form && nav.list === l.id ? "selected" : ""}`} onClick={pick(() => showList(l.id))}>
          <span>{l.label}</span>
          <span className={`count ${l.id === "overdue" ? "alert" : ""}`}>{counts[l.id] || ""}</span>
        </button>
      ))}
      {ME.role === "owner" && (
        <button className={`row ${!nav.open && !nav.form && nav.list === "essays" ? "selected" : ""}`} onClick={pick(showEssays)}>
          <span>Essays</span>
        </button>
      )}
      {visibleSchoolTabs().map((t) => (
        <button key={t.id} className={`row ${!nav.open && !nav.form && nav.list === t.id ? "selected" : ""}`} onClick={pick(() => showSchoolTab(t.id))}>
          <span>{t.label}</span>
        </button>
      ))}
      {(data?.courses.length ?? 0) > 0 && <div className="side-section"><span className="label">Classes</span></div>}
      {(data?.courses ?? []).filter((c) => !c.hidden).map((c) => (
        <button key={c.id} className={`row ${!nav.open && !nav.form && nav.list === "course" && nav.course === c.id ? "selected" : ""}`} onClick={pick(() => showCourse(c.id))} title={c.name}>
          <i className="sch-dot" style={{ background: c.color }} />
          <span className="ellipsis">{c.code || c.name}</span>
          <span className="count">{open(c) || ""}</span>
        </button>
      ))}
      {(data?.courses ?? []).filter((c) => c.hidden).map((c) => (
        <button key={c.id} className={`row dim ${nav.list === "course" && nav.course === c.id && !nav.open ? "selected" : ""}`} title={`${c.name} (hidden)`} onClick={pick(() => showCourse(c.id))}><EyeOff size={12} aria-label="Hidden" /><span className="ellipsis">{c.code || c.name}</span></button>
      ))}
    </>
  );
}

// ── rows ─────────────────────────────────────────────────
const DOING: Partial<Record<Assignment["status"], string>> = { "in-progress": "In progress" };
/** What a row says at its right, in one go: when it's due, how late it is, or how it came out. */
function standing(a: Assignment, bucket: Bucket, now: number, tz: string, showDay: boolean): { words: string; tone?: "late" | "done" } {
  if (bucket === "done") return { words: a.status === "graded" ? fmtScore(a) || "Graded" : STATUS_LABEL[a.status], tone: "done" };
  if (bucket === "overdue") return { words: timeLeft(a.dueAt, now), tone: "late" };
  if (!a.dueAt) return { words: NO_DUE };
  if (showDay) return { words: fmtDue(a.dueAt, tz, a.allDay) };
  return { words: a.allDay ? "End of day" : new Date(a.dueAt).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }) };
}

/** One assignment: its class's dot, its name, one line about it, and at the right when it's due (or how late it is, in
 *  red, or its score). `showDay` off: the day is the heading over it, so the right says the time alone. */
export function AssignmentRow({ a, c, bucket, now, tz, showDay = true, showClass = true, onOpen }: { a: Assignment; c: Course | undefined; bucket: Bucket; now: number; tz: string; showDay?: boolean; showClass?: boolean; onOpen?: () => void }) {
  const st = standing(a, bucket, now, tz, showDay);
  const meta = [showClass && (c?.code || c?.name), bucket === "overdue" ? `was due ${fmtDue(a.dueAt, tz, a.allDay)}` : bucket === "done" && a.submittedAt ? `handed in ${ago(a.submittedAt, now)}` : a.points !== null ? `${+a.points.toFixed(2)} pts` : "",
    bucket === "overdue" && a.missing ? "marked missing" : DOING[a.status]].filter(Boolean).join(" · ").replace(/^[a-z]/, (x) => x.toUpperCase());
  return (
    <button className={`list-row sch-row ${bucket === "done" ? "is-done" : ""}`} style={{ ["--c" as any]: c?.color ?? "var(--text-4)" }} title={a.dueAt && bucket !== "done" ? `Due ${fmtDue(a.dueAt, tz, a.allDay)} (${timeLeft(a.dueAt, now)})` : undefined} onClick={() => (onOpen ? onOpen() : openAssignment(a.id))}>
      <i className="sch-dot" aria-hidden />
      <span className="list-row-main">
        <span className="list-row-title">{a.name}</span>
        {meta && <span className="list-row-meta">{meta}</span>}
      </span>
      <span className={`sch-due ${st.tone ?? ""}`}>{st.words}</span>
    </button>
  );
}
function EventRow({ e, c, tz }: { e: SchoolEvent; c: Course | undefined; tz: string }) {
  const t = (v: string) => new Date(v).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  const inner = (
    <>
      <i className="sch-dot" aria-hidden />
      <span className="list-row-main">
        <span className="list-row-title">{e.title}</span>
        <span className="list-row-meta">{[c?.code || c?.name, e.kind === "todo" ? "Canvas to-do" : "Calendar event", e.location].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="sch-due">{e.allDay ? "All day" : `${t(e.startAt)}${e.endAt ? ` – ${t(e.endAt)}` : ""}`}</span>
    </>
  );
  const style = { ["--c" as any]: c?.color ?? "var(--text-4)" };
  return e.url ? <a className="list-row sch-row is-event" style={style} href={e.url} target="_blank" rel="noreferrer noopener">{inner}</a> : <div className="list-row sch-row is-event" style={style}>{inner}</div>;
}

const dayLabel = (key: string, today: string, tomorrow: string) => {
  const d = new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" });
  return key === today ? `Today · ${d}` : key === tomorrow ? `Tomorrow · ${d}` : d;
};

// ── main ─────────────────────────────────────────────────
export function SchoolMain() {
  const nav = useNav();
  const extraTabs = visibleSchoolTabs();
  const isAssignments = !!nav.form || !!nav.open || LISTS.some((l) => l.id === nav.list) || nav.list === "course";
  return (
    <>
      {(ME.role === "owner" || extraTabs.length > 0) && (
        <nav className="school-area-entry side-twin" aria-label="School workspaces">
          <Tabs flush className="sch-areas" label="School workspaces" value={isAssignments ? "assignments" : nav.list}
            items={[{ id: "assignments", label: "Assignments" }, ...(ME.role === "owner" ? [{ id: "essays", label: "Essays" }] : []), ...extraTabs.map((t) => ({ id: t.id, label: t.label }))]}
            onChange={(id) => (id === "assignments" ? showList("week") : id === "essays" ? showEssays() : showSchoolTab(id))} />
        </nav>
      )}
      <SchoolBody />
    </>
  );
}

function SchoolBody() {
  const { s, d } = useStore();
  const { data, error, loading } = useSchool();
  const nav = useNav();
  const { now, counts, of } = useBuckets(data);
  // a notification or the calendar points here: "?school=<assignment id>" or a list or tab
  useEffect(() => {
    const f = s.schoolFocus;
    if (!f) return;
    if (LISTS.some((l) => l.id === f.id)) showList(f.id as Bucket);
    else if (f.id === "essays") showEssays();
    else if (visibleSchoolTabs().some((t) => t.id === f.id)) showSchoolTab(f.id);
    else openAssignment(f.id);
  }, [s.schoolFocus?.nonce]);

  if (nav.list === "essays" && !nav.form && !nav.open) return <SchoolEssays />;
  if (!nav.form && !nav.open && ADDON_SCHOOL_PANELS[nav.list] && visibleSchoolTabs().some((t) => t.id === nav.list)) {
    const Panel = ADDON_SCHOOL_PANELS[nav.list];
    return <Panel />;
  }
  if (loading) return <div className="page"><Loading label="Opening School…" /></div>;
  if (!data) return <div className="page"><Empty title="School Not Loaded" action={<Button onClick={() => void reloadSchool()}>Try again</Button>}>{error ?? "School couldn't be loaded."}</Empty></div>;
  if (nav.form === "assignment") return <AddAssignment data={data} />;
  if (nav.form === "course") return <AddCourse data={data} />;
  if (nav.open) return <AssignmentPage id={nav.open} key={nav.open} back={nav.list === "course" ? data.courses.find((c) => c.id === nav.course)?.code || "Class" : LISTS.find((l) => l.id === nav.list)?.label ?? "School"} />;

  const tz = data.tz, byCourse = new Map(data.courses.map((c) => [c.id, c]));
  const today = ymdOf(now, tz)!, todayKey = ymdKey(today), tomorrowKey = ymdKey(addDays(today, 1)), weekEnd = ymdKey(addDays(mondayOf(today), 6));
  const course = nav.list === "course" ? data.courses.find((c) => c.id === nav.course) : undefined;
  const list: Bucket | "course" = nav.list === "course" ? "course" : LISTS.some((l) => l.id === nav.list) ? (nav.list as Bucket) : "week";
  const banner = (
    <>
      {!data.root.set && <div className="banner sch-banner"><FolderOpen size={14} /> <span>Pick a School folder and each class gets its own folders, with a place for your work.</span><Button size="sm" onClick={() => goSettings(d)}>Pick a folder</Button></div>}
      {data.root.set && !data.root.online && <div className="banner alert sch-banner"><TriangleAlert size={14} /> <span>{data.root.message}</span></div>}
      {data.lastError && <div className="banner alert sch-banner"><TriangleAlert size={14} /> <span>The last sync didn't finish: {data.lastError}</span><Button size="sm" onClick={() => goSettings(d)}>Settings</Button></div>}
    </>
  );

  if (data.mode === "none" && !data.courses.length) return (
    <div className="page">
      <PageHead title="School" help="Your classes and assignments in one place: what's due, a folder for each assignment, and handing work in without leaving the OS." />
      <Empty title="No Classes Yet" action={<><Button kind="primary" onClick={() => goSettings(d)}>Link Canvas</Button><Button onClick={() => setNav({ form: "course" })}>Add a class by hand</Button></>}>
        Canvas brings your assignments, files and grades. Its calendar link alone brings the due dates.
      </Empty>
      {banner}
    </div>
  );

  if (list === "course") {
    if (!course) return <div className="page"><Empty title="That Class Isn't Here Any More">Pick another one in the side panel.</Empty></div>;
    return <CoursePage c={course} data={data} now={now} of={of} banner={banner} />;
  }

  const rows = data.assignments.filter((a) => inBucket(of.get(a.id)!, list)).map((a) => ({ a, b: of.get(a.id)! }));
  const title = LISTS.find((l) => l.id === list)!.label;
  const sub = list === "week" && (counts.week || counts.overdue) ? `${counts.week} due this week${counts.overdue ? `, ${counts.overdue} overdue` : ""}` : list === "today" && rows.length ? `${rows.length} due today` : undefined;
  const help = list === "upcoming" ? "After this week, and anything with no due date." : list === "overdue" ? "Past due and not handed in." : list === "done" ? "Handed in, graded or ticked off." : undefined;

  // groups: by day (today, this week), by week (upcoming), one list (overdue, done)
  const groups: { label: string; items: ({ a: Assignment; b: Bucket } | { e: SchoolEvent })[] }[] = [];
  const push = (label: string, item: { a: Assignment; b: Bucket } | { e: SchoolEvent }) => { let g = groups.find((x) => x.label === label); if (!g) groups.push((g = { label, items: [] })); g.items.push(item); };
  if (list === "today" || list === "week") {
    const evs = data.events.filter((e) => { const k = ymdKey(ymdOf(e.startAt, tz)!); return list === "today" ? k === todayKey : k >= todayKey && k <= weekEnd; });
    const all = [...rows.map((r) => ({ at: r.a.dueAt!, item: r as { a: Assignment; b: Bucket } | { e: SchoolEvent } })), ...evs.map((e) => ({ at: e.startAt, item: { e } as { a: Assignment; b: Bucket } | { e: SchoolEvent } }))].sort((x, y) => x.at.localeCompare(y.at));
    for (const x of all) push(dayLabel(ymdKey(ymdOf(x.at, tz)!), todayKey, tomorrowKey), x.item);
  } else if (list === "upcoming") {
    for (const r of rows) push(r.a.dueAt ? weekOf(r.a.dueAt, byCourse.get(r.a.courseId)?.termStart, tz)?.label ?? "Later" : NO_DUE, r);
  } else {
    const sorted = list === "done" ? [...rows].sort((x, y) => (y.a.submittedAt ?? y.a.doneAt ?? y.a.dueAt ?? "").localeCompare(x.a.submittedAt ?? x.a.doneAt ?? x.a.dueAt ?? "")) : rows;
    for (const r of sorted.slice(0, 200)) push("", r);
  }

  return (
    <div className="page">
      <PageHead title={title} sub={sub} help={help} />
      {banner}
      <Tabs className="side-twin" label="Lists" value={list} onChange={(id) => showList(id)}
        items={LISTS.map((l) => ({ id: l.id, label: l.label, count: counts[l.id] }))} />
      {!groups.length && <Empty title={list === "overdue" ? "All Caught Up" : list === "done" ? "Nothing Handed In Yet" : "Nothing Here"} action={list === "today" && counts.week ? <Button onClick={() => showList("week")}>See this week ({counts.week})</Button> : list === "week" && counts.upcoming ? <Button onClick={() => showList("upcoming")}>See what's coming ({counts.upcoming})</Button> : undefined} />}
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label || title}>
          {g.label && <Sec label={g.label} />}
          <div className="panel">
            {g.items.map((it) => "a" in it
              ? <AssignmentRow key={it.a.id} a={it.a} c={byCourse.get(it.a.courseId)} bucket={it.b} now={now} tz={tz} showDay={list !== "today" && list !== "week"} />
              : <EventRow key={it.e.id} e={it.e} c={it.e.courseId ? byCourse.get(it.e.courseId) : undefined} tz={tz} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

// ── a class ──────────────────────────────────────────────
function CoursePage({ c, data, now, of, banner }: { c: Course; data: SchoolOverview; now: number; of: Map<string, Bucket>; banner: React.ReactNode }) {
  const { s, d } = useStore();
  const confirm = useConfirm();
  const tz = data.tz;
  const rows = data.assignments.filter((a) => a.courseId === c.id);
  const openCount = rows.filter((a) => !isDone(a.status)).length;
  const groups = new Map<string, Assignment[]>();
  for (const a of rows) { const k = a.week ?? (a.dueAt ? weekOf(a.dueAt, c.termStart, tz)?.label ?? "Later" : NO_DUE); groups.set(k, [...(groups.get(k) ?? []), a]); }
  const save = async (body: Record<string, unknown>, done?: string) => {
    try { await patch(`/os/api/school/courses/${c.id}`, body); await reloadSchool(); if (done) toast(d, done); } catch (e: any) { toast(d, e.message, true); }
  };
  const remove = async () => {
    if (!(await confirm({ title: `Remove ${c.name}?`, body: "The class comes off School and its lists. Its folder and everything in it stay on disk.", yes: "Remove", danger: true }))) return;
    try { await del(`/os/api/school/courses/${c.id}`); showList("week"); await reloadSchool(); toast(d, `Removed ${c.name}`); } catch (e: any) { toast(d, e.message, true); }
  };
  const folder = c.folder && data.root.ws !== null ? { ws: data.root.ws, path: c.folder } : null;
  const [tint, setTint] = useState<HTMLElement | null>(null);
  return (
    <div className="page">
      <PageHead title={c.name} help={c.folder ? `Its folder: ${c.folder.split("/").join(" / ")}.` : undefined}
        chips={<IconButton label="Change this class's color" icon={<i className="sch-dot lg" style={{ background: c.color }} />} aria-haspopup="dialog" aria-expanded={!!tint} onClick={(e) => setTint(tint ? null : e.currentTarget)} />}
        sub={[c.hidden ? "Hidden: off the lists, no reminders" : "", openCount ? `${openCount} to do` : "Nothing to do", [c.grade, c.score !== null ? `${+c.score.toFixed(1)}%` : ""].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}
        actions={<>
          <Button icon={<Plus size={13} />} onClick={() => setNav({ form: "assignment", open: null })}>Assignment</Button>
          <Menu label="More for this class" align="end" items={[
            ...(c.url ? [{ label: "Open in Canvas", icon: <ExternalLink size={14} />, onClick: () => { window.open(c.url!, "_blank", "noopener,noreferrer"); } }] : []),
            ...(folder && has("files") ? [{ label: "Open its folder in Files", icon: <FolderOpen size={14} />, onClick: () => openFolder(d, s.files.open.School ?? [], folder) }] : []),
            { label: c.hidden ? "Show this class" : "Hide this class", note: c.hidden ? undefined : "Off the lists, no folders, no reminders", icon: <EyeOff size={14} />, onClick: () => void save({ hidden: !c.hidden }, c.hidden ? `${c.code || c.name} is back on your lists` : `${c.code || c.name} is hidden: off the lists, no folders, no reminders`) },
            ...(c.source === "manual" && !rows.length ? ["sep" as const, { label: "Remove", danger: true, icon: <Trash2 size={14} />, onClick: () => void remove() }] : []),
          ]} />
        </>} />
      {tint && <Popover anchor={tint} width="fit" focus label="The class's color" className="sch-tint" onClose={() => setTint(null)}><Swatches value={c.color} onPick={(color) => { void save({ color }); setTint(null); }} /></Popover>}
      {banner}
      {!rows.length && <Empty title="No Assignments Yet">{c.source === "manual" ? "Add the first one." : "They appear here after the next sync."}</Empty>}
      {[...groups.entries()].map(([label, items]) => (
        <section key={label} aria-label={label}>
          <Sec label={titleCase(label)} />
          <div className="panel">{items.map((a) => <AssignmentRow key={a.id} a={a} c={c} bucket={of.get(a.id) ?? "upcoming"} now={now} tz={tz} showClass={false} />)}</div>
        </section>
      ))}
    </div>
  );
}

const COLOR_NAMES = ["Blue", "Green", "Orange", "Pink", "Violet", "Teal", "Gold", "Red"]; // (COURSE_COLORS, in words)
function Swatches({ value, onPick }: { value: string; onPick: (color: string) => void }) {
  return (
    <span className="sch-swatches" role="group" aria-label="Color">
      {COURSE_COLORS.map((col, i) => <button key={col} type="button" className={`sch-swatch ${value === col ? "on" : ""}`} style={{ ["--sw" as any]: col }} title={COLOR_NAMES[i]} aria-label={COLOR_NAMES[i] ?? "Another colour"} aria-pressed={value === col} onClick={() => onPick(col)} />)}
    </span>
  );
}

// ── by hand ──────────────────────────────────────────────
function AddAssignment({ data }: { data: SchoolOverview }) {
  const { d } = useStore();
  const nav = useNav();
  const courses = data.courses.filter((c) => !c.hidden);
  const [courseId, setCourse] = useState(nav.course && courses.some((c) => c.id === nav.course) ? nav.course : courses[0]?.id ?? "");
  const [name, setName] = useState(""), [due, setDue] = useState(""), [points, setPoints] = useState(""), [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      const r = await post<{ assignment: Assignment }>("/os/api/school/assignments", { courseId, name, dueAt: due ? fromLocalInput(due, data.tz)?.toISOString() : null, points: points || null, instructions });
      await reloadSchool();
      toast(d, `Added ${r.assignment.name}`);
      openAssignment(r.assignment.id);
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  return (
    <div className="page">
      <PageHead back={<Button kind="ghost" size="sm" icon={<ArrowLeft size={13} />} onClick={() => setNav({ form: null })}>Back</Button>} title="Add an Assignment" help="For something that isn't in Canvas. It gets a folder like the rest, and you tick it off yourself." />
      {!courses.length ? <Empty title="Add a Class First" action={<Button kind="primary" onClick={() => setNav({ form: "course" })}>Add a class</Button>} /> : (
        <div className="panel panel-body sch-form">
          <Field label="Class">
            <select className="select" value={courseId} onChange={(e) => setCourse(e.target.value)}>{courses.map((c) => <option key={c.id} value={c.id}>{[c.code, c.name].filter(Boolean).join(" — ")}</option>)}</select></Field>
          <Field label="Name"><input className="input" value={name} maxLength={300} onChange={(e) => setName(e.target.value)} placeholder="Essay 2: first draft" autoFocus /></Field>
          <div className="sch-form-2">
            <Field label="Due"><input className="input" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
            <Field label="Points"><input className="input" inputMode="decimal" value={points} onChange={(e) => setPoints(e.target.value)} placeholder="Optional" /></Field>
          </div>
          <Field label="Instructions"><textarea className="textarea" rows={5} value={instructions} maxLength={20000} onChange={(e) => setInstructions(e.target.value)} placeholder="Optional" /></Field>
          <div className="sch-form-foot"><Button kind="ghost" onClick={() => setNav({ form: null })}>Cancel</Button><Button kind="primary" icon={<Plus size={13} />} disabled={busy || !name.trim() || !courseId} onClick={add}>Add assignment</Button></div>
        </div>
      )}
    </div>
  );
}
function AddCourse({ data }: { data: SchoolOverview }) {
  const { d } = useStore();
  const [name, setName] = useState(""), [code, setCode] = useState(""), [term, setTerm] = useState(data.courses[0]?.term ?? ""), [start, setStart] = useState("");
  const [color, setColor] = useState(COURSE_COLORS[data.courses.length % COURSE_COLORS.length]);
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try { const c = await post<Course>("/os/api/school/courses", { name, code, term, termStart: start, color }); await reloadSchool(); toast(d, `Added ${c.name}`); showCourse(c.id); }
    catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  return (
    <div className="page">
      <PageHead back={<Button kind="ghost" size="sm" icon={<ArrowLeft size={13} />} onClick={() => setNav({ form: null })}>Back</Button>} title="Add a Class"
        help={`For a class that isn't in Canvas. ${data.mode === "token" || data.mode === "feed" ? "Classes from Canvas appear by themselves." : `You can link Canvas later in Settings, ${OWNER}.`}`} />
      <div className="panel panel-body sch-form">
        <div className="sch-form-2">
          <Field label="Name"><input className="input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="Art History" autoFocus /></Field>
          <Field label="Code"><input className="input" value={code} maxLength={80} onChange={(e) => setCode(e.target.value)} placeholder="ARTH 200 (optional)" /></Field>
        </div>
        <div className="sch-form-2">
          <Field label="Term"><input className="input" value={term} maxLength={80} onChange={(e) => setTerm(e.target.value)} placeholder="Fall 2026" /></Field>
          <Field label="First day of term" hint="So its folders can say “Week 05”."><input className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        </div>
        <div className="field"><span className="label">Color</span><Swatches value={color} onPick={setColor} /></div>
        <div className="sch-form-foot"><Button kind="ghost" onClick={() => setNav({ form: null })}>Cancel</Button><Button kind="primary" icon={<Check size={13} />} disabled={busy || !name.trim()} onClick={add}>Add class</Button></div>
      </div>
    </div>
  );
}

// ── elsewhere in the OS ──────────────────────────────────
/** Command's "Due Soon" block (only while School is on, and only with something in it). */
export function SchoolDueSoon({ num: _ }: { num: string }) {
  const { d } = useStore();
  const { data } = useSchool();
  const { now, of } = useBuckets(data);
  if (!data) return null;
  const by = new Map(data.courses.map((c) => [c.id, c]));
  const soon = data.assignments.filter((a) => { const b = of.get(a.id); return b === "overdue" || b === "today" || b === "week" || (b === "upcoming" && a.dueAt && Date.parse(a.dueAt) - now < 7 * 86_400_000); })
    .sort((x, y) => (x.dueAt ?? "").localeCompare(y.dueAt ?? "")).slice(0, 6);
  if (!soon.length) return null;
  const go = (id?: string) => { if (id) openAssignment(id); else showList("week"); d({ type: "view", view: "school" }); };
  return (
    <>
      <Sec label={`Due Soon · ${soon.length}`} right={<Button kind="ghost" size="sm" onClick={() => go()}>School <ArrowRight size={12} /></Button>} />
      <div className="panel">
        {soon.map((a) => <AssignmentRow key={a.id} a={a} c={by.get(a.courseId)} bucket={of.get(a.id)!} now={now} tz={data.tz} onOpen={() => go(a.id)} />)}
      </div>
    </>
  );
}
