// Asks against the real server: an agent's "go on this step?" or question for the owner (server/asks.ts). Agents add, list
// and close their own (never another agent's, never answer one); each new ask pings his phone (category approvals,
// summary only); the owner answers from his session (Go, Not now, a choice or his words), and a Go or an answer comes back
// with the message the agent gets in its new Crew chat. The same ask again while it waits is the same ask.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGENT_KEY, client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

const OTTO_KEY = "otto-key-" + "o".repeat(30);
const GH = "ghp_" + "Q1w2E3r4T5".repeat(4);
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;

const as = (key: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
};
const mira = as(AGENT_KEY), otto = as(OTTO_KEY);
const pings = async () => (await api.get("/os/api/notify?limit=200")).data.items.filter((n: any) => n.category === "approvals") as any[];

before(async () => {
  box = await sandbox();
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  mkdirSync(join(box.dir, "data"), { recursive: true });
  const legacy = new DatabaseSync(join(box.dir, "data", "asks.sqlite"));
  legacy.exec(`
    create table asks (
      id text primary key, agent text not null, profile text, kind text not null, title text not null, detail text not null default '',
      task text, choices text not null default '[]', discord text, created_at text not null,
      status text not null default 'waiting', answer text, answered_at text, note text, closed_at text);
  `);
  legacy.close();
  srv = await start(box, { BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO_KEY}` });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("the catalog offers asks.add, asks.list and asks.close (bwos asks …, bwos_asks_* in MCP), and nothing that answers", async () => {
  const r = await otto("GET", "/os/api/agent/actions");
  assert.equal(r.status, 200);
  const byName = new Map(r.data.actions.map((a: any) => [a.name, a]));
  for (const n of ["asks.add", "asks.list", "asks.close"]) assert.ok(byName.has(n), n);
  assert.deepEqual(Object.keys((byName.get("asks.add") as any).params).sort(), ["choices", "detail", "discord", "kind", "questions", "task", "title"]);
  assert.ok(![...byName.keys()].some((n) => /^asks\.(answer|approve|decide)/.test(n as string)), "agents can't answer an ask");
});

let goId = "";
test("Otto asks for a go: his phone gets who and the one line (never the detail), and the same ask again is the same ask", async () => {
  const before = (await pings()).length;
  const r = await otto("POST", "/os/api/agent/asks", {
    kind: "go", title: "Restart whisper-stt.service to load word timestamps", task: "TASK-20261015-01",
    detail: `Command: systemctl --user restart whisper-stt.service\nRoll back: restore app.py.bak and restart. Token was ${GH}`,
    discord: "https://discord.com/channels/1100000000000000001/1100000000000000002/1561600000000000000",
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.id, /^ASK-[0-9A-F]{8}$/);
  assert.equal(r.data.agent, "Otto");
  assert.equal(r.data.profile, "otto");
  assert.equal(r.data.duplicate, false);
  assert.ok(!r.data.detail.includes(GH), "a secret in the detail is redacted before it's stored");
  goId = r.data.id;

  const after = await pings();
  assert.equal(after.length, before + 1);
  const n = after[0];
  assert.equal(n.title, "Otto needs your go");
  assert.equal(n.body, "TASK-20261015-01: Restart whisper-stt.service to load word timestamps");
  assert.equal(n.urgency, "high");
  // Crew → Approvals where that page is on (it's absent on a host with no approvals plugin), else Command
  const approvalsOn = (await api.get("/os/api/features")).data.features.approvals === true;
  assert.equal(n.url, approvalsOn ? "/?crew=approvals" : "/?view=command");
  assert.ok(!JSON.stringify(n).includes("Roll back"), "the detail stays in the OS");

  const again = await otto("POST", "/os/api/agent/asks", { kind: "go", title: "Restart whisper-stt.service to load word timestamps", task: "TASK-20261015-01" });
  assert.equal(again.data.id, goId);
  assert.equal(again.data.duplicate, true);
  assert.equal((await pings()).length, before + 1, "no second ping for the same ask");
});

test("bad asks are refused with the reason", async () => {
  for (const [body, re] of [
    [{ kind: "go" }, /title/],
    [{ kind: "maybe", title: "x" }, /kind/],
    [{ kind: "go", title: "x", choices: ["a", "b"] }, /question/],
    [{ kind: "question", title: "x", choices: ["1", "2", "3", "4", "5"] }, /4 choices/],
    [{ title: "x", discord: "https://evil.example/channels/1/2" }, /discord/],
    [{ title: "x", task: "rm -rf /" }, /task/],
  ] as const) {
    const r = await otto("POST", "/os/api/agent/asks", body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.data.error, re);
  }
});

test("only Bruce sees and answers: an agent key gets 403 on his routes, and his cookie opens no agent route", async () => {
  assert.equal((await otto("GET", "/os/api/asks")).status, 403);
  assert.equal((await otto("POST", `/os/api/asks/${goId}/answer`, { answer: "go" })).status, 403);
  const r = await fetch(`${box.base}/os/api/agent/asks`, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.notEqual(r.status, 200);
  const list = (await api.get("/os/api/asks")).data;
  assert.deepEqual(list.waiting.map((a: any) => a.id), [goId]);
  assert.match(list.waiting[0].detail, /Roll back/);
});

test("each agent sees only its own asks and can't close another's", async () => {
  assert.deepEqual((await mira("GET", "/os/api/agent/asks")).data.asks, []);
  assert.equal((await mira("POST", `/os/api/agent/asks/${goId}/close`, { note: "not mine" })).status, 404);
  assert.deepEqual((await otto("GET", "/os/api/agent/asks")).data.asks.map((a: any) => a.id), [goId]);
});

test("Go: saved, and the message Otto gets in his new Crew chat comes back; a second answer is refused", async () => {
  const unread = async () => (await api.get("/os/api/notify")).data.items.filter((n: any) => n.title === "Otto needs your go" && !n.readAt).length;
  const before = await unread();
  assert.ok(before > 0, "its notice waits with it");
  const r = await api.post(`/os/api/asks/${goId}/answer`, { answer: "go" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.ask.status, "answered");
  assert.equal(r.data.ask.answer, "go");
  assert.equal(r.data.send.profile, "otto");
  assert.equal(await unread(), before - 1, "its notice is read once it is answered");
  assert.match(r.data.send.text, new RegExp(`answered your ask ${goId} in the OS: go`));
  assert.match(r.data.send.text, /TASK-20261015-01: Restart whisper-stt\.service/);
  assert.match(r.data.send.text, /Allow Once/);
  assert.match(r.data.send.text, /post the same line where you asked on Discord/);

  const twice = await api.post(`/os/api/asks/${goId}/answer`, { answer: "not now" });
  assert.equal(twice.status, 409);
  assert.match(twice.data.error, /Already answered: go/);
  assert.equal((await api.get("/os/api/asks")).data.waiting.length, 0);
});

test("Otto reads the answer, and closing an answered ask changes nothing but tells him what Bruce said", async () => {
  const mine = (await otto("GET", "/os/api/agent/asks?status=answered")).data.asks;
  assert.equal(mine[0].answer, "go");
  const c = await otto("POST", `/os/api/agent/asks/${goId}/close`, { note: "Bruce said go on Discord" });
  assert.equal(c.status, 200);
  assert.equal(c.data.changed, false);
  assert.match(c.data.message, /already answered it in the OS: go/);
  assert.equal((await otto("GET", "/os/api/agent/asks?status=bogus")).status, 400);
});

test("a question: a choice or Bruce's own words go to the agent; Not now is only recorded", async () => {
  const q = (await mira("POST", "/os/api/agent/asks", { kind: "question", title: "The tasking says GovCon portals. I found Agent Operations. Use it?", choices: ["Use Agent Operations", "No, wait"] })).data;
  assert.equal(q.profile, "default");
  assert.equal((await pings())[0].title, "Mira has a question");
  const a = await api.post(`/os/api/asks/${q.id}/answer`, { answer: "Use Agent Operations" });
  assert.equal(a.data.send.profile, "default");
  assert.match(a.data.send.text, /His answer: Use Agent Operations/);

  const g = (await mira("POST", "/os/api/agent/asks", { title: "Send the October newsletter" })).data;
  assert.equal(g.kind, "go", "kind defaults to go");
  const n = await api.post(`/os/api/asks/${g.id}/answer`, { answer: "Not now" });
  assert.equal(n.data.ask.answer, "not now");
  assert.equal(n.data.send, null, "no chat for Not now");
  assert.match(n.data.message, /not now/);
  assert.equal((await api.post(`/os/api/asks/${g.id}/answer`, { answer: "" })).status, 409);
});

test("structured questions are cleaned, keep legacy choices, and save a readable answer for the agent", async () => {
  const added = await mira("POST", "/os/api/agent/asks", { kind: "question", title: "Set up the workshop", questions: [
    { prompt: "  Which colors?  ", multi: true, free: false, detail: ` Use the samples. Token: ${GH} `,
      choices: ["  Blue  ", { label: "Green", recommended: true, note: `Under daylight. ${GH}` }, "Red", "Yellow", "White"] },
    { id: "where", prompt: "Where do they go?", choices: [{ label: `Sample ${GH}` }] },
  ] });
  assert.equal(added.status, 200);
  const a = added.data;
  assert.deepEqual(a.choices, ["Blue", "Green", "Red", "Yellow"]);
  assert.deepEqual(a.questions.map((q: any) => [q.id, q.prompt, q.free]), [["q1", "Which colors?", false], ["where", "Where do they go?", true]]);
  assert.equal(a.questions[0].choices[1].recommended, true);
  assert.match(a.questions[0].choices[1].note, /Under daylight\. \[redacted\]/);
  assert.match(a.questions[1].choices[0].label, /\[redacted\]/);
  assert.ok(!JSON.stringify(a).includes(GH));
  const path = `/os/api/asks/${a.id}/answer`;
  for (const answers of [
    [], [{ id: "unknown", say: "Here" }], [{ id: "q1", choices: ["Purple"] }],
    [{ id: "q1", say: "Any" }], [{ id: "where", say: "Here" }, { id: "where", say: "There" }],
  ]) assert.equal((await api.post(path, { answer: { answers } })).status, 400, JSON.stringify(answers));
  const result = await api.post(path, { answer: { answers: [
    { id: "where", say: `  On the workbench. ${GH}  ` }, { id: "q1", choices: [a.questions[0].choices[1].id, "Blue"] },
  ] } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  const summary = "1. Which colors? Blue, Green\n2. Where do they go? On the workbench. [redacted]";
  assert.equal(result.data.ask.answer, summary);
  assert.ok(result.data.send.text.includes(summary));
  const history = (await mira("GET", "/os/api/agent/asks?status=answered")).data.asks;
  assert.equal(history.find((row: any) => row.id === a.id)?.answer, summary);
});

test("structured input has bounds, and a question's answer Go stays an answer", async () => {
  for (const body of [
    { kind: "go", questions: [{ prompt: "Which color?" }] },
    { questions: [] }, { questions: [{ prompt: "x".repeat(201) }] },
    { questions: [{ prompt: "Which?", choices: ["x".repeat(81)] }] },
    { questions: [{ prompt: "Which?", detail: "x".repeat(601) }] },
    { questions: [{ prompt: "Which?", choices: [{ label: "Yes", note: "x".repeat(161) }] }] },
    { questions: [{ id: "q2", prompt: "First?" }, { prompt: "Second?" }] },
  ]) {
    const result = await mira("POST", "/os/api/agent/asks", { kind: "question", title: "Which?", ...body });
    assert.equal(result.status, 400, JSON.stringify(body));
  }
  const added = await mira("POST", "/os/api/agent/asks", { kind: "question", title: "Which word?",
    questions: [{ prompt: "Which word?", choices: ["Go", "Stay"], multi: false }], choices: ["My old choices"] });
  assert.deepEqual(added.data.choices, ["My old choices"]);
  const path = `/os/api/asks/${added.data.id}/answer`;
  assert.equal((await api.post(path, { answer: { answers: [{ id: "q1", choices: ["Go", "Stay"] }] } })).status, 400);
  const result = await api.post(path, { answer: "go" });
  assert.equal(result.data.ask.answer, "go");
  assert.match(result.data.send.text, /His answer: go/);
  assert.doesNotMatch(result.data.send.text, /Run exactly that step/);
});

test("an ask the agent closed first can't be answered, and the reason says who closed it", async () => {
  const k = (await otto("POST", "/os/api/agent/asks", { title: "Restart demo-worker" })).data;
  const c = await otto("POST", `/os/api/agent/asks/${k.id}/close`, { note: "Bruce said go on Discord" });
  assert.equal(c.data.changed, true);
  assert.equal(c.data.ask.status, "closed");
  const r = await api.post(`/os/api/asks/${k.id}/answer`, { answer: "go" });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Otto closed it: Bruce said go on Discord/);
  const recent = (await api.get("/os/api/asks")).data.recent;
  assert.ok(recent.some((a: any) => a.id === k.id && a.note === "Bruce said go on Discord"));
});

test("at most 20 waiting per agent; the store is the owner's only (mode 600)", async () => {
  for (let i = 0; i < 20; i++) assert.equal((await otto("POST", "/os/api/agent/asks", { title: `Step ${i}` })).status, 200);
  const r = await otto("POST", "/os/api/agent/asks", { title: "One more" });
  assert.equal(r.status, 429);
  assert.match(r.data.error, /close the ones that are settled/);
  assert.equal((await mira("POST", "/os/api/agent/asks", { title: "Mira still can" })).status, 200, "the cap is per agent");
  assert.equal(statSync(join(box.dir, "data", "asks.sqlite")).mode & 0o777, 0o600);
});
