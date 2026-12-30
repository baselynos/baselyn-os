import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, linkSync, rmSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { addDays, rangeOf, civil, pacificDay, pacificMidnight, eventOn, inWindow, calendarNav, calendarPriority, dayOrder, isCalendarLate, isCalendarPriority, isCalendarBirthday, lastDayOf, namedInCell, type CalendarEvent } from "../src/lib/calendar.ts";
import { SCOPES, setGoogleAliases, googleAliases, exactScopes, privateJson, pages, googleAlias, sanitizeEvent, aggregateCalendar, calendarRequest, importFeed, savedImports, safeText } from "../server/atlas-calendar.ts";
import { featureOff, resolveFeatures } from "../src/lib/instance-defs.ts";
import { calendarSandbox, installFixture, importedFixture, TOKEN, AGENT_KEY, stop } from "./calendar-sandbox.ts";

setGoogleAliases({ personal: "owner@example.invalid", work: "work@example.invalid" });
const ALIASES = googleAliases();
const range = { from: "2026-11-01", to: "2026-12-01" };
const school = { id: "term-upload", label: "Term", kind: "school-upload", status: "uploaded" as const };
const json = (v: any, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const credentials = () => ({ principal: ALIASES.personal, verified_scopes: SCOPES, writes_implemented: false, writer_calendar_allowlist: [], credentials: { scopes: SCOPES, token_uri: "https://oauth2.googleapis.com/token", client_id: "synthetic-client", client_secret: "synthetic-only", refresh_token: "synthetic-only" } });

function provider(mod: (u: URL) => any = () => undefined) {
  const calls: { url: string; method: string }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const u = new URL(String(input));
    calls.push({ url: u.origin + u.pathname, method: init?.method ?? "GET" });
    const changed = mod(u);
    if (changed) return changed;
    if (u.pathname === "/token") return json({ access_token: "fixture-access", scope: SCOPES.join(" "), token_type: "Bearer" });
    if (u.pathname === "/tokeninfo") return json({ scope: SCOPES.join(" "), aud: "synthetic-client" });
    if (u.pathname.endsWith("/profile")) return json({ emailAddress: ALIASES.personal });
    if (u.pathname.endsWith("/calendarList")) return json({ items: [{ id: "fixture-calendar", summary: "My calendar" }] });
    return json({ items: [{ id: "real-id-not-title", summary: "<b>Fixture day</b>", start: { date: "2026-11-06" }, end: { date: "2026-11-07" }, status: "confirmed" }] });
  };
  return { fetcher, calls };
}

test("student identifiers stay out of Calendar metadata; ordinary dates and prices survive", () => {
  for (const text of ["Student ID: 1234567", "Student_number=G0123456", "student # 8765432"]) assert(!safeText(text).match(/1234567|G0123456|8765432/));
  assert.equal(safeText("January 5, 2027 at 5:00 PM; $149/month"), "January 5, 2027 at 5:00 PM; $149/month");
});

test("strict civil validation, forward end-exclusive 1–93-day bound", () => {
  for (const [f, t] of [["2026-02-30", "2026-03-01"], ["2026-11-01", "2026-11-01"], ["2026-11-02", "2026-11-01"], ["2026-01-01", "2026-05-01"], ["1999-12-31", "2000-01-01"], ["2026-1-01", "2026-02-01"]]) assert.throws(() => rangeOf(f, t));
  assert.deepEqual(rangeOf("2026-01-01", "2026-04-04"), { from: "2026-01-01", to: "2026-04-04" });
  assert(civil("2028-02-29"));
  assert(!civil("2027-02-29"));
});

test("Pacific today: current, two digit, midnight and DST not host date", () => {
  assert.equal(pacificDay(new Date("2026-11-07T07:59:59Z")), "2026-11-06");
  assert.equal(pacificDay(new Date("2026-11-07T08:00:00Z")), "2026-11-07");
  assert.equal(pacificDay(new Date("2026-11-16T20:00:00Z")), "2026-11-16");
  assert.equal(pacificMidnight("2026-03-08"), "2026-03-08T08:00:00.000Z");
  assert.equal(pacificMidnight("2026-03-09"), "2026-03-09T07:00:00.000Z");
  assert.equal(pacificMidnight("2026-11-01"), "2026-11-01T07:00:00.000Z");
  assert.equal(pacificMidnight("2026-11-02"), "2026-11-02T08:00:00.000Z");
});

test("all-day civil ranges preserve exclusive end; timed midnight/dst overlaps", () => {
  const e = sanitizeEvent({ id: "a", title: "Days", start: "2026-11-01", end: "2026-11-03", allDay: true }, school)!;
  assert(eventOn(e, "2026-11-01"));
  assert(eventOn(e, "2026-11-02"));
  assert(!eventOn(e, "2026-11-03"));
  assert(!inWindow(e, { from: "2026-11-03", to: "2026-11-04" }));
  const timed = { ...e, allDay: false, start: "2026-11-02T07:30:00Z", end: "2026-11-02T08:30:00Z" };
  assert(eventOn(timed, "2026-11-01"));
  assert(eventOn(timed, "2026-11-02"));
  const ending = { ...timed, end: "2026-11-02T08:00:00Z" };
  assert(!eventOn(ending, "2026-11-02"));
});

test("generic priority, milestone, and checkoff completionKey metadata", () => {
  const src = { id: "owner-tasks", label: "Tasks", kind: "task", status: "uploaded" as const };
  const req = sanitizeEvent({ id: "r1", title: "Required briefing", start: "2026-11-10", allDay: true, category: "confirmed", busy: true, priority: "required" }, src)!;
  const bday = sanitizeEvent({ id: "b1", title: "Sam's birthday", start: "2026-11-10", allDay: true, category: "reference", busy: false, milestone: "birthday" }, src)!;
  const plain = sanitizeEvent({ id: "p1", title: "Routine note", start: "2026-11-10", allDay: true, category: "optional", busy: false }, src)!;
  assert.equal(isCalendarPriority(req), true);
  assert.equal(isCalendarBirthday(bday), true);
  assert.ok(req.completionKey && req.completionKey.endsWith("/2026-11-10"));
  assert.deepEqual(calendarPriority([plain, bday, req]).map((e) => e.title), ["Required briefing", "Sam's birthday", "Routine note"]);
});

const thing = (title: string, more: Partial<CalendarEvent>): CalendarEvent => ({ id: title, title, start: "2026-11-10", allDay: true, sourceId: "s", sourceLabel: "S", kind: "os", category: "confirmed", busy: false, ...more });
test("the agenda's last day follows the month's rule: what ends at midnight isn't on the next day", () => {
  const at = (start: string, end?: string, allDay = false) => ({ ...thing("Late shift", { start, end, allDay }) });
  for (const [e, last] of [
    [at("2026-12-24T23:00:00-08:00", "2026-12-25T00:00:00-08:00"), "2026-12-24"],
    [at("2026-12-25T07:00:00Z", "2026-12-25T08:00:00Z"), "2026-12-24"], // (the same hour, written in UTC)
    [at("2026-12-24T23:00:00-08:00", "2026-12-25T00:30:00-08:00"), "2026-12-25"],
    [at("2026-12-25T00:00:00-08:00", "2026-12-25T00:00:00-08:00"), "2026-12-25"], // (no length: on the day it starts)
    [at("2026-12-25T00:00:00-08:00"), "2026-12-25"],
    [at("2026-11-01T22:00:00-08:00", "2026-11-02T00:00:00-08:00"), "2026-11-01"], // (the night the clocks change)
    [at("2026-12-24", "2026-12-25", true), "2026-12-24"],
    [at("2026-12-24", undefined, true), "2026-12-24"],
  ] as const) {
    assert.equal(lastDayOf(e), last, `${e.start} to ${e.end}`);
    assert(eventOn(e, last), "on its last day in the month");
    assert(!eventOn(e, addDays(last, 1)), "and not on the day after");
  }
});

test("a day's things in order: what matters most, all day, by the clock whatever zone it's written in, and a break last", () => {
  const items = [
    thing("Break", { start: "2026-11-08", end: "2026-11-20" }),
    thing("Noon", { allDay: false, start: "2026-11-10T20:00:00Z" }),
    thing("Nine", { allDay: false, start: "2026-11-10T09:00:00-08:00" }),
    thing("Visit", { end: "2026-11-12" }),
    thing("Must", { allDay: false, start: "2026-11-10T17:00:00-08:00", priority: "required" }),
  ];
  assert.deepEqual(dayOrder(items).map((e) => e.title), ["Must", "Visit", "Nine", "Noon", "Break"]);
  assert.deepEqual(items.map((e) => e.title), ["Break", "Noon", "Nine", "Visit", "Must"], "the list it was given is left alone");
});
test("late: due, past, and not ticked; an appointment that's over isn't", () => {
  const now = Date.parse("2026-11-10T12:00:00-08:00"), late = (e: CalendarEvent, done = false) => isCalendarLate(e, done, "2026-11-10", now);
  const due = (more: Partial<CalendarEvent>) => thing("Due", { category: "deadline", ...more });
  assert.equal(late(due({ start: "2026-11-09" })), true);
  assert.equal(late(due({ start: "2026-11-10" })), false, "due today isn't late yet");
  assert.equal(late(due({ start: "2026-11-08", end: "2026-11-11" })), false, "its last day is today");
  assert.equal(late(due({ allDay: false, start: "2026-11-10T11:59:00-08:00" })), true);
  assert.equal(late(due({ allDay: false, start: "2026-11-10T20:01:00Z" })), false);
  assert.equal(late(due({ start: "2026-11-09" }), true), false, "ticked off");
  assert.equal(late(thing("Call", { allDay: false, start: "2026-11-09T09:00:00-08:00" })), false);
});
test("a month cell names what fits, three at most, and keeps a line for how many more", () => {
  assert.deepEqual([0, 1, 3, 4, 6].map((n) => namedInCell(n, 5)), [0, 1, 3, 3, 3]);
  assert.deepEqual([1, 3, 4].map((n) => namedInCell(n, 3)), [1, 3, 2], "three fit; four are two and +2");
  assert.deepEqual([1, 2, 3].map((n) => namedInCell(n, 2)), [1, 2, 1]);
  assert.deepEqual([0, 1, 3].map((n) => namedInCell(n, 0)), [0, 0, 0]);
});

test("previous-state nav installs only Calendar below Home above Crew; later preferences preserved", () => {
  assert.deepEqual(calendarNav(["command", "agents", "school"], ["settings"], "calendar", "command", "agents"), { top: ["command", "calendar", "agents", "school"], bottom: ["settings"] });
  const custom = { top: ["agents", "school"], bottom: ["calendar", "settings"] };
  assert.deepEqual(calendarNav(custom.top, custom.bottom, "calendar", "command", "agents"), custom);
});

test("feature route registered independently of Crew", () => {
  const f = resolveFeatures({ calendar: false });
  assert(featureOff("/os/api/atlas/calendar", f));
  assert(featureOff("/os/api/atlas/calendar/checkoffs", f));
  assert(!featureOff("/os/api/atlas/calendar", resolveFeatures({ calendar: true, crew: false })));
});

test("owner gate denies unauthenticated/agents/family/caller/viewer/traversal/writes", () => {
  const req = { method: "GET", url: "/os/api/atlas/calendar?from=2026-11-01&to=2026-12-01", headers: {} };
  for (const role of [null, "viewer", "family", "caller", "agent"]) assert.equal(calendarRequest(req, role, true), 403);
  assert.equal(calendarRequest({ ...req, headers: { authorization: "Bearer synthetic-only" } }, "owner", true), 403);
  assert.equal(calendarRequest({ ...req, url: "/os/api/atlas/../atlas/calendar" }, "owner", true), 400);
  assert.equal(calendarRequest({ ...req, method: "POST" }, "owner", true), 405);
  assert.equal(calendarRequest(req, "owner", false), 404);
  assert.equal(calendarRequest(req, "owner", true), 200);
});

test("imports force reference/free and email review/free; no paths/raw payload", () => {
  const imp = importedFixture();
  imp.events[0].title = "<b>Term</b> /home/private/secret access_token=canary";
  (imp.events[0] as any).rawMail = "private raw canary";
  (imp as any).provenance = { path: "/home/canary" };
  const result = importFeed(imp, range);
  assert.equal(result.events[0].category, "reference");
  assert.equal(result.events[0].busy, false);
  assert.equal(result.events[1].category, "needs-review");
  assert.equal(result.events[1].busy, false);
  assert(!JSON.stringify(result).includes("/home/"));
  assert(!JSON.stringify(result).includes("rawMail"));
  assert(!JSON.stringify(result).includes("access_token"));
});

test("secret/OTP/newsletter email material cannot become an event", () => {
  for (const title of ["Your verification code", "One-time password", "Newsletter", "Security code", "OTP"]) {
    assert.equal(sanitizeEvent({ id: "mail", title, start: "2026-11-06", allDay: true }, { ...school, kind: "email" }), null);
  }
});

test("dedup uses actual source+identity, not titles; failure/pending explicit", async () => {
  const imp = importedFixture();
  imp.events.push({ ...imp.events[0] });
  imp.events.push({ ...imp.events[0], id: "different-identity" });
  const result = await aggregateCalendar(range, () => imp, [{ id: "os-broken", label: "Failed native", enabled: true, read: () => { throw Error("/home/token secret"); } }], async () => { throw Error("Bearer private"); });
  assert.equal(result.events.length, 3);
  assert(result.sources.some((s) => s.id === "os-broken" && s.status === "error"));
  assert.equal(result.errors.length, 3);
  assert(!JSON.stringify(result).includes("/home/"));
  assert(!JSON.stringify(result).includes("Bearer"));
});

test("missing imports stay clean; invalid imports raise explicit errors; no invented dates", async () => {
  const google = async () => ({ sources: [], events: [], errors: [], calendarCount: 0 });
  const f = await aggregateCalendar(range, () => { throw Object.assign(Error("missing"), { code: "ENOENT" }); }, [], google);
  assert.equal(f.events.length, 0);
  assert.equal(f.errors.length, 0);
  const bad = await aggregateCalendar(range, () => ({ version: 1, generatedAt: "no" }), [], google);
  assert(bad.errors.some((e) => e.code === "imports_unavailable"));
});

test("private storage rejects public permissions, symlinks and hard links; no repair", () => {
  const dir = mkdtempSync(join(tmpdir(), "calendar-storage-"));
  try {
    chmodSync(dir, 0o700);
    const file = join(dir, "token.json");
    writeFileSync(file, "{}", { mode: 0o600 });
    assert.deepEqual(privateJson(file, dir), {});
    chmodSync(file, 0o644);
    assert.throws(() => privateJson(file, dir));
    chmodSync(file, 0o600);
    symlinkSync(file, join(dir, "link"));
    assert.throws(() => privateJson(join(dir, "link"), dir));
    chmodSync(dir, 0o755);
    assert.throws(() => privateJson(file, dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exact narrow scope set: broader/missing grants refused before network", async () => {
  exactScopes([...SCOPES].reverse());
  for (const scopes of [SCOPES.slice(1), [...SCOPES, "https://www.googleapis.com/auth/calendar"], ["https://mail.google.com/"]]) {
    assert.throws(() => exactScopes(scopes));
    const c = credentials();
    c.verified_scopes = scopes;
    const p = provider();
    await assert.rejects(googleAlias("personal", range, { read: () => c, fetch: p.fetcher }));
    assert.equal(p.calls.length, 0);
  }
});

test("fixed alias and expected principal fail before network", async () => {
  const p = provider();
  await assert.rejects(googleAlias("../personal" as any, range, { read: credentials, fetch: p.fetcher }));
  const c = credentials();
  c.principal = ALIASES.work;
  await assert.rejects(googleAlias("personal", range, { read: () => c, fetch: p.fetcher }));
  assert.equal(p.calls.length, 0);
});

test("live principal, issued scope and client mismatch refused before calendar reads", async () => {
  for (const mod of [
    (u: URL) => u.pathname.endsWith("/profile") ? json({ emailAddress: "someone-else@example.invalid" }) : undefined,
    (u: URL) => u.pathname === "/tokeninfo" ? json({ aud: "wrong", scope: SCOPES.join(" ") }) : undefined,
    (u: URL) => u.pathname === "/token" ? json({ access_token: "fixture", token_type: "Bearer", scope: "https://www.googleapis.com/auth/calendar" }) : undefined,
  ]) {
    const p = provider(mod);
    await assert.rejects(googleAlias("personal", range, { read: credentials, fetch: p.fetcher }));
    assert(!p.calls.some((c) => c.url.includes("/calendar/v3")));
  }
});

test("bounded provider pages reject loops and over-limit rather than silently truncate", async () => {
  await assert.rejects(pages(async () => ({ items: [], nextPageToken: "same" }), 4, 10));
  await assert.rejects(pages(async () => ({ items: [1, 2], nextPageToken: "next" }), 1, 10));
  await assert.rejects(pages(async () => ({ items: [1, 2] }), 3, 1));
  assert.deepEqual(await pages(async () => ({ items: [1] }), 3, 3), [1]);
});

test("Google bridge issues only refresh POST and resource GET, range and no raw ids exposed", async () => {
  const p = provider();
  const result = await googleAlias("personal", range, { read: credentials, fetch: p.fetcher });
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].title, "Fixture day");
  assert.equal(result.events[0].busy, true);
  assert(!result.events[0].id.includes("real-id"));
  assert(p.calls.every((c) => c.method === "GET" || (c.url === "https://oauth2.googleapis.com/token" && c.method === "POST")));
});

test("per-calendar failures retain successful calendars and mark incomplete source", async () => {
  const p = provider((u) => u.pathname.endsWith("/calendarList") ? json({ items: [{ id: "good", summary: "Good" }, { id: "bad", summary: "Bad" }] }) : u.pathname.includes("/bad/") ? json({}, 403) : undefined);
  const result = await googleAlias("personal", range, { read: credentials, fetch: p.fetcher });
  assert.equal(result.events.length, 1);
  assert.equal(result.sources.filter((s) => s.status === "error").length, 1);
  assert.equal(result.errors.length, 1);
});

test("Calendar view wired into App", () => {
  const root = resolve(import.meta.dirname, "..");
  const screens = readFileSync(join(root, "src/screens.tsx"), "utf8");
  assert.match(screens, /calendar: \{ Main: piece\(\(\) => from\.calendar\(\)\.then\(\(m\) => m\.CalendarMain\)\)/);
});

test("actual isolated server auth/roles/raw path/range/import/checkoffs; fence clean", { timeout: 120000 }, async () => {
  const run = await calendarSandbox();
  try {
    installFixture(run.box);
    const p = "/os/api/atlas/calendar?from=2026-11-01&to=2026-12-01";
    for (const cookie of ["", "fixture-viewer-00000000000000000000", "fixture-caller-00000000000000000000", "fixture-family-00000000000000000000"]) {
      const r = await fetch(run.box.base + p, { headers: cookie ? { cookie: "bwos=" + cookie } : {} });
      assert.equal(r.status, 403);
    }
    const a = await fetch(run.box.base + p, { headers: { authorization: "Bearer " + AGENT_KEY } });
    assert.equal(a.status, 403);
    const both = await run.client.raw("GET", p, undefined, { authorization: "Bearer " + AGENT_KEY });
    assert.equal(both.status, 403);
    const valid = await run.client.get(p);
    assert.equal(valid.status, 200);
    assert.equal(valid.data.events.length, 2);
    assert.ok(valid.data.events[0].completionKey);
    assert.equal(valid.data.capabilities.mailScanned, false);
    assert(valid.data.sources.some((s: any) => s.id === "google-personal" && s.status === "error"));
    assert(!JSON.stringify(valid.data).includes(run.box.dir));
    // Checkoffs roundtrip
    const key = valid.data.events[0].completionKey;
    const c0 = await run.client.get("/os/api/atlas/calendar/checkoffs");
    assert.equal(c0.status, 200);
    assert.deepEqual(c0.data.completed, []);
    const c1 = await run.client.raw("POST", "/os/api/atlas/calendar/checkoffs", { key, done: true }, { "content-type": "application/json", origin: run.box.base });
    assert.equal(c1.status, 200);
    const c2 = await run.client.get("/os/api/atlas/calendar/checkoffs");
    assert.deepEqual(c2.data.completed, [key]);
    assert.equal((await run.client.get("/os/api/atlas/calendar?from=2026-02-30&to=2026-03-20")).status, 400);
    assert.equal((await run.client.get(p + "&alias=personal")).status, 400);
    assert.equal((await run.client.get(p + "&from=2026-11-01")).status, 400);
    assert.equal((await run.client.post("/os/api/atlas/calendar", {})).status, 404);
    assert(!run.log().includes("CALENDAR_FENCE_VIOLATION"), run.log());
  } finally {
    await stop(run.child);
  }
});

test("school review markers remain unbooked review; unsafe source text and URLs minimized", () => {
  const item = sanitizeEvent({ id: "review", start: "2027-01-05", allDay: true, category: "needs-review", busy: true, title: "[TIME UNCONFIRMED] January 5, 2027, 5:00 PM PDT", description: "Confirm timezone and register; owner@example.invalid /home/private/source.pdf client_secret=\"canary\"", sourceUrl: "https://example.invalid/home/private/source.pdf" }, { ...school, label: "Term owner@example.invalid" })!;
  assert.equal(item.category, "needs-review");
  assert.equal(item.busy, false);
  assert(item.title.includes("5:00 PM PDT"));
  assert(!item.sourceUrl);
  assert(!JSON.stringify(item).includes("owner@example"));
  assert(!JSON.stringify(item).includes("canary"));
  assert(!JSON.stringify(item).includes("/home/"));
  for (const text of ["Bearer canary", "refresh_token=canary", "api_key:canary", "C:\\Users\\private\\file", "/Users/private/file", "file:///secret/path"]) assert(!safeText(text).includes("canary") && !safeText(text).includes("private/file"));
  assert.equal(sanitizeEvent({ id: "bad", start: "2026-11-06T99:00:00Z" }, school), null);
});

test("pending/error imports cannot imply successful reads or events; invalid identity fails closed", () => {
  const f = importedFixture();
  f.sources[0].status = "pending";
  assert.throws(() => importFeed(f, range));
  f.events = f.events.filter((e) => e.sourceId !== "term-upload");
  const result = importFeed(f, range);
  assert.equal(result.sources[0].lastSyncAt, undefined);
  const bad: any = importedFixture();
  bad.backendIdentity = { [bad.events[1].id]: { iCalUIDSha256: "not-a-hash", occurrenceStart: bad.events[1].start } };
  assert.throws(() => importFeed(bad, range));
});

test("UID+occurrence dedup prefers live Google; timezone equivalents match but different occurrences/titles survive", async () => {
  const uid = "synthetic-series@example.invalid";
  const sha = createHash("sha256").update(uid).digest("hex");
  const imp: any = importedFixture();
  imp.events = [
    { ...imp.events[1], id: "mail-one", start: "2026-11-06T14:00:00-08:00", end: "2026-11-06T14:30:00-08:00" },
    { ...imp.events[1], id: "mail-two", start: "2026-11-13T14:00:00-08:00", end: "2026-11-13T14:30:00-08:00" },
  ];
  imp.backendIdentity = Object.fromEntries(imp.events.map((e: any) => [e.id, { iCalUIDSha256: sha, occurrenceStart: e.start }]));
  const p = provider((u) => u.pathname.includes("/events") ? json({ items: [{ id: "live-one", iCalUID: uid, summary: "Different title", status: "confirmed", start: { dateTime: "2026-11-06T22:00:00Z" }, end: { dateTime: "2026-11-06T22:30:00Z" } }] }) : undefined);
  const g = await googleAlias("personal", range, { read: credentials, fetch: p.fetcher });
  const result = await aggregateCalendar(range, () => imp, [], async (alias) => alias === "personal" ? g : { sources: [], events: [], errors: [], calendarCount: 0 });
  assert.equal(result.events.length, 2);
  assert.equal(result.events.filter((e) => e.kind === "email").length, 1);
  assert(result.events.some((e) => e.start.startsWith("2026-11-13")));
  const wire = JSON.stringify(result);
  assert(!wire.includes(sha) && !wire.includes(uid) && !wire.includes("backendIdentity") && !wire.includes("occurrenceStart"));
  imp.events.push({ ...imp.events[0], id: "other-mailbox", sourceId: "email-work" });
  imp.sources.push({ ...imp.sources[1], id: "email-work" });
  imp.backendIdentity["other-mailbox"] = { iCalUIDSha256: sha, occurrenceStart: "2026-11-06T22:00:00Z" };
  const emails = await aggregateCalendar(range, () => imp, [], async () => ({ sources: [], events: [], errors: [], calendarCount: 0 }));
  assert.equal(emails.events.length, 2);
});

test("private import dependency: traversal, sibling root, directory symlink, hardlink and oversize fail without repair", () => {
  const dir = mkdtempSync(join(tmpdir(), "calendar-paths-"));
  chmodSync(dir, 0o700);
  try {
    const file = join(dir, "imports.json");
    writeFileSync(file, "{}", { mode: 0o600 });
    assert.deepEqual(savedImports(dir, file), {});
    assert.throws(() => savedImports(dir, "imports.json"));
    assert.throws(() => privateJson(join(dir, "..", "imports.json"), dir));
    assert.throws(() => privateJson(file, dir + "-sibling"));
    assert.throws(() => privateJson(file, dir, 1));
    linkSync(file, join(dir, "hard"));
    assert.throws(() => privateJson(file, dir));
    assert.equal(statSync(file).nlink, 2);
    symlinkSync(dir, join(dir, "dir-link"));
    assert.throws(() => privateJson(join(dir, "dir-link", "imports.json"), dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sourceNativeCLI boundary: disabled hooks never invoked; approved hooks read once; failures cannot leak details", async () => {
  const calls: string[] = [];
  const result = await aggregateCalendar(range, () => importedFixture(), [
    { id: "os-off", label: "Off", enabled: false, read: () => { throw Error("Disabled native hook invoked"); } },
    { id: "os-due", label: "OS tasks", enabled: true, read: () => { calls.push("read-existing-native"); return [{ id: "due", title: "Due", start: "2026-11-06", allDay: true, category: "deadline", busy: false }]; } },
    { id: "os-cli-unavailable", label: "OS mission hook", enabled: true, read: () => { calls.push("read-existing-native-failed"); throw Error("/home/private/cli stderr Bearer synthetic"); } },
  ], async () => ({ sources: [], events: [], errors: [], calendarCount: 0 }));
  assert.deepEqual(calls, ["read-existing-native", "read-existing-native-failed"]);
  assert.equal(result.events.filter((e) => e.kind === "task").length, 1);
  assert(result.sources.some((s) => s.id === "os-cli-unavailable" && s.status === "error"));
  assert(!JSON.stringify(result).includes("stderr"));
  assert.equal(result.capabilities.googleWrites, false);
});

test("actual disabled and auth-off fixture servers fail closed; unsupported methods and raw invalid paths denied", { timeout: 120000 }, async () => {
  for (const options of [{ calendar: false }, { authOff: true }]) {
    const run = await calendarSandbox(undefined, options);
    try {
      const res = await run.client.get("/os/api/atlas/calendar?from=2026-11-01&to=2026-12-01");
      assert.equal(res.status, options.calendar === false ? 404 : 403);
      assert(!run.log().includes("CALENDAR_FENCE_VIOLATION"));
    } finally {
      await stop(run.child);
    }
  }
  const run = await calendarSandbox();
  try {
    installFixture(run.box);
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
      const r = await run.client.raw(method, "/os/api/atlas/calendar");
      assert.notEqual(r.status, 200, method);
    }
    const paths = ["/os/api/atlas/%63alendar", "/os/api/atlas/calendar/../calendar", "/os/api/atlas/calendar%2f..%2fcalendar", "/os/api/atlas/calendar/", "/os/api/agent/atlas/calendar", "/os/api/atlas/calendar?from=2026-11-01&to=2026-12-01&path=/home/private"];
    for (const path of paths) {
      const code = await new Promise<number>((resolveCode, reject) => {
        const u = new URL(run.box.base);
        const req = request({ hostname: u.hostname, port: u.port, path, headers: { cookie: "bwos=" + TOKEN } }, (r) => { r.resume(); resolveCode(r.statusCode!); });
        req.on("error", reject);
        req.end();
      });
      assert.notEqual(code, 200, path);
    }
    assert(!run.log().includes("CALENDAR_FENCE_VIOLATION"));
  } finally {
    await stop(run.child);
  }
});

test("invalid imported source shapes fail closed; secret labels are not exported", () => {
  for (const source of [{ id: "Bad Id", kind: "email" }, { id: "good-id", kind: "unknown-kind" }, { id: "../escape", kind: "task" }]) {
    const f = importedFixture();
    Object.assign(f.sources[0], source);
    assert.throws(() => importFeed(f, range));
  }
  const f = importedFixture();
  f.sources[0].label = "Term api_key=canary passcode:canary";
  f.sources[0].detail = "Source /home/private/upload.pdf owner@example.invalid access_code=canary";
  assert(!JSON.stringify(importFeed(f, range)).includes("canary"));
  assert(!JSON.stringify(importFeed(f, range)).includes("owner@example"));
});
