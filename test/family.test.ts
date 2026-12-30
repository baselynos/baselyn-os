// Family (server/family.ts, src/lib/family.ts): the month from both calendars, the no-overlap rule for the agent's ideas
// (with the buffer) and for the owner's own events (flagged, then "add anyway"), Accept → hold + planning turn → plan,
// Undo, pass (and why), move, How was it? once an accepted outing is over, and failing closed when a calendar can't be
// read. The calendars are a fake helper (test/fixtures/fake-gcal.py) keeping Google-shaped events in a JSON file; Hermes
// is a fake server that plays Otto. Kira's family sign-in (BWOS_USERS) answers beside the owner in the How was it? test.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, client, configure, AGENT_KEY, type Box } from "./helpers.ts";
import { addDays, busyOf, clock, dayOf, daysOf, freeDays, holdText, nameWords, onCalendar, onDay, overlaps, peopleWords, when, type CalEvent, type Idea } from "../src/lib/family.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example", WORK = "work@test.example";
const OTTO_KEY = "otto-hermes-key-" + "o".repeat(20);
const KIRA = "kira-family-token-" + "f".repeat(24);
let box: Box, srv: ChildProcess, hermes: Server, api: ReturnType<typeof client>, state: string;
const asked: { url: string; text: string }[] = [];

// a day ten days out, and instants on it in the owner's zone
const D = addDays(dayOf(Date.now(), TZ), 10);
const at = (day: string, h: number, mi = 0) => { const [y, m, d] = day.split("-").map(Number); return zoned(y, m, d, h, mi, TZ).toISOString(); };
const g = (id: string, summary: string, s: string, e: string, more: Record<string, unknown> = {}) => ({
  id, summary, status: "confirmed", htmlLink: `https://www.google.com/calendar/event?eid=${id}`,
  start: s.length === 10 ? { date: s } : { dateTime: s }, end: e.length === 10 ? { date: e } : { dateTime: e }, ...more,
});
const readState = () => JSON.parse(readFileSync(state, "utf8"));
const writeState = (fn: (s: any) => void) => { const s = readState(); fn(s); writeFileSync(state, JSON.stringify(s)); };
const agent = (method: string, path: string, body?: unknown) => api.raw(method, path, body, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" });
const kira = (method: string, path: string, body?: unknown) => api.raw(method, path, body, { cookie: `bwos=${KIRA}` });
const month = async (fresh = true) => (await api.get(`/os/api/family/month?from=${addDays(D, -3)}&to=${addDays(D, 30)}${fresh ? "&fresh=1" : ""}`)).data;
const readJson = (req: IncomingMessage) => new Promise<any>((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { ok(JSON.parse(b)); } catch { ok({}); } }); });
const until = async (what: () => Promise<boolean>, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await what()) return; await new Promise((r) => setTimeout(r, 150)); } throw new Error("timed out waiting"); };

before(async () => {
  box = await sandbox();
  state = join(box.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: {
    [FAM]: [
      g("swim", "Swim lesson", at(D, 16), at(D, 17)),
      g("mirror1", "Zoom — Team sync", at(addDays(D, 1), 14), at(addDays(D, 1), 15), { extendedProperties: { private: { bruceWorksZoomSource: "x" } } }),
      g("twice", "Planning call", at(addDays(D, 4), 9), at(addDays(D, 4), 10)), // entered on both calendars by hand
      g("note", "Note to self", at(D, 9), at(D, 9, 15), { transparency: "transparent" }),
      g("drill", "Drill weekend", addDays(D, 2), addDays(D, 4)),
      g("old", "Cancelled thing", at(D, 8), at(D, 9), { status: "cancelled" }),
    ],
    [WORK]: [
      g("sync", "Team sync", at(addDays(D, 1), 14), at(addDays(D, 1), 15)),
      g("client", "Client call", at(D, 12), at(D, 13)),
      g("twice-w", "Planning call", at(addDays(D, 4), 9), at(addDays(D, 4), 10)),
      g("declined", "Optional webinar", at(addDays(D, 6), 10), at(addDays(D, 6), 11), { attendees: [{ email: "me@x", self: true, responseStatus: "declined" }] }),
    ],
  } }));
  // Otto, through the Hermes API: on a planning message he records a plan through the agent API, then answers
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    const b = await readJson(req);
    if (req.method === "POST" && req.url === "/p/otto/api/sessions") return res.end(JSON.stringify({ session: { id: "otto-s1" } }));
    if (req.method === "POST" && req.url === "/p/otto/v1/chat/completions") {
      const text = String(b.messages?.[0]?.content ?? "");
      asked.push({ url: req.url!, text });
      const id = text.match(/^Idea ([a-f0-9]{10})/m)?.[1];
      if (id && !text.includes("No plan please")) {
        await agent("POST", `/os/api/agent/family/ideas/${id}/plan`, { steps: ["Leave by 10:00 AM", "Park in the north lot"], links: [{ label: "Map", url: "https://example.com/map" }], checkout: { label: "Pay for tickets", url: "https://example.com/pay" }, note: "Pay by Friday." });
      }
      return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "All set. Leave at 10." } }] }));
    }
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  configure(box, (c) => {
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] };
    c.family = { calendar: FAM, work: WORK, bufferMinutes: 60, notes: "Test household." };
  });
  srv = await start(box, { BWOS_USERS: `kira:family:${KIRA}`, BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, HERMES_KEY_OTTO: OTTO_KEY });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); hermes?.close(); });

test("the rule, by itself: busy blocks, Free doesn't, the buffer counts, all-day spans the day", () => {
  const ev = (o: Partial<CalEvent>): CalEvent => ({ id: "x", cal: "family", title: "t", start: at(D, 10), end: at(D, 11), allDay: false, busy: true, location: null, notes: null, link: null, recurring: false, ours: null, mirror: false, ...o });
  const busy = busyOf([ev({ id: "a" }), ev({ id: "free", busy: false }), ev({ id: "day", allDay: true, start: addDays(D, 2), end: addDays(D, 3) })], TZ);
  assert.deepEqual(busy.map((b) => b.id), ["a", "day"], "a Free event never blocks");
  assert.equal(overlaps(Date.parse(at(D, 11, 30)), Date.parse(at(D, 12)), busy).length, 0, "back to back with a gap: fine without a buffer");
  assert.equal(overlaps(Date.parse(at(D, 11, 30)), Date.parse(at(D, 12)), busy, 60).length, 1, "but not with an hour's buffer");
  assert.equal(overlaps(Date.parse(at(addDays(D, 2), 18)), Date.parse(at(addDays(D, 2), 19)), busy).length, 1, "an all-day event covers its whole day");
  assert.deepEqual(daysOf(ev({ allDay: true, start: D, end: addDays(D, 3) }), TZ), [D, addDays(D, 1), addDays(D, 2)], "the end day is the day after the last");
  assert.deepEqual(daysOf(ev({ start: at(D, 22), end: at(addDays(D, 1), 0) }), TZ), [D], "ending at midnight isn't on the next day");
  assert.equal(clock(at(D, 14), TZ), "2 PM"); assert.equal(clock(at(D, 9, 30), TZ), "9:30 AM");
  assert.equal(when(ev({ start: at(D, 14), end: at(D, 15) }), TZ), "2–3 PM"); assert.equal(when(ev({ start: at(D, 11), end: at(D, 13, 30) }), TZ), "11 AM – 1:30 PM");
  const idea = { start: at(D, 10), end: at(D, 13) };
  assert.ok(!freeDays(idea, busy, D, TZ, 60, 6, 5).includes(D), "the busy day isn't offered");
  assert.ok(!freeDays(idea, busy, D, TZ, 60, 6, 5).includes(addDays(D, 2)), "nor the all-day one");
  assert.deepEqual(onDay(idea, addDays(D, 1), TZ), { start: at(addDays(D, 1), 10), end: at(addDays(D, 1), 13) }, "moving keeps the clock times");
  assert.equal(holdText("family", at(D, 10), TZ, "Bruce").title, "Bruce and family outing");
  assert.equal(holdText("date", at(D, 18), TZ, "Bruce").title, "Date night");
  for (const k of ["family", "date"] as const) assert.doesNotMatch(JSON.stringify(holdText(k, at(D, 10), TZ, "Bruce")), /otto|bot|\bai\b|automat|budget|approv/i, "a hold reads as personal");
});

test("the month: both calendars, a Zoom copy and a meeting entered twice show once, Free and cancelled handled", async () => {
  const m = await month();
  assert.equal(m.tz, TZ);
  assert.deepEqual(m.agent, { profile: "otto", name: "Otto" });
  const ids = m.events.map((e: any) => e.id).sort();
  assert.deepEqual(ids, ["client", "declined", "drill", "note", "swim", "sync", "twice-w"], "mirror1 and twice are the work meetings; cancelled is gone");
  const by = Object.fromEntries(m.events.map((e: any) => [e.id, e]));
  assert.equal(by.sync.cal, "work"); assert.equal(by.drill.allDay, true); assert.equal(by.note.busy, false); assert.equal(by.declined.busy, false, "declined: not busy");
  assert.equal(by.client.notes, null, "work events carry no description");
  const forbidden = await api.raw("GET", `/os/api/family/month?from=${D}&to=${addDays(D, 7)}`, undefined, { authorization: `Bearer ${AGENT_KEY}` });
  assert.equal(forbidden.status, 403, "owner routes refuse an agent key");
  assert.equal((await api.get(`/os/api/family/month?from=${D}&to=${addDays(D, 90)}`)).status, 400, "up to 62 days");
});

test("the agent's ideas: refused when they'd overlap anything (with the buffer), filed when clear, never twice", async () => {
  const near = await agent("POST", "/os/api/agent/family/ideas", { title: "Lunch out", start: at(D, 13, 30), end: at(D, 15) });
  assert.equal(near.status, 409, "the client call ends at 1 PM: 30 minutes isn't the hour's buffer");
  assert.match(near.data.clashes.join(" "), /Client call/);
  assert.equal((await agent("POST", "/os/api/agent/family/ideas", { title: "Park", start: at(addDays(D, 3), 10), end: at(addDays(D, 3), 12) })).status, 409, "the all-day drill blocks its day");
  assert.equal((await agent("POST", "/os/api/agent/family/ideas", { title: "Park", start: `${D}T10:00`, end: `${D}T12:00` })).status, 400, "times need their offset");
  const ok = await agent("POST", "/os/api/agent/family/ideas", { kind: "family", title: "Pumpkin patch morning", start: at(addDays(D, 5), 9, 15), end: at(addDays(D, 5), 13),
    price: "Free", total: "$35", drive: "35 min", weather: "72°", why: ["Flat walking"], tags: ["free", "toddler"], links: [{ label: "Hours", url: "https://example.com/farm" }, { label: "bad", url: "javascript:alert(1)" }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.match(ok.data.id, /^[a-f0-9]{10}$/); assert.equal(ok.data.status, "idea"); assert.equal(ok.data.links.length, 1, "only http(s) links are kept");
  const again = await agent("POST", "/os/api/agent/family/ideas", { title: "pumpkin patch morning", start: at(addDays(D, 5), 9, 15), end: at(addDays(D, 5), 13) });
  assert.equal(again.data.duplicate, true); assert.equal(again.data.id, ok.data.id);
  const list = await agent("GET", "/os/api/agent/family");
  assert.equal(list.status, 200); assert.ok(list.data.ideas.some((i: any) => i.id === ok.data.id)); assert.match(list.data.rules, /60 minutes/);
  const cat = (await agent("GET", "/os/api/agent/actions")).data.actions.map((a: any) => a.name);
  for (const n of ["family.list", "family.idea", "family.plan", "family.comingup"]) assert.ok(cat.includes(n), `${n} is in the catalog`);
  const cu = await agent("POST", "/os/api/agent/family/coming-up", { title: "Free museum day", from: addDays(D, 2), price: "Free" });
  assert.equal(cu.status, 200); assert.equal(cu.data.to, addDays(D, 2));
  assert.ok((await month()).comingUp.some((c: any) => c.id === cu.data.id));
});

test("the owner's own events: an overlap is flagged first, then added anyway; a Zoom copy can't be edited here", async () => {
  const n = readState().calendars[FAM].length;
  const r = await api.post("/os/api/family/events", { title: "Dentist", start: at(D, 16, 30), end: at(D, 17, 30) });
  assert.equal(r.status, 409); assert.equal(r.data.needsForce, true); assert.match(r.data.clashes[0], /Swim lesson/);
  assert.equal(readState().calendars[FAM].length, n, "nothing was written");
  const forced = await api.post("/os/api/family/events", { title: "Dentist", start: at(D, 16, 30), end: at(D, 17, 30), force: true });
  assert.equal(forced.status, 200, JSON.stringify(forced.data));
  const made = readState().calendars[FAM].find((e: any) => e.summary === "Dentist");
  assert.equal(made.extendedProperties.private.bwosAdded, "1");
  assert.equal(forced.data.event.ours, "added");
  const free = await api.post("/os/api/family/events", { title: "Library story time", allDay: false, start: at(addDays(D, 6), 10), end: at(addDays(D, 6), 11) });
  assert.equal(free.status, 200, "a declined meeting doesn't block");
  const edit = await api.patch(`/os/api/family/events/${made.id}`, { start: at(addDays(D, 1), 14, 30), end: at(addDays(D, 1), 15, 30) });
  assert.equal(edit.status, 409, "moving into the team sync is flagged too");
  assert.equal((await api.patch(`/os/api/family/events/${made.id}`, { title: "Dentist (kid)" })).status, 200, "a rename that doesn't move it isn't flagged again");
  assert.equal(readState().calendars[FAM].find((e: any) => e.id === made.id).summary, "Dentist (kid)");
  assert.equal((await api.patch("/os/api/family/events/mirror1", { title: "x" })).status, 409, "a Zoom copy belongs to the Bruce Works calendar");
  assert.equal((await api.post("/os/api/family/events", { title: "", allDay: true, date: D })).status, 400);
  const day = await api.post("/os/api/family/events", { title: "Grandma's birthday", allDay: true, date: addDays(D, 8) });
  assert.equal(day.status, 200); assert.equal(day.data.event.allDay, true); assert.equal(day.data.event.end, addDays(D, 9));
});

test("an open idea that stops fitting shows as blocked, with no Accept", async () => {
  const i = await agent("POST", "/os/api/agent/family/ideas", { title: "Beach walk", start: at(addDays(D, 7), 9), end: at(addDays(D, 7), 11) });
  assert.equal(i.status, 200);
  await api.post("/os/api/family/events", { title: "Haircut", start: at(addDays(D, 7), 11, 30), end: at(addDays(D, 7), 12) });
  const m = await month();
  const got = m.ideas.find((x: any) => x.id === i.data.id);
  assert.equal(got.blocked?.[0]?.title, "Haircut", "30 minutes after: inside the buffer");
  const r = await api.post(`/os/api/family/ideas/${i.data.id}/accept`);
  assert.equal(r.status, 409); assert.match(r.data.clashes.join(" "), /Haircut/);
});

test("Accept: a personal hold on the Family calendar, Otto plans it, the plan shows; Undo takes the hold off and tells him", async () => {
  const idea = (await agent("GET", "/os/api/agent/family")).data.ideas.find((i: any) => i.title === "Pumpkin patch morning");
  const r = await api.post(`/os/api/family/ideas/${idea.id}/accept`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, "accepted");
  const hold = readState().calendars[FAM].find((e: any) => e.extendedProperties?.private?.bwosIdea === idea.id);
  assert.ok(hold, "the hold is on the Family calendar");
  assert.equal(hold.summary, "Bruce and family outing");
  assert.equal(hold.start.dateTime, idea.start);
  assert.equal(r.data.hold.eventId, hold.id);
  assert.equal((await api.post(`/os/api/family/ideas/${idea.id}/accept`)).status, 409, "only once");
  await until(async () => (await month()).ideas.find((i: any) => i.id === idea.id)?.status === "planned");
  const planned = (await month()).ideas.find((i: any) => i.id === idea.id);
  assert.deepEqual(planned.plan.steps, ["Leave by 10:00 AM", "Park in the north lot"]);
  assert.equal(planned.plan.checkout.url, "https://example.com/pay");
  await until(async () => !!(await month()).ideas.find((i: any) => i.id === idea.id)?.agent?.finishedAt);
  const done = (await month()).ideas.find((i: any) => i.id === idea.id);
  assert.equal(done.agent.session, "otto-s1"); assert.equal(done.agent.reply, "All set. Leave at 10.");
  const brief = asked.find((a) => a.text.includes(`Idea ${idea.id}`))!.text;
  assert.match(brief, /Never pay/); assert.match(brief, new RegExp(`bwos family plan ${idea.id}`)); assert.match(brief, /Household: Test household\./);
  assert.match(brief, new RegExp(`event id ${hold.id}`));
  const notes = (await api.get("/os/api/notify?limit=20")).data;
  assert.ok(JSON.stringify(notes).includes("Otto planned Pumpkin patch morning"), "Bruce is told");
  // an agent can't plan an idea the owner hasn't accepted
  const open = (await agent("GET", "/os/api/agent/family")).data.ideas.find((i: any) => i.status === "idea");
  assert.equal((await agent("POST", `/os/api/agent/family/ideas/${open.id}/plan`, { steps: ["x"] })).status, 409);
  // Undo
  const u = await api.post(`/os/api/family/ideas/${idea.id}/cancel`);
  assert.equal(u.status, 200); assert.equal(u.data.status, "idea"); assert.equal(u.data.hold, null);
  assert.ok(!readState().calendars[FAM].some((e: any) => e.id === hold.id), "the hold is gone");
  await until(async () => asked.some((a) => a.text.includes("called off")));
});

test("Undo only ever removes the OS's own hold", async () => {
  const idea = (await agent("GET", "/os/api/agent/family")).data.ideas.find((i: any) => i.title === "Pumpkin patch morning");
  const r = await api.post(`/os/api/family/ideas/${idea.id}/accept`);
  assert.equal(r.status, 200);
  writeState((s) => { const h = s.calendars[FAM].find((e: any) => e.id === r.data.hold.eventId); h.extendedProperties.private.bwosIdea = "someone-else"; });
  const u = await api.post(`/os/api/family/ideas/${idea.id}/cancel`);
  assert.equal(u.status, 200, "the idea is called off");
  assert.ok(readState().calendars[FAM].some((e: any) => e.id === r.data.hold.eventId), "an event without the idea's mark stays");
});

test("pass, bring back, and move to another free day", async () => {
  const i = await agent("POST", "/os/api/agent/family/ideas", { kind: "date", title: "Sunset picnic", start: at(addDays(D, 9), 17), end: at(addDays(D, 9), 19, 30) });
  assert.equal(i.status, 200);
  assert.equal((await api.post(`/os/api/family/ideas/${i.data.id}/pass`)).data.status, "passed");
  assert.equal((await api.post(`/os/api/family/ideas/${i.data.id}/accept`)).status, 409, "passed: bring it back first");
  assert.equal((await api.post(`/os/api/family/ideas/${i.data.id}/pass`, { back: true })).data.status, "idea");
  const clash = await api.post(`/os/api/family/ideas/${i.data.id}/move`, { start: at(D, 15, 30), end: at(D, 18) });
  assert.equal(clash.status, 409, "swim lesson is at 4");
  const moved = await api.post(`/os/api/family/ideas/${i.data.id}/move`, { start: at(addDays(D, 11), 17), end: at(addDays(D, 11), 19, 30) });
  assert.equal(moved.status, 200); assert.equal(moved.data.start, at(addDays(D, 11), 17));
});

test("fails closed: a calendar that can't be read files nothing and adds nothing, and the month says so", async () => {
  writeState((s) => { s.fail = { [WORK]: "Forbidden" }; });
  try {
    const m = await month();
    assert.equal(m.errors.length, 1); assert.match(m.errors[0], /Bruce Works calendar couldn't be read/);
    assert.ok(m.events.some((e: any) => e.id === "swim"), "the Family calendar still shows");
    assert.ok(m.events.some((e: any) => e.id === "mirror1" && e.title === "Zoom — Team sync"), "and with the work calendar unread, Bruce sees its Zoom copies instead");
    const k = (await kira("GET", `/os/api/family/month?from=${addDays(D, -3)}&to=${addDays(D, 30)}&fresh=1`)).data;
    const z = k.events.find((e: any) => e.id === "mirror1");
    assert.deepEqual([z?.cal, z?.title, z?.location, z?.notes, z?.link, z?.busy], ["work", "Busy", null, null, null, true], "a family sign-in sees a Zoom copy as a Bruce Works meeting, busy only, still at its time");
    assert.equal((await agent("POST", "/os/api/agent/family/ideas", { title: "Zoo", start: at(addDays(D, 12), 10), end: at(addDays(D, 12), 13) })).status, 503);
    assert.equal((await api.post("/os/api/family/events", { title: "Zoo", start: at(addDays(D, 12), 10), end: at(addDays(D, 12), 13) })).status, 503);
  } finally { writeState((s) => { delete s.fail; }); }
  writeState((s) => { s.signin = "invalid_grant"; });
  try {
    const r = await api.get(`/os/api/family/month?from=${D}&to=${addDays(D, 7)}&fresh=1`);
    assert.equal(r.status, 503); assert.match(r.data.error, /Mira's Google sign-in didn't work/);
  } finally { writeState((s) => { delete s.signin; }); }
});

test("How was it?: only on an accepted outing once it's over; Bruce and Kira each kept by name, nothing taken off; agents can't; a pass can say why; family.list has both", async () => {
  const file = join(box.dir, "data", "family.json");
  const store = (fn: (s: any) => void) => { const s = JSON.parse(readFileSync(file, "utf8")); fn(s); writeFileSync(file, JSON.stringify(s)); };
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const file1 = async (title: string, day: string) => {
    const r = await agent("POST", "/os/api/agent/family/ideas", { kind: "family", title, start: at(day, 9), end: at(day, 11), where: "La Jolla" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data.id as string;
  };
  const went = await file1("Tide pools", addDays(D, 14));
  const open = await file1("Aquarium morning", addDays(D, 15));
  const far = await file1("Julian apple picking", addDays(D, 16));
  const busy = await file1("Fair day", addDays(D, 17));
  const fb = (id: string, b: unknown) => api.post(`/os/api/family/ideas/${id}/feedback`, b);

  // accepted, but not over yet
  assert.equal((await api.post(`/os/api/family/ideas/${went}/accept`)).status, 200);
  await until(async () => { const i = (await month()).ideas.find((x: any) => x.id === went); return i?.status === "planned" && !!i.agent?.finishedAt; });
  const early = await fb(went, { rating: "loved" });
  assert.equal(early.status, 409); assert.match(early.data.error, /isn't over yet/);

  // Not this one, with why: a reason that isn't one of the chips is refused and changes nothing
  const wrong = await api.post(`/os/api/family/ideas/${far}/pass`, { reason: "too-expensive" });
  assert.equal(wrong.status, 400); assert.match(wrong.data.error, /too-far, too-much-walking, crowded, not-our-thing, bad-timing/);
  assert.equal((await month()).ideas.find((x: any) => x.id === far).status, "idea");
  const passed = await api.post(`/os/api/family/ideas/${far}/pass`, { reason: "too-far" });
  assert.equal(passed.status, 200);
  assert.deepEqual([passed.data.status, passed.data.answer.by, passed.data.answer.role, passed.data.answer.reason], ["passed", "owner", "owner", "too-far"]);
  const hers = await kira("POST", `/os/api/family/ideas/${busy}/pass`, { reason: "crowded" });
  assert.equal(hers.status, 200, JSON.stringify(hers.data));
  assert.deepEqual([hers.data.answer.by, hers.data.answer.role, hers.data.answer.reason], ["kira", "family", "crowded"]);
  const notes = async () => JSON.stringify((await api.get("/os/api/notify?limit=50")).data);
  assert.match(await notes(), /Kira passed on Fair day.*Why: crowded\./);
  const plain = await api.post(`/os/api/family/ideas/${busy}/pass`, { back: true });
  assert.equal(plain.data.answer, null, "brought back: open again");
  assert.equal((await api.post(`/os/api/family/ideas/${busy}/pass`, {})).data.answer.reason, undefined, "a pass without a reason has none");

  // all four now in the past: only the accepted one asks How was it?
  store((s) => { for (const i of s.ideas) if ([went, open, far, busy].includes(i.id)) { i.start = ago(4); i.end = ago(1); } });
  const notAccepted = await fb(open, { rating: "loved" });
  assert.equal(notAccepted.status, 409); assert.match(notAccepted.data.error, /never accepted/);
  const wasPassed = await fb(far, { rating: "fine" });
  assert.equal(wasPassed.status, 409); assert.match(wasPassed.data.error, /You passed on that one/);
  assert.equal((await kira("POST", `/os/api/family/ideas/${far}/feedback`, { rating: "fine" })).data.error.startsWith("Bruce passed on that one"), true);
  assert.equal((await fb(went, { rating: "great" })).status, 400, "only the three answers");

  // an agent can't say how it went, even once it's over
  const bot = await agent("POST", `/os/api/family/ideas/${went}/feedback`, { rating: "loved" });
  assert.equal(bot.status, 403);
  assert.equal((await agent("GET", "/os/api/agent/family")).data.ideas.find((x: any) => x.id === went).feedback, undefined, "nothing was recorded");
  assert.equal((await agent("POST", `/os/api/family/ideas/${far}/pass`, { reason: "too-far" })).status, 403, "nor pass, with or without why");

  // The owner answers, then adds a line: one answer, his
  const b1 = await fb(went, { rating: "loved" });
  assert.equal(b1.status, 200, JSON.stringify(b1.data));
  assert.deepEqual([b1.data.feedback.rating, b1.data.feedback.by, b1.data.feedback.role, b1.data.feedback.note], ["loved", "owner", "owner", undefined]);
  const b2 = await fb(went, { rating: "loved", note: "  Sam found   a crab.  " });
  assert.equal(b2.data.feedback.note, "Sam found a crab.");
  assert.equal(b2.data.feedbackWas, undefined, "adding a line to your own answer isn't a second answer");
  assert.doesNotMatch(await notes(), /loved Tide pools/, "Bruce isn't told about his own answer");

  // Kira answers with her sign-in: hers is the latest, the owner's is kept, and the owner is told
  const k1 = await kira("POST", `/os/api/family/ideas/${went}/feedback`, { rating: "fine", note: "Too windy for me." });
  assert.equal(k1.status, 200, JSON.stringify(k1.data));
  assert.deepEqual([k1.data.feedback.rating, k1.data.feedback.by, k1.data.feedback.role, k1.data.feedback.note], ["fine", "kira", "family", "Too windy for me."]);
  assert.deepEqual(k1.data.feedbackWas.map((f: any) => [f.rating, f.by, f.note]), [["loved", "owner", "Sam found a crab."]]);
  assert.match(await notes(), new RegExp(`Kira: Tide pools was fine.*Too windy for me\\..*\\?family=${went}`));
  // she changes her mind: the one before stays
  const k2 = await kira("POST", `/os/api/family/ideas/${went}/feedback`, { rating: "not-again" });
  assert.deepEqual([k2.data.feedback.rating, k2.data.feedback.by], ["not-again", "kira"]);
  assert.deepEqual(k2.data.feedbackWas.map((f: any) => [f.rating, f.by]), [["loved", "owner"], ["fine", "kira"]]);
  assert.match(await notes(), /Kira: not again for Tide pools/);
  assert.equal((await kira("POST", `/os/api/family/ideas/${went}/feedback`, { rating: "not-again" })).data.feedbackWas.length, 2, "the same answer again changes nothing");
  // the month this week, as Kira and the owner see it, carries it too
  const thisWeek = `/os/api/family/month?from=${addDays(D, -13)}&to=${addDays(D, 7)}`;
  assert.equal((await kira("GET", thisWeek)).data.ideas.find((x: any) => x.id === went).feedback.rating, "not-again");
  assert.equal((await api.get(thisWeek)).data.ideas.find((x: any) => x.id === went).feedbackWas.length, 2);

  // what Otto reads each Tuesday: how it went, and why the others were passed on
  const list = await agent("GET", "/os/api/agent/family");
  assert.equal(list.status, 200);
  const by = Object.fromEntries(list.data.ideas.map((i: any) => [i.id, i]));
  assert.deepEqual([by[went].feedback.rating, by[went].feedback.by, by[went].feedbackWas.length], ["not-again", "kira", 2]);
  assert.equal(by[far].answer.reason, "too-far");
  assert.equal(by[open].feedback, undefined);
  assert.match(list.data.rules, /feedback.*answer\.reason/);
  const cat = (await agent("GET", "/os/api/agent/actions")).data.actions.find((a: any) => a.name === "family.list");
  assert.match(cat.summary, /feedback/); assert.match(cat.summary, /answer\.reason/);
});


test("already on the calendar, the rule by itself: same time and a shared name word, best match first, never a generic word", () => {
  const ev = (o: Partial<CalEvent>): CalEvent => ({ id: "e", cal: "family", title: "t", start: at(D, 15, 15), end: at(D, 17, 45), allDay: false, busy: true, location: null, notes: null, link: null, recurring: false, ours: null, mirror: false, ...o });
  const idea = (o: Partial<Idea>): Idea => ({ id: "i", kind: "family", title: "t", start: at(D, 15, 15), end: at(D, 17, 45), where: "", price: "", total: "", drive: "", weather: "", why: [], tags: [], links: [], note: "", by: "otto", at: "2026-10-21T08:34:51.071Z", status: "idea", hold: null, plan: null, agent: null, ...o });
  // the real pair from Oct 26: Otto's idea, and the event the owner and Kira put on the calendar themselves
  const patch = idea({ id: "patch", title: "Mr Jack O’Lanterns: short pumpkin-patch visit, skip the haunt" });
  const carving = idea({ id: "carving", title: "Pumpkin carving and a slow afternoon at home", start: at(D, 13, 30), end: at(D, 18), at: "2026-10-21T08:41:20.747Z" });
  const event = ev({ id: "pp", title: "Pumpkin patch: Mr Jack O'Lanterns" });
  assert.deepEqual([...nameWords(patch.title)].sort(), ["haunt", "jack", "lanterns", "patch", "pumpkin"]);
  assert.deepEqual([...onCalendar([carving, patch], [event])], [["patch", event]], "the event goes to the idea it shares the most words with, not the alternative");
  const dia = idea({ id: "dia", title: "Old Town Día de los Muertos: short family morning" });
  assert.equal(onCalendar([dia], [ev({ title: "Old Town Dia de los Muertos" })]).size, 1, "accents don't matter");
  assert.equal(onCalendar([idea({ title: "Family morning at the park" })], [ev({ title: "Family brunch morning" })]).size, 0, "a word that only says what kind of outing it is doesn't count");
  const home = peopleWords(["Sam", "Riley Ortega", "Avery"]);
  assert.deepEqual([...home].sort(), ["avery", "ortega", "riley"], "the household's names, plain and lower case (short ones never count anyway)");
  const swim = idea({ title: "Riley and Avery at the aquarium" }), lesson = ev({ title: "Riley swim lesson" });
  assert.equal(onCalendar([swim], [lesson]).size, 1, "without the household's names, a shared name links them");
  assert.equal(onCalendar([swim], [lesson], home).size, 0, "a name only says who's going, so it doesn't count");
  assert.equal(onCalendar([patch], [ev({ title: "Pumpkin patch", start: at(D, 18), end: at(D, 19) })]).size, 0, "the times have to overlap");
  for (const e of [ev({ cal: "work" }), ev({ allDay: true }), ev({ mirror: true }), ev({ busy: false }), ev({ ours: "idea:abcdef0123" })])
    assert.equal(onCalendar([patch], [{ ...e, title: event.title }]).size, 0, `not ${JSON.stringify({ cal: e.cal, allDay: e.allDay, mirror: e.mirror, busy: e.busy, ours: e.ours })}`);
  assert.equal(onCalendar([patch], [ev({ ours: "added", title: event.title })]).size, 1, "one Bruce added through the OS counts");
  assert.equal(onCalendar([{ ...patch, status: "passed" }], [event]).size, 0, "a passed idea isn't picked by it");
  assert.equal(onCalendar([{ ...patch, unlinked: ["pp"] }], [event]).size, 0, "nor one Bruce undid the link to");
  assert.equal(onCalendar([patch, { ...carving, hold: { calendar: FAM, eventId: "pp", link: null } }], [event]).size, 0, "an event that's already another idea's hold is taken");
});

test("already on the calendar: an idea put straight on the Family calendar counts as accepted, Otto plans it, it follows the event, Undo leaves the event", async () => {
  const day = addDays(D, 20);
  const filed = await agent("POST", "/os/api/agent/family/ideas", { kind: "family", title: "Tecolote Shores picnic and playground", start: at(day, 10, 30), end: at(day, 13, 15), where: "Mission Bay" });
  assert.equal(filed.status, 200, JSON.stringify(filed.data));
  const id = filed.data.id as string;
  // The owner and Kira pick it by putting it on the calendar themselves, at slightly different times
  writeState((s) => { s.calendars[FAM].push(g("picnic", "Picnic at Tecolote Shores", at(day, 10), at(day, 13))); });
  const linked = (await month()).ideas.find((i: any) => i.id === id);
  assert.equal(linked.status, "accepted");
  assert.deepEqual(linked.hold, { calendar: FAM, eventId: "picnic", link: "https://www.google.com/calendar/event?eid=picnic", linked: true });
  assert.deepEqual([linked.start, linked.end], [at(day, 10), at(day, 13)], "the times are the event's");
  assert.equal(readState().calendars[FAM].filter((e: any) => e.extendedProperties?.private?.bwosIdea === id).length, 0, "no second event: the one there is the hold");
  await until(async () => (await month()).ideas.find((i: any) => i.id === id)?.status === "planned");
  const brief = asked.find((a) => a.text.includes(`Idea ${id}`))!.text;
  assert.match(brief, /already on the Family calendar/); assert.match(brief, /event id picnic/); assert.match(brief, /don't change or delete it/);
  assert.doesNotMatch(brief, /pressed Accept on this idea in the OS/);
  assert.match(JSON.stringify((await api.get("/os/api/notify?limit=50")).data), /Tecolote Shores picnic and playground is on the calendar/);
  assert.equal((await agent("GET", "/os/api/agent/family")).data.ideas.find((i: any) => i.id === id).status, "planned", "Otto reads it as planned");
  // moved in Google Calendar: the idea follows on the next read
  writeState((s) => { const e = s.calendars[FAM].find((x: any) => x.id === "picnic"); e.start = { dateTime: at(day, 11) }; e.end = { dateTime: at(day, 14) }; });
  const moved = (await month()).ideas.find((i: any) => i.id === id);
  assert.deepEqual([moved.start, moved.end, moved.status], [at(day, 11), at(day, 14), "planned"]);
  // and moved through the OS: the same
  const edited = await api.raw("PATCH", "/os/api/family/events/picnic", { start: at(day, 11, 30), end: at(day, 14, 30) });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal((await month()).ideas.find((i: any) => i.id === id).start, at(day, 11, 30));
  // Undo: the event stays (it's the owner's), only the link goes, and it's never linked to that event again
  const u = await api.post(`/os/api/family/ideas/${id}/cancel`);
  assert.equal(u.status, 200); assert.equal(u.data.status, "idea"); assert.equal(u.data.hold, null); assert.deepEqual(u.data.unlinked, ["picnic"]);
  assert.ok(readState().calendars[FAM].some((e: any) => e.id === "picnic"), "the event is still on the calendar");
  assert.ok(!readState().log.some((op: any) => op.op === "delete" && op.id === "picnic"), "nothing asked Google to delete it");
  await until(async () => asked.some((a) => a.text.includes("Tecolote Shores picnic") && a.text.includes("still on the Family calendar")));
  const after = (await month()).ideas.find((i: any) => i.id === id);
  assert.equal(after.status, "idea", "not linked again");
  assert.equal(after.blocked?.[0]?.id, "picnic", "and it runs into that event, so it shows as no longer fitting");
});

test("already on the calendar, after the day: linked with no planning turn, and How was it? works", async () => {
  const today = dayOf(Date.now(), TZ), past = addDays(today, -2);
  const file = join(box.dir, "data", "family.json");
  const s = JSON.parse(readFileSync(file, "utf8"));
  s.ideas.push({ id: "abcdef0123", kind: "family", title: "Mr Jack O’Lanterns: short pumpkin-patch visit", start: at(past, 15, 15), end: at(past, 17, 45),
    where: "", price: "", total: "", drive: "", weather: "", why: [], tags: [], links: [], note: "", by: "otto", at: new Date(Date.now() - 7 * 86_400_000).toISOString(),
    status: "idea", hold: null, plan: null, agent: null });
  writeFileSync(file, JSON.stringify(s));
  writeState((st) => { st.calendars[FAM].push(g("jack", "Pumpkin patch: Mr Jack O'Lanterns", at(past, 15, 15), at(past, 17, 45))); });
  const before = asked.length;
  const m = (await api.get(`/os/api/family/month?from=${addDays(today, -7)}&to=${addDays(today, 7)}&fresh=1`)).data;
  const i = m.ideas.find((x: any) => x.id === "abcdef0123");
  assert.deepEqual([i.status, i.hold?.eventId, i.hold?.linked, i.agent], ["accepted", "jack", true, null], "linked, and nobody plans a day that's gone");
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(asked.length, before, "Otto isn't asked");
  const fb = await api.post("/os/api/family/ideas/abcdef0123/feedback", { rating: "loved", note: "Sam picked the pumpkin." });
  assert.equal(fb.status, 200, JSON.stringify(fb.data)); assert.equal(fb.data.feedback.rating, "loved");
});
