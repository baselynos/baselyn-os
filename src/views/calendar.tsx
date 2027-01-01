// Calendar: a month and the day picked in it, or everything from that day on as a list. It only reads (what's due in the
// OS, and what an add-on brings); a tick is kept here. Days are the owner's (lib/calendar.ts). The side panel shows what's
// coming up and the calendars this is made of, from the page's own last read (views/calendar-data.ts).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ListFilter, RefreshCw } from "lucide-react";
import { CATEGORY, daysOf, FIRST_DAY, inDayOrder, inYears, isBirthday, isDay, isImportant, isLate, isOn, LAST_DAY, monthGrid, monthStart, namesThatFit, whichOne, type CalendarEvent, type CalendarFeed, type CalendarSource } from "../lib/calendar";
import { useStore } from "../lib/store";
import { useToday } from "../lib/today";
import { isPhone, usePhone } from "../lib/viewport";
import { shiftDay } from "../lib/when";
import { Button, Empty, EmptyLine, Field, FoldButton, IconButton, PageHead, Popover, Sec, Seg } from "../components/ui";
import { DemoHidden } from "../components/DemoHidden";
import { SideTop } from "../components/SideSection";
import { share, useAllowed, useDates, useShared, useTicks } from "./calendar-data";
import { CalendarEventDetail, CalendarRow, clockWords, dayWords, MONTH_DAY } from "./calendar-row";
import "./calendar.css";

const unread = (src: CalendarSource, feed: CalendarFeed) => src.status === "error" || feed.errors.some((e) => e.sourceId === src.id);
const list = (xs: string[]) => (xs.length < 3 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** By the first day, all day before the clock, then by the clock (never as text: two sources can write one time two ways). */
const byStart = (from = "") => (a: CalendarEvent, b: CalendarEvent) => {
  const day = (e: CalendarEvent) => { const { first } = daysOf(e); return first < from ? from : first; };
  return day(a).localeCompare(day(b)) || Number(b.allDay) - Number(a.allDay) || (a.allDay ? 0 : Date.parse(a.start) - Date.parse(b.start));
};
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
  const { first } = daysOf(e);
  if (first <= today) return e.allDay ? "Today" : clockWords(e.start);
  if (first === shiftDay(today, 1)) return "Tomorrow";
  return dayWords(first, first < shiftDay(today, 7) ? { weekday: "short" } : MONTH_DAY);
};
/** What a calendar's row says at its right: nothing when it's fine. */
const sourceWord = (src: CalendarSource, feed: CalendarFeed) => (unread(src, feed) ? "Can't read" : src.status === "off" ? "Off" : "");

export function CalendarSide() {
  const { d } = useStore();
  const allowed = useAllowed(), today = useToday();
  const { feed, soon, source, loading, again } = useShared();
  if (!allowed) return <></>;
  const shut = () => { if (isPhone()) d({ type: "side", open: false }); };
  return (
    <>
      <SideTop help="What's due in the OS, and any calendar an add-on brings. Nothing here changes a calendar, and a tick stays in this OS.">
        <IconButton label="Refresh" title={feed ? `Refresh. Last read at ${clockWords(feed.generatedAt)}` : "Refresh"} disabled={loading} icon={<RefreshCw size={14} className={loading ? "spin" : ""} />} onClick={again} />
      </SideTop>
      {soon.length > 0 && <div className="side-section"><span className="label">Coming Up</span></div>}
      {soon.map((e) => (
        <button key={whichOne(e)} type="button" className="row" title={e.title} onClick={() => { const { first } = daysOf(e); share({ go: { day: first < today ? today : first, event: e } }); shut(); }}>
          <i className={`dot ${isImportant(e) ? "cv-must" : "available"}`} aria-hidden /><span className="ellipsis">{e.title}</span><span className="count">{soonWord(e, today)}</span>
        </button>
      ))}
      {!!feed?.sources.length && <div className="side-section"><span className="label">Calendars</span></div>}
      {feed?.sources.map((src) => {
        const bad = unread(src, feed), word = sourceWord(src, feed), off = src.status === "off";
        return (
          <button key={src.id} type="button" className={`row ${source === src.id ? "selected" : ""}`} aria-pressed={source === src.id}
            title={bad || off ? [src.label, src.detail].filter(Boolean).join(": ") : source === src.id ? "Show every calendar" : `Show only ${src.label}`}
            onClick={() => { share({ source: source === src.id ? "all" : src.id }); shut(); }}>
            <span className={`dot ${bad ? "blocked" : off ? "offline" : "available"}`} />
            <span className="ellipsis">{src.label}</span>{word && <span className={`count ${bad ? "alert" : ""}`}>{word}</span>}
          </button>
        );
      })}
    </>
  );
}

const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const NO_FILTER = { find: "", category: "all" };

export function CalendarMain() {
  const { s } = useStore();
  const allowed = useAllowed(), phone = usePhone(), today = useToday();
  const { source, go, soon } = useShared();
  const [at, setAt] = useState(() => ({ day: today, month: monthStart(today) })); // the day picked, and the month on screen
  const [mode, setMode] = useState<"month" | "agenda">("month");
  const [filter, setFilter] = useState(NO_FILTER);
  const [popup, setPopup] = useState<{ what: "date" | "filter"; at: HTMLElement } | null>(null);
  const [earlier, setEarlier] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);

  const grid = monthGrid(at.month), shownDays = grid.filter(inYears);
  const { feed, error, again, loading } = useDates({ from: shownDays[0], to: shiftDay(shownDays.at(-1)!, 1) }, allowed);
  const ticks = useTicks(allowed);
  const [cells, lines] = useLines(grid.length / 7, allowed && mode === "month");

  const pick = (day: string) => { if (isDay(day) && inYears(day)) { setAt({ day, month: monthStart(day) }); setEarlier(false); } };
  const turn = (n: number) => { const first = monthStart(at.month, n); pick(first === monthStart(today) ? today : first); };
  const open = (what: "date" | "filter") => (e: { currentTarget: HTMLElement }) => setPopup(popup ? null : { what, at: e.currentTarget });
  const clearFilter = () => { share({ source: "all" }); setFilter(NO_FILTER); };
  const readAgain = useCallback(() => { void again(); ticks.again(); }, [again, ticks.again]);

  const all = feed?.events ?? [], find = filter.find.trim().toLowerCase();
  const tests = [
    source !== "all" && ((e: CalendarEvent) => e.sourceId === source),
    filter.category !== "all" && ((e: CalendarEvent) => e.category === filter.category),
    !!find && ((e: CalendarEvent) => `${e.title}\n${e.sourceLabel}`.toLowerCase().includes(find)),
  ].filter((t) => t !== false);
  const events = all.filter((e) => tests.every((fits) => fits(e)));
  const hiddenMust = all.filter((e) => isImportant(e) && !events.includes(e));
  const late = (e: CalendarEvent) => (ticks.ready || !e.completionKey) && isLate(e, ticks.isDone(e), today, Date.now()); // (not until the ticks are read)
  const mark = (e: CalendarEvent) => (ticks.isDone(e) ? "cv-done" : late(e) ? "cv-late" : isImportant(e) ? "cv-must" : "");

  // the side panel: what this page last read, what's next (one already ticked isn't), and a day picked there
  useEffect(() => {
    const now = Date.now(), covers = !!feed && feed.range.from <= today && today < feed.range.to;
    const ahead = (e: CalendarEvent) => (e.allDay ? daysOf(e).last >= today : Date.parse(e.end ?? e.start) >= now);
    share({ feed, soon: covers ? feed.events.filter((e) => e.category !== "reference" && !ticks.isDone(e) && ahead(e)).sort(byStart()).slice(0, 5) : soon });
  }, [feed, ticks.isDone, today]);
  useEffect(() => share({ loading, again: readAgain }), [loading, readAgain]);
  useEffect(() => { if (go) { pick(go.day); setOpened(whichOne(go.event)); share({ go: null }); } }, [go]);

  if (s.demo) return <DemoHidden what="Calendar" why="it reads your own calendars" />;
  if (!allowed) return <div className="page"><PageHead title="Calendar" /><Empty title="Only the owner can see this calendar" /></div>;

  const monthName = dayWords(at.month, { month: "long", year: "numeric" });
  const shortName = at.month.slice(0, 4) === today.slice(0, 4) ? dayWords(at.month, { month: "long" }) : dayWords(at.month, { month: "short", year: "numeric" });
  const row = (e: CalendarEvent, date?: string | null) => (
    <CalendarRow key={whichOne(e)} event={e} date={date} today={date === today} late={late(e)} done={ticks.isDone(e)} ticking={ticks.isSaving(e)} canTick={ticks.ready}
      onOpen={() => setOpened(whichOne(e))} onTick={() => void ticks.press(e)} />
  );
  const nothing = (words: string) => <EmptyLine>{!feed ? (loading ? "Reading your calendars…" : "Nothing has been read yet.") : tests.length ? <>Nothing with this filter. <Button size="sm" kind="ghost" onClick={clearFilter}>Show all</Button></> : words}</EmptyLine>;
  // the agenda: from the day picked to the end of what's loaded, each thing once, on its first day; the month's earlier ones fold away
  const ahead = events.filter((e) => daysOf(e).last >= at.day).sort(byStart(at.day));
  const before = events.filter((e) => daysOf(e).last < at.day && daysOf(e).last >= at.month).sort(byStart(at.month));
  const agenda = (xs: CalendarEvent[], start: string) => {
    let said = "";
    return xs.map((e) => { const { first } = daysOf(e), day = first < start ? start : first, again = day === said; said = day; return row(e, again ? null : day); });
  };
  const gone = feed ? feed.sources.filter((src) => unread(src, feed)).map((src) => src.label) : [];
  const shown = all.find((e) => whichOne(e) === opened), picked = inDayOrder(events.filter((e) => isOn(e, at.day)));

  const cell = (day: string) => {
    const mine = inDayOrder(events.filter((e) => isOn(e, day))), behind = mine.filter(late), items = [...behind, ...mine.filter((e) => !behind.includes(e))];
    const must = all.filter((e) => isImportant(e) && isOn(e, day)), hidden = must.some((e) => hiddenMust.includes(e));
    const word = must.some((e) => e.priority === "required") ? "Required" : must.length ? "High priority" : "";
    const fit = namesThatFit(items.length, lines);
    const said = [dayWords(day), day === today && "today", `${items.length} ${items.length === 1 ? "item" : "items"}`, behind.length && `${behind.length} late`, items.some(isBirthday) && "birthday", word, hidden && "important item hidden by the filter"];
    const look = ["cv-day", monthStart(day) !== at.month && "outside", day === today && "today", day === at.day && "selected"];
    return (
      <button key={day} type="button" className={look.filter(Boolean).join(" ")} disabled={!inYears(day)} aria-pressed={day === at.day} aria-label={said.filter(Boolean).join(", ")} onClick={() => setAt({ ...at, day })}>
        <span className="cv-num"><time dateTime={day}>{Number(day.slice(-2))}</time>{hidden && <i className="need-dot alert" title={`${word}, hidden by the filter`} />}</span>
        <span className="cv-items">
          {items.slice(0, fit).map((e) => (
            <span key={whichOne(e)} className={`cv-item ${mark(e)}`} title={`${e.allDay ? "" : clockWords(e.start) + " "}${e.title}`}><span className="cv-title">{e.title}</span>{!e.allDay && daysOf(e).first === day && <small>{clockWords(e.start).replace(":00", "")}</small>}</span>
          ))}
          {items.length > fit && <small className="cv-more">+{items.length - fit}</small>}
        </span>
        <span className="cv-dots" aria-hidden="true">{items.slice(0, 4).map((e) => <i key={whichOne(e)} className={mark(e)} />)}</span>
      </button>
    );
  };

  return (
    <section className={`cv page wide ${mode === "month" ? "by-month" : ""}`} aria-label="Calendar">
      <PageHead
        title={<button type="button" className="cv-name" aria-haspopup="dialog" aria-expanded={popup?.what === "date"} title="Go to a date" onClick={open("date")}>{phone ? shortName : monthName}<ChevronDown size={18} aria-hidden /></button>}
        chips={<>
          <IconButton label="Previous month" icon={<ChevronLeft size={18} />} onClick={() => turn(-1)} />
          <IconButton label="Next month" icon={<ChevronRight size={18} />} onClick={() => turn(1)} />
        </>}
        actions={<>
          <Button className="cv-today" onClick={() => pick(today)}>Today</Button>
          <Seg label="How to show it" value={mode} onChange={setMode} options={[{ id: "month", label: "Month" }, { id: "agenda", label: "Agenda" }]} />
          <Button icon={<ListFilter size={14} />} className={tests.length ? "on" : ""} aria-haspopup="dialog" aria-expanded={popup?.what === "filter"} onClick={open("filter")}>Filter{tests.length ? ` ${tests.length}` : ""}</Button>
        </>} />
      {popup?.what === "date" && (
        <Popover anchor={popup.at} label="Go to a date" width={240} focus onClose={() => setPopup(null)}>
          <div className="cv-fields"><Field label="Go to date"><input type="date" className="input" value={at.day} min={FIRST_DAY} max={LAST_DAY} onChange={(e) => pick(e.target.value)} /></Field></div>
        </Popover>
      )}
      {popup?.what === "filter" && (
        <Popover anchor={popup.at} label="Filter" width={280} align="end" focus onClose={() => setPopup(null)}>
          <div className="cv-fields">
            <Field label="Find"><input className="input" type="search" placeholder="A name or a calendar" value={filter.find} onChange={(e) => setFilter({ ...filter, find: e.target.value })} /></Field>
            <Field label="Calendar">
              <select className="select" value={source} onChange={(e) => share({ source: e.target.value })}>
                <option value="all">All of them</option>
                {feed?.sources.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </Field>
            <Field label="Show">
              <select className="select" value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value })}>
                <option value="all">Everything</option>
                {Object.entries(CATEGORY).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </Field>
            {tests.length > 0 && <Button kind="ghost" size="sm" onClick={clearFilter}>Clear the filter</Button>}
          </div>
        </Popover>
      )}
      {error && <div className="banner alert" role="alert"><span className="grow">The calendar couldn't be read. {feed ? `This is from ${clockWords(feed.generatedAt)}, so it may be out of date.` : ""}</span><Button size="sm" disabled={loading} onClick={readAgain}>Try again</Button></div>}
      {!error && gone.length > 0 && <div className="banner alert" role="status"><span className="grow">{list(gone)} couldn't be read, so some dates may be missing.</span><Button size="sm" disabled={loading} onClick={readAgain}>Try again</Button></div>}
      {ticks.trouble && <div className="banner alert" role="alert"><span className="grow">{ticks.trouble}</span><Button size="sm" onClick={readAgain}>Try again</Button></div>}
      {hiddenMust.length > 0 && <div className="banner" role="status"><span className="grow">{hiddenMust.length === 1 ? "1 important date is" : `${hiddenMust.length} important dates are`} hidden by the filter.</span><Button size="sm" onClick={clearFilter}>Show all</Button></div>}
      {mode === "month" ? (
        <div className="cv-layout">
          <div className="panel cv-month" role="group" aria-label={monthName}>
            <div className="cv-weekdays" aria-hidden="true">{WEEK.map((name) => <span key={name}>{name}</span>)}</div>
            <div className={`cv-grid ${lines < 2 ? "tight" : ""}`} ref={cells} style={{ ["--weeks" as string]: grid.length / 7 }}>{grid.map(cell)}</div>
          </div>
          <div className="cv-list">
            <Sec label={<time dateTime={at.day}>{dayWords(at.day, { weekday: "long", month: "long", day: "numeric" })}</time>} right={at.day === today ? "Today" : at.day === shiftDay(today, 1) ? "Tomorrow" : undefined} />
            <div className="panel">{picked.length ? picked.map((e) => row(e)) : nothing("Nothing on this day.")}</div>
          </div>
        </div>
      ) : (
        <div className="cv-list cv-agenda">
          {before.length > 0 && <FoldButton open={earlier} onToggle={setEarlier} label={`Earlier in ${dayWords(at.month, { month: "long" })}`} count={before.length} />}
          {earlier && before.length > 0 && <div className="panel">{agenda(before, at.month)}</div>}
          <div className="panel">{ahead.length ? agenda(ahead, at.day) : nothing(`Nothing from ${dayWords(at.day, { month: "long", day: "numeric" })} on.`)}</div>
        </div>
      )}
      {shown && <CalendarEventDetail event={shown} onClose={() => setOpened(null)} />}
    </section>
  );
}
