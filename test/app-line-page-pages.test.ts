// The Pages phone page against a throwaway OS with a made-up workspace (test/phone-pages/pages.ts).
// See the same pages with: node scripts/phone-page.ts pages [recent]
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, FAKE_KEY } from "./phone-pages/pages.ts";

let os: Phone, ids: Map<string, string>;
before(async () => {
  os = await phone(demo);
  ids = new Map((await os.owner.get("/os/api/pages")).data.pages.map((page: { title: string; id: string }) => [page.title, page.id]));
});
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const at = (title: string) => `p/${ids.get(title)}`;
const everything = async () => JSON.stringify((await os.owner.get(`/os/api/pages/${ids.get("Reading list")}`)).data);

test("the list: favorites, then every top page, in parts, with a row in the OS tab", async () => {
  assert.deepEqual((await os.areas()).find((area) => area.id === "pages"), { id: "pages", name: "Pages", note: "66 pages",
    alert: false, locked: false, open: "page", screen: null, group: "Notes", page: true, icon: "book-open-text", fact: "66 pages" });
  const page = await os.page("pages");
  assert.deepEqual([page.title, page.sub, page.search, page.next, page.actions], ["Pages", "66 pages", { hint: "Find a page" }, "60", undefined]);
  assert.deepEqual(page.tabs, [{ label: "Pages", path: "", on: true }, { label: "Recent", path: "recent", on: false }]);
  assert.deepEqual(blocksOf(page, "section"), [{ kind: "section", label: "Favorites", count: "1" }, { kind: "section", label: "Other Pages", count: "64" }]);
  const rows = blocksOf(page, "row");
  assert.deepEqual(rows[0], { kind: "row", title: "Start here", lead: { tag: "Page" }, sub: "1 inside · changed just now", open: { path: at("Start here") } });
  assert.deepEqual(rows.slice(1, 6).map((row) => [row.title, (row.lead as { tag: string }).tag]), [["Shelves", "Table"], ["Reading list", "Table"], ["Menu ideas", "Page"], ["Untitled", "Page"], ["Old note 01", "Page"]]);
  assert.match(rows[3].sub!, /^Harbor Street Bakery · changed /, "a page filed in a project says which");
  assert.equal(rows.some((row) => row.title === "Opening checklist" || row.title === "Bread at home"), false, "a page inside another, and a table's rows, are not top pages");
  const rest = await os.page("pages", { cursor: page.next! });
  assert.deepEqual([rest.blocks.map((block) => block.kind === "row" && block.title), rest.next], [["Old note 57", "Old note 58", "Old note 59", "Old note 60"], null]);

  const recent = await os.page("pages", { path: "recent" });
  assert.deepEqual([recent.sub, recent.tabs![1].on, blocksOf(recent, "row").length, blocksOf(recent, "row")[0].title], ["Changed lately", true, 40, "Old note 60"]);
});

test("the search box finds pages, tables and rows by their words", async () => {
  const found = await os.page("pages", { q: "bread" });
  assert.deepEqual(blocksOf(found, "row").map((row) => [row.title, row.lead]), [["Bread at home", { tag: "Row" }]]);
  assert.doesNotMatch(blocksOf(found, "row")[0].sub!, /[«»]/);
  assert.deepEqual(blocksOf(await os.page("pages", { q: "checklist" }), "row").map((row) => row.title).sort(), ["Opening checklist", "Start here"]);
  assert.deepEqual(blocksOf(await os.page("pages", { q: "Reading li" }), "row").map((row) => [row.title, row.lead]), [["Reading list", { tag: "Table" }]]);
  const none = await os.page("pages", { q: "no such page anywhere" });
  assert.deepEqual([none.blocks, none.empty], [[], "No page matches that."]);
  assert.ok(!JSON.stringify(await os.page("pages", { q: "door code" })).includes(FAKE_KEY));
});

test("a page reads as Markdown, with what is inside it and what links to it", async () => {
  const page = await os.page("pages", { path: at("Start here") });
  assert.deepEqual([page.title, page.actions], ["Start here", undefined]);
  assert.match(page.sub!, /^Changed (just now|\d+ min ago)$/);
  assert.deepEqual(page.blocks[0], { kind: "markdown", text: "# Welcome\n\nRead **this** first. The door code is password: [redacted]\n\n- Mornings start with the checklist\n\nOpening checklist\n\nTable: Reading list" });
  assert.deepEqual(blocksOf(page, "section").map((block) => [block.label, block.count]), [["Inside It", "1"], ["Links on This Page", "1"]]);
  assert.deepEqual(blocksOf(page, "row").map((row) => [row.title, row.open]), [["Opening checklist", { path: at("Opening checklist") }], ["Reading list", { path: at("Reading list") }]]);
  assert.ok(!JSON.stringify(page).includes(FAKE_KEY));

  const inside = await os.page("pages", { path: at("Opening checklist") });
  assert.deepEqual(inside.blocks[0], { kind: "markdown", text: "- [x] Lights on\n- [ ] Oven to 450" });
  assert.deepEqual(blocksOf(inside, "row").map((row) => [row.title, row.lead, row.open]), [["Start here", { tag: "Page" }, { path: at("Start here") }]]);
  assert.deepEqual(blocksOf(inside, "section").map((block) => block.label), ["Linked From"]);
  const empty = await os.page("pages", { path: at("") });
  assert.deepEqual([empty.title, empty.blocks, empty.empty], ["Untitled", [], "This page is empty."]);
});

test("a table reads as its rows, a tab per view, with a search box and the next part", async () => {
  const table = await os.page("pages", { path: at("Reading list") });
  assert.deepEqual([table.title, table.sub, table.search, table.next], ["Reading list", "65 rows", { hint: "Find a row" }, "60"]);
  assert.deepEqual(table.tabs, [{ label: "Everything", path: at("Reading list"), on: true }, { label: "Reading now", path: `${at("Reading list")}/v/readview0002`, on: false }]);
  assert.deepEqual(table.blocks[0], { kind: "section", label: "Rows", count: "65" });
  const rows = blocksOf(table, "row");
  assert.deepEqual(rows.slice(1, 4).map((row) => [row.title, row.sub]), [["Running a small shop", "To read · Page count 210 · Back office"], ["The sign painter", "Done"], ["Trade magazine 01", "To read"]]);
  assert.equal(rows[0].title, "Bread at home");
  assert.match(rows[0].sub!, /^Reading · ([A-Z][a-z]{2}|Today|Tomorrow|Yesterday)( [A-Z][a-z]{2} \d+( \d{4})?)? · Page count 320$/, "a choice by its name, a date in words");
  assert.equal(rows.length, 60);
  assert.deepEqual(blocksOf(await os.page("pages", { path: at("Reading list"), cursor: "60" }), "row").map((row) => row.title), ["Trade magazine 58", "Trade magazine 59", "Trade magazine 60", "Trade magazine 61", "Trade magazine 62"]);

  const view = await os.page("pages", { path: `${at("Reading list")}/v/readview0002` });
  assert.deepEqual([blocksOf(view, "row").map((row) => row.title), view.tabs![1].on, blocksOf(view, "section")[0].count], [["Bread at home"], true, "1"]);
  const found = await os.page("pages", { path: at("Reading list"), q: "SIGN" });
  assert.deepEqual([blocksOf(found, "section")[0], blocksOf(found, "row").map((row) => row.title)], [{ kind: "section", label: "Found", count: "1" }, ["The sign painter"]]);
  assert.deepEqual(blocksOf(await os.page("pages", { path: at("Reading list"), q: "back office" }), "row").map((row) => row.title), ["Running a small shop"], "a row's values are searched too");
  assert.equal((await os.page("pages", { path: at("Reading list"), q: "no such row" })).empty, "No row matches that.");
  assert.equal((await os.page("pages", { path: `${at("Reading list")}/v/readview0002`, q: "" })).empty, "Nothing in this view.");
  const small = await os.page("pages", { path: at("Shelves") });
  assert.deepEqual([small.sub, small.tabs, blocksOf(small, "row").map((row) => row.title)], ["2 rows", undefined, ["Front counter", "Back office"]]);
  for (const line of wordsOf({ ...table, tabs: [], blocks: table.blocks.map((block) => block.kind === "row" ? { ...block, open: undefined } : block) }))
    assert.doesNotMatch(line, /optreading|readstatus|\d{4}-\d\d-\d\d|<b>/, line);
});

test("a row opens with its values in words, its link, its own words, and the table it is in", async () => {
  const table = await os.page("pages", { path: at("Reading list") });
  const row = await os.page("pages", { path: (blocksOf(table, "row")[0].open as { path: string }).path });
  assert.deepEqual([row.title, row.sub], ["Bread at home", "A row of Reading list"]);
  const facts = Object.fromEntries(blocksOf(row, "fields")[0].items.map((item) => [item.label, item.value]));
  assert.deepEqual({ ...facts, Due: "" }, { Status: "Reading", Due: "", "Page count": "320", "Loved it": "Yes", "Where to buy": "books.example/bread", Notes: "Start at chapter 3. The shop login is token=[redacted]", Shelf: "Front counter" });
  assert.deepEqual(blocksOf(row, "row").map((item) => [item.title, item.open]), [["Where to buy", { url: "https://books.example/bread" }], ["In Reading list", { path: at("Reading list") }]]);
  assert.deepEqual(blocksOf(row, "markdown")[0].text, "## Why read it\n\nNadia swears by the overnight loaf.");
  assert.ok(!JSON.stringify(row).includes(FAKE_KEY));
  const plain = await os.page("pages", { path: (blocksOf(table, "row")[2].open as { path: string }).path });
  assert.deepEqual(blocksOf(plain, "fields")[0].items, [{ label: "Status", value: "Done" }, { label: "Loved it", value: "No" }]);
});

test("read-only: nothing is offered, nothing is taken, nothing changes; and pages that are not there", async () => {
  const before = await everything();
  for (const path of ["", "recent", at("Start here"), at("Reading list")]) {
    const page = await os.page("pages", { path });
    assert.equal(page.actions, undefined);
    assert.equal(page.blocks.some((block) => block.kind === "buttons" || (block.kind === "row" && (block.actions?.length || (block.lead && "check" in block.lead)))), false, path);
  }
  for (const act of [{ id: "tick", row: ids.get("Opening checklist")! }, { id: "delete", row: ids.get("Start here")! }, { id: "add", text: "x" }])
    await refused(os.page("pages", { path: at("Start here"), act }), "failed", /out of date/);
  assert.equal(await everything(), before);
  await refused(os.page("pages", { path: "p/zzzzzzzzzzzz" }), "not-found", /no longer in Pages/);
  await refused(os.page("pages", { path: "p/..%2F..%2Fx" }), "not-found");
  await refused(os.page("pages", { path: "nowhere" }), "not-found");
  await refused(os.page("pages", { path: `${at("Reading list")}/v/zzzzzzzzzzzz` }), "not-found");
  await refused(os.page("pages", { path: `${at("Start here")}/v/readview0002` }), "not-found");
  await refused(os.page("pages", { path: `${at("Start here")}/more` }), "not-found");
});

test("with Pages switched off the page and its downloads stop, and an OS with no pages says so", async () => {
  const res = await os.call("os.page", { area: "pages", path: at("Start here") });
  const transfer = res.ok ? (res.r as { transfer: string }).transfer : "";
  await os.feature("pages", false);
  try {
    await refused(os.page("pages"), "off", /Pages is turned off on your OS/);
    await refused(os.page("pages", { path: at("Start here") }), "off");
    await refused(os.pull(transfer), "off");
    assert.equal((await os.areas()).some((area) => area.id === "pages"), false);
  } finally { await os.feature("pages", true); }
  const bare = await phone({ config(cfg) { cfg.features.pages = true; } });
  try {
    const page = await bare.page("pages");
    assert.deepEqual([page.blocks, page.empty, page.sub], [[], "No pages yet. Make one in Pages on your OS.", "No pages"]);
    assert.equal((await bare.page("pages", { path: "recent" })).empty, "Nothing has changed lately.");
  } finally { await bare.stop(); }
  const off = await phone();
  try { await refused(off.page("pages"), "off"); } finally { await off.stop(); }
});
