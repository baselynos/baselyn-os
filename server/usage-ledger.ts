// The AI usage ledger (Crew → AI usage → All time): every day's tokens per machine, tool, agent and model, kept for good
// on the configured NAS or in this OS's data folder, independent of chart windows.
//   • Where: "<agentFiles.root>/Usage Ledger/" (on the owner's OS, 65 - AI Agents/Usage Ledger on the NAS), one CSV per month
//     ("2026-11_ai-usage__bwos.csv") for Numbers, plus a README. Without a share, this OS keeps its ledger locally. If the NAS
//     isn't mounted nothing is written (never a local stand-in); the next run catches up while the logs still have it.
//   • What: the rows scripts/ai-spend.py hands over (`ledger`), priced at OpenRouter's rates. The first run reaches back
//     to the oldest Hermes counts (FROM); after that each run rereads the last KEEP_DAYS days.
//   • The one rule: a row only ever grows. A day still in the logs is rewritten when its count goes up; a day the logs
//     have dropped keeps its last count. Rows are never removed.
//   • Prices are kept as they were when the tokens were used: when a row grows, only its new tokens are priced, at the rate right now (`ledgerRates`), and
//     what it already cost stays. Every model's rate is kept in "model-rates__bwos.csv", a new period each time it
//     changes. Rates before the first run (2026-11-03) weren't recorded, so earlier days carry the first rates seen.
//   • OpenRouter: the account's lifetime spend and credits, read hourly from usage.ts, one row per day (the day's last
//     reading), in "<month>_openrouter-balance__bwos.csv". The difference between two days is cash spent.
//   • Plans: what the owner paid each month in monthly plans ("plan-history__bwos.csv"), so All time sets cash paid against
//     API value. This month follows Crew → AI usage's plans (usage.ts); a month the owner entered by hand is his and is
//     never changed by that. Past months are never touched except by the owner.
// All NAS access is async so a slow NAS never stalls the server. Writes are a temp file then a rename.
import { access, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, DATA } from "./config.ts";

// Installs without an agents share have their own private history. A configured
// share going offline must never create a second, conflicting local ledger.
const local = !config.agentFiles.root;
export const DIR = local ? join(DATA, "usage-ledger") : join(config.agentFiles.root, "Usage Ledger");
const STATE = join(DATA, "usage-ledger.json");
export const FROM = local ? "1970-01-01" : "2026-01-01";
const KEEP_DAYS = 45; // a Hermes conversation is counted on the day it started and can keep adding tokens for weeks
const TZ = config.jot?.timezone || "America/Los_Angeles";

const COLS = ["day", "machine", "tool", "agent", "model", "billed_via", "input", "cache_read", "cache_write", "output", "total_tokens", "api_usd_low", "api_usd_high", "priced_by", "updated_at"] as const;
const OR_COLS = ["day", "account_usage_usd", "credits_usd", "read_at"] as const;
const PLAN_COLS = ["month", "plan", "amount_usd", "source", "updated_at", "plan_id"] as const;
const FIELDS = ["input", "cache_read", "cache_write", "output"] as const;
const RATE_COLS = ["model", "catalog_id", "priced_by", "from_day", "last_seen_day", ...FIELDS, ...FIELDS.map((f) => `${f}_high`)] as const;
type Field = (typeof FIELDS)[number];
/** Dollars per 1M tokens of each kind, base and long-context tier, as scripts/ai-spend.py read them this run. */
export type Rates = Record<string, { catalogId: string; by: string; low: Record<Field, number>; high: Record<Field, number> }>;
type Row = Record<(typeof COLS)[number], string>;
export type In = { day: string; machine: string; tool: string; agent: string; model: string; billed: string; input: number; output: number; cache_read: number; cache_write: number; low: number | null; high: number | null; pricedBy: string };

type State = { backfilled: boolean; writtenAt: string | null; error: string | null; openrouterAt: string | null };
let state: State = (() => { try { return { backfilled: false, writtenAt: null, error: null, openrouterAt: null, ...JSON.parse(readFileSync(STATE, "utf8")) }; } catch { return { backfilled: false, writtenAt: null, error: null, openrouterAt: null }; } })();
const save = (patch: Partial<State>) => { state = { ...state, ...patch }; try { writeFileSync(STATE, JSON.stringify(state)); } catch {} };

const dayOf = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(t));
/** How far back the collector should count ledger rows this run (BWOS_LEDGER_SINCE); none where there's no ledger. */
export const since = () => (!DIR ? "" : state.backfilled ? dayOf(Date.now() - (KEEP_DAYS - 1) * 86_400_000) : FROM);

// ── CSV ──────────────────────────────────────────────────
const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/[\r\n]+/g, " ").replace(/"/g, '""')}"` : v);
const line = (cols: readonly string[], r: Record<string, string>) => cols.map((c) => cell(r[c] ?? "")).join(",");
function parse(text: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  let head: string[] | null = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw) continue;
    const f: string[] = [];
    let cur = "", q = false;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (q) { if (ch === '"' && raw[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === ",") { f.push(cur); cur = ""; }
      else cur += ch;
    }
    f.push(cur);
    if (!head) { head = f; continue; }
    out.push(Object.fromEntries(head.map((h, i) => [h, f[i] ?? ""])));
  }
  return out;
}
const num = (v: string | undefined) => { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) ? n : null; };
const keyOf = (r: Record<string, string>) => [r.day, r.machine, r.tool, r.agent, r.model, r.billed_via].join("\u0000");
const usageFile = (month: string) => join(DIR, `${month}_ai-usage__bwos.csv`);
const orFile = (month: string) => join(DIR, `${month}_openrouter-balance__bwos.csv`);
const planFile = () => join(DIR, "plan-history__bwos.csv");
const rateFile = () => join(DIR, "model-rates__bwos.csv");

/** The agents folder is there (the NAS is mounted). The ledger folder itself is made by the first write. */
async function nas(): Promise<boolean> {
  if (local) return true;
  try { await access(config.agentFiles.root); return true; } catch { return false; }
}
async function readRows(file: string) { try { return parse(await readFile(file, "utf8")); } catch (e: any) { if (e?.code === "ENOENT") return null; throw e; } }
async function put(file: string, text: string) { await mkdir(DIR, { recursive: true, mode: 0o700 }); await writeFile(`${file}.tmp`, text, { mode: 0o600 }); await rename(`${file}.tmp`, file); }
async function provenance(file: string, what: string) {
  const prov = `${file}.prov.yml`;
  try { await access(prov); } catch {
    await writeFile(prov, `source: agent:bruce-works-os\ntool: server/usage-ledger.ts\ncreated: ${new Date().toISOString()}\norigin_ref: ${what}\nclass: internal\n`);
  }
}
async function readme() {
  if (local) return;
  const file = join(DIR, "README.md");
  let had = "";
  try { had = await readFile(file, "utf8"); } catch {}
  if (had !== README) await put(file, README);
}

// One write at a time (a collector run and the hourly OpenRouter reading can land together).
let chain: Promise<unknown> = Promise.resolve();
const queued = <T>(fn: () => Promise<T>) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

const money = (v: number | null) => (v === null ? "" : v.toFixed(6));
function toRow(x: In, at: string): Row {
  // whole numbers as they are: a busy day's cache reads pass 2^31, so never `| 0` (it wraps them to 32 bits)
  const whole = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
  const t = { input: whole(x.input), cache_read: whole(x.cache_read), cache_write: whole(x.cache_write), output: whole(x.output) };
  return {
    day: x.day, machine: x.machine, tool: x.tool, agent: x.agent, model: x.model, billed_via: x.billed,
    input: String(t.input), cache_read: String(t.cache_read), cache_write: String(t.cache_write), output: String(t.output),
    total_tokens: String(t.input + t.cache_read + t.cache_write + t.output), api_usd_low: money(x.low), api_usd_high: money(x.high),
    priced_by: x.pricedBy, updated_at: at,
  };
}
const okRate = (r: any): r is Rates[string] => !!r && FIELDS.every((f) => Number.isFinite(r.low?.[f]) && r.low[f] >= 0 && Number.isFinite(r.high?.[f]) && r.high[f] >= 0);

/** A row that grew: its new tokens priced at the rate now, what it already cost kept. With no rate now, or an old row
 *  that was never priced or whose counts don't read, the collector's own price for the whole row is used. */
function grown(old: Record<string, string>, r: Row, rate: Rates[string] | undefined): Row {
  const was = FIELDS.map((f) => num(old[f]) ?? -1), lo = num(old.api_usd_low), hi = num(old.api_usd_high);
  if (!okRate(rate) || lo === null || was.some((v) => v < 0)) return r;
  const add = (tier: "low" | "high") => FIELDS.reduce((a, f, i) => a + (Math.max(0, Number(r[f]) - was[i]) * rate[tier][f]) / 1e6, 0);
  return { ...r, api_usd_low: money(lo + add("low")), api_usd_high: money((hi ?? lo) + add("high")) };
}

/** Each model's rate as a period: the same rate seen again moves its last day on, a new one starts a new period. */
async function recordRates(rates: unknown, day: string) {
  if (!rates || typeof rates !== "object") return;
  const had = await readRows(rateFile()), rows = had ?? [];
  let changed = false;
  for (const [model, rate] of Object.entries(rates as Rates)) {
    if (!okRate(rate)) continue;
    const last = rows.filter((x) => x.model === model).sort((a, b) => a.from_day.localeCompare(b.from_day)).at(-1);
    const same = last && FIELDS.every((f) => Math.abs((num(last[f]) ?? -1) - rate.low[f]) < 1e-9 && Math.abs((num(last[`${f}_high`]) ?? -1) - rate.high[f]) < 1e-9);
    if (same) { if (last.last_seen_day < day) { last.last_seen_day = day; changed = true; } continue; }
    const cols = Object.fromEntries(FIELDS.flatMap((f) => [[f, String(rate.low[f])], [`${f}_high`, String(rate.high[f])]]));
    rows.push({ model, catalog_id: rate.catalogId ?? "", priced_by: rate.by ?? "", from_day: day, last_seen_day: day, ...cols });
    changed = true;
  }
  if (!changed) return;
  rows.sort((a, b) => a.model.localeCompare(b.model) || a.from_day.localeCompare(b.from_day));
  await put(rateFile(), [RATE_COLS.join(","), ...rows.map((x) => line(RATE_COLS, x))].join("\n") + "\n");
  if (!had) await provenance(rateFile(), "OpenRouter's model catalog, as scripts/ai-spend.py priced each run: dollars per 1M tokens");
}
const valid = (x: any): x is In => !!x && /^\d{4}-\d{2}-\d{2}$/.test(x.day) && typeof x.model === "string" && typeof x.machine === "string" && typeof x.tool === "string";

/** Merge one collector run's rows into the monthly files: new rows go in, a row whose total grew takes its new counts
 *  (its new tokens priced at `rates`, the rest as they were), nothing is removed or shrunk. `from` is the
 *  BWOS_LEDGER_SINCE that run used (FROM = the first, full count). */
export function record(rows: unknown, from: string, rates?: unknown) {
  if (!DIR || !Array.isArray(rows)) return Promise.resolve(null);
  return queued(async () => {
    try {
      if (!(await nas())) { save({ error: "The NAS isn't mounted, so nothing was written. The next run catches up." }); return null; }
      const at = new Date().toISOString();
      const months = new Map<string, Row[]>();
      for (const x of rows) if (valid(x)) { const r = toRow(x, at); (months.get(r.day.slice(0, 7)) ?? months.set(r.day.slice(0, 7), []).get(r.day.slice(0, 7))!).push(r); }
      let added = 0, grew = 0;
      for (const [month, incoming] of [...months].sort()) {
        const file = usageFile(month), had = await readRows(file);
        const byKey = new Map((had ?? []).map((r) => [keyOf(r), r]));
        let changed = false;
        for (const r of incoming) {
          const old = byKey.get(keyOf(r));
          if (!old) { byKey.set(keyOf(r), r); added++; changed = true; }
          else if (Number(r.total_tokens) > Number(old.total_tokens)) { byKey.set(keyOf(r), grown(old, r, (rates as Rates | undefined)?.[r.model])); grew++; changed = true; }
        }
        if (!changed) continue;
        const sorted = [...byKey.values()].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
        await put(file, [COLS.join(","), ...sorted.map((r) => line(COLS, r))].join("\n") + "\n");
        if (!had) await provenance(file, "Hermes session_model_usage, Codex CLI session logs and machine usage reports: token counts only");
      }
      if (months.size) { await recordRates(rates, dayOf(Date.now())); await readme(); }
      save({ writtenAt: at, error: null, ...(from === FROM ? { backfilled: true } : {}) });
      await load();
      return { added, grew };
    } catch (e: any) {
      save({ error: `Couldn't write the ledger: ${e?.code ?? e?.message ?? e}` });
      return null;
    }
  });
}

/** Keep today's OpenRouter reading (account lifetime spend and credits); the day's last reading wins. */
export function recordOpenRouter(o: { credits: number | null; creditsUsed: number | null }) {
  if (!DIR || o.creditsUsed === null) return Promise.resolve(false);
  return queued(async () => {
    if (!(await nas())) return false;
    const at = new Date().toISOString(), day = dayOf(Date.now()), file = orFile(day.slice(0, 7));
    const had = await readRows(file);
    const rows = (had ?? []).filter((r) => r.day !== day);
    rows.push({ day, account_usage_usd: money(o.creditsUsed), credits_usd: money(o.credits), read_at: at });
    rows.sort((a, b) => a.day.localeCompare(b.day));
    await put(file, [OR_COLS.join(","), ...rows.map((r) => line(OR_COLS, r))].join("\n") + "\n");
    if (!had) await provenance(file, "OpenRouter /credits: the account's lifetime usage and credits");
    await readme();
    save({ openrouterAt: at });
    await load();
    return true;
  });
}

// ── plans paid, month by month ───────────────────────────
type PlanIn = { name: string; amount: number };
const bad = (why: string) => Object.assign(new Error(why), { code: 400 });
async function writePlans(rows: Record<string, string>[], created: boolean) {
  rows.sort((a, b) => a.month.localeCompare(b.month) || a.plan.localeCompare(b.plan));
  await put(planFile(), [PLAN_COLS.join(","), ...rows.map((r) => line(PLAN_COLS, r))].join("\n") + "\n");
  if (created) await provenance(planFile(), "Crew → AI Usage plans, and months the owner entered");
  await readme();
}

/** This month's line from the monthly plans as they stand now. A month the owner entered by hand stays his. A line is its
 *  plan's by id, so a plan given a new name keeps its one line (by name alone, the old and the new name both counted). */
export function recordPlans(plans: { id?: string; name: string; kind: string; amount: number }[]) {
  if (!DIR) return Promise.resolve(false);
  return queued(async () => {
    if (!(await nas())) return false;
    const month = dayOf(Date.now()).slice(0, 7), at = new Date().toISOString();
    const had = await readRows(planFile()), rows = had ?? [];
    if (rows.some((r) => r.month === month && r.source === "owner")) return true;
    const mine = plans.filter((p) => p.kind === "monthly" && p.amount > 0);
    const ids = new Set(plans.flatMap((p) => p.id ?? [])), free = new Set(rows.filter((r) => r.month === month));
    const take = (is: (r: Record<string, string>) => boolean) => { const r = [...free].find(is); if (r) free.delete(r); return r; };
    // Every plan finds its own line before any takes one by name: a line with no id yet, or one whose plan was taken off.
    const own = mine.map((p) => take((r) => !!p.id && r.plan_id === p.id));
    const lines = mine.map((p, i) => own[i] ?? take((r) => r.plan === p.name && !ids.has(r.plan_id)));
    let changed = false;
    for (const [i, p] of mine.entries()) {
      const old = lines[i], now = { plan: p.name, amount_usd: money(p.amount), plan_id: p.id ?? old?.plan_id ?? "" };
      const same = old?.plan === now.plan && old.amount_usd === now.amount_usd;
      if (same && (old.plan_id ?? "") === now.plan_id) continue;
      if (old) Object.assign(old, now, same ? {} : { source: "plans", updated_at: at });
      else rows.push({ month, ...now, source: "plans", updated_at: at });
      changed = true;
    }
    if (changed) { await writePlans(rows, !had); await load(); }
    return true;
  });
}

/** The owner's own months: each month given replaces whatever that month had (an empty list clears it). */
export function setPlanHistory(input: unknown) {
  if (!DIR) throw Object.assign(new Error("No usage ledger on this OS (no agents folder on the NAS)."), { code: 409 });
  if (!Array.isArray(input) || input.length > 240) throw bad("months: expected a list of { month, plans }");
  const months = new Map<string, PlanIn[]>();
  for (const m of input) {
    const month = String(m?.month ?? "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw bad(`month: ${month.slice(0, 20)} isn't YYYY-MM`);
    if (!Array.isArray(m.plans) || m.plans.length > 20) throw bad(`${month}: expected up to 20 plans`);
    const plans: PlanIn[] = [];
    for (const p of m.plans) {
      const name = String(p?.name ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 80), amount = Number(p?.amount);
      if (!name) throw bad(`${month}: a plan needs a name`);
      if (!Number.isFinite(amount) || amount < 0 || amount > 100_000) throw bad(`${month} ${name}: amount must be 0–100000`);
      if (amount > 0) plans.push({ name, amount });
    }
    months.set(month, plans);
  }
  return queued(async () => {
    if (!(await nas())) throw Object.assign(new Error("The NAS isn't mounted, so nothing was saved."), { code: 503 });
    const at = new Date().toISOString(), had = await readRows(planFile());
    const rows = (had ?? []).filter((r) => !months.has(r.month));
    for (const [month, plans] of months) for (const p of plans) rows.push({ month, plan: p.name, amount_usd: money(p.amount), source: "owner", updated_at: at });
    await writePlans(rows, !had);
    await load();
    return cache?.plans ?? null;
  });
}

// ── what Crew → AI usage shows ───────────────────────────
type Sum = { tokens: number; low: number; high: number; unpriced: number };
export type Summary = {
  available: boolean; dir: string; error: string | null; writtenAt: string | null; files: number;
  firstDay: string | null; lastDay: string | null; total: Sum;
  months: ({ month: string } & Sum)[]; models: ({ model: string } & Sum)[];
  lanes: ({ machine: string; tool: string; firstDay: string; lastDay: string } & Sum)[];
  agents: ({ agent: string } & Sum)[]; billed: ({ via: string } & Sum)[];
  openrouter: { firstDay: string; firstUsage: number; lastDay: string; lastUsage: number; credits: number | null } | null;
  plans: { total: number; firstMonth: string; months: { month: string; total: number; byPlan: Record<string, number>; owner: boolean }[] } | null;
  rates: { firstDay: string; current: Rate[]; changes: { model: string; day: string; before: Rate; after: Rate }[] } | null;
};
type Rate = { model: string; fromDay: string; lastSeen: string; by: string; input: number; output: number; cache_read: number; cache_write: number };
// Keep the original day and agent assigned by the ledger. Its all-time lanes
// also include CLI counts that may overlap T3, so never add them to T3 turns.
export type AgentDay = { day: string; name: string; source: "Device" | "Hermes"; tokens: number; cost: number | null; partial?: boolean };
let agentDays: AgentDay[] = [];
export function history() { return agentDays; }
let cache: Summary | null = null;
let loading: Promise<void> | null = null;

const zero = (): Sum => ({ tokens: 0, low: 0, high: 0, unpriced: 0 });
function bump(s: Sum, r: Record<string, string>) {
  const t = num(r.total_tokens) ?? 0, lo = num(r.api_usd_low), hi = num(r.api_usd_high);
  s.tokens += t;
  if (lo === null) s.unpriced += t; else { s.low += lo; s.high += hi ?? lo; }
}
async function load() {
  if (!DIR) return;
  let names: string[] = [];
  try { names = await readdir(DIR); } catch (e: any) {
    agentDays = [];
    cache = { ...empty(), error: e?.code === "ENOENT" ? null : state.error ?? `Couldn't read the ledger: ${e?.code ?? e}` };
    return;
  }
  const total = zero(), months = new Map<string, Sum>(), models = new Map<string, Sum>(), agents = new Map<string, Sum>(), billed = new Map<string, Sum>();
  const bySource = new Map<string, Pick<AgentDay, "day" | "source" | "name"> & Sum>();
  const lanes = new Map<string, { machine: string; tool: string; firstDay: string; lastDay: string } & Sum>();
  let firstDay: string | null = null, lastDay: string | null = null, files = 0;
  const orRows: Record<string, string>[] = [], planRows: Record<string, string>[] = [], rateRows: Record<string, string>[] = [];
  for (const f of names.sort()) {
    if (f.endsWith("_ai-usage__bwos.csv")) {
      files++;
      for (const r of (await readRows(join(DIR, f))) ?? []) {
        if (!r.day) continue;
        if (!firstDay || r.day < firstDay) firstDay = r.day;
        if (!lastDay || r.day > lastDay) lastDay = r.day;
        bump(total, r);
        const at = <T extends Sum>(m: Map<string, T>, k: string, make: () => T) => (m.get(k) ?? m.set(k, make()).get(k)!);
        bump(at(months, r.day.slice(0, 7), zero), r);
        bump(at(models, r.model, zero), r);
        if (r.agent) bump(at(agents, r.agent, zero), r);
        const source = r.tool === "Hermes" ? "Hermes" : "Device";
        const name = source === "Hermes" ? r.agent || "Hermes" : r.machine;
        bump(at(bySource, r.day + ":" + source + ":" + name, () => ({ day: r.day, source, name, ...zero() })), r);
        if (r.billed_via) bump(at(billed, r.billed_via, zero), r);
        const lane = at(lanes, `${r.machine}\u0000${r.tool}`, () => ({ machine: r.machine, tool: r.tool, firstDay: r.day, lastDay: r.day, ...zero() }));
        if (r.day < lane.firstDay) lane.firstDay = r.day;
        if (r.day > lane.lastDay) lane.lastDay = r.day;
        bump(lane, r);
      }
    } else if (f.endsWith("_openrouter-balance__bwos.csv")) {
      orRows.push(...((await readRows(join(DIR, f))) ?? []));
    } else if (f === "plan-history__bwos.csv") {
      planRows.push(...((await readRows(join(DIR, f))) ?? []));
    } else if (f === "model-rates__bwos.csv") {
      rateRows.push(...((await readRows(join(DIR, f))) ?? []));
    }
  }
  const list = <K extends string>(m: Map<string, Sum>, k: K) => [...m].map(([name, s]) => ({ [k]: name, ...s }) as { [P in K]: string } & Sum).sort((a, b) => b.low - a.low || b.tokens - a.tokens);
  const or = orRows.filter((r) => num(r.account_usage_usd) !== null).sort((a, b) => a.day.localeCompare(b.day));
  const pm = new Map<string, { month: string; total: number; byPlan: Record<string, number>; owner: boolean }>();
  for (const r of planRows) {
    const v = num(r.amount_usd);
    if (!r.month || v === null) continue;
    const m = pm.get(r.month) ?? pm.set(r.month, { month: r.month, total: 0, byPlan: {}, owner: false }).get(r.month)!;
    m.total += v;
    m.byPlan[r.plan] = (m.byPlan[r.plan] ?? 0) + v;
    if (r.source === "owner") m.owner = true;
  }
  const planMonths = [...pm.values()].filter((m) => m.total > 0).sort((a, b) => a.month.localeCompare(b.month));
  const periods = rateRows.filter((r) => r.model && r.from_day).map((r): Rate => ({ model: r.model, fromDay: r.from_day, lastSeen: r.last_seen_day, by: r.priced_by,
    input: num(r.input) ?? 0, output: num(r.output) ?? 0, cache_read: num(r.cache_read) ?? 0, cache_write: num(r.cache_write) ?? 0 }))
    .sort((a, b) => a.model.localeCompare(b.model) || a.fromDay.localeCompare(b.fromDay));
  const changes = periods.flatMap((p, i) => (i > 0 && periods[i - 1].model === p.model ? [{ model: p.model, day: p.fromDay, before: periods[i - 1], after: p }] : []));
  const current = periods.filter((p, i) => periods[i + 1]?.model !== p.model);
  agentDays = Array.from(bySource.values(), ({ day, source, name, tokens, low, unpriced }) =>
    // Keep each priced model's recorded subtotal even if another model had no rate.
    ({ day, source, name, tokens, cost: unpriced > 0 && unpriced === tokens ? null : low,
      ...(unpriced > 0 && unpriced < tokens && { partial: true }) }));
  cache = {
    available: true, dir: DIR, error: state.error, writtenAt: state.writtenAt, files, firstDay, lastDay, total,
    months: [...months].map(([month, s]) => ({ month, ...s })).sort((a, b) => a.month.localeCompare(b.month)),
    models: list(models, "model"), agents: list(agents, "agent"), billed: list(billed, "via"),
    lanes: [...lanes.values()].sort((a, b) => a.firstDay.localeCompare(b.firstDay) || b.tokens - a.tokens),
    openrouter: or.length ? { firstDay: or[0].day, firstUsage: num(or[0].account_usage_usd)!, lastDay: or.at(-1)!.day, lastUsage: num(or.at(-1)!.account_usage_usd)!, credits: num(or.at(-1)!.credits_usd) } : null,
    plans: planMonths.length ? { total: planMonths.reduce((a, m) => a + m.total, 0), firstMonth: planMonths[0].month, months: planMonths } : null,
    rates: periods.length ? { firstDay: periods.reduce((a, p) => (p.fromDay < a ? p.fromDay : a), periods[0].fromDay), current, changes: changes.sort((a, b) => b.day.localeCompare(a.day)) } : null,
  };
}
const empty = (): Summary => ({ available: true, dir: DIR, error: state.error, writtenAt: state.writtenAt, files: 0, firstDay: null, lastDay: null, total: zero(), months: [], models: [], lanes: [], agents: [], billed: [], openrouter: null, plans: null, rates: null });

/** The ledger as Crew → AI usage shows it (null where there's none, or while it's first read). */
export function summary(): Summary | null {
  if (!DIR) return null;
  if (!cache && !loading) loading = queued(load).catch(() => {}).finally(() => { loading = null; });
  return cache && { ...cache, error: state.error, writtenAt: state.writtenAt };
}
// Don’t leave a cold-start phone page without history for its entire cache
// period. Wait briefly for the first read and any count already being saved.
export async function ready() {
  summary();
  const pending = chain;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([pending, new Promise<void>((resolve) => { timer = setTimeout(resolve, 1200); })]);
  } finally { clearTimeout(timer); }
}
export const reload = () => queued(load);

const README = config.instance.stock ? `# Usage Ledger

Every day's AI use, kept for good. Baselyn OS writes these files on the Mira VM (server/usage-ledger.ts) every
30 minutes. The charts in Crew → AI Usage show 30 days; this folder keeps every day.

## Files

- \`YYYY-MM_ai-usage__bwos.csv\`: one file per month. One row per day, machine, tool, agent, model and billing route.
- \`YYYY-MM_openrouter-balance__bwos.csv\`: the OpenRouter account's lifetime spend and credits, read hourly. Each day
  keeps its last reading. The difference between two days is cash spent on OpenRouter.
- \`model-rates__bwos.csv\`: every model's rate in dollars per 1M tokens (base, and \`_high\` for long-context
  pricing), one row per period: \`from_day\` is when that rate was first seen, \`last_seen_day\` the last day it was
  used. A price change starts a new row. Rates weren't recorded before 2026-11-03, so earlier days carry the first
  rates seen.
- \`plan-history__bwos.csv\`: what each monthly plan cost, month by month. \`source\` is \`plans\` for a month taken
  from Crew → AI Usage → Your plans (this month follows them), \`owner\` for a month entered by hand (All time → Edit
  plan history), which nothing else changes. \`plan_id\` tells a plan apart from its name, so a new name isn't a second
  plan; it's blank for months entered by hand and for older months.

Open them in Numbers or Excel. Don't edit them: the OS rewrites them. NAS snapshots keep older versions.

## Columns (ai-usage)

- \`day\`: the Pacific day. Mira's agents are counted on the day a conversation started.
- \`machine\`: Mira (the VM) or the machine that sent its counts (the MacBook).
- \`tool\`: Hermes (Mira, Apollo, Jade, Otto, Vulcan), Codex CLI, Claude Code or Antigravity.
- \`agent\`: the Hermes agent. Blank for Codex CLI, Claude Code and Antigravity.
- \`model\`: the model as the tool named it.
- \`billed_via\`: how Hermes paid for it. \`openai-codex\` is the ChatGPT plan, \`openrouter\` is pay as you go, \`custom\`
  and \`xai-oauth\` are other sign-ins. Blank for Claude Code (Claude Max plan), Codex CLI (ChatGPT plan) and Antigravity (Google AI plan).
- \`input\`, \`cache_read\`, \`cache_write\`, \`output\`, \`total_tokens\`: token counts. Cache reads are context reused
  from earlier calls, so most tokens are cache reads.
- \`api_usd_low\`, \`api_usd_high\`: what those tokens would cost at OpenRouter's API rates when they were used (high
  covers long-context pricing). When a row grows, only its new tokens are priced, at the rate that day; what it
  already cost stays. Not a bill: the plans cover most of it. Blank when OpenRouter has no rate for the model.
- \`priced_by\`: \`table\` (Mira's rate table) or \`name\` (OpenRouter's catalog name).
- \`updated_at\`: when the row last changed.

## How rows change

A row only ever grows. While the logs still have that day, the row is rewritten when its count goes up. Once the logs
drop the day, the row keeps its last count. Rows are never removed.

## Where the counts start

- Mira's agents: 2026-05-06, from Hermes's own counters.
- Codex CLI on Mira: as far back as its session logs go.
- MacBook (Claude Code and Codex): 2026-10-04. Claude Code deleted its older logs after 30 days, so the first day is
  partial and nothing earlier exists.
` : `# Usage Ledger

Every day's AI use, kept for good. ${config.instance.product} writes these files (server/usage-ledger.ts) every
30 minutes. The charts in Crew → AI Usage show 30 days; this folder keeps every day.

## Files

- \`YYYY-MM_ai-usage__bwos.csv\`: one file per month. One row per day, machine, tool, agent, model and billing route.
- \`YYYY-MM_openrouter-balance__bwos.csv\`: the OpenRouter account's lifetime spend and credits, read hourly. Each day
  keeps its last reading. The difference between two days is cash spent on OpenRouter.
- \`model-rates__bwos.csv\`: every model's rate in dollars per 1M tokens (base, and \`_high\` for long-context
  pricing), one row per period: \`from_day\` is when that rate was first seen, \`last_seen_day\` the last day it was
  used. A price change starts a new row.
- \`plan-history__bwos.csv\`: what each monthly plan cost, month by month. \`source\` is \`plans\` for a month taken
  from Crew → AI Usage → Your plans (this month follows them), \`owner\` for a month entered by hand (All time → Edit
  plan history), which nothing else changes. \`plan_id\` tells a plan apart from its name, so a new name isn't a second
  plan; it's blank for months entered by hand and for older months.

Open them in Numbers or Excel. Don't edit them: the OS rewrites them.

## Columns (ai-usage)

- \`day\`: the local day (${TZ}). Hermes agents are counted on the day a conversation started.
- \`machine\`: this host or another machine that sent its counts.
- \`tool\`: Hermes, Codex CLI, Claude Code or Antigravity.
- \`agent\`: the Hermes agent. Blank for Codex CLI, Claude Code and Antigravity.
- \`model\`: the model as the tool named it.
- \`billed_via\`: how Hermes paid for it. \`openai-codex\` is the ChatGPT plan, \`openrouter\` is pay as you go, \`custom\`
  and \`xai-oauth\` are other sign-ins. Blank for Claude Code, Codex CLI and Antigravity.
- \`input\`, \`cache_read\`, \`cache_write\`, \`output\`, \`total_tokens\`: token counts. Cache reads are context reused
  from earlier calls, so most tokens are cache reads.
- \`api_usd_low\`, \`api_usd_high\`: what those tokens would cost at OpenRouter's API rates when they were used (high
  covers long-context pricing). When a row grows, only its new tokens are priced, at the rate that day; what it
  already cost stays. Not a bill: the plans cover most of it. Blank when OpenRouter has no rate for the model.
- \`priced_by\`: \`table\` (local rate table) or \`name\` (OpenRouter's catalog name).
- \`updated_at\`: when the row last changed.

## How rows change

A row only ever grows. While the logs still have that day, the row is rewritten when its count goes up. Once the logs
drop the day, the row keeps its last count. Rows are never removed.
`;
