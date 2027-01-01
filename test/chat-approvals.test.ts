// An agent that stops in a chat to ask for a yes (server/chat-approvals.ts): the question reaches every screen in plain
// words, on the phone as much as on the computer, and an answer goes to that one question. Before this it showed only in
// the chat it was asked in: with nobody looking, Hermes waited out its 10 minutes and told the agent no.
// A stand-in Hermes (test/fake-hermes-state.ts) stops a reply the way the real one does: approval.request on the stream,
// answered with POST /v1/runs/<run>/approval.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { client, configure, TOKEN } from "./helpers.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";
import type { Need } from "../server/app-line/protocol/messages.ts";

let os: Phone, web: ReturnType<typeof client>, h: ReturnType<typeof fakeHermes>;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, ms = 4000): Promise<T> {
  for (const end = Date.now() + ms; ;) { const value = await read(); if (ok(value)) return value; if (Date.now() > end) assert.fail("waited too long; last: " + JSON.stringify(value)); await sleep(60); }
}
type Ok = Extract<Need, { kind: "approval" }>;
const needs = async () => { const r = await os.call("today.get", { v: 2 }); assert.ok(r.ok, JSON.stringify(r)); return r.r.needs.filter((need): need is Ok => need.kind === "approval"); };
const store = async () => (await web.get("/os/api/approvals")).data;
const mark = async (sid: string) => (await web.get("/os/api/comms/marks")).data.chats.default?.[sid]?.mark;
const notices = async (sid: string) => (await web.get("/os/api/notify?limit=200")).data.items.filter((n: any) => n.category === "approvals" && n.url.endsWith(`session=${sid}`));

let count = 0;
/** A chat on the computer whose agent stops to ask. `ask` again for a second question in the same reply. */
async function stopped(data: object = {}) {
  const sid = `chat-${++count}`;
  h.session(sid, "api_server"); h.say(sid, "user", "tidy up the bakery folder", now() - 20);
  const ctrl = new AbortController();
  const reply = fetch(`${os.box.base}/os/api/comms/default/sessions/${sid}/stream`, { method: "POST", signal: ctrl.signal,
    headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ input: "go on" }) }).then((r) => r.text()).catch(() => "");
  await until(() => h.streams.size, (n) => n === 1);
  const ask = (more: object = {}) => {
    const request_id = `req-${++count}`;
    h.send("approval.request", { request_id, command: "systemctl --user restart bakery-sync.service\necho done", description: "stop/restart system service", timeout_s: 600, choices: ["once", "deny"], ...more });
    return request_id;
  };
  const request = ask(data);
  return { sid, request, ask, reply, leave: () => ctrl.abort(), async end() { h.send("run.completed", {}, true); await reply; } };
}

before(async () => {
  os = await phone({
    async seed(b) {
      h = fakeHermes(join(b.dir, "hermes"));
      const url = await h.listen();
      configure(b, (cfg) => { cfg.hermes = { api: url, profiles: [{ id: "default", name: "Juno" }] }; });
    },
    env: (b) => ({ BWOS_HERMES_HOME: join(b.dir, "hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), BWOS_APPROVAL_LOOKING_MS: "900" }),
  });
  web = client(os.box);
});
after(async () => { h?.close(); await os?.stop(); });
// (each test starts with nothing going: a reply one of them left open would be the next one's)
beforeEach(async () => { h.answers.length = 0; h.refuse.with = null; h.refuse.before = null; Object.assign(h.run1, { generation: 3, asks: true, raced: false }); for (const stream of h.streams) stream.destroy(); await until(needs, (all) => !all.length); });

test("asked in a chat on the computer: the phone has it in plain words with the whole step, and its yes goes to that question", async () => {
  const told = os.event((ev) => ev.e === "today.changed" && ev.p.needs === 1);
  const chat = await stopped();
  await told;
  const [need] = await until(needs, (all) => all.length === 1);
  assert.deepEqual([need.title, need.agent, need.yes, need.no, need.here], ["Stop or restart a service", "default", "Allow once", "Decline", true]);
  assert.equal(need.exact, "systemctl --user restart bakery-sync.service\necho done", "all of the step, both lines");
  assert.match(need.why!, /down until it's back/);
  assert.doesNotMatch(JSON.stringify([need.title, need.why]), /stop\/restart|system service/);
  assert.ok(Date.parse(need.expires!) - Date.now() > 9 * 60_000);
  assert.equal(await mark(chat.sid), "needs");
  const [notice] = await until(() => notices(chat.sid), (all) => all.length === 1);
  assert.deepEqual([notice.title, notice.body, notice.url], ["Juno wants your OK", "Stop or restart a service", `/?crew=chat&profile=default&session=${chat.sid}`]);
  assert.ok(!JSON.stringify(notice).includes("systemctl"));

  const page = await os.page("approvals");
  assert.deepEqual(blocksOf(page, "row").filter((row) => row.title === "Stop or restart a service").map((row) => row.open), [{ need: need.id }]);

  assert.deepEqual((await os.call("needs.answer", { id: need.id, answer: "yes" })).ok, true);
  assert.deepEqual(h.answers, [{ run: "run-1", choice: "once", request_id: chat.request }]);
  assert.deepEqual(await needs(), []);
  await until(() => mark(chat.sid), (m) => m === "working");
  const again = await os.call("needs.answer", { id: need.id, answer: "yes" });
  assert.equal(again.ok, false);
  assert.equal(h.answers.length, 1, "a second tap answers nothing");
  const past = (await store()).history[0];
  assert.deepEqual([past.title, past.outcome, past.where, past.chat.session], ["Stop or restart a service", "approved", "os", chat.sid]);
  assert.match((await store()).status.message, /in a chat still shows up here/);
  await chat.end();
});

test("a no from Approvals on the computer goes to that question too", async () => {
  const chat = await stopped({ command: "rm -rf old-menus", description: "recursive delete" });
  const [item] = await until(async () => (await store()).pending, (all) => all.length === 1);
  assert.deepEqual([item.title, item.command, item.agent, item.chat], ["Delete files for good", "rm -rf old-menus", "Juno", { profile: "default", session: chat.sid, request: chat.request }]);
  assert.equal((await web.post(`/os/api/approvals/${item.id}/decide`, { choice: "always" })).status, 400, "once or no, nothing wider");
  assert.equal((await fetch(`${os.box.base}/os/api/approvals/${item.id}/decide`, { method: "POST", headers: { cookie: `bwos=${TOKEN}`, authorization: "Bearer someone", "content-type": "application/json" }, body: '{"choice":"once"}' })).status, 403, "an agent can't answer");
  const done = await web.post(`/os/api/approvals/${item.id}/decide`, { choice: "deny" });
  assert.deepEqual([done.status, done.data.outcome], [200, "denied"]);
  assert.deepEqual(h.answers, [{ run: "run-1", choice: "deny", request_id: chat.request }]);
  await chat.end();
});

test("two at once: each is its own, other steps don't lose them, and the agent going on settles what's left", async () => {
  const chat = await stopped();
  const second = chat.ask({ command: "npm uninstall left-pad", description: "uninstall" });
  const both = await until(needs, (all) => all.length === 2);
  h.send("tool.started", { tool_name: "read_file" });
  h.send("tool.completed", { tool_name: "read_file" });
  await sleep(300);
  assert.equal((await needs()).length, 2, "a step beside them starting or ending isn't an answer");
  assert.ok((await os.call("needs.answer", { id: both.find((need) => need.exact === "npm uninstall left-pad")!.id, answer: "no" })).ok);
  assert.deepEqual(h.answers, [{ run: "run-1", choice: "deny", request_id: second }]);
  assert.deepEqual((await needs()).map((need) => need.exact), ["systemctl --user restart bakery-sync.service\necho done"]);
  h.send("assistant.delta", { delta: "Moving on." });
  await until(needs, (all) => all.length === 0);
  assert.equal((await store()).history.find((item: any) => item.chat?.request === chat.request).outcome, "closed");
  await chat.end();
});

test("answered with the buttons in the chat itself: gone from every other screen", async () => {
  const chat = await stopped();
  await until(needs, (all) => all.length === 1);
  assert.equal((await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "once", request_id: chat.request })).status, 200);
  assert.deepEqual(await needs(), []);
  assert.deepEqual([(await store()).history[0].outcome, (await store()).history[0].lasts], ["approved", null]);
  await chat.end();
});

test("Hermes takes an answer only with the number its question came with: every way to answer sends it back", async () => {
  // (2026-12-31: the OS left it out, so each press was turned away with a 400 and the owner was told to try again)
  let go = 40;
  const ways: [string, (chat: Awaited<ReturnType<typeof stopped>>, need: Ok) => Promise<boolean>][] = [
    ["once", async (chat) => (await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "once", request_id: chat.request })).status === 200],
    ["session", async (chat) => (await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "session", request_id: chat.request })).status === 200],
    ["deny", async (chat) => (await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "deny", request_id: chat.request })).status === 200],
    ["once", async (_chat, need) => (await web.post(`/os/api/approvals/${need.id.slice(9)}/decide`, { choice: "once" })).status === 200],
    ["deny", async (_chat, need) => (await os.call("needs.answer", { id: need.id, answer: "no" })).ok],
  ];
  for (const [choice, answer] of ways) {
    h.answers.length = 0; h.run1.generation = ++go;
    const chat = await stopped({ choices: ["once", "session", "deny"] });
    const [need] = await until(needs, (all) => all.length === 1);
    assert.ok(await answer(chat, need), `${choice} at ${go}`);
    assert.deepEqual(h.answers, [{ run: "run-1", choice, request_id: chat.request }]);
    await chat.end();
    await until(needs, (all) => !all.length);
  }
});

test("a Hermes from before that number gets the answer as it always did", async () => {
  h.run1.asks = false;
  const chat = await stopped();
  const [need] = await until(needs, (all) => all.length === 1);
  assert.ok((await os.call("needs.answer", { id: need.id, answer: "yes" })).ok);
  assert.deepEqual(h.answers, [{ run: "run-1", choice: "once", request_id: chat.request }]);
  await chat.end();
});

test("another answer landed first, which Hermes says with a 200: never written down as this one's yes", async () => {
  const chat = await stopped();
  const [need] = await until(needs, (all) => all.length === 1);
  h.run1.raced = true;
  const said = await web.post(`/os/api/approvals/${need.id.slice(9)}/decide`, { choice: "once" });
  assert.deepEqual([said.status, said.data.error], [409, "The agent isn't waiting on this one any more."]);
  assert.equal((await store()).history.find((item: any) => item.chat?.request === chat.request).outcome, "closed");
  await chat.end();
});

test("a wider yes from the chat's own buttons is written down as what it was, never as a one-time yes", async () => {
  const chat = await stopped({ choices: ["once", "session", "always", "deny"] });
  await until(needs, (all) => all.length === 1);
  assert.equal((await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "session", request_id: chat.request })).status, 200);
  const past = (await store()).history[0];
  assert.deepEqual([past.chat.request, past.outcome, past.lasts], [chat.request, "approved", "chat"]);
  assert.ok(blocksOf(await os.page("approvals"), "row").some((row) => row.id === `ok/${past.id}` && row.value === "Allowed for the chat"), "and in the phone's list");
  assert.match(JSON.stringify(await os.page("approvals", { path: `ok/${past.id}` })), /Allowed for the chat/);
  await chat.end();
});

test("nothing is allowed for good: a page from before with that button still on it is told so, and the question waits on", async () => {
  const chat = await stopped({ choices: ["once", "session", "always", "deny"] });
  await until(needs, (all) => all.length === 1);
  for (const request_id of [chat.request, undefined]) {
    const said = await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "always", request_id });
    assert.deepEqual([said.status, said.data.error], [409, "“Always allow” is gone. Pick Allow once, or Allow for this chat."]);
  }
  assert.deepEqual(h.answers, [], "the agent heard nothing");
  assert.equal((await needs()).length, 1);
  assert.equal((await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "once", request_id: chat.request })).status, 200);
  await chat.end();
});

test("the reply goes on before Hermes has said it took the answer: the answer is still what's written down", async () => {
  const chat = await stopped({ choices: ["once", "session", "always", "deny"] });
  await until(needs, (all) => all.length === 1);
  let meanwhile = 0;
  h.refuse.before = async () => { h.send("assistant.delta", { delta: "Done." }); await sleep(250); meanwhile = (await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "deny", request_id: chat.request })).status; };
  const said = await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "session", request_id: chat.request });
  assert.deepEqual([said.status, meanwhile], [200, 409], "and a second press while it's on its way answers nothing");
  const past = (await store()).history[0];
  assert.deepEqual([past.chat.request, past.outcome, past.lasts], [chat.request, "approved", "chat"]);
  assert.deepEqual(h.answers.map((a) => a.choice), ["session"]);
  await chat.end();
});

test("a question from an older Hermes, with nothing to name it by: the owner is told and sent to that chat", async () => {
  h.run1.asks = false;
  const chat = await stopped({ request_id: undefined });
  const [notice] = await until(() => notices(chat.sid), (all) => all.length === 1);
  assert.deepEqual([notice.title, notice.body], ["Juno wants your OK", "In your Crew chat. Open it to allow or deny."]);
  assert.equal(await mark(chat.sid), "needs");
  assert.deepEqual(await needs(), []);
  assert.equal((await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "once" })).status, 200);
  h.send("tool.completed", { tool_name: "terminal" });
  await until(() => mark(chat.sid), (m) => m === "working");
  await chat.end();
});

test("the chat's own buttons: an answer names its question, is one of the four, and says plainly when it can't count", async () => {
  const chat = await stopped(), say = (more: object) => web.post("/os/api/comms/default/runs/run-1/approval", { choice: "once", request_id: chat.request, ...more });
  await until(needs, (all) => all.length === 1);
  assert.deepEqual([(await say({ request_id: undefined })).status, (await say({ request_id: { any: 1 } })).status], [409, 409], "which question isn't said");
  assert.equal((await say({ choice: "yes to all" })).status, 400);
  assert.deepEqual(h.answers, []);
  h.refuse.with = 503;
  assert.deepEqual([(await say({})).status, (await needs()).length], [502, 1]);
  h.refuse.with = 409;
  const late = await say({});
  assert.deepEqual([late.status, late.data.error], [409, "The agent isn't waiting on this one any more."]);
  h.refuse.with = null;
  await chat.end();
});

test("time runs out: it leaves, says so, and a late yes is told why it doesn't count", async () => {
  const chat = await stopped({ timeout_s: 1.5 });
  const [need] = await until(needs, (all) => all.length === 1);
  await until(needs, (all) => all.length === 0);
  assert.equal((await store()).history[0].outcome, "expired");
  const late = await web.post(`/os/api/approvals/${need.id.slice(9)}/decide`, { choice: "once" });
  assert.deepEqual([late.status, late.data.error], [409, "Time ran out before your answer, so the agent was told no."]);
  assert.deepEqual(h.answers, []);
  await chat.end();
});

test("Hermes had already stopped waiting: said plainly, and never counted as a yes", async () => {
  const chat = await stopped();
  const [need] = await until(needs, (all) => all.length === 1);
  h.refuse.with = 409;
  const r = await os.call("needs.answer", { id: need.id, answer: "yes" });
  assert.ok(!r.ok);
  assert.deepEqual([r.error.kind, r.error.say], ["not-found", "The agent isn't waiting on this one any more."]);
  assert.equal((await store()).history[0].outcome, "closed");
  await chat.end();
});

test("Hermes can't be reached for a moment: the question stays, and the next try works", async () => {
  const chat = await stopped();
  const [need] = await until(needs, (all) => all.length === 1);
  h.refuse.with = 503;
  const r = await os.call("needs.answer", { id: need.id, answer: "yes" });
  assert.ok(!r.ok);
  assert.equal(r.error.say, "Your answer didn't reach the agent. Try again.");
  assert.equal((await needs()).length, 1);
  h.refuse.with = null;
  await needs();
  assert.ok((await os.call("needs.answer", { id: need.id, answer: "yes" })).ok);
  assert.equal(h.answers.length, 1);
  await chat.end();
});

test("the browser closed on it: the question still waits, and is still answered", async () => {
  const chat = await stopped();
  await until(needs, (all) => all.length === 1);
  chat.leave();
  await chat.reply;
  await sleep(300);
  const [need] = await needs();
  assert.ok(need);
  assert.ok((await os.call("needs.answer", { id: need.id, answer: "yes" })).ok);
  assert.equal(h.answers[0].request_id, chat.request);
  h.send("run.completed", {}, true);
});

test("a key inside the step is covered everywhere; a step that says nothing can only be told no", async () => {
  const key = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
  const chat = await stopped({ command: `curl -H 'Authorization: Bearer ${key}' https://files.example.test` });
  await until(needs, (all) => all.length === 1);
  assert.ok(!JSON.stringify([await needs(), await store(), await os.page("approvals")]).includes(key));
  await chat.end();
  const blank = await stopped({ command: "" });
  const [need] = await until(needs, (all) => all.length === 1);
  assert.deepEqual([need.here, "exact" in need], [false, false]);
  assert.equal((await os.call("needs.answer", { id: need.id, answer: "yes" })).ok, false);
  const refused = await web.post(`/os/api/approvals/${need.id.slice(9)}/decide`, { choice: "once" });
  assert.equal(refused.status, 409);
  assert.deepEqual(h.answers, []);
  for (const choice of ["once", "session"])
    assert.equal((await web.post("/os/api/comms/default/runs/run-1/approval", { choice, request_id: blank.request })).status, 409, choice + " from the chat's own card");
  assert.deepEqual(h.answers, []);
  assert.ok((await os.call("needs.answer", { id: need.id, answer: "no" })).ok);
  await blank.end();
  const unseen = await stopped({ command: " \n\t\u200b\u2060 " });
  assert.equal((await until(needs, (all) => all.length === 1))[0].here, false, "blanks and marks nobody can see are nothing to read");
  assert.equal((await store()).pending[0].command, "");
  await unseen.end();
});

test("the agent waits longer than an hour: so does the question", async () => {
  const chat = await stopped({ timeout_s: 2 * 3600 });
  const [need] = await until(needs, (all) => all.length === 1);
  assert.ok(Date.parse(need.expires!) - Date.now() > 119 * 60_000);
  await chat.end();
  const long = await stopped({ timeout_s: 40 * 86_400 }); // (more than one timer can hold)
  await until(needs, (all) => all.length === 1);
  await sleep(150);
  assert.equal((await needs()).length, 1);
  await long.end();
});

test("that chat open in front of the owner: no notice at first, then one if it still waits", async () => {
  const ctrl = new AbortController(), tab = "looktab09";
  const live = await fetch(`${os.box.base}/os/api/notify/stream?tab=${tab}`, { headers: { cookie: `bwos=${TOKEN}` }, signal: ctrl.signal });
  assert.equal(live.status, 200);
  try {
    assert.equal((await web.post("/os/api/notify/presence", { tab, focused: true, where: `comms:default:chat-${count + 1}` })).data.ok, true);
    const chat = await stopped();
    await until(needs, (all) => all.length === 1);
    assert.deepEqual(await notices(chat.sid), []);
    await until(() => notices(chat.sid), (all) => all.length === 1);
    await chat.end();
    // (Approvals switched off in the meantime: no notice after all)
    assert.equal((await web.post("/os/api/notify/presence", { tab, focused: true, where: `comms:default:chat-${count + 1}` })).data.ok, true);
    const next = await stopped();
    await until(needs, (all) => all.length === 1);
    assert.equal((await web.put("/os/api/features", { approvals: false })).status, 200);
    try { await sleep(1200); assert.deepEqual(await notices(next.sid), []); } finally { await web.put("/os/api/features", { approvals: true }); }
    await next.end();
  } finally { ctrl.abort(); }
});

test("Crew switched off: nothing of an agent's shows on the phone", async () => {
  const chat = await stopped();
  const [need] = await until(needs, (all) => all.length === 1);
  assert.equal((await web.put("/os/api/features", { crew: false })).status, 200);
  try {
    assert.deepEqual(await needs(), []);
    assert.equal((await os.call("needs.answer", { id: need.id, answer: "yes" })).ok, false);
    assert.deepEqual(h.answers, []);
  } finally { await web.put("/os/api/features", { crew: true }); }
  await chat.end();
});

test("Approvals switched off with Crew on: nowhere brings the question up, and only the chat's own buttons answer it", async () => {
  assert.equal((await web.put("/os/api/features", { approvals: false })).status, 200);
  try {
    const chat = await stopped();
    await until(() => mark(chat.sid), (m) => m === "needs"); // (the Crew list still says that chat stands still)
    assert.deepEqual([await needs(), await notices(chat.sid)], [[], []]);
    const boot = await os.call("boot", { app: "Sample", protocol: 0, platform: "ios" });
    assert.ok(boot.ok);
    assert.deepEqual([boot.r.today.needs, boot.r.has.includes("approvals")], [0, false]);
    assert.notEqual((await web.get("/os/api/approvals")).status, 200);
    assert.equal((await web.post("/os/api/comms/default/runs/run-1/approval", { choice: "deny", request_id: chat.request })).status, 200);
    assert.deepEqual(h.answers.map((a) => a.choice), ["deny"]);
    await chat.end();
  } finally { await web.put("/os/api/features", { approvals: true }); }
});
