// Hermes' databases are read by a thread of their own on a serving OS (server/hermes-mirror.ts, hermes-worker.ts). What
// that's for (2026-12-26): a database somebody had locked held the whole OS for two seconds and turned six unread chats
// into none, and one put back from a backup was read from start to end with everybody waiting. So here: a locked, a
// replaced, a stuck one and a thread that dies each cost nobody else anything, and what was last read stands.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { closeSync, constants, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { client, configure, homes, sandbox, start, stop, useSandbox, type Box } from "./helpers.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";
import { bigHermes } from "./big-hermes.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, what: string, ms = 10_000) => {
  for (const end = Date.now() + ms; ;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`${what}; last: ${JSON.stringify(v)?.slice(0, 400)}`); await sleep(100); }
};
const boxes: Box[] = [], ends: (() => unknown)[] = [];
after(async () => { for (const f of ends.reverse()) await f(); for (const b of boxes) rmSync(b.dir, { recursive: true, force: true }); });
async function one(name = "Juno") {
  const box = await sandbox();
  boxes.push(box);
  configure(box, (c) => { c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name }] }; });
  return { box, home: homes(box).BWOS_HERMES_HOME, env: { HERMES_KEY_DEFAULT: "k".repeat(30) } };
}
/** The longest the smallest page was kept waiting while `work` went on. */
async function held(box: Box, work: () => Promise<unknown>) {
  let on = true, worst = 0;
  const watch = (async () => { while (on) { const t = performance.now(); await (await fetch(`${box.base}/os/login`)).text(); worst = Math.max(worst, performance.now() - t); await sleep(3); } })();
  try { await work(); } finally { on = false; await watch; }
  return worst;
}
const SIX = ["a", "b", "c", "d", "e", "f"];
/** Six chats, each with an answer from before the OS came. */
function six(home: string) {
  const h = fakeHermes(home);
  for (const sid of SIX) { h.session(sid); h.say(sid, "user", "hello", now() - 7000); h.say(sid, "assistant", `hi from ${sid}`, now() - 6990); }
  h.db.exec("pragma journal_mode = delete"); // (as SQLite keeps a database by itself: whoever writes locks readers out)
  return h;
}
const lock = (h: { db: DatabaseSync }) => { h.db.exec("begin exclusive"); return () => h.db.exec("rollback"); };

test("a locked database: nobody else waits, six unread chats stay six, and what came meanwhile shows after", async () => {
  const { box, home, env } = await one(), h = six(home);
  ends.push(() => h.close());
  const srv = await start(box, env);
  ends.push(() => stop(srv));
  const api = client(box), marks = async () => (await api.get("/os/api/comms/marks")).data;
  await marks();
  for (const sid of SIX) h.say(sid, "assistant", `News in ${sid}.`);
  assert.equal((await until(marks, (m) => m.agents.default?.unread === 6, "six unread")).agents.default.unread, 6);

  const free = lock(h);
  try {
    const seen: any[] = [];
    const ms = await held(box, async () => {
      for (let i = 0; i < 3; i++) { const [m, chats] = await Promise.all([marks(), api.get("/os/api/fleet"), api.get("/os/api/channels")]); seen.push(m, chats.status); }
    });
    assert.ok(ms < 400, `/os/login waited ${Math.round(ms)} ms on a locked database`);
    for (const m of seen.filter((x) => typeof x === "object")) {
      assert.deepEqual([m.agents.default.unread, Object.keys(m.chats.default).toSorted(), m.tops.default], [6, SIX, h.top()], "what was last read stands");
      assert.equal(m.away, undefined);
    }
  } finally { free(); }
  h.session("g"); h.say("g", "assistant", "While it was locked.");
  assert.equal((await until(marks, (m) => m.agents.default.unread === 7, "the seventh")).chats.default.g.mark, "new");
});

test("an OS that starts on a locked database starts all the same, says it can't read it rather than none, and has them once it can", async () => {
  const { box, home, env } = await one(), h = six(home);
  ends.push(() => h.close());
  let srv: ChildProcess = await start(box, env);
  const api = client(box), marks = async () => (await api.get("/os/api/comms/marks")).data;
  try {
    await marks();
    for (const sid of SIX) h.say(sid, "assistant", `News in ${sid}.`);
    await until(marks, (m) => m.agents.default.unread === 6, "six unread");
    await stop(srv);
    const free = lock(h);
    try {
      const at = Date.now();
      srv = await start(box, env);
      assert.ok(Date.now() - at < 8000, `started in ${Date.now() - at} ms`);
      let m: any;
      const ms = await held(box, async () => { m = await marks(); });
      assert.ok(ms < 400, `/os/login waited ${Math.round(ms)} ms`);
      assert.deepEqual(m.away, ["default"], "said to be out of reach");
      assert.equal(m.tops.default, undefined, "and no place to read up to is made up");
    } finally { free(); }
    const m = await until(marks, (x) => !x.away, "readable again");
    assert.equal(m.agents.default.unread, 6, "nothing was taken as read meanwhile");
  } finally { await stop(srv); }
});

test("an agent that has answered isn't at work, whether or not anyone has opened the Crew list", async () => {
  const { box, home, env } = await one(), h = six(home);
  ends.push(() => h.close());
  for (const col of ["archived", "hidden"]) h.db.exec(`alter table sessions add column ${col} integer not null default 0`);
  const srv = await start(box, env);
  ends.push(() => stop(srv));
  await sleep(1500); // (what an OS reads by itself as it starts is read)
  for (const sid of ["a", "b"]) h.say(sid, "user", "one more thing", now() - 9);
  h.say("a", "assistant", "Done.", now() - 5);
  const [agent] = (await client(box).get("/os/api/fleet")).data.value;
  assert.equal(agent.activeSessions, 1, "only the chat that's still waiting for its answer");
});

test("a big database put in another's place is read again with nobody waiting for it", async () => {
  const { box, home, env } = await one(), h = six(home);
  const srv = await start(box, env);
  ends.push(() => stop(srv));
  const api = client(box), marks = async () => (await api.get("/os/api/comms/marks")).data;
  await marks();
  h.close();
  const file = join(home, "state.db"), next = join(home, "next", "state.db");
  const big = bigHermes(next, { sessions: 8000, messages: 160_000 }), top = (big.db.prepare("select max(id) as n from messages").get() as any).n;
  big.db.exec("pragma journal_mode = delete"); big.close();
  // what reading it takes, whoever does it: each session's row
  const db = new DatabaseSync(next, { readOnly: true }), t = performance.now();
  db.prepare("select id, source, title, parent_session_id, end_reason, started_at, last_activity_at, ended_at, instr(coalesce(model_config, ''), '_x') as d from sessions").all();
  const whole = performance.now() - t;
  db.close();
  await sleep(100); // (that was a long while for a slow machine: the OS let go of the idle connection, and this hears of it)
  const quiet = await held(box, () => sleep(1000));
  for (const x of ["-wal", "-shm"]) rmSync(file + x, { force: true });
  renameSync(next, file);
  const ms = await held(box, () => until(marks, (m) => m.tops.default === top, "the new one read", 20_000));
  const most = Math.max(whole / 2, quiet * 4, 60);
  console.log(`# waited ${Math.round(ms)} ms, most ${Math.round(most)}`);
  assert.ok(ms < most, `/os/login waited ${Math.round(ms)} ms (at most ${Math.round(most)}; reading the sessions takes ${Math.round(whole)}, ${Math.round(quiet)} with nothing asked)`);
});

test("read here or by the thread: a database in another's place with the same newest message id leaves no mark behind; a thread that dies or hangs loses nothing", async () => {
  const { box, home } = await one();
  useSandbox(box);
  const file = join(home, "state.db"), h = six(home);
  const chats = await import("../server/chat-marks.ts"), sessions = await import("../server/hermes-sessions.ts");
  assert.equal(chats.marks().agents.default.unread, 0);
  h.say("a", "assistant", "News in a.");
  h.session("a2"); h.db.exec("update sessions set parent_session_id = 'a', end_reason = null where id = 'a2'; update sessions set end_reason = 'compression' where id = 'a'");
  assert.deepEqual(Object.keys(chats.marks().chats.default).toSorted(), ["a", "a2"]);
  assert.equal(chats.rootOf("default", "a2"), "a");
  const top = h.top();

  /** Another database, as long as this one was, whose last answer is in `sid`, put in its place. */
  const instead = (sid: string, end: number) => {
    const dir = join(home, `for-${sid}`), other = fakeHermes(dir);
    for (const s of ["a", "a2", sid]) other.session(s);
    for (let i = 1; i < end; i++) other.say("a", i % 2 ? "user" : "assistant", `older ${i}`, now() - 9000 + i);
    other.say(sid, "assistant", `News in ${sid}.`);
    assert.equal(other.top(), end, "the same newest id");
    other.db.exec("pragma journal_mode = delete"); other.close();
    renameSync(join(dir, "state.db"), file);
  };
  h.close();
  instead("z", top);
  const swapped = chats.marks().chats.default;
  assert.equal(swapped.z?.mark, "new", "the new one's own answer");
  assert.equal(chats.rootOf("default", "a2"), "a2", "two chats in this one, whatever they were in the last");
  assert.equal(swapped.a2, undefined, "and nothing of the last one's on it");

  // ── and by the thread ──
  const mirror = await import("../server/hermes-mirror.ts");
  mirror.serve();
  ends.push(() => mirror.endReader());
  const look = async () => { await chats.settle(); return chats.marks(); };
  assert.deepEqual((await look()).chats.default, swapped, "the thread says exactly what a reading here does");
  instead("y", top);
  let m = await look();
  assert.deepEqual([m.chats.default.y?.mark, m.chats.default.z], ["new", undefined]);

  await mirror.endReader(); // (as a crash would)
  const db = new DatabaseSync(file);
  db.prepare("insert into messages (session_id, role, content, timestamp) values ('y', 'assistant', 'While it was down.', ?)").run(now());
  db.close();
  const t = performance.now();
  m = await look();
  assert.ok(performance.now() - t < 1300, "nobody waits for the next one to start");
  assert.deepEqual([m.chats.default.y?.mark, m.tops.default, m.away], ["new", top, undefined], "what was last read stands");
  await until(look, (x) => x.tops.default === top + 1, "the next thread reads on");
  assert.equal(chats.stateOf("default", "y").unread, 2);

  // one that never answers: opening this waits for somebody to write to it
  rmSync(file);
  execFileSync("mkfifo", [file]);
  ends.push(() => { try { closeSync(openSync(file, constants.O_RDWR | constants.O_NONBLOCK)); } catch {} });
  let t0 = performance.now();
  m = await look();
  assert.ok(performance.now() - t0 < 1500, `waited ${Math.round(performance.now() - t0)} ms for a reading that never comes`);
  assert.equal(m.chats.default.y?.mark, "new");
  t0 = performance.now();
  await look();
  assert.ok(performance.now() - t0 < 100, "and the next to ask doesn't wait for it at all");
  const fd = openSync(file, constants.O_RDWR | constants.O_NONBLOCK); // (let go: it's no database)
  await sleep(100); closeSync(fd);
  assert.ok(sessions.tableOf(file), "the copy stands");
});

test("a sweep that found nothing to do is over: the next one reads what changed", async () => {
  const { box, home } = await one();
  void box;
  const h = six(home), file = join(home, "state.db");
  ends.push(() => h.close());
  const { sessionTable, sweep } = await import("../server/hermes-sessions.ts");
  const db = new DatabaseSync(file, { readOnly: true }), table = sessionTable(file, db);
  db.close();
  await sweep(file);
  await sweep(file); // nothing has changed since: over before it began
  h.db.exec("update sessions set end_reason = 'compression' where id = 'c'");
  await sweep(file);
  assert.equal(table.rows.get("c")?.end_reason, "compression");
});

test("in the page: an agent that can't be read keeps the marks its list had, and what the OS knows of itself still shows", async () => {
  const { standing } = await import("../src/lib/chat-marks.ts");
  const had = { chats: { default: { a: { mark: "new" as const }, b: { done: true as const } }, two: { x: { mark: "new" as const } } }, agents: { default: { new: 1, needs: 0, working: 0, unread: 1 }, two: { new: 1, needs: 0, working: 0, unread: 1 } }, tops: { default: 40, two: 9 } };
  const none = { new: 0, needs: 0, working: 1, unread: 0 };
  const got = { chats: { default: { b: { mark: "working" as const } }, two: {} }, agents: { default: none, two: { ...none, working: 0 } }, tops: { two: 12 }, away: ["default"] };
  const now = standing(had, got);
  assert.deepEqual(now.chats, { default: { a: { mark: "new" }, b: { mark: "working" } }, two: {} });
  assert.deepEqual([now.agents.default.unread, now.agents.two.unread, now.tops], [1, 0, { default: 40, two: 12 }]);
  assert.deepEqual(standing({ chats: {}, agents: {}, tops: {} }, got).agents.default, none, "nothing had before: what the OS says");
});

test("a database that's gone for a moment: what was last read stands, said to be out of reach, and nothing starts over when it's back", async () => {
  const { box, home, env } = await one(), h = six(home), file = join(home, "state.db");
  const srv = await start(box, env);
  ends.push(() => stop(srv));
  const api = client(box), marks = async () => (await api.get("/os/api/comms/marks")).data;
  await marks();
  for (const sid of SIX) h.say(sid, "assistant", `News in ${sid}.`);
  await until(marks, (m) => m.agents.default?.unread === 6, "six unread");
  const top = h.top();
  h.close();
  renameSync(file, `${file}.past`);
  const m = await until(marks, (x) => !!x.away, "said to be out of reach");
  assert.deepEqual([m.away, m.agents.default.unread, m.tops.default], [["default"], 6, top], "never nought, never empty");
  renameSync(`${file}.past`, file);
  assert.equal((await until(marks, (x) => !x.away, "back")).agents.default.unread, 6);
});

test("one agent's stuck database never holds up another's, and there are never more than two threads", async () => {
  const code = `
import { join } from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { Worker } from "node:worker_threads";
const repo = process.cwd(), h = await import(repo + "/test/helpers.ts"), { fakeHermes } = await import(repo + "/test/fake-hermes-state.ts");
const b = await h.sandbox();
h.useSandbox(b);
const home = h.homes(b).BWOS_HERMES_HOME, stuck = join(home, "state.db"), files = ["two", "three"].map((d) => { const f = fakeHermes(join(home, d)); f.session("ok"); f.close(); return join(home, d, "state.db"); });
execFileSync("mkfifo", [stuck]);
const threads = new Set(), post = Worker.prototype.postMessage;
Worker.prototype.postMessage = function (...a) { threads.add(this); return post.apply(this, a); };
const m = await import(repo + "/server/hermes-mirror.ts");
m.serve();
const out = {};
let t = Date.now();
await m.settleSessions([stuck, ...files]);
out.first = files.map((f) => !!m.copyOf(f)); out.stuck = !!m.copyOf(stuck);
t = Date.now();
for (let i = 0; i < 5; i++) await m.settleSessions(files);
out.after = Date.now() - t; out.threads = threads.size;
const fd = fs.openSync(stuck, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
await wait(200); fs.closeSync(fd);
await m.endReader();
console.log("OUT " + JSON.stringify(out));
process.exit(0);
`;
  const { box } = await one(), script = join(box.dir, "stuck.mjs");
  writeFileSync(script, code);
  const said = execFileSync(process.execPath, [script], { cwd: join(import.meta.dirname, ".."), encoding: "utf8", timeout: 40_000 });
  const out = JSON.parse(/OUT (.*)/.exec(said)![1]);
  assert.deepEqual([out.first, out.stuck, out.threads], [[true, true], false, 2]);
  assert.ok(out.after < 1000, `the healthy ones took ${out.after} ms more`);
});
