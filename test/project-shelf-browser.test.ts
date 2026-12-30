// The project shelf on screen (desktop 1440 and phone 390): the Overview's Latest (newest first, copies folded), the
// Shelf tab's Posted, Made and Skills (the repo's How to make a change first), Copy link, and a file link opening the
// file formatted. One throwaway OS, signed in. Nothing on screen shows a path from the disk, a key or a raw error, and
// nothing slides sideways. BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const CODE_TALK = /ENOENT|EACCES|errno|\/var\/|\/tmp\/|\/private\/|\/home\/|[0-9a-f]{32}|Error:|HTTP \d{3}/;

let dist = "", chrome: Browser | null = null, box: Box, srv: ChildProcess, alpha = "";
const P = "/os/api/projects/alpha";

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-shelf-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  const projects = join(box.dir, "Projects");
  alpha = join(projects, "Alpha");
  for (const folder of ["Assets/Images", "Assets/Video", "Docs", "Web", "Files", "Shared"]) mkdirSync(join(alpha, folder), { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Alpha", notes: "The new booking site for Alpha Plumbing." }));
  const put = (rel: string, text: string, minutesAgo: number) => {
    writeFileSync(join(alpha, rel), text);
    const when = new Date(Date.now() - minutesAgo * 60_000);
    utimesSync(join(alpha, rel), when, when);
  };
  put("Assets/Images/flyer v1.png", "one", 300);
  put("Assets/Images/flyer v2.png", "two", 200);
  put("Assets/Video/teaser.mp4", "video", 60);
  put("Docs/plan.md", "# Plan\n\nShip the booking page first.\n", 5);
  put("Docs/Launch checklist with a very long name for the narrow screen v2.md", "# Checklist\n", 30);
  const app = join(alpha, "app");
  mkdirSync(join(app, ".git"), { recursive: true });
  mkdirSync(join(app, ".claude", "skills", "ship-it"), { recursive: true });
  writeFileSync(join(app, ".claude", "skills", "ship-it", "SKILL.md"), "---\nname: ship-it\ndescription: Cut a release build\n---\n");
  writeFileSync(join(app, "CONTRIBUTING.md"), "# How to make a change\n\nOpen a pull request with screenshots.\n");
  configure(box, (c) => { c.projects = { roots: [{ path: projects, kind: "mine" }] }; });
  srv = await start(box, { BWOS_DIST: dist });
  const owner = client(box);
  const agent = (path: string, body: unknown) => fetch(box.base + path, {
    method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body),
  }).then((r) => r.json());
  assert.equal((await owner.post(P + "/posted", { what: "Launch teaser", where: "youtube", url: "https://youtu.be/abc", files: ["Assets/Video/teaser.mp4"], note: "Cut 3" })).status, 200);
  await agent("/os/api/agent/projects/alpha/posted", { what: "Flyer to the client", where: "client-email", files: ["Assets/Images/flyer v2.png"] });
  await agent("/os/api/agent/projects/alpha/skills", { name: "bw-change-rules-with-a-very-long-unbroken-name-for-the-narrow-screen", where: "~/.claude/skills/bw-change-rules", when: "Before a pull request" });
  await owner.post(P + "/made/note", { path: "Assets/Video/teaser.mp4", note: "Used in the launch reel" });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  if (box) rmSync(box.dir, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};
const button = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
// the shelf's own parts
const noCodeTalk = async (page: Page, where: string) =>
  assert.doesNotMatch(await page.eval<string>(`[...document.querySelectorAll(".shelf, .shelf-latest")].map((el) => el.innerText).join("\\n")`), CODE_TALK, `${where}: no paths, keys or raw errors on screen`);
const noSideways = async (page: Page, where: string) =>
  assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, `${where}: no sideways scroll`);
const insideWidth = async (page: Page, sel: string, where: string) => {
  const over = await page.eval<string[]>(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((el) => el.offsetParent).map((el) => {
    const r = el.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1 ? (el.className + ": " + Math.round(r.left) + "–" + Math.round(r.right)) : null; }).filter(Boolean)`);
  assert.deepEqual(over, [], `${where}: everything inside the screen`);
};

const SIZES = [{ name: "desktop", size: { width: 1440, height: 900 }, mobile: false }, { name: "phone", size: { width: 390, height: 844 }, mobile: true }];
for (const { name, size, mobile } of SIZES) {
  test(`${name}: Latest, the Shelf's Posted, Made and Skills, and a file link that opens it formatted`, { skip: SKIP, timeout: 120_000 }, async () => {
    const page = await chrome!.newPage(size, { mobile });
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    try {
      await page.goto(`${box.base}/?view=projects`);
      await page.waitFor(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "the project card", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await page.click(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "Alpha");
      // the Overview's Latest: pictures as tiles, the rest as rows, the newest first, the flyer's v1 counted under v2
      await page.waitFor(`document.querySelectorAll(".shelf-latest .shelf-tile").length + document.querySelectorAll(".shelf-latest .shelf-row").length >= 4`, "Latest's tiles and rows", 20_000);
      const names = await page.eval<string[]>(`[...document.querySelectorAll(".shelf-latest .shelf-name")].map((n) => n.textContent)`);
      const tiles = await page.eval<string[]>(`[...document.querySelectorAll(".shelf-latest .shelf-tile")].map((n) => n.getAttribute("aria-label"))`);
      assert.equal(names[0], "plan.md");
      assert.ok(tiles.includes("flyer v2.png") && ![...names, ...tiles].includes("flyer v1.png"), [...tiles, ...names].join(", "));
      assert.match(await page.eval<string>(`document.querySelector('.shelf-latest .shelf-tile[aria-label="flyer v2.png"]').title`), /1 older copy/);
      assert.ok(await page.eval<boolean>(`!!document.querySelector('.shelf-latest .shelf-link[aria-label="Copy link to plan.md"]')`), "Copy link on each file");
      await page.eval(`document.querySelector(".shelf-latest")?.scrollIntoView({ block: "start" })`);
      await shot(page, `${name}-latest`);
      await noSideways(page, "Latest");
      await insideWidth(page, ".shelf-latest .shelf-tile, .shelf-latest .shelf-row, .shelf-latest .shelf-link", "Latest");
      await noCodeTalk(page, "Latest");

      // the Shelf tab: Posted, the agent's entry and the owner's, newest first
      await page.click(`[...document.querySelectorAll(".ptabs button")].find((b) => b.textContent.trim() === "Shelf")`, "Shelf");
      await page.waitFor(`document.querySelectorAll(".shelf-posted .shelf-entry").length === 2`, "the Posted entries", 15_000);
      // The open sidebar can leave less than a phone's width for the project on an iPad.
      const overflow = await page.eval<number>(`(() => {
        const intro = document.querySelector(".shelf-bar");
        intro.style.maxWidth = "228px";
        const over = intro.scrollWidth - intro.clientWidth;
        intro.style.removeProperty("max-width");
        return over;
      })()`);
      assert.equal(overflow, 0, "all four Shelf tabs fit the project column");
      const posted = await page.eval<string>(`document.querySelector(".shelf-posted").innerText`);
      assert.ok(posted.indexOf("Flyer to the client") < posted.indexOf("Launch teaser"), posted);
      assert.match(posted, /Emailed to the client/i);
      // Posted.md is kept from this list: said in the ⋯ menu; only a file that's behind or left alone is said on the page
      assert.equal(await page.eval<number>(`document.querySelectorAll(".shelf-banner").length`), 0, "nothing to say while it's kept up to date");
      await page.click(`document.querySelector('.shelf-bar [aria-label="More"]')`, "the shelf's ⋯ menu");
      await page.waitFor(`document.querySelector(".ctx-menu")?.innerText.includes("Open Posted.md")`, "Posted.md, a press away");
      assert.match(await page.eval<string>(`document.querySelector(".ctx-menu").innerText`), /kept from this list[\s\S]*Copy link to Posted\.md/);
      await page.press("Escape");
      await page.waitFor(`!document.querySelector(".ctx-menu")`, "the menu closed");
      await page.click(button("Log a post"), "Log a post");
      await page.waitFor(`document.querySelector(".shelf-form select option[value='Assets/Images/flyer v1.png']")`, "the older copy in the file picker");
      await shot(page, `${name}-posted-form`);
      await noSideways(page, "the Log a post form");
      await insideWidth(page, ".shelf-form .input, .shelf-form .select, .shelf-form button", "the Log a post form");
      await page.click(button("Cancel", `document.querySelector(".shelf-form")`), "Cancel");
      await noCodeTalk(page, "Posted");

      // Made: the Assets, the note on the teaser
      await page.click(`[...document.querySelectorAll(".shelf-seg button")].find((b) => b.textContent === "Made")`, "Made");
      await page.waitFor(`document.querySelectorAll(".shelf-made").length >= 3`, "the Made rows", 15_000);
      assert.match(await page.eval<string>(`document.querySelector(".shelf").innerText`), /Used in the launch reel/);
      await shot(page, `${name}-made`);
      await noSideways(page, "Made");
      await noCodeTalk(page, "Made");

      // Skills: by hand, then the repo's How to make a change first
      await page.click(`[...document.querySelectorAll(".shelf-seg button")].find((b) => b.textContent === "Skills")`, "Skills");
      await page.waitFor(`document.querySelector(".shelf-contributing")`, "How to make a change", 15_000);
      const firstRepoRow = await page.eval<string>(`document.querySelector(".shelf-checkout .shelf-list > li:first-child").innerText`);
      assert.match(firstRepoRow, /^How to make a change/);
      assert.match(await page.eval<string>(`document.querySelector(".shelf").innerText`), /ship-it/);
      await shot(page, `${name}-skills`);
      await noSideways(page, "Skills");
      await insideWidth(page, ".shelf-skill, .shelf-entry, .shelf-checkout .shelf-row", "Skills");
      await noCodeTalk(page, "Skills");

      // a file link (Copy link's): the file opens in its preview, formatted
      const ref = "p_" + createHash("sha256").update(alpha).digest("hex").slice(0, 16);
      await page.goto(`${box.base}/?project=alpha&ref=${ref}&file=${encodeURIComponent("Docs/plan.md")}`);
      await page.waitFor(`[...document.querySelectorAll("h1")].some((h) => h.textContent.trim() === "Plan")`, "the Markdown drawn as a heading", 20_000);
      assert.ok(!(await page.eval<boolean>(`document.body.innerText.includes("# Plan")`)), "formatted, not the raw text");
      await shot(page, `${name}-file-link`);
      await noSideways(page, "the file link");
      // a link whose project is now another folder opens nothing
      await page.goto(`${box.base}/?project=alpha&ref=p_0000000000000000&file=${encodeURIComponent("Docs/plan.md")}`);
      await page.waitFor(`document.body.textContent.includes("This file's project moved or went offline")`, "the moved message", 20_000);
    } finally { await page.close(); }
  });
}
