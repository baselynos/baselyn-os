// Crew → Schedules' buttons (server/schedule-actions.ts) against the real server and a stand-in `hermes` command: a new
// job is Hermes' own `cron create`, run as the chosen agent (its Hermes home), and Pause / Resume / Run now are its own
// `cron pause | resume | run`. The OS never writes jobs.json itself, checks what it's given, and agents can't use any of it.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const NOW = Date.now();
const at = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, home: string, log: string;

// stands in for Hermes' CLI: logs each call (its arguments and HERMES_HOME) and changes that home's jobs.json the way
// Hermes would, so Schedules shows the result on its next read
const FAKE = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
const args = process.argv.slice(2), h = process.env.HERMES_HOME, file = h + "/cron/jobs.json";
appendFileSync(new URL("./cli.log", import.meta.url), JSON.stringify({ args, home: h, keys: Object.keys(process.env).filter((k) => /KEY|TOKEN/.test(k)) }) + "\\n");
let d; try { d = JSON.parse(readFileSync(file, "utf8")); } catch { mkdirSync(h + "/cron", { recursive: true }); d = { jobs: [] }; }
const [, cmd, ...rest] = args;
const job = (id) => d.jobs.find((j) => j.id === id);
if (cmd === "create") {
  const name = rest[rest.indexOf("--name") + 1];
  const pos = []; for (let i = 0; i < rest.length; i++) { if (rest[i].startsWith("--")) { i++; continue; } pos.push(rest[i]); }
  d.jobs.push({ id: "c0ffee000001", name, prompt: pos[1], schedule: { kind: "cron", expr: pos[0], display: pos[0] }, schedule_display: pos[0], state: "scheduled", enabled: true, deliver: "local", last_status: null, failure_streak: 0, next_run_at: null, last_run_at: null, created_at: new Date().toISOString(), repeat: { times: null, completed: 0 }, skills: [] });
  console.log("Created job c0ffee000001");
} else if (cmd === "pause") { const j = job(rest[0]); if (!j) { console.error("no such job"); process.exit(1); } j.state = "paused"; j.paused_at = new Date().toISOString(); console.log("Paused"); }
else if (cmd === "resume") { const j = job(rest[0]); j.state = "scheduled"; j.paused_at = null; console.log("Resumed"); }
else if (cmd === "edit") { const j = job(rest.at(-1)), at = (f) => rest[rest.indexOf(f) + 1]; const w = at("--schedule"), n = /^every (\\d+)([mh])$/.exec(w);
  j.schedule = n ? { kind: "interval", minutes: Number(n[1]) * (n[2] === "h" ? 60 : 1), display: w } : { kind: "cron", expr: w, display: w }; j.schedule_display = w; if (rest.includes("--timezone")) j.timezone = at("--timezone"); j.next_run_at = null; console.log("Updated"); }
else if (cmd === "run") { console.log("Will run on the next tick"); }
writeFileSync(file, JSON.stringify(d));
`;

before(async () => {
  box = await sandbox();
  home = join(box.dir, "hermes");
  const otto = join(home, "profiles", "otto");
  mkdirSync(join(otto, "cron"), { recursive: true });
  mkdirSync(join(home, "cron"), { recursive: true });
  writeFileSync(join(home, "cron", "jobs.json"), JSON.stringify({ jobs: [] }));
  writeFileSync(join(otto, "cron", "jobs.json"), JSON.stringify({ updated_at: at(NOW), jobs: [{ id: "bbbbbbbbbbb2", name: "Council sweep", profile: "otto", prompt: "Sweep the council.", schedule: { kind: "interval", minutes: 60, display: "every 60m" }, schedule_display: "every 60m",
    state: "scheduled", enabled: true, deliver: "local", last_status: "ok", failure_streak: 0, next_run_at: at(NOW + 20 * 60_000), last_run_at: at(NOW - 40 * 60_000), created_at: at(NOW - 86_400_000), repeat: { times: null, completed: 3 }, skills: [] }] }));
  const bin = join(box.dir, "hermes-cli.mjs");
  writeFileSync(bin, FAKE); chmodSync(bin, 0o755);
  log = join(box.dir, "cli.log");
  writeFileSync(log, "");
  configure(box, (c) => { c.hermes = { api: "", profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] }; c.jot = { timezone: "America/Los_Angeles" }; });
  srv = await start(box, { BWOS_HERMES_HOME: home, BWOS_HERMES_CLI: bin, FAKE_LOG: log });
  api = client(box);
});
after(async () => { await stop(srv); });
const calls = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const job = async (id: string) => ((await api.get("/os/api/schedules?fresh=1")).data.items as any[]).find((i) => i.id === id);

test("a new schedule is Hermes' own cron create, run as the chosen agent, and Schedules shows it", async () => {
  const r = await api.post("/os/api/schedules/new", { profile: "otto", name: "Monday money check", schedule: "0 9 * * 1", prompt: "Check this week's bills. Don't pay anything.", deliver: "local" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = calls().at(-1);
  assert.deepEqual(c.args, ["cron", "create", "--name", "Monday money check", "--deliver", "local", "--timezone", "America/Los_Angeles", "0 9 * * 1", "Check this week's bills. Don't pay anything."]);
  assert.equal(c.home, join(home, "profiles", "otto"), "as Otto");
  assert.deepEqual(c.keys, [], "no OS key or token reaches Hermes' command");
  const made = await job("otto.c0ffee000001");
  assert.equal(made?.name, "Monday money check");
});

test("what it's given is checked first; agents can't make or change schedules here", async () => {
  const before_ = calls().length;
  for (const bad of [
    { profile: "nobody", name: "x", schedule: "every 1h", prompt: "x" },
    { profile: "otto", name: "", schedule: "every 1h", prompt: "x" },
    { profile: "otto", name: "x", schedule: "whenever", prompt: "x" },
    { profile: "otto", name: "x", schedule: "61 25 * * *", prompt: "x" },
    { profile: "otto", name: "x", schedule: "every 1h", prompt: "" },
  ]) assert.equal((await api.post("/os/api/schedules/new", bad)).status, 400, JSON.stringify(bad));
  const agent = await fetch(`${box.base}/os/api/schedules/new`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ profile: "otto", name: "x", schedule: "every 1h", prompt: "x" }) });
  assert.equal(agent.status, 403);
  assert.equal((await fetch(`${box.base}/os/api/schedules/hermes/otto.bbbbbbbbbbb2/pause`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}` } })).status, 403);
  assert.equal(calls().length, before_, "nothing reached Hermes");
});

test("Pause, Resume and Run now are Hermes' own commands on that agent's job", async () => {
  assert.equal((await api.post("/os/api/schedules/hermes/otto.bbbbbbbbbbb2/pause", {})).status, 200);
  assert.deepEqual(calls().at(-1).args, ["cron", "pause", "bbbbbbbbbbb2"]);
  assert.equal((await job("otto.bbbbbbbbbbb2")).state, "paused");
  assert.equal((await api.post("/os/api/schedules/hermes/otto.bbbbbbbbbbb2/pause", {})).status, 409, "already paused");
  assert.equal((await api.post("/os/api/schedules/hermes/otto.bbbbbbbbbbb2/resume", {})).status, 200);
  assert.equal((await job("otto.bbbbbbbbbbb2")).state, "active");
  assert.equal((await api.post("/os/api/schedules/hermes/otto.bbbbbbbbbbb2/run", {})).status, 200);
  assert.deepEqual(calls().at(-1).args, ["cron", "run", "bbbbbbbbbbb2"]);
  assert.equal(calls().at(-1).home, join(home, "profiles", "otto"));
  assert.equal((await api.post("/os/api/schedules/hermes/otto.nope00000000/run", {})).status, 404);
  assert.equal((await api.post("/os/api/schedules/hermes/otto.bbbbbbbbbbb2/remove", {})).status, 404, "no remove from here");
  assert.equal((await api.post("/os/api/schedules/hermes/..%2Fx.bbbbbbbbbbb2/run", {})).status >= 400, true);
});

test("Change Time is Hermes' own cron edit: the days and time picked, on the owner's clock, and the list says it back", async () => {
  const time = (body: unknown, id = "otto.bbbbbbbbbbb2") => api.post(`/os/api/schedules/hermes/${id}/time`, body);
  const r = await time({ schedule: "15 16 * * 1-5", timezone: "America/New_York" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(calls().at(-1).args, ["cron", "edit", "--schedule", "15 16 * * 1-5", "--timezone", "America/New_York", "bbbbbbbbbbb2"]);
  assert.equal(calls().at(-1).home, join(home, "profiles", "otto"));
  const j = (await api.get("/os/api/schedules?fresh=1&tz=America/New_York")).data.items.find((i: any) => i.id === "otto.bbbbbbbbbbb2");
  assert.match(j.schedule.human, /^Weekdays at 4:15 PM/, "read on the zone it was set in, not the machine's");
  assert.equal((await time({ schedule: "every 2h", timezone: "America/New_York" })).status, 200);
  assert.deepEqual(calls().at(-1).args, ["cron", "edit", "--schedule", "every 2h", "bbbbbbbbbbb2"], "every so often needs no zone");
  assert.equal((await time({ schedule: "Every 02 H" })).status, 200);
  assert.deepEqual(calls().at(-1).args, ["cron", "edit", "--schedule", "every 2h", "bbbbbbbbbbb2"], "written one way");
  const n = calls().length;
  for (const bad of [{ schedule: "whenever" }, { schedule: "" }, {}, { schedule: "30m" }, { schedule: "30 m", timezone: "America/New_York" }, { schedule: "every 0h" }, { schedule: "61 25 * * *" }, { schedule: "0 9 * *" },
    { schedule: "0 9 * * *", timezone: "Mars/Base" }, { schedule: "0 9 * * *", timezone: 5 }]) assert.equal((await time(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await time({ schedule: "every 2h" }, "otto.nope00000000")).status, 404);
  const agent = await fetch(`${box.base}/os/api/schedules/hermes/otto.bbbbbbbbbbb2/time`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ schedule: "every 1h" }) });
  assert.equal(agent.status, 403);
  assert.equal(calls().length, n, "nothing else reached Hermes");
});
