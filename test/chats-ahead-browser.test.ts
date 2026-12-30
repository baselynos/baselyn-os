// Chats that are there at the press (src/lib/chat-ahead.ts, src/lib/answers.ts), in a real browser against a throwaway OS
// with a made-up agent whose Hermes is slow: a pointer resting on a chat's row asks for its messages and the press joins
// that; the newest unread ones come quietly when Crew opens, and not on a connection that asks to be spared; coming back
// to a chat shows it at once. None of it marks a chat read: only opening it does.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const BUILT = existsSync(join(process.env.BWOS_TEST_DIST ?? "", "index.html")) ? process.env.BWOS_TEST_DIST! : "";

let dist = BUILT, chrome: Browser | null = null, router: Server, box: Box, srv: ChildProcess | undefined, api: ReturnType<typeof client>, ada: ReturnType<typeof fakeHermes>;
let slow = 0;
const pages: Page[] = [];
const quiet = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => Promise<boolean> | boolean, what: string, ms = 10_000) => { for (const end = Date.now() + ms; Date.now() < end; await quiet(40)) if (await ok()) return; throw new Error(`Waited for ${what}`); };
const mark = async (sid: string) => (await api.get("/os/api/comms/marks")).data.chats.default?.[sid]?.mark ?? null;

before(async () => {
  if (SKIP) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
    await (await import("vite")).build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  }
  box = await sandbox();
  const home = join(box.dir, "home", ".hermes");
  ada = fakeHermes(home);
  // (as Hermes has them: with these the roster can tell the agent's at work, and a chat opened then is still read once)
  ada.db.exec("alter table sessions add column archived integer not null default 0; alter table sessions add column hidden integer not null default 0");
  for (const [i, sid] of ["one", "two", "three", "four", "five"].entries()) {
    ada.session(sid, "api_server", `Chat ${sid}`);
    ada.say(sid, "user", `Question ${sid}`, now() - 5000 - i * 100); ada.say(sid, "assistant", `Answer ${sid}.`, now() - 4990 - i * 100);
  }
  router = createServer((req, res) => { const go = () => { try { ada.handle(req, res, req.url ?? ""); } catch { res.destroy(); } }; if (slow && /\/messages/.test(req.url ?? "")) setTimeout(go, slow); else go(); });
  await new Promise<void>((r) => router.listen(0, "127.0.0.1", () => r()));
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(router.address() as any).port}`, profiles: [{ id: "default", name: "Ada" }] }; });
  srv = await start(box, { BWOS_DIST: dist, HOME: join(box.dir, "home"), HERMES_HOME: home, BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  api = client(box);
  await api.get("/os/api/comms/marks"); // the first look: everything so far is read
  for (const sid of ["four", "five"]) ada.say(sid, "assistant", `News in ${sid}.`);
  await until(async () => (await mark("four")) === "new" && (await mark("five")) === "new", "two unread chats");
  chrome = await launch((found as { bin: string }).bin);
});
afterEach(async () => { slow = 0; for (const p of pages.splice(0)) await p.close().catch(() => {}); });
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  ada?.close(); router?.closeAllConnections?.(); router?.close();
  if (dist && !BUILT) rmSync(dist, { recursive: true, force: true });
});

const SPARE = `Object.defineProperty(navigator, "connection", { value: { saveData: true, effectiveType: "4g" }, configurable: true })`;
/** How often the live line said a chat moved. It says so once within a second of a chat being opened, in case something
 *  landed while the page was loading (server/crew-live.ts), and the page reads the chat again then. */
const TOLD = `(() => { const told = (window.__told = {}); addEventListener("crew-live", (e) => { const sid = e.detail?.session; told[sid] = (told[sid] ?? 0) + 1; }, true); })()`;
async function open(spare: boolean) {
  const page = await chrome!.newPage({ width: 1440, height: 900 });
  pages.push(page);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  if (spare) await page.init(SPARE);
  await page.init(TOLD);
  await page.goto(`${box.base}/?crew=chat&profile=default`);
  await page.waitFor(row("Chat four"), "the chat list", 20_000);
  return page;
}
const row = (title: string) => `[...document.querySelectorAll(".chat-row")].find((r) => r.querySelector(".ellipsis")?.textContent === ${JSON.stringify(title)})`;
const reads = (page: Page, sid: string) => page.sent.filter((x) => x.includes(`/sessions/${sid}/messages`)).length;
/** The press asked for its messages once. A read the live line asked for isn't the press's: on a slow machine that one is in already. */
const askedOnce = async (page: Page, sid: string) => {
  const all = reads(page, sid), told = await page.eval<number>(`window.__told[${JSON.stringify(sid)}] ?? 0`);
  assert.ok(all >= 1 && all <= 1 + told, `${all} reads of ${sid}, ${told} of them the live line's at most`);
};
// (the open chat's own side of the page: the list beside it has each chat's last words)
const says = (page: Page, words: string) => page.eval<boolean>(`document.querySelector(".crew-pane").textContent.includes(${JSON.stringify(words)})`);

test("on a connection that asks to be spared nothing is asked on a guess, pointing at a row included; the press asks once", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(true);
  await quiet(1000);
  await page.hover(row("Chat four"));
  await quiet(500);
  assert.deepEqual(["one", "four", "five"].map((s) => reads(page, s)), [0, 0, 0]);
  assert.equal(await mark("four"), "new");
  await page.click(row("Chat four"));
  await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("News in four.")`, "its messages");
  await askedOnce(page, "four");
  await until(async () => (await mark("four")) === null, "read, now it's on screen");
  assert.deepEqual(page.errors, []);
});

test("resting on a chat's row asks for its messages; a press joins that, when it's in and while it's still on its way", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(false);
  await until(() => reads(page, "five") === 1, "the unread one, asked quietly");
  await quiet(500);
  slow = 400;
  await page.hover(row("Chat two"));
  await until(() => reads(page, "two") === 1, "its messages asked for");
  await quiet(800);
  assert.ok(!(await says(page, "Answer two.")));
  slow = 5000; // (asked again, the press would wait this long)
  await page.click(row("Chat two"));
  await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("Answer two.")`, "its messages, at the press", 1500);
  await askedOnce(page, "two");
  // pressed before they came: the ask that's running is taken over, not dropped and made again
  slow = 1500;
  await page.hover(row("Chat three"));
  await until(() => reads(page, "three") === 1, "its messages asked for");
  await quiet(200);
  slow = 8000; // (any later ask, the press's own or the live line's, would take this long)
  await page.click(row("Chat three"));
  assert.ok(!(await says(page, "Answer three.")), "still on their way at the press");
  await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("Answer three.")`, "its messages, from the ask that was running", 3000);
  slow = 0;
  assert.equal(await mark("five"), "new", "the one asked for quietly is still unread: nobody has seen it");
  assert.deepEqual(page.errors, []);
});

test("the newest unread chats come quietly when Crew opens, and stay unread", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(false);
  await until(() => reads(page, "five") === 1, "the unread chat's messages");
  await quiet(1500);
  assert.deepEqual(["one", "two", "three", "four", "five"].map((s) => reads(page, s)), [0, 0, 0, 0, 1], "only what's unread");
  assert.equal(await mark("five"), "new");
  assert.deepEqual(page.errors, []);
});

/** The page's own requests for a chat's messages, answered and held back: window.__held[n]() lets the page have the nth (and __free, any later one). */
const HOLD = (sid: string) => `(() => { const net = window.fetch.bind(window), held = (window.__held = []); window.fetch = async (...a) => { const r = await net(...a); if (String(a[0]).includes("/sessions/${sid}/messages")) if (!window.__free) await new Promise((go) => held.push(go)); return r; }; return 1; })()`;
test("an older read of a chat never lands on what a newer one has shown, the open's own included", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(true);
  await page.eval(HOLD("one"));
  await page.click(row("Chat one"));
  // (one, or two when the live line asked again meanwhile, on a slow machine: every one of these is older than the reply below)
  await page.waitFor(`window.__held.length >= 1`, "the open's own read, answered and held");
  await quiet(300);
  const older = await page.eval<number>(`window.__held.length`);
  ada.say("one", "assistant", "The newest reply.");
  await page.eval(`dispatchEvent(new CustomEvent("crew-live", { detail: { profile: "default", session: "one", saved: true } })), dispatchEvent(new Event("focus")), 1`);
  await page.waitFor(`window.__held.length > ${older}`, "a later read");
  await page.eval(`window.__free = true, window.__held.slice(${older}).forEach((go) => go()), 1`);
  await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("The newest reply.")`, "what the later read says");
  await page.eval(`window.__held.slice(0, ${older}).forEach((go) => go()), 1`);
  await quiet(300);
  assert.ok(await says(page, "The newest reply."), "still there");
  assert.deepEqual(page.errors, []);
});

test("a chat that's gone, or not theirs any more, leaves the screen when it's read again", { skip: SKIP, timeout: 60_000 }, async () => {
  for (const status of [403, 404]) {
    const page = await open(true);
    await page.click(row("Chat two"));
    await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("Answer two.")`, "the chat");
    await page.eval(`(() => { const net = window.fetch.bind(window); window.fetch = (...a) => String(a[0]).includes("/sessions/two/messages") ? Promise.resolve(new Response('{"error":"Not here."}', { status: ${status}, headers: { "content-type": "application/json" } })) : net(...a); return 1; })()`);
    await page.eval(`dispatchEvent(new CustomEvent("crew-live", { detail: { profile: "default", session: "two" } })), dispatchEvent(new Event("focus")), 1`);
    await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("Couldn't load this chat")`, "the words");
    assert.ok(!(await says(page, "Answer two.")), `${status}: nothing of it stays`);
    await page.close();
  }
});

test("the sign-in ends, in another tab or on the server: nothing of the OS stays on screen, and typed words are kept", { skip: SKIP, timeout: 60_000 }, async () => {
  const BARE = `[...document.body.children].every((e) => e.classList.contains("signed-out") || getComputedStyle(e).display === "none")`;
  for (const how of ["another tab", "the server"]) {
    const page = await open(true);
    await page.click(row("Chat one"));
    await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("Answer one.")`, "the chat");
    await page.fill(`document.querySelector(".composer textarea")`, "half a thought", "the message box");
    // (what's on screen the moment the page is covered, kept for after it has gone)
    await page.eval(`new MutationObserver(() => sessionStorage.setItem("bare", String(${BARE}))).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] }), 1`);
    if (how === "another tab") {
      const other = await chrome!.newPage({ width: 1000, height: 800 });
      pages.push(other);
      await other.goto(`${box.base}/os/logout`);
    } else {
      await page.cookie({ name: "bwos", value: "nobody", url: box.base });
      await page.eval(`void fetch("/os/api/comms/marks"), 1`);
    }
    await page.waitFor(`location.pathname === "/os/login" && document.readyState === "complete"`, `${how}: the sign-in`);
    assert.equal(await page.eval(`sessionStorage.getItem("bare")`), "true", `${how}: nothing of the OS on screen from the first moment`);
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.goto(`${box.base}/?crew=chat&profile=default`);
    await page.waitFor(row("Chat one"), "the chat list", 20_000);
    await page.click(row("Chat one"));
    await page.waitFor(`document.querySelector(".composer textarea")?.value === "half a thought"`, `${how}: what was typed`);
    await page.close();
  }
});

test("coming back to a chat shows it at once, never under another's title", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(true);
  await page.click(row("Chat one"));
  await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("Answer one.")`, "the first chat");
  await page.click(row("Chat two"));
  await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("Answer two.")`, "the second");
  assert.ok(!(await says(page, "Answer one.")));
  ada.say("one", "assistant", "Written meanwhile.");
  slow = 2500;
  await quiet(200);
  await page.click(row("Chat one"));
  await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("Answer one.")`, "what was there last time", 800);
  assert.ok(!(await says(page, "Answer two.")) && !(await says(page, "Written meanwhile.")));
  await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("Written meanwhile.")`, "and what's new", 8000);
  assert.deepEqual(page.errors, []);
});

test("a phone on a slow line: an agent pressed before the OS said who can chat still opens their chats", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await chrome!.newPage({ width: 700, height: 900 });
  pages.push(page);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(SPARE);
  const agent = `[...document.querySelectorAll(".side button.row")].find((b) => b.textContent.includes("Ada"))`;
  await page.goto(`${box.base}/?view=agents`);
  const list = `document.querySelector('.titlebar [title^="Show side panel"]')`; // (on a phone the list is behind its button)
  await page.waitFor(list, "the side panel's button", 20_000);
  await page.click(list);
  await page.waitFor(agent, "Crew's agents", 20_000);
  await page.eval("localStorage.clear(), 1"); // (their chats folded away, whatever an earlier test left open)
  await page.link({ ms: 700, mbps: 5 });
  await page.goto(`${box.base}/?view=agents`);
  await page.eval(`new Promise((done) => { const look = () => { const b = ${agent}; if (!b?.getClientRects().length) ${list}?.click(); if (b?.getClientRects().length) { b.click(); done(1); } else requestAnimationFrame(look); }; look(); })`, 30_000);
  await page.waitFor(row("Chat four"), "the agent's chats, not their details", 15_000);
});
