// Usage (Crew → Usage): what the fleet's AI use would cost at API prices vs what the owner actually pays.
//   • AI spend: server/ai-spend.ts — the same numbers as Mira's 8 AM "Daily AI spend report" (Hermes agents, Claude
//     Code and Codex CLI at OpenRouter rates, the Codex weekly quota), with a day-by-day split for the charts, and the
//     remote bots as that report found them. (The old Mission Control /api/ai-spend snapshots are gone.)
//   • Plans: the owner's subscriptions / credits, editable in the UI, stored in data/usage-plans.json (app-owned).
//   • OpenRouter: live spend from its key API, using the OPENROUTER_API_KEY Hermes already has (never sent to the browser).
//   • Google (Antigravity), where Studio's Google engine is set up: the plan's limits and what the OS ran on it
//     (server/agy-usage.ts). Not priced: Google publishes no price for an AI Pro picture.
//   • Claude: the plan's limits from Claude Code's own /usage (server/claude-usage.ts; no model call), where Claude Code
//     is installed and has answered. Its tokens are the Claude Code lanes above.
//   • xAI (Grok), where Studio → Video's xAI engine is set up: the clips made on the owner's SuperGrok sign-in, from Studio
//     → Video's own jobs. xAI publishes no allowance for that sign-in, so how much is left isn't shown, only said.
//   • All time: the forever ledger on the NAS (server/usage-ledger.ts), every day since counting began, OpenRouter's
//     account spend read into it once an hour, and the plans paid month by month (this month follows Plans; the owner
//     enters past months himself).
//   • Refresh: runs the AI spend collector now.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, DATA, HERMES_HOME } from "./config.ts";
import * as aiSpend from "./ai-spend.ts";
import * as features from "./features.ts";
import * as ledger from "./usage-ledger.ts";
import { deviceHours, t3Usage } from "./usage-devices.ts";
import { usageChart } from "./usage-chart.ts";
import { every } from "./timers.ts";
import * as googleUsage from "./agy-usage.ts";
import * as claudeUsage from "./claude-usage.ts";
import * as video from "./video.ts";
import { NO_ALLOWANCE, xaiVideoOn } from "./xai-oauth.ts";
import { STOCK } from "./instance.ts";
import { secret } from "./child-env.ts";

export type Plan = { id: string; name: string; kind: "monthly" | "prepaid" | "payg"; amount: number; note?: string };

const PLANS_FILE = join(DATA, "usage-plans.json");
// The owner's own subscriptions, as a starting point on his OS; anyone else starts with none and adds theirs
const DEFAULT_PLANS: Plan[] = !STOCK ? [] : [
  { id: "claude", name: "Claude Max", kind: "monthly", amount: 200 },
  { id: "chatgpt", name: "ChatGPT Pro", kind: "monthly", amount: 200 },
  { id: "openrouter", name: "OpenRouter", kind: "payg", amount: 0, note: "Pay as you go. Live spend comes from its API." },
  { id: "xai", name: "xAI Grok (speech-to-text)", kind: "prepaid", amount: 50, note: "Prepaid credit. xAI doesn't report usage to a normal key." },
];

export function plans(): Plan[] {
  try { return JSON.parse(readFileSync(PLANS_FILE, "utf8")); } catch { return DEFAULT_PLANS; }
}

export function savePlans(input: unknown): Plan[] {
  if (!Array.isArray(input)) throw new Error("plans must be a list");
  const had = plans();
  const out: Plan[] = input.slice(0, 20).map((p: any, i) => {
    const kind = ["monthly", "prepaid", "payg"].includes(p?.kind) ? p.kind : "monthly";
    const amount = Number(p?.amount);
    if (!String(p?.name ?? "").trim()) throw new Error(`plan ${i + 1} needs a name`);
    if (!Number.isFinite(amount) || amount < 0 || amount > 100_000) throw new Error(`plan ${i + 1}: amount must be 0–100000`);
    const name = String(p.name).trim().slice(0, 80);
    // The plan history knows a plan by its id, so one sent without an id keeps its own and never gets another plan's.
    const id = String(p.id || had.find((h) => h.name === name)?.id || `plan-${Date.now()}-${i}`).slice(0, 40);
    return { id, name, kind, amount, note: p.note ? String(p.note).slice(0, 200) : undefined };
  });
  writeFileSync(PLANS_FILE, JSON.stringify(out, null, 2));
  void ledger.recordPlans(out);
  return out;
}
export const savePlanHistory = (months: unknown) => ledger.setPlanHistory(months);

// ── OpenRouter live spend ────────────────────────────────
function envKey(name: string): string {
  const set = secret(name);
  if (set) return set;
  try {
    const line = readFileSync(join(HERMES_HOME, ".env"), "utf8").split("\n").find((l) => l.startsWith(`${name}=`));
    return line ? line.slice(name.length + 1).trim().replace(/^["']|["']$/g, "") : "";
  } catch { return ""; }
}

let orCache: { at: number; value: any } = { at: 0, value: null };
async function openrouter(fresh = false) {
  if (!fresh && Date.now() - orCache.at < 10 * 60_000 && orCache.value) return orCache.value;
  const key = envKey("OPENROUTER_API_KEY");
  if (!key) return { ok: false, error: "No OpenRouter key on this host" };
  const get = async (path: string) => {
    const r = await fetch(`https://openrouter.ai/api/v1${path}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`OpenRouter ${path} ${r.status}`);
    return (await r.json())?.data ?? null;
  };
  const [k, c] = await Promise.allSettled([get("/key"), get("/credits")]);
  const kv: any = k.status === "fulfilled" ? k.value : null;
  const cv: any = c.status === "fulfilled" ? c.value : null;
  const num = (v: any) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const value = {
    ok: !!(kv || cv),
    error: !kv && !cv ? String((k as any).reason?.message ?? (c as any).reason?.message ?? "unavailable") : null,
    usageTotal: num(kv?.usage), usageDaily: num(kv?.usage_daily), usageWeekly: num(kv?.usage_weekly), usageMonthly: num(kv?.usage_monthly),
    limit: num(kv?.limit), limitRemaining: num(kv?.limit_remaining),
    credits: num(cv?.total_credits), creditsUsed: num(cv?.total_usage),
  };
  orCache = { at: Date.now(), value };
  return value;
}

// OpenRouter only shows 30 days of activity; its account total read once an hour into the ledger keeps the cash on record.
every("usage-ledger-openrouter", "OpenRouter spend → usage ledger", 60 * 60_000, async () => {
  const o = await openrouter(true);
  if (!o.ok) throw new Error(o.error ?? "OpenRouter didn't answer");
  if (!(await ledger.recordOpenRouter(o))) throw new Error(o.creditsUsed === null ? "OpenRouter gave no account total" : "not written: the NAS isn't mounted");
  return `$${o.creditsUsed.toFixed(2)} spent on OpenRouter in all`;
}, { first: 90_000, what: "OpenRouter’s account spend, one reading a day kept in the usage ledger", on: () => features.on("usage") && !!ledger.DIR && !!envKey("OPENROUTER_API_KEY") });

// This month's plans into the ledger's plan history (a new month starts its line on the first pass that month).
every("usage-ledger-plans", "Plans paid → usage ledger", 6 * 3_600_000, async () => {
  if (!(await ledger.recordPlans(plans()))) throw new Error("not written: the NAS isn't mounted");
  return `${plans().filter((p) => p.kind === "monthly").length} monthly plans this month`;
}, { first: 120_000, what: "This month’s plans, kept month by month in the usage ledger", on: () => features.on("usage") && !!ledger.DIR });

// ── Refresh and the overview ─────────────────────────────
export function refresh() {
  orCache.at = 0;
  void aiSpend.refresh();
  if (config.studio.google) void googleUsage.check(true);
  if (claudeUsage.installed()) void claudeUsage.check(true);
  return aiSpend.status();
}
export const status = () => aiSpend.status();

function grok() {
  if (!xaiVideoOn()) return null;
  const all = video.list().filter((j) => j.engine === "xai");
  const span = (days: number) => {
    const since = Date.now() - days * 86_400_000, js = all.filter((j) => Date.parse(j.createdAt) >= since), done = js.filter((j) => j.status === "done");
    const by: Record<string, number> = {};
    for (const j of done) by[j.by || "owner"] = (by[j.by || "owner"] ?? 0) + 1;
    return { clips: done.length, seconds: done.reduce((a, j) => a + (j.seconds || 0), 0), failed: js.filter((j) => j.status === "failed").length, by };
  };
  return { last7: span(7), last30: span(30), allowance: NO_ALLOWANCE };
}

/** The numbers already on file, for the phone's pages: nothing is collected, no CLI is run and no outside service is
 *  asked. OpenRouter's is the reading the OS last took for its own screen or ledger (null when it has none). */
function chart(spend: aiSpend.Spend | null, fleet: ReturnType<typeof aiSpend.fleet>, google: googleUsage.Reading | null, claude: claudeUsage.Reading | null) {
  const now = new Date();
  return usageChart({ spend, fleet, ledger: ledger.summary(), saved: ledger.history(), t3: t3Usage(now), devices: deviceHours(now),
    google, claude, now, timeZone: config.jot?.timezone || "America/Los_Angeles" });
}

export async function savedForPhone() {
  await ledger.ready();
  return saved();
}
export function saved() {
  const spend = aiSpend.saved(), fleet = aiSpend.fleet(), google = googleUsage.saved(), claude = claudeUsage.saved();
  return { spend, fleet, chart: chart(spend, fleet, google?.reading ?? null, claude), plans: plans(), openrouter: orCache.value as Awaited<ReturnType<typeof openrouter>> | null, canRefresh: aiSpend.present(),
    google, claude, xai: grok() };
}

export async function overview(fresh = false) {
  const [spend, or] = await Promise.all([aiSpend.get(fresh), openrouter(fresh)]);
  await ledger.ready();
  const fleet = aiSpend.fleet(), google = googleUsage.overview(fresh), claude = claudeUsage.overview(fresh);
  return { spend, fleet, chart: chart(spend, fleet, google?.reading ?? null, claude?.reading ?? null), quotaHistory: aiSpend.quotaHistory(), plans: plans(), openrouter: or, run: aiSpend.status(), canRefresh: aiSpend.present(), google, claude, xai: grok(), ledger: ledger.summary() };
}
