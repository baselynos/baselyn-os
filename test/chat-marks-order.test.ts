// The Crew list's marks (server/chat-marks.ts) on their own, no server started: a change for a conversation Hermes doesn't
// have is turned away before anything is filed (no starting point taken, no restored database started over on its word),
// and Read all says which agents it couldn't reach rather than skipping them quietly.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configure, sandbox } from "./helpers.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";

const box = await sandbox();
const home = join(box.dir, "hermes");
const h = fakeHermes(home);
h.session("real"); h.say("real", "user", "hello", now() - 60); h.say("real", "assistant", "hi", now() - 50);
configure(box, (cfg) => { cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }, { id: "jade", name: "Jade" }, { id: "otto", name: "Otto" }] }; });
// Jade's database is there but can't be read (as when it's locked or broken); Otto has none yet
mkdirSync(join(home, "profiles", "jade"), { recursive: true });
writeFileSync(join(home, "profiles", "jade", "state.db"), "not a database");
process.env.BWOS_DATA = join(box.dir, "data");
process.env.BWOS_CONFIG = join(box.dir, "config.json");
process.env.BWOS_HERMES_HOME = home;
const marks = await import("../server/chat-marks.ts");
const file = join(box.dir, "data", "chat-filing.json");
const filed = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
after(() => { h.close(); setImmediate(() => process.exit(0)); }); // the server's modules start timers of their own

test("a conversation Hermes doesn't have files nothing, not even the agent's starting point", () => {
  assert.throws(() => marks.change("default", "ghost", { read: true, upTo: 1 }), (e: any) => e.code === 404);
  assert.throws(() => marks.change("default", "ghost", { pinned: true }), (e: any) => e.code === 404);
  assert.deepEqual(filed(), {}, "nothing written");
});

test("nor does it start a restored database over: only a real chat's change does", () => {
  writeFileSync(file, JSON.stringify({ "~start": { default: 999 }, "h:default:real": { seen: 999 } }));
  assert.throws(() => marks.change("default", "ghost", { read: true, upTo: 1 }), (e: any) => e.code === 404);
  assert.equal(filed()["~start"].default, 999, "left as it was");
  marks.change("default", "real", { pinned: true });
  assert.equal(filed()["~start"].default, h.top(), "the real chat's change found the restore");
});

test("Read all marks what it can, names the agents it couldn't reach, and leaves alone any the screen had nothing for", () => {
  const listed = h.top();
  h.say("real", "assistant", "A new answer.", now());
  const newer = h.top();
  assert.throws(() => marks.readEverything(undefined), (e: any) => e.code === 400, "Read all says what the list had");
  assert.throws(() => marks.readAll("default", undefined), (e: any) => e.code === 400);
  // the screen had Mira and Otto, not Jade: only Mira's is read, and only up to what the screen had
  assert.deepEqual(marks.readEverything({ default: listed, otto: 0 }), { read: 0, skipped: [] }, "the newer answer wasn't on screen");
  assert.equal(marks.stateOf("default", "real").unread, 1, "still new");
  assert.deepEqual(marks.readEverything({ default: newer, jade: 5 }), { read: 1, skipped: [{ profile: "jade", name: "Jade" }], retry: true });
  assert.equal(filed()["h:default:real"].seen, newer);
  assert.deepEqual(marks.readAll("jade", 5), { read: 0, skipped: [{ profile: "jade", name: "Jade" }], retry: true });
});

test("the toast says it in plain words", async () => {
  const { readAllWords } = await import("../src/lib/read-all-words.ts");
  assert.equal(readAllWords(12, ["Jade"]), "Marked 12 chats read. Couldn't reach Jade's chats; try again in a moment.");
  assert.equal(readAllWords(1, []), "Marked 1 chat read.");
  assert.equal(readAllWords(0, [], "Mira"), "Nothing with Mira was unread.");
  assert.equal(readAllWords(0, ["Jade", "Otto", "Apollo"]), "Couldn't reach Jade's, Otto's and Apollo's chats; try again in a moment.");
});

test("Hermes' copies of answers it already had, made when it compressed the chat, aren't new: only a real new answer is", () => {
  const t1 = now() - 300, t2 = now() - 200;
  h.session("copy", "discord");
  h.say("copy", "user", "q1", t1 - 1); h.say("copy", "assistant", "Answer one.", t1);
  h.say("copy", "user", "q2", t2 - 1); h.say("copy", "assistant", "Answer two.", t2);
  marks.change("default", "copy", { read: true, upTo: h.top() });
  assert.equal(marks.stateOf("default", "copy").unread, 0);
  // compressed: the protected tail is copied into the continuation (same words, same times, new ids), the originals kept
  h.continued("copy-2", "copy", "discord");
  h.db.prepare("update messages set active = 0, compacted = 1 where session_id = 'copy'").run();
  h.say("copy-2", "user", "q1", t1 - 1); h.say("copy-2", "assistant", "Answer one.", t1);
  h.say("copy-2", "user", "q2", t2 - 1); h.say("copy-2", "assistant", "Answer two.", t2);
  assert.equal(marks.stateOf("default", "copy-2").unread, 0, "copies alone aren't new");
  assert.equal(marks.marks().chats.default?.copy, undefined);
  // the same words at another time are a new answer (Hermes' own rule: role, words and time)
  h.say("copy-2", "user", "again?", now() - 100); h.say("copy-2", "assistant", "Answer two.", now() - 99);
  h.say("copy-2", "user", "q3", now() - 50); h.say("copy-2", "assistant", "Answer three.", now() - 49);
  assert.equal(marks.stateOf("default", "copy").unread, 2, "exactly the two real ones");
  marks.change("default", "copy-2", { seen: h.top() });
  assert.equal(marks.stateOf("default", "copy").unread, 0, "and reading them clears them");
});

test("a database that can't be read counts nothing unread, even for a talk the phone vouches for; a readable one without the talk yet takes the phone's word", () => {
  writeFileSync(file, JSON.stringify({ ...filed(), "h:jade:phone-talk": { unread: 2 }, "h:default:phone-talk": { unread: 1 } }));
  const jade = marks.stateOf("jade", "phone-talk", { person: true });
  assert.equal(jade.eligible, false);
  assert.equal(jade.unread, 0, "Jade's database can't be read: nothing of hers is unread");
  assert.equal(marks.unreadChange("jade", "phone-talk", { person: true }), null, "nor can it be marked unread");
  const mira = marks.stateOf("default", "phone-talk", { person: true });
  assert.deepEqual([mira.eligible, mira.unread], [true, 1], "Mira's can be read and hasn't saved the talk yet: the phone's word stands");
});

test("Hermes' own Desktop and browser chats are places a person talks", async () => {
  const { personal, sourceLabel } = await import("../src/lib/chat-sources.ts");
  assert.equal(personal("desktop"), true);
  assert.equal(personal("hermes_browser"), true);
  assert.equal(personal("dashboard"), false);
  assert.deepEqual([sourceLabel("desktop"), sourceLabel("hermes_browser")], ["Desktop", "Browser"]);
});
