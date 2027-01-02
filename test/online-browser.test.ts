// The words an owner reads before saying yes (src/views/message-audience.tsx) and the switch after (Settings → Features),
// in a real browser: going online says App Links comes too, Local doesn't claim it, and nothing runs off a phone's screen.
// BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves the pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { createRelay } from "../server/message-relay.ts";
import { TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser } from "./cdp.ts";
import { listen } from "./messages-kit.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS, NAME = "https://messages.baselynos.app"; // (the name only: nothing is sent there)
let dist = "", chrome: Browser | null = null, box: Box | null = null, srv: ChildProcess | null = null, relay: ReturnType<typeof createRelay> | null = null;
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  box = await sandbox();
  configure(box, (c) => { c.instance = { product: "Riley OS", owner: "Riley", brand: "Riley", short: "OS", pronoun: "they" }; c.features = { messages: true, appLine: true }; });
  mkdirSync(join(box.dir, "data", "app-line"), { recursive: true, mode: 0o700 });
  writeFileSync(join(box.dir, "data", "app-line", "link-phones.json"), '["phone-1"]', { mode: 0o600 });
  relay = createRelay(join(mkdtempSync(join(tmpdir(), "online-relay-")), "mail.db"));
  srv = await start(box, { BWOS_DIST: dist, BWOS_MESSAGES_RELAY: "http://127.0.0.1:" + (await listen(relay)), BWOS_MESSAGES_RELAY_NAME: NAME });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv);
  relay?.closeAllConnections(); relay?.close();
  for (const dir of [dist, box?.dir]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const shot = async (page: { shot: () => Promise<Buffer> }, name: string) => { if (SHOTS) writeFileSync(join(SHOTS, `${name}.png`), await page.shot()); };
const privacy = `document.querySelector(".msg-privacy")`, words = `(${privacy}?.textContent ?? "")`;

for (const [name, size, mobile] of [["phone", { width: 390, height: 844 }, true], ["desktop", { width: 1280, height: 860 }, false]] as const)
  test(`${name}: Message Privacy says what comes with going online, before the owner chooses`, { skip: SKIP }, async () => {
    const page = await chrome!.newPage(size, mobile ? { mobile: true, scale: 2 } : { scale: 1 });
    await page.cookie({ name: "bwos", value: TOKEN, url: box!.base });
    await page.goto(box!.base + "/?view=messages");
    // The list's own button is in the page on a phone too, hidden: press the one the owner can see.
    const way = `[...document.querySelectorAll("button")].find((b) => b.offsetParent && /Message Privacy/.test(b.textContent + (b.getAttribute("aria-label") ?? "")))`;
    await page.waitFor(`!!${way}`, "the way into Message Privacy", 30_000);
    await page.eval(`${way}.click()`);
    await page.waitFor(`/Go online and links your agents send open in the app/.test(${words})`, "Local says what online would bring");
    await page.eval(`${privacy}.querySelector('[aria-label="Use online Messages"]').click()`);
    await page.waitFor(`/Save and App Links comes on too/.test(${words}) && /isn’t sent whose they are or what they open/.test(${words})`, "online says App Links comes too, and what the site isn't sent");
    assert.ok(await page.eval("document.documentElement.scrollWidth <= innerWidth"), "no sideways scroll");
    await page.eval(`[...${privacy}.querySelectorAll(".ma-hint")].at(-1).scrollIntoView({ block: "center" })`);
    const seen = `(() => { const r = [...${privacy}.querySelectorAll(".ma-hint")].at(-1).getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.left >= 0 && r.right <= innerWidth && !!e?.closest(".msg-privacy"); })()`;
    await page.waitFor(seen, "the words are on the screen, with nothing over them");
    await shot(page, `privacy-${name}`);
    assert.deepEqual(page.errors, []);
  });

test("an owner online from before: Message Privacy asks, and Save with nothing else changed is the yes", { skip: SKIP }, async () => {
  const c = client(box!), on = async () => (await c.get("/os/api/features")).data.features.appLinks;
  assert.equal((await c.put("/os/api/messages/network", { handle: "riley", mode: "private", presence: false, lastSeen: false })).status, 200);
  assert.equal(await on(), false);
  const page = await chrome!.newPage({ width: 1280, height: 860 }, { scale: 1 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box!.base });
  await page.goto(box!.base + "/?view=messages");
  const way = `[...document.querySelectorAll("button")].find((b) => b.offsetParent && /Message Privacy/.test(b.textContent))`;
  await page.waitFor(`!!${way}`, "the way into Message Privacy", 30_000);
  await page.eval(`${way}.click()`);
  await page.waitFor(`/Save and App Links comes on too/.test(${words})`, "it asks");
  await page.eval(`[...${privacy}.querySelectorAll("button")].find((b) => /Save privacy settings/.test(b.textContent)).click()`);
  await page.waitFor(`/App Links comes with it/.test(${words}) && /Saved\\./.test(${words})`, "saved, and it no longer asks");
  assert.equal(await on(), true);
  assert.deepEqual(page.errors, []);
});

test("Settings → Features says the switch is on by itself, and why", { skip: SKIP }, async () => {
  assert.equal((await client(box!).put("/os/api/messages/network", { handle: "riley", mode: "private", presence: false, lastSeen: false, appLinks: NAME })).status, 200);
  const page = await chrome!.newPage({ width: 1280, height: 860 }, { scale: 1 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box!.base });
  await page.goto(box!.base + "/?view=settings&section=features");
  const row = `[...document.querySelectorAll(".switch, [role=switch]")].find((e) => /^App Links/.test(e.getAttribute("aria-label") ?? ""))`;
  await page.waitFor(`!!${row}`, "the App Links row", 30_000);
  assert.ok(await page.eval(`/On by itself, because you're online for Messages/.test(document.body.textContent)`));
  await page.eval(`${row}.scrollIntoView({ block: "center" })`);
  await shot(page, "features");
});
