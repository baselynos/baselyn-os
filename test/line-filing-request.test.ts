// The phone line's door (server/app-line/line-filing-adapter.ts) on its own, no server started: what one request does
// when Hermes' database can't be read partway through, and what a chat Hermes continued from a hidden session counts.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configure, sandbox } from "./helpers.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";

const box = await sandbox();
const home = join(box.dir, "hermes");
const h = fakeHermes(home);
h.db.exec("pragma journal_mode = delete; alter table sessions add column hidden integer"); // a rollback journal: a writer can shut readers out
for (const sid of ["a", "b", "solo"]) { h.session(sid, "discord"); h.say(sid, "user", "hello", now() - 60); h.say(sid, "assistant", "hi", now() - 50); }
configure(box, (cfg) => { cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Fern" }] }; });
process.env.BWOS_DATA = join(box.dir, "data");
process.env.BWOS_CONFIG = join(box.dir, "config.json");
process.env.BWOS_HERMES_HOME = home;
const { Request } = await import("../server/app-line/line-filing-adapter.ts");
const filing = await import("../server/chat-filing.ts");
const file = join(box.dir, "data", "chat-filing.json");
const filed = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Record<string, any> : {});
after(() => { h.close(); setImmediate(() => process.exit(0)); }); // the server's modules start timers of their own

const ref = (...sessions: string[]) => ({ profile: "default", sessions });
/** Hold Hermes' database locked (as a long write does) while `fn` runs. */
async function locked<T>(fn: () => T | Promise<T>) {
  h.db.exec("begin exclusive; insert into sessions (id, source, started_at) values ('lock-' || random(), 'cron', 0)");
  try { return await fn(); } finally { h.db.exec("commit"); }
}
const stateOf = (r: ReturnType<typeof ref>) => {
  const req = new Request();
  try { return req.state(r); } finally { req.close(); }
};

test("a write that lands but whose counts can't be read back is busy, never a talk with nothing unread", async () => {
  const before = stateOf(ref("solo"));
  assert.ok("state" in before);
  const req = new Request(4000);
  try {
    assert.ok("state" in req.state(ref("solo")), "the request has read the chat once");
    const out = await locked(() => req.settle(ref("solo"), true, (before as any).state.rev));
    assert.deepEqual(out, { busy: true }, "the counts couldn't be read: busy (old: a state of 0 unread, not a person's)");
  } finally { req.close(); }
  assert.equal(filed()["h:default:solo"]?.settled, true, "the change itself landed; the line asks again before its next write");
});

test("out of time partway through a write: the deadline is checked chat by chat, and nothing is written", async () => {
  const both = ref("a", "b");
  const first = stateOf(both);
  assert.ok("state" in first);
  const req = new Request(1500);
  try {
    assert.ok("state" in req.state(both));
    const started = Date.now();
    const out = await locked(() => req.settle(both, true, (first as any).state.rev));
    const took = Date.now() - started;
    assert.deepEqual(out, { busy: true });
    assert.ok(took < 3000, `stopped after the first chat's wait (${took} ms; old: one wait per chat)`);
  } finally { req.close(); }
  assert.equal(filed()["h:default:a"]?.settled, undefined, "nothing written for either chat");
  assert.equal(filed()["h:default:b"]?.settled, undefined);
});

test("a chat continued from a hidden session: only its visible parts count and change, and no other chat's record moves", () => {
  // the hidden root has answers of its own; the visible continuation is what the line vouches for
  h.session("hroot", "discord");
  h.db.prepare("update sessions set hidden = 1 where id = 'hroot'").run();
  h.continued("hkid", "hroot", "discord");
  stateOf(ref("solo")); // the OS's starting point is taken before anything below is said
  h.say("hroot", "assistant", "in the hidden part", now() - 5);
  const own = h.top();
  h.say("hkid", "assistant", "visible one", now() - 4);
  h.say("hkid", "assistant", "visible two", now() - 3);
  const kid = ref("hkid");
  const seen = stateOf(kid);
  assert.ok("state" in seen);
  assert.equal(seen.state.unread, 2, "the hidden root's own answer never counts");
  const records = filed();
  const req = new Request();
  try {
    assert.deepEqual(req.read(kid, own, seen.state.rev), { refused: "row" }, "a row of the hidden root isn't one of the ref's");
    const out = req.readAt(kid, now(), seen.state.rev);
    assert.ok("state" in out && out.state.unread === 0);
  } finally { req.close(); }
  const after = filed();
  assert.ok(after["h:default:hroot"]?.seen > 0, "the chat's record is keyed by its root, as the web's list keys it");
  for (const [id, row] of Object.entries(records)) if (id !== "h:default:hroot") assert.deepEqual(after[id], row, `${id} untouched`);
  assert.deepEqual(Object.keys(after).filter((id) => !(id in records)), ["h:default:hroot"], "and no other record appeared");
});

test("a mark another process wrote between the door's check and its write wins: the revision is compared under the write lock", () => {
  h.session("race", "discord"); h.say("race", "user", "hello", now() - 20); h.say("race", "assistant", "hi", now() - 10);
  filing.update("h:default:race", { seen: 1 }, "web");
  // a file time this process can be given again exactly, so the other process's write below goes unnoticed out here
  // (as a write in the same millisecond does: server/chat-filing.ts `fresh`)
  const T = 1_700_000_000;
  utimesSync(file, T, T);
  const seenIt = stateOf(ref("race"));
  assert.ok("state" in seenIt);
  const rev = (seenIt as any).state.rev;
  // the other server process (a deploy runs two for a moment) records a newer mark on the same chat
  const text = readFileSync(file, "utf8");
  assert.ok(text.includes('"h:default:race":{"seen":1}'));
  writeFileSync(file, text.replace('"h:default:race":{"seen":1}', '"h:default:race":{"seen":7}'));
  utimesSync(file, T, T);
  assert.equal((stateOf(ref("race")) as any).state.rev, rev, "out here this process still sees the record the press was made on");
  const req = new Request();
  try { assert.deepEqual(req.settle(ref("race"), true, rev), { refused: "stale" }, "under the lock the record is read again: the press is stale"); }
  finally { req.close(); }
  assert.deepEqual(filed()["h:default:race"], { seen: 7 }, "the other process's mark stands, and nothing of the press was written");
});
