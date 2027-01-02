// The Market's setups (setup recipes) in Chrome, the built UI on a real OS server: a setup none of
// whose pieces can be put in here is still looked over, never "Already Set Up" (only one whose every piece is already on
// says that), and its Install stays off; the review is a modal that takes the focus, keeps Tab and Shift+Tab inside it,
// and gives the focus back to the button that opened it on Escape or Cancel; and on an OS with sign-in off each setup
// says why it can't be looked over on screen and names its pieces in its help, with no plan worked out. `npm test` runs it when Chrome is
// there and skips it, saying why, when it isn't.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { computeBundleSha256, computeTemplateSha256, type PinnedFile } from "../server/catalog.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

const COMMIT = "50d3aa21b4f8c9e0123456789abcdef012345678";
const sha256 = (b: string) => createHash("sha256").update(Buffer.from(b, "utf8")).digest("hex");
const SIGN_IN = "Setups can only be looked over or installed on an OS with sign-in turned on, from the owner's own sign-in.";
const NOTHING_APPLIES = "Nothing in it can be put in on this OS right now. Look it over to see why.";

/** A local catalog: one look, and three setups (one with something to put in, one with nothing that can be put in
 *  here, one whose every piece is already on). */
function catalogFiles(): Record<string, Buffer> {
  const look: Record<string, string> = {
    "skin.json": JSON.stringify({ name: "Midnight Slate", radius: { md: "12px" }, defaultTheme: "dark", themeColor: { dark: "#0c1118", light: "#f4f7fb" } }),
    "skin.css": ":root { --bg-0: #0c1118; --signal: #38bdf8; }\n",
  };
  const files: PinnedFile[] = Object.entries(look).map(([path, body]) => ({ path, sha256: sha256(body) }));
  const slate = { id: "midnight-slate", commit: COMMIT, sha256: computeBundleSha256(files) };
  const recipe = (id: string, name: string, parts: { skin?: typeof slate; features?: string[] }) => ({
    id, name, description: `${name}, made for the test.`, author: "Bruce Works", version: "1.0.0", official: true, commit: COMMIT, tags: ["test"], ...parts,
    sha256: computeTemplateSha256({ id, skin: parts.skin, addons: [], features: parts.features ?? [] }),
  });
  const doc = {
    version: 1, updatedAt: "2026-12-08T00:00:00Z",
    skins: [{ id: "midnight-slate", name: "Midnight Slate", description: "Midnight Slate.", author: "Bruce Works", version: "1.0.0", official: true, commit: COMMIT, sha256: slate.sha256, defaultTheme: "dark", path: "skins/midnight-slate", files }],
    addons: [],
    shop: { items: { "setup:later": { price: 525 }, "setup:hand-only": { added: "2026-12-30" }, "skin:midnight-slate": { added: "2026-12-06" } } },
    templates: [
      recipe("later", "Later", { features: ["school"] }),
      recipe("focus-desk", "Focus Desk", { skin: slate, features: ["school"] }),
      recipe("hand-only", "Hand Only", { features: ["projectRepoInvites", "family"] }),
      recipe("all-set", "All Set", { features: ["crew"] }),
    ],
  };
  return {
    "/catalog.json": Buffer.from(JSON.stringify(doc)),
    ...Object.fromEntries(Object.entries(look).map(([p, body]) => [`/skins/midnight-slate/${p}`, Buffer.from(body, "utf8")])),
  };
}

let dist = "", chrome: Browser | null = null, catalog: Server | null = null, catalogUrl = "";
const boxes: Box[] = [];
const servers: ChildProcess[] = [];
const pages: Page[] = [];

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  const files = catalogFiles();
  catalog = createServer((req, res) => {
    const path = new URL(req.url!, "http://127.0.0.1").pathname;
    if (!Object.hasOwn(files, path)) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "content-type": path.endsWith(".json") ? "application/json" : "text/plain" }).end(files[path]);
  });
  await new Promise<void>((r) => catalog!.listen(0, "127.0.0.1", r));
  catalogUrl = `http://127.0.0.1:${(catalog.address() as { port: number }).port}`;
  chrome = await launch((found as { bin: string }).bin);
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  for (const p of pages) await step(() => p.close());
  await step(() => chrome?.close());
  for (const s of servers) await step(async () => { if (s.exitCode === null && s.signalCode === null) await stop(s); });
  await step(() => new Promise<void>((r) => (catalog ? catalog.close(() => r()) : r())));
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && rm(dist));
  for (const b of boxes) await step(() => rm(b.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});

/** An OS (sign-in on unless `signInOff`) with the Market open in Chrome, its setups shown. */
async function catalogPage(signInOff = false, phone = false): Promise<Page> {
  const box = await sandbox();
  boxes.push(box);
  configure(box, (c) => { c.updates = { managed: false }; });
  const env: Record<string, string> = { BWOS_DIST: dist, BWOS_CATALOG_URL: catalogUrl, BWOS_CATALOG_ALLOW_TEST_SOURCE: "1", BWOS_CATALOG_NO_BUILD: "1", ...(signInOff ? { BWOS_TOKEN: "", BWOS_USERS: "" } : {}) };
  servers.push(await start(box, env));
  const page = await (phone ? chrome!.newPage({ width: 390, height: 844 }, { mobile: true }) : chrome!.newPage({ width: 1280, height: 900 }));
  pages.push(page);
  if (!signInOff) await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=market`);
  await page.waitFor(`${card("All Set")}`, "the setups", 30_000);
  return page;
}

/** A setup's card, by its name; `says` is its visible line, `has` the pieces named on it. */
const card = (name: string) => `[...document.querySelectorAll(".cat-card.mk-setup")].find((c) => c.querySelector(".cat-name")?.textContent === ${JSON.stringify(name)})`;
const button = (name: string) => `${card(name)}?.querySelector(".cat-card-foot .btn")`;
const shape = (name: string) => `(() => { const c = ${card(name)}, b = ${button(name)}; return { label: b?.textContent.trim(), disabled: b?.disabled, says: c?.querySelector(".cat-note, .cat-problem")?.innerText ?? "", has: [...(c?.querySelectorAll(".mk-has li") ?? [])].map((x) => x.textContent) }; })()`;
const MODAL = `document.querySelector(".cat-modal")`;
const focusIn = `!!(${MODAL}?.contains(document.activeElement))`;
const focused = `(() => { const a = document.activeElement; return a ? (a.textContent || a.getAttribute("aria-label") || a.tagName).trim() : null; })()`;
const foot = (label: string) => `[...document.querySelectorAll(".cat-modal .modal-foot .btn")].find((b) => b.textContent.includes(${JSON.stringify(label)}))`;

test("the Market has its own button and the whole width; the link it had in Settings still opens it, and the way out is one click", { skip: SKIP }, async () => {
  const page = await catalogPage();
  const at = `(() => { const on = document.querySelector(".activity .act-btn.active"), h = [...document.querySelectorAll(".editor h1")].map((x) => x.textContent); return { on: on?.getAttribute("aria-label"), h, side: !!document.querySelector("aside.side"), toggle: !!document.querySelector('.titlebar button[title*="side panel"]'), find: !!document.querySelector(".set-find") }; })()`;
  const market = { on: "Market", h: ["Market"], side: false, toggle: false, find: false };
  assert.deepEqual(await page.eval(at), market);
  await page.mouse(`document.querySelector('.activity .act-btn[aria-label="Settings"]')`);
  await page.waitFor(`document.querySelector(".set-find")`, "Settings");
  assert.equal(await page.eval(`[...document.querySelectorAll(".editor [role=tab]")].some((x) => x.textContent === "Market")`), false, "no second Market in Settings' tabs");
  await page.goto(`${new URL(await page.eval("location.href")).origin}/?view=settings&section=catalog`);
  await page.waitFor(card("All Set"), "the Market, from the old link", 30_000);
  assert.deepEqual(await page.eval(at), market);
  assert.deepEqual(page.errors, []);
});

test("a setup with nothing that can be put in here is looked over, never \"Already Set Up\"; only one whose every piece is on says that", { skip: SKIP }, async () => {
  const page = await catalogPage();
  const installable = await page.eval(shape("Focus Desk"));
  assert.deepEqual([installable.label, installable.disabled], ["Look Over & Install", false]);
  const nothing = await page.eval(shape("Hand Only"));
  assert.deepEqual([nothing.label, nothing.disabled], ["Look Over", false], "nothing in it applies here: still looked over");
  assert.ok(nothing.says.includes(NOTHING_APPLIES), `and its row says so on screen: ${nothing.says}`);
  const allOn = await page.eval(shape("All Set"));
  assert.deepEqual([allOn.label, allOn.disabled], ["Already Set Up", true]);

  // its review: every piece says why it's skipped, and Install stays off with nothing to put in
  await page.mouse(button("Hand Only"), "Hand Only's button");
  await page.waitFor(MODAL, "the review");
  await page.waitFor(focusIn, "the focus in the review");
  assert.equal(await page.eval(`${foot("Install setup")}.disabled`), true, "Install stays off");
  assert.match(await page.eval(`${MODAL}.textContent`), /Nothing in this setup can be put in on this OS right now/);
  assert.equal(await page.eval(`document.querySelectorAll(".cat-plan-row.unavailable").length`), 2, "each piece skipped, saying why");
  // Escape closes it and gives the focus back to the button that opened it
  await page.press("Escape");
  await page.waitFor(`!${MODAL}`, "the review closed");
  await page.waitFor(`document.activeElement === ${button("Hand Only")}`, "the focus back on Hand Only's button");
  assert.deepEqual(page.errors, []);
});

test("the review is a modal: the focus moves into it, Tab and Shift+Tab stay inside it, and Cancel gives the focus back", { skip: SKIP }, async () => {
  const page = await catalogPage();
  await page.mouse(button("Focus Desk"), "Focus Desk's button");
  await page.waitFor(MODAL, "the review");
  await page.waitFor(focusIn, "the focus in the review as it opens");
  assert.equal(await page.eval(`${foot("Install setup")}.disabled`), false, "something to put in: Install is on");
  // from its last control Tab goes round to its first, and from its first Shift+Tab goes round to its last
  await page.eval(`${foot("Install setup")}.focus()`);
  await page.press("Tab");
  assert.equal(await page.eval(focused), "Close", "Tab from the last control: the first (the Dialog's X)");
  assert.equal(await page.eval(focusIn), true);
  await page.press("Tab", { shift: true });
  assert.equal(await page.eval(focused), "Install setup", "Shift+Tab from the first control: the last");
  for (let i = 0; i < 5; i++) {
    await page.press("Tab");
    assert.equal(await page.eval(focusIn), true, `Tab ${i + 1}: still in the review`);
  }
  // with the focus put outside it, Tab brings it back in
  await page.eval(`document.body.focus()`);
  await page.press("Tab");
  assert.equal(await page.eval(focusIn), true, "Tab from outside: back in the review");
  await page.mouse(foot("Cancel"), "Cancel");
  await page.waitFor(`!${MODAL}`, "the review closed");
  await page.waitFor(`document.activeElement === ${button("Focus Desk")}`, "the focus back on Focus Desk's button");
  assert.deepEqual(page.errors, []);
});

test("on an OS with sign-in off, each setup says why it can't be looked over and names its pieces", { skip: SKIP }, async () => {
  const page = await catalogPage(true);
  for (const name of ["Focus Desk", "Hand Only", "All Set"]) {
    const s = await page.eval(shape(name));
    assert.deepEqual([s.label, s.disabled], ["Look Over & Install", true], name);
    assert.ok(s.says.includes(SIGN_IN), `${name}: says why, on screen: ${s.says}`);
  }
  const desk = (await page.eval(shape("Focus Desk"))).has;
  assert.ok(desk.includes("Midnight Slate") && desk.includes("School") && !desk.includes("Standard layout"), `its pieces by name: ${desk}`);
  assert.equal(await page.eval(`!!${MODAL}`), false);
  assert.deepEqual(page.errors, []);
});

test("a thing's own page opens from its card with the same thing to do, and Back gives the focus to that card", { skip: SKIP }, async () => {
  const page = await catalogPage();
  await page.mouse(`${card("Focus Desk")}.querySelector("button.mk-open")`, "Focus Desk's picture");
  await page.waitFor(`document.querySelector(".mk-page .mk-title")?.textContent === "Focus Desk"`, "its page");
  assert.equal(await page.eval(`document.activeElement === document.querySelector(".mk-page .mk-title")`), true, "a screen reader starts at its name");
  assert.equal(await page.eval(`document.querySelector(".mk-page .mk-do .btn.primary").textContent.trim()`), "Look Over & Install");
  assert.match(await page.eval(`document.querySelector(".mk-page .mk-two").innerText`), /Switches on School/);
  assert.equal(await page.eval(`document.querySelectorAll(".cat-grid").length`), 0, "the shelves wait");
  await page.mouse(`document.querySelector(".mk-page .mk-do .btn.primary")`, "the button on its page");
  await page.waitFor(MODAL, "the same review");
  await page.press("Escape");
  await page.waitFor(`!${MODAL}`, "the review closed");
  await page.mouse(`document.querySelector(".mk-back .btn")`, "Back");
  await page.waitFor(`document.activeElement === ${card("Focus Desk")}?.querySelector("button.mk-open")`, "the focus back on its card");
  // a catalog with no pictures of its own still has no holes: every card draws its colors
  assert.equal(await page.eval(`[...document.querySelectorAll(".cat-card .mk-open")].every((x) => x.querySelector("img, .cat-cover, .mk-icon"))`), true);
  assert.deepEqual(page.errors, []);
});

test("Try It wears just the colors and corners here, comes off, and never survives a reload", { skip: SKIP }, async () => {
  const page = await catalogPage();
  const values = `["--signal", "--radius-md"].map((name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim())`;
  const before = await page.eval(values);
  const tryIt = `[...document.querySelectorAll(".mk-page button")].find((x) => x.textContent === "Try It")`;
  await page.mouse(`document.querySelector(".mk-skin .mk-open")`);
  await page.waitFor(tryIt, "the verified preview");
  const start = page.sent.length;
  await page.mouse(tryIt);
  await page.waitFor(`document.querySelector(".mk-trial")`, "the trial");
  assert.deepEqual(await page.eval(values), ["#38bdf8", "12px"]);
  assert.equal(await page.eval(`[...document.querySelectorAll("#bwos-skin, #bwos-skin-vars")].every((x) => x.disabled)`), true, "the skin that's on doesn't show through");
  await page.mouse(`document.querySelector(".mk-trial button")`);
  await page.waitFor(`!document.querySelector(".mk-trial")`, "the old look");
  assert.deepEqual(await page.eval(values), before);
  await page.mouse(tryIt);
  await page.waitFor(`document.querySelector(".mk-trial")`, "the second trial");
  assert.deepEqual(page.sent.slice(start).filter((r) => r.includes("/api/catalog/")), []);
  await page.goto(await page.eval("location.href"));
  await page.waitFor(card("All Set"), "the Market after reload");
  assert.deepEqual(await page.eval(values), before);
  assert.equal(await page.eval(`!!document.querySelector(".mk-trial")`), false);
  assert.deepEqual(page.errors, []);
});

test("a priced setup shows its price and no way to buy or install", { skip: SKIP }, async () => {
  const page = await catalogPage();
  await page.mouse(`${card("Later")}.querySelector(".mk-open")`);
  await page.waitFor('document.querySelector(".mk-page")', "the setup");
  const words = await page.eval('document.querySelector(".mk-top").innerText');
  assert.ok(words.includes("$5.25") && words.includes("Selling isn't open yet"));
  assert.doesNotMatch(words, /buy|install/i);
  assert.deepEqual(page.errors, []);
});

test("Browse searches the wall and combines kind, price and sort", { skip: SKIP }, async () => {
  const page = await catalogPage();
  const names = '[...document.querySelectorAll(".cat-name")].map((el) => el.textContent)';
  const choose = (label: string, value: string) => page.eval(`(() => { const el = document.querySelector('select[aria-label="${label}"]'); el.value = "${value}"; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.mouse(`[...document.querySelectorAll(".cat-head button")].find((x) => x.textContent === "Browse")`);
  await page.waitFor('document.querySelector(".mk-filters")', "the wall");
  await choose("Kind", "setup");
  await choose("Price", "free");
  await choose("Sort by", "name");
  assert.deepEqual(await page.eval(names), ["All Set", "Focus Desk", "Hand Only"]);
  await choose("Price", "paid");
  assert.deepEqual(await page.eval(names), ["Later"]);
  await choose("Price", "");
  await choose("Sort by", "new");
  assert.equal((await page.eval(names))[0], "Hand Only", "newest first, by the day it went on the shelf");
  await choose("Price", "");
  await page.mouse('document.querySelector(".cat-search")');
  await page.type("desk");
  await page.waitFor(`${names}.length === 1`, "one match");
  assert.deepEqual(await page.eval(names), ["Focus Desk"]);
  assert.deepEqual(page.errors, []);
});

test("on a phone the pickers wait behind Filter, which says how many are set; a thing's page says where Back goes", { skip: SKIP }, async () => {
  const page = await catalogPage(false, true);
  const shown = (sel: string) => page.eval(`!!document.querySelector(${JSON.stringify(sel)})?.getClientRects().length`);
  assert.deepEqual([await shown(".cat-search"), await shown(".cat-sift")], [false, false], "the front is the pick and the shelves");
  await page.mouse(`[...document.querySelectorAll(".cat-head button")].find((x) => x.textContent === "Browse")`);
  await page.waitFor('document.querySelector(".cat-sift")', "the wall");
  assert.deepEqual([await shown(".cat-search"), await shown(".mk-filters")], [true, false]);
  await page.mouse('document.querySelector(".cat-sift")');
  await page.waitFor('document.querySelector(".mk-filters.open")?.getClientRects().length', "the pickers");
  await page.eval(`(() => { const el = document.querySelector('select[aria-label="Kind"]'); el.value = "skin"; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.waitFor(`document.querySelector(".cat-sift").textContent === "Filter · 1"`, "how many are set");
  await page.mouse('document.querySelector(".mk-skin .mk-open")');
  await page.waitFor('document.querySelector(".mk-page")', "the skin");
  assert.equal(await page.eval('document.querySelector(".mk-back .btn").textContent'), "Market / Browse");
  assert.deepEqual(page.errors, []);
});
