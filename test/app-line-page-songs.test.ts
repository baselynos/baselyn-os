// The Songs phone page against a throwaway OS with a made-up Studio (test/phone-pages/studio.ts): three songs on the
// Songs screen's own list, their takes filed in the Library. See the pages with: node scripts/phone-page.ts songs [song/s1]
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo } from "./phone-pages/songs.ts";
import { FAKE_KEY } from "./phone-pages/studio.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));

test("the songs made, newest first: title, style, length and when", async () => {
  const page = await os.page("songs");
  assert.deepEqual([page.title, page.sub, page.search, page.next, page.every], ["Songs", "3 songs", { hint: "Find a song" }, null, undefined]);
  assert.deepEqual(blocksOf(page, "section"), [{ kind: "section", label: "Newest First", count: "3" }]);
  const rows = blocksOf(page, "row");
  assert.deepEqual(rows.map((row) => [row.title, row.sub, row.lead, row.tone, row.open]), [
    ["Closing Time Waltz", "Slow waltz, piano · 1 min", { dot: "alert" }, "alert", { path: "song/s3" }],
    ["Proofing Hour", "Calm piano, no drums · 45 seconds", { dot: "good" }, undefined, { path: "song/s2" }],
    ["Morning Oven", "Warm folk, acoustic guitar, soft male voice · 1 min 32 s · 2 takes", { dot: "good" }, undefined, { path: "song/s1" }]]);
  assert.equal(rows[0].value, "Did not finish");
  assert.match(rows[2].value!, /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d+(?: \d{4})?$/);
  assert.deepEqual(blocksOf(await os.page("songs", { q: "OVEN hums" }), "row").map((row) => row.title), ["Morning Oven"], "found by its lyrics too");
  const none = await os.page("songs", { q: "no such song" });
  assert.deepEqual([none.blocks.length, none.empty], [0, "No song matches that."]);
  assert.deepEqual((await os.page("songs", { cursor: "40" })).blocks, []);
  const area = (await os.areas()).find((item) => item.id === "songs")!;
  assert.deepEqual([area.group, area.page, area.fact, area.count, area.alert], ["Content", true, "3 songs", undefined, false]);
});

test("one song: its takes play in the viewer, then its facts and its lyrics as text", async () => {
  const page = await os.page("songs", { path: "song/s1" });
  assert.deepEqual([page.title, page.blocks.map((block) => block.kind)], ["Morning Oven", ["section", "file", "file", "fields", "section", "text", "section", "text"]]);
  assert.match(page.sub!, /^1 min 32 s · [A-Z][a-z]{2} [A-Z][a-z]{2} \d+(?: \d{4})?$/);
  const takes = blocksOf(page, "file");
  assert.deepEqual(takes.map((take) => [take.file.fileName, take.file.kind, take.file.where, take.sub]), [
    ["2026-11-19 Morning Oven take 1.mp3", "audio", "Library · Inbox · Studio · Songs", "Take 1 · 1 min 32 s"],
    ["2026-11-19 Morning Oven take 2.mp3", "audio", "Library · Inbox · Studio · Songs", "Take 2 · 1 min 32 s"]]);
  const played = await os.open(takes[0].file);
  assert.ok(played.ok && played.r.view.as === "media" && played.r.view.mime === "audio/mpeg");
  assert.equal((await os.pull((played.r.view as { transfer: string }).transfer)).toString(), "made-up song take 1");
  assert.deepEqual(blocksOf(page, "fields")[0].items.filter((item) => item.label !== "When"), [{ label: "Style", value: "Warm folk, acoustic guitar, soft male voice" },
    { label: "Length", value: "1 min 32 s" }, { label: "Tempo", value: "96 beats a minute" }, { label: "Key", value: "G major" }, { label: "Sung in", value: "English" }, { label: "Asked for by", value: "Alex" }]);
  assert.deepEqual(blocksOf(page, "text").map((block) => block.text), ["A warm song about opening the bakery before sunrise.", "[Verse]\nThe oven hums before the light\n\n[Chorus]\nMorning oven, bring the day"]);

  const quiet = await os.page("songs", { path: "song/s2" });
  assert.deepEqual(blocksOf(quiet, "text"), [{ kind: "text", text: "Take 1 is no longer in your Library, or cannot be opened from the phone.", look: "quiet" },
    { kind: "text", text: "No words: this one is instrumental.", look: "quiet" }]);
  assert.equal(blocksOf(quiet, "fields")[0].items.find((item) => item.label === "Asked for by")!.value, "Tomas");
  const failed = await os.page("songs", { path: "song/s3" });
  assert.deepEqual(failed.blocks[0], { kind: "card", title: "This song did not finish", tone: "alert", body: "Open Songs on your OS to see what went wrong." });
  const words = wordsOf([page, quiet, failed]).join("\n");
  for (const hidden of [FAKE_KEY, "CUDA", "ACE-Step", "owner", "song-s1", "queued"]) assert.ok(!words.includes(hidden), hidden);

  await refused(os.page("songs", { path: "song/nosuchsong" }), "not-found", /no longer in Songs/);
  await refused(os.page("songs", { path: "song/s1/more" }), "not-found");
  await refused(os.page("songs", { path: "make" }), "not-found");
  await refused(os.page("songs", { act: { id: "make" } }), "failed", /out of date/);
});

test("switched off: the page and a take already offered both stop", async () => {
  const take = blocksOf(await os.page("songs", { path: "song/s1" }), "file")[0].file;
  await os.feature("songs", false);
  try {
    await refused(os.page("songs"), "off", /Songs is turned off on your OS/);
    assert.equal((await os.areas()).some((area) => area.id === "songs"), false);
    assert.equal((await os.open(take)).ok, false, "Songs offered the take, so it closes with Songs, though the Library it is kept in is still on");
  } finally { await os.feature("songs", true); }
  assert.ok((await os.open(take)).ok);
  await os.feature("library", false);
  try { assert.equal((await os.open(take)).ok, false); } finally { await os.feature("library", true); }
  assert.equal((await os.page("songs")).title, "Songs");
});
