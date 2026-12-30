// Shared with the paired app. Null means unreported, never a zero invented for a chart.
export type UsageScope = 'All' | 'Only me' | 'T3' | 'Hermes';
export type UsagePeriod = '24h' | '7d' | '30d' | '90d' | 'All';
export type UsageMetric = 'Tokens' | 'Cost';
export type UsageSort = 'Highest' | 'Lowest' | 'Name';
export type TokenParts = [input: number, cached: number, written: number, output: number];
export type UsagePoint = [number, number | null, TokenParts?] | null;
export type UsageSeries = {
  id: string; name: string; source: 'T3' | 'Hermes' | 'Device'; mine: boolean;
  daily: UsagePoint[]; hourly: UsagePoint[]; monthly: UsagePoint[];
  missing?: { daily: number[]; hourly: number[]; monthly: number[] };
};
export type UsageChart = {
  asOf: string; days: string[]; hours: string[]; months: string[]; series: UsageSeries[]; t3?: UsageSeries[];
  limits: { name: string; label: string; used: number; reset: string | null; resetAt?: number; windowSeconds?: number }[];
  ratesSince?: string;
  team: { name: string; tokens: number; cost: number | null }[];
  note: string; history?: string;
  lifetime?: { tokens: number; first: string; last: string };
  t3Lifetime?: { tokens: number; first: string; last: string; partial: number; unavailable: number };
  archive?: { name: string; first: string; last: string; tokens: number }[];
};

const valid = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const word = (s: unknown) => typeof s === 'string' && s.length <= 512;
const labels = (x: unknown, max: number) => Array.isArray(x) && x.length <= max && x.every(word);
const indexes = (x: unknown, size: number) => Array.isArray(x) && x.length <= size &&
  x.every(i => Number.isInteger(i) && i >= 0 && i < size);
const points = (x: unknown, size: number) => Array.isArray(x) && x.length === size && x.every((p) =>
  p === null || (Array.isArray(p) && valid(p[0]) && (p[1] === null || valid(p[1])) &&
    (p.length === 2 || (p.length === 3 && Array.isArray(p[2]) && p[2].length === 4 && p[2].every(valid) &&
      p[2].reduce((a: number, b: number) => a + b, 0) === p[0]))));

export function isUsageChart(value: unknown): value is UsageChart {
  const c = value as UsageChart;
  if (!c || !Array.isArray(c.series) || (c.t3 !== undefined && !Array.isArray(c.t3))) return false;
  const all = [...c.series, ...(c.t3 ?? [])];
  return (c.ratesSince === undefined || word(c.ratesSince)) && word(c.asOf) && word(c.note) && (c.history === undefined || word(c.history)) &&
    labels(c.days, 90) && labels(c.hours, 24) && labels(c.months, 240) &&
    all.length <= 128 && all.every((s) => !!s && word(s.id) && word(s.name) &&
      (s.source === 'T3' || s.source === 'Hermes' || s.source === 'Device') && typeof s.mine === 'boolean' &&
      (s.missing === undefined || (!!s.missing && indexes(s.missing.daily, c.days.length) &&
        indexes(s.missing.hourly, c.hours.length) && indexes(s.missing.monthly, c.months.length))) &&
      points(s.daily, c.days.length) && points(s.hourly, c.hours.length) && points(s.monthly, c.months.length)) &&
    new Set(all.map((s) => s.id)).size === all.length &&
    Array.isArray(c.limits) && c.limits.every((l) => !!l && word(l.name) && word(l.label) && valid(l.used) && l.used <= 100 &&
      (l.resetAt === undefined || valid(l.resetAt)) && (l.windowSeconds === undefined || valid(l.windowSeconds)) && (l.reset === null || word(l.reset))) &&
    Array.isArray(c.team) && c.team.every((t) => !!t && word(t.name) && valid(t.tokens) && (t.cost === null || valid(t.cost))) &&
    (c.lifetime === undefined || (!!c.lifetime && valid(c.lifetime.tokens) && word(c.lifetime.first) && word(c.lifetime.last))) &&
    (c.t3Lifetime === undefined || (!!c.t3Lifetime && valid(c.t3Lifetime.tokens) && word(c.t3Lifetime.first) &&
      word(c.t3Lifetime.last) && valid(c.t3Lifetime.partial) && valid(c.t3Lifetime.unavailable))) &&
    (c.archive === undefined || (Array.isArray(c.archive) && c.archive.every((a) => !!a && word(a.name) && word(a.first) && word(a.last) && valid(a.tokens))));
}

// T3 is another view of activity that may already be in the device logs.
export function usageView(data: UsageChart, scope: UsageScope): UsageChart {
  if (scope === 'All') return data;
  const series = scope === 'T3' ? data.t3 ?? [] : data.series.filter((s) => scope === 'Only me' ? s.mine : s.source === 'Hermes');
  if (scope !== 'T3') return { ...data, series, team: [] };
  // Earlier Hermes activity must not shift the first date on the T3 chart.
  const start = data.months.findIndex((_, i) => series.some(row => row.monthly[i] !== null));
  const skip = start < 0 ? data.months.length : start;
  return { ...data, lifetime: data.t3Lifetime, months: data.months.slice(skip),
    series: series.map(row => ({ ...row, monthly: row.monthly.slice(skip),
      ...(row.missing && { missing: { ...row.missing, monthly: row.missing.monthly.filter(i => i >= skip).map(i => i - skip) } }) })), team: [] };
}

function sum(values: (number | null)[]) {
  let n: number | null = null;
  for (const v of values) if (v !== null) n = (n ?? 0) + v;
  return n;
}
export function usageSummary(data: UsageChart, period: UsagePeriod, metric: UsageMetric, sort: UsageSort, hidden: string[]) {
  const from = period === '24h' || period === 'All' ? 0 : -parseInt(period, 10);
  const axis = period === '24h' ? data.hours : period === 'All' ? data.months : data.days;
  const labels = axis.slice(from);
  const rows = data.series.map(({ hourly, daily, monthly, ...row }) => {
    const slice = (period === '24h' ? hourly : period === 'All' ? monthly : daily).slice(from);
    const values = slice.map((p) => p?.[metric === 'Tokens' ? 0 : 1] ?? null);
    const tokens = sum(slice.map((p) => p?.[0] ?? null));
    const cost = sum(slice.map((p) => p?.[1] ?? null));
    return { ...row, values, points: slice, hidden: hidden.includes(row.id), tokens, cost, total: metric === 'Tokens' ? tokens : cost,
      partial: !!row.missing?.[period === '24h' ? 'hourly' : period === 'All' ? 'monthly' : 'daily']
        .some(i => i >= axis.length - slice.length) || slice.some((p) => !!p && p[0] > 0 && p[1] === null) };
  }).sort((a, b) => {
    const byName = a.name.localeCompare(b.name);
    if (sort === 'Name') return byName;
    if (a.total === null || b.total === null) return Number(a.total === null) - Number(b.total === null) || byName;
    return (sort === 'Lowest' ? a.total - b.total : b.total - a.total) || byName;
  });
  const visible = rows.filter((r) => !r.hidden);
  const peak = Math.max(0, ...labels.map((_, i) => sum(visible.map((r) => r.values[i])) ?? 0));
  return { labels, rows, peak, total: sum(visible.map((r) => r.total)), partial: metric === 'Cost' && visible.some((r) => r.partial) };
}

// Never infer the breakdown of an older report that only recorded a total.
export function tokenBreakdown(summary: ReturnType<typeof usageSummary>, selected: number | null) {
  const points = summary.rows.filter(r => !r.hidden).flatMap(r => selected === null ? r.points : [r.points[selected]])
    .filter((p): p is NonNullable<UsagePoint> => !!p);
  if (!points.length || points.some(p => !p[2])) return [];
  return ['Uncached input', 'Cached input', 'Cache writes', 'Output'].map((name, i) =>
    ({ name, tokens: points.reduce((n, p) => n + p[2]![i], 0) }));
}

export function formatUsage(value: number | null, metric: UsageMetric) {
  if (value === null || !valid(value)) return '—';
  if (metric === 'Cost') return value > 0 && value < 0.01 ? '<$0.01' : '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  for (const [n, suffix] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const)
    if (value >= n) return String(Number((value / n).toFixed(2))) + suffix;
  return String(value);
}

// The marker is the allowance that would remain at an even pace. Never
// derive a window from a translated label or infer a date from a display string.
export function limitReading(limit: UsageChart['limits'][number], now: number) {
  const left = Math.max(0, Math.min(100, 100 - Math.round(limit.used)));
  const seconds = limit.resetAt ? (limit.resetAt - now) / 1000 : null;
  const marker = seconds !== null && seconds > 0 && limit.windowSeconds && seconds <= limit.windowSeconds
    ? 100 * seconds / limit.windowSeconds : null;
  const pace = marker === null ? '' : Math.abs(left - marker) < 1 ? 'On pace' : left > marker ? 'Under pace' : 'Over pace';
  const minutes = Math.max(1, Math.ceil((seconds ?? 0) / 60));
  const hours = Math.floor(minutes / 60);
  const wait = hours >= 24 ? Math.floor(hours / 24) + 'd' + (hours % 24 ? ' ' + hours % 24 + 'h' : '')
    : hours ? hours + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '') : minutes + 'm';
  const reset = seconds === null ? limit.reset ? 'Resets ' + limit.reset : 'Reset time unavailable'
    : seconds <= 0 ? 'Awaiting new reading' : 'Resets in ' + wait;
  return { left, marker, pace, reset };
}

export function costBasis(data: UsageChart, period: UsagePeriod, scope: UsageScope) {
  if (scope === 'T3') return 'T3 estimates use the rates available when each report was made.';
  if (period === '24h') return 'Hourly estimates use the rates available when reported.';
  return data.ratesSince ? 'Saved model rates since ' + data.ratesSince + '. Earlier estimates use the first rates recorded.'
    : 'Estimated from reported model prices. Actual charges may differ.';
}

// Practice only. Never substitute example activity for a missing report.
export function demoChart(): UsageChart {
  const time = Date.now();
  const days = Array.from({ length: 90 }, (_, i) => new Date(time - (89 - i) * 86400000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
  const hours = Array.from({ length: 24 }, (_, i) => new Date(time - (23 - i) * 3600000).toLocaleTimeString('en-US', { hour: 'numeric' }));
  const months = Array.from({ length: 6 }, (_, i) => { const d = new Date(time); d.setDate(1); d.setMonth(d.getMonth() - (5 - i)); return d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }); });
  const series = ['Laptop', 'Desktop', 'Nova', 'Scout', 'Skye'].map((name, i): UsageSeries => {
    const make = (n: number, scale: number): UsagePoint[] => Array.from({ length: n }, (_, j) => {
      const tokens = Math.floor((1.04 + Math.sin((i + 1) * (j + 3) * 3.6)) * scale / (i + 1));
      return [tokens, tokens * (1 + i) * 0.000001];
    });
    return { id: 'p' + i, name, source: i < 2 ? 'Device' : 'Hermes', mine: true, daily: make(90, 4600000), hourly: make(24, 190000), monthly: make(6, 135000000) };
  });
  const sample = (points: UsagePoint[]): UsagePoint[] => points.map(p => {
    if (!p) return null;
    const unit = Math.floor(p[0] / 20);
    return [p[0], p[1], [unit * 3, unit * 14, unit, p[0] - unit * 18]];
  });
  const t3: UsageSeries[] = series.slice(0, 2).map((row, i) => ({ ...row, id: 'turn' + i, name: i ? 'Claude Code' : 'Codex',
    source: 'T3', daily: sample(row.daily), monthly: sample(row.monthly), hourly: sample(row.hourly) }));
  return { days, hours, months, asOf: new Date(time).toISOString(), series,
    t3, t3Lifetime: { tokens: t3.flatMap(r => r.monthly).reduce((n, p) => n + (p?.[0] ?? 0), 0), first: months[0], last: days[89], partial: 0, unavailable: 0 },
    team: [{ name: 'Robin', tokens: 4200100, cost: 7.9 }, { name: 'Sam', tokens: 2013400, cost: null }], lifetime: { tokens: 1734283165, first: months[0], last: days[89] }, note: 'Practice · Sample activity',
    limits: [
      { name: 'Codex', label: 'This week', used: 62, reset: 'Friday', resetAt: time + 3.5 * 86400000, windowSeconds: 604800 },
      { name: 'Claude', label: 'Weekly · All models', used: 35, reset: 'Thursday', resetAt: time + 4 * 86400000, windowSeconds: 604800 },
      { name: 'Claude', label: 'This session', used: 18, reset: '3 PM', resetAt: time + 7200000, windowSeconds: 18000 },
    ] };
}
