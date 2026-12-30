// Calendar: a month and the day picked in it, or everything from that day on as a list. It only reads (your calendars, dates
// from files and email, and what's due in the OS); a tick is kept here. All dates are Pacific (lib/calendar.ts). The side
// panel shows what's coming up and the calendars this is made of, from the page's own last read.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ListFilter, RefreshCw } from "lucide-react";
import { addDays, civil, dayOrder, eventOn, isCalendarBirthday, isCalendarLate, isCalendarPriority, isCalendarRequired, lastDayOf, monthCells, namedInCell, pacificDay, type CalendarEvent, type CalendarFeed, type CalendarSource } from "../lib/calendar";
import { ME, has, VIEW_ONLY } from "../lib/instance";
import { useStore } from "../lib/store";
import { isPhone, usePhone } from "../lib/viewport";
import { Button, Empty, EmptyLine, Field, FoldButton, IconButton, PageHead, Popover, Sec, Seg } from "../components/ui";
import { DemoHidden } from "../components/DemoHidden";
import { SideTop } from "../components/SideSection";
import { CalendarEventDetail, CalendarRow, calendarName, clock, dayOf, labels, pretty } from "./calendar-agenda";
import "./calendar.css";

const completionPath = "/os/api/atlas/calendar/checkoffs";

// what the page and the side panel share: the page's last read, the one calendar being shown, and a day the panel asked for
type Shared = { feed: CalendarFeed | null; soon: CalendarEvent[]; loading: boolean; source: string; go: { day: string; event: CalendarEvent } | null; again: number };
let shared: Shared = { feed: null, soon: [], loading: false, source: "all", go: null, again: 0 };
const subs = new Set<() => void>();
const share = (patch: Partial<Shared>) => { shared = { ...shared, ...patch }; subs.forEach((f) => f()); };
const useShared = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => shared);
const useAllowed = () => { const { s } = useStore(); return ME.role === "owner" && !VIEW_ONLY && has("calendar") && !s.demo; };

const unread = (src: CalendarSource, feed: CalendarFeed) => src.status === "error" || feed.errors.some((e) => e.sourceId === src.id);
/** The calendars that couldn't be read this time, by name (a read that failed before it had a calendar to name counts too). */
const missing = (feed: CalendarFeed) => [
  ...feed.sources.filter((src) => unread(src, feed)).map((src) => calendarName(src.label)),
  ...(feed.errors.some((e) => !feed.sources.some((src) => src.id === e.sourceId)) ? ["Dates from files and email"] : []),
];
const list = (xs: string[]) => (xs.length < 3 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** Where it starts, to sort by (never as text: one calendar writes its times in UTC, another with an offset). */
const startsAt = (e: CalendarEvent) => (e.allDay ? 0 : Date.parse(e.start));
/** How many lines a month cell has under its number: the rows share the height there is, so it's measured (calendar.css
 *  has the same two numbers: the day's number is 28 tall with 4 round it, a line is 17). */
function useLines(weeks: number, on: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState(3);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !on) return;
    const read = () => setLines(Math.max(0, Math.floor((el.clientHeight / weeks - 36) / 17)));
    read();
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => seen.disconnect();
  }, [weeks, on]);
  return [ref, lines] as const;
}
const soonWord = (e: CalendarEvent, today: string) => {
  const day = dayOf(e);
  return day <= today ? (e.allDay ? "Today" : clock(e.start)) : day === addDays(today, 1) ? "Tomorrow" : day < addDays(today, 7) ? pretty(day, { weekday: "short" }) : pretty(day, { month: "short", day: "numeric" });
};
/** What a calendar's row says at its right: nothing when it's fine, the date a file is from, or what's wrong. */
const sourceWord = (src: CalendarSource, feed: CalendarFeed) => (unread(src, feed) ? "Can't read" : src.status === "pending" ? "Off" : src.status === "awaiting-upload" ? "No file yet"
  : src.status === "uploaded" && src.lastSyncAt ? pretty(pacificDay(new Date(src.lastSyncAt)), { month: "short", day: "numeric" }) : "");

export function CalendarSide() {
  const { d } = useStore();
  const allowed = useAllowed();
  const { feed, soon, source, loading, again } = useShared();
  if (!allowed) return <></>;
  const today = pacificDay();
  const shut = () => { if (isPhone()) d({ type: "side", open: false }); };
  return (
    <>
      <SideTop help="Your calendars, dates from files and email, and what's due in the OS, all in Pacific time. Nothing here changes a calendar, and a tick stays in this OS.">
        <IconButton label="Refresh" title={feed ? `Refresh. Last read at ${clock(feed.generatedAt)}` : "Refresh"} disabled={loading} icon={<RefreshCw size={14} className={loading ? "spin" : ""} />} onClick={() => share({ again: again + 1 })} />
      </SideTop>
      {soon.length > 0 && <div className="side-section"><span className="label">Coming Up</span></div>}
      {soon.map((e) => (
        <button key={e.id} type="button" className="row" title={e.title} onClick={() => { share({ go: { day: dayOf(e) < today ? today : dayOf(e), event: e } }); shut(); }}>
          <i className={`dot ${isCalendarPriority(e) ? "nc-must" : "available"}`} aria-hidden /><span className="ellipsis">{e.title}</span><span className="count">{soonWord(e, today)}</span>
        </button>
      ))}
      {!!feed?.sources.length && <div className="side-section"><span className="label">Calendars</span></div>}
      {feed?.sources.map((src) => {
        const bad = unread(src, feed), word = sourceWord(src, feed);
        return (
          <button key={src.id} type="button" className={`row ${source === src.id ? "selected" : ""}`} aria-pressed={source === src.id}
            title={bad || src.status !== "connected" ? [calendarName(src.label), src.detail].filter(Boolean).join(": ") : source === src.id ? "Show every calendar" : `Show only ${calendarName(src.label)}`}
            onClick={() => { share({ source: source === src.id ? "all" : src.id }); shut(); }}>
            <span className={`dot ${bad ? "blocked" : src.status === "connected" || src.status === "uploaded" ? "available" : "offline"}`} />
            <span className="ellipsis">{calendarName(src.label)}</span>{word && <span className={`count ${bad ? "alert" : ""}`}>{word}</span>}
          </button>
        );
      })}
    </>
  );
}

export function CalendarMain({ embedded = false }: { embedded?: boolean } = {}) {
  const { source, go, again: refresh } = useShared();
  const [popup, setPopup] = useState<{ what: "date" | "filter"; at: HTMLElement } | null>(null);
  const [earlier, setEarlier] = useState(false);
  const { s } = useStore();
  const [today, setToday] = useState(() => pacificDay());
  const [selected, setSelected] = useState(today);
  const [month, setMonth] = useState(today.slice(0, 7) + "-01");
  const [mode, setMode] = useState<"month" | "agenda">("month");
  const [feed, setFeed] = useState<CalendarFeed | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const setSource = (id: string) => share({ source: id });
  const readAgain = () => share({ again: shared.again + 1 });
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<CalendarEvent | null>(null);
  const cells = monthCells(month);
  const from = cells[0] < "2000-01-01" ? "2000-01-01" : cells[0];
  const to = addDays(cells[cells.length - 1], 1) > "2101-01-01" ? "2101-01-01" : addDays(cells[cells.length - 1], 1);
  const last = useRef(0);
  const allowed = useAllowed();
  const phone = usePhone();
  const [completed, setCompleted] = useState<Set<string> | null>(null);
  const [completionError, setCompletionError] = useState("");
  const [pendingMarks, setPendingMarks] = useState<Set<string>>(new Set());
  const activeMarks = useRef(new Set<string>()), markLoad = useRef(0);

  useEffect(() => {
    if (!allowed) { setCompleted(null); return; }
    const controller = new AbortController();
    const load = async () => {
      if (activeMarks.current.size) return;
      const seq = ++markLoad.current;
      try {
        const r = await fetch(completionPath, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
        if (!r.ok) throw Error();
        const d = await r.json();
        if (!Array.isArray(d.completed) || !d.completed.every((x: unknown) => typeof x === "string")) throw Error();
        if (!controller.signal.aborted && seq === markLoad.current) { setCompleted(new Set(d.completed)); setCompletionError(""); }
      } catch {
        if (!controller.signal.aborted && seq === markLoad.current) setCompletionError("Couldn't load your ticks.");
      }
    };
    void load();
    window.addEventListener("focus", load);
    return () => { controller.abort(); window.removeEventListener("focus", load); };
  }, [allowed, refresh]);

  async function toggleMark(key: string, done: boolean) {
    if (!allowed || !completed || activeMarks.current.has(key)) return;
    activeMarks.current.add(key);
    ++markLoad.current;
    setPendingMarks(new Set(activeMarks.current));
    setCompletionError("");
    try {
      const r = await fetch(completionPath, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, done }), signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw Error();
      const ack = await r.json();
      if (ack.key !== key || ack.done !== done) throw Error();
      setCompleted((prev) => {
        if (!prev) return prev;
        const next = new Set(prev);
        if (done) next.add(key);
        else next.delete(key);
        return next;
      });
    } catch {
      setCompletionError("Couldn't save that tick.");
    } finally {
      activeMarks.current.delete(key);
      setPendingMarks(new Set(activeMarks.current));
    }
  }

  useEffect(() => {
    const update = () => setToday(pacificDay());
    const t = setInterval(update, 15000);
    window.addEventListener("focus", update);
    return () => { clearInterval(t); window.removeEventListener("focus", update); };
  }, []);

  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    let disposed = false, busy = false;
    setFeed((previous) => (previous?.range.from === from && previous.range.to === to ? previous : null));
    const load = async () => {
      if (busy || disposed || document.hidden) return;
      busy = true;
      setLoading(true);
      setError("");
      try {
        const response = await fetch(`/os/api/atlas/calendar?${new URLSearchParams({ from, to })}`, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]) });
        if (!response.ok) throw Error(response.status === 403 ? "Only the owner can see this calendar." : response.status === 404 ? "Calendar is switched off." : "The calendar couldn't be read.");
        const data = await response.json();
        if (!Array.isArray(data.events) || !Array.isArray(data.sources) || data.range?.from !== from || data.range?.to !== to) throw Error("The calendar couldn't be read.");
        if (!disposed) { setFeed(data); last.current = Date.now(); }
      } catch (e) {
        if (!disposed && !controller.signal.aborted) setError(e instanceof Error && e.name === "Error" ? e.message : "The calendar couldn't be read.");
      } finally {
        busy = false;
        if (!disposed) setLoading(false);
      }
    };
    void load();
    const timer = setInterval(load, 120000);
    const visible = () => { if (!document.hidden && Date.now() - last.current > 60000) void load(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    return () => { disposed = true; controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", visible); window.removeEventListener("focus", visible); };
  }, [from, to, refresh, allowed]);

  const jump = (day: string) => { if (civil(day) && day >= "2000-01-01" && day <= "2100-12-31") { setSelected(day); setMonth(day.slice(0, 7) + "-01"); setEarlier(false); } };
  const move = (n: number) => {
    const at = new Date(month + "T12:00:00Z");
    at.setUTCMonth(at.getUTCMonth() + n);
    const first = at.toISOString().slice(0, 10);
    jump(first.slice(0, 7) === today.slice(0, 7) ? today : first);
  };
  const [grid, lines] = useLines(cells.length / 7, allowed && mode === "month");
  const allEvents = feed?.events ?? [];
  const events = allEvents.filter((e) => (source === "all" || source === e.sourceId) && (category === "all" || category === e.category) && (!query || (e.title + " " + calendarName(e.sourceLabel)).toLocaleLowerCase().includes(query.toLocaleLowerCase())));
  const hiddenRequired = allEvents.filter((e) => isCalendarPriority(e) && !events.includes(e));
  const filters = Number(source !== "all") + Number(category !== "all") + Number(!!query);
  const clearFilters = () => { setSource("all"); setCategory("all"); setQuery(""); };
  const onDay = (day: string) => dayOrder(events.filter((e) => eventOn(e, day)));
  const isDone = (e: CalendarEvent) => !!e.completionKey && !!completed?.has(e.completionKey);
  const isLate = (e: CalendarEvent) => !(e.completionKey && !completed) && isCalendarLate(e, isDone(e), today, Date.now()); // (not until the ticks are read)
  const dayEvents = onDay(selected);
  const open = detail && feed?.events.find((e) => e.id === detail.id);

  // the side panel: what this page last read, what's next (an already ticked one isn't), and a day picked there
  useEffect(() => {
    if (!feed) return share({ feed: null });
    const now = Date.now();
    const next = feed.range.from <= today && feed.range.to > today
      ? feed.events.filter((e) => e.category !== "reference" && !(e.completionKey && completed?.has(e.completionKey)) && (e.allDay ? (e.end ? e.end > today : e.start >= today) : Date.parse(e.end ?? e.start) >= now))
        .sort((a, b) => dayOf(a).localeCompare(dayOf(b)) || Number(b.allDay) - Number(a.allDay) || startsAt(a) - startsAt(b)).slice(0, 5)
      : shared.soon;
    share({ feed, soon: next });
  }, [feed, completed, today]);
  useEffect(() => share({ loading }), [loading]);
  useEffect(() => { if (go) { jump(go.day); setDetail(go.event); share({ go: null }); } }, [go]);

  if (s.demo) return <DemoHidden what="Calendar" why="it reads your own calendars" />;
  if (!allowed) return <div className="page"><PageHead title="Calendar" /><Empty title="Only the owner can see this calendar" /></div>;

  const monthName = pretty(month, { month: "long", year: "numeric" });
  const shortName = month.slice(0, 4) === today.slice(0, 4) ? pretty(month, { month: "long" }) : pretty(month, { month: "short", year: "numeric" });
  const row = (e: CalendarEvent, date?: string | null) => (
    <CalendarRow key={e.id} event={e} date={date} today={date === today} late={isLate(e)} done={isDone(e)} ticking={!!e.completionKey && pendingMarks.has(e.completionKey)} canTick={!!completed}
      onOpen={() => setDetail(e)} onTick={() => { if (e.completionKey) void toggleMark(e.completionKey, !completed?.has(e.completionKey)); }} />
  );
  const mark = (e: CalendarEvent) => (isDone(e) ? "nc-done" : isLate(e) ? "nc-late" : isCalendarPriority(e) ? "nc-must" : "");
  const nothing = (words: string) => <EmptyLine>{!feed ? (loading ? "Reading your calendars…" : "Nothing has been read yet.") : filters ? <>Nothing with this filter. <Button size="sm" kind="ghost" onClick={clearFilters}>Show all</Button></> : words}</EmptyLine>;
  // the agenda: from the day picked to the end of what's loaded, each thing once, on its first day; the month's earlier ones fold away
  const at = (e: CalendarEvent, start: string) => (dayOf(e) < start ? start : dayOf(e));
  const inOrder = (xs: CalendarEvent[], start: string) => [...xs].sort((a, b) => at(a, start).localeCompare(at(b, start)) || Number(b.allDay) - Number(a.allDay) || startsAt(a) - startsAt(b));
  const ahead = inOrder(events.filter((e) => lastDayOf(e) >= selected), selected);
  const before = inOrder(events.filter((e) => !ahead.includes(e) && lastDayOf(e) >= month), month);
  const agenda = (xs: CalendarEvent[], start: string) => xs.map((e, i) => row(e, i && at(xs[i - 1], start) === at(e, start) ? null : at(e, start)));
  const gone = feed ? missing(feed) : [];

  return (
    <section className={`native-calendar ${embedded ? "" : "page wide"} ${mode === "month" ? "by-month" : ""}`} aria-label="Calendar" data-calendar-location={embedded ? "home" : "workspace"}>
      <PageHead compact={embedded}
        title={<button type="button" className="nc-name" aria-haspopup="dialog" aria-expanded={popup?.what === "date"} title="Go to a date" onClick={(e) => setPopup(popup ? null : { what: "date", at: e.currentTarget })}>{phone ? shortName : monthName}<ChevronDown size={18} aria-hidden /></button>}
        chips={<>
          <IconButton label="Previous month" icon={<ChevronLeft size={18} />} onClick={() => move(-1)} />
          <IconButton label="Next month" icon={<ChevronRight size={18} />} onClick={() => move(1)} />
        </>}
        actions={<>
          <Button className="nc-today" onClick={() => jump(today)}>Today</Button>
          <Seg label="How to show it" value={mode} onChange={setMode} options={[{ id: "month", label: "Month" }, { id: "agenda", label: "Agenda" }]} />
          <Button icon={<ListFilter size={14} />} className={filters ? "on" : ""} aria-haspopup="dialog" aria-expanded={popup?.what === "filter"} onClick={(e) => setPopup(popup ? null : { what: "filter", at: e.currentTarget })}>Filter{filters ? ` ${filters}` : ""}</Button>
        </>} />
      {popup?.what === "date" && (
        <Popover anchor={popup.at} label="Go to a date" width={240} focus onClose={() => setPopup(null)}>
          <div className="nc-fields"><Field label="Go to date"><input className="input" type="date" min="2000-01-01" max="2100-12-31" value={selected} onChange={(e) => jump(e.target.value)} /></Field></div>
        </Popover>
      )}
      {popup?.what === "filter" && (
        <Popover anchor={popup.at} label="Filter" width={280} align="end" focus onClose={() => setPopup(null)}>
          <div className="nc-fields">
            <Field label="Find"><input className="input" type="search" placeholder="A name or a calendar" value={query} onChange={(e) => setQuery(e.target.value)} /></Field>
            <Field label="Calendar">
              <select className="select" value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="all">All of them</option>
                {feed?.sources.map((src) => <option key={src.id} value={src.id}>{calendarName(src.label)}</option>)}
              </select>
            </Field>
            <Field label="Show">
              <select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="all">Everything</option>
                {Object.entries(labels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            {filters > 0 && <Button kind="ghost" size="sm" onClick={clearFilters}>Clear the filter</Button>}
          </div>
        </Popover>
      )}
      {error && <div className="banner alert" role="alert"><span className="grow">{error} {feed ? `This is from ${clock(feed.generatedAt)}, so it may be out of date.` : ""}</span><Button size="sm" disabled={loading} onClick={readAgain}>Try again</Button></div>}
      {!error && gone.length > 0 && <div className="banner alert" role="status"><span className="grow">{list(gone)} couldn't be read, so some dates may be missing.</span><Button size="sm" disabled={loading} onClick={readAgain}>Try again</Button></div>}
      {completionError && <div className="banner alert" role="alert"><span className="grow">{completionError}</span><Button size="sm" onClick={readAgain}>Try again</Button></div>}
      {!!hiddenRequired.length && <div className="banner" role="status"><span className="grow">{hiddenRequired.length === 1 ? "1 important date is" : `${hiddenRequired.length} important dates are`} hidden by the filter.</span><Button size="sm" onClick={clearFilters}>Show all</Button></div>}
      {mode === "month" ? (
        <div className="nc-layout">
          <div className="panel nc-month" role="group" aria-label={monthName}>
            <div className="nc-weekdays" aria-hidden="true">{["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((w) => <span key={w}>{w}</span>)}</div>
            <div className={`nc-grid ${lines < 2 ? "tight" : ""}`} ref={grid} style={{ ["--weeks" as string]: cells.length / 7 }}>
              {cells.map((day) => {
                const items = onDay(day).sort((a, b) => Number(isLate(b)) - Number(isLate(a))), named = namedInCell(items.length, lines), behind = items.filter(isLate).length;
                const must = allEvents.filter((e) => isCalendarPriority(e) && eventOn(e, day));
                const word = must.some(isCalendarRequired) ? "Required" : must.length ? "High priority" : "";
                const hidden = hiddenRequired.some((e) => eventOn(e, day));
                return (
                  <button
                    key={day}
                    type="button"
                    disabled={day < "2000-01-01" || day > "2100-12-31"}
                    className={`nc-day ${day.slice(0, 7) !== month.slice(0, 7) ? "outside" : ""} ${day === today ? "today" : ""} ${day === selected ? "selected" : ""}`}
                    aria-label={`${pretty(day)}${day === today ? ", today" : ""}, ${items.length === 1 ? "1 item" : `${items.length} items`}${behind ? `, ${behind} late` : ""}${items.some(isCalendarBirthday) ? ", birthday" : ""}${word ? `, ${word}` : ""}${hidden ? ", important item hidden by the filter" : ""}`}
                    aria-pressed={day === selected}
                    onClick={() => setSelected(day)}
                  >
                    <span className="nc-num"><time dateTime={day}>{Number(day.slice(8))}</time>{hidden && <i className="need-dot alert" title={`${word}, hidden by the filter`} />}</span>
                    <span className="nc-items">
                      {items.slice(0, named).map((e) => (
                        <span key={e.id} className={`nc-item ${mark(e)}`} title={`${e.allDay ? "" : clock(e.start) + " "}${e.title}`}><span className="nc-title">{e.title}</span>{!e.allDay && dayOf(e) === day && <small>{clock(e.start).replace(":00", "")}</small>}</span>
                      ))}
                      {items.length > named && <small className="nc-more">+{items.length - named}</small>}
                    </span>
                    <span className="nc-dots" aria-hidden="true">{items.slice(0, 4).map((e) => <i key={e.id} className={mark(e)} />)}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="nc-list">
            <Sec label={<time dateTime={selected}>{pretty(selected, { weekday: "long", month: "long", day: "numeric" })}</time>} right={selected === today ? "Today" : selected === addDays(today, 1) ? "Tomorrow" : undefined} />
            <div className="panel">{dayEvents.length ? dayEvents.map((e) => row(e)) : nothing("Nothing on this day.")}</div>
          </div>
        </div>
      ) : (
        <div className="nc-list nc-agenda">
          {before.length > 0 && <FoldButton open={earlier} onToggle={setEarlier} label={`Earlier in ${pretty(month, { month: "long" })}`} count={before.length} />}
          {earlier && before.length > 0 && <div className="panel">{agenda(before, month)}</div>}
          <div className="panel">{ahead.length ? agenda(ahead, selected) : nothing(`Nothing from ${pretty(selected, { month: "long", day: "numeric" })} on.`)}</div>
        </div>
      )}
      {open && <CalendarEventDetail event={open} onClose={() => setDetail(null)} />}
    </section>
  );
}
