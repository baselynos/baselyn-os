// The Files phone page against a throwaway OS with a made-up shop's workspace (test/phone-pages/files.ts), with
// everything it must never list sitting next to what it shows. See the same pages with: node scripts/phone-page.ts files [in/0/<folder>]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, demoWith, FAKE_KEY } from "./phone-pages/files.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const titles = (page: Awaited<ReturnType<Phone["page"]>>) => blocksOf(page, "row").map((row) => row.title);
// no path of this machine is ever shown, and nothing from the list of things that stay on the OS
const NEVER = /\.env|secret|id_rsa|\.pem|credentials|sqlite|node_modules|obsidian|Notebook|journal|Outside|Linked folder|outside/i;
const clean = (page: unknown) => { for (const line of wordsOf(page)) { assert.doesNotMatch(line, NEVER, line); assert.ok(!line.includes(os.box.dir), line); } };

test("the OS tab row, and the workspaces (one of them away)", async () => {
  const row = (await os.areas()).find((area) => area.id === "files")!;
  assert.deepEqual([row.group, row.page, row.fact, row.count, row.alert], ["Files", true, "2 workspaces", undefined, false]);
  const page = await os.page("files");
  assert.deepEqual([page.title, page.sub, page.search], ["Files", "2 workspaces", { hint: "Find a file" }]);
  assert.deepEqual(page.blocks, [{ kind: "section", label: "Workspaces", count: "2" }, { kind: "row", title: "Workshop", id: "0", open: { path: "in/0" } },
    { kind: "row", title: "Away drive", id: "1", sub: "Not connected right now", tone: "quiet" }]);
  const away = await os.page("files", { path: "in/1" });
  assert.deepEqual([away.blocks, away.empty], [[], "This workspace is not connected right now."]);
});

test("a workspace: folders, then files with what they are, their size and the day they changed", async () => {
  const page = await os.page("files", { path: "in/0" });
  assert.deepEqual([page.title, page.sub, page.search, page.next], ["Workshop", "3 folders · 2 files", { hint: "Find a file" }, null]);
  assert.deepEqual(page.blocks.slice(0, 5), [{ kind: "section", label: "Folders", count: "3" },
    { kind: "row", title: "Harbor Street Bakery", id: "in/0/Harbor%20Street%20Bakery", open: { path: "in/0/Harbor%20Street%20Bakery" } },
    { kind: "row", title: "Lantern", id: "in/0/Lantern", open: { path: "in/0/Lantern" } }, { kind: "row", title: "Millbrook", id: "in/0/Millbrook", open: { path: "in/0/Millbrook" } },
    { kind: "section", label: "Files", count: "2" }]);
  const files = blocksOf(page, "row").slice(3);
  assert.deepEqual(files.map((row) => [row.title, row.lead, row.sub, row.value, typeof (row.open as { file: string }).file]), [
    ["Price list", { tag: "SHEET" }, "24 bytes", "Today", "string"], ["Read me first", { tag: "NOTE" }, "35 bytes", "Today", "string"]]);
  clean(page);
});

test("a folder inside, and a tap on a file opens it through the phone's own file store", async () => {
  const docs = await os.page("files", { path: "in/0/Harbor%20Street%20Bakery/Docs" });
  assert.deepEqual([docs.title, docs.sub], ["Docs", "Workshop → Harbor Street Bakery · 2 files"]);
  assert.deepEqual(blocksOf(docs, "row").map((row) => [row.title, row.lead]), [["Menu draft v2", { tag: "PDF" }], ["Site walk notes", { tag: "NOTE" }]]);
  const note = blocksOf(docs, "row")[1].open as { file: string };
  const opened = await os.call("files.open", { ref: note.file });
  assert.ok(opened.ok, JSON.stringify(opened));
  assert.deepEqual([opened.r.file.name, opened.r.file.fileName], ["Site walk notes", "Site walk notes.md"]);
  const photos = await os.page("files", { path: "in/0/Harbor%20Street%20Bakery/Photos" });
  assert.deepEqual(blocksOf(photos, "row").map((row) => row.lead), [{ tag: "PIC" }, { tag: "PIC" }]);
  const empty = await os.page("files", { path: "in/0/Harbor%20Street%20Bakery/Empty%20folder" });
  assert.deepEqual([empty.blocks, empty.empty], [[], "This folder is empty."]);
  // the note itself is untouched: reading is all this page does
  assert.ok(readFileSync(join(os.box.dir, "workshop", "Harbor Street Bakery", "Docs", "Site walk notes.md"), "utf8").includes(FAKE_KEY));
  assert.equal(blocksOf(docs, "buttons").length + (docs.actions?.length ?? 0), 0);
});

test("what is never listed: dot names, keys, logins, databases, a notes vault, and links", async () => {
  const root = await os.page("files", { path: "in/0" });
  assert.deepEqual(titles(root), ["Harbor Street Bakery", "Lantern", "Millbrook", "Price list", "Read me first"]);
  const lantern = await os.page("files", { path: "in/0/Lantern" });
  assert.deepEqual(titles(lantern), ["Deep", "Flyer notes"], "a link is never listed, wherever it leads: not out of the workspace, not to a file inside it");
  clean([root, lantern]);
  for (const path of ["in/0/.secret-plans", "in/0/Notebook", "in/0/Lantern/node_modules", "in/0/Lantern/Linked%20folder", "in/0/Lantern/Link%20to%20read%20me.md", "in/0/..", "in/0/%2E%2E", "in/0/..%2Foutside", "in/0/Lantern/..%2F..%2Foutside",
    "in/0/Lantern%2F..%2F..%2Foutside", "in/0/Read%20me%20first.md", "in/0/No%20such%20folder", "in/9", "in/-1", "in/0x0", "in", "out/0", "in/0/Lantern/%00"])
    await assert.rejects(os.page("files", { path }), (error: any) => error.kind === "not-found" || error.kind === "failed", path);
  for (const q of ["secret", "outside", "journal", "id_rsa", ".pem", "credentials", "sqlite", "index.js", "plan", ".env", "app.json"]) {
    const found = await os.page("files", { q });
    assert.deepEqual([found.blocks, found.empty], [[], `Nothing found for “${q}”.`], q);
  }
});

test("the search box: here and below, a few folders deep, saying where each one is", async () => {
  const all = await os.page("files", { q: "FLYER" });
  assert.deepEqual([all.title, all.sub], ["Files", "Found in every workspace"]);
  assert.deepEqual(blocksOf(all, "row").map((row) => [row.title, row.sub]), [["Buried flyer note", "9 bytes · Workshop → Lantern → Deep → Deeper → Deepest"], ["Flyer notes", "23 bytes · Workshop → Lantern"]]);
  const folders = await os.page("files", { path: "in/0", q: "year" });
  assert.deepEqual(blocksOf(folders, "row").map((row) => [row.title, row.sub, row.open]), [2024, 2025, 2026].map((year) =>
    [`Year ${year}`, "Workshop → Millbrook → Invoices", { path: `in/0/Millbrook/Invoices/Year%20${year}` }]));
  const inside = await os.page("files", { path: "in/0/Harbor%20Street%20Bakery", q: "notes" });
  assert.deepEqual([inside.sub, titles(inside)], ["Found in Workshop → Harbor Street Bakery", ["Site walk notes"]]);
  const none = await os.page("files", { path: "in/0/Lantern", q: "invoice" });
  assert.deepEqual([none.blocks, none.empty], [[], "Nothing found for “invoice”."]);
});

test("a Files search cut short still says when nothing was found", async () => {
  const path = "in/0/Sample%20archive", root = join(os.box.dir, "workshop", "Sample archive");
  try {
    for (let i = 0; i < 400; i++) mkdirSync(join(root, `Box ${i}`), { recursive: true });
    const page = await os.page("files", { path, q: "receipt" });
    assert.deepEqual(page.blocks, []);
    assert.equal(page.empty, "Nothing found for “receipt” in the folders searched. Look on your OS to search the rest.");
    const match = await os.page("files", { path, q: "box 12" });
    assert.ok(titles(match).includes("Box 12"));
    assert.match(wordsOf(match).join(" "), /There may be more/);
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test("a Files search at the result limit only warns if there is another match", async () => {
  const path = "in/0/Sample%20archive", root = join(os.box.dir, "workshop", "Sample archive");
  try {
    for (let i = 0; i < 300; i++) mkdirSync(join(root, `Receipt ${i}`), { recursive: true });
    const finalPage = async () => {
      let page = await os.page("files", { path, q: "receipt" });
      while (page.next) page = await os.page("files", { path, q: "receipt", cursor: page.next });
      return page;
    };
    assert.doesNotMatch(wordsOf(await finalPage()).join(" "), /There may be more/);
    mkdirSync(join(root, "Receipt 300"));
    assert.match(wordsOf(await finalPage()).join(" "), /There may be more/);
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test("Files search sees the same redacted and shortened titles as the rows", async () => {
  const folder = join(os.box.dir, "workshop", "Lantern");
  const hidden = [FAKE_KEY + ".txt", "Printed price list " + "with changes ".repeat(8) + "unseen ending.txt"];
  for (const name of hidden) writeFileSync(join(folder, name), "sample");
  try {
    const names = titles(await os.page("files", { path: "in/0/Lantern" }));
    assert.ok(names.includes("[redacted]"));
    assert.ok(names.some((name) => name.startsWith("Printed price list") && !name.includes("unseen ending")));
    for (const q of ["madeupmadeup", "unseen ending", ".txt"]) assert.deepEqual(titles(await os.page("files", { q })), [], q);
    assert.deepEqual(titles(await os.page("files", { q: "[redacted]" })), ["[redacted]"]);
  } finally {
    for (const name of hidden) unlinkSync(join(folder, name));
  }
});

test("a stalled Files directory times out and frees the shared read slot", async () => {
  const stalled = await phone({
    ...demo,
    env(box) {
      const preload = join(box.dir, "stalled-files.cjs");
      writeFileSync(preload, `const fs = require("node:fs/promises");
const timers = require("node:timers");
const open = fs.opendir;
fs.opendir = (path, ...args) => path === ${JSON.stringify(join(box.dir, "workshop", "Lantern"))} ? new Promise(() => {}) : open(path, ...args);
const timeout = AbortSignal.timeout;
AbortSignal.timeout = (ms) => timeout(ms === 20000 ? 100 : ms);
require("node:module").syncBuiltinESMExports();`);
      return { ...demo.env?.(box), NODE_OPTIONS: `--require=${preload}` };
    },
  });
  try {
    const path = "in/0/Lantern";
    await Promise.race([
      refused(stalled.page("files", { path }), "busy", /reading for your phone/),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Files kept waiting on the stalled directory")), 1000).unref()),
    ]);
    const normal = await stalled.page("files", { path: "in/0/Harbor%20Street%20Bakery" });
    assert.deepEqual(titles(normal), ["Docs", "Empty folder", "Photos"]);
  } finally { await stalled.stop(); }
});

test("a long folder comes in parts, and so does a long search", async () => {
  const first = await os.page("files", { path: "in/0/Millbrook/Invoices" });
  assert.deepEqual([first.sub, first.next], ["Workshop → Millbrook · 3 folders · 70 files", "60"]);
  assert.deepEqual(blocksOf(first, "section"), [{ kind: "section", label: "Folders", count: "3" }, { kind: "section", label: "Files", count: "70" }]);
  assert.equal(blocksOf(first, "row").length, 60);
  const rest = await os.page("files", { path: "in/0/Millbrook/Invoices", cursor: first.next! });
  assert.deepEqual([rest.next, rest.blocks.length, blocksOf(rest, "section").length, titles(rest).at(-1)], [null, 13, 0, "Invoice 070"]);
  const found = await os.page("files", { path: "in/0", q: "invoice" });
  assert.equal(found.next, "60");
  assert.equal(titles(found)[0], "Invoices");
  assert.equal(blocksOf(await os.page("files", { path: "in/0", q: "invoice", cursor: found.next! }), "row").length, 11);
});

test("no button the page never had, and the area switched off", async () => {
  for (const id of ["upload", "delete", "rename", "save"]) await refused(os.page("files", { path: "in/0", act: { id, row: "Read me first", text: "x" } }), "failed", /out of date/);
  const page = await os.page("files", { path: "in/0" });
  const file = (blocksOf(page, "row").at(-1)!.open as { file: string }).file;
  await os.feature("files", false);
  try {
    await refused(os.page("files"), "off", /Files is turned off on your OS/);
    await refused(os.page("files", { path: "in/0" }), "off");
    assert.equal((await os.areas()).some((area) => area.id === "files"), false);
    assert.equal((await os.call("files.open", { ref: file })).ok, false, "a file it offered stops opening too");
  } finally { await os.feature("files", true); }
  assert.equal((await os.page("files")).title, "Files");
});

test("an OS with one workspace opens straight in it; one with none says so", async () => {
  const one = await phone(demoWith(1));
  try {
    const page = await one.page("files");
    assert.deepEqual([page.title, page.sub, titles(page).slice(0, 2)], ["Files", "Workshop · 3 folders · 2 files", ["Harbor Street Bakery", "Lantern"]]);
    assert.deepEqual((await one.page("files", { path: "in/0/Lantern" })).sub, "Workshop · 1 folder · 1 file");
  } finally { await one.stop(); }
  const none = await phone(demoWith(0));
  try {
    const page = await none.page("files");
    assert.deepEqual([page.blocks, page.empty, page.search], [[], "No workspaces are set up for Files on this OS.", undefined]);
    assert.equal((await none.areas()).find((area) => area.id === "files")!.fact, undefined);
    assert.deepEqual((await none.page("files", { q: "anything" })).blocks, []);
  } finally { await none.stop(); }
});

test("a NAS share the OS's own Files shows is named, not opened: the phone line cannot open a file from it yet", async () => {
  const shared = await phone(demoWith(1, true));
  try {
    const page = await shared.page("files");
    assert.deepEqual(page.blocks, [{ kind: "section", label: "Workspaces", count: "1" }, { kind: "row", title: "Workshop", id: "0", open: { path: "in/0" } },
      { kind: "text", text: "Alex's NAS folder: open it in Files on your OS.", look: "quiet" }]);
    await assert.rejects(shared.page("files", { path: "in/1" }), (error: any) => error.kind === "not-found");
    assert.deepEqual((await shared.page("files", { q: "recipes" })).blocks, []);
  } finally { await shared.stop(); }
  const only = await phone(demoWith(0, true));
  try { assert.equal((await only.page("files")).empty, "No workspaces are set up for Files on this OS. Alex's NAS folder: open it in Files on your OS."); }
  finally { await only.stop(); }
});
