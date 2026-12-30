// What Family shows, fetched per month grid and shared: the Family view and the clock calendar ask for the same six
// weeks (GET /os/api/family/month), so opening one after the other costs nothing. Refreshed every minute while something
// is looking, and every few seconds while the family agent is planning an accepted idea, or (on a family copy) while an
// answer is on its way to the owner's OS. Demo mode gets the sample
// (lib/demo-family.ts, through the demo router); the two never mix.
import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";
import { onDemoChange } from "./demo-mode";
import { has } from "./instance";
import { addDays, looking, planning, type Month } from "./family";

type Snap = { data: Month | null; error: string | null; at: number };
const EMPTY: Snap = { data: null, error: null, at: 0 };
const snaps = new Map<string, Snap>();
const flights = new Map<string, Promise<void>>();
const subs = new Set<() => void>();
let rev = 0;
const bump = () => { rev++; subs.forEach((f) => f()); };
onDemoChange(() => { snaps.clear(); flights.clear(); bump(); });

const pad = (n: number) => String(n).padStart(2, "0");
/** The six weeks a month grid shows: from the Sunday on or before the 1st. */
export function gridOf(year: number, month: number) {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - first.getDay());
  const from = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
  return { from, to: addDays(from, 42) };
}

export function reloadFamily(from: string, to: string, fresh = false): Promise<void> {
  const key = `${from}|${to}`;
  if (!has("family")) return Promise.resolve();
  const mine: Promise<void> = api<Month>(`/os/api/family/month?from=${from}&to=${to}${fresh ? "&fresh=1" : ""}`)
    .then((data) => { if (flights.get(key) === mine) { snaps.set(key, { data, error: null, at: Date.now() }); bump(); } })
    .catch((e: Error) => { if (flights.get(key) === mine) { snaps.set(key, { ...(snaps.get(key) ?? EMPTY), error: e.message, at: Date.now() }); bump(); } })
    .finally(() => { if (flights.get(key) === mine) flights.delete(key); });
  flights.set(key, mine);
  return mine;
}
/** After a change: every month that's been looked at is asked again (an idea or event can show in two grids). */
export function reloadAllFamily() {
  return Promise.all([...snaps.keys()].map((k) => { const [f, t] = k.split("|"); return reloadFamily(f, t, true); }));
}
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** One month grid's events, ideas and coming-up notes, kept fresh while mounted. Nothing is asked while Family is off. */
export function useFamily(from: string, to: string, enabled = true) {
  useSyncExternalStore(subscribe, () => rev);
  const on = has("family") && enabled;
  const key = `${from}|${to}`;
  const s = snaps.get(key) ?? EMPTY;
  const busy = !!s.data?.ideas.some((i) => planning(i)) || !!s.data?.wishes?.some((w) => looking(w)) || !!s.data?.copy?.pending.length;
  useEffect(() => {
    if (!on) return;
    const cur = snaps.get(key);
    if (!flights.has(key) && (!cur || Date.now() - cur.at > 15_000)) void reloadFamily(from, to);
    const t = setInterval(() => { if (document.visibilityState === "visible") void reloadFamily(from, to); }, busy ? 6_000 : 60_000);
    return () => clearInterval(t);
  }, [on, key, busy]);
  return { data: on ? s.data : null, error: on ? s.error : null, loading: on && !s.data && !s.error, reload: (fresh = false) => reloadFamily(from, to, fresh) };
}
