// The Studio (images) phone page against a throwaway OS with a made-up Studio (test/phone-pages/studio.ts), and what
// every Studio area's page says on an OS where nothing was made, or where an engine was never set up.
// See the same pages with: node scripts/phone-page.ts studio [prompts | image/<path> | --q sign | --cursor 60]
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { BOARD, demo, FAKE_KEY, PLATE } from "./phone-pages/studio.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const image = (path: string) => "image/" + encodeURIComponent(path);

test("the pictures made from a prompt, newest first, as a grid in parts", async () => {
  const page = await os.page("studio");
  assert.deepEqual([page.title, page.sub, page.next, page.search], ["Studio", "65 pictures", "60", { hint: "Find a picture by its prompt" }]);
  assert.deepEqual(page.tabs, [{ label: "Pictures", path: "", on: true }, { label: "With Prompts", path: "prompts", on: false }]);
  assert.deepEqual(page.blocks.map((block) => block.kind), ["section", "pictures"]);
  const grid = blocksOf(page, "pictures")[0].items;
  assert.equal(grid.length, 60);
  assert.deepEqual(grid.slice(0, 3).map((item) => [item.file.fileName, item.file.where, item.thumb?.mime]), [
    ["2026-11-26_honey-loaf-plate-1024x1024__studio.png", "Library · Inbox · Studio", "image/webp"],
    ["2026-11-25_window-sign__tomas.png", "Library · Inbox · Tomas", "image/webp"],
    ["2026-11-24_menu-board__studio.png", "Harbor Street Bakery · Images", "image/webp"]]);
  const names = grid.map((item) => item.file.fileName);
  assert.equal(names.some((name) => /Counter photo|motion|\.mp3|\.mp4/.test(name!)), false, "a photo, a film's poster and sounds are not Studio pictures");
  const rest = await os.page("studio", { cursor: "60" });
  assert.deepEqual([rest.next, rest.blocks.map((block) => block.kind), blocksOf(rest, "pictures")[0].items.length], [null, ["pictures"], 5]);

  const opened = await os.open(grid[0].file), small = await os.open(grid[0].thumb!);
  assert.ok(opened.ok && opened.r.view.as === "media" && small.ok && small.r.view.as === "media" && (small.r.view as { mime: string }).mime === "image/webp");
  const area = (await os.areas()).find((item) => item.id === "studio")!;
  assert.deepEqual([area.group, area.page, area.fact, area.count], ["Content", true, "3 new pictures this week", undefined]);
});

test("the same pictures with their prompts, searched, and one opened with its prompt and facts", async () => {
  const page = await os.page("studio", { path: "prompts" });
  assert.equal(page.tabs![1].on, true);
  const rows = blocksOf(page, "row");
  assert.equal(rows.length, 60);
  assert.deepEqual(rows.slice(0, 3).map((row) => [row.title, row.sub, row.open]), [
    // (the prompt is covered whole and then cut, never cut first: a key half cut away could not be told from words)
    ["A honey loaf on a bone-white plate by a front window, morning light. Never print [redacted].", "Alex", { path: image(PLATE) }],
    ["A hand-painted sign for a bakery window", "Tomas", { path: image("Inbox/Tomas/2026-11-25_window-sign__tomas.png") }],
    ["A chalk menu board with three plates", "Alex · Harbor Street Bakery", { path: image(BOARD) }]]);
  assert.equal((rows[0].lead as { picture: { mime: string } }).picture.mime, "image/webp");
  assert.deepEqual(blocksOf(await os.page("studio", { path: "prompts", q: "SIGN window" }), "row").map((row) => row.title), ["A hand-painted sign for a bakery window"]);
  const none = await os.page("studio", { q: "no such picture" });
  assert.deepEqual([none.blocks.length, none.empty], [0, "No picture matches that."]);

  const one = await os.page("studio", { path: image(PLATE) });
  assert.equal(one.title, "A Picture");
  assert.deepEqual(one.blocks.map((block) => block.kind), ["pictures", "section", "text", "fields"]);
  assert.equal(blocksOf(one, "text")[0].text, "A honey loaf on a bone-white plate by a front window, morning light. Never print [redacted].");
  assert.deepEqual(blocksOf(one, "fields")[0].items.filter((item) => item.label !== "Made" && item.label !== "Size"),
    [{ label: "Asked for by", value: "Alex" }, { label: "Shape", value: "Square" }, { label: "Kept in", value: "Library · Inbox · Studio" }]);
  const sign = await os.page("studio", { path: image("Inbox/Tomas/2026-11-25_window-sign__tomas.png") });
  assert.deepEqual(blocksOf(sign, "fields")[0].items.filter((item) => !["Made", "Size", "Kept in"].includes(item.label)),
    [{ label: "Asked for by", value: "Tomas" }, { label: "Shape", value: "Wide" }, { label: "Made with", value: "Google" }, { label: "Tags", value: "sign" }]);
  assert.equal((await os.page("studio", { path: image(BOARD) })).blocks.length, 4);
  assert.ok(!JSON.stringify([page, one]).includes(FAKE_KEY));
  for (const shown of [page, one, sign]) for (const line of wordsOf({ ...shown, blocks: shown.blocks.map((block) => block.kind === "row" ? { ...block, open: undefined, lead: undefined } : block.kind === "pictures" ? {} : block) }))
    assert.doesNotMatch(line, /antigravity|\bnone\b|jobId|__studio|\/tmp\/|\b1:1\b|16:9/, line);

  // a picture is named only by a path the Library's own list of made pictures holds
  for (const path of ["Inbox/Alex/Counter photo.png", "Inbox/Studio/Motion/2026-11-23_opening-hours-card-v2__motion.jpg", "../config.json", "Inbox/Studio/../../config.json",
    os.box.dir + "/config.json", "@watched/x.png", "Inbox/Studio/no-such.png"]) await refused(os.page("studio", { path: image(path) }), "not-found", /no longer in your Library/);
  await refused(os.page("studio", { path: "image" }), "not-found");
  await refused(os.page("studio", { path: image(PLATE) + "/more" }), "not-found");
  await refused(os.page("studio", { act: { id: "make" } }), "failed", /out of date/);
});

test("switched off, with Projects or Files off, and on an OS where nothing was made or an engine was never set up", async () => {
  const page = await os.page("studio"), first = blocksOf(page, "pictures")[0].items[0];
  await os.feature("studio", false);
  try {
    await refused(os.page("studio"), "off", /Studio is turned off on your OS/);
    for (const area of ["songs", "video", "motion", "voice"]) await refused(os.page(area), "off"); // Studio's own areas go with it
  } finally { await os.feature("studio", true); }
  await os.feature("projects", false);
  try {
    assert.equal((await os.page("studio")).sub, "64 pictures");
    await refused(os.page("studio", { path: image(BOARD) }), "not-found");
  } finally { await os.feature("projects", true); }
  await os.feature("files", false);
  try {
    assert.deepEqual((await os.page("studio")).blocks, [{ kind: "text", text: "Files is turned off on your OS, so nothing here can be opened from the phone.", look: "quiet" }]);
    await refused(os.page("studio", { path: image(PLATE) }), "not-found", /cannot be opened from the phone/);
    const again = await os.open(first.file);
    assert.equal(again.ok, false);
  } finally { await os.feature("files", true); }

  // an OS with the engines' addresses but nothing made yet
  const bare = await phone({ env: demo.env });
  try {
    const pages = await Promise.all(["studio", "songs", "video", "motion", "voice"].map((area) => bare.page(area)));
    assert.deepEqual(pages.map((page) => [page.blocks.length, page.empty]), [
      [0, "No pictures yet. Make one in Studio on your OS."], [0, "No songs yet. Make one in Songs on your OS."], [0, "No clips yet. Make one in Video on your OS."],
      [0, "No films yet. Make one in Motion on your OS."], [0, "No voice takes yet. Make one in Voice on your OS."]]);
    for (const page of pages) assert.equal(page.search, undefined, page.title);
    assert.equal((await bare.page("studio", { path: "prompts" })).empty, "No pictures yet. Make one in Studio on your OS.");
  } finally { await bare.stop(); }
  // an OS with no song service and no video engine: those two are not places there, the rest still draw
  const plain = await phone({});
  try {
    const listed = (await plain.areas()).map((area) => area.id);
    assert.deepEqual(["studio", "motion", "voice", "songs", "video"].map((area) => listed.includes(area)), [true, true, true, false, false]);
    await refused(plain.page("songs"), "off", /Songs is turned off/);
    await refused(plain.page("video"), "off", /Video is turned off/);
    assert.equal((await plain.page("motion")).title, "Motion");
  } finally { await plain.stop(); }
});
