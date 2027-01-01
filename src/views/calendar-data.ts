// What the Calendar's page and its side panel share: the dates read, the ticks, and which calendar is being shown.
import { useCallback, useMemo, useState, useSyncExternalStore } from "react"; // (what comes back keeps its identity until what it reads changes)
import type { CalendarEvent, CalendarFeed, CalendarRange } from "../lib/calendar";
import { post } from "../lib/api";
import { usePoll } from "../lib/data";
import { has, ME, VIEW_ONLY } from "../lib/instance";
import { useStore } from "../lib/store";

const DATES = "/os/api/calendar", TICKS = `${DATES}/checkoffs`, EVERY = 60_000;

/** `soon`: what's coming up, for the panel. `go`: a date the panel was asked to open. `again`: the page's own reload. */
type Shared = { feed: CalendarFeed | null; soon: CalendarEvent[]; loading: boolean; source: string; go: { day: string; event: CalendarEvent } | null; again: () => void };
let shared: Shared = { feed: null, soon: [], loading: false, source: "all", go: null, again: () => {} };
const watching = new Set<() => void>();
export const share = (change: Partial<Shared>) => { shared = { ...shared, ...change }; for (const tell of watching) tell(); };
export const useShared = () => useSyncExternalStore((tell) => { watching.add(tell); return () => watching.delete(tell); }, () => shared);

/** The owner's own, on an OS that has it. Not in the demo: these are real dates. */
export function useAllowed() {
  const { s: { demo } } = useStore();
  return !demo && !VIEW_ONLY && ME.role === "owner" && has("calendar");
}

/** The dates in a range. Another range's are never shown while this one's are on the way. */
export function useDates({ from, to }: CalendarRange, allowed: boolean) {
  const { data, error, reload } = usePoll<CalendarFeed>(`${DATES}?from=${from}&to=${to}`, EVERY, allowed);
  const [asking, setAsking] = useState(false);
  const again = useCallback(async () => { setAsking(true); await reload(); setAsking(false); }, [reload]);
  const feed = data?.range.from === from && data.range.to === to ? data : null;
  return { feed, error, again, loading: asking || (allowed && !feed && !error) };
}

/** What's ticked. A press shows at once, and goes back if it couldn't be saved. */
export function useTicks(allowed: boolean) {
  const { data, error, reload } = usePoll<{ completed: string[] }>(TICKS, EVERY, allowed);
  const [saving, setSaving] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [lost, setLost] = useState(false);
  const ticked = useMemo(() => (data ? new Set(data.completed) : null), [data]);
  const isDone = useCallback(({ completionKey: key }: CalendarEvent) => !!key && (saving.get(key) ?? !!ticked?.has(key)), [saving, ticked]);
  const again = useCallback(() => { setLost(false); void reload(); }, [reload]);
  async function press(e: CalendarEvent) {
    const key = e.completionKey;
    if (!key || !ticked || saving.has(key)) return;
    const done = !ticked.has(key);
    setLost(false);
    setSaving((m) => new Map(m).set(key, done));
    try { await post(TICKS, { key, done }); await reload(); } catch { setLost(true); }
    setSaving((m) => new Map([...m].filter(([k]) => k !== key)));
  }
  return {
    ready: !!ticked, isDone, press, again, isSaving: (e: CalendarEvent) => saving.has(e.completionKey ?? ""),
    trouble: lost ? "Couldn't save that tick." : error ? "Couldn't load your ticks." : "",
  };
}
