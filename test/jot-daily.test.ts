// Jot → Don't forget, the daily list: the same items every day, ticked off per Los Angeles date, so everything starts
// over at 12:00 AM (DST days included) with no nightly job; late after its time; and a "not done yet" ping to a FAKE
// `hermes send` at most once per item per day, never when it's ticked off. The server's clock is moved with
// BWOS_JOT_CLOCK (tests only: a file holding an offset in ms).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";
import { clockOn, dailyState, dayKey, EVERY_DAY, fmtClock, fmtDays, goesTo, jotGoesTo, parseClock, shiftDay } from "../src/lib/when.ts";

const BRUCE = "100000000000000001";
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, hermesHome = "", clock = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 400)}`); await sleep(80); }
};
const setClock = (iso: string) => writeFileSync(clock, String(Date.parse(iso) - Date.now()));
const sent = () => (existsSync(join(hermesHome, "sent.log")) ? readFileSync(join(hermesHome, "sent.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const pings = (words: string) => sent().filter((s: any) => s.text.includes(words));
const item = async (id: string) => (await api.get("/os/api/jot?kind=dont-forget")).data.items.find((i: any) => i.id === id);
const boot = async () => { srv = await start(box, { BWOS_JOT_CLOCK: clock }); };

before(async () => {
  box = await sandbox();
  clock = join(box.dir, "clock");
  writeFileSync(clock, "0");
  hermesHome = join(box.dir, "fake-hermes-home");
  mkdirSync(hermesHome, { recursive: true });
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.jot = { remind: { via: "hermes", hermes: resolve(import.meta.dirname, "fixtures/fake-hermes.mjs"), hermesHome, to: "discord", mention: BRUCE, everySeconds: 1, retrySeconds: 1, maxAttempts: 3 } };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  await boot();
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

// ── the day and the clock (pure) ───────────────────────
test("the list's day is the Los Angeles date: it turns over at 12:00 AM, on DST days too, and a time is on the clock", () => {
  assert.equal(dayKey(new Date("2026-09-29T06:59:59Z")), "2026-09-28", "11:59:59 PM PDT");
  assert.equal(dayKey(new Date("2026-09-29T07:00:00Z")), "2026-09-29", "12:00 AM PDT");
  // spring forward, Sun Mar 8 2026: that midnight is PST, the next one PDT (a 23-hour day); 9:00 is 9:00 on the clock
  assert.equal(dayKey(new Date("2026-03-08T07:59:59Z")), "2026-03-07");
  assert.equal(dayKey(new Date("2026-03-08T08:00:00Z")), "2026-03-08");
  assert.equal(clockOn("2026-03-08", "09:00").toISOString(), "2026-03-08T16:00:00.000Z");
  assert.equal(dayKey(new Date("2026-03-09T06:59:59Z")), "2026-03-08");
  assert.equal(dayKey(new Date("2026-03-09T07:00:00Z")), "2026-03-09");
  // fall back, Sun Nov 1 2026: a 25-hour day, the repeated 1:30 AM included
  assert.equal(dayKey(new Date("2026-11-01T09:30:00Z")), "2026-11-01", "1:30 AM PST, the second one");
  assert.equal(dayKey(new Date("2026-11-02T07:59:59Z")), "2026-11-01");
  assert.equal(dayKey(new Date("2026-11-02T08:00:00Z")), "2026-11-02");
  assert.equal(clockOn("2026-11-01", "09:00").toISOString(), "2026-11-01T17:00:00.000Z");
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  assert.equal(shiftDay("2026-12-31", 1), "2027-01-01");

  const it = { time: "09:00", days: EVERY_DAY, createdAt: "2026-09-25T17:00:00Z" }; // made Fri Sep 25
  let s = dailyState(it, new Set(["2026-09-26", "2026-09-28"]), new Date("2026-09-28T15:59:00Z"));
  assert.deepEqual([s.today, s.on, s.doneToday, s.late], ["2026-09-28", true, true, false]);
  s = dailyState(it, new Set(["2026-09-26"]), new Date("2026-09-28T15:59:59Z"));
  assert.equal(s.late, false, "8:59:59 AM isn't late");
  s = dailyState(it, new Set(["2026-09-26"]), new Date("2026-09-28T16:00:30Z"));
  assert.equal(s.late, true, "9:00:30 AM and not done is late");
  assert.deepEqual(s.history.map((h) => h.state), ["new", "new", "new", "missed", "done", "missed", "late"]);
  assert.deepEqual(s.history.map((h) => h.day), ["2026-09-22", "2026-09-23", "2026-09-24", "2026-09-25", "2026-09-26", "2026-09-27", "2026-09-28"]);
  const weekdays = dailyState({ ...it, days: 62 }, new Set(), new Date("2026-09-27T18:00:00Z")); // Sun
  assert.deepEqual([weekdays.on, weekdays.late, weekdays.dueAt], [false, false, null], "not on today: never late");
  assert.deepEqual(weekdays.history.slice(-3).map((h) => h.state), ["missed", "off", "off"], "Fri missed; Sat and Sun are off days");
  assert.equal(dailyState({ ...it, time: null }, new Set(), new Date("2026-09-28T23:00:00Z")).late, false, "any time today is never late");

  assert.deepEqual(parseClock("take vitamins by 9am"), { time: "09:00", phrase: "by 9am", rest: "take vitamins" });
  assert.equal(parseClock("meds at 9")?.time, "09:00");
  assert.equal(parseClock("gym by 6")?.time, "18:00", "a bare 1–6 is the afternoon");
  assert.equal(parseClock("lunch at noon")?.time, "12:00");
  assert.equal(parseClock("lock up by midnight")?.time, "23:59", "by midnight is the end of the day");
  assert.equal(parseClock("walk the dog 7:30pm")?.time, "19:30");
  assert.equal(parseClock("buy 2 eggs"), null);
  assert.deepEqual([fmtClock("09:00"), fmtClock("18:30"), fmtClock("00:05"), fmtClock("12:00")], ["9:00 AM", "6:30 PM", "12:05 AM", "12:00 PM"]);
  assert.deepEqual([fmtDays(127), fmtDays(62), fmtDays(65), fmtDays(2 | 8 | 32)], ["Every day", "Weekdays", "Weekends", "Mon Wed Fri"]);
});

// ── midnight ───────────────────────────────────────────
test("ticked off at 11:58 PM, unticked at 12:00 AM — the night the clocks spring forward, a restart across midnight, and the 23-hour day after", async () => {
  setClock("2026-03-07T23:58:00-08:00"); // Sat, 11:58 PM PST
  const df = await api.post("/os/api/jot", { text: "Don't forget to lock the back door" });
  assert.equal(df.status, 200, JSON.stringify(df.data));
  assert.equal(df.data.kind, "dont-forget");
  assert.equal(df.data.text, "lock the back door");
  assert.deepEqual([df.data.daily.today, df.data.daily.doneToday, df.data.daily.time, df.data.daily.days, df.data.daily.ping], ["2026-03-07", false, null, EVERY_DAY, false]);
  let l = (await api.get("/os/api/jot?kind=dont-forget")).data;
  assert.equal(l.counts["dont-forget"], 1, "one left today");
  const ticked = (await api.patch(`/os/api/jot/${df.data.id}`, { done: true })).data;
  assert.equal(ticked.daily.doneToday, true);
  assert.ok(ticked.doneAt);
  assert.equal((await api.get("/os/api/jot")).data.counts["dont-forget"], 0);

  // the server is down over midnight; when it's back it's a new day and nothing is ticked
  await stop(srv);
  setClock("2026-03-08T00:00:30-08:00"); // Sun, 12:00:30 AM PST
  await boot();
  let it = await item(df.data.id);
  assert.deepEqual([it.daily.today, it.daily.doneToday, it.doneAt], ["2026-03-08", false, null]);
  assert.deepEqual(it.daily.history.slice(-2).map((h: any) => [h.day, h.state]), [["2026-03-07", "done"], ["2026-03-08", "open"]]);
  l = (await api.get("/os/api/jot?kind=dont-forget")).data;
  assert.equal(l.counts["dont-forget"], 1);
  assert.equal(l.today, "2026-03-08");

  // Sunday is 23 hours long: 11:30 PM PDT is still Sunday; 12:00 AM PDT is Monday, unticked again
  await api.patch(`/os/api/jot/${df.data.id}`, { done: true });
  setClock("2026-03-08T23:30:00-07:00");
  assert.equal((await item(df.data.id)).daily.doneToday, true);
  setClock("2026-03-09T00:00:10-07:00");
  it = await item(df.data.id);
  assert.deepEqual([it.daily.today, it.daily.doneToday], ["2026-03-09", false]);
  assert.deepEqual(it.daily.history.slice(-3).map((h: any) => h.state), ["done", "done", "open"]);
  // un-ticking only touches today
  await api.patch(`/os/api/jot/${df.data.id}`, { done: true });
  await api.patch(`/os/api/jot/${df.data.id}`, { done: false });
  assert.deepEqual((await item(df.data.id)).daily.history.slice(-3).map((h: any) => h.state), ["done", "done", "open"]);
  // a missed day shows as missed
  setClock("2026-03-10T08:00:00-07:00");
  assert.deepEqual((await item(df.data.id)).daily.history.slice(-3).map((h: any) => h.state), ["done", "missed", "open"]);
  await api.del(`/os/api/jot/${df.data.id}`);
});

// ── late ───────────────────────────────────────────────
test("late: past its time on the clock (DST day) and not ticked off; not on one of its days is never late", async () => {
  setClock("2026-03-08T08:59:00-07:00"); // Sun Mar 8, 8:59 AM PDT
  const v = (await api.post("/os/api/jot", { kind: "dont-forget", text: "Vitamins", time: "09:00", ping: false })).data;
  assert.deepEqual([v.daily.time, v.daily.dueAt, v.daily.late], ["09:00", "2026-03-08T16:00:00.000Z", false]);
  const wk = (await api.post("/os/api/jot", { kind: "dont-forget", text: "Timesheet", time: "08:00", days: 62 })).data; // weekdays
  assert.deepEqual([wk.daily.on, wk.daily.late, wk.daily.dueAt], [false, false, null]);
  assert.equal((await api.get("/os/api/jot")).data.counts["dont-forget"], 1, "only what's on today counts");
  setClock("2026-03-08T09:00:30-07:00");
  assert.equal((await item(v.id)).daily.late, true);
  let sum = (await api.get("/os/api/jot/summary")).data.daily;
  assert.deepEqual([sum.today, sum.total, sum.done, sum.late.map((x: any) => x.id)], ["2026-03-08", 1, 0, [v.id]]);
  await api.patch(`/os/api/jot/${v.id}`, { done: true });
  assert.equal((await item(v.id)).daily.late, false, "ticked off: not late");
  sum = (await api.get("/os/api/jot/summary")).data.daily;
  assert.deepEqual([sum.done, sum.late.length], [1, 0]);
  // Monday: the weekday one is on, and late after 8:00
  setClock("2026-03-09T08:01:00-07:00");
  assert.deepEqual([(await item(wk.id)).daily.on, (await item(wk.id)).daily.late], [true, true]);
  assert.equal((await api.patch(`/os/api/jot/${wk.id}`, { days: 0 })).status, 400, "at least one day");
  assert.equal((await api.patch(`/os/api/jot/${wk.id}`, { time: "9am" })).status, 400, "HH:MM only");
  const anytime = (await api.patch(`/os/api/jot/${wk.id}`, { time: null })).data;
  assert.deepEqual([anytime.daily.time, anytime.daily.late], [null, false]);
  for (const x of [v, wk]) await api.del(`/os/api/jot/${x.id}`);
});

// ── the ping ───────────────────────────────────────────
test("not done by its time: Mira pings once for the day — never when ticked off, not again after a restart, not for a time already gone; again tomorrow", async () => {
  setClock("2026-09-28T08:59:57-07:00"); // Mon, 3 s to 9 AM
  const before = sent().length;
  const meds = (await api.post("/os/api/jot", { kind: "dont-forget", text: "Take the meds", time: "09:00" })).data;
  assert.equal(meds.daily.ping, true, "on by default when there's a time");
  const plants = (await api.post("/os/api/jot", { text: "don't forget to water the plants by 9am" })).data;
  assert.deepEqual([plants.kind, plants.text, plants.daily.time, plants.daily.ping], ["dont-forget", "water the plants", "09:00", true], "the time comes out of the words");
  await api.patch(`/os/api/jot/${plants.id}`, { done: true }); // done before 9: no ping
  const stretch = (await api.post("/os/api/jot", { kind: "dont-forget", text: "Stretch", time: "08:00" })).data; // 8:00 is gone already
  const quiet = (await api.post("/os/api/jot", { kind: "dont-forget", text: "Journal", time: "09:00", ping: false })).data;

  await until(() => pings("Take the meds").length, (n) => n === 1);
  const [p] = pings("Take the meds");
  assert.equal(p.text, `<@${BRUCE}> 📌 Don't forget: Take the meds — not ticked off yet (by 9:00 AM)`);
  assert.deepEqual(p.args, ["send", "--to", "discord", "--json", "--file", "-"]);
  const m = await until(() => item(meds.id), (i) => i.daily.pinged?.status === "sent");
  assert.ok(m.daily.pinged.sentAt);
  await sleep(2200);
  assert.equal(pings("Take the meds").length, 1, "once");
  assert.equal(pings("water the plants").length, 0, "never when it's ticked off");
  assert.equal(pings("Stretch").length, 0, "a time already gone when it was set doesn't ping at once");
  assert.equal(pings("Journal").length, 0, "ping off");
  assert.equal((await item(stretch.id)).daily.pinged, null);
  // ticking it off after the ping, un-ticking, editing the time: still one for today
  await api.patch(`/os/api/jot/${meds.id}`, { done: true });
  await api.patch(`/os/api/jot/${meds.id}`, { done: false });
  await api.patch(`/os/api/jot/${meds.id}`, { time: "09:00" });
  await stop(srv);
  await boot();
  await sleep(2500);
  assert.equal(pings("Take the meds").length, 1, "not again after a restart, whatever changed");

  // tomorrow is a new day: 9:00:05 AM Tue, the server was busy (or down) at 9:00 — each one not done pings once
  setClock("2026-09-29T09:00:05-07:00");
  await until(() => [pings("Take the meds").length, pings("water the plants").length, pings("Stretch").length], (n) => n.join() === "2,1,1");
  await sleep(2200);
  assert.deepEqual([pings("Take the meds").length, pings("water the plants").length, pings("Stretch").length, pings("Journal").length], [2, 1, 1, 0]);
  assert.match(pings("Stretch")[0].text, /by 8:00 AM/);

  // a clear failure is retried (same day, still not done); a tick-off in between stops the retry
  setClock("2026-09-30T08:59:58-07:00");
  writeFileSync(join(hermesHome, "fail"), "1 1 Discord send failed: 503 Service Unavailable");
  await api.patch(`/os/api/jot/${plants.id}`, { done: true });
  await api.patch(`/os/api/jot/${stretch.id}`, { done: true });
  const retried = await until(() => item(meds.id), (i) => i.daily.pinged?.status === "sent", 10_000);
  assert.equal(pings("Take the meds").length, 4, "one failed try + one that went through");
  assert.equal(retried.daily.pinged.error, null);
  for (const x of [plants, stretch]) assert.equal((await api.patch(`/os/api/jot/${x.id}`, { ping: false })).data.daily.ping, false);
  writeFileSync(join(hermesHome, "fail"), "1 1 Discord send failed: 503 Service Unavailable");
  setClock("2026-10-01T09:00:00-07:00");
  const failing = await until(() => item(meds.id), (i) => i.daily.pinged?.status === "retrying");
  assert.match(failing.daily.pinged.error, /503/);
  await api.patch(`/os/api/jot/${meds.id}`, { done: true });
  await sleep(2500);
  assert.equal(pings("Take the meds").length, 5, "ticked off before the retry: no second try");
  assert.equal(sent().length - before, 5 + 1 + 1, "and nothing else was sent (plants and stretch: Tuesday only)");
  for (const x of [meds, plants, stretch, quiet]) await api.del(`/os/api/jot/${x.id}`);
});

test("a ping cut off mid-send by a crash isn't sent again that day", async () => {
  setClock("2026-10-03T08:59:59-07:00");
  writeFileSync(join(hermesHome, "slow"), "6000");
  const x = (await api.post("/os/api/jot", { kind: "dont-forget", text: "Pay the sitter", time: "09:00" })).data;
  await until(() => pings("Pay the sitter").length, (n) => n === 1);
  srv.kill("SIGKILL"); // the server dies while hermes is still "sending"
  await new Promise((r) => srv.once("exit", r));
  writeFileSync(join(hermesHome, "slow"), "0");
  await boot();
  const it = await until(() => item(x.id), (i) => i.daily.pinged?.status === "failed");
  assert.match(it.daily.pinged.error, /interrupted/);
  await sleep(2000);
  assert.equal(pings("Pay the sitter").length, 1, "at most once");
  await api.del(`/os/api/jot/${x.id}`);
});

test("whatever turns a delivery on says where it goes first, and waits when that isn't known", () => {
  const on = { ready: true, target: "the team channel" }, off = { ready: false, target: "" };
  const says = (words: string) => ({ words, wait: false }), waits = { words: "Where it goes isn't known yet", wait: true };
  // the box and the daily form
  assert.deepEqual(jotGoesTo("remind", on, null, false), says("Goes to the team channel when it's due"));
  assert.deepEqual(jotGoesTo("dont-forget", on, "09:00", true), says("Goes to the team channel if it's late"));
  assert.deepEqual(jotGoesTo("dont-forget", on, null, false), says("Late ones go to the team channel"), "it has no time yet, so it can't be late itself");
  assert.deepEqual(jotGoesTo("dont-forget", on, "09:00", false), says(""), "its ping is switched off");
  // the row menus, Snooze and Send again
  assert.deepEqual(goesTo(on), says("Goes to the team channel"));
  // nothing is sent from here: no place is made up, and nothing is held back
  for (const x of [goesTo(off), jotGoesTo("remind", off, null, false), jotGoesTo("dont-forget", off, "09:00", true)]) assert.deepEqual(x, says(""));
  // not read yet, or it couldn't be: said, and held back
  for (const lost of [undefined, null, { ready: true, target: "" }]) {
    for (const x of [goesTo(lost), jotGoesTo("remind", lost, null, false), jotGoesTo("dont-forget", lost, "09:00", true)]) assert.deepEqual(x, waits);
    // what's never sent isn't held back by it
    for (const k of ["note", "task", "clip"] as const) assert.deepEqual(jotGoesTo(k, lost, "09:00", true), says(""), k);
    for (const [time, ping] of [[null, false], [null, true], ["09:00", false]] as const) assert.deepEqual(jotGoesTo("dont-forget", lost, time, ping), says(""));
  }
});

test("Jot's page: nothing schedules a delivery without its place", () => {
  const src = readFileSync(new URL("../src/views/jot.tsx", import.meta.url), "utf8").split("\n");
  const lines = (what: RegExp) => src.filter((l) => what.test(l));
  // every menu line that makes a reminder or switches a ping on is made by sending(), which names the place or waits
  const menus = lines(/upd\(\{ (kind: "remind"|ping: true)/);
  assert.equal(menus.length, 3, "a row's reminder, a sticky's reminder, a daily one's ping");
  for (const l of menus) assert.match(l, /sending\(\{/, l.trim());
  // Snooze (its place is in the menu's title), Send again and Save wait for it
  for (const l of lines(/upd\(\{ dueAt/)) assert.match(l, /disabled: goes\.wait/, l.trim());
  assert.equal(lines(/title=\{goes\.words \? `Snooze · \$\{goes\.words\}`/).length, 1);
  for (const l of lines(/\/retry`/)) assert.match(l, /disabled=\{goes\.wait\}/, l.trim());
  assert.equal(lines(/if \(goes\.wait\) \{ toast/).length, 1, "the Enter key in the box");
  // a kind change never brings an old ping back on by itself
  for (const l of lines(/"dont-forget"\] as JotKind\[\]\)\.map|KINDS\.filter\(/)) assert.match(l, /becomes\(k\)/, l.trim());
});

test("made a note and then a daily one again: its old time is kept, its ping stays off until it's switched on", async () => {
  setClock("2026-10-05T08:00:00-07:00");
  const x = (await api.post("/os/api/jot", { kind: "dont-forget", text: "Call the clinic", time: "09:00" })).data;
  assert.equal(x.daily.ping, true);
  await api.patch(`/os/api/jot/${x.id}`, { kind: "note" });
  const back = (await api.patch(`/os/api/jot/${x.id}`, { kind: "dont-forget", ping: false })).data; // (what the page sends)
  assert.deepEqual([back.daily.time, back.daily.ping], ["09:00", false]);
  setClock("2026-10-05T09:00:05-07:00");
  await sleep(2500);
  assert.equal(pings("Call the clinic").length, 0);
  await api.del(`/os/api/jot/${x.id}`);
});

test("delivery off: nothing is sent, and the list still works", async () => {
  await stop(srv);
  srv = await start(box, { BWOS_JOT_CLOCK: clock, BWOS_REMIND_VIA: "off" });
  setClock("2026-10-02T08:59:58-07:00");
  const before = sent().length;
  const x = (await api.post("/os/api/jot", { kind: "dont-forget", text: "Feed the fish", time: "09:00" })).data;
  await sleep(3000);
  assert.equal(sent().length, before);
  assert.equal((await item(x.id)).daily.late, true);
  assert.equal((await api.get("/os/api/jot?kind=dont-forget")).data.delivery.via, "off");
  await api.del(`/os/api/jot/${x.id}`);
});
