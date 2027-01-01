// The Office phone page against a throwaway OS with made-up recent files (test/phone-pages/office.ts).
// See the same page with: node scripts/phone-page.ts office [sheets]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, FAKE_KEY, YESTERDAY } from "./phone-pages/office.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const recentFile = () => readFileSync(join(os.box.dir, "data", "office", "recent.json"), "utf8");

test("the recent files, newest first, a tab per kind, and what a phone cannot be handed is left out", async () => {
  assert.deepEqual((await os.areas()).find((area) => area.id === "office"), { id: "office", name: "Office", note: "29 recent files",
    alert: false, locked: false, open: "page", screen: null, group: "Files", page: true, icon: "file-pen-line", fact: "29 recent files" });
  const page = await os.page("office");
  assert.deepEqual([page.title, page.sub, page.search, page.next, page.actions], ["Office", "29 recent files", { hint: "Find a file" }, "20", undefined]);
  assert.deepEqual(page.tabs!.map((tab) => [tab.label, tab.path, tab.on, tab.count]), [["All", "", true, 29], ["Documents", "docs", false, 24], ["Sheets", "sheets", false, 2], ["Decks", "decks", false, 1], ["PDFs", "pdfs", false, 2]]);
  assert.deepEqual(page.blocks[0], { kind: "section", label: "Opened Lately", count: "29" });
  const rows = blocksOf(page, "row");
  assert.deepEqual(rows.slice(0, 6).map((row) => [row.title, (row.lead as { tag: string }).tag, row.sub]), [
    ["Care plan quote", "Doc", "Library · Documents · 16 bytes"], ["Plate prices", "Sheet", "Harbor Street Bakery · Docs · 13 bytes"], ["Menu draft v2", "PDF", "Library · Documents · 17 bytes"],
    ["Order sheet", "Sheet", "Shop files · 25 bytes"], ["Site walk notes", "Note", "Library · Documents · 107 bytes"], ["Spring menu deck", "Deck", "Library · Documents · 12 bytes"]]);
  assert.deepEqual(rows.slice(0, 3).map((row) => row.value), ["2 hr ago", "5 hr ago", YESTERDAY]);
  assert.match(rows[3].value!, /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d+(?: \d{4})?$/);
  assert.equal(rows.length, 19, "20 of the list, less the one in a watched folder");
  assert.equal(rows.some((row) => /Receipt|Gone since/.test(row.title)), false);
  assert.deepEqual(page.blocks.at(-1), { kind: "text", look: "quiet", text: "1 more file can only be opened on your OS." });
  for (const line of wordsOf({ ...page, blocks: page.blocks.map((block) => block.kind === "row" ? { ...block, open: undefined } : block) }))
    assert.doesNotMatch(line, /\d{4}-\d\d-\d\dT|\/tmp\/|bwos-content|→|\bl\/|\bf\/\d/, line);

  const rest = await os.page("office", { cursor: page.next! });
  assert.deepEqual([rest.blocks.map((block) => block.kind === "row" && block.title), rest.next], [["Kitchen note 14", "Kitchen note 15", "Kitchen note 16", "Kitchen note 17", "Kitchen note 18", "Kitchen note 19", "Kitchen note 20", "Kitchen note 21", "Kitchen note 22 (signed)"], null]);
});

test("a tab, the search box, and a page that is not there", async () => {
  const sheets = await os.page("office", { path: "sheets" });
  assert.deepEqual([blocksOf(sheets, "row").map((row) => row.title), sheets.tabs![2].on, sheets.next], [["Plate prices", "Order sheet"], true, null]);
  assert.deepEqual(blocksOf(await os.page("office", { path: "decks" }), "row").map((row) => row.title), ["Spring menu deck"]);
  assert.deepEqual(blocksOf(await os.page("office", { path: "pdfs" }), "row").map((row) => row.title), ["Menu draft v2"]);
  const found = await os.page("office", { q: "MENU" });
  assert.deepEqual([blocksOf(found, "section")[0], blocksOf(found, "row").map((row) => row.title)], [{ kind: "section", label: "Found", count: "2" }, ["Menu draft v2", "Spring menu deck"]]);
  assert.deepEqual(blocksOf(await os.page("office", { q: "harbor" }), "row").map((row) => row.title), ["Plate prices"], "the place a file is in is searched too");
  const none = await os.page("office", { path: "sheets", q: "no such file" });
  assert.deepEqual([none.blocks, none.empty], [[], "No recent file matches that."]);
  await refused(os.page("office", { path: "nowhere" }), "not-found");
  await refused(os.page("office", { path: "docs/more" }), "not-found");
  await refused(os.page("office", { cursor: "not-a-number" }), "failed");
});

test("Office shows and searches the same readable title when a file name mixes underscores and spaces", async () => {
  const rows = blocksOf(await os.page("office", { q: "kitchen note 22 (signed)" }), "row");
  assert.deepEqual(rows.map((row) => row.title), ["Kitchen note 22 (signed)"]);
  const opened = await os.call("files.open", { ref: (rows[0].open as { file: string }).file });
  assert.deepEqual(opened.ok && [opened.r.file.name, opened.r.file.fileName], ["Kitchen note 22 (signed)", "Kitchen_note_22 (signed).txt"]);
});

test("a tap opens the file through the phone's own file store, from the Library, a project and a workspace", async () => {
  const rows = blocksOf(await os.page("office"), "row"), ref = (title: string) => (rows.find((row) => row.title === title)!.open as { file: string }).file;
  const note = await os.call("files.open", { ref: ref("Site walk notes") });
  assert.ok(note.ok && note.r.view.as === "markdown");
  assert.match(note.ok && note.r.view.as === "markdown" ? note.r.view.text : "", /Door code is password: \[redacted\]/);
  assert.ok(!JSON.stringify(note).includes(FAKE_KEY));
  assert.deepEqual(note.ok && [note.r.file.name, note.r.file.fileName, note.r.file.where, note.r.file.kind], ["Site walk notes", "Site walk notes.md", "Library · Documents", "note"]);
  for (const [title, where, kind] of [["Care plan quote", "Library · Documents", "doc"], ["Plate prices", "Harbor Street Bakery · Docs", "sheet"], ["Order sheet", "Shop files", "sheet"], ["Spring menu deck", "Library · Documents", "slides"]]) {
    const opened = await os.call("files.open", { ref: ref(title) });
    assert.deepEqual(opened.ok && [opened.r.file.where, opened.r.file.kind, opened.r.view.as], [where, kind, "download"], title);
  }
});

test("read-only: no button is offered and none is taken, and looking does not change the recent list", async () => {
  const before = recentFile();
  const page = await os.page("office");
  assert.equal(page.blocks.some((block) => block.kind === "buttons" || (block.kind === "row" && block.actions?.length)), false);
  for (const act of [{ id: "forget", row: "l/Documents/Care plan quote.docx" }, { id: "open" }, { id: "delete", row: "x" }])
    await refused(os.page("office", { act }), "failed", /out of date/);
  await os.call("files.open", { ref: (blocksOf(page, "row")[0].open as { file: string }).file });
  assert.equal(recentFile(), before);
});

test("with Files off nothing can be opened and the page says so; with Office off the page and its downloads stop", async () => {
  await os.feature("files", false);
  try {
    const page = await os.page("office", { path: "sheets" });
    assert.deepEqual(page.blocks, [{ kind: "text", look: "quiet", text: "Files are turned off on your OS, so these can't be opened from the phone." }]);
  } finally { await os.feature("files", true); }
  const res = await os.call("os.page", { area: "office" });
  const transfer = res.ok ? (res.r as { transfer: string }).transfer : "";
  await os.feature("office", false);
  try {
    await refused(os.page("office"), "off", /Office is turned off on your OS/);
    await refused(os.pull(transfer), "off");
    assert.equal((await os.areas()).some((area) => area.id === "office"), false);
  } finally { await os.feature("office", true); }
  assert.equal((await os.page("office")).title, "Office");
});

test("an OS where nothing was opened yet says so", async () => {
  const bare = await phone();
  try {
    const page = await bare.page("office");
    assert.deepEqual([page.blocks, page.empty, page.sub], [[], "Nothing has been opened in Office lately.", "No recent files"]);
    assert.equal((await bare.page("office", { path: "pdfs" })).empty, "No PDFs opened lately.");
    assert.equal((await bare.areas()).find((area) => area.id === "office")!.fact, undefined);
  } finally { await bare.stop(); }
});
