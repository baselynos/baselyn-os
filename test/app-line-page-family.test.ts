// The Family phone page against a throwaway OS with a made-up family's month (test/phone-pages/family.ts).
// See the same pages with: node scripts/phone-page.ts family [ideas | idea/aaaaaaaaa1]
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, FAKE_KEY, IDEA, today } from "./phone-pages/family.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const calendarLog = () => (JSON.parse(readFileSync(join(os.box.dir, "sample-calendar.json"), "utf8")).log ?? []) as { op: string }[];
const kept = () => readFileSync(join(os.box.dir, "data", "family.json"), "utf8");

test("the calendar: today first, day by day, work meetings only as busy, ideas on their days", async () => {
  assert.equal((await os.areas()).find((area) => area.id === "family")!.fact, "Family calendar");
  await os.call("today.get");
  assert.equal((await os.areas()).find((area) => area.id === "family")!.fact, "2 ideas");
  const page = await os.page("family");
  assert.deepEqual([page.title, page.sub, page.every], ["Family", "Today and the next 30 days", 300]);
  assert.deepEqual(page.tabs, [{ label: "Calendar", path: "", on: true }, { label: "Ideas", path: "ideas", on: false, count: 2 }]);
  const labels = blocksOf(page, "section").map((block) => block.label);
  assert.equal(labels[0], "Coming Up");
  assert.match(labels[1], /^Today · [A-Z][a-z]{2} [A-Z][a-z]{2} \d+$/);
  assert.match(labels[2], /^Tomorrow · /);
  assert.equal(labels.length, 8, "the coming-up note, then only the days with something on");
  const rows = blocksOf(page, "row"), by = (title: string) => rows.find((row) => row.title === title)!;
  // today's swim lesson ends at 3:45 PM: before then it reads as usual, after it it's quiet (the test runs at any hour)
  const swimOver = Date.now() > Date.parse(`${today()}T15:45:00-08:00`);
  assert.deepEqual(by("Swim lesson"), { kind: "row", title: "Swim lesson", lead: { time: "3:00 PM" }, sub: "to 3:45 PM · Millbrook Pool", ...(swimOver ? { tone: "quiet" } : {}), open: { path: "event/swim" } });
  assert.deepEqual(by("Harbor Street fair").lead, { time: "All day" });
  assert.deepEqual(by("Busy"), { kind: "row", title: "Busy", lead: { time: "2:00 PM" }, sub: "to 3:00 PM · Work calendar" });
  assert.ok(!wordsOf(page).join("\n").includes("Site walk"), "a work meeting's name stays off the Family page");
  // an accepted outing reads by its own name, not the hold's, and opens the idea
  assert.deepEqual(by("Zoo morning"), { kind: "row", title: "Zoo morning", lead: { time: "9:00 AM" }, sub: "to 1:00 PM · Accepted outing · Millbrook Zoo", open: { path: `idea/${IDEA.zoo}` } });
  assert.equal(rows.some((row) => row.title === "Family morning out"), false);
  assert.deepEqual(by("Idea: Pumpkin patch morning"), { kind: "row", title: "Idea: Pumpkin patch morning", lead: { time: "9:15 AM" }, sub: "back 1:00 PM · Lantern Farm, Millbrook", tone: "quiet", open: { path: `idea/${IDEA.patch}` } });
  assert.equal(by("Date idea: Dinner at Harbor Street").sub, "back 8:30 PM · Harbor Street Bakery");
  assert.equal(by("Idea: Morning at the pool").sub, "back 11:00 AM · No longer fits · Millbrook Pool");
  assert.equal(rows.some((row) => /Trampoline|Beach walk|Far-off/.test(row.title)), false, "passed on, over, or past the 30 days");
  // a day in another year says so ("Mon Jan 4 2027"): from mid-December on, these are
  assert.match(by("Lantern festival").sub!, /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d+( \d{4})? to [A-Z][a-z]{2} [A-Z][a-z]{2} \d+( \d{4})? · Lantern Bay · Free$/);
  for (const line of wordsOf(page)) assert.doesNotMatch(line, /\d{4}-\d\d-\d\d|sample-family|\berror\b/i, line);
  assert.equal((await os.areas()).find((area) => area.id === "family")!.fact, "2 ideas");
});

test("the ideas: cards to look at, what is accepted, just done, coming up, the want-to-do list", async () => {
  const page = await os.page("family", { path: "ideas" });
  assert.deepEqual([page.sub, page.tabs![1].on], ["2 ideas to look at", true]);
  assert.deepEqual(blocksOf(page, "section").map((block) => [block.label, block.count]), [["To Look At", "2"], ["Accepted", "1"], ["Just Done", "1"], ["Coming Up", "1"], ["Want to Do", "1"], ["Not Going Ahead", "2"]]);
  const [patch, dinner] = blocksOf(page, "card");
  assert.deepEqual({ ...patch, label: "" }, { kind: "card", title: "Pumpkin patch morning", label: "", open: { path: `idea/${IDEA.patch}` },
    body: "Leave 9:15 AM · back 1:00 PM\nLantern Farm, Millbrook\n$12 each · $36 in all\nThe hay ride runs until noon" });
  assert.match(patch.label!, /^Idea · [A-Z][a-z]{2} [A-Z][a-z]{2} \d+(?: \d{4})?$/);
  assert.match(dinner.label!, /^Date idea · /);
  assert.equal(patch.actions, undefined, "no Accept from the phone");
  const rows = blocksOf(page, "row"), by = (title: string) => rows.find((row) => row.title === title)!;
  assert.deepEqual([by("Zoo morning").value, by("Beach walk").value, by("Trampoline park").value, by("Morning at the pool").value], ["Planned", "Done", "Passed on", "No longer fits"]);
  assert.match(by("Bake bread together").sub!, /^by [A-Z][a-z]{2} [A-Z][a-z]{2} \d+( \d{4})? · Home$/);
});

test("one idea, one event and one coming-up note, whole, with no secret", async () => {
  const idea = await os.page("family", { path: `idea/${IDEA.patch}` });
  assert.deepEqual([idea.title, idea.sub, idea.actions], ["Pumpkin patch morning", "Juno's idea", undefined]);
  assert.deepEqual(idea.blocks[0], { kind: "text", look: "quiet", text: "To accept it or pass on it, open Family on your OS. Accepting puts it on the family calendar and has Juno plan it." });
  const facts = Object.fromEntries(blocksOf(idea, "fields")[0].items.map((item) => [item.label, item.value]));
  assert.deepEqual({ ...facts, Day: "" }, { Day: "", "Leave and back": "9:15 AM · 1:00 PM", Where: "Lantern Farm, Millbrook", Price: "$12 each", "Total, all of you": "$36", Drive: "25 min each way", Weather: "Sunny, 68" });
  assert.deepEqual(blocksOf(idea, "text").slice(1).map((block) => block.text), ["• The hay ride runs until noon\n• Nothing else is on that day", "Bring boots. The gate code is token=[redacted]"]);
  assert.deepEqual(blocksOf(idea, "row"), [{ kind: "row", title: "The farm's page", sub: "Opens in your browser", open: { url: "https://farm.example/visit" } }], "only an https link is offered");

  const planned = await os.page("family", { path: `idea/${IDEA.zoo}` });
  assert.equal(planned.sub, "Juno's idea · Planned");
  assert.deepEqual(blocksOf(planned, "text").map((block) => block.text), ["1. Leave by 9:00 AM\n2. Park in the north lot", "Pay by Friday."]);
  assert.deepEqual(blocksOf(planned, "row").map((row) => [row.title, row.sub, row.open]), [["Map", "Opens in your browser", { url: "https://zoo.example/map" }], ["Pay for tickets", "Paying is yours. Opens in your browser", { url: "https://zoo.example/pay" }]]);
  const clash = await os.page("family", { path: `idea/${IDEA.clash}` });
  assert.deepEqual(clash.blocks[0], { kind: "card", title: "It no longer fits", tone: "alert", body: "It now runs into:\nCheck-up with Dr. Nadia, 9:30 AM to 10:15 AM" });
  assert.equal((blocksOf(await os.page("family", { path: `idea/${IDEA.passed}` }), "text")[0]).text, "You passed on this one: crowded.");
  const done = await os.page("family", { path: `idea/${IDEA.done}` });
  assert.equal(blocksOf(done, "fields")[0].items.find((item) => item.label === "Accepted by")!.value, "Priya");
  assert.equal(blocksOf(done, "text").at(-1)!.text, "How was it? Say so in Family on your OS.");

  const event = await os.page("family", { path: "event/swim" });
  assert.deepEqual([event.title, event.sub], ["Swim lesson", "Family calendar"]);
  assert.deepEqual(blocksOf(event, "fields")[0].items, [{ label: "When", value: "Today 3:00 PM to 3:45 PM" }, { label: "Where", value: "Millbrook Pool" }]);
  assert.equal(blocksOf(event, "text")[0].text, "Bring the blue towel. Door code is password: [redacted]");
  assert.deepEqual(blocksOf(event, "row")[0].open, { url: "https://calendar.example/event?eid=swim" });
  const soon = await os.page("family", { path: "soon/bbbbbbbbb1" });
  assert.deepEqual([soon.title, soon.sub, blocksOf(soon, "row")[0].open], ["Lantern festival", "Coming up", { url: "https://lantern.example/festival" }]);
  assert.ok(!JSON.stringify([idea, event, planned]).includes(FAKE_KEY));

  await refused(os.page("family", { path: "event/walk" }), "not-found", /no longer on the calendar/);
  await refused(os.page("family", { path: "idea/zzzzzzzzzz" }), "not-found");
  await refused(os.page("family", { path: "idea/..%2F..%2Fx" }), "not-found");
  await refused(os.page("family", { path: "nowhere" }), "not-found");
  await refused(os.page("family", { path: `idea/${IDEA.patch}/more` }), "not-found");
});

test("read-only: no button is offered and none is taken, and nothing is written", async () => {
  const before = kept();
  for (const act of [{ id: "accept", row: IDEA.patch }, { id: "pass", row: IDEA.patch }, { id: "tick", row: IDEA.patch }])
    await refused(os.page("family", { path: `idea/${IDEA.patch}`, act }), "failed", /out of date/);
  assert.equal(kept(), before, "the ideas are as they were");
  assert.deepEqual([...new Set(calendarLog().map((entry) => entry.op))], ["list"], "the calendar was only ever read");
  for (const path of ["", "ideas", `idea/${IDEA.patch}`, `idea/${IDEA.zoo}`]) {
    const page = await os.page("family", { path });
    assert.equal(page.actions, undefined);
    assert.equal(page.blocks.some((block) => block.kind === "buttons" || ((block.kind === "row" || block.kind === "card") && block.actions?.length)), false, path);
  }
});

test("with Family switched off the page and its downloads stop", async () => {
  const res = await os.call("os.page", { area: "family" });
  const transfer = res.ok ? (res.r as { transfer: string }).transfer : "";
  await os.feature("family", false);
  try {
    await refused(os.page("family"), "off", /Family is turned off on your OS/);
    await refused(os.page("family", { path: `idea/${IDEA.patch}` }), "off");
    await refused(os.pull(transfer), "off");
    assert.equal((await os.areas()).some((area) => area.id === "family"), false);
  } finally { await os.feature("family", true); }
  assert.equal((await os.page("family")).title, "Family");
});

test("an OS with no family calendar has no Family, and an empty month says so", async () => {
  const bare = await phone();
  try {
    assert.equal((await bare.areas()).some((area) => area.id === "family"), false);
    await refused(bare.page("family"), "off");
  } finally { await bare.stop(); }
  const empty = await phone({ config: demo.config, env: demo.env, seed(box) { writeFileSync(join(box.dir, "sample-calendar.json"), JSON.stringify({ calendars: {} })); } });
  try {
    const page = await empty.page("family");
    assert.deepEqual([page.blocks, page.empty], [[], "Nothing on the family calendar for the next 30 days."]);
    const ideas = await empty.page("family", { path: "ideas" });
    assert.deepEqual([ideas.blocks, ideas.empty, ideas.sub], [[], "No ideas from Juno right now.", "No ideas to look at"]);
    assert.equal((await empty.areas()).find((area) => area.id === "family")!.fact, "No ideas");
  } finally { await empty.stop(); }
});

test("a calendar that cannot be read says so in one plain line", async () => {
  const broken = await phone({ config: demo.config, env: demo.env,
    seed(box) { writeFileSync(join(box.dir, "sample-calendar.json"), JSON.stringify({ calendars: {}, signin: `invalid_grant for token ${FAKE_KEY}` })); } });
  try {
    await refused(broken.page("family"), "failed", /^The family calendar could not be read just now\. Try again in a minute\.$/);
    await refused(broken.page("family", { path: "ideas" }), "failed", /could not be read/);
  } finally { await broken.stop(); }
});

test("a family copy shows the month that came over, and says when none has yet", async () => {
  const copy = await phone({ config(cfg) { cfg.family = { replica: true }; cfg.jot = { timezone: "America/Los_Angeles" }; }, env: () => ({ BWOS_FAMILY_SYNC_KEY: "made-up-sync-key-0000000000000000", TZ: "UTC" }) });
  try {
    const page = await copy.page("family");
    assert.deepEqual([page.blocks, page.empty], [[], "The family month has not come over to this OS yet."]);
  } finally { await copy.stop(); }
});
