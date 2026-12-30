// Filters in Pages (Notion beside it, where
// each filter is a chip above the table and a category's filter is a list to tick several from). The dropdowns in a
// popover open (the popover used to cancel the press that opens them), a filter on a property with choices takes
// several of them, and each filter is a chip above the rows. The built UI on a real OS server in Chrome.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { newId } from "../src/lib/pages-model.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, db = "";
const pages: Page[] = [];
const name = newId(), heard = newId(), got = newId(), view = newId(), right = newId(), verified = newId(), look = newId();
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => { c.features = { ...(c.features ?? {}), pages: true }; });
  srv = await start(box, { BWOS_DIST: dist });
  const api = client(box);
  const made = await api.post("/os/api/pages", { kind: "db", title: "Made-up songs", schema: {
    props: [{ id: name, name: "Song", type: "title" },
      { id: heard, name: "Heard", type: "select", options: [{ id: right, name: "You said it's right", color: "pink" }, { id: verified, name: "Verified", color: "green" }, { id: look, name: "Needs a look", color: "orange" }] },
      { id: got, name: "Got it", type: "checkbox" }],
    views: [{ id: view, name: "All songs", type: "table" }],
  } });
  db = made.data?.id; assert.ok(db, "made the database");
  const rows: [string, string | null][] = [["Paper Lanterns", right], ["Low Tide Radio", verified], ["Second Street", verified], ["Glass Orchard", look], ["Untagged Demo", null]];
  for (const [title, h] of rows) assert.ok((await api.post(`/os/api/pages/${db}/rows`, { title, values: h ? { [heard]: h } : {} })).data?.id, `made ${title}`);
  chrome = await launch((found as { bin: string }).bin);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  for (const p of pages) await step(() => p.close());
  await step(() => chrome?.close());
  await step(async () => { if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv); });
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});

const open = async () => {
  const page = await chrome!.newPage({ width: 1280, height: 860 });
  pages.push(page);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=pages`);
  const row = `[...document.querySelectorAll(".pg-tree-row")].find((r) => r.textContent.includes("Made-up songs"))`;
  await page.waitFor(row, "the database in the page tree", 30_000);
  await page.click(row, "the database");
  await page.waitFor(`document.querySelector(".pg-db-tools")`, "the table");
  return page;
};
const shot = async (page: Page, file: string) => { if (SHOTS) writeFileSync(join(SHOTS, file), await page.shot()); };
const names = `[...document.querySelectorAll(".pg-table .pg-row-name")].map((n) => n.textContent).join(" | ")`;
const tool = (label: string) => `[...document.querySelectorAll(".pg-db-tools .btn")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))`;
const inPop = (label: string) => `[...document.querySelectorAll(".pg-pop button")].find((b) => b.textContent.includes(${JSON.stringify(label)}))`;
const chips = `[...document.querySelectorAll(".pg-chip:not(.add) .pg-chip-t")].map((c) => c.textContent.trim()).join(" | ")`;
const saved = async () => (await client(box).get(`/os/api/pages/${db}`)).data.schema.views[0].filter;

test("the dropdowns in the Filter box open: the press on one isn't cancelled", { skip: SKIP }, async () => {
  const page = await open();
  await page.click(tool("Filter"), "Filter");
  await page.click(inPop("Add a filter"), "Add a filter");
  await page.waitFor(`document.querySelectorAll(".pg-pop .pg-rule select").length >= 2`, "the new filter's dropdowns");
  // a real mouse press on the property dropdown: a cancelled mousedown is a dropdown that never opens
  await page.eval(`window.__pressed = []; window.addEventListener("mousedown", (e) => window.__pressed.push([e.target.tagName, e.defaultPrevented]))`);
  await page.mouse(`document.querySelector(".pg-pop .pg-rule select")`, "the property dropdown");
  assert.deepEqual(await page.eval(`window.__pressed.at(-1)`), ["SELECT", false], "the press reaches the dropdown");
  // and picking another property changes the filter (what she couldn't do)
  await page.eval(`(() => { const s = document.querySelector(".pg-pop .pg-rule select"); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; set.call(s, ${JSON.stringify(heard)}); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.waitFor(`document.querySelectorAll(".pg-pop .pg-tick").length === 3`, "the Heard filter: its three choices to tick");
  assert.equal(await page.eval(names), "Paper Lanterns | Low Tide Radio | Second Street | Glass Orchard | Untagged Demo", "nothing ticked: every row still shows");
  assert.deepEqual(page.errors, []);
});

test("a filter on a property with choices takes several, and shows as a chip above the rows", { skip: SKIP }, async () => {
  const page = await open();
  await page.waitValue(chips, "Heard: Any", "the filter from before, as a chip");
  await page.click(`document.querySelector(".pg-chip:not(.add)")`, "the Heard chip");
  await page.click(inPop("You said it's right"), "You said it's right");
  await page.waitValue(names, "Paper Lanterns", "only what's ticked");
  await page.click(inPop("Needs a look"), "Needs a look");
  await page.waitValue(names, "Paper Lanterns | Glass Orchard", "two ticked: rows with either");
  await page.waitValue(chips, "Heard: You said it's right, Needs a look", "the chip says what's ticked");
  await shot(page, "5-filter-chip.png");
  assert.deepEqual(await saved(), [{ prop: heard, op: "is", values: [right, look] }]);
  // "is not" turns it round; rows with nothing picked count as not those
  await page.eval(`(() => { const s = document.querySelector(".pg-pop .pg-one select"); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; set.call(s, "is-not"); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.waitValue(names, "Low Tide Radio | Second Street | Untagged Demo", "everything but the two ticked");
  await page.press("Escape");
  // a second filter from the + chip; both must pass
  await page.click(`document.querySelector(".pg-chip.add")`, "the + Filter chip");
  await page.click(inPop("Got it"), "Got it");
  await page.waitValue(chips, "Heard: not You said it's right, Needs a look | Got it: is checked", "two chips");
  await page.waitValue(names, "", "none of the three is ticked off");
  await page.click(inPop("Remove"), "Remove this filter");
  await page.waitValue(chips, "Heard: not You said it's right, Needs a look", "one chip left");
  // the same after a reload: it's the view's
  const again = await open();
  await again.waitValue(names, "Low Tide Radio | Second Street | Untagged Demo", "the same after a reload");
  assert.deepEqual([...page.errors, ...again.errors], []);
});
