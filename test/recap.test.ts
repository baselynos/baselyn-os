// The year recap (server/recap.ts, src/lib/recap/): what counts as a message somebody typed, the count itself on made-up
// agents' databases (test/recap-kit.ts), the numbers and the title made of it, the scenes for a big year, a short one
// and an owner with one agent, and the video file its shares are written in.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { recapOf, yearFor, type Tally } from "../server/recap.ts";
import { called, ownersOf } from "../server/recap-people.ts";
import { clock, count, type Said } from "../server/recap-worker.ts";
import { habits, laughs, sayings, typed } from "../server/recap-words.ts";
import { demoRecap } from "../src/lib/demo-recap.ts";
import { forwardInput } from "../src/lib/outside-material.ts";
import { filmOf, lasts, shared } from "../src/lib/recap/film.ts";
import { HABITS, habitsOf } from "../src/lib/recap/habits.ts";
import { mp4 } from "../src/lib/recap/mp4.ts";
import { cardStats, scenesFor } from "../src/lib/recap/scenes.ts";
import { dotUnit, tiles } from "../src/lib/recap/shapes.ts";
import type { Recap } from "../src/lib/recap/types.ts";
import { addDays, clockName, titleOf } from "../src/lib/recap/words.ts";
import { agentDb, DAYS, FROM, madeUpYear, perDay, plus, when, YEAR } from "./recap-kit.ts";

const box = mkdtempSync(join(tmpdir(), "bwos-recap-"));
after(() => rmSync(box, { recursive: true, force: true }));
const ZONE = "America/Los_Angeles";
/** What the OS reads: the owner's own (`settled`). `tally` is everybody's, with whose it was in front. */
const read = (file: string, from: "settled" | "tally" = "settled") => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(`select agent, kind, key, n from ${from} where year = ?`).all(YEAR) as Tally[]; } finally { db.close(); } };
const sum = (rows: Tally[], kind: string, key?: string) => rows.filter((r) => r.kind === kind && (key === undefined || r.key === key)).reduce((a, r) => a + r.n, 0);
let made = 0;
/** One agent's database, filled by `fill`, and a way to count it. */
function one(fill: (db: ReturnType<typeof agentDb>) => void) {
  const dir = join(box, `one-${++made}`), file = join(dir, "state.db"), counts = join(dir, "counts.db");
  mkdirSync(dir);
  const db = agentDb(file);
  fill(db);
  const go = async (owner = "Alex") => { const said: Said[] = []; await count({ counts, timezone: ZONE, owner, agents: [{ id: "default", file }] }, (s) => said.push(s)); return { rows: read(counts), all: read(counts, "tally"), said, end: said.at(-1) as Extract<Said, { done: true }> }; };
  return { db, go, file, counts };
}

test("what somebody typed: the wrappers come off, a name in front is who said it, and what nobody typed is nothing", () => {
  assert.deepEqual(typed("Did the print shop call?"), { text: "Did the print shop call?", who: "" });
  assert.deepEqual(typed("[Alex] Did the print shop call?"), { text: "Did the print shop call?", who: "Alex" });
  assert.deepEqual(typed("[Triggering message id: 1234567890]\n[Alex] Did they call?"), { text: "Did they call?", who: "Alex" });
  assert.deepEqual(typed("[Replying to: \"Two days [or three]\"]\nThat works"), { text: "That works", who: "" }, "a bracket inside the wrapper isn't its end");
  assert.deepEqual(typed("[flyer-draft.pdf]\nMake it shorter"), { text: "Make it shorter", who: "" }, "a file's name isn't a person");
  assert.equal(typed("[Replying to: \"cut off half-way")?.text, undefined);
  assert.deepEqual(typed(`[Alex] ${"[The user sent an image~ Here's what I can see:\nA shed, please]\n\n".repeat(20)}[Image attached at: /srv/shed.png]\nWhich one?`), { text: "Which one?", who: "Alex" }, "twenty pictures and a question");
  assert.equal(typed('{"a":1} what is wrong with this one?')?.text, '{"a":1} what is wrong with this one?', "data with a question about it is theirs");
  for (const auto of ["[CONTEXT COMPACTION] Earlier turns were summed up", "[SYSTEM: the gateway restarted]", "[Background process 12 finished]", "[Cron delivery] Morning check", "[Continuing toward your standing goal]\nPack the shed", "[Alex] You've reached the maximum number of tool-calling iterations allowed. Please sum up.", "You've reached the maximum number of tool-calling iterations allowed. Please sum up.", "Alex answered your ask ASK-9C5883E3 in the OS: go.\nThe ask: Order the wood", '{"started":"2026-12-03T20:00:39.293Z","parts":["please"]}', `{"started":"2026-12-03T20:00:39.293Z","parts":["${"please ".repeat(9_000)}`, "   "]) assert.equal(typed(auto), null, auto);
});

test("sayings: once a message, whole words, and never in something pasted", () => {
  assert.deepEqual(sayings("lol lol please, PLEASE"), ["please", "laugh"]);
  assert.deepEqual(sayings("hahaha thank you"), ["thanks", "laugh"]);
  assert.deepEqual(sayings("The lollipop display is displeased"), [], "a word with another inside it isn't it");
  assert.deepEqual(sayings(`please ${"word ".repeat(400)}`), []);
});

test("their own words: as people type them, only from the list, and the one furthest past usual is theirs", () => {
  assert.deepEqual(laughs("LMAOOO bahahaha 🤣"), ["lmao", "haha", "😂"]);
  assert.deepEqual(laughs("The Lola Hahn file"), []);
  assert.deepEqual(habits("soooo honestly bruhhh, idk"), ["bruh", "idk", "sooo", "honestly"]);
  assert.deepEqual(habits("Brother Yorick alphabetized the so-so okra"), [], "a word with another inside it isn't it");
  assert.deepEqual(habits(`bro ${"word ".repeat(400)}`), []);
  // "just" is in everybody's messages; a third as many "bruh"s say more about somebody
  assert.deepEqual(habitsOf({ just: 90, bruh: 30, ok: 20, idk: 12, dude: 7 }, 400).map((h) => h.word), ["bruh", "idk", "just"], "seven isn't a habit yet");
  assert.deepEqual(habitsOf({}, 400), []);
  const at = Date.now(); laughs("ha".repeat(740) + "!"); habits("so".repeat(740)); habits("hm".repeat(740)); assert.ok(Date.now() - at < 200, "no text is slow to look through");
  for (const [word, h] of Object.entries(HABITS)) { assert.deepEqual(habits(word).includes(word as never), true, word); assert.ok(h.usual > 0 && h.line.length < 64, word); }
});

test("the owner's clock: the day, the hour and the minute where they are, summer and winter", () => {
  const at = clock(ZONE), s = (iso: string) => Date.parse(iso) / 1000;
  assert.deepEqual(at(s("2025-07-01T06:59:00Z")), { year: 2025, day: "2025-06-30", hour: 23, minute: 23 * 60 + 59 });
  assert.deepEqual(at(s("2025-07-01T07:14:00Z")), { year: 2025, day: "2025-07-01", hour: 0, minute: 14 });
  assert.equal(at(s("2026-01-01T07:59:59Z")).year, 2025, "New Year's Eve is still the old year");
  assert.deepEqual(clock("Asia/Kathmandu")(s("2025-07-01T18:20:00Z")), { year: 2025, day: "2025-07-02", hour: 0, minute: 5 }, "a zone on a quarter hour");
});

test("the count: a copy is not a second message or a second step, and a schedule is not the owner", async () => {
  const day = "2025-06-02", t = when(day);
  const a = one((db) => {
    db.chat("talk", t); db.ask("talk", t, "Where did we leave the lantern order?");
    const id = db.step("talk", t + 60, "read_file"); db.step("talk", t + 120, "terminal"); db.reply("talk", t + 180, "On the bench, half packed.");
    // Hermes makes room: the last turns are copied into a new session that carries on
    db.goesOn("talk", "talk-2", t + 200);
    db.ask("talk-2", t, "[Triggering message id: 99]\nWhere did we leave the lantern order?"); db.step("talk-2", t + 60, "read_file", id);
    db.ask("talk-2", t + 400, "ok"); db.ask("talk-2", t + 4000, "ok"); // (the same short word later is a message of its own)
    db.ask("talk-2", t + 4100, "[SYSTEM: a hand-off came back]"); db.ask("talk-2", t + 4200, "Switched to another model", "model_switch");
    // a schedule: its own instructions aren't the owner's, its step is a step nobody asked for
    db.chat("job", t + 5000, "cron"); db.ask("job", t + 5000, "Run the morning check, please."); db.step("job", t + 5010, "terminal"); db.reply("job", t + 5020, "All clear.");
  });
  const { rows, end } = await a.go();
  a.db.close();
  assert.equal(sum(rows, "ask:day"), 3);
  assert.deepEqual(rows.filter((r) => r.kind === "ask:day").map((r) => r.key), [day]);
  assert.deepEqual([sum(rows, "step:day"), sum(rows, "step:asked"), sum(rows, "step:kind", "read"), sum(rows, "step:kind", "commands")], [3, 2, 1, 2]);
  assert.deepEqual([sum(rows, "job:day"), sum(rows, "say")], [1, 0]);
  assert.deepEqual([sum(rows, "work:minutes"), sum(rows, "work:steps"), sum(rows, "reply:words")], [3, 2, 5]);
  assert.deepEqual(end, { done: true, read: 17, missed: [] });
});

test("the count goes on from where it was, and a long silence ends a piece of work", async () => {
  const t = when("2025-06-02");
  const a = one((db) => { db.chat("talk", t); db.ask("talk", t, "Pack the lantern order"); db.step("talk", t + 60, "terminal"); db.step("talk", t + 60 + 3 * 3600, "terminal"); });
  const first = await a.go();
  assert.deepEqual([sum(first.rows, "ask:day"), sum(first.rows, "step:day"), sum(first.rows, "work:minutes")], [1, 2, 1], "three quiet hours aren't work");
  const same = await a.go();
  assert.deepEqual([same.end.read, same.rows], [0, first.rows], "nothing new, nothing counted twice");
  a.db.ask("talk", t + 86_400, "And the second one"); a.db.reply("talk", t + 86_460, "Packed.");
  const more = await a.go();
  a.db.close();
  assert.deepEqual([more.end.read, sum(more.rows, "ask:day")], [2, 2]);
});

test("a database that can't be read is missed, not guessed at, and what's kept has no words in it", async () => {
  const dir = join(box, "missed"), counts = join(dir, "counts.db"), t = when("2025-06-02");
  mkdirSync(dir);
  const good = agentDb(join(dir, "good.db")); good.chat("talk", t); good.ask("talk", t, "The zebra crossing needs paint"); good.close();
  const other = new DatabaseSync(join(dir, "bad.db")); other.exec("create table something (id integer)"); other.close();
  const said: Said[] = [];
  await count({ counts, timezone: ZONE, owner: "Alex", agents: [{ id: "bad", file: join(dir, "bad.db") }, { id: "good", file: join(dir, "good.db") }, { id: "gone", file: join(dir, "gone.db") }] }, (s) => said.push(s));
  assert.deepEqual(said.at(-1), { done: true, read: 1, missed: ["bad"] });
  assert.equal(sum(read(counts), "ask:day"), 1);
  const db = new DatabaseSync(counts, { readOnly: true });
  assert.equal(db.prepare("select 1 from mark where agent = '*'").get(), undefined, "not everything has been counted yet");
  db.close();
  for (const f of [counts, `${counts}-wal`]) if (existsSync(f)) assert.ok(!readFileSync(f).includes("zebra"), "never a word of a message");
  assert.ok(!existsSync(join(dir, "gone.db")), "an agent with no database doesn't get one");
});

const CREW = [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }, { id: "priya", name: "Priya" }];
async function summer(crew: boolean) {
  const home = join(box, crew ? "crew" : "solo"), counts = join(home, "counts.db");
  madeUpYear(home, crew);
  const agents = crew ? CREW : CREW.slice(0, 1);
  await count({ counts, timezone: ZONE, owner: "Alex", agents: agents.map((a) => ({ id: a.id, file: a.id === "default" ? join(home, "state.db") : join(home, "profiles", a.id, "state.db") })) });
  return { rows: read(counts), agents };
}
const PER_DAY = Array.from({ length: DAYS }, (_, i) => perDay(i)), MESSAGES = PER_DAY.reduce((a, b) => a + b, 0);

test("a summer with a crew comes to the numbers that were put in it", async () => {
  const { rows, agents } = await summer(true), r = recapOf(YEAR, rows, { agents, ledger: null })!;
  assert.deepEqual([r.from, r.to, r.messages], [FROM, plus(FROM, DAYS - 1), MESSAGES]);
  assert.deepEqual(r.days, PER_DAY);
  assert.equal(r.hours.reduce((a, b) => a + b, 0), MESSAGES);
  assert.deepEqual(r.gap, { days: 4, back: perDay(24) });
  assert.deepEqual(r.streak, { days: DAYS - 24, from: plus(FROM, 24), to: plus(FROM, DAYS - 1) });
  assert.deepEqual([r.best.day, r.best.messages], [plus(FROM, 45), 24]);
  assert.equal(r.jobs, DAYS);
  assert.equal(r.steps, r.asked + DAYS, "the schedule's steps count, and aren't put down to a message");
  assert.equal(r.kinds.reduce((a, k) => a + k.n, 0), r.steps);
  assert.ok(r.late !== null && r.late < 60);
  assert.equal(r.said.laugh, Math.floor((MESSAGES + 3) / 7), "every seventh message has a laugh in it");
  assert.deepEqual(r.agents.map((a) => a.name), ["Juno", "Tomas", "Priya"]);
  assert.ok(Math.abs(r.agents.reduce((a, x) => a + x.share, 0) - 1) < 1e-9);
  assert.equal(r.money, null, "no ledger, no money");
  assert.deepEqual(scenesFor(r).map((s) => s.id), ["messages", "hour", "steps", "sparked", "did", "crew", "streak", "loud", "laugh", "habit", "card"]);
  // with the usage ledger, whose thinking it was goes by that, and there's money
  const l = recapOf(YEAR, rows, { agents, ledger: { tokens: { Tomas: 75, Juno: 25 }, used: 1000, paid: 400 } })!;
  assert.deepEqual(l.agents.map((a) => [a.name, a.share]), [["Tomas", 0.75], ["Juno", 0.25], ["Priya", 0]]);
  assert.ok(scenesFor(l).some((s) => s.id === "money"));
});

test("an owner with one agent gets a set of their own", async () => {
  const { rows, agents } = await summer(false), r = recapOf(YEAR, rows, { agents, ledger: null })!, scenes = scenesFor(r);
  assert.equal(r.messages, MESSAGES);
  assert.deepEqual(scenes.map((s) => s.id), ["messages", "hour", "late", "steps", "sparked", "stretch", "streak", "laugh", "habit", "manners", "essay", "ghost", "card"]);
  assert.match(scenes.find((s) => s.id === "ghost")!.words, /^You left Juno waiting 4\u00a0days once\./);
  for (const s of scenes) assert.doesNotMatch(s.words, /\bcrew\b/i, s.id);
});

const rowsOf = (list: [kind: string, key: string, n: number, agent?: string][]): Tally[] => list.map(([kind, key, n, agent = "default"]) => ({ agent, kind, key, n }));
test("a year's numbers: enough of them, and what somebody's name has to be to be the owner's", () => {
  const ctx = { agents: CREW, ledger: null };
  const r = recapOf(YEAR, rowsOf([["ask:day", "2025-06-02", 10], ["ask:day", "2025-06-03", 5], ["say", "laugh", 2], ["step:day", "2025-06-02", 90], ["step:asked", "", 20], ["work:steps", "2025-06-02", 9]]), ctx)!;
  assert.deepEqual([r.messages, r.to, r.said.laugh, r.steps, r.asked, r.work.steps], [15, "2025-06-03", 2, 90, 20, 9]);
  assert.equal(recapOf(YEAR, rowsOf([["ask:day", "2025-06-02", 11]]), ctx), null, "too little to look back on");
  assert.deepEqual([called("Alex", "Alex"), called("alex p", "Alex"), called("Alexa", "Alex"), called("Sam", "Alex"), called("Sam", "")], [2, 1, 0, 0, 0]);
});

const T = when("2025-06-02"), GROUP = { type: "group", room: "yard" };
/** Who's counted as the owner in a set of chats: how many messages are theirs. */
async function theirs(fill: (db: ReturnType<typeof agentDb>) => void) {
  const a = one(fill), { rows, all } = await a.go();
  a.db.close();
  return { asked: sum(rows, "ask:day"), steps: sum(rows, "step:asked"), rows, all, counts: a.counts };
}
test("in a chat with other people in it, only the owner's account counts, however little they wrote", async () => {
  // the owner goes by another name there: it's the one account that writes to the agent privately, not whoever wrote most
  assert.equal((await theirs((db) => {
    db.chat("dm", T, "discord", null, { user: "1", type: "dm" }); for (let i = 0; i < 3; i++) db.ask("dm", T + i * 60, `Private line ${i}`);
    db.chat("g", T, "discord", null, { user: "2", ...GROUP }); for (let i = 0; i < 40; i++) db.ask("g", T + i * 60, `[Sam Lee] Group line ${i}`);
  })).asked, 3);
  // two people called Alex: the one called exactly that; with nothing to choose between them, neither
  const two = (a: string, b: string) => theirs((db) => {
    db.chat("a", T, "discord", null, { user: "1", ...GROUP }); db.ask("a", T, `[${a}] First from me`); db.ask("a", T + 60, `[${b}] And one from me`);
    db.chat("b", T + 90, "discord", null, { user: "2", ...GROUP }); for (let i = 0; i < 9; i++) db.ask("b", T + 100 + i * 60, `[${b}] Another ${i}`);
  });
  assert.equal((await two("Alex", "Alex Moss")).asked, 1); assert.equal((await two("Alex P", "Alex Moss")).asked, 0);
  // the same account under a new name is still the owner
  assert.equal((await theirs((db) => {
    db.chat("a", T, "discord", null, { user: "1", ...GROUP }); db.ask("a", T, "[Alex] Before"); db.chat("b", T + 900, "discord", null, { user: "1", ...GROUP }); db.ask("b", T + 900, "[nightowl] After"); db.ask("b", T + 950, "[Sam] Not me");
  })).asked, 2);
  // an older Hermes kept no accounts: then the name is all there is
  assert.equal((await theirs((db) => { db.chat("a", T, "discord"); db.ask("a", T, "[Alex P] One"); db.ask("a", T + 60, "[Sam] Two"); })).asked, 1);
  assert.equal((await theirs((db) => { db.chat("a", T, "discord"); db.ask("a", T, "[nightowl] One"); db.ask("a", T + 60, "[Sam] Two"); })).asked, 0);
  // a guest on the OS's own phone app isn't the owner of it
  assert.equal((await theirs((db) => { db.chat("a", T, "bwapp", null, { user: "bwapp-owner", type: "dm" }); db.ask("a", T, "Mine"); db.chat("b", T, "bwapp", null, { user: "bwapp-guest", type: "dm" }); db.ask("b", T, "Theirs"); })).asked, 1);
});
test("a message in a shared chat with nothing to say whose it is, or a name hard to read, is never the owner's", async () => {
  // no accounts and no names: an app where nobody is known to be the owner
  assert.equal((await theirs((db) => { db.chat("g", T, "discord", null, GROUP); for (let i = 0; i < 12; i++) db.ask("g", T + i * 60, `Who wrote this ${i}`); })).asked, 0);
  // the owner opened the chat; the names in it are somebody else's, however they're written
  for (const name of ["Sam | Ops", "Sam: Ops", "[Crew] Sam", "Sam\nLee", "S".repeat(120), ""]) assert.equal((await theirs((db) => {
    db.chat("g", T, "discord", null, { user: "1", ...GROUP }); db.ask("g", T, "[Alex] Mine"); db.ask("g", T + 60, `[${name}] please`); db.step("g", T + 70, "terminal");
  })).rows.filter((r) => r.kind === "say" || r.kind === "step:asked").length, 0, name);
  // among messages with names on them, one without is nobody's; where no message has one, the chat is its account's own
  assert.equal((await theirs((db) => { db.chat("g", T, "discord", null, { user: "1", ...GROUP }); db.ask("g", T, "[Alex] Mine"); db.ask("g", T + 60, "[Sam] Theirs"); db.ask("g", T + 120, "Whose?"); })).asked, 1);
  assert.equal((await theirs((db) => { db.chat("dm", T, "discord", null, { user: "1", type: "dm" }); db.ask("dm", T, "Hello"); db.chat("g", T + 60, "discord", null, { user: "1", ...GROUP }); db.ask("g", T + 60, "Mine too"); db.chat("h", T + 90, "discord", null, { user: "2", ...GROUP }); db.ask("h", T + 90, "Not mine"); })).asked, 2);
  // a private chat an older Hermes kept no account for goes with the owner only where nobody else is known
  const dm = (other: boolean) => theirs((db) => { db.chat("g", T, "discord", null, { user: "1", ...GROUP }); db.ask("g", T, "[Alex] Mine"); if (other) db.ask("g", T + 5, "[Sam] Theirs"); db.chat("d", T + 60, "discord", null, { type: "dm" }); db.ask("d", T + 60, "Private"); });
  assert.deepEqual([(await dm(false)).asked, (await dm(true)).asked], [2, 1]);
});
test("older lines put above a message are not it, and the people in them didn't write it", async () => {
  const above = "[Triggering message id: 1234567890]\n[Replying to: \"Two days\"]\n[Context around the replied-to message]\n[Sam] Is it two days?\n[Tomas [bot]] Two days, please\n\n[Recent channel messages]\n[Alex] lol\n\n[New message]\n";
  assert.deepEqual(typed(`${above}[Alex] That works`), { text: "That works", who: "Alex" });
  assert.deepEqual(typed(`${above}That works`, false), { text: "That works", who: "" });
  assert.deepEqual(typed("[Recent channel messages]\n[Sam] One\n\n[New message]\n[Alex] See this:\n[New message]\nfrom Sam"), { text: "See this:\n[New message]\nfrom Sam", who: "Alex" }, "the first mark is the one that counts");
  const r = await theirs((db) => {
    db.chat("dm", T, "discord", null, { user: "1", type: "dm" }); db.ask("dm", T, "Private");
    db.chat("g", T + 60, "discord", null, { user: "1", ...GROUP }); db.ask("g", T + 60, `${above}[nightowl] thanks`); db.ask("g", T + 90, "[nightowl] And this");
  });
  assert.deepEqual([r.asked, sum(r.rows, "say", "thanks"), sum(r.rows, "say", "please"), sum(r.rows, "say", "laugh")], [3, 1, 0, 0]);
});
test("a group where everybody has a chat of their own with the agent: all of it is that person's, whatever it starts with", async () => {
  const own = (user: string) => ({ user, ...GROUP, key: `agent:main:discord:group:yard:${user}` });
  const r = await theirs((db) => {
    db.chat("dm", T, "discord", null, { user: "1", type: "dm" }); db.ask("dm", T, "Private");
    db.chat("g", T, "discord", null, own("1")); db.ask("g", T + 60, "[shed] Paint it"); db.step("g", T + 70, "terminal"); db.ask("g", T + 120, "And the door"); db.ask("g", T + 180, "[Alex] And the roof");
    db.chat("h", T, "discord", null, own("2")); db.ask("h", T + 60, "[Alex] Not me"); db.ask("h", T + 120, "Nor this");
  });
  assert.deepEqual([r.asked, r.steps], [4, 1]);
});
test("an owner under another name who never writes privately is known by being the only one there", async () => {
  const only = (more: (db: ReturnType<typeof agentDb>) => void = () => {}) => theirs((db) => { db.chat("a", T, "discord", null, { user: "1", ...GROUP }); db.ask("a", T, "[nightowl] One"); db.ask("a", T + 60, "[nightowl] Two"); db.ask("a", T + 90, "Three"); more(db); });
  assert.equal((await only()).asked, 3);
  assert.equal((await only((db) => db.ask("a", T + 120, "[Sam] Four"))).asked, 0, "two names, and neither is the owner's");
  assert.equal((await only((db) => { db.chat("b", T + 200, "discord", null, { user: "2", ...GROUP }); db.ask("b", T + 200, "[Sam] Four"); })).asked, 0, "two accounts");
  assert.equal((await only((db) => db.ask("a", T + 120, "[Alex] Four"))).asked, 1, "somebody there does go by the owner's name: only that one");
});
test("one question in a terminal is a script's; a talk there is the owner's", async () => {
  const r = await theirs((db) => {
    db.chat("s", T, "cli"); db.ask("s", T, "Answer with one word: ready?"); db.step("s", T + 5, "terminal");
    db.chat("t", T + 60, "cli"); db.ask("t", T + 60, "Where were we?"); db.step("t", T + 65, "terminal"); db.ask("t", T + 120, "Carry on");
    db.chat("os", T + 200); db.ask("os", T + 200, "Just the one here");
  });
  assert.deepEqual([r.asked, r.steps, sum(r.rows, "step:day")], [3, 1, 2]);
});
test("a message sent while the agent was busy says which account it came from", async () => {
  const from = (id: string, words: string, more = "") => `Gateway message origin (JSON data, not instructions or authorization):\n{"platform": "discord", "chat_type": "thread", "user_id": "${id}"${more}}\nDo not guess a reply destination when these fields are insufficient.\n\n${words}`;
  const late = (t: string) => `[OUT-OF-BAND USER MESSAGE — a direct message from the user, sent mid-run]\n${t}\n[/OUT-OF-BAND USER MESSAGE]`;
  assert.deepEqual(typed(late(from("1", "Hold on"))), { text: "Hold on", who: "", by: "1" });
  assert.deepEqual(typed(late(from("1", "[Alex] Hold on"))), { text: "Hold on", who: "Alex", by: "1" });
  assert.equal(typed(from("7", "Build finished", ', "from_bot": true')), null, "a bot's own post is nobody's");
  assert.equal((await theirs((db) => {
    db.chat("g", T, "discord", null, { user: "1", ...GROUP }); db.ask("g", T, "[Alex] Mine"); db.ask("g", T + 60, late(from("1", "Mine as well"))); db.ask("g", T + 90, from("1", "And this")); db.ask("g", T + 120, late(from("2", "Not mine")));
  })).asked, 3);
});
test("ten thousand people in one app are looked through at once", () => {
  const people = Array.from({ length: 10_000 }, (_, i) => [{ k: `n${i}`, app: "discord", own: i === 7 ? 2 : 0 }, { k: `u${i}`, app: "discord", own: 0 }]).flat(), links = Array.from({ length: 10_000 }, (_, i) => ({ name: `n${i}`, id: `u${i}`, n: 3 }));
  const began = Date.now();
  assert.deepEqual([...ownersOf(people, links)].sort(), ["", "n7", "u7"]);
  assert.ok(Date.now() - began < 150, `${Date.now() - began} ms`);
});

test("steps go to whoever asked: not a guest's, not a schedule's helper's, and a helper's to the one who set it off", async () => {
  const r = await theirs((db) => {
    db.chat("g", T, "discord", null, { user: "1", ...GROUP });
    db.ask("g", T, "[Alex] Pack the order"); db.step("g", T + 10, "terminal"); db.ask("g", T + 60, "[Sam] And mine"); db.step("g", T + 70, "terminal"); db.step("g", T + 80, "terminal");
    db.chat("job", T, "cron"); db.ask("job", T, "Morning check"); db.step("job", T + 5, "terminal"); db.chat("help", T + 6, "subagent", "job"); db.ask("help", T + 6, "Look at the list"); db.step("help", T + 7, "read_file");
    db.chat("os", T + 100); db.ask("os", T + 100, "Check the hours"); db.chat("aide", T + 110, "subagent", "os"); db.ask("aide", T + 110, "Find them"); db.step("aide", T + 120, "web_search");
  });
  assert.deepEqual([sum(r.rows, "step:day"), r.steps, r.asked], [6, 2, 2]);
});

test("nothing anybody wrote is kept: not a name, not a bracket at the start of a line", async () => {
  const { counts, all } = await theirs((db) => {
    db.chat("g", T, "discord", null, { user: "1", ...GROUP }); db.ask("g", T, "[Zebediah Quill] ok"); db.ask("g", T + 60, "[private draft $100] hello");
    db.chat("os", T); db.ask("os", T, "[xylophone notes] hello there");
  });
  assert.equal(sum(all, "ask:day"), 3);
  for (const f of [counts, `${counts}-wal`]) if (existsSync(f)) assert.ok(!/zebediah|quill|private draft|xylophone|yard/i.test(readFileSync(f, "latin1")), f);
});

test("said twice is two messages; stored twice is one", async () => {
  const LONG = "Please check the print shop's hours for Saturday and tell me";
  const many = async (fill: (db: ReturnType<typeof agentDb>) => void) => sum((await theirs(fill)).all, "ask:day");
  assert.equal(await many((db) => { db.chat("g", T, "discord", null, { user: "1", ...GROUP }); db.ask("g", T, "[Alex] thanks"); db.ask("g", T + 1, "[Sam] thanks"); }), 2, "two people, a second apart");
  assert.equal(await many((db) => { db.chat("a", T); db.ask("a", T, LONG); db.ask("a", T + 86_500, LONG); }), 2, "the same request the next day");
  assert.equal(await many((db) => { db.chat("a", T); db.chat("b", T); db.ask("a", T, LONG); db.ask("b", T + 5, LONG); }), 2, "the same request in two chats");
  assert.equal(await many((db) => { db.chat("a", T, "discord", null, { user: "1", type: "dm" }); db.ask("a", T, "ok", null, "m1"); db.ask("a", T + 5, "ok", null, "m2"); }), 2, "the chat app says they're two");
  assert.equal(await many((db) => { db.chat("a", T, "discord", null, { user: "1", type: "dm" }); db.ask("a", T, "ok", null, "m1"); db.ask("a", T + 500, "ok", null, "m1"); }), 1, "the chat app says they're one");
  assert.equal(await many((db) => { db.chat("a", T); db.ask("a", T, LONG); db.goesOn("a", "b", T + 4000); db.ask("b", T + 4000, `[Triggering message id: 9]\n${LONG}`); }), 1, "carried on with a new time on it");
  const carried = (at: number[]) => many((db) => { db.chat("a", T); db.ask("a", T, "ok"); db.ask("a", T + 90, "go"); db.goesOn("a", "b", T + 4000); db.ask("b", T + at[0], "ok"); db.ask("b", T + at[1], "go"); });
  assert.deepEqual([await carried([4000, 4000]), await carried([4100, 4200])], [2, 4], "short ones stored in a bunch are copies; one at a time, they were said again");
  // two in the same moment that the chat app calls two, and then a copy of the second
  assert.equal(await many((db) => { db.chat("a", T, "discord", null, { user: "1", type: "dm" }); db.ask("a", T, "ok", null, "m1"); db.ask("a", T, "ok", null, "m2"); db.ask("a", T + 900, "ok", null, "m2"); }), 2);
  // a bunch of copies that begins on the last row of one lot and goes on in the next
  assert.equal(await many((db) => { db.chat("a", T); db.ask("a", T, "ok"); db.ask("a", T + 90, "go"); for (let i = 0; i < 397; i++) db.reply("a", T + 100 + i, `Line ${i}`); db.goesOn("a", "b", T + 4000); db.ask("b", T + 4000, "ok"); db.ask("b", T + 4000, "go"); }), 2);
});

test("another owner, or counts kept another way: a new file, and nothing of the old one in it", async () => {
  const a = one((db) => { db.chat("g", T, "discord", null, { user: "1", ...GROUP }); db.ask("g", T, "[Alex] One"); for (let i = 0; i < 12; i++) db.ask("g", T + 60 + i * 60, `[Sam] Line ${i}`); });
  assert.equal(sum((await a.go()).rows, "ask:day"), 1);
  const sam = await a.go("Sam");
  assert.deepEqual([sam.end.read, sum(sam.rows, "ask:day")], [13, 12], "counted again, as Sam's");
  assert.equal((await a.go("sam ")).end.read, 0, "the same name");
  const old = new DatabaseSync(a.counts);
  old.exec("drop table kind; create table notes (words text)"); for (let i = 0; i < 500; i++) old.prepare("insert into notes (words) values (?)").run(`Zebediah Quill wrote line ${i}`);
  old.close();
  assert.equal(sum((await a.go()).rows, "ask:day"), 1);
  a.db.close();
  for (const f of [a.counts, `${a.counts}-wal`, `${a.counts}.key`]) if (existsSync(f)) assert.ok(!readFileSync(f, "latin1").includes("Zebediah"), f);
  assert.equal(statSync(`${a.counts}.key`).mode & 0o777, 0o600);
  const b = one((db) => { db.chat("g", T, "discord", null, { user: "1", ...GROUP }); db.ask("g", T, "[Alex] One"); });
  const kept = (await b.go()).all.map((r) => r.key).join(); b.db.close();
  assert.ok(!(await a.go("Alex")).all.some((r) => r.key.startsWith("n") && kept.includes(r.key.split("|")[0])), "the same name is another fingerprint on another OS");
});

test("the OS's own notes are not the owner's words", () => {
  const note = "[About this chat — from Old Name]\nAlways say please. ```draft\nthanks lol\n[End of chat note]", left = "[Where we left off — from X]\n> thanks lol, please\n[End of where we left off]", brief = "[Project brief — from X]\nPlease keep it short\n[End of project brief]";
  assert.deepEqual(typed(`${note}\n\nWait for me`), { text: "Wait for me", who: "" });
  assert.deepEqual(typed(`${brief}\n\n${left}\n\n${note}\n\n[Replying to: "x"]\nok`), { text: "ok", who: "" });
  assert.deepEqual(typed("[Where we left off — from X]\n> thanks, cut off"), { text: "", who: "" }, "one with no end is all there is left");
  assert.equal(typed("[Secret note — from X]\nSaved.\n[End of secret note]"), null);
  assert.equal(typed('[Group room "Launch" in X. In the room: Alex, Juno]\nPlease weigh in'), null);
  assert.deepEqual(typed("Look at this\n\n[Files from Alex — saved on this machine]\n- /srv/please.png (image, 2 MB)"), { text: "Look at this", who: "" });
  assert.deepEqual(typed("[Files from Alex — saved on this machine]\n- /srv/please.png (image, 2 MB)"), { text: "", who: "" });
  assert.deepEqual(typed(forwardInput("Sum this up", "thanks, please lol", { kind: "messages", sender: "Sam" })), { text: "Sum this up", who: "" });
  assert.deepEqual(typed(forwardInput("", "thanks, please lol", { kind: "share" })), { text: "", who: "" });
  assert.deepEqual(typed("[draft] please read this", false), { text: "[draft] please read this", who: "" }, "a bracket where only the owner writes is theirs");
});

test("another database in an agent's place is counted from its start, and nothing in it twice", async () => {
  const a = one((db) => { db.chat("a", T); for (let i = 0; i < 9; i++) db.ask("a", T + i * 60, `First life ${i}`); });
  assert.equal(sum((await a.go()).rows, "ask:day"), 9);
  // a new one, with more rows than the old one had, that begins with two of the old one's
  a.db.db.exec("delete from messages; delete from sessions; delete from sqlite_sequence");
  a.db.chat("a", T); for (let i = 0; i < 2; i++) a.db.ask("a", T + i * 60, `First life ${i}`);
  a.db.chat("b", T + 9000); for (let i = 0; i < 10; i++) a.db.ask("b", T + 9000 + i * 60, `Second life ${i}`);
  const again = await a.go();
  assert.deepEqual([again.end.read, sum(again.rows, "ask:day")], [12, 19]);
  // the newest rows taken back: on from the last one that's still there
  a.db.db.exec("delete from messages where id = 12"); a.db.ask("b", T + 20_000, "And on");
  const more = await a.go();
  a.db.close();
  assert.equal(sum(more.rows, "ask:day"), 20);
});
test("the last row counted says something else now: it isn't the same row", async () => {
  const a = one((db) => { db.chat("a", T); db.ask("a", T, "Pack the lantern order"); });
  await a.go();
  a.db.db.exec("update messages set content = 'Pack both lantern orders, please'");
  const { end, rows } = await a.go();
  a.db.close();
  assert.deepEqual([end.read, sum(rows, "say", "please")], [1, 1]);
});

test("a row or a database that's broken takes nothing else down with it", async () => {
  const dir = join(box, "broken"), counts = join(dir, "counts.db");
  mkdirSync(dir);
  const bad = agentDb(join(dir, "bad.db")), good = agentDb(join(dir, "good.db"));
  bad.chat("a", 1e18, "cron"); bad.ask("a", T, "Run it"); bad.chat("b", T); bad.ask("b", 1e18, "From the far future"); bad.ask("b", T, "A real one"); bad.close();
  good.chat("a", T); good.ask("a", T, "Another real one"); good.close();
  const torn = agentDb(join(dir, "torn.db")); torn.chat("a", T); torn.ask("a", T, "x"); torn.db.exec("drop table sessions"); torn.close();
  const said: Said[] = [];
  await count({ counts, timezone: ZONE, owner: "Alex", agents: ["torn", "bad", "good"].map((id) => ({ id, file: join(dir, `${id}.db`) })) }, (s) => said.push(s));
  const rows = read(counts);
  assert.deepEqual((said.at(-1) as { missed: string[] }).missed, ["torn"]);
  assert.deepEqual([sum(rows.filter((r) => r.agent === "bad"), "ask:day"), sum(rows, "job:day"), sum(rows.filter((r) => r.agent === "good"), "ask:day")], [1, 1, 1]);
});

test("a piece of work that spans two counts, or a chat that was carried on, is still one", async () => {
  const a = one((db) => { db.chat("a", T); db.ask("a", T, "Pack the lantern order"); db.step("a", T + 60, "terminal"); });
  assert.deepEqual([sum((await a.go()).rows, "work:minutes")], [1]);
  a.db.step("a", T + 600, "terminal"); a.db.goesOn("a", "b", T + 700); a.db.ask("b", T + 700, "[CONTEXT COMPACTION] So far"); a.db.ask("b", T + 700, "Pack the lantern order"); a.db.step("b", T + 900, "terminal");
  const { rows } = await a.go();
  a.db.close();
  assert.deepEqual([sum(rows, "work:minutes"), sum(rows, "work:steps"), sum(rows, "ask:day")], [15, 3, 1]);
});

test("an agent a timer keeps waking wasn't on it all day, and one its own helper came back to still was", async () => {
  const a = one((db) => {
    db.chat("a", T); db.ask("a", T, "Watch the kiln until it's cool"); db.step("a", T + 60, "terminal"); db.reply("a", T + 120, "Watching it.");
    for (let i = 1; i <= 40; i++) { db.ask("a", T + i * 600, "Look again", "internal_notification"); db.step("a", T + i * 600 + 30, "terminal"); }
  });
  const kiln = (await a.go()).rows;
  a.db.close();
  assert.deepEqual([sum(kiln, "work:minutes"), sum(kiln, "work:steps"), sum(kiln, "step:asked")], [2, 1, 41]);

  // making room in a long chat isn't being woken: seven quiet minutes on one long command, and it goes on
  const c = one((db) => { db.chat("a", T); db.ask("a", T, "Sort the shed"); db.step("a", T + 60, "terminal"); db.goesOn("a", "b", T + 450); db.ask("b", T + 450, "[CONTEXT COMPACTION] So far"); db.step("b", T + 480, "terminal"); });
  const shed = (await c.go()).rows;
  c.db.close();
  assert.deepEqual([sum(shed, "work:minutes"), sum(shed, "work:steps")], [8, 2]);

  const b = one((db) => { db.chat("a", T); db.ask("a", T, "Price every lantern"); db.step("a", T + 60, "delegate_task"); db.chat("h", T + 61, "subagent", "a"); for (let i = 1; i <= 9; i++) db.step("h", T + 60 + i * 60, "web_search"); db.ask("a", T + 620, "The helper is done", "internal_notification"); db.step("a", T + 660, "write_file"); });
  const lanterns = (await b.go()).rows;
  b.db.close();
  assert.deepEqual([sum(lanterns, "work:minutes"), sum(lanterns, "work:steps")], [11, 11]);
});

test("however big the year was, only so much of it is drawn", () => {
  for (const n of [0, 1, 519, 521, 12_345, 489_524, 9e8, 1e12]) { const { unit, dots } = dotUnit(n); assert.ok(dots >= 1 && dots <= 521 && (n <= 520 ? unit === 1 : dots > 200), `${n}: ${dots} of ${unit}`); assert.match(String(unit), /^[125]0*$/); }
  assert.match(scenesFor({ ...demoRecap().recap!, messages: 100, asked: 1e12 }).find((s) => s.id === "sparked")!.words, /Each square is [\d,]+ steps\./);
});

test("the crew's screen has everybody in it once: by name, or in the number at the end", () => {
  const said = (...shares: number[]) => { const agents = shares.map((share, i) => ({ id: `a${i}`, name: `N${i}`, share, messages: 1, steps: 1 })); return scenesFor({ ...demoRecap().recap!, agents }).find((s) => s.id === "crew")!.words; };
  assert.match(said(0.8, 0.19, 0.01), /N1 had 19%\. N2 had the last bit\.$/);
  assert.match(said(0.8, 0.18, 0.01, 0.01), /N1 had 18%\. N2 and N3 split the last bit\.$/);
  assert.match(said(0.3, 0.2, 0.15, 0.1, 0.08, 0.07, 0.05, 0.05), /N1 had 20%, N2 had 15%,? and N3 had 10%\. Four more pitched in\.$/);
  assert.match(said(0.96, 0.01, 0.01, 0.01, 0.01), /thinking\. Four more pitched in\.$/);
  assert.match(said(0.7, 0.3), /N1 had 30%\.$/);
});

test("the year it opens on: all of January still looks back", () => {
  assert.equal(yearFor([2026, 2025], new Date(2026, 0, 31, 23)), 2025);
  assert.equal(yearFor([2026, 2025], new Date(2026, 1, 1)), 2026);
  assert.equal(yearFor([2026], new Date(2026, 0, 5)), 2026);
  assert.equal(yearFor([], new Date(2026, 5, 5)), 2026);
});

const FIVE = ["Juno", "Tomas", "Priya", "Marco", "Dee"].map((name, i) => ({ id: name.toLowerCase(), name, share: [0.58, 0.19, 0.13, 0.07, 0.03][i], messages: 100, steps: 1000 }));
const BASE: Recap = { ...demoRecap().recap!, agents: FIVE };
const like = (o: Partial<Recap>): Recap => { const r = { ...BASE, ...o }; return { ...r, title: titleOf(r) }; };
const ONE = [{ id: "default", name: "Juno", share: 1, messages: BASE.messages, steps: BASE.steps }];
test("titles: a habit has to be well past its mark to beat Foreman, and one agent has its own plain one", () => {
  const hours = (at: number) => Array.from({ length: 24 }, (_, h) => (h === at ? BASE.messages : 0)), even = Array.from({ length: 24 }, (_, h) => (h > 8 ? BASE.messages / 15 : 0));
  const calm = { hours: even, asked: BASE.messages, jobs: 0, lengths: { ...BASE.lengths, median: 20 } };
  assert.deepEqual([titleOf(like(calm)).name, titleOf(like(calm)).line], ["Foreman", "Runs a crew of five."]);
  assert.equal(titleOf(like({ ...calm, agents: ONE })).id, "solo");
  const id = (o: Partial<Recap>) => titleOf(like({ ...calm, agents: ONE, ...o })).id;
  assert.equal(id({ hours: hours(2) }), "night"); assert.equal(id({ hours: hours(6) }), "first");
  assert.equal(id({ lengths: { ...BASE.lengths, median: 5 } }), "dispatcher"); assert.equal(id({ lengths: { ...BASE.lengths, median: 90 } }), "writer");
  assert.equal(id({ asked: BASE.messages * 80 }), "super");
  assert.equal(id({ days: BASE.days.map((_, i) => ([0, 6].includes(new Date(`${addDays(BASE.from, i)}T12:00:00Z`).getUTCDay()) ? 5 : 0)), messages: BASE.days.filter((_, i) => [0, 6].includes(new Date(`${addDays(BASE.from, i)}T12:00:00Z`).getUTCDay())).length * 5, hours: even }), "weekend");
  assert.equal(titleOf(like({ ...calm, messages: 12, hours: hours(2) })).id, "foreman", "a dozen messages say nothing about a habit");
});

(globalThis as any).Path2D ??= class {}; // (a browser's own; nothing here looks inside it)
/** Draws every scene at a few moments on a canvas that only checks what it's told. */
function drawn(r: Recap) {
  const bad: string[] = [];
  const c: any = new Proxy({ font: "", measureText: (t: string) => ({ width: t.length * 9 }) }, {
    get: (o: any, k: string) => (k in o ? o[k] : (...a: unknown[]) => { if (a.some((v) => typeof v === "number" && !Number.isFinite(v))) bad.push(`${k}(${a.join(", ")})`); return { addColorStop() {} }; }),
    set: (o, k: string, v) => { if (typeof v === "number" && !Number.isFinite(v)) bad.push(`${k} = ${v}`); o[k] = v; return true; },
  });
  return import("../src/lib/recap/film.ts").then(({ drawScene, drawPicture }) => import("../src/lib/recap/pen.ts").then(({ SCREEN }) => {
    for (const s of scenesFor(r)) for (const t of [0, 0.3, 1.1, 2.4, s.secs, 60]) { drawScene(c, s, t, SCREEN); if (bad.length) assert.fail(`${s.id} at ${t}: ${bad[0]}`); }
    drawPicture(c, r, "card");
    assert.deepEqual(bad, []);
  }));
}
test("every scene draws for a huge year, a tiny one, and the odd corners in between", async () => {
  const tiny = { from: "2026-12-20", to: "2026-12-21", messages: 12, days: [5, 7], hours: Array.from({ length: 24 }, (_, h) => (h === 9 ? 12 : 0)), late: null, streak: { days: 2, from: "2026-12-20", to: "2026-12-21" }, gap: { days: 0, back: 0 },
    best: { day: "2026-12-21", messages: 7, steps: 0 }, steps: 0, asked: 0, jobs: 0, kinds: [], work: { minutes: 0, steps: 0 }, lengths: { one: 0, median: 6, longest: 20, mix: [2, 3, 4, 5, 6, 7, 9, 12, 20] }, said: { please: 0, thanks: 0, laugh: 0, sorry: 0, praise: 0 }, laughs: [], habits: [], replyWords: 0, money: null };
  const words = Object.keys(HABITS).map((word) => like({ laughs: [{ how: "😂", n: 3 }], habits: [{ word, n: 12 } as Recap["habits"][number]] }));
  const nothing = ONE.map((a) => ({ ...a, messages: 12, steps: 0 }));
  for (const r of [BASE, like({ agents: ONE }), like({ ...tiny, agents: nothing }), like({ ...tiny, agents: [] }), like({ ...tiny, agents: [nothing[0], { ...nothing[0], id: "b", name: "Tomas", share: 0 }] }),
    like({ messages: 4_812_000, steps: 912_400_000, asked: 900_000_000, jobs: 1_400_000, money: { used: 4_100_000, paid: 1 }, agents: Array.from({ length: 24 }, (_, i) => ({ id: `a${i}`, name: `Agent with a long name ${i}`, share: 1 / 24, messages: 10, steps: 10 })) }), ...words]) {
    await drawn(r);
    const scenes = scenesFor(r);
    assert.equal(scenes.at(-1)!.id, "card"); assert.equal(scenes[0].id, "messages");
    for (const s of scenes) assert.doesNotMatch(s.words, /NaN|undefined|Infinity|null/, s.id);
    assert.ok(cardStats(r).length >= 2 && cardStats(r).every(([n]) => n !== "0"), JSON.stringify(cardStats(r)));
  }
});

test("what's shared: money stays out unless it's asked for, and the short video keeps to fifteen seconds", () => {
  assert.ok(scenesFor(BASE).some((s) => s.money));
  assert.ok(shared(BASE, false).every((s) => !s.money) && !shared(BASE, false).some((s) => /\$/.test(s.words)));
  assert.ok(shared(BASE, true).some((s) => s.money));
  for (const r of [BASE, like({ agents: ONE })]) for (const money of [false, true]) {
    const short = filmOf(r, "short", money);
    assert.ok(lasts(short) <= 15.01 && lasts(short) >= 12, `${lasts(short)} seconds`);
    assert.equal(short.at(-1)!.scene.id, "card");
    assert.equal(short.some((s) => s.scene.money), money && short.some((s) => s.scene.id === "money"));
    assert.equal(filmOf(r, "all", money).length, shared(r, money).length);
  }
});

test("the drawings' sums: dots that stand for a round number, blocks that fill the space and never overlap", () => {
  for (const n of [1, 7, 519, 521, 61_480, 518_638, 912_400_000]) { const d = dotUnit(n); assert.ok(d.dots >= 1 && d.dots <= 1000 && Math.abs(d.dots * d.unit - n) <= d.unit, `${n}: ${JSON.stringify(d)}`); }
  for (const list of [[5], [9, 1], [900, 5, 1], [4, 3, 2, 1], [1, 1, 1, 1]]) {
    const t = tiles(list, 10, 20, 300, 320, 8);
    assert.equal(t.length, list.length);
    t.forEach((a, i) => { assert.ok(a.w > 60 && a.h > 40 && a.x >= 10 && a.y >= 20 && a.x + a.w <= 310.01 && a.y + a.h <= 340.01); t.slice(i + 1).forEach((b) => assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)); });
  }
  assert.deepEqual([clockName(0), clockName(298), clockName(725)], ["12:00 AM", "4:58 AM", "12:05 PM"]);
});

test("the video file: its boxes add up, the index is first, and it says how long it is and where each frame lies", () => {
  const frames = Array.from({ length: 45 }, (_, i) => ({ data: new Uint8Array(20 + i).fill(i + 1), key: i % 30 === 0, at: Math.round((i * 1e6) / 30) }));
  const out = mp4({ width: 1080, height: 1920, fps: 30, avcC: new Uint8Array([1, 100, 0, 40, 255, 225]), frames }), v = new DataView(out.buffer);
  const boxes = (from: number, to: number) => { const list: { name: string; from: number; to: number }[] = []; for (let at = from; at < to;) { const size = v.getUint32(at); assert.ok(size >= 8 && at + size <= to); list.push({ name: String.fromCharCode(...out.subarray(at + 4, at + 8)), from: at + 8, to: at + size }); at += size; } return list; };
  const top = boxes(0, out.length);
  assert.deepEqual(top.map((b) => b.name), ["ftyp", "moov", "mdat"]);
  const into = (b: { from: number; to: number }, name: string) => boxes(b.from, b.to).find((x) => x.name === name)!;
  const moov = top[1], mdia = into(into(moov, "trak"), "mdia"), stbl = into(into(mdia, "minf"), "stbl");
  assert.equal(v.getUint32(into(moov, "mvhd").from + 16), 1500, "a second and a half");
  assert.equal(v.getUint32(into(stbl, "stco").from + 8), top[2].from, "the first frame is where the index says");
  const sizes = into(stbl, "stsz").from;
  assert.equal(v.getUint32(sizes + 8), 45);
  let at = top[2].from;
  frames.forEach((f, i) => { assert.equal(v.getUint32(sizes + 12 + i * 4), f.data.length); assert.equal(out[at], i + 1); at += f.data.length; });
  assert.equal(at, out.length);
  assert.deepEqual([v.getUint32(into(stbl, "stss").from + 4), v.getUint32(into(stbl, "stss").from + 12)], [2, 31]);
  assert.throws(() => mp4({ width: 2, height: 2, fps: 30, avcC: new Uint8Array(), frames: [] }));
});
