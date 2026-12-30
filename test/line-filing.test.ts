// The phone line's door to read / unread / done (server/app-line/line-filing.ts): the test stands in for the line
// service on its private socket, against the real server and a fake Hermes home. Whatever the line reads, marks unread
// or puts away is what the web's Crew list shows, and the other way round; only a conversation a person is in is ever
// unread; chats from before the OS first looked start read; the door acts only inside the refs the line hands it (a
// chat counts and is written only when the ref holds all of it; a read names a row of the ref); a record changed since
// the press was made on wins; a connection writes only once it has said what to watch, and every write carries the
// revision it was made on; the line hears which of its agents changed and nothing else; and everything is checked.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { connectLocal } from "../server/app-line/local.ts";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";

const fakeLocalKey = "4c".repeat(32);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, h: ReturnType<typeof fakeHermes>, ws: WebSocket;
const told: any[] = [];
const waiting = new Map<string, (frame: any) => void>();
let n = 0;

/** One request on the door, answered by id. */
function ask(op: string, body: Record<string, unknown> = {}, raw?: Record<string, unknown>) {
  const id = "q" + ++n;
  return new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error("No answer in time")); }, 8000);
    waiting.set(id, (frame) => { clearTimeout(timer); waiting.delete(id); resolve(frame); });
    ws.send(JSON.stringify(raw ? { ...raw, id } : { t: "chat.filing", id, op, ...body }));
  });
}
const ref = (sid: string, extra: object = {}) => ({ id: `h:default:${sid}`, agent: "default", sessions: [sid], ...extra });
const state = async (...sids: string[]) => {
  const r = await ask("state", { talks: sids.map((s) => ref(s)) });
  return Object.fromEntries((r.filing.talks as any[]).map((t) => [t.id.slice("h:default:".length), t]));
};
const one = async (talk: object) => (await ask("state", { talks: [talk] })).filing;
const NO_REV = "0".repeat(16);
/** A write as the line sends it: each talk with the revision of the record it was pressed on (asked just before). */
async function write(op: string, talks: any[], extra: Record<string, unknown> = {}) {
  const now = await ask("state", { talks: talks.map(({ upTo: _u, rev: _r, ...r }) => r) });
  const revs = new Map((now.filing.talks as any[]).map((t) => [t.id, t.rev]));
  return ask(op, { talks: talks.map((t) => ({ ...t, rev: t.rev ?? revs.get(t.id) ?? NO_REV })), ...extra });
}
const web = async () => (await api.get("/os/api/comms/marks")).data.chats.default as Record<string, any>;
const webMark = (sid: string, b: object) => api.post(`/os/api/comms/default/sessions/${encodeURIComponent(sid)}/mark`, b);
const newest = (sid: string) => (h.db.prepare("select max(id) as n from messages where session_id = ? and role = 'assistant'").get(sid) as { n: number }).n;
const say = (sid: string, text: string, at = now()) => { h.say(sid, "assistant", text, at); return h.top(); };

before(async () => {
  box = await sandbox();
  const home = join(box.dir, "hermes"), osSocket = join(realpathSync(box.dir), "sock", "os.sock"); // a Mac's tmpdir is behind a link
  h = fakeHermes(home);
  // before the OS first looked: answered chats of every kind
  for (const [sid, source] of [["old", "api_server"], ["chat", "discord"], ["app", "bwapp"], ["night", "cron"], ["shot", "oneshot"], ["council", "council"], ["dm", "discord"]]) {
    h.session(sid, source); h.say(sid, "user", "hello", now() - 7000); h.say(sid, "assistant", "hi there", now() - 6990);
  }
  h.session("room-part", "api_server", "Group: Site walk (r1)"); h.say("room-part", "assistant", "in the room", now() - 6000);
  h.session("tail", "api_server");
  const url = await h.listen();
  configure(box, (c) => {
    c.features = { appLine: true, crew: true };
    c.appLine = { osSocket };
    c.hermes = { api: url, profiles: [{ id: "default", name: "Fern" }, { id: "other", name: "Moss" }] };
  });
  srv = await start(box, { BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), BWOS_APP_LINE_LOCAL_KEY: fakeLocalKey });
  api = client(box);
  ws = await connectLocal(osSocket, "/os/api/app-line/local", "os", fakeLocalKey);
  ws.on("message", (raw) => {
    const frame = JSON.parse(raw.toString());
    if (frame.t === "chat.filing.changed") told.push(frame);
    else waiting.get(frame.id)?.(frame);
  });
});
after(async () => { ws?.terminate(); if (srv) await stop(srv); h?.close(); });

test("a connection writes only once it has said what to watch, and every write says the revision it was made on", async () => {
  const r = await ask("unread", { talks: [ref("chat", { rev: NO_REV })] });
  assert.equal(r.error?.kind, "failed", "no watch yet on this connection: a line from before this shape never writes");
  assert.deepEqual((await ask("watch", { agents: [] })).filing, { v: 2, watching: [] });
  assert.equal((await ask("unread", { talks: [ref("chat")] })).error?.kind, "failed", "a write without a revision is refused");
  assert.equal((await ask("readAt", { talks: [ref("chat")], at: now() })).error?.kind, "failed");
  assert.equal((await ask("unread", { talks: [ref("chat", { rev: NO_REV })] })).filing?.refused?.[0]?.why, "stale",
    "a revision the record never had loses");
});

test("on first contact every chat that was there is read, and only a person's conversation can ever be unread", async () => {
  const first = await state("old", "chat", "app", "night", "shot", "council", "room-part");
  for (const t of Object.values(first)) assert.equal(t.unread, 0, `${t.id} starts read`);
  for (const t of Object.values(first)) assert.equal(t.marked, false, `${t.id}: nothing done with it on the OS yet`);
  const r = await ask("state", { talks: [ref("old")] });
  assert.equal(r.filing.v, 2);
  assert.ok(r.filing.people.includes("discord") && !r.filing.people.includes("cron"), "the OS's own list of person sources comes with every answer");
  assert.match(r.filing.talks[0].rev, /^[0-9a-f]{16}$/, "with the revision of the talk's record");
  for (const sid of ["old", "chat", "app", "night", "shot", "council", "room-part"]) h.say(sid, "assistant", "something new", now() - 30);
  h.say("old", "assistant", "and more", now() - 20);
  const later = await state("old", "chat", "app", "night", "shot", "council", "room-part");
  assert.equal(later.old.unread, 2, "each new answer counts");
  assert.equal(later.chat.unread, 1);
  assert.equal(later.app.unread, 1);
  for (const sid of ["night", "shot", "council", "room-part"]) {
    assert.equal(later[sid].unread, 0, `${sid}: agents talking to agents are never unread`);
    assert.equal(later[sid].eligible, false);
  }
  assert.equal(later.old.eligible, true);
  const w = await web();
  assert.equal(w.old?.mark, "new");
  assert.equal(w.chat?.mark, "new");
  assert.equal(w.night?.mark, undefined);
});

test("a read is up to the exact row the phone had on screen, and only a row of the talk", async () => {
  h.say("chat", "assistant", "a second one", now() - 10);
  const firstNew = (h.db.prepare("select min(id) as n from messages where session_id = 'chat' and content = 'something new'").get() as { n: number }).n;
  let r = await write("read", [ref("chat", { upTo: firstNew })]);
  assert.equal(r.filing.talks[0].unread, 1, "only what came after the message on screen is still new");
  assert.equal((await web()).chat?.mark, "new", "and the web still shows it new");
  r = await write("read", [ref("chat", { upTo: newest("old") })]);
  assert.deepEqual(r.filing.refused, [{ id: "h:default:chat", why: "row" }], "a row of another chat is refused");
  assert.equal((await state("chat")).chat.unread, 1, "and nothing was written");
  r = await write("read", [ref("chat", { upTo: 99_999 })]);
  assert.deepEqual(r.filing.refused, [{ id: "h:default:chat", why: "row" }], "so is a row Hermes doesn't have");
  r = await write("read", [ref("chat", { upTo: newest("chat") })]);
  assert.equal(r.filing.talks[0].unread, 0);
  assert.equal((await web()).chat?.mark, undefined, "read on the phone = read on the web");
});

test("a read can't name a row from a session outside the talk's chats (a room's part handed in beside a chat)", async () => {
  say("chat", "one more answer");
  h.say("room-part", "assistant", "later in the room", now());
  const outside = (h.db.prepare("select max(id) as n from messages where session_id = 'room-part'").get() as { n: number }).n;
  assert.ok(outside > newest("chat"), "the room's row is the newest in the database");
  const mixed = { id: "h:default:chat", agent: "default", sessions: ["chat", "room-part"] };
  const r = await write("read", [{ ...mixed, upTo: outside }]);
  assert.deepEqual(r.filing.refused, [{ id: "h:default:chat", why: "row" }], "refused: that row is in none of the talk's chats");
  assert.equal((await state("chat")).chat.unread, 1, "and the chat's new answer is still new");
  assert.equal((await write("read", [ref("chat", { upTo: newest("chat") })])).filing.talks[0].unread, 0);
});
test("a compression copy of a row stands for the row it copied, so the answers after it stay new", async () => {
  h.session("long", "discord");
  const t = now() - 100;
  const a1 = say("long", "first answer", t), a2 = say("long", "second answer", t + 1);
  h.continued("long-2", "long");
  // Hermes copies the tail into the continuation (new ids, same words and times), then the chat goes on
  h.say("long-2", "assistant", "first answer", t);
  const copy1 = h.top();
  h.say("long-2", "assistant", "second answer", t + 1);
  say("long-2", "third answer");
  const both = { id: "h:default:long", agent: "default", sessions: ["long", "long-2"] };
  assert.ok(copy1 > a2 && a2 > a1);
  const r = await write("read", [{ ...both, upTo: copy1 }]);
  assert.equal(r.filing.talks[0].unread, 2, "seen up to the first answer: the second and third are still new");
});

test("a chat counts and is written only when the ref holds every part of it", async () => {
  h.session("hid", "discord");
  say("hid", "in the part the phone can't see", now() - 50);
  h.continued("hid-2", "hid");
  say("hid-2", "in the part it can");
  const part = { id: "h:default:hid-2", agent: "default", sessions: ["hid-2"] };
  assert.deepEqual((await one(part)).none, ["h:default:hid-2"], "half a chat gets no state");
  for (const [op, extra] of [["read", { upTo: newest("hid-2") }], ["unread", {}], ["settle", {}]] as const) {
    const r = await write(op, [{ ...part, ...extra }], op === "settle" ? { settled: true } : {});
    assert.deepEqual(r.filing.none, ["h:default:hid-2"], `${op}: nothing for half a chat`);
  }
  const w = await web();
  assert.equal(w.hid?.mark, "new", "the web's mark is untouched");
  assert.equal(w.hid?.done, undefined);
  const whole = await one({ ...part, sessions: ["hid", "hid-2"] });
  assert.equal(whole.talks[0].unread, 2, "the whole chat counts both parts");
});

test("a write made on what the line saw loses to a newer mark: a web 'mark unread' since stays", async () => {
  const seen = (await state("app")).app;
  await ask("read", { talks: [ref("app", { upTo: newest("app"), rev: seen.rev })] });
  const after = (await state("app")).app;
  assert.equal(after.unread, 0);
  await webMark("app", { read: false });
  assert.equal((await state("dm")).dm.marked, false);
  await webMark("dm", { read: true, upTo: newest("dm") });
  assert.equal((await state("dm")).dm.marked, true, "read on the web: the owner has done something with it there");
  const r = await ask("read", { talks: [ref("app", { upTo: newest("app"), rev: after.rev })] });
  assert.deepEqual(r.filing.refused, [{ id: "h:default:app", why: "stale" }]);
  assert.equal((await state("app")).app.unread, 1, "the web's mark wins");
  assert.equal((await web()).app?.mark, "new");
});

test("mark unread and done on the phone show on the web, and a later answer brings a done chat back", async () => {
  await write("read", [ref("app", { upTo: newest("app") })]);
  let r = await write("unread", [ref("app")]);
  assert.equal(r.filing.talks[0].unread, 1);
  assert.equal((await web()).app?.mark, "new");
  r = await write("settle", [ref("app")], { settled: true });
  assert.deepEqual({ done: r.filing.talks[0].done, unread: r.filing.talks[0].unread }, { done: true, unread: 0 });
  assert.equal((await web()).app?.done, true);
  h.say("app", "assistant", "one more thing", now());
  const back = (await state("app")).app;
  assert.equal(back.done, false, "a later answer reopens it");
  assert.equal(back.unread, 1);
  r = await write("settle", [ref("app")], { settled: false });
  assert.equal(r.filing.talks[0].settled, false);
  assert.equal((await web()).app?.done, undefined);
});

test("mark all read marks exactly the talks handed in, up to the press: a hidden DM and a later answer stay new", async () => {
  say("chat", "news for the owner", now() - 5);
  say("dm", "someone else's DM to the agent", now() - 5);
  const at = now();
  await sleep(1100);
  say("old", "after the press", now());
  const r = await write("readAt", [ref("chat"), ref("old")], { at });
  assert.deepEqual(r.filing.talks.map((t: any) => [t.id, t.unread]), [["h:default:chat", 0], ["h:default:old", 1]],
    "the answer that came after the press is still new");
  assert.equal((await state("dm")).dm.unread, 1, "a talk the line didn't hand in is untouched");
  const late = await write("readAt", [ref("old")], { at: now() - 600 });
  assert.deepEqual(late.filing.refused, [{ id: "h:default:old", why: "late" }], "a press from long ago isn't replayed");
});

test("an answer Hermes saves right after the line starts watching is told too (the starting point is the watch)", async () => {
  await ask("watch", { agents: [] });
  await sleep(2200);
  told.length = 0;
  await ask("watch", { agents: ["default"] });
  say("chat", "straight after the watch");
  await until(() => told.some((f) => f.agents?.includes("default")), 6000);
});

test("the line hears which of its watched agents changed (no ids), never its own writes or other agents", async () => {
  const w = await ask("watch", { agents: ["default", "nobody"] });
  assert.deepEqual(w.filing.watching, ["default"]);
  await sleep(2500); // the door's first look is its starting point
  told.length = 0;
  await webMark("old", { read: true, upTo: newest("old") });
  const heard = await until(() => told.find((f) => f.agents?.includes("default")));
  assert.deepEqual(Object.keys(heard).sort(), ["agents", "t"], "an id-free notice");
  told.length = 0;
  say("chat", "from Discord");
  await until(() => told.some((f) => f.agents?.includes("default")), 6000);
  told.length = 0;
  await sleep(2500);
  told.length = 0;
  await write("read", [ref("chat", { upTo: newest("chat") })]);
  await sleep(2600);
  assert.equal(told.length, 0, "the line already knows what it did, and a quiet database tells nothing");
  await ask("watch", { agents: [] });
  say("chat", "nobody watching");
  await sleep(2600);
  assert.equal(told.length, 0, "an agent nobody watches is never told");
});

test("a locked database is busy (try again), never an empty answer", async () => {
  h.db.exec("pragma locking_mode = exclusive; begin exclusive; insert into sessions (id, source, started_at) values ('lock', 'cron', 0); commit");
  try {
    const r = await ask("state", { talks: [ref("old"), ref("chat")] });
    assert.deepEqual(r.filing.busy, ["h:default:old", "h:default:chat"]);
    assert.deepEqual(r.filing.talks, []);
    const w = await ask("read", { talks: [ref("old", { upTo: newest("old"), rev: NO_REV })] });
    assert.deepEqual(w.filing.busy, ["h:default:old"]);
  } finally {
    h.db.exec("pragma locking_mode = normal; select count(*) from sessions");
  }
  assert.equal((await one(ref("old"))).talks.length, 1, "and answers again once it can be read");
});

test("everything that crosses the door is checked: bad shapes are refused, other agents and sessions get nothing", async () => {
  // a write's talks carry a revision of the right shape, so what's refused is the thing named
  const refusedFor = async (body: Record<string, unknown>, op = "state") => (await ask(op, op === "state" || !Array.isArray(body.talks) ? body
    : { ...body, talks: (body.talks as any[]).map((t) => ({ rev: NO_REV, ...t })) })).error?.kind;
  assert.equal(await refusedFor({ talks: "all" }), "failed");
  assert.equal(await refusedFor({ talks: [] }), "failed");
  assert.equal(await refusedFor({ talks: Array.from({ length: 201 }, (_, i) => ref("old", { id: "h:default:x" + i })) }), "failed");
  assert.equal(await refusedFor({ talks: [ref("old"), ref("old")] }), "failed", "a talk twice");
  assert.equal(await refusedFor({ talks: [{ ...ref("old"), sessions: ["../state.db"] }] }), "failed");
  assert.equal(await refusedFor({ talks: [{ ...ref("old"), sessions: [] }] }), "failed");
  assert.equal(await refusedFor({ talks: [{ ...ref("old"), sessions: Array.from({ length: 65 }, (_, i) => "s" + i) }] }), "failed");
  assert.equal(await refusedFor({ talks: [ref("old", { upTo: -1 })] }, "read"), "failed");
  assert.equal(await refusedFor({ talks: [ref("old", { upTo: 3 })] }, "unread"), "failed", "only a read names a row");
  assert.equal(await refusedFor({ talks: [ref("old", { rev: "not-a-rev" })] }, "unread"), "failed");
  assert.equal(await refusedFor({ talks: [ref("old", { id: "bad\u0000id" })] }), "failed");
  assert.equal(await refusedFor({ talks: [ref("old")] }, "settle"), "failed", "settle needs its yes or no");
  assert.equal(await refusedFor({ talks: [ref("old")] }, "read"), "failed", "a read names what reached the screen");
  assert.equal(await refusedFor({ talks: [ref("old")] }, "readAt"), "failed", "a press says when");
  assert.equal(await refusedFor({ talks: [ref("old")], at: now() + 3600 }, "readAt"), "failed");
  assert.equal(await refusedFor({ agents: ["default"] }, "readAll"), "failed", "no 'everything of an agent' op");
  assert.equal(await refusedFor({ agents: "default" }, "watch"), "failed");
  assert.equal(await refusedFor({}, "delete"), "failed");
  const r = await ask("state", { talks: [{ id: "h:other:old", agent: "other", sessions: ["old"] }, { id: "h:x:old", agent: "x", sessions: ["old"] }, ref("nowhere"), ref("old")] });
  assert.deepEqual(r.filing.talks.map((t: any) => t.id), ["h:default:old"]);
  assert.deepEqual(r.filing.none, ["h:other:old", "h:x:old", "h:default:nowhere"], "another agent's talk and a session Hermes doesn't have get no state");
  await ask("unread", { talks: [{ id: "h:x:old", agent: "x", sessions: ["old"], rev: NO_REV }] });
  assert.equal(JSON.stringify((await api.get("/os/api/comms/marks")).data).includes('"x"'), false, "and nothing is written for them");
});

async function until<T>(fn: () => T, ms = 5000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error("timed out");
    await sleep(50);
  }
}
