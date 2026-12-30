// The Schedules phone page, and `os.areas` / `os.page` over the phone line itself, against a throwaway OS with a
// made-up crew's jobs (test/phone-pages/schedules.ts). See the same pages with: node scripts/phone-page.ts schedules
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, FAKE_KEY, JOBS } from "./phone-pages/schedules.ts";
import { addDays, dayOf } from "../src/lib/family.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
/** An instant in the words the phone uses for one a day or so away ("Today 3:00 PM", "Tomorrow 4:49 AM"), worked out here
 *  in the demo OS's zone (phone-pages/demo.ts) as it is now. */
function soon(iso: string) {
  const TZ = "America/Los_Angeles", at = Date.parse(iso), today = dayOf(Date.now(), TZ), day = dayOf(at, TZ);
  const word = day === today ? "Today" : day === addDays(today, 1) ? "Tomorrow" : day;
  return `${word} ${new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(at)}`;
}
const plain = (words: string[]) => { for (const line of words) assert.doesNotMatch(line, /\d{4}-\d\d-\d\dT|\berror\b|Traceback|no_agent|\bok\b|failing|every \d+m\b/i, line); };

test("os.areas lists places with their shelf, says which have a page, and keeps the older fields", async () => {
  const res = await os.call("os.areas");
  assert.ok(res.ok);
  assert.equal(res.r.pages, 1);
  const areas = new Map(res.r.areas.map((area) => [area.id, area]));
  assert.deepEqual(areas.get("schedules"), { id: "schedules", name: "Schedules", note: "1 job needs a look",
    alert: true, locked: false, open: "page", screen: null, group: "Crew", page: true, icon: "calendar-clock", fact: "1 job needs a look" });
  assert.deepEqual(areas.get("jot"), { id: "jot", name: "Jot", note: "No jots",
    alert: false, locked: false, open: "page", screen: null, group: "Notes", icon: "notebook-pen", fact: "No jots" });
  assert.deepEqual([areas.get("crew")!.name, areas.get("crew")!.fact], ["Crew", "2 agents"]);
  // Rooms has no page: the app shows rooms in its own Crew screen, and the OS says so in the fields every build knows
  assert.deepEqual(areas.get("rooms"), { id: "rooms", name: "Rooms", note: "No rooms", alert: false, locked: false, open: "screen", screen: "crew", group: "Crew", icon: "messages-square", fact: "No rooms" });
  for (const hidden of ["vault", "terminal", "spotify", "demo", "notifications", "spaces", "appLine", "crewSearch", "googleImages", "youtube", "sendModes", "calendar"])
    assert.equal(areas.has(hidden), false, hidden);
  assert.deepEqual([...new Set(res.r.areas.map((area) => area.group))], ["Work", "Crew", "Content", "Files", "Notes", "More"]);
  // a tab bar slot may name a place, and nothing that is not one
  assert.ok((await os.call("tabs.set", { tabs: [{ kind: "area", area: "schedules" }, { kind: "record" }] })).ok);
  assert.equal((await os.call("tabs.set", { tabs: [{ kind: "area", area: "vault" }] })).ok, false);
});

test("the list: what needs a look first, then who runs what, in words", async () => {
  const page = await os.page("schedules");
  assert.deepEqual([page.v, page.title, page.every], [1, "Schedules", 60]);
  assert.match(page.sub!, /^\d+ jobs on · 1 needs a look$/);
  assert.deepEqual(page.tabs!.map((tab) => [tab.label, tab.path, tab.on]), [["On", "", true], ["Paused or Off", "off", false]]);
  assert.equal(page.tabs![1].count, 1);
  assert.deepEqual(page.search, { hint: "Find a job" });
  const labels = blocksOf(page, "section").map((block) => block.label);
  assert.deepEqual(labels.slice(0, 3), ["Needs a Look", "Juno", "Tomas"]);
  assert.equal(labels.includes("System · timers"), false, "this computer's own timers are not in the made-up OS");
  assert.deepEqual(blocksOf(page, "section")[0], { kind: "section", label: "Needs a Look", count: "1", alert: true });
  const rows = blocksOf(page, "row"), failed = rows[0];
  assert.deepEqual({ ...failed, sub: "" }, { kind: "row", title: "Lantern order sweep", id: "hermes/default.bbbbbbbbbbb2", sub: "", value: "Failed 3 times",
    lead: { dot: "alert" }, tone: "alert", open: { path: "job/hermes/default.bbbbbbbbbbb2" } });
  assert.match(failed.sub!, /^Last ran (Today|Yesterday) \d+:\d\d [AP]M · next (Today|Tomorrow) \d+:\d\d [AP]M$/);
  const digest = rows.find((item) => item.title === "Morning bakery digest")!;
  assert.deepEqual([digest.lead, digest.value, digest.tone], [{ dot: "good" }, undefined, undefined]);
  assert.match(rows.find((item) => item.title === "Flyer print check")!.sub!, /^Has not run yet · next /);
  assert.equal(rows.some((item) => item.title === "Millbrook invoice labels"), false);
  plain(wordsOf({ ...page, blocks: page.blocks.map((block) => block.kind === "row" ? { ...block, id: "", open: undefined } : block) }));
});

test("the tab, the search box and a page that is not there", async () => {
  const off = await os.page("schedules", { path: "off" });
  assert.deepEqual(blocksOf(off, "row").map((item) => [item.title, item.value, item.tone, item.lead]), [["Millbrook invoice labels", "Paused", "quiet", { dot: "quiet" }]]);
  assert.equal(off.tabs![1].on, true);
  const found = await os.page("schedules", { q: "LANTERN" });
  assert.deepEqual(blocksOf(found, "row").map((item) => item.title), ["Lantern order sweep"]);
  const none = await os.page("schedules", { q: "no such job" });
  assert.deepEqual([none.blocks.length, none.empty], [0, "No job matches that."]);
  await refused(os.page("schedules", { path: "nowhere" }), "not-found");
  await refused(os.page("schedules", { path: "job/hermes/default.zzzzzzzzzzz9" }), "not-found", /no longer on your OS/);
  await refused(os.page("schedules", { path: "job/hermes/..%2F..%2Fjobs" }), "not-found");
  await refused(os.page("schedules", { act: { id: "pause", row: "hermes/default.aaaaaaaaaaa1" } }), "failed", /out of date/);
});

test("one job: its facts in words and what is coming up; never what it is asked to do, why it is paused or what a run answered", async () => {
  const failed = await os.page("schedules", { path: "job/hermes/default.bbbbbbbbbbb2" });
  assert.deepEqual([failed.title, failed.sub], ["Lantern order sweep", "Tomas · Every hour"]);
  assert.deepEqual(failed.blocks[0], { kind: "card", title: "The last run failed", tone: "alert", body: "It has failed 3 times in a row. Open Schedules on your OS to see what went wrong." });
  assert.ok(!wordsOf(failed).join("\n").includes("Traceback"), "the raw error stays on the OS");

  const expected = soon(JOBS[0].next_run_at!), page = await os.page("schedules", { path: "job/hermes/default.aaaaaaaaaaa1" }), expectedAfter = soon(JOBS[0].next_run_at!);
  const facts = Object.fromEntries(blocksOf(page, "fields")[0].items.map((item) => [item.label, item.value]));
  assert.deepEqual({ ...facts, "Last run": "", "Next run": "" }, { Runs: "Every 24 hours", "Run by": "Juno", "What it is": "A job an agent does", "Right now": "On",
    "Last run": "", "Next run": "", "Has run": "66 times", "Sends its result to": "Discord · #daily-digest" });
  // five hours on: today, or tomorrow when the test runs after 7 PM in the OS's zone (until 2026-12-05 it said only Today)
  assert.ok([expected, expectedAfter].includes(facts["Next run"]), `${facts["Next run"]}, not ${expected}`);
  // its prompt and its runs are private history: neither is on the phone, covered or not
  assert.deepEqual(blocksOf(page, "text").map((block) => block.text), ["What it is asked to do and what its runs answered are in Schedules on your OS."]);
  assert.deepEqual(blocksOf(page, "section").map((block) => block.label), ["Coming Up"]);
  assert.equal(blocksOf(page, "row").filter((item) => item.open).length, 0, "no run to open");
  assert.doesNotMatch(JSON.stringify([page, failed]), /inbox|digest\.|scraper|redacted|refused the key|Nadia|Priya/);
  assert.ok(!JSON.stringify([page, failed]).includes(FAKE_KEY));

  const paused = await os.page("schedules", { path: "job/hermes/default.ccccccccccc3" });
  const why = Object.fromEntries(blocksOf(paused, "fields")[0].items.map((item) => [item.label, item.value]));
  assert.match(why["Right now"], /^Paused since /);
  assert.deepEqual([why["Why it is paused"], why["Next run"], why["What it is"]], [undefined, "None while it is off", "A script"]);
  assert.doesNotMatch(JSON.stringify(paused), /new sign-in|label_invoices/);

  // a run's own page is gone: nothing a phone names is ever opened as a run file
  for (const path of ["job/hermes/default.aaaaaaaaaaa1/run/2026-11-26_15-04-05.md", "job/hermes/default.aaaaaaaaaaa1/run/..%2F..%2Fjobs.json", "job/hermes/default.aaaaaaaaaaa1/run"])
    await refused(os.page("schedules", { path }), "not-found");
});

test("a line of the crontab is named for what it is, never by its command, on the list, its page, the search and the OS tab", async () => {
  const secret = "MADEUPtoken1234567890abcdef";
  const cron = await phone({ ...demo, seed(box) {
    demo.seed!(box);
    writeFileSync(join(box.dir, "bin", "crontab"), `#!/bin/sh\necho '*/5 * * * * /usr/local/bin/push-orders --to nadia --api-token=${secret}'\n`, { mode: 0o755 });
  } });
  try {
    const list = await cron.page("schedules");
    const line = blocksOf(list, "row").find((item) => item.id?.startsWith("system/crontab."))!;
    assert.equal(line.title, "A command on this computer");
    const one = await cron.page("schedules", { path: (line.open as { path: string }).path });
    assert.equal(one.title, "A command on this computer");
    const all = JSON.stringify([list, one, await cron.areas(), await cron.page("schedules", { path: "off" })]);
    assert.doesNotMatch(all, /push-orders|nadia|api-token|usr\/local/);
    assert.ok(!all.includes(secret));
    for (const q of ["push-orders", "nadia", secret, "api-token"]) assert.deepEqual(blocksOf(await cron.page("schedules", { q }), "row"), [], `a search for "${q}" finds nothing`);
    assert.equal(blocksOf(await cron.page("schedules", { q: "command" }), "row").length, 1, "it is found by the words it is shown under");
  } finally { await cron.stop(); }
});

test("a page is this phone's own download, and stops when its area is switched off", async () => {
  const res = await os.call("os.page", { area: "schedules" });
  assert.ok(res.ok && "transfer" in res.r);
  const transfer = (res.r as { transfer: string }).transfer;
  assert.equal(JSON.parse((await os.pull(transfer)).toString()).title, "Schedules");
  for (const bad of [{ area: "nowhere" }, { area: "vault" }, { area: "schedules", path: "x".repeat(301) }, { area: "schedules", q: "x".repeat(201) }, { area: "schedules", act: { id: "" } }, { area: 5 }]) {
    const answer = await os.call("os.page", bad);
    assert.equal(answer.ok, false, JSON.stringify(bad).slice(0, 60));
  }
  const noPage = await os.call("os.page", { area: "jot" });
  assert.deepEqual(!noPage.ok && noPage.error, { kind: "off", say: "Jot is on your OS. It is not on the phone yet." });
  await os.feature("schedules", false);
  try {
    await refused(os.page("schedules"), "off", /Schedules is turned off on your OS/);
    await refused(os.pull(transfer), "off");
    assert.equal((await os.areas()).some((area) => area.id === "schedules"), false);
  } finally { await os.feature("schedules", true); }
  assert.equal((await os.page("schedules")).title, "Schedules");
});
