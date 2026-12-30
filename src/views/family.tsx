// Family: the Family Google calendar's month (Google Calendar's own layout), Bruce Works meetings as grey "busy" blocks,
// and the family agent's outing and date ideas as dashed chips. Click a day for everything on it, add or change your own
// events (anything that overlaps is flagged before it's saved), and Accept an idea: the OS checks it still fits, puts a
// personal-sounding hold on the Family calendar and has the agent plan it (steps, links, a checkout link you pay at).
// Everything comes from server/family.ts; the calendars are read and written through Mira's Google sign-in.
// A family sign-in (Kira, views/family-screen.tsx) gets this month without the owner's own controls: no adding or
// changing events, no other day, no Undo, no asking the agent again or its chat. Accept and Not this one stay, and each
// idea says who answered it.
// Not this one asks why (optional chips: too far, too much walking…). Once an accepted outing is over its card asks
// "How was it?" (Loved it / It was fine / Not again, then a line if you like), from either sign-in; the family agent
// reads the answers before it files more.
// Want to do (both sign-ins): things to fit in, an outing or something at home, with the last day it can happen. The
// family agent is asked at once to find free time and files ideas for it; each line says how that went.
// A family copy (Kira OS keeping the owner's month; config family.replica; server/family-copy.ts): the owner of that OS
// gets the family sign-in's controls, as the family member the owner's OS sends it to. An answer there is sent on (it
// shows as on its way until the owner's OS has taken it, or says why it didn't), and the month says when it came over
// and when it's catching up (no Accept until it has).
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, MessageSquare, Pencil, Plus, RefreshCw, RotateCcw, Undo2, Wallet, X } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { Agent, FAMILY, FAMILY_COPY, has, ME, OWNER, stock } from "../lib/instance";
import { isDemo } from "../lib/demo-mode";
import { api, ApiError, patch, post } from "../lib/api";
import { Button, Empty, EmptyLine, Field, FoldButton, IconButton, Menu, PageHead, Sec, Switch, Tabs } from "../components/ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import { SideTop } from "../components/SideSection";
import { Dialog, useConfirm } from "../components/Dialog";
import { partsIn, zoned } from "../lib/when";
import {
  addDays, busyOf, clock, dayLabel, dayOf, daysOf, freeDays, KIND_LABEL, looking, noteName, onDay, over, PASS_REASONS, planning as isPlanning, RATINGS, when,
  type CalEvent, type ComingUp, type CopyInfo, type Feedback, type FamilyNote, type Idea, type Month, type PassReason, type Rating, type Wish,
} from "../lib/family";
import { gridOf, reloadAllFamily, useFamily } from "../lib/family-data";
import { ADDON_CLIENTS } from "../../addons/client.ts";
import { ADDON_UIS } from "../../addons/ui.ts";
import type { AddonClient } from "../lib/addon";
import type { Shown } from "../lib/addon-ui";
import { KitchenMain } from "./kitchen";
import "./family.css";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const todayIn = (tz: string) => dayOf(Date.now(), tz);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Who's looking: the owner on their own OS; a family sign-in there (Kira, views/family-screen.tsx); or the owner of a
// family copy, who answers as the family member the owner's OS sends the copy to. The last two get the family's controls
// only (FAM). On a copy, "you" and the owner are the names that came with the month (Month.copy), set by sides().
const FAM = FAMILY || FAMILY_COPY;
let you: { name: string; role: string } = ME, owner = OWNER;
const sides = (data: Month | null | undefined) => {
  if (data?.copy?.person) { you = { name: data.copy.person, role: "family" }; owner = data.copy.owner || "the owner"; }
  if (data?.copy) kitchenCame = !!data.copy.kitchen;
};
// On a copy, Kitchen shows once the owner's OS has sent one with the month (server/kitchen-copy.ts); before that, and
// once it's off there, the copy has the month only.
let kitchenCame = false;
const kitchenOn = () => has("kitchen") && (!FAMILY_COPY || kitchenCame || isDemo()); // demo mode: the sample kitchen
/** On a copy: the answers about one idea or want-to-do line that haven't reached the owner's OS yet, and its last no. */
const onItsWay = (data: Month, id: string) => data.copy?.pending.filter((c) => c.idea === id || c.wish === id) ?? [];
const refusedFor = (data: Month, id: string) => data.copy?.refused.find((r) => r.idea === id || r.wish === id);

// which month the view is on and the day picked, kept while the app is open (the side panel moves them too)
let cursor: { y: number; m: number; day: string | null } | null = null;
const listeners = new Set<() => void>();
function setCursor(c: { y: number; m: number; day: string | null }) { cursor = c; listeners.forEach((f) => f()); }
function useCursor() {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force((n) => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  if (!cursor) { const n = new Date(); cursor = { y: n.getFullYear(), m: n.getMonth(), day: null }; }
  return cursor;
}
const goDay = (ymd: string) => { mode = "month"; const [y, m] = ymd.split("-").map(Number); setCursor({ y, m: m - 1, day: ymd }); };
// the add-ons' own tabs (addons/client.ts `familyTabs`, their pages in addons/ui.ts; none on main), each while its switch
// is on. A family sign-in gets none: what it may read is listed route by route (server/people.ts).
const ADDON_TABS = (ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => c.familyTabs ?? []);
const ADDON_PAGES = Object.assign({}, ...ADDON_UIS.map((u) => u.familyTabs ?? {})) as Record<string, Shown<{ tabs: ReactNode }>>;
const addonTabs = () => (FAMILY ? [] : ADDON_TABS.filter((t) => ADDON_PAGES[t.id] && has(t.feature as Parameters<typeof has>[0])));
// the month, Family → Kitchen (views/kitchen.tsx; only where Kitchen is on) or an add-on's tab, kept while the app is open
let mode = "month";
const setMode = (m: string) => { mode = m; listeners.forEach((f) => f()); };
/** Month | Kitchen and any add-on's tab, under the page's header (as Settings puts its tabs). */
function ModeSwitch() {
  const more = addonTabs();
  if (!kitchenOn() && !more.length) return null;
  return <Tabs className="fam-modes side-twin" label="Family" value={mode} onChange={setMode}
    items={[{ id: "month", label: "Month" }, ...(kitchenOn() ? [{ id: "kitchen", label: "Kitchen" }] : []), ...more.map((t) => ({ id: t.id, label: t.label }))]} />;
}
/** Who accepted or passed on an idea, for the screen: "you", the owner's name, or the family member's. One answered
 *  before answers were kept was the owner's (nobody else could). */
function answerer(i: Idea): string {
  return whoSaid(i.answer ?? { by: "owner", role: "owner" });
}
const whoSaid = (a: { by: string; role: string }) =>
  a.role === you.role && (a.by === you.name || a.role === "owner") ? "you" : a.role === "owner" ? owner : a.by.charAt(0).toUpperCase() + a.by.slice(1);
/** Accepted outings that are over in the last two weeks and nobody has said how they went yet. */
const toRate = (data: Month, today: string) =>
  data.ideas.filter((i) => over(i) && !i.feedback && dayOf(i.end, data.tz) >= addDays(today, -14)).sort((a, b) => b.start.localeCompare(a.start));

/** A grid cell's chips, in the order Google shows them: all-day first, then by time. */
type Chip = { key: string; kind: "fam" | "allday" | "free" | "work" | "idea" | "date" | "blocked" | "held"; text: string; title: string };
function chipsFor(day: string, data: Month): Chip[] {
  const tz = data.tz;
  const ideaById = new Map(data.ideas.map((i) => [i.id, i]));
  const out: (Chip & { at: number })[] = [];
  for (const e of data.events) {
    if (!daysOf(e, tz).includes(day)) continue;
    const at = e.allDay ? -1 : Date.parse(e.start);
    if (e.cal === "work") { out.push({ key: e.id, at, kind: "work", text: "Busy", title: `Work: busy${e.allDay ? "" : `, ${when(e, tz)}`}` }); continue; }
    const held = e.ours?.startsWith("idea:") ? ideaById.get(e.ours.slice(5)) : undefined;
    if (held) { out.push({ key: e.id, at, kind: "held", text: held.title, title: `${when(e, tz)} ${held.title} (on the calendar as "${e.title}")` }); continue; }
    out.push({ key: e.id, at, kind: !e.busy ? "free" : e.allDay ? "allday" : "fam", text: e.title, title: `${when(e, tz)} ${e.title}${e.busy ? "" : " (free)"}` });
  }
  for (const i of data.ideas) {
    if (dayOf(i.start, tz) !== day || i.status === "passed" || i.status === "accepted" || i.status === "planned") continue;
    const blocked = !!i.blocked?.length;
    out.push({ key: `idea-${i.id}`, at: Date.parse(i.start), kind: blocked ? "blocked" : i.kind === "date" ? "date" : "idea", text: i.title, title: blocked ? `${i.title}: no longer fits` : `${KIND_LABEL[i.kind]} idea: ${i.title}` });
  }
  return out.sort((a, b) => a.at - b.at);
}

// ── the side panel ──────────────────────────────────────
export function FamilySide() {
  const { s, d } = useStore();
  const c = useCursor();
  const g = gridOf(c.y, c.m);
  const { data } = useFamily(g.from, g.to);
  sides(data);
  const tz = data?.tz ?? "America/Los_Angeles";
  const today = todayIn(tz);
  const open = (data?.ideas ?? []).filter((i) => i.status === "idea" && !i.blocked?.length && dayOf(i.end, tz) >= today);
  const planned = (data?.ideas ?? []).filter((i) => (i.status === "accepted" || i.status === "planned") && !over(i) && dayOf(i.end, tz) >= today);
  const rate = data ? toRate(data, today) : [];
  const coming = (data?.comingUp ?? []).filter((x) => x.to >= today);
  const pick = (ymd: string) => { goDay(ymd); d({ type: "view", view: "family" }); };
  const agent = data?.agent.name ?? stock("Otto", Agent);
  const { copies, busy, sync } = useCopies(!FAM);
  const bad = copies.filter((x) => x.lastError);
  const ahead = [
    ...planned.map((i) => ({ id: i.id, title: i.title, from: dayOf(i.start, tz), ymd: dayOf(i.start, tz), more: false })),
    ...coming.map((x) => ({ id: x.id, title: x.title, from: x.from, ymd: x.from < today ? today : x.from, more: x.from !== x.to })),
  ].sort((a, b) => a.from.localeCompare(b.from));
  const Row = ({ ymd, children }: { ymd: string; children: ReactNode }) => (
    <button className={`row ${c.day === ymd && mode === "month" && s.view === "family" ? "selected" : ""}`} onClick={() => pick(ymd)}>{children}</button>
  );
  return (
    <>
      <SideTop help={FAMILY_COPY
        ? `A copy of ${owner}'s Family month, sent over from ${owner}'s OS. Work meetings show as busy. Your answers go back to ${owner}'s OS, which checks both calendars before anything goes on.`
        : `The Family and work calendars together. Work meetings show as busy. ${agent} only suggests days with nothing on either calendar, with time to get ready and drive.`}>
        {copies.length > 0 && <Menu label="More for Family" align="end" items={[{
          label: busy ? "Syncing…" : `Sync with ${copies.map((x) => `${cap(x.person)}'s OS`).join(" and ")} now`, icon: <RefreshCw size={14} />, disabled: busy, onClick: () => void sync(),
          note: copies.map((x) => `${cap(x.person)}'s OS: ${x.lastError ? (x.behind ? "not in step" : "not reached") : "in step"}, ${x.lastOk ? agoWords(x.lastOk) : "never synced"}`).join(". "),
        }]} />}
      </SideTop>
      <Row ymd={today}><span className="ellipsis">Today</span><span className="count">{dayLabel(today)}</span></Row>
      {kitchenOn() && <button className={`row ${mode === "kitchen" && s.view === "family" ? "selected" : ""}`} onClick={() => { setMode("kitchen"); d({ type: "view", view: "family" }); }}><span>Kitchen</span></button>}
      {addonTabs().map((t) => <button key={t.id} className={`row ${mode === t.id && s.view === "family" ? "selected" : ""}`} onClick={() => { setMode(t.id); d({ type: "view", view: "family" }); }}><span>{t.label}</span></button>)}
      {bad.map((x) => <div key={x.person} className="row fam-copy-row" title={x.lastError ?? ""}><span className="ellipsis">{cap(x.person)}'s OS is {x.behind ? "not in step" : "not reached"}</span></div>)}
      {open.length > 0 && <div className="side-section"><span className="label">{agent}'s Ideas</span></div>}
      {open.map((i) => (
        <Row key={i.id} ymd={dayOf(i.start, tz)}><span className="ellipsis">{i.title}</span><span className="count">{dayLabel(dayOf(i.start, tz))}</span></Row>
      ))}
      {rate.length > 0 && <div className="side-section"><span className="label">How Was It?</span></div>}
      {rate.map((i) => (
        <Row key={i.id} ymd={dayOf(i.start, tz)}><span className="ellipsis">{i.title}</span><span className="count">{dayLabel(dayOf(i.start, tz))}</span></Row>
      ))}
      {ahead.length > 0 && <div className="side-section"><span className="label">Coming Up</span></div>}
      {ahead.map((x) => (
        <Row key={x.id} ymd={x.ymd}><span className="ellipsis">{x.title}</span><span className="count">{x.more ? `from ${dayLabel(x.from)}` : dayLabel(x.from)}</span></Row>
      ))}
    </>
  );
}

// ── the month ───────────────────────────────────────────
export function FamilyMain() {
  const { s } = useStore();
  const c = useCursor();
  const g = gridOf(c.y, c.m);
  const { data, error, loading, reload } = useFamily(g.from, g.to);
  sides(data);
  const tz = data?.tz ?? "America/Los_Angeles";
  const today = todayIn(tz);
  const day = c.day ?? (today >= g.from && today < g.to && Number(today.slice(5, 7)) === c.m + 1 ? today : `${c.y}-${String(c.m + 1).padStart(2, "0")}-01`);
  const [adding, setAdding] = useState<string | null>(null); // the day the add form is open on

  // a notification or the clock calendar points here: a day, or an idea (its day)
  useEffect(() => {
    const f = s.familyFocus;
    if (!f) return;
    if (f.id === "kitchen") return setMode(kitchenOn() ? "kitchen" : "month");
    if (ADDON_TABS.some((t) => t.id === f.id)) return setMode(addonTabs().some((t) => t.id === f.id) ? f.id : "month");
    if (YMD.test(f.id)) return goDay(f.id);
    const i = data?.ideas.find((x) => x.id === f.id);
    if (i) goDay(dayOf(i.start, tz));
  }, [s.familyFocus?.nonce, !!data]);

  // an idea picked from the strip above (a family sign-in): its day's card, once the month it's in has been read
  useEffect(() => {
    if (!toPanel || !data) return;
    toPanel = false;
    requestAnimationFrame(() => document.querySelector(".fam-panel")?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, [data, c.day]);

  const cells = useMemo(() => Array.from({ length: 42 }, (_, i) => addDays(g.from, i)), [g.from]);
  const byDay = useMemo(() => new Map(data ? cells.map((k) => [k, chipsFor(k, data)]) : []), [data, cells]);
  const monthName = new Date(c.y, c.m, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const shift = (n: number) => { const x = new Date(c.y, c.m + n, 1); setCursor({ y: x.getFullYear(), m: x.getMonth(), day: null }); };

  if (mode === "kitchen" && kitchenOn()) {
    return (
      <div className="page wide fam">
        <PageHead title="Kitchen" help="Tonight's dinner, the week, the shopping list and what's in the house. The first plan for a week comes from the dishes you make; anything a person sets stays set." />
        <ModeSwitch />
        <KitchenMain />
      </div>
    );
  }
  const Page = addonTabs().some((t) => t.id === mode) ? ADDON_PAGES[mode] : null;
  if (Page) return <div className="page wide fam"><Page tabs={<ModeSwitch />} /></div>;
  if (error && !data) return (
    <div className="page wide fam">
      <PageHead title="Family" />
      <ModeSwitch />
      <Empty title="Calendar Not Read" action={<Button onClick={() => reload(true)}>Try again</Button>}>The Family calendar couldn't be read just now.</Empty>
    </div>
  );
  return (
    <div className="page wide fam">
      <PageHead title={monthName}
        help={`Family events show by name and work only as busy. ${data?.agent.name ?? stock("Otto", Agent)}'s ideas have an open dot: nothing is booked until you accept one. A filled dot is an outing you accepted.`}
        actions={<div className="fam-tools">
          <IconButton label="Previous month" onClick={() => shift(-1)} icon={<ChevronLeft size={16} />} />
          <Button onClick={() => goDay(today)}>Today</Button>
          <IconButton label="Next month" onClick={() => shift(1)} icon={<ChevronRight size={16} />} />
          {!FAM && <Button onClick={() => setAdding(day)} icon={<Plus size={14} />}>Add</Button>}
          <Menu label="More for this month" align="end" items={[{ label: loading ? "Reading the calendars…" : FAMILY_COPY ? "Look again" : "Read the calendars again", icon: <RefreshCw size={14} />, disabled: loading, onClick: () => void reload(true) }]} />
        </div>} />
      <ModeSwitch />
      {data?.copy && <CopyBanner c={data.copy} />}
      {data?.errors.map((e) => <div key={e} className="banner alert fam-banner">{e} What's shown may be missing events, and nothing new can be checked until it reads again.</div>)}
      {FAM && data && <IdeaStrip data={data} today={today} />}
      <div className="fam-grid">
        <div className="panel fam-month" role="grid" aria-label={monthName}>
          {DOW.map((w) => <div key={w} className="fam-dow" role="columnheader">{w}</div>)}
          {cells.map((k) => {
            const chips = byDay.get(k) ?? [];
            const out = Number(k.slice(5, 7)) !== c.m + 1;
            return (
              <button key={k} role="gridcell" className={`fam-cell ${k === day ? "on" : ""} ${out ? "out" : ""} ${k === today ? "today" : ""} ${k < today ? "past" : ""}`} aria-pressed={k === day} aria-label={dayLabel(k, true)} onClick={() => { goDay(k); setAdding(null); }}>
                <span className="fam-n">{Number(k.slice(8))}</span>
                {chips.slice(0, 3).map((x) => <span key={x.key} className={`fam-ev k-${x.kind}`} title={x.title}>{x.text}</span>)}
                {chips.length > 3 && <span className="fam-more">+{chips.length - 3} more</span>}
              </button>
            );
          })}
          {loading && <div className="fam-loading">Reading the calendars…</div>}
        </div>
        <aside className="fam-panel" aria-live="polite">
          {data ? <DayPanel day={day} data={data} until={g.to} /> : <div className="muted">{error ? "The calendar couldn't be read just now." : "Reading the calendars…"}</div>}
        </aside>
      </div>
      {data && <WantToDo data={data} today={today} />}
      {data && <ComingUpStrip items={data.comingUp.filter((x) => x.to >= g.from && x.from < g.to)} onPick={goDay} />}
      {data && <Notes data={data} />}
      {adding && !FAM && <EventForm key={adding} day={adding} tz={tz} onDone={() => setAdding(null)} />}
    </div>
  );
}

// A family sign-in has no side panel (and a family copy's OS may not show it, on a phone): the agent's ideas still to
// answer, and the ones planned, sit above the month.
// Picking one opens its day. Where the day sits under the month (a phone, a narrow window), the page scrolls down to
// it once that month has been read (FamilyMain), so the idea's card is what's on screen.
let toPanel = false;
function IdeaStrip({ data, today }: { data: Month; today: string }) {
  const tz = data.tz;
  const open = data.ideas.filter((i) => i.status === "idea" && !i.blocked?.length && dayOf(i.end, tz) >= today);
  const planned = data.ideas.filter((i) => (i.status === "accepted" || i.status === "planned") && !over(i) && dayOf(i.end, tz) >= today);
  const rate = toRate(data, today);
  const pick = (i: Idea) => { toPanel = matchMedia("(max-width: 1100px)").matches; goDay(dayOf(i.start, tz)); };
  const row = (label: string, list: Idea[]) => (
    <div className="side-twin">
      <Sec label={label} />
      <div className="panel">
        {list.map((i) => (
          <button key={i.id} className="list-row" onClick={() => pick(i)}>
            <span className="list-row-main"><span className="list-row-title">{i.title}</span></span>
            <span className="fam-when">{dayLabel(dayOf(i.start, tz))}, {clock(i.start, tz)}</span>
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <>
      {open.length > 0 && row(`${data.agent.name}'s Ideas`, open)}
      {rate.length > 0 && row("How Was It?", rate)}
      {planned.length > 0 && row("Accepted", planned)}
    </>
  );
}

// ── notes between the two people's agents (AGENTS.md §6t): to read, nothing to press ──
// Each person asks their own agent to pass something on; the other's relay texts it to them. Both see them here, with
// whether it's been texted yet. The words are shown as words (never as a link or markup).
function Notes({ data }: { data: Month }) {
  const notes: FamilyNote[] = data.notes ?? [];
  const sending = data.copy?.pending.filter((c) => c.kind === "note" && c.text) ?? [];
  const refused = data.copy?.refused.filter((r) => r.kind === "note") ?? [];
  if (!notes.length && !sending.length && !refused.length) return null;
  const me = FAM ? you.name : noteName(OWNER);
  const name = (n: string) => (n === me ? "You" : cap(n));
  const tz = data.tz;
  const whenOf = (at: string) => `${dayLabel(dayOf(at, tz))} ${clock(at, tz)}`;
  return (
    <section aria-label="Notes">
      <Sec label="Notes" help="What you and your family ask your agents to pass on. Each one is texted to the other person." />
      <div className="panel">
        {[...notes].reverse().map((n) => (
          <div key={n.id} className="list-row">
            <div className="list-row-main">
              <span className="fam-words">{n.text}</span>
              <span className="list-row-meta">{name(n.from)} to {n.for === me ? "you" : cap(n.for)}, by {cap(n.agent)}</span>
            </div>
            <span className="fam-when" title={n.delivered ? `Texted ${whenOf(n.delivered)}` : undefined}>{n.delivered ? whenOf(n.at) : "Not texted yet"}</span>
          </div>
        ))}
        {sending.map((c) => (
          <div key={c.id} className="list-row">
            <div className="list-row-main"><span className="fam-words">{c.text}</span><span className="list-row-meta">On its way to {owner}'s OS</span></div>
            <RefreshCw size={14} className="spin dim" />
          </div>
        ))}
        {refused.map((r) => <div key={r.id} className="list-row fam-err">{owner}'s OS didn't take a note: {r.why}</div>)}
      </div>
    </section>
  );
}

// ── want to do ─────────────────────────────────────────
const cap = (n: string) => n.charAt(0).toUpperCase() + n.slice(1);
function WantToDo({ data, today }: { data: Month; today: string }) {
  const [adding, setAdding] = useState(false);
  const name = data.agent.name;
  // on a copy: what was added here and hasn't reached the owner's OS yet, and what it said no to
  const sending = data.copy?.pending.filter((c) => c.kind === "wish" && c.add) ?? [];
  const notAdded = data.copy?.refused.filter((r) => r.kind === "wish") ?? [];
  return (
    <section aria-label="Want to do">
      <Sec label="Want to Do" help={`Something you want to fit in, and the last day it can happen. ${name} finds free time and puts ideas on the month.`}
        right={<Button size="sm" onClick={() => setAdding(true)}>Add</Button>} />
      {adding && <WishForm name={name} today={today} onDone={() => setAdding(false)} />}
      <div className="panel">
        {!data.wishes.length && !sending.length && <EmptyLine>An outing or something at home you want to fit in. {name} finds the time.</EmptyLine>}
        {data.wishes.map((w) => <WishRow key={w.id} w={w} data={data} />)}
        {sending.map((c) => (
          <div key={c.id} className="list-row">
            <div className="list-row-main"><span className="list-row-title">{c.add!.title}</span><span className="list-row-meta">On its way to {owner}'s OS; then {name} looks for time</span></div>
            <RefreshCw size={14} className="spin dim" />
          </div>
        ))}
        {notAdded.map((r) => <div key={r.id} className="list-row fam-err">{owner}'s OS didn't add “{r.title ?? "that"}”: {r.why}</div>)}
      </div>
    </section>
  );
}

function WishRow({ w, data }: { w: Wish; data: Month }) {
  const { d } = useStore();
  const confirm = useConfirm();
  const tz = data.tz, name = data.agent.name;
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const ideas = data.ideas.filter((i) => i.wish === w.id && i.status !== "passed").sort((a, b) => a.start.localeCompare(b.start));
  const held = ideas.find((i) => i.status === "accepted" || i.status === "planned");
  const searching = looking(w);
  const dropping = onItsWay(data, w.id).some((c) => c.kind === "drop");
  const no = refusedFor(data, w.id);
  const mineToDrop = !FAM || (w.added.role === you.role && w.added.by === you.name);
  const addedBy = w.added.role === you.role && (w.added.by === you.name || w.added.role === "owner") ? null : w.added.role === "owner" ? owner : cap(w.added.by);
  const at = (i: Idea) => `${dayLabel(dayOf(i.start, tz))} ${clock(i.start, tz)}`;
  // one short word at the right; a "couldn't" is a line of its own
  const status = searching ? "Looking for time…"
    : held ? at(held)
      : ideas.length ? (ideas.length === 1 ? `Idea: ${at(ideas[0])}` : `${ideas.length} ideas`)
        : "";
  const trouble = searching || held || ideas.length ? ""
        : w.agent?.error && !FAM ? `${name} couldn't look: ${w.agent.error}`
          : w.agent?.finishedAt ? `${name} found no free time${w.by ? " before then" : ""}.` : "";
  const see = () => { const i = held ?? ideas[0]; if (!i) return; toPanel = matchMedia("(max-width: 1100px)").matches; goDay(dayOf(i.start, tz)); };
  const act = async (path: string, done: string) => {
    setBusy(true);
    try { await post(`/os/api/family/wishes/${w.id}/${path}`, {}); toast(d, FAMILY_COPY ? `Sent to ${owner}'s OS` : done); await reloadAllFamily(); }
    catch (e) { toast(d, errText(e), true); }
    finally { setBusy(false); }
  };
  const drop = async () => { if (await confirm({ title: `Take “${w.title}” off the list?`, body: `${name} stops looking for time for it. Ideas already on the month stay.`, yes: "Take it off", danger: true })) void act("drop", "Taken off the list"); };
  const items: MenuItem[] = [
    ...(ideas.length > 0 ? [{ label: "See it on the month", onClick: see }] : []),
    ...(!FAM && !ideas.length && !searching && w.agent?.reply ? [{ label: open ? `Hide what ${name} said` : `What ${name} said`, icon: <MessageSquare size={14} />, onClick: () => setOpen(!open) }] : []),
    ...(!FAM && !searching && !held ? [{ label: "Look for time again", icon: <RotateCcw size={14} />, disabled: busy, onClick: () => void act("ask", `Asked ${name} to look again`) }] : []),
    ...(mineToDrop && !dropping ? [{ label: "Take it off the list", icon: <X size={14} />, danger: true, disabled: busy, onClick: () => void drop() }] : []),
  ];
  return (
    <div className="list-row fam-want" onContextMenu={items.length ? (e) => openMenu(e, items) : undefined}>
      <div className="list-row-main">
        {ideas.length ? <button className="fam-open" onClick={see}>{w.title}</button> : <span className="list-row-title">{w.title}</span>}
        <span className="list-row-meta">{[w.where === "Home" ? "At home" : w.where, w.by ? `by ${dayLabel(w.by)}` : "", addedBy ? `added by ${addedBy}` : ""].filter(Boolean).join(" · ")}</span>
        {trouble && <span className={w.agent?.error ? "fam-err" : "list-row-meta"}>{trouble}</span>}
        {dropping && <span className="list-row-meta">Coming off the list: on its way to {owner}'s OS</span>}
        {no && !dropping && <span className="fam-err">{owner}'s OS didn't take it off: {no.why}</span>}
        {open && !FAM && w.agent?.reply && !ideas.length && <div className="fam-reply-text">{w.agent.reply}</div>}
      </div>
      {status && <span className="fam-when">{status}</span>}
      {items.length > 0 && <div className="row-acts"><Menu label={`More for ${w.title}`} size="sm" kind="ghost" align="end" items={items} /></div>}
    </div>
  );
}

function WishForm({ name, today, onDone }: { name: string; today: string; onDone: () => void }) {
  const { d } = useStore();
  const [title, setTitle] = useState("");
  const [home, setHome] = useState(false);
  const [where, setWhere] = useState("");
  const [by, setBy] = useState("");
  const [kind, setKind] = useState<"" | "family" | "date">("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setErr(null);
    if (!title.trim()) return setErr("Say what you want to do.");
    setBusy(true);
    try {
      await post("/os/api/family/wishes", { title, home, where: home ? "" : where, by: by || null, kind: kind || null, note });
      toast(d, FAMILY_COPY ? `Added. It goes to ${owner}'s OS, and ${name} looks for time.` : `Added. ${name} is looking for time.`);
      await reloadAllFamily();
      onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog title="Something You Want to Do" onClose={onDone} busy={busy} footer={<>
      <Button kind="ghost" onClick={onDone}>Cancel</Button>
      <Button kind="primary" disabled={busy} onClick={() => void save()}>{busy ? "Adding…" : `Add · ${name} finds the time`}</Button>
    </>}>
      <form className="fam-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="What is it?"><input className="input" placeholder="Pumpkin carving, the haunted house…" value={title} data-autofocus onChange={(e) => setTitle(e.target.value)} /></Field>
        <label className="fam-check"><Switch checked={home} onChange={setHome} label="At home" /> At home</label>
        {!home && <Field label="Where (optional)"><input className="input" value={where} onChange={(e) => setWhere(e.target.value)} /></Field>}
        <div className="fam-form-row two">
          <Field label="Last day it can happen"><input className="input" type="date" min={today} value={by} onChange={(e) => setBy(e.target.value)} /></Field>
          <Field label="Who's going">
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value as "" | "family" | "date")}>
              <option value="">{name} picks</option><option value="family">Everyone</option><option value="date">A date</option>
            </select>
          </Field>
        </div>
        <Field label="Anything else (optional)"><textarea className="textarea" rows={2} placeholder="How long, when it fits best (4–5 hours, on a day off)" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {err && <div className="fam-err" role="alert">{err}</div>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function ComingUpStrip({ items, onPick }: { items: ComingUp[]; onPick: (ymd: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="side-twin">
      <Sec label="Coming Up" />
      <div className="panel">
        {items.map((x) => (
          <button key={x.id} className="list-row" onClick={() => onPick(x.from)} title={x.note || undefined}>
            <span className="list-row-main"><span className="list-row-title">{x.title}</span>{x.price && <span className="list-row-meta">{x.price}</span>}</span>
            <span className="fam-when">{x.from === x.to ? dayLabel(x.from) : `${dayLabel(x.from)} – ${dayLabel(x.to)}`}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ── one day ────────────────────────────────────────────
function DayPanel({ day, data, until }: { day: string; data: Month; until: string }) {
  const tz = data.tz;
  const [editing, setEditing] = useState<CalEvent | null>(null);
  useEffect(() => setEditing(null), [day]);
  const events = data.events.filter((e) => daysOf(e, tz).includes(day)).sort((a, b) => (a.allDay ? -1 : Date.parse(a.start)) - (b.allDay ? -1 : Date.parse(b.start)));
  const ideas = data.ideas.filter((i) => dayOf(i.start, tz) === day);
  const coming = data.comingUp.filter((x) => x.from <= day && x.to >= day);
  // an accepted outing has a card of its own under the list, so it isn't a row too: its event's Edit is in the card's menu
  const eventOf = (i: Idea) => events.find((e) => e.ours === `idea:${i.id}`);
  const carded = new Set(ideas.filter((i) => i.status === "accepted" || i.status === "planned").map((i) => eventOf(i)?.id).filter(Boolean));
  const listed = events.filter((e) => !carded.has(e.id));
  return (
    <>
      <Sec label={dayLabel(day, true)} />
      {(listed.length > 0 || coming.length > 0 || !carded.size) && <div className="panel">
        {coming.map((x) => <ComingUpNote key={x.id} x={x} />)}
        {listed.map((e) => <EventRow key={e.id} e={e} tz={tz} onEdit={() => setEditing(e)} />)}
        {!listed.length && !coming.length && <EmptyLine>Nothing on the calendar.</EmptyLine>}
      </div>}
      {editing && <EventForm key={editing.id} day={day} tz={tz} was={editing} onDone={() => setEditing(null)} />}
      {ideas.filter((i) => i.status !== "passed").map((i) => <IdeaCard key={i.id} idea={i} data={data} until={until} event={eventOf(i)} onEdit={setEditing} />)}
      {ideas.filter((i) => i.status === "passed").map((i) => <PassedIdea key={i.id} idea={i} data={data} />)}
    </>
  );
}

const Links = ({ links }: { links: { label: string; url: string }[] }) => links.length > 0
  ? <div className="fam-links">{links.map((l) => <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener">{l.label} <ArrowUpRight size={12} /></a>)}</div> : null;

function ComingUpNote({ x }: { x: ComingUp }) {
  return (
    <div className="list-row">
      <div className="list-row-main">
        <span className="list-row-title">{x.title}</span>
        <span className="list-row-meta">{[x.from === x.to ? "" : `${dayLabel(x.from)} – ${dayLabel(x.to)}`, x.where, x.price].filter(Boolean).join(" · ")}</span>
        {x.note && <span className="list-row-meta">{x.note}</span>}
        <Links links={x.links} />
      </div>
    </div>
  );
}

/** What can be done with an event on the calendar: change it here (your own ones), or open it in Google Calendar. */
const eventItems = (e: CalEvent, onEdit: () => void): MenuItem[] => [
  ...(!e.mirror && !FAM ? [{ label: "Edit", icon: <Pencil size={14} />, onClick: onEdit }] : []),
  ...(e.link ? [{ label: "Open in Google Calendar", icon: <ArrowUpRight size={14} />, onClick: () => void window.open(e.link!, "_blank", "noopener,noreferrer") }] : []),
];
function EventRow({ e, tz, onEdit }: { e: CalEvent; tz: string; onEdit: () => void }) {
  if (e.cal === "work") return <div className="list-row"><div className="list-row-main"><span className="muted">Busy with work</span></div><span className="fam-when">{when(e, tz)}</span></div>;
  const items = eventItems(e, onEdit);
  const meta = [e.location, !e.busy ? "shows as free" : "", e.mirror ? "from work" : ""].filter(Boolean).join(" · ");
  return (
    <div className="list-row" onContextMenu={items.length ? (ev) => openMenu(ev, items) : undefined}>
      <div className="list-row-main">
        {!e.mirror && !FAM ? <button className="fam-open" onClick={onEdit}>{e.title}</button> : <span className="list-row-title">{e.title}</span>}
        {meta && <span className="list-row-meta">{meta}</span>}
      </div>
      <span className="fam-when">{when(e, tz)}</span>
      {items.length > 0 && <div className="row-acts"><Menu label={`More for ${e.title}`} size="sm" kind="ghost" align="end" items={items} /></div>}
    </div>
  );
}

// ── adding and changing your own events: anything that overlaps is flagged first ──
const hm = (iso: string, tz: string) => { const p = partsIn(new Date(iso), tz); return `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`; };
function EventForm({ day, tz, was, onDone }: { day: string; tz: string; was?: CalEvent; onDone: () => void }) {
  const { d } = useStore();
  const [title, setTitle] = useState(was?.title ?? "");
  const [allDay, setAllDay] = useState(was?.allDay ?? false);
  const [date, setDate] = useState(was ? (was.allDay ? was.start : dayOf(was.start, tz)) : day);
  const [lastDay, setLastDay] = useState(was?.allDay ? addDays(was.end, -1) : "");
  const [start, setStart] = useState(was && !was.allDay ? hm(was.start, tz) : "10:00");
  const [end, setEnd] = useState(was && !was.allDay ? hm(was.end, tz) : "11:00");
  const [location, setLocation] = useState(was?.location ?? "");
  const [notes, setNotes] = useState(was?.notes ?? "");
  const [clashes, setClashes] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const at = (ymd: string, t: string) => { const [y, m, d] = ymd.split("-").map(Number); const [h, mi] = t.split(":").map(Number); return zoned(y, m, d, h, mi, tz).toISOString(); };
  const save = async (force = false) => {
    setErr(null);
    if (!title.trim()) return setErr("Give it a name.");
    let body: Record<string, unknown> = { title, allDay, location, notes, force };
    if (allDay) body = { ...body, date, endDate: lastDay && lastDay >= date ? lastDay : date };
    else {
      const s = at(date, start); let e = at(date, end);
      if (Date.parse(e) <= Date.parse(s)) e = at(addDays(date, 1), end); // ends after midnight
      body = { ...body, start: s, end: e };
    }
    setBusy(true);
    try {
      if (was) await patch(`/os/api/family/events/${encodeURIComponent(was.id)}`, body);
      else await post("/os/api/family/events", body);
      toast(d, was ? "Saved to the Family calendar" : "Added to the Family calendar");
      await reloadAllFamily();
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.data?.needsForce) setClashes(e.data.clashes ?? []);
      else setErr(errText(e));
    } finally { setBusy(false); }
  };
  return (
    <Dialog title={was ? "Change This Event" : "New Event"} onClose={onDone} busy={busy} footer={clashes ? <>
      <Button kind="ghost" onClick={() => setClashes(null)}>Change the time</Button>
      <Button kind="primary" disabled={busy} onClick={() => save(true)}>{was ? "Save anyway" : "Add anyway"}</Button>
    </> : <>
      <Button kind="ghost" onClick={onDone}>Cancel</Button>
      <Button kind="primary" disabled={busy} onClick={() => void save(false)}>{busy ? "Checking…" : was ? "Save" : "Add"}</Button>
    </>}>
      <form className="fam-form" onSubmit={(e) => { e.preventDefault(); if (!clashes) void save(false); }}>
        <Field label="What is it?"><input className="input" value={title} data-autofocus onChange={(e) => { setTitle(e.target.value); setClashes(null); }} /></Field>
        <label className="fam-check"><Switch checked={allDay} onChange={(on) => { setAllDay(on); setClashes(null); }} label="All day" /> All day</label>
        <div className={`fam-form-row ${allDay ? "two" : ""}`}>
          <Field label={allDay ? "First day" : "Day"}><input className="input" type="date" value={date} onChange={(e) => { setDate(e.target.value); setClashes(null); }} /></Field>
          {allDay
            ? <Field label="Last day (optional)"><input className="input" type="date" value={lastDay} min={date} onChange={(e) => { setLastDay(e.target.value); setClashes(null); }} /></Field>
            : <>
              <Field label="Starts"><input className="input" type="time" value={start} onChange={(e) => { setStart(e.target.value); setClashes(null); }} /></Field>
              <Field label="Ends"><input className="input" type="time" value={end} onChange={(e) => { setEnd(e.target.value); setClashes(null); }} /></Field>
            </>}
        </div>
        <Field label="Where (optional)"><input className="input" value={location} onChange={(e) => setLocation(e.target.value)} /></Field>
        <Field label="Notes (optional)"><textarea className="textarea" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        {clashes && <div className="banner alert fam-clash" role="alert"><div><b>That overlaps:</b><ul>{clashes.map((c) => <li key={c}>{c}</li>)}</ul></div></div>}
        {err && <div className="fam-err" role="alert">{err}</div>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

// ── the agent's ideas ──────────────────────────────────
function Facts({ idea, tz }: { idea: Idea; tz: string }) {
  const f: [string, string][] = [
    [idea.where === "Home" ? "When" : "Leave and back", `${clock(idea.start, tz)} – ${clock(idea.end, tz)}`],
    ["Price", idea.price], [idea.kind === "date" ? "Total, the two of you" : "Total, all of you", idea.total],
    ["Drive", idea.drive], ["Weather", idea.weather],
  ];
  return <dl className="fam-facts">{f.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

function IdeaCard({ idea, data, until, event, onEdit }: { idea: Idea; data: Month; until: string; event?: CalEvent; onEdit: (e: CalEvent) => void }) {
  const { d } = useStore();
  const confirm = useConfirm();
  const tz = data.tz, name = data.agent.name;
  const busyNow = useMemo(() => busyOf(data.events, tz), [data.events, tz]);
  const [busy, setBusy] = useState(false);
  const [clashes, setClashes] = useState<string[] | null>(null);
  const [more, setMore] = useState(false);
  const act = async (path: string, body: unknown = {}, done?: string) => {
    setBusy(true); setClashes(null);
    try { await post(`/os/api/family/ideas/${idea.id}/${path}`, body); if (done) toast(d, FAMILY_COPY ? (path === "accept" ? `Sent. ${owner}'s OS checks both calendars and puts it on.` : `Sent to ${owner}'s OS`) : done); await reloadAllFamily(); }
    catch (e) { if (e instanceof ApiError && e.status === 409 && e.data?.clashes) setClashes(e.data.clashes); else toast(d, errText(e), true); }
    finally { setBusy(false); }
  };
  const openChat = () => idea.agent?.session && d({ type: "link", url: `/?crew=chat&profile=${encodeURIComponent(idea.agent.profile)}&session=${encodeURIComponent(idea.agent.session)}` });
  const kind = KIND_LABEL[idea.kind];
  const blocked = idea.status === "idea" && !!idea.blocked?.length;
  const isPast = Date.parse(idea.start) < Date.now();
  const planning = isPlanning(idea);
  const said = answerer(idea);
  // on a copy: an answer on its way to the owner's OS, or the last one it said no to
  const sending = onItsWay(data, idea.id);
  const no = refusedFor(data, idea.id);

  if (idea.status === "accepted" || idea.status === "planned") {
    const p = idea.plan;
    return (
      <div className="panel panel-body fam-idea">
        <div>
          <Sec level={3} label={idea.title} />
          <div className="muted fam-small">{[event ? `On the Family calendar as “${event.title}”` : idea.hold?.linked ? "On the calendar" : "On the Family calendar", `leave ${clock(idea.start, tz)}`, idea.where, said !== "you" && !idea.hold?.linked ? `accepted by ${said}` : ""].filter(Boolean).join(" · ")}</div>
        </div>
        {sending.some((c) => c.kind === "feedback")
          ? <div className="fam-planning"><RefreshCw size={13} className="spin" /> How it was: your answer is on its way to {owner}'s OS.</div>
          : over(idea) && <HowWasIt idea={idea} name={name} />}
        {planning && <div className="fam-planning"><RefreshCw size={13} className="spin" /> {name} is planning it. This usually takes a few minutes{FAM ? "." : "; you'll get a notification."}</div>}
        {p && (
          <>
            <ol className="fam-steps">{p.steps.map((s, n) => <li key={n}>{s}</li>)}</ol>
            {p.note && <div className="fam-note">{p.note}</div>}
            <Links links={p.links} />
          </>
        )}
        {FAM ? (!p && !planning && <div className="muted fam-small">The plan isn't in yet. {FAMILY_COPY ? "It shows here" : `${owner} sees it`} as soon as {name} sends it.</div>) : (
          <>
            {!p && !planning && idea.agent && !idea.agent.finishedAt && <div className="fam-err">{name} stopped before the plan was finished (the OS may have restarted). Ask again.</div>}
            {!p && idea.agent?.finishedAt && !idea.agent.error && <div className="fam-reply-text">{idea.agent.reply || `${name} sent no steps.`}</div>}
            {idea.agent?.error && <div className="fam-err">{name} couldn't plan it: {idea.agent.error}</div>}
            {clashes && <ClashList clashes={clashes} />}
          </>
        )}
        <div className="fam-row-btns">
          {p?.checkout && <a className="btn primary" href={p.checkout.url} target="_blank" rel="noreferrer noopener"><Wallet size={14} /> {p.checkout.label} <ArrowUpRight size={12} /></a>}
          {!FAM && !planning && !isPast && (!p || idea.agent?.error) && <Button disabled={busy} onClick={() => act("ask", {}, `Asked ${name} again`)} icon={<RotateCcw size={14} />}>Ask {name} again</Button>}
          {(event?.link || (!FAM && (idea.agent?.session || !isPast || event))) && <Menu label={`More for ${idea.title}`} items={[
            ...(event ? eventItems(event, () => onEdit(event)) : []),
            ...(!FAM && idea.agent?.session ? [{ label: `Chat with ${name}`, icon: <MessageSquare size={14} />, onClick: openChat }] : []),
            ...(!FAM && !isPast ? [{ label: "Call it off", icon: <Undo2 size={14} />, danger: true, disabled: busy, onClick: async () => {
              const linked = !!idea.hold?.linked;
              const ok = await confirm(linked
                ? { title: `Call off “${idea.title}”?`, body: `${name} is told it's off. It stays on the Family calendar; change or delete it there.`, yes: "Call it off", danger: true }
                : { title: `Call off “${idea.title}”?`, body: `It comes off the Family calendar and ${name} is told it's off.`, yes: "Call it off", danger: true });
              if (ok) void act("cancel", {}, linked ? `Called off; it's still on the calendar` : "Called off; the hold is off the calendar");
            } }] : []),
          ]} />}
        </div>
      </div>
    );
  }

  // only days inside what was read (the grid's six weeks): past its edge nothing is known to be free
  const from = addDays(todayIn(tz), 1);
  const span = Math.round((Date.parse(`${until}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
  const days = (): MenuItem[] => {
    const options = span > 0 ? freeDays(idea, busyNow, from, tz, data.bufferMinutes, 6, span) : [];
    if (!options.length) return [{ label: "No free day at that time in the next few weeks", disabled: true, onClick: () => {} }];
    return options.map((o) => ({ label: dayLabel(o), disabled: busy, onClick: async () => { await act("move", onDay(idea, o, tz), `Moved to ${dayLabel(o)}`); goDay(o); } }));
  };
  const details = idea.why.length + idea.links.length + idea.tags.length > 0;
  return (
    <div className={`panel panel-body fam-idea ${blocked ? "blocked" : ""}`}>
      <div>
        <Sec level={3} label={idea.title} />
        <div className="muted fam-small">{[`${name}'s ${idea.kind === "date" ? "date idea" : "idea"}, not booked`, idea.where].filter(Boolean).join(" · ")}</div>
      </div>
      <Facts idea={idea} tz={tz} />
      {idea.note && <div className="fam-note">{idea.note}</div>}
      {details && <FoldButton quiet open={more} onToggle={() => setMore(!more)} label={`Why ${name} picked it`} />}
      {more && details && <>
        {idea.why.length > 0 && <ul className="fam-why">{idea.why.map((w) => <li key={w}>{w}</li>)}</ul>}
        {idea.tags.length > 0 && <div className="muted fam-small">{idea.tags.join(" · ")}</div>}
        <Links links={idea.links} />
      </>}
      {blocked && <div className="banner alert fam-clash"><div><b>No longer fits. It now runs into:</b><ul>{idea.blocked!.map((b) => <li key={b.id + b.start}>{b.cal === "work" ? "A work meeting" : b.title}, {b.allDay ? "all day" : `${clock(b.start, tz)}–${clock(b.end, tz)}`}</li>)}</ul></div></div>}
      {clashes && <ClashList clashes={clashes} />}
      {no && !sending.length && <div className="fam-err">{owner}'s OS didn't take your {no.kind === "accept" ? "Accept" : "answer"}: {no.why}</div>}
      {isPast ? <div className="muted fam-small">This day has passed.</div> : sending.length ? (
        <div className="fam-planning"><RefreshCw size={13} className="spin" /> {sending.some((c) => c.kind === "accept") ? `Accept sent. ${owner}'s OS checks both calendars and puts it on in a moment.` : `Your answer is on its way to ${owner}'s OS.`}</div>
      ) : (
        <div className="fam-row-btns">
          {!blocked && <Button kind="primary" disabled={busy || (FAMILY_COPY && !!data.copy?.stale)} title={FAMILY_COPY && data.copy?.stale ? `Waits until this copy has caught up with ${owner}'s OS` : undefined} onClick={() => act("accept", {}, `Accepted. ${name} is planning it.`)} icon={<Check size={14} />}>Accept · {name} plans it</Button>}
          {!FAM && <Menu text="Another day" label={`Another day for ${idea.title}`} title={`Days where ${clock(idea.start, tz)} – ${clock(idea.end, tz)} is clear on both calendars, with ${data.bufferMinutes} minutes either side`} disabled={busy} items={days} />}
          <Menu text="Not this one" kind="ghost" label={`Pass on ${idea.title}`} title={`Why not, if you like. ${name} reads it before the next ideas.`} disabled={busy} items={[
            { label: "Just pass", onClick: () => void act("pass", {}, "Passed on it") }, "sep",
            ...(Object.keys(PASS_REASONS) as PassReason[]).map((r) => ({ label: PASS_REASONS[r], onClick: () => void act("pass", { reason: r }, "Passed on it") })),
          ]} />
        </div>
      )}
    </div>
  );
}

// ── how was it? (an accepted outing that's over) ─────────
/** Each person's latest answer, from the earlier ones (feedbackWas) and the latest (feedback); yours first. */
function answersOf(idea: Idea): Feedback[] {
  const latest = new Map<string, Feedback>();
  for (const f of [...(idea.feedbackWas ?? []), ...(idea.feedback ? [idea.feedback] : [])]) latest.set(`${f.role}:${f.by}`, f);
  return [...latest.values()].sort((a, b) => Number(whoSaid(b) === "you") - Number(whoSaid(a) === "you"));
}

function HowWasIt({ idea, name }: { idea: Idea; name: string }) {
  const { d } = useStore();
  const answers = answersOf(idea);
  const mine = answers.find((f) => whoSaid(f) === "you");
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState(mine?.note ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => setNote(mine?.note ?? ""), [mine?.at]);
  const send = async (rating: Rating, line: string, done: string) => {
    setBusy(true);
    try { await post(`/os/api/family/ideas/${idea.id}/feedback`, { rating, note: line }); toast(d, done); setChanging(false); await reloadAllFamily(); }
    catch (e) { toast(d, errText(e), true); }
    finally { setBusy(false); }
  };
  const asking = !mine || changing;
  return (
    <div className="fam-how">
      <b>How was it?</b>
      {answers.map((f) => (
        <div key={`${f.role}:${f.by}`} className="fam-how-said">
          <span className="dim">{whoSaid(f) === "you" ? "You" : whoSaid(f)}:</span>
          <span className={`fam-how-r r-${f.rating}`}>{RATINGS[f.rating]}</span>
          {f.note && <span className="fam-how-note">“{f.note}”</span>}
        </div>
      ))}
      {asking ? (
        <>
          <div className="fam-row-btns">
            {changing && <Button kind="ghost" disabled={busy} onClick={() => { setChanging(false); setNote(mine?.note ?? ""); }}>Cancel</Button>}
            {(Object.keys(RATINGS) as Rating[]).map((r) => (
              <Button key={r} pressed={mine?.rating === r} disabled={busy} onClick={() => send(r, changing ? note : "", mine ? "Changed" : `Saved. ${name} reads it before the next ideas.`)}>{RATINGS[r]}</Button>
            ))}
          </div>
          {changing && <input className="input" maxLength={200} placeholder="One line, if you like" value={note} onChange={(e) => setNote(e.target.value)} />}
        </>
      ) : (
        <>
          {!mine.note && (
            <form className="fam-how-line" onSubmit={(e) => { e.preventDefault(); if (note.trim()) void send(mine.rating, note, "Note saved"); }}>
              <input className="input" maxLength={200} placeholder="One line, if you like: what made it, or what didn't" value={note} onChange={(e) => setNote(e.target.value)} aria-label="A line about how it went (optional)" />
              <Button type="submit" disabled={busy || !note.trim()}>Save</Button>
            </form>
          )}
          <div className="fam-row-btns"><Button kind="ghost" size="sm" disabled={busy} onClick={() => setChanging(true)}>Change your answer</Button></div>
        </>
      )}
    </div>
  );
}

function PassedIdea({ idea, data }: { idea: Idea; data: Month }) {
  const { d } = useStore();
  const said = answerer(idea);
  // a family sign-in brings back only what it passed on itself (server/family.ts): the owner's no stays his
  const bringing = onItsWay(data, idea.id).some((c) => c.kind === "back");
  const mayBring = (!FAM || said === "you") && !bringing;
  return (
    <div className="fam-passed">
      <span className="muted">{said === "you" ? "You" : said} passed on <b>{idea.title}</b>{idea.answer?.reason && PASS_REASONS[idea.answer.reason] ? `: ${PASS_REASONS[idea.answer.reason].toLowerCase()}` : ""}.</span>
      {bringing && <span className="fam-small fam-planning"><RefreshCw size={12} className="spin" /> Coming back: on its way to {owner}'s OS.</span>}
      {mayBring && <Button kind="ghost" size="sm" onClick={async () => { try { await post(`/os/api/family/ideas/${idea.id}/pass`, { back: true }); await reloadAllFamily(); } catch (e) { toast(d, errText(e), true); } }}>Bring it back</Button>}
    </div>
  );
}

const ClashList = ({ clashes }: { clashes: string[] }) => (
  <div className="banner alert fam-clash"><div><b>That time isn't free any more:</b><ul>{clashes.map((c) => <li key={c}>{c}</li>)}</ul></div></div>
);

// ── a family copy: where the month came from ────────────
/** On a copy: when the month last came over from the owner's OS, or that it hasn't yet, or that it's catching up. */
function CopyBanner({ c }: { c: CopyInfo }) {
  const o = c.owner || "the owner";
  if (!c.at) return <div className="banner fam-banner">The Family month hasn't come over yet. {o === "the owner" ? "The owner's" : `${o}'s`} OS sends it every minute once it's set up; check back in a few minutes.</div>;
  if (c.stale) return <div className="banner fam-banner">Catching up with {o}'s OS: this is the month as it was {agoWords(c.at)}. Accept waits until it's back in step; Not this one and the want-to-do list still go.</div>;
  return <div className="fam-copy muted fam-small">From {o}'s OS, {agoWords(c.at)}. Your answers go back to it; it checks both calendars before anything goes on.</div>;
}
const agoWords = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60_000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

// ── the owner's OS: how each family copy is doing (Kira OS) ──
type Copy = { person: string; host: string; lastOk: string | null; lastError: string | null; lastTry: string | null; behind?: boolean };
/** Family copies elsewhere: when each last took the month and gave its answers back; Sync now. Nothing without one. */
function useCopies(on: boolean) {
  const { d } = useStore();
  const [copies, setCopies] = useState<Copy[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!on) return;
    let none = false;
    const load = () => api<{ copies?: Copy[] }>("/os/api/family/copies").then((r) => { setCopies(r.copies ?? []); none = !r.copies?.length; }, () => {});
    void load();
    const t = setInterval(() => { if (!none && document.visibilityState === "visible") void load(); }, 60_000);
    return () => clearInterval(t);
  }, []);
  const sync = async () => {
    setBusy(true);
    try {
      const r = await post<{ results: { person: string; ok: boolean; pulled: number; error: string | null }[]; copies: Copy[] }>("/os/api/family/sync");
      setCopies(r.copies);
      await reloadAllFamily();
      const bad = r.results.find((x) => !x.ok);
      toast(d, bad ? bad.error ?? "The sync didn't finish." : `In step. ${r.results.reduce((n, x) => n + x.pulled, 0)} new from ${r.results.map((x) => cap(x.person)).join(", ")}.`, !!bad);
    } catch (e) { toast(d, errText(e), true); }
    finally { setBusy(false); }
  };
  return { copies, busy, sync };
}
