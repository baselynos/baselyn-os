// A family copy: the owner's Family month kept on Kira's own OS (Kira OS), the way Robin's team copy is kept on his VM
// (server/family-sync.ts on the owner's OS, server/family-copy.ts on hers, config family.replica; AGENTS.md §6t). Two real OS
// servers: the owner's (the calendars, Otto, the ideas) and Kira's copy (no calendar; she's its owner). What it guards:
// - A sync sends her the month as her family sign-in sees it on the owner's OS: Bruce Works meetings as busy only, no
//   planning chat, never Finance, and none of it on her VM's disk either.
// - Her answers there (Accept, Not this one and why, bringing back her own, How was it?, the want-to-do list) show as on
//   their way, then come back through the owner's OS exactly as her family sign-in's would: an Accept is checked against both
//   calendars again, the hold goes on under her name, Otto is told it was her, the owner is notified. One that no longer fits
//   is refused there, and her OS says why.
// - Nothing from her VM is trusted as-is: whoever a change claims, it's hers with a family sign-in's rights; an Accept
//   that waited over an hour is refused; nothing is taken twice, even from a copy set up again.
// - A copy that hasn't heard from the owner's OS for 15 minutes says it's catching up and holds an Accept.
// - Only the owner's OS's own key reaches the copy's sync routes, and it's no agent key there; her family sign-in on the owner's
//   OS keeps working beside it.
// The calendars are the fake helper (test/fixtures/fake-gcal.py); Hermes is a fake server that plays Otto.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { addDays, dayOf } from "../src/lib/family.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example", WORK = "work@test.example";
const OTTO_KEY = "otto-hermes-key-" + "o".repeat(20);
const KIRA = "kira-family-token-" + "f".repeat(24);
const SYNC_KEY = "bruceos-family-key-" + "s".repeat(24);
const ALIX_KEY = "alix-agent-key-" + "a".repeat(24);
// what's on the Bruce Works calendar, and Otto's planning chat: none of it may reach Kira's OS
const WORK_WORDS = /Client call|Team sync|Suite 400|zoom\.us|calendar\/event\?eid=(client|sync|mirror1)|All set\. Bruce has a client call/;
let bruceBox: Box, copyBox: Box, bruceOs: ChildProcess, copy: ChildProcess | null, hermes: Server, state: string;
const asked: string[] = [];

const D = addDays(dayOf(Date.now(), TZ), 10);
const at = (day: string, h: number, mi = 0) => { const [y, m, d] = day.split("-").map(Number); return zoned(y, m, d, h, mi, TZ).toISOString(); };
const g = (id: string, summary: string, s: string, e: string, more: Record<string, unknown> = {}) => ({
  id, summary, status: "confirmed", htmlLink: `https://www.google.com/calendar/event?eid=${id}`,
  start: s.length === 10 ? { date: s } : { dateTime: s }, end: e.length === 10 ? { date: e } : { dateTime: e }, ...more,
});
const readState = () => JSON.parse(readFileSync(state, "utf8"));
const writeState = (fn: (s: any) => void) => { const s = readState(); fn(s); writeFileSync(state, JSON.stringify(s)); };
const readJson = (req: IncomingMessage) => new Promise<any>((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { ok(JSON.parse(b)); } catch { ok({}); } }); });
const until = async (what: () => Promise<boolean>, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await what()) return; await new Promise((r) => setTimeout(r, 150)); } throw new Error("timed out waiting"); };

async function as(base: string, token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(base + path, {
    method, redirect: "manual",
    headers: { ...(token ? { cookie: `bwos=${encodeURIComponent(token)}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
}
const bruce = (m: string, p: string, b?: unknown) => as(bruceBox.base, TOKEN, m, p, b);
const kiraSignin = (m: string, p: string, b?: unknown) => as(bruceBox.base, KIRA, m, p, b);
const otto = (m: string, p: string, b?: unknown) => as(bruceBox.base, null, m, p, b, { authorization: `Bearer ${AGENT_KEY}` });
/** Kira on her own OS: she's its owner (the helpers' token signs in to both sandboxes). */
const kira = (m: string, p: string, b?: unknown) => as(copyBox.base, TOKEN, m, p, b);
const monthPath = `/os/api/family/month?from=${addDays(D, -14)}&to=${addDays(D, 30)}`;
const sync = async () => {
  const r = await bruce("POST", "/os/api/family/sync");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.results[0];
};
const idea = async (title: string, day: string, h = 9) => {
  const r = await otto("POST", "/os/api/agent/family/ideas", { kind: "family", title, start: at(day, h), end: at(day, h + 3), where: "Balboa Park", price: "Free" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
const bruceIdea = async (id: string) => (await bruce("GET", monthPath)).data.ideas.find((i: any) => i.id === id);
const hers = async () => (await kira("GET", monthPath)).data;
const notes = async () => JSON.stringify((await bruce("GET", "/os/api/notify?limit=50")).data.items.map((n: any) => [n.title, n.body]));
const copyFile = (f: string) => join(copyBox.dir, "data", f);
/** Write straight into the copy's own list of answers, the way someone with the run of Kira's VM could. */
function forge(change: Record<string, unknown>) {
  const log = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8"));
  const c = { id: Math.random().toString(16).slice(2, 14).padEnd(12, "0"), at: new Date().toISOString(), ...change, seq: log.seq + 1 };
  writeFileSync(copyFile("family-copy.json"), JSON.stringify({ seq: c.seq, changes: [...log.changes, c] }));
  return c;
}

before(async () => {
  bruceBox = await sandbox();
  copyBox = await sandbox();
  state = join(bruceBox.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: {
    [FAM]: [
      g("swim", "Swim lesson", at(D, 16), at(D, 17), { location: "YMCA", description: "Bring goggles" }),
      // Mira's Zoom sync's copy of the Team sync below (shown once, as the work meeting, while both calendars read)
      g("mirror1", "Zoom — Team sync", at(addDays(D, 1), 14), at(addDays(D, 1), 15), { location: "Suite 400", description: "Join: https://zoom.us/j/999", extendedProperties: { private: { bruceWorksZoomSource: "x" } } }),
    ],
    [WORK]: [
      g("sync", "Team sync", at(addDays(D, 1), 14), at(addDays(D, 1), 15), { location: "Suite 400" }),
      g("client", "Client call", at(D, 12), at(D, 13), { location: "Suite 400" }),
    ],
  } }));
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    const b = await readJson(req);
    if (req.method === "POST" && /^\/p\/otto\/api\/sessions/.test(req.url ?? "")) return res.end(JSON.stringify({ session: { id: `otto-s${asked.length}` } }));
    if (req.method === "POST" && req.url === "/p/otto/v1/chat/completions") {
      asked.push(String(b.messages?.[0]?.content ?? ""));
      return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "All set. Bruce has a client call the day after." } }] }));
    }
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  // Kira OS: her names and her agent, and Family as a copy of the owner's (no calendar of its own)
  configure(copyBox, (c) => {
    c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] };
    c.family = { replica: true };
  });
  copy = await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_AGENT_KEYS: `alix:${ALIX_KEY}`, BWOS_FAMILY_SYNC_KEY: SYNC_KEY });
  // The owner's OS: the calendars, Otto, Kira's family sign-in as it is today, and her copy with its key
  configure(bruceBox, (c) => {
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] };
    c.family = { calendar: FAM, work: WORK, bufferMinutes: 60, remotes: { kira: copyBox.base } };
  });
  // an outing that's over (the owner accepted it three days ago), for How was it?
  const past = addDays(dayOf(Date.now(), TZ), -3);
  mkdirSync(join(bruceBox.dir, "data"), { recursive: true });
  writeFileSync(join(bruceBox.dir, "data", "family.json"), JSON.stringify({ comingUp: [], wishes: [], ideas: [{
    id: "0a0a0a0a0a", kind: "family", title: "Goat farm", start: at(past, 9), end: at(past, 12), where: "", price: "", total: "", drive: "", weather: "", why: [], tags: [], links: [], note: "",
    by: "otto", at: new Date().toISOString(), status: "accepted", answer: { by: "owner", role: "owner", at: new Date().toISOString() }, hold: null, plan: null, agent: null,
  }] }), { mode: 0o600 });
  // the passes run when a test says so (Sync now), not on their own, so what each one takes is known
  bruceOs = await start(bruceBox, BRUCE_ENV());
});
const BRUCE_ENV = (more: Record<string, string> = {}) => ({
  BWOS_USERS: `kira:family:${KIRA}`, BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
  BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, HERMES_KEY_OTTO: OTTO_KEY, ...more,
});
after(async () => { await stop(bruceOs); if (copy) await stop(copy); hermes?.close(); });

test("before the first send, Kira OS has Family as a copy: it says the month hasn't come over, holds an Accept, and has nothing for agents", async () => {
  const shell = JSON.parse(String((await kira("GET", "/")).data).match(/window\.__BWOS_INSTANCE__=(\{.*?\});/)![1]);
  assert.equal(shell.familyCopy, true, "the page knows it's a copy");
  assert.ok(!shell.absent.includes("family") && shell.features.family, "Family is on, with no calendar here");
  const m = await hers();
  assert.deepEqual([m.events, m.ideas, m.wishes, m.copy.at, m.copy.stale], [[], [], [], null, true]);
  const r = await kira("POST", "/os/api/family/ideas/0123456789/accept");
  assert.equal(r.status, 409);
  assert.match(r.data.error, /hasn't come over yet/);
  // Alix (her agent) files nothing here, and the catalog doesn't offer it
  const alix = (m2: string, p: string, b?: unknown) => as(copyBox.base, null, m2, p, b, { authorization: `Bearer ${ALIX_KEY}` });
  assert.equal((await alix("GET", "/os/api/agent/family")).status, 409);
  assert.equal((await alix("POST", "/os/api/agent/family/ideas", { title: "x" })).status, 409);
  const cat = (await alix("GET", "/os/api/agent/actions")).data.actions.map((a: any) => a.name);
  // notes (AGENTS.md §6t) need family.noteAgent on her OS and the owner's OS's say-so: none here (test/family-notes.test.ts)
  assert.ok(cat.length > 10 && !cat.some((n: string) => n.startsWith("family.")), "no family actions for Alix");
  // The owner's OS is as it was: the calendars are his
  assert.equal((await bruce("GET", "/os/api/features")).data.absent?.includes?.("family") ?? false, false);
});

test("a sync sends the month as her family sign-in sees it: work meetings busy only, no planning chat, never Finance, none of it on her disk", async () => {
  const i1 = await idea("Zoo morning", addDays(D, 2));
  const done = await idea("Tide pools", addDays(D, 3));
  assert.equal((await bruce("POST", `/os/api/family/ideas/${done.id}/accept`)).status, 200);
  await until(async () => !!(await bruceIdea(done.id))?.agent?.reply, 10_000);
  const r = await sync();
  assert.deepEqual([r.ok, r.sent, r.error], [true, true, null]);

  const signin = (await kiraSignin("GET", monthPath)).data, m = await hers();
  assert.deepEqual(m.events.map((e: any) => e.id).sort(), signin.events.map((e: any) => e.id).sort(), "the same events as her family sign-in");
  assert.deepEqual(m.ideas.map((i: any) => [i.id, i.status]).sort(), signin.ideas.map((i: any) => [i.id, i.status]).sort(), "the same ideas");
  for (const e of m.events.filter((e: any) => e.cal === "work")) assert.deepEqual([e.title, e.location, e.notes, e.link], ["Busy", null, null, null]);
  assert.deepEqual([m.events.find((e: any) => e.id === "swim").location, m.agent.name], ["YMCA", "Otto"]);
  assert.equal(m.ideas.find((i: any) => i.id === done.id).agent.reply, null, "no planning chat");
  assert.ok(m.ideas.some((i: any) => i.id === i1.id && i.status === "idea"));
  assert.deepEqual([m.copy.person, m.copy.owner, m.copy.stale, m.copy.pending], ["kira", "Bruce", false, []]);
  assert.doesNotMatch(JSON.stringify(m), WORK_WORDS);

  const disk = readFileSync(copyFile("family-feed.json"), "utf8");
  assert.equal(statSync(copyFile("family-feed.json")).mode & 0o777, 0o600);
  assert.doesNotMatch(disk, WORK_WORDS, "nothing of Bruce Works on her VM's disk");
  const feed = JSON.parse(disk);
  assert.deepEqual(Object.keys(feed).sort(), ["at", "cursor", "from", "month", "owner", "person", "results", "to", "v"], "the month and nothing else");
  assert.deepEqual(Object.keys(feed.month).sort(), ["agent", "bufferMinutes", "comingUp", "errors", "events", "ideas", "notes", "notesOn", "tz", "wishes"]);
  assert.doesNotMatch(disk, /finance|invoice|balance/i, "never Finance");
});

test("Kira accepts on her own OS: on its way, then Bruce's OS checks it again and it's hers: the hold, Otto told it was her, Bruce notified", async () => {
  const i = await idea("Pumpkin patch morning", addDays(D, 4));
  await sync();
  const r = await kira("POST", `/os/api/family/ideas/${i.id}/accept`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.pending, true);
  assert.deepEqual((await hers()).copy.pending.map((c: any) => [c.kind, c.idea]), [["accept", i.id]], "on its way");
  assert.equal((await kira("POST", `/os/api/family/ideas/${i.id}/accept`)).status, 409, "sent once");
  assert.equal((await bruceIdea(i.id)).status, "idea", "nothing on Bruce's OS until it's pulled");

  const s = await sync();
  assert.deepEqual([s.ok, s.pulled, s.refused], [true, 1, 0]);
  const b = await bruceIdea(i.id);
  assert.deepEqual([b.status, b.answer.by, b.answer.role], ["accepted", "kira", "family"]);
  const hold = readState().calendars[FAM].find((e: any) => e.extendedProperties?.private?.bwosIdea === i.id);
  assert.equal(hold?.summary, "Bruce and family outing", "the same hold as her sign-in's Accept");
  await until(async () => asked.some((t) => t.includes(`Idea ${i.id}`)));
  assert.match(asked.find((t) => t.includes(`Idea ${i.id}`))!, /Kira pressed Accept on this idea/);
  assert.match(await notes(), /Kira accepted Pumpkin patch morning/);
  const m = await hers();
  assert.deepEqual([m.ideas.find((x: any) => x.id === i.id).status, m.copy.pending], ["accepted", []], "and back on her OS, accepted");
});

test("an Accept that no longer fits is refused on Bruce's OS, nothing goes on the calendar, and her OS says why", async () => {
  const i = await idea("Museum morning", addDays(D, 5));
  await sync();
  writeState((s) => { s.calendars[FAM].push(g("dentist", "Dentist", at(addDays(D, 5), 10), at(addDays(D, 5), 11))); });
  assert.equal((await kira("POST", `/os/api/family/ideas/${i.id}/accept`)).status, 200, "her copy hasn't heard yet");
  const s = await sync();
  assert.deepEqual([s.ok, s.pulled, s.refused], [true, 0, 1]);
  assert.equal((await bruceIdea(i.id)).status, "idea");
  assert.ok(!readState().calendars[FAM].some((e: any) => e.extendedProperties?.private?.bwosIdea === i.id), "no hold");
  const m = await hers();
  assert.deepEqual(m.copy.pending, []);
  const no = m.copy.refused.find((x: any) => x.idea === i.id);
  assert.equal(no.kind, "accept");
  assert.match(no.why, /isn't free any more\. Dentist/);
  assert.ok(m.ideas.find((x: any) => x.id === i.id).blocked?.length, "and the idea shows as no longer fitting");
});

test("Not this one and why, bringing back only her own, How was it?, and the want-to-do list come back as hers", async () => {
  const i = await idea("Farmers market", addDays(D, 6));
  const theirs = await idea("Car show", addDays(D, 7));
  assert.equal((await bruce("POST", `/os/api/family/ideas/${theirs.id}/pass`, {})).status, 200, "Bruce passes on one himself");
  await sync();

  assert.equal((await kira("POST", `/os/api/family/ideas/${i.id}/pass`, { reason: "crowded" })).status, 200);
  assert.equal((await kira("POST", `/os/api/family/ideas/${i.id}/pass`, { reason: "crowded" })).status, 409, "sent once");
  const back = await kira("POST", `/os/api/family/ideas/${theirs.id}/pass`, { back: true });
  assert.equal(back.status, 403, "Bruce's no stays his");
  assert.match(back.data.error, /Bruce passed on that one\. Ask Bruce to bring it back/);
  assert.equal((await kira("POST", "/os/api/family/ideas/0a0a0a0a0a/feedback", { rating: "loved", note: "The goats!" })).status, 200);
  const w = await kira("POST", "/os/api/family/wishes", { title: "Pumpkin carving", home: true, by: addDays(D, 12), note: "4 to 5 hours" });
  assert.equal(w.status, 200, JSON.stringify(w.data));
  assert.equal((await kira("POST", "/os/api/family/wishes", { title: "pumpkin carving" })).status, 409, "already on its way");
  assert.equal((await hers()).copy.pending.length, 3);
  await sync();

  const p = await bruceIdea(i.id);
  assert.deepEqual([p.status, p.answer.by, p.answer.role, p.answer.reason], ["passed", "kira", "family", "crowded"]);
  const fb = (await bruceIdea("0a0a0a0a0a")).feedback;
  assert.deepEqual([fb.rating, fb.note, fb.by, fb.role], ["loved", "The goats!", "kira", "family"]);
  const wish = (await bruce("GET", monthPath)).data.wishes.find((x: any) => x.title === "Pumpkin carving");
  assert.deepEqual([wish.where, wish.by, wish.added.by, wish.added.role], ["Home", addDays(D, 12), "kira", "family"]);
  await until(async () => asked.some((t) => t.includes(`Wish ${wish.id}: Pumpkin carving`)));
  const n = await notes();
  assert.match(n, /Kira passed on Farmers market.*Why: crowded/);
  assert.match(n, /Kira loved Goat farm/);

  // her own pass comes back from her OS; her own want-to-do line comes off; the owner's doesn't
  assert.equal((await kira("POST", `/os/api/family/ideas/${i.id}/pass`, { back: true })).status, 200);
  assert.equal((await kira("POST", `/os/api/family/wishes/${wish.id}/drop`)).status, 200);
  const his = await bruce("POST", "/os/api/family/wishes", { title: "Beach day" });
  assert.equal(his.status, 200);
  await sync();
  assert.equal((await bruceIdea(i.id)).status, "idea");
  assert.ok(!(await bruce("GET", monthPath)).data.wishes.some((x: any) => x.id === wish.id), "off the list");
  const drop = await kira("POST", `/os/api/family/wishes/${his.data.id}/drop`);
  assert.equal(drop.status, 403);
  assert.match(drop.data.error, /Bruce added that one/);
  assert.deepEqual((await hers()).copy.pending, []);
});

test("nothing from her VM is trusted as-is: it's hers whatever it claims, a late Accept is refused, nothing is taken twice", async () => {
  const a = await idea("Aquarium", addDays(D, 8));
  const b = await idea("Botanic garden", addDays(D, 9));
  const passedByBruce = (await bruce("GET", monthPath)).data.ideas.find((x: any) => x.title === "Car show");
  const bruceWish = (await bruce("GET", monthPath)).data.wishes.find((x: any) => x.title === "Beach day");
  await sync();
  forge({ kind: "accept", idea: a.id, at: new Date(Date.now() - 2 * 3_600_000).toISOString() }); // waited two hours
  const claimed = forge({ kind: "pass", idea: b.id, by: "bruce", role: "owner", answer: { by: "bruce", role: "owner" } });
  forge({ kind: "back", idea: passedByBruce.id });
  forge({ kind: "drop", wish: bruceWish.id });
  forge({ kind: "cancel", idea: b.id });
  forge({ kind: "accept", idea: "fffffffff0" });
  forge({ kind: "pass", idea: a.id, at: new Date(Date.now() - 4 * 86_400_000).toISOString() }); // four days old: put back from a backup
  const s = await sync();
  assert.deepEqual([s.pulled, s.refused], [1, 6]);
  assert.equal((await bruceIdea(a.id)).status, "idea", "the late Accept and the old pass didn't go through");
  assert.deepEqual([(await bruceIdea(b.id)).answer.by, (await bruceIdea(b.id)).answer.role], ["kira", "family"], "whatever it claimed, it's hers");
  assert.equal((await bruceIdea(passedByBruce.id)).status, "passed", "Bruce's no stays his");
  assert.ok((await bruce("GET", monthPath)).data.wishes.some((x: any) => x.id === bruceWish.id), "Bruce's line stays");
  const why = (await hers()).copy.refused.map((r: any) => r.why).join(" | ");
  assert.match(why, /took too long to reach Bruce's OS/);
  assert.match(why, /That isn't an answer/);
  assert.match(why, /No such idea/);
  // nothing twice: again, and from a copy set up again with an answer already taken
  assert.deepEqual([(await sync()).pulled, (await sync()).refused], [0, 0]);
  writeFileSync(copyFile("family-copy.json"), JSON.stringify({ seq: 1, changes: [{ ...claimed, seq: 1 }] }));
  const again = await sync();
  assert.deepEqual([again.ok, again.pulled, again.refused], [true, 0, 0]);
  writeFileSync(copyFile("family-copy.json"), JSON.stringify({ seq: 1, changes: [] }));
});

test("a copy that hasn't heard from Bruce's OS for 15 minutes is catching up: Accept waits, Not this one still goes", async () => {
  const i = await idea("Sunset walk", addDays(D, 11), 15);
  await sync();
  const feed = JSON.parse(readFileSync(copyFile("family-feed.json"), "utf8"));
  writeFileSync(copyFile("family-feed.json"), JSON.stringify({ ...feed, at: new Date(Date.now() - 16 * 60_000).toISOString() }));
  assert.equal((await hers()).copy.stale, true);
  const r = await kira("POST", `/os/api/family/ideas/${i.id}/accept`);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /catching up with Bruce's OS/);
  assert.equal((await kira("POST", `/os/api/family/ideas/${i.id}/pass`, {})).status, 200, "a pass still goes");
  await sync();
  const m = await hers();
  assert.deepEqual([m.copy.stale, m.ideas.find((x: any) => x.id === i.id).status], [false, "passed"], "back in step, and the pass went");
});

test("a change on Bruce's OS reaches her copy a moment later, with no Sync now", async () => {
  await stop(bruceOs);
  bruceOs = await start(bruceBox, BRUCE_ENV({ BWOS_FAMILY_SYNC_SOON_MS: "200" }));
  const i = await idea("Kite day", addDays(D, 13));
  await until(async () => (await hers()).ideas.some((x: any) => x.id === i.id), 10_000);
});

test("the Bruce Works calendar can't be read: the Zoom copy goes to her OS as busy only, at its time, and nothing of it reaches her disk", async () => {
  // the sync reads the calendars as the last minute's read had them; an event the owner adds here makes it read them again
  const add = async (title: string, h: number) => assert.equal((await bruce("POST", "/os/api/family/events", { title, start: at(addDays(D, 25), h), end: at(addDays(D, 25), h + 1) })).status, 200);
  await add("Dentist", 8);
  writeState((s) => { s.fail = { [WORK]: "Forbidden" }; });
  try {
    const r = await sync();
    assert.deepEqual([r.ok, r.sent], [true, true]);
    const m = await hers();
    assert.match(m.errors.join(" "), /Bruce Works calendar couldn't be read/);
    const e = m.events.find((x: any) => x.id === "mirror1");
    assert.ok(e, "the time still shows on her copy, so nobody books over it");
    assert.deepEqual([e.cal, e.title, e.location, e.notes, e.link, e.busy], ["work", "Busy", null, null, null, true]);
    assert.doesNotMatch(JSON.stringify(m), WORK_WORDS);
    assert.doesNotMatch(readFileSync(copyFile("family-feed.json"), "utf8"), WORK_WORDS, "nothing of the copied meeting on her VM's disk");
  } finally { writeState((s) => { delete s.fail; }); }
  await add("Haircut", 10);
  assert.equal((await sync()).ok, true, "and back in step once it reads again");
  assert.ok(!(await hers()).events.some((x: any) => x.id === "mirror1"), "the copy is shown once, as the work meeting, again");
});

test("only Bruce's OS's key reaches the copy's sync routes; her copy has no owner controls; her sign-in on Bruce's OS still works", async () => {
  const feed = { v: 1, at: new Date().toISOString(), person: "kira", owner: "Bruce", from: D, to: addDays(D, 1), cursor: 0, results: [], month: { tz: TZ, bufferMinutes: 60, agent: { profile: "otto", name: "Otto" }, events: [], ideas: [], comingUp: [], wishes: [], errors: [] } };
  for (const [who, token, headers] of [["no key", null, {}], ["Alix's agent key", null, { authorization: `Bearer ${ALIX_KEY}` }], ["Kira's own sign-in", TOKEN, {}], ["a wrong key", null, { authorization: `Bearer ${SYNC_KEY.replace(/s$/, "t")}` }]] as const) {
    assert.equal((await as(copyBox.base, token, "GET", "/os/api/family-sync/changes", undefined, headers)).status, 403, who);
    assert.equal((await as(copyBox.base, token, "POST", "/os/api/family-sync/feed", feed, headers)).status, 403, who);
  }
  const key = { authorization: `Bearer ${SYNC_KEY}` };
  assert.equal((await as(copyBox.base, null, "POST", "/os/api/family-sync/feed", { v: 2 }, key)).status, 400, "a wrong shape is refused");
  assert.equal((await as(copyBox.base, null, "GET", "/os/api/agent/jot", undefined, key)).status, 403, "the sync key is no agent key there");
  assert.equal((await as(bruceBox.base, null, "GET", "/os/api/family-sync/changes", undefined, key)).status, 403, "Bruce's OS isn't a copy");
  for (const [m, p] of [["POST", "/os/api/family/events"], ["PATCH", "/os/api/family/events/swim"], ["POST", "/os/api/family/ideas/0a0a0a0a0a/cancel"], ["POST", "/os/api/family/ideas/0a0a0a0a0a/move"], ["POST", "/os/api/family/ideas/0a0a0a0a0a/ask"]] as const) {
    const r = await kira(m, p, {});
    assert.equal(r.status, 409, `${m} ${p}`);
    assert.match(r.data.error, /copy of Bruce's Family month\. Only Bruce can do that/);
  }

  // The owner sees how her copy is doing; his agents and her family sign-in don't
  const c = (await bruce("GET", "/os/api/family/copies")).data.copies;
  assert.deepEqual([c[0].person, c[0].lastError], ["kira", null]);
  assert.ok(c[0].lastOk);
  assert.equal((await otto("GET", "/os/api/family/copies")).status, 403);
  assert.equal((await kiraSignin("GET", "/os/api/family/copies")).status, 403);
  assert.equal((await kiraSignin("GET", monthPath)).status, 200, "her family sign-in on Bruce's OS is as it was");
  await stop(copy!);
  copy = null;
  const down = await sync();
  assert.equal(down.ok, false);
  assert.match(down.error, /kira's copy didn't answer/);
  assert.match((await bruce("GET", "/os/api/family/copies")).data.copies[0].lastError, /didn't answer/);
});
