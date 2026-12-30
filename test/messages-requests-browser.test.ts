// Asking for a key or password on the screen (src/views/messages.tsx, components/KeyGuard.tsx), in a real browser on two
// throwaway OSes: Robin asks, Sam gets the card and sends it privately, Robin sees it came and is offered Save to password
// manager; and a key typed into Sam's message box is stopped, then moved into a locked note, before anything is sent,
// saved in the tab or kept. A computer and a phone width. All names and values are made up. Pictures go to BWOS_SHOTS
// when it's set.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stop, TOKEN } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { person, side, thread, until, yesTo, type Side } from "./messages-kit.ts";

const REPO = join(import.meta.dirname, ".."), found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS && process.env.BWOS_SHOTS !== "off" ? process.env.BWOS_SHOTS : "";
const KEY = "ghp_" + "aB3dE6gH9".repeat(4); // made up
let dist = "", hook = "", chrome: Browser | null = null, robin: Side, sam: Side, link = "";
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  mkdirSync(join(REPO, ".artifacts"), { recursive: true });
  hook = mkdtempSync(join(REPO, ".artifacts", "note-filer-"));
  writeFileSync(join(hook, "filer.mjs"), `#!${process.execPath}\nprocess.stdin.resume().on("end", () => process.stdout.write("saved\\n"));\n`, { mode: 0o700 });
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  cpSync(join(REPO, "public", "bots"), join(dist, "bots"), { recursive: true });
  chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  [robin, sam] = await Promise.all([side("Robin", { BWOS_DIST: dist, BWOS_USERS: "" }, (c) => { c.secrets = { filer: join(hook, "filer.mjs") }; }), side("Sam", { BWOS_DIST: dist, BWOS_USERS: "" })]);
  const inv = await robin.api.post("/os/api/messages/invites", { url: robin.box.base });
  link = (await sam.api.post("/os/api/messages/join", { code: inv.data.code, local: yesTo(inv.data.code) })).data.person.id;
  await robin.api.post(`/os/api/messages/people/${link}/accept`);
  await until(() => person(sam, link), (p) => p?.state === "active", "linked");
  await Promise.all([robin, sam].map((s) => s.api.post(`/os/api/messages/people/${link}/check`, { match: true })));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  for (const s of [robin, sam]) if (s) { await stop(s.srv).catch(() => {}); rmSync(s.box.dir, { recursive: true, force: true }); }
  for (const d of [dist, hook]) if (d) rmSync(d, { recursive: true, force: true });
});
const btn = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(words)} && b.offsetParent !== null)`;
const seen = async (page: Page, words: string) => { await page.front(); await page.waitFor(`document.body.innerText.toLowerCase().includes(${JSON.stringify(words.toLowerCase())})`, `“${words}” on screen`, 15_000); };
/** What the composer's + offers (a picture or file, a locked note, the two asks): open it, then press one. */
const plus = async (page: Page, label: string) => {
  await page.click('document.querySelector(".msg-plus")', "the composer's +");
  await page.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => (i.querySelector(".ctx-two > span") ?? i).textContent.trim() === ${JSON.stringify(label)})`, label);
};
const BOX = `document.querySelector(".msg-composer textarea")`;
let nn = 0;
async function shoot(name: string, ...pages: Page[]) {
  nn++;
  for (const p of pages) {
    await p.front(); await p.settle();
    const wide = await p.eval<string[]>(`[...document.querySelectorAll(".msg-page, .msg-view, .msg-scroll, .msg-composer, .msg-pane, .key-guard, .msg-ask, .msg-locked")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className + " " + e.scrollWidth + ">" + e.clientWidth)`);
    assert.deepEqual(wide, [], `${name}: nothing wider than its place`);
    if (!SHOTS) continue;
    for (const theme of ["dark", "light"]) {
      await p.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"], .nb-float button[aria-label="Dismiss"], .nb-strip button[aria-label^="Dismiss"]').forEach((b) => b.click()); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      await p.settle(); await new Promise((r) => setTimeout(r, 250)); await p.shot(); await p.settle();
      writeFileSync(join(SHOTS, `${String(nn).padStart(2, "0")}-${name}-${await p.eval<number>("innerWidth")}-${theme}.png`), await p.shot());
    }
    await p.eval(`document.documentElement.dataset.theme = "dark"`);
  }
}
async function open(s: Side, w: number, h: number) {
  const page = await chrome!.newPage({ width: w, height: h }, { scale: SHOTS ? 2 : 1, mobile: w < 600 });
  await page.cookie({ name: "bwos", value: TOKEN, url: s.box.base });
  await page.goto(`${s.box.base}/?view=messages&person=${link}`);
  await page.waitFor(BOX, "the thread's box", 20_000);
  return page;
}
const kept = (p: Page) => p.eval<string>(`JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])`);

test("asked on one OS, sent privately on the other, and offered to the password manager", { skip: SKIP, timeout: 180_000 }, async () => {
  const pages = await Promise.all([open(robin, 1280, 860), open(robin, 390, 844), open(sam, 1280, 860), open(sam, 390, 844)]);
  const [rd, rp, sd, sp] = pages;
  for (const p of [rd, rp]) {
    await p.front();
    await plus(p, "Ask for a Key");
    await p.fill(`document.querySelector('.msg-form input[placeholder^="e.g. Square"]')`, "Square API key", "what's needed");
    await p.fill(`document.querySelector('.msg-form textarea')`, "To turn on card payments on your website. It's in Square under Developer, then Credentials.", "why");
  }
  await shoot("ask-form", rd, rp);
  await rp.front(); await rp.click(`document.querySelector('[aria-label="Close the request"]')`, "close on the phone");
  await rd.front(); await rd.click(btn("Ask Sam"), "Ask Sam");
  for (const p of [rd, rp]) await seen(p, "Waiting. It comes back in a locked note.");
  for (const p of [sd, sp]) await seen(p, "Robin is asking for a key or password");
  await shoot("asked", rd, rp, sd, sp);
  for (const p of [sd, sp]) {
    await p.front();
    await p.click(btn("Send it privately"), "Send it privately");
    await p.waitFor(`document.querySelector(".msg-secret")`, "the private form");
    assert.equal(await p.eval(`document.querySelector('.msg-form input').value`), "Square API key", "what it's for is filled in");
    await p.fill(`document.querySelector(".msg-secret")`, "made-up-square-value", "the secret");
  }
  await shoot("private-reply", sd, sp);
  await sp.front(); await sp.click(`document.querySelector('[aria-label="Close the locked note"]')`, "close on the phone");
  await sd.front(); await sd.click(btn("Send", `document.querySelector(".msg-form")`), "Send");
  for (const p of [sd, sp]) await seen(p, "You sent it in a locked note");
  for (const p of [rd, rp]) { await seen(p, "Sam sent what you asked for"); await seen(p, "Sam sent it in a locked note"); }
  await shoot("came-back", rd, rp, sd);
  for (const p of [rd, rp]) { await p.front(); await p.click(btn("Save to password manager"), "Save to password manager"); await p.waitFor(`document.querySelector('input[aria-label="Save it as"]')?.value === "Square API key"`, "the name, filled in"); }
  await shoot("save", rd, rp);
  if (process.platform === "linux") { // (the hook runs on Linux only)
    await rd.front(); await rd.click(btn("Save"), "Save");
    for (const p of [rd, rp]) await seen(p, "Saved in the password manager as Square API key");
    await shoot("saved", rd, rp);
  }
  for (const p of pages) { assert.ok(!(await kept(p)).includes("made-up-square-value")); assert.deepEqual(p.errors, []); await p.close(); }
});

test("a key typed into the message box is stopped, moved into a locked note, and never kept or sent as text", { skip: SKIP, timeout: 120_000 }, async () => {
  const [d, p] = await Promise.all([open(sam, 1280, 860), open(sam, 390, 844)]);
  const before = (await thread(sam, link)).items.length;
  for (const page of [d, p]) {
    await page.front();
    await page.fill(BOX, `here's the token ${KEY} ok?`, "the message box");
    await page.settle();
    assert.ok(!(await kept(page)).includes(KEY), "not in the tab's saved draft while it's typed");
    await page.press("Enter");
    await seen(page, "That looks like a GitHub token. Chat keeps what you send, so it wasn't sent.");
  }
  await shoot("key-stopped", d, p);
  for (const page of [d, p]) {
    await page.front();
    await page.click(btn("Send as a locked note"), "Send as a locked note");
    await page.waitFor(`document.querySelector(".msg-secret")?.value === ${JSON.stringify(KEY)}`, "the key in the private box");
    assert.ok(!(await kept(page)).includes(KEY));
    await page.click(`document.querySelector('[aria-label="Close the locked note"]')`, "close");
    await page.waitFor(BOX, "the box again");
    assert.ok(!(await page.eval<string>(`${BOX}.value`)).includes(KEY), "the key left the message box");
    await page.fill(BOX, KEY, "the message box");
    await page.press("Enter");
    await seen(page, "it wasn't sent");
    await page.click(btn("Cancel"), "Cancel");
    assert.equal(await page.eval(`${BOX}.value`), KEY, "Cancel keeps the words");
  }
  assert.equal((await thread(sam, link)).items.length, before, "nothing was sent");
  assert.ok(![...d.sent, ...p.sent].some((r) => r.includes(KEY)), "no request held it");
  await d.front(); await d.press("Enter"); await seen(d, "it wasn't sent");
  await d.fill(BOX, "just words", "the message box");
  assert.equal(await d.eval(`!!document.querySelector(".key-guard")`), false, "other words: the bar goes");
  await d.press("Enter");
  await until(async () => (await thread(sam, link)).items.length, (n) => n === before + 1, "ordinary words go");
  await p.front(); await p.press("Enter"); await seen(p, "it wasn't sent");
  await p.click(btn("Send anyway"), "Send anyway");
  await until(async () => (await thread(sam, link)).items.length, (n) => n === before + 2, "Send anyway sends it");
  for (const page of [d, p]) { assert.deepEqual(page.errors, []); await page.close(); }
});

test("the forms stop a key too, and a send still on its way never saves the key typed after it", { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await open(sam, 1280, 860);
  const before = (await thread(sam, link)).items.length;
  const clean = async (how: string) => { assert.ok(!p.sent.some((r) => r.includes(KEY)), `${how}: no request held it`); assert.ok(!(await kept(p)).includes(KEY), `${how}: not in the tab`); };
  const stopped = async (how: string) => {
    await p.waitFor(`[...document.querySelectorAll(".toast")].some((t) => t.textContent.includes("press Send again to send it anyway"))`, `${how}: why`, 10_000);
    await clean(how);
    await p.waitFor(`!document.querySelector(".toast")`, "the notice to go", 15_000);
  };
  await plus(p, "Ask for an OK");
  await p.fill(`document.querySelector('.msg-form input[placeholder^="e.g. OK to order"]')`, `Is ${KEY} right?`, "the question");
  await p.click(btn("Ask Robin"), "Ask Robin");
  await stopped("a question");
  await p.click(`document.querySelector('[aria-label="Close the question"]')`, "close");
  await plus(p, "Photo or File");
  await p.eval(`(() => { const s = document.querySelector('[aria-label="Type of item"]'); s.value = "plugin"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await p.fill(`document.querySelector('[aria-label="Plugin name"]')`, "Made up", "its name");
  await p.fill(`document.querySelector('[aria-label="Plugin link"]')`, "https://plugin.example/", "its link");
  await p.fill(`document.querySelector('[aria-label="Optional note"]')`, `log in with ${KEY}`, "the note");
  await p.click(btn("Send", `document.querySelector(".msg-form")`), "Send");
  await stopped("a share's note");
  await p.click(`document.querySelector('[aria-label="Close sharing"]')`, "close");
  await p.waitFor(BOX, "the message box");
  assert.equal((await thread(sam, link)).items.length, before, "nothing was sent");
  // a slow answer: the key typed while the first message was on its way is never written to the tab when it lands
  await p.eval(`(() => { const real = window.fetch; window.fetch = async (...a) => { const r = await real(...a); if (String(a[0]?.url ?? a[0]).includes("/text-once")) await new Promise((ok) => setTimeout(ok, 1500)); return r; }; })()`);
  await p.fill(BOX, "first words", "the message box");
  await p.press("Enter");
  await p.fill(BOX, KEY, "the message box");
  await until(async () => (await thread(sam, link)).items.length, (n) => n === before + 1, "the first to go");
  await p.waitFor(`!JSON.stringify(Object.entries(sessionStorage)).includes("first words")`, "its send to settle", 10_000);
  await clean("a send that landed after");
  assert.equal(await p.eval(`${BOX}.value`), KEY, "and what was typed stays in the box");
  assert.deepEqual(p.errors, []);
  await p.close();
});
