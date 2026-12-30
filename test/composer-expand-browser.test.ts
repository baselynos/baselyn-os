// OS chat composer auto-grow, expand/collapse toggle, and inline file/image name references.
// Runs in real headless Chrome against a throwaway OS with a stand-in Hermes.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

let dist = "", chrome: Browser | null = null, hermes: Server, box: Box, srv: ChildProcess;
const t0 = Math.floor(Date.now() / 1000) - 3600;
const BIG_DRAFT = Array.from({ length: 34 }, (_, i) =>
  `${i + 1}. Update the phone.example.com block in /etc/caddy/Caddyfile so Twilio <Play> reaches the signed greeting cleanly.`
).join("\n");

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-expand-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  hermes = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    res.writeHead(200, { "content-type": "application/json" });
    if (/\/messages$/.test(url.pathname)) {
      return res.end(JSON.stringify({
        data: [
          { id: 1, role: "user", content: "Check the Caddyfile layout for the phone route.", timestamp: t0 },
          { id: 2, role: "assistant", content: "Ready whenever you want to paste the exact Caddyfile rules.", timestamp: t0 + 5 },
        ],
      }));
    }
    if (url.pathname === "/api/sessions") {
      return res.end(JSON.stringify({ data: [{ id: "caddy-chat", title: "Caddyfile update", source: "api_server", started_at: t0, last_activity_at: t0 + 10 }] }));
    }
    res.end("{}");
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  const home = join(box.dir, "home");
  mkdirSync(join(home, ".hermes"), { recursive: true });
  // Jot reminders to a stand-in Discord (test/fixtures/fake-hermes.mjs): the notice that comes in on the phone case
  const remindHome = join(box.dir, "fake-hermes-home");
  mkdirSync(remindHome, { recursive: true });
  configure(box, (c) => {
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] };
    c.jot = { remind: { via: "hermes", hermes: join(REPO, "test", "fixtures", "fake-hermes.mjs"), hermesHome: remindHome, to: "discord", everySeconds: 1, retrySeconds: 1, maxAttempts: 3 } };
  });
  srv = await start(box, {
    BWOS_DIST: dist, HOME: home, HERMES_HOME: join(home, ".hermes"), BWOS_HERMES_HOME: join(home, ".hermes"),
    HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24),
  });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  hermes?.closeAllConnections?.();
  hermes?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const opened = new Set<Page>();
afterEach(async () => {
  for (const p of opened) await p.close().catch(() => {});
  opened.clear();
});

async function openChat(size: { width: number; height: number }, mobile = false) {
  const page = await chrome!.newPage(size, { mobile });
  if (mobile) await page.touchOnly();
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  opened.add(page);
  await page.goto(`${box.base}/?crew=chat&profile=default&session=caddy-chat`);
  await page.waitFor(`document.querySelector(".crew-composer textarea")`, "the chat textarea", 20_000);
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
  await page.settle();
  return page;
}

async function setTextareaValue(page: Page, value: string, cursor?: number) {
  await page.eval(`(() => {
    const el = document.querySelector(".crew-composer textarea");
    const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    desc.set.call(el, ${JSON.stringify(value)});
    el.focus();
    const pos = ${cursor === undefined ? "el.value.length" : String(cursor)};
    el.setSelectionRange(pos, pos);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("select", { bubbles: true }));
  })()`);
  await page.settle();
}

test("desktop: big message auto-grows well past 180px and Expand toggle opens full-pane view", { skip: SKIP }, async () => {
  const page = await openChat({ width: 1440, height: 900 });
  await setTextareaValue(page, BIG_DRAFT);
  await page.waitFor(`document.querySelector(".composer-expand-btn")`, "expand toggle button", 5000);

  const grown = await page.eval<{ h: number; label: string }>(`(() => {
    const ta = document.querySelector(".crew-composer textarea");
    const btn = document.querySelector(".composer-expand-btn");
    return { h: Math.round(ta.getBoundingClientRect().height), label: btn?.getAttribute("aria-label") ?? "" };
  })()`);
  assert.ok(grown.h >= 340, `expected desktop auto-grow well above old 180px cap, got ${grown.h}px`);
  assert.equal(grown.label, "Expand message box");
  if (SHOTS) writeFileSync(join(SHOTS, "os-desktop-autogrow.png"), await page.shot());

  // Click Expand -> full pane height
  await page.eval(`document.querySelector(".composer-expand-btn").click()`);
  await page.settle();
  const full = await page.eval<{ h: number; label: string }>(`(() => {
    const ta = document.querySelector(".crew-composer textarea");
    const btn = document.querySelector(".composer-expand-btn");
    return { h: Math.round(ta.getBoundingClientRect().height), label: btn?.getAttribute("aria-label") ?? "" };
  })()`);
  assert.ok(full.h > grown.h + 120, `expected expanded height (${full.h}) > auto-grow (${grown.h}) + 120`);
  assert.equal(full.label, "Shrink message box");
  if (SHOTS) writeFileSync(join(SHOTS, "os-desktop-expanded.png"), await page.shot());

  // Click Shrink -> back to auto-grow
  await page.eval(`document.querySelector(".composer-expand-btn").click()`);
  await page.settle();
  const back = await page.eval<number>(`Math.round(document.querySelector(".crew-composer textarea").getBoundingClientRect().height)`);
  assert.ok(Math.abs(back - grown.h) <= 4, `expected restored height ~${grown.h}, got ${back}`);
});

test("phone web: big message expands iMessage-style to fill screen and toggle folds/re-expands", { skip: SKIP }, async () => {
  const page = await openChat({ width: 390, height: 844 }, true);
  await setTextareaValue(page, BIG_DRAFT);
  await page.waitFor(`document.querySelector(".composer-expand-btn")`, "phone shrink toggle button", 5000);

  const measure = () => page.eval<{ h: number; label: string; boxTop: number; headBot: number; strip: number }>(`(() => {
    const ta = document.querySelector(".crew-composer textarea");
    const box = document.querySelector(".crew-composer .composer-box");
    const head = document.querySelector(".studio-top");
    const btn = document.querySelector(".composer-expand-btn");
    return {
      h: Math.round(ta.getBoundingClientRect().height),
      label: btn?.getAttribute("aria-label") ?? "",
      boxTop: Math.round(box.getBoundingClientRect().top),
      headBot: Math.round(head.getBoundingClientRect().bottom),
      strip: Math.round(document.querySelector(".nb-strip")?.getBoundingClientRect().height ?? 0),
    };
  })()`);
  const tall = await measure();
  assert.equal(tall.strip, 0, "no notice showing yet");
  assert.ok(tall.h >= 420, `expected phone auto-grow iMessage-style (>=420px), got ${tall.h}px`);
  assert.ok(tall.boxTop >= tall.headBot, `composer box (${tall.boxTop}) must never cover chat header (${tall.headBot})`);
  assert.equal(tall.label, "Shrink message box");
  if (SHOTS) writeFileSync(join(SHOTS, "os-phone-autogrow.png"), await page.shot());

  // A notice arriving while the big draft is open (2026-12-07: a 48px strip that came in after the page loaded left the
  // box 6px over the chat's header, boxTop 179 < headBot 185). The page column shrinks by the strip; the box still clears
  // the header and still fills the screen.
  const r = await client(box).post("/os/api/jot", { kind: "remind", text: "Composer clamp check", dueAt: new Date(Date.now() + 300).toISOString() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await page.waitFor(`document.querySelector(".nb-strip .nb-banner")`, "a notice in the phone's strip", 20_000);
  await page.settle();
  const withStrip = await measure();
  assert.ok(withStrip.strip >= 40, `the notice strip is showing (${withStrip.strip}px)`);
  assert.ok(withStrip.boxTop >= withStrip.headBot, `with a ${withStrip.strip}px notice, composer box (${withStrip.boxTop}) must never cover chat header (${withStrip.headBot})`);
  // still filling the screen: it gave up the strip's height and no more (at 390×844 a 49px strip leaves no room for 420)
  assert.ok(withStrip.h >= tall.h - withStrip.strip - 2, `with a ${withStrip.strip}px notice, the box gave up only the strip's room (${tall.h}px → ${withStrip.h}px)`);
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
  await page.settle();

  // Fold down to peek at the thread above
  await page.eval(`document.querySelector(".composer-expand-btn").click()`);
  await page.settle();
  const compact = await page.eval<{ h: number; label: string }>(`(() => {
    const ta = document.querySelector(".crew-composer textarea");
    const btn = document.querySelector(".composer-expand-btn");
    return { h: Math.round(ta.getBoundingClientRect().height), label: btn?.getAttribute("aria-label") ?? "" };
  })()`);
  assert.ok(compact.h <= 96, `expected compact height <=96px, got ${compact.h}px`);
  assert.equal(compact.label, "Expand message box");
});

// Whatever else is in the box takes its room from the words (2026-12-27: they kept theirs, so on a phone a long draft
// with one file sat 55px over the chat's header until it was sent, and three files went off the top of the screen).
for (const [where, size, mobile] of [["phone", { width: 390, height: 844 }, true], ["desktop, expanded", { width: 1440, height: 900 }, false]] as const) {
  test(`${where}: a long draft with files attached stays below the chat's header, and the words scroll`, { skip: SKIP }, async () => {
    const page = await openChat(size, mobile);
    await setTextareaValue(page, BIG_DRAFT);
    await page.waitFor(`document.querySelector(".composer-expand-btn")`, "the toggle", 5000);
    if (!mobile) await page.eval(`document.querySelector(".composer-expand-btn").click()`);
    let had = 0;
    for (const n of [1, 2, 7]) {
      await page.eval(`(() => {
        const input = document.querySelector('.crew-composer input[type="file"]'), dt = new DataTransfer();
        for (let i = 0; i < ${n}; i++) dt.items.add(new File(["hello png"], "holiday-photo-${n}-" + i + ".png", { type: "image/png" }));
        input.files = dt.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      had += n;
      await page.waitFor(`document.querySelectorAll('.crew-composer .refs button[aria-label^="Remove "]').length === ${had}`, `${had} files in the box`, 15_000);
      await page.settle();
      const m = await page.eval<{ boxTop: number; headBot: number; boxBot: number; barBot: number; words: number; scrolls: boolean }>(`(() => {
        const r = (q) => document.querySelector(q).getBoundingClientRect(), ta = document.querySelector(".crew-composer textarea");
        return { boxTop: Math.round(r(".crew-composer .composer-box").top), headBot: Math.round(r(".studio-top").bottom), boxBot: Math.round(r(".crew-composer .composer-box").bottom),
          barBot: Math.round(r(".crew-composer .composer-bar").bottom), words: Math.round(ta.getBoundingClientRect().height), scrolls: ta.scrollHeight > ta.clientHeight };
      })()`);
      assert.ok(m.boxTop >= m.headBot, `with ${had} file(s), composer box (${m.boxTop}) must never cover chat header (${m.headBot})`);
      assert.ok(m.barBot <= m.boxBot, `with ${had} file(s), Send stays inside the box (${m.barBot} within ${m.boxBot})`);
      assert.ok(m.words >= 120 && m.scrolls, `with ${had} file(s), there's still room to read and write (${m.words}px), and the rest scrolls`);
    }
    if (SHOTS) writeFileSync(join(SHOTS, `os-files-${mobile ? "phone" : "desktop"}.png`), await page.shot());
  });
}

test("attaching a file inserts [filename] right at the cursor and removing the chip removes it", { skip: SKIP }, async () => {
  const page = await openChat({ width: 1280, height: 860 });
  const text = "have the chat box look like this or so";
  const cursor = "have the chat box look like this".length;
  await setTextareaValue(page, text, cursor);

  // Trigger file attach via DataTransfer on the hidden file input
  await page.eval(`(() => {
    const input = document.querySelector('.crew-composer input[type="file"]');
    const dt = new DataTransfer();
    dt.items.add(new File(["hello png"], "IMG_1396.png", { type: "image/png" }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await page.waitFor(`document.querySelector(".crew-composer textarea").value.includes("[IMG_1396.png]")`, "inline filename inserted", 5000);

  const afterAttach = await page.eval<string>(`document.querySelector(".crew-composer textarea").value`);
  assert.equal(afterAttach, "have the chat box look like this [IMG_1396.png] or so");

  // Wait for upload to finish so the Remove button appears, then remove chip
  await page.waitFor(`document.querySelector('.crew-composer .refs button[aria-label="Remove IMG_1396.png"]')`, "remove chip button", 10_000);
  if (SHOTS) writeFileSync(join(SHOTS, "os-inline-file-ref.png"), await page.shot());
  await page.eval(`document.querySelector('.crew-composer .refs button[aria-label="Remove IMG_1396.png"]').click()`);
  await page.waitFor(`!document.querySelector(".crew-composer textarea").value.includes("[IMG_1396.png]")`, "inline filename removed", 5000);

  const afterRemove = await page.eval<string>(`document.querySelector(".crew-composer textarea").value`);
  assert.equal(afterRemove, "have the chat box look like this or so");
});
