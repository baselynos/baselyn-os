// The OS's own background loops (library capture, the NAS mirror, the Crew search index…). Each one runs through
// every() instead of a bare setInterval, so Crew → Schedules shows what really runs on this server, how often, and how
// its last pass went, reported by the loop itself rather than a hand-kept list.
// A pass returns a short note ("3 new files"), or { note, warn } when it only half worked; a throw is an error (logged
// here, once, as "<name>: message"). A tick that lands while the last pass is still going is skipped, not stacked.
// A loop that belongs to a switchable area (server/features.ts) passes `on`: while it says no, no pass runs and the loop
// isn't listed; wake() runs one right away when it says yes again.
type Result = string | void | { note: string; warn?: boolean };
export type Loop = {
  id: string; name: string; what: string; everyMs: number; since: number; nextAt: number;
  running: boolean; runs: number; skipped: number; lastStart: number | null; lastEnd: number | null;
  status: "never" | "ok" | "warn" | "error"; note: string | null; error: string | null;
};

const loops = new Map<string, Loop>();
const gates = new Map<string, { on: () => boolean; was: boolean; pass: () => Promise<void> }>();

/** Run fn every `ms` (first at `first` ms, 0 = right now, synchronously up to its first await). Timers are unref'd. */
export function every(id: string, name: string, ms: number, fn: () => Result | Promise<Result>, opts: { first?: number; what?: string; on?: () => boolean } = {}) {
  const since = Date.now();
  const active = () => !opts.on || opts.on();
  const l: Loop = {
    id, name, what: opts.what ?? "", everyMs: ms, since, nextAt: since + (opts.first ?? ms),
    running: false, runs: 0, skipped: 0, lastStart: null, lastEnd: null, status: "never", note: null, error: null,
  };
  loops.set(id, l);
  const pass = async () => {
    if (!active()) return; // its area is switched off: nothing runs
    if (l.running) { l.skipped++; return; }
    l.running = true; l.lastStart = Date.now();
    try {
      const r = await fn();
      const o = typeof r === "string" ? { note: r } : r ?? null;
      l.status = o?.warn ? "warn" : "ok"; l.note = o?.note ?? null; l.error = null;
    } catch (e: any) {
      l.status = "error"; l.note = null; l.error = String(e?.message ?? e);
      console.error(`${name}:`, l.error);
    } finally { l.running = false; l.lastEnd = Date.now(); l.runs++; }
  };
  if (opts.first !== undefined) {
    const kick = () => { l.nextAt = Math.max(l.nextAt, since + ms); pass(); };
    if (opts.first === 0) kick(); else setTimeout(kick, opts.first).unref();
  }
  // Node re-arms an interval from when its callback ran, so the next tick is "now + ms", not since + k·ms
  setInterval(() => { l.nextAt = Date.now() + ms; pass(); }, ms).unref();
  if (opts.on) gates.set(id, { on: opts.on, was: opts.on(), pass });
  return pass;
}

/** After a switch changed: every loop whose area just came on runs a pass now instead of waiting out its interval. */
export function wake() {
  for (const [id, g] of gates) {
    const is = g.on();
    if (is && !g.was) { loops.get(id)!.nextAt = Date.now() + loops.get(id)!.everyMs; void g.pass(); }
    g.was = is;
  }
}

/** The loops that are running (one whose area is switched off isn't). */
export const list = () => [...loops.values()].filter((l) => gates.get(l.id)?.on() ?? true).map((l) => ({ ...l }));
