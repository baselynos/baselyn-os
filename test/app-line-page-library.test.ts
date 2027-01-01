// The Library phone page against a throwaway OS with a made-up Library (test/phone-pages/library.ts).
// See the same pages with: node scripts/phone-page.ts library [image | all/Menus | --q menu | --cursor 60]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, put } from "./phone-pages/library.ts";
import type { FileRef } from "../server/app-line/protocol/messages.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const opened = async (file: FileRef) => { const res = await os.open(file); if (!res.ok) throw Object.assign(new Error(res.error.say), { kind: res.error.kind }); return res.r; };
const fileOf = (row: { open?: unknown }) => (row.open as { file: string }).file;

test("the first page: the folders, then the newest files, a tab per kind and a search box", async () => {
  const page = await os.page("library");
  assert.deepEqual([page.v, page.title, page.sub], [1, "Library", "79 files · 9 new this week"]);
  assert.deepEqual(page.tabs, [{ label: "All", path: "", on: true, count: 79 }, { label: "Pictures", path: "image", on: false, count: 4 },
    { label: "Video", path: "video", on: false, count: 1 }, { label: "Audio", path: "audio", on: false, count: 1 }, { label: "Documents", path: "doc", on: false, count: 73 }]);
  assert.deepEqual(page.search, { hint: "Find a file" });
  assert.deepEqual(blocksOf(page, "section"), [{ kind: "section", label: "Folders", count: "7" }, { kind: "section", label: "Newest First", count: "79" }]);
  const rows = blocksOf(page, "row"), folders = rows.slice(0, 7), files = rows.slice(7);
  assert.deepEqual(folders.map((row) => [row.title, row.value, row.open]), [
    ["Inbox", "4 files", { path: "all/Inbox" }], ["Clips", "1 file", { path: "all/Clips" }], ["Empty shelf", "No files", { path: "all/Empty%20shelf" }],
    ["Menus", "2 files", { path: "all/Menus" }], ["Orders", "70 files", { path: "all/Orders" }], ["Sounds", "1 file", { path: "all/Sounds" }],
    ["Harbor Street Bakery", "1 file", { path: "all/~harbor-street-bakery" }],
  ]);
  assert.equal(files.length, 60);
  assert.equal(page.next, "60");
  assert.deepEqual(files.slice(0, 4).map((row) => row.title), ["Honey loaf plate", "Menu draft v2", "Site walk notes", "Front window"]);
  assert.match(files[0].sub!, /^Library · Inbox · Studio · \d+ bytes$/);
  assert.match(files[0].value!, /^(Today|Yesterday)$/);
  assert.deepEqual([files[1].sub, files[2].sub], ["Library · Menus · 26 bytes", "Library · Inbox · Juno · 59 bytes"]);
  assert.match(files[3].sub!, /^Harbor Street Bakery · Images · \d+ bytes$/);
  // (made 10 days ago, so its month is whichever that was, and includes the year across Jan 1–10)
  assert.match(files.find((row) => row.title === "Order sheet 01")!.value!, /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d+(?: \d{4})?$/);
  // a picture's row carries its small version; anything else carries its kind
  assert.equal((files[0].lead as { picture: FileRef }).picture.mime, "image/webp");
  assert.deepEqual([files[1].lead, files[2].lead], [{ tag: "PDF" }, { tag: "NOTE" }]);
  // never shown: a key, a link that leads out of the Library, a watched folder, a path
  const words = wordsOf(page).join("\n");
  for (const hidden of ["owner", "Private plan", "Watched", os.box.dir]) assert.ok(!words.includes(hidden), hidden);
});

test("a tap opens the file, and a picture's small version, on this phone", async () => {
  const page = await os.page("library"), rows = blocksOf(page, "row");
  const note = await opened({ ref: fileOf(rows.find((row) => row.title === "Site walk notes")!) } as FileRef);
  assert.deepEqual(note.view, { as: "markdown", text: "# Site walk notes\n\nNadia wants the bread shelf by the door." });
  assert.deepEqual([note.file.name, note.file.where, note.file.kind], ["Site walk notes", "Library · Inbox · Juno", "note"]);

  const plate = rows.find((row) => row.title === "Honey loaf plate")!;
  const picture = await opened({ ref: fileOf(plate) } as FileRef);
  assert.equal(picture.view.as, "media");
  assert.deepEqual([picture.file.name, picture.file.fileName], ["Honey loaf plate", "2026-11-26_honey-loaf-plate__studio.png"]);
  const whole = await os.pull((picture.view as { transfer: string }).transfer);
  assert.deepEqual(whole, readFileSync(join(os.box.library, "Inbox", "Studio", "2026-11-26_honey-loaf-plate__studio.png")));

  const little = await opened((plate.lead as { picture: FileRef }).picture);
  assert.deepEqual([little.view.as, (little.view as { mime: string }).mime, little.file.kind], ["media", "image/webp", "picture"]);
  assert.deepEqual([little.file.name, little.file.fileName], ["Honey loaf plate", "2026-11-26_honey-loaf-plate__studio.webp"]);
  const bytes = await os.pull((little.view as { transfer: string }).transfer);
  assert.equal(bytes.length, little.file.size);
  assert.deepEqual([bytes.subarray(0, 4).toString(), bytes.subarray(8, 12).toString()], ["RIFF", "WEBP"]);
});

test("each tab: pictures as a grid with small versions, the rest as rows", async () => {
  const pictures = await os.page("library", { path: "image" });
  assert.deepEqual(blocksOf(pictures, "section"), [{ kind: "section", label: "Pictures", count: "4" }]);
  const grid = blocksOf(pictures, "pictures")[0].items;
  assert.deepEqual(grid.map((item) => [item.file.fileName, item.file.kind, item.thumb?.mime]), [
    ["2026-11-26_honey-loaf-plate__studio.png", "picture", "image/webp"], ["Front window.png", "picture", "image/webp"], ["2026-11-25_front-window-sign__studio.png", "picture", "image/webp"]]);
  // a drawing the phone cannot show small is a row that opens as a file
  assert.deepEqual(blocksOf(pictures, "row").map((row) => [row.title, row.lead]), [["Shelf diagram", { tag: "PIC" }]]);
  assert.equal(pictures.tabs!.find((tab) => tab.on)!.label, "Pictures");
  assert.equal(blocksOf(pictures, "row").some((row) => row.title === "Inbox"), false, "folders are on the All tab only");

  for (const [path, title, tag] of [["video", "Counter at opening", "VIDEO"], ["audio", "Door bell", "AUDIO"]] as const) {
    const page = await os.page("library", { path });
    const [only] = blocksOf(page, "row");
    if (path === "video") {
      // a video is offered its poster frame; this made-up clip has none, so opening it is refused and the phone keeps its tag
      const poster = (only.lead as { picture: FileRef }).picture;
      assert.deepEqual([only.title, poster.kind, poster.mime, poster.fileName], [title, "video", "image/webp", "Counter at opening.webp"]);
      const none = await os.call("files.open", { ref: poster.ref });
      assert.deepEqual(none.ok ? null : none.error.kind, "not-found");
    } else assert.deepEqual([only.title, only.lead], [title, { tag }]);
    assert.equal((await opened({ ref: fileOf(only) } as FileRef)).view.as, "media");
  }
  const docs = await os.page("library", { path: "doc" });
  assert.deepEqual(blocksOf(docs, "row").slice(0, 3).map((row) => [row.title, row.lead]), [["Menu draft v2", { tag: "PDF" }], ["Site walk notes", { tag: "NOTE" }], ["Plate prices", { tag: "SHEET" }]]);
  assert.equal(docs.next, "60");
});

test("search, the next part of a long list, a folder, and pages that are not there", async () => {
  const found = await os.page("library", { q: "MENU draft" });
  assert.deepEqual(blocksOf(found, "row").map((row) => row.title), ["Menu draft v2"]);
  assert.deepEqual(blocksOf(found, "section"), [{ kind: "section", label: "Found", count: "1" }]);
  assert.equal(found.sub, "1 file");
  const none = await os.page("library", { q: "no such file" });
  assert.deepEqual([none.blocks.length, none.empty], [0, "No file matches that."]);
  assert.equal(blocksOf(await os.page("library", { q: "owner" }), "row").length, 0, "a key file is not found by name either");

  const rest = await os.page("library", { cursor: "60" });
  assert.equal(rest.next, null);
  assert.deepEqual(rest.blocks.map((block) => block.kind), Array(19).fill("row"));
  assert.equal(blocksOf(rest, "row").at(-1)!.title, "Order sheet 70");
  await refused(os.page("library", { cursor: "the end" }), "failed");

  const menus = await os.page("library", { path: "all/Menus" });
  assert.deepEqual([menus.title, menus.sub, menus.search], ["Menus", "Library · Menus · 2 files · 2 new this week", { hint: "Find a file in this folder" }]);
  assert.deepEqual(menus.tabs!.map((tab) => [tab.path, tab.count]), [["all/Menus", 2], ["image/Menus", 0], ["video/Menus", 0], ["audio/Menus", 0], ["doc/Menus", 2]]);
  assert.deepEqual(blocksOf(menus, "row").map((row) => row.title), ["Menu draft v2", "Plate prices"]);
  const inbox = await os.page("library", { path: "all/Inbox" });
  assert.deepEqual(blocksOf(inbox, "row").slice(0, 3).map((row) => [row.title, row.value, row.open]),
    [["Alex", "No files", { path: "all/Inbox%2FAlex" }], ["Juno", "1 file", { path: "all/Inbox%2FJuno" }], ["Studio", "3 files", { path: "all/Inbox%2FStudio" }]]);
  const client = await os.page("library", { path: "all/~harbor-street-bakery" });
  assert.deepEqual([client.title, client.sub, blocksOf(client, "row").map((row) => row.title)], ["Harbor Street Bakery", "Harbor Street Bakery · 1 file · 1 new this week", ["Images", "Front window"]]);
  const empty = await os.page("library", { path: "all/Empty%20shelf" });
  assert.deepEqual([empty.blocks.length, empty.empty], [0, "Nothing in this folder yet."]);

  await refused(os.page("library", { path: "all/No%20such%20folder" }), "not-found", /no longer in your Library/);
  await refused(os.page("library", { path: "all/..%2F..%2Foutside" }), "not-found");
  await refused(os.page("library", { path: "all/%40watched" }), "not-found");
  await refused(os.page("library", { path: "all/" + encodeURIComponent(join(os.box.dir, "outside")) }), "not-found");
  await refused(os.page("library", { path: "everything" }), "not-found");
  await refused(os.page("library", { path: "all/Menus/more" }), "not-found");
  await refused(os.page("library", { act: { id: "archive", row: "Menus/Menu draft v2.pdf" } }), "failed", /out of date/);
});

test("switched off: the page, its files and its small pictures all stop; with Files off nothing is offered", async () => {
  const page = await os.page("library"), plate = blocksOf(page, "row").find((row) => row.title === "Honey loaf plate")!;
  const whole = { ref: fileOf(plate) } as FileRef, little = (plate.lead as { picture: FileRef }).picture;
  const pulled = await opened(little);
  await os.feature("library", false);
  try {
    await refused(os.page("library"), "off", /Library is turned off on your OS/);
    await refused(opened(whole), "off");
    await refused(opened(little), "off");
    await refused(os.pull((pulled.view as { transfer: string }).transfer), "off");
    assert.equal((await os.areas()).some((area) => area.id === "library"), false);
  } finally { await os.feature("library", true); }
  assert.equal((await opened(little)).view.as, "media");

  await os.feature("projects", false);
  try {
    const alone = await os.page("library");
    assert.equal(alone.sub, "78 files · 8 new this week");
    assert.equal(blocksOf(alone, "row").some((row) => row.title === "Harbor Street Bakery" || row.title === "Front window"), false);
    await refused(os.page("library", { path: "all/~harbor-street-bakery" }), "not-found");
  } finally { await os.feature("projects", true); }

  await os.feature("files", false);
  try {
    const bare = await os.page("library", { path: "image" });
    assert.deepEqual(bare.blocks, [{ kind: "text", text: "Files is turned off on your OS, so nothing here can be opened from the phone.", look: "quiet" }]);
    await refused(opened(whole), "off");
    await refused(opened(little), "off");
  } finally { await os.feature("files", true); }
});

test("the OS tab's row says how many files are new", async () => {
  await os.page("library");
  const area = (await os.areas()).find((item) => item.id === "library")!;
  assert.deepEqual([area.group, area.page, area.fact, area.count, area.alert], ["Files", true, "9 new files", undefined, false]);
});

test("the Library fact counts only the newest files the phone's list can show", async () => {
  const big = await phone({
    seed(box) {
      for (let i = 0; i < 1501; i++) put(join(box.library, "Orders", `Sample order ${i}.txt`), "made-up order", 0);
    },
  });
  try {
    const page = await big.page("library");
    const visible = page.tabs?.find((tab) => tab.on)?.count;
    assert.equal(visible, 1500);
    const fact = (await big.areas()).find((area) => area.id === "library")!.fact;
    assert.equal(fact, `${visible.toLocaleString("en-US")} new files`);
  } finally { await big.stop(); }
});
