// What School shows, fetched once and shared: the School view, the calendar, Command's "Due soon" and the sidebar
// badge all read the same answer (GET /os/api/school), refreshed every minute while something is looking at it.
// Demo mode gets the sample (lib/demo-school.ts, through the demo router); the two never mix.
import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";
import { onDemoChange } from "./demo-mode";
import { has } from "./instance";
import { bucketOf, type Assignment, type Course, type SchoolOverview } from "./school";

type Snap = { data: SchoolOverview | null; error: string | null; at: number };
let snap: Snap = { data: null, error: null, at: 0 };
let flight: Promise<void> | null = null, watchers = 0, timer: ReturnType<typeof setInterval> | null = null;
const subs = new Set<() => void>();
const set = (next: Snap) => { snap = next; subs.forEach((f) => f()); };
onDemoChange(() => { flight = null; set({ data: null, error: null, at: 0 }); }); // the other mode's data never shows through

export function reloadSchool(): Promise<void> {
  if (!has("school")) { if (snap.data || snap.error) set({ data: null, error: null, at: 0 }); return Promise.resolve(); }
  const mine: Promise<void> = api<SchoolOverview>("/os/api/school")
    .then((data) => { if (flight === mine) set({ data, error: null, at: Date.now() }); })
    .catch((e: Error) => { if (flight === mine) set({ ...snap, error: e.message, at: Date.now() }); })
    .finally(() => { if (flight === mine) flight = null; });
  flight = mine;
  return mine;
}
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const get = () => snap;

/** School's overview, kept fresh while the component is mounted. Nothing is asked for while School is off. */
export function useSchool() {
  const s = useSyncExternalStore(subscribe, get);
  const on = has("school");
  useEffect(() => {
    if (!on) return;
    watchers++;
    if (!flight && Date.now() - snap.at > 5_000) void reloadSchool();
    timer ??= setInterval(() => { if (document.visibilityState === "visible") void reloadSchool(); }, 60_000);
    return () => { if (--watchers <= 0 && timer) { clearInterval(timer); timer = null; watchers = 0; } };
  }, [on]);
  return { data: on ? s.data : null, error: on ? s.error : null, loading: on && !s.data && !s.error, reload: reloadSchool };
}

/** The sidebar badge: what's overdue or due today. */
export const needsNow = (o: SchoolOverview | null, now = Date.now()) => (o?.assignments ?? []).filter((a) => { const b = bucketOf(a, now, o!.tz); return b === "overdue" || b === "today"; }).length;

export type DueItem = { a: Assignment; c: Course | undefined; bucket: ReturnType<typeof bucketOf> };
/** What still needs doing, soonest first, overdue at the top: Command's block, the sidebar badge. */
export function dueSoon(o: SchoolOverview | null, now = Date.now(), days = 7): DueItem[] {
  if (!o) return [];
  const by = new Map(o.courses.map((c) => [c.id, c]));
  const until = now + days * 86_400_000;
  return o.assignments.map((a) => ({ a, c: by.get(a.courseId), bucket: bucketOf(a, now, o.tz) }))
    .filter((x) => x.bucket !== "done" && x.a.dueAt && Date.parse(x.a.dueAt) <= until)
    .sort((x, y) => Date.parse(x.a.dueAt!) - Date.parse(y.a.dueAt!));
}
