// Reactions on the screen (src/views/message-reactions.tsx): the button, the six, the grid, the mark on the message, on
// two disposable OSes' own pages. Made-up people and words only, no service outside loopback.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { stop, TOKEN } from "./helpers.ts";
import { call, item, linkedTo, person, side, standIn, until, yesJoin, type Side } from "./messages-kit.ts";

const found = findChrome(), skip = "bin" in found ? undefined : found.why;
if (skip && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(skip);
const shots = process.env.BWOS_REACT_SHOTS, root = "/os/api/messages";
let dist = "", chrome: Browser, a: Side, b: Side, link = "";

before(async () => {
  if (!("bin" in found)) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-react-ui-"));
  const { build } = await import("vite");
  await build({ root: join(import.meta.dirname, ".."), logLevel: "error", build: { outDir: dist, copyPublicDir: false } });
  chrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  const env = { BWOS_DIST: dist, BWOS_USERS: "" };
  [a, b] = await Promise.all([side("Juniper", env), side("Cedar", env)]);
  const invite = await a.api.post(root + "/invites", { url: a.box.base });
  link = (await b.api.post(root + "/join", yesJoin(invite.data.code))).data.person.id;
  await a.api.post(`${root}/people/${link}/accept`);
  for (const os of [a, b]) await until(() => person(os, link), (p) => !!p?.reacts, "both take reactions");
});
after(async () => {
  await chrome?.close();
  for (const os of [a, b]) if (os) { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); }
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const el = (s: string) => `document.querySelector(${JSON.stringify(s)})`;
const row = (id: string) => `.msg-item[data-message-row="${id}"]`;
const put = (os: Side, id: string, emoji: string | null) => os.api.put(`${root}/people/${link}/items/${id}/reaction`, { emoji });
const reactions = (os: Side, id: string, want: object | undefined) => until(() => item(os, link, id), (i) => JSON.stringify(i?.reactions) === JSON.stringify(want), JSON.stringify(want));
async function say(os: Side, text: string) {
  const id = (await os.api.post(`${root}/people/${link}/text`, { text })).data.item.id as string;
  await until(() => item(os === a ? b : a, link, id), Boolean, "delivered");
  return id;
}
async function open(t: TestContext, os: Side, id = link, size = { width: 1280, height: 800 }, touch = false) {
  const page = await chrome.newPage(size, touch ? { mobile: true } : {});
  t.after(async () => { await page.close(); assert.deepEqual(page.errors, []); });
  await page.cookie({ name: "bwos", value: TOKEN, url: os.box.base });
  await page.init('addEventListener("notify-hello", () => window.connected = true); try { localStorage.removeItem("bwos.layout.v1"); } catch {}');
  if (touch) await page.touchOnly();
  await page.goto(`${os.box.base}/?view=messages&person=${id}`);
  await page.waitFor("window.connected && " + el(".msg-log > .msg-item"), "the chat", 20_000);
  await page.eval(`document.querySelectorAll('.nb-strip button[aria-label^="Dismiss"], .nb-float button[aria-label="Dismiss"]').forEach(b => b.click())`);
  await page.settle();
  return page;
}
async function look(page: Page, name: string) {
  assert.ok(await page.eval(`[...document.querySelectorAll(".msg-view,.msg-scroll,.mr-pop")].every(x => x.scrollWidth <= x.clientWidth + 1)`), name + ": nothing runs off the side");
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  for (const theme of ["light", "dark"]) {
    await page.eval(`document.documentElement.dataset.theme = "${theme}"`);
    await page.settle();
    writeFileSync(join(shots, `${name}-${theme}.png`), await page.shot());
  }
}
const inWindow = (s: string) => `(() => { const b = ${el(s)}.getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; })()`;
/** the mark is on its own bubble's corner, and covers no other message's words */
const clear = `[...document.querySelectorAll(".mr-badge")].every(m => { const b = m.getBoundingClientRect(), own = m.closest(".msg-item"); const c = own.querySelector(".msg-content").getBoundingClientRect();
  return b.bottom > c.top && b.top < c.top && b.left < c.right && b.right > c.left && b.right < c.right + 40 && b.left > c.left - 40 && [...document.querySelectorAll(".msg-item")].every(o => { if (o === own) return true; const r = o.querySelector(".msg-content")?.getBoundingClientRect(); return !r || r.bottom <= b.top + 1 || r.top >= b.bottom - 1; }); })`;

test("with a mouse: the six, the grid, changing it and taking it off, seen on the other side", { skip }, async (t) => {
  const theirs = await say(b, "We need emojis on messages"), ours = await say(a, "Bet, adding them today"), short = await say(a, "Ok");
  const page = await open(t, a), other = await open(t, b);
  await page.front();
  const btn = `${row(theirs)} .msg-acts button[aria-label="React"]`;
  await page.waitFor(el(btn), "the button");
  await page.hover(el(row(theirs) + " .msg-content"));
  await page.mouse(el(btn), "React");
  await page.waitFor(el(".mr-pop"), "the six");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".mr-quick .mr-pick")].map(x => x.textContent)`), ["❤️", "👍", "👎", "😂", "‼️", "❓"]);
  assert.ok(await page.eval(inWindow(".mr-pop")));
  await look(page, "six");
  await page.mouse(`${el(".mr-pop")}.querySelector('[aria-label="Thumbs up"]') ?? [...document.querySelectorAll(".mr-pick")][1]`, "thumbs up");
  await page.waitFor(`!${el(".mr-pop")} && ${el(row(theirs) + " .mr-badge")}?.textContent === "👍"`, "on the message, here");
  await reactions(b, theirs, { theirs: "👍" });
  await other.front();
  await other.waitFor(`${el(row(theirs) + " .mr-badge")}?.textContent === "👍"`, "on the message, there", 20_000);
  // the mark opens the same choices; the grid has more; a pick out of it joins the row, marked
  await page.front();
  await page.mouse(el(row(theirs) + " .mr-badge"), "the mark");
  await page.waitFor(el('.mr-pop [aria-pressed="true"]'), "own one marked");
  await page.click(el('.mr-pop [aria-label="More emojis"]'));
  await page.waitFor(el(".mr-more .mr-pick"), "the grid");
  assert.ok(await page.eval(inWindow(".mr-pop")));
  await look(page, "grid");
  await page.click(`[...document.querySelectorAll(".mr-more .mr-pick")].find(x => x.textContent === "🔥")`, "fire");
  await reactions(b, theirs, { theirs: "🔥" });
  await put(b, theirs, "😂"); await put(b, ours, "❤️"); await put(b, short, "‼️"); await put(a, short, "👍");
  await page.waitFor(`document.querySelectorAll(".mr-badge").length === 3 && ${el(row(short) + " .mr-badge")}.children.length === 2`, "theirs show here", 20_000);
  await page.settle();
  assert.ok(await page.eval(clear), "each mark on its own bubble");
  await look(page, "marks");
  // the same one again takes it off; the keyboard does it too
  await page.eval(el(row(theirs) + " .mr-badge") + ".focus()");
  await page.press("Enter");
  await page.waitFor(el('.mr-quick .mr-pick[aria-pressed="true"]'), "own one in the row");
  assert.equal(await page.eval(el('.mr-quick .mr-pick[aria-pressed="true"]') + ".textContent"), "🔥");
  await page.press("Escape");
  await page.waitFor(`!${el(".mr-pop")}`, "Escape closes it");
  await page.press("Enter");
  await page.waitFor(el(".mr-pop"), "open again");
  await page.click(el('.mr-quick .mr-pick[aria-pressed="true"]'));
  await reactions(b, theirs, { mine: "😂" });
  await page.waitFor(`${el(row(theirs) + " .mr-badge")}?.textContent === "😂"`, "only theirs is left");
});

test("with a finger: hold the message, React, and the choices come up from the bottom", { skip }, async (t) => {
  const msg = await say(b, "On my way");
  const page = await open(t, a, link, { width: 390, height: 844 }, true);
  await page.front();
  await page.longPress(el(row(msg) + " .msg-content"));
  await page.waitFor(el(row(msg) + "[data-held]"), "held");
  await page.tap(el(row(msg) + ' .msg-acts button[aria-label="React"]'));
  await page.waitFor(el(".mr-pop.sheet"), "the sheet");
  assert.ok(await page.eval(`[...document.querySelectorAll(".mr-quick button")].every(x => { const b = x.getBoundingClientRect(); return b.width >= 44 && b.height >= 44 && b.left >= 0 && b.right <= innerWidth; })`), "a finger's room each");
  await look(page, "phone-six");
  await page.tap(el('.mr-pop [aria-label="More emojis"]'));
  await page.waitFor(el(".mr-more"), "the grid");
  await look(page, "phone-grid");
  await page.tap(`[...document.querySelectorAll(".mr-quick .mr-pick")][3]`);
  await reactions(b, msg, { theirs: "😂" });
  await page.waitFor(el(row(msg) + " .mr-badge"), "on the message");
  await page.settle();
  assert.ok(await page.eval(clear));
  await look(page, "phone-marks");
  await page.tapAt(195, 620);
  await page.waitFor(`!${el("[data-held]")}`, "let go by the next tap outside");
});

test("changed on the owner's phone before this page heard back: the page shows what it is now", { skip }, async (t) => {
  const msg = await say(b, "Which one?"), page = await open(t, a);
  await page.front();
  await page.eval(`(() => { const real = window.fetch; window.fetch = async (u, o) => { const r = await real(u, o); if (String(u).includes("/reaction")) await real(u, { ...o, body: JSON.stringify({ emoji: "❤️" }) }); return r; }; })()`);
  await page.click(el(row(msg) + ' .msg-acts button[aria-label="React"]'));
  await page.click(`[...document.querySelectorAll(".mr-quick .mr-pick")][1]`);
  await page.waitFor(`${el(row(msg) + " .mr-badge")}?.textContent === "❤️"`, "the newest");
});

test("one that doesn't go through is put back, and an OS that doesn't take them offers nothing", { skip }, async (t) => {
  const msg = await say(b, "Try this one"), page = await open(t, a);
  await page.front();
  await page.eval(`(() => { const real = window.fetch; window.fetch = (u, o) => String(u).includes("/reaction") ? Promise.resolve(new Response(JSON.stringify({ error: "Juniper is busy." }), { status: 503, headers: { "content-type": "application/json" } })) : real(u, o); })()`);
  await page.click(el(row(msg) + ' .msg-acts button[aria-label="React"]'));
  await page.click(`[...document.querySelectorAll(".mr-quick .mr-pick")][0]`);
  await page.waitFor(`/Juniper is busy|Couldn.t add that/.test(document.body.innerText) && !${el(row(msg) + " .mr-badge")}`, "put back, and said");
  const peer = standIn("Finch"), old = await linkedTo(a, peer);
  await call(a.box.base, "/inbox", { link: old.link, sign: peer.sign }, { undo: 1, albums: 1 });
  await a.api.post(`${root}/people/${old.link}/text`, { text: "Hello" });
  const quiet = await open(t, a, old.link);
  await quiet.waitFor(el(".msg-acts"), "its message");
  assert.equal(await quiet.eval(`document.querySelectorAll('button[aria-label="React"], .mr-badge').length`), 0);
});
