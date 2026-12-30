// The share page on a phone (402 points wide) in a real browser (share page review round 1, 2026-12-09): a long PDF
// name and a long signed-in name wrap instead of pushing the page sideways or being cut off, the file page's header stays
// one row, and a skin with a light and a dark logo shows one of them, never both.
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

// one unbroken word each (a dash or a space would give the browser somewhere to wrap anyway)
const LONG_PDF = `${"QuarterlySignageAndWindowDecalSpecification".repeat(2)}FINAL.pdf`;
const LONG_NAME = "MaximilianaBartholomewFeatherstonehaughWorthington";
let chrome: Browser | null = null, box: Box, srv: ChildProcess, path = "", cookie = "";

before(async () => {
  if (SKIP) return;
  box = await sandbox();
  const alpha = join(box.dir, "Projects", "Alpha");
  mkdirSync(join(alpha, "Shared"), { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Corner Bakery Refresh" }));
  writeFileSync(join(alpha, "Shared", LONG_PDF), "%PDF-1.4 test");
  writeFileSync(join(alpha, "Shared", "IG-32-launch-teaser.mp4"), Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64)]));
  const skin = join(box.dir, "skin");
  mkdirSync(skin, { recursive: true });
  writeFileSync(join(skin, "logo.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>`);
  writeFileSync(join(skin, "logo-dark.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="8" height="8"/></svg>`);
  writeFileSync(join(skin, "skin.json"), JSON.stringify({ name: "Harbor", logo: "logo.svg", logoDark: "logo-dark.svg", share: { name: "Harbor Light Studio" } }));
  configure(box, (c) => {
    c.projects = { roots: [{ path: join(box.dir, "Projects"), kind: "client" }] };
    c.skin = skin;
    c.instance = { product: "Harbor OS", owner: "Avery", brand: "Harbor Light Studio" };
  });
  srv = await start(box);
  const share = (await client(box).put("/os/api/projects/alpha/share", { enabled: true, showFiles: true, showTasks: true, collaboratorEnabled: true, pin: "harbor-4821" })).data;
  path = "/share/p/" + share.token;
  const res = await fetch(box.base + path + "/sign-in", {
    method: "POST", redirect: "manual", body: new URLSearchParams({ name: LONG_NAME, pin: "harbor-4821" }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
  });
  assert.equal(res.status, 303);
  cookie = (res.headers.get("set-cookie") ?? "").split(";")[0].split("=")[1];
  chrome = await launch((found as { bin: string }).bin);
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true });
});

/** Nothing wider than the phone's 402 points (a phone's browser widens the page to fit what's too wide, so the page's
 *  own width is checked against 402, not the window's), and the named elements inside it and not cut off. */
async function fits(page: Page, selectors: string[], what: string) {
  const r = await page.eval<{ width: number; scroll: number; over: string[] }>(`(() => {
    const width = 402, over = [];
    for (const sel of ${JSON.stringify(selectors)}) for (const el of document.querySelectorAll(sel)) {
      const b = el.getBoundingClientRect();
      if (b.right > width + 0.5 || b.left < -0.5) over.push(sel + " runs off the screen");
      if (el.scrollWidth > el.clientWidth + 1) over.push(sel + " is cut off");
    }
    return { width, scroll: document.documentElement.scrollWidth, over };
  })()`);
  assert.ok(r.scroll <= r.width, `${what}: the page is ${r.scroll} wide on a ${r.width} screen`);
  assert.deepEqual(r.over, [], what);
}

test("at 402 wide a long PDF name and a long signed-in name wrap; the page never slides sideways", { skip: SKIP }, async () => {
  const page = await chrome!.newPage({ width: 402, height: 874 }, { mobile: true });
  try {
    await page.cookie({ name: "bwos_share", value: cookie, url: box.base + path });
    await page.goto(box.base + path);
    await page.waitFor(`document.querySelector(".who-pill")`, "the signed-in name");
    assert.equal(await page.eval<string>(`document.querySelector(".who-pill").textContent`), LONG_NAME, "signed in");
    await fits(page, [".who-pill", ".doc-preview-name", ".deliv-title", ".file-exact", ".brand-name", ".access-card", ".deliv-foot", ".meta-mono"], "project page");
    // one logo: the light one in light mode, the dark one in dark mode, never both
    const dark = await page.eval<boolean>(`matchMedia("(prefers-color-scheme: dark)").matches`);
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll(".brand-mark img")].filter((i) => getComputedStyle(i).display !== "none").map((i) => i.className)`),
      [dark ? "logo-dark" : "logo-light has-dark"]);
    // the friendly title keeps every letter's case but the first
    assert.ok((await page.eval<string>(`document.body.innerText`)).includes("IG 32 launch teaser"));
  } finally { await page.close(); }
  const signedOut = await chrome!.newPage({ width: 402, height: 874 }, { mobile: true });
  try {
    await signedOut.goto(box.base + path + "/view/" + encodeURIComponent(LONG_PDF));
    await fits(signedOut, [".who-pill", ".file-name", ".file-exact", ".viewer-foot", ".back-crumb", ".meta-mono", ".brand-sub"], "file page");
    // the header's back link stays on one row with the brand
    const rows = await signedOut.eval<number>(`(() => { const a = document.querySelector(".who-pill.back").getBoundingClientRect(), b = document.querySelector(".brand-lockup").getBoundingClientRect(); return Math.abs(a.top - b.top) < b.height ? 1 : 2; })()`);
    assert.equal(rows, 1);
    // the footer sits at the bottom of a short page
    assert.ok(await signedOut.eval<boolean>(`document.querySelector(".site-footer").getBoundingClientRect().bottom >= window.innerHeight - 1`));
  } finally { await signedOut.close(); }
});
