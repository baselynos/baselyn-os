// Settings → Add-ons & Skins' templates (setup recipes) in Chrome, the built UI on a real OS server: a setup none of
// whose pieces can be put in here is still looked over, never "Already set up" (only one whose every piece is already on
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
    "skin.json": JSON.stringify({ name: "Midnight Slate", defaultTheme: "dark", themeColor: { dark: "#0c1118", light: "#f4f7fb" } }),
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
    templates: [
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

/** An OS (sign-in on unless `signInOff`) with Add-ons & Skins open in Chrome, its setups shown. */
async function catalogPage(signInOff = false): Promise<Page> {
  const box = await sandbox();
  boxes.push(box);
  configure(box, (c) => { c.updates = { managed: false }; });
  const env: Record<string, string> = { BWOS_DIST: dist, BWOS_CATALOG_URL: catalogUrl, BWOS_CATALOG_ALLOW_TEST_SOURCE: "1", BWOS_CATALOG_NO_BUILD: "1", ...(signInOff ? { BWOS_TOKEN: "", BWOS_USERS: "" } : {}) };
  servers.push(await start(box, env));
  const page = await chrome!.newPage({ width: 1280, height: 900 });
  pages.push(page);
  if (!signInOff) await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=settings&section=catalog`);
  await page.waitFor(`${card("All Set")}`, "the setups", 30_000);
  return page;
}

/** A setup's row, by its name; `says` is its visible line, `help` the words behind its name. */
const card = (name: string) => `[...document.querySelectorAll(".set-row")].find((c) => c.querySelector(".set-label")?.textContent === ${JSON.stringify(name)})`;
const button = (name: string) => `${card(name)}?.querySelector(".set-ctl .btn")`;
const shape = (name: string) => `(() => { const c = ${card(name)}, b = ${button(name)}; return { label: b?.textContent.trim(), disabled: b?.disabled, says: c?.querySelector(".set-hint:not(.help)")?.innerText ?? "", help: c?.querySelector(".set-hint.help")?.textContent ?? "" }; })()`;
const MODAL = `document.querySelector(".cat-modal")`;
const focusIn = `!!(${MODAL}?.contains(document.activeElement))`;
const focused = `(() => { const a = document.activeElement; return a ? (a.textContent || a.getAttribute("aria-label") || a.tagName).trim() : null; })()`;
const foot = (label: string) => `[...document.querySelectorAll(".cat-modal .modal-foot .btn")].find((b) => b.textContent.includes(${JSON.stringify(label)}))`;

test("a setup with nothing that can be put in here is looked over, never \"Already set up\"; only one whose every piece is on says that", { skip: SKIP }, async () => {
  const page = await catalogPage();
  const installable = await page.eval(shape("Focus Desk"));
  assert.deepEqual([installable.label, installable.disabled], ["Look over & install", false]);
  const nothing = await page.eval(shape("Hand Only"));
  assert.deepEqual([nothing.label, nothing.disabled], ["Look over", false], "nothing in it applies here: still looked over");
  assert.ok(nothing.says.includes(NOTHING_APPLIES), `and its row says so on screen: ${nothing.says}`);
  const allOn = await page.eval(shape("All Set"));
  assert.deepEqual([allOn.label, allOn.disabled], ["Already set up", true]);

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
    assert.deepEqual([s.label, s.disabled], ["Look over & install", true], name);
    assert.ok(s.says.includes(SIGN_IN), `${name}: says why, on screen: ${s.says}`);
  }
  const desk = (await page.eval(shape("Focus Desk"))).help;
  assert.ok(desk.includes("Look: Midnight Slate") && desk.includes("Built-in area: School"), `its pieces by name: ${desk}`);
  assert.equal(await page.eval(`!!${MODAL}`), false);
  assert.deepEqual(page.errors, []);
});
