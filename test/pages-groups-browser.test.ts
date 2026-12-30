// Groups in Pages (Kira, through ): a table, list or gallery splits into groups by a Select, Status or
// Multi-select property; a tap on a group's heading folds it shut, the fold is still there after a reload, Fold all
// leaves only the headings, and New on a heading makes the row in that group. The built UI on a real OS server in Chrome.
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
const SHOTS = process.env.BWOS_SHOTS; // a folder to keep screenshots in (for showing the work), else none are taken

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, db = "";
const pages: Page[] = [];
const name = newId(), cat = newId(), mood = newId(), view = newId(), cozy = newId(), spooky = newId(), school = newId();
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => { c.features = { ...(c.features ?? {}), pages: true }; });
  srv = await start(box, { BWOS_DIST: dist });
  const api = client(box);
  // a made-up reading list: three categories, one row with none
  const made = await api.post("/os/api/pages", { kind: "db", title: "Made-up reading list", schema: {
    props: [{ id: name, name: "Name", type: "title" },
      { id: cat, name: "Category", type: "select", options: [{ id: cozy, name: "Cozy", color: "pink" }, { id: spooky, name: "Spooky", color: "purple" }, { id: school, name: "School", color: "blue" }] },
      { id: mood, name: "Note", type: "text" }],
    views: [{ id: view, name: "Everything", type: "table" }],
  } });
  db = made.data?.id; assert.ok(db, "made the database");
  const rows: [string, string | null][] = [["The Lantern Shop", cozy], ["Tea at Midnight", cozy], ["The Hollow Stairs", spooky], ["Chapter 4 notes", school], ["Unsorted find", null]];
  for (const [title, c] of rows) assert.ok((await api.post(`/os/api/pages/${db}/rows`, { title, values: c ? { [cat]: c } : {} })).data?.id, `made ${title}`);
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

const open = async (touch = false) => {
  const page = await chrome!.newPage(touch ? { width: 820, height: 1180 } : { width: 1280, height: 860 }, { mobile: touch });
  pages.push(page);
  if (touch) await page.touchOnly();
  await page.smallIpadFit(false); // the natural iPad size: the small-iPad fit has its own test (ipad-fit-browser)
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=pages`);
  const row = `[...document.querySelectorAll(".pg-tree-row")].find((r) => r.textContent.includes("Made-up reading list"))`;
  await page.waitFor(row, "the database in the page tree", 30_000);
  await page.eval(`document.head.appendChild(Object.assign(document.createElement("style"), { textContent: ".nb-banners { display: none !important; }" })) && true`);
  await page.eval(`document.fonts.ready.then(() => true)`);
  await page.settle();
  await (touch ? page.tap(row, "the database") : page.click(row, "the database"));
  await page.waitFor(`document.querySelectorAll(".pg-table .pg-row-name").length >= 1 || document.querySelector(".pg-grp-t")`, "the table");
  return page;
};
const shot = async (page: Page, file: string) => { if (SHOTS) writeFileSync(join(SHOTS, file), await page.shot()); };
const heads = `[...document.querySelectorAll(".pg-grp-t")].map((h) => h.querySelector(".pg-tag").textContent + " " + h.querySelector(".pg-count").textContent + (h.getAttribute("aria-expanded") === "true" ? "" : " shut")).join(" | ")`;
const names = `[...document.querySelectorAll(".pg-table .pg-row-name")].map((n) => n.textContent).join(" | ")`;
const groupBtn = `[...document.querySelectorAll(".pg-db-tools .btn")].find((b) => b.textContent.trim().startsWith("Group"))`;
const menuItem = (label: string) => `[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const popItem = (label: string) => `[...document.querySelectorAll(".pg-list-i, .pg-pop-foot .btn")].find((b) => b.textContent.includes(${JSON.stringify(label)}))`;
const head = (label: string) => `[...document.querySelectorAll(".pg-grp-t")].find((h) => h.textContent.includes(${JSON.stringify(label)}))`;

test("a table groups by Category; a heading folds its group, and the fold is kept", { skip: SKIP }, async () => {
  const page = await open();
  assert.equal(await page.eval(heads), "", "no groups until one is picked");
  await shot(page, "1-before.png");
  assert.equal(await page.eval(`!!${groupBtn}`), false, "no Group button until there's a grouping: it's in the ⋯");
  await page.click(`document.querySelector(".pg-db-tools .pg-db-more button")`, "the table's ⋯");
  await page.waitFor(menuItem("Group"), "Group in the ⋯");
  await page.click(menuItem("Group"), "Group");
  await page.waitFor(popItem("Category"), "the Group by list");
  assert.equal(await page.eval(`!!${popItem("Note")}`), false, "only properties with choices are offered");
  await page.click(popItem("Category"), "Category");
  await page.waitValue(heads, "Cozy 2 | Spooky 1 | School 1 | No Category 1", "one group a category, in the property's order, the rest last");
  assert.equal(await page.eval(names), "The Lantern Shop | Tea at Midnight | The Hollow Stairs | Chapter 4 notes | Unsorted find");
  assert.equal(await page.eval(`${groupBtn}.textContent.trim()`), "Group: Category");
  await page.press("Escape");
  await shot(page, "2-grouped.png");
  await page.click(head("Cozy"), "the Cozy heading");
  await page.waitValue(names, "The Hollow Stairs | Chapter 4 notes | Unsorted find", "Cozy's rows are folded away");
  assert.equal(await page.eval(heads), "Cozy 2 shut | Spooky 1 | School 1 | No Category 1", "its heading and count stay");
  // Fold all leaves only the headings; opening one shows just that category
  await page.click(groupBtn, "Group");
  await page.click(popItem("Fold all"), "Fold all");
  await page.waitValue(names, "", "every group folded");
  await page.press("Escape");
  await page.click(head("Spooky"), "the Spooky heading");
  await page.waitValue(names, "The Hollow Stairs", "only Spooky shows");
  await shot(page, "3-only-spooky.png");
  // the grouping is the view's (saved on the server); the folds are this device's, and both are there after a reload
  const again = await open();
  await again.waitValue(heads, "Cozy 2 shut | Spooky 1 | School 1 shut | No Category 1 shut", "the same after a reload");
  assert.equal(await again.eval(names), "The Hollow Stairs");
  const saved = (await client(box).get(`/os/api/pages/${db}`)).data.schema.views[0];
  assert.equal(saved.sections, cat);
  // Open all, then No grouping puts the plain table back
  await again.click(groupBtn, "Group");
  await again.click(popItem("Open all"), "Open all");
  await again.waitValue(heads, "Cozy 2 | Spooky 1 | School 1 | No Category 1", "every group open");
  assert.deepEqual([...page.errors, ...again.errors], []);
});

test("on a touch screen a tap folds a group, and New on a heading makes the row in that group", { skip: SKIP }, async () => {
  const page = await open(true);
  await page.waitFor(head("School"), "the groups");
  await page.tap(head("School"), "the School heading");
  await page.waitFor(`${head("School")}.getAttribute("aria-expanded") === "false"`, "School folded");
  await page.tap(head("School"), "the School heading");
  await page.waitFor(`${head("School")}.getAttribute("aria-expanded") === "true"`, "School open again");
  await page.tap(`document.querySelector('.pg-grp-h [aria-label="New in School"]')`, "New in School");
  await page.waitFor(`${head("School")}.textContent.includes("2")`, "the new row counted under School");
  const rows = (await client(box).get(`/os/api/pages/${db}`)).data.rows as { values: Record<string, unknown> }[];
  assert.equal(rows.filter((r) => r.values[cat] === school).length, 2);
  await shot(page, "4-ipad.png");
  // a list groups the same way
  const v = (await client(box).get(`/os/api/pages/${db}`)).data.schema;
  await client(box).patch(`/os/api/pages/${db}`, { schema: { ...v, views: [{ ...v.views[0], type: "list" }] } });
  const list = await open(true);
  await list.waitFor(`document.querySelectorAll(".pg-group .pg-li").length === 6`, "the list, grouped");
  await list.tap(head("Cozy"), "the Cozy heading");
  await list.waitFor(`document.querySelectorAll(".pg-group .pg-li").length === 4`, "Cozy folded in the list");
  assert.deepEqual([...page.errors, ...list.errors], []);
});
