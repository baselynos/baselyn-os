// Every phone page, checked the way the app checks it. For EVERY area in the registry (server/app-line/pages/index.ts),
// with that area's made-up data (test/phone-pages/<area>.ts): its row in `os.areas`, its first page, each tab, and
// every row and card that opens another page, one level deep. Each answer goes through test/phone-pages/check.ts:
// the app's own rules (what it would silently drop or cut) and the words rules a machine can check.
// A new area fails here until it has made-up data and every page it links to is one the app draws whole.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { areaProblems, linksOf, problems } from "./phone-pages/check.ts";
import { phone, type Demo } from "./phone-pages/demo.ts";

const PAGES = join(import.meta.dirname, "..", "server", "app-line", "pages");
// the registry's own lines: `import <name> from "./<area>.ts";`
const AREAS = [...readFileSync(join(PAGES, "index.ts"), "utf8").matchAll(/^import \w+ from "\.\/([\w-]+)\.ts";$/gm)].map((found) => found[1]);

test("the registry lists the areas this test walks", () => {
  assert.ok(AREAS.length >= 20, `only ${AREAS.length} areas were found in pages/index.ts`);
  for (const area of AREAS) assert.ok(existsSync(join(import.meta.dirname, "phone-pages", `${area}.ts`)), `${area} has no made-up data (test/phone-pages/${area}.ts), so its pages cannot be checked`);
});

test("the checker itself: it names what the app would drop or cut, and the words a page must not show", () => {
  const good = { v: 1, title: "Schedules", sub: "3 jobs on", tabs: [{ label: "On", path: "", on: true, count: 3 }], search: { hint: "Find a job" }, every: 60, next: "60", empty: "No jobs.",
    blocks: [{ kind: "section", label: "Juno", count: "2" }, { kind: "row", id: "a", title: "Morning digest", sub: "Last ran Today 8:00 AM", lead: { dot: "good" }, open: { path: "job/a" } },
      { kind: "row", title: "Answer in Today", open: { need: "ask:ASK-0000000A" } },
      { kind: "card", title: "A post", body: "Words.", actions: [{ id: "aside", label: "Not this one", confirm: "Set it aside?" }] }, { kind: "meter", label: "This week", value: 27, max: 100, say: "27% used" },
      { kind: "fields", items: [{ label: "Runs", value: "Every day" }] }, { kind: "text", text: "The owner's own note, written 2026-11-27 in notes_file.md" },
      { kind: "file", file: { ref: "r1", name: "2026-11-26_plate__studio.png", kind: "picture", size: 12, where: "Library" } }, { kind: "buttons", actions: [{ id: "add", label: "Add a task", look: "yellow", ask: { hint: "What needs doing?" } }] }] };
  assert.deepEqual(problems(good), []);
  assert.deepEqual(problems({ v: 2, blocks: [] }), ["not a version 1 page with a list of blocks"]);
  const bad = { v: 1, title: "", extra: 1, every: 2, tabs: [{ label: "On", path: "", on: "yes" }], blocks: [
    { kind: "row", title: "Ran 2026-11-27T15:00:00Z", sub: "status: in_progress", value: "undefined", lines: 9, lead: { dot: "green" }, open: { path: "a", url: "https://example.com" }, tone: "loud" },
    { kind: "row", title: "x".repeat(401), open: { url: "http://plain.example" }, lead: { time: "8:00 AM", tag: "PDF" } },
    { kind: "row", title: "Kept in ~/Projects/sample/notes", open: { path: "p".repeat(301) }, actions: [{ id: "a", label: "A", look: "yellow" }, { id: "b", label: "B", look: "yellow" }] },
    { kind: "meter", label: "Week", value: 120, max: 100, say: "x" }, { kind: "chart", points: [] }, { kind: "fields", items: [{ label: "A", value: "" }] },
    { kind: "file", file: { ref: "", name: "File", kind: "movie", size: -1, where: "" } }, { kind: "stats", items: [] }, { kind: "text", text: "Count: NaN", look: "quiet" }] };
  const found = problems(bad);
  for (const piece of ["page: \"extra\" is not a field the app knows", "page: title is blank", "tab 1: on is not true or false", "page: every is not 5 to 3600 seconds",
    "block 1 (row) title: an ISO date (\"2026-11-27T15:00:00\")", "block 1 (row) sub: snake_case (\"in_progress\")", "block 1 (row) value: says \"undefined\"", "block 1 (row): lines is not 1 to 6",
    "block 1 (row) lead: dot \"green\" is not one of alert, live, good, quiet", "block 1 (row) open: a link is exactly one of path, file, talk, url, need (this has 2)", "block 1 (row): tone \"loud\" is not one of alert, quiet",
    "block 2 (row): title is 401 characters (the app cuts it at 400)", "block 2 (row) open: not an https address the app opens", "block 2 (row) lead: a lead is one of time, tag, face, picture, check, dot (this has time and tag)",
    "block 3 (row) title: a folder path (\"Kept in ~/Projects/sample/notes\")", "block 3 (row) open: a path over 300 characters, or not a path", "block 3 (row): two yellow buttons",
    "block 4 (meter): a meter needs 0 ≤ value ≤ max and max over 0", "block 5 (chart): \"chart\" is not a kind of block the app draws", "block 6 (fields) pair 1 (A): value is blank",
    "block 7 (file) file ref: not an id the app can hand back", "block 7 (file) file: kind \"movie\" is not one of note, pdf, doc, sheet, slides, picture, video, audio, other", "block 7 (file) file: size is not a number",
    "block 8 (stats): stats holds 1 to 4 numbers", "block 9 (text) text: says \"NaN\""]) assert.ok(found.includes(piece), `the checker missed: ${piece}\n(it found: ${found.join(" | ")})`);
  assert.deepEqual(problems({ v: 1, title: "Files", blocks: [{ kind: "row", title: "Docs", sub: "Workshop → ~/shop/docs/menus" }] }, true), [], "in Files, a folder's own place is what the page is about");
  assert.deepEqual(areaProblems({ id: "rooms", name: "Rooms", note: "", alert: false, locked: false, open: "screen", screen: "crew", group: "Crew" }), []);
  assert.deepEqual(areaProblems({ id: "usage", name: "AI usage", note: "n", alert: "no", locked: false, open: "page", screen: "crew", fact: "used_percent 91", count: 0 }),
    ["alert is not true or false", "screen does not go with open", "fact \"used_percent 91\" is not a short plain line", "count is not a whole number over 0"]);
});

for (const name of AREAS) {
  const area = name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
  test(`${name}: every page the app is sent is one it draws whole`, { timeout: 180_000 }, async () => {
    const demo: Demo = (await import(join(import.meta.dirname, "phone-pages", `${name}.ts`))).demo;
    const os = await phone(demo);
    try {
      const wrong: string[] = [], listed = await os.areas();
      for (const row of listed) for (const problem of areaProblems(row)) wrong.push(`os.areas, ${row.id}: ${problem}`);
      const mine = listed.find((row) => row.id === area);
      assert.ok(mine?.page, `${area} is not listed with a page on an OS that has its made-up data`);
      const on = new Set(listed.filter((row) => row.page).map((row) => row.id));
      const first = await os.page(area);
      for (const problem of problems(first, area === "files")) wrong.push(`first page: ${problem}`);
      assert.ok(first.blocks.length > 0, `${area}'s first page is empty with its made-up data`);
      let walked = 0;
      for (const link of linksOf(first, area)) {
        if (link.area === area && link.path === "") continue; // (the first page again)
        if (!on.has(link.area)) { wrong.push(`first page links to "${link.area}", which is not on or has no page here`); continue; }
        let page;
        try { page = await os.page(link.area, { path: link.path }); }
        catch (error) { wrong.push(`${link.area}/${link.path}: a link the OS refuses ("${(error as Error).message}")`); continue; }
        walked++;
        for (const problem of problems(page, link.area === "files")) wrong.push(`${link.area}/${link.path}: ${problem}`);
        // its tabs and rows must lead somewhere too, but they are not followed: one level deep
      }
      assert.deepEqual(wrong, [], `${area}: ${wrong.length} problem(s) on ${walked + 1} page(s)`);
    } finally { await os.stop(); }
  });
}
