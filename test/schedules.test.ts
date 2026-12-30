// Crew → Schedules against the real server and a fake Hermes home (BWOS_HERMES_HOME): Mira's cron store with jobs for
// several profiles, Otto's own store in Pacific time, a channel directory, and run output files. Read-only throughout.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, client, sandbox, start, stop, type Box } from "./helpers.ts";
import { nextRun, parseCron, wall } from "../server/cron.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const SECRET = "sk-ant-api03-ZZZZsecretZZZZvalueZZZZ9999";
const GH = "ghp_" + "a1B2c3D4e5".repeat(4);
const NOW = Date.now(), H = 3_600_000, MIN = 60_000;
const at = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");
const next15 = nextRun(parseCron("0 15 * * *"), "UTC", NOW)!;
const base = { skills: [], skill: null, model: null, provider: null, base_url: null, script: null, no_agent: false, context_from: null, repeat: { times: null, completed: 0 },
  enabled: true, state: "scheduled", paused_at: null, paused_reason: null, created_at: "2026-06-01T21:40:04.974820+00:00", last_status: "ok", last_error: null,
  last_delivery_error: null, deliver: "local", origin: null, enabled_toolsets: null, workdir: null, failure_streak: 0 };
const job = (id: string, name: string, extra: Record<string, unknown>) => ({ ...base, id, name, prompt: "", ...extra });

const JOBS = [
  job("1d4272ce4b35", "Jade morning digest", {
    profile: "jade", schedule: { kind: "cron", expr: "0 15 * * *", display: "0 15 * * *" }, schedule_display: "0 15 * * *",
    prompt: `Pick today's outliers. Use key ${SECRET} and OPENAI_API_KEY=abc123def456ghi789 for the scraper.\n\nThen write the digest.`,
    model: "gpt-6-sol", provider: "openai-codex", script: "jade_digest_prefetch.py", skills: ["youtube-research"], deliver: "discord:111",
    next_run_at: at(next15), last_run_at: at(next15 - 24 * H + 4 * MIN), repeat: { times: null, completed: 66 },
  }),
  job("aaaaaaaaaaa1", "Gmail labeling", {
    no_agent: true, script: "gmail_label.py", schedule: { kind: "interval", minutes: 30, display: "every 30m" }, schedule_display: "every 30m",
    state: "paused", enabled: false, paused_at: at(NOW - 48 * H), paused_reason: "waiting on Gmail auth", next_run_at: at(NOW - 47 * H), last_run_at: at(NOW - 48 * H),
  }),
  job("bbbbbbbbbbb2", "Council sweep", {
    profile: "otto", schedule: { kind: "interval", minutes: 60, display: "every 60m" }, schedule_display: "every 60m",
    last_status: "error", last_error: `Traceback: push failed with token=${GH}`, failure_streak: 3,
    deliver: "origin", origin: { platform: "discord", chat_id: "999", chat_name: "Life of Bruce / #agent-commands", thread_id: null },
    failure_deliver: "discord:111", next_run_at: at(NOW + 20 * MIN), last_run_at: at(NOW - 40 * MIN),
  }),
  job("ccccccccccc3", "One-off reminder", {
    schedule: { kind: "once", run_at: at(NOW - 72 * H), display: "once in 12m" }, schedule_display: "once in 12m",
    state: "completed", enabled: false, next_run_at: null, last_run_at: at(NOW - 72 * H),
  }),
  job("ddddddddddd4", "Route guard", {
    no_agent: true, script: "route_guard.py", schedule: { kind: "interval", minutes: 2, display: "every 2m" }, schedule_display: "every 2m",
    last_delivery_error: "Discord 403: Missing Access", deliver: "discord:222", next_run_at: at(NOW + MIN), last_run_at: at(NOW - MIN),
  }),
  job("eeeeeeeeeee5", "Stuck ticker", {
    schedule: { kind: "cron", expr: "0 * * * *", display: "0 * * * *" }, schedule_display: "0 * * * *", next_run_at: at(NOW - H), last_run_at: at(NOW - 2 * H),
  }),
  job("abababababa7", "Nights on camera", { // made with a zone of its own (cron create --timezone), in a store kept in UTC
    schedule: { kind: "cron", expr: "0 22 * * *", display: "0 22 * * *" }, schedule_display: "0 22 * * *", timezone: "America/Los_Angeles", next_run_at: at(nextRun(parseCron("0 22 * * *"), "America/Los_Angeles", NOW)!),
  }),
];
const OTTO = [job("fffffffffff6", "Otto weekly review", {
  schedule: { kind: "cron", expr: "0 18 * * 0", display: "0 18 * * 0" }, schedule_display: "0 18 * * 0", deliver: "discord:333",
  next_run_at: null, last_run_at: null, last_status: null,
})];

before(async () => {
  box = await sandbox();
  const cfgPath = join(box.dir, "config.json"), cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.hermes = { api: "", profiles: [{ id: "default", name: "Mira" }, { id: "jade", name: "Jade" }, { id: "otto", name: "Otto" }] };
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const home = join(box.dir, "hermes"), otto = join(home, "profiles", "otto");
  for (const d of [join(home, "cron"), join(otto, "cron"), join(home, "profiles", "apollo", "cron")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, "cron", "jobs.json"), JSON.stringify({ jobs: JOBS, updated_at: at(NOW) }));
  writeFileSync(join(home, "config.yaml"), "model:\n  default: gpt\ntimezone: ''\n");
  writeFileSync(join(otto, "cron", "jobs.json"), JSON.stringify({ jobs: OTTO, updated_at: at(NOW) }));
  writeFileSync(join(otto, "config.yaml"), "timezone: America/Los_Angeles\n");
  writeFileSync(join(home, "channel_directory.json"), JSON.stringify({ updated_at: at(NOW), platforms: {
    discord: [{ id: "111", name: "📰-daily-digest", guild: "Life of Bruce", type: "channel" }, { id: "333", name: "Life of Bruce / #⚙️-automations", type: "group" }],
  } }));
  // run output: one file per run, named in the store's local time (UTC here)
  const out = join(home, "cron", "output", "1d4272ce4b35");
  mkdirSync(out, { recursive: true });
  const head = (t: string, extra = "") => `# Cron Job: Jade morning digest\n\n**Job ID:** 1d4272ce4b35\n**Run Time:** ${t}\n**Schedule:** 0 15 * * *\n${extra}\n## Prompt\n\nIf nothing is new, reply [SILENT]. On error reply [CRON_FAILURE].\n\n`;
  writeFileSync(join(out, "2026-09-26_15-01-11.md"), head("2026-09-26 15:01:11") + "## Response\n\n[SILENT]\n");
  writeFileSync(join(out, "2026-09-27_15-03-20.md"), head("2026-09-27 15:03:20") + `## Response\n\n[CRON_FAILURE] scraper refused key ${SECRET}\n`);
  writeFileSync(join(out, "2026-09-28_15-04-05.md"), head("2026-09-28 15:04:05") + `## Script Output\n\nfetched 40\n\n## Response\n\n# Jade morning picks\n\n1. **A video** with OPENAI_API_KEY=abc123def456ghi789 pasted\n`);
  writeFileSync(join(out, "2026-09-25_15-00-00.md"), head("2026-09-25 15:00:00") + "## Response\n\n" + "x".repeat(260_000) + "\n");
  writeFileSync(join(out, "notes.txt"), "not a run");
  const gout = join(home, "cron", "output", "aaaaaaaaaaa1");
  mkdirSync(gout, { recursive: true });
  writeFileSync(join(gout, "2026-09-26_08-00-00.md"), "# Cron Job: Gmail labeling\n\n**Job ID:** aaaaaaaaaaa1\n**Run Time:** 2026-09-26 08:00:00\n**Mode:** no_agent (script)\n**Status:** script failed\n\n## Script Error\n\nTraceback: token expired\n");
  writeFileSync(join(gout, "2026-09-26_08-30-00.md"), "# Cron Job: Gmail labeling\n\n**Job ID:** aaaaaaaaaaa1\n**Run Time:** 2026-09-26 08:30:00\n**Mode:** no_agent (script)\n\nlabeled 12 threads\n");
  // Otto's store keeps Pacific time, so its file names are Pacific wall clock
  mkdirSync(join(otto, "cron", "output", "fffffffffff6"), { recursive: true });
  writeFileSync(join(otto, "cron", "output", "fffffffffff6", "2026-09-27_18-02-21.md"), "# Cron Job: Otto weekly review\n\n**Job ID:** fffffffffff6\n\n## Response\n\nAll clear.\n");
  srv = await start(box, { BWOS_HERMES_HOME: home, TZ: "UTC" });
  api = client(box);
});
after(async () => { await stop(srv); });

const load = async () => {
  const r = await api.get("/os/api/schedules?tz=America/Los_Angeles");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
const item = (d: any, id: string) => { const i = d.items.find((x: any) => x.id === id); assert.ok(i, `no item ${id}`); return i; };

test("reads every store: Mira's jobs by profile, a profile's own store, and the server's own loops", async () => {
  const d = await load();
  const hermes = d.sources.find((s: any) => s.id === "hermes");
  assert.equal(hermes.count, 8);
  assert.deepEqual(hermes.stores.map((s: any) => [s.store, s.jobs, s.tz, s.tzSet]), [["default", 7, "UTC", false], ["otto", 1, "America/Los_Angeles", true]]);
  assert.equal(item(d, "default.1d4272ce4b35").agent, "Jade", "a job's profile says who runs it");
  assert.equal(item(d, "default.aaaaaaaaaaa1").agent, "Mira", "no profile: the store's own agent");
  assert.equal(item(d, "otto.fffffffffff6").agent, "Otto");
  // the OS reports its loops through server/timers.ts: nothing is listed by hand
  const os = d.items.filter((i: any) => i.source === "os");
  assert.deepEqual(os.map((i: any) => i.id).sort(), ["approvals", "crew-live", "crew-search", "library-capture", "messages-sweep", "notify-crons", "overnight-review", "phone-uploads", "secret-notes", "signins", "usage-ledger-plans", "year-recap"]); // phone-uploads: with the Phones switch on or off; secret-notes: the secret card's notes to an agent, under crew; messages-sweep: locked notes run out on time with Messages on or off
  assert.equal(item(d, "usage-ledger-plans").everyMs, 6 * H, "the local ledger tracks plans even without an agents share");
  const lib = item(d, "library-capture");
  assert.equal(lib.schedule.human, "Every minute");
  assert.equal(lib.everyMs, 60_000);
  assert.ok(["ok", "running"].includes(lib.health), lib.health);
  assert.ok(lib.lastRunAt, "the capture runs at startup");
  assert.ok(Date.parse(lib.nextRunAt) > Date.now() - 5_000);
  assert.ok(lib.upcoming.length === 48 && lib.upcomingCut, "a fixed step sends its first runs; the browser continues by everyMs");
  assert.equal(Date.parse(lib.upcoming[1]) - Date.parse(lib.upcoming[0]), 60_000);
  // agents are grouped in crew order, the OS after them
  const order = [...new Set(d.items.map((i: any) => i.agent))];
  assert.deepEqual(order.slice(0, 4), ["Mira", "Jade", "Otto", "Bruce Works OS"]);
});

test("an agent job: schedule in words, model, where it goes, the week's runs; the prompt excerpt is redacted", async () => {
  const d = await load();
  const j = item(d, "default.1d4272ce4b35");
  assert.equal(j.kind, "agent");
  assert.match(j.schedule.human, /^Every day at [78]:00 AM PT$/);
  assert.equal(j.schedule.tz, "UTC");
  assert.equal(j.model, "gpt-6-sol");
  assert.equal(j.script, "jade_digest_prefetch.py");
  assert.deepEqual(j.skills, ["youtube-research"]);
  assert.equal(j.deliver[0].label, "Discord · #📰-daily-digest");
  assert.equal(j.deliver[0].detail, "Life of Bruce");
  assert.equal(j.state, "active");
  assert.equal(j.health, "ok");
  assert.equal(j.runsDone, 66);
  assert.equal(j.outputs, 4, "run files only (.md)");
  assert.equal(j.upcoming[0], j.nextRunAt, "Hermes' own next run comes first");
  assert.ok(j.upcoming.length === 7 || j.upcoming.length === 8, `${j.upcoming.length} runs in a week`);
  for (const t of j.upcoming) assert.equal(wall("UTC", Date.parse(t)).slice(3, 5).join(), "15,0");
  assert.match(j.prompt, /\[redacted\]/);
  assert.ok(j.prompt.length <= 281);
  const all = JSON.stringify(d);
  assert.ok(!all.includes(SECRET) && !all.includes("abc123def456ghi789") && !all.includes(GH), "no secret leaves the server");
});

test("paused, done, failing, late and delivery errors are told apart", async () => {
  const d = await load();
  const p = item(d, "default.aaaaaaaaaaa1");
  assert.equal(p.state, "paused");
  assert.equal(p.pausedReason, "waiting on Gmail auth");
  assert.deepEqual(p.upcoming, [], "a paused job has no upcoming runs");
  assert.equal(p.late, false);
  assert.equal(p.kind, "script");
  assert.equal(p.model, null);

  const f = item(d, "default.bbbbbbbbbbb2");
  assert.equal(f.agent, "Otto");
  assert.equal(f.health, "failing");
  assert.equal(f.failureStreak, 3);
  assert.match(f.lastError, /token=\[redacted\]/);
  assert.equal(f.deliver[0].kind, "origin");
  assert.equal(f.deliver[0].label, "Discord · Life of Bruce / #agent-commands");
  assert.equal(f.onFailure[0].label, "Discord · #📰-daily-digest");
  assert.equal(f.modelNote, "profile default");
  assert.equal(f.upcoming[0], f.nextRunAt);
  assert.equal(Date.parse(f.upcoming[1]) - Date.parse(f.upcoming[0]), 60 * MIN);

  const o = item(d, "default.ccccccccccc3");
  assert.equal(o.state, "done");
  assert.match(o.schedule.human, /^Once, /);

  const g = item(d, "default.ddddddddddd4");
  assert.equal(g.deliveryError, "Discord 403: Missing Access");
  assert.equal(g.deliver[0].label, "Discord · unnamed channel", "not in the channel directory");
  assert.equal(g.deliver[0].raw, "discord:222");
  assert.equal(g.everyMs, 2 * MIN);
  assert.ok(g.upcomingCut, "every 2 minutes for a week is past the mark cap");

  const s = item(d, "default.eeeeeeeeeee5");
  assert.equal(s.late, true, "next run an hour in the past: the ticker isn't firing");
  assert.ok(s.lateBySec >= 3500);
  assert.ok(Date.parse(s.upcoming[0]) > Date.now(), "the timeline starts from now");
  assert.equal(s.schedule.human, "Every hour at :00");
});

test("a profile store's cron reads in its own zone", async () => {
  const d = await load();
  const o = item(d, "otto.fffffffffff6");
  assert.equal(o.schedule.tz, "America/Los_Angeles");
  assert.equal(o.schedule.human, "Sundays at 6:00 PM PT");
  assert.equal(o.health, "never");
  assert.equal(o.deliver[0].label, "Discord · Life of Bruce / #⚙️-automations");
  assert.ok(o.upcoming.length >= 1);
  for (const t of o.upcoming) {
    const [y, m, dd, h, mi] = wall("America/Los_Angeles", Date.parse(t));
    assert.equal(new Date(Date.UTC(y, m - 1, dd)).getUTCDay(), 0);
    assert.equal(`${h}:${mi}`, "18:0");
  }
});

test("run history: newest first, status from the header or the answer, never the prompt", async () => {
  const r = await api.get("/os/api/schedules/hermes/default.1d4272ce4b35/runs");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.total, 4);
  assert.deepEqual(r.data.runs.map((x: any) => [x.file, x.status]), [
    ["2026-09-28_15-04-05.md", "ok"], ["2026-09-27_15-03-20.md", "failed"], ["2026-09-26_15-01-11.md", "silent"], ["2026-09-25_15-00-00.md", "ok"],
  ]);
  assert.equal(r.data.runs[0].ranAt, "2026-09-28T15:04:05.000Z");
  assert.equal(r.data.runs[0].summary, "Jade morning picks", "the answer's first line, without markdown");
  assert.match(r.data.runs[1].summary, /scraper refused key \[redacted\]/);
  assert.ok(!JSON.stringify(r.data).includes(SECRET));

  const g = await api.get("/os/api/schedules/hermes/default.aaaaaaaaaaa1/runs");
  assert.deepEqual(g.data.runs.map((x: any) => [x.status, x.summary]), [["ok", "labeled 12 threads"], ["failed", "Traceback: token expired"]]);

  const o = await api.get("/os/api/schedules/hermes/otto.fffffffffff6/runs");
  assert.equal(o.data.runs[0].ranAt, "2026-09-28T01:02:21.000Z", "Otto's file names are Pacific time");

  const none = await api.get("/os/api/schedules/hermes/default.eeeeeeeeeee5/runs");
  assert.deepEqual([none.status, none.data.total, none.data.runs], [200, 0, []], "no output folder yet");
  const lim = await api.get("/os/api/schedules/hermes/default.1d4272ce4b35/runs?limit=2");
  assert.equal(lim.data.runs.length, 2);
});

test("reading one run: redacted markdown, the answer on its own, and a size cap", async () => {
  const one = await api.get("/os/api/schedules/hermes/default.1d4272ce4b35/runs?file=2026-09-28_15-04-05.md");
  assert.equal(one.status, 200);
  assert.equal(one.data.truncated, false);
  assert.equal(one.data.status, "ok");
  assert.match(one.data.response, /^# Jade morning picks/);
  assert.match(one.data.markdown, /## Prompt/);
  assert.match(one.data.markdown, /OPENAI_API_KEY=\[redacted\]/);

  const big = await api.get("/os/api/schedules/hermes/default.1d4272ce4b35/runs?file=2026-09-25_15-00-00.md");
  assert.equal(big.data.truncated, true);
  assert.ok(big.data.size > 260_000);
  assert.ok(big.data.markdown.length <= big.data.cap, `${big.data.markdown.length} > ${big.data.cap}`);

  for (const bad of ["../../jobs.json", "..%2F..%2Fjobs.json", "notes.txt", ".hidden.md", "missing.md"]) {
    const r = await api.get(`/os/api/schedules/hermes/default.1d4272ce4b35/runs?file=${bad}`);
    assert.equal(r.status, 404, bad);
  }
  assert.equal((await api.get("/os/api/schedules/hermes/default.000000000000/runs")).status, 404, "unknown job");
  assert.equal((await api.get("/os/api/schedules/hermes/nope.1d4272ce4b35/runs")).status, 404, "unknown store");
  assert.equal((await api.get("/os/api/schedules/hermes/1d4272ce4b35/runs")).status, 404, "id without its store");
  assert.equal((await api.get("/os/api/schedules/elsewhere/x.y/runs")).status, 404, "unknown source");
  const os = await api.get("/os/api/schedules/os/library-capture/runs");
  assert.deepEqual([os.status, os.data.runs], [200, []]);
});

test("Bruce only: an agent key can't read schedules", async () => {
  for (const p of ["/os/api/schedules", "/os/api/schedules/hermes/default.1d4272ce4b35/runs"]) {
    const r = await fetch(box.base + p, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
    assert.equal(r.status, 403, p);
  }
});

test("a job with a time zone of its own is read on that clock, not the store's", async () => {
  const j = item(await load(), "default.abababababa7");
  assert.match(j.schedule.human, /^Every day at 10:00 PM/);
  assert.equal(j.schedule.tz, "America/Los_Angeles");
  for (const t of j.upcoming) assert.equal(wall("America/Los_Angeles", Date.parse(t)).slice(3, 5).join(), "22,0", "every run of the week, not only the first");
});
