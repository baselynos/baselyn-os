// AI spend (Usage, and Command's "AI spend" card): the same numbers as Mira's 8 AM "Daily AI spend report", from
// Hermes's own collectors and OpenRouter rates (scripts/ai-spend.py), with a day-by-day split for the charts. No Mission
// Control: the old /api/ai-spend snapshots priced tokens from a hard-coded table in the weekly script and went stale.
//   • The bridge runs every 30 minutes (and on Refresh) with Hermes's Python; the last answer is kept in
//     data/ai-spend.json so a restart shows numbers at once.
//   • Codex's weekly quota is sampled each run into data/ai-spend-quota.jsonl (one line when it changes, 60 days kept):
//     the burn-down line over the week.
//   • The remote bots (the other Hermes machines) come from the latest 8 AM report's output: that job
//     probes them over SSH, so the OS never logs into another machine for this. The same run leaves their token counts
//     by model in Hermes' cache folder, which the bridge prices (`remoteBots`): what each bot's week would cost.
//   • Other machines' Claude Code and Codex (the MacBook) arrive as token counts (server/usage-devices.ts); the bridge
//     prices them like Mira's own, as `devices`.
//   • Each run's `ledger` rows go to the forever ledger on the NAS (server/usage-ledger.ts) and aren't kept here.
//   • Another person's OS has none of Mira's scripts. With a Hermes agent of its own on the machine, the bridge counts
//     that agent's use with the OS's own collectors (scripts/ai_spend_own.py) and reads the plan its sign-in is on:
//     the plan, whose account it is and its weekly limit (Robin's and Kira's AI spend "linked with
//     their subscription"). `source` in the answer says which: "report" (Mira's) or "own".
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { config, DATA, HERMES_HOME } from "./config.ts";
import * as features from "./features.ts";
import { every } from "./timers.ts";
import { DIR as DEVICES } from "./usage-devices.ts";
import * as ledger from "./usage-ledger.ts";
import { Agent, STOCK } from "./instance.ts";
import { hermesCli } from "./xai-oauth.ts";
import { childEnv, plainAddress } from "./child-env.ts";

const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "scripts", "ai-spend.py");
const PY = [join(HERMES_HOME, "hermes-agent", "venv", "bin", "python"), "python3"].find((p) => p === "python3" || existsSync(p))!;
const FILE = join(DATA, "ai-spend.json");
const QUOTA_FILE = join(DATA, "ai-spend-quota.jsonl");
const TZ = config.jot?.timezone || "America/Los_Angeles";
const SCRIPTS = process.env.BWOS_HERMES_SCRIPTS ?? [join(HERMES_HOME, "scripts"), join(HERMES_HOME, "profiles", "otto", "scripts")].join(":");
/** Each remote bot's token counts by model, left by the 8 AM report beside its Discord post; the collector prices them. */
const REMOTE_BOTS = join(HERMES_HOME, "cache", "remote-fleet-usage.json");
/** Mira's usage scripts are on this machine. */
const report = () => SCRIPTS.split(":").some((d) => existsSync(join(d, "daily_usage_pricing.py")));
/** There's something to count here: Mira's usage scripts, or on another person's OS a Hermes agent of its own. */
export const present = () => existsSync(SCRIPT) && (report() || (!STOCK && existsSync(join(HERMES_HOME, "state.db"))));

export type Spend = { available: boolean; error?: string; generatedAt?: string; [k: string]: any };
type Run = { running: boolean; startedAt: string | null; endedAt: string | null; error: string | null };

/** The price list's address as kept and shown: its origin only (scheme, host, port), never a path, query or login. A
 *  report saved before the collector did this is cut down the same way when it's read back. */
export function catalogOrigin(s: Spend | null): Spend | null {
  if (s?.catalog && typeof s.catalog === "object") {
    let o = "";
    try { const u = new URL(String(s.catalog.source)); o = u.origin === "null" ? "" : u.origin; } catch {}
    s.catalog.source = o;
  }
  return s;
}
let latest: Spend | null = (() => { try { return catalogOrigin(JSON.parse(readFileSync(FILE, "utf8"))); } catch { return null; } })();
let run: Run = { running: false, startedAt: null, endedAt: null, error: null };
let pending: Promise<Spend | null> | null = null;

/** Where the collector reads model prices (BWOS_SPEND_CATALOG; tests point it at a stand-in). Only a plain address is
 *  handed to a child (server/child-env.ts plainAddress: no user name, password, query or fragment, and it parses); any
 *  other is refused, with a log line that names the setting, never its value. */
let catalogRefused = false;
export function spendCatalog(): string | undefined {
  const v = process.env.BWOS_SPEND_CATALOG;
  if (!v || plainAddress(v)) return v || undefined;
  if (!catalogRefused) console.error("ai-spend: BWOS_SPEND_CATALOG isn't a plain address (it doesn't parse, or has a user name, password, query or fragment), so it isn't used (the collector reads the default price list)");
  catalogRefused = true;
  return undefined;
}

function collect(ledgerSince: string): Promise<Spend> {
  return new Promise((done) => {
    // the collector reads Hermes' own files for its numbers: it needs no key of the OS's (server/child-env.ts)
    const env = childEnv({ groups: ["network"], extra: {
      PYTHONDONTWRITEBYTECODE: "1", BWOS_HERMES_HOME: HERMES_HOME, BWOS_TZ: TZ, BWOS_SPEND_DAYS: "30", BWOS_LEDGER_SINCE: ledgerSince,
      BWOS_PROFILES: config.hermes.profiles.map((p) => p.id).join(","),
      BWOS_HERMES_SCRIPTS: SCRIPTS, BWOS_USAGE_DEVICES: DEVICES, BWOS_REMOTE_BOTS: REMOTE_BOTS,
      // where the model prices are read and which Hermes launcher, when this server was told (tests point both at stand-ins)
      BWOS_SPEND_CATALOG: spendCatalog(), BWOS_HERMES_CLI: process.env.BWOS_HERMES_CLI,
      // another person's OS: its agents by their own names, and the Hermes launcher its sign-in's plan is read through
      ...(STOCK ? {} : { BWOS_AGENT_NAMES: JSON.stringify(Object.fromEntries(config.hermes.profiles.map((p) => [p.id, p.name]))), BWOS_MACHINE: Agent, BWOS_HERMES_CLI: hermesCli() }),
    } });
    let out = "", err = "";
    let child;
    try { child = spawn(process.env.BWOS_SPEND_PY ?? PY, [SCRIPT], { stdio: ["ignore", "pipe", "pipe"], env }); } catch (e: any) { return done({ available: false, error: e.message }); }
    const kill = setTimeout(() => child.kill("SIGTERM"), 3 * 60_000);
    child.stdout.on("data", (d) => { if (out.length < 20_000_000) out += d; }); // the ledger's first full count is a few MB
    child.stderr.on("data", (d) => { if (err.length < 20_000) err += d; });
    child.on("error", (e) => { clearTimeout(kill); done({ available: false, error: `couldn't run the collector: ${e.message}` }); });
    child.on("close", (code) => {
      clearTimeout(kill);
      try { done(JSON.parse(out)); } catch { done({ available: false, error: code === null ? "the collector took too long" : `the collector exited ${code}${err ? `: ${err.trim().split("\n").pop()?.slice(0, 160)}` : ""}` }); }
    });
  });
}

/** Run the collector now (one at a time); keeps the last good answer if this one fails. */
export function refresh(): Promise<Spend | null> {
  if (pending) return pending;
  run = { running: true, startedAt: new Date().toISOString(), endedAt: null, error: null };
  const from = ledger.since();
  pending = collect(from).then((s) => {
    catalogOrigin(s);
    const rows = s.ledger, rates = s.ledgerRates;
    delete s.ledger;
    delete s.ledgerRates;
    // a run without OpenRouter's rates would write unpriced rows; the next one prices them
    if (s.available && s.catalog?.ok !== false) void ledger.record(rows, from, rates);
    if (s.available) {
      latest = s;
      try { writeFileSync(`${FILE}.tmp`, JSON.stringify(s)); renameSync(`${FILE}.tmp`, FILE); } catch (e: any) { console.error("ai-spend:", e?.message ?? e); }
      sampleQuota(s);
    } else if (!latest?.available) latest = s; // nothing better to show
    run = { running: false, startedAt: run.startedAt, endedAt: new Date().toISOString(), error: s.available ? null : s.error ?? "unavailable" };
    return latest;
  }).finally(() => { pending = null; });
  return pending;
}

export async function get(fresh = false): Promise<Spend | null> {
  if (!present()) return { available: false, error: STOCK ? "AI spend comes from Mira's usage scripts, which aren't on this machine." : "No Hermes agent on this machine, so there's no AI use to count here." };
  if (fresh || !latest) await refresh();
  return latest;
}
/** What was last counted, for a caller that must not start the collector (the phone's pages). Null: nothing yet. */
export const saved = (): Spend | null => (present() ? latest : null);
export const status = () => run;
/** A machine just sent its usage: price it now, unless a collection ran in the last two minutes. */
export function soon() {
  if (pending || !present() || (run.endedAt && Date.now() - Date.parse(run.endedAt) < 2 * 60_000)) return;
  void refresh();
}

// ── Codex weekly quota over time ─────────────────────────
type QuotaSample = { at: string; usedPercent: number; resetAt: number | null };
function sampleQuota(s: Spend) {
  const w = s.quota?.weekly;
  if (!w || typeof w.usedPercent !== "number") return;
  const hist = quotaHistory(), last = hist.at(-1);
  if (last && last.usedPercent === w.usedPercent && last.resetAt === w.resetAt) return;
  try {
    appendFileSync(QUOTA_FILE, JSON.stringify({ at: s.generatedAt ?? new Date().toISOString(), usedPercent: w.usedPercent, resetAt: w.resetAt ?? null }) + "\n");
    if (hist.length > 3000) writeFileSync(QUOTA_FILE, hist.slice(-2000).map((x) => JSON.stringify(x)).join("\n") + "\n");
  } catch {}
}
export function quotaHistory(days = 60): QuotaSample[] {
  try {
    const since = Date.now() - days * 86_400_000;
    return readFileSync(QUOTA_FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => Date.parse(x.at) >= since);
  } catch { return []; }
}

// ── the remote bots, from the latest 8 AM report ─────────
// Who they are, their tokens and their model come from the report's own lines. What the week would cost comes from the
// same run's counts by model, priced by the collector (`remoteBots`): only when both are from the same run (within two
// hours), so a dollar figure never sits beside another day's tokens. No price: low and high are null. `partial`: some
// of its tokens are on a model with no rate (a free one, say), so the figure leaves those out.
type Bot = { label: string; tokens: number; route: string | null; low: number | null; high: number | null; partial?: true };
export function fleet(): { asOf: string | null; rows: Bot[]; note: string | null } {
  try {
    const jobs = JSON.parse(readFileSync(join(HERMES_HOME, "cron", "jobs.json"), "utf8"));
    const list: any[] = Array.isArray(jobs) ? jobs : jobs.jobs ?? [];
    const job = list.find((j) => String(j.script ?? "").includes("daily_ai_usage_snapshot"));
    if (!job) return { asOf: null, rows: [], note: "No 8 AM usage report job on this machine." };
    const dir = join(HERMES_HOME, "cron", "output", String(job.id));
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".md")).sort().reverse().slice(0, 20)) {
      const text = readFileSync(join(dir, f), "utf8");
      const i = text.indexOf("**Remote Hermes fleet");
      if (i < 0) continue;
      const block = text.slice(i).split("\n**")[0];
      const at = text.match(/\*\*Run Time:\*\* (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/)?.[1];
      const asOf = at ? new Date(`${at.replace(" ", "T")}Z`).toISOString() : null;
      const priced = latest?.available ? latest.remoteBots : null;
      const same = !!asOf && !!priced?.asOf && Math.abs(Date.parse(priced.asOf) - Date.parse(asOf)) < 2 * 3_600_000;
      const cost = new Map<string, any>(same ? (priced.rows ?? []).map((r: any) => [String(r.label), r]) : []);
      const rows = [...block.matchAll(/^- ([^:\n]+): ([\d.,]+)M tokens; `([^`]+)`/gm)].map((m): Bot => {
        const c = cost.get(m[1].trim()), ok = !!c && c.priced === true && Number.isFinite(c.low) && Number.isFinite(c.high);
        return { label: m[1].trim(), tokens: Math.round(parseFloat(m[2].replace(/,/g, "")) * 1_000_000), route: m[3], low: ok ? c.low : null, high: ok ? c.high : null, ...(ok && c.complete !== true ? { partial: true as const } : {}) };
      });
      return { asOf, rows, note: null };
    }
    return { asOf: null, rows: [], note: "The 8 AM report hasn't listed the remote bots yet." };
  } catch { return { asOf: null, rows: [], note: null }; }
}

// ── what other views need ────────────────────────────────
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** Command's card: 7-day API-equivalent by lane and the Codex quota. */
export function summary() {
  const s = latest;
  if (!s?.available) return s ? { available: false, error: s.error ?? "unavailable" } : null;
  const lane = (x: any) => ({ low: n(x?.low), high: n(x?.high), tokens: n(x?.tokens), complete: x?.complete !== false });
  const hermes = lane(s.hermes), claude = lane(s.claudeCode), cli = lane(s.codexCli);
  const devices = (s.devices ?? []).map((d: any) => ({
    id: d.id, label: d.label,
    low: n(d.claudeCode?.low) + n(d.codexCli?.low) + n(d.antigravity?.low),
    high: n(d.claudeCode?.high) + n(d.codexCli?.high) + n(d.antigravity?.high),
    tokens: n(d.claudeCode?.tokens) + n(d.codexCli?.tokens) + n(d.antigravity?.tokens),
  }));
  return {
    available: true, generatedAt: s.generatedAt, hermes, claudeCode: { ...claude, available: !!s.claudeCode?.available }, codexCli: { ...cli, available: !!s.codexCli?.available }, devices,
    total: { low: hermes.low + claude.low + cli.low + devices.reduce((a: number, d: any) => a + d.low, 0), high: hermes.high + claude.high + cli.high + devices.reduce((a: number, d: any) => a + d.high, 0) },
    quota: s.quota ?? null,
  };
}
/** Everything priced in the last 7 days, low end: Mira's three lanes and every other machine. */
const total7 = (s: Spend) => n(s.hermes?.low) + n(s.claudeCode?.low) + n(s.codexCli?.low) + (s.devices ?? []).reduce((a: number, d: any) => a + n(d.claudeCode?.low) + n(d.codexCli?.low) + n(d.antigravity?.low), 0);
/** The day-by-day numbers the report has (each day's lanes and models, low and high), oldest first, for the overnight review. */
export const daily = (): { date: string; lanes?: Record<string, { low?: number }>; models?: Record<string, { low?: number }> }[] => (latest?.available && Array.isArray((latest as any).daily) ? (latest as any).daily : []);
/** 7-day API-equivalent (low end) per Hermes profile id, for the roster. */
export function agentCosts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of latest?.hermes?.agents ?? []) out[a.profile === "mira/default" ? "default" : a.profile] = n(a.low);
  return out;
}

every("ai-spend", "AI spend", 30 * 60_000, async () => {
  const s = await refresh();
  if (!s?.available) throw new Error(s?.error ?? "unavailable");
  return `7 days: $${Math.round(total7(s))}+ at API prices`;
}, { first: 20_000, what: "Hermes, Claude Code and Codex usage priced at OpenRouter rates, and the Codex quota", on: () => features.on("usage") && present() });
