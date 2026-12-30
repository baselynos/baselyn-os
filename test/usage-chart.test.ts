import { test } from "node:test";
import assert from "node:assert/strict";
import { usageChart } from "../server/usage-chart.ts";
import { isUsageChart, tokenBreakdown, usageSummary, usageView } from "../src/lib/usage-chart.ts";

function example() {
  const now = new Date("2026-11-01T09:50:00Z");
  const turn = { input: 17, output: 3, cache_read: 5, cache_write: 2, turns: 1, partial: 0, unavailable: 0, cost: 0.23 };
  return usageChart({
    now, timeZone: "America/Los_Angeles", ledger: null,
    saved: [
      { source: "Device", name: "Studio", day: "2026-06-05", tokens: 8000, cost: null },
      { source: "Device", name: "Studio", day: "2026-11-01", tokens: 4000000000, cost: 0.23 },
      { source: "Device", name: "Notebook", day: "2026-11-01", tokens: 9, cost: 1.2 },
      { source: "Hermes", name: "Studio", day: "2026-11-01", tokens: 50, cost: 1 },
    ],
    spend: { available: true, activityDays: [["2026-11-01", "Studio", 10, 0.5]],
      activityHours: [["2026-11-01T08:00:00.000Z", "Studio", 4, 0.2]] },
    devices: [
      { machine: "Studio", tool: "Codex CLI", hour: "2026-11-01T09:00:00.000Z", tokens: 9, cost: 1 },
      { machine: "Studio", tool: "Claude Code", hour: "2026-11-01T09:00:00.000Z", tokens: 3, cost: null },
    ],
    t3: { days: { "2026-11-01": { codex: turn } }, generatedAt: now.toISOString(), hours: {} },
    fleet: { rows: [{ label: "Teammate", tokens: 16543, low: 2, high: 3, route: null }], asOf: now.toISOString(), note: null },
    claude: null, google: null,
  });
}

test("Only me includes all local machines and agents once, excludes remote weekly totals, and keeps T3 independent", () => {
  const data = example();
  assert.ok(isUsageChart(data));
  const mine = usageView(data, "Only me");
  assert.equal(mine.team.length, 0);
  assert.equal(data.team.length, 1);
  const totals = usageSummary(mine, "All", "Tokens", "Highest", []);
  assert.equal(totals.total, 4000008059);
  assert.equal(totals.peak, 4000000059);
  assert.equal(usageSummary(mine, "7d", "Tokens", "Highest", [totals.rows[0].id]).total, 59);
  assert.equal(usageSummary(usageView(data, "Hermes"), "7d", "Tokens", "Name", []).total, 50);
  assert.equal(usageSummary(usageView(data, "T3"), "7d", "Tokens", "Name", []).total, 27);
  const t3 = usageView(data, "T3");
  assert.equal(t3.lifetime?.tokens, 27);
  assert.equal(t3.months.length, 1);
  const allT3 = usageSummary(t3, "All", "Tokens", "Highest", []);
  assert.equal(allT3.total, 27);
  assert.deepEqual(tokenBreakdown(allT3, null).map(r => r.tokens), [17, 5, 2, 3]);
  assert.deepEqual(tokenBreakdown(usageSummary(t3, "All", "Tokens", "Name", [allT3.rows[0].id]), null), []);
  assert.equal(new Set(totals.rows.map((r) => r.name)).size, 3);
});

test("real hourly samples stay distinct across fall-back and absent hours, turns and prices stay unknown", () => {
  const data = example();
  const out = usageSummary(data, "24h", "Tokens", "Highest", []);
  assert.notEqual(out.labels.at(-1), out.labels.at(-2));
  assert.equal(out.peak, 12);
  assert.equal(out.total, 16);
  assert.equal(usageSummary(data, "24h", "Cost", "Lowest", []).partial, true);
  assert.equal(usageSummary(usageView(data, "T3"), "24h", "Tokens", "Name", []).total, null);
  assert.equal(isUsageChart({ ...data, series: [{ ...data.series[0], hourly: [1] }] }), false);
});

test("a missing model price never erases known costs for the day, month or device", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const data = usageChart({
    now, timeZone: "UTC", ledger: null,
    saved: [
      { source: "Device", name: "Studio", day: "2026-11-02", tokens: 300, cost: 5, partial: true },
      { source: "Device", name: "Studio", day: "2026-11-03", tokens: 20, cost: null },
      { source: "Device", name: "Studio", day: "2026-11-28", tokens: 50, cost: 2 },
      { source: "Hermes", name: "Local", day: "2026-11-02", tokens: 200, cost: 3 },
    ],
    spend: { available: true, activityDays: [["2026-11-02", "Local", 300, 99]] },
    devices: [], t3: { days: {}, hours: {}, generatedAt: null },
    fleet: { rows: [], asOf: now.toISOString(), note: null }, claude: null, google: null,
  });
  assert.ok(isUsageChart(data));
  const all = usageSummary(data, "All", "Cost", "Highest", []);
  assert.equal(all.total, 10);
  assert.equal(all.partial, true);
  assert.equal(usageSummary(data, "30d", "Cost", "Name", []).total, 10);
  assert.equal(usageSummary(data, "7d", "Cost", "Name", []).partial, false);
  assert.equal(usageSummary(data, "All", "Tokens", "Name", []).total, 670);
  assert.equal(usageSummary(data, "All", "Cost", "Name", ["Device:Studio"]).total, 3);
  assert.equal(usageSummary(data, "All", "Cost", "Name", ["Device:Studio"]).partial, true);
});
