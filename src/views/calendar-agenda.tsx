// One dated thing in the Calendar: its row in a day's list and in the agenda, its tick, and what opens when it's tapped.
import { Cake, Square, SquareCheck } from "lucide-react";
import { Dialog } from "../components/Dialog";
import { Chip, IconButton } from "../components/ui";
import { addDays, CALENDAR_TZ, isCalendarBirthday, isCalendarRequired, pacificDay, type CalendarEvent } from "../lib/calendar";

export const labels: Record<CalendarEvent["category"], string> = {
  confirmed: "Confirmed",
  deadline: "Due",
  optional: "Optional",
  "needs-review": "Needs your review",
  reference: "For reference",
};

export const pretty = (day: string, opts: Intl.DateTimeFormatOptions = { dateStyle: "full" }) =>
  new Intl.DateTimeFormat("en-US", { ...opts, timeZone: "UTC" }).format(new Date(day + "T12:00:00Z"));
export const clock = (at: string | number, zone = false) =>
  new Intl.DateTimeFormat("en-US", { timeZone: CALENDAR_TZ, hour: "numeric", minute: "2-digit", ...(zone ? { timeZoneName: "short" as const } : {}) }).format(new Date(at));

/** A calendar's name as a person says it: the OS's own ones don't need to say "OS". */
export const calendarName = (label: string) => { const l = label.replace(/^OS /, ""); return l.charAt(0).toUpperCase() + l.slice(1); };
/** The day it's on (Pacific, like everything here). */
export const dayOf = (e: CalendarEvent) => (e.allDay ? e.start.slice(0, 10) : pacificDay(new Date(e.start)));

const unsure = (e: CalendarEvent) => e.allDay && (e.kind === "school-upload" || e.kind === "task") && e.category === "needs-review";
const through = (e: CalendarEvent) => (e.allDay && e.end && e.end > addDays(e.start, 1) ? `through ${pretty(addDays(e.end, -1), { month: "short", day: "numeric" })}` : "");
const noClock = (e: CalendarEvent) => (unsure(e) ? "Time not confirmed" : "All day");
/** Its time in full, for the opened event. */
export function when(e: CalendarEvent) {
  return e.allDay
    ? [noClock(e), through(e)].filter(Boolean).join(", ")
    : clock(e.start, true) + (e.end ? " to " + clock(e.end) : "");
}
const flag = (e: CalendarEvent) => (isCalendarRequired(e) ? "Required" : e.priority === "high" ? "High priority" : "");

/** `date`: the agenda's day at the left of its first row (null leaves the room empty under it); leave it out in a day's own list. */
export function CalendarRow({ event: e, date, today, late, done, ticking, canTick, onOpen, onTick }: {
  event: CalendarEvent; date?: string | null; today?: boolean; late: boolean; done: boolean; ticking: boolean; canTick: boolean; onOpen: () => void; onTick: () => void;
}) {
  const must = flag(e);
  const what = [calendarName(e.sourceLabel), through(e), late || e.category === "confirmed" || e.category === "needs-review" ? "" : labels[e.category]].filter(Boolean).join(" · ");
  return (
    <div className={`list-row nc-row ${done ? "done" : ""}`}>
      {date !== undefined && <span className={`nc-date ${today ? "today" : ""}`}>{date && <time dateTime={date}><b>{Number(date.slice(8))}</b>{pretty(date, { weekday: "short" })}</time>}</span>}
      <button type="button" className="nc-open" onClick={onOpen}>
        <span className={`nc-time ${unsure(e) ? "unsure" : ""}`}>{e.allDay ? noClock(e) : clock(e.start)}{!e.allDay && e.end && <><span className="sr-only"> to </span><small>{clock(e.end)}</small></>}</span>
        <span className="list-row-main">
          <span className="list-row-title">{isCalendarBirthday(e) && <Cake size={14} aria-label="Birthday" />}{e.title}</span>
          <span className="list-row-meta">
            {late && <><span className="alert-text">Late</span> · </>}
            {must && <><span className="signal-text">{must}</span> · </>}
            {e.category === "needs-review" && <><span className="signal-text">{labels[e.category]}</span> · </>}
            {what}
          </span>
        </span>
      </button>
      {e.completionKey && (
        <IconButton size="lg" className="nc-tick" role="checkbox" label={`Completed: ${e.title}`} title={done ? "Not done" : "Done"} aria-checked={done} aria-busy={ticking} aria-disabled={!canTick || ticking}
          icon={done ? <SquareCheck size={19} /> : <Square size={19} />} onClick={onTick} />
      )}
    </div>
  );
}

export function CalendarEventDetail({ event: e, onClose }: { event: CalendarEvent; onClose: () => void }) {
  const must = flag(e);
  return (
    <Dialog title={e.title} onClose={onClose} footer={e.sourceUrl ? <a className="btn" href={e.sourceUrl} target="_blank" rel="noopener noreferrer">Open the original</a> : undefined}>
      <div className="nc-detail">
        {must && <div><Chip tone="signal">{must}</Chip></div>}
        <div>{pretty(dayOf(e))}<br />{when(e)}</div>
        <div className="muted">{[calendarName(e.sourceLabel), labels[e.category], e.busy ? "Busy" : "Free"].join(" · ")}</div>
        {e.kind === "email" && <div className="signal-text">Found in an email. It isn't booked until you've checked it.</div>}
        {e.description && <div className="nc-words">{e.description}</div>}
      </div>
    </Dialog>
  );
}
