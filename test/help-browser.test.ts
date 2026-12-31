// Help in a real browser: the built UI on a real OS server (throwaway config, data and Library), in demo mode the way a
// how-to video films it. For every answer this OS shows, on a computer and on a phone, it does what the steps say, one
// step at a time, the way a person would: finds each [button] by the words on it, presses it with the mouse (nothing
// may be covering it), types where it says type. So a button that's renamed, moved behind another or gone fails here
// until its answer is fixed. Then "Take me there" for each answer lands where it says. And outside demo mode, a how-to
// video in the Library plays beside its answer, with its captions, and a video for something this build doesn't have
// stays out. `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. Its examples are core
// answers (files, Jot); the business add-on's (the call list, the Call desk's videos) are in its own
// addons/business/test/help-browser-business.test.ts.
import "./bruce-page.ts"; // The owner's own OS, as his server writes it into the page: before anything from src/
import { PAGE } from "./bruce-instance.ts";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { WALK_SCRIPT } from "./help-walk.ts";
import { placeOf } from "./help-place.ts";
import { HELP_TOPICS } from "../src/lib/help-topics.ts";
import { shown, stepsFor, type HelpAction, type HelpCtx, type HelpFormat, type HelpTopic } from "../src/lib/help.ts";
import type { FeatureKey } from "../src/lib/instance-defs.ts";
import type { ViewId } from "../src/lib/store.tsx";
import { ADDON_CLIENTS } from "../addons/client.ts";
import type { AddonClient } from "../src/lib/addon.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

// the bar's names for each view, as lib/store.tsx has them
const LABEL = Object.fromEntries([...readFileSync(join(REPO, "src/lib/store.tsx"), "utf8").matchAll(/\{ id: "(\w+)", label: "([^"]+)"/g)].map((m) => [m[1], m[2]])) as Record<ViewId, string>;
for (const c of ADDON_CLIENTS as readonly AddonClient[]) for (const v of c.views ?? []) (LABEL as Record<string, string>)[v.id] = v.label; // an add-on's views name themselves
const SIZE: Record<HelpFormat, { width: number; height: number }> = { wide: { width: 1280, height: 860 }, phone: { width: 390, height: 844 } };

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null;
const pages: Page[] = [];

before(async () => {
  if (SKIP) return;
  const t0 = Date.now();
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => {
    c.features = { ...(c.features ?? {}), music: true, messages: true, calendar: true, pages: true, school: true }; // these start off; their answers are walked too
    // a project of a client's and a folder of files, for the answers that open one
    const projects = join(box.dir, "help-projects"), files = join(box.dir, "help-files");
    for (const d of [join(projects, "clients", "Harbor Street Bakery"), join(projects, "mine"), join(files, "Menus")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(projects, "clients", "Harbor Street Bakery", "project.json"), JSON.stringify({ name: "Harbor Street Bakery", kind: "client", status: "active" }));
    for (const n of ["Spring menu.md", "Winter menu.md"]) writeFileSync(join(files, "Menus", n), `# ${n.slice(0, -3)}\n\nMade up.\n`);
    c.projects = { roots: [{ path: join(projects, "clients"), kind: "client" }, { path: join(projects, "mine"), kind: "mine" }] };
    c.workspaces = [{ name: "Shop", path: files }];
    c.terminals = true; // (its answer looks for the buttons; nothing here starts one)
    c.hermes = { api: "", profiles: PAGE.profiles }; // The owner's crew, as his config lists it (the page's "Mira")
  });
  // how-to videos in the Library: three for answers here, one for an area this OS doesn't have (no Family calendar)
  const lesson = (dir: string, m: object, names: string[]) => {
    const at = join(box.library, "How-to videos", dir);
    mkdirSync(at, { recursive: true });
    for (const n of names) writeFileSync(join(at, n), n.endsWith(".vtt") ? "WEBVTT\n\n00:00.000 --> 00:02.000\nClick Library.\n" : Buffer.alloc(2048, 7));
    writeFileSync(join(at, "lesson.json"), JSON.stringify(m));
  };
  const files = (n: string) => ({ "wide.mp4": { name: `${n}-wide.mp4` }, "wide.jpg": { name: `${n}-wide.jpg` }, "wide.vtt": { name: `${n}-wide.vtt` }, "phone.mp4": { name: `${n}-phone.mp4` }, "phone.jpg": { name: `${n}-phone.jpg` }, "phone.vtt": { name: `${n}-phone.vtt` } });
  const all = (n: string) => ["wide.mp4", "wide.jpg", "wide.vtt", "phone.mp4", "phone.jpg", "phone.vtt"].map((k) => `${n}-${k}`);
  lesson("How-to 02 - Where are my files", { id: "t-02-my-files", number: 2, question: "Where are my files?", link: "/?view=library", series: "Test", area: "Getting around", seconds: { wide: 36, phone: 37 }, next: "How do I jot something down?", files: files("how-to-02") }, all("how-to-02"));
  lesson("How-to 04 - How do I jot something down", { id: "t-04-jot", number: 4, question: "How do I jot something down?", series: "Test", area: "Getting around", seconds: { wide: 40 }, files: files("how-to-04") }, all("how-to-04"));
  lesson("How-to 05 - How do I find something fast", { id: "help-search-anything", number: 5, question: "How do I find something fast?", help: ["search-anything"], series: "Test", area: "Getting around", files: files("how-to-05") }, all("how-to-05"));
  lesson("How-to 09 - Where's the family calendar", { id: "t-09-family", number: 9, question: "Where's the family calendar?", series: "Test", area: "Family", files: files("how-to-09") }, all("how-to-09"));
  log(`built in ${Date.now() - t0} ms`);
  srv = await start(box, { BWOS_DIST: dist });
  chrome = await launch((found as { bin: string }).bin);
  log(`server and Chrome up at ${Date.now() - t0} ms`);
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
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A promise that has to finish in time (a page load that never comes fails the test instead of hanging it). */
const limit = <T,>(ms: number, what: string, p: Promise<T>) => Promise.race([p, new Promise<never>((_r, no) => setTimeout(() => no(new Error(`${what}: still going after ${ms / 1000} s`)), ms).unref())]);
const log = (s: string) => console.log(`# ${s}`);

/** A tab at this size, signed in, with the finder installed and nothing remembered from before. Only one is open at a
 *  time: each holds the OS's notification stream, and Chrome gives one server six connections in all. */
async function tab(format: HelpFormat) {
  for (const p of pages.splice(0)) await p.close();
  const page = await chrome!.newPage(SIZE[format]);
  pages.push(page);
  await page.init(WALK_SCRIPT);
  await page.init(`try { localStorage.clear(); sessionStorage.clear(); } catch {}`); // every load starts with nothing remembered
  // the Vault opens only where the agents run (never on a Mac): the page is told it's such a machine, wherever this runs
  // (the keys it writes go to the throwaway OS's own made-up home)
  await page.init(`{ const real = window.fetch; window.fetch = async (...a) => { const r = await real(...a); if (new URL(r.url || location.href).pathname !== "/os/api/config") return r;
    return new Response(JSON.stringify({ ...await r.json(), platform: "linux" }), { status: r.status, headers: { "content-type": "application/json" } }); }; }`);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  return page;
}
/** Open the OS fresh (no saved layout: tab() clears it on every load) at a link, in demo mode unless told otherwise. */
async function fresh(page: Page, link = "", demo = true) {
  await limit(30_000, `opening ${link || "the OS"}`, page.goto(`${box.base}/?${[demo ? "demo" : "", link.replace(/^\?/, "")].filter(Boolean).join("&")}`));
  await page.waitFor(`document.querySelector(".app${demo ? ".demo" : ""} .activity .act-btn")`, "the OS on screen");
  // (the song comes a moment later and pushes the search box along: on a busy machine a press aimed at Search opened
  // "What's playing" instead, 2026-12-30)
  await page.waitFor(`document.querySelector(".titlebar .sp${demo ? "[data-track]" : ""}")`, "the music in the title bar");
  await page.settle();
}

/** What the page knows that the steps depend on: its switches and which buttons its bar shows. */
async function ctxOf(page: Page, format: HelpFormat): Promise<HelpCtx> {
  const f = await page.eval<{ features: Record<FeatureKey, boolean> }>(`fetch("/os/api/features").then((r) => r.json())`);
  // (read once it has settled: a phone's bar takes in more buttons a moment after the first ones are up)
  const inBar = () => page.eval<string[]>(`[...document.querySelectorAll(".activity .act-btn")].filter((b) => b.offsetParent !== null).map((b) => b.getAttribute("aria-label"))`);
  let names = await inBar();
  for (let same = 0; same < 4;) { await tick(150); const now = await inBar(); same = q(now) === q(names) ? same + 1 : 0; names = now; }
  const bar = new Set(names);
  return {
    format, names: { agent: "Mira", owner: "Bruce", brand: "Bruce Works", agentProfile: "default", other: "Apollo" }, role: "owner",
    has: (k) => !!f.features[k], label: (v) => LABEL[v] ?? v,
    place: placeOf(format, bar, (k) => !!f.features[k]),
  };
}

/** Areas that hide themselves in demo mode: their answers are done on this throwaway OS outside it, saving for real. */
const PRIVATE = new Set<string>(["jot", "calendar", "finance", "files", "vault"]);
/** …and so are the ones that need a real project, a real terminal's buttons, a School with no Canvas yet, or a button that is greyed out in demo mode. */
const REAL = new Set<string>(["start-a-project", "share-a-project", "open-a-terminal", "bring-in-classes", "new-schedule", "connect-computer"]);
const inDemo = (t: { id: string; view: string }) => !PRIVATE.has(t.view) && !REAL.has(t.id);

/** Press what an expression finds with the mouse, where nothing covers it (fails saying what covers it). */
async function pressAt(page: Page, element: string, what: string) {
  await page.waitFor(`(window.__helpTarget = ${element})`, what, 4000).catch(() => { throw new Error(`Nothing to press: ${what}`); });
  const at = await page.eval<{ x: number; y: number; ok: boolean; top: string | null }>(`__helpPoint()`);
  if (!at.ok) throw new Error(`${what} is covered by “${at.top}”`);
  await page.clickAt(at.x, at.y);
  await page.settle();
}

const HELP_BTN = `document.querySelector(".activity .act-btn[aria-label='Help']")`;
/** Open Help the way a person would: its button in the bar on the left; on a phone the ? at the top, or More → Help
 *  when the title bar has no room for it. */
async function openHelp(page: Page) {
  // already on Help's page: nothing to open (on a phone, More → Help on the view that's showing opens its side list)
  if (await page.eval(`document.querySelector(".app").dataset.view === "help" && !document.querySelector(".center-body[inert]")`)) return;
  if (await page.eval(`innerWidth > 700`)) await pressAt(page, HELP_BTN, "Help in the bar on the left");
  else if (await page.eval(`document.querySelector(".titlebar .tb-help")?.offsetParent != null`)) await pressAt(page, `document.querySelector(".titlebar [aria-label='Help']")`, "the ? in the title bar");
  else { await act(page, { click: "More" }, "open Help"); await act(page, { click: "Help" }, "open Help"); }
}

/** Do one thing a step says, as a person would. */
async function act(page: Page, a: HelpAction, where: string) {
  if (process.env.BWOS_HELP_DEBUG) log(`  ${where}: ${q(a)}`);
  const miss = async (words: string, how: string) => {
    const near = await page.eval<string[]>(`__helpNear(${q(words)})`);
    const on = await page.eval<string>(`[document.querySelector(".app")?.dataset.view, ...[...document.querySelectorAll("dialog[open], [role=dialog], .center h1")].map((e) => (e.getAttribute("aria-label") || e.innerText).trim().split("\\n")[0].slice(0, 40))].filter(Boolean).join(" / ")`);
    return new Error(`${where}: no ${how} “${words}” on screen. Close to it: ${near.length ? near.map((n) => `“${n}”`).join(", ") : "nothing"}. On screen: ${on}`);
  };
  // (a screen's program comes when it's first opened: the step's own button or box is waited for, as "see" is)
  // (and a button a person would wait for, greyed out until what was typed or picked has landed, is pressed once it's lit)
  const there = (words: string, how: string) => page.waitFor(`__helpFind(${q(words)}, ${q(how)}) && !(${q(how)} === "click" && window.__helpTarget.matches(":disabled, [aria-disabled=true]"))`, words, 4000).then(() => true, () => false);
  const press = async (words: string) => {
    const at = await page.eval<{ x: number; y: number; ok: boolean; top: string | null }>(`__helpPoint()`);
    if (!at.ok) throw new Error(`${where}: “${words}” is covered by “${at.top}”`);
    await page.clickAt(at.x, at.y);
  };
  if ("click" in a) {
    if (!(await there(a.click, "click"))) throw await miss(a.click, "button");
    await press(a.click);
  } else if ("areaTab" in a) { // the tabs of the areas that share a sidebar button
    const tab = `[...document.querySelectorAll(".area-tabs button")].find((b) => (b.querySelector(":scope > span:last-of-type") ?? b).textContent.trim() === ${q(a.areaTab)})`; // (the calendar's icon has today's number in it)
    await page.waitFor(tab, a.areaTab, 4000).catch(async () => { throw new Error(`${where}: no “${a.areaTab}” tab at the top (${await page.eval(`[...document.querySelectorAll(".area-tabs button")].map((b) => b.textContent.trim()).join(", ") || "no tabs on " + document.querySelector(".app").dataset.view`)})`); });
    await page.click(tab, a.areaTab);
  } else if ("see" in a) {
    try { await page.waitFor(`__helpFind(${q(a.see)}, "see")`, a.see, 4000); } catch { throw await miss(a.see, "words"); }
  } else if ("css" in a) {
    await page.waitFor(`document.querySelector(${q(a.css)})`, a.css, 6000).catch(() => { throw new Error(`${where}: nothing on screen matches ${a.css}`); });
    await page.eval(`(window.__helpTarget = document.querySelector(${q(a.css)}), true)`);
    await press(a.css);
  } else if ("type" in a) {
    if (!(await there(a.into, "input"))) throw await miss(a.into, "box");
    await page.fill(`window.__helpTarget`, a.type, a.into);
  } else if ("key" in a) {
    // as a keydown on whatever has the focus (the OS's handlers listen for keydown; a DevTools key press can stall
    // headless Chrome while the palette's box has the focus)
    if (a.key.length === 1) await page.type(a.key); // a character, typed where the cursor is
    const [key, meta] = a.key === "Meta+k" ? ["k", true] : [a.key, false];
    if (a.key.length > 1) await page.eval(`(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: ${q(key)}, metaKey: ${meta}, bubbles: true, cancelable: true })), true`);
  } else if ("side" in a) {
    if (!(await there("Show side panel", "click"))) throw await miss("Show side panel", "button");
    await press("Show side panel");
  }
  await page.settle();
  await tick(140);
}

for (const format of ["wide", "phone"] as HelpFormat[]) {
  test(`every answer, step by step, on ${format === "wide" ? "a computer" : "a phone"}: each [button] it names is there and does what it says`, { skip: SKIP, timeout: 600_000 }, async () => {
    const page = await tab(format);
    await fresh(page);
    log(`${format}: OS open`);
    const ctx = await ctxOf(page, format);
    log(`${format}: knows the switches`);
    const only = (process.env.BWOS_HELP_ONLY ?? "").split(",").filter(Boolean); // a few answers while writing them
    assert.deepEqual(only.filter((id) => !HELP_TOPICS.some((t) => t.id === id)), [], "BWOS_HELP_ONLY names answers that exist"); // (a slip there walked none and passed)
    const topics = HELP_TOPICS.filter((t) => shown(t, ctx) && (!only.length || only.includes(t.id)));
    if (!only.length) assert.ok(topics.length >= 18, `most answers show on Bruce's OS (${topics.length})`);
    const failures: string[] = [];
    // the Help page says each answer's steps the way lib/help.ts words them here
    await fresh(page, "help");
    log(`${format}: Help open`);
    for (const t of topics) {
      await page.click(`document.querySelector("#help-${t.id} .help-q-head")`, t.id);
      await page.waitFor(`document.querySelector("#help-${t.id} .help-steps")`, `the answer to “${t.q}”`);
      const drawn = await page.eval<string[]>(`[...document.querySelectorAll("#help-${t.id} .help-step")].map((s) => s.textContent)`);
      if (JSON.stringify(drawn) !== JSON.stringify(stepsFor(t, ctx).map((s) => s.text))) failures.push(`${t.id}: the page shows ${q(drawn)}`);
    }
    log(`${format}: the page says every answer's steps${failures.length ? `, except ${failures.length}` : ""}`);
    for (const t of topics) {
      const t0 = Date.now();
      try {
        await fresh(page, "", inDemo(t));
        await openHelp(page); // where the answer is read (a phone's button for the page that's already open is its side list)
        for (const [i, st] of stepsFor(t, ctx).entries()) for (const a of st.actions) await act(page, a, `${t.id} step ${i + 1} (“${st.text}”)`);
        if (format === "phone" && t.id === "my-files") {
          const inboxOpen = `!document.querySelector(".side-scrim") && !document.querySelector(".side").getClientRects().length &&
            [...document.querySelectorAll(".center-body:not([inert]) .lib-top h1")].some(h => h.firstChild?.textContent.trim() === "Inbox" && h.checkVisibility())`;
          await page.waitFor(inboxOpen, "my-files: Inbox opens and the sidebar closes", 4000);
          await act(page, { side: true }, "my-files: reopen the sidebar");
          await act(page, { click: "Inbox" }, "my-files: pick Inbox again");
          await page.waitFor(inboxOpen, "my-files: picking Inbox again uncovers the Inbox heading", 4000);
        }
        // …and that the presses did what the words say
        if (t.id === "open-a-folder") {
          await page.waitFor(`document.querySelector(".pv-title b")?.textContent === "Winter menu.md"`, "open-a-folder: Next file shows the next file", 4000);
          if (format === "phone") {
            await act(page, { key: "Escape" }, "open-a-folder: close the menu");
            await act(page, { css: ".pv-back" }, "open-a-folder: Back");
            await page.waitFor(`!document.querySelector(".pv-tab") && !!document.querySelector(".side .files-row")?.checkVisibility()`, "open-a-folder: Back lands on the list again", 4000);
          }
        }
        if (t.id === "start-a-project") rmSync(join(box.dir, "help-projects", "mine", "Front window"), { recursive: true }); // (really made: the other screen makes it too)
        if (t.id === "share-a-project") {
          const share = await page.eval<{ enabled: boolean; showDecisions: boolean }>(`fetch("/os/api/projects/harbor-street-bakery/collab").then((r) => r.json()).then((r) => r.share)`);
          assert.deepEqual([share.enabled, share.showDecisions], [false, false], "share-a-project: ticked, turned on, unticked and saved, then off");
        }
        assert.deepEqual(page.errors.splice(0), [], `${t.id}: no errors in the page`);
      } catch (e: any) { failures.push(e.message.startsWith(t.id) ? e.message : `${t.id}: ${e.message}`); }
      log(`${format} ${t.id}: ${failures.at(-1)?.startsWith(t.id) ? "FAIL" : "ok"} (${Date.now() - t0} ms)`);
    }
    assert.deepEqual(failures, [], `${failures.length} answer(s) don't match the screen:\n${failures.join("\n")}`);
  });
}

test("Take me there: every answer lands where it says", { skip: SKIP, timeout: 600_000 }, async () => {
  const failures: string[] = [];
  for (const format of ["wide", "phone"] as HelpFormat[]) {
    const page = await tab(format);
    await fresh(page);
    const ctx = await ctxOf(page, format);
    // one page for all of them, the way a person goes back and forth: Help, the question, Take me there
    // (areas hidden in demo mode come last, on the same page outside it)
    const here = HELP_TOPICS.filter((x) => shown(x, ctx)), own = here.filter((t) => !inDemo(t));
    for (const t of [...here.filter(inDemo), ...own]) {
      try {
        if (t === own[0]) await fresh(page, "", false);
        await page.eval(`(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), document.activeElement?.blur?.(), true`); // a palette or picker left open
        await page.settle();
        await openHelp(page);
        await page.waitFor(`document.querySelector(".app").dataset.view === "help" && !document.querySelector(".center-body[inert]")`, "Help");
        if (await page.eval(`!!document.querySelector(".help-search .icon-btn")`)) await page.click(`document.querySelector(".help-search .icon-btn")`, "clear the search");
        if (!(await page.eval(`!!document.querySelector("#help-${t.id}.open")`))) await pressAt(page, `document.querySelector("#help-${t.id} .help-q-head")`, t.q);
        await page.waitFor(`document.querySelector("#help-${t.id} .help-go")`, `“Take me there” on ${t.id}`);
        await pressAt(page, `document.querySelector("#help-${t.id} .help-go")`, "Take me there");
        if (t.go !== "palette" && t.go !== "spaces") await page.waitValue(`document.querySelector(".app").dataset.view`, t.view, `${t.id} lands on ${t.view}`, 4000);
        if (t.lands) await page.waitFor(`__helpFind(${q(t.lands)}, "see")`, `“${t.lands}” on screen after ${t.id}`, 4000);
        log(`${format} ${t.id}: lands`);
      } catch (e: any) { failures.push(`${format} ${t.id}: ${e.message.split("\n")[0]}`); log(`${format} ${t.id}: FAIL`); }
    }
    assert.deepEqual(page.errors.splice(0), [], `${format}: no errors in the page`);
  }
  assert.deepEqual(failures, [], failures.join("\n"));
});

test("Help is one click away: its button in the bar (a phone's ? at the top), the palette, a link; the search finds an answer by its other wordings", { skip: SKIP, timeout: 90_000 }, async () => {
  for (const format of ["wide", "phone"] as HelpFormat[]) {
    const page = await tab(format);
    await fresh(page);
    // a phone's bar: everything in it fits, nothing on top of anything else (the ? gives way on the owner's full bar)
    const clash = await page.eval<string[]>(`(() => {
      const els = [...document.querySelectorAll(".titlebar .brand, .titlebar .pj-pick, .titlebar .search-trigger, .titlebar .sp-now, .titlebar .sp-connect, .titlebar .sp-ctrl, .titlebar .tb-right > *")].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0);
      const r = els.map((e) => [e.className.toString().split(" ")[0] || e.getAttribute("aria-label"), e.getBoundingClientRect()]);
      const out = r.filter(([, b]) => b.left < -1 || b.right > innerWidth + 1).map(([n]) => n + " off screen");
      for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) { const a = r[i][1], b = r[j][1]; if (a.left < b.right - 1 && b.left < a.right - 1 && !(els[i].contains(els[j]) || els[j].contains(els[i]))) out.push(r[i][0] + " over " + r[j][0]); }
      return out;
    })()`);
    assert.deepEqual(clash, [], `${format}: the title bar's buttons fit`);
    if (format === "wide") assert.ok(await page.eval(`${HELP_BTN}?.offsetParent != null`), "a computer always has Help in the bar on the left");
    await openHelp(page);
    await page.waitValue(`document.querySelector(".app").dataset.view`, "help", `${format}: one press opens Help`);
    await page.waitFor(`!document.querySelector(".center-body[inert]")`, `${format}: the page, not the side list`);
    await page.fill(`document.querySelector(".help-search input")`, "readme");
    await page.waitValue(`[...document.querySelectorAll(".help-q-text")].map((x) => x.textContent)`, ["Where's my agent's readme?"], `${format}: the search finds it`);
    await page.click(`document.querySelector(".help-search .icon-btn")`, "clear the search");
    await page.fill(`document.querySelector(".help-search input")`, "where did it save");
    await page.waitFor(`document.querySelector(".help-q-text")?.textContent === "Where are my files?"`, `${format}: another way of asking finds it first`);
    assert.equal(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), true, `${format}: no side-scrolling`);
    // a button that's an icon on screen is drawn as that icon; on a phone with its name under it, as the bar shows it
    await page.click(`document.querySelector(".help-search .icon-btn")`, "clear the search");
    await page.fill(`document.querySelector(".help-search input")`, "where are my files");
    await page.click(`document.querySelector("#help-my-files .help-q-head")`, "the files answer");
    await page.waitFor(`document.querySelector("#help-my-files .help-icon svg")`, `${format}: the bar's Library button as its icon`);
    const first = await page.eval<string>(`[...document.querySelectorAll("#help-my-files .help-step")][0].querySelector(".help-icon").getAttribute("title")`);
    assert.ok(format === "wide" ? first === "Files" : ["Files", "More"].includes(first), `${format}: the first step's icon is the bar's (${first})`);
    assert.equal(await page.eval(`!!document.querySelector("#help-my-files .help-icon.named")`), format === "phone", `${format}: the name shows under the icon only on a phone`);
    // the palette offers the answers too
    await fresh(page);
    await page.eval(`dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true })), true`);
    await page.waitFor(`document.querySelector(".palette input")`, "the palette");
    await page.fill(`document.querySelector(".palette input")`, "my files");
    await page.waitFor(`[...document.querySelectorAll(".palette-item")].find((b) => b.textContent.includes("Where are my files?"))`, "the answer in the palette");
    await page.click(`[...document.querySelectorAll(".palette-item")].find((b) => b.textContent.includes("Where are my files?"))`);
    await page.waitFor(`document.querySelector("#help-my-files.open")`, `${format}: the palette opens that answer`);
  }
});

test("a how-to video plays beside its answer, with captions; one for something this OS doesn't have stays out", { skip: SKIP, timeout: 90_000 }, async () => {
  const report = join(box.dir, "data", "help-video-report.jsonl");
  const lines = () => { try { return readFileSync(report, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  for (const format of ["wide", "phone"] as HelpFormat[]) {
    const page = await tab(format);
    await fresh(page, "help=my-files", false);
    await page.waitFor(`document.querySelector("#help-my-files .help-video-start img")`, `${format}: the video's picture beside Where are my files?`);
    // the Library's way, the one that plays in the iPhone home-screen app (2026-11-06): the picture until it's tapped,
    // then the player, made right then with autoplay and no captions file in it
    assert.equal(await page.eval(`document.querySelectorAll("video").length`), 0, `${format}: no player on the page before a tap`);
    assert.match(await page.eval<string>(`document.querySelector("#help-my-files .help-video-start img").getAttribute("src")`), new RegExp(`how-to-02-${format}\\.jpg$`), `${format}: its own picture`);
    await pressAt(page, `document.querySelector("#help-my-files .help-video-start")`, `${format}: the video's play button`);
    await page.waitFor(`document.querySelector("#help-my-files video[src]")`, `${format}: the player, made on the tap`);
    const v = await page.eval<{ src: string; poster: string; source: boolean; autoplay: boolean; preload: string | null; track: boolean }>(`(() => { const v = document.querySelector("#help-my-files video"); return { src: v.getAttribute("src"), poster: v.getAttribute("poster"), source: !!v.querySelector("source"), autoplay: v.autoplay, preload: v.getAttribute("preload"), track: !!v.querySelector("track") }; })()`);
    assert.match(v.src, new RegExp(`^/os/api/help/file\\?path=How-to%20videos%2FHow-to%2002%20-%20Where%20are%20my%20files%2Fhow-to-02-${format}\\.mp4$`), `${format}: its own cut`);
    assert.deepEqual({ source: v.source, autoplay: v.autoplay, preload: v.preload, track: v.track }, { source: false, autoplay: true, preload: null, track: false }, `${format}: built like the Library's player`);
    // once it plays the captions join, off until picked (the test's files are made-up bytes, so "playing" is sent here)
    await page.eval(`document.querySelector("#help-my-files video").dispatchEvent(new Event("playing"))`);
    await page.waitFor(`document.querySelector("#help-my-files video track")`, `${format}: the captions, once it plays`);
    const t = await page.eval<{ vtt: string; def: boolean }>(`(() => { const t = document.querySelector("#help-my-files video track"); return { vtt: t.getAttribute("src"), def: t.hasAttribute("default") }; })()`);
    assert.equal(t.def, false, `${format}: captions offered, off until picked`);
    const got = await page.eval<{ status: number; type: string; range: number; vtt: string }>(`(async () => {
      const r = await fetch(${q(v.src)}, { headers: { range: "bytes=0-99" } });
      const t = await fetch(${q(t.vtt)});
      return { status: r.status, type: r.headers.get("content-type"), range: (await r.arrayBuffer()).byteLength, vtt: t.headers.get("content-type") + " " + (await t.text()).slice(0, 6) };
    })()`);
    assert.deepEqual(got, { status: 206, type: "video/mp4", range: 100, vtt: "text/vtt; charset=utf-8 WEBVTT" }, `${format}: it streams, and the captions are WebVTT`);
    // the report-back (data/help-video-report.jsonl): what the player said, and the file on its way out
    const mp4 = `how-to-02-${format}.mp4`;
    for (let i = 0; i < 50 && !lines().some((l) => l.kind === "player" && l.event === "playing" && l.file === mp4); i++) await new Promise((r) => setTimeout(r, 100));
    const said = lines().find((l) => l.kind === "player" && l.event === "playing" && l.file === mp4);
    assert.ok(said && said.lesson === "t-02-my-files" && said.standalone === false && said.videos >= 1 && typeof said.ua === "string", `${format}: the player said it's playing: ${q(said)}`);
    const sent = lines().find((l) => l.kind === "file" && l.file === mp4 && l.range === "bytes=0-99");
    assert.ok(sent && sent.status === 206 && sent.sent === 100 && sent.done === true, `${format}: the file on its way out: ${q(sent)}`);
    // asked for without the sign-in: refused, and the report says so (the cookie as yes / no, never its value)
    assert.equal(await page.eval(`fetch(${q(v.src)}, { credentials: "omit" }).then((r) => r.status)`), 403, `${format}: without the sign-in, refused`);
    const refused = lines().find((l) => l.kind === "refused" && l.file === mp4);
    assert.ok(refused && refused.cookie === false, `${format}: the refusal is in the report: ${q(refused)}`);
    assert.ok(!JSON.stringify(lines()).includes(TOKEN), "never the sign-in");
    assert.equal(await page.eval(`fetch("/os/api/help/file?path=" + encodeURIComponent("Inbox/Bruce/anything.mp4")).then((r) => r.status)`), 404, "nothing outside a lesson is served");
    await fresh(page, "help=jot-something", false);
    await page.waitFor(`document.querySelector("#help-jot-something .help-video-start")`, `${format}: Jot's video beside jotting something down`);
    assert.equal(await page.eval(`!!document.querySelector("#help-family-calendar, #help-area-videos") || document.body.innerHTML.includes("how-to-09")`), false, `${format}: no Family calendar here: neither its answer nor its video`);
    assert.deepEqual(page.errors.splice(0), [], "no errors in the page");
  }
});

test("Settings → Training: every video this OS can show, each with its steps in Help and a way straight there", { skip: SKIP, timeout: 90_000 }, async () => {
  for (const format of ["wide", "phone"] as HelpFormat[]) {
    const page = await tab(format);
    await fresh(page, "view=settings&section=training", false);
    await page.waitFor(`document.querySelectorAll(".training-card .help-video-start img").length === 3`, `${format}: three videos on Training`);
    assert.equal(await page.eval(`document.querySelectorAll("video").length`), 0, `${format}: no player until one is tapped`);
    const srcs = await page.eval<string[]>(`[...document.querySelectorAll(".training-card .help-video-start img")].map((s) => decodeURIComponent(s.getAttribute("src")))`);
    assert.ok(srcs.some((s) => s.includes("how-to-02-")) && srcs.some((s) => s.includes("how-to-04-")) && !srcs.some((s) => s.includes("how-to-09-")), `${format}: the files and Jot videos, not Family's: ${q(srcs)}`);
    await act(page, { click: "Steps" }, `${format} Training`);
    await page.waitFor(`document.querySelector("#help-my-files.open")`, `${format}: Steps opens the video's answer in Help`);
    await fresh(page, "view=settings&section=training", false);
    await page.waitFor(`document.querySelector(".training-card .training-btns .btn")`, "Take me there");
    await pressAt(page, `document.querySelector(".training-card .training-btns .btn")`, "Take me there");
    await page.waitValue(`document.querySelector(".app").dataset.view`, "library", `${format}: Take me there follows the lesson's link`);
    await page.waitFor(`__helpFind("All assets", "see")`, `${format}: on the page the lesson starts on`);
    // an answer that opens Search instead of a page: its video's button does what Help's own does
    await fresh(page, "view=settings&section=training", false);
    const there = `[...document.querySelectorAll(".training-card")].find((c) => c.innerHTML.includes("how-to-05"))?.querySelector(".training-btns .btn")`;
    await page.waitFor(`(${there})?.textContent.trim() === "Take me there"`, `${format}: the search video has Take me there`);
    await pressAt(page, there, "Take me there");
    await page.waitFor(`__helpFind("Type a command", "see")`, `${format}: Take me there opens Search`);
    assert.deepEqual(page.errors.splice(0), [], "no errors in the page");
  }
});

test("the words behind a name come up with Tab too: on the control they explain, or on the name itself, down a page that scrolls, and never for a press", { skip: SKIP, timeout: 90_000 }, async () => {
  const page = await tab("wide");
  const seen = new Set<string>();
  // Features is longer than the window (Tab scrolls it); Sidebar's list names have words of their own and no control
  for (const [section, wanted] of [["features", ["control", "scrolled"]], ["sidebar", ["control", "name"]]] as const) {
    await fresh(page, `view=settings&section=${section}`, false);
    await page.waitFor(`document.querySelector(".set-row .help")`, `${section}: a settings row with words behind its name`);
    assert.equal(await page.eval(`document.querySelectorAll("[tabindex='0']:has(> .help)").length`), 0, "no extra stops until Tab is pressed");
    seen.clear();
    for (let i = 0; i < 90 && !wanted.every((w) => seen.has(w)); i++) {
      await page.press("Tab");
      await page.settle();
      const s = await page.eval<{ on: "name" | "control"; want: string; got: string; near: boolean; scrolled: boolean } | null>(`(() => {
        const a = document.activeElement, own = a.matches(":has(> .help)"), pop = document.querySelector(".help-pop");
        const words = own ? a.querySelector(":scope > .help") : a.closest(".set-row")?.querySelector(":scope > :has(> .help) > .help");
        if (!words?.textContent.trim()) return null;
        const at = words.parentElement.getBoundingClientRect(), b = pop?.getBoundingClientRect();
        return { on: own ? "name" : "control", want: words.textContent.trim(), got: pop?.textContent.trim() ?? "", scrolled: a.closest(".editor").scrollTop > 0,
          near: !!b && b.top >= 0 && b.bottom <= innerHeight && Math.min(Math.abs(b.top - at.bottom), Math.abs(at.top - b.bottom)) <= 16 };
      })()`);
      if (!s) continue;
      assert.equal(s.got, s.want, `${section}: the words of what Tab reached (${s.on}${s.scrolled ? ", the page scrolled" : ""})`);
      assert.ok(s.near, `${section}: the words are beside the name they explain, on screen (“${s.want.slice(0, 40)}”)`);
      seen.add(s.on);
      if (s.scrolled) seen.add("scrolled");
    }
    assert.deepEqual(wanted.filter((w) => !seen.has(w)), [], `${section}: each kind was reached`);
    await page.press("Escape");
    await page.waitFor(`!document.querySelector(".help-pop")`, "Escape puts them away");
  }
  assert.deepEqual(page.errors.splice(0), [], "no errors in the page");
});

test("demo mode: sample videos, posters only, and nothing real from the Library", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await tab("wide");
  await fresh(page, "help=where-is-everything");
  await page.waitFor(`document.querySelector("#help-where-is-everything .help-video-demo img")`, "the sample video's poster");
  assert.equal(await page.eval(`document.querySelector("#help-where-is-everything video")`), null, "no video plays in demo mode");
  assert.match(await page.eval<string>(`document.querySelector("#help-where-is-everything .help-video-demo img").getAttribute("src")`), /^data:image\/svg\+xml/, "sample art, not a Library file");
  assert.match(await page.eval<string>(`document.querySelector("#help-area-videos")?.textContent ?? ""`), /A quick tour of the sample data/, "a video no answer asks goes under More videos");
});
