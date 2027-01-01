// No phone request may hold the OS for long. A throwaway OS with made-up data at a quarter of the size
// scripts/phone-load.ts uses (5,000 Library files, a Files workspace of 5,000 entries, 75 skills, 500 content items,
// 1,250 jots, 8 projects), a timer inside it that writes down every hold of its thread (test/phone-pages/lag.mjs),
// then `os.areas`, Today, Jot's list and every area's first page, cold and warm.
//
// The bar is 50 ms warm and 250 ms cold at FULL size, on a quiet machine: `node scripts/phone-load.ts` measures that.
// This test runs beside everything else on a shared machine, so it only catches the kind of mistake the bar is for:
// a page that reads a whole big folder, or thousands of rows, while its request holds the thread. Those take hundreds
// of milliseconds even at this size; the limits here are three times the bar, and three times that again on GitHub's
// shared machines (CI is set there), where a neighbor can hold a processor for longer than a page does.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { phone } from "./phone-pages/demo.ts";
import { loadDemo, measureAll } from "./phone-pages/load.ts";

test("os.areas, Today, Jot's list and every area's first page give the OS's thread back", { timeout: 300_000 }, async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "bwos-load-")), lagFile = join(scratch, "held.txt");
  const os = await phone(loadDemo({ library: 5000, files: 5000, skills: 75, content: 500, jots: 1250, projects: 8 }, lagFile));
  try {
    const rows = await measureAll(os, lagFile, (line) => t.diagnostic(line), 35_000); // (35 s: the short caches have run out, so "warm" reads again)
    assert.ok(rows.length >= 15, "the areas with pages were measured");
    const shared = process.env.CI ? 3 : 1, cold = 750 * shared, warm = 150 * shared;
    const over = rows.filter((row) => row.cold.longest > cold || row.cold.after > cold || row.warm.longest > warm || row.warm.after > warm)
      .map((row) => `${row.what}: cold ${row.cold.longest} ms (${row.cold.after} after), warm ${row.warm.longest} ms (${row.warm.after} after)`);
    assert.deepEqual(over, [], "a request held the OS's thread far longer than the bar");

    // A phone that goes away in the middle of a search: its read stops, and phones are served all the while. Two
    // phones then run as many searches at once as the OS allows in all (two each): had the abandoned read been left
    // running it would hold a place, and one of these would be told the OS is busy.
    const second = await os.another("Second phone");
    const abandoned = os.page("files", { q: "sample note 0" }).catch(() => null);
    await new Promise((done) => setTimeout(done, 40));
    os.hangUp();
    await os.redial();
    const found = await Promise.all([os.page("files", { q: "sample note 0001" }), os.page("files", { q: "sample note 0002" }), second.page("files", { q: "sample note 0003" }), second.page("files", { q: "sample note 0004" })]);
    assert.deepEqual(found.map((page) => page.title), ["Files", "Files", "Files", "Files"], "all four were served: none was told the OS is busy");
    void abandoned;
    // one phone over its own share is told so in a plain line, at once, and the other phone's search still answers
    const many = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => second.page("files", { q: "sample note 001" + i })));
    const refused = many.flatMap((result) => result.status === "rejected" ? [result.reason as { kind: string; message: string }] : []);
    assert.ok(refused.length >= 1 && refused.every((error) => error.kind === "busy" && /busy reading for your phone/.test(error.message)), JSON.stringify(refused.map((error) => error.message)));
    assert.equal((await os.page("files", { q: "sample note 0005" })).title, "Files");
  } finally { await os.stop(); rmSync(scratch, { recursive: true, force: true }); }
});
