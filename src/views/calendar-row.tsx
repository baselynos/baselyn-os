// One dated thing in the Calendar: its row in a day or in the agenda, its tick, and what opens when it's tapped.
import { Cake, Square, SquareCheck } from "lucide-react";
import { Dialog } from "../components/Dialog";
import { Chip, IconButton } from "../components/ui";
import { CATEGORY, daysOf, isBirthday, type CalendarEvent } from "../lib/calendar";
import { TZ } from "../lib/when";

const words = (at: number, zone: string, parts: Intl.DateTimeFormatOptions) => new Date(at).toLocaleString("en-US", { timeZone: zone, ...parts });
/** A day in words: "Friday, November 6, 2026", or only the parts asked for. */
export const dayWords = (day: string, parts: Intl.DateTimeFormatOptions = { weekday: "long", month: "long", day: "numeric", year: "numeric" }) => words(Date.parse(day), "UTC", parts);
export const MONTH_DAY = { month: "short", day: "numeric" } as const;
/** A time on the owner's clock: "3:30 PM". */
export const clockWords = (at: string, parts?: Intl.DateTimeFormatOptions) => words(Date.parse(at), TZ, { hour: "numeric", minute: "2-digit", ...parts });

const through = (e: CalendarEvent) => { const { first, last } = daysOf(e); return e.allDay && last > first ? `through ${dayWords(last, MONTH_DAY)}` : ""; };
const weight = (e: CalendarEvent) => ({ required: "Required", high: "High priority", none: "" })[e.priority ?? "none"];
const whenWords = (e: CalendarEvent) => e.allDay ? ["All day", through(e)].filter(Boolean).join(", ") : clockWords(e.start, { timeZoneName: "short" }) + (e.end ? ` to ${clockWords(e.end)}` : "");

/** `date`: the agenda's day at the left of its first row (null leaves the room empty under it); leave it out in a day's own list. */
export function CalendarRow({ event: e, date, today, late, done, ticking, canTick, onOpen, onTick }: {
  event: CalendarEvent; date?: string | null; today?: boolean; late: boolean; done: boolean; ticking: boolean; canTick: boolean; onOpen: () => void; onTick: () => void;
}) {
  const must = weight(e), review = e.category === "needs-review";
  const what = [e.sourceLabel, through(e), late || review || e.category === "confirmed" ? "" : CATEGORY[e.category]].filter(Boolean).join(" · ");
  return (
    <div className={`list-row cv-row ${done ? "done" : ""}`}>
      {date !== undefined && <span className={`cv-date ${today ? "today" : ""}`}>{date && <time dateTime={date}><b>{Number(date.slice(-2))}</b>{dayWords(date, { weekday: "short" })}</time>}</span>}
      <button type="button" className="cv-open" onClick={onOpen}>
        <span className="cv-time">{e.allDay ? "All day" : clockWords(e.start)}{!e.allDay && e.end && <><span className="sr-only"> to </span><small>{clockWords(e.end)}</small></>}</span>
        <span className="list-row-main">
          <span className="list-row-title">{isBirthday(e) && <Cake size={14} aria-label="Birthday" />}{e.title}</span>
          <span className="list-row-meta">
            {late && <><span className="alert-text">Late</span> · </>}
            {must && <><span className="signal-text">{must}</span> · </>}
            {review && <><span className="signal-text">{CATEGORY[e.category]}</span> · </>}
            {what}
          </span>
        </span>
      </button>
      {e.completionKey && (
        <IconButton size="lg" className="cv-tick" role="checkbox" label={`Completed: ${e.title}`} title={done ? "Not done" : "Done"} aria-checked={done} aria-busy={ticking} aria-disabled={!canTick || ticking}
          icon={done ? <SquareCheck size={19} /> : <Square size={19} />} onClick={onTick} />
      )}
    </div>
  );
}

export function CalendarEventDetail({ event: e, onClose }: { event: CalendarEvent; onClose: () => void }) {
  const must = weight(e);
  return (
    <Dialog title={e.title} onClose={onClose} footer={e.sourceUrl && <a className="btn" href={e.sourceUrl} target="_blank" rel="noreferrer noopener">Open the original</a>}>
      <div className="cv-detail">
        {must && <div><Chip tone="signal">{must}</Chip></div>}
        <div>{dayWords(daysOf(e).first)}<br />{whenWords(e)}</div>
        <div className="muted">{[e.sourceLabel, CATEGORY[e.category], e.busy ? "Busy" : "Free"].join(" · ")}</div>
        {e.description && <div className="cv-words">{e.description}</div>}
      </div>
    </Dialog>
  );
}
