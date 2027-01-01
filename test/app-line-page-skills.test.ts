// The Skills phone page against a throwaway OS with two made-up agents' skills folders (test/phone-pages/skills.ts).
// See the same pages with: node scripts/phone-page.ts skills [agent/default[/unused|/archived|/skill/<name>]]
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, demoWith, FAKE_KEY } from "./phone-pages/skills.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const plain = (words: string[]) => { for (const line of words) assert.doesNotMatch(line, /\d{4}-\d\d-\d\dT|use_count|\.usage|SKILL\.md|undefined|\bnull\b/i, line); };
const fieldsOf = (page: Awaited<ReturnType<Phone["page"]>>) => Object.fromEntries(blocksOf(page, "fields")[0].items.map((item) => [item.label, item.value]));

test("the OS tab row, and the agents with how many skills each has", async () => {
  const row = (await os.areas()).find((area) => area.id === "skills")!;
  assert.deepEqual([row.page, row.fact, row.count, row.alert], [true, "73 skills", undefined, false]);
  const page = await os.page("skills");
  assert.deepEqual([page.title, page.sub, page.tabs, page.search], ["Skills", "73 skills · 43 not used lately", undefined, undefined]);
  assert.deepEqual(page.blocks, [{ kind: "section", label: "Agents", count: "2" },
    { kind: "row", title: "Juno", id: "default", lead: { face: "default" }, open: { path: "agent/default" }, sub: "72 skills · 43 not used in 30 days" },
    { kind: "row", title: "Tomas", id: "tomas", lead: { face: "tomas" }, open: { path: "agent/tomas" }, sub: "1 skill" }]);
});

test("one agent's skills: most used first, one line each, how much each is used, and a long list in parts", async () => {
  const page = await os.page("skills", { path: "agent/default" });
  assert.deepEqual([page.title, page.sub, page.search, page.next], ["Juno's skills", "72 skills · 43 not used lately", { hint: "Find a skill" }, "60"]);
  assert.deepEqual(page.tabs, [{ label: "In Use", path: "agent/default", on: true, count: 72 }, { label: "Unused", path: "agent/default/unused", on: false, count: 43 },
    { label: "Archived", path: "agent/default/archived", on: false, count: 1 }]);
  // when it was last checked, and nothing the check wrote about its own run
  assert.match(blocksOf(page, "text")[0].text, /^Its skills were last checked [A-Z][a-z]{2} [A-Z][a-z]{2} \d+(?: \d{4})?\.$/);
  assert.doesNotMatch(JSON.stringify(page), /Marked 1 skill stale/);
  assert.deepEqual(blocksOf(page, "section"), [{ kind: "section", label: "Most Used First", count: "72" }]);
  const rows = blocksOf(page, "row");
  assert.equal(rows.length, 60);
  assert.deepEqual(rows[0], { kind: "row", title: "Morning digest", id: "morning-digest", lines: 2, value: "212 uses", open: { path: "agent/default/skill/morning-digest" },
    sub: "Pinned · Last used 2 hr ago · Read the bakery inbox and write the morning digest, shortest first." });
  assert.match(rows[1].sub!, /^Last used [A-Z][a-z]{2} [A-Z][a-z]{2} \d+(?: \d{4})? · Add up the week's orders by customer\. Uses the sheet key \[redacted\]\.$/);
  assert.match(rows[2].sub!, /^Comes with Hermes · Last used yesterday · Search the web/);
  assert.match(rows[4].sub!, /^Going stale · Last used /);
  const rest = await os.page("skills", { path: "agent/default", cursor: page.next! });
  assert.deepEqual([rest.next, rest.blocks.length, blocksOf(rest, "section").length, rest.tabs], [null, 12, 0, undefined]);
  assert.deepEqual([rest.blocks.at(-1)!.kind === "row" && rest.blocks.at(-1)!.title, rest.blocks.at(-1)!.kind === "row" && rest.blocks.at(-1)!.value], ["New idea", "Not used"]);
  plain(wordsOf([page, rest]));
  assert.ok(!JSON.stringify(page).includes(FAKE_KEY));
});

test("the tabs and the search box", async () => {
  const unused = await os.page("skills", { path: "agent/default/unused" });
  assert.deepEqual([blocksOf(unused, "section")[0], unused.tabs![1].on, blocksOf(unused, "row").length], [{ kind: "section", label: "Not Used in 30 Days", count: "43" }, true, 43]);
  assert.deepEqual(blocksOf(unused, "row").slice(0, 2).map((row) => row.title), ["Flyer proof", "Label print"]);
  const archived = await os.page("skills", { path: "agent/default/archived" });
  assert.deepEqual(blocksOf(archived, "row").map((row) => [row.title, row.value, row.tone]), [["Old menu photos", "2 uses", "quiet"]]);
  const found = await os.page("skills", { path: "agent/default", q: "LABEL" });
  assert.deepEqual(blocksOf(found, "row").map((row) => row.title), ["Label print"]);
  assert.equal(blocksOf(found, "text").length, 0);
  assert.deepEqual(blocksOf(await os.page("skills", { path: "agent/default", q: "print" }), "row").map((row) => row.title), ["Flyer proof", "Label print"], "its kind counts too");
  const none = await os.page("skills", { path: "agent/default/unused", q: "no such skill" });
  assert.deepEqual([none.blocks.length, none.empty], [0, "No skill matches that."]);
  const tomas = await os.page("skills", { path: "agent/tomas/unused" });
  assert.deepEqual([tomas.blocks.length, tomas.empty], [0, "Every skill Tomas has was used in the last 30 days."]);
  assert.equal((await os.page("skills", { path: "agent/tomas/archived" })).empty, "Nothing is archived.");
});

test("one skill opened: what it is for and how much it is used", async () => {
  const page = await os.page("skills", { path: "agent/default/skill/morning-digest" });
  assert.deepEqual([page.title, page.sub], ["Morning digest", "Juno · 212 uses"]);
  assert.deepEqual(blocksOf(page, "text").map((block) => block.text), ["Read the bakery inbox and write the morning digest, shortest first."]);
  assert.deepEqual({ ...fieldsOf(page), Made: "" }, { "Whose it is": "Juno", Kind: "writing", Used: "212 times", "Last used": "2 hr ago", "Read by the agent": "240 times", Made: "",
    "Right now": "In use", Pinned: "Yes, so it is never archived" });
  const stale = fieldsOf(await os.page("skills", { path: "agent/default/skill/label-print" }));
  assert.equal(stale["Right now"], "Not used in 30 days");
  assert.equal(fieldsOf(await os.page("skills", { path: "agent/default/skill/web-search" }))["Where it came from"], "It comes with Hermes");
  assert.deepEqual([fieldsOf(await os.page("skills", { path: "agent/default/skill/new-idea" })).Used, fieldsOf(await os.page("skills", { path: "agent/default/skill/old-menu-photos" }))["Right now"]], ["Never", "Archived"]);
  assert.ok(!JSON.stringify(await os.page("skills", { path: "agent/default/skill/order-recap" })).includes(FAKE_KEY));
  assert.equal(blocksOf(page, "buttons").length + (page.actions?.length ?? 0), 0);
  plain(wordsOf(page));
});

test("pages that are not there, an agent with no skills, and the area switched off", async () => {
  await refused(os.page("skills", { path: "nowhere" }), "not-found");
  await refused(os.page("skills", { path: "agent/priya" }), "not-found", /no skills on this OS/);
  await refused(os.page("skills", { path: "agent/..%2F..%2Fetc" }), "not-found");
  await refused(os.page("skills", { path: "agent/default/skill/no-such-skill" }), "not-found", /no longer there/);
  await refused(os.page("skills", { path: "agent/default/skill/..%2F.usage.json" }), "not-found");
  await refused(os.page("skills", { path: "agent/default/everything" }), "not-found");
  await refused(os.page("skills", { path: "agent/default", act: { id: "archive", row: "label-print" } }), "failed", /out of date/);
  await os.feature("skills", false);
  try {
    await refused(os.page("skills"), "off", /Skills is turned off on your OS/);
    assert.equal((await os.areas()).some((area) => area.id === "skills"), false);
  } finally { await os.feature("skills", true); }
  assert.equal((await os.page("skills")).title, "Skills");
});

test("an OS with one agent opens straight on its skills; one with no skills says so", async () => {
  const one = await phone(demoWith(1));
  try {
    const page = await one.page("skills");
    assert.deepEqual([page.title, page.sub, page.tabs![0]], ["Skills", "Juno · 72 skills · 43 not used lately", { label: "In Use", path: "agent/default", on: true, count: 72 }]);
    assert.equal(blocksOf(page, "row").length, 60);
  } finally { await one.stop(); }
  const none = await phone(demoWith(0));
  try {
    const page = await none.page("skills");
    assert.deepEqual([page.blocks, page.empty], [[], "No agent on this OS has skills yet."]);
    assert.equal((await none.areas()).find((area) => area.id === "skills")!.fact, undefined);
  } finally { await none.stop(); }
});
