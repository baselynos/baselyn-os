// The chat box says Queue, Steer and Interrupt in one place: the list the arrow joined to Send opens (with a row of the three under the box and the other two as buttons beside Send as well). In a real browser,
// on a throwaway OS with a stand-in Hermes whose reply never ends, so the box can be looked at while the agent works.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. BWOS_SHOTS=<folder> keeps pictures.
// Headless Chrome stops drawing a page once Escape has been pressed in it (document.visibilityState goes "hidden", with
// or without a menu open), so nothing here waits for a frame or takes a picture after an Escape: only the idle test
// presses it, near its end.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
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

let dist = "", chrome: Browser | null = null, hermes: Server;
const servers: { box: Box; child: ChildProcess }[] = [];
const streams = new Set<ServerResponse>(); // replies still going
const asked: string[] = []; // what the OS asked Hermes to do (not its reads)
const steers: string[] = []; // the words each steer carried
const turns: string[] = []; // what each new turn was sent, as Hermes got it
let models = false; // Hermes has models to pick from (each OS asks when its page does)

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  // Hermes, as far as a chat needs it: a new session, and a reply that starts and keeps going until it's stopped
  let n = 0;
  hermes = createServer((req, res) => {
    const url = req.url ?? "";
    if (req.method === "POST") asked.push(url);
    if (req.method === "POST" && /\/chat\/stream$/.test(url)) {
      let sent = "";
      req.on("data", (c) => (sent += c));
      req.on("end", () => turns.push(sent));
      res.writeHead(200, { "content-type": "text/event-stream" });
      // the run's id, then her first words: once those are on screen the page knows the run (a steer needs its id)
      res.write(`event: run.started\ndata: ${JSON.stringify({ run_id: "run-1" })}\n\n`);
      res.write(`event: assistant.delta\ndata: ${JSON.stringify({ run_id: "run-1", delta: `On it (${asked.filter((u) => /\/chat\/stream$/.test(u)).length}).` })}\n\n`);
      const beat = setInterval(() => res.write(": keepalive\n\n"), 2000);
      streams.add(res);
      res.on("close", () => { clearInterval(beat); streams.delete(res); });
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    if (req.method === "POST" && /\/runs\/[^/]+\/steer$/.test(url)) {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => { try { steers.push(String(JSON.parse(body).input)); } catch { steers.push(body); } res.end("{}"); });
      return;
    }
    if (req.method === "POST" && /\/runs\/[^/]+\/stop$/.test(url)) {
      for (const s of streams) { s.write(`event: run.cancelled\ndata: ${JSON.stringify({ run_id: "run-1" })}\n\n`); s.end(); }
      return res.end("{}");
    }
    if (req.method === "POST" && /\/api\/sessions$/.test(url)) return res.end(JSON.stringify({ id: `chat-${++n}` }));
    if (models && url.startsWith("/api/model/options")) return res.end(JSON.stringify({ model: "gpt-6-astra", provider: "openai-codex", providers: [
      { slug: "openai-codex", name: "OpenAI Codex", is_current: true, models: ["gpt-6-astra", "gpt-6-astra-900k"] }, { slug: "anthropic", name: "Anthropic", models: ["claude-opus-5-5"], authenticated: true }] }));
    if (/\/messages/.test(url) || /\/api\/sessions(\?|$)/.test(url)) return res.end(JSON.stringify({ data: [] }));
    res.end("{}");
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  for (const s of servers) await stop(s.child).catch(() => {});
  for (const s of streams) s.destroy();
  hermes?.closeAllConnections?.();
  hermes?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function os(size = { width: 1280, height: 860 }, look: { mobile?: boolean } = {}) {
  const box = await sandbox();
  const home = join(box.dir, "home");
  mkdirSync(join(home, ".hermes"), { recursive: true });
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] }; });
  const child = await start(box, { BWOS_DIST: dist, HOME: home, HERMES_HOME: join(home, ".hermes"), BWOS_HERMES_HOME: join(home, ".hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  servers.push({ box, child });
  const page = await chrome!.newPage(size, look);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  const open = async () => {
    await page.goto(`${box.base}/?crew=chat&profile=default`);
    await page.waitFor(`document.querySelector(".composer-bar")`, "the chat box", 20_000);
    await page.settle();
  };
  return { page, open, api: client(box) };
}
const shot = async (page: Page, name: string) => { if (SHOTS) writeFileSync(join(SHOTS, `${name}.png`), await page.shot()); };

const ARROW = `document.querySelector(".send-split button[aria-haspopup='menu']")`;
const SEND = `document.querySelector(".send-split .btn.primary")`;
/** Everything in the chat box that names a way to send: its buttons' words (the context meter isn't one), and whether the old row is there. */
const box = (page: Page) => page.eval<{ words: string[]; row: boolean; segs: number; arrow: string | null; expanded: string | null; placeholder: string; status: string }>(`({
  words: [...document.querySelectorAll(".composer-box button:not(.crew-ctx)")].map((b) => b.textContent.trim()).filter(Boolean),
  row: !!document.querySelector(".composer-box [role='group'][aria-label='Message delivery mode']"),
  segs: document.querySelectorAll(".composer-box .seg").length,
  arrow: ${ARROW}?.getAttribute("aria-label") ?? null,
  expanded: ${ARROW}?.getAttribute("aria-expanded") ?? null,
  placeholder: document.querySelector(".composer textarea")?.placeholder ?? "",
  status: document.querySelector(".composer-status")?.textContent ?? "",
})`);
const list = (page: Page) => page.eval<{ title: string; items: { label: string; note: string; on: string | null }[]; above: boolean; inside: boolean; endsLine: boolean } | null>(`(() => {
  const m = document.querySelector(".ctx-menu");
  if (!m) return null;
  const r = m.getBoundingClientRect(), b = ${ARROW}.getBoundingClientRect();
  return {
    title: m.querySelector(".ctx-title")?.textContent ?? "",
    items: [...m.querySelectorAll(".ctx-item")].map((i) => ({ label: i.querySelector(".ctx-two > span")?.textContent ?? i.textContent, note: i.querySelector(".ctx-note")?.textContent ?? "", on: i.getAttribute("aria-checked") })),
    above: r.bottom <= b.top, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, endsLine: Math.abs(r.right - b.right) < 1.5,
  };
})()`);
const pick = (label: string) => `[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => (i.querySelector(".ctx-two > span")?.textContent ?? i.textContent) === ${JSON.stringify(label)})`;
const BOX = `document.querySelector(".composer textarea")`;
const streamsAsked = () => asked.filter((u) => /\/chat\/stream$/.test(u)).length;
/** Where the keyboard is: the message box, the arrow, an item of the list (by its name), or somewhere else. */
const focus = (page: Page) => page.eval<string>(`(() => { const a = document.activeElement; return a === ${BOX} ? "box" : a === ${ARROW} ? "arrow" : a?.closest(".ctx-menu") ? "list: " + (a.querySelector(".ctx-two > span")?.textContent ?? a.textContent) : a?.tagName ?? "nothing"; })()`);
const mode = (page: Page) => page.eval<string | null>(`localStorage.getItem("bwos.comms.enterMode")`);

test("idle: one Send with its arrow, no row under the box; the arrow's list has the three ways, Queue ticked", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, open } = await os();
  await open();
  const a = await box(page);
  assert.equal(a.row, false, "the row of three under the box is gone");
  assert.equal(a.segs, 0, "no segmented picker in the box");
  assert.deepEqual(a.words, ["Send"], `the box's buttons with words: ${a.words.join(" | ")}`);
  assert.match(a.arrow ?? "", /while Mira is working\. Now: Queue$/);
  assert.equal(a.expanded, "false");
  assert.equal(await page.eval(`!!document.querySelector(".atlas-composer-modes")`), true, "the hook the skins and Robin's checks use is still there");
  await shot(page, "1-idle");

  await page.mouse(ARROW);
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the list");
  await page.settle();
  const l = (await list(page))!;
  assert.equal(l.title, "While Mira is working");
  assert.deepEqual(l.items, [
    { label: "Queue", note: "Sends when she finishes", on: "true" },
    { label: "Steer", note: "Adds to the task she's on right now", on: "false" },
    { label: "Interrupt", note: "Stops her and sends this as a new turn", on: "false" },
  ]);
  assert.ok(l.above, "the list opens above the arrow, not over the box");
  assert.ok(l.inside, "the whole list is in the window");
  assert.ok(l.endsLine, "its right edge lines up with the button's");
  assert.equal((await box(page)).expanded, "true");
  await shot(page, "2-list-open");

  await page.mouse(pick("Steer"));
  await page.waitFor(`!document.querySelector(".ctx-menu")`, "the list closes on a pick");
  assert.equal(await mode(page), "steer", "the pick is remembered");
  assert.match((await box(page)).arrow ?? "", /Now: Steer$/);
  await page.mouse(ARROW);
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the list again");
  assert.deepEqual((await list(page))!.items.map((i) => i.on), ["false", "true", "false"]);
  await page.waitFor(`document.activeElement?.closest(".ctx-menu")`, "the keyboard goes into the list");
  assert.equal(await focus(page), "list: Steer", "the keyboard is on the ticked item");
  await page.press("Escape");
  await page.waitFor(`!document.querySelector(".ctx-menu")`, "Escape closes it");
  assert.equal(await mode(page), "steer");
  assert.equal(await focus(page), "arrow", "Escape hands the keyboard back to the arrow");

  // by keyboard alone: Enter on the arrow opens it, the arrows move through it, Enter picks, and the next key is the message's
  await page.press("Enter");
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the list, from the keyboard");
  await page.waitFor(`document.activeElement?.closest(".ctx-menu")`, "the keyboard goes into the list");
  assert.equal(await page.eval(`document.querySelector(".ctx-menu").getAttribute("aria-label")`), "While Mira is working");
  await page.press("ArrowDown");
  assert.equal(await focus(page), "list: Interrupt");
  await page.press("ArrowDown");
  assert.equal(await focus(page), "list: Queue", "past the last item it comes round to the first");
  await page.press("ArrowUp");
  assert.equal(await focus(page), "list: Interrupt");
  await page.press("ArrowUp");
  await page.press("ArrowUp");
  assert.equal(await focus(page), "list: Queue");
  await page.press("Enter");
  await page.waitFor(`!document.querySelector(".ctx-menu")`, "Enter picks and closes");
  assert.equal(await mode(page), "queue");
  await page.waitFor(`document.activeElement === ${BOX}`, "after a pick the keyboard is in the message box");

  // the arrow closes its own list: a second press doesn't reopen it
  await page.mouse(ARROW);
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the list");
  await page.mouse(ARROW);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await page.eval(`!!document.querySelector(".ctx-menu")`), false, "pressing the arrow again closes the list");
  assert.equal(streamsAsked(), 0, "none of this sent anything");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("while she works: Stop and one send button named for the pick; a pick never sends; one message can go another way without changing the pick", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, open } = await os();
  await open();
  const before = streamsAsked();
  await page.fill(BOX, "start a long job");
  await page.press("Enter");
  await page.waitFor(`/On it \\(/.test(document.body.textContent)`, "she's working, and the page knows her run", 20_000);
  await page.settle();
  const a = await box(page);
  assert.deepEqual(a.words, ["Stop", "Queue"], `the box's buttons with words: ${a.words.join(" | ")}`);
  assert.equal(a.row, false);
  assert.equal(a.segs, 0);
  assert.match(a.placeholder, /^Mira is working\. Enter will queue \(sends when she finishes\)$/);
  await shot(page, "3-working");

  // nothing typed: the list is just the three
  await page.mouse(ARROW);
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the list");
  assert.deepEqual((await list(page))!.items.map((i) => i.label), ["Queue", "Steer", "Interrupt"]);
  await page.mouse(ARROW); // (closed with its arrow, not Escape: see the note at the top)
  await page.waitFor(`!document.querySelector(".ctx-menu")`, "the list closes");
  // the keyboard going somewhere else closes it too: its arrow keys are only ever its own
  await page.mouse(ARROW);
  await page.waitFor(`document.activeElement?.closest(".ctx-menu")`, "the list, with the keyboard in it");
  await page.eval(`${BOX}.focus()`);
  await page.waitFor(`!document.querySelector(".ctx-menu")`, "the list closes when the keyboard leaves it");

  // a message typed: it can go another way just this once, and the pick (Queue) stays
  await page.fill(BOX, "also check the NAS copy");
  await shot(page, "4-working-typed");
  await page.mouse(ARROW);
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the list");
  await page.settle();
  const l = (await list(page))!;
  assert.deepEqual(l.items.map((i) => i.label), ["Queue", "Steer", "Interrupt", "Just this one: Steer", "Just this one: Interrupt"]);
  assert.ok(l.above && l.inside);
  await shot(page, "6-working-list");
  // words that arrive while the list is open (dictation finishing) go with it: the row sends the box as it is when picked
  await page.eval(`(() => { const el = ${BOX}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, el.value + " and the backups"); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await page.waitFor(`${BOX}.value === "also check the NAS copy and the backups" && document.querySelector(".ctx-menu")`, "the new words are in the box, the list still open");
  await page.settle();
  await page.mouse(pick("Just this one: Steer"));
  await page.waitFor(`/steered into her current task/.test(document.body.textContent)`, "the steer lands");
  assert.deepEqual(steers, ["also check the NAS copy and the backups"], "one steer, with the box's words as they were when it was picked");
  assert.equal(await page.eval(`${BOX}.value`), "", "the box is empty once it's taken");
  assert.notEqual(await mode(page), "steer", "the pick wasn't changed");
  assert.deepEqual((await box(page)).words, ["Stop", "Queue"]);

  // Send (Queue): it waits on this page, and the box says so beside Send
  await page.fill(BOX, "then draft the email");
  await page.mouse(SEND);
  await page.waitFor(`/1 queued on this page/.test(document.querySelector(".composer-status")?.textContent ?? "")`, "the queued note");
  assert.equal(streamsAsked() - before, 1, "a queued message isn't sent while she works");
  await shot(page, "5-queued");

  // picking Interrupt with a message typed only renames the button: the message stays in the box and nothing goes out
  await page.fill(BOX, "skip that, do the invoice");
  const quiet = asked.length;
  await page.mouse(ARROW);
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the list");
  await page.mouse(pick("Interrupt"));
  await page.waitFor(`${SEND}.textContent.trim() === "Interrupt & send"`, "the send button takes the pick's name");
  assert.deepEqual((await box(page)).words, ["Stop", "Interrupt & send"]);
  assert.match((await box(page)).placeholder, /Enter will interrupt & send/);
  assert.equal(await page.eval(`${BOX}.value`), "skip that, do the invoice", "the message is still in the box");
  assert.equal(asked.length, quiet, `a pick sends nothing: ${asked.slice(quiet).join(", ")}`);
  assert.equal(await mode(page), "interrupt");
  await page.waitFor(`document.activeElement === ${BOX}`, "the keyboard is back in the message box");

  // Enter now interrupts: her run is stopped and the message goes out as a new turn
  await page.press("Enter");
  await page.waitFor(`/On it \\(${before + 2}\\)/.test(document.body.textContent)`, "the new turn's reply starts", 20_000);
  assert.ok(asked.slice(quiet).some((u) => /\/v1\/runs\/run-1\/stop$/.test(u)), `Hermes was asked to stop: ${asked.slice(quiet).join(", ")}`);
  assert.equal(streamsAsked() - before, 2, "one new turn");
  assert.deepEqual(steers, ["also check the NAS copy and the backups"], "no second steer");
  assert.match(turns.at(-1) ?? "", /skip that, do the invoice/, "the new turn is the message that was in the box");
  assert.doesNotMatch(turns.at(-1) ?? "", /then draft the email/, "not the one that was waiting");

  // The list is about the reply going on when it was opened. That reply ends with the list open (a message typed, so
  // the "just this one" rows are there): the list closes, so a row can't steer or interrupt a turn it wasn't offered for.
  await page.fill(BOX, "one more thing");
  await page.mouse(ARROW);
  await page.waitFor(`${pick("Just this one: Steer")}`, "the list, with its just-this-one rows");
  const sent = steers.length, went = asked.length;
  for (const s of streams) { s.write(`event: run.completed\ndata: ${JSON.stringify({ run_id: "run-1" })}\n\n`); s.end(); }
  await page.waitFor(`!document.querySelector(".ctx-menu")`, "the list closes when her reply ends");
  assert.ok(await page.eval(`!!${ARROW}`), "the arrow is still there");
  assert.equal(await page.eval(`${BOX}.value`), "one more thing", "the message is still in the box");
  assert.equal(steers.length, sent, "nothing was steered");
  assert.ok(!asked.slice(went).some((u) => /\/stop$/.test(u)), "nothing was stopped");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Send modes switched off: no arrow while idle; while she works the arrow is the one picker, Steer first", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, open, api } = await os();
  assert.equal((await api.put("/os/api/features", { sendModes: false })).status, 200);
  await open();
  const a = await box(page);
  assert.deepEqual(a.words, ["Send"]);
  assert.equal(a.arrow, null, "no arrow while idle");
  assert.equal(await page.eval(`!!document.querySelector(".atlas-composer-modes")`), false);
  await page.fill(`document.querySelector(".composer textarea")`, "start a long job");
  await page.press("Enter");
  await page.waitFor(`[...document.querySelectorAll(".composer-bar button")].some((b) => b.textContent.trim() === "Stop")`, "she's working", 20_000);
  await page.settle();
  const b = await box(page);
  assert.deepEqual(b.words, ["Stop", "Steer"]);
  assert.equal(b.segs, 0, "the Enter picker on the left is gone too");
  await page.mouse(ARROW);
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the list");
  assert.deepEqual((await list(page))!.items.map((i) => [i.label, i.on]), [["Steer", "true"], ["Interrupt", "false"], ["Queue", "false"]]);
  // the reply ends with the list still open (Hermes ends it): the arrow goes, and its list with it
  for (const s of streams) { s.write(`event: run.completed\ndata: ${JSON.stringify({ run_id: "run-1" })}\n\n`); s.end(); }
  await page.waitFor(`!${ARROW}`, "the arrow goes when she's done");
  await page.waitFor(`!document.querySelector(".ctx-menu")`, "its list goes with it");
  assert.deepEqual(page.errors, []);
  await page.close();
});

// on an ultrawide screen. It followed a hint that shared the bar's
// spare room with a spacer, so the wider the window, the further out the paperclip sat, alone in the middle.
test("a very wide window: the paperclip stays with the controls on the left", { skip: SKIP, timeout: 300_000 }, async () => {
  for (const width of [2560, 1280]) {
    const { page, open } = await os({ width, height: 900 });
    await open();
    await page.waitFor(`document.querySelector(".composer-bar .crew-pick")`, "the model and context controls");
    await page.settle();
    const at = await page.eval<{ gap: number; clipLeft: number; sendGap: number }>(`(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect();
      const clip = r(".composer-bar button[aria-label='Attach files']"), picks = r(".composer-bar .crew-pick"), bar = r(".composer-bar"), send = r(".send-split");
      return { gap: Math.round(clip.left - picks.right), clipLeft: Math.round(clip.left - bar.left), sendGap: Math.round(bar.right - send.right) };
    })()`);
    assert.ok(at.gap >= 0 && at.gap <= 16, `${width} wide: the paperclip is ${at.gap} px after the context meter`);
    assert.ok(at.clipLeft < 500, `${width} wide: the paperclip is ${at.clipLeft} px from the box's left edge`);
    assert.ok(at.sendGap <= 12, `${width} wide: Send is ${at.sendGap} px from the box's right edge`);
    await shot(page, `10-wide-${width}`);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("a phone: the arrow is finger-sized and the list is the bottom sheet", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, open } = await os({ width: 390, height: 844 }, { mobile: true });
  await page.touchOnly();
  await open();
  const size = await page.eval<{ w: number; h: number; fits: boolean }>(`(() => { const r = ${ARROW}.getBoundingClientRect(); return { w: r.width, h: r.height, fits: r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth }; })()`);
  assert.ok(size.w >= 44 && size.h >= 36, `the arrow is ${size.w} × ${size.h}`);
  assert.ok(size.fits, "nothing pushes the page sideways");
  // Send and its arrow sit at the right of the box, where a thumb looks for them, also when the bar takes two rows
  const atRight = `(() => { const b = document.querySelector(".composer-bar").getBoundingClientRect(), s = document.querySelector(".send-split").getBoundingClientRect(); return Math.round(b.right - s.right); })()`;
  assert.ok((await page.eval<number>(atRight)) <= 12, `Send is ${await page.eval(atRight)} px from the box's right edge`);
  await shot(page, "7-phone-idle");
  await page.tap(ARROW);
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the list");
  await page.settle();
  const sheet = await page.eval<{ left: number; right: number; bottom: number; rows: number[] }>(`(() => { const r = document.querySelector(".ctx-menu").getBoundingClientRect(); return { left: r.left, right: innerWidth - r.right, bottom: innerHeight - r.bottom, rows: [...document.querySelectorAll(".ctx-menu .ctx-item")].map((i) => i.getBoundingClientRect().height) }; })()`);
  assert.deepEqual([sheet.left, sheet.right, sheet.bottom], [0, 0, 0], "the list is the sheet along the bottom");
  assert.ok(sheet.rows.length === 3 && sheet.rows.every((h) => h >= 44), `each row is finger-sized: ${sheet.rows.join(", ")}`);
  await shot(page, "8-phone-list");
  await page.tap(pick("Steer"));
  await page.waitFor(`!document.querySelector(".ctx-menu")`, "the sheet closes on a pick");
  assert.equal(await mode(page), "steer");
  assert.notEqual(await focus(page), "box", "a finger's pick doesn't pop the keyboard up");
  // while she works: Stop and the send button together at the right, nothing off the side
  await page.fill(BOX, "start a long job");
  await page.tap(SEND);
  await page.waitFor(`/On it \\(/.test(document.body.textContent)`, "she's working", 20_000);
  await page.fill(BOX, "also the invoice");
  await page.settle();
  assert.deepEqual((await box(page)).words, ["Stop", "Steer"]);
  assert.ok((await page.eval<number>(atRight)) <= 12, `working: Send is ${await page.eval(atRight)} px from the box's right edge`);
  assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth && document.querySelector(".composer-actions").getBoundingClientRect().left >= 0`), "nothing off the side while she works");
  await shot(page, "9-phone-working");
  assert.deepEqual(page.errors, []);
  await page.close();
});

// with his phone's screen: "this is big on the screen no for android?" The box was three rows and a
// quarter of the page before a word was typed. T3 Code's is one line.
for (const width of [390, 360]) test(`a phone ${width} wide: the box is one line until it's tapped; the model, its effort and the context are one button and its sheet`, { skip: SKIP, timeout: 300_000 }, async () => {
  models = true;
  const { page, open } = await os({ width, height: 844 }, { mobile: true });
  try {
    await page.touchOnly();
    await open();
    const MODEL = `document.querySelector(".composer-bar .crew-model-btn")`;
    await page.waitFor(MODEL, "the model's button");
    await page.settle();
    type Look = { h: number; text: { top: number; bottom: number; room: number; needs: number }; buttons: { name: string; right: number; fromBottom: number; top: number; w: number; h: number }[]; side: number };
    const look = () => page.eval<Look>(`(() => {
      const box = document.querySelector(".composer-box"), b = box.getBoundingClientRect(), t = ${BOX}, r = t.getBoundingClientRect(), cs = getComputedStyle(t);
      const pen = document.createElement("canvas").getContext("2d"); pen.font = cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
      return { h: b.height, side: document.documentElement.scrollWidth - innerWidth,
        text: { top: r.top, bottom: r.bottom, room: t.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), needs: pen.measureText(t.placeholder).width },
        buttons: [...box.querySelectorAll(".composer-bar button")].map((x) => { const q = x.getBoundingClientRect(); return { name: x.getAttribute("aria-label") ?? x.textContent.trim(), right: Math.round(b.right - q.right), fromBottom: Math.round(b.bottom - q.bottom), top: Math.round(q.top), w: q.width, h: q.height }; }) };
    })()`);
    const rest = await look();
    await shot(page, `11-phone-${width}-rest`);
    assert.ok(rest.h <= 56, `one line: the box is ${rest.h} px tall`);
    assert.ok(rest.buttons.length >= 4 && rest.buttons.every((x) => x.w >= 44 && x.h >= 44), `each button a finger's size: ${JSON.stringify(rest.buttons)}`);
    assert.ok(rest.buttons.every((x) => x.top < rest.text.bottom && x.top + x.h > rest.text.top), "the words and the buttons side by side");
    assert.ok(rest.side <= 0, "nothing pushes the page sideways");
    assert.deepEqual(await page.eval(`[...document.querySelectorAll(".composer-box .send-split > .btn")].map((x) => getComputedStyle(x).backgroundColor)`), ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"], "nothing to send: Send and its arrow are marks, neither one a filled half");
    // (48: the microphone, on an OS with a voice service)
    if (width === 390) assert.ok(rest.text.needs <= rest.text.room - 48, `"Message Mira" fits whole, with the microphone there too: ${rest.text.needs} of ${rest.text.room - 48}`);
    // tapped: the words get the width, and no button moves (a tap that puts the keyboard away has to land where it's aimed)
    await page.tap(BOX);
    await page.settle();
    const typing = await look();
    await shot(page, `12-phone-${width}-tapped`);
    assert.ok(typing.h <= 108, `tapped, two lines: ${typing.h} px`);
    assert.ok(typing.text.room > 260, `the words have the box's width: ${typing.text.room}`);
    const place = (l: Look) => l.buttons.map((x) => [x.name, x.right, x.fromBottom]);
    assert.deepEqual(place(typing), place(rest), "every button is where it was");
    await page.tap(MODEL);
    await page.waitFor(`document.querySelector(".popover.sheet [role='listbox']")`, "the model sheet, from the box's own keyboard");
    await page.settle();
    await shot(page, `13-phone-${width}-models`);
    const sheet = await page.eval<any>(`(() => { const s = document.querySelector(".popover.sheet"); return { effort: s.querySelector("select").value, options: [...s.querySelectorAll("[role='option']")].map((o) => o.getBoundingClientRect().height), rows: [...s.querySelectorAll(".crew-sheet-row")].length }; })()`);
    assert.ok(sheet.options.length === 4 && sheet.options.every((h: number) => h >= 44), `the models, a finger's size each: ${JSON.stringify(sheet)}`);
    assert.equal(sheet.rows, 1, "a new chat: how hard she thinks, and nothing yet about how full it is");
    await page.eval(`(() => { const s = document.querySelector(".popover.sheet select"); s.value = "high"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await page.waitFor(`/astra · High/.test(${MODEL}.getAttribute("aria-label"))`, "the pick on the button");
    await page.tap(`[...document.querySelectorAll(".popover.sheet [role='option']")].find((o) => /astra-900k/.test(o.textContent))`);
    await page.waitFor(`!document.querySelector(".popover.sheet")`, "a model picked, the sheet goes");
    await page.waitFor(`/astra-900k · High/.test(${MODEL}.getAttribute("aria-label"))`, "the model on the button");
    // something typed: still one line of buttons, the model by name
    await page.fill(BOX, "start a long job");
    await page.settle();
    const typed = await look();
    await shot(page, `14-phone-${width}-typed`);
    assert.equal(new Set(typed.buttons.map((x) => x.top)).size, 1, `one line of buttons: ${JSON.stringify(typed.buttons)}`);
    assert.ok(typed.h <= 108 && typed.side <= 0, `${typed.h} tall`);
    assert.ok(await page.eval(`document.querySelector(".crew-model-label").getBoundingClientRect().width > 0`), "the model's name");
    // while she works, nothing typed: one line again, and it says so in few words
    await page.tap(SEND);
    await page.waitFor(`/On it \\(/.test(document.body.textContent)`, "she's working", 20_000);
    await page.eval(`document.activeElement?.blur()`);
    await page.settle();
    const busy = await look();
    await shot(page, `15-phone-${width}-working`);
    assert.equal((await box(page)).placeholder, "Mira is working…");
    assert.ok(busy.h <= 56 && busy.text.needs <= busy.text.room, `one line, its words whole: ${JSON.stringify(busy)}`);
    assert.deepEqual((await box(page)).words, ["Stop", "Queue"]);
    // the way a message goes out is on the button once there's a message
    await page.fill(BOX, "also the invoice");
    await page.settle();
    assert.ok(await page.eval(`document.querySelector(".send-word").getBoundingClientRect().width > 20`), "Queue, in words");
    const queued = await look();
    assert.equal(new Set(queued.buttons.map((x) => x.top)).size, 1, `one line of buttons: ${JSON.stringify(queued.buttons)}`);
    await shot(page, `16-phone-${width}-queue`);
    await page.fill(BOX, "");
    // the reply ends with the chat nearly full: it says so on the button, and in the sheet
    for (const s of streams) { s.write(`event: run.completed\ndata: ${JSON.stringify({ run_id: "run-1", usage: { input_tokens: 810_000, output_tokens: 10, total_tokens: 810_010 }, messages: [{ role: "assistant", content: "OK" }], runtime: { model: "gpt-6-astra-900k", provider: "openai-codex" } })}\n\n`); s.end(); }
    await page.waitFor(`document.querySelector(".crew-model-full")`, "how full it is, on the button", 20_000);
    await page.eval(`document.activeElement?.blur()`);
    await page.settle();
    assert.ok((await look()).h <= 56, "still one line");
    await shot(page, `17-phone-${width}-full`);
    await page.tap(MODEL);
    await page.waitFor(`/How full this chat is/.test(document.querySelector(".popover.sheet")?.textContent ?? "")`, "and in the sheet");
    await page.settle();
    await shot(page, `18-phone-${width}-full-sheet`);
    assert.deepEqual(page.errors, []);
  } finally { models = false; await page.close(); }
});
