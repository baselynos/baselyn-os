// Content → Instagram → Feed grid, Plan and Live: the built UI
// on a real OS server, in headless Chrome. Plan is the default and is as it was (every post, the posting numbers, the
// "a post that isn't up yet sits below one that is" banner). Live shows only the posts marked Posted, in Instagram's
// order (pinned, then newest by when each went up, read from its link), can't be dragged, and names a post with no
// link. A tapped post's box opens its own link on Instagram, in both. The choice is kept in this browser, and a browser
// that won't keep it still switches. `npm test` runs it when Chrome is there and skips it, saying why, when it isn't.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { codeAt } from "./ig-codes.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, api: ReturnType<typeof client>;
const pages: Page[] = [];
const ids: Record<string, string> = {}, links: Record<string, string> = {};
// the plan the owner set (top-left first), which isn't Instagram's order: IG-02 is up and sits above a post that isn't
const PLAN = ["IG-02", "IG-03", "IG-05", "IG-01", "IG-04"];
const LIVE = ["IG-04", "IG-02", "IG-01", "IG-05"]; // newest first by each link; IG-05 has no link, so it goes last

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  const ig = join(box.dir, "nas", "instagram", "bruceworks");
  mkdirSync(ig, { recursive: true });
  configure(box, (c) => { c.content.roots.push({ id: "ig-bw", name: "Instagram · Bruce Works", path: ig, platform: "instagram", brand: "bruceworks" }); });
  srv = await start(box, { BWOS_DIST: dist });
  api = client(box);
  for (const [title, format] of [["Intro reel", "reel"], ["Crew carousel", "carousel"], ["Ready, not up", "carousel"], ["Newest reel", "reel"], ["Posted, no link", "image"]] as const) {
    const r = await api.post("/os/api/ig", { title, format, rootId: "ig-bw" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    ids[r.data.code] = r.data.id;
  }
  links["IG-01"] = `https://www.instagram.com/reel/${codeAt("2026-09-12T17:05:00Z")}/`;
  links["IG-02"] = `https://www.instagram.com/p/${codeAt("2026-10-04T16:40:00Z")}/`;
  links["IG-04"] = `https://www.instagram.com/someone/reel/${codeAt("2026-11-01T02:15:00Z")}/`; // a Collab, posted from another account
  for (const c of ["IG-01", "IG-02", "IG-04"]) assert.equal((await api.put(`/os/api/ig/${ids[c]}`, { postedUrl: links[c] })).status, 200);
  assert.equal((await api.put(`/os/api/ig/${ids["IG-05"]}`, { status: "posted" })).status, 200);
  assert.equal((await api.put(`/os/api/ig/${ids["IG-03"]}`, { status: "ready" })).status, 200);
  assert.equal((await api.put("/os/api/ig/grid", { rootId: "ig-bw", order: PLAN.map((c) => ids[c]), pinned: [] })).status, 200);
  chrome = await launch((found as { bin: string }).bin);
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

const q = JSON.stringify;
const button = (text: string, within = "document") => `[...${within}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${q(text)})`;
const tiles = `[...document.querySelectorAll(".igg-tile")].map((t) => t.dataset.code)`;
const tile = (code: string) => `document.querySelector(${q(`.igg-tile[data-code="${code}"]`)})`;
const count = `document.querySelector(".igg-stats b")?.textContent`;
const side = `document.querySelector(".igg-side")?.textContent ?? ""`;
const pressed = `[...document.querySelectorAll(".igg-sidehead .seg button")].map((b) => b.textContent + ":" + b.getAttribute("aria-checked"))`;
const box_ = `(() => { const b = document.querySelector(".igg-selbox"); if (!b) return null; const a = b.querySelector("a[href]");
  return { text: b.textContent, href: a?.getAttribute("href") ?? null, target: a?.getAttribute("target") ?? null, rel: a?.getAttribute("rel") ?? null,
    arrows: !!b.querySelector("[title='Up a row']"), pin: [...b.querySelectorAll("button")].some((x) => /Pin to top|Unpin/.test(x.textContent)) }; })()`;
/** The date the page shows for a moment, worked out in the page (its own time zone), as the side box words it. */
const shown = (page: Page, iso: string) => page.eval<string>(`new Date(${q(iso)}).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })`);
const planOnServer = async () => {
  const g = await api.get("/os/api/ig/grid?root=ig-bw");
  return g.data.posts.map((p: any) => p.code);
};

/** Close every page this test opened (each holds a live stream, and Chrome has six connections per host). */
const closePages = async () => { for (const p of pages.splice(0)) await p.close(); };
/** A page signed in, on Content → Instagram → Feed grid. `init`: a script run before the OS's own (storage off…). */
async function openGrid(init?: string) {
  const page = await chrome!.newPage({ width: 1280, height: 1000 });
  pages.push(page);
  if (init) await page.init(init);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=content`);
  await page.waitFor(button("Instagram"), "Content's side panel", 30_000);
  await page.click(button("Instagram"), "Instagram in Content's side panel");
  await page.waitFor(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Feed grid"))`, "the Feed grid button");
  await page.click(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Feed grid"))`, "Feed grid");
  await page.waitFor(`document.querySelector(".igg-grid .igg-tile")`, "the grid's tiles");
  return page;
}

test("Plan is the default and as it was; Live shows only what's up, in Instagram's order, and opens a post's link", { skip: SKIP }, async () => {
  const page = await openGrid();
  // Plan: every post, in the order the owner set, with the posting numbers and the banner
  assert.deepEqual(await page.eval(pressed), ["Plan:true", "Live:false"]);
  assert.deepEqual(await page.eval(tiles), PLAN);
  assert.equal(await page.eval(count), "5");
  assert.match(await page.eval(side), /A post that isn't up yet sits below one that is/);
  assert.equal(await page.eval(`document.querySelectorAll(".igg-tile .igg-no").length`), 5, "posting numbers and checks on every tile");
  assert.equal(await page.eval(`(() => { try { return localStorage.getItem("bwos.ig.grid"); } catch { return "threw"; } })()`), null, "nothing kept until Bruce picks");

  // a posted post's box in Plan: its arrows and pin, and its own link
  await page.mouse(tile("IG-02"), "IG-02's tile");
  await page.waitFor(`document.querySelector(".igg-selbox")`, "IG-02's box");
  let b = await page.eval(box_);
  assert.ok(b.arrows && b.pin, "Plan keeps the arrows and the pin");
  assert.equal(b.href, links["IG-02"], "View on Instagram opens the post's own link");
  assert.equal(b.target, "_blank");
  assert.match(b.rel, /noopener/);
  assert.ok(b.text.includes(`Went up ${await shown(page, "2026-10-04T16:40:00Z")}`), `when it went up, read from its link: ${b.text}`);

  // Live: only what's up, newest first by each link, the no-link post last and named
  await page.click(button("Live"), "Live");
  await page.waitValue(tiles, LIVE, "the live grid");
  assert.deepEqual(await page.eval(pressed), ["Plan:false", "Live:true"]);
  assert.equal(await page.eval(count), "4", "the post count is what's up");
  assert.doesNotMatch(await page.eval(side), /sits below one that is/, "the planning banner is Plan's");
  assert.match(await page.eval(side), /“Posted, no link” is marked Posted with no link, so this post sits at the end/);
  assert.equal(await page.eval(`document.querySelectorAll(".igg-tile .igg-no, .igg-tile .igg-status").length`), 0, "no posting numbers or statuses in Live");
  assert.equal(await page.eval(`document.querySelector(".igg-selbox")`), null, "switching drops the pick");
  assert.equal(await page.eval(`localStorage.getItem("bwos.ig.grid")`), "live", "the choice is kept in this browser");

  // a tap picks a post: no arrows or pin, its link and when it went up
  await page.click(tile("IG-04"), "IG-04's tile");
  await page.waitFor(`document.querySelector(".igg-selbox")`, "IG-04's box");
  b = await page.eval(box_);
  assert.ok(!b.arrows && !b.pin, "nothing moves in Live");
  assert.equal(b.href, links["IG-04"]);
  assert.match(b.text, /Newest reel/);
  assert.ok(b.text.includes(`Went up ${await shown(page, "2026-11-01T02:15:00Z")}`), b.text);
  await page.click(tile("IG-05"), "IG-05's tile");
  await page.waitFor(`document.querySelector(".igg-selbox")?.textContent.includes("Posted, no link")`, "IG-05's box");
  b = await page.eval(box_);
  assert.equal(b.href, null, "no link, no View on Instagram");
  assert.match(b.text, /No link yet/);

  // a drag in Live moves nothing, on screen or on the server
  const at = (code: string) => page.eval<[number, number]>(`(() => { const r = ${tile(code)}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  await page.drag(await at("IG-04"), await at("IG-01"));
  await new Promise((r) => setTimeout(r, 800)); // past the grid's 450 ms save wait
  assert.deepEqual(await page.eval(tiles), LIVE);
  assert.deepEqual(await planOnServer(), PLAN, "the plan on the server is untouched");
  assert.deepEqual(page.errors, []);
  await closePages();
});

test("The choice is kept per browser: Live again after a reload, Plan after switching back", { skip: SKIP }, async () => {
  const page = await openGrid(); // same browser profile as the test before, which left it on Live
  await page.waitValue(tiles, LIVE, "Live, as it was left");
  assert.deepEqual(await page.eval(pressed), ["Plan:false", "Live:true"]);
  await page.click(button("Plan"), "Plan");
  await page.waitValue(tiles, PLAN, "the plan again, in its order");
  assert.equal(await page.eval(count), "5");
  assert.equal(await page.eval(`localStorage.getItem("bwos.ig.grid")`), "plan");
  const again = await openGrid();
  await again.settle();
  assert.deepEqual(await again.eval(tiles), PLAN, "a new page opens on Plan");
  assert.deepEqual([...page.errors, ...again.errors], []);
  await closePages();
});

test("The grid from the keyboard: Tab reaches the tiles, Enter and Space pick one and put it back", { skip: SKIP }, async () => {
  const page = await openGrid();
  if ((await page.eval(pressed))[0] !== "Plan:true") await page.click(button("Plan"), "Plan");
  await page.waitValue(tiles, PLAN, "the plan");
  const on = `document.activeElement?.closest(".igg-tile")?.dataset.code ?? null`, picked = `[...document.querySelectorAll('.igg-tile[aria-pressed="true"]')].map((t) => t.dataset.code)`;
  assert.deepEqual(await page.eval(`(() => { const t = ${tile("IG-02")}; return [t.getAttribute("role"), t.getAttribute("aria-label"), t.getAttribute("aria-pressed")]; })()`), ["button", "Crew carousel", "false"], "what a screen reader says");
  await page.eval(`[...document.querySelectorAll(".igg-btns button")].find((b) => !b.disabled).focus()`);
  for (let k = 0; k < 6 && !(await page.eval(on)); k++) await page.press("Tab");
  assert.equal(await page.eval(on), "IG-02", "Tab reaches the first tile");
  await page.press("Enter");
  await page.waitValue(picked, ["IG-02"], "Enter picks it");
  await page.waitFor(`document.querySelector(".igg-selbox")?.textContent.includes("Crew carousel")`, "its box, with the arrows");
  await page.press("Enter");
  await page.waitValue(picked, [], "Enter again puts it back");
  await page.press("Tab");
  await page.press("Space");
  await page.waitValue(picked, ["IG-03"], "Space picks the next one");
  await page.click(button("Live"), "Live");
  await page.waitValue(tiles, LIVE, "Live");
  await page.eval(`${tile("IG-04")}.focus()`);
  await page.press("Enter");
  await page.waitValue(picked, ["IG-04"], "and in Live");
  assert.deepEqual(await planOnServer(), PLAN, "picking moves nothing");
  await page.click(button("Plan"), "Plan");
  assert.deepEqual(page.errors, []);
  await closePages();
});

test("Edit Profile asks before it throws away words, and says a failed save inside the window", { skip: SKIP }, async () => {
  const page = await openGrid();
  const top = `[...document.querySelectorAll("dialog[open]")].at(-1)`, title = `${top}?.querySelector("h2")?.textContent ?? null`;
  const bio = `[...document.querySelectorAll("dialog[open] label")].find((l) => l.textContent.startsWith("Bio"))?.querySelector("textarea, input")`;
  await page.click(button("Edit profile"), "Edit profile");
  await page.waitFor(bio, "the bio");
  await page.fill(bio, "Hangs doors that close.");
  await page.press("Escape");
  await page.waitValue(title, "Throw this away?", "Escape asks");
  await page.click(button("Keep writing", top), "Keep writing");
  await page.click(button("Cancel", top), "Cancel");
  await page.waitValue(title, "Throw this away?", "so does Cancel");
  await page.click(button("Keep writing", top), "Keep writing");
  assert.equal(await page.eval(`${bio}.value`), "Hangs doors that close.");
  await page.eval(`(() => { const f = window.fetch; window.fetch = (u, o) => (o?.method === "PUT" ? Promise.resolve(new Response(JSON.stringify({ error: "made-up trouble" }), { status: 500, headers: { "content-type": "application/json" } })) : f(u, o)); })()`);
  await page.click(button("Save", top), "Save");
  await page.waitValue(`${top}.querySelector("[role=alert]")?.textContent ?? null`, "made-up trouble", "the error, in the window");
  await closePages();
});

test("A browser that won't keep it still switches, and starts on Plan", { skip: SKIP }, async () => {
  // this key's storage throws, as it can in a private window or with site data blocked
  const deny = `(() => { const g = Storage.prototype.getItem, s = Storage.prototype.setItem;
    s.call(localStorage, "bwos.ig.grid", "live"); // kept from before, but this browser won't hand it over now
    Storage.prototype.getItem = function (k) { if (String(k).endsWith("ig.grid")) throw new DOMException("blocked", "SecurityError"); return g.call(this, k); };
    Storage.prototype.setItem = function (k, v) { if (String(k).endsWith("ig.grid")) throw new DOMException("blocked", "SecurityError"); return s.call(this, k, v); }; })()`;
  const page = await openGrid(deny);
  assert.deepEqual(await page.eval(pressed), ["Plan:true", "Live:false"], "Plan, though Live is what was kept");
  await page.click(button("Live"), "Live");
  await page.waitValue(tiles, LIVE, "Live works without storage");
  const again = await openGrid(deny);
  assert.deepEqual(await again.eval(tiles), PLAN, "nothing was kept, so Plan");
  assert.deepEqual([...page.errors, ...again.errors], []);
  await closePages();
});

test("A press or drag under way in Plan ends when the view switches: nothing moves, lifts or gets picked after it", { skip: SKIP }, async () => {
  const page = await openGrid();
  if ((await page.eval(pressed))[0] !== "Plan:true") await page.click(button("Plan"), "Plan");
  await page.waitValue(tiles, PLAN, "the plan");
  // pointer events as a mouse or a finger sends them; Live is picked with the keyboard (or another finger) mid-press
  await page.eval(`(() => {
    const at = (code) => { const r = document.querySelector('.igg-tile[data-code="' + code + '"]').getBoundingClientRect(); return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }; };
    const ev = (type, kind, p) => new PointerEvent(type, { pointerId: kind === "touch" ? 9 : 7, pointerType: kind, isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1, bubbles: true, cancelable: true, ...p });
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const pick = (name) => [...document.querySelectorAll(".igg-sidehead .seg button")].find((b) => b.textContent === name).click();
    const down = (code, kind) => document.querySelector('.igg-tile[data-code="' + code + '"]').dispatchEvent(ev("pointerdown", kind, at(code)));
    const drag = async (codes, kind) => { for (const c of codes) { window.dispatchEvent(ev("pointermove", kind, at(c))); await frame(); } };
    const up = (code, kind) => window.dispatchEvent(ev("pointerup", kind, at(code)));
    window.__g = { at, frame, wait, pick, down, drag, up };
  })()`);
  const state = `({ tiles: ${tiles}, picked: document.querySelector(".igg-selbox")?.textContent ?? null, lifted: document.querySelectorAll(".igg-ghost, .igg-tile.lifted").length })`;
  /** In Plan, run a gesture with Live picked part-way, check Live, then go back to Plan and check it there. */
  const scene = async (what: string, gesture: string, plan: string[]) => {
    const live = await page.eval(`(async () => { const g = window.__g; ${gesture}; await g.wait(400); await g.frame(); return ${state}; })()`);
    assert.deepEqual(live, { tiles: LIVE, picked: null, lifted: 0 }, `${what}: Live is as it was, nothing picked or lifted`);
    await new Promise((r) => setTimeout(r, 800)); // past the grid's 450 ms save wait
    assert.deepEqual(await planOnServer(), plan, `${what}: the plan on the server`);
    await page.click(button("Plan"), "Plan");
    await page.waitValue(tiles, plan, `${what}: the plan on screen`);
    assert.deepEqual(await page.eval(state), { tiles: plan, picked: null, lifted: 0 }, `${what}: back in Plan, nothing picked or lifted`);
  };
  // a mouse held on a tile (not moved yet): it moves and lets go after the switch
  await scene("a mouse press", `g.down("IG-02", "mouse"); g.pick("Live"); await g.frame(); await g.drag(["IG-04", "IG-01", "IG-05"], "mouse"); g.up("IG-05", "mouse")`, PLAN);
  // a finger, switched before its 250 ms hold makes it a drag
  await scene("a finger before the hold", `g.down("IG-02", "touch"); await g.wait(60); g.pick("Live"); await g.wait(400); await g.drag(["IG-04", "IG-01"], "touch"); g.up("IG-01", "touch")`, PLAN);
  // a finger held past 250 ms (lifted and picked), not moved, then switched
  await scene("a finger after the hold", `g.down("IG-02", "touch"); await g.wait(450); g.pick("Live"); await g.frame(); await g.drag(["IG-04", "IG-01"], "touch"); g.up("IG-01", "touch")`, PLAN);
  // a mouse drag already moving: what it moved is saved, as letting go would; nothing after the switch moves
  const MOVED = ["IG-03", "IG-05", "IG-02", "IG-01", "IG-04"]; // IG-02 dragged onto IG-05's place
  await scene("a drag already moving", `g.down("IG-02", "mouse"); await g.drag(["IG-03", "IG-05"], "mouse"); g.pick("Live"); await g.frame(); await g.drag(["IG-04", "IG-01"], "mouse"); g.up("IG-01", "mouse")`, MOVED);
  assert.deepEqual(page.errors, []);
  await closePages();
});
