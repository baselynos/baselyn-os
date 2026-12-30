// The Voice phone page against a throwaway OS with a made-up Studio (test/phone-pages/studio.ts): two takes and a
// long run of short lines, so the list comes in parts. See it with: node scripts/phone-page.ts voice [--cursor 40]
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo } from "./phone-pages/voice.ts";
import type { FileRef } from "../server/app-line/protocol/messages.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));

test("the takes spoken, newest first, in parts, each playing in the viewer", async () => {
  const page = await os.page("voice");
  assert.deepEqual([page.title, page.sub, page.search, page.next], ["Voice", "43 takes · 2 new this week", { hint: "Find a take by its words" }, "40"]);
  assert.deepEqual(blocksOf(page, "section"), [{ kind: "section", label: "Newest First", count: "43" }]);
  const rows = blocksOf(page, "row");
  assert.equal(rows.length, 40);
  assert.deepEqual(rows.slice(0, 3).map((row) => [row.title, row.sub, row.lead]), [
    ["Welcome to Harbor Street Bakery. The honey loaf is out at seven.", "Voice: Eve · 16 bytes", { tag: "AUDIO" }],
    ["We close at three today. See you tomorrow.", "for Tomas · 16 bytes", { tag: "AUDIO" }],
    ["Order number 1 is ready.", "Voice: Eve · 12 bytes", { tag: "AUDIO" }]]);
  const rest = await os.page("voice", { cursor: "40" });
  assert.deepEqual([rest.next, rest.blocks.map((block) => block.kind)], [null, ["row", "row", "row"]]);
  const played = await os.open({ ref: (rows[0].open as { file: string }).file } as FileRef);
  assert.ok(played.ok && played.r.view.as === "media" && played.r.view.mime === "audio/mpeg");
  assert.equal((await os.pull((played.r.view as { transfer: string }).transfer)).toString(), "made-up take one");
  const words = wordsOf({ ...page, blocks: rows.map((row) => ({ ...row, open: undefined })) }).join("\n");
  for (const hidden of ["af_heart", "voice:eve", "tts-", "private take", "owner"]) assert.ok(!words.toLowerCase().includes(hidden), hidden);

  assert.deepEqual(blocksOf(await os.page("voice", { q: "close THREE" }), "row").map((row) => row.title), ["We close at three today. See you tomorrow."]);
  assert.equal(blocksOf(await os.page("voice", { q: "private" }), "row").length, 0, "a key-shaped file is not found either");
  assert.equal((await os.page("voice", { q: "no such take" })).empty, "No take matches that.");
  assert.equal((await os.areas()).find((item) => item.id === "voice")!.fact, "2 new takes this week");
});

test("there is nothing to press and nowhere else to go, and switched off it stops", async () => {
  for (const path of ["speak", "take/tts-1"]) await refused(os.page("voice", { path }), "not-found");
  for (const id of ["speak", "delete"]) await refused(os.page("voice", { act: { id, text: "Say this" } }), "failed", /out of date/);
  await os.feature("voice", false);
  try { await refused(os.page("voice"), "off", /Voice is turned off on your OS/); } finally { await os.feature("voice", true); }
  assert.equal((await os.page("voice")).title, "Voice");
});
