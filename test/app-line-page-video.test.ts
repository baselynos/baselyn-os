// The Video phone page against a throwaway OS with a made-up Studio (test/phone-pages/studio.ts).
// See it with: node scripts/phone-page.ts video
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo } from "./phone-pages/video.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));

test("the clips made, newest first, each opening in the viewer", async () => {
  const page = await os.page("video");
  assert.deepEqual([page.title, page.sub, page.search, page.next], ["Video", "2 clips · 1 new this week", { hint: "Find a clip" }, null]);
  assert.deepEqual(blocksOf(page, "section"), [{ kind: "section", label: "Newest First", count: "2" }]);
  const rows = blocksOf(page, "row");
  assert.deepEqual(rows.map((row) => [row.title, row.sub, row.lead]), [
    ["Steam rising from a fresh loaf, slow push in", "Sample Local · 5 seconds", { tag: "VIDEO" }],
    ["The bakery door opens at seven, first light", "Sample Paid · 8 seconds · no sound · $0.60", { tag: "VIDEO" }]]);
  const opened = await os.open({ ref: (rows[0].open as { file: string }).file } as any);
  assert.ok(opened.ok && opened.r.view.as === "media" && opened.r.view.mime === "video/mp4");
  assert.equal((await os.pull((opened.r.view as { transfer: string }).transfer)).toString(), "made-up clip one");
  assert.deepEqual([opened.r.file.fileName, opened.r.file.where], ["2026-11-22_steam-rising-from-a-loaf__video.mp4", "Library · Inbox · Studio · Video"]);
  for (const line of wordsOf({ ...page, blocks: rows.map((row) => ({ ...row, open: undefined })) })) assert.doesNotMatch(line, /video:|video-\d|ltx|__video|usd/i, line);

  assert.deepEqual(blocksOf(await os.page("video", { q: "DOOR seven" }), "row").map((row) => row.title), ["The bakery door opens at seven, first light"]);
  const none = await os.page("video", { q: "no such clip" });
  assert.deepEqual([none.blocks.length, none.empty], [0, "No clip matches that."]);
  const area = (await os.areas()).find((item) => item.id === "video")!;
  assert.deepEqual([area.group, area.page, area.fact, area.count], ["Content", true, "1 new clip this week", undefined]);
});

test("there is nothing to press and nowhere else to go, and switched off it stops", async () => {
  for (const path of ["make", "clip/video-1", "estimate"]) await refused(os.page("video", { path }), "not-found");
  for (const id of ["make", "estimate", "cancel", "retry"]) await refused(os.page("video", { act: { id } }), "failed", /out of date/);
  await os.feature("video", false);
  try {
    await refused(os.page("video"), "off", /Video is turned off on your OS/);
    assert.equal((await os.areas()).some((area) => area.id === "video"), false);
  } finally { await os.feature("video", true); }
  assert.equal((await os.page("video")).title, "Video");
});
