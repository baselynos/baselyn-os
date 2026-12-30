// Cron alerts (server/watch.ts) against the real server and a FAKE Hermes home (BWOS_HERMES_HOME), checked every second:
// the first pass only learns where each job is; a new failed run raises exactly one notification (a summary: job, agent,
// a redacted reason); a job opted into "every run" raises a low one; several jobs late with nothing started is a stall.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, home = "";
const MIN = 60_000, NOW = Date.now();
const GH = "ghp_" + "a1B2c3D4e5".repeat(4);
const at = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 500)}`); await sleep(100); }
};
const job = (id: string, name: string, extra: Record<string, unknown>) => ({
  id, name, prompt: "", enabled: true, state: "scheduled", deliver: "local", no_agent: false, failure_streak: 0, last_status: "ok", last_error: null,
  schedule: { kind: "interval", minutes: 60, display: "every 60m" }, ...extra,
});
let jobs: any[] = [];
const write = () => writeFileSync(join(home, "cron", "jobs.json"), JSON.stringify({ jobs }));
const set = (id: string, patch: Record<string, unknown>) => { jobs = jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)); write(); };
const crons = async () => ((await api.get("/os/api/notify?limit=200")).data.items as any[]).filter((n) => n.category === "crons");
const system = async () => ((await api.get("/os/api/notify?limit=200")).data.items as any[]).filter((n) => n.category === "system");
const passes = async () => ((await api.get("/os/api/schedules?fresh=1")).data.items as any[]).find((i) => i.id === "notify-crons")?.runsDone ?? 0;
const afterPasses = async (n: number) => { const p = await passes(); await until(passes, (x) => x >= p + n); };

before(async () => {
  box = await sandbox();
  home = join(box.dir, "hermes");
  mkdirSync(join(home, "cron"), { recursive: true });
  writeFileSync(join(home, "cron", "ticker_heartbeat"), String(Date.now() / 1000));
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.hermes = { api: "", profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] };
  cfg.notify = { cronSeconds: 1 };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  jobs = [
    // already failing when the OS starts: that's the baseline, not news
    job("aaaaaaaaaaa1", "Council sweep", { profile: "otto", last_status: "error", last_error: "old failure", failure_streak: 2, last_run_at: at(NOW - 40 * MIN), next_run_at: at(NOW + 20 * MIN) }),
    job("bbbbbbbbbbb2", "Jade digest", { last_run_at: at(NOW - 30 * MIN), next_run_at: at(NOW + 30 * MIN) }),
    job("ccccccccccc3", "Gmail labeling", { no_agent: true, last_run_at: at(NOW - 20 * MIN), next_run_at: at(NOW + 40 * MIN) }),
  ];
  write();
  srv = await start(box, { BWOS_HERMES_HOME: home, TZ: "UTC" });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("the first pass is a baseline: a job already failing at startup raises nothing", async () => {
  await afterPasses(2);
  assert.deepEqual(await crons(), []);
  assert.deepEqual(await system(), []);
});

test("a new failed run raises one notification: job, agent, a redacted one-line reason, a link to its drawer", async () => {
  set("bbbbbbbbbbb2", { last_run_at: at(Date.now()), last_status: "error", failure_streak: 1, last_error: `Traceback (most recent call last):\n  push failed with token=${GH}\nmore lines` });
  const [n] = await until(crons, (l) => l.length > 0);
  assert.equal(n.title, "Jade digest failed");
  assert.equal(n.body, "Mira · Traceback (most recent call last):");
  assert.doesNotMatch(JSON.stringify(n), /ghp_/);
  assert.equal(n.url, "/?crew=schedules&job=hermes%2Fdefault.bbbbbbbbbbb2");
  assert.equal(n.urgency, "normal");
  await afterPasses(3);
  assert.equal((await crons()).length, 1, "the same run isn't raised again");
  // it fails again an hour later: the same job's failure inside 3 h is the same notification
  set("bbbbbbbbbbb2", { last_run_at: at(Date.now() + 1000), failure_streak: 2, last_error: "again" });
  await afterPasses(3);
  assert.equal((await crons()).length, 1);
  // a delivery failure is a failure too, and says so; the agent is the job's profile
  set("aaaaaaaaaaa1", { last_run_at: at(Date.now()), last_status: "delivery_failed", last_error: null, failure_streak: 0, last_delivery_error: "Discord 403: Missing Access" });
  const two = await until(crons, (l) => l.length === 2);
  assert.equal(two[0].title, "Council sweep failed");
  assert.equal(two[0].body, "Otto · ran, but the delivery failed: Discord 403: Missing Access");
});

test("a run that went fine raises nothing, unless that job is set to every run (a low one), or it's off", async () => {
  await api.post("/os/api/notify/clear", { all: true });
  set("ccccccccccc3", { last_run_at: at(Date.now()) });
  await afterPasses(3);
  assert.deepEqual(await crons(), [], "failures only, by default");
  const r = await api.put("/os/api/notify/settings", { crons: { jobs: { "hermes/default.ccccccccccc3": "every" } } });
  assert.equal(r.data.crons.jobs["hermes/default.ccccccccccc3"], "every");
  set("ccccccccccc3", { last_run_at: at(Date.now() + 1000), last_status: "silent" });
  const [n] = await until(crons, (l) => l.length > 0);
  assert.deepEqual([n.title, n.body, n.urgency], ["Gmail labeling ran", "Mira · nothing to report", "low"]);
  await api.put("/os/api/notify/settings", { crons: { jobs: { "hermes/default.ccccccccccc3": "off" } } });
  set("ccccccccccc3", { last_run_at: at(Date.now() + 2000), last_status: "error", last_error: "boom" });
  await afterPasses(3);
  assert.equal((await crons()).length, 1, "off means off, failures too");
});

test("stalled: several jobs late and nothing started for a while → one System notification, then 'running again'", async () => {
  const t = Date.now();
  writeFileSync(join(home, "cron", "ticker_heartbeat"), String(t / 1000)); // fresh: looping without firing
  jobs = jobs.map((j) => ({ ...j, last_run_at: at(t - 45 * MIN), next_run_at: at(t - 25 * MIN), fire_claim: null }));
  write();
  const [n] = await until(system, (l) => l.length > 0);
  assert.equal(n.title, "Cron looks stalled");
  assert.match(n.body, /^3 jobs are late and nothing has started for 45 min\. The ticker's heartbeat is fresh/);
  assert.equal(n.url, "/?crew=schedules");
  await afterPasses(3);
  assert.equal((await system()).length, 1, "once");
  jobs = jobs.map((j) => ({ ...j, last_run_at: at(Date.now()), next_run_at: at(Date.now() + 30 * MIN) }));
  write();
  const back = await until(system, (l) => l.length === 2);
  assert.deepEqual([back[0].title, back[0].urgency], ["Cron is running again", "low"]);
  const loop = ((await api.get("/os/api/schedules")).data.items as any[]).find((i) => i.id === "notify-crons");
  assert.equal(loop.name, "Cron alerts", "the watcher shows in Crew → Schedules like the OS's other loops");
});
