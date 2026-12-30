// Crew → Schedules on a computer, a day at a time: what needs a look (with Run It Again), what the agents still do today
// and tomorrow, and folded under it what's done, what runs all day long and what's paused. Its list is dayPlan
// (src/lib/schedule-day.ts); every job opens the same panel as on All (src/views/schedules.tsx).
import { useState } from "react";
import { AlertTriangle, Clock, Pause, Play, Zap } from "lucide-react";
import type { SchedItem } from "../lib/api";
import { dayPlan, jobName, type Run } from "../lib/schedule-day";
import { Button, EmptyLine, FoldButton, Menu } from "../components/ui";
import type { MenuItem } from "../components/ContextMenu";
import { Face } from "./crew/list";
import { when } from "./crew-when";

export type JobAct = { act: (i: SchedItem, action: "pause" | "resume" | "run") => void; time: (i: SchedItem) => void; /** the job being told something now */ busy: string | null; can: boolean };
const keyOf = (i: SchedItem) => `${i.source}/${i.id}`;
const clock = (t: number) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const WRONG = 3; // (when the timer itself stops every job is late at once: three say it as well as forty)
const low = (s: string) => s[0].toLowerCase() + s.slice(1);

export const jobMenu = (i: SchedItem, a: JobAct): MenuItem[] => [
  { label: "Run Now", icon: <Zap size={14} />, disabled: !a.can || i.state !== "active", onClick: () => a.act(i, "run") },
  { label: "Change Time", icon: <Clock size={14} />, disabled: !a.can || i.state === "done", onClick: () => a.time(i) },
  i.state === "paused" ? { label: "Resume", icon: <Play size={14} />, disabled: !a.can, onClick: () => a.act(i, "resume") }
    : { label: "Pause", icon: <Pause size={14} />, disabled: !a.can || i.state !== "active", onClick: () => a.act(i, "pause") },
];

/** How often it runs. The row has its time already, so one time a day is only "Every day" or "Weekdays". */
const often = (i: SchedItem) => { const h = i.schedule.human.replace(/ (?:PT|MT|CT|ET|UTC)$/, ""); return / at .*(?: and |,)/.test(h) ? h : h.replace(/ at \d.*$/, ""); };
const FIRST = 10;

/** What went wrong with a job, as one line. */
function wrongLine(i: SchedItem) {
  if (i.health === "failing") return `Didn't finish${i.lastRunAt ? ` ${low(when(i.lastRunAt))}` : ""}${i.failureStreak > 1 ? `, ${i.failureStreak} times in a row` : ""}`;
  if (i.late) return `Was due ${low(when(i.nextRunAt))} and hasn't started`;
  return "It ran, but its answer couldn't be sent";
}

export function DayView({ items, now, onOpen, onAll, acts }: { items: SchedItem[]; now: number; onOpen: (i: SchedItem) => void; /** everything, only what's failing first */ onAll: (failing?: boolean) => void; acts: JobAct }) {
  const p = dayPlan(items, now);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [all, setAll] = useState(false);
  const today = all ? p.today : p.today.slice(0, FIRST + (p.today.length === FIRST + 1 ? 1 : 0));
  const row = (i: SchedItem, left: string, key = keyOf(i), meta?: string) => (
    <div key={key} className="sc-day-row">
      <button type="button" className="sc-day-open" onClick={() => onOpen(i)} title={i.name}>
        <span className="sc-day-at num">{left}</span>
        <Face profile={i.profile ?? "default"} name={i.agent} working={!!i.runningSince && i.health === "running"} />
        <span className="sc-day-words"><span className="sc-day-name ellipsis">{jobName(i.name, i.agent)}</span><span className="sc-day-meta ellipsis">{meta ?? `${i.agent} · ${often(i)}`}</span></span>
      </button>
      <span className="row-acts"><Menu label={`More for ${i.name}`} align="end" items={() => jobMenu(i, acts)} /></span>
    </div>
  );
  const run = (r: Run) => row(r.item, clock(r.at), `${keyOf(r.item)}@${r.at}`);
  const fold = (id: string, label: string, count: number, body: () => React.ReactNode) => count > 0 && (
    <section className="sc-day-fold">
      <FoldButton quiet open={!!open[id]} onToggle={(v) => setOpen((o) => ({ ...o, [id]: v }))} label={label} count={count} />
      {open[id] && body()}
    </section>
  );
  const agentsOften = p.often.filter((i) => i.source === "hermes");
  // late in the day tomorrow is what's next, so it's open then
  const showTomorrow = open.tomorrow ?? p.today.length < 4;
  return (
    <div className="sc-day">
      {p.wrong.slice(0, open.wrong ? undefined : WRONG).map((i) => (
        <div key={keyOf(i)} className="sc-wrong">
          <AlertTriangle size={18} aria-hidden />
          <button type="button" className="sc-wrong-open" onClick={() => onOpen(i)} title={i.name}>
            <span className="sc-day-name">{jobName(i.name, i.agent)}</span><span className="sc-day-meta">{i.agent} · {wrongLine(i)}</span>
          </button>
          {i.state === "active" && <Button disabled={!acts.can || acts.busy === keyOf(i)} onClick={() => acts.act(i, "run")}>{acts.busy === keyOf(i) ? "Starting…" : "Run It Again"}</Button>}
        </div>
      ))}
      {!open.wrong && p.wrong.length > WRONG && <Button kind="ghost" className="sc-day-more sc-wrong-more" onClick={() => setOpen((o) => ({ ...o, wrong: true }))}>{p.wrong.length - WRONG} More Didn't Run</Button>}
      {p.today.length > 0 ? today.map(run) : <EmptyLine>Your agents are done for today.</EmptyLine>}
      {today.length < p.today.length && <Button kind="ghost" className="sc-day-more" onClick={() => setAll(true)}>Show {p.today.length - today.length} More</Button>}
      {p.tomorrow.length > 0 && (
        <section className="sc-day-fold">
          <FoldButton quiet open={showTomorrow} onToggle={(v) => setOpen((o) => ({ ...o, tomorrow: v }))} label="Tomorrow" count={p.tomorrow.length} />
          {showTomorrow && p.tomorrow.map(run)}
        </section>
      )}
      {fold("done", "Done Today", p.done.length, () => p.done.map((r) => row(r.item, clock(r.at), undefined, `${r.item.agent}${r.item.health === "failing" ? " · Didn't finish" : ""}`)))}
      {fold("often", "Runs All Day", agentsOften.length, () => agentsOften.map((i) => row(i, "")))}
      {fold("paused", "Paused", p.paused.length, () => p.paused.map((i) => row(i, "")))}
      {p.machine.length > 0 && <p className="sc-quiet sc-day-machine">{p.machine.length === 1 ? "One of the computer's own timers isn't working." : `${p.machine.length} of the computer's own timers aren't working.`} <Button kind="ghost" size="sm" onClick={() => onAll(true)}>See {p.machine.length === 1 ? "It" : "Them"}</Button></p>}
    </div>
  );
}
