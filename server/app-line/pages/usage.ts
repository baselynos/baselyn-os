import { plainLabel } from "../phone-words.ts";
// AI usage on the phone: how much of each plan is used and when it resets, what the week's work would have cost
// at list prices, and who used the most. Read-only, and from what is already on file (../../usage.ts `saved`): a look
// from a phone never runs the collector, a sign-in's limit check or a call to an outside service. What the OS has
// not read yet is simply not shown; its own AI usage screen and its half-hourly count keep the numbers coming.
//   ""        the week: the big numbers, each plan's limits, the biggest users, the plans paid for
//   models    every model used in the last 7 days        days    the last 30 days, day by day
import * as aiSpend from "../../ai-spend.ts";
import * as googleUsage from "../../agy-usage.ts";
import * as claudeUsage from "../../claude-usage.ts";
import { profileName } from "../../config.ts";
import * as usage from "../../usage.ts";
import { count, cut, definePage, doc, fail, finder, kept, LOADING, meter, money, row, say, section, slice, stats, text, to, type PageBlock, type PageDoc } from "./kit.ts";

type Overview = ReturnType<typeof usage.saved>;
type Sum = { tokens?: number; low?: number; high?: number };
type Lane = Sum & { models?: { model: string; total?: number; cost?: { low?: number; high?: number } | null }[]; available?: boolean };
type Window = { usedPercent?: number | null; resetAt?: number | null; windowSeconds?: number | null } | null | undefined;
type Limit = { label: string; used: number; resetAt: number | null; full?: boolean };
type Plan = { name: string; read?: string; limits: Limit[]; note?: string };

const NEAR = 90; // a limit this far used is shown as an alert, as on the OS's own screen
const n = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;
const usd = money;
const round = (value: number, places: number) => String(Number(value.toFixed(places)));
const tokens = (value: number) => (value >= 1e9 ? `${round(value / 1e9, 2)} billion` : value >= 1e6 ? `${round(value / 1e6, 1)} million` : value >= 1e3 ? `${Math.round(value / 1e3)} thousand` : String(value)) + " tokens";
const short = (value: number) => value >= 1e9 ? `${round(value / 1e9, 2)}B` : value >= 1e6 ? `${round(value / 1e6, 1)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}K` : String(value);
const pct = (value: number) => Math.max(0, Math.min(100, Math.round(value)));
const near = (limit: Limit) => limit.full || limit.used >= NEAR;

/** How long a limit's window is, in the words a person uses for it. */
function span(seconds: number | null | undefined, otherwise: string) {
  const hours = Math.round(n(seconds) / 3600);
  return !hours ? otherwise : hours >= 160 && hours <= 176 ? "This week" : hours < 48 ? `Each ${hours} hours` : `Each ${Math.round(hours / 24)} days`;
}
// The plan a sign-in reports, as its owner knows it ("ChatGPT Pro"); a word the OS does not know is shown as given.
const BRAND: Record<string, string> = { "openai-codex": "ChatGPT", codex: "ChatGPT", openai: "ChatGPT", anthropic: "Claude", "claude-code": "Claude" };
function planName(quota: { plan?: string | null; provider?: string | null }, own: boolean) {
  const plan = String(quota.plan ?? "").trim(), named = plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : "";
  if (!own) return ["Codex", named].filter(Boolean).join(" ");
  return [BRAND[String(quota.provider ?? "").toLowerCase()] ?? "", named].filter(Boolean).join(" ") || "The plan your agent is signed in on";
}

/** Every plan this OS can read a limit for, in the order its own screen shows them. */
function plansOf(spend: aiSpend.Spend | null, claude: claudeUsage.Reading | null, google: googleUsage.Reading | null | undefined): Plan[] {
  const out: Plan[] = [];
  const quota = spend?.available ? spend.quota : null;
  if (quota) {
    const one = (window: Window, otherwise: string): Limit[] => typeof window?.usedPercent === "number"
      ? [{ label: span(window.windowSeconds, otherwise), used: pct(window.usedPercent), resetAt: window.resetAt ? window.resetAt * 1000 : null }] : [];
    const limits = [...one(quota.weekly, "This week"), ...one(quota.short, "Right now")];
    if (limits[0] && quota.limitReached) limits[0].full = true;
    if (limits.length || quota.error) out.push({ name: planName(quota, spend!.source === "own"), limits, ...(limits.length ? {} : { note: "Its limit could not be read just now." }) });
  }
  if (claude) out.push({ name: "Claude", read: say.ago(claude.at), limits: claude.limits.map((limit) => ({
    label: limit.window === "session" ? "This session" : !limit.scope || /^all models$/i.test(limit.scope) ? "This week" : `${cut(plainLabel(limit.scope), 24)} this week`,
    used: pct(limit.used * 100), resetAt: limit.resetAt ? Date.parse(limit.resetAt) : null })) });
  if (google) out.push({ name: "Google", read: say.ago(google.at), limits: google.groups.flatMap((group) => group.buckets.map((bucket) => ({
    label: `${cut(group.name, 30)} · ${bucket.window === "weekly" ? "week" : bucket.window === "5h" ? "5 hours" : cut(bucket.name, 30).toLowerCase()}`,
    used: pct((1 - bucket.left) * 100), resetAt: bucket.resetAt ? Date.parse(bucket.resetAt) : null }))) });
  return out;
}
// "resets 3:00 PM" for one that is hours away, "resets Fri" or "resets Mon Nov 30" for a later one: short enough to
// sit beside the meter's name on a phone
function resets(at: number) {
  if (at - Date.now() < 20 * 3_600_000) return `resets ${say.clock(at)}`;
  const day = say.dayOfInstant(at);
  if (/^[A-Za-z]{3} [A-Za-z]{3} /.test(day)) return `resets ${day.slice(4)}`;
  return `resets ${day === "Tomorrow" ? "tomorrow" : day}`;
}
const limitSay = (limit: Limit) => [limit.full ? "Limit reached" : `${limit.used}% used`, limit.resetAt && limit.resetAt > Date.now() ? resets(limit.resetAt) : ""].filter(Boolean).join(" · ");

/** Who used AI in the last 7 days, the biggest first: each agent, and Codex, Claude Code and Antigravity here and on other computers. */
function usersOf(spend: aiSpend.Spend) {
  const agents = ((spend.hermes?.agents ?? []) as (Sum & { profile: string; sessions?: number })[]).map((agent) => {
    const id = agent.profile === "mira/default" ? "default" : agent.profile;
    return { name: profileName(id), face: id, sub: [tokens(n(agent.tokens)), agent.sessions ? count(agent.sessions, "talk") : ""].filter(Boolean).join(" · "), low: n(agent.low), used: n(agent.tokens) };
  });
  const tool = (name: string, lane: Lane | undefined, where = "") => lane && n(lane.tokens) > 0
    ? [{ name: where ? `${name} · ${cut(where, 30)}` : name, sub: tokens(n(lane.tokens)), low: n(lane.low), used: n(lane.tokens), priced: n(lane.low) > 0 || (lane as { complete?: boolean }).complete !== false }] : [];
  const elsewhere = ((spend.devices ?? []) as { label: string; claudeCode?: Lane; codexCli?: Lane; antigravity?: Lane }[]).flatMap((device) =>
    [...tool("Claude Code", device.claudeCode, device.label), ...tool("Codex", device.codexCli, device.label), ...tool("Antigravity", device.antigravity, device.label)]);
  const most = <T extends { low: number; used: number }>(list: T[]) => list.sort((a, b) => b.low - a.low || b.used - a.used);
  return { agents: most(agents), tools: most([...tool("Codex", spend.codexCli), ...tool("Claude Code", spend.claudeCode), ...elsewhere]) };
}
/** Every model used in the last 7 days, the dearest first. A model with no known price is listed last. */
function modelsOf(spend: aiSpend.Spend) {
  const lanes: [string, Lane | undefined][] = [["Agents", spend.hermes], ["Codex", spend.codexCli], ["Claude Code", spend.claudeCode],
    ...((spend.devices ?? []) as { label: string; claudeCode?: Lane; codexCli?: Lane; antigravity?: Lane }[]).flatMap((device): [string, Lane | undefined][] =>
      [[`Claude Code · ${cut(device.label, 30)}`, device.claudeCode], [`Codex · ${cut(device.label, 30)}`, device.codexCli], [`Antigravity · ${cut(device.label, 30)}`, device.antigravity]])];
  return lanes.flatMap(([lane, found]) => (found?.models ?? []).map((model) => ({ name: model.model.replace(/^(?:[\w-]+\/)?([\w.-]+)/, (_match, name: string) => plainLabel(name)), lane, used: n(model.total), low: model.cost ? n(model.cost.low) : null })))
    .sort((a, b) => (b.low ?? -1) - (a.low ?? -1) || b.used - a.used);
}
const modelRow = (model: ReturnType<typeof modelsOf>[number]): PageBlock =>
  row(cut(model.name, 60), { sub: `${model.lane} · ${tokens(model.used)}`, value: model.low === null ? "No price" : usd(model.low), ...(model.low === null ? { tone: "quiet" as const } : {}) });

const weekOf = (spend: aiSpend.Spend) => {
  const lanes = [spend.hermes, spend.codexCli, spend.claudeCode, ...((spend.devices ?? []) as { claudeCode?: Lane; codexCli?: Lane; antigravity?: Lane }[]).flatMap((device) => [device.claudeCode, device.codexCli, device.antigravity])] as (Lane | undefined)[];
  return { low: lanes.reduce((sum, lane) => sum + n(lane?.low), 0), used: lanes.reduce((sum, lane) => sum + n(lane?.tokens), 0) };
};
// The numbers on file are read from several files (the last counts, each plan's last reading): once a minute at
// most, for everyone, however many phones and pages ask.
const onFile = kept(usage.savedForPhone, 60_000);
const TABS = (path: string) => [{ label: "This Week", path: "", on: path === "" }, { label: "By Model", path: "models", on: path === "models" }, { label: "By Day", path: "days", on: path === "days" }];
const updated = (spend: aiSpend.Spend | null) => spend?.available && spend.generatedAt ? `counted ${say.ago(spend.generatedAt)}` : "";
const none = (data: Overview) => data.canRefresh ? "The numbers could not be counted just now. Your OS tries again every 30 minutes." : "There is no AI use to count on this OS yet.";

function week(data: Overview): PageDoc {
  const spend = data.spend?.available ? data.spend : null;
  const plans = plansOf(spend, data.claude, data.google?.reading);
  const paid = data.plans.filter((plan) => plan.kind === "monthly").reduce((sum, plan) => sum + n(plan.amount), 0), perWeek = (paid * 12) / 52;
  const total = spend ? weekOf(spend) : null, users = spend ? usersOf(spend) : { agents: [], tools: [] }, models = spend ? modelsOf(spend) : [];
  const router = data.openrouter?.ok ? data.openrouter : null;
  const credit = router && n(router.credits) > 0 && router.creditsUsed !== null ? { used: n(router.creditsUsed), of: n(router.credits) } : null;
  const google = data.google, clips = data.xai;
  const kinds = { monthly: "a month", prepaid: "prepaid", payg: "" };
  return doc("AI Usage", [
    total ? stats({ label: "At list prices", value: usd(total.low) },
      ...(perWeek ? [{ label: "Paid in plans", value: usd(perWeek) }, { label: "Plans covered", value: `×${(total.low / perWeek).toFixed(total.low / perWeek >= 10 ? 0 : 1)}`, tone: "good" as const }]
        : [{ label: "Tokens", value: short(total.used) }])) : null,
    !spend && (plans.length || data.plans.length || router || clips) ? text(none(data), "quiet") : null,
    ...plans.flatMap((plan) => [section(plan.name, plan.read, plan.limits.some(near)),
      ...plan.limits.map((limit) => meter(limit.label, limit.used, 100, limitSay(limit), near(limit))), plan.note ? text(plan.note, "quiet") : null]),
    ...(credit || router ? [section("OpenRouter"),
      credit ? meter("Credit", Math.min(credit.used, credit.of), credit.of, `${usd(credit.used)} of ${usd(credit.of)} used`, credit.used / credit.of >= NEAR / 100) : null,
      router!.usageWeekly !== null || router!.usageMonthly !== null ? row(router!.usageWeekly !== null ? "Spent this week" : "Spent this month", { value: usd(n(router!.usageWeekly ?? router!.usageMonthly)) }) : null] : []),
    ...(users.agents.length ? [section("By Agent · 7 Days", users.agents.length), ...users.agents.slice(0, 12).map((user) => row(cut(user.name, 60), {
      sub: user.sub, value: usd(user.low), lead: { face: user.face } }))] : []),
    ...(users.tools.length ? [section("Coding Tools · 7 Days", users.tools.length), ...users.tools.slice(0, 12).map((user) => row(cut(user.name, 60),
      user.priced ? { sub: user.sub, value: usd(user.low) } : { sub: user.sub, value: "No price", tone: "quiet" }))] : []),
    ...(models.length ? [section("By Model · 7 Days", models.length), ...models.slice(0, 4).map(modelRow),
      models.length > 4 ? row("Every model", { sub: count(models.length, "model") + " this week", open: to.path("models") }) : null] : []),
    ...(google && (google.last7.images || google.last30.images) ? [section("Pictures on Google"),
      row("Made in the last 7 days", { value: String(google.last7.images) }), row("Made in the last 30 days", { value: String(google.last30.images) })] : []),
    ...(clips ? [section("Video on Grok"), row("Clips in the last 7 days", { value: String(clips.last7.clips) }), row("Clips in the last 30 days", { value: String(clips.last30.clips) }),
      text("Grok does not say how much of its plan is left.", "quiet")] : []),
    ...(data.fleet.rows.length ? [section("Other Machines", data.fleet.rows.length), ...data.fleet.rows.slice(0, 12).map((bot) => row(cut(bot.label, 60), bot.low != null ? { sub: tokens(bot.tokens), value: usd(bot.low) } : { value: `${short(bot.tokens)} tokens` }))] : []),
    ...(data.plans.length ? [section("Your Plans", data.plans.length), ...data.plans.slice(0, 20).map((plan) => row(cut(plan.name, 60), {
      sub: plan.kind === "payg" ? "Pay as you go" : plan.kind === "prepaid" ? "Prepaid credit" : undefined,
      value: plan.kind === "payg" ? undefined : [usd(n(plan.amount)), kinds[plan.kind]].filter(Boolean).join(" ") }))] : []),
    total ? text("List prices show what the same work would cost without a plan.", "quiet") : null,
  ], { data: data.chart, sub: ["Last 7 days", updated(spend)].filter(Boolean).join(" · "), tabs: TABS(""), every: 60,
    empty: none(data) });
}

function byModel(data: Overview, q: string, cursor: string | null): PageDoc {
  const spend = data.spend?.available ? data.spend : null, has = finder(q);
  const all = spend ? modelsOf(spend).filter((model) => has(model.name, model.lane)) : [];
  const { rows, next } = slice(all, cursor);
  return doc("AI Usage", [rows.length && !cursor ? section("By Model · 7 Days", all.length) : null, ...rows.map(modelRow)], {
    sub: ["Last 7 days", updated(spend)].filter(Boolean).join(" · "), tabs: TABS("models"), search: { hint: "Find a model" }, next,
    empty: q ? "No model matches that." : spend ? "No model was used in the last 7 days." : none(data) });
}

function byDay(data: Overview): PageDoc {
  const spend = data.spend?.available ? data.spend : null;
  const days = ((spend?.daily ?? []) as { date: string; lanes?: Record<string, Sum> }[]).slice(-30).reverse().map((day) => {
    const lanes = Object.values(day.lanes ?? {});
    return { date: day.date, low: lanes.reduce((sum, lane) => sum + n(lane.low), 0), used: lanes.reduce((sum, lane) => sum + n(lane.tokens), 0) };
  });
  const most = Math.max(0, ...days.map((day) => day.low));
  return doc("AI Usage", [days.length ? section("Day by Day", count(days.length, "day")) : null,
    ...days.map((day) => row(say.dayHeading(day.date), { sub: day.used ? tokens(day.used) : "Nothing used", value: usd(day.low), ...(day.used ? {} : { tone: "quiet" as const }),
      lead: { dot: !day.used ? "quiet" as const : most > 0 && day.low === most ? "live" as const : "good" as const } })),
    days.length ? text("The yellow mark is the dearest day. Prices are API prices, not a bill.", "quiet") : null,
  ], { sub: ["Last 30 days", updated(spend)].filter(Boolean).join(" · "), tabs: TABS("days"), empty: spend ? "No days have been counted yet." : none(data) });
}

export default definePage({
  area: "usage",
  // what is already on file: the plan closest to its limit, else what the week's work came to. Nothing when the OS
  // has not read anything yet.
  async fact() {
    const data = await onFile.now(400, 0);
    if (!data) return null;
    const spend = data.spend?.available ? data.spend : null;
    const limits = plansOf(spend, data.claude, data.google?.reading).flatMap((plan) => plan.limits.map((limit) => ({ ...limit, plan: plan.name })));
    const tight = limits.filter(near).sort((a, b) => b.used - a.used)[0];
    if (tight) return { fact: tight.full ? `${cut(tight.plan, 20)} limit reached` : `${cut(tight.plan, 20)} ${tight.used}% used`, alert: true };
    const top = limits.filter((limit) => /week/i.test(limit.label)).sort((a, b) => b.used - a.used)[0];
    if (top) return { fact: `${cut(top.plan, 20)} ${top.used}% used` };
    return spend ? { fact: `${usd(weekOf(spend).low)} at list prices` } : data.plans.length ? { fact: count(data.plans.length, "plan") } : null;
  },
  async page(ctx) {
    const [kind, extra] = ctx.parts;
    if (extra || (kind && kind !== "models" && kind !== "days")) fail("not-found", "That page is no longer there. Go back and open it again.");
    const data = await onFile.now();
    if (!data) return doc("AI Usage", [], { empty: LOADING, every: 5 });
    return kind === "models" ? byModel(data, ctx.q, ctx.cursor) : kind === "days" ? byDay(data) : week(data);
  },
});
