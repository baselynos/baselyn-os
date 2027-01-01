// "Open in Baselyn" in a real browser (src/shell/OpenInApp.tsx, server/instance.ts loginForm): on a touched screen the
// sign-in page and the page itself offer the app for the thing the link named; on a computer neither does.
// BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves the pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const LINK = "/?crew=approvals", APP = "bruceworks://area/approvals";

let dist = "", chrome: Browser | null = null, box: Box | null = null, srv: ChildProcess | null = null;
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  box = await sandbox();
  configure(box, (c) => { c.features = { ...c.features, appLine: true, crew: true, approvals: true }; if (process.env.BWOS_SHOT_SKIN) c.skin = process.env.BWOS_SHOT_SKIN; });
  srv = await start(box, { BWOS_DIST: dist });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv);
  for (const dir of [dist, box?.dir]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const PHONE = { width: 390, height: 844 };
const IPHONE = "iPhone; CPU iPhone OS 18_7 like Mac OS X"; // said out loud: the machine this runs on isn't always a Mac
const shot = async (page: { shot: () => Promise<Buffer> }, name: string) => { if (SHOTS) writeFileSync(join(SHOTS, `${name}.png`), await page.shot()); };
const seen = (css: string) => `(() => { const e = document.querySelector(${JSON.stringify(css)}); return !!e && e.getClientRects().length > 0; })()`;

test("a phone: the sign-in page offers the app, and signing in lands on what was tapped, with the app one tap away", { skip: SKIP }, async () => {
  const page = await chrome!.newPage(PHONE, { mobile: true, scale: 2 });
  await page.touchOnly(IPHONE);
  await page.goto(box!.base + LINK);
  await page.waitFor(seen(".app a"), "the app's button on the sign-in page");
  assert.equal(await page.eval(`document.querySelector(".app a").getAttribute("href")`), APP);
  assert.notEqual(await page.eval("document.activeElement.id"), "token", "no keyboard over the button");
  assert.ok(await page.eval("document.documentElement.scrollWidth <= innerWidth"), "no sideways scroll");
  await shot(page, "sign-in");
  await page.eval(`(() => { document.querySelector("#token").value = ${JSON.stringify(TOKEN)}; document.querySelector("form button").click(); })()`);
  await page.waitFor(`document.querySelector('.nb-strip a[href="${APP}"]')`, "the app's button on the page", 30_000);
  await page.waitFor(`document.querySelector('.app')?.dataset.view === "agents"`, "Approvals, not the front page");
  await shot(page, "page");
  await page.tap(`document.querySelector('.nb-strip a[href="${APP}"]').closest(".nb-banner").querySelector(".icon-btn")`, "Dismiss");
  await page.waitValue(`!!document.querySelector('.nb-strip a[href="${APP}"]')`, false, "gone when closed");
  assert.deepEqual(page.errors, []);
});

test("the front page, opened by no link, offers nothing", { skip: SKIP }, async () => {
  const page = await chrome!.newPage(PHONE, { mobile: true });
  await page.touchOnly(IPHONE);
  await page.cookie({ name: "bwos", value: TOKEN, url: box!.base });
  await page.goto(box!.base + "/");
  await page.waitFor(`document.querySelector(".center-body")`, "the page", 30_000);
  assert.equal(await page.eval(`!!document.querySelector('a[href^="bruceworks:"]')`), false);
});

test("a computer is never offered the app", { skip: SKIP }, async () => {
  const page = await chrome!.newPage();
  await page.goto(`${box!.base}/os/login?to=${encodeURIComponent(LINK)}`);
  assert.equal(await page.eval(seen(".app a")), false);
  assert.equal(await page.eval("document.activeElement.id"), "token");
  await shot(page, "computer");
  await page.cookie({ name: "bwos", value: TOKEN, url: box!.base });
  await page.goto(box!.base + LINK);
  await page.waitFor(`document.querySelector(".center-body")`, "the page", 30_000);
  assert.equal(await page.eval(`!!document.querySelector('a[href^="bruceworks:"]')`), false);
});
