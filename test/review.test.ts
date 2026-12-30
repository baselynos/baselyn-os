// The overnight review (server/review.ts) and Crew → Skills (server/skills.ts) against the real server and a stand-in
// Hermes home: a job that keeps failing, an agent with skills nobody has used in months and a curator that hasn't run
// in weeks. The review finds them, links each one, hands the right agent a note (never sends it), lets the owner put one
// away, gives agents a read-only copy without the notes, and goes with its switch. Skills reads Hermes' own files.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const DAY = 86_400_000, NOW = Date.now();
const at = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;

function skill(root: string, name: string, description: string) {
  mkdirSync(join(root, "general", name), { recursive: true });
  writeFileSync(join(root, "general", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);
}

before(async () => {
  box = await sandbox();
  const home = join(box.dir, "hermes");
  // a job that keeps failing (Otto's), and one that's fine
  mkdirSync(join(home, "cron"), { recursive: true });
  const base = { skills: [], skill: null, model: null, provider: null, script: null, no_agent: false, repeat: { times: null, completed: 4 }, enabled: true, state: "scheduled",
    paused_at: null, paused_reason: null, created_at: at(NOW - 30 * DAY), last_error: null, last_delivery_error: null, deliver: "local", origin: null, workdir: null,
    schedule: { kind: "interval", minutes: 60, display: "every 60m" }, schedule_display: "every 60m", next_run_at: at(NOW + 20 * 60_000), last_run_at: at(NOW - 40 * 60_000) };
  writeFileSync(join(home, "cron", "jobs.json"), JSON.stringify({ updated_at: at(NOW), jobs: [
    { ...base, id: "bbbbbbbbbbb2", name: "Council sweep", profile: "otto", prompt: "", last_status: "error", last_error: "push failed: remote rejected", failure_streak: 3 },
    { ...base, id: "aaaaaaaaaaa1", name: "Morning digest", profile: "default", prompt: "", last_status: "ok", failure_streak: 0 },
  ] }));
  // Otto: eight skills, six of them untouched since summer, one pinned, one Hermes ships; the curator last ran 20 days ago
  const otto = join(home, "profiles", "otto", "skills");
  const names = ["family-planner", "net-watch", "unit-watch", "old-a", "old-b", "old-c", "old-d", "old-e", "pinned-old", "bundled-old"];
  for (const n of names) skill(otto, n, `What ${n} does`);
  const old = at(NOW - 120 * DAY), recent = at(NOW - 2 * DAY);
  writeFileSync(join(otto, ".usage.json"), JSON.stringify(Object.fromEntries(names.map((n) => [n, {
    state: "active", use_count: n.startsWith("old") || n.endsWith("-old") ? 1 : 40, view_count: 3, pinned: n === "pinned-old", created_at: old,
    last_used_at: n.startsWith("old") || n.endsWith("-old") ? old : recent, archived_at: null }]).concat([["gone-skill", { state: "archived", archived_at: old, use_count: 2, created_at: old }]]))));
  writeFileSync(join(otto, ".bundled_manifest"), "bundled-old:abc123\n");
  writeFileSync(join(otto, ".curator_state"), JSON.stringify({ last_run_at: at(NOW - 20 * DAY), last_run_summary: "auto: 2 marked stale, 1 archived", paused: false, run_count: 9 }));
  // Mira: two skills, both in use
  const mira = join(home, "skills");
  for (const n of ["council-protocol", "inbox"]) skill(mira, n, `Mira's ${n}`);
  writeFileSync(join(mira, ".usage.json"), JSON.stringify({ "council-protocol": { state: "active", use_count: 900, last_used_at: recent }, inbox: { state: "active", use_count: 50, last_used_at: recent } }));
  configure(box, (c) => { c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] }; });
  srv = await start(box, { BWOS_HERMES_HOME: home, BWOS_STATUS_DIR: join(box.dir, "no-status") });
  api = client(box);
});
after(async () => { await stop(srv); });

test("the review finds the failing job, the unused skills and the curator gone quiet, each linked, each to the right agent", async () => {
  const r = (await api.post("/os/api/review/run", {})).data;
  const by = Object.fromEntries(r.review.findings.map((f: any) => [f.id, f]));
  const job = by["job:hermes/otto.bbbbbbbbbbb2"] ?? r.review.findings.find((f: any) => f.id.startsWith("job:") && f.title.startsWith("Council sweep"));
  assert.ok(job, `the failing job is there: ${JSON.stringify(r.review.findings.map((f: any) => f.id))}`);
  assert.equal(job.level, "fix");
  assert.match(job.title, /Council sweep failed 3 times in a row/);
  assert.match(job.detail, /remote rejected/);
  assert.match(job.link, /^\/\?crew=schedules&job=/);
  assert.equal(job.ask.profile, "otto", "handed to the agent whose job it is");
  assert.match(job.ask.text, /Don't change anything yet/);
  assert.ok(!r.review.findings.some((f: any) => /Morning digest/.test(f.title)), "a job that's fine isn't there");
  const sk = by["skills:otto"];
  assert.equal(sk.level, "look");
  assert.match(sk.title, /Otto has 5 skills nobody has used in 30 days/, "the pinned one and the one Hermes ships aren't counted");
  assert.match(sk.ask.text, /Archive nothing yet/);
  assert.ok(by["curator:otto"], "the curator that hasn't run in 20 days");
  assert.ok(!by["skills:default"], "Mira's skills are all in use");
  assert.equal(r.review.findings[0].level, "fix", "what's broken comes first");
  for (const c of ["jobs", "signins", "asks", "skills", "storage", "updates", "agent"]) assert.ok(r.review.checked.some((x: any) => x.area === c), `checked ${c}`);
  assert.ok(by["agent:api"], "Hermes' API isn't answering in this sandbox, and it says so");
  // sign-ins: the Sign-ins loop's last answer only; the review never starts the CLIs to check them itself
  const si = r.review.checked.find((c: any) => c.area === "signins");
  assert.equal(si.ok, false);
  assert.match(si.note, /not checked yet since the OS started/);
});

test("a finding put away stays away for a week; agents read the review without the notes; it goes with its switch", async () => {
  const before_ = (await api.get("/os/api/review")).data;
  assert.equal((await api.post("/os/api/review/away", { id: "curator:otto" })).status, 200);
  const after_ = (await api.get("/os/api/review")).data;
  assert.equal(after_.review.findings.length, before_.review.findings.length - 1);
  assert.equal(after_.away, 1);
  assert.equal((await api.post("/os/api/review/away", { id: "nope" })).status, 404);
  const agent = await fetch(`${box.base}/os/api/agent/review`, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  const a = await agent.json() as any;
  assert.equal(agent.status, 200);
  assert.ok(a.findings.length > 0 && a.findings.every((f: any) => !("ask" in f)), "no hand-off notes for agents");
  assert.equal((await fetch(`${box.base}/os/api/review/run`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}` } })).status >= 400, true, "an agent can't run it");
  assert.equal((await api.put("/os/api/features", { review: false })).status, 200);
  assert.equal((await api.get("/os/api/review")).status, 404);
  assert.equal((await api.put("/os/api/features", { review: true })).status, 200);
});

test("Crew → Skills: each agent's skills from Hermes' own files, most used first, the unused ones named", async () => {
  const all = (await api.get("/os/api/skills")).data;
  const otto = all.agents.find((a: any) => a.profile === "otto");
  assert.equal(otto.total, 10);
  assert.equal(otto.unused, 5);
  assert.match(otto.curator.summary, /2 marked stale/);
  const one = (await api.get("/os/api/skills/otto")).data;
  assert.deepEqual(one.skills.slice(0, 3).map((s: any) => s.uses), [40, 40, 40], "most used first");
  assert.ok(one.skills.find((s: any) => s.name === "gone-skill" && s.state === "archived"), "an archived skill is listed as archived");
  assert.ok(one.skills.find((s: any) => s.name === "bundled-old").bundled);
  assert.deepEqual(one.unusedNames.sort(), ["old-a", "old-b", "old-c", "old-d", "old-e"]);
  assert.match(one.skills.find((s: any) => s.name === "net-watch").description, /What net-watch does/);
  assert.equal((await api.get("/os/api/skills/..%2F..%2Fetc")).status, 404);
  assert.equal((await api.get("/os/api/skills/nobody")).status, 404);
});
