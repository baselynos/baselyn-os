// A family sign-in on the owner's own OS (Kira; server/people.ts FAMILY_ROUTES, server/family.ts; AGENTS.md §6y).
// What it guards:
// - the owner's own OS keeps its one BWOS_TOKEN and stays exactly as it was: the owner, not a team space.
// - Rights, route by route: every route the server registers is tried with the family sign-in. The Family month, Accept,
//   Pass, How was it? (test/family.test.ts) and adding to (or taking her own off) the want-to-do list answer, and Family → Kitchen when it's on (all of it but the import); everything else is 403 familyOnly, whatever the
//   area (deny by default, like a caller). test/family-wishes.test.ts covers the want-to-do list itself.
// - The month she sees: Bruce Works meetings only as busy (no title, place or link anywhere in the answer), the planning
//   turn's chat and reply left out; the family events and Otto's ideas as the owner sees them.
// - Her Accept and Pass are recorded as hers, Otto is told it was her, and the owner gets a notification. She brings back
//   only what she passed on herself.
// - Finance stays closed to her until the owner shares it (config family.signin.finance "view"): then its reads answer
//   and every Finance write is still refused. A setting the OS doesn't know stops the start.
// The calendars are the fake helper (test/fixtures/fake-gcal.py); Hermes is a fake server that plays Otto.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import WebSocket from "ws";
import { AGENT_KEY, TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { addDays, dayOf } from "../src/lib/family.ts";
import { zoned } from "../src/lib/when.ts";

const REPO = join(import.meta.dirname, "..");
const TZ = "America/Los_Angeles";
const FAM = "family@test.example", WORK = "work@test.example";
const OTTO_KEY = "otto-hermes-key-" + "o".repeat(20);
const KIRA = "kira-family-token-" + "f".repeat(24);
const FAMILY_ONLY = "Not on your screen. This sign-in is for the Family calendar; ask Bruce for anything else.";
// what's on the Bruce Works calendar: none of it may reach the family sign-in
const WORK_WORDS = /Client call|Team sync|Planning call|Optional webinar|Board review|Suite 400|zoom\.us|calendar\/event\?eid=(client|sync|twice-w|declined|board|mirror1)/;
let box: Box, srv: ChildProcess, hermes: Server, state: string;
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

async function as(token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(box.base + path, {
    method, redirect: "manual",
    headers: { ...(token ? { cookie: `bwos=${encodeURIComponent(token)}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, headers: r.headers };
}
const bruce = (m: string, p: string, b?: unknown) => as(TOKEN, m, p, b);
const kira = (m: string, p: string, b?: unknown) => as(KIRA, m, p, b);
const agent = (m: string, p: string, b?: unknown) => as(null, m, p, b, { authorization: `Bearer ${AGENT_KEY}` });
const monthPath = `/os/api/family/month?from=${addDays(D, -3)}&to=${addDays(D, 30)}&fresh=1`;
const idea = async (title: string, day: string, h = 9, kind = "family") => {
  const r = await agent("POST", "/os/api/agent/family/ideas", { kind, title, start: at(day, h), end: at(day, h + 3), where: "Balboa Park", price: "Free" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
const notes = async () => JSON.stringify((await bruce("GET", "/os/api/notify?limit=50")).data.items.map((n: any) => [n.title, n.body, n.url]));

before(async () => {
  box = await sandbox();
  state = join(box.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: {
    [FAM]: [
      g("swim", "Swim lesson", at(D, 16), at(D, 17), { location: "YMCA", description: "Bring goggles" }),
      // Mira's Zoom sync's copy of the work meeting below, with what a copy can carry: the place, the join link in the notes
      g("mirror1", "Zoom — Team sync", at(addDays(D, 1), 14), at(addDays(D, 1), 15), { location: "Suite 400", description: "Join: https://zoom.us/j/999", extendedProperties: { private: { bruceWorksZoomSource: "x" } } }),
      g("twice", "Planning call", at(addDays(D, 4), 9), at(addDays(D, 4), 10)),
    ],
    [WORK]: [
      g("sync", "Team sync", at(addDays(D, 1), 14), at(addDays(D, 1), 15), { location: "Suite 400" }),
      g("client", "Client call", at(D, 12), at(D, 13), { location: "Suite 400" }),
      g("twice-w", "Planning call", at(addDays(D, 4), 9), at(addDays(D, 4), 10)),
      g("declined", "Optional webinar", at(addDays(D, 6), 10), at(addDays(D, 6), 11), { attendees: [{ email: "me@x", self: true, responseStatus: "declined" }] }),
    ],
  } }));
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    const b = await readJson(req);
    if (req.method === "POST" && req.url === "/p/otto/api/sessions") return res.end(JSON.stringify({ session: { id: "otto-s1" } }));
    if (req.method === "POST" && req.url === "/p/otto/v1/chat/completions") {
      const text = String(b.messages?.[0]?.content ?? "");
      asked.push(text);
      const id = text.match(/^Idea ([a-f0-9]{10})/m)?.[1];
      if (id) await agent("POST", `/os/api/agent/family/ideas/${id}/plan`, { steps: ["Leave by 9:00 AM", "Park on Park Blvd"], links: [{ label: "Map", url: "https://example.com/map" }], note: "Free entry." });
      return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "All set. Bruce has a client call the day after." } }] }));
    }
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  configure(box, (c) => {
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] };
    c.family = { calendar: FAM, work: WORK, bufferMinutes: 60, kitchen: true }; // Kitchen on, so the walk below covers its routes
  });
  // The owner's own OS: his one BWOS_TOKEN (helpers' TOKEN), and Kira beside it in BWOS_USERS
  srv = await start(box, {
    BWOS_DIST: fakeDist(box), BWOS_USERS: `kira:family:${KIRA}`,
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, HERMES_KEY_OTTO: OTTO_KEY,
  });
});
after(async () => { if (srv) await stop(srv); hermes?.close(); });

/** Every route the server registers: "METHOD /os/…" with :params, read from the server's own source (as team.test.ts). */
function allRoutes(): [string, string][] {
  const out = new Set<string>();
  for (const f of readdirSync(join(REPO, "server")).filter((f) => f.endsWith(".ts"))) {
    for (const m of readFileSync(join(REPO, "server", f), "utf8").matchAll(/\(\s*"(GET|POST|PUT|PATCH|DELETE)"\s*,\s*"(\/os\/[^"]+)"/g)) out.add(`${m[1]} ${m[2]}`);
  }
  return [...out].map((x) => x.split(" ") as [string, string]);
}
const FAMILY_OK = new Set(["GET /os/api/me", "GET /os/api/family/month", "POST /os/api/family/ideas/:id/accept", "POST /os/api/family/ideas/:id/pass", "POST /os/api/family/ideas/:id/feedback",
  "POST /os/api/family/wishes", "POST /os/api/family/wishes/:id/drop",
  // Family → Kitchen: all of it but the import (the owner's)
  "GET /os/api/family/kitchen", "POST /os/api/family/kitchen/do"]);
// routes with a key of their own instead of a sign-in (the OS Signer's pairing): the family cookie adds nothing there
const OWN_KEY = (p: string) => p.startsWith("/os/api/signer/");

test("Bruce's own sign-in is as it was: one BWOS_TOKEN, the owner, not a team space; Kira signs in with her own code", async () => {
  const login = (token: string) => fetch(box.base + "/os/login", { method: "POST", redirect: "manual", body: new URLSearchParams({ token }) });
  assert.equal((await login(TOKEN)).status, 303);
  const k = await login(KIRA);
  assert.equal(k.status, 303);
  assert.match(k.headers.get("set-cookie") ?? "", new RegExp(`^bwos=${KIRA}; HttpOnly; SameSite=Strict`));
  assert.equal((await login("kira-family-token-" + "x".repeat(24))).status, 401, "a wrong code doesn't get in");

  assert.deepEqual((await bruce("GET", "/os/api/me")).data, { name: "owner", role: "owner", team: false }, "a family sign-in doesn't make it a team space");
  const payload = async (token: string) => JSON.parse(String((await as(token, "GET", "/")).data).match(/window\.__BWOS_INSTANCE__=(\{.*?\});/)![1]).me;
  assert.deepEqual(await payload(TOKEN), { name: "owner", role: "owner", team: false }, "Bruce's shell: no sign-out chip, the OS as before");
  assert.deepEqual(await payload(KIRA), { name: "kira", role: "family", team: false, shared: [] }, "nothing shared beyond Family by default");
  assert.deepEqual((await kira("GET", "/os/api/me")).data, { name: "kira", role: "family", team: false, shared: [] });
  for (const p of ["/os/api/features", "/os/api/spaces", "/os/api/jot", "/os/api/notify", "/os/api/fleet", "/os/api/library/tree", monthPath]) {
    assert.equal((await bruce("GET", p)).status, 200, `owner ${p}`);
  }
  assert.equal((await as(null, "GET", "/os/api/family/month")).status, 403, "nobody signed in: nothing");
});

test("every route: the family sign-in reaches the Family month, Accept and Pass, and nothing else", async () => {
  const routes = allRoutes();
  assert.ok(routes.length > 400, `the scan found the routes (${routes.length})`);
  for (const r of FAMILY_OK) assert.ok(routes.some(([m, p]) => `${m} ${p}` === r), `${r} is a real route`);
  let reached = 0;
  for (const [method, pattern] of routes) {
    const path = pattern.replace(/:[a-z]+/gi, "x");
    const body = method === "GET" ? undefined : {};
    const k = await kira(method, path, body);
    if (OWN_KEY(pattern)) {
      assert.equal(k.status, (await as(null, method, path, body)).status, `the family sign-in adds nothing to ${method} ${pattern}`);
      continue;
    }
    if (FAMILY_OK.has(`${method} ${pattern}`)) {
      assert.ok(!k.data?.familyOnly && k.status !== 403, `the family sign-in may ${method} ${pattern} (${k.status})`);
      reached++;
    } else {
      assert.equal(k.status, 403, `family ${method} ${pattern}`);
      assert.deepEqual(k.data, { error: FAMILY_ONLY, familyOnly: true }, `family ${method} ${pattern}`);
    }
  }
  assert.equal(reached, FAMILY_OK.size);
  // the areas the owner named, by name: no Finance, Files, Library, Crew, terminals, Settings
  for (const p of ["/os/api/finance/overview", "/os/api/files/list?ws=0", "/os/api/library/tree", "/os/api/fleet", "/os/api/spaces", "/os/api/features", "/os/api/notify", "/os/api/family/events"]) {
    const r = await kira(p === "/os/api/family/events" ? "POST" : "GET", p, p === "/os/api/family/events" ? { title: "x" } : undefined);
    assert.equal(r.status, 403, `family ${p}`);
  }
  // HEAD on the API is refused the same; the app itself loads; signing out works
  assert.equal((await kira("HEAD", "/os/api/features")).status, 403);
  assert.equal((await kira("GET", "/")).status, 200);
  assert.equal((await kira("GET", "/os/logout")).status, 303);
  // her code isn't an agent key, and her cookie isn't one either
  assert.equal((await as(null, "GET", "/os/api/agent/family", undefined, { authorization: `Bearer ${KIRA}` })).status, 403);
  assert.equal((await kira("GET", "/os/api/agent/family")).status, 403);
  // no terminal and no browser stream: the sockets close without opening
  for (const p of ["/os/pty/abc123", "/os/browser/ws"]) {
    const opened = await new Promise<boolean>((done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${box.port}${p}`, { headers: { cookie: `bwos=${KIRA}`, origin: box.base } });
      ws.on("open", () => { ws.close(); done(true); });
      ws.on("error", () => done(false));
      ws.on("close", () => done(false));
    });
    assert.equal(opened, false, `family socket ${p}`);
  }
});

test("Kira's month: Bruce Works meetings only as busy, nothing of them in the answer; the family events and ideas as Bruce's", async () => {
  const blocked = await idea("Morning at the zoo", addDays(D, 9));
  writeState((s) => { s.calendars[WORK].push(g("board", "Board review", at(addDays(D, 9), 12, 30), at(addDays(D, 9), 13, 30), { location: "Suite 400" })); });
  const mine = (await bruce("GET", monthPath)).data, hers = (await kira("GET", monthPath)).data;
  assert.ok(mine.events.some((e: any) => e.title === "Client call" && e.location === "Suite 400"), "Bruce sees his meetings");
  assert.equal(mine.ideas.find((i: any) => i.id === blocked.id).blocked[0].title, "Board review");

  assert.deepEqual(hers.events.map((e: any) => e.id).sort(), mine.events.map((e: any) => e.id).sort(), "the same events, at the same times");
  for (const e of hers.events.filter((e: any) => e.cal === "work")) assert.deepEqual([e.title, e.location, e.notes, e.link], ["Busy", null, null, null]);
  const swim = hers.events.find((e: any) => e.id === "swim");
  assert.deepEqual([swim.title, swim.location, swim.notes], ["Swim lesson", "YMCA", "Bring goggles"], "the Family calendar's own events as they are");
  const b = hers.ideas.find((i: any) => i.id === blocked.id).blocked[0];
  assert.deepEqual([b.cal, b.title], ["work", "Busy"]);
  assert.doesNotMatch(JSON.stringify(hers), WORK_WORDS, "no Bruce Works title, place or link anywhere");
  assert.deepEqual(hers.agent, { profile: "otto", name: "Otto" });
});

test("the Bruce Works calendar can't be read: its Zoom copy on the Family calendar is still busy only for Kira, and still there as busy", async () => {
  writeState((s) => { s.fail = { [WORK]: "Forbidden" }; });
  try {
    const mine = (await bruce("GET", monthPath)).data, hers = (await kira("GET", monthPath)).data;
    assert.match(hers.errors.join(" "), /Bruce Works calendar couldn't be read/);
    const own = mine.events.find((e: any) => e.id === "mirror1");
    assert.deepEqual([own.title, own.location], ["Zoom — Team sync", "Suite 400"], "Bruce's own view as it was");
    const m = hers.events.find((e: any) => e.id === "mirror1");
    assert.ok(m, "the time still shows, so nobody books over it");
    assert.deepEqual([m.cal, m.title, m.location, m.notes, m.link, m.busy, m.start, m.end], ["work", "Busy", null, null, null, true, own.start, own.end], "shown as a Bruce Works meeting: a grey Busy block");
    assert.doesNotMatch(JSON.stringify(hers.events.find((e: any) => e.id === "mirror1")), WORK_WORDS);
    assert.doesNotMatch(JSON.stringify(hers), /Team sync|Suite 400|zoom\.us|eid=mirror1/, "nothing of the copied meeting anywhere in her answer");
    assert.equal(hers.events.find((e: any) => e.id === "swim").title, "Swim lesson", "the family's own events as they are");
  } finally { writeState((s) => { delete s.fail; }); }
});

test("Kira accepts: the hold goes on, Otto is told it was her, the idea says so, and Bruce gets a notification", async () => {
  const i = await idea("Pumpkin patch morning", addDays(D, 2));
  const r = await kira("POST", `/os/api/family/ideas/${i.id}/accept`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, "accepted");
  assert.deepEqual([r.data.answer.by, r.data.answer.role], ["kira", "family"]);
  const hold = readState().calendars[FAM].find((e: any) => e.extendedProperties?.private?.bwosIdea === i.id);
  assert.ok(hold, "the hold is on the Family calendar");
  assert.equal(hold.summary, "Bruce and family outing");
  await until(async () => asked.some((t) => t.includes(`Idea ${i.id}`)));
  const brief = asked.find((t) => t.includes(`Idea ${i.id}`))!;
  assert.match(brief, /Kira pressed Accept on this idea on the OS Family screen, signed in as Kira/);
  assert.match(brief, /Bruce still pays/);
  assert.match(await notes(), new RegExp(`Kira accepted Pumpkin patch morning.*Otto is planning it.*\\?family=${i.id}`));
  // Otto's plan still lands, with his own notification (the answer's didn't swallow it)
  await until(async () => (await notes()).includes("Otto planned Pumpkin patch morning"));
  await until(async () => !!(await bruce("GET", monthPath)).data.ideas.find((x: any) => x.id === i.id)?.agent?.finishedAt);
  const mine = (await bruce("GET", monthPath)).data.ideas.find((x: any) => x.id === i.id);
  const hers = (await kira("GET", monthPath)).data.ideas.find((x: any) => x.id === i.id);
  assert.equal(mine.status, "planned"); assert.equal(hers.status, "planned");
  assert.deepEqual(hers.plan.steps, ["Leave by 9:00 AM", "Park on Park Blvd"], "she sees the plan");
  assert.deepEqual([mine.agent.session, mine.answer.by], ["otto-s1", "kira"]);
  assert.deepEqual([hers.agent.session, hers.agent.reply, hers.agent.error], [null, null, null], "Otto's chat and reply stay Bruce's");
  // Otto sees whose answer it was
  assert.equal((await agent("GET", "/os/api/agent/family")).data.ideas.find((x: any) => x.id === i.id).answer.by, "kira");
  // the rest of an accepted idea is the owner's: Undo, ask again, move
  for (const p of ["cancel", "ask", "move"]) assert.deepEqual((await kira("POST", `/os/api/family/ideas/${i.id}/${p}`, {})).data, { error: FAMILY_ONLY, familyOnly: true }, p);
  assert.equal((await kira("POST", `/os/api/family/ideas/${i.id}/accept`, {})).status, 409, "only once");
  // The owner's own accept doesn't notify him, and Undo clears whose answer it was
  const j = await idea("Tide pools", addDays(D, 3));
  assert.equal((await bruce("POST", `/os/api/family/ideas/${j.id}/accept`, {})).data.answer.role, "owner");
  assert.doesNotMatch(await notes(), /accepted Tide pools/);
  const u = await bruce("POST", `/os/api/family/ideas/${j.id}/cancel`, {});
  assert.equal(u.data.status, "idea"); assert.equal(u.data.answer, null);
});

test("Kira passes: hers, Bruce is told; she brings back only what she passed on", async () => {
  const i = await idea("Farmers market", addDays(D, 5), 8);
  const p = await kira("POST", `/os/api/family/ideas/${i.id}/pass`, {});
  assert.equal(p.status, 200); assert.equal(p.data.status, "passed");
  assert.deepEqual([p.data.answer.by, p.data.answer.role], ["kira", "family"]);
  assert.match(await notes(), /Kira passed on Farmers market/);
  const back = await kira("POST", `/os/api/family/ideas/${i.id}/pass`, { back: true });
  assert.equal(back.status, 200); assert.equal(back.data.status, "idea"); assert.equal(back.data.answer, null);

  const j = await idea("Date at the pier", addDays(D, 5), 17, "date");
  assert.equal((await bruce("POST", `/os/api/family/ideas/${j.id}/pass`, {})).data.answer.role, "owner");
  assert.doesNotMatch(await notes(), /passed on Date at the pier/, "Bruce isn't told about his own answer");
  const no = await kira("POST", `/os/api/family/ideas/${j.id}/pass`, { back: true });
  assert.equal(no.status, 403);
  assert.match(no.data.error, /Bruce passed on that one\. Ask Bruce to bring it back\./);
  assert.match((await kira("POST", `/os/api/family/ideas/${j.id}/accept`, {})).data.error, /Bruce passed on that one/);
  assert.equal((await bruce("POST", `/os/api/family/ideas/${j.id}/pass`, { back: true })).status, 200, "Bruce can");
  // an idea passed on before answers were kept was the owner's: she can't bring that one back either
  const k = await idea("Old pass", addDays(D, 7), 9);
  assert.equal((await bruce("POST", `/os/api/family/ideas/${k.id}/pass`, {})).status, 200);
  const file = join(box.dir, "data", "family.json"), store = JSON.parse(readFileSync(file, "utf8"));
  delete store.ideas.find((x: any) => x.id === k.id).answer;
  writeFileSync(file, JSON.stringify(store));
  assert.match((await kira("POST", `/os/api/family/ideas/${k.id}/pass`, { back: true })).data.error, /Bruce passed on that one/);
});

test("an Accept that no longer fits: Kira is told it runs into a Bruce Works meeting, never which", async () => {
  const i = await idea("Lunch by the bay", addDays(D, 12), 10);
  writeState((s) => { s.calendars[WORK].push(g("board2", "Board review", at(addDays(D, 12), 13, 30), at(addDays(D, 12), 14))); });
  const hers = await kira("POST", `/os/api/family/ideas/${i.id}/accept`, {});
  assert.equal(hers.status, 409);
  assert.match(hers.data.clashes.join(" "), /A Bruce Works meeting/);
  assert.doesNotMatch(JSON.stringify(hers.data), WORK_WORDS);
  const mine = await bruce("POST", `/os/api/family/ideas/${i.id}/accept`, {});
  assert.equal(mine.status, 409);
  assert.match(mine.data.clashes.join(" "), /Board review/, "Bruce sees which");
});

test("Finance shared with her (family.signin.finance \"view\"): its reads answer, every Finance write and everything else is still refused", async () => {
  const fin = await sandbox();
  configure(fin, (c) => { c.family = { calendar: FAM, work: WORK, signin: { finance: "view" } }; });
  const srv2 = await start(fin, { BWOS_DIST: fakeDist(fin), BWOS_USERS: `kira:family:${KIRA}`, BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state });
  try {
    const call = async (token: string, method: string, path: string, body?: unknown) => {
      const r = await fetch(fin.base + path, { method, redirect: "manual", headers: { cookie: `bwos=${encodeURIComponent(token)}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await r.text();
      let data: any = text;
      try { data = JSON.parse(text); } catch {}
      return { status: r.status, data };
    };
    assert.deepEqual((await call(KIRA, "GET", "/os/api/me")).data, { name: "kira", role: "family", team: false, shared: ["finance"] });
    const FINANCE_OK = new Set(["GET /os/api/finance/plan", "GET /os/api/finance/overview", "GET /os/api/finance/accounts", "GET /os/api/finance/transactions", "GET /os/api/finance/bills",
      "GET /os/api/finance/invoices", "GET /os/api/finance/invoices/:ref", "GET /os/api/finance/invoices/:ref/file",
      "GET /os/api/finance/quotes", "GET /os/api/finance/quotes/:ref", "GET /os/api/finance/quotes/:ref/file"]);
    let reached = 0;
    for (const [method, pattern] of allRoutes()) {
      if (OWN_KEY(pattern)) continue;
      const path = pattern.replace(/:[a-z]+/gi, "x");
      const k = await call(KIRA, method, path, method === "GET" ? undefined : {});
      if (FAMILY_OK.has(`${method} ${pattern}`) || FINANCE_OK.has(`${method} ${pattern}`)) {
        assert.ok(!k.data?.familyOnly && k.status !== 403, `the family sign-in may ${method} ${pattern} (${k.status})`);
        if (FINANCE_OK.has(`${method} ${pattern}`)) reached++;
      } else {
        assert.deepEqual([k.status, k.data], [403, { error: FAMILY_ONLY, familyOnly: true }], `family ${method} ${pattern}`);
      }
    }
    assert.equal(reached, FINANCE_OK.size, "every Finance read is a real route");
    assert.equal((await call(KIRA, "GET", "/os/api/finance/overview")).status, 200);
    for (const [m, p] of [["POST", "/os/api/finance/accounts"], ["POST", "/os/api/finance/import"], ["POST", "/os/api/finance/invoices"], ["PUT", "/os/api/finance/invoices/x"], ["GET", "/os/api/finance/imports"]]) {
      assert.equal((await call(KIRA, m, p, m === "GET" ? undefined : {})).status, 403, `${m} ${p} stays Bruce's`);
    }
    assert.equal((await call(TOKEN, "GET", "/os/api/me")).data.shared, undefined, "Bruce's own sign-in is told nothing new");
  } finally { await stop(srv2); }

  // a word the OS doesn't know never opens more than was meant: the server doesn't start
  const typo = await sandbox();
  configure(typo, (c) => { c.family = { calendar: FAM, signin: { finance: "full" } }; });
  await assert.rejects(start(typo, { BWOS_USERS: `kira:family:${KIRA}` }), /family\.signin\.finance must be "off" or "view"/);
});
