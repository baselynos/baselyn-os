// The School phone page against a throwaway OS with a made-up student's term (test/phone-pages/school.ts).
// See the same pages with: node scripts/phone-page.ts school [done | classes]
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, demoWith, FAKE_KEY } from "./phone-pages/school.ts";
import { TEST_ZONE } from "./clock.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const pathOf = async (title: string, ask = {}) => (blocksOf(await os.page("school", ask), "row").find((row) => row.title === title)!.open as { path: string }).path;
const kept = async () => JSON.stringify((await os.owner.get("/os/api/school")).data.assignments.map((work: { id: string; status: string; doneAt: string | null }) => [work.id, work.status, work.doneAt]));
// Which list an assignment due at `dueAt` is on right now, worked out here the long way: the same day is "Due today", up to
// this week's Sunday "This week" (a school week is Monday to Sunday in the owner's zone), after that "Later". The lab is
// due 30 hours after its data is made, so from Saturday 6 PM and all of Sunday its day is in next week (a deploy on
// Saturday 2026-12-05 at 6:20 PM read "Later" where this file expected "This week" every day).
function listOf(dueAt: string) {
  const day = (at: number | string) => new Intl.DateTimeFormat("en-CA", { timeZone: TEST_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
  const count = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`) / 86_400_000;
  const today = day(Date.now()), ahead = count(day(dueAt)) - count(today);
  const toSunday = (7 - new Date(`${today}T00:00:00Z`).getUTCDay()) % 7; // (Sunday 0, Monday 6, Saturday 1)
  return ahead === 0 ? "Due today" : ahead <= toSunday ? "This week" : "Later";
}

test("what is due: late first, then today, this week and later, in parts, with a red count in the OS tab", async () => {
  assert.deepEqual((await os.areas()).find((area) => area.id === "school"), { id: "school", name: "School", note: "1 late assignment",
    alert: true, locked: false, open: "page", screen: null, group: "Family and School", page: true, icon: "graduation-cap", fact: "1 late assignment" });
  const page = await os.page("school");
  assert.deepEqual([page.title, page.sub, page.search, page.next, page.actions], ["School", "66 to do · 1 late", { hint: "Find an assignment" }, "60", undefined]);
  assert.deepEqual(page.tabs, [{ label: "To Do", path: "", on: true, count: 66 }, { label: "Done", path: "done", on: false, count: 1 }, { label: "Classes", path: "classes", on: false, count: 2 }]);
  // (what counts as today or this week moves with the clock; late and later do not)
  const sections = blocksOf(page, "section");
  assert.deepEqual(sections[0], { kind: "section", label: "Late", count: "1", alert: true });
  assert.equal(sections.at(-1)!.label, "Later");
  assert.ok(sections.every((block) => ["Late", "Due today", "This week", "Later"].includes(block.label)));
  const rows = blocksOf(page, "row"), late = rows[0], lab = rows.find((row) => row.title === "Lab report: yeast and sugar")!;
  assert.deepEqual({ ...late, sub: "", open: undefined }, { kind: "row", title: "Chapter 4 quiz", sub: "", lead: { dot: "alert" }, tone: "alert", open: undefined });
  assert.match(late.sub!, /^BIO 110 · was due [A-Z][a-z]{2} [A-Z][a-z]{2} \d+(?: \d{4})? \d+:\d\d [AP]M · 10 points$/);
  assert.match(lab.sub!, /^BIO 110 · (Today|Tomorrow|[A-Z][a-z]{2}) \d+:\d\d [AP]M · 50 points$/);
  assert.equal(lab.value, "Started", "there is work in its folder");
  assert.equal(rows.length, 60);
  const rest = await os.page("school", { cursor: "60" });
  assert.deepEqual([blocksOf(rest, "section").length, blocksOf(rest, "row").at(-1)!.title, blocksOf(rest, "row").at(-1)!.sub, rest.next], [0, "Sketchbook check", "ART 101 · No due date", null]);
  for (const line of wordsOf({ ...page, blocks: page.blocks.map((block) => block.kind === "row" ? { ...block, open: undefined } : block) }))
    assert.doesNotMatch(line, /\d{4}-\d\d-\d\dT|not-started|in-progress|\bundefined\b/, line);
});

test("the Done tab, the classes, one class, and the search box", async () => {
  const done = await os.page("school", { path: "done" });
  assert.deepEqual(blocksOf(done, "row").map((row) => [row.title, row.value, row.tone, row.lead]), [["Syllabus scavenger hunt", "Done", "quiet", { dot: "good" }]]);
  const classes = await os.page("school", { path: "classes" });
  assert.deepEqual(blocksOf(classes, "row").map((row) => [row.title, row.sub]), [["Drawing One", "ART 101 · Fall · 2 to do"], ["Intro to Biology", "BIO 110 · Fall · 64 to do"]]);
  const art = await os.page("school", { path: (blocksOf(classes, "row")[0].open as { path: string }).path });
  assert.deepEqual([art.title, art.sub, blocksOf(art, "row").map((row) => row.title)], ["Drawing One", "ART 101 · Fall", ["Still life in charcoal", "Sketchbook check"]]);
  assert.doesNotMatch(blocksOf(art, "row")[0].sub!, /ART 101/, "inside a class its name is not repeated");
  const bio = await os.page("school", { path: (blocksOf(classes, "row")[1].open as { path: string }).path });
  assert.deepEqual([blocksOf(bio, "row").length, bio.next], [60, "60"]);
  assert.deepEqual(blocksOf(await os.page("school", { path: (blocksOf(classes, "row")[1].open as { path: string }).path, cursor: "60" }), "section").map((block) => block.label), ["Done"]);

  const found = await os.page("school", { q: "SCAVENGER" });
  assert.deepEqual(blocksOf(found, "row").map((row) => row.title), ["Syllabus scavenger hunt"], "typed words find finished work too");
  assert.deepEqual(blocksOf(await os.page("school", { q: "art 101" }), "row").map((row) => row.title), ["Still life in charcoal", "Sketchbook check"]);
  const none = await os.page("school", { q: "no such assignment" });
  assert.deepEqual([none.blocks, none.empty], [[], "No assignment matches that."]);
});

test("one assignment: its facts, instructions, notes and files, with no secret", async () => {
  const page = await os.page("school", { path: await pathOf("Lab report: yeast and sugar") });
  assert.deepEqual([page.title, page.actions], ["Lab report: yeast and sugar", undefined]);
  const lab = (await os.owner.get("/os/api/school")).data.assignments.find((work: { name: string }) => work.name === "Lab report: yeast and sugar") as { dueAt: string };
  assert.equal(page.sub, `BIO 110 · ${listOf(lab.dueAt)}`);
  const facts = Object.fromEntries(blocksOf(page, "fields")[0].items.map((item) => [item.label, item.value]));
  assert.deepEqual({ ...facts, Due: "" }, { Class: "Intro to Biology", Due: "", Worth: "50 points", "Where it stands": "In progress" });
  assert.deepEqual(blocksOf(page, "markdown")[0].text, "Write up the yeast lab.\n\nUse the template from class. The portal password is password: [redacted]");
  assert.deepEqual(blocksOf(page, "section").map((block) => [block.label, block.count]), [["Instructions", undefined], ["Your Notes", undefined], ["From the Class", "1"], ["Your Work", "1"]]);
  const files = blocksOf(page, "row");
  assert.deepEqual(files.map((row) => [row.title, row.lead]), [["Lab template", { tag: "Note" }], ["Yeast lab draft", { tag: "Note" }]], "the OS's own copy of the instructions is not listed again");
  assert.deepEqual(blocksOf(page, "text").map((block) => block.text), ["Ask Priya for the photos.", "1 file can only be opened on your OS.", "To hand it in or tick it off, open School on your OS."]);
  const opened = await os.call("files.open", { ref: (files[0].open as { file: string }).file });
  assert.match(opened.ok && opened.r.view.as === "markdown" ? opened.r.view.text : "", /The answer key is token=\[redacted\]/);
  assert.equal(opened.ok && opened.r.file.where, "BIO 110 · Lab report: yeast and sugar");
  assert.ok(!JSON.stringify([page, opened]).includes(FAKE_KEY));

  const late = await os.page("school", { path: await pathOf("Chapter 4 quiz") });
  assert.equal(late.sub, "BIO 110 · Late");
  assert.deepEqual({ ...late.blocks[0], body: "" }, { kind: "card", title: "It is late", tone: "alert", body: "" });
  assert.deepEqual(blocksOf(late, "text").map((block) => block.text), ["No instructions were posted.", "To hand it in or tick it off, open School on your OS."]);
  const done = await os.page("school", { path: await pathOf("Syllabus scavenger hunt", { path: "done" }) });
  assert.equal(blocksOf(done, "text").some((block) => /hand it in/.test(block.text)), false);
});

test("read-only: nothing is offered, nothing is taken, nothing changes; and pages that are not there", async () => {
  const before = await kept(), lab = await pathOf("Lab report: yeast and sugar");
  for (const path of ["", "done", "classes", lab]) {
    const page = await os.page("school", { path });
    assert.equal(page.actions, undefined);
    assert.equal(page.blocks.some((block) => block.kind === "buttons" || (block.kind === "row" && (block.actions?.length || (block.lead && "check" in block.lead)))), false, path);
  }
  for (const act of [{ id: "tick", row: lab.slice(2) }, { id: "submit", row: lab.slice(2) }, { id: "done" }]) await refused(os.page("school", { path: lab, act }), "failed", /out of date/);
  assert.equal(await kept(), before);
  await refused(os.page("school", { path: "a/zzzz" }), "not-found", /no longer in School/);
  await refused(os.page("school", { path: "c/zzzz" }), "not-found", /no longer in School/);
  await refused(os.page("school", { path: "a/..%2F..%2Fx" }), "not-found");
  await refused(os.page("school", { path: "nowhere" }), "not-found");
  await refused(os.page("school", { path: `${lab}/more` }), "not-found");
});

test("with School switched off the page and its downloads stop", async () => {
  const res = await os.call("os.page", { area: "school" });
  const transfer = res.ok ? (res.r as { transfer: string }).transfer : "";
  await os.feature("school", false);
  try {
    await refused(os.page("school"), "off", /School is turned off on your OS/);
    await refused(os.pull(transfer), "off");
    assert.equal((await os.areas()).some((area) => area.id === "school"), false);
  } finally { await os.feature("school", true); }
  assert.equal((await os.page("school")).title, "School");
});

test("a School folder outside the places a phone can be handed files from: the files are counted, not offered", async () => {
  const away = await phone(demoWith(false));
  try {
    const first = await away.page("school");
    const page = await away.page("school", { path: (blocksOf(first, "row").find((row) => row.title === "Lab report: yeast and sugar")!.open as { path: string }).path });
    assert.equal(blocksOf(page, "row").length, 0);
    assert.ok(blocksOf(page, "text").some((block) => block.text === "3 files can only be opened on your OS."));
  } finally { await away.stop(); }
});

test("an OS with School on and nothing in it says so, and one with School off has no page", async () => {
  const bare = await phone({ config(cfg) { cfg.features.school = true; } });
  try {
    const page = await bare.page("school");
    assert.deepEqual([page.blocks, page.empty, page.sub], [[], "No classes yet. Set School up on your OS.", "Nothing to do"]);
    assert.equal((await bare.page("school", { path: "classes" })).empty, "No classes yet. Set School up on your OS.");
    assert.equal((await bare.areas()).find((area) => area.id === "school")!.fact, "Nothing due this week");
  } finally { await bare.stop(); }
  const off = await phone();
  try { await refused(off.page("school"), "off"); } finally { await off.stop(); }
});
