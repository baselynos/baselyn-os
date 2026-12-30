// AI use on other machines (the owner's MacBook): each runs scripts/bwos-usage.mjs, which counts its own Claude Code,
// Codex and Antigravity session logs into tokens per Pacific day and model, and sends only those counts here under that
// machine's agent key. The latest report per machine is kept in data/usage-devices/ (mode 600); scripts/ai-spend.py
// prices it with the same OpenRouter rates as Mira's own numbers, so Crew → AI usage shows each machine beside Mira.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./config.ts";

export const DIR = join(DATA, "usage-devices");
const TOOLS = ["claudeCode", "codexCli", "antigravity"] as const;
const FIELDS = ["input", "output", "cache_read", "cache_write"] as const;
const PER_AGENT = 4; // machines one agent key may report for
type Tool = (typeof TOOLS)[number];
type Tokens = Record<(typeof FIELDS)[number], number>;
type ByModel = Record<string, Tokens>;

const bad = (why: string) => Object.assign(new Error(why), { code: 400 });

function byModel(v: unknown, where: string): ByModel {
  if (v == null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw bad(`${where}: expected { model: token counts }`);
  const entries = Object.entries(v);
  if (entries.length > 60) throw bad(`${where}: more than 60 models`);
  const out: ByModel = {};
  for (const [model, t] of entries) {
    if (!/^[\w.:/@+-]{1,100}$/.test(model)) throw bad(`${where}: a model name has characters it can't have`);
    if (!t || typeof t !== "object") throw bad(`${where} ${model}: expected token counts`);
    const row = {} as Tokens;
    for (const f of FIELDS) {
      const n = (t as any)[f] ?? 0;
      if (!Number.isSafeInteger(n) || n < 0 || n > 1e13) throw bad(`${where} ${model} ${f}: expected a whole number of tokens`);
      row[f] = n;
    }
    out[model] = row;
  }
  return out;
}
const tools = (v: any, where: string) => Object.fromEntries(TOOLS.map((t) => [t, byModel(v?.[t], `${where} ${t}`)])) as Record<Tool, ByModel>;

// These counters overlap the CLI tools. Keep them out of tools(), the ledger, and spend totals.
const T3_PROVIDERS = ["claudeAgent", "codex", "antigravity", "other"] as const;
const T3_COUNTS = [...FIELDS, "turns", "partial", "unavailable"] as const;
export type T3Count = Record<(typeof T3_COUNTS)[number], number> & { cost: number | null };
export type T3Bucket = Partial<Record<(typeof T3_PROVIDERS)[number], T3Count>>;
type Series = Record<string, T3Bucket>;
export type T3Usage = { generatedAt: string | null; days: Series; hours: Series };
const hour = 3_600_000;
const pacific = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });

function limits(now: Date, hourly: boolean) {
  const end = hourly ? Math.floor(+now / hour) * hour : Date.parse(pacific.format(now));
  const key = (ms: number) => new Date(ms).toISOString().slice(0, hourly ? 24 : 10);
  return { first: key(end - (hourly ? 23 : 364 * 24) * hour), last: key(end) };
}

function countsOnly(raw: unknown, keys?: readonly string[]) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || (keys && Object.keys(raw).some(k => !keys.includes(k))))
    throw bad("Expected only usage counts");
  return raw as Record<string, unknown>;
}

function series(raw: unknown, date: Date, hourly: boolean, retained = false): Series {
  const rows = Object.entries(countsOnly(raw));
  if (rows.length > (hourly ? 24 : retained ? 100_000 : 365)) throw bad("T3: too many dates");
  const { first, last } = limits(date, hourly);
  const out: Series = {};
  for (const [stamp, block] of rows) {
    const ms = Date.parse(stamp);
    if (!Number.isFinite(ms) || stamp !== new Date(ms).toISOString().slice(0, hourly ? 24 : 10)
      || (hourly && ms % hour !== 0) || (!retained && stamp < first) || stamp > last) throw bad("T3: invalid date");
    const bucket: T3Bucket = {};
    const providers = countsOnly(block, T3_PROVIDERS);
    for (const provider of T3_PROVIDERS) {
      if (!Object.hasOwn(providers, provider)) continue;
      const fields = countsOnly(providers[provider], [...T3_COUNTS, "cost"]);
      const count = {} as T3Count;
      for (const f of T3_COUNTS) {
        const n = fields[f] ?? 0;
        if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > 1e13) throw bad("T3: invalid count");
        count[f] = n;
      }
      if (count.partial > count.turns || count.turns + count.unavailable > 10_000_000)
        throw bad("T3: invalid turn counts");
      const cost = fields.cost ?? null;
      if (cost !== null && (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0 || cost > 1e9))
        throw bad("T3: invalid cost");
      count.cost = cost;
      bucket[provider] = count;
    }
    out[stamp] = bucket;
  }
  return out;
}

function t3Report(raw: unknown, date: Date) {
  const obj = countsOnly(raw, ["days", "hours"]);
  return { days: series(obj.days, date, false), hours: series(obj.hours, date, true) };
}

// Only this machine's newest report contributes. A malformed or missing file never hides the others.
function* reports(now: Date) {
  if (!existsSync(DIR)) return;
  for (const entry of readdirSync(DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const report = JSON.parse(readFileSync(join(DIR, entry.name), "utf8"));
      if (!report || entry.name !== report.agent + "--" + report.device + ".json") continue;
      const date = new Date(report.generatedAt);
      if (!Number.isFinite(+date) || +date > +now + 600_000) continue;
      yield { report, date };
    } catch { /* A report may have moved or become unreadable. */ }
  }
}

const TOOL_NAMES: Record<Tool, string> = { claudeCode: "Claude Code", codexCli: "Codex CLI", antigravity: "Antigravity" };
type DeviceSeries = Record<string, Partial<Record<Tool, [number, number | null]>>>;
export type DeviceHour = { machine: string; tool: string; hour: string; tokens: number; cost: number | null };

function hourReport(raw: unknown, date: Date): DeviceSeries {
  const rows = Object.entries(countsOnly(raw));
  if (rows.length > 24) throw bad("hours: too many dates");
  const { first, last } = limits(date, true);
  const out: DeviceSeries = {};
  for (const [stamp, block] of rows) {
    const ms = Date.parse(stamp);
    if (!Number.isFinite(ms) || ms % hour !== 0 || stamp !== new Date(ms).toISOString() || stamp < first || stamp > last)
      throw bad("hours: invalid UTC hour");
    const bucket: DeviceSeries[string] = {};
    const values = countsOnly(block, TOOLS);
    for (const tool of TOOLS) {
      if (!Object.hasOwn(values, tool)) continue;
      const point = values[tool];
      if (!Array.isArray(point) || point.length !== 2) throw bad("hours: expected tokens and cost");
      const [tokens, cost] = point;
      if (!Number.isSafeInteger(tokens) || tokens <= 0 || tokens > 1e13) throw bad("hours: expected a whole token count");
      if (cost !== null && (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0 || cost > 1e9))
        throw bad("hours: invalid cost");
      bucket[tool] = [tokens, cost];
    }
    out[stamp] = bucket;
  }
  return out;
}

/** Device totals only. T3 counts are another view of some of the same tokens. */
export function deviceHours(now = new Date()): DeviceHour[] {
  const result = new Map<string, DeviceHour>();
  const { first, last } = limits(now, true);
  for (const { report, date } of reports(now)) {
    if (!report.hours || typeof report.label !== "string") continue;
    let series: DeviceSeries;
    try { series = hourReport(report.hours, date); } catch { continue; }
    for (const [stamp, bucket] of Object.entries(series)) {
      if (stamp < first || stamp > last) continue;
      for (const tool of TOOLS) {
        const point = bucket[tool];
        if (!point) continue;
        const [tokens, cost] = point;
        const key = JSON.stringify([report.label, tool, stamp]);
        const prev = result.get(key);
        if (!prev) result.set(key, { machine: report.label, tool: TOOL_NAMES[tool], hour: stamp, tokens, cost });
        else {
          prev.tokens += tokens;
          prev.cost = prev.cost === null || cost === null ? null : prev.cost + cost;
        }
      }
    }
  }
  return [...result.values()].sort((a, b) => a.hour.localeCompare(b.hour));
}

// A report recounts a year, but the owner's T3 history must survive log rotation
// and a machine sending only its CLI counts. Retain one observation per device,
// Pacific day and provider. Repeating the report must not add those turns twice.
function retainedT3(report: any) {
  const date = new Date(report.t3GeneratedAt ?? report.generatedAt);
  if (!Number.isFinite(+date)) throw bad("T3: invalid report time");
  const data = countsOnly(report.t3, ["days", "hours"]);
  return { date, days: series(data.days, date, false, true), hours: series(data.hours, date, true) };
}

function mergeT3(file: string, incoming: ReturnType<typeof t3Report> | undefined, generatedAt: Date) {
  const old = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  const prior = old?.t3 ? retainedT3(old) : undefined;
  if (!prior && !incoming) return {};
  const days = prior?.days ?? {};
  for (const [day, block] of Object.entries(incoming?.days ?? {})) {
    const bucket = days[day] ??= {};
    for (const provider of T3_PROVIDERS) {
      const next = block[provider], prev = bucket[provider];
      if (!next) continue;
      const total = (r: T3Count) => r.input + r.cache_read + r.cache_write + r.output;
      if (!prev || total(next) > total(prev) || (total(next) === total(prev) && next.turns >= prev.turns &&
          next.partial <= prev.partial && (prev.cost === null || next.cost !== null))) {
        // The reporter recounts old days with its latest catalog. Identical token
        // counts retain their first known price even if turn metadata improves.
        const same = prev && prev.input === next.input && prev.output === next.output &&
          prev.cache_read === next.cache_read && prev.cache_write === next.cache_write;
        bucket[provider] = same && prev.cost !== null ? { ...next, cost: prev.cost } : next;
      }
    }
  }
  const latest = incoming && (!prior || generatedAt >= prior.date);
  return { t3GeneratedAt: (latest ? generatedAt : prior!.date).toISOString(),
    t3: { days, hours: latest ? incoming.hours : prior!.hours } };
}

/** All retained days, but only current UTC hours, including both 1 AMs on a fall-back day. */
export function t3Usage(now = new Date()): T3Usage {
  const result: T3Usage = { generatedAt: null, days: {}, hours: {} };
  const ranges = { days: limits(now, false), hours: limits(now, true) };
  for (const { report } of reports(now)) {
    if (!report.t3) continue;
    try {
      const snapshot = retainedT3(report);
      const { date } = snapshot;
      if (!result.generatedAt || date.toISOString() > result.generatedAt) result.generatedAt = date.toISOString();
      for (const k of ["days", "hours"] as const) {
        const { first, last } = ranges[k];
        for (const [stamp, block] of Object.entries(snapshot[k])) {
          if ((k === "hours" && stamp < first) || stamp > last) continue;
          const bucket = result[k][stamp] ??= {};
          for (const provider of T3_PROVIDERS) {
            const row = block[provider];
            if (!row) continue;
            const prev = bucket[provider];
            if (!prev) { bucket[provider] = row; continue; }
            for (const f of T3_COUNTS) prev[f] += row[f];
            prev.cost = prev.cost === null || row.cost === null ? null : prev.cost + row.cost;
          }
        }
      }
    } catch { /* One missing or unreadable snapshot does not hide other devices. */ }
  }
  return result;
}

/** Keep `agent`'s latest report for one machine. Throws (code 400) on anything that isn't counts. */
export function save(agent: string, input: any): { device: string; days: number } {
  const device = String(input?.device ?? "");
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(device)) throw bad("device: lowercase letters, digits and dashes, up to 32");
  const label = String(input?.label ?? "").replace(/[^\p{L}\p{N} '’.-]/gu, "").trim().slice(0, 40) || device;
  const generatedAt = new Date(String(input?.generatedAt ?? ""));
  if (isNaN(+generatedAt) || +generatedAt > Date.now() + 10 * 60_000) throw bad("generatedAt: expected the time it was counted");
  const rawDays = input?.days ?? {};
  if (typeof rawDays !== "object" || Array.isArray(rawDays)) throw bad("days: expected { YYYY-MM-DD: { claudeCode, codexCli, antigravity } }");
  const dayKeys = Object.keys(rawDays);
  if (dayKeys.length > 62) throw bad("days: more than 62");
  const days: Record<string, Record<Tool, ByModel>> = {};
  for (const d of dayKeys) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d))) throw bad(`days: ${d.slice(0, 20)} isn't a date`);
    days[d] = tools(rawDays[d], d);
  }
  const sessions = Object.fromEntries(TOOLS.map((t) => {
    const n = input?.sessions?.[t] ?? 0;
    if (!Number.isSafeInteger(n) || n < 0 || n > 1e7) throw bad(`sessions ${t}: expected a count`);
    return [t, n];
  }));
  const hours = input?.hours == null ? undefined : hourReport(input.hours, generatedAt);
  const t3 = input?.t3 == null ? undefined : t3Report(input.t3, generatedAt);
  const name = `${agent}--${device}.json`;
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const mine = readdirSync(DIR).filter((f) => f.startsWith(`${agent}--`) && f.endsWith(".json"));
  if (!mine.includes(name) && mine.length >= PER_AGENT) throw bad(`${agent} already reports for ${PER_AGENT} machines`);
  const file = join(DIR, name);
  const report = { agent, device, label, generatedAt: generatedAt.toISOString(), receivedAt: new Date().toISOString(), window: tools(input?.window, "window"), days, sessions, ...(hours && { hours }), ...mergeT3(file, t3, generatedAt) };
  writeFileSync(`${file}.tmp`, JSON.stringify(report), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  return { device, days: dayKeys.length };
}

export const any = () => existsSync(DIR) && readdirSync(DIR).some((f) => f.endsWith(".json"));
