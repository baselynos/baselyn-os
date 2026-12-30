// A look from a phone must never DO anything. This throwaway OS is set up so that every side effect a page read once
// had would leave a mark: a calendar helper that writes down each ask, an idea that the OS's own Family screen would
// link to a calendar event (and start an agent planning), stand-ins for the sign-in tools and the usage collector that
// write down each run, a sites directory that points at a counter on this machine, and an agent's picture cache the
// Library's capture sweep would copy from. Then it asks for `os.areas`, Today and every page, and looks for marks.
import "./clock-on.ts"; // (first: the outings below are today's on the test clock, test/clock.ts)
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { addDays, dayOf } from "../src/lib/family.ts";
import { phone, type Demo, type Phone } from "./phone-pages/demo.ts";

const TZ = "America/Los_Angeles", NOW = Date.now(), MIN = 60_000;
// (the zone's own offset that day: until 2026-12-05 it was a fixed -08:00, which put "today at 23:00" on tomorrow all summer)
const offset = (ymd: string) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" }).formatToParts(Date.parse(`${ymd}T12:00:00Z`))
  .find((part) => part.type === "timeZoneName")!.value.replace(/^GMT$/, "GMT+00:00").slice(3);
const day = (n: number) => addDays(dayOf(NOW, TZ), n), at = (n: number, clock: string) => `${day(n)}T${clock}:00${offset(day(n))}`;
const idea = (id: string, title: string, n: number, from: string, to: string) => ({ id, kind: "family", title, start: at(n, from), end: at(n, to), where: "", price: "", total: "", drive: "", weather: "",
  why: [], tags: [], links: [], note: "", by: "juno", at: at(-3, "08:00"), status: "idea", answer: null, hold: null, plan: null, agent: null });
const event = (id: string, summary: string, n: number, from: string, to: string) => ({ id, summary, start: { dateTime: at(n, from) }, end: { dateTime: at(n, to) } });

let hits = 0, sites: Server, os: Phone, bootedAt = 0;
const paths = (box: { dir: string }) => ({ calendar: join(box.dir, "sample-calendar.json"), family: join(box.dir, "data", "family.json"), checks: join(box.dir, "fake", "checks.log"),
  agy: join(box.dir, "fake", "agy.log"), collector: join(box.dir, "fake", "collector.log"), cache: join(box.dir, "cache") });
const lines = (file: string) => existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
const asks = () => (JSON.parse(readFileSync(paths(os.box).calendar, "utf8")).log ?? []).length as number;

const demo = (port: number): Demo => ({
  config(cfg, box) {
    cfg.jot = { timezone: TZ };
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }] };
    cfg.family = { calendar: "sample-family" };
    cfg.sites = join(box.dir, "sites.json");
    cfg.studio = { ...cfg.studio, google: { bin: join(box.dir, "fake", "agy"), brain: join(box.dir, "fake", "brain") } };
    cfg.library.sources = [{ id: "cache", name: "Juno's pictures", path: paths(box).cache, agent: "juno", capture: true }];
  },
  seed(box) {
    const at = paths(box), data = join(box.dir, "data"), fake = join(box.dir, "fake"), home = join(box.dir, "hermes");
    for (const dir of [data, fake, home, at.cache, join(box.dir, "home")]) mkdirSync(dir, { recursive: true });
    // an open idea today and one in five days, each with an event someone put on the calendar by hand at that time
    writeFileSync(at.calendar, JSON.stringify({ calendars: { "sample-family": [event("by-hand-1", "Pumpkin patch with Nadia", 0, "23:00", "23:30"), event("by-hand-2", "Lantern walk with Priya", 5, "10:00", "11:00")] } }));
    writeFileSync(at.family, JSON.stringify({ ideas: [idea("aaaaaaaaa1", "Pumpkin patch evening", 0, "23:00", "23:30"), idea("aaaaaaaaa2", "Lantern walk", 5, "10:00", "11:00")], comingUp: [], wishes: [], notes: [] }));
    writeFileSync(join(box.dir, "sites.json"), JSON.stringify({ groups: [{ id: "shop", name: "Shop computer", services: [{ name: "Order board", desc: "Orders for the week", url: `http://127.0.0.1:${port}/board` }] }] }));
    // an agent lives here and has been counted before on its plans, but there is no count on file: the OS's own
    // AI usage screen would run the collector, and would ask each sign-in tool for its limits again
    writeFileSync(join(home, "state.db"), "");
    writeFileSync(join(fake, "collector"), `#!/bin/sh\necho run >> "${at.collector}"\nexit 1\n`, { mode: 0o755 });
    writeFileSync(join(fake, "agy"), `#!/bin/sh\necho run >> "${at.agy}"\nexit 1\n`, { mode: 0o755 });
    writeFileSync(join(data, "claude-plan.jsonl"), JSON.stringify({ at: new Date(NOW - 40 * MIN).toISOString(), limits: [{ name: "Current week (all models)", window: "weekly", scope: "all models", used: 0.27, resets: null, resetAt: new Date(NOW + 3 * 86_400_000).toISOString() }] }) + "\n");
    writeFileSync(join(data, "google-plan.jsonl"), JSON.stringify({ at: new Date(NOW - 40 * MIN).toISOString(), groups: [{ name: "Gemini Models", buckets: [{ window: "weekly", name: "Weekly Limit Remaining", left: 0.5, resetAt: null }] }] }) + "\n");
  },
  env: (box) => ({ TZ: "UTC", HOME: join(box.dir, "home"), BWOS_HERMES_HOME: join(box.dir, "hermes"), BWOS_HERMES_SCRIPTS: join(box.dir, "none"), OPENROUTER_API_KEY: "", XAI_API_KEY: "",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: paths(box).calendar,
    BWOS_SPEND_PY: join(box.dir, "fake", "collector"), BWOS_CLAUDE_BIN: resolve(import.meta.dirname, "fixtures", "fake-signin-cli.mjs"), FAKE_SIGNIN_DIR: join(box.dir, "fake"),
    FAKE_SIGNIN_USAGE_LOG: paths(box).checks }),
});

before(async () => {
  sites = createServer((_, res) => { hits++; res.end("ok"); });
  await new Promise<void>((done) => sites.listen(0, "127.0.0.1", done));
  os = await phone(demo((sites.address() as AddressInfo).port));
  bootedAt = Date.now();
});
after(async () => { await os?.stop(); sites?.close(); });

test("the OS tab's list reads no calendar, runs no tool and asks no site", async () => {
  const before = asks();
  for (let i = 0; i < 3; i++) await os.areas();
  const areas = await os.areas();
  assert.deepEqual(["family", "calendar", "usage", "web", "library"].filter((id) => !areas.some((area) => area.id === id)), [], "every area under test is listed");
  assert.equal(asks(), before, "listing the areas asked the calendar");
  assert.deepEqual([lines(paths(os.box).checks), lines(paths(os.box).agy), hits], [[], [], 0]);
  assert.equal(areas.find((area) => area.id === "usage")!.fact, "Google 50% used", "the row tells what is on file");
});

test("Today and the Family and Calendar pages do not take an idea as accepted, and start no planning", async () => {
  const kept = readFileSync(paths(os.box).family, "utf8");
  // (tonight's outing is 23:00 to 23:30: on the test clock, test/clock.ts, a run never reaches it or the next day)
  const today = await os.call("today.get", { v: 2 });
  assert.ok(today.ok && today.r.events.some((item) => item.title === "Pumpkin patch with Nadia"), "Today shows the calendar");
  for (const path of ["", "ideas", "idea/aaaaaaaaa2"]) await os.page("family", { path });
  const days = await os.page("calendar");
  assert.ok(JSON.stringify(days).includes("Lantern walk with Priya"));
  assert.equal(readFileSync(paths(os.box).family, "utf8"), kept, "a phone's look changed what the OS keeps about the ideas");
  // the page still shows the truth (someone put them on the calendar), in its own answer only
  const ideas = await os.page("family", { path: "ideas" });
  assert.deepEqual(ideas.blocks.filter((block) => block.kind === "section").map((block) => [block.label, block.count]), [["Accepted", "2"]]);
  assert.deepEqual(JSON.parse(readFileSync(paths(os.box).family, "utf8")).ideas.map((item: { status: string }) => item.status), ["idea", "idea"]);
  // the OS's own Family screen still does what it always did: it takes the event as the pick
  const month = await os.owner.get(`/os/api/family/month?from=${day(0)}&to=${day(7)}`);
  assert.equal(month.status, 200);
  assert.deepEqual(JSON.parse(readFileSync(paths(os.box).family, "utf8")).ideas.map((item: { status: string }) => item.status), ["accepted", "accepted"]);
});

test("the AI usage pages show what is on file and run nothing", async (t) => {
  for (const path of ["", "models", "days"]) await os.page("usage", { path });
  const page = await os.page("usage");
  assert.ok(page.blocks.some((block) => block.kind === "meter" && block.label === "This week" && block.value === 27), "Claude's limit as last read");
  assert.match(JSON.stringify(page), /could not be counted just now/, "nothing was counted yet, and the page says so");
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual([lines(paths(os.box).checks), lines(paths(os.box).agy)], [[], []], "a sign-in tool was asked for its limits");
  // (the OS counts by itself 20 seconds after it starts; before that, any run is the page's doing)
  if (Date.now() - bootedAt < 15_000) assert.deepEqual(lines(paths(os.box).collector), [], "the usage collector was run");
  else t.diagnostic("the OS had been up long enough to count by itself: the collector check was skipped");
});

test("the Web pages check no site", async () => {
  const list = await os.page("web");
  assert.ok(JSON.stringify(list).includes("Order board"));
  await os.page("web", { path: "site/shop/Order%20board" });
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(hits, 0, "a look from a phone sent a request to a site");
  // the OS's own Web screen checks, and the phone then shows what it found
  assert.equal((await os.owner.get("/os/api/services")).status, 200);
  assert.ok(hits > 0);
  const checked = await os.page("web", { path: "site/shop/Order%20board" });
  assert.ok(JSON.stringify(checked).includes("Answered"));
});

test("the Library and Studio pages capture nothing", async () => {
  const inbox = join(os.box.library, "Inbox", "Juno");
  const already = existsSync(inbox) ? readdirSync(inbox).length : 0;
  writeFileSync(join(paths(os.box).cache, "new-plate.png"), "a made-up picture");
  for (const area of ["library", "studio", "motion", "voice"]) await os.page(area);
  await os.page("library", { path: "all/Inbox" }).catch(() => {});
  assert.equal(existsSync(inbox) ? readdirSync(inbox).length : 0, already, "a look from a phone copied a picture into the Library");
});
