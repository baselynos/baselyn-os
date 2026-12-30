// The web view and phone get this same count-only projection. T3 turns overlap
// coding-tool logs. Neither a provider turn nor a remote weekly snapshot is an
// additional ledger row. Money is estimated at the known rate or left unknown.
import type { UsageChart, UsagePoint, UsageSeries } from "../src/lib/usage-chart.ts";
import type { AgentDay, Summary } from "./usage-ledger.ts";
import type { T3Usage, T3Bucket, deviceHours } from "./usage-devices.ts";
import type { Reading as Google } from "./agy-usage.ts";
import type { Reading as Claude } from "./claude-usage.ts";
import type { Spend, fleet } from "./ai-spend.ts";

type Inputs = {
  spend: Spend | null; ledger: Summary | null; saved: AgentDay[]; t3: T3Usage;
  devices: ReturnType<typeof deviceHours>; fleet: ReturnType<typeof fleet>; google: Google | null; claude: Claude | null;
  now: Date; timeZone: string;
};
const providers = { codex: "Codex", claudeAgent: "Claude Code", antigravity: "Antigravity", other: "Other T3" };
const dayLabel = (date: string, year = true) => new Date(date + "T12:00:00Z").toLocaleDateString("en-US", {
  timeZone: "UTC", month: "short", day: "numeric", year: year ? "numeric" : undefined,
});
const stamp = (date: Date, timeZone: string) => date.toLocaleString("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
function limits({ spend, google, claude, timeZone }: Inputs) {
  const out: UsageChart["limits"] = [];
  function add(name: string, label: string, used: number, reset?: number, windowSeconds?: number) {
    if (!Number.isFinite(used)) return;
    out.push({ name, label, used: Math.max(0, Math.min(100, Math.round(used))),
      reset: reset && Number.isFinite(+new Date(reset)) ? stamp(new Date(reset), timeZone) : null,
      ...(reset && Number.isFinite(+new Date(reset)) && { resetAt: reset }),
      ...(windowSeconds && windowSeconds > 0 && Number.isFinite(windowSeconds) && { windowSeconds }) });
  }
  const q = spend?.available && spend.quota;
  if (q) {
    const plan = spend?.source === "own" ? ({ anthropic: "Claude", "openai-codex": "ChatGPT", openai: "ChatGPT" } as Record<string,string>)[q.provider] ?? "Agent plan" : "Codex";
    for (const [window, fallback] of [[q.short, "This session"], [q.weekly, "This week"]] as const) {
      if (typeof window?.usedPercent !== "number") continue;
      const hours = Math.round(window.windowSeconds / 3600);
      add(plan, hours > 0 && hours < 48 ? hours + " hours" : fallback, window.usedPercent, window.resetAt * 1000, window.windowSeconds);
    }
  }
  for (const l of claude?.limits ?? []) add("Claude", l.window === "session" ? "This session" : l.scope ? "Weekly · " + l.scope : "This week", l.used * 100, Date.parse(l.resetAt ?? ""), l.window === "weekly" ? 604800 : 18000);
  for (const g of google?.groups ?? []) for (const b of g.buckets)
    add("Google", g.name + " · " + (b.window === "weekly" ? "week" : b.window === "5h" ? "5 hours" : b.name), (1 - b.left) * 100, Date.parse(b.resetAt ?? ""), b.window === "weekly" ? 604800 : b.window === "5h" ? 18000 : undefined);
  return out;
}
function accumulate(previous: UsagePoint | undefined, next: NonNullable<UsagePoint>): UsagePoint {
  if (!previous) return next;
  const sum: NonNullable<UsagePoint> = [previous[0] + next[0], previous[1] === null && next[1] === null ? null : (previous[1] ?? 0) + (next[1] ?? 0)];
  if (previous[2] && next[2]) {
    const a = previous[2], b = next[2];
    sum[2] = [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]];
  }
  return sum;
}

export function usageChart(input: Inputs): UsageChart {
  const { now, timeZone, ledger, saved, spend, t3 } = input;
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const midnight = Date.parse(day + "T00:00:00Z");
  const days = Array.from({ length: 90 }, (_, i) => new Date(midnight - (89 - i) * 86400000).toISOString().slice(0, 10));
  const hour = Math.floor(+now / 3600000);
  const hours = Array.from({ length: 24 }, (_, i) => new Date((hour - 23 + i) * 3600000).toISOString());
  type Lane = Pick<UsageSeries, "id" | "name" | "source"> & { days: Map<string, UsagePoint>; hours: Map<string, UsagePoint>; partial: Set<string> };
  const lanes = new Map<string, Lane>();
  function lane(source: Lane["source"], name: string) {
    const id = source + ":" + name;
    if (!lanes.has(id)) lanes.set(id, { id, source, name, days: new Map(), hours: new Map(), partial: new Set() });
    return lanes.get(id)!;
  }
  for (const row of saved) if (row.day <= day) {
    const target = lane(row.source, row.name);
    target.days.set(row.day, [row.tokens, row.cost]);
    if (row.partial) target.partial.add(row.day);
  }
  for (const { hour: stamp, machine, tokens, cost } of input.devices) {
    const byHour = lane("Device", machine).hours;
    byHour.set(stamp, accumulate(byHour.get(stamp), [tokens, cost]));
    if (tokens && cost === null) lane("Device", machine).partial.add(stamp);
  }
  // The live count and NAS history describe the same agent-day. As in the
  // ledger, a truncated source may never shrink a saved count or reprice it.
  for (const key of ["activityDays", "activityHours"] as const) {
    const rows = spend?.available && spend[key];
    if (!Array.isArray(rows)) continue;
    for (const r of rows) {
      if (!Array.isArray(r)) continue;
      const [when, name, tokens, cost] = r;
      if (typeof name !== "string" || !Number.isSafeInteger(tokens) || tokens < 0 ||
          !(key === "activityHours" ? hours : days).includes(when)) continue;
      const target = lane("Hermes", name);
      const series = target[key === "activityHours" ? "hours" : "days"];
      const prior = series.get(when);
      if (prior && prior[0] >= tokens) continue;
      // Activity is priced at the latest catalog. A larger live snapshot cannot
      // price just the difference. Retain saved dollars until the ledger catches up.
      if (prior) target.partial.add(when);
      series.set(when, [tokens, prior ? prior[1] : Number.isFinite(cost) && cost >= 0 ? cost : null]);
    }
  }
  let partial = 0, unavailable = 0, firstT3 = "", lastT3 = "", t3Tokens = 0;
  for (const key of ["days", "hours"] as const) {
    for (const [when, bucket] of Object.entries(t3[key])) {
      for (const provider of Object.keys(bucket) as (keyof T3Bucket)[]) {
        const r = bucket[provider];
        if (!r) continue;
        if (key === "days") { partial += r.partial; unavailable += r.unavailable; }
        if (!r.turns) continue;
        if (key === "days" && (!firstT3 || when < firstT3)) firstT3 = when;
        const tokens = r.input + r.cache_read + r.cache_write + r.output;
        if (key === "days") { t3Tokens += tokens; if (when > lastT3) lastT3 = when; }
        lane("T3", providers[provider])[key].set(when, [tokens, r.cost, [r.input, r.cache_read, r.cache_write, r.output]]);
      }
    }
  }
  const monthSet = new Set<string>();
  for (const a of lanes.values()) for (const date of a.days.keys()) monthSet.add(date.slice(0, 7));
  const months = [...monthSet].sort();
  const all = [...lanes.values()].map(({ id, name, source, days: byDay, hours: byHour, partial }) => {
    const byMonth = new Map<string, UsagePoint>();
    const incompleteMonths = new Set<string>();
    for (const [key, point] of byDay) if (point) {
      const month = key.slice(0, 7);
      if (partial.has(key) || (point[0] && point[1] === null)) incompleteMonths.add(month);
      byMonth.set(month, accumulate(byMonth.get(month), point));
    }
    const label = source === "Device" && lanes.has("Hermes:" + name) ? name + " computer" : name;
    // Sparse indexes keep the two/three-element point format compatible with older phones.
    const marked = (axis: string[], set: Set<string>) => axis.flatMap((k, i) => set.has(k) ? [i] : []);
    const missing = { daily: marked(days, partial), hourly: marked(hours, partial), monthly: marked(months, incompleteMonths) };
    return { id, name: label, source, mine: true, ...((partial.size || incompleteMonths.size) && { missing }), daily: days.map((d) => byDay.get(d) ?? null),
      monthly: months.map((m) => byMonth.get(m) ?? null), hourly: hours.map((h) => byHour.get(h) ?? null) };
  });
  const lifetime = ledger?.firstDay && ledger.lastDay ? {
    tokens: ledger.total.tokens, first: dayLabel(ledger.firstDay), last: dayLabel(ledger.lastDay),
  } : undefined;
  const archive = ledger?.lanes.filter((a) => a.tool !== "Hermes").map((a) => ({
    name: a.machine + " · " + a.tool, tokens: a.tokens, first: dayLabel(a.firstDay), last: dayLabel(a.lastDay),
  }));
  const team = input.fleet.rows.map((row) => ({ name: row.label, tokens: row.tokens, cost: row.partial ? null : row.low }));
  const note = [
    "Only me includes all your reporting devices and local agents. Hermes counts by session start.",
    ledger?.lanes.some((l) => l.tool !== "Hermes" && !input.devices.some((d) => d.machine === l.machine)) ? "Hourly reports don’t cover every device." : "",
    !firstT3 ? "No T3 report yet." : (partial || unavailable) ? "Some T3 turns have incomplete counts." : "",
    spend?.hermes?.errors?.length ? "Some agents did not report." : "",
    ledger?.error ? "The saved ledger may be out of date." : "",
  ].filter(Boolean).join(" ");
  const history = [
    firstT3 ? "T3 records start " + dayLabel(firstT3) + "." : "",
    lifetime ? "All-time includes saved agent and coding-tool counts. T3 can overlap those tools and is never added twice." : "No saved all-time ledger is connected.",
  ].filter(Boolean).join(" ");
  const hourFormat = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric" });
  const hourLabels = hours.map((h) => hourFormat.format(new Date(h)));
  return { asOf: spend?.generatedAt || t3.generatedAt || ledger?.writtenAt || "", days: days.map((d) => dayLabel(d, false)),
    months: months.map((m) => new Date(m + "-01T12:00:00Z").toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" })),
    hours: hourLabels.map((v, i) => hourLabels[i + 1] === v || hourLabels[i - 1] === v ?
      new Date(hours[i]).toLocaleTimeString("en-US", { timeZone, hour: "numeric", timeZoneName: "short" }) : v),
    series: all.filter((s) => s.source !== "T3"), t3: all.filter((s) => s.source === "T3"),
    t3Lifetime: firstT3 ? { tokens: t3Tokens, first: dayLabel(firstT3), last: dayLabel(lastT3), partial, unavailable } : undefined,
    note, history, ...(ledger?.rates && { ratesSince: dayLabel(ledger.rates.firstDay) }), limits: limits(input), team, archive, lifetime };
}
