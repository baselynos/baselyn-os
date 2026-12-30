import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
useSandbox(box);
after(() => rmSync(box.dir, { recursive: true, force: true }));
process.env.T3_USERDATA_DIR = process.env.CLAUDE_CONFIG_DIR = process.env.CODEX_HOME = box.dir;
process.env.BWOS_ANTIGRAVITY_DIRS = "";
const { collect } = await import("../scripts/bwos-usage.mjs");
const { save, deviceHours } = await import("../server/usage-devices.ts");
const now = new Date("2025-11-02T09:30:00Z");
const a = "2025-11-02T08:00:00.000Z", b = "2025-11-02T09:00:00.000Z";

test("device hours preserve both Pacific 1am hours without repeating resumed messages or cumulative tokens", async () => {
  const log = (dir: string, events: object[]) => {
    mkdirSync(join(box.dir, dir));
    writeFileSync(join(box.dir, dir, "private.jsonl"), events.map(e => JSON.stringify(e)).join("\n"));
  };
  const msg = (timestamp: string, model = "priced") => ({ timestamp, requestId: timestamp, message: {
    model, id: model, usage: { input_tokens: 30, output_tokens: 5 }, content: "private",
  } });
  log("projects", [msg(a), msg(a), msg(b), msg(b, "unpriced"), msg("2025-11-01T09:59:59Z")]);
  const count = (timestamp: string, n: number) => ({ timestamp, type: "event_msg", payload: {
    type: "token_count", info: { total_token_usage: { input_tokens: n, cached_input_tokens: 2 } },
  } });
  log("sessions", [count("2025-11-01T09:00:00Z", 100), count(b, 120), count(b, 120)]);
  writeFileSync(join(box.dir, "usage-model-rates.json"), JSON.stringify({ document: { priced: {
    input_cost_per_token: 1e-6, output_cost_per_token: 4e-6,
  } } }));
  const report = await collect(now);
  assert.deepEqual(report.hours, { [a]: { claudeCode: [35, 0.00005] }, [b]: { claudeCode: [70, null], codexCli: [20, null] } });
  save("test", { ...report, label: "Laptop" });
  save("test", { ...report, label: "Laptop" });
  assert.deepEqual(deviceHours(now), [
    { machine: "Laptop", hour: a, tool: "Claude Code", tokens: 35, cost: 0.00005 },
    { machine: "Laptop", hour: b, tool: "Claude Code", tokens: 70, cost: null },
    { machine: "Laptop", hour: b, tool: "Codex CLI", tokens: 20, cost: null },
  ]);
  assert.deepEqual(deviceHours(new Date(+now + 86_400_000)), []);
});

test("only bounded whole-hour totals are accepted", () => {
  const store = (hours: object) => save("test", { device: "desktop", generatedAt: now.toISOString(), hours });
  for (const point of [[-1, null], [1, -1], [1, "1"], [2, 1, "private"], [0.5, 0]])
    assert.throws(() => store({ [a]: { codexCli: point } }));
  for (const stamp of ["2025-11-01T09:00:00.000Z", "2025-11-02T09:01:00.000Z", "2025-11-02T10:00:00.000Z"])
    assert.throws(() => store({ [stamp]: { antigravity: [5, 0] } }));
  assert.throws(() => store({ [a]: { t3: [1, 2] } }));
  store({ [a]: { antigravity: [5, null] } });
  assert.ok(deviceHours(now).some(row => row.tool === "Antigravity" && row.tokens === 5));
});
