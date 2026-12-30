// Only synthetic turn projections. CLI counters, cumulative snapshots and old runs cannot inflate T3 usage.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
useSandbox(box);
after(() => rmSync(box.dir, { recursive: true, force: true }));
const dir = join(box.dir, "t3");
mkdirSync(dir);
process.env.T3_USERDATA_DIR = dir;
process.env.CLAUDE_CONFIG_DIR = process.env.CODEX_HOME = join(box.dir, "empty");
process.env.BWOS_ANTIGRAVITY_DIRS = "";
const { collect, collectT3 } = await import("../scripts/bwos-usage.mjs");
const { save, DIR, t3Usage } = await import("../server/usage-devices.ts");
const now = new Date("2025-11-02T09:30:00Z");
const first = "2025-11-02T08:00:00.000Z", second = "2025-11-02T09:00:00.000Z";
const day = "2025-11-02";
const cost = (60 + 25 * 0.25 + 15 * 2 + 5 * 4) / 1e6;
const expected = { input: 60, output: 5, cache_read: 25, cache_write: 15, turns: 1, partial: 0, unavailable: 0, cost };

test("missing T3 records leave the old report untouched", async () => {
  assert.equal(await collectT3(now, box.dir), undefined);
  const r = await collect(now);
  assert.ok(!("t3" in r));
  save("sample", r);
  assert.deepEqual(t3Usage(now), { generatedAt: null, days: {}, hours: {} });
});

test("only T3 per-turn counts cross the wire, once per native turn, with no CLI-spend contribution", async () => {
  const db = new DatabaseSync(join(dir, "statev2.sqlite"));
  db.exec(`CREATE TABLE orchestration_v2_projection_provider_threads (provider_thread_id TEXT PRIMARY KEY, driver TEXT);
    CREATE TABLE orchestration_v2_projection_provider_turns (provider_turn_id TEXT PRIMARY KEY, provider_thread_id TEXT,
    started_at TEXT, status TEXT, payload_json TEXT);
    INSERT INTO orchestration_v2_projection_provider_threads VALUES ('private-thread','codex'),('another','claudeAgent'),('third','custom-private-name');`);
  let seq = 0;
  const add = (stamp: string, nativeId: string, thread = "private-thread", usage = {}, status = "completed") => {
    db.prepare("INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?, ?)").run(String(++seq), thread, stamp, status,
      JSON.stringify({ nativeTurnRef: { nativeId }, model: "fixture-model", tokenUsage: { inputTokens: 1_000_000 }, text: "private-text",
        turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", models: ["fixture-model"], inputTokens: 100, outputTokens: 5,
          cachedInputTokens: 25, cacheCreationTokens: 15, reasoningTokens: 3, otherUsage: { inputTokens: 1000 }, ...usage } }));
  };
  add(first, "native-id", "private-thread", { usageStatus: "partial" });
  add(first, "native-id");
  add(second, "next", "another", { usageStatus: "partial", models: ["unpriced"] }, "interrupted");
  add(second, "missing", "third", { usageStatus: "unavailable" });
  add(second, "future", "another", {}, "running");
  add("2025-11-02T10:00:00Z", "later");
  add("2025-11-01T09:59:59Z", "out-of-hour-range");
  add("2025-11-01T10:00:00Z", "first-hour");
  add("2025-10-01T06:30:00Z", "prior-pacific-day");
  add("2024-11-03T08:00:00Z", "oldest");
  add("2024-11-03T06:59:59Z", "too-old");
  db.close();
  writeFileSync(join(dir, "usage-model-rates.json"), JSON.stringify({ document: { "fixture-model": {
    input_cost_per_token: 1e-6, output_cost_per_token: 4e-6, cache_read_input_token_cost: 0.25e-6, cache_creation_input_token_cost: 2e-6,
  } } }));
  const report = await collect(now);
  assert.deepEqual(report.days, {});
  assert.deepEqual(report.window.codexCli, {});
  const t3 = report.t3!;
  assert.deepEqual(t3.days[day].codex, expected);
  assert.deepEqual(t3.hours[first].codex, expected);
  assert.deepEqual(t3.hours[second].claudeAgent, { ...expected, partial: 1, cost: null });
  assert.equal(t3.days[day].other.unavailable, 1);
  assert.equal(t3.days[day].other.turns, 0);
  assert.equal(Object.keys(t3.hours).length, 3);
  assert.ok(t3.hours["2025-11-01T10:00:00.000Z"]);
  assert.ok(t3.days["2025-09-30"]);
  assert.ok(t3.days["2024-11-03"]);
  assert.ok(!t3.days["2024-11-02"]);
  assert.doesNotMatch(JSON.stringify(t3), /private|native-id|fixture-model|unpriced|thread|session|path/);
  save("sample", report);
  save("sample", report);
  assert.deepEqual(t3Usage(now).days[day].codex, expected);
  const stored = JSON.parse(readFileSync(join(DIR, "sample--macbook.json"), "utf8"));
  assert.deepEqual(stored.days, {});
  assert.deepEqual(stored.window.codexCli, {});
});

test("bounded strict counts only, merged by provider and time without filling gaps", () => {
  const store = (days: unknown, hours: unknown = {}) => save("sample", {
    device: "desktop", generatedAt: now.toISOString(), t3: { days, hours },
  });
  for (const invalid of [{ ...expected, text: "never store" }, { ...expected, input: -1 }, { ...expected, cost: "0" }, { ...expected, partial: 2 }])
    assert.throws(() => store({ [day]: { codex: invalid } }));
  assert.throws(() => store({ [day]: { "unknown-driver": expected } }));
  assert.throws(() => store({ "2025-02-30": {} }));
  assert.throws(() => store({ "2024-11-02": {} }));
  assert.throws(() => store({}, { "2025-11-02T09:00:01.000Z": {} }));
  assert.throws(() => store({}, { "2025-11-01T09:00:00.000Z": {} }));
  save("sample", { device: "macbook", generatedAt: now.toISOString(), t3: { days: { [day]: { codex: expected } }, hours: { [first]: { codex: expected } } } });
  store({ [day]: { codex: { ...expected, cost: null } } });
  const result = t3Usage(now);
  assert.equal(result.days[day].codex?.input, 120);
  assert.equal(result.days[day].codex?.cost, null);
  assert.equal(result.generatedAt, now.toISOString());
  assert.equal(Object.keys(t3Usage(new Date(+now + 86_400_000)).hours).length, 0);
});

test("a year later and after a report without T3, first counted days still contribute once", () => {
  const old = "2023-04-01", start = "2023-04-02T08:00:00Z";
  const older = { device: "older", generatedAt: start, t3: { days: { [old]: { codex: expected } }, hours: {} } };
  save("sample", older);
  save("sample", older);
  save("sample", { ...older, t3: { days: { [old]: { codex: { ...expected, input: 4 } } }, hours: {} } });
  save("sample", { device: older.device, generatedAt: now.toISOString() });
  assert.deepEqual(t3Usage(now).days[old].codex, expected);
  const another = "2025-08-15";
  const latest = { device: older.device, generatedAt: now.toISOString(), t3: { days: { [another]: { claudeAgent: expected } }, hours: {} } };
  save("sample", latest);
  save("sample", latest);
  assert.deepEqual(t3Usage(now).days[old].codex, expected);
  assert.equal(t3Usage(now).days[another].claudeAgent?.turns, 1);
  assert.equal(t3Usage(now).days[old].codex?.input, 60);
});

test("an unchanged T3 day keeps its recorded estimate after a catalog change", () => {
  const date = "2025-10-18";
  const put = (cost: number) => save("sample", { device: "price-test", generatedAt: now.toISOString(),
    t3: { days: { [date]: { codex: { ...expected, cost } } }, hours: {} } });
  put(2);
  put(12);
  assert.equal(t3Usage(now).days[date].codex?.cost, 2);
});
