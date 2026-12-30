// AI use from another machine (the MacBook): scripts/bwos-usage.mjs counts its Claude Code, Codex and Antigravity
// logs, the OS keeps the counts (server/usage-devices.ts) and prices them beside Mira's (scripts/ai-spend.py, fake
// Hermes collectors in fixtures/hermes-usage, where gpt-test and gpt-new cost $1 in / $2 out per 1M).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  box = await sandbox();
  const home = join(box.dir, "hermes");
  mkdirSync(join(home, "cron"), { recursive: true });
  writeFileSync(join(home, "cron", "jobs.json"), JSON.stringify({ jobs: [] }));
  srv = await start(box, { BWOS_HERMES_HOME: home, BWOS_HERMES_SCRIPTS: resolve(import.meta.dirname, "fixtures/hermes-usage"), BWOS_SPEND_PY: "python3" });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} ${a} ≈ ${b}`);
const T = (input: number, output = 0) => ({ input, output, cache_read: 0, cache_write: 0 });
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
const report = (over: Record<string, unknown> = {}) => ({
  device: "macbook", label: "MacBook", generatedAt: new Date().toISOString(),
  window: { claudeCode: { "gpt-test": T(1_000_000, 100_000) }, codexCli: { "gpt-new": T(500_000) }, antigravity: { "gpt-test": T(200_000, 50_000) } },
  days: { [today]: { claudeCode: { "gpt-test": T(1_000_000, 100_000) }, codexCli: { "gpt-new": T(500_000) }, antigravity: { "gpt-test": T(200_000, 50_000) } } },
  sessions: { claudeCode: 3, codexCli: 7, antigravity: 4 }, ...over,
});
/** The chart's day the report counted. Not "the last day": the collector (scripts/ai-spend.py) reads the machine's clock
 *  as it runs, so in a run across Pacific midnight the last day is a newer, empty one and the report's is the one before. */
const reportDay = (s: any) => { const d = s.daily.find((x: any) => x.date === today); assert.ok(d, `the chart has ${today}`); return d; };
const send = (body: unknown, key: string | null = AGENT_KEY) => fetch(`${box.base}/os/api/agent/usage`, {
  method: "POST", headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body),
});

test("a machine's counts are priced beside Mira's: its own lanes, the daily split, the 7-day total and Command's card", async () => {
  const r = await send(report());
  assert.equal(r.status, 200, await r.clone().text());
  assert.deepEqual(await r.json(), { ok: true, device: "macbook", days: 1 });
  const s = (await api.get("/os/api/usage?fresh=1")).data.spend;
  assert.equal(s.available, true, s.error);
  assert.equal(s.devices.length, 1);
  const mac = s.devices[0];
  assert.equal(mac.label, "MacBook");
  near(mac.claudeCode.low, 1.2, "1M in at $1 + 0.1M out at $2");
  near(mac.codexCli.low, 0.5);
  near(mac.antigravity.low, 0.3, "0.2M in at $1 + 0.05M out at $2");
  assert.deepEqual(mac.sessions, { claudeCode: 3, codexCli: 7, antigravity: 4 });
  near(reportDay(s).lanes["device:mira--macbook"].low, 2.0, "the report's day, the machine's lane");
  near(reportDay(s).models["gpt-test"].low, 1.5, "and its models in the day's chart");
  const card = (await api.get("/os/api/spend")).data;
  near(card.total.low, 2.0, "nothing on Mira here, so the total is the MacBook's");
  assert.deepEqual(card.devices.map((d: any) => d.label), ["MacBook"]);
});

test("a machine off for over a week counts nothing in the 7 days, but keeps its days", async () => {
  const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
  assert.equal((await send(report({ device: "old-laptop", label: "Old laptop", generatedAt: old }))).status, 200);
  const s = (await api.get("/os/api/usage?fresh=1")).data.spend;
  const lap = s.devices.find((d: any) => d.label === "Old laptop");
  assert.equal(lap.claudeCode.tokens + lap.codexCli.tokens + lap.antigravity.tokens, 0);
  near(reportDay(s).lanes["device:mira--old-laptop"].low, 2.0);
});

test("only counts from an agent key get in: no prompts, no bad numbers, no strangers, a few machines per key", async () => {
  assert.equal((await send(report(), null)).status, 403, "no key");
  assert.equal((await fetch(`${box.base}/os/api/agent/usage`, { method: "POST", headers: { cookie: `bwos=x` }, body: "{}" })).status, 403);
  for (const [why, body] of [
    ["negative tokens", report({ window: { claudeCode: { "gpt-test": T(-5) } } })],
    ["fractional tokens", report({ window: { codexCli: { "gpt-test": T(1.5) } } })],
    ["a model name with spaces", report({ window: { claudeCode: { "rm -rf /": T(1) } } })],
    ["a day that isn't one", report({ days: { "2026-13-45": {} } })],
    ["a device name with a path", report({ device: "../etc" })],
    ["a time in the future", report({ generatedAt: new Date(Date.now() + 86_400_000).toISOString() })],
    ["text where counts go", report({ window: { claudeCode: { "gpt-test": "the whole prompt" } } })],
  ] as const) {
    const r = await send(body);
    assert.equal(r.status, 400, `${why}: ${await r.text()}`);
  }
  for (const d of ["m3", "m4"]) assert.equal((await send(report({ device: d }))).status, 200);
  assert.equal((await send(report({ device: "m5" }))).status, 400, "a fifth machine for one key");
  assert.equal((await send(report({ device: "macbook" }))).status, 200, "an existing one still updates");
});

test("the Mac's counter: Claude Code, Codex and Antigravity SQLite DBs, Pacific days, nothing older than 30 days", async () => {
  const home = mkdtempSync(join(tmpdir(), "bwos-usage-"));
  const claude = join(home, "claude", "projects", "-Users-x-proj");
  const codex = join(home, "codex", "sessions", "2026", "10", "12");
  const agy = join(home, "antigravity", "conversations");
  mkdirSync(claude, { recursive: true });
  mkdirSync(codex, { recursive: true });
  mkdirSync(agy, { recursive: true });
  const at = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const msg = (id: string, req: string, when: string, usage: object, model = "claude-opus-5-5") =>
    JSON.stringify({ type: "assistant", sessionId: "s1", requestId: req, timestamp: when, message: { id, model, usage, content: [{ type: "text", text: "never read" }] } });
  const u = { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50 };
  writeFileSync(join(claude, "a.jsonl"), [msg("m1", "r1", at(2), u), msg("m1", "r1", at(2), u), msg("m2", "r2", at(3), u),
    msg("m3", "r3", at(1), u, "<synthetic>"), msg("m4", "r4", at(24 * 40), u), JSON.stringify({ type: "user", message: { content: "a prompt" } })].join("\n"));
  writeFileSync(join(claude, "b.jsonl"), msg("m2", "r2", at(3), u)); // a resumed session repeats an earlier message
  writeFileSync(join(codex, "rollout-1.jsonl"), [
    { type: "turn_context", timestamp: at(5), payload: { model: "gpt-6-astra" } },
    { type: "event_msg", timestamp: at(5), payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50 } } } },
    { type: "event_msg", timestamp: at(4), payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1500, cached_input_tokens: 600, output_tokens: 80 } } } },
  ].map((e) => JSON.stringify(e)).join("\n"));

  // Synthetic Antigravity SQLite DB: protobuf helpers to build gen_metadata + steps (same request id deduped across both)
  const encVarint = (n: number) => {
    const out: number[] = [];
    let v = BigInt(n);
    do { let b = Number(v & 127n); v >>= 7n; if (v > 0n) b |= 128; out.push(b); } while (v > 0n);
    return Uint8Array.from(out);
  };
  const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let off = 0; for (const p of parts) { out.set(p, off); off += p.length; } return out;
  };
  const pbInt = (field: number, val: number) => concat(encVarint(field * 8), encVarint(val));
  const pbBytes = (field: number, val: Uint8Array | string) => {
    const b = typeof val === "string" ? new TextEncoder().encode(val) : val;
    return concat(encVarint(field * 8 + 2), encVarint(b.length), b);
  };
  const pbTs = (ms: number) => pbInt(1, Math.floor(ms / 1000));
  const recentMs = Date.now() - 2 * 3_600_000;
  const oldMs = Date.now() - 40 * 86_400_000;
  const usage1 = concat(pbInt(1, 1532), pbInt(2, 500), pbInt(3, 120), pbInt(4, 30), pbInt(5, 4000), pbBytes(11, "req-dup-1"));
  const usage2 = concat(pbInt(1, 1532), pbInt(2, 200), pbInt(9, 40), pbInt(10, 60), pbInt(5, 1000), pbBytes(11, "req-unique-2"));
  const usageOld = concat(pbInt(1, 1532), pbInt(2, 999), pbInt(3, 999), pbBytes(11, "req-old-3"));
  const db = new DatabaseSync(join(agy, "conv-1.db"));
  db.exec("create table gen_metadata (idx integer, data blob); create table steps (idx integer, metadata blob);");
  const genData = concat(pbInt(3, 1532), pbBytes(4, usage1), pbBytes(9, pbBytes(4, pbTs(recentMs))), pbBytes(19, "Gemini 4 Neon (xhigh)"));
  db.prepare("insert into gen_metadata values (?, ?)").run(1, pbBytes(1, genData));
  const stepDup = concat(pbBytes(8, pbTs(recentMs)), pbBytes(9, usage1), pbBytes(24, concat(pbInt(1, 1532), pbBytes(12, "Gemini 4 Neon (high)"))));
  const stepUnique = concat(pbBytes(8, pbTs(recentMs)), pbBytes(9, usage2), pbBytes(24, pbInt(1, 1532)));
  const stepOld = concat(pbBytes(8, pbTs(oldMs)), pbBytes(9, usageOld), pbBytes(24, pbInt(1, 1532)));
  db.prepare("insert into steps values (?, ?)").run(1, stepDup);
  db.prepare("insert into steps values (?, ?)").run(2, stepUnique);
  db.prepare("insert into steps values (?, ?)").run(3, stepOld);
  db.close();

  const old = Date.now() / 1000 - 40 * 86_400;
  writeFileSync(join(claude, "ancient.jsonl"), msg("m9", "r9", at(24 * 45), u));
  utimesSync(join(claude, "ancient.jsonl"), old, old);
  process.env.CLAUDE_CONFIG_DIR = join(home, "claude");
  process.env.CODEX_HOME = join(home, "codex");
  process.env.BWOS_ANTIGRAVITY_DIRS = agy;
  const { collect } = await import("../scripts/bwos-usage.mjs");
  const r = await collect();
  assert.deepEqual(r.window.claudeCode, { "claude-opus-5-5": { input: 20, output: 200, cache_read: 2000, cache_write: 100 } }, "m1 and m2 once each; synthetic and 40-day-old skipped");
  assert.deepEqual(r.window.codexCli, { "gpt-6-astra": { input: 900, output: 80, cache_read: 600, cache_write: 0 } }, "1500 in − 600 cached; 80 out");
  assert.deepEqual(r.window.antigravity, { "gemini-4-neon": { input: 700, output: 220, cache_read: 5000, cache_write: 30 } }, "step+gen deduped by request id, thinking+text summed, 40-day-old skipped");
  assert.deepEqual(r.sessions, { claudeCode: 1, codexCli: 1, antigravity: 1 });
  assert.ok(Object.keys(r.days).every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
  assert.ok(!JSON.stringify(r).includes("never read") && !JSON.stringify(r).includes("a prompt") && !JSON.stringify(r).includes(home), "counts only");
});
