// The Crew list's marks (server/chat-marks.ts): needs you, working, new reply, done and pinned on each conversation, and
// each agent's counts, from a fake Hermes home whose state.db is shaped like the real one (read-only to the OS), the
// shared filing (server/chat-filing.ts), and the replies the OS carries. Then the phone line and the web agree: read,
// unread and done on one are the same on the other (test/phone-pages/demo.ts pairs a test phone).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { sse } from "./push-fake.ts";
import { phone } from "./phone-pages/demo.ts";
import { call, fakeHermes, now } from "./fake-hermes-state.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 600)}`); await sleep(100); }
};

// ── the web's list ──────────────────────────────────────
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, h: ReturnType<typeof fakeHermes>;
let startedAt: { file: number | undefined; top: number } | undefined; // the starting point on file the moment the server answered
const marks = async () => (await api.get("/os/api/comms/marks")).data as { chats: Record<string, Record<string, any>>; agents: Record<string, any>; tops: Record<string, number> };
const mine = async () => (await marks()).chats.default;
const top = async () => (await marks()).tops.default;
const mark = (sid: string, b: object) => api.post(`/os/api/comms/default/sessions/${encodeURIComponent(sid)}/mark`, b);
const filed = () => JSON.parse(readFileSync(join(box.dir, "data", "chat-filing.json"), "utf8"));

before(async () => {
  box = await sandbox();
  const home = join(box.dir, "hermes");
  h = fakeHermes(home);
  // chats from before this shipped: each answered long ago, one read on the phone, one the phone counted unread
  for (const sid of ["old-read", "old-phone", "old-discord"]) { h.session(sid, sid === "old-discord" ? "discord" : "api_server"); h.say(sid, "user", "hello", now() - 7000); h.say(sid, "assistant", "hi there", now() - 6990); }
  h.session("night", "cron"); h.session("room", "api_server", "Group: Site walk (r1)"); h.session("turn", "discord"); h.session("dead", "api_server");
  h.session("quiet", "api_server"); h.session("ask", "api_server");
  // a room's member session with no "Group:" title: only the room's own record says it's the room's
  h.session("room-member", "api_server");
  mkdirSync(join(box.dir, "data", "rooms"), { recursive: true });
  const at = new Date().toISOString();
  writeFileSync(join(box.dir, "data", "rooms", "site-walk.json"), JSON.stringify({ id: "site-walk", name: "Site walk", members: ["default"], lead: null, createdAt: at, updatedAt: at,
    messages: [], sessions: { default: "room-member" }, seen: {}, needsYou: false, running: false, speaking: null, speakingSince: null, queue: [] }));
  // a turn that died mid-tool an hour ago (a restart): not working
  h.say("dead", "user", "restart it", now() - 3600); h.say("dead", "assistant", "", now() - 3590, call("d1")); h.say("dead", "tool", "restarting", now() - 3580);
  // the phone line's own filing, as it was kept before the web shared it (data/app-line/talk-filing.json): taken over as it is
  mkdirSync(join(box.dir, "data", "app-line"), { recursive: true });
  writeFileSync(join(box.dir, "data", "app-line", "talk-filing.json"), JSON.stringify({ "h:default:old-phone": { unread: 2, group: "Site walk" } }));
  // a project's chat, as the OS keeps it (data/project-chats.json): its title is the project list's
  const t0 = new Date(Date.now() - 7_000_000).toISOString();
  writeFileSync(join(box.dir, "data", "project-chats.json"), JSON.stringify({ "default/old-read": { project: "kitchen", profile: "default", session: "old-read", createdAt: t0,
    briefedAt: t0, lastTurnAt: t0, title: "Old name", file: null, titled: true, exportedAt: null, exportError: null } }));
  const url = await h.listen();
  configure(box, (cfg) => { cfg.hermes = { api: url, profiles: [{ id: "default", name: "Mira" }] }; });
  srv = await start(box, { BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  const f = join(box.dir, "data", "chat-filing.json");
  startedAt = { file: existsSync(f) ? JSON.parse(readFileSync(f, "utf8"))["~start"]?.default : undefined, top: h.top() };
  api = client(box);
});
after(async () => { if (srv) await stop(srv); h?.close(); });

test("on the first look every chat that was already there is read, except what the phone line still counted unread", async () => {
  assert.deepEqual(startedAt, { file: h.top(), top: h.top() }, "where each agent starts was on file before the server answered anything");
  const m = await marks();
  assert.deepEqual(m.chats.default, { "old-phone": { mark: "new" } });
  assert.deepEqual(m.agents.default, { new: 1, needs: 0, working: 0, unread: 1 });
  assert.equal(m.tops.default, h.top(), "the list says how far it reaches");
  const kept = filed();
  assert.equal(kept["h:default:old-phone"].group, "Site walk", "the phone's records came over as they were");
  assert.equal(typeof kept["~start"].default, "number", "where this profile started is remembered");
});

test("a new answer anywhere is new until a screen showed it; cron runs and a room's sessions never are", async () => {
  h.say("old-discord", "user", "and the invoice?", now() - 5);
  h.say("old-discord", "assistant", "", now() - 4, call("c1"));
  h.say("old-discord", "tool", "found", now() - 3);
  assert.deepEqual((await mine())["old-discord"], { mark: "working" }, "its newest saved step is a tool's result: working");
  const shown = h.top(); // what a screen had before the answer came
  h.say("old-discord", "assistant", "Paid on the 3rd.", now() - 2);
  h.say("night", "user", "nightly", now()); h.say("night", "assistant", "Backups ran.", now());
  h.say("room", "user", "room turn", now()); h.say("room", "assistant", "PASS", now());
  h.say("room-member", "user", "room turn", now() - 20 * 60); h.say("room-member", "assistant", "My part.", now() - 20 * 60);
  const m = await mine();
  assert.deepEqual(m["old-discord"], { mark: "new" });
  assert.equal(m.night, undefined); assert.equal(m.room, undefined);
  assert.equal(m["room-member"], undefined, "a member's session a room recorded is read in the room");
  assert.equal(m.dead, undefined, "a turn dead for an hour isn't working");

  assert.equal((await mark("old-discord", { seen: true })).status, 400, "a screen says what it showed");
  assert.equal((await mark("old-discord", { seen: shown })).status, 200);
  assert.deepEqual((await mine())["old-discord"], { mark: "new" }, "a screen that showed less than the answer leaves it new");
  assert.equal((await mark("old-discord", { seen: await top() })).status, 200);
  assert.equal((await mine())["old-discord"], undefined);
  assert.equal(filed()["h:default:old-discord"].seen, h.top());
  assert.equal((await mark("room-member", { read: false })).status, 409, "a room's session can't be marked unread");
});

test("a message that hasn't been answered yet is working, for a while; mark unread, read, done, pinned", async () => {
  h.say("turn", "user", "check the disks", now());
  assert.deepEqual((await mine()).turn, { mark: "working" });
  h.say("quiet", "user", "old question", now() - 16 * 60);
  assert.equal((await mine()).quiet, undefined, "no new step for over 15 minutes: not working");

  assert.equal((await mark("old-read", { read: false })).status, 200);
  assert.deepEqual((await mine())["old-read"], { mark: "new" });
  await mark("old-read", { seen: await top() });
  assert.deepEqual((await mine())["old-read"], { mark: "new" }, "a screen showing what was there when it was marked unread keeps the mark");
  assert.equal((await mark("old-read", { read: true })).status, 400, "read says up to what");
  await mark("old-read", { read: true, upTo: await top() });
  assert.equal((await mine())["old-read"], undefined);

  assert.equal((await mark("old-read", { done: true })).status, 400, "done says up to what");
  await mark("old-read", { done: true, upTo: await top() });
  await mark("old-read", { pinned: true });
  assert.deepEqual((await mine())["old-read"], { done: true, pinned: true });
  h.say("old-read", "user", "one more thing", now() - 2); h.say("old-read", "assistant", "Sure.", now() - 1);
  assert.deepEqual((await mine())["old-read"], { mark: "new", pinned: true }, "a new reply brings a done chat back");
  await mark("old-read", { seen: await top() });
  assert.deepEqual((await mine())["old-read"], { pinned: true }, "seen: back, not done again");
  await mark("old-read", { done: true, upTo: await top() }); await mark("old-read", { done: false }); await mark("old-read", { pinned: false });
  assert.equal((await mine())["old-read"], undefined);

  assert.equal((await mark("../x", { read: true, upTo: 1 })).status, 400);
  assert.equal((await api.post("/os/api/comms/nobody/sessions/a/mark", { read: true, upTo: 1 })).status, 400);
  assert.equal((await mark("old-read", { colour: "red" })).status, 400);
  assert.equal((await mark("old-read", { read: true, upTo: -1 })).status, 400);
  assert.equal((await mark("old-read", { read: true, upTo: await top() })).data.ok, true);
});

test("a project chat renamed in the Crew list has its new name in the project's list at once", async () => {
  const r = await api.patch("/os/api/comms/default/sessions/old-read", { title: "Kitchen remodel, phase two" });
  assert.equal(r.status, 200);
  const kept = JSON.parse(readFileSync(join(box.dir, "data", "project-chats.json"), "utf8"));
  assert.equal(kept["default/old-read"].title, "Kitchen remodel, phase two");
});

test("a conversation that isn't there is refused before anything is filed, whatever its id looks like", async () => {
  for (const sid of ["ghost", "__proto__", "constructor", "hasOwnProperty"]) {
    for (const b of [{ pinned: true }, { read: false }, { done: true, upTo: 1 }, { seen: 1 }]) {
      const r = await mark(sid, b);
      assert.equal(r.status, 404, `${sid} ${JSON.stringify(b)}: ${r.status}`);
      assert.equal(r.data.error, "That conversation isn't there any more.");
    }
    assert.equal(Object.hasOwn(filed(), `h:default:${sid}`), false, `${sid}: nothing filed`);
  }
  assert.equal((await api.get("/os/api/comms/marks")).status, 200, "and the list still reads");
});

test("a one-shot, a scheduled run or another agent's session is never new and can't be marked unread; it can still be working", async () => {
  h.session("oneshot-1", "oneshot"); h.session("council-1", "council");
  h.say("oneshot-1", "user", "read-only question", now() - 3); h.say("oneshot-1", "assistant", "The answer.", now() - 2);
  h.say("council-1", "user", "tasking", now() - 3); h.say("council-1", "assistant", "Done.", now() - 2);
  const m = await mine();
  assert.equal(m["oneshot-1"], undefined); assert.equal(m["council-1"], undefined);
  assert.equal((await mark("oneshot-1", { read: false })).status, 409);
  assert.equal((await mine())["oneshot-1"], undefined, "still not a person's conversation");
  h.say("oneshot-1", "user", "and another", now());
  assert.deepEqual((await mine())["oneshot-1"], { mark: "working" });
  const counts = (await marks()).agents.default;
  assert.equal(counts.new, Object.values(await mine()).filter((c: any) => c.mark === "new").length, "the count is only people's chats");
});

test("Read all reads every unread chat, a Working one too, up to what the list had; a newer reply stays new", async () => {
  h.session("busy", "discord");
  h.say("busy", "user", "first", now() - 40); h.say("busy", "assistant", "First answer.", now() - 30);
  const answer = h.top();
  h.say("busy", "user", "and the next thing", now());
  assert.deepEqual((await mine()).busy, { mark: "working" }, "working shows over new");
  await mark("old-read", { read: false });
  const listed = await top();
  h.say("old-phone", "user", "later", now() - 1); h.say("old-phone", "assistant", "After the list was drawn.", now() - 1);
  const n = (await api.post("/os/api/comms/default/read-all", { upTo: listed })).data.read;
  assert.ok(n >= 3, `read ${n}`);
  assert.ok(filed()["h:default:busy"].seen >= answer, "the Working chat's answer is read");
  assert.deepEqual((await mine())["old-phone"], { mark: "new" }, "a reply after the list was drawn is still new");
  await mark("old-read", { read: false });
  assert.equal((await api.post("/os/api/comms/read-all", { upTo: { default: await top() } })).data.read, 2, "Read all: every agent's");
  assert.equal(Object.values(await mine()).some((c: any) => c.mark === "new"), false);
  assert.deepEqual((await api.post("/os/api/comms/read-all", { upTo: { default: await top() } })).data, { read: 0, skipped: [] }, "nothing left");
  assert.equal((await api.post("/os/api/comms/read-all", {})).status, 400, "Read all says what the list had");
  assert.equal((await api.post("/os/api/comms/default/read-all", {})).status, 400);
});

test("a chat Hermes compressed and carried on is one chat: marks on every part, filed under where it started", async () => {
  h.session("long", "discord");
  h.say("long", "user", "big job", now() - 100); h.say("long", "assistant", "Started.", now() - 99);
  await mark("long", { read: true, upTo: await top() });
  const before = (await marks()).agents.default.new;
  h.continued("long-2", "long", "discord");
  h.say("long-2", "user", "carry on", now() - 20 * 60); h.say("long-2", "assistant", "After the squeeze.", now() - 20 * 60);
  const m = await marks();
  assert.deepEqual(m.chats.default.long, { mark: "new" });
  assert.deepEqual(m.chats.default["long-2"], { mark: "new" });
  assert.equal(m.agents.default.new, before + 1, "counted once");
  await mark("long-2", { read: true, upTo: m.tops.default });
  assert.equal((await mine()).long, undefined);
  assert.equal(filed()["h:default:long"].seen, m.tops.default, "filed under the chat's first session");
  assert.equal(Object.hasOwn(filed(), "h:default:long-2"), false);
  // a rewound answer (Hermes keeps it, inactive) isn't a new reply
  h.db.prepare("insert into messages (session_id, role, content, timestamp, active) values ('long-2', 'assistant', 'Rewound.', ?, 0)").run(now() - 20 * 60);
  assert.equal((await mine()).long, undefined, "a rewound answer isn't new");
});

test("a database restored from a backup starts over, all read, and the next answer is new", async () => {
  const restored = h.top();
  h.session("restore", "discord");
  h.say("restore", "user", "q", now() - 20 * 60); h.say("restore", "assistant", "a", now() - 20 * 60); h.say("restore", "assistant", "b", now() - 20 * 60);
  await mark("restore", { read: true, upTo: await top() });
  const seenBefore = filed()["h:default:restore"].seen;
  assert.ok(seenBefore > restored);
  // the backup: everything after `restored` is gone, and Hermes counts on from there
  h.db.prepare("delete from messages where id > ?").run(restored);
  h.db.prepare("update sqlite_sequence set seq = ? where name = 'messages'").run(restored);
  assert.equal((await mine()).restore, undefined, "the OS notices: all read");
  assert.equal(filed()["h:default:restore"].seen, restored);
  h.say("restore", "assistant", "After the restore.", now() - 20 * 60);
  assert.ok(h.top() <= seenBefore, "the new answer's id is one a screen already showed before the restore");
  assert.deepEqual((await mine()).restore, { mark: "new" });
  assert.equal(filed()["~start"].default, restored, "started over where the backup ends");
});

test("the Crew list hears a change: a reply saved elsewhere, a mark from another tab", async () => {
  const tab = await sse(`${box.base}/os/api/notify/stream?tab=markstab02`, { cookie: `bwos=${TOKEN}` });
  await until(() => tab.events.length, (x) => x >= 1);
  await api.post("/os/api/notify/presence", { tab: "markstab02", focused: false, where: "agents" });
  const heard = () => tab.events.filter((e) => e.event === "crew-chats").length;
  await sleep(2500); // a first look, which only remembers where each database is
  const before = heard();
  h.say("old-phone", "assistant", "Another answer.", now());
  await until(heard, (x) => x > before);
  assert.deepEqual(tab.events.filter((e) => e.event === "crew-chats").at(-1)!.data, { profile: "default" });
  const next = heard();
  await mark("old-phone", { pinned: true });
  await until(heard, (x) => x > next);
  tab.close();
});

test("the live channel stays up for Crew with Notifications off", async () => {
  assert.equal((await api.put("/os/api/features", { notifications: false })).status, 200);
  try {
    const tab = await sse(`${box.base}/os/api/notify/stream?tab=markstab03`, { cookie: `bwos=${TOKEN}` });
    await until(() => tab.events.length, (x) => x >= 1);
    assert.equal((await api.post("/os/api/notify/presence", { tab: "markstab03", focused: false, where: "agents" })).status, 200);
    tab.close();
  } finally { await api.put("/os/api/features", { notifications: true }); }
});

test("an approval asked for on a reply the OS carries is Needs you, until the run moves on", async () => {
  const ctrl = new AbortController();
  const going = fetch(`${box.base}/os/api/comms/default/sessions/ask/stream`, { method: "POST", signal: ctrl.signal,
    headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ input: "delete the old logs" }) }).then((r) => r.text()).catch(() => "");
  await until(() => h.streams.size, (n) => n === 1);
  await until(mine, (m) => m.ask?.mark === "working");
  h.send("approval.request", { request_id: "q1", command: "rm -rf logs", description: "Deletes files" });
  await until(mine, (m) => m.ask?.mark === "needs");
  assert.deepEqual((await marks()).agents.default.needs, 1);
  // (another step of the same reply starting says nothing about the one that waits: an agent runs several at once)
  h.send("tool.started", { tool_name: "terminal" });
  await sleep(300);
  assert.equal((await mine()).ask?.mark, "needs");
  h.send("assistant.delta", { delta: "They're gone." });
  await until(mine, (m) => m.ask?.mark === "working");
  h.send("assistant.completed", { content: "Done." });
  h.send("run.completed", {}, true);
  await going;
  await until(mine, (m) => m.ask?.mark !== "working" && m.ask?.mark !== "needs");
  ctrl.abort();
});

// ── the phone and the web agree ──────────────────────────
test("phone and web: read, unread and done on one are the same on the other, and a new reply is new on both", { timeout: 180_000 }, async () => {
  let fake: ReturnType<typeof fakeHermes> | undefined;
  const os = await phone({
    async seed(b) {
      fake = fakeHermes(join(b.dir, "hermes"));
      fake.session("walk", "discord"); fake.say("walk", "user", "site walk notes?", now() - 600); fake.say("walk", "assistant", "Here they are.", now() - 590);
      fake.session("quick", "oneshot"); fake.say("quick", "user", "read-only question", now() - 500); fake.say("quick", "assistant", "An answer.", now() - 490);
      const url = await fake.listen();
      configure(b, (cfg) => { cfg.hermes = { api: url, profiles: [{ id: "default", name: "Juno" }] }; });
    },
    env: (b) => ({ BWOS_HERMES_HOME: join(b.dir, "hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) }),
  }).catch((error) => { fake?.close(); throw error; });
  try {
    const web = client(os.box);
    const webMarks = async () => (await web.get("/os/api/comms/marks")).data;
    const webMark = async () => (await webMarks()).chats.default.walk;
    const webTop = async () => (await webMarks()).tops.default as number;
    const onPhone = async () => { const r = await os.call("talks.open", { talk: "h:default:walk" }); assert.ok(r.ok, JSON.stringify(r)); return (r as any).r; };
    assert.equal(await webMark(), undefined, "an existing chat starts read");
    assert.equal((await onPhone()).talk.unread, 0);

    // a change on the web reaches the phone as it happens
    const told = os.event((ev) => ev.e === "talk.changed" && ev.p.talk.id === "h:default:walk" && ev.p.talk.unread === 1);
    assert.equal((await web.post("/os/api/comms/default/sessions/walk/mark", { read: false })).status, 200);
    await told;
    await web.post("/os/api/comms/default/sessions/walk/mark", { read: true, upTo: await webTop() });
    assert.equal((await onPhone()).talk.unread, 0, "read on the web is read on the phone");
    assert.ok((await os.call("talks.unread", { talk: "h:default:walk" })).ok);
    assert.deepEqual(await webMark(), { mark: "new" }, "unread on the phone is unread on the web");
    await web.post("/os/api/comms/default/sessions/walk/mark", { read: true, upTo: await webTop() });

    // a reply saved anywhere is new on both, and reading it on either reads it on the other
    fake!.say("walk", "assistant", "One more note.", now() - 5);
    assert.deepEqual(await webMark(), { mark: "new" });
    let opened = await onPhone();
    assert.equal(opened.talk.unread, 1, "new on the phone too");
    assert.ok((await os.call("talks.read", { talk: "h:default:walk", upTo: opened.messages.at(-1).id })).ok);
    assert.equal(await webMark(), undefined, "read on the phone is read on the web");
    fake!.say("walk", "assistant", "And another.", now() - 4);
    assert.equal((await onPhone()).talk.unread, 1);
    await web.post("/os/api/comms/default/sessions/walk/mark", { seen: await webTop() });
    assert.equal((await onPhone()).talk.unread, 0, "seen on the web is read on the phone");
    // the phone read only what it showed: a reply after that stays new
    fake!.say("walk", "assistant", "First of two.", now() - 3);
    opened = await onPhone();
    fake!.say("walk", "assistant", "Second of two.", now() - 2);
    assert.ok((await os.call("talks.read", { talk: "h:default:walk", upTo: opened.messages.at(-1).id })).ok);
    assert.deepEqual(await webMark(), { mark: "new" }, "the reply the phone hadn't shown is still new");
    assert.equal((await onPhone()).talk.unread, 1);
    await web.post("/os/api/comms/default/sessions/walk/mark", { read: true, upTo: await webTop() });
    // a phone that's behind (it last showed an older message) can't clear an unread mark set since
    opened = await onPhone();
    const older = opened.messages.at(-2).id, newest = opened.messages.at(-1).id;
    assert.equal((await web.post("/os/api/comms/default/sessions/walk/mark", { read: false })).status, 200);
    assert.ok((await os.call("talks.read", { talk: "h:default:walk", upTo: older })).ok);
    assert.deepEqual(await webMark(), { mark: "new" }, "the owner's unread mark is newer than what that phone showed: it stays");
    assert.equal((await os.call("talks.read", { talk: "h:default:walk" } as any)).ok, false, "a read says what it showed");
    assert.deepEqual(await webMark(), { mark: "new" });
    assert.ok((await os.call("talks.read", { talk: "h:default:walk", upTo: newest })).ok);
    assert.equal(await webMark(), undefined, "the phone showing the newest answer reads it");

    await web.post("/os/api/comms/default/sessions/walk/mark", { done: true, upTo: await webTop() });
    assert.equal((await onPhone()).talk.quiet, true, "done on the web is done (quiet) on the phone");
    assert.ok((await os.call("talks.settle", { talk: "h:default:walk", settled: false })).ok);
    assert.deepEqual(await webMark(), { mark: "new" }, "brought back on the phone: not done on the web (the phone marks it unread too, as it always has)");
    assert.ok((await os.call("talks.settle", { talk: "h:default:walk", settled: true })).ok);
    assert.deepEqual(await webMark(), { done: true }, "done on the phone is done on the web");

    assert.equal(existsSync(join(os.box.dir, "data", "app-line", "talk-filing.json")), false, "one file, the shared one");
    assert.ok((await os.call("talks.unread", { talk: "h:default:quick" })).ok);
    const quick = await os.call("talks.open", { talk: "h:default:quick" });
    assert.equal((quick as any).r.talk.unread, 0, "a one-shot is never unread on the phone either");
  } finally { await os.stop(); fake?.close(); }
});
