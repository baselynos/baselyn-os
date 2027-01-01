// The usage ledger (server/usage-ledger.ts): every day's tokens kept on the NAS as monthly CSVs that only ever grow.
// First the module on a temp "NAS" (the merge rule, OpenRouter's daily reading, an unmounted NAS), then the whole path
// through the server: Hermes's counters and a machine's report → scripts/ai-spend.py → the CSVs → AI usage's All time
// (fake Hermes collectors in fixtures/hermes-usage, where gpt-test and gpt-new cost $1 in / $2 out per 1M).
import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, sandbox, start, stop, type Box } from "./helpers.ts";

const unit = mkdtempSync(join(tmpdir(), "bwos-ledger-"));
const NAS = join(unit, "nas", "65 - AI Agents");
mkdirSync(NAS, { recursive: true });
mkdirSync(join(unit, "data"));
writeFileSync(join(unit, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4198, library: { root: unit }, agentFiles: { root: NAS } }));
process.env.BWOS_CONFIG = join(unit, "config.json");
process.env.BWOS_DATA = join(unit, "data");
const ledger = await import("../server/usage-ledger.ts");

const LA = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(t));
const today = LA(Date.now());
/** The ledger stamps what it writes with the Pacific day it reads as it writes. A check on a stamp holds the clock still
 *  for its test (this process's Date only: the ledger module runs in it), so the day written and the day expected are one
 *  reading, at midnight and at a month's end too. Returns that day. */
const stillDay = () => { mock.timers.enable({ apis: ["Date"], now: Date.now() }); return LA(Date.now()); };
const row = (over: Partial<import("../server/usage-ledger.ts").In> = {}) => ({
  day: "2026-10-05", machine: "Mira", tool: "Hermes", agent: "Mira", model: "gpt-test", billed: "openai-codex",
  input: 1000, output: 100, cache_read: 0, cache_write: 0, low: 0.0012, high: 0.0024, pricedBy: "table", ...over,
});
const csv = (file: string) => {
  const [head, ...lines] = readFileSync(join(ledger.DIR, file), "utf8").trim().split("\n");
  return lines.map((l) => Object.fromEntries(head.split(",").map((h, i) => [h, l.split(",")[i]])));
};

test("the first run writes every month it was given, a README and provenance, and marks the full count done", async () => {
  assert.equal(ledger.DIR, join(NAS, "Usage Ledger"));
  assert.equal(ledger.since(), ledger.FROM, "nothing counted yet: reach back to the start");
  const r = await ledger.record([row(), row({ day: "2026-11-01", machine: "MacBook", tool: "Claude Code", agent: "", billed: "", model: "claude-opus-5-5" }),
    row({ day: "2026-11-01", model: "odd, \"model\"", low: null, high: null, pricedBy: "" }), { day: "not a day", model: "x" }], ledger.FROM);
  assert.deepEqual(r, { added: 3, grew: 0 }, "the row that isn't one is skipped");
  assert.deepEqual(readdirSync(ledger.DIR).sort(), ["2026-10_ai-usage__bwos.csv", "2026-10_ai-usage__bwos.csv.prov.yml", "2026-11_ai-usage__bwos.csv", "2026-11_ai-usage__bwos.csv.prov.yml", "README.md"]);
  const oct = csv("2026-10_ai-usage__bwos.csv");
  assert.equal(oct.length, 1);
  assert.equal(oct[0].total_tokens, "1100");
  assert.equal(oct[0].api_usd_low, "0.001200");
  assert.equal(oct[0].billed_via, "openai-codex");
  assert.match(readFileSync(join(ledger.DIR, "2026-11_ai-usage__bwos.csv"), "utf8"), /,"odd, ""model""",/, "a comma or quote in a name is quoted");
  assert.match(readFileSync(join(ledger.DIR, "2026-10_ai-usage__bwos.csv.prov.yml"), "utf8"), /^source: agent:bruce-works-os$/m);
  assert.notEqual(ledger.since(), ledger.FROM, "after the full count, only the last weeks are read again");
  assert.ok(ledger.since() < today && ledger.since() > "2026-01-01");
});

test("a row only grows: a smaller count leaves it, a bigger one replaces it, and a row the source dropped stays", async () => {
  const before = readFileSync(join(ledger.DIR, "2026-10_ai-usage__bwos.csv"), "utf8");
  assert.deepEqual(await ledger.record([row({ input: 10 })], ledger.since()), { added: 0, grew: 0 });
  assert.equal(readFileSync(join(ledger.DIR, "2026-10_ai-usage__bwos.csv"), "utf8"), before, "the file isn't even rewritten");
  assert.deepEqual(await ledger.record([row({ input: 5000, low: 0.0052, high: 0.0104 }), row({ day: "2026-10-06" })], ledger.since()), { added: 1, grew: 1 });
  const oct = csv("2026-10_ai-usage__bwos.csv");
  assert.deepEqual(oct.map((r) => [r.day, r.total_tokens, r.api_usd_low]), [["2026-10-05", "5100", "0.005200"], ["2026-10-06", "1100", "0.001200"]]);
  assert.equal(csv("2026-11_ai-usage__bwos.csv").length, 2, "November wasn't in this run and is untouched");
});

test("a day past 2^31 tokens is kept whole, and a row written wrapped (before this fix) is replaced by the true count", async () => {
  const big = row({ day: "2026-10-08", machine: "MacBook", tool: "Claude Code", agent: "", billed: "", model: "claude-opus-5-5", input: 50_000, cache_read: 5_400_000_000, output: 3_000_000 });
  const f = join(ledger.DIR, "2026-10_ai-usage__bwos.csv");
  const wrapped = `2026-10-08,MacBook,Claude Code,,claude-opus-5-5,,50000,${5_400_000_000 | 0},0,3000000,${50_000 + (5_400_000_000 | 0) + 3_000_000},1.0,2.0,table,2026-11-03T00:00:00.000Z`;
  writeFileSync(f, readFileSync(f, "utf8") + wrapped + "\n");
  assert.deepEqual(await ledger.record([big], ledger.since()), { added: 0, grew: 1 });
  const r = csv("2026-10_ai-usage__bwos.csv").find((x) => x.day === "2026-10-08")!;
  assert.equal(r.cache_read, "5400000000");
  assert.equal(r.total_tokens, String(5_400_000_000 + 50_000 + 3_000_000));
});

test("prices stay as they were when used: a row that grows after a price cut prices only its new tokens at the new rate, and the rate history starts a new period", async (t) => {
  const R = (inp: number, out: number) => ({ catalogId: "openai/gpt-x", by: "table", low: { input: inp, cache_read: inp / 10, cache_write: inp, output: out }, high: { input: inp * 2, cache_read: inp / 5, cache_write: inp * 2, output: out * 2 } });
  const today = stillDay();
  t.after(() => mock.timers.reset());
  const day = row({ day: "2026-10-20", model: "gpt-x", input: 1_000_000, output: 0, low: 5, high: 10 });
  assert.deepEqual(await ledger.record([day], ledger.since(), { "gpt-x": R(5, 25) }), { added: 1, grew: 0 });
  // the price is cut in half; the day keeps going (a conversation that started that day) with another 1M input and 1M output
  assert.deepEqual(await ledger.record([{ ...day, input: 2_000_000, output: 1_000_000, low: 22.5, high: 45 }], ledger.since(), { "gpt-x": R(2.5, 12.5) }), { added: 0, grew: 1 });
  const r = csv("2026-10_ai-usage__bwos.csv").find((x) => x.day === "2026-10-20")!;
  assert.equal(r.total_tokens, "3000000");
  assert.equal(r.api_usd_low, (5 + 2.5 + 12.5).toFixed(6), "$5 for the first 1M kept; the new 1M in at $2.50 and 1M out at $12.50");
  assert.equal(r.api_usd_high, (10 + 5 + 25).toFixed(6));
  const rates = csv("model-rates__bwos.csv").filter((x) => x.model === "gpt-x");
  assert.deepEqual(rates.map((x) => [x.from_day, x.input, x.output, x.output_high]), [[today, "5", "25", "50"], [today, "2.5", "12.5", "25"]]);
  await ledger.record([{ ...day, input: 2_000_000, output: 1_000_000 }], ledger.since(), { "gpt-x": R(2.5, 12.5) });
  assert.equal(csv("model-rates__bwos.csv").filter((x) => x.model === "gpt-x").length, 2, "the same rate again is the same period");
  await ledger.reload();
  const s = ledger.summary()!.rates!;
  assert.deepEqual(s.changes.map((c) => [c.model, c.before.input, c.after.input]), [["gpt-x", 5, 2.5]]);
  assert.equal(s.current.find((c) => c.model === "gpt-x")!.input, 2.5);
});

test("OpenRouter: one row a day, the day's last reading", async (t) => {
  const today = stillDay();
  t.after(() => mock.timers.reset());
  assert.equal(await ledger.recordOpenRouter({ credits: 220, creditsUsed: 170.5 }), true);
  assert.equal(await ledger.recordOpenRouter({ credits: 220, creditsUsed: 171.09 }), true);
  assert.equal(await ledger.recordOpenRouter({ credits: 220, creditsUsed: null }), false, "no account total, nothing written");
  const f = `${today.slice(0, 7)}_openrouter-balance__bwos.csv`;
  assert.deepEqual(csv(f).map((r) => [r.day, r.account_usage_usd, r.credits_usd]), [[today, "171.090000", "220.000000"]]);
});

test("the summary adds it all up for the page", async () => {
  await ledger.reload();
  const s = ledger.summary()!;
  assert.equal(s.firstDay, "2026-10-05");
  assert.equal(s.total.tokens, 5100 + 1100 + 1100 + 1100 + 5_403_050_000 + 3_000_000);
  assert.equal(s.total.unpriced, 1100, "the model with no rate");
  assert.deepEqual(s.months.map((m) => [m.month, m.tokens]), [["2026-10", 6200 + 5_403_050_000 + 3_000_000], ["2026-11", 2200]]);
  assert.deepEqual(s.lanes.map((l) => [l.machine, l.tool, l.firstDay]), [["Mira", "Hermes", "2026-10-05"], ["MacBook", "Claude Code", "2026-10-08"]]);
  assert.deepEqual(s.billed.map((b) => b.via), ["openai-codex"]);
  assert.equal(s.openrouter?.lastUsage, 171.09);
});

test("plans paid: this month follows Your plans, a month entered by hand is the owner's, and All time adds them up", async (t) => {
  const month = stillDay().slice(0, 7);
  t.after(() => mock.timers.reset());
  const mine = [{ name: "Claude Max", kind: "monthly", amount: 200 }, { name: "ChatGPT Pro", kind: "monthly", amount: 200 }, { name: "OpenRouter", kind: "payg", amount: 0 }];
  assert.equal(await ledger.recordPlans(mine), true);
  assert.deepEqual(csv("plan-history__bwos.csv").map((r) => [r.month, r.plan, r.amount_usd, r.source]), [[month, "ChatGPT Pro", "200.000000", "plans"], [month, "Claude Max", "200.000000", "plans"]], "monthly plans only");
  await ledger.recordPlans([{ name: "Claude Max", kind: "monthly", amount: 100 }]);
  assert.equal(csv("plan-history__bwos.csv").find((r) => r.plan === "Claude Max")!.amount_usd, "100.000000", "a change this month follows; a plan dropped stays (it was paid)");
  const s = await ledger.setPlanHistory([
    { month: "2026-05", plans: [{ name: "ChatGPT Pro", amount: 100 }] },
    { month: "2026-06", plans: [{ name: "ChatGPT Pro", amount: 100 }, { name: "Claude Max", amount: 100 }, { name: "Nothing", amount: 0 }] },
    { month, plans: [{ name: "ChatGPT Pro", amount: 200 }, { name: "Claude Max", amount: 200 }] },
  ]);
  assert.deepEqual(s?.months.map((m) => [m.month, m.total, m.owner]), [["2026-05", 100, true], ["2026-06", 200, true], [month, 400, true]]);
  assert.equal(s?.total, 700);
  await ledger.recordPlans([{ name: "Claude Max", kind: "monthly", amount: 999 }]);
  assert.equal(ledger.summary()!.plans!.months.at(-1)!.total, 400, "Your plans never changes a month the owner entered");
  assert.ok(existsSync(join(ledger.DIR, "plan-history__bwos.csv.prov.yml")));
  for (const [why, bad] of [["not a month", [{ month: "2026-13", plans: [] }]], ["negative", [{ month: "2026-07", plans: [{ name: "X", amount: -1 }] }]], ["no name", [{ month: "2026-07", plans: [{ name: " ", amount: 5 }] }]], ["not a list", { month: "2026-07" }]] as const)
    assert.throws(() => ledger.setPlanHistory(bad), (e: any) => e.code === 400, why);
});

// One plan is one line a month, whatever it's called (the same plan was counted twice after a new name).
const inMonth = (t: { after: (fn: () => void) => void }, month: string) => { mock.timers.enable({ apis: ["Date"], now: Date.parse(`${month}-15T20:00:00Z`) }); t.after(() => mock.timers.reset()); };
const planLines = (month: string) => csv("plan-history__bwos.csv").filter((r) => r.month === month).map((r) => `${r.plan} ${Number(r.amount_usd)}`);
const monthly = (id: string, name: string, amount: number) => ({ id, name, kind: "monthly", amount });
const paidIn = (month: string) => ledger.summary()!.plans!.months.find((m) => m.month === month)?.total;

test("a plan with a new name is still one plan: this month's line takes the name, the months before keep theirs", async (t) => {
  inMonth(t, "2031-02");
  await ledger.recordPlans([monthly("a", "Claude Max", 200), monthly("b", "New plan", 99)]);
  mock.timers.setTime(Date.parse("2031-03-15T20:00:00Z"));
  await ledger.recordPlans([monthly("a", "Claude Max", 200), monthly("b", "New plan", 99)]);
  await ledger.recordPlans([monthly("a", "Claude Max", 200), monthly("b", "Google AI Ultra", 99.99)]);
  assert.deepEqual(planLines("2031-03"), ["Claude Max 200", "Google AI Ultra 99.99"]);
  assert.equal(paidIn("2031-03"), 299.99);
  assert.deepEqual(planLines("2031-02"), ["Claude Max 200", "New plan 99"], "a month that's over isn't rewritten");
  await ledger.recordPlans([monthly("a", "Google AI Ultra", 200), monthly("b", "Claude Max", 99.99)]);
  assert.deepEqual(planLines("2031-03"), ["Claude Max 99.99", "Google AI Ultra 200"], "two plans can trade names");
});

test("a new name given while the NAS is away is caught up, still as one plan", async (t) => {
  inMonth(t, "2031-04");
  await ledger.recordPlans([monthly("b", "New plan", 99)]);
  renameSync(join(unit, "nas"), join(unit, "nas-away"));
  try { assert.equal(await ledger.recordPlans([monthly("b", "Google AI Ultra", 99)]), false); }
  finally { renameSync(join(unit, "nas-away"), join(unit, "nas")); }
  await ledger.recordPlans([monthly("b", "Google AI Ultra", 99)]);
  assert.deepEqual(planLines("2031-04"), ["Google AI Ultra 99"]);
});

test("a plan history from before plans were told apart by id: its lines are matched by name once, then a new name follows", async (t) => {
  inMonth(t, "2031-05");
  const file = join(ledger.DIR, "plan-history__bwos.csv"), had = csv("plan-history__bwos.csv").filter((r) => r.month < "2031");
  const cols = ["month", "plan", "amount_usd", "source", "updated_at"];
  writeFileSync(file, [cols.join(","), ...had.map((r) => cols.map((c) => r[c]).join(",")), "2031-05,Claude Max,200.000000,plans,2031-05-01T08:00:00.000Z", "2031-05,New plan,99.000000,plans,2031-05-01T08:00:00.000Z"].join("\n") + "\n");
  await ledger.recordPlans([monthly("a", "Claude Max", 200), monthly("b", "New plan", 99)]);
  assert.deepEqual(csv("plan-history__bwos.csv").filter((r) => r.month === "2031-05").map((r) => r.updated_at), ["2031-05-01T08:00:00.000Z", "2031-05-01T08:00:00.000Z"], "nothing about what was paid changed");
  assert.equal(csv("plan-history__bwos.csv").length, had.length + 2, "every other month is still there");
  await ledger.recordPlans([monthly("a", "Claude Max", 200), monthly("b", "Google AI Ultra", 99)]);
  assert.deepEqual(planLines("2031-05"), ["Claude Max 200", "Google AI Ultra 99"]);
});

test("a plan taken off this month still counts, even when another plan takes its name; added again, it's the same line", async (t) => {
  inMonth(t, "2031-06");
  await ledger.recordPlans([monthly("a", "Claude Max", 100), monthly("b", "New plan", 50)]);
  await ledger.recordPlans([monthly("b", "Claude Max", 50)]);
  assert.equal(paidIn("2031-06"), 150, "both were paid");
  mock.timers.setTime(Date.parse("2031-07-15T20:00:00Z"));
  await ledger.recordPlans([monthly("a", "Claude Max", 100)]);
  await ledger.recordPlans([monthly("c", "Claude Max", 200)]);
  assert.deepEqual(planLines("2031-07"), ["Claude Max 200"]);
});

test("with the NAS away nothing is written anywhere, and the page says so", async () => {
  renameSync(join(unit, "nas"), join(unit, "nas-away"));
  try {
    assert.equal(await ledger.record([row({ day: "2026-10-07" })], ledger.since()), null);
    assert.equal(await ledger.recordOpenRouter({ credits: 1, creditsUsed: 1 }), false);
    assert.equal(await ledger.recordPlans([{ name: "A", kind: "monthly", amount: 1 }]), false);
    await assert.rejects(ledger.setPlanHistory([{ month: "2026-07", plans: [] }]), (e: any) => e.code === 503);
    assert.equal(existsSync(join(unit, "nas")), false, "no local stand-in");
    assert.match(ledger.summary()!.error ?? "", /NAS isn't mounted/);
  } finally { renameSync(join(unit, "nas-away"), join(unit, "nas")); }
  assert.deepEqual(await ledger.record([row({ day: "2026-10-07" })], ledger.since()), { added: 1, grew: 0 }, "back again, it catches up");
  assert.equal(ledger.summary()!.error, null);
});

// ── through the server ──
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const now = Date.now() / 1000;
function usageDb(path: string, billed: boolean, rows: [number, string, number, number, string][]) {
  mkdirSync(join(path, ".."), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`create table session_model_usage (session_id text, model text, first_seen real, input_tokens int, output_tokens int, cache_read_tokens int, cache_write_tokens int${billed ? ", billing_provider text" : ""})`);
  for (const [age, model, inp, out, via] of rows)
    db.prepare(`insert into session_model_usage values (?,?,?,?,?,0,0${billed ? ",?" : ""})`).run(...["s", model, now - age * 86400, inp, out, ...(billed ? [via] : [])]);
  db.close();
}
before(async () => {
  box = await sandbox();
  const home = join(box.dir, "hermes"), nas = join(box.dir, "agents-nas");
  mkdirSync(nas);
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  writeFileSync(join(box.dir, "config.json"), JSON.stringify({ ...cfg, agentFiles: { root: nas, everyMinutes: 1440 } }));
  usageDb(join(home, "state.db"), true, [[1, "gpt-test", 1_000_000, 100_000, "openai-codex"], [100, "gpt-test", 2_000_000, 0, "openrouter"]]);
  usageDb(join(home, "profiles", "apollo", "state.db"), false, [[2, "gpt-new", 500_000, 0, ""]]);
  mkdirSync(join(home, "cron"), { recursive: true });
  writeFileSync(join(home, "cron", "jobs.json"), JSON.stringify({ jobs: [] }));
  mkdirSync(join(box.dir, "home")); // so the collector never reads this machine's own Codex logs or keys
  srv = await start(box, { HOME: join(box.dir, "home"), BWOS_HERMES_HOME: home, BWOS_HERMES_SCRIPTS: resolve(import.meta.dirname, "fixtures/hermes-usage"), BWOS_SPEND_PY: "python3" });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("Hermes's counters from the very first day and the MacBook's report land in the NAS ledger, and All time shows them", async () => {
  const T = (input: number, output = 0) => ({ input, output, cache_read: 0, cache_write: 0 });
  // The OS and its collector (scripts/ai-spend.py) read the machine's clock, which this test can't hold: so every day
  // checked is one this test chose (the report's own day, the made-up counters' days, worked out from `now` above), and the
  // one day the ledger stamps itself (a rate's first and last day) is read before and after: at midnight either is right.
  const today = LA(Date.now());
  const sent = await fetch(`${box.base}/os/api/agent/usage`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${AGENT_KEY}` },
    body: JSON.stringify({ device: "macbook", label: "MacBook", generatedAt: new Date().toISOString(), window: {}, days: { [today]: { claudeCode: { "gpt-test": T(1_000_000, 100_000) }, antigravity: { "gemini-4-neon": T(400_000, 50_000) } } }, sessions: {} }),
  });
  assert.equal(sent.status, 200);
  const dir = join(box.dir, "agents-nas", "Usage Ledger"), month = (t: number) => `${LA(t).slice(0, 7)}_ai-usage__bwos.csv`;
  const old = (now - 100 * 86_400) * 1000, dayBefore = (now - 86_400) * 1000; // the made-up counters' own moments (usageDb)
  let rows: string[] = [];
  for (let i = 0; i < 60 && !rows.some((r) => r.includes("MacBook")); i++) {
    await (await api.get("/os/api/usage?fresh=1"));
    await new Promise((r) => setTimeout(r, 500));
    rows = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".csv")).flatMap((f) => readFileSync(join(dir, f), "utf8").trim().split("\n").slice(1)) : [];
  }
  assert.ok(existsSync(join(dir, month(old))), "the full count reached back 100 days");
  const find = (part: string) => rows.find((r) => r.includes(part));
  assert.match(find(`${LA(old)},Mira,Hermes,Mira,gpt-test,openrouter`) ?? "", /,2000000,2\.000000,4\.000000,table,/, "2M in at $1, twice that for the high end");
  assert.match(find(`${LA(dayBefore)},Mira,Hermes,Mira,gpt-test,openai-codex`) ?? "", /,1100000,/);
  assert.match(find(",Mira,Hermes,Apollo,gpt-new,,") ?? "", /,name,/, "no billing column in that database, priced by its OpenRouter name");
  assert.match(find(`${today},MacBook,Claude Code,,gpt-test,,`) ?? "", /,1100000,1\.200000,/);
  assert.match(find(`${today},MacBook,Antigravity,,gemini-4-neon,,`) ?? "", /,450000,,,,/, "unpriced Antigravity model still keeps its token count in the ledger");
  const rates = readFileSync(join(dir, "model-rates__bwos.csv"), "utf8");
  const stamped = [...new Set([today, LA(Date.now())])].join("|");
  assert.match(rates, new RegExp(`^gpt-test,openai/gpt-test,table,(${stamped}),(${stamped}),1,0\\.1,1,2,2,0\\.2,2,4$`, "m"), "$1 in, $0.10 cache read, $1 cache write, $2 out per 1M; twice that long-context");
  const state = JSON.parse(readFileSync(join(box.dir, "data", "usage-ledger.json"), "utf8"));
  assert.equal(state.backfilled, true);
  let l: any = null;
  for (let i = 0; i < 20 && !l?.firstDay; i++) { l = (await api.get("/os/api/usage")).data.ledger; if (!l?.firstDay) await new Promise((r) => setTimeout(r, 250)); }
  assert.equal(l.firstDay, LA(old));
  const { chart } = (await api.get("/os/api/usage")).data;
  assert.equal(chart.lifetime.tokens, l.total.tokens, "the same count goes to the phone and web");
  assert.equal(chart.series.reduce((sum: number, a: any) => sum + a.monthly.reduce((n: number, v: any) => n + (v?.[0] ?? 0), 0), 0),
    l.total.tokens, "all devices and local agents count once, including counters also in the live report");
  assert.equal(l.total.tokens, 2_000_000 + 1_100_000 + 500_000 + 1_100_000 + 450_000);
  assert.deepEqual(l.lanes.map((x: any) => `${x.tool} · ${x.machine}`), ["Hermes · Mira", "Claude Code · MacBook", "Antigravity · MacBook"]);
  assert.equal((await api.get("/os/api/usage")).data.spend.ledger, undefined, "the rows aren't kept in the page's own numbers");
});

test("the owner enters past months' plans; an agent key can't", async () => {
  const months = [{ month: "2026-05", plans: [{ name: "ChatGPT Pro", amount: 100 }] }];
  const agent = await fetch(`${box.base}/os/api/usage/plan-history`, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${AGENT_KEY}` }, body: JSON.stringify({ months }) });
  assert.equal(agent.status, 403);
  const r = await api.put("/os/api/usage/plan-history", { months });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.total, 100);
  assert.equal((await api.put("/os/api/usage/plan-history", { months: [{ month: "May", plans: [] }] })).status, 400);
  assert.equal((await api.get("/os/api/usage")).data.ledger.plans.months[0].month, "2026-05");
});

test("Your plans: a new name on a saved plan leaves one line for it this month", async () => {
  const file = join(box.dir, "agents-nas", "Usage Ledger", "plan-history__bwos.csv");
  const lines = () => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").slice(1).filter((l) => l.includes(",plans,")).map((l) => l.split(",")[1]) : []);
  const until = async (want: string[]) => { for (let i = 0; i < 40 && lines().join() !== want.join(); i++) await new Promise((r) => setTimeout(r, 100)); assert.deepEqual(lines(), want); };
  const put = async (plans: unknown[]) => { const r = await api.put("/os/api/usage/plans", { plans }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data as { id: string; name: string }[]; };
  const [a, b] = await put([{ name: "Claude Max", kind: "monthly", amount: 200 }, { name: "New plan", kind: "monthly", amount: 99 }]);
  assert.notEqual(a.id, b.id);
  await until(["Claude Max", "New plan"]);
  await put([a, { ...b, name: "Google AI Ultra" }]);
  await until(["Claude Max", "Google AI Ultra"]);
  // Saved again without ids: each keeps the id its name had, so the one left isn't taken for the first with a new name.
  const [left] = await put([{ name: "Google AI Ultra", kind: "monthly", amount: 100 }]);
  assert.equal(left.id, b.id);
  await until(["Claude Max", "Google AI Ultra"]);
});

test("one source can have recorded costs and unpriced models on the same day", async () => {
  const day = "2026-10-12", machine = "Test laptop", tool = "Test tool";
  await ledger.record([row({ day, machine, tool, low: 8 }), row({ day, machine, tool, model: "unknown", low: null, high: null })], ledger.since());
  const saved = ledger.history().find(r => r.day === day && r.name === machine);
  assert.equal(saved?.cost, 8);
  assert.equal(saved?.tokens, 2200);
  assert.equal(saved?.partial, true);
});
