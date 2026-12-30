// Crew → AI usage → AI spend (server/ai-spend.ts + scripts/ai-spend.py): the same numbers as Mira's 8 AM report, from
// Hermes's own collectors (fakes in fixtures/hermes-usage), with a daily split, the Codex quota, Command's summary, the
// cache vs fresh=1, and the remote bots read from the 8 AM report's output. No Mission Control anywhere.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChildProcess } from "node:child_process";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, home = "";
const now = Date.now() / 1000;
function usageDb(path: string, rows: [number, string, number, number][]) {
  mkdirSync(join(path, ".."), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("create table if not exists session_model_usage (session_id text, model text, first_seen real, input_tokens int, output_tokens int, cache_read_tokens int, cache_write_tokens int)");
  for (const [age, model, inp, out] of rows) db.prepare("insert into session_model_usage values (?,?,?,?,?,0,0)").run("s", model, now - age * 86400, inp, out);
  db.close();
}
before(async () => {
  box = await sandbox();
  home = join(box.dir, "hermes");
  usageDb(join(home, "state.db"), [[1, "gpt-test", 1_000_000, 100_000], [10, "gpt-test", 2_000_000, 0]]);
  usageDb(join(home, "profiles", "apollo", "state.db"), [[2, "gpt-new", 500_000, 0]]);
  mkdirSync(join(home, "cron", "output", "j1"), { recursive: true });
  writeFileSync(join(home, "cron", "jobs.json"), JSON.stringify({ jobs: [{ id: "j1", script: "daily_ai_usage_snapshot.py" }] }));
  writeFileSync(join(home, "cron", "output", "j1", "2026-10-04_15-00-40.md"), [
    "# Cron Job: Daily AI usage snapshot", "", "**Run Time:** 2026-10-04 15:00:40", "", "**Remote Hermes fleet (not priced)**",
    "- home-bot: 53.6M tokens; `openai-codex/gpt-6.1-sol`.", "- abdullah: 13.8M tokens; `openai-codex/gpt-5.6-sol-900k`.", "- mixed: 1.0M tokens; `openai-codex/gpt-test`.", "- down: unavailable.", "", "**Claude Code CLI**", "- nothing",
  ].join("\n"));
  // the same run's counts by model, which the collector prices: home-bot's model has a rate, abdullah's has none
  mkdirSync(join(home, "cache"), { recursive: true });
  writeFileSync(join(home, "cache", "remote-fleet-usage.json"), JSON.stringify({ generatedAt: "2026-10-04T15:00:41+00:00", rows: [
    { label: "home-bot", models: { "gpt-test": { input: 1_000_000, output: 100_000, cache_read: 0, cache_write: 0 } } },
    { label: "abdullah", models: { "gpt-5.6-sol-900k": { input: 5, output: 5 } } }, { label: "", models: {} }, { label: "no-models" },
    { label: "mixed", models: { "gpt-test": { input: 1_000_000 }, "free/welcome": { input: 9 } } } ] }));
  // A home of its own: the collector reads ~/.codex/sessions for the Codex CLI lane, and the developer's real logs
  // (670 MB on the owner's Mac) took it 30–40 s on a loaded machine. No OpenRouter key either, so nothing calls openrouter.ai.
  const userHome = join(box.dir, "home");
  mkdirSync(userHome, { recursive: true });
  srv = await start(box, { HOME: userHome, OPENROUTER_API_KEY: "", BWOS_HERMES_HOME: home, BWOS_HERMES_SCRIPTS: resolve(import.meta.dirname, "fixtures/hermes-usage"), BWOS_SPEND_PY: "python3" });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} ${a} ≈ ${b}`);

test("the rolling 7 days, priced like the 8 AM report: per model, per agent, a new model priced by its catalog name", async () => {
  const r = await api.get("/os/api/usage");
  assert.equal(r.status, 200);
  const s = r.data.spend;
  assert.equal(s.available, true, s.error);
  assert.equal(r.data.google, null, "no studio.google here: no Google section (other people's OS look the same)");
  assert.equal(r.data.xai, null, "no studio.video.xai here: no xAI section");
  assert.equal(r.data.claude, null, "no Claude Code here (tests never run the developer's own): no Claude section");
  const m = Object.fromEntries(s.hermes.models.map((x: any) => [x.model, x]));
  near(m["gpt-test"].cost.low, 1.2, "1M in at $1 + 0.1M out at $2");
  near(m["gpt-test"].cost.high, 2.4);
  assert.equal(m["gpt-test"].cost.rateBy, "table");
  assert.equal(m["gpt-new"].cost.rateBy, "name", "not in the report's table, but OpenRouter has it");
  near(s.hermes.low, 1.7, "the 10-day-old row is outside the window");
  assert.deepEqual(s.hermes.agents.map((a: any) => [a.profile, Math.round(a.low * 10) / 10]), [["mira/default", 1.2], ["apollo", 0.5]]);
  assert.equal(s.quota.weekly.usedPercent, 42);
  assert.equal(s.source, "report", "Mira's own scripts, not the OS's collectors for another person's OS (test/usage-own.test.ts)");
  assert.deepEqual(Object.keys(s.quota).sort(), ["error", "limitReached", "plan", "short", "weekly"], "his quota block is as it was: no account, no provider");
  assert.equal(s.daily.length, 30);
  near(s.daily.reduce((a: number, d: any) => a + d.lanes.hermes.low, 0), 3.7, "every day in the 30, the old row included");
  assert.deepEqual(r.data.fleet.rows, [
    { label: "home-bot", tokens: 53_600_000, route: "openai-codex/gpt-6.1-sol", low: r.data.fleet.rows[0].low, high: r.data.fleet.rows[0].high },
    { label: "abdullah", tokens: 13_800_000, route: "openai-codex/gpt-5.6-sol-900k", low: null, high: null },
    { label: "mixed", tokens: 1_000_000, route: "openai-codex/gpt-test", low: 1, high: 2, partial: true },
  ]);
  near(r.data.fleet.rows[0].low, 1.2, "the remote bot's week at the same rates as Mira's own");
  near(r.data.fleet.rows[0].high, 2.4);
  assert.deepEqual(s.remoteBots.rows.map((b: any) => [b.label, b.complete]), [["home-bot", true], ["abdullah", false], ["mixed", false]], "a model with no rate isn't priced, and rows that aren't counts are skipped");
  assert.equal(r.data.fleet.asOf, "2026-10-04T15:00:40.000Z");
  assert.equal(r.data.canRefresh, true);
});

test("Command's card: the 7-day range and the Codex quota", async () => {
  const r = await api.get("/os/api/spend");
  assert.equal(r.data.available, true);
  near(r.data.total.low, 1.7);
  near(r.data.total.high, 3.4);
  assert.equal(r.data.quota.weekly.usedPercent, 42);
});

test("a plain load may use the last collection; fresh=1 collects again", async () => {
  usageDb(join(home, "state.db"), [[0.5, "gpt-test", 1_000_000, 0]]);
  near((await api.get("/os/api/usage")).data.spend.hermes.low, 1.7, "cached");
  near((await api.get("/os/api/usage?fresh=1")).data.spend.hermes.low, 2.7, "the new row counted");
});

// No time budget of its own: it waits for the run to say it's done. A collector that hangs is stopped by the server
// after 3 minutes and reported as the error; the runner's timeout is only a net under that.
test("Refresh runs the collector in the background and reports when it's done", { timeout: 5 * 60_000 }, async () => {
  usageDb(join(home, "state.db"), [[0.25, "gpt-test", 1_000_000, 0]]);
  const r = await api.post("/os/api/usage/refresh", {});
  assert.equal(r.status, 200);
  assert.equal(r.data.running, true, "it answers while the collector runs");
  let st = r.data;
  while (st.running) {
    await new Promise((res) => setTimeout(res, 100));
    st = (await api.get("/os/api/usage/refresh")).data;
  }
  assert.equal(st.error, null);
  const s = (await api.get("/os/api/usage")).data.spend;
  assert.ok(Date.parse(s.generatedAt) >= Date.parse(r.data.startedAt), "Usage shows the background run's collection");
  near(s.hermes.low, 3.7, "the row added before Refresh counted");
});

test("a remote bot's dollars never sit beside another run's tokens", async () => {
  writeFileSync(join(home, "cron", "output", "j1", "2026-10-05_15-00-40.md"), [
    "# Cron Job: Daily AI usage snapshot", "", "**Run Time:** 2026-10-05 15:00:40", "", "**Remote Hermes fleet (not priced)**", "- home-bot: 60.0M tokens; `openai-codex/gpt-6.1-sol`.", "", "**Claude Code CLI**",
  ].join("\n"));
  const r = await api.get("/os/api/usage");
  assert.deepEqual(r.data.fleet.rows, [{ label: "home-bot", tokens: 60_000_000, route: "openai-codex/gpt-6.1-sol", low: null, high: null }], "the counts by model are a day older than this report");
});
