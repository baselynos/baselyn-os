import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { createRelay } from "../server/message-relay.ts";
import { stop, TOKEN } from "./helpers.ts";
import { findChrome, launch, type Page } from "./cdp.ts";
import { listen, person, side, sleep, standIn, until } from "./messages-kit.ts";

const found = findChrome();
const skip = "bin" in found ? undefined : found.why;
if (skip && process.env.BWOS_REQUIRE_CHROME === "1") throw Error(skip);
const shots = process.env.BWOS_SHOTS;
const btn = (text: string) => `[...document.querySelectorAll('button,.ctx-item')].find(b => b.offsetParent && b.textContent.trim() === ${JSON.stringify(text)})`;
async function check(page: Page, label: string, overflow: string[]) {
  await page.settle();
  const wide = await page.eval<string[]>(`[...document.querySelectorAll("dialog[open], .modal-body, .msg-view, .msg-scroll, .msg-stack, .msg-match")]
    .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.className + " " + e.scrollWidth + " > " + e.clientWidth)`);
  for (const entry of wide) overflow.push(label + " " + entry);
  if (!shots || shots === "off") return;
  mkdirSync(shots, { recursive: true });
  for (const theme of ["light", "dark"]) {
    await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"], .nb-float button[aria-label="Dismiss"], .nb-strip button[aria-label^="Dismiss"]').forEach(b => b.click()); document.documentElement.dataset.theme = "${theme}"`);
    await page.settle(); await sleep(240);
    writeFileSync(join(shots, `${label}-${await page.eval("innerWidth")}-${theme}.png`), await page.shot());
  }
}

test("safety actions in search, a request, a chat and Message Privacy at both widths", { skip, timeout: 240_000 }, async t => {
  const root = join(import.meta.dirname, ".."), dist = mkdtempSync(join(tmpdir(), "safety-dist-"));
  t.after(() => rmSync(dist, { force: true, recursive: true }));
  const { build } = await import("vite");
  await build({ root, configFile: join(root, "vite.config.ts"), logLevel: "error", build: { outDir: dist, copyPublicDir: false } });
  const chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  t.after(() => chrome.close());
  const relay = createRelay(":memory:");
  const env = { BWOS_MESSAGES_RELAY: "http://127.0.0.1:" + await listen(relay), BWOS_DIST: dist, BWOS_MESSAGES_POLL_MS: "500", BWOS_USERS: "" };
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  const a = await side("Robin",env);
  t.after(() => stop(a.srv));
  const b = await side("Sky Morgan",env);
  t.after(() => stop(b.srv));
  const base = "/os/api/messages";
  for (const [os, handle] of [[a,"robin"],[b,"skymorgan"]] as const)
    assert.equal((await os.api.put(base + "/network", { handle, mode: "public", presence: false, lastSeen: false })).status,200);
  const peer = (await b.api.post(base + "/search", { query: "robin" })).data.people[0];
  const id = (await b.api.post(base + "/connect",peer)).data.id;
  const path = base + "/people/" + id;
  await until(() => person(a,id), p => p?.state === "asked", "request");
  const pages: Page[] = [];
  const overflow: string[] = [];
  for (const [width,height] of [[1280,900],[390,844]]) {
    const page = await chrome.newPage({ width, height }, { mobile: width < 600 });
    if (width < 600) await page.touchOnly();
    pages.push(page);
    await page.cookie({ name: "bwos", value: TOKEN, url: a.box.base });
    await page.goto(a.box.base + "/?view=messages&person=" + id);
    await page.waitFor(btn("Report"),"request report");
    await check(page,"request",overflow);
    await page.click(btn("Block"));
    await page.waitFor("document.querySelector('dialog.msg-safety')","block confirmation");
    await check(page,"block",overflow);
    await page.press("Escape");
    await page.waitFor("!document.querySelector('dialog.msg-safety')","cancel");
  }
  await a.api.post(path + "/accept");
  await until(() => person(b,id), p => p?.state === "active", "accepted");
  for (const text of ["Do you have a minute?", "Click the link to claim your prize.", "Free porn here"]) await b.api.post(path + "/text", { text });
  await a.api.post(path + "/text", { text: "Please stop sending these." });
  await a.api.post(base + "/network/block", { identity: standIn("Alex").sign.pub, name: "Alex Reed", handle: "alexreed" });
  const { default: sharp } = await import("sharp");
  const sample = await sharp({ create: { width: 32, height: 32, channels: 3, background: "teal" } }).png().toBuffer();
  const photo = await b.api.post(path + "/upload", { offset: 0, size: sample.length, data: sample.toString("base64"), mime: "image/png", name: "sample.png" });
  assert.equal(photo.status, 200);
  for (const page of pages) {
    await page.front();
    await page.waitFor("document.querySelectorAll('.msg-covered').length === 2","covered words and picture",20000);
    assert.equal(await page.eval("document.body.innerText.includes('Free porn')"),false);
    await check(page,"covered",overflow);
    await page.click('document.querySelector(\'.msg-tools [aria-label^="More for"]\')');
    await page.click(btn("Report"));
    await page.waitFor("document.querySelector('.msg-safety select')","report form");
    assert.equal(await page.eval("document.querySelectorAll('.msg-evidence input').length"),3);
    assert.equal(await page.eval("document.querySelector('.msg-safety [role=switch]').getAttribute('aria-checked')"),"true");
    await page.eval(`(() => { const el=document.querySelector('.msg-safety select'); el.value="spam"; el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await page.click("document.querySelectorAll('.msg-evidence input')[1]");
    await page.fill("document.querySelector('.msg-safety textarea')","They keep sending prize offers.");
    await check(page,"report",overflow);
    await page.goto(a.box.base + "/?view=messages&person=new");
    await page.fill("document.querySelector('.msg-search input')","sky");
    await page.click(btn("Search"));
    await page.click('document.querySelector(\'.msg-match [aria-label^="More for"]\')');
    await page.waitFor(btn("Report"),"search report");
    await check(page,"search",overflow);
    await page.press("Escape");
    await page.click('document.querySelector(".msg-add .msg-privacy-row")');
    await page.waitFor(btn("Blocked People"),"safety settings");
    await page.eval('document.querySelector(".msg-privacy .modal-body").scrollTop=10000');
    await check(page,"settings",overflow);
    await page.click(btn("Blocked People"));
    await page.waitFor(btn("Unblock"),"blocked list");
    await check(page,"blocked",overflow);
    await page.press("Escape");
    await page.click(btn("Delete My Messages Account"));
    await page.waitFor(btn("Delete account"),"delete confirmation");
    assert.ok(await page.eval(btn("Delete account") + ".disabled"));
    await page.fill("document.querySelector('dialog dialog input')","robin");
    await page.waitFor("!" + btn("Delete account") + ".disabled","username confirmed");
    await check(page,"delete",overflow);
    if (page === pages.at(-1)) {
      await page.click(btn("Delete account"));
      await page.waitFor("!document.querySelector('dialog[open]')","account deletion");
      await until(async () => (await a.api.get(base)).data.network, n => !n.handle && !n.deletePending, "deletion confirmed");
    }
    await page.close();
  }
  assert.deepEqual(overflow, []);
});
