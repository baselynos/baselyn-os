// Calendar popover (click the clock): a month grid with everything the OS knows is dated —
// episode ship dates, upcoming bills, unpaid invoice due dates and Jot reminders, plus the Family and Bruce Works
// calendars (lib/family-data.ts) while Family is on, and an add-on's own dates (addons/ui.ts `calendar`: a tasking's
// due date, a bid's deadline). Click a day for everything on it, with times.
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useStore } from "../lib/store";
import { IconButton } from "../components/ui";
import { useData } from "../lib/data";
import { projectTab, api } from "../lib/api";
import { has, stock } from "../lib/instance";
import { useSchool } from "../lib/school-data";
import { isDone, ymdKey, ymdOf } from "../lib/school";
import { gridOf, useFamily } from "../lib/family-data";
import { clock, dayOf, daysOf } from "../lib/family";
import { ADDON_UIS } from "../../addons/ui";

// color: a School item is drawn in its class's colour. time: the clock time it's at ("2 PM", "All day"), shown when a
// day is picked; at: where it sorts in that day (untimed items first)
type Item = { day: string; kind: "episode" | "bill" | "invoice" | "remind" | "school" | "family" | "work" | (string & {}); label: string; sub?: string; late?: boolean; color?: string; time?: string; at?: number; open: () => void };

const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// Dates arrive as "YYYY-MM-DD" or full ISO; bucket by the local calendar day.
const toDay = (v: string | null | undefined) => {
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = new Date(v);
  return isNaN(+d) ? null : dayKey(d);
};
const KIND_LABEL = { episode: "Ship", bill: "Bill", invoice: "Invoice", remind: "Remind", school: "School", family: "Family", work: "Work" } as const;
// an add-on's own dates (addons/ui.ts `calendar`), each with its word and legend
const ADDON_CAL = ADDON_UIS.flatMap((u) => (u.calendar ? [u.calendar] : []));
const kindLabel = (k: string) => (KIND_LABEL as Record<string, string>)[k] ?? ADDON_CAL.find((c) => c.kind === k)?.kindLabel ?? "";
const CALENDARS = new Set<Item["kind"]>(["family", "work"]); // a day's own events: only listed for a picked day
const ISSUED = new Set(["sent", "open", "unpaid", "overdue"]);

function useFinanceDates(enabled: boolean) {
  const [bills, setBills] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  useEffect(() => {
    if (!enabled) return;
    api<any[]>("/os/api/finance/bills").then(setBills).catch(() => setBills([]));
    api<{ rows: any[] }>("/os/api/finance/invoices").then((r) => setInvoices(r.rows ?? [])).catch(() => setInvoices([]));
  }, [enabled]);
  return { bills, invoices };
}

export function CalendarPopover({ onClose }: { onClose: () => void }) {
  const { s, d } = useStore();
  const { projects, content, jot } = useData();
  const { bills, invoices } = useFinanceDates(!s.demo && has("finance"));
  const school = useSchool().data; // assignments and Canvas calendar events, while School is on
  const today = dayKey(new Date());
  const [month, setMonth] = useState(() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); });
  const [picked, setPicked] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const grid = gridOf(month.getFullYear(), month.getMonth());
  const fam = useFamily(grid.from, grid.to, has("family")).data; // the Family and Bruce Works calendars for these six weeks
  const addonItems = ADDON_CAL.map((c) => c.useItems(c.on())); // (a hook each, every render, in the same order)

  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.(".tb-clock")) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [onClose]);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    for (const p of has("content") ? projects : []) {
      const day = toDay(p.fields.shipDate ?? null);
      if (!day || p.status === "published") continue;
      out.push({ day, kind: "episode", label: `${p.code} ${p.title}`, sub: content?.statuses.find((x) => x.id === p.status)?.label ?? p.status,
        open: () => d({ type: "open", tab: projectTab(p) }) });
    }
    for (const b of bills) {
      const day = toDay(b.next_date);
      if (!day) continue;
      out.push({ day, kind: "bill", label: b.merchant ?? "Bill", sub: b.expected_amount ? `$${Number(b.expected_amount).toFixed(2)}` : undefined,
        open: () => { d({ type: "financeTab", tab: "bills" }); d({ type: "view", view: "finance" }); } });
    }
    for (const inv of invoices) {
      const day = toDay(inv.due_date);
      if (!day || !ISSUED.has(inv.status)) continue;
      out.push({ day, kind: "invoice", label: `${inv.invoice_number ?? ""} ${inv.client_name ?? ""}`.trim(), sub: inv.amount ? `$${inv.amount}` : undefined, late: day < today,
        open: () => d({ type: "open", tab: { id: `invoice:${inv.id}`, kind: "invoice", view: "finance", title: inv.invoice_number ?? inv.client_name, payload: { id: inv.id } } }) });
    }
    for (const r of jot?.reminders ?? []) {
      const day = toDay(r.dueAt);
      if (!day) continue;
      const t = new Date(r.dueAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
      out.push({ day, kind: "remind", label: r.text || "Reminder", sub: t, time: t.replace(":00", ""), at: Date.parse(r.dueAt),
        late: Date.parse(r.dueAt) <= Date.now(), open: () => d({ type: "jotMode", mode: "remind" }) });
    }
    if (school) {
      const by = new Map(school.courses.map((c) => [c.id, c]));
      const dayIn = (v: string) => { const p = ymdOf(v, school.tz); return p ? ymdKey(p) : null; }; // the day it's due where the owner is
      const at = (v: string) => new Date(v).toLocaleTimeString("en-US", { timeZone: school.tz, hour: "numeric", minute: "2-digit" });
      for (const a of school.assignments) {
        const day = a.dueAt ? dayIn(a.dueAt) : null;
        if (!day) continue;
        const c = by.get(a.courseId), done = isDone(a.status);
        out.push({ day, kind: "school", label: a.name, color: c?.color, sub: `${c?.code || c?.name || "Class"} · ${done ? a.status : a.allDay ? "due" : `due ${at(a.dueAt!)}`}`, late: !done && Date.parse(a.dueAt!) < Date.now(),
          time: a.allDay ? undefined : at(a.dueAt!).replace(":00", ""), at: a.allDay ? undefined : Date.parse(a.dueAt!),
          open: () => d({ type: "link", url: `/?school=${encodeURIComponent(a.id)}` }) });
      }
      for (const e of school.events) {
        const day = dayIn(e.startAt);
        if (!day) continue;
        const c = e.courseId ? by.get(e.courseId) : undefined;
        out.push({ day, kind: "school", label: e.title, color: c?.color, sub: [c?.code, e.allDay ? "all day" : at(e.startAt), e.location].filter(Boolean).join(" · "),
          time: e.allDay ? "All day" : at(e.startAt).replace(":00", ""), at: e.allDay ? undefined : Date.parse(e.startAt), open: () => d({ type: "link", url: "/?school=week" }) });
      }
    }
    // the Family calendar (an accepted outing by its own name) and Bruce Works meetings, each on every day it covers
    if (fam) {
      const held = new Map(fam.ideas.map((i) => [i.id, i.title]));
      for (const e of fam.events) {
        const label = e.cal === "family" && e.ours?.startsWith("idea:") ? held.get(e.ours.slice(5)) ?? e.title : e.title;
        for (const day of daysOf(e, fam.tz)) {
          out.push({ day, kind: e.cal === "work" ? "work" : "family", label, sub: e.cal === "work" ? stock("Bruce Works", "Work") : "Family", time: e.allDay ? "All day" : clock(e.start, fam.tz),
            at: e.allDay ? undefined : Date.parse(e.start), open: () => d({ type: "link", url: `/?family=${day}` }) });
        }
      }
    }
    for (const its of addonItems) out.push(...(its as Item[]));
    return out.sort((a, b) => a.day.localeCompare(b.day) || (a.at ?? 0) - (b.at ?? 0));
  }, [projects, content, bills, invoices, jot, today, school, fam, ...addonItems]);

  const byDay = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const it of items) m.set(it.day, [...(m.get(it.day) ?? []), it]);
    return m;
  }, [items]);

  // 6×7 grid starting on the Sunday on or before the 1st
  const cells = useMemo(() => {
    const start = new Date(month);
    start.setDate(1 - start.getDay());
    return Array.from({ length: 42 }, (_, i) => { const c = new Date(start); c.setDate(start.getDate() + i); return c; });
  }, [month]);

  const inTwoWeeks = dayKey(new Date(Date.now() + 14 * 86_400_000));
  const list = picked ? byDay.get(picked) ?? [] : items.filter((it) => !CALENDARS.has(it.kind) && ((it.day >= today && it.day <= inTwoWeeks) || (it.late && it.day < today)));
  const todays = picked ? [] : byDay.get(today) ?? [];
  // one line of the list; a day's list (`at`) leads with the time, the upcoming list with what it is and ends with the date
  const row = (it: Item, i: number, at: boolean) => (
    <button key={`${at ? "d" : "u"}${i}`} className={`cal-item ${it.late ? "late" : ""} ${at ? "at" : ""}`} onClick={() => { it.open(); onClose(); }}>
      <i className={`k-${it.kind}`} style={it.color ? { background: it.color } : undefined} />
      {at
        ? <span className="cal-time" title={it.sub}>{it.time ?? kindLabel(it.kind)}</span>
        : <span className="cal-kind" title={it.sub}>{kindLabel(it.kind)}</span>}
      <span className="ellipsis">{it.label}</span>
      {!at && <span className="cal-when">{new Date(it.day + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>}
      {at && it.time && !CALENDARS.has(it.kind) && <span className="cal-when">{kindLabel(it.kind)}</span>}
      {at && it.kind === "work" && <span className="cal-when">Work</span>}
    </button>
  );
  const listTitle = picked
    ? new Date(picked + "T12:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })
    : "Late and next 14 days";

  return (
    <div className="cal-pop" ref={ref} role="dialog" aria-label="Calendar">
      <div className="cal-head">
        <IconButton label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} icon={<ChevronLeft size={15} />} />
        <div className="cal-month">{month.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</div>
        <IconButton label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} icon={<ChevronRight size={15} />} />
        <span className="grow" />
        <button className="btn ghost sm" onClick={() => { const n = new Date(); setMonth(new Date(n.getFullYear(), n.getMonth(), 1)); setPicked(null); }}>Today</button>
        <IconButton label="Close" onClick={onClose} icon={<X size={14} />} />
      </div>
      <div className="cal-grid">
        {["S", "M", "T", "W", "T", "F", "S"].map((w, i) => <div key={i} className="cal-dow">{w}</div>)}
        {cells.map((c) => {
          const k = dayKey(c);
          const its = byDay.get(k) ?? [];
          return (
            <button key={k} className={`cal-day ${c.getMonth() !== month.getMonth() ? "out" : ""} ${k === today ? "today" : ""} ${picked === k ? "picked" : ""}`}
              onClick={() => setPicked(picked === k ? null : k)} title={its.length ? `${its.length} item${its.length > 1 ? "s" : ""}` : undefined}>
              <span>{c.getDate()}</span>
              {its.length > 0 && (
                <span className="cal-dots">
                  {[...new Map(its.map((x) => [`${x.kind}${x.color ?? ""}`, x])).values()].slice(0, 4).map((x) => <i key={`${x.kind}${x.color ?? ""}`} className={`k-${x.kind} ${its.some((y) => y.kind === x.kind && y.color === x.color && y.late) ? "late" : ""}`} style={x.color ? { background: x.color } : undefined} />)}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="cal-list">
        {/* nothing picked: today's own events with their times first, then what's late or due soon */}
        {!picked && todays.length > 0 && (
          <>
            <div className="label" style={{ marginBottom: 8 }}>Today</div>
            {todays.slice(0, 20).map((it, i) => row(it, i, true))}
            <div style={{ height: 10 }} />
          </>
        )}
        <div className="label" style={{ marginBottom: 8 }}>{listTitle}{picked && <button className="btn ghost sm" style={{ marginLeft: 8 }} onClick={() => setPicked(null)}>Show upcoming</button>}</div>
        {!list.length && <div className="dim" style={{ fontSize: 13 }}>{picked ? "Nothing on this day." : "Nothing due in the next two weeks."}</div>}
        {list.slice(0, 40).map((it, i) => row(it, i, !!picked))}
        <div className="cal-legend">
          {has("content") && <><i className="k-episode" /> Episodes </>}
          {has("finance") && <><i className="k-bill" /> Bills <i className="k-invoice" /> Invoices </>}{has("jot") && <><i className="k-remind" /> Reminders </>}{has("school") && <><i className="k-school" /> School </>}
          {has("family") && <><i className="k-family" /> Family <i className="k-work" /> Work </>}{ADDON_CAL.filter((c) => c.on()).map((c) => <span key={c.kind}><i className={`k-${c.kind}`} /> {c.legend} </span>)}
        </div>
      </div>
    </div>
  );
}
