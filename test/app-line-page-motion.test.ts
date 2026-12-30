// The Motion phone page against a throwaway OS with a made-up Studio (test/phone-pages/studio.ts).
// See it with: node scripts/phone-page.ts motion
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo } from "./phone-pages/motion.ts";
import type { FileRef } from "../server/app-line/protocol/messages.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));

test("the films that were rendered, each with its poster, opening in the viewer", async () => {
  const page = await os.page("motion");
  assert.deepEqual([page.title, page.sub, page.search, page.next], ["Motion", "1 film · 1 new this week", { hint: "Find a film" }, null]);
  const rows = blocksOf(page, "row");
  assert.deepEqual(rows.map((row) => [row.title, row.sub]), [["An opening hours card that slides in from the left", "Version 2 · made from your notes"]]);
  const poster = (rows[0].lead as { picture: FileRef }).picture;
  assert.deepEqual([poster.mime, poster.fileName], ["image/webp", "2026-11-23_opening-hours-card-v2__motion.webp"]);
  const small = await os.open(poster);
  assert.ok(small.ok && small.r.view.as === "media" && small.r.view.mime === "image/webp");
  const film = await os.open({ ref: (rows[0].open as { file: string }).file } as FileRef);
  assert.ok(film.ok && film.r.view.as === "media" && film.r.view.mime === "video/mp4");
  assert.equal((await os.pull((film.r.view as { transfer: string }).transfer)).toString(), "made-up film");
  for (const line of wordsOf({ ...page, blocks: rows.map((row) => ({ ...row, open: undefined, lead: undefined })) })) assert.doesNotMatch(line, /remotion|hyperframes|ab12cd34|__motion/i, line);
  assert.equal((await os.page("motion", { q: "no such film" })).empty, "No film matches that.");
  assert.equal((await os.areas()).find((item) => item.id === "motion")!.fact, "1 new film this week");
});

test("there is nothing to press and nowhere else to go, and switched off it stops", async () => {
  for (const path of ["render", "job/ab12cd34", "bay"]) await refused(os.page("motion", { path }), "not-found");
  for (const id of ["render", "revise", "cancel"]) await refused(os.page("motion", { act: { id } }), "failed", /out of date/);
  await os.feature("motion", false);
  try { await refused(os.page("motion"), "off", /Motion is turned off on your OS/); } finally { await os.feature("motion", true); }
  assert.equal((await os.page("motion")).title, "Motion");
});
