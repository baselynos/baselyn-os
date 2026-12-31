// An agent that stops to ask for a yes in a chat on the phone line (server/app-line/line-asks.ts). The line tells the OS
// everything that waits; the owner has it in plain words on the phone and the computer, and the answer goes back over
// the line to that one question. Before this it showed nowhere, and the agent was told no when its time ran out.
// The test stands in for the line: the real one says the same frames (bw-app home/test/asks.test.ts).
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { connectLocal } from "../server/app-line/local.ts";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";
import type { Need } from "../server/app-line/protocol/messages.ts";

const KEY = "47".repeat(32), PHONE = "sample-phone", COMMAND = "python3 - <<'PY'\nprint('count the trays')\nPY";
let box: Box, server: Awaited<ReturnType<typeof start>>, web: ReturnType<typeof client>, h: ReturnType<typeof fakeHermes>, line: Awaited<ReturnType<typeof connect>>;
async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, ms = 4000): Promise<T> {
  for (const end = Date.now() + ms; ;) { const value = await read(); if (ok(value)) return value; if (Date.now() > end) assert.fail("waited too long; last: " + JSON.stringify(value)); await new Promise((done) => setTimeout(done, 40)); }
}
/** The line's end of the OS link, with one phone on it. `reply` is what the agent's side says to an answer. */
async function connect() {
  const ws = await connectLocal(join(box.dir, "sock", "os.sock"), "/os/api/app-line/local", "os", KEY);
  const waiting = new Map<string, (res: any) => void>(), answers: any[] = [], pushed: any[] = [];
  const end = { ws, answers, pushed, reply: ((_ask: any) => ({ ok: true, taken: true })) as (ask: any) => object | null,
    say: (frame: unknown) => ws.send(JSON.stringify(frame)),
    asks: (...asks: object[]) => ws.send(JSON.stringify({ t: "agent.asks", asks })),
    call(m: string, p: unknown = {}) {
      const id = `c${waiting.size}-${Math.random().toString(36).slice(2)}`;
      return new Promise<any>((resolve, reject) => { const late = setTimeout(() => reject(new Error("no answer to " + m)), 5000); waiting.set(id, (res) => { clearTimeout(late); resolve(res); }); ws.send(JSON.stringify({ device: PHONE, req: { t: "req", id, m, p } })); });
    } };
  ws.on("message", (raw) => {
    const frame = JSON.parse(raw.toString());
    if (frame.t === "agent.answer") {
      const { t, id, ...ask } = frame, said = end.reply(ask);
      answers.push(ask);
      if (said) ws.send(JSON.stringify({ t: "agent.answer.result", id, ...said }));
    } else if (frame.t === "push.notify") { pushed.push(frame.note); if (frame.id) ws.send(JSON.stringify({ t: "push.result", id: frame.id, ok: true })); }
    else waiting.get(frame.res?.id)?.(frame.res);
  });
  assert.equal((await end.call("boot", { app: "Sample", protocol: 0, platform: "ios" })).ok, true);
  return end;
}
let count = 0;
const ask = (more: object = {}) => ({ agent: "default", id: `q-${++count}`, talk: "counting", command: COMMAND, description: "script execution via heredoc", at: Date.now(), expires: Date.now() + 600_000, whole: true, ...more });
type Ok = Extract<Need, { kind: "approval" }>;
const needs = async () => { const r = await line.call("today.get", { v: 2 }); assert.ok(r.ok, JSON.stringify(r)); return r.r.needs.filter((need: Need): need is Ok => need.kind === "approval") as Ok[]; };
const store = async () => (await web.get("/os/api/approvals")).data;
const answer = (id: string, say: "yes" | "no") => line.call("needs.answer", { id, answer: say });

before(async () => {
  box = await sandbox();
  h = fakeHermes(join(box.dir, "hermes"));
  h.session("chat-old", "bwapp", null, "counting", now() - 9000);
  h.session("chat-now", "bwapp", null, "counting", now() - 60);
  h.session("chat-other", "api_server", null, "counting", now() - 5);
  h.say("chat-now", "user", "count the trays", now() - 20);
  const url = await h.listen();
  configure(box, (c) => {
    c.instance = { product: "Sample OS", owner: "Rowan" };
    c.features = { appLine: true, crew: true };
    c.appLine = { osSocket: join(box.dir, "sock", "os.sock") };
    c.hermes = { api: url, profiles: [{ id: "default", name: "Juno" }] };
  });
  server = await start(box, { BWOS_HERMES_HOME: join(box.dir, "hermes"), BWOS_APP_LINE_LOCAL_KEY: KEY, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  web = client(box);
  line = await connect();
});
after(async () => { line?.ws.terminate(); h?.close(); if (server) await stop(server); rmSync(box.dir, { recursive: true, force: true }); });
beforeEach(async () => { line.answers.length = 0; line.reply = () => ({ ok: true, taken: true }); line.asks(); await until(needs, (all) => !all.length); });

test("asked in a chat on the phone: it's on the phone and the computer in plain words, and the yes goes back to it", async () => {
  const q = ask();
  line.asks(q);
  const [need] = await until(needs, (all) => all.length === 1);
  assert.deepEqual([need.agent, need.yes, need.no, need.here, need.exact], ["default", "Allow once", "Decline", true, COMMAND]);
  assert.doesNotMatch(need.title + need.why, /heredoc/);
  const [item] = (await store()).pending;
  assert.deepEqual([item.title, item.command, item.agent, item.chat], [need.title, COMMAND, "Juno", { profile: "default", session: "chat-now", request: q.id }]);
  assert.equal((await web.get("/os/api/comms/marks")).data.chats.default?.["chat-now"]?.mark, "needs");
  const notice = (await until(async () => (await web.get("/os/api/notify?limit=50")).data.items.filter((n: any) => n.category === "approvals"), (all) => all.length === 1))[0];
  assert.deepEqual([notice.title, notice.body, notice.url], ["Juno wants your OK", need.title, "/?crew=chat&profile=default&session=chat-now"]);

  assert.equal((await answer(need.id, "yes")).ok, true);
  assert.deepEqual(line.answers, [{ agent: "default", talk: "counting", ask: q.id, choice: "once" }]);
  assert.deepEqual(await needs(), []);
  assert.deepEqual([(await store()).history[0].outcome, (await store()).history[0].where], ["approved", "os"]);
  line.asks(q); // (a list the line made a moment before the answer landed)
  assert.deepEqual(await needs(), []);
});

test("a no from the computer goes back too, and only once or no ever does", async () => {
  const q = ask();
  line.asks(q);
  const [item] = await until(async () => (await store()).pending, (all) => all.length === 1);
  assert.equal((await web.post(`/os/api/approvals/${item.id}/decide`, { choice: "session" })).status, 400);
  assert.equal((await web.post(`/os/api/approvals/${item.id}/decide`, { choice: "deny" })).data.outcome, "denied");
  assert.deepEqual(line.answers.map((a) => a.choice), ["deny"]);
});

test("the line's list is what waits: one that drops off it is over, one that comes back is asked again with no second notice", async () => {
  const one = ask(), two = ask({ talk: "never-saved" });
  const told = (await web.get("/os/api/notify?limit=50")).data.items.length;
  line.asks(one, two);
  await until(needs, (all) => all.length === 2);
  assert.equal((await store()).pending.find((x: any) => x.chat.request === two.id).chat.session, null); // (a talk with no chat on record still asks)
  const notices = async () => (await web.get("/os/api/notify?limit=50")).data.items.length;
  await until(notices, (n) => n === told + 2);
  line.asks(two);
  await until(needs, (all) => all.length === 1);
  assert.equal((await store()).history.find((x: any) => x.chat?.request === one.id).outcome, "closed");
  line.asks(one, two);
  await until(needs, (all) => all.length === 2);
  assert.equal((await store()).history.some((x: any) => x.chat?.request === one.id), false);
  assert.equal(await notices(), told + 2);
});

test("the line goes away: the question stays, a yes says it didn't get there, and works once the line is back", async () => {
  const q = ask();
  line.asks(q);
  const [item] = await until(async () => (await store()).pending, (all) => all.length === 1);
  line.ws.terminate();
  const decide = () => web.post(`/os/api/approvals/${item.id}/decide`, { choice: "once" });
  const lost = await until(decide, (r) => r.status !== 409 || r.data.error !== "Your answer is on its way.");
  assert.deepEqual([lost.status >= 500, lost.data.error], [true, "Your answer didn't reach the agent. Try again."]);
  assert.equal((await store()).pending.length, 1);
  line = await connect();
  line.asks(q);
  line.reply = () => ({ ok: false, error: { kind: "busy", say: "Your agent is away. Try again when they're back." } });
  assert.equal((await decide()).data.error, "Your answer didn't reach the agent. Try again.");
  assert.equal((await store()).pending.length, 1);
  line.reply = () => ({ ok: true, taken: true });
  assert.equal((await decide()).data.outcome, "approved");
  assert.equal(line.answers.length, 2);
});

test("the agent had stopped waiting: never counted as a yes, and one that ended with its answer lost isn't left standing", async () => {
  line.asks(ask());
  const [need] = await until(needs, (all) => all.length === 1);
  line.reply = () => ({ ok: true, taken: false });
  const r = await answer(need.id, "yes");
  assert.deepEqual([r.ok, r.error.say], [false, "The agent isn't waiting on this one any more."]);

  line.asks(ask());
  const [next] = await until(needs, (all) => all.length === 1);
  line.reply = () => { line.asks(); return { ok: false, error: { kind: "busy", say: "Your agent is away." } }; };
  assert.equal((await answer(next.id, "yes")).ok, false);
  await until(needs, (all) => !all.length);
});

test("it ends while the yes is on its way and the yes is lost: over, never left standing", async () => {
  for (const choice of ["yes", "no"] as const) {
    line.asks(ask());
    const [need] = await until(needs, (all) => all.length === 1);
    let id = "";
    line.reply = () => null; // (held back: the list says it's over first)
    line.ws.on("message", (raw) => { const frame = JSON.parse(raw.toString()); if (frame.t === "agent.answer") id = frame.id; });
    const answering = answer(need.id, choice);
    await until(() => id, Boolean);
    line.asks();
    await new Promise((done) => setTimeout(done, 100));
    line.say({ t: "agent.answer.result", id, ok: false, error: { kind: "busy", say: "Your agent is away." } });
    const r = await answering;
    assert.deepEqual([r.ok, r.error.say], [false, "The agent isn't waiting on this one any more."]);
    assert.deepEqual([await needs(), (await store()).history[0].outcome], [[], "closed"]);
  }
});

test("a long step that came without its words can be allowed once the line tells all of it, with no second notice", async () => {
  const q = ask({ talk: "later" }), notices = async () => (await web.get("/os/api/notify?limit=50")).data.items.length, told = await notices();
  line.asks({ ...q, command: "", description: "script", whole: false });
  const [short] = await until(needs, (all) => all.length === 1);
  assert.equal(short.here, false);
  assert.equal((await answer(short.id, "yes")).ok, false);
  await until(notices, (n) => n === told + 1);
  h.session("chat-later", "bwapp", null, "later", now()); // (its chat is on record by now)
  line.asks(q);
  const [full] = await until(needs, (all) => all.length === 1 && all[0].here === true);
  assert.deepEqual([full.id, full.exact], [short.id, COMMAND]);
  assert.equal((await store()).pending[0].chat.session, "chat-later");
  line.asks({ ...q, command: "", whole: false }); // (a line that starts over with less room takes nothing back)
  await new Promise((done) => setTimeout(done, 100));
  assert.equal((await needs())[0].exact, COMMAND);
  assert.equal(await notices(), told + 1);
  assert.equal((await answer(full.id, "yes")).ok, true);
  assert.deepEqual(line.answers.map((a) => a.choice), ["once"]);
});

test("a step the line couldn't give whole can only be told no; what it can't read is left out; a phone can't say any of it", async () => {
  line.asks(ask({ command: "", whole: false }), ask({ agent: "stranger" }), ask({ id: "two words" }), ask({ expires: "soon" }), ask({ command: "x".repeat(50_000) }), {}, ask({ expires: Date.now() - 1000 }));
  const all = await until(needs, (list) => list.length > 0);
  assert.match(all[0].where!, /can only be declined/); // (the OS hasn't more of it either)
  assert.deepEqual(all.map((need) => need.here), [false]);
  assert.equal((await answer(all[0].id, "yes")).ok, false);
  assert.deepEqual(line.answers, []);
  assert.equal((await answer(all[0].id, "no")).ok, true);
  line.say({ device: PHONE, req: { t: "agent.asks", id: "x", m: "agent.asks", p: { asks: [ask()] } } });
  line.say({ t: "agent.asks", asks: "all of them" });
  line.say({ t: "agent.answer.result", id: "nobody", ok: true, taken: true });
  await new Promise((done) => setTimeout(done, 150));
  assert.deepEqual(await needs(), []);
});

test("Crew switched off: nothing of it is taken in", async () => {
  assert.equal((await web.put("/os/api/features", { crew: false })).status, 200);
  try { line.asks(ask()); await new Promise((done) => setTimeout(done, 150)); assert.deepEqual(await needs(), []); }
  finally { await web.put("/os/api/features", { crew: true }); }
  await until(needs, (all) => all.length === 1); // (back on: the agent still waits)
});

test("Approvals switched off with Crew on: nothing of it is taken in either", async () => {
  assert.equal((await web.put("/os/api/features", { approvals: false })).status, 200);
  const told = (await web.get("/os/api/notify?limit=50")).data.items.length;
  try {
    line.asks(ask()); await new Promise((done) => setTimeout(done, 150));
    assert.deepEqual([await needs(), (await web.get("/os/api/notify?limit=50")).data.items.length], [[], told]);
    assert.notEqual((await web.get("/os/api/comms/marks")).data.chats.default?.["chat-now"]?.mark, "needs"); // (nowhere to answer it, so it isn't pointed at)
  } finally { await web.put("/os/api/features", { approvals: true }); }
  const [need] = await until(needs, (all) => all.length === 1); // (switched on again: it still waits, and the line had no reason to say so twice)
  assert.equal((await answer(need.id, "yes")).ok, true);
});

test("told again in its last seconds: it waits until its time is really up", async () => {
  const q = ask({ expires: Date.now() + 1900 });
  line.asks(q); await until(needs, (all) => all.length === 1);
  line.asks(); await until(needs, (all) => all.length === 0);
  line.asks(q); await until(needs, (all) => all.length === 1, 1200);
});

test("more questions than the line has room for: the ones it leaves out aren't over", async () => {
  const one = ask(), two = ask();
  line.asks(one, two); await until(needs, (all) => all.length === 2);
  line.say({ t: "agent.asks", asks: [one], more: true });
  await new Promise((done) => setTimeout(done, 150));
  assert.equal((await needs()).length, 2);
  line.asks(one); await until(needs, (all) => all.length === 1); // (all of it again: what's missing is over)
});
