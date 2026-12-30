// `/secret` typed in a Crew chat's box can never go out as chat (fix pass 1, A; the hole was in the live OS): while a
// reply is running, the Send button and the "Just this one" rows called the steer / queue / interrupt path straight,
// past the slash commands, so `/secret NAME value` was steered into the run, queued, or sent as the next turn. Here,
// in a real browser on a throwaway OS with a stand-in Hermes whose reply never ends, every way a line can leave the box
// is tried with a made-up value, and each one must open the private box (the name kept, nothing after it) while nothing
// holding the line reaches Hermes, the page's queue or the tab's saved draft.
// (The guard that went out first had this same test against the old private box, test/secret-line-browser.test.ts;
// with the card's own box in the chat, this file is the one copy.)
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { SECRET_NOT_CHAT } from "../src/lib/secret-card.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

const MARK = "ZQXchat9e1d-made-up-value-never-sent"; // a made-up value: it must never leave the box
let dist = "", chrome: Browser | null = null, hermes: Server;
const servers: { box: Box; child: ChildProcess }[] = [];
const streams = new Set<ServerResponse>();
const heard: string[] = []; // every request body Hermes got, whatever it was
const asked: string[] = []; // the address of every POST

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  let n = 0;
  hermes = createServer((req, res) => {
    const url = req.url ?? "";
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => heard.push(`${req.method} ${url} ${body}`));
    if (req.method === "POST") asked.push(url);
    if (req.method === "POST" && /\/chat\/stream$/.test(url)) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`event: run.started\ndata: ${JSON.stringify({ run_id: "run-1" })}\n\n`);
      res.write(`event: assistant.delta\ndata: ${JSON.stringify({ run_id: "run-1", delta: "On it." })}\n\n`);
      const beat = setInterval(() => res.write(": keepalive\n\n"), 2000);
      streams.add(res);
      res.on("close", () => { clearInterval(beat); streams.delete(res); });
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    if (req.method === "POST" && /\/api\/sessions$/.test(url)) return res.end(JSON.stringify({ id: `chat-${++n}` }));
    if (/\/messages/.test(url) || /\/api\/sessions(\?|$)/.test(url)) return res.end(JSON.stringify({ data: [] }));
    res.end("{}");
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
});
after(async () => {
  await chrome?.close().catch(() => {});
  for (const s of servers) await stop(s.child).catch(() => {});
  for (const s of streams) s.destroy();
  hermes?.closeAllConnections?.();
  hermes?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const BOX = `document.querySelector(".composer textarea")`;
const ARROW = `document.querySelector(".send-split button[aria-haspopup='menu']")`;
const SEND = `document.querySelector(".send-split .btn.primary")`;
const pick = (label: string) => `[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => (i.querySelector(".ctx-two > span")?.textContent ?? i.textContent) === ${JSON.stringify(label)})`;
const PRIVATE = `document.querySelector(".secret-box")`;

/** Everything the page could be holding the line in: the box, the queue note, the tab's saved drafts, the DOM. */
const holding = (page: Page) => page.eval<{ box: string; queued: string; storage: string[]; dom: boolean; fields: string[] }>(`(() => ({
  box: ${BOX}?.value ?? "",
  queued: document.querySelector(".composer-status")?.textContent ?? "",
  storage: [...Array(sessionStorage.length).keys()].map((i) => sessionStorage.getItem(sessionStorage.key(i)) ?? "").concat([...Array(localStorage.length).keys()].map((i) => localStorage.getItem(localStorage.key(i)) ?? "")),
  dom: document.body.innerHTML.includes(${JSON.stringify(MARK)}),
  fields: [...document.querySelectorAll("input, textarea")].map((e) => e.value),
}))()`);

async function opened(page: Page, how: string) {
  await page.waitFor(PRIVATE, `${how}: the private box opens`, 10_000);
  const f = await page.eval<{ name: string; value: string }>(`(() => { const p = ${PRIVATE}; return { name: p.querySelector(".secret-field input.input:not([type=password])")?.value ?? "", value: p.querySelector(".secret-value input")?.value ?? "" }; })()`);
  assert.equal(f.name, "MADE_UP_KEY", `${how}: the name is kept`);
  assert.equal(f.value, "", `${how}: the value box is empty (nothing after the name was kept)`);
  const h = await holding(page);
  assert.equal(h.box, "", `${how}: the chat box is empty`);
  assert.doesNotMatch(h.queued, /queued/, `${how}: nothing was queued on this page`);
  assert.ok(!h.storage.some((v) => v.includes(MARK)), `${how}: the line isn't in the tab's saved drafts`);
  assert.ok(!h.fields.some((v) => v.includes(MARK)), `${how}: the line isn't in any field`);
  assert.equal(h.dom, false, `${how}: the line isn't anywhere on the page`);
  assert.ok(!heard.some((b) => b.includes(MARK)), `${how}: Hermes never got the line`);
  await page.mouse(`[...(${PRIVATE}).querySelectorAll("button")].find((b) => b.textContent.trim() === "Cancel")`);
  await page.waitFor(`!(${PRIVATE})`, `${how}: Cancel closes it`);
}

async function setMode(page: Page, label: string) {
  await page.mouse(ARROW);
  await page.waitFor(pick(label), "the list");
  await page.mouse(pick(label));
  await page.waitFor(`!document.querySelector(".ctx-menu")`, "the list closes on a pick");
}

/** Crew's list has the room in it (its rooms come a moment after the chats). */
const listed = (page: Page) => page.waitFor(`[...document.querySelectorAll("button.row")].some((b) => b.textContent.includes("Made up room"))`, "the room in the list", 20_000);

test("while a reply runs, /secret never goes out as chat by any send path: it opens the private box", { skip: SKIP, timeout: 300_000 }, async () => {
  const box = await sandbox();
  const home = join(box.dir, "home");
  mkdirSync(join(home, ".hermes"), { recursive: true });
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] }; });
  const child = await start(box, { BWOS_DIST: dist, HOME: home, HERMES_HOME: join(home, ".hermes"), BWOS_HERMES_HOME: join(home, ".hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  servers.push({ box, child });
  const page = await chrome!.newPage({ width: 1280, height: 860 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?crew=chat&profile=default`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat box", 20_000);
  await page.settle();

  await page.fill(BOX, "start a long job");
  await page.press("Enter");
  await page.waitFor(`/On it\\./.test(document.body.textContent)`, "she's working, and the page knows her run", 20_000);
  await page.settle();
  const line = `/secret made_up_key ${MARK}`;
  const stopsBefore = () => asked.filter((u) => /\/stop$/.test(u)).length;
  const stops = stopsBefore();

  for (const mode of ["Queue", "Steer", "Interrupt"]) {
    await setMode(page, mode);
    // Enter in this mode
    await page.fill(BOX, line);
    await page.press("Enter");
    await opened(page, `Enter (${mode})`);
    // the Send button in this mode
    await page.fill(BOX, line);
    await page.mouse(SEND);
    await opened(page, `Send (${mode})`);
    // each "Just this one" row offered in this mode
    for (const other of ["Queue", "Steer", "Interrupt"].filter((m) => m !== mode)) {
      await page.fill(BOX, line);
      await page.mouse(ARROW);
      await page.waitFor(pick(`Just this one: ${other}`), "the just-this-one rows");
      await page.mouse(pick(`Just this one: ${other}`));
      await opened(page, `Just this one: ${other} (from ${mode})`);
    }
  }
  // the send modes as commands, with the line after them
  for (const cmd of ["/steer", "/queue", "/interrupt", "/now"]) {
    await page.fill(BOX, `${cmd} ${line}`);
    await page.press("Enter");
    await opened(page, cmd);
  }
  assert.equal(stopsBefore(), stops, "no path stopped her run");
  assert.ok(streams.size >= 1, "her reply is still going");
  assert.deepEqual(page.errors, []);
  await page.close();
});

// Fix pass 2, A: a /secret line behind a send word (/queue /secret NAME value) or on a later line got past fix pass 1:
// sent with the Send button while a reply ran, it went into the tab's saved queue, and typed, it was saved as a draft
// on every key. Here each wrapper and a later line go out by the Send button and by Enter, idle and while a reply runs.
// What the tab saves is read after typing, BEFORE anything clears the box, and every request the page sent is searched
// for the value. Then Rooms and Channels: the line is refused in the fixed words, nothing is saved, nothing is sent.
async function boot() {
  const box = await sandbox();
  const home = join(box.dir, "home");
  mkdirSync(join(home, ".hermes"), { recursive: true });
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] }; });
  const child = await start(box, { BWOS_DIST: dist, HOME: home, HERMES_HOME: join(home, ".hermes"), BWOS_HERMES_HOME: join(home, ".hermes"),
    HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_OTTO: "hermes-otto-" + "o".repeat(24) });
  servers.push({ box, child });
  return box;
}
const savedNow = (page: Page) => page.eval<string[]>(`[...Array(sessionStorage.length).keys()].map((i) => sessionStorage.getItem(sessionStorage.key(i)) ?? "").concat([...Array(localStorage.length).keys()].map((i) => localStorage.getItem(localStorage.key(i)) ?? ""))`);
/** Type `text` in `box` the way a person does, in pieces; after each piece, what the tab saved holds no part of the value. */
async function typeIn(page: Page, box: string, text: string, how: string) {
  const at = text.indexOf(MARK);
  await page.fill(box, text.slice(0, at));
  for (const piece of [MARK.slice(0, 9), MARK.slice(9), text.slice(at + MARK.length)].filter(Boolean)) {
    await page.type(piece);
    await page.settle();
    const saved = await savedNow(page);
    assert.ok(!saved.some((v) => v.includes(MARK.slice(0, 9))), `${how}: nothing of the value is saved while it's typed (before the box clears)`);
  }
  assert.ok((await page.eval<string>(`${box}?.value ?? ""`)).includes(MARK), `${how}: (it is in the box)`);
}

test("a /secret line behind a send word or on a later line: Send button and Enter, idle and while a reply runs (fix pass 2, A)", { skip: SKIP, timeout: 300_000 }, async () => {
  const box = await boot();
  const page = await chrome!.newPage({ width: 1280, height: 860 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?crew=chat&profile=default`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat box", 20_000);
  await page.settle();
  const shapes = ["/queue", "/steer", "/interrupt", "/now", "/queue /steer", "/btw"].map((w) => `${w} /secret made_up_key ${MARK}`)
    .concat([`first line\n/secret made_up_key ${MARK}`, `first line\n  /QUEUE /Secret made_up_key ${MARK}\nlast line`]);
  const tryAll = async (when: string) => {
    for (const line of shapes) for (const by of ["Send button", "Enter"]) {
      const how = `${by}, ${when}: ${JSON.stringify(line.slice(0, 28))}`;
      await typeIn(page, BOX, line, how);
      if (by === "Enter") await page.press("Enter"); else await page.mouse(SEND);
      await opened(page, how);
      assert.ok(!page.sent.some((r) => r.includes(MARK)), `${how}: no request the page sent held the value`);
    }
  };
  await tryAll("idle");
  await page.fill(BOX, "start a long job");
  await page.press("Enter");
  await page.waitFor(`/On it\\./.test(document.body.textContent)`, "she's working, and the page knows her run", 20_000);
  await page.settle();
  for (const mode of ["Queue", "Steer", "Interrupt"]) { await setMode(page, mode); await tryAll(`while a reply runs (${mode})`); }
  assert.ok(!heard.some((b) => b.includes(MARK)), "Hermes never got the value");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Rooms and Channels: a /secret line is refused in the fixed words; nothing is saved and nothing is sent (fix pass 2, A)", { skip: SKIP, timeout: 180_000 }, async () => {
  const box = await boot();
  const req = (method: string, path: string, body?: unknown) => fetch(box.base + path, { method, headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
  const room = await req("POST", "/os/api/rooms", { name: "Made up room", members: ["default", "otto"] });
  const ch = (await req("GET", "/os/api/channels")).channels.find((c: any) => c.slug === "general");
  const page = await chrome!.newPage({ width: 1280, height: 860 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  const toast = async (how: string) => {
    await page.waitFor(`[...document.querySelectorAll(".toast")].some((t) => t.textContent.includes(${JSON.stringify(SECRET_NOT_CHAT)}))`, `${how}: the fixed words`, 10_000);
    assert.ok(!page.sent.some((r) => r.includes(MARK)), `${how}: no request the page sent held the value`);
    assert.ok(!(await savedNow(page)).some((v) => v.includes(MARK.slice(0, 9))), `${how}: nothing saved`);
  };
  // a channel: Enter, and the Send button
  await page.goto(`${box.base}/?crew=channel&channel=${ch.id}`);
  const CH = `document.querySelector("textarea[aria-label='Message #${ch.name}']")`;
  await page.waitFor(CH, "the channel's box", 20_000);
  for (const [by, line] of [["Enter", `/queue /secret made_up_key ${MARK}`], ["Send", `a note\n/secret made_up_key ${MARK}`]]) {
    await typeIn(page, CH, line, `channel ${by}`);
    if (by === "Enter") await page.press("Enter");
    else await page.mouse(`[...document.querySelectorAll("button.btn.primary")].find((b) => /^(Send|Post)$/.test(b.textContent.trim()))`);
    await toast(`channel ${by}`);
    await page.fill(CH, "");
  }
  // a room
  await page.goto(`${box.base}/?crew=chat`);
  await listed(page);
  await page.mouse(`[...document.querySelectorAll("button.row")].find((b) => b.textContent.includes("Made up room"))`);
  const RM = `document.querySelector("textarea[aria-label='Message the room']")`;
  await page.waitFor(RM, "the room's box", 20_000);
  await typeIn(page, RM, `/steer /secret made_up_key ${MARK}`, "room");
  await page.press("Enter");
  await toast("room");
  const after = await req("GET", `/os/api/rooms/${room.id}`);
  assert.equal(after.messages.filter((m: any) => m.from === "bruce").length, 0, "nothing went into the room");
  assert.ok(!heard.some((b) => b.includes(MARK)), "Hermes never got the value");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a raw key typed into Crew chat, a channel or a room is stopped before it goes, by Enter and the Send button; it moves to the private box, or goes only on a second yes", { skip: SKIP, timeout: 180_000 }, async () => {
  const KEY = "ghp_" + "zY9xW8vU7".repeat(4); // made up
  const box = await boot();
  const req = (method: string, path: string, body?: unknown) => fetch(box.base + path, { method, headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
  await req("POST", "/os/api/rooms", { name: "Made up room", members: ["default", "otto"] });
  const ch = (await req("GET", "/os/api/channels")).channels.find((c: any) => c.slug === "general");
  const page = await chrome!.newPage({ width: 1280, height: 860 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  const clean = async (how: string) => {
    assert.ok(!page.sent.some((r) => r.includes(KEY)), `${how}: no request held it`);
    assert.ok(!(await savedNow(page)).some((v) => v.includes(KEY)), `${how}: the tab kept nothing`);
  };
  const button = (words: string) => `[...document.querySelectorAll(".key-guard button")].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;
  await page.goto(`${box.base}/?crew=chat&profile=default`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat box", 20_000);
  await page.settle();
  for (const by of ["Enter", "Send"]) {
    await page.fill(BOX, `my key is ${KEY}`);
    await page.settle();
    await clean(`typed (${by})`);
    if (by === "Enter") await page.press("Enter"); else await page.mouse(SEND);
    await page.waitFor(`document.querySelector(".key-guard")?.textContent.includes("GitHub token")`, `${by}: the bar`);
    await clean(by);
    await page.mouse(button("Cancel"));
    await page.waitFor(`!document.querySelector(".key-guard")`, "Cancel takes the bar away");
  }
  await page.press("Enter");
  await page.waitFor(`document.querySelector(".key-guard button.primary")`, "the bar again");
  await page.mouse(`document.querySelector(".key-guard button.primary")`);
  await page.waitFor(`${PRIVATE}?.querySelector(".secret-value input")?.value === ${JSON.stringify(KEY)}`, "the private box, with the key in it");
  assert.ok(!(await page.eval<string>(`${BOX}?.value ?? ""`)).includes(KEY), "and it left the chat box");
  await clean("private box");
  await page.mouse(`[...(${PRIVATE}).querySelectorAll("button")].find((b) => b.textContent.trim() === "Cancel")`);
  await page.waitFor(`!(${PRIVATE})`, "closed");
  // a channel and a room: stopped once, with the reason
  const stopped = async (how: string) => {
    await page.waitFor(`[...document.querySelectorAll(".toast")].some((t) => t.textContent.includes("press Send again to send it anyway"))`, `${how}: why`, 10_000);
    await clean(how);
  };
  await page.goto(`${box.base}/?crew=channel&channel=${ch.id}`);
  const CH = `document.querySelector("textarea[aria-label='Message #${ch.name}']")`;
  await page.waitFor(CH, "the channel's box", 20_000);
  await page.fill(CH, KEY); await page.press("Enter"); await stopped("channel");
  await page.fill(CH, "");
  await page.goto(`${box.base}/?crew=chat`);
  const row = `[...document.querySelectorAll("button.row")].find((b) => b.textContent.includes("Made up room"))`;
  await listed(page);
  await page.mouse(row);
  const RM = `document.querySelector("textarea[aria-label='Message the room']")`;
  await page.waitFor(RM, "the room's box", 20_000);
  await page.fill(RM, KEY); await page.press("Enter"); await stopped("room");
  assert.ok(!heard.some((b) => b.includes(KEY)), "Hermes never got it");
  // and Send anyway is really a yes
  await page.goto(`${box.base}/?crew=chat&profile=default`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat box", 20_000);
  await page.settle();
  await page.fill(BOX, KEY); await page.press("Enter");
  await page.waitFor(button("Send anyway"), "the bar");
  await page.mouse(button("Send anyway"));
  const end = Date.now() + 10_000;
  while (!heard.some((b) => b.includes(KEY))) { assert.ok(Date.now() < end, "Send anyway sends it"); await new Promise((r) => setTimeout(r, 100)); }
  assert.deepEqual(page.errors, []);
  await page.close();
});
